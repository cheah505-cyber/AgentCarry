import { existsSync } from "node:fs";

import {
  REDACTED_SECRET_PLACEHOLDER,
  sanitizeHistoryControlChars,
  scanTextForSecrets,
} from "../../security/index.js";
import { StoreError } from "../db/errors.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import {
  AgentCarryStore,
  EntityNotFoundError,
  type AuditEventRecord,
  type HandoffRecord,
  type MemoryEntryRecord,
  type ScopeRecord,
  type TaskRecord,
} from "../db/state-store.js";
import { deriveScopeId, readLocalInstanceIdentity, resolveGitContext } from "../scope/git-scope.js";
import {
  ScopeNotInitializedError,
  resolveBoundScope,
  resolveProjectDbPath,
  type BoundScopeResolution,
} from "../scope/init.js";
import { assertNoNestedManifestAmbiguity, readExistingManifest } from "../scope/manifest.js";

export interface HistoryReadOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
}

function resolveHistoryBoundScope(options: HistoryReadOptions): BoundScopeResolution {
  return (
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    })
  );
}

function redactHistoryString(text: string): string {
  const sanitized = sanitizeHistoryControlChars(text);
  if (scanTextForSecrets(text).length > 0 || scanTextForSecrets(sanitized).length > 0) {
    return REDACTED_SECRET_PLACEHOLDER;
  }
  return sanitized;
}

function sanitizeHistoryValue(value: unknown, depth = 0): unknown {
  if (depth > 16) {
    return "[TRUNCATED]";
  }
  if (value === null || value === undefined) {
    return value;
  }
  if (typeof value === "string") {
    return redactHistoryString(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeHistoryValue(item, depth + 1));
  }
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      const baseKey = redactHistoryString(key);
      let safeKey = baseKey;
      if (Object.prototype.hasOwnProperty.call(output, safeKey)) {
        let suffix = 2;
        while (Object.prototype.hasOwnProperty.call(output, `${baseKey}#${suffix}`)) {
          suffix += 1;
        }
        safeKey = `${baseKey}#${suffix}`;
      }
      Object.defineProperty(output, safeKey, {
        value: sanitizeHistoryValue(nested, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
    }
    return output;
  }
  return null;
}

export function sanitizeHistoryRecord<T>(value: T): T {
  return sanitizeHistoryValue(value) as T;
}

function parseHistoryJson(raw: string | null): unknown {
  if (raw === null) {
    return null;
  }
  try {
    return sanitizeHistoryValue(JSON.parse(raw));
  } catch {
    return redactHistoryString(raw);
  }
}

export interface HistoryAuditEvent {
  readonly seq: number;
  readonly eventId: string;
  readonly scopeId: string | null;
  readonly entityType: AuditEventRecord["entityType"];
  readonly entityId: string;
  readonly entityRevision: number;
  readonly eventType: string;
  readonly actorType: AuditEventRecord["actorType"];
  readonly actorId: string;
  readonly sourceOrigin: string;
  readonly createdAt: string;
  readonly contentHash: string;
  readonly payload: unknown;
  readonly before: unknown | null;
  readonly after: unknown | null;
}

export function projectAuditEvent(event: AuditEventRecord): HistoryAuditEvent {
  return {
    seq: event.seq,
    eventId: redactHistoryString(event.eventId),
    scopeId: event.scopeId === null ? null : redactHistoryString(event.scopeId),
    entityType: event.entityType,
    entityId: redactHistoryString(event.entityId),
    entityRevision: event.entityRevision,
    eventType: redactHistoryString(event.eventType),
    actorType: event.actorType,
    actorId: redactHistoryString(event.actorId),
    sourceOrigin: redactHistoryString(event.sourceOrigin),
    createdAt: redactHistoryString(event.createdAt),
    contentHash: redactHistoryString(event.contentHash),
    payload: parseHistoryJson(event.payloadJson),
    before: parseHistoryJson(event.beforeJson),
    after: parseHistoryJson(event.afterJson),
  };
}

export interface ListScopedHandoffsOptions extends HistoryReadOptions {
  readonly includeAll?: boolean;
}

export function listScopedHandoffs(options: ListScopedHandoffsOptions = {}): {
  readonly scope: BoundScopeResolution;
  readonly includeAll: boolean;
  readonly handoffs: readonly HandoffRecord[];
} {
  const bound = resolveHistoryBoundScope(options);
  const includeAll = options.includeAll === true;
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const handoffs = store
      .listHandoffs(bound.projectId, bound.scopeId, includeAll)
      .map((handoff) => sanitizeHistoryRecord(handoff));
    return { scope: sanitizeHistoryRecord(bound), includeAll, handoffs };
  } finally {
    db.close();
  }
}

export function getScopedTaskLog(
  options: HistoryReadOptions & { readonly taskId: string },
): {
  readonly scope: BoundScopeResolution;
  readonly task: TaskRecord;
  readonly events: readonly HistoryAuditEvent[];
} {
  const bound = resolveHistoryBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const task = store.getTask(bound.projectId, bound.scopeId, options.taskId);
    if (!task) {
      throw new EntityNotFoundError("task", options.taskId);
    }
    const events = store
      .listScopeAuditEvents(bound.projectId, bound.scopeId, options.taskId, "task")
      .map(projectAuditEvent);
    return { scope: sanitizeHistoryRecord(bound), task: sanitizeHistoryRecord(task), events };
  } finally {
    db.close();
  }
}

