import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";

import { SecurityGateError, scanFieldsForSecrets } from "../../security/index.js";
import { runMigrations } from "../db/migrations.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import {
  AgentCarryStore,
  EntityNotFoundError,
  RevisionConflictError,
  StoreError,
  type ActorContext,
  type HandoffRecord,
  type MutationResult,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
} from "../db/state-store.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";
import { assertNoSymlinkSegments } from "../scope/path-safety.js";
import {
  VerificationGateError,
  findUnexpectedDirtyProtectedPaths,
  normalizePosixRelPath,
  parseVerificationEvidenceStrict,
  validateVerifySeed,
  type VerificationEvidence,
} from "./policy.js";
import {
  computeCommandVersionDigest,
  computeWorktreeContentSnapshot,
  executeAcceptanceVerification,
} from "./verifier.js";

export interface ScopedCommandBaseOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly actor?: ActorContext;
  readonly idempotencyKey?: string;
}

function resolveWorkflowBoundScope(options: {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
}): BoundScopeResolution {
  return (
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    })
  );
}

function defaultCliActor(sourceOrigin: string): ActorContext {
  return {
    actorType: "cli_unverified",
    actorId: "cli:local",
    sourceOrigin,
  };
}

function openWritableStore(bound: BoundScopeResolution): {
  readonly db: ReturnType<typeof openNodeSqliteAdapter>;
  readonly store: AgentCarryStore;
} {
  const db = openNodeSqliteAdapter(bound.dbPath);
  try {
    runMigrations(db);
    return { db, store: new AgentCarryStore(db) };
  } catch (error) {
    db.close();
    throw error;
  }
}

function normalizeAdrRefString(rawAdrRef: string): string {
  const trimmed = rawAdrRef.trim();
  if (trimmed.length === 0 || isAbsolute(trimmed)) {
    throw new VerificationGateError(
      "INVALID_ADR_REF",
      "ADR reference must be a non-empty repository-relative file path",
    );
  }
  return normalizePosixRelPath(trimmed);
}

function assertAdrFileExistsUnderWorktree(worktreePath: string, normalized: string): void {
  const checkedAbs = assertNoSymlinkSegments(worktreePath, normalized);
  let stat;
  try {
    stat = lstatSync(checkedAbs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new VerificationGateError(
        "INVALID_ADR_REF",
        `Referenced ADR file does not exist in worktree: "${normalized}"`,
      );
    }
    throw error;
  }
  if (!stat.isFile()) {
    throw new VerificationGateError(
      "INVALID_ADR_REF",
      `Referenced ADR path is not a regular file: "${normalized}"`,
    );
  }
}

function validateAdrRefUnderWorktree(worktreePath: string, rawAdrRef: string): string {
  const normalized = normalizeAdrRefString(rawAdrRef);
  assertAdrFileExistsUnderWorktree(worktreePath, normalized);
  return normalized;
}

export interface SaveScopedHandoffOptions extends ScopedCommandBaseOptions {
  readonly handoffId?: string;
  readonly taskId?: string;
  readonly doneSummary: string;
  readonly nextFirstAction: string;
  readonly openQuestions?: string;
  readonly blockers?: string;
}

export function saveScopedHandoff(
  options: SaveScopedHandoffOptions,
): MutationResult<HandoffRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const result = store.saveHandoff({
      ...(options.handoffId !== undefined ? { handoffId: options.handoffId } : {}),
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      ...(options.taskId !== undefined ? { taskId: options.taskId } : {}),
      doneSummary: options.doneSummary,
      nextFirstAction: options.nextFirstAction,
      ...(options.openQuestions !== undefined ? { openQuestions: options.openQuestions } : {}),
      ...(options.blockers !== undefined ? { blockers: options.blockers } : {}),
      actor: options.actor ?? defaultCliActor("cli:handoff:save"),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    return { ...result, scope: bound };
  } finally {
    db.close();
  }
}

/**
 * Strictly read-only inspection of the active handoff in the bound scope.
 */
export function showScopedHandoff(options: {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
} = {}): { readonly scope: BoundScopeResolution; readonly handoff: HandoffRecord | null } {
  const bound = resolveWorkflowBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const handoff = store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null;
    return { scope: bound, handoff };
  } finally {
    db.close();
  }
}

export interface AddScopedTaskOptions extends ScopedCommandBaseOptions {
  readonly taskId?: string;
  readonly title: string;
  readonly priority?: TaskPriority;
  readonly acceptanceCommand?: string;
  readonly maxVerifyAttempts?: number;
  readonly discoveredFromTaskId?: string;
  readonly adrRef?: string;
}

