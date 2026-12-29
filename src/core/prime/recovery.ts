import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, realpathSync, type Stats } from "node:fs";
import { join, resolve } from "node:path";

import { sanitizeTerminalInline, scanFieldsForSecrets, scanTextForSecrets } from "../../security/index.js";
import type { CapsuleRecord, RecoveryCheckpointRecord } from "../db/state-store.js";
import { stableJson } from "../db/store-helpers.js";
import { normalizeTargetRelPath } from "../memory/path-glob.js";
import { parsePorcelainZ } from "../scope/git-scope.js";
import { assertNoSymlinkSegments, readSmallRegularBytesUnderRoot } from "../scope/path-safety.js";
import type { HandoffRecord, ScopeRecord, TaskRecord } from "../db/state-store.js";
import { buildSanitizedGitEnv } from "../scope/git-scope.js";

/**
 * Strictly read-only deterministic interrupt-recovery probes (v1.6.0 M2 Step 1a).
 * Every git subprocess is sanitized (`buildSanitizedGitEnv`, `core.fsmonitor=false`,
 * short timeout, no shell) and every failure DEGRADES instead of throwing so
 * `ac prime` can never be blocked by a broken/locked worktree (mem_dec_readonly_secret:
 * zero writes, zero migrations, zero sidecar files).
 */

export const UNBORN_HEAD = "UNBORN";

export const RECOVERY_PROBE_MAX_FILES = 256;
export const RECOVERY_PROBE_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const RECOVERY_PROBE_MAX_TOTAL_BYTES = 16 * 1024 * 1024;
export const RECOVERY_PROBE_MAX_DIRTY_PATH_SAMPLE = 12;
export const RECOVERY_PROBE_REFLOG_MAX_BUFFER = 16 * 1024 * 1024;
export const RECOVERY_PROBE_REFLOG_BUDGET_MS = 350;
export const RECOVERY_PROBE_STATUS_MAX_BUFFER = 4 * 1024 * 1024;
export const RECOVERY_PROBE_DEFAULT_TIMEOUT_MS = 2000;
export const RECOVERY_HOOK_TIMEOUT_MS = 1500;

export type RecoveryFreshness = "FRESH" | "STALE" | "UNKNOWN";

export type RecoveryStaleReason =
  | "git_ref_changed"
  | "branch_recreated"
  | "head_rewritten"
  | "head_advanced"
  | "dirty_count_changed"
  | "content_fingerprint_changed"
  | "capsule_git_drift";

export interface DirtyStatusRawSample {
  readonly ok: boolean;
  readonly raw: Buffer | null;
  readonly failure?: string;
}

export interface RecoveryProbeOptions {
  /** Default 2000ms for `ac prime`; hooks pass 1500ms. Never blocks beyond this. */
  readonly timeoutMs?: number;
  /** Optional monotonic performance.now() deadline shared with upstream scope resolution. */
  readonly deadlineMs?: number;
  /** Optional sub-budget cap for `git log -g` reflog lineage probe (default 350ms). */
  readonly reflogBudgetMs?: number;
  /** Checkpoint HEAD used for an on-demand ancestry probe (40/64-hex only). */
  readonly checkpointHeadSha?: string | null;
  /**
   * Optional read-only callback invoked with the single raw `git status --porcelain=v1 -z`
   * sample so `ac prime --changed` can project L2 target paths without a second full-tree scan.
   */
  readonly onDirtyStatusSample?: (sample: DirtyStatusRawSample) => void;
}

export type BranchLineageStatus = "available" | "unavailable" | "not_applicable";

export interface LiveWorktreeProbe {
  readonly gitRef: string;
  /** True when live symbolic ref was definitively verified on disk (prevents branch-switch TOCTOU). */
  readonly refOk?: boolean;
  /** `"UNBORN"` when `git rev-parse --verify HEAD` fails (fresh repo, no commits). */
  readonly gitHeadSha: string;
  /** True when HEAD was definitively resolved (or confirmed unborn); false on timeout/probe failure. */
  readonly headOk?: boolean;
  /** True when `git status` completed without error/timeout. */
  readonly statusOk?: boolean;
  /** SHA-256 digest of oldest reflog line (with Unix timestamp + nanosecond file birth identity). */
  readonly branchReflogBirth: string | null;
  readonly branchReflogCount: number | null;
  readonly branchLineageStatus?: BranchLineageStatus;
  readonly dirtyCount: number;
  readonly dirtyPathsSample: readonly string[];
  readonly stagedDiffDigest: string;
  readonly worktreeFingerprint: string;
  /** `merge-base --is-ancestor <checkpointHead> <liveHead>`: true/false; null when unavailable. */
  readonly isCheckpointHeadAncestor: boolean | null;
  readonly partial: boolean;
  readonly degradedReason?: string;
}

