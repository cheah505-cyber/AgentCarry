import { execFileSync } from "node:child_process";
import { normalizeTargetRelPath } from "../memory/path-glob.js";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import {
  PathEscapeError,
  isPathInsideRoot,
  publishFileExclusiveUnderRoot,
  readSmallRegularFileUnderRoot,
} from "./path-safety.js";

const GIT_ENV_STRIP_KEYS = [
  "GIT_DIR",
  "GIT_WORK_TREE",
  "GIT_COMMON_DIR",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_SUPER_PREFIX",
  "GIT_CEILING_DIRECTORIES",
  "GIT_DISCOVERY_ACROSS_FILESYSTEM",
  "GIT_REPLACE_REF_BASE",
] as const;

const CLONE_INSTANCE_FILE = "agentcarry-clone-id";
const WORKTREE_INSTANCE_FILE = "agentcarry-worktree-id";
const SAFE_INSTANCE_ID_RE = /^[a-zA-Z0-9_-]{8,80}$/;
const GIT_TIMEOUT_MS = 5000;

export class NotAGitRepositoryError extends Error {
  readonly code = "NOT_A_GIT_REPO";

  constructor(cwd: string) {
    super(`Directory is not inside a Git repository: "${cwd}"`);
    this.name = "NotAGitRepositoryError";
  }
}

export interface ResolvedGitContext {
  readonly canonicalCwd: string;
  readonly worktreePath: string;
  readonly gitDir: string;
  readonly commonGitDir: string;
  readonly cloneRootPath: string;
  readonly gitRef: string;
}

export interface LocalInstanceIdentity {
  readonly cloneInstanceId: string;
  readonly worktreeInstanceId: string;
}

export function buildSanitizedGitEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of GIT_ENV_STRIP_KEYS) {
    delete env[key];
  }
  // Strip all GIT_CONFIG / GIT_CONFIG_* overrides (including GIT_CONFIG_PARAMETERS and
  // GIT_CONFIG_COUNT/KEY_n/VALUE_n), all GIT_TRACE* (including GIT_TRACE2/EVENT/PERF/BARE),
  // and external-diff/namespace/graft/prompt vars so callers cannot hide modified files,
  // write trace files, or hang on interactive prompts.
  for (const key of Object.keys(env)) {
    if (
      key === "GIT_CONFIG" ||
      key.startsWith("GIT_CONFIG_") ||
      key.startsWith("GIT_TRACE") ||
      key === "GIT_EXTERNAL_DIFF" ||
      key === "GIT_SSH_COMMAND" ||
      key === "GIT_ASKPASS" ||
      key === "SSH_ASKPASS" ||
      key === "GIT_PAGER" ||
      key === "GIT_NAMESPACE" ||
      key === "GIT_GRAFT_FILE" ||
      key === "GIT_SHALLOW_FILE"
    ) {
      delete env[key];
    }
  }
  // Prevent read-only git probes from acquiring optional index locks (SG-01).
  env.GIT_OPTIONAL_LOCKS = "0";
  // Disable `git replace` object spoofing so baseline/HEAD diffs always inspect real Git objects.
  env.GIT_NO_REPLACE_OBJECTS = "1";
  // Disable interactive terminal prompts during headless git probes.
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

function stripSingleTrailingNewline(output: string): string {
  return output.replace(/\r?\n$/, "");
}

function runGit(cwd: string, args: readonly string[], deadlineMs?: number): string {
  let timeout = GIT_TIMEOUT_MS;
  if (deadlineMs !== undefined) {
    const remaining = Math.floor(deadlineMs - performance.now());
    if (remaining < 50) {
      throw new Error("GIT_PROBE_TIMEOUT: deadline exceeded before git invocation");
    }
    timeout = Math.min(GIT_TIMEOUT_MS, remaining);
  }
  const out = execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", ...args], {
    cwd,
    encoding: "utf8",
    env: buildSanitizedGitEnv(),
    timeout,
    stdio: ["ignore", "pipe", "pipe"],
  });
  return stripSingleTrailingNewline(out);
}

function tryRunGit(cwd: string, args: readonly string[], deadlineMs?: number): string | null {
  try {
    return runGit(cwd, args, deadlineMs);
  } catch {
    return null;
  }
}

/**
 * Detects an in-repo symlink that escapes outside its enclosing Git worktree
 * (e.g. `<repo>/escape-link -> /tmp/outside`), while still allowing external
 * symlink aliases that point into a repo (e.g. `/tmp/repo-alias -> /tmp/repo`).
 */
function assertNotInRepoEscapingSymlink(rawCwd: string, canonicalCwd: string, deadlineMs?: number): void {
  const lexicalCwd = resolve(rawCwd);
  if (lexicalCwd === canonicalCwd) {
    return;
  }

  let cursor = lexicalCwd;
  while (true) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      return;
    }
    if (existsSync(cursor) && lstatSync(cursor).isSymbolicLink()) {
      const parentCanonical = realpathSync.native(parent);
      const enclosingRoot = tryRunGit(parentCanonical, ["rev-parse", "--show-toplevel"], deadlineMs);
      if (enclosingRoot) {
        const canonicalEnclosingRoot = realpathSync.native(enclosingRoot);
        if (!isPathInsideRoot(canonicalCwd, canonicalEnclosingRoot)) {
          throw new PathEscapeError(
            `Symlink "${cursor}" escapes enclosing Git root "${canonicalEnclosingRoot}" to "${canonicalCwd}"`,
          );
        }
      }
    }
    cursor = parent;
  }
}

