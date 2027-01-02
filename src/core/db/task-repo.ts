import { randomUUID } from "node:crypto";

import { SecurityGateError, scanFieldsForSecrets } from "../../security/index.js";
import {
  VERIFICATION_GATE_ERROR_CODES,
  VerificationGateError,
  parseVerificationEvidenceStrict,
  validateAcceptanceCommand,
  validateAllowedProtectedPaths,
  validateBaselineGitHeadSha,
  validateEntityId,
  validateMaxVerifyAttempts,
  validateVerificationTimestamp,
  validateVerifySeed,
  type VerificationEvidence,
  type VerificationGateErrorCode,
} from "../verify/policy.js";
import type { StoreCore } from "./audit-repo.js";
import {
  IdempotencyConflictError,
  RevisionConflictError,
  StoreError,
  TaskClaimConflictError,
} from "./errors.js";
import { SCHEMA_VERSION } from "./migrations.js";
import {
  actorFingerprint,
  computeTaskContentHash,
  mapAuditEventRow,
  mapTaskRow,
  normalizeIdempotencyKey,
  sanitizeActorForBlockedAudit,
  sanitizeBlockedEntityId,
  sha256Hex,
  stableJson,
} from "./store-helpers.js";
import type {
  ActorContext,
  ClaimTaskInput,
  ClaimTaskVerificationExecutionInput,
  ClaimTaskVerificationExecutionResult,
  CancelTaskInput,
  CompleteTaskInput,
  CreateTaskInput,
  MutationResult,
  RecordTaskVerificationInput,
  SetTaskAcceptancePolicyInput,
  TaskRecord,
  UpdateTaskInput,
} from "./types.js";