export interface PrimeRecoverySnapshot {
  readonly freshness: RecoveryFreshness;
  readonly staleReasons: readonly RecoveryStaleReason[];
  readonly unknownReason?: string;
  readonly previouslyStated: string;
  readonly currentlyProvable: string;
  readonly unknown: string;
  /** Live worktree content fingerprint fed into MCP `carry_prime` state digests. */
  readonly liveFingerprint: string;
  readonly liveGitRef: string;
  readonly liveGitHeadSha: string;
  readonly liveDirtyCount: number;
  readonly degradedReason?: string;
}

const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REFLOG_LINE_RE = /^[0-9a-f]{40,64}\|.+@\{\d+\}\|/;
const MIN_SUBPROCESS_BUDGET_MS = 50;

function remainingBudgetMs(deadlineMs: number): number {
  return Math.max(0, Math.floor(deadlineMs - performance.now()));
}

function sanitizeDegradedMessage(raw: string): string {
  if (scanTextForSecrets(raw).length > 0) {
    return "[REDACTED]";
  }
  const cleaned = sanitizeTerminalInline(raw);
  return cleaned.length > 160 ? `${cleaned.slice(0, 160)}…` : cleaned;
}

export function isValidFullGitSha(value: string | null | undefined): boolean {
  return typeof value === "string" && FULL_SHA_RE.test(value);
}

function sha256HexOf(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

interface GitOutcome<T> {
  readonly value: T;
  readonly degradedReason?: string;
}

function runSanitizedGitBuffer(
  worktreePath: string,
  args: readonly string[],
  deadlineMs: number,
  maxBuffer: number,
):
  | { readonly stdout: Buffer }
  | { readonly failure: string; readonly timedOut?: boolean; readonly bufferExceeded?: boolean } {
  const budget = remainingBudgetMs(deadlineMs);
  if (budget < MIN_SUBPROCESS_BUDGET_MS) {
    return { failure: "probe_timeout", timedOut: true };
  }
  try {
    const stdout = execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", ...args], {
      cwd: worktreePath,
      env: buildSanitizedGitEnv(),
      timeout: budget,
      killSignal: "SIGKILL",
      maxBuffer,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return { stdout };
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "ETIMEDOUT") {
      return { failure: "probe_timeout", timedOut: true };
    }
    if (code === "ENOBUFS" || code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER") {
      return { failure: "probe_buffer_exceeded", bufferExceeded: true };
    }
    const reason = error instanceof Error ? error.message : String(error);
    return { failure: sanitizeDegradedMessage(reason) };
  }
}

function runSanitizedGitExitCode(
  worktreePath: string,
  args: readonly string[],
  deadlineMs: number,
): 0 | 1 | null {
  const budget = remainingBudgetMs(deadlineMs);
  if (budget < MIN_SUBPROCESS_BUDGET_MS) {
    return null;
  }
  try {
    execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", ...args], {
      cwd: worktreePath,
      env: buildSanitizedGitEnv(),
      timeout: budget,
      maxBuffer: 64 * 1024,
      shell: false,
      stdio: ["ignore", "ignore", "ignore"],
    });
    return 0;
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (status === 1) {
      return 1;
    }
    return null;
  }
}

function probeGitHeadSha(
  worktreePath: string,
  deadlineMs: number,
): GitOutcome<string> & { readonly ok: boolean } {
  const res = runSanitizedGitBuffer(worktreePath, ["rev-parse", "--verify", "HEAD"], deadlineMs, 4096);
  if ("failure" in res) {
    if (res.timedOut) {
      return { value: UNBORN_HEAD, ok: false, degradedReason: "git rev-parse HEAD timed out" };
    }
    return { value: UNBORN_HEAD, ok: false, degradedReason: "git HEAD unborn or unreadable" };
  }
  const sha = res.stdout.toString("utf8").trim();
  if (!isValidFullGitSha(sha)) {
    return { value: UNBORN_HEAD, ok: false, degradedReason: "git rev-parse HEAD returned no valid commit SHA" };
  }
  return { value: sha, ok: true };
}

/**
 * Resolves live `commonGitDir` + live symbolic ref in a single sanitized git call so
 * `probeWorktreeRecoveryFingerprint` verifies the worktree hasn't switched branches mid-probe
 * (R2-H02) and can read the nanosecond reflog file birth identity (A:B-01).
 */
