import { isUtf8 } from "node:buffer";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdtempSync, readdirSync, readlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildSanitizedGitEnv } from "../scope/git-scope.js";
import { getManifestRelativePath, readExistingManifest } from "../scope/manifest.js";
import {
  OUTPUT_REDACTED_FALLBACK,
  projectSafeVerificationOutput,
  scanTextForSecrets,
} from "../../security/index.js";
import {
  PathEscapeError,
  UnsafeFileError,
  assertNoSymlinkSegments,
  hashRegularFileUnderRoot,
} from "../scope/path-safety.js";
import {
  LOCKFILE_BASENAMES,
  VerificationGateError,
  assertCanonicalSnapshotRelPath,
  findUnexpectedDirtyProtectedPaths,
  normalizePosixRelPath,
  validateAcceptanceCommand,
  validateVerifySeed,
  type VerificationEvidence,
} from "./policy.js";

const GIT_SNAPSHOT_TIMEOUT_MS = 10_000;
const SNAPSHOT_WORK_DEADLINE_MS = 20_000;
const GIT_SMALL_MAX_BUFFER = 64 * 1024;
const GIT_STATUS_MAX_BUFFER = 32 * 1024 * 1024;
const GIT_DIFF_BINARY_MAX_BUFFER = 64 * 1024 * 1024;
const GIT_LS_FILES_MAX_BUFFER = 128 * 1024 * 1024;
const MAX_FLAGGED_INDEX_SAMPLE = 16;
const DEFAULT_VERIFY_TIMEOUT_MS = 120_000;
const MAX_VERIFY_OUTPUT_BYTES = 4 * 1024 * 1024;
const MAX_OUTPUT_SNIPPET_BYTES = 1024;
const MAX_VERIFY_DISPLAY_LINES = 60;
const MAX_VERIFY_DISPLAY_BYTES = 4096;
const OUTPUT_TRUNCATION_MARKER = "\n...(truncated)\n";
const MIN_SECTION_BODY_BYTES = 16;
const MAX_CONFIG_HASH_BYTES = 32 * 1024 * 1024;
const MAX_SINGLE_FINGERPRINT_FILE_BYTES = 4 * 1024 * 1024;
const MAX_TOTAL_FINGERPRINT_BYTES = 32 * 1024 * 1024;
const MAX_SUBMODULE_RECURSION_DEPTH = 8;
const MAX_INPUT_CLOSURE_DIR_DEPTH = 16;
const MAX_INPUT_CLOSURE_FILES = 2048;
const MAX_INPUT_CLOSURE_SUBDIRECTORIES = 2048;
const RUNTIME_PROBE_TIMEOUT_MS = 3_000;
const SNAPSHOT_SCRATCH_BYTES = 64 * 1024;

const VALID_INDEX_MODES: ReadonlySet<string> = new Set(["100644", "100755", "120000", "160000"]);

/** Non-Node & multi-ecosystem lockfiles automatically hashed when present ([VERIFY-02]). */
const ECOSYSTEM_LOCKFILE_PATHS: readonly string[] = [
  "Cargo.lock",
  "Gemfile.lock",
  "Pipfile.lock",
  "bun.lock",
  "bun.lockb",
  "composer.lock",
  "deno.lock",
  "flake.lock",
  "go.sum",
  "pnpm-lock.yaml",
  "poetry.lock",
  "uv.lock",
  "yarn.lock",
];

const RUNTIME_PROBE_ARGS: Readonly<Record<string, readonly string[]>> = {
  node: ["-v"],
  go: ["version"],
  java: ["-version"],
};

export interface DirtyFileFingerprint {
  readonly path: string;
  readonly status: string;
  readonly kind: "file" | "symlink" | "dir" | "deleted";
  readonly digest: string;
}

export interface SubmoduleSnapshotEntry {
  readonly path: string;
  readonly gitlinkSha: string;
  readonly state: "initialized" | "uninitialized";
  readonly headSha: string | null;
  readonly contentTreeDigest: string;
}

export interface InputClosureEntry {
  readonly path: string;
  readonly kind: "file" | "dir" | "absent";
  readonly digest: string;
}

export interface WorktreeContentSnapshot {
  readonly gitHeadSha: string;
  readonly gitRef: string;
  readonly dirtyPaths: readonly string[];
  readonly dirtyEntries: readonly DirtyFileFingerprint[];
  readonly submoduleEntries: readonly SubmoduleSnapshotEntry[];
  readonly inputClosureEntries: readonly InputClosureEntry[];
  readonly ecosystemLockDigests: Readonly<Record<string, string>>;
  readonly runtimeDigests: Readonly<Record<string, string>>;
  readonly stagedDiffSha256: string;
  readonly worktreeDiffSha256: string;
  readonly manifestDigest: string;
  readonly packageJsonDigest: string;
  readonly nodeModulesLockDigest: string;
  readonly contentTreeDigest: string;
}

function sha256Buffer(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

interface SnapshotWorkBudget {
  remainingBytes: number;
  readonly scratch: Buffer;
  readonly deadlineMs: number;
}

function assertSnapshotDeadline(budget: SnapshotWorkBudget): void {
  if (performance.now() >= budget.deadlineMs) {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing worktree snapshot: snapshot computation exceeded time budget.",
      { snapshotFailureReason: "SNAPSHOT_DEADLINE_EXCEEDED" },
    );
  }
}

interface SubprocessTimeoutAllocation {
  readonly timeoutMs: number;
  readonly cappedBySharedBudget: boolean;
}

function allocateSnapshotSubprocessTimeout(
  budget: SnapshotWorkBudget,
  capMs: number,
): SubprocessTimeoutAllocation {
  const remaining = budget.deadlineMs - performance.now();
  if (remaining <= 0) {
    assertSnapshotDeadline(budget);
  }
  if (remaining <= capMs) {
    return {
      timeoutMs: Math.max(1, Math.ceil(remaining)),
      cappedBySharedBudget: true,
    };
  }
  return {
    timeoutMs: capMs,
    cappedBySharedBudget: false,
  };
}

function runGitBuffer(
  worktreePath: string,
  args: readonly string[],
  maxBuffer = GIT_SMALL_MAX_BUFFER,
  budget?: SnapshotWorkBudget,
): Buffer {
  const alloc: SubprocessTimeoutAllocation = budget
    ? allocateSnapshotSubprocessTimeout(budget, GIT_SNAPSHOT_TIMEOUT_MS)
    : { timeoutMs: GIT_SNAPSHOT_TIMEOUT_MS, cappedBySharedBudget: false };
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", ...args], {
      cwd: worktreePath,
      env: buildSanitizedGitEnv(),
      timeout: alloc.timeoutMs,
      killSignal: "SIGKILL",
      maxBuffer,
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch (error) {
    const errObj = error as { code?: unknown; killed?: unknown } | undefined;
    const code = typeof errObj?.code === "string" ? errObj.code : "";
    if (code === "ENOBUFS" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      throw error;
    }
    const isTimeout = code === "ETIMEDOUT" || errObj?.killed === true;
    if (isTimeout) {
      if (alloc.cappedBySharedBudget) {
        throw new VerificationGateError(
          "VERIFICATION_SNAPSHOT_REJECTED",
          "Refusing worktree snapshot: snapshot computation exceeded time budget.",
          { snapshotFailureReason: "SNAPSHOT_DEADLINE_EXCEEDED" },
        );
      }
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing worktree snapshot: Git snapshot command timed out.",
        { snapshotFailureReason: "GIT_SNAPSHOT_TIMEOUT" },
      );
    }
    throw error;
  }
}

function tryRunGitUtf8(
  worktreePath: string,
  args: readonly string[],
  budget?: SnapshotWorkBudget,
): string | null {
  try {
    return runGitBuffer(worktreePath, args, GIT_SMALL_MAX_BUFFER, budget)
      .toString("utf8")
      .replace(/\r?\n$/, "");
  } catch (error) {
    rethrowIfSnapshotBudgetOrProcessLimit(error, budget);
    const errObj = error as
      | { status?: number | null; code?: unknown; killed?: unknown; signal?: unknown }
      | undefined;
    if (!errObj?.killed && !errObj?.signal && errObj?.status === 1) {
      return null;
    }
    throw error;
  }
}

function readOptionalConfigDigest(
  worktreePath: string,
  relativePath: string,
  budget: SnapshotWorkBudget,
): string {
  assertSnapshotDeadline(budget);
  try {
    const hashed = hashRegularFileUnderRoot(
      worktreePath,
      relativePath,
      MAX_CONFIG_HASH_BYTES,
      { allowEmpty: true, scratch: budget.scratch, deadlineMs: budget.deadlineMs },
    );
    return hashed.contentSha256;
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return "ABSENT";
    }
    throw error;
  }
}

