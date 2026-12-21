import type { ParsedEvidenceAnchor, TrustLevel } from "../../security/index.js";
import type { VerificationEvidence } from "../verify/policy.js";

export type ActorType = "human" | "agent" | "system_hook" | "cli_unverified";
export type ProjectState = "ACTIVE" | "HIBERNATED" | "ARCHIVED";
export type TaskStatus = "ready" | "in_progress" | "suspended" | "done" | "archived";
export type TaskPriority = "P0" | "P1" | "P2" | "P3";
export type HandoffState = "active" | "consumed" | "archived";
export type MemoryTier = "L1_HOT" | "L2_WARM" | "L3_COLD";
export type MemoryCategory = "overview" | "convention" | "friction" | "module_map" | "decision";
export type MemoryState = "active" | "proposed" | "quarantined" | "superseded" | "archived";
export type CapsuleState = "active" | "woken" | "superseded";

export const MAX_HANDOFF_TOKENS = 500;
export const MAX_HANDOFF_BYTES = 16 * 1024;
export const MAX_HANDOFF_LESSONS = 8;
export const MAX_HANDOFF_LESSONS_TOTAL_TOKENS = 1200;
export const MAX_CAPSULE_SUMMARY_TOKENS = 500;
export const MAX_CAPSULE_SUMMARY_BYTES = 16 * 1024;
export const DEFAULT_MAX_L1_MEMORY_SLOTS = 12;
export const DEFAULT_MAX_L1_MEMORY_TOKENS = 800;
export const MAX_SINGLE_L1_MEMORY_TOKENS = 200;
export const DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS = 64;
export const MAX_SINGLE_SCOPED_L2_MEMORY_TOKENS = 200;
export const DEFAULT_SCOPED_L2_PRIME_BUDGET = 600;
export const MAX_MEMORY_BYTES = 16 * 1024;
/**
 * Conservative default reserve for non-droppable prime static headers + redlines + dynamic trust header.
 * Prevents low-tokenBudget projects from activating L1 rules that would self-lock `ac prime`.
 */
export const DEFAULT_PRIME_BASE_OVERHEAD_TOKENS = 320;

export interface ActorContext {
  readonly actorType: ActorType;
  readonly actorId: string;
  /** Separates raw write provenance from later trust classification. */
  readonly sourceOrigin: string;
}