function probeLiveGitRefAndCommonDir(
  worktreePath: string,
  fallbackGitRef: string,
  liveHeadSha: string,
  headOk: boolean,
  deadlineMs: number,
): {
  readonly gitRef: string;
  readonly refOk: boolean;
  readonly commonGitDir: string | null;
  readonly degradedReason?: string;
} {
  const res = runSanitizedGitBuffer(
    worktreePath,
    ["rev-parse", "--path-format=absolute", "--git-common-dir", "--symbolic-full-name", "HEAD"],
    deadlineMs,
    4096,
  );
  if ("failure" in res) {
    return {
      gitRef: fallbackGitRef,
      refOk: false,
      commonGitDir: null,
      degradedReason: res.timedOut ? "git ref probe timed out" : `git ref probe failed: ${res.failure}`,
    };
  }
  const lines = res.stdout
    .toString("utf8")
    .replace(/\r?\n$/, "")
    .split(/\r?\n/);
  const rawCommonDir = lines[0] && lines[0].length > 0 ? lines[0] : null;
  const rawSym = lines[1] && lines[1].length > 0 ? lines[1] : null;
  let commonGitDir: string | null = null;
  if (rawCommonDir) {
    try {
      commonGitDir = realpathSync.native(rawCommonDir);
    } catch {
      commonGitDir = rawCommonDir;
    }
  }
  if (!rawSym) {
    return {
      gitRef: fallbackGitRef,
      refOk: false,
      commonGitDir,
      degradedReason: "git ref probe returned empty symbolic ref",
    };
  }
  if (rawSym.startsWith("refs/")) {
    return { gitRef: rawSym, refOk: true, commonGitDir };
  }
  if (rawSym === "HEAD" && headOk && liveHeadSha !== UNBORN_HEAD) {
    return { gitRef: `detached:${liveHeadSha}`, refOk: true, commonGitDir };
  }
  return {
    gitRef: fallbackGitRef,
    refOk: false,
    commonGitDir,
    degradedReason: "unable to verify live git ref",
  };
}

/**
 * Reads the nanosecond file birth identity (`ino:birthtimeNs`) of `.git/logs/<gitRef>` under
 * `commonGitDir`. Normal `git commit` appends in-place (preserving `ino` & `birthtimeNs`),
 * whereas `git branch -D && git checkout -b` unlinks and recreates the reflog file — catching
 * even same-second, same-HEAD, count=1 branch rebuilds (closes A:B-01).
 */
function readReflogFileBirthSignature(commonGitDir: string | null, gitRef: string): string | null {
  if (!commonGitDir || !gitRef.startsWith("refs/heads/")) {
    return null;
  }
  try {
    const logsRoot = realpathSync.native(resolve(commonGitDir, "logs"));
    // Verify zero symlink segments between logsRoot and gitRef (closes P0-1 path-safety check).
    const verifiedTarget = assertNoSymlinkSegments(logsRoot, gitRef);
    const st = lstatSync(verifiedTarget, { bigint: true });
    if (!st.isFile() || st.birthtimeNs <= 0n) {
      return null;
    }
    return `${st.ino.toString()}:${st.birthtimeNs.toString()}`;
  } catch {
    return null;
  }
}

/**
 * Same-name branch rebuild detector: hashes the OLDEST reflog line using `--date=unix`
 * `%H|%gd|%gs` (real reflog entry timestamp) plus nanosecond reflog file birth identity
 * (`ino:birthtimeNs`). Requires a valid nanosecond birth signature to mark lineage `available`
 * (otherwise degrades to `unavailable` -> `UNKNOWN`, never risking same-second false FRESH).
 */
function probeBranchReflogLineage(
  worktreePath: string,
  gitRef: string,
  commonGitDir: string | null,
  deadlineMs: number,
  reflogBudgetMs: number,
): GitOutcome<{
  readonly birth: string | null;
  readonly count: number | null;
  readonly status: BranchLineageStatus;
}> {
  if (!gitRef.startsWith("refs/heads/")) {
    return { value: { birth: null, count: null, status: "not_applicable" } };
  }
  // Isolate reflog traversal inside a bounded sub-budget slice so slow filesystems never
  // starve the subsequent `git status` and `git diff --staged` probes.
  const reflogDeadlineMs = Math.min(deadlineMs, performance.now() + reflogBudgetMs);
  const res = runSanitizedGitBuffer(
    worktreePath,
    ["log", "-g", "--date=unix", "--format=%H|%gd|%gs", gitRef, "--"],
    reflogDeadlineMs,
    RECOVERY_PROBE_REFLOG_MAX_BUFFER,
  );
  if ("failure" in res) {
    return {
      value: { birth: null, count: null, status: "unavailable" },
      ...(res.timedOut
        ? { degradedReason: "git reflog timed out" }
        : res.bufferExceeded
          ? { degradedReason: "git reflog output exceeded buffer limit" }
          : {}),
    };
  }
  const lines = res.stdout
    .toString("utf8")
    .split("\n")
    .filter((line) => REFLOG_LINE_RE.test(line));
  if (lines.length === 0) {
    return { value: { birth: null, count: null, status: "unavailable" } };
  }
  const oldest = lines[lines.length - 1]!.replace(/\r$/, "");
  const fileSig = readReflogFileBirthSignature(commonGitDir, gitRef);
  if (fileSig === null) {
    return { value: { birth: null, count: lines.length, status: "unavailable" } };
  }
  return {
    value: {
      birth: sha256HexOf(`${oldest}\0${fileSig}`),
      count: lines.length,
      status: "available",
    },
  };
}

