import type { DbAdapter } from "../index.js";
import { SecurityGateError } from "../../security/index.js";
import type { VerificationGateErrorCode } from "../verify/policy.js";
import { buildHandoffLessonFields, validateHandoffLessons } from "../handoff/lessons.js";
import { StoreCore } from "./audit-repo.js";
import { CapsuleRepository } from "./capsule-repo.js";
import { StoreError } from "./errors.js";
import { HandoffRepository } from "./handoff-repo.js";
import { MemoryRepository } from "./memory-repo.js";
import { ProjectRepository } from "./project-repo.js";
import { TaskRepository } from "./task-repo.js";
import { normalizeIdempotencyKey } from "./store-helpers.js";
import type {
  ActorContext,
  AuditEventRecord,
  CapsuleRecord,
  ClaimTaskInput,
  CancelTaskInput,
  CompleteTaskInput,
  ConfirmMemoryEntryInput,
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
  RegisterProjectInput,
  RetireMemoryEntryInput,
  ReviseMemoryEntryInput,
  ReviseMemoryEntryResult,
  RegisterScopeInput,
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
  DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS,
  DEFAULT_SCOPED_L2_PRIME_BUDGET,
  MAX_SINGLE_SCOPED_L2_MEMORY_TOKENS,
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
  type AuditEventRecord,
  type CapsuleRecord,
  type CapsuleState,
  type ClaimTaskInput,
  type CancelTaskInput,
  type CompleteTaskInput,
  type ConfirmMemoryEntryInput,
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
  type RegisterProjectInput,
  type RegisterScopeInput,
  type RetireMemoryEntryInput,
  type ReviseMemoryEntryInput,
  type ReviseMemoryEntryResult,
  type SaveHandoffInput,
  type SaveHandoffWithLessonsInput,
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

  constructor(db: DbAdapter) {
    this.#core = new StoreCore(db);
    this.#projects = new ProjectRepository(this.#core);
    this.#tasks = new TaskRepository(this.#core);
    this.#handoffs = new HandoffRepository(this.#core);
    this.#memories = new MemoryRepository(this.#core);
    this.#capsules = new CapsuleRepository(this.#core);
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

  saveHandoff(input: SaveHandoffInput): MutationResult<HandoffRecord> {
    return this.#handoffs.saveHandoff(input);
  }

  /**
   * Atomically validates and persists a handoff together with all proposed lesson
   * memory entries in one SQLite transaction. Any lesson precondition or storage
   * failure rolls back the handoff and every earlier lesson.
   */
  saveHandoffWithLessons(
    input: SaveHandoffWithLessonsInput,
  ): MutationResult<HandoffRecord> & { readonly lessons: readonly HandoffLessonCaptureResult[] } {
    const { worktreePath, ...handoffInput } = input;
    return this.#core.db.transaction(() => {
      const validation = validateHandoffLessons({
        lessons: handoffInput.lessons ?? [],
        ...(handoffInput.taskId !== undefined ? { taskId: handoffInput.taskId } : {}),
      });
      if (!validation.ok) {
        if (validation.kind === "blocked") {
          throw new SecurityGateError(
            validation.securityCode,
            `Handoff lesson write blocked: ${validation.message}`,
          );
        }
        throw new StoreError(validation.code, validation.message);
      }
      const baseKey = normalizeIdempotencyKey(handoffInput.idempotencyKey);
      const handoff = this.#handoffs.saveHandoff({
        ...handoffInput,
        lessons: validation.lessons,
      });
      const lessons: HandoffLessonCaptureResult[] = [];
      for (let i = 0; i < validation.lessons.length; i += 1) {
        const fields = buildHandoffLessonFields({
          lesson: validation.lessons[i]!,
          handoffId: handoff.record.handoffId,
          eventId: handoff.eventId,
          ...(handoffInput.taskId !== undefined ? { taskId: handoffInput.taskId } : {}),
        });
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
  ): AuditEventRecord[] {
    return this.#core.listScopeAuditEvents(projectId, scopeId, entityId, entityType);
  }

  listAuditEvents(
    projectId: string,
    entityId?: string,
    entityType?: AuditEventRecord["entityType"],
  ): AuditEventRecord[] {
    return this.#core.listAuditEvents(projectId, entityId, entityType);
  }
}
