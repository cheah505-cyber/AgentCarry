import { createHash, randomUUID } from "node:crypto";

import {
  SecurityGateError,
  evaluateMemoryWriteGate,
  parseEvidenceAnchors,
  resolveEffectiveTrustLevel,
  scanFieldsForMemoryPoisoning,
  scanFieldsForSecrets,
  validateL1Provenance,
  type ParsedEvidenceAnchor,
  type TrustLevel,
} from "../../security/index.js";
import type { DbAdapter } from "../index.js";
import {
  VerificationGateError,
  validateAcceptanceCommand,
  validateEntityId,
  validateVerificationTimestamp,
  type VerificationEvidence,
} from "../verify/policy.js";
import { SCHEMA_VERSION } from "./migrations.js";

export type ActorType = "human" | "agent" | "system_hook" | "cli_unverified";
export type ProjectState = "ACTIVE" | "HIBERNATED" | "ARCHIVED";
export type TaskStatus = "ready" | "in_progress" | "suspended" | "done" | "archived";
export type TaskPriority = "P0" | "P1" | "P2" | "P3";
export type HandoffState = "active" | "consumed" | "archived";
export type MemoryTier = "L1_HOT" | "L2_WARM" | "L3_COLD";
export type MemoryCategory = "overview" | "convention" | "friction" | "module_map" | "decision";
export type MemoryState = "active" | "proposed" | "quarantined" | "superseded" | "archived";

export const MAX_HANDOFF_TOKENS = 500;
export const MAX_HANDOFF_BYTES = 16 * 1024;
export const DEFAULT_MAX_L1_MEMORY_SLOTS = 12;
export const DEFAULT_MAX_L1_MEMORY_TOKENS = 800;
export const MAX_SINGLE_L1_MEMORY_TOKENS = 200;
export const MAX_MEMORY_BYTES = 16 * 1024;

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
  readonly entityType: "project" | "scope" | "task" | "handoff" | "memory";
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

export class StoreError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

export class EntityNotFoundError extends StoreError {
  constructor(entityType: string, entityId: string) {
    super("ENTITY_NOT_FOUND", `${entityType} not found: ${entityId}`);
  }
}

export class ScopeMismatchError extends StoreError {
  constructor(message: string) {
    super("SCOPE_MISMATCH", message);
  }
}

export class RevisionConflictError extends StoreError {
  readonly expectedRevision: number;
  readonly actualRevision: number;