export interface ProjectRecord {
  readonly projectId: string;
  readonly workspaceId: string;
  readonly slug: string;
  readonly canonicalRootPath: string;
  readonly state: ProjectState;
  readonly tokenBudget: number;
  readonly revision: number;
  readonly schemaVersion: number;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ScopeRecord {
  readonly scopeId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly cloneInstanceId: string;
  readonly worktreeInstanceId: string;
  readonly cloneRootPath: string;
  readonly worktreePath: string;
  readonly gitRef: string;
  readonly revision: number;
  readonly schemaVersion: number;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface TaskRecord {
  readonly taskId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly priority: TaskPriority;
  readonly claimedByActorId: string | null;
  readonly claimedAt: string | null;
  readonly acceptanceCommand: string | null;
  readonly maxVerifyAttempts: number | null;
  /** Git HEAD SHA anchored when task acceptance policy was set; guards against unauthorized committed protected-path edits. */
  readonly baselineGitHeadSha: string | null;
  /** Human-approved exact protected test/config paths authorized for modification under this task. */
  readonly allowedProtectedPaths: readonly string[];
  readonly verificationEvidenceJson: string | null;
  readonly resumeTrigger: string | null;
  readonly discoveredFromTaskId: string | null;
  readonly adrRef: string | null;
  readonly revision: number;
  readonly schemaVersion: number;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface HandoffRecord {
  readonly handoffId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId: string | null;
  readonly fromActorId: string;
  readonly doneSummary: string;
  readonly nextFirstAction: string;
  readonly openQuestions: string;
  readonly blockers: string;
  readonly tokenCount: number;
  readonly state: HandoffState;
  readonly revision: number;
  readonly schemaVersion: number;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface MemoryEntryRecord {
  readonly entryId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string | null;
  readonly tier: MemoryTier;
  readonly category: MemoryCategory;
  readonly title: string;
  readonly body: string;
  readonly originWhy: string;
  readonly evidenceAnchors: readonly ParsedEvidenceAnchor[];
  readonly pathGlobs: readonly string[];
  readonly triggerCond: string;
  readonly trustLevel: TrustLevel;
  readonly sourceOrigin: string;
  readonly state: MemoryState;
  readonly quarantineReason: string | null;
  readonly supersededByEntryId: string | null;
  readonly tokenCount: number;
  readonly revision: number;
  readonly schemaVersion: number;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AuditEventRecord {
  readonly seq: number;
  readonly eventId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string | null;
  readonly entityType: "project" | "scope" | "task" | "handoff" | "memory" | "capsule";
  readonly entityId: string;
  readonly entityRevision: number;
  readonly eventType: string;
  readonly actorType: ActorType;
  readonly actorId: string;
  readonly sourceOrigin: string;
  readonly idempotencyKey: string | null;
  readonly requestFingerprint: string | null;
  readonly schemaVersion: number;
  readonly beforeJson: string | null;
  readonly afterJson: string | null;
  readonly payloadJson: string;
  readonly contentHash: string;
  readonly createdAt: string;
}

export interface MutationResult<T> {
  readonly record: T;
  readonly eventId: string;
  readonly replayed: boolean;
}

export interface MemoryMutationResult extends MutationResult<MemoryEntryRecord> {
  readonly quarantined: boolean;
  readonly blockedPromotion: boolean;
  readonly supersededEntryIds: readonly string[];
  readonly quarantineReason: string | null;
}

export interface RegisterProjectInput {
  readonly projectId: string;
  readonly workspaceId?: string;
  readonly slug: string;
  readonly canonicalRootPath: string;
  readonly tokenBudget?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface RegisterScopeInput {
  readonly scopeId: string;
  readonly workspaceId?: string;
  readonly projectId: string;
  readonly cloneInstanceId: string;
  readonly worktreeInstanceId: string;
  readonly cloneRootPath: string;
  readonly worktreePath: string;
  readonly gitRef: string;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface CreateTaskInput {
  readonly taskId?: string;
  readonly workspaceId?: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly title: string;
  readonly priority?: TaskPriority;
  readonly acceptanceCommand?: string;
  readonly maxVerifyAttempts?: number;
  readonly baselineGitHeadSha?: string;
  /** Runtime-captured default baseline excluded from idempotency fingerprint so v7/v8 retries stay idempotent. */
  readonly defaultBaselineGitHeadSha?: string;
  readonly allowedProtectedPaths?: readonly string[];
  readonly discoveredFromTaskId?: string;
  readonly adrRef?: string;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface RecordTaskVerificationInput {
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId: string;
  readonly expectedRevision: number;
  readonly evidence: VerificationEvidence;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface CompleteTaskInput {
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId: string;
  readonly expectedRevision: number;
  readonly currentGitHeadSha: string;
  readonly currentGitRef: string;
  readonly currentContentTreeDigest: string;
  readonly currentCommandVersionDigest: string;
  readonly unexpectedDirtyProtectedPaths: readonly string[];
  readonly unexpectedCommittedProtectedPaths?: readonly string[];
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface ClaimTaskInput {
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId: string;
  readonly expectedRevision: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

/**
 * Generic task metadata update. Intentionally forbids setting status="done"
 * (requires dedicated verification-bound completion in AC-006) and forbids
 * overwriting trusted acceptanceCommand.
 */
export interface UpdateTaskInput {
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId: string;
  readonly expectedRevision: number;
  readonly title?: string;
  readonly priority?: TaskPriority;
  readonly adrRef?: string | null;
  readonly status?: "ready" | "suspended";
  readonly resumeTrigger?: string | null;
  /** Optional caller hook executed only for new writes after secret scanning (skipped on idempotent replay). */
  readonly validateAdrRef?: (normalizedAdrRef: string) => void;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface CancelTaskInput {
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId: string;
  readonly expectedRevision: number;
  readonly reason: string;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

/**
 * Dedicated human-verified policy mutation for attaching or updating a task's
 * trusted acceptance command and attempt cap. Kept strictly separate from
 * generic `UpdateTaskInput` so metadata updates can never touch policy fields.
 */
export interface SetTaskAcceptancePolicyInput {
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId: string;
  readonly expectedRevision: number;
  /**
   * Optional revision observed before interactive human approval.
   * Not included in the idempotency fingerprint so historical replays succeed,
   * while any fresh (non-replayed) write must match BOTH expectedRevision and approvalRevision.
   */
  readonly approvalRevision?: number;
  readonly acceptanceCommand: string;
  readonly maxVerifyAttempts?: number | null;
  readonly baselineGitHeadSha?: string | null;
  /**
   * Implicit baseline anchored only when the task previously had no baselineGitHeadSha.
   * Excluded from the idempotency fingerprint so identical replays without `--refresh-baseline` succeed.
   */
  readonly defaultBaselineGitHeadSha?: string;
  readonly allowedProtectedPaths?: readonly string[];
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface SaveHandoffInput {
  readonly handoffId?: string;
  readonly workspaceId?: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId?: string;
  readonly doneSummary: string;
  readonly nextFirstAction: string;
  readonly openQuestions?: string;
  readonly blockers?: string;
  /** Optional caller hint; server always enforces bilingual estimate + byte cap. */
  readonly tokenCount?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface SaveHandoffWithLessonsInput extends SaveHandoffInput {
  /** Normalized lesson texts folded into the combined request-level idempotency fingerprint. */
  readonly lessons?: readonly string[];
  /** Bound worktree path used to capture approval-time anchor snapshots for lesson entries. */
  readonly worktreePath?: string;
}

export interface HandoffLessonCaptureResult {
  readonly entryId: string;
  readonly state: MemoryState;
  readonly title: string;
  readonly eventId: string;
  readonly replayed: boolean;
}

export interface CreateMemoryEntryInput {
  readonly entryId?: string;
  readonly workspaceId?: string;
  readonly projectId: string;
  readonly scopeId?: string | null;
  /** Bound worktree path used to capture an approval-time anchor snapshot (audit payload only). */
  readonly worktreePath?: string;
  readonly tier: MemoryTier;
  readonly category: MemoryCategory;
  readonly title: string;
  readonly body: string;
  readonly originWhy: string;
  readonly extraAnchors?: readonly string[];
  readonly pathGlobs?: readonly string[];
  readonly triggerCond: string;
  readonly requestedTrustLevel?: TrustLevel;
  readonly proposeOnly?: boolean;
  /** Required when L1_HOT hits slot or token ceiling (transactional zero-sum replacement). */
  readonly replaceEntryIds?: readonly string[];
  readonly maxL1Slots?: number;
  readonly maxL1Tokens?: number;
  readonly maxSingleL1Tokens?: number;
  /** Exact non-L1 prime overhead tokens supplied by workflow callers to prevent prime self-lock. */
  readonly reservedPrimeBaseTokens?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface PromoteMemoryEntryInput {
  readonly projectId: string;
  readonly scopeId?: string | null;
  /** Bound worktree path used to capture an approval-time anchor snapshot (audit payload only). */
  readonly worktreePath?: string;
  readonly entryId: string;
  readonly expectedRevision: number;
  /** Optional snapshot lock binding human approval to exact content hash (Codex H5). */
  readonly expectedContentHash?: string;
  readonly originWhy?: string;
  readonly extraAnchors?: readonly string[];
  readonly triggerCond?: string;
  readonly replaceEntryIds?: readonly string[];
  readonly allowFromQuarantine?: boolean;
  readonly maxL1Slots?: number;
  readonly maxL1Tokens?: number;
  readonly maxSingleL1Tokens?: number;
  readonly maxScopedL2Slots?: number;
  readonly maxSingleScopedL2Tokens?: number;
  /** Exact non-L1 prime overhead tokens supplied by workflow callers to prevent prime self-lock. */
  readonly reservedPrimeBaseTokens?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface QuarantineMemoryEntryInput {
  readonly projectId: string;
  readonly scopeId?: string | null;
  readonly entryId: string;
  readonly expectedRevision?: number;
  /** Optional snapshot lock binding human approval to exact content hash (Codex H5). */
  readonly expectedContentHash?: string;
  readonly reason: string;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface ConfirmMemoryEntryInput {
  readonly projectId: string;
  readonly scopeId?: string | null;
  readonly entryId: string;
  readonly expectedRevision: number;
  readonly expectedContentHash?: string;
  readonly note?: string;
  readonly worktreePath?: string;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface RetireMemoryEntryInput {
  readonly projectId: string;
  readonly scopeId?: string | null;
  readonly entryId: string;
  readonly expectedRevision?: number;
  readonly expectedContentHash?: string;
  readonly reason: string;
  readonly worktreePath?: string;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface ReviseMemoryEntryInput {
  readonly projectId: string;
  readonly scopeId?: string | null;
  readonly entryId: string;
  readonly expectedRevision: number;
  readonly expectedContentHash?: string;
  readonly title?: string;
  readonly body?: string;
  readonly originWhy?: string;
  readonly extraAnchors?: readonly string[];
  readonly triggerCond?: string;
  readonly category?: MemoryCategory;
  readonly pathGlobs?: readonly string[];
  readonly activateReplacement: boolean;
  readonly maxL1Slots?: number;
  readonly maxL1Tokens?: number;
  readonly maxSingleL1Tokens?: number;
  readonly maxScopedL2Slots?: number;
  readonly maxSingleScopedL2Tokens?: number;
  readonly reservedPrimeBaseTokens?: number;
  readonly worktreePath?: string;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface ReviseMemoryEntryResult extends MemoryMutationResult {
  readonly revisedFromEntryId: string;
  readonly supersededOldEntry: boolean;
}

export interface ListMemoryEntriesFilter {
  readonly tier?: MemoryTier;
  readonly state?: MemoryState;
  readonly category?: MemoryCategory;
}

export interface SearchMemoryEntriesFilter extends ListMemoryEntriesFilter {
  readonly query: string;
  readonly limit?: number;
}

export interface CapsuleRecord {
  readonly capsuleId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly state: CapsuleState;
  readonly reason: string;
  readonly resumeCondition: string;
  readonly gitRef: string;
  readonly gitHeadSha: string;
  readonly gitDirtyCount: number;
  readonly inProgressTaskIds: readonly string[];
  readonly readyTaskIds: readonly string[];
  readonly suspendedTaskIds: readonly string[];
  readonly activeHandoffId: string | null;
  readonly l1MemoryIds: readonly string[];
  readonly summaryText: string;
  readonly tokenCount: number;
  readonly revision: number;
  readonly schemaVersion: number;
  readonly contentHash: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly wokenAt: string | null;
}

export interface HibernateProjectInput {
  readonly capsuleId?: string;
  readonly workspaceId?: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly reason?: string;
  readonly resumeCondition?: string;
  readonly gitRef: string;
  readonly gitHeadSha: string;
  readonly gitDirtyCount: number;
  readonly inProgressTaskIds?: readonly string[];
  readonly readyTaskIds?: readonly string[];
  readonly suspendedTaskIds?: readonly string[];
  readonly activeHandoffId?: string | null;
  readonly l1MemoryIds?: readonly string[];
  readonly summaryText: string;
  readonly expectedProjectRevision?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface WakeProjectInput {
  readonly projectId: string;
  readonly scopeId: string;
  readonly note?: string;
  readonly expectedProjectRevision?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface WakeProjectRecord {
  readonly project: ProjectRecord;
  readonly capsule: CapsuleRecord | null;
  readonly alreadyActive: boolean;
}
