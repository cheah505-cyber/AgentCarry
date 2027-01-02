import type { DbAdapter } from "../index.js";
import { SecurityGateError, type SecretFinding } from "../../security/index.js";
import type { VerificationGateErrorCode } from "../verify/policy.js";
import { buildHandoffLessonFields, validateHandoffLessons } from "../handoff/lessons.js";
import { MAX_HANDOFF_LESSONS_TOTAL_TOKENS } from "./types.js";
import { StoreCore, type AuditEventQueryOptions } from "./audit-repo.js";
import { ApprovalRepository, executeApprovalAction } from "./approval-repo.js";
import { CapsuleRepository } from "./capsule-repo.js";
import { CheckpointRepository } from "./checkpoint-repo.js";
import { StoreError } from "./errors.js";
import { HandoffRepository } from "./handoff-repo.js";
import { MemoryRepository } from "./memory-repo.js";
import { ProjectRepository } from "./project-repo.js";
import { TaskRepository } from "./task-repo.js";
import { normalizeIdempotencyKey } from "./store-helpers.js";
import type {
  ActorContext,
  ApprovalExecutionResult,
  ApprovalRequestRecord,
  ApprovalResolutionResult,
  AuditEventRecord,
  CapsuleRecord,
  RecoveryCheckpointRecord,
  SaveRecoveryCheckpointInput,
  SaveRecoveryCheckpointResult,
  ClaimTaskInput,
  CancelTaskInput,
  CompleteTaskInput,
  ConfirmMemoryEntryInput,
  CreateApprovalRequestInput,
  CreateMemoryEntryInput,
  CreateTaskInput,
  HandoffLessonCaptureResult,
  HandoffRecord,
  HibernateProjectInput,
  ListMemoryEntriesFilter,
  SearchMemoryEntriesFilter,
  MemoryEntryRecord,
  MemoryMutationResult,
  MutationResult,
  ProjectRecord,
  PromoteMemoryEntryInput,
  QuarantineMemoryEntryInput,
  RecordTaskVerificationInput,
  ClaimTaskVerificationExecutionInput,
  ClaimTaskVerificationExecutionResult,
  RegisterProjectInput,
  RetireMemoryEntryInput,
  ReviseMemoryEntryInput,
  ReviseMemoryEntryResult,
  RegisterScopeInput,
  ResolveApprovalRequestInput,
  SaveHandoffInput,
  SaveHandoffWithLessonsInput,
  ScopeRecord,
  SetTaskAcceptancePolicyInput,
  TaskRecord,
  UpdateTaskInput,
  WakeProjectInput,
  WakeProjectRecord,
} from "./types.js";

export {
  APPROVAL_ACTIONS,
  DEFAULT_APPROVAL_TTL_MS,
  MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT,
  MAX_APPROVAL_TTL_MS,
  DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS,
  DEFAULT_SCOPED_L2_PRIME_BUDGET,
  MAX_SINGLE_SCOPED_L2_MEMORY_TOKENS,
  HOOK_CHECKPOINT_TRIGGER_SOURCES,
} from "./types.js";

