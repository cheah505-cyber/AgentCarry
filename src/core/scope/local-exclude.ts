import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  readSync,
  rmdirSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, resolve } from "node:path";

import { buildSanitizedGitEnv, type ResolvedGitContext } from "./git-scope.js";
import {
  UnsafeFileError,
  publishFileExclusiveUnderRoot,
  readSmallRegularBytesUnderRoot,
  removeExistingFileUnderRoot,
  replaceExistingFileUnderRoot,
  resolveCanonicalPath,
  type RegularFileReadResult,
} from "./path-safety.js";

export const LOCAL_ONLY_EXCLUDE_START_MARKER = "# agentcarry:local-only:start";
export const LOCAL_ONLY_EXCLUDE_END_MARKER = "# agentcarry:local-only:end";
export const LOCAL_ONLY_EXCLUDE_PATTERN = "/.agentcarry/";
export const MAX_GIT_EXCLUDE_BYTES = 512 * 1024;

const GIT_EXCLUDE_REL_PATH = "info/exclude";
const LOCAL_ONLY_LOCK_FILE = ".ac-local-only.lock";
const GIT_PROBE_TIMEOUT_MS = 5000;
const GIT_PROBE_MAX_BUFFER_BYTES = 8 * 1024 * 1024;
const LOCAL_ONLY_LOCK_WAIT_MS = 5000;
const STALE_LOCK_MAX_BYTES = 4096;
const STALE_LOCK_CORRUPT_AGE_MS = 60_000;
const FRESH_EMPTY_LOCK_GRACE_MS = 2000;
const REQUIRED_IGNORED_TARGETS = [
  ".agentcarry/project.toml",
  ".agentcarry/PROJECT_INDEX.md",
  ".agentcarry/.ac-ignore-probe",
] as const;

export interface CommonGitDirLockHandle {
  /** Returns true only while the original lockfile `(dev, ino)` created by this holder is still present. */
  readonly isStillOwned: () => boolean;
}

const heldLocalOnlyLocks = new Map<string, CommonGitDirLockHandle>();
const sleepBuffer = new Int32Array(new SharedArrayBuffer(4));

export type LocalOnlyExcludeErrorCode =
  | "LOCAL_ONLY_TRACKED_CONFLICT"
  | "LOCAL_ONLY_EXCLUDE_OVERRIDDEN"
  | "LOCAL_ONLY_EXCLUDE_UNSAFE"
  | "LOCAL_ONLY_GIT_PROBE_FAILED"
  | "LOCAL_ONLY_LOCK_BUSY";

export class LocalOnlyExcludeError extends Error {
  readonly code: LocalOnlyExcludeErrorCode;

  constructor(code: LocalOnlyExcludeErrorCode, message: string) {
    super(message);
    this.name = "LocalOnlyExcludeError";
    this.code = code;
  }
}

export type LocalOnlyIgnoreSource = "managed_exclude" | "existing_ignore" | "none";

export interface LocalOnlyGitState {
  readonly trackedPaths: readonly string[];
  readonly ignoredByGit: boolean;
  readonly ignoreSource: LocalOnlyIgnoreSource;
}

export interface EnsureLocalOnlyExcludeResult {
  readonly excludePath: string;
  readonly updated: boolean;
  readonly alreadyIgnored: boolean;
  readonly ignoreSource: Exclude<LocalOnlyIgnoreSource, "none">;
}

function sleepSyncMs(ms: number): void {
  Atomics.wait(sleepBuffer, 0, 0, ms);
}

function buildGitProbeOptions(worktreePath: string) {
  return {
    cwd: worktreePath,
    shell: false as const,
    timeout: GIT_PROBE_TIMEOUT_MS,
    maxBuffer: GIT_PROBE_MAX_BUFFER_BYTES,
    env: { ...buildSanitizedGitEnv(), LC_ALL: "C", LANG: "C" },
    encoding: "utf8" as const,
  };
}

