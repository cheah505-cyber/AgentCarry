import { createHash } from "node:crypto";

import {
  AgentCarryStore,
  EntityNotFoundError,
  TRUST_BOUNDARY_NOTICE,
  compilePrimeContext,
  discoverStaticRoutePointers,
  openNodeSqliteAdapter,
  resolveBoundScope,
  sortL1MemoriesDeterministically,
  sortTasksDeterministically,
  type BoundScopeResolution,
  type HandoffRecord,
  type MemoryEntryRecord,
  type PrimeCompileResult,
  type RecoveryCheckpointRecord,
  type TaskRecord,
} from "../core/index.js";
import {
  evaluateRecoverySnapshot,
  probeWorktreeRecoveryFingerprint,
} from "../core/prime/recovery.js";
import { MAX_TARGET_PATHS_MCP, normalizeTargetRelPath } from "../core/memory/path-glob.js";
import { SecurityGateError, scanFieldsForSecrets } from "../security/index.js";

/**
 * Event-driven incremental delta reminder (DEC-06 / AC-008).
 * Replaces fixed every-6-turns prompt injection so unchanged sessions emit zero
 * extra tokens and never disturb Prompt Cache static prefixes.
 */

export const DELTA_TAIL_MARKER = "<!-- agentcarry:delta-tail -->";

export interface ScopeDeltaOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly lastKnownFingerprint?: string;
}

export interface ScopeDeltaResult {
  readonly projectId: string;
  readonly scopeId: string;
  readonly gitRef: string;
  readonly currentFingerprint: string;
  readonly lastKnownFingerprint: string | null;
  readonly changed: boolean;
  readonly openTaskCount: number;
  readonly activeHandoffId: string | null;
  readonly activeL1MemoryCount: number;
  readonly pathScopedRulesChecked: boolean;
  readonly injectionText: string | null;
}

