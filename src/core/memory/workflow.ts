import { existsSync } from "node:fs";
import { join } from "node:path";

import type { TrustLevel } from "../../security/index.js";
import { runMigrations } from "../db/migrations.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import {
  AgentCarryStore,
  EntityNotFoundError,
  type ActorContext,
  type ListMemoryEntriesFilter,
  type SearchMemoryEntriesFilter,
  type MemoryCategory,
  type MemoryEntryRecord,
  type MemoryMutationResult,
  type MemoryTier,
  type MutationResult,
  type ReviseMemoryEntryResult,
} from "../db/state-store.js";
import {
  discoverStaticRoutePointers,
  estimatePrimeBaseOverheadTokens,
} from "../prime/compiler.js";
import {
  ExportManualEditConflictError,
  exportProjectIndex,
  getProjectIndexRelativePath,
  type ExportProjectIndexResult,
} from "../prime/export-index.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";

export interface ScopedMemoryBaseOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
}

function resolveMemoryBoundScope(options: ScopedMemoryBaseOptions): BoundScopeResolution {
  return (
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    })
  );
}

function computeReservedPrimeBaseTokens(
  store: AgentCarryStore,
  bound: BoundScopeResolution,
): number | undefined {
  const project = store.getProject(bound.projectId);
  const scope = store.getScope(bound.projectId, bound.scopeId);
  if (!project || !scope) {
    return undefined;
  }
  const staticRoutes = discoverStaticRoutePointers(bound.worktreePath);
  return estimatePrimeBaseOverheadTokens({ project, scope, staticRoutes });
}

/**
 * Read-only variant used by the M1 approval queue so a parked L1 ticket carries the same
 * prime-overhead reserve the direct workflow would compute (zero SQLite writes).
 */
export function estimateReservedPrimeBaseTokens(
  options: ScopedMemoryBaseOptions,
): number | undefined {
  const bound = resolveMemoryBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    return computeReservedPrimeBaseTokens(new AgentCarryStore(db), bound);
  } finally {
    db.close();
  }
}

export interface AddScopedMemoryOptions extends ScopedMemoryBaseOptions {
  readonly entryId?: string;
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
  readonly replaceEntryIds?: readonly string[];
  readonly maxL1Slots?: number;
  readonly maxL1Tokens?: number;
  readonly maxSingleL1Tokens?: number;
  readonly reservedPrimeBaseTokens?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface ListScopedMemoriesOptions extends ScopedMemoryBaseOptions {
  readonly filter?: ListMemoryEntriesFilter;
}

export interface SearchScopedMemoriesOptions extends ScopedMemoryBaseOptions, SearchMemoryEntriesFilter {}

export function searchScopedMemories(options: SearchScopedMemoriesOptions): {
  readonly projectId: string;
  readonly scopeId: string;
  readonly query: string;
  readonly limit: number;
  readonly count: number;
  readonly filter: ListMemoryEntriesFilter;
  readonly entries: readonly MemoryEntryRecord[];
} {
  const bound = resolveMemoryBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const filter = {
      ...(options.tier !== undefined ? { tier: options.tier } : {}),
      ...(options.state !== undefined ? { state: options.state } : {}),
      ...(options.category !== undefined ? { category: options.category } : {}),
    };
    const limit = options.limit ?? 20;
    const entries = new AgentCarryStore(db).searchMemoryEntries(bound.projectId, { query: options.query, limit, ...filter });
    return { projectId: bound.projectId, scopeId: bound.scopeId, query: options.query, limit, count: entries.length, filter, entries };
  } finally {
    db.close();
  }
}

export interface ShowScopedMemoryOptions extends ScopedMemoryBaseOptions {
  readonly entryId: string;
}