function normalizeTaskAdrRefInput(raw: string | null | undefined): string | null | undefined {
  if (raw === undefined) {
    return undefined;
  }
  if (raw === null) {
    return null;
  }
  if (typeof raw !== "string") {
    throw new StoreError("INVALID_TASK", "ADR reference must be a string or null");
  }
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function assertSafeAdrRefShape(adrRef: string): void {
  if (
    adrRef.includes("\0") ||
    adrRef.includes("\\") ||
    adrRef.startsWith("/") ||
    /^[a-zA-Z]:/.test(adrRef)
  ) {
    throw new StoreError(
      "INVALID_TASK",
      "ADR reference must be a repository-relative POSIX path without traversal segments",
    );
  }
  const segments = adrRef.split("/");
  if (segments.some((seg) => seg.length === 0 || seg === "." || seg === "..")) {
    throw new StoreError(
      "INVALID_TASK",
      "ADR reference must be a repository-relative POSIX path without traversal segments",
    );
  }
}

function policyHashFields(task: {
  readonly maxVerifyAttempts: number | null;
  readonly baselineGitHeadSha: string | null;
  readonly allowedProtectedPaths: readonly string[];
}): {
  readonly maxVerifyAttempts?: number;
  readonly baselineGitHeadSha?: string;
  readonly allowedProtectedPathsJson?: string;
} {
  return {
    ...(task.maxVerifyAttempts !== null ? { maxVerifyAttempts: task.maxVerifyAttempts } : {}),
    ...(task.baselineGitHeadSha !== null ? { baselineGitHeadSha: task.baselineGitHeadSha } : {}),
    ...(task.allowedProtectedPaths.length > 0
      ? { allowedProtectedPathsJson: JSON.stringify(task.allowedProtectedPaths) }
      : {}),
  };
}

/**
 * Normalizes historical pre-v8 `audit_events.after_json` task snapshots on idempotent
 * replay so callers always observe the current v8 `TaskRecord` contract without mutating
 * append-only audit history.
 */
function normalizeReplayedTaskRecord(
  replay: MutationResult<TaskRecord>,
): MutationResult<TaskRecord> {
  const raw = replay.record as Partial<TaskRecord>;
  return {
    ...replay,
    record: {
      ...replay.record,
      maxVerifyAttempts: raw.maxVerifyAttempts ?? null,
      baselineGitHeadSha: raw.baselineGitHeadSha ?? null,
      allowedProtectedPaths: Array.isArray(raw.allowedProtectedPaths)
        ? [...raw.allowedProtectedPaths]
        : [],
      adrRef: raw.adrRef ?? null,
    },
  };
}

export class TaskRepository {
  readonly #core: StoreCore;

  constructor(core: StoreCore) {
    this.#core = core;
  }

  /**
   * Counts prior verification runs for the exact (contentTreeDigest, commandVersionDigest)
   * snapshot from the append-only `audit_events` log so suspend/resume/re-claim cannot
   * reset attempt counts on an unchanged tree.
   */
  #countSnapshotVerificationAttempts(
    projectId: string,
    taskId: string,
    contentTreeDigest: string,
    commandVersionDigest: string,
  ): number {
    const rows = this.#core.db.all<{ payload_json: string }>(
      `SELECT payload_json FROM audit_events
       WHERE project_id = ?
         AND entity_type = 'task'
         AND entity_id = ?
         AND event_type IN ('task.verified_passed', 'task.verified_failed')`,
      [projectId, taskId],
    );
    let count = 0;
    for (const row of rows) {
      try {
        const payload = JSON.parse(row.payload_json) as {
          contentTreeDigest?: unknown;
          commandVersionDigest?: unknown;
        };
        if (
          payload.contentTreeDigest === contentTreeDigest &&
          payload.commandVersionDigest === commandVersionDigest
        ) {
          count += 1;
        }
      } catch {
        // Ignore malformed legacy payload JSON.
      }
    }
    return count;
  }

  createTask(input: CreateTaskInput): MutationResult<TaskRecord> {
    if (input.taskId !== undefined) {
      validateEntityId(input.taskId, "taskId");
    }
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const priority = input.priority ?? "P1";
    const rawAcceptanceCommand = input.acceptanceCommand ?? null;
    const rawMaxVerifyAttempts = input.maxVerifyAttempts ?? null;
    const rawBaselineGitHeadSha = input.baselineGitHeadSha ?? null;
    const rawDefaultBaselineGitHeadSha = input.defaultBaselineGitHeadSha ?? null;
    const rawAllowedProtectedPaths = input.allowedProtectedPaths ?? [];
    const discoveredFromTaskId = input.discoveredFromTaskId ?? null;
    const adrRef = input.adrRef?.trim() ? input.adrRef.trim() : null;
    if (
      (rawAcceptanceCommand !== null ||
        rawMaxVerifyAttempts !== null ||
        rawAllowedProtectedPaths.length > 0 ||
        rawBaselineGitHeadSha !== null ||
        rawDefaultBaselineGitHeadSha !== null) &&
      input.actor.actorType !== "human"
    ) {
      throw new StoreError(
        "UNTRUSTED_ACCEPTANCE_POLICY",
        `Only human-verified policy may set acceptanceCommand, maxVerifyAttempts, baselineGitHeadSha, or allowedProtectedPaths on task creation (actorType=${input.actor.actorType})`,
      );
    }
    const trimmedRawAcceptance =
      typeof rawAcceptanceCommand === "string" ? rawAcceptanceCommand.trim() : rawAcceptanceCommand;
    const trimmedRawBaseline =
      typeof rawBaselineGitHeadSha === "string" ? rawBaselineGitHeadSha.trim() : rawBaselineGitHeadSha;
    const fingerprint = sha256Hex({
      op: "createTask",
      taskId: input.taskId ?? null,
      workspaceId,
      projectId: input.projectId,
      scopeId: input.scopeId,
      title: input.title,
      priority,
      acceptanceCommand: trimmedRawAcceptance,
      ...(rawMaxVerifyAttempts !== null ? { maxVerifyAttempts: rawMaxVerifyAttempts } : {}),
      ...(trimmedRawBaseline !== null ? { baselineGitHeadSha: trimmedRawBaseline } : {}),
      ...(Array.isArray(rawAllowedProtectedPaths) && rawAllowedProtectedPaths.length > 0
        ? { allowedProtectedPaths: [...rawAllowedProtectedPaths] }
        : {}),
      discoveredFromTaskId,
      adrRef,
      actor: actorFingerprint(input.actor),
    });

    type TaskCreateOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<TaskRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TaskCreateOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: normalizeReplayedTaskRecord(replay) };
      }

      this.#core.requireScope(input.projectId, input.scopeId);
      if (discoveredFromTaskId) {
        this.#core.requireTaskInScope(input.projectId, input.scopeId, discoveredFromTaskId);
      }

      // Scan raw untrusted fields for secrets BEFORE field validation so secret material
      // is audited as `task.write_blocked_secret` and never echoed in validation errors (DEC-04).
      const rawAllowedPathStrings = Array.isArray(rawAllowedProtectedPaths)
        ? rawAllowedProtectedPaths.filter((p): p is string => typeof p === "string")
        : [];
      const taskSecrets = scanFieldsForSecrets({
        ...(input.taskId ? { taskId: input.taskId } : {}),
        title: input.title,
        ...(typeof rawAcceptanceCommand === "string"
          ? { acceptanceCommand: rawAcceptanceCommand }
          : {}),
        ...(typeof rawBaselineGitHeadSha === "string"
          ? { baselineGitHeadSha: rawBaselineGitHeadSha }
          : {}),
        ...(typeof rawDefaultBaselineGitHeadSha === "string"
          ? { defaultBaselineGitHeadSha: rawDefaultBaselineGitHeadSha }
          : {}),
        ...(rawAllowedPathStrings.length > 0
          ? { allowedProtectedPaths: rawAllowedPathStrings.join("\n") }
          : {}),
        ...(adrRef ? { adrRef } : {}),
        ...(discoveredFromTaskId ? { discoveredFromTaskId } : {}),
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (taskSecrets.length > 0) {
        const blockedNow = new Date().toISOString();
        this.#core.appendEvent({
          workspaceId,
          projectId: input.projectId,
          scopeId: input.scopeId,
          entityType: "task",
          entityId: sanitizeBlockedEntityId(input.taskId, "blocked_task"),
          entityRevision: 1,
          eventType: "task.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: taskSecrets,
          },
          now: blockedNow,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Task write blocked: high-confidence secret pattern detected (${taskSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: taskSecrets },
          ),
        };
      }

      const acceptanceCommand =
        rawAcceptanceCommand === null ? null : validateAcceptanceCommand(rawAcceptanceCommand);
      if (rawMaxVerifyAttempts !== null && acceptanceCommand === null) {
        throw new VerificationGateError(
          "MISSING_ACCEPTANCE_COMMAND",
          "maxVerifyAttempts requires an acceptanceCommand on task creation",
        );
      }
      if (
        Array.isArray(rawAllowedProtectedPaths) &&
        rawAllowedProtectedPaths.length > 0 &&
        acceptanceCommand === null
      ) {
        throw new VerificationGateError(
          "MISSING_ACCEPTANCE_COMMAND",
          "allowedProtectedPaths requires an acceptanceCommand on task creation",
        );
      }
      const maxVerifyAttempts =
        rawMaxVerifyAttempts === null ? null : validateMaxVerifyAttempts(rawMaxVerifyAttempts);
      const effectiveRawBaseline = rawBaselineGitHeadSha ?? rawDefaultBaselineGitHeadSha;
      const baselineGitHeadSha =
        effectiveRawBaseline === null ? null : validateBaselineGitHeadSha(effectiveRawBaseline);
      const allowedProtectedPaths =
        Array.isArray(rawAllowedProtectedPaths) && rawAllowedProtectedPaths.length === 0
          ? []
          : validateAllowedProtectedPaths(rawAllowedProtectedPaths);

      if (adrRef !== null) {
        assertSafeAdrRefShape(adrRef);
      }

      const taskId = input.taskId ?? `task_${randomUUID()}`;
      const now = new Date().toISOString();
      const contentHash = computeTaskContentHash({
        taskId,
        workspaceId,
        projectId: input.projectId,
        scopeId: input.scopeId,
        title: input.title,
        status: "ready",
        priority,
        claimedByActorId: null,
        acceptanceCommand,
        ...policyHashFields({ maxVerifyAttempts, baselineGitHeadSha, allowedProtectedPaths }),
        verificationEvidenceJson: null,
        resumeTrigger: null,
        discoveredFromTaskId,
        adrRef,
        revision: 1,
      });

      this.#core.db.run(
        `INSERT INTO tasks (
          task_id, workspace_id, project_id, scope_id, title, status, priority,
          claimed_by_actor_id, claimed_at, acceptance_command, max_verify_attempts,
          baseline_git_head_sha, allowed_protected_paths_json,
          verification_evidence_json, resume_trigger, discovered_from_task_id, adr_ref,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'ready', ?, NULL, NULL, ?, ?, ?, ?, NULL, NULL, ?, ?, 1, ?, ?, ?, ?)`,
        [
          taskId,
          workspaceId,
          input.projectId,
          input.scopeId,
          input.title,
          priority,
          acceptanceCommand,
          maxVerifyAttempts,
          baselineGitHeadSha,
          JSON.stringify(allowedProtectedPaths),
          discoveredFromTaskId,
          adrRef,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      const record = this.#core.requireTaskInScope(input.projectId, input.scopeId, taskId);
      const eventId = this.#core.appendEvent({
        workspaceId,
        projectId: record.projectId,
        scopeId: record.scopeId,
        entityType: "task",
        entityId: record.taskId,
        entityRevision: record.revision,
        eventType: "task.created",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: record,
        payload: {
          title: record.title,
          priority: record.priority,
          ...(record.maxVerifyAttempts !== null
            ? { maxVerifyAttempts: record.maxVerifyAttempts }
            : {}),
          ...(input.actor.actorType === "human" &&
          acceptanceCommand !== null &&
          input.policyManifestClosureDigest
            ? {
                policyClosureAnchorVersion: 1,
                policyManifestClosureDigest: input.policyManifestClosureDigest,
              }
            : {}),
        },
        now,
      });

      return { kind: "result", value: { record, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  claimTask(input: ClaimTaskInput): MutationResult<TaskRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const fingerprint = sha256Hex({
      op: "claimTask",
      projectId: input.projectId,
      scopeId: input.scopeId,
      taskId: input.taskId,
      expectedRevision: input.expectedRevision,
      actor: actorFingerprint(input.actor),
    });

    type ClaimOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<TaskRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: ClaimOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: normalizeReplayedTaskRecord(replay) };
      }

      const before = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);

      const claimSecrets = scanFieldsForSecrets({
        taskId: input.taskId,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (claimSecrets.length > 0) {
        this.#core.appendEvent({
          workspaceId: before.workspaceId,
          projectId: before.projectId,
          scopeId: before.scopeId,
          entityType: "task",
          entityId: sanitizeBlockedEntityId(before.taskId, "blocked_task"),
          entityRevision: before.revision,
          eventType: "task.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: claimSecrets,
          },
          now: new Date().toISOString(),
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Task claim blocked: high-confidence secret pattern detected (${claimSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: claimSecrets },
          ),
        };
      }

      if (before.status !== "ready") {
        throw new TaskClaimConflictError(before.taskId, before.status, before.claimedByActorId);
      }
      if (before.revision !== input.expectedRevision) {
        throw new RevisionConflictError(before.taskId, input.expectedRevision, before.revision);
      }

      const now = new Date().toISOString();
      const nextRevision = before.revision + 1;
      const contentHash = computeTaskContentHash({
        taskId: before.taskId,
        workspaceId: before.workspaceId,
        projectId: before.projectId,
        scopeId: before.scopeId,
        title: before.title,
        status: "in_progress",
        priority: before.priority,
        claimedByActorId: input.actor.actorId,
        acceptanceCommand: before.acceptanceCommand,
        ...policyHashFields(before),
        verificationEvidenceJson: before.verificationEvidenceJson,
        resumeTrigger: before.resumeTrigger,
        discoveredFromTaskId: before.discoveredFromTaskId,
        adrRef: before.adrRef,
        revision: nextRevision,
      });

      const updated = this.#core.db.run(
        `UPDATE tasks
         SET status = 'in_progress',
             claimed_by_actor_id = ?,
             claimed_at = ?,
             revision = ?,
             content_hash = ?,
             updated_at = ?
         WHERE task_id = ?
           AND project_id = ?
           AND scope_id = ?
           AND status = 'ready'
           AND revision = ?`,
        [
          input.actor.actorId,
          now,
          nextRevision,
          contentHash,
          now,
          before.taskId,
          before.projectId,
          before.scopeId,
          input.expectedRevision,
        ],
      );

      if (updated.changes !== 1) {
        const latest = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        if (latest.status !== "ready") {
          throw new TaskClaimConflictError(latest.taskId, latest.status, latest.claimedByActorId);
        }
        throw new RevisionConflictError(latest.taskId, input.expectedRevision, latest.revision);
      }

      const after = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#core.appendEvent({
        workspaceId: after.workspaceId,
        projectId: after.projectId,
        scopeId: after.scopeId,
        entityType: "task",
        entityId: after.taskId,
        entityRevision: after.revision,
        eventType: "task.claimed",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before,
        after,
        payload: { claimedByActorId: input.actor.actorId },
        now,
      });

      return { kind: "result", value: { record: after, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  updateTask(input: UpdateTaskInput): MutationResult<TaskRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    if (
      input.status !== undefined &&
      input.status !== "ready" &&
      input.status !== "suspended"
    ) {
      const guidance =
        (input.status as string) === "archived"
          ? 'updateTask does not allow status "archived"; use cancelTask with an explicit reason'
          : `updateTask does not allow status "${String(input.status)}"; completion requires verified transition`;
      throw new StoreError("INVALID_STATUS_TRANSITION", guidance);
    }

    const normalizedAdrInput = normalizeTaskAdrRefInput(input.adrRef);

    const fingerprint = sha256Hex({
      op: "updateTask",
      projectId: input.projectId,
      scopeId: input.scopeId,
      taskId: input.taskId,
      expectedRevision: input.expectedRevision,
      title: input.title,
      priority: input.priority,
      ...(normalizedAdrInput !== undefined ? { adrRef: normalizedAdrInput } : {}),
      status: input.status,
      resumeTrigger: input.resumeTrigger,
      actor: actorFingerprint(input.actor),
    });

    type TaskUpdateOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<TaskRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TaskUpdateOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: normalizeReplayedTaskRecord(replay) };
      }

      const before = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      if (before.status === "done" || before.status === "archived") {
        throw new StoreError(
          "INVALID_STATUS_TRANSITION",
          `Task ${before.taskId} is in terminal state "${before.status}" and cannot be modified via updateTask`,
        );
      }
      if (before.revision !== input.expectedRevision) {
        throw new RevisionConflictError(before.taskId, input.expectedRevision, before.revision);
      }
      if (before.status === "in_progress" && input.status === "ready") {
        throw new StoreError(
          "INVALID_STATUS_TRANSITION",
          `Task ${before.taskId} must be suspended or completed before transitioning from in_progress`,
        );
      }

      const title = input.title ?? before.title;
      const priority = input.priority ?? before.priority;
      const adrRef = normalizedAdrInput === undefined ? before.adrRef : normalizedAdrInput;
      const status = input.status ?? before.status;
      const resumeTrigger =
        input.resumeTrigger === undefined ? before.resumeTrigger : input.resumeTrigger;

      const taskUpdateSecrets = scanFieldsForSecrets({
        title,
        ...(adrRef !== null ? { adrRef } : {}),
        ...(resumeTrigger ? { resumeTrigger } : {}),
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (taskUpdateSecrets.length > 0) {
        const blockedNow = new Date().toISOString();
        this.#core.appendEvent({
          workspaceId: before.workspaceId,
          projectId: before.projectId,
          scopeId: before.scopeId,
          entityType: "task",
          entityId: sanitizeBlockedEntityId(before.taskId, "blocked_task"),
          entityRevision: before.revision,
          eventType: "task.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: taskUpdateSecrets,
          },
          now: blockedNow,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Task update blocked: high-confidence secret pattern detected (${taskUpdateSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: taskUpdateSecrets },
          ),
        };
      }

      if (normalizedAdrInput !== undefined && normalizedAdrInput !== null) {
        assertSafeAdrRefShape(normalizedAdrInput);
        input.validateAdrRef?.(normalizedAdrInput);
      }

      const resuming = before.status === "suspended" && input.status === "ready";
      const claimedByActorId = resuming ? null : before.claimedByActorId;
      const claimedAt = resuming ? null : before.claimedAt;
      const verificationEvidenceJson = resuming ? null : before.verificationEvidenceJson;

      const now = new Date().toISOString();
      const nextRevision = before.revision + 1;
      const contentHash = computeTaskContentHash({
        taskId: before.taskId,
        workspaceId: before.workspaceId,
        projectId: before.projectId,
        scopeId: before.scopeId,
        title,
        status,
        priority,
        claimedByActorId,
        acceptanceCommand: before.acceptanceCommand,
        ...policyHashFields(before),
        verificationEvidenceJson,
        resumeTrigger,
        discoveredFromTaskId: before.discoveredFromTaskId,
        adrRef,
        revision: nextRevision,
      });

      const updated = this.#core.db.run(
        `UPDATE tasks
         SET title = ?,
             priority = ?,
             status = ?,
             claimed_by_actor_id = ?,
             claimed_at = ?,
             verification_evidence_json = ?,
             resume_trigger = ?,
             adr_ref = ?,
             revision = ?,
             content_hash = ?,
             updated_at = ?
         WHERE task_id = ?
           AND project_id = ?
           AND scope_id = ?
           AND revision = ?`,
        [
          title,
          priority,
          status,
          claimedByActorId,
          claimedAt,
          verificationEvidenceJson,
          resumeTrigger,
          adrRef,
          nextRevision,
          contentHash,
          now,
          before.taskId,
          before.projectId,
          before.scopeId,
          input.expectedRevision,
        ],
      );

      if (updated.changes !== 1) {
        const latest = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        throw new RevisionConflictError(latest.taskId, input.expectedRevision, latest.revision);
      }

      const after = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#core.appendEvent({
        workspaceId: after.workspaceId,
        projectId: after.projectId,
        scopeId: after.scopeId,
        entityType: "task",
        entityId: after.taskId,
        entityRevision: after.revision,
        eventType: "task.updated",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before,
        after,
        payload: { title, priority, status, adrRef },
        now,
      });

      return { kind: "result", value: { record: after, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  cancelTask(input: CancelTaskInput): MutationResult<TaskRecord> {
    if (typeof input.reason !== "string") {
      throw new StoreError("INVALID_TASK", "Cancellation reason must be a string containing 1..500 characters");
    }
    const reason = input.reason.trim();
    if (!reason || reason.length > 500) {
      throw new StoreError("INVALID_TASK", "Cancellation reason must contain 1..500 characters");
    }
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const fingerprint = sha256Hex({ op: "cancelTask", projectId: input.projectId, scopeId: input.scopeId, taskId: input.taskId, expectedRevision: input.expectedRevision, reason, actor: actorFingerprint(input.actor) });
    type Outcome = { kind: "result"; value: MutationResult<TaskRecord> } | { kind: "throw"; error: Error };
    const outcome: Outcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) return { kind: "result", value: normalizeReplayedTaskRecord(replay) };
      const before = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      if (before.revision !== input.expectedRevision) throw new RevisionConflictError(before.taskId, input.expectedRevision, before.revision);
      const secrets = scanFieldsForSecrets({ reason, actorId: input.actor.actorId, sourceOrigin: input.actor.sourceOrigin, ...(idempotencyKey ? { idempotencyKey } : {}) });
      if (secrets.length) {
        this.#core.appendEvent({
          workspaceId: before.workspaceId, projectId: before.projectId, scopeId: before.scopeId,
          entityType: "task", entityId: sanitizeBlockedEntityId(before.taskId, "blocked_task"),
          entityRevision: before.revision, eventType: "task.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor), idempotencyKey: null, requestFingerprint: null,
          before: null, after: null,
          payload: { blocked: true, verdict: "deny", reasonCode: "SECRET_DETECTED", findings: secrets },
          now: new Date().toISOString(),
        });
        return { kind: "throw", error: new SecurityGateError("SECRET_DETECTED", "Task cancellation blocked: high-confidence secret detected.", { findings: secrets }) };
      }
      if (before.status === "in_progress") {
        throw new StoreError(
          "INVALID_STATUS_TRANSITION",
          `Cannot cancel task ${before.taskId} while in_progress; suspend it first.`,
        );
      }
      if (before.status !== "ready" && before.status !== "suspended") {
        throw new StoreError(
          "INVALID_STATUS_TRANSITION",
          `Task ${before.taskId} is in terminal state "${before.status}" and cannot be cancelled.`,
        );
      }
      const revision = before.revision + 1;
      const contentHash = computeTaskContentHash({
        taskId: before.taskId, workspaceId: before.workspaceId, projectId: before.projectId, scopeId: before.scopeId,
        title: before.title, status: "archived", priority: before.priority, claimedByActorId: before.claimedByActorId,
        acceptanceCommand: before.acceptanceCommand,
        ...policyHashFields(before),
        verificationEvidenceJson: before.verificationEvidenceJson, resumeTrigger: before.resumeTrigger,
        discoveredFromTaskId: before.discoveredFromTaskId, adrRef: before.adrRef, revision,
      });
      const now = new Date().toISOString();
      const updated = this.#core.db.run(
        "UPDATE tasks SET status = 'archived', revision = ?, content_hash = ?, updated_at = ? WHERE task_id = ? AND project_id = ? AND scope_id = ? AND revision = ?",
        [revision, contentHash, now, before.taskId, before.projectId, before.scopeId, input.expectedRevision],
      );
      if (updated.changes !== 1) {
        const latest = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        throw new RevisionConflictError(latest.taskId, input.expectedRevision, latest.revision);
      }
      const after = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#core.appendEvent({
        workspaceId: after.workspaceId, projectId: after.projectId, scopeId: after.scopeId,
        entityType: "task", entityId: after.taskId, entityRevision: after.revision,
        eventType: "task.cancelled", actor: input.actor, idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null, before, after,
        payload: { previousStatus: before.status, status: "archived", reason }, now,
      });
      return { kind: "result", value: { record: after, eventId, replayed: false } };
    });
    if (outcome.kind === "throw") throw outcome.error;
    return outcome.value;
  }

  /**
   * Returns the latest `audit_events.seq` for any verification lifecycle event on this task
   * (`task.verify_claimed`, `task.verified_passed`, `task.verified_failed`), or `0` if none.
   */
  getLatestTaskVerifyAuditSeq(projectId: string, scopeId: string, taskId: string): number {
    const row = this.#core.db.get<{ readonly seq: number }>(
      `SELECT seq
       FROM audit_events
       WHERE project_id = ?
         AND scope_id = ?
         AND entity_type = 'task'
         AND entity_id = ?
         AND event_type IN ('task.verify_claimed', 'task.verified_passed', 'task.verified_failed')
       ORDER BY seq DESC
       LIMIT 1`,
      [projectId, scopeId, taskId],
    );
    return row ? Number(row.seq) : 0;
  }

  /**
   * Atomically reserves a pre-execution verification slot inside a short `BEGIN IMMEDIATE`
   * transaction using the existing `audit_events.idempotency_key` UNIQUE constraint (zero
   * schema migration). Releases the SQLite write lock BEFORE spawning the acceptance child
   * process so concurrent duplicate keys fail closed without ever running the command twice,
   * and crashes leave an immutable claim event that fails closed instead of auto-retrying.
   */
  claimTaskVerificationExecution(
    input: ClaimTaskVerificationExecutionInput,
  ): ClaimTaskVerificationExecutionResult {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    if (!idempotencyKey) {
      throw new StoreError(
        "INVALID_IDEMPOTENCY_KEY",
        "Verification claim requires a non-empty idempotencyKey",
      );
    }
    if (idempotencyKey.startsWith("verify-claim:")) {
      throw new StoreError(
        "INVALID_IDEMPOTENCY_KEY",
        'Idempotency key prefix "verify-claim:" is reserved for internal verification claims',
      );
    }
    const normalizedSeed =
      input.seed !== undefined && input.seed !== null ? validateVerifySeed(input.seed) : null;
    const normalizedDirtyPaths = [...input.allowDirtyProtectedPaths].sort((a, b) =>
      a < b ? -1 : a > b ? 1 : 0,
    );

    // Scan secrets before any DB lookup or error echo that could surface untrusted key bytes.
    const claimSecrets = scanFieldsForSecrets({
      ...(normalizedSeed !== null ? { seed: normalizedSeed } : {}),
      actorId: input.actor.actorId,
      sourceOrigin: input.actor.sourceOrigin,
      idempotencyKey,
    });
    if (claimSecrets.length > 0) {
      throw new SecurityGateError(
        "SECRET_DETECTED",
        `Verification claim blocked: high-confidence secret pattern detected (${claimSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
        { findings: claimSecrets },
      );
    }

    const claimKey = `verify-claim:${sha256Hex({ kind: "verify_claim_v1", idempotencyKey })}`;

    return this.#core.db.transaction(() => {
      const existingDoneRow = this.#core.db.get<Record<string, unknown>>(
        "SELECT * FROM audit_events WHERE idempotency_key = ?",
        [idempotencyKey],
      );
      const existingClaimRow = this.#core.db.get<Record<string, unknown>>(
        "SELECT * FROM audit_events WHERE idempotency_key = ?",
        [claimKey],
      );

      if (existingDoneRow) {
        const doneEvent = mapAuditEventRow(existingDoneRow);
        const isMatchingTaskVerify =
          doneEvent.entityType === "task" &&
          doneEvent.projectId === input.projectId &&
          doneEvent.scopeId === input.scopeId &&
          doneEvent.entityId === input.taskId &&
          (doneEvent.eventType === "task.verified_passed" ||
            doneEvent.eventType === "task.verified_failed");
        if (!isMatchingTaskVerify) {
          throw new IdempotencyConflictError(idempotencyKey);
        }

        const currentTask = this.getTask(input.projectId, input.scopeId, input.taskId);
        const doneBefore = doneEvent.beforeJson
          ? (JSON.parse(doneEvent.beforeJson) as {
              readonly revision?: unknown;
              readonly acceptanceCommand?: unknown;
              readonly baselineGitHeadSha?: unknown;
            })
          : null;
        // Hash the LIVE task policy (acceptanceCommand + baselineGitHeadSha), never self-referential
        // doneBefore fields, so policy mutations invalidate historical replays with IdempotencyConflictError.
        const liveAcceptanceCommand = currentTask?.acceptanceCommand ?? null;
        const liveBaselineGitHeadSha = currentTask?.baselineGitHeadSha ?? null;
        const liveMaxVerifyAttempts = currentTask?.maxVerifyAttempts ?? null;
        const requestFingerprint = sha256Hex({
          op: "claimTaskVerificationExecution",
          projectId: input.projectId,
          scopeId: input.scopeId,
          taskId: input.taskId,
          acceptanceCommand: liveAcceptanceCommand,
          baselineGitHeadSha: liveBaselineGitHeadSha,
          maxVerifyAttempts: liveMaxVerifyAttempts,
          allowDirtyProtectedPaths: normalizedDirtyPaths,
          seed: normalizedSeed,
          isolatedWorktree: input.isolatedWorktree,
          actor: actorFingerprint(input.actor),
        });

        if (existingClaimRow) {
          const claimEvent = mapAuditEventRow(existingClaimRow);
          if (claimEvent.requestFingerprint !== requestFingerprint) {
            throw new IdempotencyConflictError(idempotencyKey);
          }
          if (input.explicitExpectedRevision) {
            const claimPayload = JSON.parse(claimEvent.payloadJson) as {
              readonly expectedRevision?: unknown;
            };
            if (claimPayload.expectedRevision !== input.expectedRevision) {
              throw new IdempotencyConflictError(idempotencyKey);
            }
          }
        } else {
          // Compatibility check for historical verify events created before claim reservation existed.
          if (
            input.explicitExpectedRevision &&
            doneBefore &&
            typeof doneBefore.revision === "number" &&
            doneBefore.revision !== input.expectedRevision
          ) {
            throw new IdempotencyConflictError(idempotencyKey);
          }
          if (
            doneEvent.actorType !== input.actor.actorType ||
            doneEvent.actorId !== input.actor.actorId ||
            doneEvent.sourceOrigin !== input.actor.sourceOrigin
          ) {
            throw new IdempotencyConflictError(idempotencyKey);
          }
        if (doneBefore) {
          const doneBeforeMax = (doneBefore as { readonly maxVerifyAttempts?: unknown })
            .maxVerifyAttempts;
          if (
            (typeof doneBefore.acceptanceCommand === "string" &&
              doneBefore.acceptanceCommand !== liveAcceptanceCommand) ||
            (doneBefore.baselineGitHeadSha !== undefined &&
              doneBefore.baselineGitHeadSha !== liveBaselineGitHeadSha) ||
            (doneBeforeMax !== undefined && doneBeforeMax !== liveMaxVerifyAttempts)
          ) {
            throw new IdempotencyConflictError(idempotencyKey);
          }
        }
          if (doneEvent.afterJson) {
            const doneAfter = JSON.parse(doneEvent.afterJson) as TaskRecord;
            const parsedEv = doneAfter.verificationEvidenceJson
              ? parseVerificationEvidenceStrict(doneAfter.verificationEvidenceJson)
              : null;
            if (parsedEv) {
              const evSeed = parsedEv.seed ?? null;
              const evIso = parsedEv.isolatedWorktree === true;
              const evDirtyPaths = [...(parsedEv.allowDirtyProtectedPaths ?? [])].sort((a, b) =>
                a < b ? -1 : a > b ? 1 : 0,
              );
              if (
                evSeed !== normalizedSeed ||
                evIso !== input.isolatedWorktree ||
                stableJson(evDirtyPaths) !== stableJson(normalizedDirtyPaths)
              ) {
                throw new IdempotencyConflictError(idempotencyKey);
              }
            }
          }
        }

        if (!doneEvent.afterJson) {
          throw new StoreError(
            "CORRUPT_IDEMPOTENT_EVENT",
            `Idempotent verification event ${doneEvent.eventId} is missing after_json snapshot`,
          );
        }
        return {
          kind: "replayed",
          result: normalizeReplayedTaskRecord({
            record: JSON.parse(doneEvent.afterJson) as TaskRecord,
            eventId: doneEvent.eventId,
            replayed: true,
          }),
        };
      }

      if (existingClaimRow) {
        const claimEvent = mapAuditEventRow(existingClaimRow);
        const sameTargetClaim =
          claimEvent.entityType === "task" &&
          claimEvent.projectId === input.projectId &&
          claimEvent.scopeId === input.scopeId &&
          claimEvent.entityId === input.taskId &&
          claimEvent.eventType === "task.verify_claimed";
        if (!sameTargetClaim) {
          throw new IdempotencyConflictError(idempotencyKey);
        }
        throw new StoreError(
          "VERIFICATION_IDEMPOTENCY_IN_FLIGHT",
          `Verification idempotency key is already reserved by in-flight or interrupted run ${claimEvent.eventId} (task=${claimEvent.entityId}). Refusing to execute command twice; inspect the working tree and re-run with a fresh idempotency key if safe.`,
        );
      }

      const before = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      if (before.status !== "in_progress") {
        throw new StoreError(
          "INVALID_STATUS_TRANSITION",
          `Task ${before.taskId} must be in_progress before running verify (current="${before.status}")`,
        );
      }
      if (before.revision !== input.expectedRevision) {
        throw new RevisionConflictError(before.taskId, input.expectedRevision, before.revision);
      }
      if (!before.acceptanceCommand) {
        throw new VerificationGateError(
          "MISSING_ACCEPTANCE_COMMAND",
          `Task ${before.taskId} has no trusted acceptanceCommand configured`,
        );
      }

      if (input.dryRunLookupOnly === true) {
        return { kind: "available" };
      }

      const claimFingerprint = sha256Hex({
        op: "claimTaskVerificationExecution",
        projectId: input.projectId,
        scopeId: input.scopeId,
        taskId: input.taskId,
        acceptanceCommand: before.acceptanceCommand,
        baselineGitHeadSha: before.baselineGitHeadSha,
        maxVerifyAttempts: before.maxVerifyAttempts,
        allowDirtyProtectedPaths: normalizedDirtyPaths,
        seed: normalizedSeed,
        isolatedWorktree: input.isolatedWorktree,
        actor: actorFingerprint(input.actor),
      });

      const claimEventId = this.#core.appendEvent({
        workspaceId: before.workspaceId,
        projectId: before.projectId,
        scopeId: before.scopeId,
        entityType: "task",
        entityId: before.taskId,
        entityRevision: before.revision,
        eventType: "task.verify_claimed",
        actor: input.actor,
        idempotencyKey: claimKey,
        requestFingerprint: claimFingerprint,
        before: null,
        after: null,
        payload: {
          claimState: "in_flight",
          expectedRevision: input.expectedRevision,
          seed: normalizedSeed,
          ...(input.isolatedWorktree ? { isolatedWorktree: true } : {}),
        },
        now: new Date().toISOString(),
      });
      const inserted = this.#core.db.get<{ readonly seq: number }>(
        "SELECT seq FROM audit_events WHERE event_id = ?",
        [claimEventId],
      );
      return { kind: "claimed", claimEventId, claimSeq: inserted ? Number(inserted.seq) : 0 };
    });
  }

  /**
   * Records a terminal append-only `task.verify_aborted` audit event (without mutating `tasks`)
   * when a claimed verification finishes execution but cannot commit evidence (e.g. concurrent
   * RevisionConflictError). Pairs 1:1 with `claimEventId` so resolved aborts are distinguished
   * from unknown SIGKILL crash orphans while still preventing duplicate same-key re-execution.
   */
  recordTaskVerificationAborted(input: {
    readonly projectId: string;
    readonly scopeId: string;
    readonly taskId: string;
    readonly claimEventId: string;
    readonly reasonCode: string;
    readonly actor: ActorContext;
  }): string {
    return this.#core.db.transaction(() => {
      const task = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      return this.#core.appendEvent({
        workspaceId: task.workspaceId,
        projectId: task.projectId,
        scopeId: task.scopeId,
        entityType: "task",
        entityId: task.taskId,
        entityRevision: task.revision,
        eventType: "task.verify_aborted",
        actor: input.actor,
        idempotencyKey: null,
        requestFingerprint: null,
        before: null,
        after: null,
        payload: {
          claimEventId: input.claimEventId,
          reasonCode: input.reasonCode,
        },
        now: new Date().toISOString(),
      });
    });
  }

  /**
   * Persists content-tree and command-version-bound verification evidence onto an
   * `in_progress` task in the same transaction as its audit event.
   */
  recordTaskVerification(input: RecordTaskVerificationInput): MutationResult<TaskRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const normalizedSeed =
      input.evidence.seed !== undefined && input.evidence.seed !== null
        ? validateVerifySeed(input.evidence.seed)
        : null;
    const rawEvidenceJson = stableJson(input.evidence);
    const fingerprint = sha256Hex({
      op: "recordTaskVerification",
      projectId: input.projectId,
      scopeId: input.scopeId,
      taskId: input.taskId,
      expectedRevision: input.expectedRevision,
      evidenceJson: rawEvidenceJson,
      actor: actorFingerprint(input.actor),
    });

    type RecordVerifyOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<TaskRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: RecordVerifyOutcome = this.#core.db.transaction(() => {
      if (idempotencyKey) {
        if (idempotencyKey.startsWith("verify-claim:")) {
          return {
            kind: "throw",
            error: new StoreError(
              "INVALID_IDEMPOTENCY_KEY",
              'Idempotency key prefix "verify-claim:" is reserved for internal verification claims',
            ),
          };
        }
        const preKeySecrets = scanFieldsForSecrets({ idempotencyKey });
        if (preKeySecrets.length > 0) {
          return {
            kind: "throw",
            error: new SecurityGateError(
              "SECRET_DETECTED",
              `Verification write blocked: high-confidence secret pattern detected (${preKeySecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
              { findings: preKeySecrets },
            ),
          };
        }
      }
      const replay = this.#core.findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: normalizeReplayedTaskRecord(replay) };
      }

      const before = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      if (before.status !== "in_progress") {
        throw new StoreError(
          "INVALID_STATUS_TRANSITION",
          `Task ${before.taskId} must be in_progress to record verification (current=${before.status})`,
        );
      }
      if (before.revision !== input.expectedRevision) {
        throw new RevisionConflictError(before.taskId, input.expectedRevision, before.revision);
      }
      if (!before.acceptanceCommand) {
        throw new VerificationGateError(
          "MISSING_ACCEPTANCE_COMMAND",
          `Task ${before.taskId} has no trusted acceptanceCommand configured`,
        );
      }

      const ev = input.evidence;
      if (
        ev.taskId !== before.taskId ||
        ev.projectId !== before.projectId ||
        ev.scopeId !== before.scopeId ||
        ev.acceptanceCommand !== before.acceptanceCommand
      ) {
        throw new VerificationGateError(
          "INVALID_VERIFICATION_EVIDENCE",
          `Verification evidence metadata does not match task ${before.taskId}`,
        );
      }

      const verifySecrets = scanFieldsForSecrets({
        ...(normalizedSeed !== null ? { seed: normalizedSeed } : {}),
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (verifySecrets.length > 0) {
        this.#core.appendEvent({
          workspaceId: before.workspaceId,
          projectId: before.projectId,
          scopeId: before.scopeId,
          entityType: "task",
          entityId: sanitizeBlockedEntityId(before.taskId, "blocked_task"),
          entityRevision: before.revision,
          eventType: "task.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: verifySecrets,
          },
          now: new Date().toISOString(),
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Verification write blocked: high-confidence secret pattern detected (${verifySecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: verifySecrets },
          ),
        };
      }

      validateAcceptanceCommand(ev.acceptanceCommand);
      const nowMs = Date.now();
      validateVerificationTimestamp({
        verifiedAt: ev.verifiedAt,
        nowMs,
        notBeforeIso: before.claimedAt ?? before.createdAt,
      });

      const priorAttempts = this.#countSnapshotVerificationAttempts(
        before.projectId,
        before.taskId,
        ev.contentTreeDigest,
        ev.commandVersionDigest,
      );
      const attempts = priorAttempts + 1;
      const storedEvidence: VerificationEvidence = {
        ...ev,
        attempts,
        seed: normalizedSeed,
      };
      const evidenceJson = stableJson(storedEvidence);

      const now = new Date(nowMs).toISOString();
      const nextRevision = before.revision + 1;
      const contentHash = computeTaskContentHash({
        taskId: before.taskId,
        workspaceId: before.workspaceId,
        projectId: before.projectId,
        scopeId: before.scopeId,
        title: before.title,
        status: before.status,
        priority: before.priority,
        claimedByActorId: before.claimedByActorId,
        acceptanceCommand: before.acceptanceCommand,
        ...policyHashFields(before),
        verificationEvidenceJson: evidenceJson,
        resumeTrigger: before.resumeTrigger,
        discoveredFromTaskId: before.discoveredFromTaskId,
        adrRef: before.adrRef,
        revision: nextRevision,
      });

      const updated = this.#core.db.run(
        `UPDATE tasks
         SET verification_evidence_json = ?,
             revision = ?,
             content_hash = ?,
             updated_at = ?
         WHERE task_id = ?
           AND project_id = ?
           AND scope_id = ?
           AND status = 'in_progress'
           AND revision = ?`,
        [
          evidenceJson,
          nextRevision,
          contentHash,
          now,
          before.taskId,
          before.projectId,
          before.scopeId,
          input.expectedRevision,
        ],
      );

      if (updated.changes !== 1) {
        const latest = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        throw new RevisionConflictError(latest.taskId, input.expectedRevision, latest.revision);
      }

      const after = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#core.appendEvent({
        workspaceId: after.workspaceId,
        projectId: after.projectId,
        scopeId: after.scopeId,
        entityType: "task",
        entityId: after.taskId,
        entityRevision: after.revision,
        eventType: storedEvidence.passed ? "task.verified_passed" : "task.verified_failed",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before,
        after,
        payload: {
          passed: storedEvidence.passed,
          exitCode: storedEvidence.exitCode,
          gitHeadSha: storedEvidence.gitHeadSha,
          contentTreeDigest: storedEvidence.contentTreeDigest,
          commandVersionDigest: storedEvidence.commandVersionDigest,
          verifiedAt: storedEvidence.verifiedAt,
          attempts,
          seed: normalizedSeed,
          ...(storedEvidence.isolatedWorktree ? { isolatedWorktree: true } : {}),
          ...(input.startedAfterSeq !== undefined ? { startedAfterSeq: input.startedAfterSeq } : {}),
          ...(input.claimEventId !== undefined ? { claimEventId: input.claimEventId } : {}),
          ...(before.maxVerifyAttempts !== null
            ? { maxVerifyAttempts: before.maxVerifyAttempts }
            : {}),
        },
        now,
      });

      return { kind: "result", value: { record: after, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  /**
   * Dedicated human-verified policy path for attaching or updating a task's
   * trusted acceptance command (and optional maxVerifyAttempts). Always clears
   * any stale verification evidence and keeps `updateTask` strictly metadata-only.
   */
  setTaskAcceptancePolicy(input: SetTaskAcceptancePolicyInput): MutationResult<TaskRecord> {
    if (input.actor.actorType !== "human") {
      throw new StoreError(
        "UNTRUSTED_ACCEPTANCE_POLICY",
        `Only human-verified policy may set acceptanceCommand, maxVerifyAttempts, baselineGitHeadSha, or allowedProtectedPaths (actorType=${input.actor.actorType})`,
      );
    }

    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const rawAcceptanceCommand = input.acceptanceCommand;
    const rawMaxVerifyAttempts = input.maxVerifyAttempts;
    const rawBaselineGitHeadSha = input.baselineGitHeadSha;
    const rawAllowedProtectedPaths = input.allowedProtectedPaths;

    const buildFingerprint = (expectedRevision: number): string =>
      sha256Hex({
        op: "setTaskAcceptancePolicy",
        projectId: input.projectId,
        scopeId: input.scopeId,
        taskId: input.taskId,
        expectedRevision,
        acceptanceCommand: rawAcceptanceCommand,
        ...(rawMaxVerifyAttempts !== undefined ? { maxVerifyAttempts: rawMaxVerifyAttempts } : {}),
        ...(rawBaselineGitHeadSha !== undefined ? { baselineGitHeadSha: rawBaselineGitHeadSha } : {}),
        ...(rawAllowedProtectedPaths !== undefined
          ? { allowedProtectedPaths: [...rawAllowedProtectedPaths] }
          : {}),
        actor: actorFingerprint(input.actor),
      });

    type PolicyUpdateOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<TaskRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: PolicyUpdateOutcome = this.#core.db.transaction(() => {
      // Mirror the synchronous workflow's idempotent replay semantics ONLY when the caller
      // did not supply an explicit expectedRevision (never swallow explicit version conflicts).
      let effectiveExpectedRevision = input.expectedRevision;
      if (idempotencyKey && input.explicitExpectedRevision === false) {
        const priorRow = this.#core.db.get<{ before_json: string | null }>(
          `SELECT before_json FROM audit_events
           WHERE idempotency_key = ? AND project_id = ? AND scope_id = ?
             AND entity_type = 'task' AND entity_id = ? AND event_type = 'task.acceptance_policy_updated'
           ORDER BY seq ASC LIMIT 1`,
          [idempotencyKey, input.projectId, input.scopeId, input.taskId],
        );
        if (priorRow?.before_json) {
          try {
            const priorBefore = JSON.parse(priorRow.before_json) as { revision?: unknown } | null;
            if (priorBefore && typeof priorBefore.revision === "number") {
              effectiveExpectedRevision = priorBefore.revision;
            }
          } catch {
            // Fall back to the caller's expectedRevision.
          }
        }
      }
      const fingerprint = buildFingerprint(effectiveExpectedRevision);
      const replay = this.#core.findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: normalizeReplayedTaskRecord(replay) };
      }

      const before = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      if (before.status === "done" || before.status === "archived") {
        throw new StoreError(
          "INVALID_STATUS_TRANSITION",
          `Task ${before.taskId} is in terminal state "${before.status}" and cannot change acceptance policy`,
        );
      }
      if (before.revision !== effectiveExpectedRevision) {
        throw new RevisionConflictError(before.taskId, effectiveExpectedRevision, before.revision);
      }
      if (input.approvalRevision !== undefined && before.revision !== input.approvalRevision) {
        throw new RevisionConflictError(before.taskId, input.approvalRevision, before.revision);
      }

      // Scan secrets before command validation so untrusted input is never echoed in errors.
      const policySecrets = scanFieldsForSecrets({
        acceptanceCommand: rawAcceptanceCommand,
        ...(typeof rawBaselineGitHeadSha === "string"
          ? { baselineGitHeadSha: rawBaselineGitHeadSha }
          : {}),
        ...(typeof input.defaultBaselineGitHeadSha === "string"
          ? { defaultBaselineGitHeadSha: input.defaultBaselineGitHeadSha }
          : {}),
        ...(rawAllowedProtectedPaths && rawAllowedProtectedPaths.length > 0
          ? { allowedProtectedPaths: rawAllowedProtectedPaths.join("\n") }
          : {}),
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (policySecrets.length > 0) {
        const blockedNow = new Date().toISOString();
        this.#core.appendEvent({
          workspaceId: before.workspaceId,
          projectId: before.projectId,
          scopeId: before.scopeId,
          entityType: "task",
          entityId: sanitizeBlockedEntityId(before.taskId, "blocked_task"),
          entityRevision: before.revision,
          eventType: "task.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: policySecrets,
          },
          now: blockedNow,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Task acceptance policy blocked: high-confidence secret pattern detected (${policySecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: policySecrets },
          ),
        };
      }

      const acceptanceCommand = validateAcceptanceCommand(rawAcceptanceCommand);
      const maxVerifyAttempts =
        rawMaxVerifyAttempts === undefined
          ? before.maxVerifyAttempts
          : rawMaxVerifyAttempts === null
            ? null
            : validateMaxVerifyAttempts(rawMaxVerifyAttempts);
      const baselineGitHeadSha =
        rawBaselineGitHeadSha !== undefined
          ? rawBaselineGitHeadSha === null
            ? null
            : validateBaselineGitHeadSha(rawBaselineGitHeadSha)
          : before.baselineGitHeadSha !== null
            ? before.baselineGitHeadSha
            : input.defaultBaselineGitHeadSha !== undefined
              ? validateBaselineGitHeadSha(input.defaultBaselineGitHeadSha)
              : null;
      const allowedProtectedPaths =
        rawAllowedProtectedPaths === undefined
          ? before.allowedProtectedPaths
          : validateAllowedProtectedPaths(rawAllowedProtectedPaths);

      const now = new Date().toISOString();
      const nextRevision = before.revision + 1;
      const hadEvidence = before.verificationEvidenceJson !== null;
      const contentHash = computeTaskContentHash({
        taskId: before.taskId,
        workspaceId: before.workspaceId,
        projectId: before.projectId,
        scopeId: before.scopeId,
        title: before.title,
        status: before.status,
        priority: before.priority,
        claimedByActorId: before.claimedByActorId,
        acceptanceCommand,
        ...policyHashFields({ maxVerifyAttempts, baselineGitHeadSha, allowedProtectedPaths }),
        verificationEvidenceJson: null,
        resumeTrigger: before.resumeTrigger,
        discoveredFromTaskId: before.discoveredFromTaskId,
        adrRef: before.adrRef,
        revision: nextRevision,
      });

      const updated = this.#core.db.run(
        `UPDATE tasks
         SET acceptance_command = ?,
             max_verify_attempts = ?,
             baseline_git_head_sha = ?,
             allowed_protected_paths_json = ?,
             verification_evidence_json = NULL,
             revision = ?,
             content_hash = ?,
             updated_at = ?
         WHERE task_id = ?
           AND project_id = ?
           AND scope_id = ?
           AND revision = ?`,
        [
          acceptanceCommand,
          maxVerifyAttempts,
          baselineGitHeadSha,
          JSON.stringify(allowedProtectedPaths),
          nextRevision,
          contentHash,
          now,
          before.taskId,
          before.projectId,
          before.scopeId,
          effectiveExpectedRevision,
        ],
      );

      if (updated.changes !== 1) {
        const latest = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        throw new RevisionConflictError(latest.taskId, effectiveExpectedRevision, latest.revision);
      }

      const after = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#core.appendEvent({
        workspaceId: after.workspaceId,
        projectId: after.projectId,
        scopeId: after.scopeId,
        entityType: "task",
        entityId: after.taskId,
        entityRevision: after.revision,
        eventType: "task.acceptance_policy_updated",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before,
        after,
        payload: {
          hadPreviousAcceptanceCommand: before.acceptanceCommand !== null,
          clearedVerificationEvidence: hadEvidence,
          ...(maxVerifyAttempts !== null ? { maxVerifyAttempts } : {}),
          ...(baselineGitHeadSha !== null ? { baselineGitHeadSha } : {}),
          ...(allowedProtectedPaths.length > 0
            ? { allowedProtectedPathCount: allowedProtectedPaths.length }
            : {}),
          ...(input.policyManifestClosureDigest
            ? {
                policyClosureAnchorVersion: 1,
                policyManifestClosureDigest: input.policyManifestClosureDigest,
              }
            : {}),
        },
        now,
      });

      return { kind: "result", value: { record: after, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  /**
   * Transitions an `in_progress` task to `done` ONLY when stored verification evidence
   * passed, matches the live worktree content tree + HEAD + command version digest,
   * has zero unexpected dirty protected paths, and passes timestamp ordering checks.
   * All verification-gate rejections record a sanitized `task.complete_rejected` audit event.
   */
  completeTask(input: CompleteTaskInput): MutationResult<TaskRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const unexpectedCommitted = input.unexpectedCommittedProtectedPaths ?? [];
    const fingerprint = sha256Hex({
      op: "completeTask",
      projectId: input.projectId,
      scopeId: input.scopeId,
      taskId: input.taskId,
      expectedRevision: input.expectedRevision,
      currentGitHeadSha: input.currentGitHeadSha,
      currentGitRef: input.currentGitRef,
      currentContentTreeDigest: input.currentContentTreeDigest,
      currentCommandVersionDigest: input.currentCommandVersionDigest,
      unexpectedDirtyProtectedPaths: [...input.unexpectedDirtyProtectedPaths],
      ...(unexpectedCommitted.length > 0
        ? { unexpectedCommittedProtectedPaths: [...unexpectedCommitted] }
        : {}),
      actor: actorFingerprint(input.actor),
    });

    type CompleteTaskOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<TaskRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const rejectWithAudit = (
      before: TaskRecord,
      error: VerificationGateError,
      extraPayload: Record<string, unknown> = {},
    ): CompleteTaskOutcome => {
      const rejectedNow = new Date().toISOString();
      this.#core.appendEvent({
        workspaceId: before.workspaceId,
        projectId: before.projectId,
        scopeId: before.scopeId,
        entityType: "task",
        entityId: sanitizeBlockedEntityId(before.taskId, "blocked_task"),
        entityRevision: before.revision,
        eventType: "task.complete_rejected",
        actor: sanitizeActorForBlockedAudit(input.actor),
        idempotencyKey: null,
        requestFingerprint: null,
        before: null,
        after: null,
        payload: {
          rejected: true,
          verdict: "deny",
          reasonCode: error.code,
          ...extraPayload,
        },
        now: rejectedNow,
      });
      return { kind: "throw", error };
    };

    const outcome: CompleteTaskOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: normalizeReplayedTaskRecord(replay) };
      }

      const before = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      if (before.status !== "in_progress") {
        throw new StoreError(
          "INVALID_STATUS_TRANSITION",
          `Task ${before.taskId} must be in_progress to mark done (current=${before.status})`,
        );
      }
      if (before.revision !== input.expectedRevision) {
        throw new RevisionConflictError(before.taskId, input.expectedRevision, before.revision);
      }
      if (!before.acceptanceCommand) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "MISSING_ACCEPTANCE_COMMAND",
            `Task ${before.taskId} cannot be completed without a trusted acceptanceCommand`,
          ),
        );
      }
      // When verification evidence is non-NULL (including empty/whitespace TEXT),
      // validate its structure before checking evidence-dependent dirty protected
      // paths so any malformed/tainted evidence always reports INVALID_VERIFICATION_EVIDENCE.
      let ev: ReturnType<typeof parseVerificationEvidenceStrict> = null;
      if (before.verificationEvidenceJson !== null) {
        ev = parseVerificationEvidenceStrict(before.verificationEvidenceJson);
        if (!ev) {
          return rejectWithAudit(
            before,
            new VerificationGateError(
              "INVALID_VERIFICATION_EVIDENCE",
              `Task ${before.taskId} has corrupted or invalid verification_evidence_json`,
            ),
          );
        }
      }
      if (input.unexpectedDirtyProtectedPaths.length > 0) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "PROTECTED_PATH_DIRTY",
            `Cannot complete task ${before.taskId}: unexpected dirty test/config path(s): ${input.unexpectedDirtyProtectedPaths.join(", ")}`,
            { unexpectedDirtyProtectedPaths: [...input.unexpectedDirtyProtectedPaths] },
          ),
          { dirtyProtectedPathCount: input.unexpectedDirtyProtectedPaths.length },
        );
      }
      if (unexpectedCommitted.length > 0) {
        const committedMessage =
          before.baselineGitHeadSha === "UNBORN"
            ? `Cannot complete task ${before.taskId}: task baseline was anchored on an UNBORN repository and HEAD now contains committed protected path(s) (${unexpectedCommitted.join(", ")}). Review the initial commit and run: ac task set-policy ${before.taskId} --acceptance "<cmd>" --refresh-baseline --human-approved-policy`
            : `Cannot complete task ${before.taskId}: unauthorized committed protected test/config path(s) since task baseline: ${unexpectedCommitted.join(", ")}`;
        return rejectWithAudit(
          before,
          new VerificationGateError("PROTECTED_PATH_COMMITTED", committedMessage, {
            unexpectedCommittedProtectedPaths: [...unexpectedCommitted],
          }),
          { committedProtectedPathCount: unexpectedCommitted.length },
        );
      }
      if (before.verificationEvidenceJson === null || !ev) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "VERIFICATION_REQUIRED",
            `Task ${before.taskId} has no recorded verification evidence. Run "ac verify ${before.taskId}" first.`,
          ),
        );
      }

      // Fail closed if the most recent verify lifecycle event is an unresolved claim,
      // OR if any unresolved claim (lacking a paired verified_passed/failed/aborted event)
      // was started AFTER the latest passing run began.
      const lifecycleRows = this.#core.db.all<{
        readonly seq: number;
        readonly event_id: string;
        readonly event_type: string;
        readonly idempotency_key: string | null;
        readonly payload_json: string;
      }>(
        `SELECT seq, event_id, event_type, idempotency_key, payload_json
         FROM audit_events
         WHERE project_id = ?
           AND scope_id = ?
           AND entity_type = 'task'
           AND entity_id = ?
           AND event_type IN ('task.verify_claimed', 'task.verified_passed', 'task.verified_failed', 'task.verify_aborted')
         ORDER BY seq ASC`,
        [before.projectId, before.scopeId, before.taskId],
      );

      const resolvedClaimEventIds = new Set<string>();
      const resolvedClaimKeys = new Set<string>();
      for (const row of lifecycleRows) {
        if (
          row.event_type === "task.verified_passed" ||
          row.event_type === "task.verified_failed" ||
          row.event_type === "task.verify_aborted"
        ) {
          if (row.idempotency_key) {
            resolvedClaimKeys.add(
              `verify-claim:${sha256Hex({ kind: "verify_claim_v1", idempotencyKey: row.idempotency_key })}`,
            );
          }
          try {
            const p = JSON.parse(row.payload_json) as { readonly claimEventId?: unknown };
            if (typeof p?.claimEventId === "string") {
              resolvedClaimEventIds.add(p.claimEventId);
            }
          } catch {
            // Ignore malformed legacy payload.
          }
        }
      }

      const isClaimUnresolved = (claimRow: (typeof lifecycleRows)[number]): boolean => {
        if (resolvedClaimEventIds.has(claimRow.event_id)) {
          return false;
        }
        if (claimRow.idempotency_key && resolvedClaimKeys.has(claimRow.idempotency_key)) {
          return false;
        }
        return true;
      };

      const latestVerifyLifecycle = lifecycleRows[lifecycleRows.length - 1];
      if (
        latestVerifyLifecycle?.event_type === "task.verify_claimed" &&
        isClaimUnresolved(latestVerifyLifecycle)
      ) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "VERIFICATION_EVIDENCE_STALE",
            `Task ${before.taskId} has an unresolved in-flight or interrupted verification run (${latestVerifyLifecycle.event_id}). Inspect the working tree and run a fresh "ac verify ${before.taskId}" before marking done.`,
          ),
          { unresolvedVerifyClaimEventId: latestVerifyLifecycle.event_id },
        );
      }

      const latestPassedRow = [...lifecycleRows]
        .reverse()
        .find((row) => row.event_type === "task.verified_passed");
      if (latestPassedRow) {
        let passStartSeq: number | null = null;
        if (latestPassedRow.idempotency_key) {
          const ownClaimKey = `verify-claim:${sha256Hex({ kind: "verify_claim_v1", idempotencyKey: latestPassedRow.idempotency_key })}`;
          const ownClaim = lifecycleRows.find(
            (r) => r.event_type === "task.verify_claimed" && r.idempotency_key === ownClaimKey,
          );
          if (ownClaim) {
            passStartSeq = Number(ownClaim.seq);
          }
        } else {
          try {
            const payload = JSON.parse(latestPassedRow.payload_json) as {
              readonly startedAfterSeq?: unknown;
            };
            if (
              typeof payload?.startedAfterSeq === "number" &&
              Number.isSafeInteger(payload.startedAfterSeq)
            ) {
              passStartSeq = payload.startedAfterSeq;
            }
          } catch {
            // Legacy payload without startedAfterSeq.
          }
        }
        if (passStartSeq !== null) {
          const newerUnresolvedClaim = [...lifecycleRows]
            .reverse()
            .find(
              (r) =>
                r.event_type === "task.verify_claimed" &&
                Number(r.seq) > passStartSeq &&
                isClaimUnresolved(r),
            );
          if (newerUnresolvedClaim) {
            return rejectWithAudit(
              before,
              new VerificationGateError(
                "VERIFICATION_EVIDENCE_STALE",
                `Task ${before.taskId} has a newer unresolved in-flight or interrupted verification run (${newerUnresolvedClaim.event_id}) started after the latest pass began. Inspect the working tree and run a fresh "ac verify ${before.taskId}" before marking done.`,
              ),
              { unresolvedVerifyClaimEventId: newerUnresolvedClaim.event_id },
            );
          }
        }
      }

      if (
        ev.schemaVersion !== 1 ||
        ev.taskId !== before.taskId ||
        ev.projectId !== before.projectId ||
        ev.scopeId !== before.scopeId ||
        ev.acceptanceCommand !== before.acceptanceCommand
      ) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "INVALID_VERIFICATION_EVIDENCE",
            `Stored verification evidence does not match task ${before.taskId}`,
          ),
        );
      }

      try {
        validateAcceptanceCommand(ev.acceptanceCommand);
      } catch (error) {
        if (error instanceof VerificationGateError) {
          return rejectWithAudit(before, error);
        }
        throw error;
      }

      if (ev.mutatedDuringVerify) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "VERIFICATION_MUTATED_CONTENT",
            `Task ${before.taskId} cannot be completed because repository content mutated during verification. Re-run "ac verify ${before.taskId}" on stable code.`,
          ),
        );
      }
      if (!ev.passed || ev.exitCode !== 0 || ev.signal !== null) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "VERIFICATION_FAILED",
            `Task ${before.taskId} cannot be completed because the latest verification failed (exitCode=${ev.exitCode}${ev.signal ? `, signal=${ev.signal}` : ""})`,
            { exitCode: ev.exitCode, ...(ev.signal ? { signal: ev.signal } : {}) },
          ),
          { exitCode: ev.exitCode },
        );
      }
      if (ev.unexpectedDirtyProtectedPaths.length > 0) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "PROTECTED_PATH_DIRTY",
            `Stored verification evidence recorded unexpected dirty protected paths: ${ev.unexpectedDirtyProtectedPaths.join(", ")}`,
          ),
          { dirtyProtectedPathCount: ev.unexpectedDirtyProtectedPaths.length },
        );
      }
      if (
        Array.isArray(ev.unexpectedCommittedProtectedPaths) &&
        ev.unexpectedCommittedProtectedPaths.length > 0
      ) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "PROTECTED_PATH_COMMITTED",
            `Stored verification evidence recorded unauthorized committed protected paths: ${ev.unexpectedCommittedProtectedPaths.join(", ")}`,
          ),
          { committedProtectedPathCount: ev.unexpectedCommittedProtectedPaths.length },
        );
      }

      if (ev.attempts !== undefined && (!Number.isSafeInteger(ev.attempts) || ev.attempts < 1)) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "INVALID_VERIFICATION_EVIDENCE",
            `Stored verification evidence has invalid attempts count for task ${before.taskId}`,
          ),
        );
      }
      if (before.maxVerifyAttempts !== null) {
        const auditAttempts = this.#countSnapshotVerificationAttempts(
          before.projectId,
          before.taskId,
          ev.contentTreeDigest,
          ev.commandVersionDigest,
        );
        const effectiveAttempts = Math.max(ev.attempts ?? 0, auditAttempts);
        if (effectiveAttempts < 1) {
          return rejectWithAudit(
            before,
            new VerificationGateError(
              "INVALID_VERIFICATION_EVIDENCE",
              `Task ${before.taskId} enforces maxVerifyAttempts=${before.maxVerifyAttempts} but lacks attempt audit records`,
            ),
          );
        }
        if (effectiveAttempts > before.maxVerifyAttempts) {
          return rejectWithAudit(
            before,
            new VerificationGateError(
              "VERIFICATION_ATTEMPTS_EXCEEDED",
              `Task ${before.taskId} cannot be completed: verification required ${effectiveAttempts} attempts on snapshot ${ev.contentTreeDigest.slice(0, 16)} (max allowed: ${before.maxVerifyAttempts}). Fix the code so the content tree changes and pass within the limit.`,
              {
                attempts: effectiveAttempts,
                maxVerifyAttempts: before.maxVerifyAttempts,
                contentTreeDigest: ev.contentTreeDigest,
              },
            ),
            {
              attempts: effectiveAttempts,
              maxVerifyAttempts: before.maxVerifyAttempts,
            },
          );
        }
      }

      const nowMs = Date.now();
      let verifiedMs: number;
      try {
        verifiedMs = validateVerificationTimestamp({
          verifiedAt: ev.verifiedAt,
          nowMs,
          notBeforeIso: before.claimedAt ?? before.createdAt,
        });
      } catch (error) {
        if (error instanceof VerificationGateError) {
          return rejectWithAudit(before, error);
        }
        throw error;
      }
      // Enforce verifiedAt <= completedAt (SG-03 last_verified_at <= updated_at invariant).
      const completedMs = Math.max(nowMs, verifiedMs);

      const staleReasons: string[] = [];
      const staleReasonCodes: string[] = [];
      if (ev.commandVersionDigest !== input.currentCommandVersionDigest) {
        staleReasons.push("acceptance command or project/package config changed");
        staleReasonCodes.push("COMMAND_VERSION_CHANGED");
      }
      if (ev.gitHeadSha !== input.currentGitHeadSha) {
        staleReasons.push(`Git HEAD changed (${ev.gitHeadSha} -> ${input.currentGitHeadSha})`);
        staleReasonCodes.push("GIT_HEAD_CHANGED");
      }
      if (ev.gitRef !== input.currentGitRef) {
        staleReasons.push(`Git ref changed (${ev.gitRef} -> ${input.currentGitRef})`);
        staleReasonCodes.push("GIT_REF_CHANGED");
      }
      if (ev.contentTreeDigest !== input.currentContentTreeDigest) {
        staleReasons.push("working tree content changed after verification");
        staleReasonCodes.push("CONTENT_TREE_CHANGED");
      }
      if (staleReasons.length > 0) {
        return rejectWithAudit(
          before,
          new VerificationGateError(
            "VERIFICATION_EVIDENCE_STALE",
            `Verification evidence for task ${before.taskId} is stale (${staleReasons.join("; ")}). Re-run "ac verify ${before.taskId}".`,
            { staleReasons },
          ),
          { staleReasonCodes },
        );
      }

      const now = new Date(completedMs).toISOString();
      const nextRevision = before.revision + 1;
      const contentHash = computeTaskContentHash({
        taskId: before.taskId,
        workspaceId: before.workspaceId,
        projectId: before.projectId,
        scopeId: before.scopeId,
        title: before.title,
        status: "done",
        priority: before.priority,
        claimedByActorId: before.claimedByActorId,
        acceptanceCommand: before.acceptanceCommand,
        ...policyHashFields(before),
        verificationEvidenceJson: before.verificationEvidenceJson,
        resumeTrigger: null,
        discoveredFromTaskId: before.discoveredFromTaskId,
        adrRef: before.adrRef,
        revision: nextRevision,
      });

      const updated = this.#core.db.run(
        `UPDATE tasks
         SET status = 'done',
             resume_trigger = NULL,
             revision = ?,
             content_hash = ?,
             updated_at = ?
         WHERE task_id = ?
           AND project_id = ?
           AND scope_id = ?
           AND status = 'in_progress'
           AND revision = ?`,
        [
          nextRevision,
          contentHash,
          now,
          before.taskId,
          before.projectId,
          before.scopeId,
          input.expectedRevision,
        ],
      );

      if (updated.changes !== 1) {
        const latest = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        throw new RevisionConflictError(latest.taskId, input.expectedRevision, latest.revision);
      }

      const after = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#core.appendEvent({
        workspaceId: after.workspaceId,
        projectId: after.projectId,
        scopeId: after.scopeId,
        entityType: "task",
        entityId: after.taskId,
        entityRevision: after.revision,
        eventType: "task.completed",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before,
        after,
        payload: {
          verifiedAt: ev.verifiedAt,
          gitHeadSha: ev.gitHeadSha,
          contentTreeDigest: ev.contentTreeDigest,
          commandVersionDigest: ev.commandVersionDigest,
          ...(ev.attempts !== undefined ? { attempts: ev.attempts } : {}),
          ...(ev.seed !== undefined ? { seed: ev.seed } : {}),
        },
        now,
      });

      return { kind: "result", value: { record: after, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  /**
   * Records a sanitized `task.complete_rejected` event when a pre-store verification
   * gate (such as worktree snapshot collection tripping `GIT_INDEX_FLAGGED_PATHS`)
   * rejects completion before `completeTask` can run. Only writes when the task is
   * confirmed in scope, `in_progress`, and at `expectedRevision`.
   */
  recordTaskCompleteRejection(input: {
    readonly projectId: string;
    readonly scopeId: string;
    readonly taskId: string;
    readonly expectedRevision: number;
    readonly reasonCode: VerificationGateErrorCode;
    readonly actor: ActorContext;
  }): { readonly recorded: true } | { readonly recorded: false; readonly reason: "STATUS_MISMATCH" | "REVISION_CONFLICT" } {
    if (!VERIFICATION_GATE_ERROR_CODES.has(input.reasonCode)) {
      throw new StoreError(
        "INVALID_REJECTION_REASON",
        "Unknown verification gate rejection reasonCode",
      );
    }
    return this.#core.db.transaction(() => {
      const before = this.#core.requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      if (before.status !== "in_progress") {
        return { recorded: false as const, reason: "STATUS_MISMATCH" as const };
      }
      if (before.revision !== input.expectedRevision) {
        return { recorded: false as const, reason: "REVISION_CONFLICT" as const };
      }
      this.#core.appendEvent({
        workspaceId: before.workspaceId,
        projectId: before.projectId,
        scopeId: before.scopeId,
        entityType: "task",
        entityId: sanitizeBlockedEntityId(before.taskId, "blocked_task"),
        entityRevision: before.revision,
        eventType: "task.complete_rejected",
        actor: sanitizeActorForBlockedAudit(input.actor),
        idempotencyKey: null,
        requestFingerprint: null,
        before: null,
        after: null,
        payload: {
          rejected: true,
          verdict: "deny",
          reasonCode: input.reasonCode,
        },
        now: new Date().toISOString(),
      });
      return { recorded: true as const };
    });
  }

  getTask(projectId: string, scopeId: string, taskId: string): TaskRecord | undefined {
    const row = this.#core.db.get(
      "SELECT * FROM tasks WHERE project_id = ? AND scope_id = ? AND task_id = ?",
      [projectId, scopeId, taskId],
    );
    return row ? mapTaskRow(row) : undefined;
  }

  listTasks(projectId: string, scopeId: string): TaskRecord[] {
    return this.#core.db
      .all(
        "SELECT * FROM tasks WHERE project_id = ? AND scope_id = ? ORDER BY created_at ASC, task_id ASC",
        [projectId, scopeId],
      )
      .map(mapTaskRow);
  }

  /**
   * Same-project cross-ref aggregation (M2 Step 1c): INNER JOIN keeps tasks bound to
   * scopes of THIS project only — cross-project leakage is structurally impossible.
   * Strictly read-only; callers open SQLite `{ readOnly: true }`.
   */
  listProjectTasksWithScope(
    projectId: string,
  ): readonly { readonly task: TaskRecord; readonly scope: { readonly scopeId: string; readonly gitRef: string; readonly worktreePath: string } }[] {
    const rows = this.#core.db.all(
      `SELECT t.*, s.git_ref AS ac_scope_git_ref, s.worktree_path AS ac_scope_worktree_path
       FROM tasks t
       INNER JOIN scopes s
         ON s.project_id = t.project_id AND s.scope_id = t.scope_id
       WHERE t.project_id = ?
       ORDER BY t.created_at ASC, t.task_id ASC`,
      [projectId],
    );
    return rows.map((row) => {
      const { ac_scope_git_ref, ac_scope_worktree_path, ...taskRow } = row;
      return {
        task: mapTaskRow(taskRow),
        scope: {
          scopeId: String(taskRow.scope_id),
          gitRef: String(ac_scope_git_ref),
          worktreePath: String(ac_scope_worktree_path),
        },
      };
    });
  }
}