function probeCheckpointHeadAncestor(
  worktreePath: string,
  checkpointHeadSha: string | null | undefined,
  liveHeadSha: string,
  deadlineMs: number,
): boolean | null {
  if (
    !isValidFullGitSha(checkpointHeadSha) ||
    liveHeadSha === UNBORN_HEAD ||
    checkpointHeadSha === liveHeadSha
  ) {
    return null;
  }
  const exit = runSanitizedGitExitCode(
    worktreePath,
    ["merge-base", "--is-ancestor", checkpointHeadSha!, liveHeadSha],
    deadlineMs,
  );
  return exit === 0 ? true : exit === 1 ? false : null;
}

interface DirtyPathItem {
  readonly path: string;
  readonly status: string;
  /** True only when this entry is the original source path of a Git rename (`R*:orig`). */
  readonly isRenameOrig: boolean;
}

interface DirtyStatusResult {
  readonly ok: boolean;
  readonly dirtyCount: number;
  readonly dirtyPathsSample: readonly string[];
  readonly sortedSafeItems: readonly DirtyPathItem[];
  readonly degradedReason?: string;
}

function probeDirtyStatus(
  worktreePath: string,
  deadlineMs: number,
  onDirtyStatusSample?: (sample: DirtyStatusRawSample) => void,
): DirtyStatusResult {
  const res = runSanitizedGitBuffer(
    worktreePath,
    ["status", "--porcelain=v1", "-z", "--untracked-files=all"],
    deadlineMs,
    RECOVERY_PROBE_STATUS_MAX_BUFFER,
  );
  if ("failure" in res) {
    onDirtyStatusSample?.({ ok: false, raw: null, failure: res.failure });
    return {
      ok: false,
      dirtyCount: 0,
      dirtyPathsSample: [],
      sortedSafeItems: [],
      degradedReason: `git status failed/timed out: ${res.failure}`,
    };
  }
  onDirtyStatusSample?.({ ok: true, raw: res.stdout });
  const parsed = parsePorcelainZ(res.stdout);
  const statusByRawPath = new Map<string, string>();
  const renameOrigRawPaths = new Set<string>();
  for (const entry of parsed) {
    const existing = statusByRawPath.get(entry.path);
    statusByRawPath.set(entry.path, existing ? `${existing},${entry.status}` : entry.status);
    if (entry.isOrig === true && entry.status.includes("R")) {
      renameOrigRawPaths.add(entry.path);
    }
  }
  const sortedSafeItems: DirtyPathItem[] = [];
  let skippedUnsafeCount = 0;
  for (const raw of [...statusByRawPath.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))) {
    // Reject non-UTF-8 replacement chars or literal backslashes so normalized path identity
    // always corresponds losslessly to the exact file reported by Git (H-03).
    if (raw.includes("\uFFFD") || raw.includes("\\")) {
      skippedUnsafeCount += 1;
      continue;
    }
    try {
      const normalized = normalizeTargetRelPath(raw, 0);
      if (normalized !== raw) {
        skippedUnsafeCount += 1;
        continue;
      }
      sortedSafeItems.push({
        path: normalized,
        status: statusByRawPath.get(raw)!,
        isRenameOrig: renameOrigRawPaths.has(raw),
      });
    } catch {
      // Unsafe/overlong paths never enter samples; mark degraded so we never claim FRESH blindly.
      skippedUnsafeCount += 1;
    }
  }
  const truncatedCount = Math.max(0, sortedSafeItems.length - RECOVERY_PROBE_MAX_FILES);
  const degradedNotes: string[] = [];
  if (truncatedCount > 0) {
    degradedNotes.push(`dirty file cap exceeded (+${truncatedCount} files)`);
  }
  if (skippedUnsafeCount > 0) {
    degradedNotes.push(`${skippedUnsafeCount} unsafe/non-lossless dirty path(s) skipped`);
  }
  return {
    ok: true,
    dirtyCount: statusByRawPath.size,
    dirtyPathsSample: sortedSafeItems.slice(0, RECOVERY_PROBE_MAX_DIRTY_PATH_SAMPLE).map((i) => i.path),
    sortedSafeItems: sortedSafeItems.slice(0, RECOVERY_PROBE_MAX_FILES),
    ...(degradedNotes.length > 0 ? { degradedReason: degradedNotes.join("; ") } : {}),
  };
}

