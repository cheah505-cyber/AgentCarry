import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { runMigrations } from "../db/migrations.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import { AgentCarryStore, type ActorContext } from "../db/state-store.js";
import {
  buildSanitizedGitEnv,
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
  LocalOnlyExcludeError,
  arePathsIgnoredByGit,
  ensureLocalOnlyGitExcludeWithRollback,
  validateCommonGitExcludeFile,
  withCommonGitDirLocalOnlyLock,
  type EnsureLocalOnlyExcludeResult,
  type LocalOnlyIgnoreSource,
} from "./local-exclude.js";
import {
  PathEscapeError,
  assertNoSymlinkSegments,
  isPathInsideRoot,
  removeExistingFileUnderRoot,
  resolveCanonicalPath,
  type PublishedFileIdentity,
} from "./path-safety.js";

const activeInitCommonGitDirs = new Set<string>();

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
  readonly localOnlyIgnoreSource?: Exclude<LocalOnlyIgnoreSource, "none">;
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

function findNearestExistingDir(targetPath: string): string | null {
  let cur = resolve(targetPath);
  while (true) {
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        const resolved = resolveCanonicalPath(cur);
        if (lstatSync(resolved).isDirectory()) {
          return resolved;
        }
        return null;
      }
      if (st.isDirectory()) {
        return resolveCanonicalPath(cur);
      }
      return null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        const parent = dirname(cur);
        if (parent === cur) {
          return null;
        }
        cur = parent;
        continue;
      }
      return null;
    }
  }
}

function probeEnclosingGitWorktree(
  dirPath: string,
): { readonly worktreeRoot: string; readonly commonGitDir: string } | null {
  const probe = spawnSync(
    "git",
    [
      "-c",
      "core.fsmonitor=false",
      "-c",
      "gc.auto=0",
      "rev-parse",
      "--is-inside-work-tree",
      "--show-toplevel",
      "--git-common-dir",
    ],
    {
      cwd: dirPath,
      shell: false,
      timeout: 5000,
      maxBuffer: 1024 * 1024,
      env: { ...buildSanitizedGitEnv(), LC_ALL: "C", LANG: "C" },
      encoding: "utf8",
    },
  );
  if (probe.error || probe.status !== 0 || typeof probe.stdout !== "string") {
    return null;
  }
  const lines = probe.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  if (lines.length < 3 || lines[0] !== "true") {
    return null;
  }
  const worktreeRoot = resolveCanonicalPath(lines[1]!);
  const rawCommon = lines[2]!;
  const commonGitDir = resolveCanonicalPath(
    isAbsolute(rawCommon) ? rawCommon : resolve(dirPath, rawCommon),
  );
  return { worktreeRoot, commonGitDir };
}