function buildStateDigest(args: {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly scopeId: string;
  readonly scopeRevision: number;
  readonly tasks: readonly TaskRecord[];
  readonly activeHandoff: HandoffRecord | null;
  readonly activeL1Memories: readonly MemoryEntryRecord[];
  readonly staticRoutes: readonly string[];
  readonly pathsProvided?: boolean;
  readonly deliveredScopedL2?: readonly { readonly entryId: string; readonly revision: number }[];
  readonly prunedScopedL2Count?: number;
  readonly prunedScopedL2?: readonly { readonly id: string; readonly rev: number }[];
  readonly activeScopedL2Count?: number;
  readonly unmatchedL2HintShown?: boolean;
  readonly focusTaskId?: string;
  readonly pruningNoticeStyle?: "full" | "compact" | "none";
  readonly effectiveTokenBudget?: number;
  readonly recoveryFreshness?: string;
  readonly recoveryLiveFingerprint?: string;
  readonly recoveryContentDigest?: string;
}): string {
  const payload = {
    projectId: args.projectId,
    projectRevision: args.projectRevision,
    scopeId: args.scopeId,
    scopeRevision: args.scopeRevision,
    tasks: sortTasksDeterministically(args.tasks).map((t) => ({
      id: t.taskId,
      status: t.status,
      rev: t.revision,
    })),
    activeHandoff: args.activeHandoff
      ? { id: args.activeHandoff.handoffId, rev: args.activeHandoff.revision }
      : null,
    activeL1Memories: sortL1MemoriesDeterministically(args.activeL1Memories).map((m) => ({
      id: m.entryId,
      rev: m.revision,
    })),
    staticRoutes: args.staticRoutes,
    ...(args.pathsProvided !== undefined ? { pathsProvided: args.pathsProvided } : {}),
    ...(args.deliveredScopedL2 !== undefined
      ? {
          deliveredScopedL2: args.deliveredScopedL2.map((m) => ({
            id: m.entryId,
            rev: m.revision,
          })),
        }
      : {}),
    ...(args.prunedScopedL2Count !== undefined
      ? { prunedScopedL2Count: args.prunedScopedL2Count }
      : {}),
    ...(args.prunedScopedL2 !== undefined
      ? {
          prunedScopedL2: args.prunedScopedL2.map((item) => ({
            id: item.id,
            rev: item.rev,
          })),
        }
      : {}),
    ...(args.activeScopedL2Count !== undefined
      ? { activeScopedL2Count: args.activeScopedL2Count }
      : {}),
    ...(args.unmatchedL2HintShown !== undefined
      ? { unmatchedL2HintShown: args.unmatchedL2HintShown }
      : {}),
    ...(args.focusTaskId !== undefined ? { focusTaskId: args.focusTaskId } : {}),
    ...(args.pruningNoticeStyle !== undefined
      ? { pruningNoticeStyle: args.pruningNoticeStyle }
      : {}),
    ...(args.effectiveTokenBudget !== undefined
      ? { effectiveTokenBudget: args.effectiveTokenBudget }
      : {}),
    ...(args.recoveryFreshness !== undefined ? { recoveryFreshness: args.recoveryFreshness } : {}),
    ...(args.recoveryLiveFingerprint !== undefined
      ? { recoveryLiveFingerprint: args.recoveryLiveFingerprint }
      : {}),
    ...(args.recoveryContentDigest !== undefined
      ? { recoveryContentDigest: args.recoveryContentDigest }
      : {}),
  };
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

function sanitizeInline(text: string): string {
  return text.replace(/\r?\n+/g, " ").trim();
}

export function buildIncrementalDeltaReminder(options: ScopeDeltaOptions = {}): ScopeDeltaResult {
  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const project = store.getProject(bound.projectId);
    if (!project) {
      throw new EntityNotFoundError("project", bound.projectId);
    }
    const scope = store.getScope(bound.projectId, bound.scopeId);
    if (!scope) {
      throw new EntityNotFoundError("scope", bound.scopeId);
    }
    const tasks = store.listTasks(bound.projectId, bound.scopeId);
    const activeHandoff = store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null;
    const activeL1Memories = store.listActiveL1Memories(bound.projectId);
    const staticRoutes = discoverStaticRoutePointers(bound.worktreePath);

    const currentFingerprint = buildStateDigest({
      projectId: project.projectId,
      projectRevision: project.revision,
      scopeId: scope.scopeId,
      scopeRevision: scope.revision,
      tasks,
      activeHandoff,
      activeL1Memories,
      staticRoutes,
    });

    const openTasks = sortTasksDeterministically(
      tasks.filter((t) => t.status === "in_progress" || t.status === "ready" || t.status === "suspended"),
    );

    const lastKnown = options.lastKnownFingerprint?.trim() || null;
    if (lastKnown !== null && lastKnown === currentFingerprint) {
      return {
        projectId: project.projectId,
        scopeId: scope.scopeId,
        gitRef: scope.gitRef,
        currentFingerprint,
        lastKnownFingerprint: lastKnown,
        changed: false,
        openTaskCount: openTasks.length,
        activeHandoffId: activeHandoff?.handoffId ?? null,
        activeL1MemoryCount: activeL1Memories.length,
        pathScopedRulesChecked: false,
        injectionText: null,
      };
    }

    const lines: string[] = [
      DELTA_TAIL_MARKER,
      TRUST_BOUNDARY_NOTICE,
      `- scope_id: ${scope.scopeId} (${scope.gitRef})`,
      `- state_fingerprint: ${currentFingerprint.slice(0, 16)}`,
      `- active_l1_memories: ${activeL1Memories.length}`,
    ];
    if (activeHandoff) {
      lines.push(
        `- active_handoff: ${sanitizeInline(activeHandoff.handoffId)} -> next: ${sanitizeInline(activeHandoff.nextFirstAction)}`,
      );
    }
    if (openTasks.length > 0) {
      const top = openTasks
        .slice(0, 5)
        .map((t) => `[${t.status}/${t.priority}] ${sanitizeInline(t.taskId)} ${sanitizeInline(t.title)}`)
        .join("; ");
      lines.push(`- open_tasks (${openTasks.length}): ${top}`);
    } else {
      lines.push("- open_tasks (0): none");
    }

    return {
      projectId: project.projectId,
      scopeId: scope.scopeId,
      gitRef: scope.gitRef,
      currentFingerprint,
      lastKnownFingerprint: lastKnown,
      changed: true,
      openTaskCount: openTasks.length,
      activeHandoffId: activeHandoff?.handoffId ?? null,
      activeL1MemoryCount: activeL1Memories.length,
      pathScopedRulesChecked: false,
      injectionText: `${lines.join("\n")}\n`,
    };
  } finally {
    db.close();
  }
}