function decodeStrictUtf8SnapshotPath(
  pathBytes: Buffer,
  options: { readonly allowTrailingSlash?: boolean } = {},
): string {
  if (pathBytes.length === 0 || !isUtf8(pathBytes)) {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing worktree snapshot: non-UTF-8 or empty path reported by Git.",
      { snapshotFailureReason: "NON_UTF8_PATH" },
    );
  }
  return assertCanonicalSnapshotRelPath(pathBytes.toString("utf8"), options);
}

function isLowerHexAscii(buf: Buffer, start: number, end: number): boolean {
  for (let i = start; i < end; i += 1) {
    const b = buf[i]!;
    const isDigit = b >= 0x30 && b <= 0x39;
    const isHexLower = b >= 0x61 && b <= 0x66;
    if (!isDigit && !isHexLower) {
      return false;
    }
  }
  return true;
}

export interface ParsedGitIndexInspection {
  readonly flaggedPathCount: number;
  readonly flaggedPathsSample: readonly string[];
  readonly gitlinks: readonly { readonly path: string; readonly gitlinkSha: string }[];
}

/**
 * Parses `git ls-files -v --stage -z` directly over the raw NUL-delimited Buffer
 * without allocating O(N) path strings on clean entries. Fails closed on truncated
 * output, malformed headers, unknown tags, or unmerged gitlink conflicts.
 */
export function parseLsFilesVerboseStageZ(raw: Buffer): ParsedGitIndexInspection {
  if (raw.length === 0) {
    return { flaggedPathCount: 0, flaggedPathsSample: [], gitlinks: [] };
  }
  if (raw[raw.length - 1] !== 0x00) {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing snapshot: truncated NUL-delimited Git index listing.",
      { snapshotFailureReason: "TRUNCATED_INDEX_OUTPUT" },
    );
  }

  let flaggedPathCount = 0;
  const flaggedPathsSample: string[] = [];
  const gitlinksByPath = new Map<string, string>();

  let pos = 0;
  while (pos < raw.length) {
    const end = raw.indexOf(0x00, pos);
    if (end === -1 || end === pos) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing snapshot: malformed or empty record in Git index listing.",
        { snapshotFailureReason: "MALFORMED_INDEX_RECORD" },
      );
    }

    const tabIdx = raw.indexOf(0x09, pos);
    if (tabIdx <= pos || tabIdx >= end - 1) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing snapshot: missing tab delimiter or path in Git index listing.",
        { snapshotFailureReason: "MALFORMED_INDEX_RECORD" },
      );
    }

    // Format: <tag> <6-digit-mode> <40|64-hex-oid> <stage>\t<raw-path>\0
    const tagByte = raw[pos]!;
    const isValidTag =
      tagByte === 0x48 || // H
      tagByte === 0x4d || // M
      tagByte === 0x53 || // S
      tagByte === 0x68 || // h
      tagByte === 0x6d || // m
      tagByte === 0x73; // s
    if (!isValidTag || tabIdx < pos + 11 || raw[pos + 1] !== 0x20 || raw[pos + 8] !== 0x20) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing snapshot: unrecognized tag or header format in Git index listing.",
        { snapshotFailureReason: "MALFORMED_INDEX_RECORD" },
      );
    }

    const modeStr = raw.subarray(pos + 2, pos + 8).toString("ascii");
    if (!VALID_INDEX_MODES.has(modeStr)) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing snapshot: unrecognized file mode in Git index listing.",
        { snapshotFailureReason: "MALFORMED_INDEX_RECORD" },
      );
    }

    const sp3 = raw.indexOf(0x20, pos + 9);
    const oidLen = sp3 - (pos + 9);
    if (
      sp3 <= pos + 9 ||
      sp3 >= tabIdx ||
      (oidLen !== 40 && oidLen !== 64) ||
      !isLowerHexAscii(raw, pos + 9, sp3) ||
      tabIdx !== sp3 + 2
    ) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing snapshot: invalid object ID or stage column in Git index listing.",
        { snapshotFailureReason: "MALFORMED_INDEX_RECORD" },
      );
    }

    const stageByte = raw[sp3 + 1]!;
    if (stageByte < 0x30 || stageByte > 0x33) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing snapshot: invalid merge stage value in Git index listing.",
        { snapshotFailureReason: "MALFORMED_INDEX_RECORD" },
      );
    }

    const isHiddenFlag = tagByte === 0x53 || (tagByte >= 0x61 && tagByte <= 0x7a);
    if (isHiddenFlag) {
      flaggedPathCount += 1;
      if (flaggedPathsSample.length < MAX_FLAGGED_INDEX_SAMPLE) {
        const pathBytes = raw.subarray(tabIdx + 1, end);
        const safePath = isUtf8(pathBytes) ? pathBytes.toString("utf8") : "[non-utf8-path]";
        flaggedPathsSample.push(`${String.fromCharCode(tagByte)}:${safePath}`);
      }
    }

    if (modeStr === "160000") {
      if (stageByte !== 0x30) {
        throw new VerificationGateError(
          "VERIFICATION_SNAPSHOT_REJECTED",
          "Refusing snapshot: unmerged Git submodule/gitlink conflict detected in index. Resolve the conflict before retrying.",
          { snapshotFailureReason: "UNMERGED_GITLINK" },
        );
      }
      const relPath = decodeStrictUtf8SnapshotPath(raw.subarray(tabIdx + 1, end));
      const gitlinkSha = raw.subarray(pos + 9, sp3).toString("ascii");
      if (gitlinksByPath.has(relPath)) {
        throw new VerificationGateError(
          "VERIFICATION_SNAPSHOT_REJECTED",
          "Refusing snapshot: duplicate gitlink entry detected in Git index.",
          { snapshotFailureReason: "DUPLICATE_GITLINK" },
        );
      }
      gitlinksByPath.set(relPath, gitlinkSha);
    }

    pos = end + 1;
  }

  const gitlinks = [...gitlinksByPath.entries()]
    .map(([path, gitlinkSha]) => ({ path, gitlinkSha }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  return {
    flaggedPathCount,
    flaggedPathsSample,
    gitlinks,
  };
}

/**
 * Inspects the Git index in a single pass (`git ls-files -v --stage -z`), failing closed
 * on hidden index flags (`assume-unchanged` / `skip-worktree`) or unmerged gitlinks, and
 * returning sorted tracked gitlinks.
 */
function inspectGitIndexAndGitlinks(
  worktreePath: string,
  budget: SnapshotWorkBudget,
): Array<{ readonly path: string; readonly gitlinkSha: string }> {
  const raw = runGitBuffer(
    worktreePath,
    ["ls-files", "-v", "--stage", "-z"],
    GIT_LS_FILES_MAX_BUFFER,
    budget,
  );
  const parsed = parseLsFilesVerboseStageZ(raw);
  if (parsed.flaggedPathCount > 0) {
    throw new VerificationGateError(
      "GIT_INDEX_FLAGGED_PATHS",
      `Refusing snapshot: Git index has ${parsed.flaggedPathCount} assume-unchanged or skip-worktree flagged path(s). Clear hidden index flags before retrying.`,
      { flaggedPathCount: parsed.flaggedPathCount, flaggedPaths: parsed.flaggedPathsSample },
    );
  }
  return [...parsed.gitlinks];
}

function parsePorcelainZ(raw: Buffer): Array<{ readonly status: string; readonly path: string }> {
  if (raw.length === 0) {
    return [];
  }
  if (raw[raw.length - 1] !== 0x00) {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing snapshot: truncated NUL-delimited git status output.",
      { snapshotFailureReason: "TRUNCATED_STATUS_OUTPUT" },
    );
  }

  const results: Array<{ readonly status: string; readonly path: string }> = [];
  let pos = 0;
  while (pos < raw.length) {
    const end = raw.indexOf(0x00, pos);
    if (end === -1 || end - pos < 4 || raw[pos + 2] !== 0x20) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing snapshot: malformed record in git status porcelain output.",
        { snapshotFailureReason: "MALFORMED_STATUS_RECORD" },
      );
    }
    const status = raw.subarray(pos, pos + 2).toString("ascii");
    const primary = decodeStrictUtf8SnapshotPath(raw.subarray(pos + 3, end), {
      allowTrailingSlash: true,
    });
    results.push({ status, path: primary });
    pos = end + 1;

    if (status[0] === "R" || status[0] === "C" || status[1] === "R" || status[1] === "C") {
      const origEnd = raw.indexOf(0x00, pos);
      if (origEnd === -1 || origEnd === pos) {
        throw new VerificationGateError(
          "VERIFICATION_SNAPSHOT_REJECTED",
          "Refusing snapshot: missing rename/copy source path in git status porcelain output.",
          { snapshotFailureReason: "MALFORMED_STATUS_RECORD" },
        );
      }
      const orig = decodeStrictUtf8SnapshotPath(raw.subarray(pos, origEnd), {
        allowTrailingSlash: true,
      });
      pos = origEnd + 1;
      if (orig !== primary) {
        results.push({ status: `${status}:orig`, path: orig });
      }
    }
  }
  return results;
}