function assertHomeDirIgnoredInWorktree(args: {
  readonly canonicalHome: string;
  readonly worktreeRoot: string;
  readonly commonGitDir?: string;
  readonly projectId?: string;
}): void {
  const canonicalWorktree = resolveCanonicalPath(args.worktreeRoot);
  if (!isPathInsideRoot(args.canonicalHome, canonicalWorktree)) {
    return;
  }
  if (args.commonGitDir !== undefined) {
    validateCommonGitExcludeFile(args.commonGitDir);
  }
  const relHome =
    process.platform === "win32"
      ? relative(canonicalWorktree, args.canonicalHome).replaceAll("\\", "/")
      : relative(canonicalWorktree, args.canonicalHome);
  if (relHome.length === 0) {
    throw new PathEscapeError(
      `LOCAL_ONLY_HOME_IN_WORKTREE: Refusing --local-only with AgentCarry home "${args.canonicalHome}" equal to Git worktree root "${canonicalWorktree}". Pass --home outside the repository.`,
    );
  }

  // Ensure zero files under relHome are already tracked in Git index.
  const trackedProbe = spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "ls-files", "-z", "--", relHome],
    {
      cwd: canonicalWorktree,
      shell: false,
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...buildSanitizedGitEnv(), LC_ALL: "C", LANG: "C" },
      encoding: "utf8",
    },
  );
  if (trackedProbe.error || trackedProbe.status !== 0 || typeof trackedProbe.stdout !== "string") {
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_GIT_PROBE_FAILED",
      `Failed to inspect Git index for AgentCarry home "${args.canonicalHome}" inside "${canonicalWorktree}".`,
    );
  }
  const trackedUnderHome = trackedProbe.stdout.split("\0").filter((entry) => entry.length > 0);
  if (trackedUnderHome.length > 0) {
    throw new PathEscapeError(
      `LOCAL_ONLY_HOME_IN_WORKTREE: Refusing --local-only because AgentCarry home "${args.canonicalHome}" contains tracked Git file(s) (${trackedUnderHome[0]}). Pass --home outside the repository.`,
    );
  }

  // Probe real projectId (when known) plus two unguessable/synthetic project IDs across
  // state.db, WAL/SHM/journal sidecars, and backups so narrow rules like `*.db` or a hardcoded
  // fake probe path cannot bypass protection (closes H2-04/H-04).
  const probeProjectIds = [
    ...(args.projectId ? [args.projectId] : []),
    "ac_proj_00000000000000000000000000000000",
    `ac_proj_${randomUUID().replaceAll("-", "")}`,
  ];
  const probePaths: string[] = [];
  for (const pid of probeProjectIds) {
    probePaths.push(
      `${relHome}/projects/${pid}/state.db`,
      `${relHome}/projects/${pid}/state.db-wal`,
      `${relHome}/projects/${pid}/state.db-shm`,
      `${relHome}/projects/${pid}/state.db-journal`,
      `${relHome}/backups/${pid}/probe.db`,
      `${relHome}/backups/${pid}/probe.db.manifest.json`,
    );
  }
  if (!arePathsIgnoredByGit(canonicalWorktree, probePaths, args.commonGitDir)) {
    throw new PathEscapeError(
      `LOCAL_ONLY_HOME_IN_WORKTREE: Refusing --local-only with AgentCarry home "${args.canonicalHome}" inside Git worktree "${canonicalWorktree}" because SQLite state, WAL/SHM sidecars, or backups would be visible to Git. Ignore the entire state home directory or pass --home outside the repository.`,
    );
  }
}

/**
 * Pre-validates that `AGENTCARRY_HOME` (its existing ancestors and `projects` subdir) is a
 * directory or creatable directory path (never an existing regular file/FIFO), and when
 * `localOnly` is enabled, refuses a home directory located inside ANY Git worktree (including
 * the main worktree for linked worktrees) unless the entire state directory (real state.db,
 * -wal/-shm/-journal sidecars, and backups) is ignored and untracked by Git (closes H-03, H-04, H-07).
 */
export function assertValidAgentCarryHomeForInit(args: {
  readonly overrideHomeDir?: string;
  readonly worktreePath?: string;
  readonly cloneRootPath?: string;
  readonly commonGitDir?: string;
  readonly projectId?: string;
  readonly localOnly?: boolean;
}): string {
  const rawHome = resolveAgentCarryHome(args.overrideHomeDir);
  let cur = rawHome;
  while (true) {
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        // Follow canonical target of existing home/ancestor symlink to verify it resolves to a directory.
        const resolvedTarget = resolveCanonicalPath(cur);
        const targetStat = lstatSync(resolvedTarget);
        if (!targetStat.isDirectory()) {
          throw new PathEscapeError(
            `AGENTCARRY_HOME ancestor "${cur}" resolves to a non-directory "${resolvedTarget}"`,
          );
        }
        break;
      }
      if (!st.isDirectory()) {
        throw new PathEscapeError(
          `AGENTCARRY_HOME path "${cur}" exists and is not a directory`,
        );
      }
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "ENOENT") {
        const parent = dirname(cur);
        if (parent === cur) {
          break;
        }
        cur = parent;
        continue;
      }
      throw error;
    }
  }

  const canonicalHome = resolveCanonicalPath(rawHome);
  // Also validate `<home>/projects` if it already exists so a non-directory/symlink fails before touching repo files.
  const projectsPath = join(canonicalHome, "projects");
  try {
    const projectsStat = lstatSync(projectsPath);
    if (projectsStat.isSymbolicLink() || !projectsStat.isDirectory()) {
      throw new PathEscapeError(
        `AGENTCARRY_HOME projects path "${projectsPath}" exists and is not a regular directory`,
      );
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw error;
    }
  }

  if (args.localOnly === true) {
    const checkedWorktrees = new Set<string>();
    const checkWorktree = (worktreeRoot: string, commonGitDir?: string): void => {
      const canonicalRoot = resolveCanonicalPath(worktreeRoot);
      if (checkedWorktrees.has(canonicalRoot)) {
        return;
      }
      checkedWorktrees.add(canonicalRoot);
      assertHomeDirIgnoredInWorktree({
        canonicalHome,
        worktreeRoot: canonicalRoot,
        ...(commonGitDir !== undefined ? { commonGitDir } : {}),
        ...(args.projectId !== undefined ? { projectId: args.projectId } : {}),
      });
    };

    if (args.worktreePath !== undefined) {
      checkWorktree(args.worktreePath, args.commonGitDir);
    }
    if (args.cloneRootPath !== undefined) {
      checkWorktree(args.cloneRootPath, args.commonGitDir);
    }
    const existingAncestor = findNearestExistingDir(canonicalHome);
    if (existingAncestor !== null) {
      const enclosing = probeEnclosingGitWorktree(existingAncestor);
      if (enclosing !== null) {
        checkWorktree(enclosing.worktreeRoot, enclosing.commonGitDir);
      }
    }
  }
  return canonicalHome;
}