/**
 * Content-level worktree fingerprint: HEAD + staged raw diff + per-path status, mode & content digests,
 * so "HEAD unchanged, dirty count unchanged, file content or mode edited" is always detected.
 * Regular files are hashed via `readSmallRegularBytesUnderRoot` (O_NOFOLLOW|O_NONBLOCK);
 * directories/submodules, permission/IO errors, or over-budget files degrade to `partial = true`.
 */
function computeContentEntries(
  worktreePath: string,
  sortedSafeItems: readonly DirtyPathItem[],
  deadlineMs: number,
): { readonly entries: readonly string[]; readonly degradedReason?: string } {
  const entries: string[] = [];
  let degradedReason: string | undefined;
  let budgetLeft = RECOVERY_PROBE_MAX_TOTAL_BYTES;
  for (const item of sortedSafeItems) {
    if (performance.now() >= deadlineMs) {
      degradedReason ??= "probe_timeout";
      break;
    }
    const { path: rel, status, isRenameOrig } = item;
    let stat: Stats;
    try {
      stat = lstatSync(join(worktreePath, rel));
    } catch (error) {
      const errCode = (error as NodeJS.ErrnoException)?.code;
      if (errCode === "ENOENT" && (status.includes("D") || isRenameOrig)) {
        entries.push(`${status}\0${rel}\0DELETED`);
      } else {
        degradedReason ??= `lstat degraded (${errCode ?? "ERR"} on ${safePathToken(rel)})`;
        entries.push(`${status}\0${rel}\0ERR:${errCode ?? "ERR"}`);
      }
      continue;
    }
    if (stat.isSymbolicLink()) {
      // Read raw OS bytes so non-UTF-8 symlink targets never collapse lossily (closes R2-H01).
      let targetDigest: string;
      try {
        const rawTarget = readlinkSync(join(worktreePath, rel), { encoding: "buffer" });
        targetDigest = createHash("sha256").update(rawTarget).digest("hex");
      } catch {
        targetDigest = "UNREADABLE_LINK";
        degradedReason ??= `symlink read degraded (${safePathToken(rel)})`;
      }
      entries.push(`${status}\0${rel}\0link:${targetDigest}`);
      continue;
    }
    if (stat.isDirectory()) {
      // Git directory/submodule entries cannot be proven unchanged from a bare "DIR" token (H-01).
      degradedReason ??= `directory/submodule content not hashed (${safePathToken(rel)})`;
      entries.push(`${status}\0${rel}\0DIR`);
      continue;
    }
    if (stat.isFile()) {
      const maxForFile = Math.min(RECOVERY_PROBE_MAX_FILE_BYTES, Math.max(0, budgetLeft));
      if (maxForFile > 0 || stat.size === 0) {
        try {
          const read = readSmallRegularBytesUnderRoot(worktreePath, rel, maxForFile, {
            allowEmpty: true,
          });
          budgetLeft = Math.max(0, budgetLeft - read.size);
          entries.push(`${status}\0${rel}\0${stat.mode}\0${read.contentSha256}`);
          continue;
        } catch (error) {
          const reason = error instanceof Error ? error.name : "ReadError";
          degradedReason ??= `content fingerprint degraded (${reason} on ${safePathToken(rel)})`;
        }
      } else {
        degradedReason ??= "content fingerprint degraded (byte budget exhausted)";
      }
    } else {
      degradedReason ??= `content fingerprint degraded (non-regular file ${safePathToken(rel)})`;
    }
    entries.push(`${status}\0${rel}\0meta:${stat.size}:${stat.mtimeMs}:${stat.mode}`);
  }
  return { entries, ...(degradedReason !== undefined ? { degradedReason } : {}) };
}

/**
 * 100% read-only live worktree probe with an end-to-end monotonic deadline across all git
 * subprocesses. Every failure degrades into `partial = true` + a sanitized `degradedReason`.
 */