  constructor(entityId: string, expectedRevision: number, actualRevision: number) {
    super(
      "REVISION_CONFLICT",
      `Stale revision for ${entityId}: expected ${expectedRevision}, actual ${actualRevision}`,
    );
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

export class TaskClaimConflictError extends StoreError {
  readonly currentStatus: TaskStatus;
  readonly claimedByActorId: string | null;

  constructor(taskId: string, currentStatus: TaskStatus, claimedByActorId: string | null) {
    super(
      "TASK_CLAIM_CONFLICT",
      `Task ${taskId} cannot be claimed (status=${currentStatus}, claimedBy=${claimedByActorId ?? "none"})`,
    );
    this.currentStatus = currentStatus;
    this.claimedByActorId = claimedByActorId;
  }
}

export class IdempotencyConflictError extends StoreError {
  constructor(idempotencyKey: string) {
    super(
      "IDEMPOTENCY_CONFLICT",
      `Idempotency key "${idempotencyKey}" was already used with a different request payload or actor`,
    );
  }
}

/**
 * Locale-independent canonical JSON serializer (code-point key order).
 */
function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

export function sha256Hex(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

/**
 * DEC-06 conservative bilingual token estimator:
 * ASCII characters count as 0.25 tok/char; non-ASCII (e.g. CJK) count as 1.8 tok/char.
 */
export function estimateBilingualTokens(text: string): number {
  let estimate = 0;
  for (const ch of text) {
    const codePoint = ch.codePointAt(0) ?? 0;
    estimate += codePoint <= 0x7f ? 0.25 : 1.8;
  }
  return Math.ceil(estimate);
}

function normalizeIdempotencyKey(key: string | undefined): string | null {
  if (key === undefined) {
    return null;
  }
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new StoreError(
      "INVALID_IDEMPOTENCY_KEY",
      "idempotencyKey must be a non-empty string when provided",
    );
  }
  return key;
}

function actorFingerprint(actor: ActorContext): Record<string, string> {
  return {
    actorType: actor.actorType,
    actorId: actor.actorId,
    sourceOrigin: actor.sourceOrigin,
  };
}

function mapProjectRow(row: Record<string, unknown>): ProjectRecord {
  return {
    projectId: String(row.project_id),
    workspaceId: String(row.workspace_id),
    slug: String(row.slug),
    canonicalRootPath: String(row.canonical_root_path),
    state: row.state as ProjectState,
    tokenBudget: Number(row.token_budget),
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapScopeRow(row: Record<string, unknown>): ScopeRecord {
  return {
    scopeId: String(row.scope_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    cloneInstanceId: String(row.clone_instance_id),
    worktreeInstanceId: String(row.worktree_instance_id),
    cloneRootPath: String(row.clone_root_path),
    worktreePath: String(row.worktree_path),
    gitRef: String(row.git_ref),
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapTaskRow(row: Record<string, unknown>): TaskRecord {
  return {
    taskId: String(row.task_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: String(row.scope_id),
    title: String(row.title),
    status: row.status as TaskStatus,
    priority: row.priority as TaskPriority,
    claimedByActorId: row.claimed_by_actor_id === null ? null : String(row.claimed_by_actor_id),
    claimedAt: row.claimed_at === null ? null : String(row.claimed_at),
    acceptanceCommand: row.acceptance_command === null ? null : String(row.acceptance_command),
    verificationEvidenceJson:
      row.verification_evidence_json === null ? null : String(row.verification_evidence_json),
    resumeTrigger: row.resume_trigger === null ? null : String(row.resume_trigger),
    discoveredFromTaskId:
      row.discovered_from_task_id === null ? null : String(row.discovered_from_task_id),
    adrRef: row.adr_ref === null || row.adr_ref === undefined ? null : String(row.adr_ref),
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapHandoffRow(row: Record<string, unknown>): HandoffRecord {
  return {
    handoffId: String(row.handoff_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: String(row.scope_id),
    taskId: row.task_id === null ? null : String(row.task_id),
    fromActorId: String(row.from_actor_id),
    doneSummary: String(row.done_summary),
    nextFirstAction: String(row.next_first_action),
    openQuestions: String(row.open_questions),
    blockers: String(row.blockers),
    tokenCount: Number(row.token_count),
    state: row.state as HandoffState,
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapMemoryEntryRow(row: Record<string, unknown>): MemoryEntryRecord {
  let evidenceAnchors: ParsedEvidenceAnchor[] = [];
  if (typeof row.evidence_anchors_json === "string" && row.evidence_anchors_json.length > 0) {
    try {
      const parsed = JSON.parse(row.evidence_anchors_json);
      if (Array.isArray(parsed)) {
        evidenceAnchors = parsed as ParsedEvidenceAnchor[];
      }
    } catch {
      evidenceAnchors = [];
    }
  }
  return {
    entryId: String(row.entry_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: row.scope_id === null ? null : String(row.scope_id),
    tier: row.tier as MemoryTier,
    category: row.category as MemoryCategory,
    title: String(row.title),
    body: String(row.body),
    originWhy: String(row.origin_why),
    evidenceAnchors,
    triggerCond: String(row.trigger_cond),
    trustLevel: row.trust_level as TrustLevel,
    sourceOrigin: String(row.source_origin),
    state: row.state as MemoryState,
    quarantineReason: row.quarantine_reason === null ? null : String(row.quarantine_reason),
    supersededByEntryId:
      row.superseded_by_entry_id === null ? null : String(row.superseded_by_entry_id),
    tokenCount: Number(row.token_count),
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapAuditEventRow(row: Record<string, unknown>): AuditEventRecord {
  return {
    seq: Number(row.seq),
    eventId: String(row.event_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: row.scope_id === null ? null : String(row.scope_id),
    entityType: row.entity_type as AuditEventRecord["entityType"],
    entityId: String(row.entity_id),
    entityRevision: Number(row.entity_revision),
    eventType: String(row.event_type),
    actorType: row.actor_type as ActorType,
    actorId: String(row.actor_id),
    sourceOrigin: String(row.source_origin),
    idempotencyKey: row.idempotency_key === null ? null : String(row.idempotency_key),
    requestFingerprint: row.request_fingerprint === null ? null : String(row.request_fingerprint),
    schemaVersion: Number(row.schema_version),
    beforeJson: row.before_json === null ? null : String(row.before_json),
    afterJson: row.after_json === null ? null : String(row.after_json),
    payloadJson: String(row.payload_json),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
  };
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
  readonly status?: "ready" | "suspended" | "archived";
  readonly resumeTrigger?: string | null;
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

export interface CreateMemoryEntryInput {
  readonly entryId?: string;
  readonly workspaceId?: string;
  readonly projectId: string;
  readonly scopeId?: string | null;
  readonly tier: MemoryTier;
  readonly category: MemoryCategory;
  readonly title: string;
  readonly body: string;
  readonly originWhy: string;
  readonly extraAnchors?: readonly string[];
  readonly triggerCond: string;
  readonly requestedTrustLevel?: TrustLevel;
  readonly proposeOnly?: boolean;
  /** Required when L1_HOT hits slot or token ceiling (transactional zero-sum replacement). */
  readonly replaceEntryIds?: readonly string[];
  readonly maxL1Slots?: number;
  readonly maxL1Tokens?: number;
  readonly maxSingleL1Tokens?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface PromoteMemoryEntryInput {
  readonly projectId: string;
  readonly scopeId?: string | null;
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

export interface ListMemoryEntriesFilter {
  readonly tier?: MemoryTier;
  readonly state?: MemoryState;
  readonly category?: MemoryCategory;
}

function sanitizeActorForBlockedAudit(actor: ActorContext): ActorContext {
  const actorIdHasSecret = scanFieldsForSecrets({ actorId: actor.actorId }).length > 0;
  const sourceHasSecret = scanFieldsForSecrets({ sourceOrigin: actor.sourceOrigin }).length > 0;
  if (!actorIdHasSecret && !sourceHasSecret) {
    return actor;
  }
  return {
    actorType: actor.actorType,
    actorId: actorIdHasSecret ? "[REDACTED_SECRET]" : actor.actorId,
    sourceOrigin: sourceHasSecret ? "[REDACTED_SECRET]" : actor.sourceOrigin,
  };
}

function validateL1Limits(
  maxL1Slots: number,
  maxL1Tokens: number,
  maxSingleL1Tokens: number,
): void {
  if (
    !Number.isSafeInteger(maxL1Slots) ||
    maxL1Slots <= 0 ||
    !Number.isSafeInteger(maxL1Tokens) ||
    maxL1Tokens <= 0 ||
    !Number.isSafeInteger(maxSingleL1Tokens) ||
    maxSingleL1Tokens <= 0
  ) {
    throw new StoreError(
      "INVALID_L1_LIMITS",
      "L1 memory slot and token limits must be positive safe integers",
    );
  }
}

function extractSupersededIdsFromPayload(payloadJson: string | undefined): string[] {
  if (!payloadJson) {
    return [];
  }
  try {
    const parsed = JSON.parse(payloadJson) as { supersededEntryIds?: unknown };
    if (
      Array.isArray(parsed.supersededEntryIds) &&
      parsed.supersededEntryIds.every((id) => typeof id === "string")
    ) {
      return [...parsed.supersededEntryIds];
    }
  } catch {
    // Ignore malformed payload JSON.
  }
  return [];
}

function computeMemoryEntryContentHash(args: {
  readonly entryId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string | null;
  readonly tier: MemoryTier;
  readonly category: MemoryCategory;
  readonly title: string;
  readonly body: string;
  readonly originWhy: string;
  readonly evidenceAnchorsJson: string;
  readonly triggerCond: string;
  readonly trustLevel: TrustLevel;
  readonly sourceOrigin: string;
  readonly state: MemoryState;
  readonly quarantineReason: string | null;
  readonly supersededByEntryId: string | null;
  readonly tokenCount: number;
  readonly revision: number;
}): string {
  return sha256Hex(args);
}

function computeTaskContentHash(args: {
  readonly taskId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly priority: TaskPriority;
  readonly claimedByActorId: string | null;
  readonly acceptanceCommand: string | null;
  readonly verificationEvidenceJson: string | null;
  readonly resumeTrigger: string | null;
  readonly discoveredFromTaskId: string | null;
  readonly adrRef: string | null;
  readonly revision: number;
}): string {
  return sha256Hex(args);
}

function computeHandoffContentHash(args: {
  handoffId: string;
  workspaceId: string;
  projectId: string;
  scopeId: string;
  taskId: string | null;
  fromActorId: string;
  doneSummary: string;
  nextFirstAction: string;
  openQuestions: string;
  blockers: string;
  tokenCount: number;
  state: HandoffState;
  revision: number;
}): string {
  return sha256Hex(args);
}

/**
 * State-First repository committing business state mutations and audit_events
 * in the same SQLite transaction with strict idempotency keys and optimistic revisions.
 */
export class AgentCarryStore {
  readonly #db: DbAdapter;

  constructor(db: DbAdapter) {
    this.#db = db;
  }

  registerProject(input: RegisterProjectInput): MutationResult<ProjectRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const tokenBudget = input.tokenBudget ?? 2400;
    const fingerprint = sha256Hex({
      op: "registerProject",
      projectId: input.projectId,
      workspaceId,
      slug: input.slug,
      canonicalRootPath: input.canonicalRootPath,
      tokenBudget,
      actor: actorFingerprint(input.actor),
    });

    return this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<ProjectRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      const existingRow = this.#db.get(
        "SELECT * FROM projects WHERE project_id = ?",
        [input.projectId],
      );
      if (existingRow) {
        const existing = mapProjectRow(existingRow);
        if (
          existing.workspaceId !== workspaceId ||
          existing.slug !== input.slug ||
          existing.tokenBudget !== tokenBudget
        ) {
          throw new ScopeMismatchError(
            `Project ${input.projectId} already registered with conflicting metadata (workspace=${existing.workspaceId}, slug=${existing.slug}, tokenBudget=${existing.tokenBudget})`,
          );
        }
        if (idempotencyKey) {
          const now = new Date().toISOString();
          const eventId = this.#appendEvent({
            workspaceId,
            projectId: existing.projectId,
            scopeId: null,
            entityType: "project",
            entityId: existing.projectId,
            entityRevision: existing.revision,
            eventType: "project.registration_reused",
            actor: input.actor,
            idempotencyKey,
            requestFingerprint: fingerprint,
            before: existing,
            after: existing,
            payload: { slug: existing.slug, canonicalRootPath: input.canonicalRootPath },
            now,
          });
          return { record: existing, eventId, replayed: true };
        }
        const latestEvent = this.#db.get<{ event_id: string }>(
          "SELECT event_id FROM audit_events WHERE entity_type = 'project' AND entity_id = ? ORDER BY seq DESC LIMIT 1",
          [existing.projectId],
        );
        return {
          record: existing,
          eventId: latestEvent?.event_id ?? "existing",
          replayed: true,
        };
      }

      const now = new Date().toISOString();
      const contentHash = sha256Hex({
        projectId: input.projectId,
        workspaceId,
        slug: input.slug,
        canonicalRootPath: input.canonicalRootPath,
        state: "ACTIVE",
        tokenBudget,
        revision: 1,
      });

      this.#db.run(
        `INSERT INTO projects (
          project_id, workspace_id, slug, canonical_root_path, state, token_budget,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'ACTIVE', ?, 1, ?, ?, ?, ?)`,
        [
          input.projectId,
          workspaceId,
          input.slug,
          input.canonicalRootPath,
          tokenBudget,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      const record = this.#requireProject(input.projectId);
      const eventId = this.#appendEvent({
        workspaceId,
        projectId: record.projectId,
        scopeId: null,
        entityType: "project",
        entityId: record.projectId,
        entityRevision: record.revision,
        eventType: "project.registered",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: record,
        payload: { slug: record.slug, canonicalRootPath: record.canonicalRootPath },
        now,
      });

      return { record, eventId, replayed: false };
    });
  }

  registerScope(input: RegisterScopeInput): MutationResult<ScopeRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const fingerprint = sha256Hex({
      op: "registerScope",
      scopeId: input.scopeId,
      workspaceId,
      projectId: input.projectId,
      cloneInstanceId: input.cloneInstanceId,
      worktreeInstanceId: input.worktreeInstanceId,
      cloneRootPath: input.cloneRootPath,
      worktreePath: input.worktreePath,
      gitRef: input.gitRef,
      actor: actorFingerprint(input.actor),
    });

    return this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<ScopeRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      const project = this.#requireProject(input.projectId);
      if (project.workspaceId !== workspaceId) {
        throw new ScopeMismatchError(
          `Scope workspace "${workspaceId}" does not match project ${project.projectId} workspace "${project.workspaceId}"`,
        );
      }

      const existingRow = this.#db.get(
        `SELECT * FROM scopes
         WHERE project_id = ?
           AND clone_instance_id = ?
           AND worktree_instance_id = ?
           AND worktree_path = ?
           AND git_ref = ?`,
        [
          input.projectId,
          input.cloneInstanceId,
          input.worktreeInstanceId,
          input.worktreePath,
          input.gitRef,
        ],
      );
      if (existingRow) {
        const existing = mapScopeRow(existingRow);
        if (
          existing.scopeId !== input.scopeId ||
          existing.cloneRootPath !== input.cloneRootPath ||
          existing.workspaceId !== workspaceId
        ) {
          throw new ScopeMismatchError(
            `Existing scope ${existing.scopeId} binding conflicts with requested scope ${input.scopeId}`,
          );
        }
        if (idempotencyKey) {
          const now = new Date().toISOString();
          const eventId = this.#appendEvent({
            workspaceId,
            projectId: existing.projectId,
            scopeId: existing.scopeId,
            entityType: "scope",
            entityId: existing.scopeId,
            entityRevision: existing.revision,
            eventType: "scope.registration_reused",
            actor: input.actor,
            idempotencyKey,
            requestFingerprint: fingerprint,
            before: existing,
            after: existing,
            payload: { worktreePath: existing.worktreePath, gitRef: existing.gitRef },
            now,
          });
          return { record: existing, eventId, replayed: true };
        }
        const latestEvent = this.#db.get<{ event_id: string }>(
          "SELECT event_id FROM audit_events WHERE entity_type = 'scope' AND entity_id = ? ORDER BY seq DESC LIMIT 1",
          [existing.scopeId],
        );
        return {
          record: existing,
          eventId: latestEvent?.event_id ?? "existing",
          replayed: true,
        };
      }

      const now = new Date().toISOString();
      const contentHash = sha256Hex({
        scopeId: input.scopeId,
        workspaceId,
        projectId: input.projectId,
        cloneInstanceId: input.cloneInstanceId,
        worktreeInstanceId: input.worktreeInstanceId,
        cloneRootPath: input.cloneRootPath,
        worktreePath: input.worktreePath,
        gitRef: input.gitRef,
        revision: 1,
      });

      this.#db.run(
        `INSERT INTO scopes (
          scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id,
          clone_root_path, worktree_path, git_ref,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        [
          input.scopeId,
          workspaceId,
          input.projectId,
          input.cloneInstanceId,
          input.worktreeInstanceId,
          input.cloneRootPath,
          input.worktreePath,
          input.gitRef,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      const record = this.#requireScope(input.projectId, input.scopeId);
      const eventId = this.#appendEvent({
        workspaceId,
        projectId: record.projectId,
        scopeId: record.scopeId,
        entityType: "scope",
        entityId: record.scopeId,
        entityRevision: record.revision,
        eventType: "scope.registered",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: record,
        payload: {
          cloneInstanceId: record.cloneInstanceId,
          worktreeInstanceId: record.worktreeInstanceId,
          worktreePath: record.worktreePath,
          gitRef: record.gitRef,
        },
        now,
      });

      return { record, eventId, replayed: false };
    });
  }

  createTask(input: CreateTaskInput): MutationResult<TaskRecord> {
    if (input.taskId !== undefined) {
      validateEntityId(input.taskId, "taskId");
    }
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const priority = input.priority ?? "P1";
    const rawAcceptanceCommand = input.acceptanceCommand ?? null;
    const discoveredFromTaskId = input.discoveredFromTaskId ?? null;
    const adrRef = input.adrRef?.trim() ? input.adrRef.trim() : null;
    if (rawAcceptanceCommand !== null && input.actor.actorType !== "human") {
      throw new StoreError(
        "UNTRUSTED_ACCEPTANCE_POLICY",
        `Only human-verified policy may set acceptanceCommand on task creation (actorType=${input.actor.actorType})`,
      );
    }
    const acceptanceCommand =
      rawAcceptanceCommand === null ? null : validateAcceptanceCommand(rawAcceptanceCommand);
    const fingerprint = sha256Hex({
      op: "createTask",
      taskId: input.taskId ?? null,
      workspaceId,
      projectId: input.projectId,
      scopeId: input.scopeId,
      title: input.title,
      priority,
      acceptanceCommand,
      discoveredFromTaskId,
      adrRef,
      actor: actorFingerprint(input.actor),
    });

    type TaskCreateOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<TaskRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TaskCreateOutcome = this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: replay };
      }

      this.#requireScope(input.projectId, input.scopeId);
      if (discoveredFromTaskId) {
        this.#requireTaskInScope(input.projectId, input.scopeId, discoveredFromTaskId);
      }

      const taskSecrets = scanFieldsForSecrets({
        title: input.title,
        ...(adrRef ? { adrRef } : {}),
        ...(discoveredFromTaskId ? { discoveredFromTaskId } : {}),
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (taskSecrets.length > 0) {
        const blockedNow = new Date().toISOString();
        this.#appendEvent({
          workspaceId,
          projectId: input.projectId,
          scopeId: input.scopeId,
          entityType: "task",
          entityId: input.taskId ?? `blocked_${randomUUID()}`,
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
        verificationEvidenceJson: null,
        resumeTrigger: null,
        discoveredFromTaskId,
        adrRef,
        revision: 1,
      });

      this.#db.run(
        `INSERT INTO tasks (
          task_id, workspace_id, project_id, scope_id, title, status, priority,
          claimed_by_actor_id, claimed_at, acceptance_command, verification_evidence_json,
          resume_trigger, discovered_from_task_id, adr_ref, revision, schema_version, content_hash,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'ready', ?, NULL, NULL, ?, NULL, NULL, ?, ?, 1, ?, ?, ?, ?)`,
        [
          taskId,
          workspaceId,
          input.projectId,
          input.scopeId,
          input.title,
          priority,
          acceptanceCommand,
          discoveredFromTaskId,
          adrRef,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      const record = this.#requireTaskInScope(input.projectId, input.scopeId, taskId);
      const eventId = this.#appendEvent({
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
        payload: { title: record.title, priority: record.priority },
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

    return this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      const before = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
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
        verificationEvidenceJson: before.verificationEvidenceJson,
        resumeTrigger: before.resumeTrigger,
        discoveredFromTaskId: before.discoveredFromTaskId,
        adrRef: before.adrRef,
        revision: nextRevision,
      });

      const updated = this.#db.run(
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
        const latest = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        if (latest.status !== "ready") {
          throw new TaskClaimConflictError(latest.taskId, latest.status, latest.claimedByActorId);
        }
        throw new RevisionConflictError(latest.taskId, input.expectedRevision, latest.revision);
      }

      const after = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#appendEvent({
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

      return { record: after, eventId, replayed: false };
    });
  }

  updateTask(input: UpdateTaskInput): MutationResult<TaskRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    if (
      input.status !== undefined &&
      input.status !== "ready" &&
      input.status !== "suspended" &&
      input.status !== "archived"
    ) {
      throw new StoreError(
        "INVALID_STATUS_TRANSITION",
        `updateTask does not allow status "${String(input.status)}"; completion requires verified transition`,
      );
    }

    const fingerprint = sha256Hex({
      op: "updateTask",
      projectId: input.projectId,
      scopeId: input.scopeId,
      taskId: input.taskId,
      expectedRevision: input.expectedRevision,
      title: input.title,
      priority: input.priority,
      status: input.status,
      resumeTrigger: input.resumeTrigger,
      actor: actorFingerprint(input.actor),
    });

    type TaskUpdateOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<TaskRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TaskUpdateOutcome = this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: replay };
      }

      const before = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      if (before.status === "done" || before.status === "archived") {
        throw new StoreError(
          "INVALID_STATUS_TRANSITION",
          `Task ${before.taskId} is in terminal state "${before.status}" and cannot be modified via updateTask`,
        );
      }
      if (before.revision !== input.expectedRevision) {
        throw new RevisionConflictError(before.taskId, input.expectedRevision, before.revision);
      }

      const title = input.title ?? before.title;
      const priority = input.priority ?? before.priority;
      const status = input.status ?? before.status;
      const resumeTrigger =
        input.resumeTrigger === undefined ? before.resumeTrigger : input.resumeTrigger;

      const taskUpdateSecrets = scanFieldsForSecrets({
        title,
        ...(resumeTrigger ? { resumeTrigger } : {}),
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (taskUpdateSecrets.length > 0) {
        const blockedNow = new Date().toISOString();
        this.#appendEvent({
          workspaceId: before.workspaceId,
          projectId: before.projectId,
          scopeId: before.scopeId,
          entityType: "task",
          entityId: before.taskId,
          entityRevision: before.revision,
          eventType: "task.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before,
          after: before,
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

      const claimedByActorId = status === "ready" ? null : before.claimedByActorId;
      const claimedAt = status === "ready" ? null : before.claimedAt;
      const verificationEvidenceJson = status === "ready" ? null : before.verificationEvidenceJson;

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
        verificationEvidenceJson,
        resumeTrigger,
        discoveredFromTaskId: before.discoveredFromTaskId,
        adrRef: before.adrRef,
        revision: nextRevision,
      });

      const updated = this.#db.run(
        `UPDATE tasks
         SET title = ?,
             priority = ?,
             status = ?,
             claimed_by_actor_id = ?,
             claimed_at = ?,
             verification_evidence_json = ?,
             resume_trigger = ?,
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
        const latest = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        throw new RevisionConflictError(latest.taskId, input.expectedRevision, latest.revision);
      }

      const after = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#appendEvent({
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
        payload: { title, priority, status },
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
   * Persists content-tree and command-version-bound verification evidence onto an
   * `in_progress` task in the same transaction as its audit event.
   */
  recordTaskVerification(input: RecordTaskVerificationInput): MutationResult<TaskRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const evidenceJson = stableJson(input.evidence);
    const fingerprint = sha256Hex({
      op: "recordTaskVerification",
      projectId: input.projectId,
      scopeId: input.scopeId,
      taskId: input.taskId,
      expectedRevision: input.expectedRevision,
      evidenceJson,
      actor: actorFingerprint(input.actor),
    });

    return this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      const before = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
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

      validateAcceptanceCommand(ev.acceptanceCommand);
      const nowMs = Date.now();
      validateVerificationTimestamp({
        verifiedAt: ev.verifiedAt,
        nowMs,
        notBeforeIso: before.claimedAt ?? before.createdAt,
      });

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
        verificationEvidenceJson: evidenceJson,
        resumeTrigger: before.resumeTrigger,
        discoveredFromTaskId: before.discoveredFromTaskId,
        adrRef: before.adrRef,
        revision: nextRevision,
      });

      const updated = this.#db.run(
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
        const latest = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        throw new RevisionConflictError(latest.taskId, input.expectedRevision, latest.revision);
      }

      const after = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#appendEvent({
        workspaceId: after.workspaceId,
        projectId: after.projectId,
        scopeId: after.scopeId,
        entityType: "task",
        entityId: after.taskId,
        entityRevision: after.revision,
        eventType: ev.passed ? "task.verified_passed" : "task.verified_failed",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before,
        after,
        payload: {
          passed: ev.passed,
          exitCode: ev.exitCode,
          gitHeadSha: ev.gitHeadSha,
          contentTreeDigest: ev.contentTreeDigest,
          commandVersionDigest: ev.commandVersionDigest,
          verifiedAt: ev.verifiedAt,
        },
        now,
      });

      return { record: after, eventId, replayed: false };
    });
  }

  /**
   * Transitions an `in_progress` task to `done` ONLY when stored verification evidence
   * passed, matches the live worktree content tree + HEAD + command version digest,
   * has zero unexpected dirty protected paths, and passes timestamp ordering checks.
   */
  completeTask(input: CompleteTaskInput): MutationResult<TaskRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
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
      actor: actorFingerprint(input.actor),
    });

    return this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      const before = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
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
        throw new VerificationGateError(
          "MISSING_ACCEPTANCE_COMMAND",
          `Task ${before.taskId} cannot be completed without a trusted acceptanceCommand`,
        );
      }
      if (input.unexpectedDirtyProtectedPaths.length > 0) {
        throw new VerificationGateError(
          "PROTECTED_PATH_DIRTY",
          `Cannot complete task ${before.taskId}: unexpected dirty test/config path(s): ${input.unexpectedDirtyProtectedPaths.join(", ")}`,
          { unexpectedDirtyProtectedPaths: [...input.unexpectedDirtyProtectedPaths] },
        );
      }
      if (!before.verificationEvidenceJson) {
        throw new VerificationGateError(
          "VERIFICATION_REQUIRED",
          `Task ${before.taskId} has no recorded verification evidence. Run "ac verify ${before.taskId}" first.`,
        );
      }

      let ev: VerificationEvidence;
      try {
        ev = JSON.parse(before.verificationEvidenceJson) as VerificationEvidence;
      } catch {
        throw new VerificationGateError(
          "INVALID_VERIFICATION_EVIDENCE",
          `Task ${before.taskId} has corrupted verification_evidence_json`,
        );
      }

      if (
        ev.schemaVersion !== 1 ||
        ev.taskId !== before.taskId ||
        ev.projectId !== before.projectId ||
        ev.scopeId !== before.scopeId ||
        ev.acceptanceCommand !== before.acceptanceCommand
      ) {
        throw new VerificationGateError(
          "INVALID_VERIFICATION_EVIDENCE",
          `Stored verification evidence does not match task ${before.taskId}`,
        );
      }

      validateAcceptanceCommand(ev.acceptanceCommand);

      if (ev.mutatedDuringVerify) {
        throw new VerificationGateError(
          "VERIFICATION_MUTATED_CONTENT",
          `Task ${before.taskId} cannot be completed because repository content mutated during verification. Re-run "ac verify ${before.taskId}" on stable code.`,
        );
      }
      if (!ev.passed || ev.exitCode !== 0) {
        throw new VerificationGateError(
          "VERIFICATION_FAILED",
          `Task ${before.taskId} cannot be completed because the latest verification failed (exitCode=${ev.exitCode})`,
          { exitCode: ev.exitCode, verifiedAt: ev.verifiedAt },
        );
      }
      if (ev.unexpectedDirtyProtectedPaths.length > 0) {
        throw new VerificationGateError(
          "PROTECTED_PATH_DIRTY",
          `Stored verification evidence recorded unexpected dirty protected paths: ${ev.unexpectedDirtyProtectedPaths.join(", ")}`,
        );
      }

      const nowMs = Date.now();
      const verifiedMs = validateVerificationTimestamp({
        verifiedAt: ev.verifiedAt,
        nowMs,
        notBeforeIso: before.claimedAt ?? before.createdAt,
      });
      // Enforce verifiedAt <= completedAt (SG-03 last_verified_at <= updated_at invariant).
      const completedMs = Math.max(nowMs, verifiedMs);

      const staleReasons: string[] = [];
      if (ev.commandVersionDigest !== input.currentCommandVersionDigest) {
        staleReasons.push("acceptance command or project/package config changed");
      }
      if (ev.gitHeadSha !== input.currentGitHeadSha) {
        staleReasons.push(`Git HEAD changed (${ev.gitHeadSha} -> ${input.currentGitHeadSha})`);
      }
      if (ev.gitRef !== input.currentGitRef) {
        staleReasons.push(`Git ref changed (${ev.gitRef} -> ${input.currentGitRef})`);
      }
      if (ev.contentTreeDigest !== input.currentContentTreeDigest) {
        staleReasons.push("working tree content changed after verification");
      }
      if (staleReasons.length > 0) {
        throw new VerificationGateError(
          "VERIFICATION_EVIDENCE_STALE",
          `Verification evidence for task ${before.taskId} is stale (${staleReasons.join("; ")}). Re-run "ac verify ${before.taskId}".`,
          { staleReasons },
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
        verificationEvidenceJson: before.verificationEvidenceJson,
        resumeTrigger: null,
        discoveredFromTaskId: before.discoveredFromTaskId,
        adrRef: before.adrRef,
        revision: nextRevision,
      });

      const updated = this.#db.run(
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
        const latest = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
        throw new RevisionConflictError(latest.taskId, input.expectedRevision, latest.revision);
      }

      const after = this.#requireTaskInScope(input.projectId, input.scopeId, input.taskId);
      const eventId = this.#appendEvent({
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
        },
        now,
      });

      return { record: after, eventId, replayed: false };
    });
  }

  saveHandoff(input: SaveHandoffInput): MutationResult<HandoffRecord> {
    if (input.handoffId !== undefined) {
      validateEntityId(input.handoffId, "handoffId");
    }
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const openQuestions = input.openQuestions ?? "";
    const blockers = input.blockers ?? "";
    const taskId = input.taskId ?? null;

    if (input.tokenCount !== undefined) {
      if (!Number.isSafeInteger(input.tokenCount) || input.tokenCount < 0) {
        throw new StoreError(
          "INVALID_TOKEN_COUNT",
          `Handoff tokenCount must be a non-negative safe integer, got ${String(input.tokenCount)}`,
        );
      }
    }

    const fullNormalizedText = [
      input.doneSummary,
      input.nextFirstAction,
      openQuestions,
      blockers,
    ].join("\n");
    const totalBytes = Buffer.byteLength(fullNormalizedText, "utf8");
    if (totalBytes > MAX_HANDOFF_BYTES) {
      throw new StoreError(
        "HANDOFF_BYTE_LIMIT",
        `Handoff payload exceeds ${MAX_HANDOFF_BYTES} bytes (got ${totalBytes})`,
      );
    }

    const computedTokens = estimateBilingualTokens(fullNormalizedText);
    const enforcedTokenCount = Math.max(computedTokens, input.tokenCount ?? 0);
    if (enforcedTokenCount > MAX_HANDOFF_TOKENS) {
      throw new StoreError(
        "HANDOFF_TOKEN_LIMIT",
        `Handoff exceeds ${MAX_HANDOFF_TOKENS} tokens (estimated=${computedTokens}, declared=${input.tokenCount ?? 0})`,
      );
    }

    const fingerprint = sha256Hex({
      op: "saveHandoff",
      handoffId: input.handoffId ?? null,
      workspaceId,
      projectId: input.projectId,
      scopeId: input.scopeId,
      taskId,
      doneSummary: input.doneSummary,
      nextFirstAction: input.nextFirstAction,
      openQuestions,
      blockers,
      tokenCount: enforcedTokenCount,
      actor: actorFingerprint(input.actor),
    });

    type HandoffTxOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<HandoffRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: HandoffTxOutcome = this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<HandoffRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: replay };
      }

      this.#requireScope(input.projectId, input.scopeId);
      if (taskId) {
        this.#requireTaskInScope(input.projectId, input.scopeId, taskId);
      }

      const handoffSecrets = scanFieldsForSecrets({
        doneSummary: input.doneSummary,
        nextFirstAction: input.nextFirstAction,
        openQuestions,
        blockers,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (handoffSecrets.length > 0) {
        const blockedNow = new Date().toISOString();
        this.#appendEvent({
          workspaceId,
          projectId: input.projectId,
          scopeId: input.scopeId,
          entityType: "handoff",
          entityId: input.handoffId ?? `blocked_${randomUUID()}`,
          entityRevision: 1,
          eventType: "handoff.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: handoffSecrets,
          },
          now: blockedNow,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Handoff write blocked: high-confidence secret pattern detected (${handoffSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: handoffSecrets },
          ),
        };
      }

      const now = new Date().toISOString();
      const activeRows = this.#db
        .all(
          "SELECT * FROM handoffs WHERE project_id = ? AND scope_id = ? AND state = 'active' ORDER BY created_at ASC",
          [input.projectId, input.scopeId],
        )
        .map(mapHandoffRow);

      for (const prev of activeRows) {
        const nextRev = prev.revision + 1;
        const archivedHash = computeHandoffContentHash({
          handoffId: prev.handoffId,
          workspaceId: prev.workspaceId,
          projectId: prev.projectId,
          scopeId: prev.scopeId,
          taskId: prev.taskId,
          fromActorId: prev.fromActorId,
          doneSummary: prev.doneSummary,
          nextFirstAction: prev.nextFirstAction,
          openQuestions: prev.openQuestions,
          blockers: prev.blockers,
          tokenCount: prev.tokenCount,
          state: "archived",
          revision: nextRev,
        });

        this.#db.run(
          `UPDATE handoffs
           SET state = 'archived',
               revision = ?,
               content_hash = ?,
               updated_at = ?
           WHERE handoff_id = ? AND project_id = ? AND scope_id = ? AND revision = ?`,
          [nextRev, archivedHash, now, prev.handoffId, prev.projectId, prev.scopeId, prev.revision],
        );

        const archivedRecord = this.#requireHandoffInScope(
          prev.projectId,
          prev.scopeId,
          prev.handoffId,
        );
        this.#appendEvent({
          workspaceId: archivedRecord.workspaceId,
          projectId: archivedRecord.projectId,
          scopeId: archivedRecord.scopeId,
          entityType: "handoff",
          entityId: archivedRecord.handoffId,
          entityRevision: archivedRecord.revision,
          eventType: "handoff.archived",
          actor: input.actor,
          idempotencyKey: null,
          requestFingerprint: null,
          before: prev,
          after: archivedRecord,
          payload: { reason: "superseded_by_new_handoff" },
          now,
        });
      }

      const handoffId = input.handoffId ?? `hoff_${randomUUID()}`;
      const contentHash = computeHandoffContentHash({
        handoffId,
        workspaceId,
        projectId: input.projectId,
        scopeId: input.scopeId,
        taskId,
        fromActorId: input.actor.actorId,
        doneSummary: input.doneSummary,
        nextFirstAction: input.nextFirstAction,
        openQuestions,
        blockers,
        tokenCount: enforcedTokenCount,
        state: "active",
        revision: 1,
      });

      this.#db.run(
        `INSERT INTO handoffs (
          handoff_id, workspace_id, project_id, scope_id, task_id, from_actor_id,
          done_summary, next_first_action, open_questions, blockers, token_count,
          state, revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?)`,
        [
          handoffId,
          workspaceId,
          input.projectId,
          input.scopeId,
          taskId,
          input.actor.actorId,
          input.doneSummary,
          input.nextFirstAction,
          openQuestions,
          blockers,
          enforcedTokenCount,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      const record = this.#requireHandoffInScope(input.projectId, input.scopeId, handoffId);
      const eventId = this.#appendEvent({
        workspaceId,
        projectId: record.projectId,
        scopeId: record.scopeId,
        entityType: "handoff",
        entityId: record.handoffId,
        entityRevision: record.revision,
        eventType: "handoff.saved",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: record,
        payload: { taskId: record.taskId, tokenCount: record.tokenCount },
        now,
      });

      return { kind: "result", value: { record, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  createMemoryEntry(input: CreateMemoryEntryInput): MemoryMutationResult {
    if (input.entryId !== undefined) {
      validateEntityId(input.entryId, "entryId");
    }
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const scopeId = input.scopeId ?? null;
    const title = input.title.replace(/\r?\n+/g, " ").trim();
    const body = input.body.replace(/\r\n/g, "\n").trim();
    const rawOriginWhy = input.originWhy.replace(/\r?\n+/g, " ").trim();
    const rawTriggerCond = input.triggerCond.replace(/\r?\n+/g, " ").trim();

    if (!title) {
      throw new StoreError("INVALID_MEMORY_ENTRY", "Memory entry title must not be empty");
    }
    if (!body) {
      throw new StoreError("INVALID_MEMORY_ENTRY", "Memory entry body must not be empty");
    }
    const extraAnchorsJoined = (input.extraAnchors ?? []).join("\n");
    const totalBytes = Buffer.byteLength(
      `${title}\n${body}\n${rawOriginWhy}\n${extraAnchorsJoined}\n${rawTriggerCond}`,
      "utf8",
    );
    if (totalBytes > MAX_MEMORY_BYTES) {
      throw new StoreError(
        "MEMORY_ENTRY_TOO_LARGE",
        `Memory entry exceeds maximum byte size (${totalBytes} > ${MAX_MEMORY_BYTES} bytes)`,
      );
    }

    const maxL1Slots = input.maxL1Slots ?? DEFAULT_MAX_L1_MEMORY_SLOTS;
    const maxL1Tokens = input.maxL1Tokens ?? DEFAULT_MAX_L1_MEMORY_TOKENS;
    const maxSingleL1Tokens = input.maxSingleL1Tokens ?? MAX_SINGLE_L1_MEMORY_TOKENS;
    validateL1Limits(maxL1Slots, maxL1Tokens, maxSingleL1Tokens);

    const replaceEntryIds = [...new Set(input.replaceEntryIds ?? [])].sort();
    for (const repId of replaceEntryIds) {
      validateEntityId(repId, "replaceEntryId");
    }

    const fingerprint = sha256Hex({
      op: "createMemoryEntry",
      entryId: input.entryId ?? null,
      workspaceId,
      projectId: input.projectId,
      scopeId,
      tier: input.tier,
      category: input.category,
      title,
      body,
      originWhy: rawOriginWhy,
      extraAnchors: input.extraAnchors ?? [],
      triggerCond: rawTriggerCond,
      requestedTrustLevel: input.requestedTrustLevel ?? null,
      proposeOnly: input.proposeOnly ?? false,
      replaceEntryIds,
      actor: actorFingerprint(input.actor),
    });

    type TxOutcome =
      | { readonly kind: "result"; readonly value: MemoryMutationResult }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TxOutcome = this.#db.transaction(() => {
      const replay = this.#findIdempotentEventWithPayload<MemoryEntryRecord>(
        idempotencyKey,
        fingerprint,
      );
      if (replay) {
        return {
          kind: "result",
          value: {
            record: replay.record,
            eventId: replay.eventId,
            replayed: true,
            quarantined: replay.record.state === "quarantined",
            blockedPromotion: replay.record.state === "quarantined",
            supersededEntryIds: extractSupersededIdsFromPayload(replay.payloadJson),
            quarantineReason: replay.record.quarantineReason,
          },
        };
      }

      const project = this.#requireProject(input.projectId);
      if (project.workspaceId !== workspaceId) {
        throw new ScopeMismatchError(
          `Memory workspace "${workspaceId}" does not match project ${project.projectId} workspace "${project.workspaceId}"`,
        );
      }
      if (scopeId !== null) {
        this.#requireScope(input.projectId, scopeId);
      }

      const candidateEntryId = input.entryId ?? `mem_${randomUUID()}`;
      const now = new Date().toISOString();

      let gateVerdict: ReturnType<typeof evaluateMemoryWriteGate>;
      try {
        gateVerdict = evaluateMemoryWriteGate({
          tier: input.tier,
          title,
          body,
          originWhy: rawOriginWhy,
          ...(input.extraAnchors !== undefined ? { extraAnchors: input.extraAnchors } : {}),
          triggerCond: rawTriggerCond,
          actorType: input.actor.actorType,
          actorId: input.actor.actorId,
          sourceOrigin: input.actor.sourceOrigin,
          idempotencyKey,
          ...(input.requestedTrustLevel !== undefined
            ? { requestedTrustLevel: input.requestedTrustLevel }
            : {}),
          ...(input.proposeOnly !== undefined ? { proposeOnly: input.proposeOnly } : {}),
        });
      } catch (err) {
        if (err instanceof SecurityGateError) {
          this.#appendEvent({
            workspaceId,
            projectId: input.projectId,
            scopeId,
            entityType: "memory",
            entityId: candidateEntryId,
            entityRevision: 1,
            eventType: "memory.write_denied",
            actor: sanitizeActorForBlockedAudit(input.actor),
            idempotencyKey: null,
            requestFingerprint: null,
            before: null,
            after: null,
            payload: {
              blocked: true,
              verdict: "deny",
              reasonCode: err.code,
              details: err.details,
            },
            now,
          });
          return { kind: "throw", error: err };
        }
        throw err;
      }

      if (gateVerdict.verdict === "deny_secret") {
        this.#appendEvent({
          workspaceId,
          projectId: input.projectId,
          scopeId,
          entityType: "memory",
          entityId: candidateEntryId,
          entityRevision: 1,
          eventType: "memory.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            effectiveTrustLevel: gateVerdict.effectiveTrustLevel,
            findings: gateVerdict.secretFindings,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Memory write blocked: high-confidence secret pattern detected (${gateVerdict.secretFindings.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never persisted.`,
            { findings: gateVerdict.secretFindings },
          ),
        };
      }

      if (gateVerdict.verdict === "quarantine") {
        let bestEffortAnchors: ParsedEvidenceAnchor[] = [];
        try {
          bestEffortAnchors = parseEvidenceAnchors(rawOriginWhy, input.extraAnchors);
        } catch {
          bestEffortAnchors = [];
        }
        const anchorsJson = stableJson(bestEffortAnchors);
        const tokenCount = estimateBilingualTokens(
          `${title}\n${body}\n${rawOriginWhy}\n${rawTriggerCond}`,
        );
        const contentHash = computeMemoryEntryContentHash({
          entryId: candidateEntryId,
          workspaceId,
          projectId: input.projectId,
          scopeId,
          tier: input.tier,
          category: input.category,
          title,
          body,
          originWhy: rawOriginWhy,
          evidenceAnchorsJson: anchorsJson,
          triggerCond: rawTriggerCond,
          trustLevel: gateVerdict.effectiveTrustLevel,
          sourceOrigin: input.actor.sourceOrigin,
          state: "quarantined",
          quarantineReason: gateVerdict.reasonMessage,
          supersededByEntryId: null,
          tokenCount,
          revision: 1,
        });

        this.#db.run(
          `INSERT INTO memory_entries (
            entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
            origin_why, evidence_anchors_json, trigger_cond, trust_level, source_origin,
            state, quarantine_reason, superseded_by_entry_id, token_count,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quarantined', ?, NULL, ?, 1, ?, ?, ?, ?)`,
          [
            candidateEntryId,
            workspaceId,
            input.projectId,
            scopeId,
            input.tier,
            input.category,
            title,
            body,
            rawOriginWhy,
            anchorsJson,
            rawTriggerCond,
            gateVerdict.effectiveTrustLevel,
            input.actor.sourceOrigin,
            gateVerdict.reasonMessage,
            tokenCount,
            SCHEMA_VERSION,
            contentHash,
            now,
            now,
          ],
        );

        const record = this.#requireMemoryInProject(input.projectId, candidateEntryId);
        const eventId = this.#appendEvent({
          workspaceId,
          projectId: record.projectId,
          scopeId: record.scopeId,
          entityType: "memory",
          entityId: record.entryId,
          entityRevision: record.revision,
          eventType: "memory.quarantined",
          actor: input.actor,
          idempotencyKey,
          requestFingerprint: idempotencyKey ? fingerprint : null,
          before: null,
          after: record,
          payload: {
            verdict: "quarantine",
            reasonCode: gateVerdict.reasonCode,
            quarantineReason: gateVerdict.reasonMessage,
            poisonFindings: gateVerdict.poisonFindings,
            blockedPromotion: true,
          },
          now,
        });

        return {
          kind: "result",
          value: {
            record,
            eventId,
            replayed: false,
            quarantined: true,
            blockedPromotion: true,
            supersededEntryIds: [],
            quarantineReason: gateVerdict.reasonMessage,
          },
        };
      }

      // Allowed path (active or proposed).
      let finalOriginWhy = rawOriginWhy;
      let finalTriggerCond = rawTriggerCond;
      let anchors: readonly ParsedEvidenceAnchor[] = [];

      if (input.tier === "L1_HOT") {
        const validated = validateL1Provenance({
          originWhy: rawOriginWhy,
          triggerCond: rawTriggerCond,
          ...(input.extraAnchors !== undefined ? { extraAnchors: input.extraAnchors } : {}),
        });
        finalOriginWhy = validated.originWhy;
        finalTriggerCond = validated.triggerCond;
        anchors = validated.anchors;
      } else {
        if (!finalOriginWhy) {
          throw new StoreError(
            "MISSING_ORIGIN_WHY",
            "Memory entry requires a non-empty origin_why describing why it was recorded",
          );
        }
        if (!finalTriggerCond) {
          throw new StoreError(
            "MISSING_TRIGGER_COND",
            "Memory entry requires a non-empty trigger_cond",
          );
        }
        anchors = parseEvidenceAnchors(finalOriginWhy, input.extraAnchors);
      }

      // Post-normalization defense-in-depth re-scan of final persisted & render forms (Codex H1/H4).
      const finalRenderedLine = `${title} ${body} ${finalTriggerCond} ${finalOriginWhy}`;
      const finalSecrets = scanFieldsForSecrets({
        originWhy: finalOriginWhy,
        triggerCond: finalTriggerCond,
        rendered: finalRenderedLine,
      });
      if (finalSecrets.length > 0) {
        this.#appendEvent({
          workspaceId,
          projectId: input.projectId,
          scopeId,
          entityType: "memory",
          entityId: candidateEntryId,
          entityRevision: 1,
          eventType: "memory.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: finalSecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Memory write blocked after normalization: high-confidence secret detected (${finalSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")})`,
            { findings: finalSecrets },
          ),
        };
      }
      const finalPoison = scanFieldsForMemoryPoisoning({
        originWhy: finalOriginWhy,
        triggerCond: finalTriggerCond,
        rendered: finalRenderedLine,
      });
      if (finalPoison.length > 0) {
        const reasonMessage = `Suspected prompt-injection/MemoryTrap pattern detected in normalized render form: ${finalPoison.map((f) => `${f.ruleId}(${f.field})`).join(", ")}`;
        const anchorsJson = stableJson(anchors);
        const tokenCount = estimateBilingualTokens(
          `${title}\n${body}\n${finalOriginWhy}\n${finalTriggerCond}`,
        );
        const contentHash = computeMemoryEntryContentHash({
          entryId: candidateEntryId,
          workspaceId,
          projectId: input.projectId,
          scopeId,
          tier: input.tier,
          category: input.category,
          title,
          body,
          originWhy: finalOriginWhy,
          evidenceAnchorsJson: anchorsJson,
          triggerCond: finalTriggerCond,
          trustLevel: gateVerdict.effectiveTrustLevel,
          sourceOrigin: input.actor.sourceOrigin,
          state: "quarantined",
          quarantineReason: reasonMessage,
          supersededByEntryId: null,
          tokenCount,
          revision: 1,
        });
        this.#db.run(
          `INSERT INTO memory_entries (
            entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
            origin_why, evidence_anchors_json, trigger_cond, trust_level, source_origin,
            state, quarantine_reason, superseded_by_entry_id, token_count,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quarantined', ?, NULL, ?, 1, ?, ?, ?, ?)`,
          [
            candidateEntryId,
            workspaceId,
            input.projectId,
            scopeId,
            input.tier,
            input.category,
            title,
            body,
            finalOriginWhy,
            anchorsJson,
            finalTriggerCond,
            gateVerdict.effectiveTrustLevel,
            input.actor.sourceOrigin,
            reasonMessage,
            tokenCount,
            SCHEMA_VERSION,
            contentHash,
            now,
            now,
          ],
        );
        const record = this.#requireMemoryInProject(input.projectId, candidateEntryId);
        const eventId = this.#appendEvent({
          workspaceId,
          projectId: record.projectId,
          scopeId: record.scopeId,
          entityType: "memory",
          entityId: record.entryId,
          entityRevision: record.revision,
          eventType: "memory.quarantined",
          actor: input.actor,
          idempotencyKey,
          requestFingerprint: idempotencyKey ? fingerprint : null,
          before: null,
          after: record,
          payload: {
            verdict: "quarantine",
            reasonCode: "MEMORY_TRAP_DETECTED",
            quarantineReason: reasonMessage,
            poisonFindings: finalPoison,
            blockedPromotion: true,
          },
          now,
        });
        return {
          kind: "result",
          value: {
            record,
            eventId,
            replayed: false,
            quarantined: true,
            blockedPromotion: true,
            supersededEntryIds: [],
            quarantineReason: reasonMessage,
          },
        };
      }

      const tokenCount = estimateBilingualTokens(
        `${title}\n${body}\n${finalOriginWhy}\n${finalTriggerCond}`,
      );
      if (input.tier === "L1_HOT" && tokenCount > maxSingleL1Tokens) {
        throw new StoreError(
          "L1_MEMORY_ENTRY_TOO_LARGE",
          `Single L1_HOT memory entry exceeds ${maxSingleL1Tokens} tokens (estimated=${tokenCount})`,
        );
      }

      const targetState: MemoryState =
        gateVerdict.verdict === "allow_proposed" ? "proposed" : "active";

      const toSupersede: MemoryEntryRecord[] = [];
      if (targetState === "active" && input.tier === "L1_HOT") {
        const activeL1 = this.listActiveL1Memories(input.projectId);
        const activeById = new Map(activeL1.map((m) => [m.entryId, m]));
        for (const repId of replaceEntryIds) {
          const target = activeById.get(repId);
          if (!target) {
            throw new StoreError(
              "INVALID_REPLACEMENT_TARGET",
              `Cannot replace "${repId}": not an active L1_HOT memory entry in project ${input.projectId}`,
            );
          }
          toSupersede.push(target);
        }
        const replaceSet = new Set(replaceEntryIds);
        const kept = activeL1.filter((m) => !replaceSet.has(m.entryId));
        const keptTokens = kept.reduce((sum, m) => sum + m.tokenCount, 0);
        const projectedSlots = kept.length + 1;
        const projectedTokens = keptTokens + tokenCount;

        if (projectedSlots > maxL1Slots || projectedTokens > maxL1Tokens) {
          if (replaceSet.size === 0) {
            throw new StoreError(
              "L1_ZERO_SUM_REPLACEMENT_REQUIRED",
              `L1_HOT budget reached (current=${activeL1.length}/${maxL1Slots} slots, ${keptTokens}/${maxL1Tokens} tokens; new=${tokenCount} tokens). Provide replaceEntryIds to perform transactional zero-sum replacement.`,
            );
          }
          throw new StoreError(
            "L1_ZERO_SUM_BUDGET_INSUFFICIENT",
            `Replacing [${replaceEntryIds.join(", ")}] still exceeds L1_HOT limits (projected=${projectedSlots}/${maxL1Slots} slots, ${projectedTokens}/${maxL1Tokens} tokens).`,
          );
        }
      } else if (replaceEntryIds.length > 0) {
        throw new StoreError(
          "INVALID_REPLACEMENT_CONTEXT",
          "replaceEntryIds is only permitted when activating an L1_HOT memory entry",
        );
      }

      const anchorsJson = stableJson(anchors);
      const contentHash = computeMemoryEntryContentHash({
        entryId: candidateEntryId,
        workspaceId,
        projectId: input.projectId,
        scopeId,
        tier: input.tier,
        category: input.category,
        title,
        body,
        originWhy: finalOriginWhy,
        evidenceAnchorsJson: anchorsJson,
        triggerCond: finalTriggerCond,
        trustLevel: gateVerdict.effectiveTrustLevel,
        sourceOrigin: input.actor.sourceOrigin,
        state: targetState,
        quarantineReason: null,
        supersededByEntryId: null,
        tokenCount,
        revision: 1,
      });

      this.#db.run(
        `INSERT INTO memory_entries (
          entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
          origin_why, evidence_anchors_json, trigger_cond, trust_level, source_origin,
          state, quarantine_reason, superseded_by_entry_id, token_count,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 1, ?, ?, ?, ?)`,
        [
          candidateEntryId,
          workspaceId,
          input.projectId,
          scopeId,
          input.tier,
          input.category,
          title,
          body,
          finalOriginWhy,
          anchorsJson,
          finalTriggerCond,
          gateVerdict.effectiveTrustLevel,
          input.actor.sourceOrigin,
          targetState,
          tokenCount,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      for (const oldEntry of toSupersede) {
        this.#supersedeMemoryInTx(oldEntry, candidateEntryId, input.actor, now);
      }

      const record = this.#requireMemoryInProject(input.projectId, candidateEntryId);
      const eventId = this.#appendEvent({
        workspaceId,
        projectId: record.projectId,
        scopeId: record.scopeId,
        entityType: "memory",
        entityId: record.entryId,
        entityRevision: record.revision,
        eventType: targetState === "proposed" ? "memory.proposed" : "memory.created",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: record,
        payload: {
          verdict: "allow",
          tier: record.tier,
          state: record.state,
          trustLevel: record.trustLevel,
          supersededEntryIds: toSupersede.map((m) => m.entryId),
          tokenCount: record.tokenCount,
        },
        now,
      });

      return {
        kind: "result",
        value: {
          record,
          eventId,
          replayed: false,
          quarantined: false,
          blockedPromotion: false,
          supersededEntryIds: toSupersede.map((m) => m.entryId),
          quarantineReason: null,
        },
      };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  promoteMemoryEntry(input: PromoteMemoryEntryInput): MemoryMutationResult {
    validateEntityId(input.entryId, "entryId");
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const scopeId = input.scopeId ?? null;
    const maxL1Slots = input.maxL1Slots ?? DEFAULT_MAX_L1_MEMORY_SLOTS;
    const maxL1Tokens = input.maxL1Tokens ?? DEFAULT_MAX_L1_MEMORY_TOKENS;
    const maxSingleL1Tokens = input.maxSingleL1Tokens ?? MAX_SINGLE_L1_MEMORY_TOKENS;
    validateL1Limits(maxL1Slots, maxL1Tokens, maxSingleL1Tokens);
    const replaceEntryIds = [...new Set(input.replaceEntryIds ?? [])].sort();
    for (const repId of replaceEntryIds) {
      validateEntityId(repId, "replaceEntryId");
    }

    const fingerprint = sha256Hex({
      op: "promoteMemoryEntry",
      projectId: input.projectId,
      scopeId,
      entryId: input.entryId,
      expectedRevision: input.expectedRevision,
      expectedContentHash: input.expectedContentHash ?? null,
      originWhy: input.originWhy ?? null,
      extraAnchors: input.extraAnchors ?? [],
      triggerCond: input.triggerCond ?? null,
      replaceEntryIds,
      allowFromQuarantine: input.allowFromQuarantine ?? false,
      actor: actorFingerprint(input.actor),
    });

    type TxOutcome =
      | { readonly kind: "result"; readonly value: MemoryMutationResult }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TxOutcome = this.#db.transaction(() => {
      const replay = this.#findIdempotentEventWithPayload<MemoryEntryRecord>(
        idempotencyKey,
        fingerprint,
      );
      if (replay) {
        return {
          kind: "result",
          value: {
            record: replay.record,
            eventId: replay.eventId,
            replayed: true,
            quarantined: replay.record.state === "quarantined",
            blockedPromotion: false,
            supersededEntryIds: extractSupersededIdsFromPayload(replay.payloadJson),
            quarantineReason: replay.record.quarantineReason,
          },
        };
      }

      const project = this.#requireProject(input.projectId);
      if (scopeId !== null) {
        this.#requireScope(input.projectId, scopeId);
      }
      const existing = this.#requireMemoryInProject(input.projectId, input.entryId);
      const now = new Date().toISOString();

      const effectiveTrust = resolveEffectiveTrustLevel({
        actorType: input.actor.actorType,
        sourceOrigin: input.actor.sourceOrigin,
      });
      if (effectiveTrust !== "L4_HUMAN_VERIFIED") {
        this.#appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: existing.entryId,
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: input.actor,
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "LOW_TRUST_L1_PROMOTION_BLOCKED",
            effectiveTrustLevel: effectiveTrust,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "LOW_TRUST_L1_PROMOTION_BLOCKED",
            `Only L4_HUMAN_VERIFIED actors may promote memory entry "${existing.entryId}" to L1_HOT (got ${effectiveTrust})`,
            { entryId: existing.entryId, effectiveTrustLevel: effectiveTrust },
          ),
        };
      }

      if (existing.revision !== input.expectedRevision) {
        throw new RevisionConflictError(
          existing.entryId,
          input.expectedRevision,
          existing.revision,
        );
      }
      if (
        input.expectedContentHash !== undefined &&
        existing.contentHash !== input.expectedContentHash
      ) {
        throw new StoreError(
          "CONTENT_HASH_MISMATCH",
          `Memory entry "${existing.entryId}" content changed since human review (expected=${input.expectedContentHash.slice(0, 12)}, actual=${existing.contentHash.slice(0, 12)})`,
        );
      }
      if (existing.tier === "L1_HOT" && existing.state === "active") {
        throw new StoreError(
          "ALREADY_ACTIVE_L1",
          `Memory entry "${existing.entryId}" is already active in L1_HOT`,
        );
      }
      if (existing.state === "superseded" || existing.state === "archived") {
        throw new StoreError(
          "INVALID_MEMORY_STATE",
          `Cannot promote memory entry "${existing.entryId}" from terminal state "${existing.state}"`,
        );
      }
      if (existing.state === "quarantined" && !input.allowFromQuarantine) {
        this.#appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: existing.entryId,
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: input.actor,
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "QUARANTINED_PROMOTION_BLOCKED",
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "MEMORY_TRAP_QUARANTINED",
            `Memory entry "${existing.entryId}" is quarantined (${existing.quarantineReason ?? "unspecified"}); pass allowFromQuarantine=true only after human review`,
            { entryId: existing.entryId, quarantineReason: existing.quarantineReason },
          ),
        };
      }

      const candidateOriginWhy = input.originWhy ?? existing.originWhy;
      const candidateTriggerCond = input.triggerCond ?? existing.triggerCond;
      const extraAnchorsJoined = (input.extraAnchors ?? []).join("\n");
      const promotedBytes = Buffer.byteLength(
        `${existing.title}\n${existing.body}\n${candidateOriginWhy}\n${extraAnchorsJoined}\n${candidateTriggerCond}`,
        "utf8",
      );
      if (promotedBytes > MAX_MEMORY_BYTES) {
        throw new StoreError(
          "MEMORY_ENTRY_TOO_LARGE",
          `Promoted memory entry exceeds maximum byte size (${promotedBytes} > ${MAX_MEMORY_BYTES} bytes)`,
        );
      }

      const preSecrets = scanFieldsForSecrets({
        title: existing.title,
        body: existing.body,
        originWhy: candidateOriginWhy,
        ...(extraAnchorsJoined ? { extraAnchors: extraAnchorsJoined } : {}),
        triggerCond: candidateTriggerCond,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (preSecrets.length > 0) {
        this.#appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: existing.entryId,
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: preSecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Cannot promote "${existing.entryId}": high-confidence secret detected`,
            { findings: preSecrets },
          ),
        };
      }

      const validated = validateL1Provenance({
        originWhy: candidateOriginWhy,
        triggerCond: candidateTriggerCond,
        ...(input.extraAnchors !== undefined ? { extraAnchors: input.extraAnchors } : {}),
      });

      const finalRenderedPromote = `${existing.title} ${existing.body} ${validated.triggerCond} ${validated.originWhy}`;
      const postSecrets = scanFieldsForSecrets({
        originWhy: validated.originWhy,
        triggerCond: validated.triggerCond,
        rendered: finalRenderedPromote,
      });
      if (postSecrets.length > 0) {
        this.#appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: existing.entryId,
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: postSecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Cannot promote "${existing.entryId}": high-confidence secret detected after normalization`,
            { findings: postSecrets },
          ),
        };
      }

      const poisonFindings = scanFieldsForMemoryPoisoning({
        title: existing.title,
        body: existing.body,
        originWhy: candidateOriginWhy,
        finalOriginWhy: validated.originWhy,
        triggerCond: validated.triggerCond,
        ...(extraAnchorsJoined ? { extraAnchors: extraAnchorsJoined } : {}),
        rendered: finalRenderedPromote,
      });
      if (poisonFindings.length > 0) {
        this.#appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: existing.entryId,
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: input.actor,
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "MEMORY_TRAP_DETECTED",
            poisonFindings,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "MEMORY_TRAP_QUARANTINED",
            `Cannot promote "${existing.entryId}": suspected prompt-injection/MemoryTrap pattern remains in entry`,
            { poisonFindings },
          ),
        };
      }

      const tokenCount = estimateBilingualTokens(
        `${existing.title}\n${existing.body}\n${validated.originWhy}\n${validated.triggerCond}`,
      );
      if (tokenCount > maxSingleL1Tokens) {
        throw new StoreError(
          "L1_MEMORY_ENTRY_TOO_LARGE",
          `Single L1_HOT memory entry exceeds ${maxSingleL1Tokens} tokens (estimated=${tokenCount})`,
        );
      }

      const activeL1 = this.listActiveL1Memories(input.projectId).filter(
        (m) => m.entryId !== existing.entryId,
      );
      const activeById = new Map(activeL1.map((m) => [m.entryId, m]));
      const toSupersede: MemoryEntryRecord[] = [];
      for (const repId of replaceEntryIds) {
        if (repId === existing.entryId) {
          throw new StoreError(
            "INVALID_REPLACEMENT_TARGET",
            `Memory entry "${repId}" cannot replace itself`,
          );
        }
        const target = activeById.get(repId);
        if (!target) {
          throw new StoreError(
            "INVALID_REPLACEMENT_TARGET",
            `Cannot replace "${repId}": not an active L1_HOT memory entry in project ${input.projectId}`,
          );
        }
        toSupersede.push(target);
      }
      const replaceSet = new Set(replaceEntryIds);
      const kept = activeL1.filter((m) => !replaceSet.has(m.entryId));
      const keptTokens = kept.reduce((sum, m) => sum + m.tokenCount, 0);
      const projectedSlots = kept.length + 1;
      const projectedTokens = keptTokens + tokenCount;
      if (projectedSlots > maxL1Slots || projectedTokens > maxL1Tokens) {
        if (replaceSet.size === 0) {
          throw new StoreError(
            "L1_ZERO_SUM_REPLACEMENT_REQUIRED",
            `L1_HOT budget reached (current=${activeL1.length}/${maxL1Slots} slots, ${keptTokens}/${maxL1Tokens} tokens; promoted=${tokenCount} tokens). Provide replaceEntryIds for zero-sum replacement.`,
          );
        }
        throw new StoreError(
          "L1_ZERO_SUM_BUDGET_INSUFFICIENT",
          `Replacing [${replaceEntryIds.join(", ")}] still exceeds L1_HOT limits (projected=${projectedSlots}/${maxL1Slots} slots, ${projectedTokens}/${maxL1Tokens} tokens).`,
        );
      }

      const nextRevision = existing.revision + 1;
      const anchorsJson = stableJson(validated.anchors);
      const contentHash = computeMemoryEntryContentHash({
        entryId: existing.entryId,
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        scopeId: existing.scopeId,
        tier: "L1_HOT",
        category: existing.category,
        title: existing.title,
        body: existing.body,
        originWhy: validated.originWhy,
        evidenceAnchorsJson: anchorsJson,
        triggerCond: validated.triggerCond,
        trustLevel: "L4_HUMAN_VERIFIED",
        sourceOrigin: input.actor.sourceOrigin,
        state: "active",
        quarantineReason: null,
        supersededByEntryId: null,
        tokenCount,
        revision: nextRevision,
      });

      const promoteUpdate = this.#db.run(
        `UPDATE memory_entries
         SET tier = 'L1_HOT',
             origin_why = ?,
             evidence_anchors_json = ?,
             trigger_cond = ?,
             trust_level = 'L4_HUMAN_VERIFIED',
             source_origin = ?,
             state = 'active',
             quarantine_reason = NULL,
             superseded_by_entry_id = NULL,
             token_count = ?,
             revision = ?,
             content_hash = ?,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ? AND revision = ?`,
        [
          validated.originWhy,
          anchorsJson,
          validated.triggerCond,
          input.actor.sourceOrigin,
          tokenCount,
          nextRevision,
          contentHash,
          now,
          existing.entryId,
          existing.projectId,
          existing.revision,
        ],
      );
      if (promoteUpdate.changes !== 1) {
        const latest = this.#requireMemoryInProject(input.projectId, existing.entryId);
        throw new RevisionConflictError(latest.entryId, existing.revision, latest.revision);
      }

      for (const oldEntry of toSupersede) {
        this.#supersedeMemoryInTx(oldEntry, existing.entryId, input.actor, now);
      }

      const record = this.#requireMemoryInProject(input.projectId, existing.entryId);
      const eventId = this.#appendEvent({
        workspaceId: record.workspaceId,
        projectId: record.projectId,
        scopeId: scopeId ?? record.scopeId,
        entityType: "memory",
        entityId: record.entryId,
        entityRevision: record.revision,
        eventType: "memory.promoted",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: existing,
        after: record,
        payload: {
          verdict: "allow",
          fromState: existing.state,
          fromTier: existing.tier,
          supersededEntryIds: toSupersede.map((m) => m.entryId),
        },
        now,
      });

      return {
        kind: "result",
        value: {
          record,
          eventId,
          replayed: false,
          quarantined: false,
          blockedPromotion: false,
          supersededEntryIds: toSupersede.map((m) => m.entryId),
          quarantineReason: null,
        },
      };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  quarantineMemoryEntry(input: QuarantineMemoryEntryInput): MutationResult<MemoryEntryRecord> {
    validateEntityId(input.entryId, "entryId");
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const scopeId = input.scopeId ?? null;
    const reason = input.reason.replace(/\r?\n+/g, " ").trim();
    if (!reason) {
      throw new StoreError("INVALID_QUARANTINE_REASON", "Quarantine reason must not be empty");
    }

    const fingerprint = sha256Hex({
      op: "quarantineMemoryEntry",
      projectId: input.projectId,
      scopeId,
      entryId: input.entryId,
      expectedRevision: input.expectedRevision ?? null,
      expectedContentHash: input.expectedContentHash ?? null,
      reason,
      actor: actorFingerprint(input.actor),
    });

    type QuarantineTxOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<MemoryEntryRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: QuarantineTxOutcome = this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<MemoryEntryRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: replay };
      }

      const project = this.#requireProject(input.projectId);
      if (scopeId !== null) {
        this.#requireScope(input.projectId, scopeId);
      }
      const existing = this.#requireMemoryInProject(input.projectId, input.entryId);
      const now = new Date().toISOString();

      const quarantineSecrets = scanFieldsForSecrets({
        reason,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (quarantineSecrets.length > 0) {
        this.#appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: existing.entryId,
          entityRevision: existing.revision,
          eventType: "memory.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: quarantineSecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Quarantine blocked: high-confidence secret detected (${quarantineSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: quarantineSecrets },
          ),
        };
      }

      if (existing.tier === "L1_HOT" && existing.trustLevel === "L4_HUMAN_VERIFIED") {
        const effectiveTrust = resolveEffectiveTrustLevel({
          actorType: input.actor.actorType,
          sourceOrigin: input.actor.sourceOrigin,
        });
        if (effectiveTrust !== "L4_HUMAN_VERIFIED") {
          this.#appendEvent({
            workspaceId: project.workspaceId,
            projectId: input.projectId,
            scopeId: scopeId ?? existing.scopeId,
            entityType: "memory",
            entityId: existing.entryId,
            entityRevision: existing.revision,
            eventType: "memory.quarantine_denied",
            actor: input.actor,
            idempotencyKey: null,
            requestFingerprint: null,
            before: existing,
            after: existing,
            payload: {
              blocked: true,
              verdict: "deny",
              reasonCode: "LOW_TRUST_L1_PROMOTION_BLOCKED",
              effectiveTrustLevel: effectiveTrust,
            },
            now,
          });
          return {
            kind: "throw",
            error: new SecurityGateError(
              "LOW_TRUST_L1_PROMOTION_BLOCKED",
              `Only L4_HUMAN_VERIFIED actors may quarantine human-verified L1_HOT rule "${existing.entryId}" (got ${effectiveTrust})`,
              { entryId: existing.entryId, effectiveTrustLevel: effectiveTrust },
            ),
          };
        }
      }

      if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
        throw new RevisionConflictError(
          existing.entryId,
          input.expectedRevision,
          existing.revision,
        );
      }
      if (
        input.expectedContentHash !== undefined &&
        existing.contentHash !== input.expectedContentHash
      ) {
        throw new StoreError(
          "CONTENT_HASH_MISMATCH",
          `Memory entry "${existing.entryId}" content changed since human review (expected=${input.expectedContentHash.slice(0, 12)}, actual=${existing.contentHash.slice(0, 12)})`,
        );
      }
      if (existing.state === "quarantined") {
        throw new StoreError(
          "ALREADY_QUARANTINED",
          `Memory entry "${existing.entryId}" is already quarantined`,
        );
      }

      const nextRevision = existing.revision + 1;
      const anchorsJson = stableJson(existing.evidenceAnchors);
      const contentHash = computeMemoryEntryContentHash({
        entryId: existing.entryId,
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        scopeId: existing.scopeId,
        tier: existing.tier,
        category: existing.category,
        title: existing.title,
        body: existing.body,
        originWhy: existing.originWhy,
        evidenceAnchorsJson: anchorsJson,
        triggerCond: existing.triggerCond,
        trustLevel: existing.trustLevel,
        sourceOrigin: existing.sourceOrigin,
        state: "quarantined",
        quarantineReason: reason,
        supersededByEntryId: existing.supersededByEntryId,
        tokenCount: existing.tokenCount,
        revision: nextRevision,
      });

      const quarantineUpdate = this.#db.run(
        `UPDATE memory_entries
         SET state = 'quarantined',
             quarantine_reason = ?,
             revision = ?,
             content_hash = ?,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ? AND revision = ?`,
        [reason, nextRevision, contentHash, now, existing.entryId, existing.projectId, existing.revision],
      );
      if (quarantineUpdate.changes !== 1) {
        const latest = this.#requireMemoryInProject(input.projectId, existing.entryId);
        throw new RevisionConflictError(latest.entryId, existing.revision, latest.revision);
      }

      const record = this.#requireMemoryInProject(input.projectId, existing.entryId);
      const eventId = this.#appendEvent({
        workspaceId: record.workspaceId,
        projectId: record.projectId,
        scopeId: scopeId ?? record.scopeId,
        entityType: "memory",
        entityId: record.entryId,
        entityRevision: record.revision,
        eventType: "memory.quarantined",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: existing,
        after: record,
        payload: {
          verdict: "quarantine",
          previousState: existing.state,
          quarantineReason: reason,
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

  getMemoryEntry(projectId: string, entryId: string): MemoryEntryRecord | undefined {
    const row = this.#db.get(
      "SELECT * FROM memory_entries WHERE project_id = ? AND entry_id = ?",
      [projectId, entryId],
    );
    return row ? mapMemoryEntryRow(row) : undefined;
  }

  listMemoryEntries(projectId: string, filter: ListMemoryEntriesFilter = {}): MemoryEntryRecord[] {
    const clauses = ["project_id = ?"];
    const params: string[] = [projectId];
    if (filter.tier) {
      clauses.push("tier = ?");
      params.push(filter.tier);
    }
    if (filter.state) {
      clauses.push("state = ?");
      params.push(filter.state);
    }
    if (filter.category) {
      clauses.push("category = ?");
      params.push(filter.category);
    }
    return this.#db
      .all(
        `SELECT * FROM memory_entries WHERE ${clauses.join(" AND ")} ORDER BY category ASC, entry_id ASC`,
        params,
      )
      .map(mapMemoryEntryRow);
  }

  /**
   * Returns strictly project-scoped, active, L4-human-verified L1_HOT memories
   * in deterministic order for Prompt Cache-stable compilation and one-way export.
   * Gracefully returns [] on read-only pre-v4 databases that have not yet run Migration v4.
   */
  listActiveL1Memories(projectId: string): MemoryEntryRecord[] {
    const hasTable = this.#db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'",
    );
    if (!hasTable) {
      return [];
    }
    return this.#db
      .all(
        `SELECT * FROM memory_entries
         WHERE project_id = ?
           AND tier = 'L1_HOT'
           AND state = 'active'
           AND trust_level = 'L4_HUMAN_VERIFIED'
         ORDER BY category ASC, entry_id ASC`,
        [projectId],
      )
      .map(mapMemoryEntryRow);
  }

  getProject(projectId: string): ProjectRecord | undefined {
    const row = this.#db.get("SELECT * FROM projects WHERE project_id = ?", [projectId]);
    return row ? mapProjectRow(row) : undefined;
  }

  getScope(projectId: string, scopeId: string): ScopeRecord | undefined {
    const row = this.#db.get(
      "SELECT * FROM scopes WHERE project_id = ? AND scope_id = ?",
      [projectId, scopeId],
    );
    return row ? mapScopeRow(row) : undefined;
  }

  listScopes(projectId: string): ScopeRecord[] {
    return this.#db
      .all("SELECT * FROM scopes WHERE project_id = ? ORDER BY scope_id ASC", [projectId])
      .map(mapScopeRow);
  }

  getTask(projectId: string, scopeId: string, taskId: string): TaskRecord | undefined {
    const row = this.#db.get(
      "SELECT * FROM tasks WHERE project_id = ? AND scope_id = ? AND task_id = ?",
      [projectId, scopeId, taskId],
    );
    return row ? mapTaskRow(row) : undefined;
  }

  listTasks(projectId: string, scopeId: string): TaskRecord[] {
    return this.#db
      .all(
        "SELECT * FROM tasks WHERE project_id = ? AND scope_id = ? ORDER BY created_at ASC, task_id ASC",
        [projectId, scopeId],
      )
      .map(mapTaskRow);
  }

  getActiveHandoff(projectId: string, scopeId: string): HandoffRecord | undefined {
    const row = this.#db.get(
      "SELECT * FROM handoffs WHERE project_id = ? AND scope_id = ? AND state = 'active' ORDER BY created_at DESC LIMIT 1",
      [projectId, scopeId],
    );
    return row ? mapHandoffRow(row) : undefined;
  }

  /** Scope-isolated audit query for normal runtime/MCP callers. */
  listScopeAuditEvents(projectId: string, scopeId: string, entityId?: string): AuditEventRecord[] {
    if (entityId) {
      return this.#db
        .all(
          "SELECT * FROM audit_events WHERE project_id = ? AND scope_id = ? AND entity_id = ? ORDER BY seq ASC",
          [projectId, scopeId, entityId],
        )
        .map(mapAuditEventRow);
    }
    return this.#db
      .all(
        "SELECT * FROM audit_events WHERE project_id = ? AND scope_id = ? ORDER BY seq ASC",
        [projectId, scopeId],
      )
      .map(mapAuditEventRow);
  }

  /** Project-wide audit query intended strictly for explicit admin/local inspection. */
  listAuditEvents(projectId: string, entityId?: string): AuditEventRecord[] {
    if (entityId) {
      return this.#db
        .all(
          "SELECT * FROM audit_events WHERE project_id = ? AND entity_id = ? ORDER BY seq ASC",
          [projectId, entityId],
        )
        .map(mapAuditEventRow);
    }
    return this.#db
      .all("SELECT * FROM audit_events WHERE project_id = ? ORDER BY seq ASC", [projectId])
      .map(mapAuditEventRow);
  }

  #findIdempotentEventWithPayload<T>(
    idempotencyKey: string | null,
    expectedFingerprint: string,
  ): (MutationResult<T> & { readonly payloadJson: string }) | undefined {
    if (!idempotencyKey) {
      return undefined;
    }
    const row = this.#db.get(
      "SELECT * FROM audit_events WHERE idempotency_key = ?",
      [idempotencyKey],
    );
    if (!row) {
      return undefined;
    }
    const event = mapAuditEventRow(row);
    if (event.requestFingerprint !== expectedFingerprint) {
      throw new IdempotencyConflictError(idempotencyKey);
    }
    if (!event.afterJson) {
      throw new StoreError(
        "CORRUPT_IDEMPOTENT_EVENT",
        `Idempotent event ${event.eventId} is missing after_json snapshot`,
      );
    }
    return {
      record: JSON.parse(event.afterJson) as T,
      eventId: event.eventId,
      replayed: true,
      payloadJson: event.payloadJson,
    };
  }

  #findIdempotentEvent<T>(
    idempotencyKey: string | null,
    expectedFingerprint: string,
  ): MutationResult<T> | undefined {
    const found = this.#findIdempotentEventWithPayload<T>(idempotencyKey, expectedFingerprint);
    if (!found) {
      return undefined;
    }
    return {
      record: found.record,
      eventId: found.eventId,
      replayed: true,
    };
  }

  #requireProject(projectId: string): ProjectRecord {
    const row = this.#db.get("SELECT * FROM projects WHERE project_id = ?", [projectId]);
    if (!row) {
      throw new EntityNotFoundError("project", projectId);
    }
    return mapProjectRow(row);
  }

  #requireScope(projectId: string, scopeId: string): ScopeRecord {
    const row = this.#db.get("SELECT * FROM scopes WHERE scope_id = ?", [scopeId]);
    if (!row) {
      throw new EntityNotFoundError("scope", scopeId);
    }
    const scope = mapScopeRow(row);
    if (scope.projectId !== projectId) {
      throw new ScopeMismatchError(
        `Scope ${scopeId} belongs to project ${scope.projectId}, not ${projectId}`,
      );
    }
    return scope;
  }

  #requireTaskInScope(projectId: string, scopeId: string, taskId: string): TaskRecord {
    const row = this.#db.get("SELECT * FROM tasks WHERE task_id = ?", [taskId]);
    if (!row) {
      throw new EntityNotFoundError("task", taskId);
    }
    const task = mapTaskRow(row);
    if (task.projectId !== projectId || task.scopeId !== scopeId) {
      throw new ScopeMismatchError(
        `Task ${taskId} belongs to (${task.projectId}, ${task.scopeId}), not (${projectId}, ${scopeId})`,
      );
    }
    return task;
  }

  #requireHandoffInScope(projectId: string, scopeId: string, handoffId: string): HandoffRecord {
    const row = this.#db.get("SELECT * FROM handoffs WHERE handoff_id = ?", [handoffId]);
    if (!row) {
      throw new EntityNotFoundError("handoff", handoffId);
    }
    const handoff = mapHandoffRow(row);
    if (handoff.projectId !== projectId || handoff.scopeId !== scopeId) {
      throw new ScopeMismatchError(
        `Handoff ${handoffId} belongs to (${handoff.projectId}, ${handoff.scopeId}), not (${projectId}, ${scopeId})`,
      );
    }
    return handoff;
  }

  #requireMemoryInProject(projectId: string, entryId: string): MemoryEntryRecord {
    const row = this.#db.get("SELECT * FROM memory_entries WHERE entry_id = ?", [entryId]);
    if (!row) {
      throw new EntityNotFoundError("memory", entryId);
    }
    const entry = mapMemoryEntryRow(row);
    if (entry.projectId !== projectId) {
      throw new ScopeMismatchError(
        `Memory entry ${entryId} belongs to project ${entry.projectId}, not ${projectId}`,
      );
    }
    return entry;
  }

  #supersedeMemoryInTx(
    oldEntry: MemoryEntryRecord,
    supersededByEntryId: string,
    actor: ActorContext,
    now: string,
  ): void {
    const nextRev = oldEntry.revision + 1;
    const anchorsJson = stableJson(oldEntry.evidenceAnchors);
    const contentHash = computeMemoryEntryContentHash({
      entryId: oldEntry.entryId,
      workspaceId: oldEntry.workspaceId,
      projectId: oldEntry.projectId,
      scopeId: oldEntry.scopeId,
      tier: oldEntry.tier,
      category: oldEntry.category,
      title: oldEntry.title,
      body: oldEntry.body,
      originWhy: oldEntry.originWhy,
      evidenceAnchorsJson: anchorsJson,
      triggerCond: oldEntry.triggerCond,
      trustLevel: oldEntry.trustLevel,
      sourceOrigin: oldEntry.sourceOrigin,
      state: "superseded",
      quarantineReason: oldEntry.quarantineReason,
      supersededByEntryId,
      tokenCount: oldEntry.tokenCount,
      revision: nextRev,
    });

    const supersedeUpdate = this.#db.run(
      `UPDATE memory_entries
       SET state = 'superseded',
           superseded_by_entry_id = ?,
           revision = ?,
           content_hash = ?,
           updated_at = ?
       WHERE entry_id = ? AND project_id = ? AND revision = ?`,
      [
        supersededByEntryId,
        nextRev,
        contentHash,
        now,
        oldEntry.entryId,
        oldEntry.projectId,
        oldEntry.revision,
      ],
    );
    if (supersedeUpdate.changes !== 1) {
      const latest = this.#requireMemoryInProject(oldEntry.projectId, oldEntry.entryId);
      throw new RevisionConflictError(latest.entryId, oldEntry.revision, latest.revision);
    }

    const updated = this.#requireMemoryInProject(oldEntry.projectId, oldEntry.entryId);
    this.#appendEvent({
      workspaceId: updated.workspaceId,
      projectId: updated.projectId,
      scopeId: updated.scopeId,
      entityType: "memory",
      entityId: updated.entryId,
      entityRevision: updated.revision,
      eventType: "memory.superseded",
      actor,
      idempotencyKey: null,
      requestFingerprint: null,
      before: oldEntry,
      after: updated,
      payload: { supersededByEntryId },
      now,
    });
  }

  #appendEvent(args: {
    workspaceId: string;
    projectId: string;
    scopeId: string | null;
    entityType: AuditEventRecord["entityType"];
    entityId: string;
    entityRevision: number;
    eventType: string;
    actor: ActorContext;
    idempotencyKey: string | null;
    requestFingerprint: string | null;
    before: unknown;
    after: unknown;
    payload: Record<string, unknown>;
    now: string;
  }): string {
    const eventId = `evt_${randomUUID()}`;
    const beforeJson = args.before === null ? null : stableJson(args.before);
    const afterJson = args.after === null ? null : stableJson(args.after);
    const payloadJson = stableJson(args.payload);
    const contentHash = sha256Hex({
      eventId,
      projectId: args.projectId,
      scopeId: args.scopeId,
      entityType: args.entityType,
      entityId: args.entityId,
      entityRevision: args.entityRevision,
      eventType: args.eventType,
      actorType: args.actor.actorType,
      actorId: args.actor.actorId,
      sourceOrigin: args.actor.sourceOrigin,
      beforeJson,
      afterJson,
      payloadJson,
    });

    this.#db.run(
      `INSERT INTO audit_events (
        event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
        entity_revision, event_type, actor_type, actor_id, source_origin,
        idempotency_key, request_fingerprint, schema_version,
        before_json, after_json, payload_json, content_hash, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        eventId,
        args.workspaceId,
        args.projectId,
        args.scopeId,
        args.entityType,
        args.entityId,
        args.entityRevision,
        args.eventType,
        args.actor.actorType,
        args.actor.actorId,
        args.actor.sourceOrigin,
        args.idempotencyKey,
        args.requestFingerprint,
        SCHEMA_VERSION,
        beforeJson,
        afterJson,
        payloadJson,
        contentHash,
        args.now,
      ],
    );

    return eventId;
  }
}
