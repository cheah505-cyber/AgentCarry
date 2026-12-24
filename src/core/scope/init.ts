import { existsSync, lstatSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import { runMigrations } from "../db/migrations.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import { AgentCarryStore, type ActorContext } from "../db/state-store.js";
import {
  deriveScopeId,
  ensureLocalInstanceIdentity,
  readLocalInstanceIdentity,
  resolveGitContext,
} from "./git-scope.js";
import {
  assertNoNestedManifestAmbiguity,
  createManifestExclusive,
  readExistingManifest,
  validateProjectId,
  validateTokenBudget,
  type ProjectManifest,
} from "./manifest.js";
import {
  ensureLocalOnlyGitExcludeWithRollback,
  type EnsureLocalOnlyExcludeResult,
} from "./local-exclude.js";
import {
  PathEscapeError,
  assertNoSymlinkSegments,
  resolveCanonicalPath,
} from "./path-safety.js";

export interface InitProjectOptions {
  readonly cwd?: string;
  /** Overrides ~/.agentcarry (or AGENTCARRY_HOME) for isolated tests/dev. */
  readonly homeDir?: string;
  readonly slug?: string;
  readonly tokenBudget?: number;
  /** When true, writes `/.agentcarry/` to `<commonGitDir>/info/exclude` so `git status --porcelain` stays empty. */
  readonly localOnly?: boolean;
  readonly actor?: ActorContext;
}

export interface InitProjectResult {
  readonly projectId: string;
  readonly slug: string;
  readonly tokenBudget: number;
  readonly scopeId: string;
  readonly cloneInstanceId: string;
  readonly worktreeInstanceId: string;
  readonly worktreePath: string;
  readonly cloneRootPath: string;
  readonly gitRef: string;
  readonly manifestPath: string;
  readonly dbPath: string;
  readonly manifestCreated: boolean;
  readonly projectCreated: boolean;
  readonly scopeCreated: boolean;
  readonly localOnly?: boolean;
  readonly gitExcludePath?: string;
  readonly gitExcludeUpdated?: boolean;
}

export class ScopeNotInitializedError extends Error {
  readonly code = "SCOPE_NOT_INITIALIZED";

  constructor(message: string) {
    super(message);
    this.name = "ScopeNotInitializedError";
  }
}

export function resolveAgentCarryHome(overrideHomeDir?: string): string {
  if (overrideHomeDir !== undefined) {
    if (overrideHomeDir.trim().length === 0) {
      throw new Error("homeDir must not be empty");
    }
    return resolve(overrideHomeDir);
  }
  const fromEnv = process.env.AGENTCARRY_HOME?.trim();
  if (fromEnv) {
    return resolve(fromEnv);
  }
  return join(homedir(), ".agentcarry");
}

/**
 * Computes `<AGENTCARRY_HOME>/projects/<project_id>/state.db` while pinning the
 * allowed home directory and forbidding symlink segments on `projects`, `<project_id>`,
 * or `state.db` (blocks home/projects symlink redirection outside home or across projects).
 */
export function resolveProjectDbPath(projectId: string, overrideHomeDir?: string): string {
  const safeId = validateProjectId(projectId);
  const rawHome = resolveAgentCarryHome(overrideHomeDir);
  const canonicalHome = resolveCanonicalPath(rawHome);
  const dbPath = assertNoSymlinkSegments(canonicalHome, join("projects", safeId, "state.db"));

  if (existsSync(dbPath) && !lstatSync(dbPath).isFile()) {
    throw new PathEscapeError(`State DB path is not a regular file: "${dbPath}"`);
  }

  return dbPath;
}

/**
 * Idempotently initializes `.agentcarry/project.toml` (atomic non-overwriting publish),
 * establishes non-Git-cloned local instance IDs under `.git/`, and registers the current
 * `(project_id, clone_instance_id, worktree_instance_id, worktree_path, git_ref)` scope
 * in a single outer SQLite transaction.
 */
export function initProject(options: InitProjectOptions = {}): InitProjectResult {
  const cwd = options.cwd ?? process.cwd();
  const git = resolveGitContext(cwd);
  assertNoNestedManifestAmbiguity(git.canonicalCwd, git.worktreePath);

  let manifestPath: string;
  let manifest: ProjectManifest;
  let manifestCreated = false;

  // Validate caller options before touching .git/info/exclude so invalid inputs leave zero side effects (M-4).
  resolveAgentCarryHome(options.homeDir);
  const existing = readExistingManifest(git.worktreePath);
  if (!existing && options.tokenBudget !== undefined) {
    validateTokenBudget(options.tokenBudget);
  }

  let excludeResult: EnsureLocalOnlyExcludeResult | undefined;
  let excludeRollback: (() => void) | undefined;
  if (options.localOnly === true) {
    const excludeAttempt = ensureLocalOnlyGitExcludeWithRollback(git);
    excludeResult = excludeAttempt.result;
    excludeRollback = excludeAttempt.rollback;
  }
  if (existing) {
    manifestPath = existing.manifestPath;
    manifest = existing.manifest;
  } else {
    try {
      const created = createManifestExclusive({
        worktreePath: git.worktreePath,
        ...(options.slug !== undefined ? { slug: options.slug } : {}),
        ...(options.tokenBudget !== undefined ? { tokenBudget: options.tokenBudget } : {}),
      });
      manifestPath = created.manifestPath;
      manifest = created.manifest;
      manifestCreated = true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
        let winner: ReturnType<typeof readExistingManifest>;
        try {
          winner = readExistingManifest(git.worktreePath);
        } catch (readErr) {
          excludeRollback?.();
          throw readErr;
        }
        if (!winner) {
          excludeRollback?.();
          throw error;
        }
        manifestPath = winner.manifestPath;
        manifest = winner.manifest;
      } else {
        excludeRollback?.();
        throw error;
      }
    }
  }

  const instance = ensureLocalInstanceIdentity(git);
  const dbPath = resolveProjectDbPath(manifest.projectId, options.homeDir);
  const scopeId = deriveScopeId({
    projectId: manifest.projectId,
    cloneInstanceId: instance.cloneInstanceId,
    worktreeInstanceId: instance.worktreeInstanceId,
    cloneRootPath: git.cloneRootPath,
    worktreePath: git.worktreePath,
    gitRef: git.gitRef,
  });

  // Unauthenticated CLI invocations are explicitly recorded as `cli_unverified`, never `human`.
  const actor: ActorContext = options.actor ?? {
    actorType: "cli_unverified",
    actorId: "cli:local",
    sourceOrigin: "cli:init",
  };

  const db = openNodeSqliteAdapter(dbPath);
  try {
    runMigrations(db);
    const store = new AgentCarryStore(db);

    const { projectCreated, scopeCreated, registeredScopeId } = db.transaction(() => {
      const projectRes = store.registerProject({
        projectId: manifest.projectId,
        slug: manifest.slug,
        canonicalRootPath: git.cloneRootPath,
        tokenBudget: manifest.tokenBudget,
        actor,
      });

      const scopeRes = store.registerScope({
        scopeId,
        projectId: manifest.projectId,
        cloneInstanceId: instance.cloneInstanceId,
        worktreeInstanceId: instance.worktreeInstanceId,
        cloneRootPath: git.cloneRootPath,
        worktreePath: git.worktreePath,
        gitRef: git.gitRef,
        actor,
      });

      return {
        projectCreated: !projectRes.replayed,
        scopeCreated: !scopeRes.replayed,
        registeredScopeId: scopeRes.record.scopeId,
      };
    });

    return {
      projectId: manifest.projectId,
      slug: manifest.slug,
      tokenBudget: manifest.tokenBudget,
      scopeId: registeredScopeId,
      cloneInstanceId: instance.cloneInstanceId,
      worktreeInstanceId: instance.worktreeInstanceId,
      worktreePath: git.worktreePath,
      cloneRootPath: git.cloneRootPath,
      gitRef: git.gitRef,
      manifestPath,
      dbPath,
      manifestCreated,
      projectCreated,
      scopeCreated,
      ...(excludeResult
        ? {
            localOnly: true,
            gitExcludePath: excludeResult.excludePath,
            gitExcludeUpdated: excludeResult.updated,
          }
        : {}),
    };
  } finally {
    db.close();
  }
}

