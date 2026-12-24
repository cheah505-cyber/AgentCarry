import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";

import { buildSanitizedGitEnv, type ResolvedGitContext } from "./git-scope.js";
import {
  UnsafeFileError,
  publishFileExclusiveUnderRoot,
  readSmallRegularBytesUnderRoot,
  removeExistingFileUnderRoot,
  replaceExistingFileUnderRoot,
} from "./path-safety.js";

export const LOCAL_ONLY_EXCLUDE_START_MARKER = "# agentcarry:local-only:start";
export const LOCAL_ONLY_EXCLUDE_END_MARKER = "# agentcarry:local-only:end";
export const LOCAL_ONLY_EXCLUDE_PATTERN = "/.agentcarry/";
export const MAX_GIT_EXCLUDE_BYTES = 512 * 1024;

const GIT_EXCLUDE_REL_PATH = "info/exclude";
const GIT_PROBE_TIMEOUT_MS = 5000;
const REQUIRED_IGNORED_TARGETS = [
  ".agentcarry/project.toml",
  ".agentcarry/PROJECT_INDEX.md",
] as const;

export type LocalOnlyExcludeErrorCode =
  | "LOCAL_ONLY_TRACKED_CONFLICT"
  | "LOCAL_ONLY_EXCLUDE_OVERRIDDEN"
  | "LOCAL_ONLY_EXCLUDE_UNSAFE"
  | "LOCAL_ONLY_GIT_PROBE_FAILED";

export class LocalOnlyExcludeError extends Error {
  readonly code: LocalOnlyExcludeErrorCode;

  constructor(code: LocalOnlyExcludeErrorCode, message: string) {
    super(message);
    this.name = "LocalOnlyExcludeError";
    this.code = code;
  }
}

export interface LocalOnlyGitState {
  readonly trackedPaths: readonly string[];
  readonly ignoredByGit: boolean;
}

export interface EnsureLocalOnlyExcludeResult {
  readonly excludePath: string;
  readonly updated: boolean;
  readonly alreadyIgnored: boolean;
}

function buildGitProbeOptions(worktreePath: string) {
  return {
    cwd: worktreePath,
    shell: false as const,
    timeout: GIT_PROBE_TIMEOUT_MS,
    env: { ...buildSanitizedGitEnv(), LC_ALL: "C", LANG: "C" },
    encoding: "utf8" as const,
  };
}

/**
 * Strictly read-only inspection of whether `.agentcarry/` has tracked/staged
 * files in the current worktree's Git index, and whether both
 * `.agentcarry/project.toml` and `.agentcarry/PROJECT_INDEX.md` are ignored by
 * Git's active ignore rules (`.gitignore`, `.git/info/exclude`, global excludes).
 */