export function getScopedMemoryHistory(
  options: HistoryReadOptions & { readonly entryId: string },
): {
  readonly scope: BoundScopeResolution;
  readonly entry: MemoryEntryRecord;
  readonly events: readonly HistoryAuditEvent[];
} {
  const bound = resolveHistoryBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const entry = store.getMemoryEntry(bound.projectId, options.entryId);
    if (!entry) {
      throw new EntityNotFoundError("memory", options.entryId);
    }
    const events = store
      .listAuditEvents(bound.projectId, options.entryId, "memory")
      .map(projectAuditEvent);
    return { scope: sanitizeHistoryRecord(bound), entry: sanitizeHistoryRecord(entry), events };
  } finally {
    db.close();
  }
}

export interface ListScopedAuditEventsOptions extends HistoryReadOptions {
  readonly allScopes?: boolean;
  readonly limit?: number;
  readonly sinceSeq?: number;
  readonly taskId?: string;
}

export function listScopedAuditEvents(options: ListScopedAuditEventsOptions = {}): {
  readonly scope: BoundScopeResolution;
  readonly allScopes: boolean;
  readonly events: readonly HistoryAuditEvent[];
  readonly hasMore: boolean;
  readonly nextSinceSeq: number | null;
} {
  const limit = options.limit;
  if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 9999)) {
    throw new StoreError(
      "INVALID_AUDIT_QUERY",
      `limit must be an integer between 1 and 9999, got ${String(limit)}`,
    );
  }
  if (
    options.sinceSeq !== undefined &&
    (!Number.isSafeInteger(options.sinceSeq) || options.sinceSeq < 0)
  ) {
    throw new StoreError(
      "INVALID_AUDIT_QUERY",
      `sinceSeq must be a non-negative safe integer, got ${String(options.sinceSeq)}`,
    );
  }
  const bound = resolveHistoryBoundScope(options);
  const allScopes = options.allScopes === true;
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    // Query limit + 1 (at most 10_000, matching StoreCore's upper bound) to detect hasMore cleanly.
    const queryLimit = limit !== undefined ? limit + 1 : undefined;
    const queryOptions = {
      ...(queryLimit !== undefined ? { limit: queryLimit } : {}),
      ...(options.sinceSeq !== undefined ? { sinceSeq: options.sinceSeq } : {}),
    };
    const entityId = options.taskId;
    const entityType = options.taskId !== undefined ? ("task" as const) : undefined;
    const raw = allScopes
      ? store.listAuditEvents(bound.projectId, entityId, entityType, queryOptions)
      : store.listScopeAuditEvents(bound.projectId, bound.scopeId, entityId, entityType, queryOptions);
    const hasMore = limit !== undefined && raw.length > limit;
    const sliced = hasMore ? raw.slice(0, limit) : raw;
    const events = sliced.map(projectAuditEvent);
    const nextSinceSeq = events.length > 0 ? events[events.length - 1]!.seq : null;
    return { scope: sanitizeHistoryRecord(bound), allScopes, events, hasMore, nextSinceSeq };
  } finally {
    db.close();
  }
}

export interface ListScopedScopesOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
}

export interface ScopedScopeListResult {
  readonly projectId: string;
  readonly slug: string;
  readonly worktreePath: string;
  readonly gitRef: string;
  readonly currentScopeId: string | null;
  readonly scopes: readonly ScopeRecord[];
}

export function listScopedScopes(
  options: ListScopedScopesOptions = {},
): ScopedScopeListResult {
  const cwd = options.cwd ?? process.cwd();
  const git = resolveGitContext(cwd);
  assertNoNestedManifestAmbiguity(git.canonicalCwd, git.worktreePath);
  const existing = readExistingManifest(git.worktreePath);
  if (!existing) {
    throw new ScopeNotInitializedError(
      `No .agentcarry/project.toml found in "${git.worktreePath}". Run "ac init" first.`,
    );
  }
  const projectId = existing.manifest.projectId;
  const dbPath = resolveProjectDbPath(projectId, options.homeDir);
  if (!existsSync(dbPath)) {
    throw new ScopeNotInitializedError(
      `Local state DB not initialized for project ${projectId}. Run "ac init" first.`,
    );
  }

  const db = openNodeSqliteAdapter(dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const project = store.getProject(projectId);
    if (!project) {
      throw new ScopeNotInitializedError(
        `Local state DB not initialized for project ${projectId}. Run "ac init" first.`,
      );
    }
    const scopes = store.listScopes(projectId).map((scope) => sanitizeHistoryRecord(scope));
    const instance = readLocalInstanceIdentity(git);
    let currentScopeId: string | null = null;
    if (instance) {
      const derived = deriveScopeId({
        projectId,
        cloneInstanceId: instance.cloneInstanceId,
        worktreeInstanceId: instance.worktreeInstanceId,
        cloneRootPath: git.cloneRootPath,
        worktreePath: git.worktreePath,
        gitRef: git.gitRef,
      });
      if (scopes.some((scope) => scope.scopeId === derived)) {
        currentScopeId = derived;
      }
    }
    return {
      projectId: redactHistoryString(projectId),
      slug: redactHistoryString(existing.manifest.slug),
      worktreePath: redactHistoryString(git.worktreePath),
      gitRef: redactHistoryString(git.gitRef),
      currentScopeId: currentScopeId === null ? null : redactHistoryString(currentScopeId),
      scopes,
    };
  } finally {
    db.close();
  }
}
