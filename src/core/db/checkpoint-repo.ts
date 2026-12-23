import { randomUUID } from "node:crypto";

import { sanitizeTerminalInline, scanFieldsForSecrets } from "../../security/index.js";
import type { StoreCore } from "./audit-repo.js";
import { RevisionConflictError, StoreError } from "./errors.js";
import { SCHEMA_VERSION } from "./migrations.js";
import { sha256Hex } from "./store-helpers.js";
import {
  HOOK_CHECKPOINT_TRIGGER_SOURCES,
  type ActorContext,
  type CheckpointTriggerSource,
  type RecoveryCheckpointRecord,
  type SaveRecoveryCheckpointInput,
  type SaveRecoveryCheckpointResult,
} from "./types.js";

const MAX_DIRTY_PATHS = 12;
const MAX_DEGRADED_REASON_CHARS = 160;
const DEFAULT_THROTTLE_MS = 60_000;
const REDACTED_PATH = "[REDACTED_PATH]";
const REDACTED_TEXT = "[REDACTED]";

function singleLineClamp(value: string, maxChars: number): string {
  const single = sanitizeTerminalInline(value);
  return single.length > maxChars ? `${single.slice(0, maxChars)}…` : single;
}

function mapCheckpointRow(row: Record<string, unknown>): RecoveryCheckpointRecord {
  const parseStringArray = (raw: unknown): readonly string[] => {
    if (typeof raw !== "string" || raw.length === 0) {
      return [];
    }
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        return [];
      }
      return parsed.filter((item): item is string => typeof item === "string");
    } catch {
      return [];
    }
  };
  const lastVerifyRaw = row.last_verify_summary_json;
  let lastVerifySummary: RecoveryCheckpointRecord["lastVerifySummary"] = null;
  if (typeof lastVerifyRaw === "string" && lastVerifyRaw.length > 0) {
    try {
      const parsed: unknown = JSON.parse(lastVerifyRaw);
      if (
        parsed &&
        typeof parsed === "object" &&
        typeof (parsed as Record<string, unknown>).taskId === "string" &&
        typeof (parsed as Record<string, unknown>).passed === "boolean" &&
        typeof (parsed as Record<string, unknown>).gitHeadSha === "string" &&
        typeof (parsed as Record<string, unknown>).verifiedAt === "string"
      ) {
        const p = parsed as {
          taskId: string;
          passed: boolean;
          gitHeadSha: string;
          verifiedAt: string;
        };
        lastVerifySummary = {
          taskId: p.taskId,
          passed: p.passed,
          gitHeadSha: p.gitHeadSha,
          verifiedAt: p.verifiedAt,
        };
      }
    } catch {
      lastVerifySummary = null;
    }
  }

  return {
    checkpointId: String(row.checkpoint_id),
    workspaceId: String(row.workspace_id ?? "local-default"),
    projectId: String(row.project_id),
    scopeId: String(row.scope_id),
    triggerSource: String(row.trigger_source) as CheckpointTriggerSource,
    gitRef: String(row.git_ref),
    gitHeadSha: String(row.git_head_sha),
    branchReflogBirth: row.branch_reflog_birth === null || row.branch_reflog_birth === undefined
      ? null
      : String(row.branch_reflog_birth),
    branchReflogCount:
      row.branch_reflog_count === null || row.branch_reflog_count === undefined
        ? null
        : Number(row.branch_reflog_count),
    dirtyCount: Number(row.dirty_count ?? 0),
    worktreeFingerprint: String(row.worktree_fingerprint),
    stagedDiffDigest: String(row.staged_diff_digest),
    dirtyPaths: parseStringArray(row.dirty_paths_json),
    inProgressTaskIds: parseStringArray(row.in_progress_task_ids_json),
    lastVerifySummary,
    activeHandoffId:
      row.active_handoff_id === null || row.active_handoff_id === undefined
        ? null
        : String(row.active_handoff_id),
    partial: Number(row.partial ?? 0) === 1,
    degradedReason:
      row.degraded_reason === null || row.degraded_reason === undefined
        ? null
        : String(row.degraded_reason),
    revision: Number(row.revision ?? 1),
    schemaVersion: Number(row.schema_version ?? SCHEMA_VERSION),
    contentHash: String(row.content_hash),
    lastHookAt:
      row.last_hook_at === null || row.last_hook_at === undefined
        ? null
        : String(row.last_hook_at),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function computeCheckpointContentHash(args: {
  readonly checkpointId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly triggerSource: CheckpointTriggerSource;
  readonly gitRef: string;
  readonly gitHeadSha: string;
  readonly branchReflogBirth: string | null;
  readonly branchReflogCount: number | null;
  readonly dirtyCount: number;
  readonly worktreeFingerprint: string;
  readonly stagedDiffDigest: string;
  readonly dirtyPaths: readonly string[];
  readonly inProgressTaskIds: readonly string[];
  readonly lastVerifySummary: RecoveryCheckpointRecord["lastVerifySummary"];
  readonly activeHandoffId: string | null;
  readonly partial: boolean;
  readonly degradedReason: string | null;
  readonly revision: number;
  readonly lastHookAt: string | null;
}): string {
  return sha256Hex(args);
}

/** Per-project+scope identity tuple persisted fields used for idempotent "unchanged" skip. */
function comparableFields(record: RecoveryCheckpointRecord): readonly unknown[] {
  return [
    record.gitRef,
    record.gitHeadSha,
    record.branchReflogBirth,
    record.branchReflogCount,
    record.dirtyCount,
    record.worktreeFingerprint,
    record.stagedDiffDigest,
    record.dirtyPaths,
    record.inProgressTaskIds,
    record.lastVerifySummary,
    record.activeHandoffId,
    record.partial,
    record.degradedReason,
  ];
}

function fieldwiseEqual(a: readonly unknown[], b: readonly unknown[]): boolean {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (JSON.stringify(a[i]) !== JSON.stringify(b[i])) {
      return false;
    }
  }
  return true;
}

