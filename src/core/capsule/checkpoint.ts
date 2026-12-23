import {
  AgentCarryStore,
  HOOK_CHECKPOINT_TRIGGER_SOURCES,
  type CheckpointTriggerSource,
  type CheckpointVerifySummary,
  type ActorContext,
} from "../db/state-store.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import { SCHEMA_VERSION, runMigrations } from "../db/migrations.js";
import {
  evaluateRecoverySnapshot,
  probeWorktreeRecoveryFingerprint,
  type PrimeRecoverySnapshot,
} from "../prime/recovery.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";
import type { SaveRecoveryCheckpointResult } from "../db/types.js";
import { sanitizeTerminalInline, scanTextForSecrets } from "../../security/index.js";

/**
 * Deterministic recovery checkpoint recording (v1.6.0 M2 Step 2a / NO-04 zero-LLM).
 *
 * Writes go ONLY to the `recovery_checkpoints` slot table + append-only audit events.
 * Never touches `handoffs`, `capsules`, or `projects.state` (no auto-hibernation).
 * Hook callers get a read-only fast-path throttle check so a quiet worktree never
 * spawns git subprocesses; workflow callers pass `throttleMs: 0` (always record).
 */

export const RECOVERY_WORKFLOW_THROTTLE_MS = 0;
export const RECOVERY_WORKFLOW_GIT_TIMEOUT_MS = 2000;
export const RECOVERY_HOOK_THROTTLE_MS = 60_000;

export interface RecordScopedRecoveryCheckpointOptions {
  readonly boundScope?: BoundScopeResolution;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly triggerSource: CheckpointTriggerSource;
  readonly actor: ActorContext;
  /** Default 0 (workflow triggers record every time); hooks pass 60_000. */
  readonly throttleMs?: number;
  /** Default 2000ms (workflow); hooks pass 1500ms. */
  readonly gitTimeoutMs?: number;
  /** Deterministic clock injection for tests. */
  readonly nowMs?: number;
}

export interface RecordScopedRecoveryCheckpointResult extends SaveRecoveryCheckpointResult {
  readonly scope: BoundScopeResolution;
  readonly snapshot: PrimeRecoverySnapshot;
}

function resolveCheckpointScope(
  options: RecordScopedRecoveryCheckpointOptions,
  deadlineMs?: number,
  busyTimeoutMs?: number,
): BoundScopeResolution {
  return (
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      ...(deadlineMs !== undefined ? { deadlineMs } : {}),
      ...(busyTimeoutMs !== undefined ? { busyTimeoutMs } : {}),
    })
  );
}

interface ExistingSlot {
  readonly lastHookAt: string | null;
  readonly revision: number;
}

type FastSlotLookup =
  | { readonly status: "available"; readonly slot: ExistingSlot; readonly schemaVersion: number }
  | { readonly status: "absent"; readonly schemaVersion: number }
  | { readonly status: "unavailable" };

const HOOK_SQLITE_BUSY_TIMEOUT_MS = 500;