export function probeWorktreeRecoveryFingerprint(
  worktreePath: string,
  gitRef: string,
  options: RecoveryProbeOptions = {},
): LiveWorktreeProbe {
  const timeoutMs = options.timeoutMs ?? RECOVERY_PROBE_DEFAULT_TIMEOUT_MS;
  const deadlineMs = options.deadlineMs ?? performance.now() + timeoutMs;
  const degradedParts: string[] = [];

  const headOutcome = probeGitHeadSha(worktreePath, deadlineMs);
  if (headOutcome.degradedReason) {
    degradedParts.push(headOutcome.degradedReason);
  }
  const gitHeadSha = headOutcome.value;

  const refOutcome = probeLiveGitRefAndCommonDir(
    worktreePath,
    gitRef,
    gitHeadSha,
    headOutcome.ok,
    deadlineMs,
  );
  if (refOutcome.degradedReason) {
    degradedParts.push(refOutcome.degradedReason);
  }
  const liveGitRef = refOutcome.gitRef;
  if (sanitizeTerminalInline(liveGitRef) !== liveGitRef) {
    degradedParts.push("unsafe git ref characters");
  }

  const reflogBudgetMs = options.reflogBudgetMs ?? RECOVERY_PROBE_REFLOG_BUDGET_MS;
  const reflogOutcome = probeBranchReflogLineage(
    worktreePath,
    liveGitRef,
    refOutcome.commonGitDir,
    deadlineMs,
    reflogBudgetMs,
  );
  if (reflogOutcome.degradedReason) {
    degradedParts.push(reflogOutcome.degradedReason);
  }

  const isCheckpointHeadAncestor = probeCheckpointHeadAncestor(
    worktreePath,
    options.checkpointHeadSha ?? null,
    gitHeadSha,
    deadlineMs,
  );

  const status = probeDirtyStatus(worktreePath, deadlineMs, options.onDirtyStatusSample);
  if (status.degradedReason) {
    degradedParts.push(status.degradedReason);
  }

  let stagedDiffDigest = "";
  const stagedRes = runSanitizedGitBuffer(
    worktreePath,
    ["diff", "--no-ext-diff", "--no-color", "--raw", "--no-abbrev", "-z", "--staged"],
    deadlineMs,
    RECOVERY_PROBE_STATUS_MAX_BUFFER,
  );
  if ("stdout" in stagedRes) {
    stagedDiffDigest = createHash("sha256").update(stagedRes.stdout).digest("hex");
  } else {
    degradedParts.push(`git diff --staged failed/timed out: ${stagedRes.failure}`);
  }

  const content = computeContentEntries(worktreePath, status.sortedSafeItems, deadlineMs);
  if (content.degradedReason) {
    degradedParts.push(content.degradedReason);
  }

  // Post-sample verification: confirm branch ref and HEAD did not change mid-probe (closes R2-H02).
  let finalRefOk = refOutcome.refOk;
  if (finalRefOk && headOutcome.ok) {
    const postHead = probeGitHeadSha(worktreePath, deadlineMs);
    const postRef = probeLiveGitRefAndCommonDir(
      worktreePath,
      liveGitRef,
      postHead.value,
      postHead.ok,
      deadlineMs,
    );
    if (
      !postHead.ok ||
      !postRef.refOk ||
      postHead.value !== gitHeadSha ||
      postRef.gitRef !== liveGitRef
    ) {
      finalRefOk = false;
      degradedParts.push("worktree_mutated_during_probe");
    }
  }

  const worktreeFingerprint = sha256HexOf(
    stableJson({
      gitRef: liveGitRef,
      gitHeadSha,
      stagedDiffDigest,
      entries: content.entries,
    }),
  );

  const partial = degradedParts.length > 0;
  const sanitizedDegraded =
    degradedParts.length > 0 ? sanitizeDegradedMessage(degradedParts.join("; ")) : undefined;
  return {
    gitRef: liveGitRef,
    refOk: finalRefOk,
    gitHeadSha,
    headOk: headOutcome.ok,
    statusOk: status.ok,
    branchReflogBirth: reflogOutcome.value.birth,
    branchReflogCount: reflogOutcome.value.count,
    branchLineageStatus: reflogOutcome.value.status,
    dirtyCount: status.dirtyCount,
    dirtyPathsSample: status.dirtyPathsSample,
    stagedDiffDigest,
    worktreeFingerprint,
    isCheckpointHeadAncestor,
    partial,
    ...(sanitizedDegraded !== undefined ? { degradedReason: sanitizedDegraded } : {}),
  };
}

function safeInline(value: string, maxChars: number): string {
  const cleaned = sanitizeTerminalInline(value);
  return cleaned.length > maxChars ? `${cleaned.slice(0, maxChars)}…` : cleaned;
}

function safePathToken(value: string): string {
  if (scanTextForSecrets(value).length > 0) {
    return "[REDACTED_PATH]";
  }
  return safeInline(value, 80);
}

function shortSha(sha: string): string {
  return sha === UNBORN_HEAD ? UNBORN_HEAD : safeInline(sha.slice(0, 12), 12);
}