export interface BoundScopeResolution {
  readonly projectId: string;
  readonly slug: string;
  readonly tokenBudget: number;
  readonly scopeId: string;
  readonly cloneInstanceId: string;
  readonly worktreeInstanceId: string;
  readonly worktreePath: string;
  readonly cloneRootPath: string;
  readonly gitRef: string;
  readonly dbPath: string;
}

/**
 * Read-only scope resolution for runtime commands:
 * - requires local non-Git-cloned instance IDs (blocks replaced repos at reused paths)
 * - opens SQLite in readOnly mode (never creates DB files or alters DELETE journal mode;
 *   note that on an existing WAL-mode DB, SQLite's own WAL reader protocol may create
 *   transient `-shm`/`-wal` sidecar files to safely observe concurrent writers)
 * - preserves real DB/schema/corruption errors instead of masking them as uninitialized
 */
export function resolveBoundScope(options: {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly deadlineMs?: number;
  readonly busyTimeoutMs?: number;
} = {}): BoundScopeResolution {
  const cwd = options.cwd ?? process.cwd();
  const git = resolveGitContext(
    cwd,
    options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : undefined,
  );
  assertNoNestedManifestAmbiguity(git.canonicalCwd, git.worktreePath);

  const existing = readExistingManifest(git.worktreePath);
  if (!existing) {
    throw new ScopeNotInitializedError(
      `No .agentcarry/project.toml found in "${git.worktreePath}". Run "ac init" first.`,
    );
  }

  const instance = readLocalInstanceIdentity(git);
  if (!instance) {
    throw new ScopeNotInitializedError(
      `Current clone/worktree (${git.worktreePath}) lacks local AgentCarry instance binding. Run "ac init" first.`,
    );
  }

  const { manifest } = existing;
  const dbPath = resolveProjectDbPath(manifest.projectId, options.homeDir);
  if (!existsSync(dbPath)) {
    throw new ScopeNotInitializedError(
      `Local state DB not initialized for project ${manifest.projectId}. Run "ac init" first.`,
    );
  }

  const scopeId = deriveScopeId({
    projectId: manifest.projectId,
    cloneInstanceId: instance.cloneInstanceId,
    worktreeInstanceId: instance.worktreeInstanceId,
    cloneRootPath: git.cloneRootPath,
    worktreePath: git.worktreePath,
    gitRef: git.gitRef,
  });

  // Compute DB lock wait budget AFTER git context resolution so slow git calls never allow
  // SQLite to overrun the caller's end-to-end deadline (closes A:H-04 / B:H-04).
  let effectiveBusyTimeoutMs = options.busyTimeoutMs;
  if (options.deadlineMs !== undefined) {
    const remaining = Math.floor(options.deadlineMs - performance.now());
    if (remaining < 50) {
      throw new Error("SCOPE_DEADLINE_EXCEEDED: deadline exhausted before scope DB lookup");
    }
    effectiveBusyTimeoutMs =
      effectiveBusyTimeoutMs !== undefined
        ? Math.min(effectiveBusyTimeoutMs, remaining)
        : remaining;
  }

  const db = openNodeSqliteAdapter(dbPath, {
    readOnly: true,
    ...(effectiveBusyTimeoutMs !== undefined ? { busyTimeoutMs: effectiveBusyTimeoutMs } : {}),
  });
  try {
    const scopeRow = db.get<{ scope_id: string }>(
      `SELECT scope_id
       FROM scopes
       WHERE project_id = ?
         AND scope_id = ?
         AND clone_instance_id = ?
         AND worktree_instance_id = ?
         AND worktree_path = ?
         AND git_ref = ?`,
      [
        manifest.projectId,
        scopeId,
        instance.cloneInstanceId,
        instance.worktreeInstanceId,
        git.worktreePath,
        git.gitRef,
      ],
    );
    if (!scopeRow) {
      throw new ScopeNotInitializedError(
        `Current clone/worktree/ref (${git.worktreePath} @ ${git.gitRef}) is not registered for project ${manifest.projectId}. Run "ac init" to bind this scope.`,
      );
    }

    return Object.freeze({
      projectId: manifest.projectId,
      slug: manifest.slug,
      tokenBudget: manifest.tokenBudget,
      scopeId,
      cloneInstanceId: instance.cloneInstanceId,
      worktreeInstanceId: instance.worktreeInstanceId,
      worktreePath: git.worktreePath,
      cloneRootPath: git.cloneRootPath,
      gitRef: git.gitRef,
      dbPath,
    });
  } finally {
    db.close();
  }
}