export interface PrimeWithFingerprintOptions {
  readonly boundScope: BoundScopeResolution;
  readonly tokenBudget?: number;
  readonly paths?: readonly string[];
  readonly lastKnownFingerprint?: string;
  readonly focusTaskId?: string;
  readonly includeL2DiscoveryHint?: boolean;
}

export interface PrimeWithFingerprintResult {
  readonly changed: boolean;
  readonly currentFingerprint: string;
  readonly compiled: PrimeCompileResult;
}

/**
 * Single read-only SQLite snapshot compilation + delivery-accurate fingerprint for MCP `carry_prime`.
 * Eliminates the concurrency window between delta check and prime compilation and ensures
 * budget-pruned L2 rules are never masked by a stale `changed: false` response.
 */
export function compilePrimeWithDeltaFingerprint(
  options: PrimeWithFingerprintOptions,
): PrimeWithFingerprintResult {
  const inputSecretFindings = scanFieldsForSecrets({
    ...(options.focusTaskId !== undefined ? { focusTaskId: options.focusTaskId } : {}),
  });
  if (inputSecretFindings.length > 0) {
    throw new SecurityGateError(
      "SECRET_DETECTED",
      `Read-only query input blocked: high-confidence secret pattern detected (${inputSecretFindings
        .map((f) => `${f.ruleId}@${f.field}`)
        .join(", ")}). Plaintext secrets are never displayed or stored.`,
    );
  }

  const bound = options.boundScope;
  const normalizedPaths =
    options.paths && options.paths.length > 0
      ? [...new Set(options.paths.map((p, idx) => normalizeTargetRelPath(p, idx)))].sort((a, b) =>
          a < b ? -1 : a > b ? 1 : 0,
        )
      : [];
  const boundedPaths = normalizedPaths.slice(0, MAX_TARGET_PATHS_MCP);

  let project: NonNullable<ReturnType<AgentCarryStore["getProject"]>>;
  let scope: NonNullable<ReturnType<AgentCarryStore["getScope"]>>;
  let tasks: ReturnType<AgentCarryStore["listTasks"]>;
  let activeHandoff: ReturnType<AgentCarryStore["getActiveHandoff"]> | null;
  let activeL1Memories: ReturnType<AgentCarryStore["listActiveL1Memories"]>;
  let activeScopedL2: ReturnType<AgentCarryStore["listActiveScopedL2Memories"]>;
  let recoveryCheckpoint: RecoveryCheckpointRecord | null;
  let latestScopeCapsule: ReturnType<AgentCarryStore["getLatestScopeCapsule"]> | null;

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    db.exec("BEGIN DEFERRED;");
    try {
      const store = new AgentCarryStore(db);
      const foundProject = store.getProject(bound.projectId);
      if (!foundProject) {
        throw new EntityNotFoundError("project", bound.projectId);
      }
      const foundScope = store.getScope(bound.projectId, bound.scopeId);
      if (!foundScope) {
        throw new EntityNotFoundError("scope", bound.scopeId);
      }
      project = foundProject;
      scope = foundScope;
      tasks = store.listTasks(bound.projectId, bound.scopeId);
      activeHandoff = store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null;
      activeL1Memories = store.listActiveL1Memories(bound.projectId);
      activeScopedL2 = store.listActiveScopedL2Memories(bound.projectId);
      recoveryCheckpoint = store.getRecoveryCheckpoint(bound.projectId, bound.scopeId) ?? null;
      latestScopeCapsule = store.getLatestScopeCapsule(bound.projectId, bound.scopeId) ?? null;
    } finally {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback errors on read-only snapshot cleanup.
      }
    }
  } finally {
    db.close();
  }

  // Run read-only filesystem and Git recovery probes outside SQLite read transactions.
  const staticRoutes = discoverStaticRoutePointers(bound.worktreePath);
  const liveProbe = probeWorktreeRecoveryFingerprint(bound.worktreePath, scope.gitRef, {
    ...(recoveryCheckpoint !== null ? { checkpointHeadSha: recoveryCheckpoint.gitHeadSha } : {}),
  });
  const recoverySnapshot = evaluateRecoverySnapshot({
    scope,
    tasks,
    activeHandoff,
    checkpoint: recoveryCheckpoint,
    latestScopeCapsule,
    liveProbe,
  });

  const compiled = compilePrimeContext({
    project,
    scope,
    tasks,
    activeHandoff,
    l1Memories: activeL1Memories,
    scopedL2Memories: activeScopedL2,
    activeScopedL2Count: activeScopedL2.length,
    targetPaths: boundedPaths,
    ...(options.focusTaskId !== undefined ? { focusTaskId: options.focusTaskId } : {}),
    ...(options.includeL2DiscoveryHint !== undefined
      ? { includeL2DiscoveryHint: options.includeL2DiscoveryHint }
      : {}),
    staticRoutes,
    recoverySnapshot,
    tokenBudget: options.tokenBudget ?? bound.tokenBudget,
  });

  const pathsProvided = options.paths !== undefined;
  const isDefaultLegacyMode =
    !pathsProvided &&
    options.tokenBudget === undefined &&
    options.focusTaskId === undefined &&
    options.includeL2DiscoveryHint !== false &&
    activeScopedL2.length === 0;
  const activeScopedL2ById = new Map(activeScopedL2.map((m) => [m.entryId, m]));
  const prunedScopedL2 = compiled.prunedItems
    .filter((item) => item.section === "scoped_l2_rule")
    .map((item) => ({
      id: item.itemId,
      rev: activeScopedL2ById.get(item.itemId)?.revision ?? 0,
    }));
  const currentFingerprint = buildStateDigest({
    projectId: project.projectId,
    projectRevision: project.revision,
    scopeId: scope.scopeId,
    scopeRevision: scope.revision,
    tasks,
    activeHandoff,
    activeL1Memories,
    staticRoutes,
    ...(!isDefaultLegacyMode
      ? {
          pathsProvided,
          deliveredScopedL2: compiled.deliveredScopedL2,
          prunedScopedL2Count: prunedScopedL2.length,
          prunedScopedL2,
          activeScopedL2Count: compiled.activeScopedL2Count,
          unmatchedL2HintShown: compiled.unmatchedL2HintShown,
          ...(options.focusTaskId !== undefined
            ? { focusTaskId: options.focusTaskId }
            : {}),
          pruningNoticeStyle: compiled.pruningNoticeStyle,
          effectiveTokenBudget: compiled.tokenBudget,
        }
      : {}),
    recoveryFreshness: recoverySnapshot.freshness,
    recoveryLiveFingerprint: recoverySnapshot.liveFingerprint,
    recoveryContentDigest: createHash("sha256")
      .update(
        JSON.stringify({
          freshness: recoverySnapshot.freshness,
          unknownReason: recoverySnapshot.unknownReason ?? null,
          staleReasons: recoverySnapshot.staleReasons,
          previouslyStated: recoverySnapshot.previouslyStated,
          currentlyProvable: recoverySnapshot.currentlyProvable,
          unknown: recoverySnapshot.unknown,
        }),
        "utf8",
      )
      .digest("hex"),
  });

  const lastKnown = options.lastKnownFingerprint?.trim() || null;
  const changed = lastKnown === null || lastKnown !== currentFingerprint;
  return { changed, currentFingerprint, compiled };
}