export function addScopedTask(
  options: AddScopedTaskOptions,
): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const adrHasSecret =
    options.adrRef !== undefined && scanFieldsForSecrets({ adrRef: options.adrRef }).length > 0;
  const validatedAdrRef =
    options.adrRef === undefined
      ? undefined
      : adrHasSecret
        ? options.adrRef
        : validateAdrRefUnderWorktree(bound.worktreePath, options.adrRef);

  const { db, store } = openWritableStore(bound);
  try {
    const result = store.createTask({
      ...(options.taskId !== undefined ? { taskId: options.taskId } : {}),
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      title: options.title,
      ...(options.priority !== undefined ? { priority: options.priority } : {}),
      ...(options.acceptanceCommand !== undefined
        ? { acceptanceCommand: options.acceptanceCommand }
        : {}),
      ...(options.maxVerifyAttempts !== undefined
        ? { maxVerifyAttempts: options.maxVerifyAttempts }
        : {}),
      ...(options.discoveredFromTaskId !== undefined
        ? { discoveredFromTaskId: options.discoveredFromTaskId }
        : {}),
      ...(validatedAdrRef !== undefined ? { adrRef: validatedAdrRef } : {}),
      actor: options.actor ?? defaultCliActor("cli:task:add"),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    return { ...result, scope: bound };
  } finally {
    db.close();
  }
}

export function listScopedTasks(options: {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly statuses?: readonly TaskStatus[];
} = {}): { readonly scope: BoundScopeResolution; readonly tasks: readonly TaskRecord[] } {
  const bound = resolveWorkflowBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const tasks = store.listTasks(bound.projectId, bound.scopeId);
    return { scope: bound, tasks: options.statuses === undefined ? tasks : tasks.filter((task) => options.statuses!.includes(task.status)) };
  } finally {
    db.close();
  }
}

export interface UpdateScopedTaskOptions extends ScopedCommandBaseOptions {
  readonly taskId: string;
  readonly expectedRevision: number;
  readonly title?: string;
  readonly priority?: TaskPriority;
  readonly adrRef?: string | null;
}

export function updateScopedTask(options: UpdateScopedTaskOptions): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  if (options.title === undefined && options.priority === undefined && options.adrRef === undefined) {
    throw new StoreError("INVALID_TASK", "At least one metadata field is required");
  }
  if ("status" in options || "acceptanceCommand" in options || "maxVerifyAttempts" in options) {
    throw new StoreError("INVALID_TASK", "Task status and acceptance policy cannot be updated here");
  }
  const bound = resolveWorkflowBoundScope(options);
  let normalizedAdrRef: string | null | undefined = options.adrRef;
  let validateAdrRefHook: ((ref: string) => void) | undefined;
  if (typeof options.adrRef === "string") {
    const adrHasSecret = scanFieldsForSecrets({ adrRef: options.adrRef }).length > 0;
    if (adrHasSecret) {
      // Forward raw input to repository secret gate so task.write_blocked_secret is audited without echoing plaintext.
      normalizedAdrRef = options.adrRef;
    } else if (options.adrRef.trim().length === 0) {
      normalizedAdrRef = null;
    } else {
      normalizedAdrRef = normalizeAdrRefString(options.adrRef);
      validateAdrRefHook = (ref: string) => assertAdrFileExistsUnderWorktree(bound.worktreePath, ref);
    }
  }
  const { db, store } = openWritableStore(bound);
  try {
    const result = store.updateTask({
      projectId: bound.projectId, scopeId: bound.scopeId, taskId: options.taskId, expectedRevision: options.expectedRevision,
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.priority !== undefined ? { priority: options.priority } : {}),
      ...(normalizedAdrRef !== undefined ? { adrRef: normalizedAdrRef } : {}),
      ...(validateAdrRefHook !== undefined ? { validateAdrRef: validateAdrRefHook } : {}),
      actor: options.actor ?? defaultCliActor("cli:task:update"),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    return { ...result, scope: bound };
  } finally { db.close(); }
}

export interface CancelScopedTaskOptions extends ScopedCommandBaseOptions {
  readonly taskId: string;
  readonly reason: string;
  readonly expectedRevision?: number;
}