function collectInProgressVerifyDigest(
  tasks: readonly TaskRecord[],
  liveHeadSha: string,
): { readonly inProgressIds: readonly string[]; readonly lastVerifyText: string } {
  const inProgressIds = tasks
    .filter((t) => t.status === "in_progress")
    .map((t) => safeInline(t.taskId, 40));
  let newest: { readonly taskId: string; readonly passed: boolean; readonly gitHeadSha: string; readonly verifiedAt: string } | null = null;
  for (const task of tasks) {
    if (task.status !== "in_progress" || !task.verificationEvidenceJson) {
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(task.verificationEvidenceJson);
      if (!parsed || typeof parsed !== "object") {
        continue;
      }
      if (!("verifiedAt" in parsed) || !("passed" in parsed)) {
        continue;
      }
      const verifiedAt = parsed.verifiedAt;
      const passed = parsed.passed;
      if (typeof verifiedAt !== "string" || typeof passed !== "boolean") {
        continue;
      }
      const gitHeadSha = "gitHeadSha" in parsed ? parsed.gitHeadSha : "";
      if (
        newest === null ||
        Date.parse(verifiedAt) > Date.parse(newest.verifiedAt)
      ) {
        newest = {
          taskId: task.taskId,
          passed,
          gitHeadSha: typeof gitHeadSha === "string" ? gitHeadSha : "",
          verifiedAt,
        };
      }
    } catch {
      // Corrupt evidence never blocks the read-only recovery view.
    }
  }
  if (newest === null) {
    return { inProgressIds, lastVerifyText: "" };
  }
  const headMatch = newest.gitHeadSha !== "" && newest.gitHeadSha === liveHeadSha;
  return {
    inProgressIds,
    lastVerifyText: `; last_verify=${safeInline(newest.taskId, 40)}:${
      newest.passed ? "passed" : "failed"
    } head_match_only=${headMatch ? "true" : "false"}`,
  };
}

/**
 * Pure freshness + three-column (Previously Stated / Currently Provable / Unknown)
 * recovery view compiler. Deterministic in its inputs only; zero I/O; zero LLM (NO-04).
 */