function attachRollbackWarning(error: unknown, reasons: readonly string[]): unknown {
  if (reasons.length === 0) {
    return error;
  }
  const suffix = ` (rollback incomplete: ${reasons.join("; ")}; inspect repository manually)`;
  if (error instanceof Error) {
    try {
      error.message = `${error.message}${suffix}`;
      return error;
    } catch {
      // Fall through to new Error if message is non-writable.
    }
  }
  return new Error(`${String(error)}${suffix}`);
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

  const preExistingManifest = readExistingManifest(git.worktreePath);

  // Validate caller options and HOME path BEFORE touching .git/info/exclude or .agentcarry/ (closes M-4, H-03, H-04, H-07).
  assertValidAgentCarryHomeForInit({
    ...(options.homeDir !== undefined ? { overrideHomeDir: options.homeDir } : {}),
    worktreePath: git.worktreePath,
    cloneRootPath: git.cloneRootPath,
    commonGitDir: git.commonGitDir,
    ...(preExistingManifest ? { projectId: preExistingManifest.manifest.projectId } : {}),
    localOnly: options.localOnly === true,
  });

  const canonicalCommonGitDir = resolveCanonicalPath(git.commonGitDir);
  if (activeInitCommonGitDirs.has(canonicalCommonGitDir)) {
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_LOCK_BUSY",
      `Another AgentCarry init is already in progress in this process for "${canonicalCommonGitDir}".`,
    );
  }

  const runInitBody = (lockHandle: { readonly isStillOwned: () => boolean }): InitProjectResult => {
    if (activeInitCommonGitDirs.has(canonicalCommonGitDir)) {
      throw new LocalOnlyExcludeError(
        "LOCAL_ONLY_LOCK_BUSY",
        `Another AgentCarry init is already in progress in this process for "${canonicalCommonGitDir}".`,
      );
    }
    activeInitCommonGitDirs.add(canonicalCommonGitDir);
    try {
      let manifestPath: string;
      let manifest: ProjectManifest;
      let manifestCreated = false;
      let createdManifestSnapshot: PublishedFileIdentity | null = null;
      const agentCarryDirPath = join(git.worktreePath, ".agentcarry");
      const agentCarryDirExistedBefore = existsSync(agentCarryDirPath);

      const existing = readExistingManifest(git.worktreePath);
      if (!existing && options.tokenBudget !== undefined) {
        validateTokenBudget(options.tokenBudget);
      }

      let excludeResult: EnsureLocalOnlyExcludeResult | undefined;
      let excludeRollback: (() => boolean) | undefined;
      if (options.localOnly === true) {
        const excludeAttempt = ensureLocalOnlyGitExcludeWithRollback(git);
        excludeResult = excludeAttempt.result;
        excludeRollback = excludeAttempt.rollback;
      }

      const rollbackCreatedResources = (): string[] => {
        const incompleteReasons: string[] = [];
        if (!lockHandle.isStillOwned()) {
          if (manifestCreated || excludeRollback) {
            incompleteReasons.push(
              "lost lock ownership before rollback; preserved created repository files untouched",
            );
          }
          return incompleteReasons;
        }
        if (manifestCreated && createdManifestSnapshot !== null) {
          try {
            removeExistingFileUnderRoot({
              authorizedRootPath: git.worktreePath,
              relativeTarget: ".agentcarry/project.toml",
              expectedDev: createdManifestSnapshot.dev,
              expectedIno: createdManifestSnapshot.ino,
              expectedContentSha256: createdManifestSnapshot.contentSha256,
              maxCheckBytes: 64 * 1024,
            });
            if (!agentCarryDirExistedBefore) {
              try {
                rmdirSync(agentCarryDirPath);
              } catch {
                // Keep non-empty .agentcarry/ directory untouched.
              }
            }
          } catch {
            incompleteReasons.push(
              "could not confirm ownership of .agentcarry/project.toml; preserved file untouched",
            );
          }
        }
        if (excludeRollback && !excludeRollback()) {
          incompleteReasons.push("could not roll back .git/info/exclude");
        }
        return incompleteReasons;
      };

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
          createdManifestSnapshot = created.publishedIdentity;
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
            let winner: ReturnType<typeof readExistingManifest>;
            try {
              winner = readExistingManifest(git.worktreePath);
            } catch (readErr) {
              const reasons = excludeRollback && !excludeRollback() ? ["could not roll back .git/info/exclude"] : [];
              throw attachRollbackWarning(readErr, reasons);
            }
            if (!winner) {
              const reasons = excludeRollback && !excludeRollback() ? ["could not roll back .git/info/exclude"] : [];
              throw attachRollbackWarning(error, reasons);
            }
            manifestPath = winner.manifestPath;
            manifest = winner.manifest;
          } else {
            const reasons = excludeRollback && !excludeRollback() ? ["could not roll back .git/info/exclude"] : [];
            throw attachRollbackWarning(error, reasons);
          }
        }
      }

      try {
        // Re-check local-only HOME guard with the concrete projectId now that manifest is resolved.
        if (options.localOnly === true) {
          assertValidAgentCarryHomeForInit({
            ...(options.homeDir !== undefined ? { overrideHomeDir: options.homeDir } : {}),
            worktreePath: git.worktreePath,
            cloneRootPath: git.cloneRootPath,
            commonGitDir: git.commonGitDir,
            projectId: manifest.projectId,
            localOnly: true,
          });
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
                  localOnlyIgnoreSource: excludeResult.ignoreSource,
                }
              : {}),
          };
        } finally {
          db.close();
        }
      } catch (error) {
        const incompleteReasons = rollbackCreatedResources();
        throw attachRollbackWarning(error, incompleteReasons);
      }
    } finally {
      activeInitCommonGitDirs.delete(canonicalCommonGitDir);
    }
  };

  // Serialize ALL initProject runs (both normal and --local-only) under <commonGitDir>/.ac-local-only.lock
  // so no concurrent normal init can adopt an uncommitted manifest that is about to roll back (closes B2-02/B-02).
  return withCommonGitDirLocalOnlyLock(git.commonGitDir, runInitBody);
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
 * Pure filesystem + Git project/scope binding resolver that NEVER opens SQLite (`state.db`).
 * Verifies manifest integrity, non-nested manifest boundaries, local non-cloned instance binding,
 * and safe `projectId` DB path derivation without touching `-wal`/`-shm` sidecars or requiring
 * a writable state directory.
 */