export {
  EntityNotFoundError,
  IdempotencyConflictError,
  RevisionConflictError,
  ScopeMismatchError,
  StoreError,
  TaskClaimConflictError,
} from "./errors.js";
export {
  estimateBilingualTokens,
  estimateProjectedL1RenderedTokens,
  normalizeIdempotencyKey,
  sha256Hex,
} from "./store-helpers.js";
export {
  DEFAULT_MAX_L1_MEMORY_SLOTS,
  DEFAULT_MAX_L1_MEMORY_TOKENS,
  DEFAULT_PRIME_BASE_OVERHEAD_TOKENS,
  MAX_CAPSULE_SUMMARY_BYTES,
  MAX_CAPSULE_SUMMARY_TOKENS,
  MAX_HANDOFF_BYTES,
  MAX_HANDOFF_LESSONS,
  MAX_HANDOFF_LESSONS_TOTAL_TOKENS,
  MAX_HANDOFF_TOKENS,
  MAX_MEMORY_BYTES,
  MAX_SINGLE_L1_MEMORY_TOKENS,
  type ActorContext,
  type ActorType,
  type ApprovalAction,
  type ApprovalExecutionResult,
  type ApprovalRequestRecord,
  type ApprovalResolutionResult,
  type ApprovalState,
  type AuditEventRecord,
  type CapsuleRecord,
  type CapsuleState,
  type CheckpointSkipReason,
  type CheckpointTriggerSource,
  type CheckpointVerifySummary,
  type ClaimTaskInput,
  type CancelTaskInput,
  type CompleteTaskInput,
  type ConfirmMemoryEntryInput,
  type CreateApprovalRequestInput,
  type CreateMemoryEntryInput,
  type CreateTaskInput,
  type HandoffLessonCaptureResult,
  type HandoffRecord,
  type HandoffState,
  type HibernateProjectInput,
  type ListMemoryEntriesFilter,
  type SearchMemoryEntriesFilter,
  type MemoryCategory,
  type MemoryEntryRecord,
  type MemoryMutationResult,
  type MemoryState,
  type MemoryTier,
  type MutationResult,
  type ProjectRecord,
  type ProjectState,
  type PromoteMemoryEntryInput,
  type QuarantineMemoryEntryInput,
  type RecordTaskVerificationInput,
  type ClaimTaskVerificationExecutionInput,
  type ClaimTaskVerificationExecutionResult,
  type RecoveryCheckpointRecord,
  type RegisterProjectInput,
  type RegisterScopeInput,
  type ResolveApprovalRequestInput,
  type RetireMemoryEntryInput,
  type ReviseMemoryEntryInput,
  type ReviseMemoryEntryResult,
  type SaveHandoffInput,
  type SaveHandoffWithLessonsInput,
  type SaveRecoveryCheckpointInput,
  type SaveRecoveryCheckpointResult,
  type ScopeRecord,
  type SetTaskAcceptancePolicyInput,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
  type UpdateTaskInput,
  type WakeProjectInput,
  type WakeProjectRecord,
} from "./types.js";

/**
 * State-First repository facade committing business state mutations and audit_events
 * in the same SQLite transaction with strict idempotency keys and optimistic revisions.
 * Domain logic is delegated to focused repositories under `src/core/db/`.
 */
export class AgentCarryStore {
  readonly #core: StoreCore;
  readonly #projects: ProjectRepository;
  readonly #tasks: TaskRepository;
  readonly #handoffs: HandoffRepository;
  readonly #memories: MemoryRepository;
  readonly #capsules: CapsuleRepository;
  readonly #approvals: ApprovalRepository;
  readonly #checkpoints: CheckpointRepository;

  constructor(db: DbAdapter) {
    this.#core = new StoreCore(db);
    this.#projects = new ProjectRepository(this.#core);
    this.#tasks = new TaskRepository(this.#core);
    this.#handoffs = new HandoffRepository(this.#core);
    this.#memories = new MemoryRepository(this.#core);
    this.#capsules = new CapsuleRepository(this.#core);
    this.#approvals = new ApprovalRepository(this.#core);
    this.#checkpoints = new CheckpointRepository(this.#core);
  }

  registerProject(input: RegisterProjectInput): MutationResult<ProjectRecord> {
    return this.#projects.registerProject(input);
  }

  registerScope(input: RegisterScopeInput): MutationResult<ScopeRecord> {
    return this.#projects.registerScope(input);
  }

  getProject(projectId: string): ProjectRecord | undefined {
    return this.#projects.getProject(projectId);
  }

  getScope(projectId: string, scopeId: string): ScopeRecord | undefined {
    return this.#projects.getScope(projectId, scopeId);
  }

  listScopes(projectId: string): ScopeRecord[] {
    return this.#projects.listScopes(projectId);
  }

  createTask(input: CreateTaskInput): MutationResult<TaskRecord> {
    return this.#tasks.createTask(input);
  }

  claimTask(input: ClaimTaskInput): MutationResult<TaskRecord> {
    return this.#tasks.claimTask(input);
  }

  updateTask(input: UpdateTaskInput): MutationResult<TaskRecord> {
    return this.#tasks.updateTask(input);
  }

  cancelTask(input: CancelTaskInput): MutationResult<TaskRecord> {
    return this.#tasks.cancelTask(input);
  }

  setTaskAcceptancePolicy(input: SetTaskAcceptancePolicyInput): MutationResult<TaskRecord> {
    return this.#tasks.setTaskAcceptancePolicy(input);
  }

  getLatestTaskVerifyAuditSeq(projectId: string, scopeId: string, taskId: string): number {
    return this.#tasks.getLatestTaskVerifyAuditSeq(projectId, scopeId, taskId);
  }