function fingerprintWorktreePath(
  worktreePath: string,
  relPath: string,
  status: string,
  budget: SnapshotWorkBudget,
): DirtyFileFingerprint {
  assertSnapshotDeadline(budget);
  const absPath = join(worktreePath, relPath);
  let stat;
  try {
    stat = lstatSync(absPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return { path: relPath, status, kind: "deleted", digest: "DELETED" };
    }
    throw error;
  }

  if (stat.isSymbolicLink()) {
    const rawTarget = readlinkSync(absPath, { encoding: "buffer" });
    return { path: relPath, status, kind: "symlink", digest: sha256Buffer(rawTarget) };
  }
  if (stat.isDirectory()) {
    return { path: relPath, status, kind: "dir", digest: "DIR" };
  }
  if (stat.isFile()) {
    const baseName = relPath.slice(relPath.lastIndexOf("/") + 1).toLowerCase();
    const singleFileCap = LOCKFILE_BASENAMES.has(baseName)
      ? MAX_CONFIG_HASH_BYTES
      : MAX_SINGLE_FINGERPRINT_FILE_BYTES;
    const maxForThisFile = Math.min(singleFileCap, budget.remainingBytes);
    if (maxForThisFile <= 0) {
      throw new UnsafeFileError(
        "FILE_TOO_LARGE",
        `Cumulative dirty file size exceeds ${MAX_TOTAL_FINGERPRINT_BYTES} bytes at "${relPath}"`,
      );
    }
    // Uses kernel-pinned O_NOFOLLOW | O_NONBLOCK streaming 64 KiB hashing to prevent FIFO hangs & OOM.
    const hashed = hashRegularFileUnderRoot(worktreePath, relPath, maxForThisFile, {
      allowEmpty: true,
      scratch: budget.scratch,
      deadlineMs: budget.deadlineMs,
    });
    budget.remainingBytes -= hashed.size;
    return { path: relPath, status, kind: "file", digest: hashed.contentSha256 };
  }
  // Fail closed on FIFOs, sockets, or device nodes sitting in dirty paths.
  throw new UnsafeFileError(
    "INVALID_FILE_TYPE",
    `Unsupported non-regular file in worktree snapshot: "${relPath}"`,
  );
}

function resolveSubmoduleGitRef(
  submodulePath: string,
  headSha: string,
  budget: SnapshotWorkBudget,
): string {
  const sym = tryRunGitUtf8(submodulePath, ["symbolic-ref", "--quiet", "HEAD"], budget);
  if (sym && sym.length > 0) {
    return sym;
  }
  return `detached:${headSha}`;
}

function readEcosystemLockDigests(
  worktreePath: string,
  budget: SnapshotWorkBudget,
): Record<string, string> {
  const digests: Record<string, string> = {};
  for (const relPath of ECOSYSTEM_LOCKFILE_PATHS) {
    assertSnapshotDeadline(budget);
    const absPath = join(worktreePath, relPath);
    if (!existsSync(absPath)) {
      continue;
    }
    const digest = readOptionalConfigDigest(worktreePath, relPath, budget);
    if (digest !== "ABSENT") {
      digests[relPath] = digest;
    }
  }
  return digests;
}

function fingerprintDirectoryClosure(
  worktreePath: string,
  relDir: string,
  budget: SnapshotWorkBudget,
): string {
  const entries: Array<
    | { readonly path: string; readonly kind: "file"; readonly digest: string }
    | { readonly path: string; readonly kind: "dir" }
  > = [];
  let fileCount = 0;
  let directoryCount = 0;

  function walk(currentRel: string, depth: number): void {
    assertSnapshotDeadline(budget);
    if (depth > MAX_INPUT_CLOSURE_DIR_DEPTH) {
      throw new UnsafeFileError(
        "INVALID_FILE_TYPE",
        `Input closure directory nesting exceeds ${MAX_INPUT_CLOSURE_DIR_DEPTH} at "${currentRel}"`,
      );
    }
    const currentAbs = assertNoSymlinkSegments(worktreePath, currentRel);
    const names = readdirSync(currentAbs).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const name of names) {
      assertSnapshotDeadline(budget);
      if (name === ".git") {
        continue;
      }
      const childRel = `${currentRel}/${name}`;
      const childAbs = join(worktreePath, childRel);
      const stat = lstatSync(childAbs);
      if (stat.isSymbolicLink()) {
        // Fail closed on symlinks inside declared gitignored input directories: hashing only
        // readlink text would miss silent mutations of external symlink targets.
        throw new UnsafeFileError(
          "SYMLINK_NOT_ALLOWED",
          `Refusing symlink inside verify_input_paths directory: "${childRel}"`,
        );
      } else if (stat.isDirectory()) {
        directoryCount += 1;
        if (directoryCount > MAX_INPUT_CLOSURE_SUBDIRECTORIES) {
          throw new VerificationGateError(
            "VERIFICATION_SNAPSHOT_REJECTED",
            `Refusing worktree snapshot: a verify_input_paths directory exceeds ${MAX_INPUT_CLOSURE_SUBDIRECTORIES} subdirectories.`,
            { snapshotFailureReason: "INPUT_SUBDIRECTORY_LIMIT_EXCEEDED" },
          );
        }
        entries.push({ path: childRel, kind: "dir" });
        walk(childRel, depth + 1);
      } else if (stat.isFile()) {
        fileCount += 1;
        if (fileCount > MAX_INPUT_CLOSURE_FILES) {
          throw new UnsafeFileError(
            "FILE_TOO_LARGE",
            `Input closure directory "${relDir}" exceeds ${MAX_INPUT_CLOSURE_FILES} files`,
          );
        }
        const maxForThisFile = Math.min(MAX_SINGLE_FINGERPRINT_FILE_BYTES, budget.remainingBytes);
        if (maxForThisFile <= 0) {
          throw new UnsafeFileError(
            "FILE_TOO_LARGE",
            `Cumulative snapshot size exceeds ${MAX_TOTAL_FINGERPRINT_BYTES} bytes at "${childRel}"`,
          );
        }
        const hashed = hashRegularFileUnderRoot(worktreePath, childRel, maxForThisFile, {
          allowEmpty: true,
          scratch: budget.scratch,
          deadlineMs: budget.deadlineMs,
        });
        budget.remainingBytes -= hashed.size;
        entries.push({ path: childRel, kind: "file", digest: hashed.contentSha256 });
      } else {
        throw new UnsafeFileError(
          "INVALID_FILE_TYPE",
          `Unsupported non-regular file in input closure: "${childRel}"`,
        );
      }
    }
  }

  walk(relDir, 0);
  // A legacy file-only digest cannot prove that a now-missing empty directory was absent.
  return sha256Text(JSON.stringify({ version: 2, entries }));
}

function fingerprintManifestInputClosure(
  worktreePath: string,
  inputPaths: readonly string[],
  budget: SnapshotWorkBudget,
): InputClosureEntry[] {
  const results: InputClosureEntry[] = [];
  for (const relPath of inputPaths) {
    assertSnapshotDeadline(budget);
    const absPath = assertNoSymlinkSegments(worktreePath, relPath);
    let stat;
    try {
      stat = lstatSync(absPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        results.push({ path: relPath, kind: "absent", digest: "ABSENT" });
        continue;
      }
      throw error;
    }
    if (stat.isDirectory()) {
      results.push({
        path: relPath,
        kind: "dir",
        digest: fingerprintDirectoryClosure(worktreePath, relPath, budget),
      });
    } else if (stat.isFile()) {
      const maxForThisFile = Math.min(MAX_SINGLE_FINGERPRINT_FILE_BYTES, budget.remainingBytes);
      if (maxForThisFile <= 0) {
        throw new UnsafeFileError(
          "FILE_TOO_LARGE",
          `Cumulative snapshot size exceeds ${MAX_TOTAL_FINGERPRINT_BYTES} bytes at "${relPath}"`,
        );
      }
      // Only SHA-256 digest is stored — raw file contents (e.g. .env) never leave the hash function.
      const hashed = hashRegularFileUnderRoot(worktreePath, relPath, maxForThisFile, {
        allowEmpty: true,
        scratch: budget.scratch,
        deadlineMs: budget.deadlineMs,
      });
      budget.remainingBytes -= hashed.size;
      results.push({ path: relPath, kind: "file", digest: hashed.contentSha256 });
    } else {
      throw new UnsafeFileError(
        "INVALID_FILE_TYPE",
        `Unsupported non-regular file in verify_input_paths: "${relPath}"`,
      );
    }
  }
  return results;
}