export interface PromoteScopedMemoryOptions extends ScopedMemoryBaseOptions {
  readonly entryId: string;
  readonly expectedRevision?: number;
  readonly expectedContentHash?: string;
  readonly originWhy?: string;
  readonly extraAnchors?: readonly string[];
  readonly triggerCond?: string;
  readonly replaceEntryIds?: readonly string[];
  readonly allowFromQuarantine?: boolean;
  readonly maxL1Slots?: number;
  readonly maxL1Tokens?: number;
  readonly maxSingleL1Tokens?: number;
  readonly reservedPrimeBaseTokens?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface QuarantineScopedMemoryOptions extends ScopedMemoryBaseOptions {
  readonly entryId: string;
  readonly expectedRevision?: number;
  readonly expectedContentHash?: string;
  readonly reason: string;
  /**
   * Re-exports `.agentcarry/PROJECT_INDEX.md` after quarantine so poisoned content
   * is immediately removed from the exported snapshot:
   * - undefined (default): re-export only if PROJECT_INDEX.md already exists.
   * - true: always re-export (creating PROJECT_INDEX.md if absent).
   * - false: skip re-export.
   */
  readonly reexportIndex?: boolean;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface QuarantineScopedMemoryResult extends MutationResult<MemoryEntryRecord> {
  readonly reexportStatus: "updated" | "unchanged" | "created" | "skipped_not_present" | "skipped_disabled" | "conflict";
  readonly reexportResult?: ExportProjectIndexResult;
  readonly reexportConflictMessage?: string;
}

export function addScopedMemory(options: AddScopedMemoryOptions): MemoryMutationResult {
  const bound = resolveMemoryBoundScope(options);

  const db = openNodeSqliteAdapter(bound.dbPath);
  try {
    runMigrations(db);
    const store = new AgentCarryStore(db);
    const reservedPrimeBaseTokens =
      options.reservedPrimeBaseTokens ??
      (options.tier === "L1_HOT" ? computeReservedPrimeBaseTokens(store, bound) : undefined);
    return store.createMemoryEntry({
      ...(options.entryId !== undefined ? { entryId: options.entryId } : {}),
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      worktreePath: bound.worktreePath,
      tier: options.tier,
      category: options.category,
      title: options.title,
      body: options.body,
      originWhy: options.originWhy,
      ...(options.extraAnchors !== undefined ? { extraAnchors: options.extraAnchors } : {}),
      ...(options.pathGlobs !== undefined ? { pathGlobs: options.pathGlobs } : {}),
      triggerCond: options.triggerCond,
      ...(options.requestedTrustLevel !== undefined
        ? { requestedTrustLevel: options.requestedTrustLevel }
        : {}),
      ...(options.proposeOnly !== undefined ? { proposeOnly: options.proposeOnly } : {}),
      ...(options.replaceEntryIds !== undefined ? { replaceEntryIds: options.replaceEntryIds } : {}),
      ...(options.maxL1Slots !== undefined ? { maxL1Slots: options.maxL1Slots } : {}),
      ...(options.maxL1Tokens !== undefined ? { maxL1Tokens: options.maxL1Tokens } : {}),
      ...(options.maxSingleL1Tokens !== undefined
        ? { maxSingleL1Tokens: options.maxSingleL1Tokens }
        : {}),
      ...(reservedPrimeBaseTokens !== undefined ? { reservedPrimeBaseTokens } : {}),
      actor: options.actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
  } finally {
    db.close();
  }
}

export function listScopedMemories(options: ListScopedMemoriesOptions = {}): {
  readonly projectId: string;
  readonly scopeId: string;
  readonly entries: readonly MemoryEntryRecord[];
} {
  const bound = resolveMemoryBoundScope(options);

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const hasTable = db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'",
    );
    const entries = hasTable ? store.listMemoryEntries(bound.projectId, options.filter) : [];
    return {
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      entries,
    };
  } finally {
    db.close();
  }
}

export function showScopedMemory(options: ShowScopedMemoryOptions): {
  readonly projectId: string;
  readonly scopeId: string;
  readonly worktreePath: string;
  readonly entry: MemoryEntryRecord;
  readonly boundScope: BoundScopeResolution;
} {
  const bound = resolveMemoryBoundScope(options);

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const hasTable = db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'",
    );
    const entry = hasTable ? store.getMemoryEntry(bound.projectId, options.entryId) : undefined;
    if (!entry) {
      throw new EntityNotFoundError("memory", options.entryId);
    }
    return {
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      worktreePath: bound.worktreePath,
      entry,
      boundScope: bound,
    };
  } finally {
    db.close();
  }
}

