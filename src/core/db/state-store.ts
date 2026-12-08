import { createHash, randomUUID } from "node:crypto";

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

export const MAX_HANDOFF_TOKENS = 500;
export const MAX_HANDOFF_BYTES = 16 * 1024;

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

export interface AuditEventRecord {
  readonly seq: number;
  readonly eventId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string | null;
  readonly entityType: "project" | "scope" | "task" | "handoff";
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

    return this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      this.#requireScope(input.projectId, input.scopeId);
      if (discoveredFromTaskId) {
        this.#requireTaskInScope(input.projectId, input.scopeId, discoveredFromTaskId);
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

      return { record, eventId, replayed: false };
    });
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

    return this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<TaskRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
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

      return { record: after, eventId, replayed: false };
    });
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

    return this.#db.transaction(() => {
      const replay = this.#findIdempotentEvent<HandoffRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      this.#requireScope(input.projectId, input.scopeId);
      if (taskId) {
        this.#requireTaskInScope(input.projectId, input.scopeId, taskId);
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

      return { record, eventId, replayed: false };
    });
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

  #findIdempotentEvent<T>(
    idempotencyKey: string | null,
    expectedFingerprint: string,
  ): MutationResult<T> | undefined {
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