function probeRuntimeVersions(
  probes: readonly string[],
  budget: SnapshotWorkBudget,
): Record<string, string> {
  const digests: Record<string, string> = {};
  for (const bin of probes) {
    const alloc = allocateSnapshotSubprocessTimeout(budget, RUNTIME_PROBE_TIMEOUT_MS);
    const args = RUNTIME_PROBE_ARGS[bin] ?? ["--version"];
    let res: ReturnType<typeof spawnSync>;
    try {
      res = spawnSync(bin, args, {
        cwd: tmpdir(),
        shell: false,
        encoding: "utf8",
        timeout: alloc.timeoutMs,
        killSignal: "SIGKILL",
        maxBuffer: 64 * 1024,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      if (error instanceof VerificationGateError) {
        throw error;
      }
      assertSnapshotDeadline(budget);
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        `Refusing worktree snapshot: runtime probe "${bin}" failed to execute.`,
        { snapshotFailureReason: "RUNTIME_PROBE_FAILED" },
      );
    }
    if (res.error) {
      const errCode = (res.error as NodeJS.ErrnoException).code;
      if (errCode === "ENOENT") {
        digests[bin] = "ABSENT";
        continue;
      }
      if (errCode === "ETIMEDOUT") {
        if (alloc.cappedBySharedBudget) {
          throw new VerificationGateError(
            "VERIFICATION_SNAPSHOT_REJECTED",
            "Refusing worktree snapshot: snapshot computation exceeded time budget.",
            { snapshotFailureReason: "SNAPSHOT_DEADLINE_EXCEEDED" },
          );
        }
        throw new VerificationGateError(
          "VERIFICATION_SNAPSHOT_REJECTED",
          `Refusing worktree snapshot: runtime probe "${bin}" timed out.`,
          { snapshotFailureReason: "RUNTIME_PROBE_TIMEOUT" },
        );
      }
      assertSnapshotDeadline(budget);
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        `Refusing worktree snapshot: runtime probe "${bin}" failed to execute.`,
        { snapshotFailureReason: "RUNTIME_PROBE_FAILED" },
      );
    }
    if (res.signal) {
      assertSnapshotDeadline(budget);
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        `Refusing worktree snapshot: runtime probe "${bin}" was terminated by signal.`,
        { snapshotFailureReason: "RUNTIME_PROBE_SIGNALLED" },
      );
    }
    if (res.status !== 0) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        `Refusing worktree snapshot: runtime probe "${bin}" exited with non-zero status.`,
        { snapshotFailureReason: "RUNTIME_PROBE_FAILED" },
      );
    }
    const combined = `${res.stdout ?? ""}\n${res.stderr ?? ""}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .find((line) => line.length > 0);
    digests[bin] = combined ? combined.slice(0, 128) : "UNKNOWN";
  }
  return digests;
}

function computeWorktreeContentSnapshotInternal(
  worktreePath: string,
  gitRef: string,
  depth: number,
  budget: SnapshotWorkBudget,
): WorktreeContentSnapshot {
  assertSnapshotDeadline(budget);
  if (depth > MAX_SUBMODULE_RECURSION_DEPTH) {
    throw new UnsafeFileError(
      "INVALID_FILE_TYPE",
      `Git submodule nesting depth exceeds ${MAX_SUBMODULE_RECURSION_DEPTH} at "${worktreePath}"`,
    );
  }

  const gitlinks = inspectGitIndexAndGitlinks(worktreePath, budget);

  const gitHeadSha = readLiveGitHeadShaInternal(worktreePath, budget);
  const porcelainRaw = runGitBuffer(
    worktreePath,
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    GIT_STATUS_MAX_BUFFER,
    budget,
  );
  const parsed = parsePorcelainZ(porcelainRaw);

  const dirtyEntries = parsed
    .map((item) => fingerprintWorktreePath(worktreePath, item.path, item.status, budget))
    .sort((a, b) => {
      const pathCmp = a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
      if (pathCmp !== 0) {
        return pathCmp;
      }
      return a.status < b.status ? -1 : a.status > b.status ? 1 : 0;
    });

  const dirtyPaths = [...new Set(dirtyEntries.map((entry) => entry.path))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  const submoduleEntries: SubmoduleSnapshotEntry[] = [];
  for (const link of gitlinks) {
    assertSnapshotDeadline(budget);
    const subAbsPath = assertNoSymlinkSegments(worktreePath, link.path);
    const subGitMarker = join(subAbsPath, ".git");
    if (!existsSync(subAbsPath) || !existsSync(subGitMarker)) {
      submoduleEntries.push({
        path: link.path,
        gitlinkSha: link.gitlinkSha,
        state: "uninitialized",
        headSha: null,
        contentTreeDigest: "UNINITIALIZED",
      });
      continue;
    }
    const subHead = readLiveGitHeadShaInternal(subAbsPath, budget);
    const subRef = resolveSubmoduleGitRef(subAbsPath, subHead, budget);
    const subSnap = computeWorktreeContentSnapshotInternal(subAbsPath, subRef, depth + 1, budget);
    submoduleEntries.push({
      path: link.path,
      gitlinkSha: link.gitlinkSha,
      state: "initialized",
      headSha: subSnap.gitHeadSha,
      contentTreeDigest: subSnap.contentTreeDigest,
    });
  }

  assertSnapshotDeadline(budget);
  const stagedDiffSha256 = sha256Buffer(
    runGitBuffer(
      worktreePath,
      ["diff", "--no-ext-diff", "--no-color", "--binary", "--staged"],
      GIT_DIFF_BINARY_MAX_BUFFER,
      budget,
    ),
  );
  assertSnapshotDeadline(budget);
  const worktreeDiffSha256 = sha256Buffer(
    runGitBuffer(
      worktreePath,
      ["diff", "--no-ext-diff", "--no-color", "--binary"],
      GIT_DIFF_BINARY_MAX_BUFFER,
      budget,
    ),
  );
  const manifestDigest = readOptionalConfigDigest(
    worktreePath,
    getManifestRelativePath(),
    budget,
  );
  const packageJsonDigest = readOptionalConfigDigest(worktreePath, "package.json", budget);
  const nodeModulesLockDigest = readOptionalConfigDigest(
    worktreePath,
    "node_modules/.package-lock.json",
    budget,
  );
  const ecosystemLockDigests = readEcosystemLockDigests(worktreePath, budget);

  let inputClosureEntries: InputClosureEntry[] = [];
  let runtimeDigests: Record<string, string> = {};
  if (depth === 0) {
    let manifest = null;
    try {
      manifest = readExistingManifest(worktreePath)?.manifest ?? null;
    } catch {
      // Leave manifest closure empty if manifest is malformed; caller validation handles manifest errors.
    }
    if (manifest?.verifyInputPaths && manifest.verifyInputPaths.length > 0) {
      inputClosureEntries = fingerprintManifestInputClosure(
        worktreePath,
        manifest.verifyInputPaths,
        budget,
      );
    }
    if (manifest?.verifyRuntimeProbes && manifest.verifyRuntimeProbes.length > 0) {
      runtimeDigests = probeRuntimeVersions(manifest.verifyRuntimeProbes, budget);
    }
  }

  const contentTreeDigest = sha256Text(
    JSON.stringify({
      gitHeadSha,
      gitRef,
      stagedDiffSha256,
      worktreeDiffSha256,
      manifestDigest,
      packageJsonDigest,
      nodeModulesLockDigest,
      dirtyEntries,
      // Omit optional closure fields when empty so legacy repositories keep byte-identical digests.
      ...(submoduleEntries.length > 0 ? { submoduleEntries } : {}),
      ...(Object.keys(ecosystemLockDigests).length > 0 ? { ecosystemLockDigests } : {}),
      ...(inputClosureEntries.length > 0 ? { inputClosureEntries } : {}),
      ...(Object.keys(runtimeDigests).length > 0 ? { runtimeDigests } : {}),
    }),
  );

  return {
    gitHeadSha,
    gitRef,
    dirtyPaths,
    dirtyEntries,
    submoduleEntries,
    inputClosureEntries,
    ecosystemLockDigests,
    runtimeDigests,
    stagedDiffSha256,
    worktreeDiffSha256,
    manifestDigest,
    packageJsonDigest,
    nodeModulesLockDigest,
    contentTreeDigest,
  };
}

function wrapSnapshotError(error: unknown): never {
  if (error instanceof VerificationGateError) {
    throw error;
  }
  if (error instanceof UnsafeFileError) {
    if (error.code === "DEADLINE_EXCEEDED") {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing worktree snapshot: snapshot computation exceeded time budget.",
        { snapshotFailureReason: "SNAPSHOT_DEADLINE_EXCEEDED" },
      );
    }
    const safeReason =
      error.code === "FILE_TOO_LARGE"
        ? "Refusing worktree snapshot: file or cumulative dirty content exceeded safety size budget. Commit large artifacts cleanly or run on a clean tree."
        : error.code === "FILE_MUTATED_DURING_READ"
          ? "Refusing worktree snapshot: file changed concurrently while hashing."
          : "Refusing worktree snapshot: unsupported or unsafe file encountered in worktree.";
    throw new VerificationGateError("VERIFICATION_SNAPSHOT_REJECTED", safeReason, {
      snapshotFailureReason: error.code,
    });
  }
  if (error instanceof PathEscapeError) {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing worktree snapshot: path safety boundary rejected a symlink or root escape.",
      { snapshotFailureReason: error.code },
    );
  }
  const errObj = error as { code?: unknown; killed?: unknown; signal?: unknown } | undefined;
  const code = typeof errObj?.code === "string" ? errObj.code : "";
  const signal = typeof errObj?.signal === "string" ? errObj.signal : "";
  if (code === "ENOBUFS" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing worktree snapshot: Git output exceeded snapshot buffer safety limit.",
      { snapshotFailureReason: "GIT_BUFFER_EXCEEDED" },
    );
  }
  if (code === "ETIMEDOUT" || errObj?.killed === true) {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing worktree snapshot: Git snapshot command timed out.",
      { snapshotFailureReason: "GIT_SNAPSHOT_TIMEOUT" },
    );
  }
  if (signal.length > 0) {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing worktree snapshot: Git snapshot command was terminated by signal.",
      { snapshotFailureReason: "GIT_SNAPSHOT_SIGNALLED" },
    );
  }
  throw new VerificationGateError(
    "VERIFICATION_SNAPSHOT_REJECTED",
    "Refusing worktree snapshot: Git snapshot inspection failed.",
    { snapshotFailureReason: code || "SNAPSHOT_FAILED" },
  );
}

/**
 * Computes a deterministic fingerprint of the live Git HEAD, ref, staged/unstaged diffs,
 * every non-ignored dirty/untracked file, and recursive Git submodule content trees in
 * `worktreePath` so any post-verify edit deterministically invalidates stale evidence.
 * Fails closed if Git index flags (`assume-unchanged` / `skip-worktree`) hide tracked edits.
 */
export function computeWorktreeContentSnapshot(
  worktreePath: string,
  gitRef: string,
  options?: { readonly workBudgetMs?: number },
): WorktreeContentSnapshot {
  const workBudgetMs = options?.workBudgetMs ?? SNAPSHOT_WORK_DEADLINE_MS;
  if (!Number.isFinite(workBudgetMs) || workBudgetMs < 0) {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing worktree snapshot: invalid snapshot time budget.",
      { snapshotFailureReason: "INVALID_SNAPSHOT_BUDGET" },
    );
  }
  const budget: SnapshotWorkBudget = {
    remainingBytes: MAX_TOTAL_FINGERPRINT_BYTES,
    scratch: Buffer.allocUnsafe(SNAPSHOT_SCRATCH_BYTES),
    deadlineMs: performance.now() + workBudgetMs,
  };
  try {
    return computeWorktreeContentSnapshotInternal(worktreePath, gitRef, 0, budget);
  } catch (error) {
    wrapSnapshotError(error);
  }
}

function rethrowIfSnapshotBudgetOrProcessLimit(
  error: unknown,
  budget?: SnapshotWorkBudget,
): void {
  if (error instanceof VerificationGateError) {
    throw error;
  }
  if (budget) {
    assertSnapshotDeadline(budget);
  }
  const errObj = error as { code?: unknown; killed?: unknown; signal?: unknown } | undefined;
  const code = typeof errObj?.code === "string" ? errObj.code : "";
  const signal = typeof errObj?.signal === "string" ? errObj.signal : "";
  const isProcessLimit =
    code === "ETIMEDOUT" ||
    errObj?.killed === true ||
    signal.length > 0 ||
    code === "ENOBUFS" ||
    code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER";
  if (isProcessLimit) {
    if (budget) {
      throw error;
    }
    wrapSnapshotError(error);
  }
}

function readLiveGitHeadShaInternal(
  worktreePath: string,
  budget?: SnapshotWorkBudget,
): string {
  let insideWorkTree: string;
  try {
    insideWorkTree = runGitBuffer(
      worktreePath,
      ["rev-parse", "--is-inside-work-tree"],
      GIT_SMALL_MAX_BUFFER,
      budget,
    )
      .toString("utf8")
      .trim();
  } catch (error) {
    rethrowIfSnapshotBudgetOrProcessLimit(error, budget);
    throw new VerificationGateError(
      "INVALID_VERIFICATION_EVIDENCE",
      "Unable to inspect Git repository state while reading live HEAD",
      { cause: error instanceof Error ? error.name : "GitError" },
    );
  }
  if (insideWorkTree !== "true") {
    throw new VerificationGateError(
      "INVALID_VERIFICATION_EVIDENCE",
      "Target worktree is not a valid Git working tree while reading live HEAD",
    );
  }

  try {
    // Use HEAD^{commit} so a branch ref pointing to a missing/dangling Git object fails closed
    // instead of returning an unresolvable SHA.
    const head = runGitBuffer(
      worktreePath,
      ["rev-parse", "--verify", "HEAD^{commit}"],
      GIT_SMALL_MAX_BUFFER,
      budget,
    )
      .toString("utf8")
      .replace(/\r?\n$/, "");
    if (head.length > 0) {
      return head;
    }
  } catch (error) {
    rethrowIfSnapshotBudgetOrProcessLimit(error, budget);
    const errObj = error as
      | { status?: number | null; code?: string; killed?: boolean }
      | undefined;
    if (errObj?.code === "ENOENT") {
      throw new VerificationGateError(
        "INVALID_VERIFICATION_EVIDENCE",
        "Git HEAD lookup failed to execute",
      );
    }
    if (errObj?.status !== 128) {
      throw new VerificationGateError(
        "INVALID_VERIFICATION_EVIDENCE",
        "Git HEAD lookup failed unexpectedly",
      );
    }
    // Locale-independent unborn branch check: HEAD must be a valid symbolic branch ref
    // whose target ref does not yet exist (`show-ref --verify --quiet` exits with status 1).
    let sym = "";
    try {
      sym = runGitBuffer(
        worktreePath,
        ["symbolic-ref", "--quiet", "HEAD"],
        GIT_SMALL_MAX_BUFFER,
        budget,
      )
        .toString("utf8")
        .trim();
    } catch (symErr) {
      rethrowIfSnapshotBudgetOrProcessLimit(symErr, budget);
      sym = "";
    }
    if (sym.startsWith("refs/heads/")) {
      try {
        runGitBuffer(
          worktreePath,
          ["show-ref", "--verify", "--quiet", sym],
          GIT_SMALL_MAX_BUFFER,
          budget,
        );
        // Ref exists yet `rev-parse --verify HEAD` failed -> corrupt ref; fail closed.
      } catch (showRefErr) {
        rethrowIfSnapshotBudgetOrProcessLimit(showRefErr, budget);
        const showErr = showRefErr as
          | { status?: number | null; code?: string; killed?: boolean }
          | undefined;
        if (!showErr?.killed && showErr?.code !== "ETIMEDOUT" && showErr?.status === 1) {
          return "UNBORN";
        }
      }
    }
  }

  throw new VerificationGateError(
    "INVALID_VERIFICATION_EVIDENCE",
    "Unable to resolve live Git HEAD or unborn symbolic ref",
  );
}

/**
 * Reads the live Git HEAD commit SHA in `worktreePath`, returning `"UNBORN"` ONLY
 * when Git confirms a valid working tree whose symbolic `HEAD` points to an unborn
 * branch. Fails closed on timeouts, spawn failures, corrupted repos, or non-repos.
 */
export function readLiveGitHeadSha(worktreePath: string): string {
  return readLiveGitHeadShaInternal(worktreePath);
}

/**
 * Inspects net committed tree differences between a task's anchored `baselineGitHeadSha`
 * commit object and `currentGitHeadSha`, returning any protected test/config paths modified
 * without explicit human authorization. Fails closed if the baseline commit object is
 * missing from the local Git object store or HEAD became UNBORN.
 */
export function findUnexpectedCommittedProtectedPaths(args: {
  readonly worktreePath: string;
  readonly baselineGitHeadSha: string | null | undefined;
  readonly currentGitHeadSha: string;
  readonly allowProtectedPaths?: readonly string[];
}): string[] {
  const baseline = args.baselineGitHeadSha;
  if (!baseline || baseline === args.currentGitHeadSha) {
    return [];
  }
  const allowed = args.allowProtectedPaths ?? [];

  if (baseline === "UNBORN") {
    let rawTree: Buffer;
    try {
      rawTree = runGitBuffer(
        args.worktreePath,
        ["ls-tree", "-r", "--name-only", "-z", args.currentGitHeadSha],
        GIT_STATUS_MAX_BUFFER,
      );
    } catch {
      throw new VerificationGateError(
        "PROTECTED_PATH_COMMITTED",
        `Refusing protected-path audit: unable to inspect committed tree at HEAD (${args.currentGitHeadSha}) relative to UNBORN task baseline`,
      );
    }
    const paths = rawTree.toString("utf8").split("\0").filter((p) => p.length > 0);
    return findUnexpectedDirtyProtectedPaths(paths, allowed);
  }

  if (args.currentGitHeadSha === "UNBORN") {
    throw new VerificationGateError(
      "PROTECTED_PATH_COMMITTED",
      `Refusing protected-path audit: Git HEAD became UNBORN relative to task baseline ${baseline.slice(0, 12)}; human review and "ac task set-policy <taskId> --acceptance \\"<cmd>\\" --refresh-baseline --human-approved-policy" required`,
    );
  }

  try {
    runGitBuffer(args.worktreePath, ["cat-file", "-e", `${baseline}^{commit}`]);
  } catch {
    throw new VerificationGateError(
      "PROTECTED_PATH_COMMITTED",
      `Refusing protected-path audit: task baseline commit object ${baseline.slice(0, 12)} is missing in local Git object store (possible rebase/GC/rewrite); human review and "ac task set-policy <taskId> --acceptance \\"<cmd>\\" --refresh-baseline --human-approved-policy" required`,
      { baselineGitHeadSha: baseline },
    );
  }

  let rawDiff: Buffer;
  try {
    rawDiff = runGitBuffer(
      args.worktreePath,
      ["diff", "--name-only", "--no-renames", "-z", baseline, args.currentGitHeadSha],
      GIT_STATUS_MAX_BUFFER,
    );
  } catch {
    throw new VerificationGateError(
      "PROTECTED_PATH_COMMITTED",
      `Refusing protected-path audit: failed to diff committed changes between baseline ${baseline.slice(0, 12)} and HEAD ${args.currentGitHeadSha.slice(0, 12)}`,
      { baselineGitHeadSha: baseline },
    );
  }

  const changedPaths = rawDiff.toString("utf8").split("\0").filter((p) => p.length > 0);
  return findUnexpectedDirtyProtectedPaths(changedPaths, allowed);
}

export function computeCommandVersionDigest(args: {
  readonly acceptanceCommand: string;
  readonly manifestDigest: string;
  readonly packageJsonDigest: string;
  readonly nodeModulesLockDigest?: string;
  readonly ecosystemLockDigests?: Readonly<Record<string, string>>;
  readonly runtimeDigests?: Readonly<Record<string, string>>;
  readonly allowDirtyProtectedPaths: readonly string[];
  readonly allowCommittedProtectedPaths?: readonly string[];
  readonly baselineGitHeadSha?: string | null;
}): string {
  const normalizedAllowed = [
    ...new Set(args.allowDirtyProtectedPaths.map(normalizePosixRelPath).filter(Boolean)),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const normalizedCommittedAllowed = [
    ...new Set((args.allowCommittedProtectedPaths ?? []).map(normalizePosixRelPath).filter(Boolean)),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  return sha256Text(
    JSON.stringify({
      acceptanceCommand: args.acceptanceCommand,
      manifestDigest: args.manifestDigest,
      packageJsonDigest: args.packageJsonDigest,
      nodeModulesLockDigest: args.nodeModulesLockDigest ?? "ABSENT",
      ...(args.ecosystemLockDigests && Object.keys(args.ecosystemLockDigests).length > 0
        ? { ecosystemLockDigests: args.ecosystemLockDigests }
        : {}),
      ...(args.runtimeDigests && Object.keys(args.runtimeDigests).length > 0
        ? { runtimeDigests: args.runtimeDigests }
        : {}),
      allowDirtyProtectedPaths: normalizedAllowed,
      ...(normalizedCommittedAllowed.length > 0
        ? { allowCommittedProtectedPaths: normalizedCommittedAllowed }
        : {}),
      ...(args.baselineGitHeadSha ? { baselineGitHeadSha: args.baselineGitHeadSha } : {}),
    }),
  );
}

function headByUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) {
    return "";
  }
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  let used = 0;
  let end = 0;
  while (end < text.length) {
    let cpEnd = end + 1;
    const code = text.charCodeAt(end);
    if (code >= 0xd800 && code <= 0xdbff && cpEnd < text.length) {
      const next = text.charCodeAt(cpEnd);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cpEnd += 1;
      }
    }
    const bytes = Buffer.byteLength(text.slice(end, cpEnd), "utf8");
    if (used + bytes > maxBytes) {
      break;
    }
    used += bytes;
    end = cpEnd;
  }
  return text.slice(0, end);
}

function tailByUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) {
    return "";
  }
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  let used = 0;
  let start = text.length;
  while (start > 0) {
    let cpStart = start - 1;
    const code = text.charCodeAt(cpStart);
    if (code >= 0xdc00 && code <= 0xdfff && cpStart > 0) {
      const prev = text.charCodeAt(cpStart - 1);
      if (prev >= 0xd800 && prev <= 0xdbff) {
        cpStart -= 1;
      }
    }
    const bytes = Buffer.byteLength(text.slice(cpStart, start), "utf8");
    if (used + bytes > maxBytes) {
      break;
    }
    used += bytes;
    start = cpStart;
  }
  return text.slice(start);
}

/**
 * Balanced head + tail truncation within `maxBytes` UTF-8 bytes so BOTH first-line
 * root errors and trailing failure summaries are preserved (DEC-07). Never slices
 * the truncation marker when remaining budget is too small.
 */
function headAndTailByUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0 || text.length === 0) {
    return "";
  }
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const markerBytes = Buffer.byteLength(OUTPUT_TRUNCATION_MARKER, "utf8");
  if (maxBytes < markerBytes + MIN_SECTION_BODY_BYTES) {
    return tailByUtf8Bytes(text, maxBytes);
  }
  const bodyBudget = maxBytes - markerBytes;
  const headBudget = Math.max(1, Math.floor(bodyBudget * 0.3));
  const headPart = headByUtf8Bytes(text, headBudget);
  const headUsed = Buffer.byteLength(headPart, "utf8");
  const tailBudget = bodyBudget - headUsed;
  const tailPart = tailByUtf8Bytes(text, tailBudget);
  if (!headPart || !tailPart) {
    return tailByUtf8Bytes(text, maxBytes);
  }
  return `${headPart}${OUTPUT_TRUNCATION_MARKER}${tailPart}`;
}

function projectVerificationStream(text: string): string {
  return projectSafeVerificationOutput(text).text.trim();
}

function buildOutputSnippet(stdout: string, stderr: string): string {
  const safeOut = projectVerificationStream(stdout);
  const safeErr = projectVerificationStream(stderr);
  const separator = "\n---\n";
  let snippet = "";

  if (safeOut && safeErr) {
    const separatorBytes = Buffer.byteLength(separator, "utf8");
    const available = MAX_OUTPUT_SNIPPET_BYTES - separatorBytes;
    const outBytes = Buffer.byteLength(safeOut, "utf8");
    const errBytes = Buffer.byteLength(safeErr, "utf8");
    if (available <= 0) {
      snippet = headAndTailByUtf8Bytes(safeErr, MAX_OUTPUT_SNIPPET_BYTES);
    } else if (outBytes + errBytes <= available) {
      snippet = `${safeOut}${separator}${safeErr}`;
    } else {
      const stderrMin = Math.ceil(available * 0.6);
      const stdoutCap = available - stderrMin;
      let stderrAlloc: number;
      if (errBytes <= stderrMin) {
        stderrAlloc = errBytes;
      } else {
        const stdoutWanted = Math.min(outBytes, stdoutCap);
        stderrAlloc = Math.min(errBytes, available - stdoutWanted);
      }
      const stdoutAlloc = available - stderrAlloc;
      const outPart = headAndTailByUtf8Bytes(safeOut, stdoutAlloc);
      const errPart = headAndTailByUtf8Bytes(safeErr, stderrAlloc);
      snippet = outPart && errPart ? `${outPart}${separator}${errPart}` : errPart || outPart;
    }
  } else {
    const single = safeErr || safeOut;
    if (!single) {
      return "";
    }
    snippet = headAndTailByUtf8Bytes(single, MAX_OUTPUT_SNIPPET_BYTES);
  }

  if (Buffer.byteLength(snippet, "utf8") > MAX_OUTPUT_SNIPPET_BYTES) {
    snippet = tailByUtf8Bytes(snippet, MAX_OUTPUT_SNIPPET_BYTES);
  }
  if (scanTextForSecrets(snippet).length > 0) {
    return OUTPUT_REDACTED_FALLBACK;
  }
  return snippet;
}

function takeHeadLines(
  text: string,
  maxLines: number,
): { readonly text: string; readonly truncated: boolean } {
  if (maxLines <= 0) {
    return { text: "", truncated: text.length > 0 };
  }
  let newlineCount = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      newlineCount += 1;
      if (newlineCount === maxLines) {
        return { text: text.slice(0, i), truncated: i + 1 < text.length };
      }
    }
  }
  return { text, truncated: false };
}

function takeTailLines(
  text: string,
  maxLines: number,
): { readonly text: string; readonly truncated: boolean } {
  if (maxLines <= 0) {
    return { text: "", truncated: text.length > 0 };
  }
  let newlineCount = 0;
  for (let i = text.length - 1; i >= 0; i -= 1) {
    if (text.charCodeAt(i) === 10) {
      newlineCount += 1;
      if (newlineCount === maxLines) {
        return { text: text.slice(i + 1), truncated: true };
      }
    }
  }
  return { text, truncated: false };
}

function countTextLines(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  let count = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      count += 1;
    }
  }
  return count;
}

function extractHeadTailWithinQuota(text: string, maxLines: number, maxBytes: number): string {
  if (!text || maxLines <= 0 || maxBytes <= 0) {
    return "";
  }
  if (countTextLines(text) <= maxLines && Buffer.byteLength(text, "utf8") <= maxBytes) {
    return text;
  }
  const markerBytes = Buffer.byteLength(OUTPUT_TRUNCATION_MARKER, "utf8");
  if (maxLines < 3 || maxBytes < markerBytes + MIN_SECTION_BODY_BYTES) {
    const tailOnly = takeTailLines(text, maxLines).text;
    return tailByUtf8Bytes(tailOnly, maxBytes);
  }
  const bodyBytes = maxBytes - markerBytes;
  const totalLines = countTextLines(text);
  let headRaw: string;
  let tailRaw: string;
  if (totalLines <= 1) {
    // Single oversized line: preserve both prefix and suffix across the truncation marker.
    headRaw = text;
    tailRaw = text;
  } else {
    const headLineQuota = Math.max(1, Math.floor((maxLines - 1) * 0.25));
    const tailLineQuota = Math.max(1, maxLines - 1 - headLineQuota);
    headRaw = takeHeadLines(text, headLineQuota).text;
    tailRaw = takeTailLines(text, tailLineQuota).text;
  }
  const headByteCap = Math.max(1, Math.floor(bodyBytes * 0.3));
  const headPart = headByUtf8Bytes(headRaw, headByteCap);
  const headUsed = Buffer.byteLength(headPart, "utf8");
  const tailByteCap = bodyBytes - headUsed;
  const tailPart = tailByUtf8Bytes(tailRaw, tailByteCap);
  if (!headPart || !tailPart) {
    return tailByUtf8Bytes(takeTailLines(text, maxLines).text, maxBytes);
  }
  return `${headPart}${OUTPUT_TRUNCATION_MARKER}${tailPart}`;
}

/**
 * Sanitized head+tail failure output for CLI human display:
 * at most 60 lines and 4096 UTF-8 bytes, prioritizing stderr while guaranteeing
 * stdout diagnostic headroom so noisy stderr warnings never starve stdout test failures.
 */
export function buildVerifyFailureDisplaySnippet(stdout: string, stderr: string): string {
  const safeOut = projectVerificationStream(stdout);
  const safeErr = projectVerificationStream(stderr);
  if (!safeOut && !safeErr) {
    return "";
  }

  const sections: string[] = [];
  let linesUsed = 0;
  let bytesUsed = 0;

  const pushSection = (label: string, body: string, maxLines: number, maxBytes: number): void => {
    if (!body || maxLines < 2 || maxBytes < 1) {
      return;
    }
    const labelLine = `[${label}]\n`;
    const separator = sections.length > 0 ? "\n" : "";
    const overheadBytes = Buffer.byteLength(separator, "utf8") + Buffer.byteLength(labelLine, "utf8");
    const bodyMaxBytes = maxBytes - overheadBytes;
    const bodyMaxLines = maxLines - 1;
    if (bodyMaxLines < 1 || bodyMaxBytes < 1) {
      return;
    }
    const fitsCompletely =
      countTextLines(body) <= bodyMaxLines && Buffer.byteLength(body, "utf8") <= bodyMaxBytes;
    if (!fitsCompletely && bodyMaxBytes < MIN_SECTION_BODY_BYTES) {
      return;
    }
    const snippet = fitsCompletely
      ? body
      : extractHeadTailWithinQuota(body, bodyMaxLines, bodyMaxBytes);
    if (!snippet) {
      return;
    }
    const section = `${separator}${labelLine}${snippet}`;
    sections.push(section);
    linesUsed += 1 + countTextLines(snippet);
    bytesUsed += Buffer.byteLength(section, "utf8");
  };

  if (safeErr && safeOut) {
    const errLinesNeeded = 1 + countTextLines(safeErr);
    const outLinesNeeded = 1 + countTextLines(safeOut);
    const errBytesNeeded = Buffer.byteLength(`[stderr]\n${safeErr}`, "utf8");
    const outBytesNeeded = Buffer.byteLength(`\n[stdout]\n${safeOut}`, "utf8");

    const stderrBaseLineCap = Math.ceil(MAX_VERIFY_DISPLAY_LINES * 0.58); // 35 lines (guarantees >=25 for stdout)
    const stderrLineCap = Math.min(
      errLinesNeeded,
      Math.max(stderrBaseLineCap, MAX_VERIFY_DISPLAY_LINES - Math.min(outLinesNeeded, MAX_VERIFY_DISPLAY_LINES - 2)),
    );
    const stderrBaseByteCap = Math.ceil(MAX_VERIFY_DISPLAY_BYTES * 0.6);
    const stdoutMinBytes = MAX_VERIFY_DISPLAY_BYTES - stderrBaseByteCap;
    const stderrByteCap =
      errBytesNeeded <= stderrBaseByteCap
        ? errBytesNeeded
        : Math.min(errBytesNeeded, MAX_VERIFY_DISPLAY_BYTES - Math.min(outBytesNeeded, stdoutMinBytes));

    pushSection("stderr", safeErr, stderrLineCap, stderrByteCap);
    pushSection(
      "stdout",
      safeOut,
      MAX_VERIFY_DISPLAY_LINES - linesUsed,
      MAX_VERIFY_DISPLAY_BYTES - bytesUsed,
    );
  } else if (safeErr) {
    pushSection("stderr", safeErr, MAX_VERIFY_DISPLAY_LINES, MAX_VERIFY_DISPLAY_BYTES);
  } else {
    pushSection("stdout", safeOut, MAX_VERIFY_DISPLAY_LINES, MAX_VERIFY_DISPLAY_BYTES);
  }

  let result = sections.join("");
  if (Buffer.byteLength(result, "utf8") > MAX_VERIFY_DISPLAY_BYTES) {
    result = tailByUtf8Bytes(result, MAX_VERIFY_DISPLAY_BYTES);
  }
  if (scanTextForSecrets(result).length > 0) {
    return OUTPUT_REDACTED_FALLBACK;
  }
  return result;
}

export interface ExecuteAcceptanceVerificationInput {
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId: string;
  readonly worktreePath: string;
  readonly gitRef: string;
  readonly acceptanceCommand: string;
  readonly allowDirtyProtectedPaths?: readonly string[];
  /** Human-approved persistent task allowlist for committed protected paths (never includes one-shot --allow-dirty-path). */
  readonly allowCommittedProtectedPaths?: readonly string[];
  readonly baselineGitHeadSha?: string | null;
  readonly seed?: string;
  /** Execute command inside a temporary detached `git worktree add` checkout of HEAD ([VERIFY-02]). */
  readonly isolatedWorktree?: boolean;
  readonly timeoutMs?: number;
  /** Optional hook invoked strictly after all pre-spawn snapshot/policy gates pass and immediately before spawning. */
  readonly onBeforeExecute?: () => void;
}

export interface ExecuteAcceptanceVerificationResult {
  readonly evidence: VerificationEvidence;
  readonly stdout: string;
  readonly stderr: string;
  readonly absentInputPaths: readonly string[];
}

/**
 * Runs a task's trusted acceptance command in `worktreePath` after checking for
 * unexpected dirty test/config files, then requires the pre-run and post-run content
 * tree digests to match identically so untested post-execution mutations never pass.
 */
export function executeAcceptanceVerification(
  input: ExecuteAcceptanceVerificationInput,
): ExecuteAcceptanceVerificationResult {
  const acceptanceCommand = validateAcceptanceCommand(input.acceptanceCommand);
  const seed = input.seed !== undefined ? validateVerifySeed(input.seed) : null;
  const normalizedAllowed = [
    ...new Set((input.allowDirtyProtectedPaths ?? []).map(normalizePosixRelPath).filter(Boolean)),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const normalizedCommittedAllowed = [
    ...new Set((input.allowCommittedProtectedPaths ?? []).map(normalizePosixRelPath).filter(Boolean)),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const preSnapshot = computeWorktreeContentSnapshot(input.worktreePath, input.gitRef);
  const unexpectedPre = findUnexpectedDirtyProtectedPaths(
    preSnapshot.dirtyPaths,
    normalizedAllowed,
  );
  if (unexpectedPre.length > 0) {
    throw new VerificationGateError(
      "PROTECTED_PATH_DIRTY",
      `Refusing to run verification: unexpected dirty test/config path(s): ${unexpectedPre.join(", ")}`,
      { unexpectedDirtyProtectedPaths: unexpectedPre },
    );
  }
  const unexpectedCommittedPre = findUnexpectedCommittedProtectedPaths({
    worktreePath: input.worktreePath,
    baselineGitHeadSha: input.baselineGitHeadSha,
    currentGitHeadSha: preSnapshot.gitHeadSha,
    allowProtectedPaths: normalizedCommittedAllowed,
  });
  if (unexpectedCommittedPre.length > 0) {
    const message =
      input.baselineGitHeadSha === "UNBORN"
        ? `Refusing to run verification: task baseline was anchored on an UNBORN repository and HEAD now contains committed protected path(s) (${unexpectedCommittedPre.join(", ")}). Review the initial commit and run: ac task set-policy ${input.taskId} --acceptance "<cmd>" --refresh-baseline --human-approved-policy`
        : `Refusing to run verification: unauthorized committed protected test/config path(s) since baseline ${(input.baselineGitHeadSha ?? "").slice(0, 12)}: ${unexpectedCommittedPre.join(", ")}`;
    throw new VerificationGateError("PROTECTED_PATH_COMMITTED", message, {
      unexpectedCommittedProtectedPaths: unexpectedCommittedPre,
    });
  }

  if (input.isolatedWorktree === true) {
    if (preSnapshot.gitHeadSha === "UNBORN") {
      throw new VerificationGateError(
        "ISOLATED_WORKTREE_REQUIRES_CLEAN_TREE",
        "Isolated worktree verification requires at least one committed HEAD revision",
      );
    }
    if (preSnapshot.dirtyPaths.length > 0) {
      throw new VerificationGateError(
        "ISOLATED_WORKTREE_REQUIRES_CLEAN_TREE",
        `Isolated worktree verification requires a clean working tree (found ${preSnapshot.dirtyPaths.length} dirty path(s): ${preSnapshot.dirtyPaths.slice(0, 5).join(", ")}). Commit or stash changes first.`,
        { dirtyPaths: preSnapshot.dirtyPaths },
      );
    }
    if (preSnapshot.inputClosureEntries.length > 0) {
      throw new VerificationGateError(
        "ISOLATED_WORKTREE_REQUIRES_CLEAN_TREE",
        "Isolated worktree verification does not materialize gitignored verify_input_paths into the temporary checkout; run standard ac verify on the working tree instead.",
      );
    }
  }

  const shell = process.platform === "win32" ? "cmd.exe" : "/bin/sh";
  const shellArgs =
    process.platform === "win32"
      ? ["/d", "/s", "/c", `"${acceptanceCommand}"`]
      : ["-c", acceptanceCommand];

  const verifyEnv = buildSanitizedGitEnv();
  if (seed !== null) {
    verifyEnv.AGENTCARRY_VERIFY_SEED = seed;
  }

  let execCwd = input.worktreePath;
  let isolatedDir: string | null = null;
  let isolatedPreDigest: string | null = null;
  let isolatedMutated = false;
  let isolatedUnexpectedCommitted: string[] = [];
  let child: ReturnType<typeof spawnSync>;
  let durationMs = 0;

  try {
    if (input.isolatedWorktree === true) {
      isolatedDir = mkdtempSync(join(tmpdir(), "ac-iso-wt-"));
      runGitBuffer(input.worktreePath, [
        "worktree",
        "add",
        "--detach",
        "--quiet",
        isolatedDir,
        preSnapshot.gitHeadSha,
      ]);
      execCwd = isolatedDir;
      isolatedPreDigest = computeWorktreeContentSnapshot(
        isolatedDir,
        `detached:${preSnapshot.gitHeadSha}`,
      ).contentTreeDigest;
    }

    // Invoke pre-execution claim hook strictly after temporary worktree setup succeeds
    // and immediately before spawning the child process so setup failures never leave orphans.
    if (input.onBeforeExecute) {
      input.onBeforeExecute();
    }

    const startMs = Date.now();
    child = spawnSync(shell, shellArgs, {
      cwd: execCwd,
      env: verifyEnv,
      encoding: "utf8",
      timeout: input.timeoutMs ?? DEFAULT_VERIFY_TIMEOUT_MS,
      killSignal: "SIGKILL",
      maxBuffer: MAX_VERIFY_OUTPUT_BYTES,
      stdio: ["ignore", "pipe", "pipe"],
      ...(process.platform === "win32" ? { windowsVerbatimArguments: true } : {}),
    });
    durationMs = Math.max(0, Date.now() - startMs);

    if (isolatedDir !== null && isolatedPreDigest !== null) {
      const isoPost = computeWorktreeContentSnapshot(
        isolatedDir,
        `detached:${preSnapshot.gitHeadSha}`,
      );
      isolatedMutated =
        isoPost.contentTreeDigest !== isolatedPreDigest ||
        isoPost.gitHeadSha !== preSnapshot.gitHeadSha;
      isolatedUnexpectedCommitted = findUnexpectedCommittedProtectedPaths({
        worktreePath: isolatedDir,
        baselineGitHeadSha: input.baselineGitHeadSha,
        currentGitHeadSha: isoPost.gitHeadSha,
        allowProtectedPaths: normalizedCommittedAllowed,
      });
    }
  } finally {
    if (isolatedDir !== null) {
      try {
        runGitBuffer(input.worktreePath, ["worktree", "remove", "--force", isolatedDir]);
      } catch {
        rmSync(isolatedDir, { recursive: true, force: true });
        try {
          runGitBuffer(input.worktreePath, ["worktree", "prune"]);
        } catch {
          // Best-effort prune after forced cleanup.
        }
      }
    }
  }

  const stdout = typeof child.stdout === "string" ? child.stdout : "";
  const stderr = typeof child.stderr === "string" ? child.stderr : "";
  const signal = child.signal ?? null;
  const exitCode = typeof child.status === "number" ? child.status : -1;

  const postSnapshot = computeWorktreeContentSnapshot(input.worktreePath, input.gitRef);
  const unexpectedPost = findUnexpectedDirtyProtectedPaths(
    postSnapshot.dirtyPaths,
    normalizedAllowed,
  );
  const mainUnexpectedCommittedPost = findUnexpectedCommittedProtectedPaths({
    worktreePath: input.worktreePath,
    baselineGitHeadSha: input.baselineGitHeadSha,
    currentGitHeadSha: postSnapshot.gitHeadSha,
    allowProtectedPaths: normalizedCommittedAllowed,
  });
  const unexpectedCommittedPost = [
    ...new Set([...mainUnexpectedCommittedPost, ...isolatedUnexpectedCommitted]),
  ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const mutatedDuringVerify =
    isolatedMutated ||
    preSnapshot.contentTreeDigest !== postSnapshot.contentTreeDigest ||
    preSnapshot.gitHeadSha !== postSnapshot.gitHeadSha;

  const commandVersionDigest = computeCommandVersionDigest({
    acceptanceCommand,
    manifestDigest: preSnapshot.manifestDigest,
    packageJsonDigest: preSnapshot.packageJsonDigest,
    nodeModulesLockDigest: preSnapshot.nodeModulesLockDigest,
    ecosystemLockDigests: preSnapshot.ecosystemLockDigests,
    runtimeDigests: preSnapshot.runtimeDigests,
    allowDirtyProtectedPaths: normalizedAllowed,
    ...(normalizedCommittedAllowed.length > 0
      ? { allowCommittedProtectedPaths: normalizedCommittedAllowed }
      : {}),
    ...(input.baselineGitHeadSha ? { baselineGitHeadSha: input.baselineGitHeadSha } : {}),
  });

  // Fail closed: any content mutation or unexpected protected-path edit during verify invalidates the run.
  const passed =
    exitCode === 0 &&
    signal === null &&
    child.error === undefined &&
    unexpectedPost.length === 0 &&
    unexpectedCommittedPost.length === 0 &&
    !mutatedDuringVerify;
  const verifiedAt = new Date().toISOString();

  const evidence: VerificationEvidence = {
    schemaVersion: 1,
    taskId: input.taskId,
    projectId: input.projectId,
    scopeId: input.scopeId,
    acceptanceCommand,
    commandVersionDigest,
    gitHeadSha: preSnapshot.gitHeadSha,
    gitRef: preSnapshot.gitRef,
    contentTreeDigest: preSnapshot.contentTreeDigest,
    allowDirtyProtectedPaths: normalizedAllowed,
    unexpectedDirtyProtectedPaths: unexpectedPost,
    ...(input.baselineGitHeadSha ? { baselineGitHeadSha: input.baselineGitHeadSha } : {}),
    ...(unexpectedCommittedPost.length > 0
      ? { unexpectedCommittedProtectedPaths: unexpectedCommittedPost }
      : {}),
    mutatedDuringVerify,
    passed,
    exitCode,
    signal,
    durationMs,
    stdoutSha256: sha256Text(stdout),
    stderrSha256: sha256Text(stderr),
    outputSnippet: buildOutputSnippet(stdout, stderr),
    verifiedAt,
    seed,
    ...(input.isolatedWorktree === true ? { isolatedWorktree: true } : {}),
  };

  const absentInputPaths = preSnapshot.inputClosureEntries
    .filter((entry) => entry.kind === "absent")
    .map((entry) => entry.path);

  return { evidence, stdout, stderr, absentInputPaths };
}
