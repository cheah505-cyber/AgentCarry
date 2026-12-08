/**
 * Core domain contracts (DEC-02, DEC-03, DEC-05).
 * Concrete node:sqlite DbAdapter and v0.1a schema land in AC-003.
 */

export interface ProjectIdentity {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly slug: string;
  readonly canonicalRootPath: string;
}

/**
 * Separates stable project identity from active worktree/branch execution scope
 * so parallel worktrees never overwrite each other's handoff or task claim.
 */
export interface WorkspaceScope {
  readonly scopeId: string;
  readonly projectId: string;
  readonly cloneRootPath: string;
  readonly worktreePath: string;
  readonly gitRef: string;
}

export type SqlParam = string | number | bigint | Uint8Array | null;

export interface RunResult {
  readonly changes: number;
  readonly lastInsertRowid: number | bigint;
}

/**
 * Thin DB adapter boundary isolating node:sqlite (default on Node 24 LTS)
 * so runtime backends (e.g. bun:sqlite) remain swappable without leaking driver types.
 */
export interface DbAdapter {
  exec(sql: string): void;
  get<T extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): T | undefined;
  all<T extends Record<string, unknown>>(sql: string, params?: readonly SqlParam[]): T[];
  run(sql: string, params?: readonly SqlParam[]): RunResult;
  /**
   * Synchronous-only transaction boundary; async/Promise/thenable callbacks are rejected.
   * The optional `tx` handle passed to `fn` is permanently revoked once the transaction exits.
   */
  transaction<T>(fn: (tx: DbAdapter) => T extends PromiseLike<unknown> ? never : T): T;
  close(): void;
}

export {
  NodeSqliteAdapter,
  openNodeSqliteAdapter,
  type OpenSqliteOptions,
} from "./db/node-sqlite-adapter.js";
export {
  CORE_MIGRATIONS,
  SCHEMA_VERSION,
  runMigrations,
  type Migration,
  type MigrationRunResult,
} from "./db/migrations.js";
export {
  AgentCarryStore,
  EntityNotFoundError,
  IdempotencyConflictError,
  RevisionConflictError,
  ScopeMismatchError,
  StoreError,
  TaskClaimConflictError,
  MAX_HANDOFF_BYTES,
  MAX_HANDOFF_TOKENS,
  estimateBilingualTokens,
  sha256Hex,
  type ActorContext,
  type ActorType,
  type AuditEventRecord,
  type ClaimTaskInput,
  type CreateTaskInput,
  type HandoffRecord,
  type HandoffState,
  type MutationResult,
  type ProjectRecord,
  type ProjectState,
  type RegisterProjectInput,
  type RegisterScopeInput,
  type SaveHandoffInput,
  type ScopeRecord,
  type TaskPriority,
  type TaskRecord,
  type TaskStatus,
  type UpdateTaskInput,
} from "./db/state-store.js";
export {
  PathEscapeError,
  UnsafeFileError,
  assertNoSymlinkSegments,
  assertPathWithinRoot,
  isPathInsideRoot,
  publishFileExclusiveUnderRoot,
  readSmallRegularFileNoFollow,
  readSmallRegularFileUnderRoot,
  resolveCanonicalPath,
} from "./scope/path-safety.js";
export {
  NotAGitRepositoryError,
  deriveScopeId,
  ensureLocalInstanceIdentity,
  readLocalInstanceIdentity,
  resolveGitContext,
  type LocalInstanceIdentity,
  type ResolvedGitContext,
} from "./scope/git-scope.js";
export {
  AGENTCARRY_DIR_NAME,
  DEFAULT_TOKEN_BUDGET,
  MANIFEST_SCHEMA_VERSION,
  MAX_MANIFEST_BYTES,
  MAX_TOKEN_BUDGET,
  MIN_TOKEN_BUDGET,
  ManifestError,
  NestedManifestAmbiguityError,
  PROJECT_MANIFEST_NAME,
  assertNoNestedManifestAmbiguity,
  createManifestExclusive,
  generateProjectId,
  getManifestRelativePath,
  parseProjectManifest,
  readExistingManifest,
  sanitizeSlug,
  serializeProjectManifest,
  validateProjectId,
  validateTokenBudget,
  type ProjectManifest,
} from "./scope/manifest.js";
export {
  ScopeNotInitializedError,
  initProject,
  resolveAgentCarryHome,
  resolveBoundScope,
  resolveProjectDbPath,
  type BoundScopeResolution,
  type InitProjectOptions,
  type InitProjectResult,
} from "./scope/init.js";