function readInstanceFile(dirPath: string, fileName: string): string | null {
  let raw: string;
  try {
    raw = readSmallRegularFileUnderRoot(dirPath, fileName, 256).trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return null;
    }
    throw error;
  }
  if (!SAFE_INSTANCE_ID_RE.test(raw)) {
    throw new Error(`Invalid local AgentCarry instance identifier in "${join(dirPath, fileName)}"`);
  }
  return raw;
}

function ensureInstanceFile(dirPath: string, fileName: string, prefix: string): string {
  const existing = readInstanceFile(dirPath, fileName);
  if (existing) {
    return existing;
  }

  const candidateId = `${prefix}_${randomUUID().replace(/-/g, "")}`;
  try {
    publishFileExclusiveUnderRoot({
      authorizedRootPath: dirPath,
      relativeTarget: fileName,
      content: `${candidateId}\n`,
      fileMode: 0o600,
    });
    return candidateId;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
      const winner = readInstanceFile(dirPath, fileName);
      if (winner) {
        return winner;
      }
    }
    throw error;
  }
}

/**
 * Strictly read-only lookup of local non-Git-cloned instance IDs.
 * Returns null if this clone or worktree has never been explicitly initialized.
 */
export function readLocalInstanceIdentity(git: ResolvedGitContext): LocalInstanceIdentity | null {
  const cloneInstanceId = readInstanceFile(git.commonGitDir, CLONE_INSTANCE_FILE);
  const worktreeInstanceId = readInstanceFile(git.gitDir, WORKTREE_INSTANCE_FILE);
  if (!cloneInstanceId || !worktreeInstanceId) {
    return null;
  }
  return { cloneInstanceId, worktreeInstanceId };
}

/**
 * Ensures non-Git-cloned instance markers exist inside `.git` admin directories.
 * Because `.git/` is never copied by `git clone` or recreated at a reused path,
 * a replacement repository at the same path cannot inherit an old clone's scope.
 */
export function ensureLocalInstanceIdentity(git: ResolvedGitContext): LocalInstanceIdentity {
  const cloneInstanceId = ensureInstanceFile(git.commonGitDir, CLONE_INSTANCE_FILE, "clone");
  const worktreeInstanceId = ensureInstanceFile(git.gitDir, WORKTREE_INSTANCE_FILE, "wt");
  return { cloneInstanceId, worktreeInstanceId };
}

/**
 * Resolves canonical Git clone, worktree, and branch/HEAD ref for `cwd`.
 */
export function resolveGitContext(
  cwd: string,
  options?: { readonly deadlineMs?: number },
): ResolvedGitContext {
  const deadlineMs = options?.deadlineMs;
  const lexicalCwd = resolve(cwd);
  if (!existsSync(lexicalCwd)) {
    throw new NotAGitRepositoryError(cwd);
  }
  const canonicalCwd = realpathSync.native(lexicalCwd);

  assertNotInRepoEscapingSymlink(lexicalCwd, canonicalCwd, deadlineMs);

  const rawTopLevel = tryRunGit(canonicalCwd, ["rev-parse", "--show-toplevel"], deadlineMs);
  if (!rawTopLevel) {
    throw new NotAGitRepositoryError(canonicalCwd);
  }

  const worktreePath = realpathSync.native(rawTopLevel);
  if (!isPathInsideRoot(canonicalCwd, worktreePath)) {
    throw new PathEscapeError(
      `Working directory "${canonicalCwd}" is outside resolved Git worktree "${worktreePath}"`,
    );
  }

  const rawGitDir = runGit(worktreePath, ["rev-parse", "--path-format=absolute", "--git-dir"], deadlineMs);
  const gitDir = realpathSync.native(rawGitDir);

  const rawCommonGitDir = runGit(
    worktreePath,
    ["rev-parse", "--path-format=absolute", "--git-common-dir"],
    deadlineMs,
  );
  const commonGitDir = realpathSync.native(rawCommonGitDir);
  const cloneRootPath =
    commonGitDir.endsWith("/.git") || commonGitDir.endsWith("\\.git")
      ? dirname(commonGitDir)
      : commonGitDir;

  const symbolicRef = tryRunGit(worktreePath, ["symbolic-ref", "--quiet", "HEAD"], deadlineMs);
  let gitRef: string;
  if (symbolicRef) {
    gitRef = symbolicRef;
  } else {
    const commitSha = tryRunGit(worktreePath, ["rev-parse", "--verify", "HEAD"], deadlineMs);
    if (!commitSha) {
      throw new Error(`Unable to determine Git branch or HEAD commit in "${worktreePath}"`);
    }
    gitRef = `detached:${commitSha}`;
  }

  return {
    canonicalCwd,
    worktreePath,
    gitDir,
    commonGitDir,
    cloneRootPath,
    gitRef,
  };
}

