import { randomUUID } from "node:crypto";

import { SecurityGateError, scanFieldsForSecrets } from "../../security/index.js";
import type { DbAdapter } from "../index.js";
import {
  EntityNotFoundError,
  IdempotencyConflictError,
  ScopeMismatchError,
  StoreError,
} from "./errors.js";
import { SCHEMA_VERSION } from "./migrations.js";
import {
  mapAuditEventRow,
  mapHandoffRow,
  mapMemoryEntryRow,
  mapProjectRow,
  mapScopeRow,
  mapTaskRow,
  sha256Hex,
  stableJson,
} from "./store-helpers.js";
import type {
  ActorContext,
  AuditEventRecord,
  HandoffRecord,
  MemoryEntryRecord,
  MutationResult,
  ProjectRecord,
  ScopeRecord,
  TaskRecord,
} from "./types.js";

export interface AuditEventQueryOptions {
  readonly limit?: number;
  readonly sinceSeq?: number;
  readonly order?: "asc" | "desc";
}

const MAX_AUDIT_EVENT_QUERY_LIMIT = 10_000;

function appendAuditQueryWindow(
  where: string[],
  params: Array<string | number>,
  options?: AuditEventQueryOptions,
): string {
  if (options?.sinceSeq !== undefined) {
    if (!Number.isSafeInteger(options.sinceSeq) || options.sinceSeq < 0) {
      throw new StoreError(
        "INVALID_AUDIT_QUERY",
        `sinceSeq must be a non-negative safe integer, got ${String(options.sinceSeq)}`,
      );
    }
    where.push("seq > ?");
    params.push(options.sinceSeq);
  }
  const orderSql = options?.order === "desc" ? "DESC" : "ASC";
  let limitSql = "";
  if (options?.limit !== undefined) {
    if (
      !Number.isSafeInteger(options.limit) ||
      options.limit < 1 ||
      options.limit > MAX_AUDIT_EVENT_QUERY_LIMIT
    ) {
      throw new StoreError(
        "INVALID_AUDIT_QUERY",
        `limit must be an integer between 1 and ${MAX_AUDIT_EVENT_QUERY_LIMIT}, got ${String(options.limit)}`,
      );
    }
    limitSql = " LIMIT ?";
    params.push(options.limit);
  }
  return `ORDER BY seq ${orderSql}${limitSql}`;
}

/**
 * Shared low-level DB primitives (append-only audit log, idempotency lookup,
 * and project/scope-checked entity loaders) composed by all domain repositories.
 */
export class StoreCore {
  readonly db: DbAdapter;

  constructor(db: DbAdapter) {
    this.db = db;
  }

  /** Scope-isolated audit query for normal runtime/MCP callers. */
  listScopeAuditEvents(
    projectId: string,
    scopeId: string,
    entityId?: string,
    entityType?: AuditEventRecord["entityType"],
    options?: AuditEventQueryOptions,
  ): AuditEventRecord[] {
    const where = ["project_id = ?", "scope_id = ?"];
    const params: Array<string | number> = [projectId, scopeId];
    if (entityId) {
      where.push("entity_id = ?");
      params.push(entityId);
    }
    if (entityType) {
      where.push("entity_type = ?");
      params.push(entityType);
    }
    const suffix = appendAuditQueryWindow(where, params, options);
    return this.db
      .all(`SELECT * FROM audit_events WHERE ${where.join(" AND ")} ${suffix}`, params)
      .map(mapAuditEventRow);
  }

  /** Project-wide audit query intended strictly for explicit admin/local inspection. */
  listAuditEvents(
    projectId: string,
    entityId?: string,
    entityType?: AuditEventRecord["entityType"],
    options?: AuditEventQueryOptions,
  ): AuditEventRecord[] {
    const where = ["project_id = ?"];
    const params: Array<string | number> = [projectId];
    if (entityId) {
      where.push("entity_id = ?");
      params.push(entityId);
    }
    if (entityType) {
      where.push("entity_type = ?");
      params.push(entityType);
    }
    const suffix = appendAuditQueryWindow(where, params, options);
    return this.db
      .all(`SELECT * FROM audit_events WHERE ${where.join(" AND ")} ${suffix}`, params)
      .map(mapAuditEventRow);
  }

  findIdempotentEventWithPayload<T>(
    idempotencyKey: string | null,
    expectedFingerprint: string,
    compatibleFingerprints?: readonly string[],
  ): (MutationResult<T> & { readonly payloadJson: string }) | undefined {
    if (!idempotencyKey) {
      return undefined;
    }
    const row = this.db.get("SELECT * FROM audit_events WHERE idempotency_key = ?", [
      idempotencyKey,
    ]);
    if (!row) {
      return undefined;
    }
    const event = mapAuditEventRow(row);
    const matchesPrimary = event.requestFingerprint === expectedFingerprint;
    const matchesCompat =
      !matchesPrimary &&
      event.requestFingerprint !== null &&
      Array.isArray(compatibleFingerprints) &&
      compatibleFingerprints.includes(event.requestFingerprint);
    if (!matchesPrimary && !matchesCompat) {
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

  findIdempotentEvent<T>(
    idempotencyKey: string | null,
    expectedFingerprint: string,
    compatibleFingerprints?: readonly string[],
  ): MutationResult<T> | undefined {
    const found = this.findIdempotentEventWithPayload<T>(
      idempotencyKey,
      expectedFingerprint,
      compatibleFingerprints,
    );
    if (!found) {
      return undefined;
    }
    return {
      record: found.record,
      eventId: found.eventId,
      replayed: true,
    };
  }

  requireProject(projectId: string): ProjectRecord {
    const row = this.db.get("SELECT * FROM projects WHERE project_id = ?", [projectId]);
    if (!row) {
      throw new EntityNotFoundError("project", projectId);
    }
    return mapProjectRow(row);
  }

  requireScope(projectId: string, scopeId: string): ScopeRecord {
    const row = this.db.get("SELECT * FROM scopes WHERE scope_id = ?", [scopeId]);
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

  requireTaskInScope(projectId: string, scopeId: string, taskId: string): TaskRecord {
    const row = this.db.get("SELECT * FROM tasks WHERE task_id = ?", [taskId]);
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

  requireHandoffInScope(projectId: string, scopeId: string, handoffId: string): HandoffRecord {
    const row = this.db.get("SELECT * FROM handoffs WHERE handoff_id = ?", [handoffId]);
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

  requireMemoryInProject(projectId: string, entryId: string): MemoryEntryRecord {
    const row = this.db.get("SELECT * FROM memory_entries WHERE entry_id = ?", [entryId]);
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

  appendEvent(args: {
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

    // Final defense-in-depth invariant (closing R1/R2): no column persisted into append-only
    // audit_events may ever contain a high-confidence plaintext secret.
    const auditSecrets = scanFieldsForSecrets({
      workspaceId: args.workspaceId,
      projectId: args.projectId,
      ...(args.scopeId ? { scopeId: args.scopeId } : {}),
      entityId: args.entityId,
      eventType: args.eventType,
      actorId: args.actor.actorId,
      sourceOrigin: args.actor.sourceOrigin,
      ...(args.idempotencyKey ? { idempotencyKey: args.idempotencyKey } : {}),
      ...(beforeJson ? { beforeJson } : {}),
      ...(afterJson ? { afterJson } : {}),
      payloadJson,
    });
    if (auditSecrets.length > 0) {
      throw new SecurityGateError(
        "SECRET_DETECTED",
        `Audit persistence blocked: high-confidence secret pattern detected in audit event (${auditSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never persisted.`,
        { findings: auditSecrets },
      );
    }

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

    this.db.run(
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
