import { recordScopedRecoveryCheckpoint, RECOVERY_WORKFLOW_THROTTLE_MS } from "../capsule/checkpoint.js";
import { SecurityGateError, scanFieldsForSecrets } from "../../security/index.js";
import { runMigrations } from "../db/migrations.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import {
  AgentCarryStore,
  EntityNotFoundError,
  RevisionConflictError,
  StoreError,
  type ActorContext,
  type HandoffLessonCaptureResult,
  type HandoffRecord,
  type MutationResult,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
} from "../db/state-store.js";
import { sortTasksDeterministically } from "../prime/compiler.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";
import {
  ManifestError,
  computeManifestClosurePolicyDigest,
  readExistingManifest,
} from "../scope/manifest.js";
import { PathEscapeError, UnsafeFileError } from "../scope/path-safety.js";
import {
  VerificationGateError,
  assertAdrFileExistsUnderWorktree,
  findUnexpectedDirtyProtectedPaths,
  normalizeAdrRefString,
  normalizePosixRelPath,
  parseVerificationEvidenceStrict,
  validateAdrRefUnderWorktree,
  validateVerifySeed,
  type VerificationEvidence,
} from "./policy.js";
import {
  computeCommandVersionDigest,
  computeWorktreeContentSnapshot,
  executeAcceptanceVerification,
  findUnexpectedCommittedProtectedPaths,
  readLiveGitHeadSha,
} from "./verifier.js";

export { validateAdrRefUnderWorktree } from "./policy.js";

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

export interface SaveScopedHandoffOptions extends ScopedCommandBaseOptions {
  readonly handoffId?: string;
  readonly taskId?: string;
  readonly doneSummary: string;
  readonly nextFirstAction: string;
  readonly openQuestions?: string;
  readonly blockers?: string;
  readonly expectedHandoffId?: string;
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
      ...(options.expectedHandoffId !== undefined
        ? { expectedHandoffId: options.expectedHandoffId }
        : {}),
    });
    return { ...result, scope: bound };
  } finally {
    db.close();
  }
}

export interface SaveScopedHandoffWithLessonsOptions extends SaveScopedHandoffOptions {
  readonly lessons?: readonly string[];
}

export function saveScopedHandoffWithLessons(
  options: SaveScopedHandoffWithLessonsOptions,
): MutationResult<HandoffRecord> & {
  readonly lessons: readonly HandoffLessonCaptureResult[];
  readonly scope: BoundScopeResolution;
} {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const result = store.saveHandoffWithLessons({
      ...(options.handoffId !== undefined ? { handoffId: options.handoffId } : {}),
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      ...(options.taskId !== undefined ? { taskId: options.taskId } : {}),
      doneSummary: options.doneSummary,
      nextFirstAction: options.nextFirstAction,
      ...(options.openQuestions !== undefined ? { openQuestions: options.openQuestions } : {}),
      ...(options.blockers !== undefined ? { blockers: options.blockers } : {}),
      worktreePath: bound.worktreePath,
      actor: options.actor ?? defaultCliActor("cli:handoff:save"),
      ...(options.lessons !== undefined ? { lessons: options.lessons } : {}),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
      ...(options.expectedHandoffId !== undefined
        ? { expectedHandoffId: options.expectedHandoffId }
        : {}),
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

const HEX_SHA256_RE = /^[0-9a-f]{64}$/;

function readCurrentManifestClosurePolicyDigest(worktreePath: string): string {
  try {
    const existing = readExistingManifest(worktreePath);
    return computeManifestClosurePolicyDigest(existing?.manifest);
  } catch (error) {
    if (
      error instanceof ManifestError ||
      error instanceof PathEscapeError ||
      error instanceof UnsafeFileError
    ) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Verification blocked: .agentcarry/project.toml is invalid or unreadable.",
        { snapshotFailureReason: error.code },
      );
    }
    const errCode = typeof (error as { code?: unknown } | undefined)?.code === "string"
      ? (error as { code: string }).code
      : "MANIFEST_UNREADABLE";
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Verification blocked: .agentcarry/project.toml is invalid or unreadable.",
      { snapshotFailureReason: errCode },
    );
  }
}

/**
 * Extracts the latest human-approved manifest closure policy digest recorded in
 * immutable `audit_events` for a task (zero-migration anchor protecting `--local-only`
 * ignored manifests against pre-verify stripping of `verify_input_paths` / `verify_runtime_probes`).
 * Enforces monotonic non-downgrade: once a task has any anchored human policy event, a newer
 * human policy event missing or corrupting the anchor fails closed rather than silently falling
 * back to legacy-task exemption.
 */