export function inspectLocalOnlyGitState(worktreePath: string): LocalOnlyGitState {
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

export interface EnsureLocalOnlyExcludeInternalResult {
  readonly result: EnsureLocalOnlyExcludeResult;
  /** Verified rollback hook (no-op unless the file still matches the exact SHA-256 we wrote). */
  readonly rollback?: () => void;
}

/**
 * Internal variant returning a SHA-256-verified rollback callback so `initProject`
 * can undo a freshly written exclude update if manifest creation fails.
 */
export function ensureLocalOnlyGitExcludeWithRollback(
  git: ResolvedGitContext,
): EnsureLocalOnlyExcludeInternalResult {
  const excludePath = join(git.commonGitDir, "info", "exclude");
  const initialState = inspectLocalOnlyGitState(git.worktreePath);

  if (initialState.trackedPaths.length > 0) {
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_TRACKED_CONFLICT",
      `Cannot enable --local-only: tracked/staged path(s) already exist in Git index (${initialState.trackedPaths.join(", ")}). Untrack them explicitly (e.g. "git rm --cached ${initialState.trackedPaths[0]}") before using --local-only.`,
    );
  }

  if (initialState.ignoredByGit) {
    return {
      result: {
        excludePath,
        updated: false,
        alreadyIgnored: true,
      },
    };
  }

  let createdFresh = false;
  let previousText: string | null = null;
  let previousMode = 0o644;
  let writtenSha256: string | null = null;

  const tryReadExisting = () => {
    try {
      return readSmallRegularBytesUnderRoot(
        git.commonGitDir,
        GIT_EXCLUDE_REL_PATH,
        MAX_GIT_EXCLUDE_BYTES,
        { allowEmpty: true },
      );
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return null;
      }
      throw error;
    }
  };

  const recheckConcurrentConvergence = (): EnsureLocalOnlyExcludeInternalResult | null => {
    const latestState = inspectLocalOnlyGitState(git.worktreePath);
    if (latestState.trackedPaths.length > 0) {
      throw new LocalOnlyExcludeError(
        "LOCAL_ONLY_TRACKED_CONFLICT",
        `Cannot enable --local-only: tracked/staged path(s) already exist in Git index (${latestState.trackedPaths.join(", ")}). Untrack them explicitly (e.g. "git rm --cached ${latestState.trackedPaths[0]}") before using --local-only.`,
      );
    }
    if (latestState.ignoredByGit) {
      return {
        result: {
          excludePath,
          updated: false,
          alreadyIgnored: true,
        },
      };
    }
    return null;
  };

  let existing = tryReadExisting();
  if (existing === null) {
    const freshContent = renderManagedExcludeBlock("\n");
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
        const converged = recheckConcurrentConvergence();
        if (converged !== null) {
          return converged;
        }
        existing = tryReadExisting();
        if (existing === null) {
          throw error;
        }
      } else {
        throw error;
      }
    }
  }

  if (existing !== null) {
    const existingText = decodeStrictUtf8Exclude(existing.bytes, excludePath);
    const hasManagedMarker = existingText
      .split(/\r?\n/)
      .some((line) => line.trim() === LOCAL_ONLY_EXCLUDE_START_MARKER);
    if (hasManagedMarker) {
      const converged = recheckConcurrentConvergence();
      if (converged !== null) {
        return converged;
      }
      throw new LocalOnlyExcludeError(
        "LOCAL_ONLY_EXCLUDE_OVERRIDDEN",
        `Refusing to duplicate AgentCarry local-only block in "${excludePath}": marker is already present, yet .agentcarry/ is still not ignored (likely overridden by a negation rule in .gitignore or ${excludePath}).`,
      );
    }

    previousText = existingText;
    previousMode = existing.mode;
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
        expectedDev: existing.dev,
        expectedIno: existing.ino,
        expectedContentSha256: existing.contentSha256,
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

  // Verified rollback: only deletes or restores if the file still matches the exact SHA-256 we wrote (H-1).
  const rollback = (): void => {
    if (writtenSha256 === null) {
      return;
    }
    try {
      const current = tryReadExisting();
      if (current === null || current.contentSha256 !== writtenSha256) {
        return;
      }
      if (createdFresh) {
        removeExistingFileUnderRoot({
          authorizedRootPath: git.commonGitDir,
          relativeTarget: GIT_EXCLUDE_REL_PATH,
          expectedDev: current.dev,
          expectedIno: current.ino,
          expectedContentSha256: writtenSha256,
          maxCheckBytes: MAX_GIT_EXCLUDE_BYTES,
        });
      } else if (previousText !== null) {
        replaceExistingFileUnderRoot({
          authorizedRootPath: git.commonGitDir,
          relativeTarget: GIT_EXCLUDE_REL_PATH,
          content: previousText,
          expectedDev: current.dev,
          expectedIno: current.ino,
          expectedContentSha256: writtenSha256,
          maxCheckBytes: MAX_GIT_EXCLUDE_BYTES,
          fileMode: previousMode,
        });
      }
    } catch {
      // Preserve primary deterministic error.
    }
  };

  // Post-write verification: confirm Git actually ignores .agentcarry/ (catches .gitignore negation overrides).
  const postState = inspectLocalOnlyGitState(git.worktreePath);
  if (!postState.ignoredByGit) {
    rollback();
    throw new LocalOnlyExcludeError(
      "LOCAL_ONLY_EXCLUDE_OVERRIDDEN",
      `Failed to activate --local-only: "${excludePath}" rule "/.agentcarry/" is overridden by a higher-precedence Git ignore negation (for example, "!/.agentcarry/" in .gitignore).`,
    );
  }

  return {
    result: {
      excludePath,
      updated: true,
      alreadyIgnored: false,
    },
    rollback,
  };
}

/**
 * Safely ensures `/.agentcarry/` is ignored via `<commonGitDir>/info/exclude`
 * without clobbering existing user exclude entries or silently untracking
 * committed files. Works identically for main repos and linked `git worktree`s.
 */
export function ensureLocalOnlyGitExclude(git: ResolvedGitContext): EnsureLocalOnlyExcludeResult {
  return ensureLocalOnlyGitExcludeWithRollback(git).result;
}