export function evaluateRecoverySnapshot(args: {
  readonly scope: ScopeRecord;
  readonly tasks: readonly TaskRecord[];
  readonly activeHandoff: HandoffRecord | null;
  readonly checkpoint: RecoveryCheckpointRecord | null;
  readonly latestScopeCapsule: CapsuleRecord | null;
  readonly liveProbe: LiveWorktreeProbe;
}): PrimeRecoverySnapshot {
  const { checkpoint, latestScopeCapsule, liveProbe } = args;
  const staleReasons: RecoveryStaleReason[] = [];
  const unknownParts: string[] = [];
  const headOk = liveProbe.headOk ?? (liveProbe.gitHeadSha !== UNBORN_HEAD);
  const statusOk = liveProbe.statusOk ?? (liveProbe.degradedReason === undefined);
  const isNormalBranch = liveProbe.gitRef.startsWith("refs/heads/");
  const reflogUnavailable =
    isNormalBranch &&
    checkpoint !== null &&
    (checkpoint.branchReflogBirth === null ||
      liveProbe.branchReflogBirth === null ||
      liveProbe.branchLineageStatus === "unavailable");

  if (liveProbe.refOk !== false && liveProbe.gitRef !== args.scope.gitRef) {
    staleReasons.push("git_ref_changed");
  }

  if (checkpoint) {
    if (checkpoint.gitRef !== liveProbe.gitRef && !staleReasons.includes("git_ref_changed")) {
      staleReasons.push("git_ref_changed");
    }
    const branchRecreated =
      (checkpoint.branchReflogBirth !== null &&
        liveProbe.branchReflogBirth !== null &&
        checkpoint.branchReflogBirth !== liveProbe.branchReflogBirth) ||
      (checkpoint.branchReflogCount !== null &&
        liveProbe.branchReflogCount !== null &&
        liveProbe.branchReflogCount < checkpoint.branchReflogCount);
    if (branchRecreated) {
      staleReasons.push("branch_recreated");
    }
    if (headOk && checkpoint.gitHeadSha !== liveProbe.gitHeadSha) {
      staleReasons.push(liveProbe.isCheckpointHeadAncestor === false ? "head_rewritten" : "head_advanced");
    }
    if (statusOk && checkpoint.dirtyCount !== liveProbe.dirtyCount) {
      staleReasons.push("dirty_count_changed");
    }
    if (!liveProbe.partial && !liveProbe.degradedReason && checkpoint.worktreeFingerprint !== liveProbe.worktreeFingerprint) {
      staleReasons.push("content_fingerprint_changed");
    }
  } else if (latestScopeCapsule) {
    if (
      (headOk && latestScopeCapsule.gitHeadSha !== liveProbe.gitHeadSha) ||
      (statusOk && latestScopeCapsule.gitDirtyCount !== liveProbe.dirtyCount)
    ) {
      staleReasons.push("capsule_git_drift");
    }
  }

  const probeDegraded = liveProbe.degradedReason !== undefined || liveProbe.partial;
  const checkpointDegraded = checkpoint?.degradedReason != null || checkpoint?.partial === true;

  let freshness: RecoveryFreshness;
  let unknownReason: string | undefined;
  if (staleReasons.length > 0) {
    freshness = "STALE";
  } else if (probeDegraded) {
    freshness = "UNKNOWN";
    unknownReason = "probe_degraded";
  } else if (checkpoint === null) {
    freshness = "UNKNOWN";
    unknownReason = "no_checkpoint";
  } else if (checkpointDegraded) {
    freshness = "UNKNOWN";
    unknownReason = "checkpoint_partial";
  } else if (reflogUnavailable) {
    freshness = "UNKNOWN";
    unknownReason = "reflog_unavailable";
  } else {
    freshness = "FRESH";
  }

  if (checkpoint === null && staleReasons.length === 0) {
    unknownParts.push("no checkpoint recorded yet");
  }
  if (probeDegraded) {
    unknownParts.push(
      `probe_degraded${liveProbe.degradedReason ? ` (${safeInline(liveProbe.degradedReason, 80)})` : ""}`,
    );
  }
  if (checkpointDegraded && freshness === "UNKNOWN") {
    unknownParts.push(
      `checkpoint_partial${checkpoint?.degradedReason ? ` (${safeInline(checkpoint.degradedReason, 80)})` : ""}`,
    );
  }
  if (staleReasons.length > 0) {
    unknownParts.push(`unverified changes since checkpoint (${staleReasons.join(", ")})`);
  }
  if (reflogUnavailable) {
    unknownParts.push("branch reflog unavailable");
  }
  const verifyDigest = collectInProgressVerifyDigest(args.tasks, liveProbe.gitHeadSha);
  if (
    verifyDigest.inProgressIds.length > 0 &&
    (verifyDigest.lastVerifyText === "" || verifyDigest.lastVerifyText.includes("head_match_only=false"))
  ) {
    unknownParts.push("in-progress task lacks current-tree verification");
  }
  unknownParts.push("external runtime state outside git & SQLite");

  // previously_stated: pointer summary, never handoff body text.
  const previouslyStatedParts: string[] = [];
  const handoffId = args.activeHandoff?.handoffId ?? checkpoint?.activeHandoffId ?? null;
  previouslyStatedParts.push(`handoff=${handoffId ? safeInline(handoffId, 40) : "-"}`);
  if (checkpoint) {
    previouslyStatedParts.push(
      `checkpoint=${safeInline(checkpoint.triggerSource, 24)} (head=${shortSha(checkpoint.gitHeadSha)}, dirty=${checkpoint.dirtyCount}, fp=${shortSha(checkpoint.worktreeFingerprint)})`,
    );
  } else if (latestScopeCapsule) {
    previouslyStatedParts.push(
      `capsule=${safeInline(latestScopeCapsule.capsuleId, 40)} (head=${shortSha(latestScopeCapsule.gitHeadSha)}, dirty=${latestScopeCapsule.gitDirtyCount})`,
    );
  } else {
    previouslyStatedParts.push("checkpoint=(none)");
  }

  const topPaths = liveProbe.dirtyPathsSample
    .slice(0, 5)
    .map((p) => safePathToken(p))
    .join(", ");
  const dirtyText = !statusOk
    ? "dirty=unknown"
    : liveProbe.dirtyCount > 0
      ? `dirty=${liveProbe.dirtyCount} [${topPaths}]`
      : "dirty=0";
  const headText = !headOk ? "head=unknown" : `head=${shortSha(liveProbe.gitHeadSha)}`;
  const inProgressText =
    verifyDigest.inProgressIds.length > 0
      ? `in_progress=[${verifyDigest.inProgressIds.join(",")}]${verifyDigest.lastVerifyText}`
      : "in_progress=none";
  const safeGitRef =
    scanTextForSecrets(liveProbe.gitRef).length > 0
      ? "[REDACTED_REF]"
      : safeInline(liveProbe.gitRef, 60);
  const currentlyProvableParts = [
    `ref=${safeGitRef}`,
    headText,
    dirtyText,
    `fp=${shortSha(liveProbe.worktreeFingerprint)}`,
    inProgressText,
  ];

  const compose = (parts: readonly string[]): string => {
    const line = parts.join("; ");
    const findings = scanFieldsForSecrets({ recovery_line: line });
    if (findings.length === 0) {
      return line;
    }
    return "[REDACTED: secret-like content detected in recovery view]";
  };

  const safeDegraded =
    liveProbe.degradedReason !== undefined ? sanitizeDegradedMessage(liveProbe.degradedReason) : undefined;

  return {
    freshness,
    staleReasons,
    ...(unknownReason !== undefined ? { unknownReason } : {}),
    previouslyStated: compose(previouslyStatedParts),
    currentlyProvable: compose(currentlyProvableParts),
    unknown: compose(unknownParts),
    liveFingerprint: liveProbe.worktreeFingerprint,
    liveGitRef: safeGitRef,
    liveGitHeadSha: liveProbe.gitHeadSha,
    liveDirtyCount: liveProbe.dirtyCount,
    ...(safeDegraded !== undefined ? { degradedReason: safeDegraded } : {}),
  };
}