function assertNoTrackedPaths(trackedPaths: readonly string[]): void {
  if (trackedPaths.length > 0) {
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_TRACKED_CONFLICT",
      `Cannot enable --local-only: tracked/staged path(s) already exist in Git index (${trackedPaths.join(", ")}). Untrack them explicitly (e.g. "git rm --cached ${trackedPaths[0]}") before using --local-only.`,
    );
  }
}

function decodeStrictUtf8Exclude(bytes: Buffer, excludePath: string): string {
  if (bytes.includes(0)) {
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_EXCLUDE_UNSAFE",
      `Refusing to modify "${excludePath}": file contains NUL bytes and appears binary.`,
    );
  }
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_EXCLUDE_UNSAFE",
      `Refusing to modify "${excludePath}": file is not valid UTF-8.`,
    );
  }
}

function hasManagedExcludeMarker(text: string): boolean {
  return text.split(/\r?\n/).some((line) => line.trim() === LOCAL_ONLY_EXCLUDE_START_MARKER);
}

function tryReadValidatedExclude(
  commonGitDir: string,
  excludePath: string,
): { readonly file: RegularFileReadResult; readonly text: string } | null {
  let file: RegularFileReadResult;
  try {
    file = readSmallRegularBytesUnderRoot(
      commonGitDir,
      GIT_EXCLUDE_REL_PATH,
      MAX_GIT_EXCLUDE_BYTES,
      { allowEmpty: true },
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ENOENT") {
      return null;
    }
    if (error instanceof LocalOnlyExcludeError) {
      throw error;
    }
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_EXCLUDE_UNSAFE",
      `Refusing to use "${excludePath}": ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  const text = decodeStrictUtf8Exclude(file.bytes, excludePath);
  return { file, text };
}

export function validateCommonGitExcludeFile(
  commonGitDir: string,
): { readonly file: RegularFileReadResult; readonly text: string } | null {
  return tryReadValidatedExclude(commonGitDir, join(commonGitDir, "info", "exclude"));
}

function isPidAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === "EPERM";
  }
}

function tryReclaimStaleLock(lockPath: string): boolean {
  let st;
  try {
    st = lstatSync(lockPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return true;
    }
    throw error;
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_EXCLUDE_UNSAFE",
      `Refusing unsafe lockfile "${lockPath}": expected a regular file.`,
    );
  }
  const ageMs = Date.now() - st.mtimeMs;
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  const nonBlock = typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0;
  let fd = -1;
  let raw = "";
  try {
    fd = openSync(lockPath, fsConstants.O_RDONLY | noFollow | nonBlock);
    const fdStat = fstatSync(fd);
    if (!fdStat.isFile() || fdStat.dev !== st.dev || fdStat.ino !== st.ino) {
      return false;
    }
    if (fdStat.size > STALE_LOCK_MAX_BYTES) {
      throw new LocalOnlyExcludeError(
        "LOCAL_ONLY_EXCLUDE_UNSAFE",
        `Refusing oversized lockfile "${lockPath}" (${fdStat.size} bytes).`,
      );
    }
    const buf = Buffer.alloc(Math.max(1, fdStat.size));
    let total = 0;
    while (total < fdStat.size) {
      const n = readSync(fd, buf, total, fdStat.size - total, null);
      if (n <= 0) {
        break;
      }
      total += n;
    }
    raw = buf.subarray(0, total).toString("utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return true;
    }
    if (error instanceof LocalOnlyExcludeError) {
      throw error;
    }
    return false;
  } finally {
    if (fd !== -1) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }

  let isStale = false;
  if (raw.length === 0) {
    isStale = ageMs >= STALE_LOCK_CORRUPT_AGE_MS && ageMs >= FRESH_EMPTY_LOCK_GRACE_MS;
  } else {
    try {
      const parsed = JSON.parse(raw) as { pid?: unknown; createdAt?: unknown };
      const pid = typeof parsed.pid === "number" ? parsed.pid : NaN;
      if (Number.isSafeInteger(pid) && pid > 0) {
        // NEVER reclaim a lock while its holder PID is still alive (closes B3-02).
        isStale = !isPidAlive(pid);
      } else if (ageMs >= STALE_LOCK_CORRUPT_AGE_MS) {
        isStale = true;
      }
    } catch {
      if (ageMs >= STALE_LOCK_CORRUPT_AGE_MS) {
        isStale = true;
      }
    }
  }

  if (!isStale) {
    return false;
  }

  try {
    const latest = lstatSync(lockPath);
    if (
      latest.isFile() &&
      !latest.isSymbolicLink() &&
      latest.dev === st.dev &&
      latest.ino === st.ino
    ) {
      unlinkSync(lockPath);
      return true;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return true;
    }
  }
  return false;
}

/**
 * Serializes local-only exclude + manifest + rollback operations across all worktrees sharing
 * the same `<commonGitDir>` (closes B-02: prevents a failing worktree from rolling back a
 * managed exclude block or manifest that another concurrent worktree just adopted).
 * Reclaims stale locks from dead PIDs (closes M-07). Re-entrant within the same process
 * for the same canonical `commonGitDir`.
 */
export function withCommonGitDirLocalOnlyLock<T>(
  commonGitDir: string,
  fn: (lockHandle: CommonGitDirLockHandle) => T,
): T {
  const canonicalCommon = resolveCanonicalPath(commonGitDir);
  const existingHandle = heldLocalOnlyLocks.get(canonicalCommon);
  if (existingHandle !== undefined) {
    return fn(existingHandle);
  }

  const lockPath = join(canonicalCommon, LOCAL_ONLY_LOCK_FILE);
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  const deadline = performance.now() + LOCAL_ONLY_LOCK_WAIT_MS;
  let ownedLock: { readonly dev: number; readonly ino: number } | null = null;
  let attempt = 0;

  while (true) {
    let fd = -1;
    try {
      fd = openSync(
        lockPath,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
        0o600,
      );
      const st = fstatSync(fd);
      ownedLock = { dev: st.dev, ino: st.ino };
      const payload = Buffer.from(
        JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }) + "\n",
        "utf8",
      );
      writeSync(fd, payload, 0, payload.length);
      if (process.platform !== "win32") {
        fchmodSync(fd, 0o600);
      }
      fsyncSync(fd);
      break;
    } catch (error) {
      if (ownedLock) {
        try {
          const st = lstatSync(lockPath);
          if (st.isFile() && !st.isSymbolicLink() && st.dev === ownedLock.dev && st.ino === ownedLock.ino) {
            unlinkSync(lockPath);
          }
        } catch {
          // Best-effort cleanup.
        }
        ownedLock = null;
      }
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "EEXIST") {
        if (tryReclaimStaleLock(lockPath)) {
          continue;
        }
        if (performance.now() < deadline) {
          attempt += 1;
          sleepSyncMs(Math.min(50, 10 + attempt * 5));
          continue;
        }
        throw new LocalOnlyExcludeError(
          "LOCAL_ONLY_LOCK_BUSY",
          `Timed out waiting for local-only lock "${lockPath}". Another AgentCarry init may be in progress; retry or inspect the lockfile.`,
        );
      }
      throw new LocalOnlyExcludeError(
        "LOCAL_ONLY_EXCLUDE_UNSAFE",
        `Failed to acquire local-only lock "${lockPath}": ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      if (fd !== -1) {
        try {
          closeSync(fd);
        } catch {
          // Ignore close errors.
        }
      }
    }
  }

  const lockHandle: CommonGitDirLockHandle = {
    isStillOwned: () => {
      if (!ownedLock) {
        return false;
      }
      try {
        const st = lstatSync(lockPath);
        return (
          st.isFile() &&
          !st.isSymbolicLink() &&
          st.dev === ownedLock.dev &&
          st.ino === ownedLock.ino
        );
      } catch {
        return false;
      }
    },
  };

  heldLocalOnlyLocks.set(canonicalCommon, lockHandle);
  try {
    return fn(lockHandle);
  } finally {
    heldLocalOnlyLocks.delete(canonicalCommon);
    if (ownedLock) {
      try {
        const st = lstatSync(lockPath);
        if (
          st.isFile() &&
          !st.isSymbolicLink() &&
          st.dev === ownedLock.dev &&
          st.ino === ownedLock.ino
        ) {
          unlinkSync(lockPath);
        }
      } catch {
        // Best-effort lock release.
      }
    }
  }
}