function sanitizeCheckpointSnapshotField(value: string, maxChars: number): string {
  if (scanTextForSecrets(value).length > 0) {
    return "[REDACTED]";
  }
  const cleaned = sanitizeTerminalInline(value);
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

/** Strictly read-only pre-check: reads schemaVersion + slot state before probing git (R2-L02 / H-04). */
function readExistingSlotFast(
  dbPath: string,
  projectId: string,
  scopeId: string,
  busyTimeoutMs?: number,
): FastSlotLookup {
  let db: ReturnType<typeof openNodeSqliteAdapter>;
  try {
    db = openNodeSqliteAdapter(dbPath, {
      readOnly: true,
      ...(busyTimeoutMs !== undefined ? { busyTimeoutMs } : {}),
    });
  } catch {
    return { status: "unavailable" };
  }
  try {
    const verRow = db.get<{ v: number | null }>("SELECT MAX(version) AS v FROM schema_migrations");
    const schemaVersion = Number(verRow?.v ?? 0);
    const hasTable = db.get(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'recovery_checkpoints'",
    );
    if (!hasTable) {
      return { status: "absent", schemaVersion };
    }
    const row = db.get(
      "SELECT last_hook_at, revision FROM recovery_checkpoints WHERE project_id = ? AND scope_id = ?",
      [projectId, scopeId],
    );
    if (!row) {
      return { status: "absent", schemaVersion };
    }
    return {
      status: "available",
      schemaVersion,
      slot: {
        lastHookAt:
          row.last_hook_at === null || row.last_hook_at === undefined ? null : String(row.last_hook_at),
        revision: Number(row.revision ?? 1),
      },
    };
  } catch {
    return { status: "unavailable" };
  } finally {
    db.close();
  }
}

function collectScopedRecoveryInputs(
  store: AgentCarryStore,
  projectId: string,
  scopeId: string,
): { readonly inProgressTaskIds: readonly string[]; readonly activeHandoffId: string | null; readonly lastVerifySummary: CheckpointVerifySummary | null } {
  const tasks = store.listTasks(projectId, scopeId);
  const inProgress = tasks
    .filter((t) => t.status === "in_progress")
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.taskId < b.taskId ? -1 : 1));
  const activeHandoff = store.getActiveHandoff(projectId, scopeId) ?? null;

  let lastVerifySummary: CheckpointVerifySummary | null = null;
  for (const task of inProgress) {
    if (!task.verificationEvidenceJson) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(task.verificationEvidenceJson);
      if (!parsed || typeof parsed !== "object" || !("verifiedAt" in parsed) || !("passed" in parsed)) {
        continue;
      }
      const verifiedAt = parsed.verifiedAt;
      const passed = parsed.passed;
      const gitHeadSha = "gitHeadSha" in parsed ? parsed.gitHeadSha : "";
      if (typeof verifiedAt !== "string" || typeof passed !== "boolean" || typeof gitHeadSha !== "string") {
        continue;
      }
      if (lastVerifySummary === null || Date.parse(verifiedAt) > Date.parse(lastVerifySummary.verifiedAt)) {
        lastVerifySummary = { taskId: task.taskId, passed, gitHeadSha, verifiedAt };
      }
    } catch {
      // Corrupt evidence never blocks checkpoint recording.
    }
  }
  return {
    inProgressTaskIds: inProgress.map((t) => t.taskId),
    activeHandoffId: activeHandoff?.handoffId ?? null,
    lastVerifySummary,
  };
}

/**
 * Read-only view of the still-throttled existing slot (no git subprocesses spawned).
 * Never synthesizes a fake `FRESH` snapshot — explicitly reports `UNKNOWN (throttled_not_probed)`.
 */
function readThrottledCheckpoint(
  bound: BoundScopeResolution,
  busyTimeoutMs?: number,
): RecordScopedRecoveryCheckpointResult | null {
  const db = openNodeSqliteAdapter(bound.dbPath, {
    readOnly: true,
    ...(busyTimeoutMs !== undefined ? { busyTimeoutMs } : {}),
  });
  try {
    const store = new AgentCarryStore(db);
    const scope = store.getScope(bound.projectId, bound.scopeId);
    const existing = store.getRecoveryCheckpoint(bound.projectId, bound.scopeId);
    if (!scope || !existing) {
      return null;
    }
    const activeHandoff = store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null;
    const handoffId = sanitizeCheckpointSnapshotField(
      activeHandoff?.handoffId ?? existing.activeHandoffId ?? "-",
      40,
    );
    const safeGitRef = sanitizeCheckpointSnapshotField(bound.gitRef, 60);
    const shortHead = existing.gitHeadSha === "UNBORN" ? "UNBORN" : existing.gitHeadSha.slice(0, 12);
    const snapshot: PrimeRecoverySnapshot = {
      freshness: "UNKNOWN",
      staleReasons: [],
      unknownReason: "throttled_not_probed",
      previouslyStated: `handoff=${handoffId}; checkpoint=${sanitizeCheckpointSnapshotField(existing.triggerSource, 24)} (head=${shortHead}, dirty=${existing.dirtyCount}, fp=${existing.worktreeFingerprint.slice(0, 12)})`,
      currentlyProvable: `ref=${safeGitRef}; probe_skipped=throttled`,
      unknown: "probe skipped inside throttle window; working tree not re-checked; external runtime state outside git & SQLite",
      liveFingerprint: existing.worktreeFingerprint,
      liveGitRef: safeGitRef,
      liveGitHeadSha: existing.gitHeadSha,
      liveDirtyCount: existing.dirtyCount,
    };
    return {
      written: false,
      skippedReason: "throttled",
      record: existing,
      scope: bound,
      snapshot,
    };
  } finally {
    db.close();
  }
}