/**
 * Deterministic interrupt-recovery checkpoint slot (v1.6.0 M2 / DEC-03).
 *
 * Hard guarantees:
 * - Never touches `handoffs`, `capsules`, or `projects.state` (no auto-hibernation).
 * - Exactly one live row per (project_id, scope_id); updates bump `revision`.
 * - Idempotent: byte-identical re-persist is a zero-write zero-audit `unchanged` skip;
 *   hook triggers inside the throttle window are a zero-write `throttled` skip.
 * - Secret defense: dirty paths, degraded reasons, and verify summaries are
 *   scanFieldsForSecrets-checked and redacted BEFORE any INSERT/UPDATE/audit write.
 */
export class CheckpointRepository {
  readonly #core: StoreCore;

  constructor(core: StoreCore) {
    this.#core = core;
  }

  /** Old v3..v9 databases lack the table; readers must degrade to `undefined`, never throw. */
  #hasRecoveryCheckpointsTable(): boolean {
    const row = this.#core.db.get(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'recovery_checkpoints'",
    );
    return row !== undefined;
  }

  getRecoveryCheckpoint(projectId: string, scopeId: string): RecoveryCheckpointRecord | undefined {
    if (!this.#hasRecoveryCheckpointsTable()) {
      return undefined;
    }
    const row = this.#core.db.get(
      "SELECT * FROM recovery_checkpoints WHERE project_id = ? AND scope_id = ?",
      [projectId, scopeId],
    );
    return row ? mapCheckpointRow(row) : undefined;
  }

  saveRecoveryCheckpoint(input: SaveRecoveryCheckpointInput): SaveRecoveryCheckpointResult {
    const nowMs = input.nowMs ?? Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const throttleMs = input.throttleMs ?? DEFAULT_THROTTLE_MS;
    const rawGitRef = input.gitRef;
    const sanitizedGitRef = sanitizeTerminalInline(rawGitRef);
    if (sanitizedGitRef !== rawGitRef) {
      throw new StoreError(
        "CHECKPOINT_UNSAFE_REF",
        "Recovery checkpoint blocked: gitRef contains control or formatting characters",
      );
    }

    // Credential redaction BEFORE any persistence: dirty paths degrade to a fixed marker,
    // free-text reasons collapse to "[REDACTED]", verify summaries are dropped entirely.
    const rawDirtyPaths = (input.dirtyPaths ?? []).slice(0, MAX_DIRTY_PATHS);
    const dirtyPaths = rawDirtyPaths.map((p) => {
      const cleaned = sanitizeTerminalInline(p);
      return scanFieldsForSecrets({ path: p, cleaned }).length > 0 ? REDACTED_PATH : cleaned;
    });
    const rawDegraded =
      input.degradedReason === undefined || input.degradedReason === null
        ? null
        : input.degradedReason;
    const degradedReason =
      rawDegraded === null
        ? null
        : scanFieldsForSecrets({ reason: rawDegraded }).length > 0
          ? REDACTED_TEXT
          : singleLineClamp(rawDegraded, MAX_DEGRADED_REASON_CHARS);

    let lastVerifySummary = input.lastVerifySummary ?? null;
    if (
      lastVerifySummary !== null &&
      scanFieldsForSecrets({
        taskId: lastVerifySummary.taskId,
        gitHeadSha: lastVerifySummary.gitHeadSha,
        verifiedAt: lastVerifySummary.verifiedAt,
      }).length > 0
    ) {
      lastVerifySummary = null;
    }

    type CheckpointTxOutcome =
      | { readonly kind: "result"; readonly value: SaveRecoveryCheckpointResult }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: CheckpointTxOutcome = this.#core.db.transaction(() => {
      if (!this.#hasRecoveryCheckpointsTable()) {
        return {
          kind: "throw",
          error: new StoreError(
            "CHECKPOINT_TABLE_MISSING",
            "recovery_checkpoints table is missing; run migrations before recording checkpoints",
          ),
        };
      }

      const scope = this.#core.requireScope(input.projectId, input.scopeId);
      if (input.workspaceId !== undefined && input.workspaceId !== scope.workspaceId) {
        return {
          kind: "throw",
          error: new StoreError(
            "WORKSPACE_MISMATCH",
            `Checkpoint workspaceId "${sanitizeTerminalInline(input.workspaceId)}" does not match bound scope workspace "${scope.workspaceId}"`,
          ),
        };
      }
      const workspaceId = scope.workspaceId;

      const existingRow = this.#core.db.get(
        "SELECT * FROM recovery_checkpoints WHERE project_id = ? AND scope_id = ?",
        [input.projectId, input.scopeId],
      );
      const existing = existingRow ? mapCheckpointRow(existingRow) : undefined;

      if (input.expectedRevision !== undefined) {
        const currentRev = existing?.revision ?? null;
        if (currentRev !== input.expectedRevision && existing !== undefined) {
          return {
            kind: "result",
            value: { written: false, skippedReason: "superseded_concurrent", record: existing },
          };
        }
      }

      if (existing) {
        if (fieldwiseEqual(comparableFields(existing), comparableFields({
          ...existing,
          gitRef: sanitizedGitRef,
          gitHeadSha: input.gitHeadSha,
          branchReflogBirth: input.branchReflogBirth ?? null,
          branchReflogCount: input.branchReflogCount ?? null,
          dirtyCount: input.dirtyCount,
          worktreeFingerprint: input.worktreeFingerprint,
          stagedDiffDigest: input.stagedDiffDigest,
          dirtyPaths,
          inProgressTaskIds: input.inProgressTaskIds ?? [],
          lastVerifySummary,
          activeHandoffId: input.activeHandoffId ?? null,
          partial: input.partial ?? false,
          degradedReason,
        }))) {
          return {
            kind: "result",
            value: { written: false, skippedReason: "unchanged", record: existing },
          };
        }

        if (
          HOOK_CHECKPOINT_TRIGGER_SOURCES.includes(input.triggerSource) &&
          throttleMs > 0 &&
          existing.lastHookAt !== null
        ) {
          const lastHookMs = Date.parse(existing.lastHookAt);
          const elapsed = nowMs - lastHookMs;
          if (Number.isFinite(lastHookMs) && elapsed >= 0 && elapsed < throttleMs) {
            return {
              kind: "result",
              value: { written: false, skippedReason: "throttled", record: existing },
            };
          }
        }
      }

      const triggerValidate = scanFieldsForSecrets({
        triggerSource: input.triggerSource,
        rawGitRef,
        gitRef: sanitizedGitRef,
        gitHeadSha: input.gitHeadSha,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(dirtyPaths.length > 0 ? { dirtyPaths: dirtyPaths.join("\n") } : {}),
        ...(degradedReason !== null ? { degradedReason } : {}),
      });
      if (triggerValidate.length > 0) {
        return {
          kind: "throw",
          error: new StoreError(
            "CHECKPOINT_SECRET_BLOCKED",
            "Recovery checkpoint blocked: unredactable secret-like content in identity fields",
          ),
        };
      }

      const checkpointId = existing?.checkpointId ?? `chk_${randomUUID()}`;
      const revision = existing ? existing.revision + 1 : 1;
      const lastHookAt = HOOK_CHECKPOINT_TRIGGER_SOURCES.includes(input.triggerSource)
        ? nowIso
        : (existing?.lastHookAt ?? null);
      const createdAt = existing?.createdAt ?? nowIso;
      const dirtyPathsJson = JSON.stringify(dirtyPaths);
      const inProgressTaskIdsJson = JSON.stringify(input.inProgressTaskIds ?? []);
      const lastVerifySummaryJson = lastVerifySummary ? JSON.stringify(lastVerifySummary) : null;
      const partial = input.partial ?? false;
      const activeHandoffId = input.activeHandoffId ?? null;
      const branchReflogBirth = input.branchReflogBirth ?? null;
      const branchReflogCount = input.branchReflogCount ?? null;
      const contentHash = computeCheckpointContentHash({
        checkpointId,
        workspaceId,
        projectId: input.projectId,
        scopeId: input.scopeId,
        triggerSource: input.triggerSource,
        gitRef: sanitizedGitRef,
        gitHeadSha: input.gitHeadSha,
        branchReflogBirth,
        branchReflogCount,
        dirtyCount: input.dirtyCount,
        worktreeFingerprint: input.worktreeFingerprint,
        stagedDiffDigest: input.stagedDiffDigest,
        dirtyPaths,
        inProgressTaskIds: input.inProgressTaskIds ?? [],
        lastVerifySummary,
        activeHandoffId,
        partial,
        degradedReason,
        revision,
        lastHookAt,
      });

      if (existing) {
        const updateRes = this.#core.db.run(
          `UPDATE recovery_checkpoints
           SET trigger_source = ?, git_ref = ?, git_head_sha = ?, branch_reflog_birth = ?,
               branch_reflog_count = ?, dirty_count = ?, worktree_fingerprint = ?,
               staged_diff_digest = ?, dirty_paths_json = ?, in_progress_task_ids_json = ?,
               last_verify_summary_json = ?, active_handoff_id = ?, partial = ?,
               degraded_reason = ?, revision = ?, schema_version = ?, content_hash = ?,
               last_hook_at = ?, updated_at = ?
           WHERE checkpoint_id = ? AND project_id = ? AND scope_id = ? AND revision = ?`,
          [
            input.triggerSource,
            sanitizedGitRef,
            input.gitHeadSha,
            branchReflogBirth,
            branchReflogCount,
            input.dirtyCount,
            input.worktreeFingerprint,
            input.stagedDiffDigest,
            dirtyPathsJson,
            inProgressTaskIdsJson,
            lastVerifySummaryJson,
            activeHandoffId,
            partial ? 1 : 0,
            degradedReason,
            revision,
            SCHEMA_VERSION,
            contentHash,
            lastHookAt,
            nowIso,
            checkpointId,
            input.projectId,
            input.scopeId,
            existing.revision,
          ],
        );
        if (updateRes.changes !== 1) {
          return {
            kind: "throw",
            error: new RevisionConflictError(checkpointId, existing.revision, existing.revision),
          };
        }
      } else {
        this.#core.db.run(
          `INSERT INTO recovery_checkpoints (
             checkpoint_id, workspace_id, project_id, scope_id, trigger_source,
             git_ref, git_head_sha, branch_reflog_birth, branch_reflog_count,
             dirty_count, worktree_fingerprint, staged_diff_digest,
             dirty_paths_json, in_progress_task_ids_json, last_verify_summary_json,
             active_handoff_id, partial, degraded_reason,
             revision, schema_version, content_hash, last_hook_at, created_at, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            checkpointId,
            workspaceId,
            input.projectId,
            input.scopeId,
            input.triggerSource,
            sanitizedGitRef,
            input.gitHeadSha,
            branchReflogBirth,
            branchReflogCount,
            input.dirtyCount,
            input.worktreeFingerprint,
            input.stagedDiffDigest,
            dirtyPathsJson,
            inProgressTaskIdsJson,
            lastVerifySummaryJson,
            activeHandoffId,
            partial ? 1 : 0,
            degradedReason,
            revision,
            SCHEMA_VERSION,
            contentHash,
            lastHookAt,
            createdAt,
            nowIso,
          ],
        );
      }

      const record: RecoveryCheckpointRecord = {
        checkpointId,
        workspaceId,
        projectId: input.projectId,
        scopeId: input.scopeId,
        triggerSource: input.triggerSource,
        gitRef: sanitizedGitRef,
        gitHeadSha: input.gitHeadSha,
        branchReflogBirth,
        branchReflogCount,
        dirtyCount: input.dirtyCount,
        worktreeFingerprint: input.worktreeFingerprint,
        stagedDiffDigest: input.stagedDiffDigest,
        dirtyPaths,
        inProgressTaskIds: input.inProgressTaskIds ?? [],
        lastVerifySummary,
        activeHandoffId,
        partial,
        degradedReason,
        revision,
        schemaVersion: SCHEMA_VERSION,
        contentHash,
        lastHookAt,
        createdAt,
        updatedAt: nowIso,
      };

      this.#core.appendEvent({
        workspaceId,
        projectId: input.projectId,
        scopeId: input.scopeId,
        entityType: "checkpoint",
        entityId: checkpointId,
        entityRevision: revision,
        eventType: "checkpoint.recorded",
        actor: input.actor,
        idempotencyKey: null,
        requestFingerprint: null,
        before: existing ?? null,
        after: record,
        payload: {
          trigger_source: input.triggerSource,
          dirty_count: input.dirtyCount,
          partial,
          ...(input.inProgressTaskIds && input.inProgressTaskIds.length > 0
            ? { in_progress_count: input.inProgressTaskIds.length }
            : {}),
        },
        now: nowIso,
      });

      return { kind: "result", value: { written: true, record } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }
}