function resolveGitCommonDirSafe(worktreePath: string): string | null {
  const probe = spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "rev-parse", "--git-common-dir"],
    buildGitProbeOptions(worktreePath),
  );
  if (probe.error || probe.status !== 0 || typeof probe.stdout !== "string") {
    return null;
  }
  // Strip ONLY trailing newline(s), preserving significant trailing spaces in valid Git metadata dir names (M4-01).
  const raw = probe.stdout.replace(/[\r\n]+$/, "");
  if (!raw) {
    return null;
  }
  return resolveCanonicalPath(isAbsolute(raw) ? raw : resolve(worktreePath, raw));
}

function toPlatformGitRelPath(p: string): string {
  const converted = process.platform === "win32" ? p.replaceAll("\\", "/") : p;
  return converted.replace(/^\/+/, "");
}

/**
 * Checks whether ALL given relative paths inside `worktreePath` are ignored by Git's active
 * ignore rules. Always pre-validates `<commonGitDir>/info/exclude` before invoking
 * `git check-ignore` so FIFO/symlink/corrupt exclude files fail immediately instead of hanging.
 */
export function arePathsIgnoredByGit(
  worktreePath: string,
  relativePaths: readonly string[],
  commonGitDir?: string,
): boolean {
  const resolvedCommon = commonGitDir ?? resolveGitCommonDirSafe(worktreePath);
  if (resolvedCommon === null) {
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_GIT_PROBE_FAILED",
      `Failed to resolve Git common directory for "${worktreePath}" before inspecting ignore rules.`,
    );
  }
  validateCommonGitExcludeFile(resolvedCommon);
  const normalized = relativePaths.map((p) => toPlatformGitRelPath(p));
  if (normalized.length === 0) {
    return true;
  }
  const checkIgnore = spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "check-ignore", "--no-index", "-z", "--stdin"],
    {
      ...buildGitProbeOptions(worktreePath),
      input: `${normalized.join("\0")}\0`,
    },
  );
  if (
    checkIgnore.error ||
    (checkIgnore.status !== 0 && checkIgnore.status !== 1) ||
    typeof checkIgnore.stdout !== "string"
  ) {
    const detail = checkIgnore.error
      ? checkIgnore.error.message
      : (typeof checkIgnore.stderr === "string" && checkIgnore.stderr.trim()) ||
        `exit status ${String(checkIgnore.status)}`;
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_GIT_PROBE_FAILED",
      `Failed to inspect Git ignore rules for "${normalized[0]}": ${detail}`,
    );
  }
  const ignoredSet = new Set(checkIgnore.stdout.split("\0").filter((entry) => entry.length > 0));
  return normalized.every((entry) => ignoredSet.has(entry));
}