export function resolveLocalProjectBinding(options: {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly deadlineMs?: number;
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
  const scopeId = deriveScopeId({
    projectId: manifest.projectId,
    cloneInstanceId: instance.cloneInstanceId,
    worktreeInstanceId: instance.worktreeInstanceId,
    cloneRootPath: git.cloneRootPath,
    worktreePath: git.worktreePath,
    gitRef: git.gitRef,
  });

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
  const localBinding = resolveLocalProjectBinding({
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    ...(options.deadlineMs !== undefined ? { deadlineMs: options.deadlineMs } : {}),
  });

  if (!existsSync(localBinding.dbPath)) {
    throw new ScopeNotInitializedError(
      `Local state DB not initialized for project ${localBinding.projectId}. Run "ac init" first.`,
    );
  }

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

  const db = openNodeSqliteAdapter(localBinding.dbPath, {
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
        localBinding.projectId,
        localBinding.scopeId,
        localBinding.cloneInstanceId,
        localBinding.worktreeInstanceId,
        localBinding.worktreePath,
        localBinding.gitRef,
      ],
    );
    if (!scopeRow) {
      throw new ScopeNotInitializedError(
        `Current clone/worktree/ref (${localBinding.worktreePath} @ ${localBinding.gitRef}) is not registered for project ${localBinding.projectId}. Run "ac init" to bind this scope.`,
      );
    }

    return localBinding;
  } finally {
    db.close();
  }
}