  claimTaskVerificationExecution(
    input: ClaimTaskVerificationExecutionInput,
  ): ClaimTaskVerificationExecutionResult {
    return this.#tasks.claimTaskVerificationExecution(input);
  }

  recordTaskVerificationAborted(input: {
    readonly projectId: string;
    readonly scopeId: string;
    readonly taskId: string;
    readonly claimEventId: string;
    readonly reasonCode: string;
    readonly actor: ActorContext;
  }): string {
    return this.#tasks.recordTaskVerificationAborted(input);
  }

  recordTaskVerification(input: RecordTaskVerificationInput): MutationResult<TaskRecord> {
    return this.#tasks.recordTaskVerification(input);
  }

  completeTask(input: CompleteTaskInput): MutationResult<TaskRecord> {
    return this.#tasks.completeTask(input);
  }

  recordTaskCompleteRejection(input: {
    readonly projectId: string;
    readonly scopeId: string;
    readonly taskId: string;
    readonly expectedRevision: number;
    readonly reasonCode: VerificationGateErrorCode;
    readonly actor: ActorContext;
  }): { readonly recorded: true } | { readonly recorded: false; readonly reason: "STATUS_MISMATCH" | "REVISION_CONFLICT" } {
    return this.#tasks.recordTaskCompleteRejection(input);
  }

  getTask(projectId: string, scopeId: string, taskId: string): TaskRecord | undefined {
    return this.#tasks.getTask(projectId, scopeId, taskId);
  }

  listTasks(projectId: string, scopeId: string): TaskRecord[] {
    return this.#tasks.listTasks(projectId, scopeId);
  }

  /** Same-project cross-ref aggregation (read-only callers only). */
  listProjectTasksWithScope(projectId: string): readonly {
    readonly task: TaskRecord;
    readonly scope: { readonly scopeId: string; readonly gitRef: string; readonly worktreePath: string };
  }[] {
    return this.#tasks.listProjectTasksWithScope(projectId);
  }

  saveHandoff(input: SaveHandoffInput): MutationResult<HandoffRecord> {
    if (
      "lessons" in input &&
      (input as { readonly lessons?: unknown }).lessons !== undefined
    ) {
      throw new StoreError(
        "USE_SAVE_HANDOFF_WITH_LESSONS",
        "Handoff lessons must be persisted via saveHandoffWithLessons so handoff and lesson writes stay atomic and idempotent.",
      );
    }
    return this.#handoffs.saveHandoff(input);
  }