export function cancelScopedTask(options: CancelScopedTaskOptions): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) throw new EntityNotFoundError("task", options.taskId);
    let expectedRevision = options.expectedRevision;
    if (expectedRevision === undefined && options.idempotencyKey !== undefined) {
      const prior = store.listScopeAuditEvents(bound.projectId, bound.scopeId, options.taskId)
        .find((event) => event.eventType === "task.cancelled" && event.idempotencyKey === options.idempotencyKey);
      if (prior?.beforeJson) {
        try {
          const before = JSON.parse(prior.beforeJson) as { revision?: unknown } | null;
          if (before && typeof before.revision === "number") expectedRevision = before.revision;
        } catch {
          // Corrupt historical beforeJson falls back to current revision so store validation handles it safely.
        }
      }
    }
    const result = store.cancelTask({
      projectId: bound.projectId, scopeId: bound.scopeId, taskId: options.taskId,
      expectedRevision: expectedRevision ?? existing.revision, reason: options.reason,
      actor: options.actor ?? defaultCliActor("cli:task:cancel"),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    return { ...result, scope: bound };
  } finally { db.close(); }
}

export function showScopedTask(options: {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly taskId: string;
}): { readonly scope: BoundScopeResolution; readonly task: TaskRecord } {
  const bound = resolveWorkflowBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const task = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!task) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    return { scope: bound, task };
  } finally {
    db.close();
  }
}

export interface ClaimScopedTaskOptions extends ScopedCommandBaseOptions {
  readonly taskId: string;
  readonly expectedRevision?: number;
}

export function claimScopedTask(
  options: ClaimScopedTaskOptions,
): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    const result = store.claimTask({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: options.taskId,
      expectedRevision: options.expectedRevision ?? existing.revision,
      actor: options.actor ?? defaultCliActor("cli:task:claim"),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    return { ...result, scope: bound };
  } finally {
    db.close();
  }
}

export interface SuspendScopedTaskOptions extends ScopedCommandBaseOptions {
  readonly taskId: string;
  readonly resumeTrigger?: string;
  readonly expectedRevision?: number;
}

export function suspendScopedTask(
  options: SuspendScopedTaskOptions,
): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    if (existing.status !== "ready" && existing.status !== "in_progress") {
      throw new StoreError(
        "INVALID_STATUS_TRANSITION",
        `Task ${existing.taskId} cannot be suspended from status "${existing.status}"`,
      );
    }
    const result = store.updateTask({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: options.taskId,
      expectedRevision: options.expectedRevision ?? existing.revision,
      status: "suspended",
      resumeTrigger: options.resumeTrigger ?? null,
      actor: options.actor ?? defaultCliActor("cli:task:suspend"),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    return { ...result, scope: bound };
  } finally {
    db.close();
  }
}

export interface ResumeScopedTaskOptions extends ScopedCommandBaseOptions {
  readonly taskId: string;
  readonly expectedRevision?: number;
}

export function resumeScopedTask(
  options: ResumeScopedTaskOptions,
): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    if (existing.status !== "suspended") {
      throw new StoreError(
        "INVALID_STATUS_TRANSITION",
        `Task ${existing.taskId} can only be resumed from status "suspended" (current="${existing.status}")`,
      );
    }
    const result = store.updateTask({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: options.taskId,
      expectedRevision: options.expectedRevision ?? existing.revision,
      status: "ready",
      resumeTrigger: null,
      actor: options.actor ?? defaultCliActor("cli:task:resume"),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    return { ...result, scope: bound };
  } finally {
    db.close();
  }
}

export interface VerifyScopedTaskOptions extends ScopedCommandBaseOptions {
  readonly taskId: string;
  readonly expectedRevision?: number;
  readonly allowDirtyProtectedPaths?: readonly string[];
  readonly seed?: string;
  readonly isolatedWorktree?: boolean;
  readonly timeoutMs?: number;
}

export interface VerifyScopedTaskResult extends MutationResult<TaskRecord> {
  readonly scope: BoundScopeResolution;
  readonly evidence: VerificationEvidence;
  readonly stdout: string;
  readonly stderr: string;
}

