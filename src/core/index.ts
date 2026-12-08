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
  transaction<T>(fn: () => T): T;
  close(): void;
}