  /**
   * Atomically validates and persists a handoff together with all proposed lesson
   * memory entries in one SQLite transaction. Any lesson precondition, quarantine,
   * actual-ID token budget overrun, or storage failure rolls back the handoff and
   * every earlier lesson while preserving secret-blocked handoff audit trails.
   */
  saveHandoffWithLessons(
    input: SaveHandoffWithLessonsInput,
  ): MutationResult<HandoffRecord> & { readonly lessons: readonly HandoffLessonCaptureResult[] } {
    const { worktreePath, lessons: rawLessons, ...handoffInput } = input;
    const validation = validateHandoffLessons({
      lessons: rawLessons ?? [],
      ...(handoffInput.taskId !== undefined ? { taskId: handoffInput.taskId } : {}),
    });
    if (!validation.ok) {
      if (validation.kind === "blocked") {
        if (
          validation.securityCode === "SECRET_DETECTED" &&
          validation.findings &&
          validation.findings.length > 0
        ) {
          this.#handoffs.recordBlockedHandoffSecret(handoffInput, validation.findings);
        }
        throw new SecurityGateError(
          validation.securityCode,
          `Handoff lesson write blocked: ${validation.message}`,
          ...(validation.findings ? [{ findings: validation.findings }] : []),
        );
      }
      throw new StoreError(validation.code, validation.message);
    }
    if (validation.lessons.length === 0) {
      const handoff = this.#handoffs.saveHandoff(handoffInput);
      return { ...handoff, lessons: [] };
    }

    let blockedHandoffFindings: readonly SecretFinding[] | null = null;
    try {
      return this.#core.db.transaction(() => {
        const baseKey = normalizeIdempotencyKey(handoffInput.idempotencyKey);
        let handoff: MutationResult<HandoffRecord>;
        try {
          handoff = this.#handoffs.saveHandoff({
            ...handoffInput,
            lessons: validation.lessons,
          });
        } catch (error) {
          if (error instanceof SecurityGateError && error.code === "SECRET_DETECTED") {
            const findings = error.details?.findings;
            if (Array.isArray(findings)) {
              blockedHandoffFindings = findings as readonly SecretFinding[];
            }
          }
          throw error;
        }
        const lessons: HandoffLessonCaptureResult[] = [];
        let actualTotalTokens = 0;
        for (let i = 0; i < validation.lessons.length; i += 1) {
          const fields = buildHandoffLessonFields({
            lesson: validation.lessons[i]!,
            handoffId: handoff.record.handoffId,
            eventId: handoff.eventId,
            ...(handoffInput.taskId !== undefined ? { taskId: handoffInput.taskId } : {}),
          });
          actualTotalTokens += fields.estimatedTokens;
          if (actualTotalTokens > MAX_HANDOFF_LESSONS_TOTAL_TOKENS) {
            throw new StoreError(
              "HANDOFF_LESSONS_TOTAL_TOKEN_LIMIT",
              `combined --lesson candidates exceed ${MAX_HANDOFF_LESSONS_TOTAL_TOKENS} tokens with actual handoff IDs (estimated=${actualTotalTokens}); split into separate handoffs.`,
            );
          }
          const lessonResult = this.#memories.createMemoryEntry({
            workspaceId: handoffInput.workspaceId ?? "local-default",
            projectId: handoffInput.projectId,
            scopeId: handoffInput.scopeId,
            ...(worktreePath !== undefined ? { worktreePath } : {}),
            tier: "L1_HOT",
            category: "friction",
            title: fields.title,
            body: fields.body,
            originWhy: fields.originWhy,
            extraAnchors: fields.extraAnchors,
            triggerCond: fields.triggerCond,
            proposeOnly: true,
            actor: handoffInput.actor,
            ...(baseKey !== null ? { idempotencyKey: `${baseKey}:lesson:${i}` } : {}),
          });
          if (lessonResult.record.state !== "proposed") {
            throw new SecurityGateError(
              "MEMORY_TRAP_QUARANTINED",
              `Handoff lesson write blocked: lesson entered "${lessonResult.record.state}" instead of "proposed"; rolled back handoff and all lessons.`,
            );
          }
          lessons.push({
            entryId: lessonResult.record.entryId,
            state: lessonResult.record.state,
            title: lessonResult.record.title,
            eventId: lessonResult.eventId,
            replayed: lessonResult.replayed,
          });
        }
        return { ...handoff, lessons };
      });
    } catch (error) {
      if (blockedHandoffFindings !== null) {
        this.#handoffs.recordBlockedHandoffSecret(handoffInput, blockedHandoffFindings);
      }
      throw error;
    }
  }

  getActiveHandoff(projectId: string, scopeId: string): HandoffRecord | undefined {
    return this.#handoffs.getActiveHandoff(projectId, scopeId);
  }

  listHandoffs(projectId: string, scopeId: string, includeAll = false): HandoffRecord[] {
    return this.#handoffs.listHandoffs(projectId, scopeId, includeAll);
  }

  createMemoryEntry(input: CreateMemoryEntryInput): MemoryMutationResult {
    return this.#memories.createMemoryEntry(input);
  }

  promoteMemoryEntry(input: PromoteMemoryEntryInput): MemoryMutationResult {
    return this.#memories.promoteMemoryEntry(input);
  }

  quarantineMemoryEntry(input: QuarantineMemoryEntryInput): MutationResult<MemoryEntryRecord> {
    return this.#memories.quarantineMemoryEntry(input);
  }

  confirmMemoryEntry(input: ConfirmMemoryEntryInput): MutationResult<MemoryEntryRecord> {
    return this.#memories.confirmMemoryEntry(input);
  }

  retireMemoryEntry(input: RetireMemoryEntryInput): MutationResult<MemoryEntryRecord> {
    return this.#memories.retireMemoryEntry(input);
  }

  reviseMemoryEntry(input: ReviseMemoryEntryInput): ReviseMemoryEntryResult {
    return this.#memories.reviseMemoryEntry(input);
  }

  getMemoryEntry(projectId: string, entryId: string): MemoryEntryRecord | undefined {
    return this.#memories.getMemoryEntry(projectId, entryId);
  }

  listMemoryEntries(projectId: string, filter: ListMemoryEntriesFilter = {}): MemoryEntryRecord[] {
    return this.#memories.listMemoryEntries(projectId, filter);
  }

  searchMemoryEntries(projectId: string, filter: SearchMemoryEntriesFilter): MemoryEntryRecord[] {
    return this.#memories.searchMemoryEntries(projectId, filter);
  }

  listActiveL1Memories(projectId: string): MemoryEntryRecord[] {
    return this.#memories.listActiveL1Memories(projectId);
  }

  listActiveScopedL2Memories(projectId: string): MemoryEntryRecord[] {
    return this.#memories.listActiveScopedL2Memories(projectId);
  }

  hibernateProject(input: HibernateProjectInput): MutationResult<CapsuleRecord> {
    return this.#capsules.hibernateProject(input);
  }

  wakeProject(input: WakeProjectInput): MutationResult<WakeProjectRecord> {
    return this.#capsules.wakeProject(input);
  }

  getActiveCapsule(projectId: string): CapsuleRecord | undefined {
    return this.#capsules.getActiveCapsule(projectId);
  }

  getLatestScopeCapsule(projectId: string, scopeId: string): CapsuleRecord | undefined {
    return this.#capsules.getLatestScopeCapsule(projectId, scopeId);
  }

  getRecoveryCheckpoint(
    projectId: string,
    scopeId: string,
  ): RecoveryCheckpointRecord | undefined {
    return this.#checkpoints.getRecoveryCheckpoint(projectId, scopeId);
  }

  saveRecoveryCheckpoint(input: SaveRecoveryCheckpointInput): SaveRecoveryCheckpointResult {
    return this.#checkpoints.saveRecoveryCheckpoint(input);
  }

  getLatestCapsule(projectId: string): CapsuleRecord | undefined {
    return this.#capsules.getLatestCapsule(projectId);
  }

  listCapsules(projectId: string): CapsuleRecord[] {
    return this.#capsules.listCapsules(projectId);
  }

  listScopeAuditEvents(
    projectId: string,
    scopeId: string,
    entityId?: string,
    entityType?: AuditEventRecord["entityType"],
    options?: AuditEventQueryOptions,
  ): AuditEventRecord[] {
    return this.#core.listScopeAuditEvents(projectId, scopeId, entityId, entityType, options);
  }

  listAuditEvents(
    projectId: string,
    entityId?: string,
    entityType?: AuditEventRecord["entityType"],
    options?: AuditEventQueryOptions,
  ): AuditEventRecord[] {
    return this.#core.listAuditEvents(projectId, entityId, entityType, options);
  }

  /** Parks a non-TTY `--human-approved-policy` request as a 5-minute pending ticket (M1). */
  createApprovalRequest(input: CreateApprovalRequestInput): MutationResult<ApprovalRequestRecord> {
    return this.#approvals.createApprovalRequest(input);
  }

  /** Strictly read-only COUNT(*) of prior rejected tickets sharing an action_hash. */
  countRejectedApprovalsByActionHash(
    projectId: string,
    actionHash: string,
    excludeRequestId?: string,
  ): number {
    return this.#approvals.countRejectedApprovalsByActionHash(
      projectId,
      actionHash,
      excludeRequestId,
    );
  }

  /** Strictly read-only; returns `[]` on pre-v9 databases that lack the queue table. */
  listApprovalRequests(
    projectId: string,
    options: { readonly all?: boolean; readonly now?: Date } = {},
  ): ApprovalRequestRecord[] {
    return this.#approvals.listApprovalRequests(projectId, options);
  }

  getApprovalRequest(
    projectId: string,
    idOrShortCode: string,
    now: Date = new Date(),
  ): ApprovalRequestRecord | undefined {
    return this.#approvals.getApprovalRequest(projectId, idOrShortCode, now);
  }

  /** Strictly read-only extraction of `approval.consumed` execution metadata (returns `null` if unverified). */
  getConsumedApprovalExecution(
    projectId: string,
    requestId: string,
    now: Date = new Date(),
  ): ApprovalExecutionResult | null {
    return this.#approvals.getConsumedApprovalExecution(projectId, requestId, now);
  }

  /**
   * Resolves a ticket atomically: CAS on `(state, revision, action_hash, expiry)`, then the
   * business side effect via the existing repositories, then `consumed` + audit. Any throw
   * from the business method rolls back the CAS so the ticket stays `pending`.
   */
  resolveApprovalRequest(input: ResolveApprovalRequestInput): ApprovalResolutionResult {
    return this.#approvals.resolveApprovalRequest(input, (record, actor) =>
      executeApprovalAction(
        { core: this.#core, tasks: this.#tasks, memories: this.#memories },
        record,
        actor,
      ),
    );
  }
}