/**
 * Checks whether a relative path inside `worktreePath` is ignored by Git's active ignore rules.
 */
export function isPathIgnoredByGit(
  worktreePath: string,
  relativePath: string,
  commonGitDir?: string,
): boolean {
  return arePathsIgnoredByGit(worktreePath, [relativePath], commonGitDir);
}

/**
 * Strictly read-only inspection of whether `.agentcarry/` has tracked/staged
 * files in the current worktree's Git index, and whether `.agentcarry/` targets
 * are ignored by Git's active ignore rules (`.gitignore`, `.git/info/exclude`, global excludes).
 * When `commonGitDir` is provided, pre-validates `<commonGitDir>/info/exclude` before invoking
 * `git check-ignore` so FIFOs/symlinks/corrupt files fail immediately instead of hanging Git.
 */
export function inspectLocalOnlyGitState(
  worktreePath: string,
  commonGitDir?: string,
): LocalOnlyGitState {
  const resolvedCommon = commonGitDir ?? resolveGitCommonDirSafe(worktreePath);
  if (resolvedCommon === null) {
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_GIT_PROBE_FAILED",
      `Failed to resolve Git common directory for "${worktreePath}" before inspecting ignore rules.`,
    );
  }
  const excludePath = join(resolvedCommon, "info", "exclude");
  const prechecked = tryReadValidatedExclude(resolvedCommon, excludePath);
  const excludeHasMarker = prechecked !== null && hasManagedExcludeMarker(prechecked.text);

  const common = buildGitProbeOptions(worktreePath);

  const ls = spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "ls-files", "-z", "--", ".agentcarry"],
    common,
  );
  if (ls.error || ls.status !== 0 || typeof ls.stdout !== "string") {
    const detail = ls.error
      ? ls.error.message
      : (typeof ls.stderr === "string" && ls.stderr.trim()) || `exit status ${String(ls.status)}`;
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_GIT_PROBE_FAILED",
      `Failed to inspect Git index for .agentcarry/: ${detail}`,
    );
  }
  const trackedPaths = ls.stdout
    .split("\0")
    .filter((entry) => entry.length > 0)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const checkIgnore = spawnSync(
    "git",
    ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "check-ignore", "--no-index", "-z", "--stdin"],
    {
      ...common,
      input: `${REQUIRED_IGNORED_TARGETS.join("\0")}\0`,
    },
  );
  // `git check-ignore` returns 0 when >=1 path is ignored, 1 when none are ignored, >=128 on fatal error.
  if (
    checkIgnore.error ||
    (checkIgnore.status !== 0 && checkIgnore.status !== 1) ||
    typeof checkIgnore.stdout !== "string"
  ) {
    const detail = checkIgnore.error
      ? checkIgnore.error.message
      : (typeof checkIgnore.stderr === "string" && checkIgnore.stderr.trim()) ||
        `exit status ${String(checkIgnore.status)}`;
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_GIT_PROBE_FAILED",
      `Failed to inspect Git ignore rules for .agentcarry/: ${detail}`,
    );
  }

  const ignoredSet = new Set(checkIgnore.stdout.split("\0").filter((entry) => entry.length > 0));
  const ignoredByGit = REQUIRED_IGNORED_TARGETS.every((rel) => ignoredSet.has(rel));

  return {
    trackedPaths,
    ignoredByGit,
    ignoreSource: !ignoredByGit
      ? "none"
      : excludeHasMarker
        ? "managed_exclude"
        : "existing_ignore",
  };
}