export function verifyScopedTask(options: VerifyScopedTaskOptions): VerifyScopedTaskResult {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    if (existing.status !== "in_progress") {
      throw new StoreError(
        "INVALID_STATUS_TRANSITION",
        `Task ${existing.taskId} must be in_progress before running verify (current="${existing.status}")`,
      );
    }
    if (!existing.acceptanceCommand) {
      throw new VerificationGateError(
        "MISSING_ACCEPTANCE_COMMAND",
        `Task ${existing.taskId} has no trusted acceptanceCommand configured`,
      );
    }

    const actor = options.actor ?? defaultCliActor("cli:task:verify");
    if (
      options.allowDirtyProtectedPaths &&
      options.allowDirtyProtectedPaths.length > 0 &&
      actor.actorType !== "human"
    ) {
      throw new StoreError(
        "UNTRUSTED_PROTECTED_PATH_OVERRIDE",
        `Only human-verified policy may allow dirty protected test/config paths during verify (actorType=${actor.actorType})`,
      );
    }

    const expectedRevision = options.expectedRevision ?? existing.revision;
    if (existing.revision !== expectedRevision) {
      throw new StoreError(
        "REVISION_CONFLICT",
        `Stale revision for ${existing.taskId}: expected ${expectedRevision}, actual ${existing.revision}`,
      );
    }

    const validatedSeed =
      options.seed !== undefined ? validateVerifySeed(options.seed) : undefined;
    if (validatedSeed !== undefined) {
      const seedSecrets = scanFieldsForSecrets({ seed: validatedSeed });
      if (seedSecrets.length > 0) {
        throw new SecurityGateError(
          "SECRET_DETECTED",
          `Verification blocked before execution: high-confidence secret pattern detected (${seedSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never passed to verify commands or stored.`,
          { findings: seedSecrets },
        );
      }
    }

    const execRes = executeAcceptanceVerification({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: existing.taskId,
      worktreePath: bound.worktreePath,
      gitRef: bound.gitRef,
      acceptanceCommand: existing.acceptanceCommand,
      ...(options.allowDirtyProtectedPaths !== undefined
        ? { allowDirtyProtectedPaths: options.allowDirtyProtectedPaths }
        : {}),
      ...(validatedSeed !== undefined ? { seed: validatedSeed } : {}),
      ...(options.isolatedWorktree === true ? { isolatedWorktree: true } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
    });

    const recorded = store.recordTaskVerification({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: existing.taskId,
      expectedRevision,
      evidence: execRes.evidence,
      actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });

    const recordedEvidence: VerificationEvidence = recorded.record.verificationEvidenceJson
      ? (JSON.parse(recorded.record.verificationEvidenceJson) as VerificationEvidence)
      : execRes.evidence;

    if (recordedEvidence.unexpectedDirtyProtectedPaths.length > 0) {
      throw new VerificationGateError(
        "PROTECTED_PATH_DIRTY",
        `Verification command dirtied protected test/config path(s): ${recordedEvidence.unexpectedDirtyProtectedPaths.join(", ")}`,
        {
          unexpectedDirtyProtectedPaths: recordedEvidence.unexpectedDirtyProtectedPaths,
          evidence: recordedEvidence,
        },
      );
    }
    if (recordedEvidence.mutatedDuringVerify) {
      throw new VerificationGateError(
        "VERIFICATION_MUTATED_CONTENT",
        `Repository content mutated during verification for task ${existing.taskId}; re-run verify on a stable tree`,
        { evidence: recordedEvidence },
      );
    }
    if (
      existing.maxVerifyAttempts !== null &&
      typeof recordedEvidence.attempts === "number" &&
      recordedEvidence.attempts > existing.maxVerifyAttempts
    ) {
      throw new VerificationGateError(
        "VERIFICATION_ATTEMPTS_EXCEEDED",
        `Verification for task ${existing.taskId} exceeded maxVerifyAttempts (${recordedEvidence.attempts}/${existing.maxVerifyAttempts}) on snapshot ${recordedEvidence.contentTreeDigest.slice(0, 16)}. Fix the code so the content tree changes before re-verifying.`,
        {
          attempts: recordedEvidence.attempts,
          maxVerifyAttempts: existing.maxVerifyAttempts,
          contentTreeDigest: recordedEvidence.contentTreeDigest,
          evidence: recordedEvidence,
        },
      );
    }

    return {
      ...recorded,
      scope: bound,
      evidence: recordedEvidence,
      stdout: execRes.stdout,
      stderr: execRes.stderr,
    };
  } finally {
    db.close();
  }
}

export interface SetScopedTaskPolicyOptions extends ScopedCommandBaseOptions {
  readonly taskId: string;
  readonly expectedRevision?: number;
  /** Revision observed before interactive human approval; locks fresh writes against TOCTOU while allowing idempotent replays. */
  readonly approvalRevision?: number;
  readonly acceptanceCommand: string;
  readonly maxVerifyAttempts?: number | null;
}