export function getAnchoredTaskPolicyClosureDigest(
  store: AgentCarryStore,
  projectId: string,
  scopeId: string,
  taskId: string,
): string | null {
  const events = store.listScopeAuditEvents(projectId, scopeId, taskId);
  let sawLatestHumanPolicyEvent = false;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    const ev = events[i]!;
    if (
      ev.actorType !== "human" ||
      (ev.eventType !== "task.acceptance_policy_updated" && ev.eventType !== "task.created")
    ) {
      continue;
    }
    let parsed: Record<string, unknown> | null = null;
    if (ev.payloadJson) {
      let raw: unknown;
      try {
        raw = JSON.parse(ev.payloadJson) as unknown;
      } catch {
        throw new VerificationGateError(
          "VERIFY_CLOSURE_POLICY_DRIFT",
          `Verification blocked: human policy audit metadata for task ${taskId} is malformed. Re-anchor with: ac task set-policy ${taskId} --acceptance "<cmd>" --human-approved-policy`,
        );
      }
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        throw new VerificationGateError(
          "VERIFY_CLOSURE_POLICY_DRIFT",
          `Verification blocked: human policy audit metadata for task ${taskId} is malformed. Re-anchor with: ac task set-policy ${taskId} --acceptance "<cmd>" --human-approved-policy`,
        );
      }
      parsed = raw as Record<string, unknown>;
    }
    const hasVersionMarker =
      parsed !== null && Object.prototype.hasOwnProperty.call(parsed, "policyClosureAnchorVersion");
    const hasAnchorMarker =
      parsed !== null &&
      (hasVersionMarker ||
        Object.prototype.hasOwnProperty.call(parsed, "policyManifestClosureDigest"));
    const versionValid = parsed?.policyClosureAnchorVersion === 1;
    const digest = parsed?.policyManifestClosureDigest;
    const validDigest =
      versionValid && typeof digest === "string" && HEX_SHA256_RE.test(digest) ? digest : null;

    if (!sawLatestHumanPolicyEvent) {
      sawLatestHumanPolicyEvent = true;
      if (validDigest !== null) {
        return validDigest;
      }
      if (hasAnchorMarker) {
        throw new VerificationGateError(
          "VERIFY_CLOSURE_POLICY_DRIFT",
          `Verification blocked: human policy closure anchor for task ${taskId} is missing or malformed. Re-anchor with: ac task set-policy ${taskId} --acceptance "<cmd>" --human-approved-policy`,
        );
      }
      // Latest event has no anchor marker; scan older human policy events to reject downgrade.
      continue;
    }

    if (hasAnchorMarker || validDigest !== null) {
      throw new VerificationGateError(
        "VERIFY_CLOSURE_POLICY_DRIFT",
        `Verification blocked: human policy closure anchor for task ${taskId} was dropped by a newer unanchored policy event. Re-anchor with: ac task set-policy ${taskId} --acceptance "<cmd>" --human-approved-policy`,
      );
    }
  }
  return null;
}

function assertTaskPolicyManifestClosureMatches(
  store: AgentCarryStore,
  projectId: string,
  scopeId: string,
  taskId: string,
  worktreePath: string,
): void {
  const anchored = getAnchoredTaskPolicyClosureDigest(store, projectId, scopeId, taskId);
  if (anchored === null) {
    return;
  }
  const current = readCurrentManifestClosurePolicyDigest(worktreePath);
  if (current !== anchored) {
    throw new VerificationGateError(
      "VERIFY_CLOSURE_POLICY_DRIFT",
      `Verification blocked: .agentcarry/project.toml verify_input_paths or verify_runtime_probes changed after human policy approval for task ${taskId}. Re-anchor with: ac task set-policy ${taskId} --acceptance "<cmd>" --human-approved-policy`,
    );
  }
}

export interface AddScopedTaskOptions extends ScopedCommandBaseOptions {
  readonly taskId?: string;
  readonly title: string;
  readonly priority?: TaskPriority;
  readonly acceptanceCommand?: string;
  readonly maxVerifyAttempts?: number;
  readonly allowedProtectedPaths?: readonly string[];
  readonly baselineGitHeadSha?: string;
  /** Runtime-captured default baseline excluded from idempotency fingerprint so v7/v8 retries stay idempotent. */
  readonly defaultBaselineGitHeadSha?: string;
  /** Pre-approval frozen closure digest verified against live manifest before committing. */
  readonly policyManifestClosureDigest?: string;
  readonly discoveredFromTaskId?: string;
  readonly adrRef?: string;
}