export function promoteScopedMemory(options: PromoteScopedMemoryOptions): MemoryMutationResult {
  const bound = resolveMemoryBoundScope(options);

  const db = openNodeSqliteAdapter(bound.dbPath);
  try {
    runMigrations(db);
    const store = new AgentCarryStore(db);
    const existing = store.getMemoryEntry(bound.projectId, options.entryId);
    if (!existing) {
      throw new EntityNotFoundError("memory", options.entryId);
    }
    const reservedPrimeBaseTokens =
      options.reservedPrimeBaseTokens ??
      (existing.pathGlobs.length === 0 ? computeReservedPrimeBaseTokens(store, bound) : undefined);
    return store.promoteMemoryEntry({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      worktreePath: bound.worktreePath,
      entryId: options.entryId,
      expectedRevision: options.expectedRevision ?? existing.revision,
      ...(options.expectedContentHash !== undefined
        ? { expectedContentHash: options.expectedContentHash }
        : {}),
      ...(options.originWhy !== undefined ? { originWhy: options.originWhy } : {}),
      ...(options.extraAnchors !== undefined ? { extraAnchors: options.extraAnchors } : {}),
      ...(options.triggerCond !== undefined ? { triggerCond: options.triggerCond } : {}),
      ...(options.replaceEntryIds !== undefined ? { replaceEntryIds: options.replaceEntryIds } : {}),
      ...(options.allowFromQuarantine !== undefined
        ? { allowFromQuarantine: options.allowFromQuarantine }
        : {}),
      ...(options.maxL1Slots !== undefined ? { maxL1Slots: options.maxL1Slots } : {}),
      ...(options.maxL1Tokens !== undefined ? { maxL1Tokens: options.maxL1Tokens } : {}),
      ...(options.maxSingleL1Tokens !== undefined
        ? { maxSingleL1Tokens: options.maxSingleL1Tokens }
        : {}),
      ...(reservedPrimeBaseTokens !== undefined ? { reservedPrimeBaseTokens } : {}),
      actor: options.actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
  } finally {
    db.close();
  }
}

export interface ConfirmScopedMemoryOptions extends ScopedMemoryBaseOptions {
  readonly entryId: string;
  readonly expectedRevision?: number;
  readonly expectedContentHash?: string;
  readonly note?: string;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export function confirmScopedMemory(
  options: ConfirmScopedMemoryOptions,
): MutationResult<MemoryEntryRecord> {
  const bound = resolveMemoryBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath);
  try {
    runMigrations(db);
    const store = new AgentCarryStore(db);
    const existing = store.getMemoryEntry(bound.projectId, options.entryId);
    if (!existing) {
      throw new EntityNotFoundError("memory", options.entryId);
    }
    return store.confirmMemoryEntry({
      projectId: bound.projectId,
      scopeId: existing.scopeId ?? bound.scopeId,
      entryId: options.entryId,
      expectedRevision: options.expectedRevision ?? existing.revision,
      ...(options.expectedContentHash !== undefined
        ? { expectedContentHash: options.expectedContentHash }
        : {}),
      ...(options.note !== undefined ? { note: options.note } : {}),
      worktreePath: bound.worktreePath,
      actor: options.actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
  } finally {
    db.close();
  }
}

export interface RetireScopedMemoryOptions extends ScopedMemoryBaseOptions {
  readonly entryId: string;
  readonly expectedRevision?: number;
  readonly expectedContentHash?: string;
  readonly reason: string;
  readonly reexportIndex?: boolean;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface RetireScopedMemoryResult extends MutationResult<MemoryEntryRecord> {
  readonly reexportStatus:
    | "updated"
    | "unchanged"
    | "created"
    | "skipped_not_present"
    | "skipped_disabled"
    | "conflict";
  readonly reexportResult?: ExportProjectIndexResult;
  readonly reexportConflictMessage?: string;
}

export function retireScopedMemory(
  options: RetireScopedMemoryOptions,
): RetireScopedMemoryResult {
  const bound = resolveMemoryBoundScope(options);
  let retireResult: MutationResult<MemoryEntryRecord>;
  const db = openNodeSqliteAdapter(bound.dbPath);
  try {
    runMigrations(db);
    const store = new AgentCarryStore(db);
    const existing = store.getMemoryEntry(bound.projectId, options.entryId);
    if (!existing) {
      throw new EntityNotFoundError("memory", options.entryId);
    }
    retireResult = store.retireMemoryEntry({
      projectId: bound.projectId,
      scopeId: existing.scopeId ?? bound.scopeId,
      entryId: options.entryId,
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : {}),
      ...(options.expectedContentHash !== undefined
        ? { expectedContentHash: options.expectedContentHash }
        : {}),
      reason: options.reason,
      worktreePath: bound.worktreePath,
      actor: options.actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
  } finally {
    db.close();
  }

  if (options.reexportIndex === false) {
    return { ...retireResult, reexportStatus: "skipped_disabled" };
  }
  const indexPath = join(bound.worktreePath, getProjectIndexRelativePath());
  if (options.reexportIndex !== true && !existsSync(indexPath)) {
    return { ...retireResult, reexportStatus: "skipped_not_present" };
  }
  try {
    const exported = exportProjectIndex({ boundScope: bound });
    return {
      ...retireResult,
      reexportStatus: exported.action,
      reexportResult: exported,
    };
  } catch (err) {
    if (err instanceof ExportManualEditConflictError) {
      return {
        ...retireResult,
        reexportStatus: "conflict",
        reexportConflictMessage: err.message,
      };
    }
    throw err;
  }
}

export interface ReviseScopedMemoryOptions extends ScopedMemoryBaseOptions {
  readonly entryId: string;
  readonly expectedRevision?: number;
  readonly expectedContentHash?: string;
  readonly title?: string;
  readonly body?: string;
  readonly originWhy?: string;
  readonly extraAnchors?: readonly string[];
  readonly triggerCond?: string;
  readonly category?: MemoryCategory;
  readonly pathGlobs?: readonly string[];
  readonly activateReplacement?: boolean;
  readonly maxL1Slots?: number;
  readonly maxL1Tokens?: number;
  readonly maxSingleL1Tokens?: number;
  readonly maxScopedL2Slots?: number;
  readonly maxSingleScopedL2Tokens?: number;
  readonly reservedPrimeBaseTokens?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export function reviseScopedMemory(
  options: ReviseScopedMemoryOptions,
): ReviseMemoryEntryResult {
  const bound = resolveMemoryBoundScope(options);
  const db = openNodeSqliteAdapter(bound.dbPath);
  try {
    runMigrations(db);
    const store = new AgentCarryStore(db);
    const existing = store.getMemoryEntry(bound.projectId, options.entryId);
    if (!existing) {
      throw new EntityNotFoundError("memory", options.entryId);
    }
    const reservedPrimeBaseTokens =
      options.reservedPrimeBaseTokens ??
      (existing.tier === "L1_HOT" && existing.pathGlobs.length === 0
        ? computeReservedPrimeBaseTokens(store, bound)
        : undefined);
    return store.reviseMemoryEntry({
      projectId: bound.projectId,
      scopeId: existing.scopeId ?? bound.scopeId,
      entryId: options.entryId,
      expectedRevision: options.expectedRevision ?? existing.revision,
      ...(options.expectedContentHash !== undefined
        ? { expectedContentHash: options.expectedContentHash }
        : {}),
      ...(options.title !== undefined ? { title: options.title } : {}),
      ...(options.body !== undefined ? { body: options.body } : {}),
      ...(options.originWhy !== undefined ? { originWhy: options.originWhy } : {}),
      ...(options.extraAnchors !== undefined ? { extraAnchors: options.extraAnchors } : {}),
      ...(options.triggerCond !== undefined ? { triggerCond: options.triggerCond } : {}),
      ...(options.category !== undefined ? { category: options.category } : {}),
      ...(options.pathGlobs !== undefined ? { pathGlobs: options.pathGlobs } : {}),
      activateReplacement: options.activateReplacement === true,
      ...(options.maxL1Slots !== undefined ? { maxL1Slots: options.maxL1Slots } : {}),
      ...(options.maxL1Tokens !== undefined ? { maxL1Tokens: options.maxL1Tokens } : {}),
      ...(options.maxSingleL1Tokens !== undefined
        ? { maxSingleL1Tokens: options.maxSingleL1Tokens }
        : {}),
      ...(options.maxScopedL2Slots !== undefined
        ? { maxScopedL2Slots: options.maxScopedL2Slots }
        : {}),
      ...(options.maxSingleScopedL2Tokens !== undefined
        ? { maxSingleScopedL2Tokens: options.maxSingleScopedL2Tokens }
        : {}),
      ...(reservedPrimeBaseTokens !== undefined ? { reservedPrimeBaseTokens } : {}),
      worktreePath: bound.worktreePath,
      actor: options.actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
  } finally {
    db.close();
  }
}

export function quarantineScopedMemory(
  options: QuarantineScopedMemoryOptions,
): QuarantineScopedMemoryResult {
  const bound = resolveMemoryBoundScope(options);

  let quarantineResult: MutationResult<MemoryEntryRecord>;
  const db = openNodeSqliteAdapter(bound.dbPath);
  try {
    runMigrations(db);
    const store = new AgentCarryStore(db);
    quarantineResult = store.quarantineMemoryEntry({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      entryId: options.entryId,
      ...(options.expectedRevision !== undefined
        ? { expectedRevision: options.expectedRevision }
        : {}),
      ...(options.expectedContentHash !== undefined
        ? { expectedContentHash: options.expectedContentHash }
        : {}),
      reason: options.reason,
      actor: options.actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
  } finally {
    db.close();
  }

  if (options.reexportIndex === false) {
    return {
      ...quarantineResult,
      reexportStatus: "skipped_disabled",
    };
  }

  const indexPath = join(bound.worktreePath, getProjectIndexRelativePath());
  if (options.reexportIndex !== true && !existsSync(indexPath)) {
    return {
      ...quarantineResult,
      reexportStatus: "skipped_not_present",
    };
  }

  try {
    const exported = exportProjectIndex({ boundScope: bound });
    return {
      ...quarantineResult,
      reexportStatus: exported.action,
      reexportResult: exported,
    };
  } catch (err) {
    if (err instanceof ExportManualEditConflictError) {
      return {
        ...quarantineResult,
        reexportStatus: "conflict",
        reexportConflictMessage: err.message,
      };
    }
    throw err;
  }
}