/**
 * Records one deterministic recovery checkpoint for the bound (project, scope).
 * Enforces one shared monotonic deadline from scope resolution through git probing & DB lock
 * wait (closes A:H-04) and aborts if the worktree switched branches mid-probe (closes R2-H02).
 */
export function recordScopedRecoveryCheckpoint(
  options: RecordScopedRecoveryCheckpointOptions,
): RecordScopedRecoveryCheckpointResult {
  const isHook = HOOK_CHECKPOINT_TRIGGER_SOURCES.includes(options.triggerSource);
  const throttleMs = options.throttleMs ?? RECOVERY_WORKFLOW_THROTTLE_MS;
  const gitTimeoutMs = options.gitTimeoutMs ?? RECOVERY_WORKFLOW_GIT_TIMEOUT_MS;
  const nowMs = options.nowMs ?? Date.now();
  const deadlineMs = performance.now() + gitTimeoutMs;
  const requireRemainingHookBusyMs = (): number | undefined => {
    if (!isHook) {
      return undefined;
    }
    const rem = Math.floor(deadlineMs - performance.now());
    if (rem < 50) {
      throw new Error("CHECKPOINT_DEADLINE_EXCEEDED");
    }
    return Math.min(HOOK_SQLITE_BUSY_TIMEOUT_MS, rem);
  };

  const bound = resolveCheckpointScope(
    options,
    isHook ? deadlineMs : undefined,
    isHook ? HOOK_SQLITE_BUSY_TIMEOUT_MS : undefined,
  );

  const preBusy = requireRemainingHookBusyMs();
  const preLookup = readExistingSlotFast(bound.dbPath, bound.projectId, bound.scopeId, preBusy);

  // Fail closed on CAS precheck failure (closes R3-H01): never omit expectedRevision and overwrite.
  if (preLookup.status === "unavailable") {
    throw new Error("CHECKPOINT_PRECHECK_UNAVAILABLE");
  }

  // Never run unbounded schema migrations (or silently upgrade legacy DBs) inside host hooks
  // (closes A:H-04 / B:L-8); hooks only write to already-migrated v10+ databases.
  if (isHook && preLookup.schemaVersion !== SCHEMA_VERSION) {
    throw new Error(
      preLookup.schemaVersion < SCHEMA_VERSION
        ? "CHECKPOINT_MIGRATION_REQUIRED"
        : "CHECKPOINT_SCHEMA_NEWER_THAN_CLIENT",
    );
  }

  // Fast path: hook triggers inside the throttle window skip ALL recovery git probes.
  if (
    isHook &&
    throttleMs > 0 &&
    preLookup.status === "available" &&
    preLookup.slot.lastHookAt != null
  ) {
    const lastHookMs = Date.parse(preLookup.slot.lastHookAt);
    const elapsed = nowMs - lastHookMs;
    if (Number.isFinite(lastHookMs) && elapsed >= 0 && elapsed < throttleMs) {
      const throttledBusy = requireRemainingHookBusyMs();
      const throttled = readThrottledCheckpoint(bound, throttledBusy);
      if (throttled) {
        return throttled;
      }
    }
  }

  const probe = probeWorktreeRecoveryFingerprint(bound.worktreePath, bound.gitRef, {
    timeoutMs: gitTimeoutMs,
    deadlineMs,
  });

  // Prevent cross-branch slot contamination if worktree switched refs before OR during probe (R2-H02).
  if (!probe.refOk || probe.gitRef !== bound.gitRef) {
    const roBusy = isHook
      ? Math.min(HOOK_SQLITE_BUSY_TIMEOUT_MS, Math.max(0, Math.floor(deadlineMs - performance.now())))
      : undefined;
    if (isHook && (roBusy === undefined || roBusy < 50)) {
      throw new Error("CHECKPOINT_SCOPE_DRIFTED");
    }
    const roDb = openNodeSqliteAdapter(bound.dbPath, {
      readOnly: true,
      ...(roBusy !== undefined ? { busyTimeoutMs: roBusy } : {}),
    });
    try {
      const store = new AgentCarryStore(roDb);
      const scope = store.getScope(bound.projectId, bound.scopeId);
      const existing = store.getRecoveryCheckpoint(bound.projectId, bound.scopeId) ?? null;
      if (scope && existing) {
        return {
          written: false,
          skippedReason: "scope_drifted",
          record: existing,
          scope: bound,
          snapshot: evaluateRecoverySnapshot({
            scope,
            tasks: store.listTasks(bound.projectId, bound.scopeId),
            activeHandoff: store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null,
            checkpoint: existing,
            latestScopeCapsule: store.getLatestScopeCapsule(bound.projectId, bound.scopeId) ?? null,
            liveProbe: probe,
          }),
        };
      }
    } finally {
      roDb.close();
    }
    throw new Error(`CHECKPOINT_SCOPE_DRIFTED: expected ${bound.gitRef}, observed ${probe.gitRef}`);
  }

  const writeBusy = requireRemainingHookBusyMs();
  const db = openNodeSqliteAdapter(
    bound.dbPath,
    writeBusy !== undefined ? { busyTimeoutMs: writeBusy } : undefined,
  );
  try {
    // Hooks already verified schemaVersion === SCHEMA_VERSION above; workflow callers migrate if needed.
    if (!isHook) {
      runMigrations(db);
    }
    const store = new AgentCarryStore(db);
    const scope = store.getScope(bound.projectId, bound.scopeId);
    if (!scope) {
      throw new Error(`SCOPE_NOT_BOUND: ${bound.scopeId}`);
    }
    const inputs = collectScopedRecoveryInputs(store, bound.projectId, bound.scopeId);
    const expectedRevision = preLookup.status === "available" ? preLookup.slot.revision : null;
    const result = store.saveRecoveryCheckpoint({
      workspaceId: scope.workspaceId,
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      triggerSource: options.triggerSource,
      gitRef: bound.gitRef,
      gitHeadSha: probe.gitHeadSha,
      branchReflogBirth: probe.branchReflogBirth,
      branchReflogCount: probe.branchReflogCount,
      dirtyCount: probe.dirtyCount,
      worktreeFingerprint: probe.worktreeFingerprint,
      stagedDiffDigest: probe.stagedDiffDigest,
      dirtyPaths: probe.dirtyPathsSample,
      inProgressTaskIds: inputs.inProgressTaskIds,
      lastVerifySummary: inputs.lastVerifySummary,
      activeHandoffId: inputs.activeHandoffId,
      partial: probe.partial,
      degradedReason: probe.degradedReason ?? null,
      expectedRevision,
      actor: options.actor,
      throttleMs,
      nowMs,
    });
    const snapshot = evaluateRecoverySnapshot({
      scope,
      tasks: store.listTasks(bound.projectId, bound.scopeId),
      activeHandoff: store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null,
      checkpoint: result.record,
      latestScopeCapsule: store.getLatestScopeCapsule(bound.projectId, bound.scopeId) ?? null,
      liveProbe: probe,
    });
    return { ...result, scope: bound, snapshot };
  } finally {
    db.close();
  }
}