export function addScopedTask(
  options: AddScopedTaskOptions,
): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const actor = options.actor ?? defaultCliActor("cli:task:add");
  const adrHasSecret =
    options.adrRef !== undefined && scanFieldsForSecrets({ adrRef: options.adrRef }).length > 0;
  const validatedAdrRef =
    options.adrRef === undefined
      ? undefined
      : adrHasSecret
        ? options.adrRef
        : validateAdrRefUnderWorktree(bound.worktreePath, options.adrRef);
  const explicitBaseline = options.baselineGitHeadSha;
  const defaultBaseline =
    explicitBaseline !== undefined
      ? undefined
      : options.defaultBaselineGitHeadSha !== undefined
        ? options.defaultBaselineGitHeadSha
        : options.acceptanceCommand !== undefined && actor.actorType === "human"
          ? readLiveGitHeadSha(bound.worktreePath)
          : undefined;

  let policyManifestClosureDigest: string | undefined;
  if (options.acceptanceCommand !== undefined && actor.actorType === "human") {
    const liveClosureDigest = readCurrentManifestClosurePolicyDigest(bound.worktreePath);
    if (options.policyManifestClosureDigest !== undefined) {
      if (
        !HEX_SHA256_RE.test(options.policyManifestClosureDigest) ||
        options.policyManifestClosureDigest !== liveClosureDigest
      ) {
        throw new VerificationGateError(
          "VERIFY_CLOSURE_POLICY_DRIFT",
          "Policy approval rejected: .agentcarry/project.toml verify_input_paths or verify_runtime_probes changed during approval. Re-run to approve the updated closure policy.",
        );
      }
      policyManifestClosureDigest = options.policyManifestClosureDigest;
    } else {
      policyManifestClosureDigest = liveClosureDigest;
    }
  }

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
      ...(explicitBaseline !== undefined ? { baselineGitHeadSha: explicitBaseline } : {}),
      ...(defaultBaseline !== undefined ? { defaultBaselineGitHeadSha: defaultBaseline } : {}),
      ...(policyManifestClosureDigest !== undefined ? { policyManifestClosureDigest } : {}),
      ...(options.allowedProtectedPaths !== undefined
        ? { allowedProtectedPaths: options.allowedProtectedPaths }
        : {}),
      ...(options.discoveredFromTaskId !== undefined
        ? { discoveredFromTaskId: options.discoveredFromTaskId }
        : {}),
      ...(validatedAdrRef !== undefined ? { adrRef: validatedAdrRef } : {}),
      actor,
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
  if (
    "status" in options ||
    "acceptanceCommand" in options ||
    "maxVerifyAttempts" in options ||
    "allowedProtectedPaths" in options ||
    "baselineGitHeadSha" in options
  ) {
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

function resolveReplayBeforeRevision(
  store: AgentCarryStore,
  projectId: string,
  scopeId: string,
  taskId: string,
  eventType: string,
  idempotencyKey: string | undefined,
): number | undefined {
  if (idempotencyKey === undefined) {
    return undefined;
  }
  const prior = store
    .listScopeAuditEvents(projectId, scopeId, taskId)
    .find((event) => event.eventType === eventType && event.idempotencyKey === idempotencyKey);
  if (!prior?.beforeJson) {
    return undefined;
  }
  try {
    const before = JSON.parse(prior.beforeJson) as { revision?: unknown } | null;
    if (before && typeof before.revision === "number") {
      return before.revision;
    }
  } catch {
    // Corrupt historical beforeJson falls back to current revision so store validation handles it safely.
  }
  return undefined;
}

export function cancelScopedTask(options: CancelScopedTaskOptions): MutationResult<TaskRecord> & { readonly scope: BoundScopeResolution } {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) throw new EntityNotFoundError("task", options.taskId);
    const replayExpectedRevision =
      options.expectedRevision === undefined
        ? resolveReplayBeforeRevision(
            store,
            bound.projectId,
            bound.scopeId,
            options.taskId,
            "task.cancelled",
            options.idempotencyKey,
          )
        : undefined;
    const result = store.cancelTask({
      projectId: bound.projectId, scopeId: bound.scopeId, taskId: options.taskId,
      expectedRevision: options.expectedRevision ?? replayExpectedRevision ?? existing.revision, reason: options.reason,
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

export interface ProjectTaskRefGroup {
  readonly scopeId: string;
  readonly gitRef: string;
  readonly worktreePath: string;
  readonly isCurrentScope: boolean;
  readonly tasks: readonly TaskRecord[];
}

export interface ProjectTasksAcrossRefsResult {
  readonly scope: BoundScopeResolution;
  readonly scopes: readonly ProjectTaskRefGroup[];
  readonly tasks: readonly {
    readonly task: TaskRecord;
    readonly gitRef: string;
    readonly worktreePath: string;
    readonly isCurrentScope: boolean;
  }[];
}

/**
 * Read-only same-project cross-ref task aggregation (M2 Step 1c).
 * Scope is re-bound from the caller's cwd; SQLite opens `{ readOnly: true }`
 * (zero writes, zero migrations, zero cross-project leakage by INNER JOIN).
 * Ordering: current scope first, then gitRef ASC, scopeId ASC, deterministic task order.
 */
export function listProjectTasksAcrossRefs(options: {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly statuses?: readonly TaskStatus[];
} = {}): ProjectTasksAcrossRefsResult {
  const bound = resolveWorkflowBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const joined = store.listProjectTasksWithScope(bound.projectId);
    const grouped = new Map<
      string,
      { readonly scopeId: string; readonly gitRef: string; readonly worktreePath: string; tasks: TaskRecord[] }
    >();
    for (const row of joined) {
      const bucket = grouped.get(row.scope.scopeId) ?? {
        scopeId: row.scope.scopeId,
        gitRef: row.scope.gitRef,
        worktreePath: row.scope.worktreePath,
        tasks: [],
      };
      bucket.tasks.push(row.task);
      grouped.set(row.scope.scopeId, bucket);
    }
    const statuses = options.statuses;
    const scopeGroups: ProjectTaskRefGroup[] = [...grouped.values()]
      .map((bucket) => ({
        scopeId: bucket.scopeId,
        gitRef: bucket.gitRef,
        worktreePath: bucket.worktreePath,
        isCurrentScope: bucket.scopeId === bound.scopeId,
        tasks: sortTasksDeterministically(
          statuses === undefined ? bucket.tasks : bucket.tasks.filter((t) => statuses.includes(t.status)),
        ),
      }))
      .filter((group) => group.tasks.length > 0)
      .sort((a, b) => {
        if (a.isCurrentScope !== b.isCurrentScope) {
          return a.isCurrentScope ? -1 : 1;
        }
        const refDiff = a.gitRef < b.gitRef ? -1 : a.gitRef > b.gitRef ? 1 : 0;
        if (refDiff !== 0) {
          return refDiff;
        }
        return a.scopeId < b.scopeId ? -1 : a.scopeId > b.scopeId ? 1 : 0;
      });
    return {
      scope: bound,
      scopes: scopeGroups,
      tasks: scopeGroups.flatMap((group) =>
        group.tasks.map((task) => ({
          task,
          gitRef: group.gitRef,
          worktreePath: group.worktreePath,
          isCurrentScope: group.isCurrentScope,
        })),
      ),
    };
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
  const actor = options.actor ?? defaultCliActor("cli:task:claim");
  let result: MutationResult<TaskRecord>;
  const { db, store } = openWritableStore(bound);
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    const replayExpectedRevision =
      options.expectedRevision === undefined
        ? resolveReplayBeforeRevision(
            store,
            bound.projectId,
            bound.scopeId,
            options.taskId,
            "task.claimed",
            options.idempotencyKey,
          )
        : undefined;
    result = store.claimTask({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: options.taskId,
      expectedRevision: options.expectedRevision ?? replayExpectedRevision ?? existing.revision,
      actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
  } finally {
    db.close();
  }
  // M2 Step 2a: deterministic checkpoint AFTER closing primary DB handle on a fresh claim.
  // A checkpoint failure/timeout must never affect or roll back the claim itself.
  if (!result.replayed) {
    try {
      recordScopedRecoveryCheckpoint({
        boundScope: bound,
        triggerSource: "task_claim",
        actor,
        throttleMs: RECOVERY_WORKFLOW_THROTTLE_MS,
      });
    } catch {
      // Checkpointing is best-effort observability; claim result is authoritative.
    }
  }
  return { ...result, scope: bound };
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
    const priorReplayRevision = resolveReplayBeforeRevision(
      store,
      bound.projectId,
      bound.scopeId,
      options.taskId,
      "task.updated",
      options.idempotencyKey,
    );
    if (
      priorReplayRevision === undefined &&
      existing.status !== "ready" &&
      existing.status !== "in_progress"
    ) {
      throw new StoreError(
        "INVALID_STATUS_TRANSITION",
        `Task ${existing.taskId} cannot be suspended from status "${existing.status}"`,
      );
    }
    const result = store.updateTask({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: options.taskId,
      expectedRevision: options.expectedRevision ?? priorReplayRevision ?? existing.revision,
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
    const priorReplayRevision = resolveReplayBeforeRevision(
      store,
      bound.projectId,
      bound.scopeId,
      options.taskId,
      "task.updated",
      options.idempotencyKey,
    );
    if (priorReplayRevision === undefined && existing.status !== "suspended") {
      throw new StoreError(
        "INVALID_STATUS_TRANSITION",
        `Task ${existing.taskId} can only be resumed from status "suspended" (current="${existing.status}")`,
      );
    }
    const result = store.updateTask({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      taskId: options.taskId,
      expectedRevision: options.expectedRevision ?? priorReplayRevision ?? existing.revision,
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
  readonly absentInputPaths: readonly string[];
}

class VerifyReplayShortCircuit extends Error {
  readonly replay: MutationResult<TaskRecord>;
  constructor(replay: MutationResult<TaskRecord>) {
    super("VERIFY_REPLAY_SHORT_CIRCUIT");
    this.replay = replay;
  }
}

export function verifyScopedTask(options: VerifyScopedTaskOptions): VerifyScopedTaskResult {
  const bound = resolveWorkflowBoundScope(options);
  const { db, store } = openWritableStore(bound);
  let dbClosed = false;
  try {
    const existing = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!existing) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    if (options.idempotencyKey === undefined && existing.status !== "in_progress") {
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
    if (options.idempotencyKey === undefined && existing.revision !== expectedRevision) {
      throw new StoreError(
        "REVISION_CONFLICT",
        `Stale revision for ${existing.taskId}: expected ${expectedRevision}, actual ${existing.revision}`,
      );
    }

    const validatedSeed =
      options.seed !== undefined ? validateVerifySeed(options.seed) : undefined;
    const rawDirtyPathsForScan = (options.allowDirtyProtectedPaths ?? []).filter(
      (p): p is string => typeof p === "string",
    );
    const verifyPreSecrets = scanFieldsForSecrets({
      ...(validatedSeed !== undefined ? { seed: validatedSeed } : {}),
      ...(rawDirtyPathsForScan.length > 0
        ? { allowDirtyProtectedPaths: rawDirtyPathsForScan.join("\n") }
        : {}),
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
    if (verifyPreSecrets.length > 0) {
      throw new SecurityGateError(
        "SECRET_DETECTED",
        `Verification blocked before execution: high-confidence secret pattern detected (${verifyPreSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never passed to verify commands or stored.`,
        { findings: verifyPreSecrets },
      );
    }

    assertTaskPolicyManifestClosureMatches(
      store,
      bound.projectId,
      bound.scopeId,
      existing.taskId,
      bound.worktreePath,
    );

    const effectiveDirtyAllowedProtectedPaths = [
      ...new Set(
        [
          ...existing.allowedProtectedPaths,
          ...(options.allowDirtyProtectedPaths ?? []),
        ]
          .map(normalizePosixRelPath)
          .filter(Boolean),
      ),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const effectiveCommittedAllowedProtectedPaths = [
      ...new Set(existing.allowedProtectedPaths.map(normalizePosixRelPath).filter(Boolean)),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    let recorded: MutationResult<TaskRecord>;
    let stdout = "";
    let stderr = "";
    let absentInputPaths: readonly string[] = [];
    let fallbackEvidence: VerificationEvidence | undefined;
    let unkeyedStartedAfterSeq: number | undefined;

    if (options.idempotencyKey !== undefined) {
      // Fast O(1) lookup first: returns existing replay or fails closed on conflict/in-flight
      // without snapshotting or creating an orphan claim if pre-spawn gates later throw.
      const preCheck = store.claimTaskVerificationExecution({
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        taskId: existing.taskId,
        expectedRevision,
        explicitExpectedRevision: options.expectedRevision !== undefined,
        allowDirtyProtectedPaths: effectiveDirtyAllowedProtectedPaths,
        seed: validatedSeed ?? null,
        isolatedWorktree: options.isolatedWorktree === true,
        dryRunLookupOnly: true,
        actor,
        idempotencyKey: options.idempotencyKey,
      });
      if (preCheck.kind === "replayed") {
        recorded = preCheck.result;
      } else {
        let activeClaimEventId: string | undefined;
        try {
          const execRes = executeAcceptanceVerification({
            projectId: bound.projectId,
            scopeId: bound.scopeId,
            taskId: existing.taskId,
            worktreePath: bound.worktreePath,
            gitRef: bound.gitRef,
            acceptanceCommand: existing.acceptanceCommand,
            ...(effectiveDirtyAllowedProtectedPaths.length > 0
              ? { allowDirtyProtectedPaths: effectiveDirtyAllowedProtectedPaths }
              : {}),
            ...(effectiveCommittedAllowedProtectedPaths.length > 0
              ? { allowCommittedProtectedPaths: effectiveCommittedAllowedProtectedPaths }
              : {}),
            ...(existing.baselineGitHeadSha !== null
              ? { baselineGitHeadSha: existing.baselineGitHeadSha }
              : {}),
            ...(validatedSeed !== undefined ? { seed: validatedSeed } : {}),
            ...(options.isolatedWorktree === true ? { isolatedWorktree: true } : {}),
            ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            onBeforeExecute: () => {
              const claim = store.claimTaskVerificationExecution({
                projectId: bound.projectId,
                scopeId: bound.scopeId,
                taskId: existing.taskId,
                expectedRevision,
                explicitExpectedRevision: options.expectedRevision !== undefined,
                allowDirtyProtectedPaths: effectiveDirtyAllowedProtectedPaths,
                seed: validatedSeed ?? null,
                isolatedWorktree: options.isolatedWorktree === true,
                actor,
                idempotencyKey: options.idempotencyKey!,
              });
              if (claim.kind === "replayed") {
                throw new VerifyReplayShortCircuit(claim.result);
              }
              if (claim.kind === "claimed") {
                activeClaimEventId = claim.claimEventId;
              }
            },
          });
          stdout = execRes.stdout;
          stderr = execRes.stderr;
          absentInputPaths = execRes.absentInputPaths;
          fallbackEvidence = execRes.evidence;
          try {
            recorded = store.recordTaskVerification({
              projectId: bound.projectId,
              scopeId: bound.scopeId,
              taskId: existing.taskId,
              expectedRevision,
              evidence: execRes.evidence,
              ...(activeClaimEventId !== undefined ? { claimEventId: activeClaimEventId } : {}),
              actor,
              idempotencyKey: options.idempotencyKey,
            });
          } catch (recordErr) {
            if (activeClaimEventId !== undefined) {
              try {
                const reasonCode =
                  recordErr instanceof StoreError || recordErr instanceof VerificationGateError
                    ? recordErr.code
                    : "RECORD_FAILED";
                store.recordTaskVerificationAborted({
                  projectId: bound.projectId,
                  scopeId: bound.scopeId,
                  taskId: existing.taskId,
                  claimEventId: activeClaimEventId,
                  reasonCode,
                  actor,
                });
              } catch {
                // Preserve original persistence error if abort audit cannot be written.
              }
            }
            throw recordErr;
          }
        } catch (error) {
          if (error instanceof VerifyReplayShortCircuit) {
            recorded = error.replay;
          } else {
            throw error;
          }
        }
      }
    } else {
      const execRes = executeAcceptanceVerification({
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        taskId: existing.taskId,
        worktreePath: bound.worktreePath,
        gitRef: bound.gitRef,
        acceptanceCommand: existing.acceptanceCommand,
        ...(effectiveDirtyAllowedProtectedPaths.length > 0
          ? { allowDirtyProtectedPaths: effectiveDirtyAllowedProtectedPaths }
          : {}),
        ...(effectiveCommittedAllowedProtectedPaths.length > 0
          ? { allowCommittedProtectedPaths: effectiveCommittedAllowedProtectedPaths }
          : {}),
        ...(existing.baselineGitHeadSha !== null
          ? { baselineGitHeadSha: existing.baselineGitHeadSha }
          : {}),
        ...(validatedSeed !== undefined ? { seed: validatedSeed } : {}),
        ...(options.isolatedWorktree === true ? { isolatedWorktree: true } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        onBeforeExecute: () => {
          unkeyedStartedAfterSeq = store.getLatestTaskVerifyAuditSeq(
            bound.projectId,
            bound.scopeId,
            existing.taskId,
          );
        },
      });
      stdout = execRes.stdout;
      stderr = execRes.stderr;
      absentInputPaths = execRes.absentInputPaths;
      fallbackEvidence = execRes.evidence;
      recorded = store.recordTaskVerification({
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        taskId: existing.taskId,
        expectedRevision,
        evidence: execRes.evidence,
        ...(unkeyedStartedAfterSeq !== undefined
          ? { startedAfterSeq: unkeyedStartedAfterSeq }
          : {}),
        actor,
      });
    }

    const recordedEvidence: VerificationEvidence | undefined = recorded.record
      .verificationEvidenceJson
      ? (JSON.parse(recorded.record.verificationEvidenceJson) as VerificationEvidence)
      : fallbackEvidence;
    if (!recordedEvidence) {
      throw new StoreError(
        "CORRUPT_IDEMPOTENT_EVENT",
        `Verification event ${recorded.eventId} is missing verification evidence`,
      );
    }

    // Close primary DB handle before recording best-effort checkpoint (avoids nested write handles)
    // and record BEFORE post-verify gate throws so every committed verify attempt is checkpointed.
    db.close();
    dbClosed = true;

    if (!recorded.replayed) {
      try {
        recordScopedRecoveryCheckpoint({
          boundScope: bound,
          triggerSource: "task_verify",
          actor,
          throttleMs: RECOVERY_WORKFLOW_THROTTLE_MS,
        });
      } catch {
        // Checkpointing is best-effort observability; verify result/exception is authoritative.
      }
    }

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
    if (
      Array.isArray(recordedEvidence.unexpectedCommittedProtectedPaths) &&
      recordedEvidence.unexpectedCommittedProtectedPaths.length > 0
    ) {
      throw new VerificationGateError(
        "PROTECTED_PATH_COMMITTED",
        `Verification command committed protected test/config path(s): ${recordedEvidence.unexpectedCommittedProtectedPaths.join(", ")}`,
        {
          unexpectedCommittedProtectedPaths: recordedEvidence.unexpectedCommittedProtectedPaths,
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
      recorded.record.maxVerifyAttempts !== null &&
      typeof recordedEvidence.attempts === "number" &&
      recordedEvidence.attempts > recorded.record.maxVerifyAttempts
    ) {
      throw new VerificationGateError(
        "VERIFICATION_ATTEMPTS_EXCEEDED",
        `Verification for task ${existing.taskId} exceeded maxVerifyAttempts (${recordedEvidence.attempts}/${recorded.record.maxVerifyAttempts}) on snapshot ${recordedEvidence.contentTreeDigest.slice(0, 16)}. Fix the code so the content tree changes before re-verifying.`,
        {
          attempts: recordedEvidence.attempts,
          maxVerifyAttempts: recorded.record.maxVerifyAttempts,
          contentTreeDigest: recordedEvidence.contentTreeDigest,
          evidence: recordedEvidence,
        },
      );
    }

    return {
      ...recorded,
      scope: bound,
      evidence: recordedEvidence,
      stdout,
      stderr,
      absentInputPaths,
    };
  } finally {
    if (!dbClosed) {
      db.close();
    }
  }
}

export interface SetScopedTaskPolicyOptions extends ScopedCommandBaseOptions {
  readonly taskId: string;
  readonly expectedRevision?: number;
  /** Revision observed before interactive human approval; locks fresh writes against TOCTOU while allowing idempotent replays. */
  readonly approvalRevision?: number;
  readonly acceptanceCommand: string;
  readonly maxVerifyAttempts?: number | null;
  readonly allowedProtectedPaths?: readonly string[];
  /** Explicit human opt-in to re-anchor baselineGitHeadSha to live HEAD (preserved by default once set). */
  readonly refreshBaseline?: boolean;
  readonly baselineGitHeadSha?: string | null;
  /** Pre-approval baseline anchored only when the task previously had no baselineGitHeadSha. */
  readonly defaultBaselineGitHeadSha?: string;
  /** Pre-approval frozen closure digest verified against live manifest before committing. */
  readonly policyManifestClosureDigest?: string;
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
    const replayExpectedRevision =
      options.expectedRevision === undefined
        ? resolveReplayBeforeRevision(
            store,
            bound.projectId,
            bound.scopeId,
            options.taskId,
            "task.acceptance_policy_updated",
            options.idempotencyKey,
          )
        : undefined;
    const effectiveExpectedRevision =
      options.expectedRevision ?? replayExpectedRevision ?? options.approvalRevision ?? existing.revision;
    const actor = options.actor ?? defaultCliActor("cli:task:set-policy");
    const explicitBaselineGitHeadSha =
      options.baselineGitHeadSha !== undefined
        ? options.baselineGitHeadSha
        : options.refreshBaseline === true
          ? readLiveGitHeadSha(bound.worktreePath)
          : undefined;
    const defaultBaselineGitHeadSha =
      explicitBaselineGitHeadSha === undefined &&
      existing.baselineGitHeadSha === null &&
      existing.status === "ready"
        ? (options.defaultBaselineGitHeadSha ?? readLiveGitHeadSha(bound.worktreePath))
        : undefined;
    let policyManifestClosureDigest: string | undefined;
    if (actor.actorType === "human") {
      const liveClosureDigest = readCurrentManifestClosurePolicyDigest(bound.worktreePath);
      if (options.policyManifestClosureDigest !== undefined) {
        if (
          !HEX_SHA256_RE.test(options.policyManifestClosureDigest) ||
          options.policyManifestClosureDigest !== liveClosureDigest
        ) {
          throw new VerificationGateError(
            "VERIFY_CLOSURE_POLICY_DRIFT",
            `Policy approval rejected: .agentcarry/project.toml verify_input_paths or verify_runtime_probes changed during approval for task ${existing.taskId}. Re-run to approve the updated closure policy.`,
          );
        }
        policyManifestClosureDigest = options.policyManifestClosureDigest;
      } else {
        policyManifestClosureDigest = liveClosureDigest;
      }
    }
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
      ...(explicitBaselineGitHeadSha !== undefined
        ? { baselineGitHeadSha: explicitBaselineGitHeadSha }
        : {}),
      ...(defaultBaselineGitHeadSha !== undefined
        ? { defaultBaselineGitHeadSha }
        : {}),
      ...(policyManifestClosureDigest !== undefined ? { policyManifestClosureDigest } : {}),
      ...(options.allowedProtectedPaths !== undefined
        ? { allowedProtectedPaths: options.allowedProtectedPaths }
        : {}),
      actor,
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
    const replayExpectedRevision =
      options.expectedRevision === undefined
        ? resolveReplayBeforeRevision(
            store,
            bound.projectId,
            bound.scopeId,
            existing.taskId,
            "task.completed",
            options.idempotencyKey,
          )
        : undefined;
    const targetExpectedRevision =
      options.expectedRevision ?? replayExpectedRevision ?? existing.revision;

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
    const allowDirtyProtectedPaths: readonly string[] = [
      ...new Set(
        [
          ...existing.allowedProtectedPaths,
          ...(parsedEvidence?.allowDirtyProtectedPaths ?? []),
        ]
          .map(normalizePosixRelPath)
          .filter(Boolean),
      ),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const allowCommittedProtectedPaths: readonly string[] = [
      ...new Set(existing.allowedProtectedPaths.map(normalizePosixRelPath).filter(Boolean)),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    let liveSnapshot: ReturnType<typeof computeWorktreeContentSnapshot>;
    let unexpectedCommittedProtectedPaths: string[];
    try {
      assertTaskPolicyManifestClosureMatches(
        store,
        bound.projectId,
        bound.scopeId,
        existing.taskId,
        bound.worktreePath,
      );
      liveSnapshot = computeWorktreeContentSnapshot(bound.worktreePath, bound.gitRef);
      unexpectedCommittedProtectedPaths = findUnexpectedCommittedProtectedPaths({
        worktreePath: bound.worktreePath,
        baselineGitHeadSha: existing.baselineGitHeadSha,
        currentGitHeadSha: liveSnapshot.gitHeadSha,
        allowProtectedPaths: allowCommittedProtectedPaths,
      });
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
      ...(allowCommittedProtectedPaths.length > 0
        ? { allowCommittedProtectedPaths }
        : {}),
      ...(existing.baselineGitHeadSha !== null
        ? { baselineGitHeadSha: existing.baselineGitHeadSha }
        : {}),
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
      ...(unexpectedCommittedProtectedPaths.length > 0
        ? { unexpectedCommittedProtectedPaths }
        : {}),
      actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });

    return { ...result, scope: bound };
  } finally {
    db.close();
  }
}