/**
 * Deterministically derives a scope ID bound to project, local clone/worktree
 * instance IDs, paths, and Git ref.
 */
export function deriveScopeId(args: {
  readonly projectId: string;
  readonly cloneInstanceId: string;
  readonly worktreeInstanceId: string;
  readonly cloneRootPath: string;
  readonly worktreePath: string;
  readonly gitRef: string;
}): string {
  const digest = createHash("sha256")
    .update(
      [
        args.projectId,
        args.cloneInstanceId,
        args.worktreeInstanceId,
        args.cloneRootPath,
        args.worktreePath,
        args.gitRef,
      ].join("\0"),
    )
    .digest("hex");
  return `scope_${digest.slice(0, 16)}`;
}

export interface PorcelainZEntry {
  readonly status: string;
  readonly path: string;
  readonly isOrig?: boolean;
}

/**
 * Shared NUL-delimited parser for `git status --porcelain=v1 -z`.
 * Preserves literal POSIX filenames without rewriting backslashes.
 */
export function parsePorcelainZ(raw: Buffer): PorcelainZEntry[] {
  if (raw.length === 0) {
    return [];
  }
  const tokens = raw.toString("utf8").split("\0");
  const results: PorcelainZEntry[] = [];

  for (let i = 0; i < tokens.length; i += 1) {
    const entry = tokens[i];
    if (!entry || entry.length < 4) {
      continue;
    }
    const status = entry.slice(0, 2);
    const primary = entry.slice(3);
    if (primary.length > 0) {
      results.push({ status, path: primary });
    }
    if (status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") {
      const orig = tokens[i + 1];
      i += 1;
      if (orig && orig.length > 0 && orig !== primary) {
        results.push({ status: `${status}:orig`, path: orig, isOrig: true });
      }
    }
  }
  return results;
}

export interface ChangedWorktreePathsResult {
  readonly paths: readonly string[];
  readonly truncatedCount: number;
  readonly skippedCount?: number;
  readonly degradedReason?: string;
}

/**
 * Pure selector projecting raw `git status --porcelain=v1 -z` bytes into normalized,
 * deduplicated, sorted target paths bounded by `maxPaths`.
 */
export function selectChangedWorktreePathsFromStatus(
  raw: Buffer,
  maxPaths = 64,
): ChangedWorktreePathsResult {
  if (raw.length === 0) {
    return { paths: [], truncatedCount: 0 };
  }
  const parsed = parsePorcelainZ(raw);
  const unique = new Set<string>();
  let skippedCount = 0;
  for (let i = 0; i < parsed.length; i += 1) {
    const item = parsed[i]!;
    try {
      const normalized = normalizeTargetRelPath(item.path, i);
      unique.add(normalized);
    } catch {
      skippedCount += 1;
    }
  }
  const sorted = [...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  if (sorted.length > maxPaths) {
    return {
      paths: sorted.slice(0, maxPaths),
      truncatedCount: sorted.length - maxPaths,
      ...(skippedCount > 0 ? { skippedCount } : {}),
    };
  }
  return {
    paths: sorted,
    truncatedCount: 0,
    ...(skippedCount > 0 ? { skippedCount } : {}),
  };
}

/**
 * Read-only collection of modified/untracked/renamed paths via
 * `git status --porcelain=v1 -z --untracked-files=all` (SG-01 compliant).
 * Validates each path individually (skipping overlong/unsupported paths instead of failing
 * the whole prime call) and gracefully degrades on timeout/git failure.
 */
export function collectChangedWorktreePaths(
  worktreePath: string,
  maxPaths = 64,
): ChangedWorktreePathsResult {
  try {
    const raw = execFileSync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "gc.auto=0",
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
      ],
      {
        cwd: worktreePath,
        env: buildSanitizedGitEnv(),
        timeout: GIT_TIMEOUT_MS,
        killSignal: "SIGKILL",
        maxBuffer: 32 * 1024 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    return selectChangedWorktreePathsFromStatus(raw, maxPaths);
  } catch (error) {
    const errObj = error as { code?: unknown; status?: unknown; killed?: unknown } | undefined;
    const code = typeof errObj?.code === "string" ? errObj.code : "";
    let safeReason = "unknown_error";
    if (code === "ETIMEDOUT" || errObj?.killed === true) {
      safeReason = "timeout";
    } else if (code === "ENOBUFS" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      safeReason = "buffer_exceeded";
    } else if (typeof errObj?.status === "number" && Number.isInteger(errObj.status)) {
      safeReason = `git_exit_${errObj.status}`;
    } else if (/^[A-Z0-9_]{1,40}$/i.test(code)) {
      safeReason = code;
    }
    return {
      paths: [],
      truncatedCount: 0,
      degradedReason: `git status --porcelain failed/timed out (${safeReason})`,
    };
  }
}