export function setScopedTaskPolicy(
  options: SetScopedTaskPolicyOptions,
): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    let expectedRevision = options.expectedRevision;
    if (expectedRevision === undefined && options.idempotencyKey !== undefined) {
      const prior = store
        .listScopeAuditEvents(bound.projectId, bound.scopeId, options.taskId)
        .find(
          (event) =>
            event.eventType === "task.acceptance_policy_updated" &&
            event.idempotencyKey === options.idempotencyKey,
        );
      if (prior?.beforeJson) {
        try {
          const before = JSON.parse(prior.beforeJson) as { revision?: unknown } | null;
          if (before && typeof before.revision === "number") {
            expectedRevision = before.revision;
          }
        } catch {
          // Fall back to approvalRevision / current revision so store validation handles it safely.
        }
      }
    }
    const effectiveExpectedRevision =
      expectedRevision ?? options.approvalRevision ?? existing.revision;
    const result = store.setTaskAcceptancePolicy({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: existing.taskId,
      expectedRevision: effectiveExpectedRevision,
      ...(options.approvalRevision !== undefined
        ? { approvalRevision: options.approvalRevision }
        : {}),
      acceptanceCommand: options.acceptanceCommand,
      ...(options.maxVerifyAttempts !== undefined
        ? { maxVerifyAttempts: options.maxVerifyAttempts }
        : {}),
      actor: options.actor ?? defaultCliActor("cli:task:set-policy"),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    return { ...result, scope: bound };
  } finally {
    db.close();
  }
}

export interface CompleteScopedTaskOptions extends ScopedCommandBaseOptions {
  readonly taskId: string;
  readonly expectedRevision?: number;
}

export function completeScopedTask(
  options: CompleteScopedTaskOptions,
): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    const actor = options.actor ?? defaultCliActor("cli:task:done");
    const targetExpectedRevision = options.expectedRevision ?? existing.revision;

    if (!existing.acceptanceCommand) {
      if (options.expectedRevision !== undefined && options.expectedRevision !== existing.revision) {
        throw new RevisionConflictError(
          existing.taskId,
          options.expectedRevision,
          existing.revision,
        );
      }
      const result = store.completeTask({
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        taskId: existing.taskId,
        expectedRevision: existing.revision,
        currentGitHeadSha: "",
        currentGitRef: bound.gitRef,
        currentContentTreeDigest: "",
        currentCommandVersionDigest: "",
        unexpectedDirtyProtectedPaths: [],
        actor,
        ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
      });
      return { ...result, scope: bound };
    }

    const parsedEvidence =
      existing.verificationEvidenceJson !== null
        ? parseVerificationEvidenceStrict(existing.verificationEvidenceJson)
        : null;
    const allowDirtyProtectedPaths: readonly string[] =
      parsedEvidence?.allowDirtyProtectedPaths ?? [];

    let liveSnapshot: ReturnType<typeof computeWorktreeContentSnapshot>;
    try {
      liveSnapshot = computeWorktreeContentSnapshot(bound.worktreePath, bound.gitRef);
    } catch (error) {
      if (error instanceof VerificationGateError) {
        let auditRecorded = false;
        let auditFailureReason: "AUDIT_WRITE_FAILED" | "STATUS_MISMATCH" | "REVISION_CONFLICT" | undefined;
        try {
          const auditResult = store.recordTaskCompleteRejection({
            projectId: bound.projectId,
            scopeId: bound.scopeId,
            taskId: existing.taskId,
            expectedRevision: targetExpectedRevision,
            reasonCode: error.code,
            actor,
          });
          auditRecorded = auditResult.recorded;
          if (!auditResult.recorded) {
            auditFailureReason = auditResult.reason;
          }
        } catch {
          auditRecorded = false;
          auditFailureReason = "AUDIT_WRITE_FAILED";
        }
        throw new VerificationGateError(error.code, error.message, {
          ...(error.details ?? {}),
          auditRecorded,
          ...(auditFailureReason !== undefined ? { auditFailureReason } : {}),
        });
      }
      throw error;
    }

    const unexpectedDirtyProtectedPaths = findUnexpectedDirtyProtectedPaths(
      liveSnapshot.dirtyPaths,
      allowDirtyProtectedPaths,
    );
    const currentCommandVersionDigest = computeCommandVersionDigest({
      acceptanceCommand: existing.acceptanceCommand,
      manifestDigest: liveSnapshot.manifestDigest,
      packageJsonDigest: liveSnapshot.packageJsonDigest,
      nodeModulesLockDigest: liveSnapshot.nodeModulesLockDigest,
      ecosystemLockDigests: liveSnapshot.ecosystemLockDigests,
      runtimeDigests: liveSnapshot.runtimeDigests,
      allowDirtyProtectedPaths,
    });

    const result = store.completeTask({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: existing.taskId,
      expectedRevision: targetExpectedRevision,
      currentGitHeadSha: liveSnapshot.gitHeadSha,
      currentGitRef: liveSnapshot.gitRef,
      currentContentTreeDigest: liveSnapshot.contentTreeDigest,
      currentCommandVersionDigest,
      unexpectedDirtyProtectedPaths,
      actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });

    return { ...result, scope: bound };
  } finally {
    db.close();
  }
}