function renderManagedExcludeBlock(eol: "\n" | "\r\n"): string {
  return [
    LOCAL_ONLY_EXCLUDE_START_MARKER,
    LOCAL_ONLY_EXCLUDE_PATTERN,
    LOCAL_ONLY_EXCLUDE_END_MARKER,
  ].join(eol) + eol;
}

function detectEol(text: string): "\n" | "\r\n" {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

function appendManagedExcludeBlock(existingText: string): string {
  const eol = detectEol(existingText);
  const block = renderManagedExcludeBlock(eol);
  if (existingText.length === 0) {
    return block;
  }
  const separator = existingText.endsWith("\n") ? "" : eol;
  return `${existingText}${separator}${block}`;
}

function sha256Utf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export interface EnsureLocalOnlyExcludeInternalResult {
  readonly result: EnsureLocalOnlyExcludeResult;
  /** Verified rollback hook (no-op unless the file still matches the exact SHA-256 we wrote). Returns true if clean/rolled back. */
  readonly rollback?: () => boolean;
}

/**
 * Internal variant returning a SHA-256-verified rollback callback so `initProject`
 * can undo a freshly written exclude update if manifest/DB initialization fails.
 * Always runs under `<commonGitDir>/.ac-local-only.lock`.
 */
export function ensureLocalOnlyGitExcludeWithRollback(
  git: ResolvedGitContext,
): EnsureLocalOnlyExcludeInternalResult {
  return withCommonGitDirLocalOnlyLock(git.commonGitDir, (lockHandle) => {
    const excludePath = join(git.commonGitDir, "info", "exclude");
    const infoDirPath = join(git.commonGitDir, "info");

    // Pre-validate info/exclude BEFORE invoking git check-ignore (blocks FIFO hangs & symlink bypasses on already-ignored fast path; closes GLM L-2 & M-01).
    let existing = tryReadValidatedExclude(git.commonGitDir, excludePath);
    const initialState = inspectLocalOnlyGitState(git.worktreePath, git.commonGitDir);

    assertNoTrackedPaths(initialState.trackedPaths);

    if (initialState.ignoredByGit) {
      return {
        result: {
          excludePath,
          updated: false,
          alreadyIgnored: true,
          ignoreSource:
            initialState.ignoreSource === "managed_exclude"
              ? "managed_exclude"
              : "existing_ignore",
        },
      };
    }

    let createdFresh = false;
    const infoDirExistedBefore = existsSync(infoDirPath);
    let previousText: string | null = null;
    let previousMode = 0o644;
    let writtenSha256: string | null = null;

    const recheckConcurrentConvergence = (): EnsureLocalOnlyExcludeInternalResult | null => {
      const latestState = inspectLocalOnlyGitState(git.worktreePath, git.commonGitDir);
      assertNoTrackedPaths(latestState.trackedPaths);
      if (latestState.ignoredByGit) {
        return {
          result: {
            excludePath,
            updated: false,
            alreadyIgnored: true,
            ignoreSource:
              latestState.ignoreSource === "managed_exclude"
                ? "managed_exclude"
                : "existing_ignore",
          },
        };
      }
      return null;
    };

    if (existing === null) {
      const freshContent = renderManagedExcludeBlock("\n");
      const cleanupEmptyFreshInfoDir = (): void => {
        if (!infoDirExistedBefore) {
          try {
            rmdirSync(infoDirPath);
          } catch {
            // Keep non-empty directory untouched.
          }
        }
      };
      try {
        publishFileExclusiveUnderRoot({
          authorizedRootPath: git.commonGitDir,
          relativeTarget: GIT_EXCLUDE_REL_PATH,
          content: freshContent,
          fileMode: 0o644,
          dirMode: 0o755,
        });
        createdFresh = true;
        writtenSha256 = sha256Utf8(freshContent);
      } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code === "EEXIST") {
          try {
            const converged = recheckConcurrentConvergence();
            if (converged !== null) {
              return converged;
            }
            existing = tryReadValidatedExclude(git.commonGitDir, excludePath);
            if (existing === null) {
              cleanupEmptyFreshInfoDir();
              throw error;
            }
          } catch (recoveryErr) {
            cleanupEmptyFreshInfoDir();
            throw recoveryErr;
          }
        } else {
          cleanupEmptyFreshInfoDir();
          throw error;
        }
      }
    }

    if (existing !== null) {
      const existingText = existing.text;
      if (hasManagedExcludeMarker(existingText)) {
        const converged = recheckConcurrentConvergence();
        if (converged !== null) {
          return converged;
        }
        throw new LocalOnlyExcludeError(
          "LOCAL_ONLY_EXCLUDE_OVERRIDDEN",
          `Refusing to duplicate AgentCarry local-only block in "${excludePath}": marker is already present, yet .agentcarry/ is still not ignored (the pattern line may have been removed or overridden by a negation rule in .gitignore or ${excludePath}).`,
        );
      }

      previousText = existingText;
      previousMode = existing.file.mode;
      const nextContent = appendManagedExcludeBlock(existingText);
      if (Buffer.byteLength(nextContent, "utf8") > MAX_GIT_EXCLUDE_BYTES) {
        throw new LocalOnlyExcludeError(
          "LOCAL_ONLY_EXCLUDE_UNSAFE",
          `Refusing to modify "${excludePath}": appending AgentCarry local-only block would exceed ${MAX_GIT_EXCLUDE_BYTES} bytes.`,
        );
      }
      try {
        replaceExistingFileUnderRoot({
          authorizedRootPath: git.commonGitDir,
          relativeTarget: GIT_EXCLUDE_REL_PATH,
          content: nextContent,
          expectedDev: existing.file.dev,
          expectedIno: existing.file.ino,
          expectedContentSha256: existing.file.contentSha256,
          maxCheckBytes: MAX_GIT_EXCLUDE_BYTES,
          fileMode: previousMode,
        });
        writtenSha256 = sha256Utf8(nextContent);
      } catch (error) {
        if (error instanceof UnsafeFileError && error.code === "TARGET_MODIFIED_CONCURRENTLY") {
          const converged = recheckConcurrentConvergence();
          if (converged !== null) {
            return converged;
          }
        }
        throw error;
      }
    }

    // Verified rollback: requires live lock ownership AND exact SHA-256 match before touching info/exclude (closes H4-02/R4-M3).
    const rollback = (): boolean => {
      if (writtenSha256 === null) {
        return true;
      }
      if (!lockHandle.isStillOwned()) {
        return false;
      }
      try {
        const current = tryReadValidatedExclude(git.commonGitDir, excludePath);
        if (current === null || current.file.contentSha256 !== writtenSha256) {
          return true;
        }
        if (createdFresh) {
          removeExistingFileUnderRoot({
            authorizedRootPath: git.commonGitDir,
            relativeTarget: GIT_EXCLUDE_REL_PATH,
            expectedDev: current.file.dev,
            expectedIno: current.file.ino,
            expectedContentSha256: writtenSha256,
            maxCheckBytes: MAX_GIT_EXCLUDE_BYTES,
          });
          if (!infoDirExistedBefore) {
            try {
              rmdirSync(infoDirPath);
            } catch {
              // Keep non-empty directory untouched.
            }
          }
        } else if (previousText !== null) {
          replaceExistingFileUnderRoot({
            authorizedRootPath: git.commonGitDir,
            relativeTarget: GIT_EXCLUDE_REL_PATH,
            content: previousText,
            expectedDev: current.file.dev,
            expectedIno: current.file.ino,
            expectedContentSha256: writtenSha256,
            maxCheckBytes: MAX_GIT_EXCLUDE_BYTES,
            fileMode: previousMode,
          });
        }
        return true;
      } catch {
        return false;
      }
    };

    // Post-write verification: confirm Git ignores .agentcarry/ AND no concurrent staging occurred (closes H-02).
    let postState: LocalOnlyGitState;
    try {
      postState = inspectLocalOnlyGitState(git.worktreePath, git.commonGitDir);
    } catch (probeErr) {
      const rolledBack = rollback();
      if (!rolledBack) {
        throw new LocalOnlyExcludeError(
          "LOCAL_ONLY_GIT_PROBE_FAILED",
          `${probeErr instanceof Error ? probeErr.message : String(probeErr)} (rollback of "${excludePath}" could not be completed; inspect manually)`,
        );
      }
      throw probeErr;
    }

    if (postState.trackedPaths.length > 0) {
      const rolledBack = rollback();
      const suffix = rolledBack ? "" : ` (rollback of "${excludePath}" could not be completed; inspect manually)`;
      throw new LocalOnlyExcludeError(
        "LOCAL_ONLY_TRACKED_CONFLICT",
        `Cannot enable --local-only: tracked/staged path(s) exist in Git index (${postState.trackedPaths.join(", ")}). Untrack them explicitly (e.g. "git rm --cached ${postState.trackedPaths[0]}") before using --local-only.${suffix}`,
      );
    }

    if (!postState.ignoredByGit) {
      const rolledBack = rollback();
      const suffix = rolledBack ? "" : ` (rollback of "${excludePath}" could not be completed; inspect manually)`;
      throw new LocalOnlyExcludeError(
        "LOCAL_ONLY_EXCLUDE_OVERRIDDEN",
        `Failed to activate --local-only: "${excludePath}" rule "/.agentcarry/" is overridden by a higher-precedence Git ignore negation (for example, "!/.agentcarry/" in .gitignore).${suffix}`,
      );
    }

    return {
      result: {
        excludePath,
        updated: true,
        alreadyIgnored: false,
        ignoreSource: "managed_exclude",
      },
      rollback,
    };
  });
}
