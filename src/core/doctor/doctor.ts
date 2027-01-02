import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, opendirSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { sanitizeTerminalInline, scanTextForSecrets } from "../../security/index.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import { AgentCarryStore, estimateBilingualTokens } from "../db/state-store.js";
import { inspectStaleProjectIndexExports } from "../prime/export-index.js";
import { buildSanitizedGitEnv, resolveGitContext } from "../scope/git-scope.js";
import {
  ScopeNotInitializedError,
  resolveAgentCarryHome,
  resolveBoundScope,
  resolveLocalProjectBinding,
} from "../scope/init.js";
import {
  isPathInsideRoot,
  readSmallRegularBytesUnderRoot,
  readSmallRegularFileNoFollow,
} from "../scope/path-safety.js";
import { LEGACY_BUNDLED_SKILL_SHA256S, sha256NormalizedSkillText } from "../scope/skill-digests.js";
import {
  inspectConcurrentMemorySources,
  validateClaudeMemoryProjectDir,
} from "./memory-coexistence.js";

const MAX_DOCTOR_READ_BYTES = 512 * 1024;
const MAX_RULE_DIR_FILES = 64;
const MAX_RULE_DIR_SCAN_ENTRIES = 512;
const MAX_RULE_SOURCES_TOTAL_BYTES = 2 * 1024 * 1024;
const MAX_DUPLICATE_SCAN_LINES_PER_SOURCE = 2000;
const MAX_DUPLICATE_UNIQUE_LINES = 10_000;
const ALWAYS_LOADED_RULE_BUDGET_WARN_TOKENS = 4000;
const DUPLICATE_RULE_MIN_LINE_LEN = 40;
const DUPLICATE_RULE_MIN_COUNT = 3;
const UNSAFE_FILENAME_CONTROL_RE =
  /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\u061c\ufeff]/;
const GIT_DOCTOR_TIMEOUT_MS = 5000;
const MD_LINK_RE = /\[[^\]]+\]\(([^)\s]+)\)/g;
const LOCKFILES: readonly { readonly file: string; readonly manager: string }[] = [
  { file: "package-lock.json", manager: "npm" },
  { file: "pnpm-lock.yaml", manager: "pnpm" },
  { file: "yarn.lock", manager: "yarn" },
  { file: "bun.lockb", manager: "bun" },
  { file: "bun.lock", manager: "bun" },
];

export type DoctorSeverity = "error" | "warn" | "info";

export interface DoctorFinding {
  readonly ruleId: string;
  readonly severity: DoctorSeverity;
  readonly title: string;
  readonly detail: string;
  readonly path?: string;
  readonly remediation?: string;
}

export interface WorkspaceRepoStatus {
  readonly name: string;
  readonly path: string;
  readonly branch: string;
  readonly dirtyCount: number | null;
  readonly ahead: number | null;
  readonly behind: number | null;
  readonly hasUpstream: boolean;
}

export type InstructionSourceScope = "repo" | "global";
export type InstructionSourceLoadMode = "always_loaded" | "scoped_or_conditional";

export interface InstructionSourceEntry {
  readonly path: string;
  readonly relativePath: string;
  readonly scope: InstructionSourceScope;
  readonly host: string;
  readonly loadMode: InstructionSourceLoadMode;
  readonly lineCount: number;
  readonly estimatedTokens: number;
  readonly referencesAgentCarry: boolean;
  readonly referencesAgentsMd: boolean;
}

export interface RuleSourcesSummary {
  readonly sources: readonly InstructionSourceEntry[];
  readonly alwaysLoadedCount: number;
  readonly alwaysLoadedTokens: number;
  readonly scopedCount: number;
  readonly scopedTokens: number;
  readonly totalTokens: number;
  readonly truncated?: boolean;
}

export interface DoctorRuntimeInfo {
  readonly nodeVersion: string;
  readonly nodeSupported: boolean;
  readonly gitVersion: string | null;
  readonly gitSupported: boolean;
  readonly platform: string;
  readonly arch: string;
}

export interface DoctorStateHealth {
  readonly stateDbPath: string | null;
  readonly stateDbBytes: number | null;
  readonly backupDir: string | null;
  readonly backupCount: number;
  readonly latestBackupAt: string | null;
  readonly backupScanTruncated?: boolean;
}

export interface DoctorReport {
  readonly cwd: string;
  readonly repoRoot: string | null;
  readonly initialized: boolean;
  readonly projectId: string | null;
  readonly workspaceDir: string | null;
  readonly workspaceRepos: readonly WorkspaceRepoStatus[];
  readonly runtime: DoctorRuntimeInfo;
  readonly stateHealth: DoctorStateHealth;
  readonly ruleSources: RuleSourcesSummary;
  readonly findings: readonly DoctorFinding[];
  readonly errorCount: number;
  readonly warnCount: number;
  readonly infoCount: number;
  readonly ok: boolean;
}

const MIN_NODE_MAJOR = 24;
const MIN_GIT_MAJOR = 2;
const MIN_GIT_MINOR = 31;

export function parseGitVersionString(raw: string): string | null {
  const cleaned = sanitizeTerminalInline(raw);
  const match = /\b(\d+\.\d+(?:\.\d+)?)\b/.exec(cleaned);
  return match ? match[1]! : null;
}

export function isGitVersionSupported(version: string | null): boolean {
  if (!version) {
    return false;
  }
  const parts = version.split(".").map((segment) => Number(segment));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  if (!Number.isFinite(major) || !Number.isFinite(minor)) {
    return false;
  }
  return major > MIN_GIT_MAJOR || (major === MIN_GIT_MAJOR && minor >= MIN_GIT_MINOR);
}

function probeDoctorRuntime(): DoctorRuntimeInfo {
  const nodeVersion = process.version;
  const nodeMajor = Number(/^v?(\d+)/.exec(nodeVersion)?.[1] ?? 0);
  const nodeSupported = Number.isFinite(nodeMajor) && nodeMajor >= MIN_NODE_MAJOR;

  let gitVersion: string | null = null;
  try {
    const out = execFileSync("git", ["--version"], {
      encoding: "utf8",
      timeout: 3000,
      stdio: ["ignore", "pipe", "ignore"],
      env: buildSanitizedGitEnv(),
    });
    gitVersion = parseGitVersionString(out);
  } catch {
    gitVersion = null;
  }

  return {
    nodeVersion,
    nodeSupported,
    gitVersion,
    gitSupported: isGitVersionSupported(gitVersion),
    platform: process.platform,
    arch: process.arch,
  };
}

const MAX_BACKUP_DIR_SCAN_ENTRIES = 512;

function probeDoctorStateHealth(
  boundDbPath: string | null,
  projectId: string | null,
  homeDir?: string,
): DoctorStateHealth {
  let stateDbBytes: number | null = null;
  if (boundDbPath) {
    try {
      const lst = lstatSync(boundDbPath);
      if (lst.isFile() && !lst.isSymbolicLink()) {
        stateDbBytes = lst.size;
      }
    } catch {
      stateDbBytes = null;
    }
  }
  if (!projectId) {
    return {
      stateDbPath: boundDbPath,
      stateDbBytes,
      backupDir: null,
      backupCount: 0,
      latestBackupAt: null,
    };
  }
  const acHome = resolveAgentCarryHome(homeDir);
  const backupsRoot = join(acHome, "backups");
  const backupDir = join(backupsRoot, projectId);
  try {
    // Reject symlinks on both `backups/` and `backups/<projectId>/` (strictly read-only).
    const rootLst = lstatSync(backupsRoot);
    if (!rootLst.isDirectory() || rootLst.isSymbolicLink()) {
      return { stateDbPath: boundDbPath, stateDbBytes, backupDir, backupCount: 0, latestBackupAt: null };
    }
    const dirLst = lstatSync(backupDir);
    if (!dirLst.isDirectory() || dirLst.isSymbolicLink()) {
      return { stateDbPath: boundDbPath, stateDbBytes, backupDir, backupCount: 0, latestBackupAt: null };
    }
  } catch {
    return { stateDbPath: boundDbPath, stateDbBytes, backupDir, backupCount: 0, latestBackupAt: null };
  }

  let backupCount = 0;
  let latestMtimeMs = -1;
  let backupScanTruncated = false;
  let dirHandle: ReturnType<typeof opendirSync> | null = null;
  try {
    dirHandle = opendirSync(backupDir);
    let scanned = 0;
    let entry = dirHandle.readSync();
    while (entry !== null) {
      scanned += 1;
      if (scanned > MAX_BACKUP_DIR_SCAN_ENTRIES) {
        backupScanTruncated = true;
        break;
      }
      if (entry.name.endsWith(".db") && !UNSAFE_FILENAME_CONTROL_RE.test(entry.name)) {
        const dbCandidate = join(backupDir, entry.name);
        const manifestCandidate = `${dbCandidate}.manifest.json`;
        try {
          const dbLst = lstatSync(dbCandidate);
          const mfLst = lstatSync(manifestCandidate);
          if (
            dbLst.isFile() &&
            !dbLst.isSymbolicLink() &&
            mfLst.isFile() &&
            !mfLst.isSymbolicLink()
          ) {
            backupCount += 1;
            if (dbLst.mtimeMs > latestMtimeMs) {
              latestMtimeMs = dbLst.mtimeMs;
            }
          }
        } catch {
          // Ignore unpaired or unreadable entries.
        }
      }
      entry = dirHandle.readSync();
    }
  } catch {
    // Strictly read-only diagnostic fallback.
  } finally {
    try {
      dirHandle?.closeSync();
    } catch {
      // Ignore close error.
    }
  }

  return {
    stateDbPath: boundDbPath,
    stateDbBytes,
    backupDir,
    backupCount,
    latestBackupAt: latestMtimeMs >= 0 ? new Date(latestMtimeMs).toISOString() : null,
    ...(backupScanTruncated ? { backupScanTruncated: true } : {}),
  };
}

export interface RunDoctorOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly workspaceDir?: string;
  /** Optional override for L0 global host config files scanned by DOC-01 / WS-03. */
  readonly globalConfigPaths?: readonly string[];
  /** Set true to skip scanning default ~/.claude, ~/.codex, ~/.gemini files and host memory dirs. */
  readonly skipDefaultGlobalConfigs?: boolean;
  /** Opt-in single safe Claude project directory segment under ~/.claude/projects/<dir>/memory/MEMORY.md for DOC-07. */
  readonly claudeMemoryProjectDir?: string;
  /** Internal/test-only host home directory override for DOC-07 Claude memory probing (never a CLI flag). */
  readonly memoryHostHome?: string;
}

function readSmallExternalFileSafeDetailed(
  filePath: string,
): { readonly content: string | null; readonly tooLarge: boolean } {
  try {
    return {
      content: readSmallRegularFileNoFollow(filePath, MAX_DOCTOR_READ_BYTES),
      tooLarge: false,
    };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return { content: null, tooLarge: code === "FILE_TOO_LARGE" };
  }
}

function stripMarkdownCodeBlocks(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const out: string[] = [];
  let inFence = false;
  let fenceChar = "";
  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      continue;
    }
    if (!inFence) {
      out.push(line.replace(/`[^`]*`/g, ""));
    }
  }
  return out.join("\n");
}

function readRepoFileSafeDetailed(
  repoRoot: string,
  relPath: string,
): { readonly content: string | null; readonly tooLarge: boolean } {
  try {
    const res = readSmallRegularBytesUnderRoot(repoRoot, relPath, MAX_DOCTOR_READ_BYTES);
    return { content: res ? res.bytes.toString("utf8") : null, tooLarge: false };
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    return { content: null, tooLarge: code === "FILE_TOO_LARGE" };
  }
}

function readRepoFileSafe(repoRoot: string, relPath: string): string | null {
  return readRepoFileSafeDetailed(repoRoot, relPath).content;
}

const GIT_DOCTOR_SMALL_MAX_BUFFER = 64 * 1024;
const GIT_DOCTOR_STATUS_MAX_BUFFER = 32 * 1024 * 1024;

function runReadOnlyGit(
  cwd: string,
  args: readonly string[],
  maxBuffer = GIT_DOCTOR_SMALL_MAX_BUFFER,
): string | null {
  try {
    return execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", ...args], {
      cwd,
      encoding: "utf8",
      env: buildSanitizedGitEnv(),
      timeout: GIT_DOCTOR_TIMEOUT_MS,
      killSignal: "SIGKILL",
      maxBuffer,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  } catch {
    return null;
  }
}

function probeWorkspaceRepos(
  workspaceDir: string,
  findings: DoctorFinding[],
): WorkspaceRepoStatus[] {
  const absWorkspace = resolve(workspaceDir);
  if (!existsSync(absWorkspace)) {
    findings.push({
      ruleId: "WS-01",
      severity: "error",
      title: "Workspace directory does not exist",
      detail: `Path "${absWorkspace}" was not found.`,
      path: absWorkspace,
    });
    return [];
  }
  let stat;
  try {
    stat = lstatSync(absWorkspace);
  } catch (error) {
    findings.push({
      ruleId: "WS-01",
      severity: "error",
      title: "Cannot stat workspace directory",
      detail: error instanceof Error ? error.message : String(error),
      path: absWorkspace,
    });
    return [];
  }
  if (!stat.isDirectory()) {
    findings.push({
      ruleId: "WS-01",
      severity: "error",
      title: "Workspace path is not a directory",
      detail: `Expected directory at "${absWorkspace}".`,
      path: absWorkspace,
    });
    return [];
  }
  const entries = readdirSync(absWorkspace, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const repos: WorkspaceRepoStatus[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith(".")) {
      continue;
    }
    const candidate = join(absWorkspace, entry.name);
    if (!existsSync(join(candidate, ".git"))) {
      continue;
    }
    const branch =
      runReadOnlyGit(candidate, ["rev-parse", "--abbrev-ref", "HEAD"]) ?? "UNKNOWN";
    const statusRaw = runReadOnlyGit(
      candidate,
      ["status", "--porcelain=v1"],
      GIT_DOCTOR_STATUS_MAX_BUFFER,
    );
    if (statusRaw === null) {
      findings.push({
        ruleId: "WS-01",
        severity: "error",
        title: `Workspace repo "${entry.name}" git status probe failed`,
        detail: `Could not read git status for "${candidate}" (dirty state unknown).`,
        path: candidate,
      });
    }
    const dirtyCount: number | null =
      statusRaw === null
        ? null
        : statusRaw.length > 0
          ? statusRaw.split(/\r?\n/).filter((l) => l.length > 0).length
          : 0;
    const revCounts = runReadOnlyGit(candidate, [
      "rev-list",
      "--left-right",
      "--count",
      "HEAD...@{u}",
    ]);
    let ahead: number | null = null;
    let behind: number | null = null;
    let hasUpstream = false;
    if (revCounts) {
      const parts = revCounts.split(/\s+/);
      if (parts.length === 2) {
        ahead = Number.parseInt(parts[0]!, 10);
        behind = Number.parseInt(parts[1]!, 10);
        hasUpstream = Number.isFinite(ahead) && Number.isFinite(behind);
      }
    }
    repos.push({
      name: entry.name,
      path: candidate,
      branch,
      dirtyCount,
      ahead,
      behind,
      hasUpstream,
    });
  }
  return repos;
}

const DEFAULT_GLOBAL_CONFIG_SPECS: readonly (readonly string[])[] = [
  [".agents", "AGENTS.md"],
  [".claude", "CLAUDE.md"],
  [".codex", "AGENTS.md"],
  [".gemini", "GEMINI.md"],
];

function resolveRegularFileUnderNoSymlinkSegments(
  baseDir: string,
  segments: readonly string[],
): string | null {
  let currentPath = baseDir;
  for (let i = 0; i < segments.length; i += 1) {
    currentPath = join(currentPath, segments[i]!);
    try {
      const st = lstatSync(currentPath);
      if (st.isSymbolicLink()) {
        return null;
      }
      const isLeaf = i === segments.length - 1;
      if (isLeaf ? !st.isFile() : !st.isDirectory()) {
        return null;
      }
    } catch {
      return null;
    }
  }
  return currentPath;
}

function getDefaultGlobalConfigPaths(homeBase = homedir()): string[] {
  // Check every path segment with lstat so symlinked host directories (e.g. ~/.claude -> outside)
  // and leaf symlinks are rejected before read; do not pre-read realpath-dedup candidates (M-06).
  // Oversized regular files remain eligible so readSmallExternalFileSafeDetailed can disclose truncation.
  const safePaths: string[] = [];
  for (const segments of DEFAULT_GLOBAL_CONFIG_SPECS) {
    const resolvedPath = resolveRegularFileUnderNoSymlinkSegments(homeBase, segments);
    if (resolvedPath !== null) {
      safePaths.push(resolvedPath);
    }
  }
  return safePaths;
}

function inferGlobalInstructionHost(filePath: string): string {
  const normalized = filePath.replace(/\\/g, "/").toLowerCase();
  if (normalized.includes("/.claude/")) return "claude-code";
  if (normalized.includes("/.codex/")) return "codex-cli";
  if (normalized.includes("/.gemini/")) return "gemini-cli";
  if (normalized.includes("/.agents/")) return "shared";
  return "global";
}

function stripManagedBridgeBlocksLinear(markdown: string): string {
  // Linear single-pass scan prevents O(n^2) regex backtracking when start markers lack closing end markers.
  const len = markdown.length;
  let out = "";
  let pos = 0;
  while (pos < len) {
    const commentStart = markdown.indexOf("<!--", pos);
    if (commentStart === -1) {
      out += markdown.slice(pos);
      break;
    }
    const commentEnd = markdown.indexOf("-->", commentStart + 4);
    if (commentEnd === -1) {
      out += markdown.slice(pos);
      break;
    }
    const tagBody = markdown.slice(commentStart + 4, commentEnd).trim().toLowerCase();
    if (tagBody !== "agentcarry:bridge:start") {
      out += markdown.slice(pos, commentEnd + 3);
      pos = commentEnd + 3;
      continue;
    }
    out += markdown.slice(pos, commentStart);
    let searchPos = commentEnd + 3;
    let matchedEndClose = -1;
    while (searchPos < len) {
      const nextStart = markdown.indexOf("<!--", searchPos);
      if (nextStart === -1) {
        break;
      }
      const nextEnd = markdown.indexOf("-->", nextStart + 4);
      if (nextEnd === -1) {
        break;
      }
      const nextBody = markdown.slice(nextStart + 4, nextEnd).trim().toLowerCase();
      if (nextBody === "agentcarry:bridge:end") {
        matchedEndClose = nextEnd + 3;
        break;
      }
      searchPos = nextEnd + 3;
    }
    if (matchedEndClose === -1) {
      // No closing marker exists in the rest of the file; emit remainder once and stop scanning.
      out += markdown.slice(commentStart);
      break;
    }
    pos = matchedEndClose;
  }
  return out;
}

function stripManagedBridgeAndCodeBlocks(markdown: string): string {
  return stripMarkdownCodeBlocks(stripManagedBridgeBlocksLinear(markdown));
}

function extractNormalizedSubstantiveRuleLines(markdown: string): Set<string> {
  const stripped = stripManagedBridgeAndCodeBlocks(markdown);
  const out = new Set<string>();
  for (const rawLine of stripped.replace(/\r\n/g, "\n").split("\n")) {
    const cleaned = rawLine
      .replace(/^\s*(?:[-*+]\s+|\d+[.)]\s+|#+\s+|>\s*)+/, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();
    if (cleaned.length < DUPLICATE_RULE_MIN_LINE_LEN) {
      continue;
    }
    if (/^[-|:=_]{5,}$/.test(cleaned) || /^https?:\/\/\S+$/.test(cleaned)) {
      continue;
    }
    out.add(cleaned);
    if (out.size >= MAX_DUPLICATE_SCAN_LINES_PER_SOURCE) {
      break;
    }
  }
  return out;
}

function collectScopedRuleFilesUnderRepo(
  repoRoot: string,
  relDir: string,
  ext: ".mdc" | ".md",
  host: string,
  budget: { remainingBytes: number; truncated: boolean; skippedDirs: string[] },
): Array<{ readonly entry: InstructionSourceEntry; readonly content: string }> {
  const dirAbs = join(repoRoot, relDir);
  let dirStat;
  try {
    dirStat = lstatSync(dirAbs);
  } catch {
    return [];
  }
  if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
    return [];
  }
  const names: string[] = [];
  let dirScanOverflow = false;
  let dir;
  try {
    dir = opendirSync(dirAbs);
  } catch {
    return [];
  }
  try {
    let scanned = 0;
    while (true) {
      const dirent = dir.readSync();
      if (!dirent) {
        break;
      }
      scanned += 1;
      if (scanned > MAX_RULE_DIR_SCAN_ENTRIES) {
        dirScanOverflow = true;
        break;
      }
      const name = dirent.name;
      if (!name.toLowerCase().endsWith(ext) || UNSAFE_FILENAME_CONTROL_RE.test(name)) {
        continue;
      }
      names.push(name);
    }
  } catch {
    return [];
  } finally {
    try {
      dir.closeSync();
    } catch {
      // Ignore close error.
    }
  }
  if (dirScanOverflow) {
    // Do not emit a readdir-order-dependent partial subset when the hard scan cap is exceeded.
    budget.truncated = true;
    budget.skippedDirs.push(relDir);
    return [];
  }
  // Sort deterministically by code unit across filesystems before enforcing the per-directory file cap.
  names.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  let selectedNames = names;
  if (names.length > MAX_RULE_DIR_FILES) {
    budget.truncated = true;
    selectedNames = names.slice(0, MAX_RULE_DIR_FILES);
  }
  const results: Array<{ readonly entry: InstructionSourceEntry; readonly content: string }> = [];
  for (const name of selectedNames) {
    if (budget.remainingBytes <= 0) {
      budget.truncated = true;
      break;
    }
    const relPath = `${relDir}/${name}`;
    const readRes = readRepoFileSafeDetailed(repoRoot, relPath);
    if (readRes.tooLarge) {
      budget.truncated = true;
      continue;
    }
    const content = readRes.content;
    if (content === null) {
      continue;
    }
    const byteLen = Buffer.byteLength(content, "utf8");
    if (byteLen > budget.remainingBytes) {
      budget.truncated = true;
      break;
    }
    budget.remainingBytes -= byteLen;
    results.push({
      content,
      entry: {
        path: join(repoRoot, relPath),
        relativePath: relPath,
        scope: "repo",
        host,
        loadMode: "scoped_or_conditional",
        lineCount: content.split(/\r?\n/).length,
        estimatedTokens: estimateBilingualTokens(content),
        referencesAgentCarry: /\bac\s+prime\b|agentcarry/i.test(content),
        referencesAgentsMd: /\bAGENTS\.md\b/i.test(content),
      },
    });
  }
  return results;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Read-only hygiene & governance doctor (AC-011):
 * - Single-repo rules DOC-01..DOC-06 (absorbing ShiftGate SG-DOC-01..06 with repo-declared runtime deference)
 * - Workspace guardrails WS-01..WS-03 (absorbing _control cross-repo dirty check, remote 0/0 sync gate, L0 bleed scan)
 */
export function runDoctor(options: RunDoctorOptions = {}): DoctorReport {
  const validatedClaudeMemoryDir =
    options.claudeMemoryProjectDir !== undefined
      ? validateClaudeMemoryProjectDir(options.claudeMemoryProjectDir)
      : undefined;
  const cwd = resolve(options.cwd ?? process.cwd());
  const findings: DoctorFinding[] = [];
  let repoRoot: string | null = null;
  let initialized = false;
  let projectId: string | null = null;
  let projectSlug: string | null = null;
  let boundDbPath: string | null = null;

  try {
    const gitCtx = resolveGitContext(cwd);
    repoRoot = gitCtx.worktreePath;
  } catch {
    repoRoot = null;
  }

  // Workspace-level guardrails (WS-01 dirty tree, WS-02 remote 0/0 sync, WS-03 sibling name collection)
  const workspaceDir = options.workspaceDir ? resolve(options.workspaceDir) : null;
  const workspaceRepos = workspaceDir ? probeWorkspaceRepos(workspaceDir, findings) : [];
  if (workspaceDir) {
    for (const repo of workspaceRepos) {
      if (repo.dirtyCount !== null && repo.dirtyCount > 0) {
        findings.push({
          ruleId: "WS-01",
          severity: "warn",
          title: `Workspace repo "${repo.name}" has uncommitted changes`,
          detail: `${repo.dirtyCount} dirty path(s) on branch "${repo.branch}".`,
          path: repo.path,
          remediation: `Inspect "git -C ${repo.path} status -sb" before switching projects.`,
        });
      }
      if (repo.branch === "UNKNOWN") {
        findings.push({
          ruleId: "WS-02",
          severity: "warn",
          title: `Workspace repo "${repo.name}" branch probe failed`,
          detail: `Could not determine current branch or upstream sync state for "${repo.path}".`,
          path: repo.path,
        });
      } else if (!repo.hasUpstream) {
        findings.push({
          ruleId: "WS-02",
          severity: "info",
          title: `Workspace repo "${repo.name}" has no upstream tracking branch`,
          detail: `Branch "${repo.branch}" is not tracking a remote branch.`,
          path: repo.path,
        });
      } else if ((repo.ahead ?? 0) !== 0 || (repo.behind ?? 0) !== 0) {
        findings.push({
          ruleId: "WS-02",
          severity: "warn",
          title: `Workspace repo "${repo.name}" is not 0/0 synced with remote`,
          detail: `Branch "${repo.branch}" is ahead=${repo.ahead}, behind=${repo.behind}.`,
          path: repo.path,
          remediation: "Review unpushed/unpulled commits to maintain 0/0 remote sync.",
        });
      }
    }
  }

  // DOC-05: AgentCarry state & cross-worktree export staleness
  if (repoRoot) {
    try {
      const bound = resolveBoundScope({
        cwd: repoRoot,
        ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      });
      initialized = true;
      projectId = bound.projectId;
      boundDbPath = bound.dbPath;

      const staleness = inspectStaleProjectIndexExports({ boundScope: bound });
      if (staleness.staleCount > 0) {
        findings.push({
          ruleId: "DOC-05",
          severity: "warn",
          title: `Stale PROJECT_INDEX.md export(s) detected (${staleness.staleCount}/${staleness.totalScopes})`,
          detail: staleness.items
            .filter((i) => i.status === "stale")
            .map((i) => `${i.worktreePath} (${i.reason ?? "stale"})`)
            .join("; "),
          remediation: 'Run "ac export-index" inside affected worktrees.',
        });
      }
      if (staleness.conflictCount > 0) {
        findings.push({
          ruleId: "DOC-05",
          severity: "error",
          title: `Manual-edit or unsafe PROJECT_INDEX.md conflict(s) (${staleness.conflictCount})`,
          detail: staleness.items
            .filter((i) => i.status === "manual_edit_conflict" || i.status === "unsafe_file")
            .map((i) => `${i.targetPath} (${i.reason ?? i.status})`)
            .join("; "),
          remediation: "Inspect manual edits or unsafe file targets; never rely on reverse sync.",
        });
      }

      const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      const store = new AgentCarryStore(db);
      try {
        const project = store.getProject(bound.projectId);
        projectSlug = project?.slug ?? null;
        if (project?.state === "HIBERNATED") {
          findings.push({
            ruleId: "DOC-05",
            severity: "info",
            title: `Project "${project.slug}" is currently HIBERNATED`,
            detail: 'Run "ac wake" before starting active implementation work.',
          });
        }
        const quarantined = store.listMemoryEntries(bound.projectId, { state: "quarantined" });
        if (quarantined.length > 0) {
          findings.push({
            ruleId: "DOC-05",
            severity: "warn",
            title: `${quarantined.length} quarantined memory entry(ies) require human review`,
            detail: quarantined.map((e) => `${e.entryId} (${e.title})`).join("; "),
            remediation: 'Inspect with "ac memory list --state quarantined".',
          });
        }
      } finally {
        db.close();
      }
    } catch (error) {
      let localBinding: ReturnType<typeof resolveLocalProjectBinding> | null = null;
      if (!(error instanceof ScopeNotInitializedError)) {
        try {
          localBinding = resolveLocalProjectBinding({
            cwd: repoRoot,
            ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
          });
        } catch {
          localBinding = null;
        }
      }
      if (localBinding) {
        initialized = true;
        projectId = localBinding.projectId;
        projectSlug = localBinding.slug;
        boundDbPath = localBinding.dbPath;
        const errMsg = sanitizeTerminalInline(
          error instanceof Error ? error.message : String(error),
        );
        findings.push({
          ruleId: "DOC-05",
          severity: "warn",
          title: "Local AgentCarry state DB could not be opened for live inspection",
          detail: `Project ${localBinding.projectId} is locally bound, but opening state DB failed (${errMsg}).`,
          remediation:
            'Check permissions on the state directory (SQLite WAL requires writable directory access for -shm/-wal) or inspect backups with "ac backup list".',
        });
      } else {
        findings.push({
          ruleId: "DOC-05",
          severity: "info",
          title: "Repository is not initialized with AgentCarry",
          detail: `No bound .agentcarry/project.toml found under "${repoRoot}".`,
          remediation: 'Run "ac init" to initialize project identity and scope isolation.',
        });
      }
    }
  }

  // DOC-01 / WS-03: L0 global config project-name / path bleed scan
  const effectiveHostHome = options.memoryHostHome ?? homedir();
  const globalConfigs =
    options.globalConfigPaths ??
    (options.skipDefaultGlobalConfigs ? [] : getDefaultGlobalConfigPaths(effectiveHostHome));
  const bleedTerms = new Set<string>();
  if (projectSlug && projectSlug.length >= 4) {
    bleedTerms.add(projectSlug);
  }
  if (repoRoot) {
    const baseName = repoRoot.split(/[/\\]/).filter(Boolean).pop();
    if (baseName && baseName.length >= 4) {
      bleedTerms.add(baseName);
    }
  }
  for (const repo of workspaceRepos) {
    if (repo.name.length >= 4) {
      bleedTerms.add(repo.name);
    }
  }

  const seenGlobalCanonical = new Set<string>();
  const ruleScanBudget = {
    remainingBytes: MAX_RULE_SOURCES_TOTAL_BYTES,
    truncated: false,
    skippedDirs: [] as string[],
  };
  const collectedRuleSources: Array<{
    readonly entry: InstructionSourceEntry;
    readonly content: string;
  }> = [];
  for (const cfgPath of globalConfigs) {
    const readRes = readSmallExternalFileSafeDetailed(cfgPath);
    if (readRes.tooLarge) {
      ruleScanBudget.truncated = true;
      continue;
    }
    const content = readRes.content;
    if (!content) {
      continue;
    }
    let canonicalKey = cfgPath;
    try {
      canonicalKey = realpathSync.native(cfgPath);
    } catch {
      // Keep literal path if realpath fails after read.
    }
    if (seenGlobalCanonical.has(canonicalKey)) {
      continue;
    }
    seenGlobalCanonical.add(canonicalKey);
    const byteLen = Buffer.byteLength(content, "utf8");
    if (byteLen <= ruleScanBudget.remainingBytes) {
      ruleScanBudget.remainingBytes -= byteLen;
      collectedRuleSources.push({
        content,
        entry: {
          path: cfgPath,
          relativePath: cfgPath,
          scope: "global",
          host: inferGlobalInstructionHost(cfgPath),
          loadMode: "always_loaded",
          lineCount: content.split(/\r?\n/).length,
          estimatedTokens: estimateBilingualTokens(content),
          referencesAgentCarry: /\bac\s+prime\b|agentcarry/i.test(content),
          referencesAgentsMd: /\bAGENTS\.md\b/i.test(content),
        },
      });
    } else {
      ruleScanBudget.truncated = true;
    }
    const matchedTerms: string[] = [];
    for (const term of bleedTerms) {
      const re = new RegExp(`(?<![A-Za-z0-9_-])${escapeRegExp(term)}(?![A-Za-z0-9_-])`, "i");
      if (re.test(content)) {
        matchedTerms.push(term);
      }
    }
    if (matchedTerms.length > 0) {
      findings.push({
        ruleId: workspaceDir ? "WS-03" : "DOC-01",
        severity: "warn",
        title: "L0 global host config contains project-specific name(s)",
        detail: `Found project/repo term(s) [${matchedTerms.join(", ")}] in global config "${cfgPath}".`,
        path: cfgPath,
        remediation: "Keep L0 global configs strictly project-neutral; move project rules into repo AGENTS.md or AgentCarry L1.",
      });
    }
  }

  if (repoRoot) {
    // DOC-02: Dual instruction entrypoints, multi-host rule source inventory & parent directory upward bleed
    const agentsMdRead = readRepoFileSafeDetailed(repoRoot, "AGENTS.md");
    const claudeMdRead = readRepoFileSafeDetailed(repoRoot, "CLAUDE.md");
    const geminiMdRead = readRepoFileSafeDetailed(repoRoot, "GEMINI.md");
    const copilotMdRead = readRepoFileSafeDetailed(repoRoot, ".github/copilot-instructions.md");
    const windsurfRead = readRepoFileSafeDetailed(repoRoot, ".windsurfrules");
    const clineRead = readRepoFileSafeDetailed(repoRoot, ".clinerules");
    if (
      agentsMdRead.tooLarge ||
      claudeMdRead.tooLarge ||
      geminiMdRead.tooLarge ||
      copilotMdRead.tooLarge ||
      windsurfRead.tooLarge ||
      clineRead.tooLarge
    ) {
      ruleScanBudget.truncated = true;
    }
    const agentsMd = agentsMdRead.content;
    const claudeMd = claudeMdRead.content;
    const geminiMd = geminiMdRead.content;
    const copilotMd = copilotMdRead.content;
    const windsurfRules = windsurfRead.content;
    const clineRules = clineRead.content;

    const repoAlwaysLoadedCandidates: ReadonlyArray<{
      readonly relPath: string;
      readonly host: string;
      readonly content: string | null;
    }> = [
      { relPath: "AGENTS.md", host: "shared", content: agentsMd },
      { relPath: "CLAUDE.md", host: "claude-code", content: claudeMd },
      { relPath: "GEMINI.md", host: "gemini-cli", content: geminiMd },
      {
        relPath: ".github/copilot-instructions.md",
        host: "github-copilot",
        content: copilotMd,
      },
      { relPath: ".windsurfrules", host: "windsurf", content: windsurfRules },
      { relPath: ".clinerules", host: "cline", content: clineRules },
    ];
    for (const item of repoAlwaysLoadedCandidates) {
      if (item.content === null) {
        continue;
      }
      const byteLen = Buffer.byteLength(item.content, "utf8");
      if (byteLen > ruleScanBudget.remainingBytes) {
        ruleScanBudget.truncated = true;
        continue;
      }
      ruleScanBudget.remainingBytes -= byteLen;
      collectedRuleSources.push({
        content: item.content,
        entry: {
          path: join(repoRoot, item.relPath),
          relativePath: item.relPath,
          scope: "repo",
          host: item.host,
          loadMode: "always_loaded",
          lineCount: item.content.split(/\r?\n/).length,
          estimatedTokens: estimateBilingualTokens(item.content),
          referencesAgentCarry: /\bac\s+prime\b|agentcarry/i.test(item.content),
          referencesAgentsMd: /\bAGENTS\.md\b/i.test(item.content),
        },
      });
    }
    collectedRuleSources.push(
      ...collectScopedRuleFilesUnderRepo(repoRoot, ".cursor/rules", ".mdc", "cursor", ruleScanBudget),
      ...collectScopedRuleFilesUnderRepo(repoRoot, ".claude/rules", ".md", "claude-code", ruleScanBudget),
    );

    if (agentsMd && claudeMd) {
      const claudeBridgesAgents = /AGENTS\.md|ac\s+prime/i.test(claudeMd);
      if (!claudeBridgesAgents) {
        findings.push({
          ruleId: "DOC-02",
          severity: "warn",
          title: "Dual instruction entrypoints (AGENTS.md + CLAUDE.md) without bridge pointer",
          detail: "CLAUDE.md does not reference AGENTS.md or ac prime, risking cross-host rule drift.",
          path: join(repoRoot, "CLAUDE.md"),
          remediation:
            'Import AGENTS.md from CLAUDE.md (prefer "@AGENTS.md") or insert "ac adapter agents-bridge".',
        });
      }
    }
    if (agentsMd) {
      for (const extra of [
        { relPath: "GEMINI.md", content: geminiMd },
        { relPath: ".github/copilot-instructions.md", content: copilotMd },
        { relPath: ".windsurfrules", content: windsurfRules },
        { relPath: ".clinerules", content: clineRules },
      ]) {
        if (extra.content && !/AGENTS\.md|ac\s+prime/i.test(extra.content)) {
          findings.push({
            ruleId: "DOC-02",
            severity: "warn",
            title: `Additional host instruction file (${extra.relPath}) does not bridge AGENTS.md`,
            detail: `${extra.relPath} coexists with AGENTS.md without referencing AGENTS.md or ac prime, risking cross-host rule drift.`,
            path: join(repoRoot, extra.relPath),
            remediation: `Reference AGENTS.md or "ac prime --changed" in ${extra.relPath} (or run "ac setup --apply") so all hosts share one authoritative rule source.`,
          });
        }
      }
    }
    const parentDir = dirname(repoRoot);
    const resolvedHostHome = resolve(effectiveHostHome);
    let canonicalHostHome = resolvedHostHome;
    try {
      canonicalHostHome = realpathSync.native(resolvedHostHome);
    } catch {
      // Keep resolved home path.
    }
    let canonicalParentDir = parentDir;
    try {
      canonicalParentDir = realpathSync.native(parentDir);
    } catch {
      // Keep literal parent path.
    }
    const parentIsUserHome =
      resolve(parentDir) === resolvedHostHome || canonicalParentDir === canonicalHostHome;
    if (
      parentDir &&
      parentDir !== repoRoot &&
      !(options.skipDefaultGlobalConfigs && parentIsUserHome)
    ) {
      for (const parentInstruction of ["AGENTS.md", "CLAUDE.md"]) {
        const parentFile = join(parentDir, parentInstruction);
        let isSafeRegularParentFile = false;
        try {
          const st = lstatSync(parentFile);
          isSafeRegularParentFile =
            !st.isSymbolicLink() && st.isFile() && st.size <= MAX_DOCTOR_READ_BYTES;
        } catch {
          isSafeRegularParentFile = false;
        }
        if (isSafeRegularParentFile) {
          findings.push({
            ruleId: "DOC-02",
            severity: "warn",
            title: `Parent directory contains ${parentInstruction} that may bleed upward into this repo`,
            detail: `Detected "${parentFile}" above repo root "${repoRoot}".`,
            path: parentFile,
            remediation: "Avoid placing project-specific instruction files in shared workspace parent directories.",
          });
        }
      }
    }

    // DOC-03: Mixed runtime / lockfile conflict (honors repo-declared packageManager)
    const pkgRaw = readRepoFileSafe(repoRoot, "package.json");
    let declaredPm: string | null = null;
    if (pkgRaw) {
      try {
        const pkg = JSON.parse(pkgRaw) as { packageManager?: unknown };
        if (typeof pkg.packageManager === "string" && pkg.packageManager.trim().length > 0) {
          declaredPm = pkg.packageManager.trim().split("@")[0] ?? null;
        }
      } catch {
        findings.push({
          ruleId: "DOC-03",
          severity: "error",
          title: "Invalid JSON in package.json",
          detail: `Could not parse "${join(repoRoot, "package.json")}".`,
          path: join(repoRoot, "package.json"),
        });
      }
    }
    const VALID_PMS = new Set(["npm", "pnpm", "yarn", "bun"]);
    const validDeclaredPm = declaredPm && VALID_PMS.has(declaredPm) ? declaredPm : null;
    const presentLocks = LOCKFILES.filter((lf) => existsSync(join(repoRoot!, lf.file)));
    const distinctManagers = [...new Set(presentLocks.map((lf) => lf.manager))];
    if (distinctManagers.length > 1) {
      const declaredMatchesLock =
        validDeclaredPm !== null && distinctManagers.includes(validDeclaredPm);
      findings.push({
        ruleId: "DOC-03",
        severity: declaredMatchesLock ? "info" : "warn",
        title: `Multiple package lockfiles detected (${presentLocks.map((l) => l.file).join(", ")})`,
        detail: declaredMatchesLock
          ? `Repository declares packageManager="${validDeclaredPm}", but extra lockfiles remain.`
          : "No matching packageManager field declared in package.json; agents may pick conflicting package managers.",
        path: repoRoot,
        remediation: "Keep a single canonical lockfile or declare matching packageManager in package.json.",
      });
    } else if (
      validDeclaredPm !== null &&
      distinctManagers.length === 1 &&
      distinctManagers[0] !== validDeclaredPm
    ) {
      findings.push({
        ruleId: "DOC-03",
        severity: "warn",
        title: `Declared packageManager "${validDeclaredPm}" conflicts with lockfile (${presentLocks[0]!.file})`,
        detail: `package.json declares "${validDeclaredPm}", but only "${distinctManagers[0]}" lockfile is present.`,
        path: repoRoot,
        remediation: "Align lockfile with packageManager in package.json.",
      });
    }

    // DOC-04 & DOC-06: Dead relative links, doc bloat, and static secret scan across core docs
    const summaryCandidates = ["PROJECT_SUMMARY.md", "项目摘要.md"] as const;
    const summaryTexts = new Map<string, string>();
    const presentSummaryDocs: string[] = [];
    for (const candidate of summaryCandidates) {
      const candidatePath = join(repoRoot, candidate);
      try {
        lstatSync(candidatePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        presentSummaryDocs.push(candidate);
        findings.push({
          ruleId: "DOC-06",
          severity: "error",
          title: `Cannot inspect summary document ${candidate}`,
          detail: "The summary document could not be inspected safely.",
          path: candidatePath,
          remediation: `Remove or repair ${candidate} and re-run ac doctor.`,
        });
        continue;
      }
      presentSummaryDocs.push(candidate);
      try {
        const content = readSmallRegularBytesUnderRoot(
          repoRoot,
          candidate,
          MAX_DOCTOR_READ_BYTES,
          { allowEmpty: true },
        ).bytes.toString("utf8");
        summaryTexts.set(candidate, content);
      } catch {
        findings.push({
          ruleId: "DOC-06",
          severity: "error",
          title: `Cannot safely read summary document ${candidate}`,
          detail: "The summary document is unsafe, unreadable, or exceeds the read limit.",
          path: candidatePath,
          remediation: `Replace ${candidate} with a regular in-repo file within the size limit and re-run ac doctor.`,
        });
      }
    }
    if (presentSummaryDocs.length > 1) {
      findings.push({
        ruleId: "DOC-06",
        severity: "info",
        title: `Both ${presentSummaryDocs.join(" and ")} exist`,
        detail: "Keeping both summary files can cause drift; both files are still scanned for secrets, dead links, and bloat.",
        path: join(repoRoot, "项目摘要.md"),
        remediation: "Keep a single overview document if needed and remove legacy duplicate 项目摘要.md.",
      });
    }
    const coreDocs = ["AGENTS.md", "CLAUDE.md", "HANDOFF.md", ...summaryTexts.keys(), "TASKS.md"];
    for (const relDoc of coreDocs) {
      const text = summaryTexts.has(relDoc) ? summaryTexts.get(relDoc) : readRepoFileSafe(repoRoot, relDoc);
      if (!text) {
        continue;
      }
      const absDoc = join(repoRoot, relDoc);

      // DOC-06a: Static secret scan
      const secrets = scanTextForSecrets(text);
      if (secrets.length > 0) {
        findings.push({
          ruleId: "DOC-06",
          severity: "error",
          title: `High-confidence secret detected in ${relDoc}`,
          detail: `Matched rule(s): ${[...new Set(secrets.map((s) => s.ruleId))].join(", ")}.`,
          path: absDoc,
          remediation: "Remove plaintext secrets immediately and rotate affected credentials.",
        });
      }

      // DOC-06b: Doc bloat limits
      const lineCount = text.split(/\r?\n/).length;
      const tokens = estimateBilingualTokens(text);
      if (summaryTexts.has(relDoc) && (lineCount > 120 || tokens > 2500)) {
        findings.push({
          ruleId: "DOC-06",
          severity: "warn",
          title: `${relDoc} exceeds the 120-line or 2500-token L1 ceiling (${lineCount} lines, ~${tokens} tokens)`,
          detail: `${relDoc}: ${lineCount} lines, estimated ${tokens} tokens. Keep dynamic progress and tasks in AgentCarry SQLite and archive older milestones in docs/reviews/.`,
          path: absDoc,
        });
      } else if ((relDoc === "AGENTS.md" || relDoc === "CLAUDE.md") && (lineCount > 300 || tokens > 3000)) {
        findings.push({
          ruleId: "DOC-06",
          severity: "warn",
          title: `${relDoc} instruction file is bloated (${lineCount} lines, ~${tokens} tokens)`,
          detail: "Large always-loaded instruction files degrade prompt adherence and increase cost.",
          path: absDoc,
          remediation: "Keep root instructions concise and move details into linked docs or AgentCarry L1/L2.",
        });
      } else if (relDoc === "HANDOFF.md" && lineCount > 80) {
        findings.push({
          ruleId: "DOC-06",
          severity: "info",
          title: `HANDOFF.md is long (${lineCount} lines, ~${tokens} tokens)`,
          detail: "Live handoffs belong in AgentCarry SQLite (ac handoff save/show) and auto-exported .agentcarry/PROJECT_INDEX.md rather than manual Markdown logs.",
          path: absDoc,
          remediation: "Keep HANDOFF.md as a short navigation stub or rely on ac handoff show and ac export-index.",
        });
      }

      // DOC-04: Dead relative Markdown links (strip code fences/inline code; verify symlink realpath)
      const linkScanText = stripMarkdownCodeBlocks(text);
      const canonicalRepoRoot = (() => {
        try {
          return realpathSync.native(repoRoot);
        } catch {
          return repoRoot;
        }
      })();
      MD_LINK_RE.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = MD_LINK_RE.exec(linkScanText)) !== null) {
        const rawTarget = match[1]?.trim() ?? "";
        if (
          !rawTarget ||
          /^(https?:|mailto:|file:|#)/i.test(rawTarget) ||
          rawTarget.startsWith("conversation://")
        ) {
          continue;
        }
        const cleanedTarget = rawTarget.split("#")[0]?.split("?")[0] ?? "";
        if (!cleanedTarget) {
          continue;
        }
        const resolvedTarget = resolve(dirname(absDoc), cleanedTarget);
        if (!isPathInsideRoot(resolvedTarget, repoRoot)) {
          findings.push({
            ruleId: "DOC-04",
            severity: "warn",
            title: `Out-of-repo relative link in ${relDoc}`,
            detail: `Link "${rawTarget}" resolves outside repository root.`,
            path: absDoc,
          });
          continue;
        }
        if (!existsSync(resolvedTarget)) {
          findings.push({
            ruleId: "DOC-04",
            severity: "warn",
            title: `Dead relative link in ${relDoc}`,
            detail: `Target "${rawTarget}" does not exist on disk.`,
            path: absDoc,
          });
          continue;
        }
        try {
          const realTarget = realpathSync.native(resolvedTarget);
          if (!isPathInsideRoot(realTarget, canonicalRepoRoot)) {
            findings.push({
              ruleId: "DOC-04",
              severity: "warn",
              title: `Out-of-repo symlink target in ${relDoc}`,
              detail: `Link "${rawTarget}" points via symlink outside repository root.`,
              path: absDoc,
            });
          }
        } catch {
          findings.push({
            ruleId: "DOC-04",
            severity: "warn",
            title: `Broken symlink link in ${relDoc}`,
            detail: `Target "${rawTarget}" could not be resolved on disk.`,
            path: absDoc,
          });
        }
      }
    }

    // DOC-07: Read-only concurrent memory coexistence diagnostics (initialized repos only, info-only).
    if (initialized) {
      const memoryFinding = inspectConcurrentMemorySources({
        repoRoot,
        ...(validatedClaudeMemoryDir !== undefined
          ? { claudeMemoryProjectDir: validatedClaudeMemoryDir }
          : {}),
        ...(options.skipDefaultGlobalConfigs ? { skipDefaultGlobalConfigs: true } : {}),
        ...(options.memoryHostHome !== undefined ? { memoryHostHome: options.memoryHostHome } : {}),
      });
      if (memoryFinding) {
        findings.push(memoryFinding);
      }
    }

    // T3-X: Info-only check for outdated official user-level SKILL.md (skips symlinks, respects --skip-global-configs).
    if (!options.skipDefaultGlobalConfigs) {
      const skillHome = options.memoryHostHome ?? homedir();
      const skillSegments = [".agents", "skills", "agentcarry", "SKILL.md"] as const;
      let currentPath = skillHome;
      let safeRegularSkill = true;
      for (let i = 0; i < skillSegments.length; i += 1) {
        currentPath = join(currentPath, skillSegments[i]!);
        try {
          const st = lstatSync(currentPath);
          if (st.isSymbolicLink()) {
            safeRegularSkill = false;
            break;
          }
          const isLeaf = i === skillSegments.length - 1;
          if (isLeaf ? !st.isFile() || st.size > 64 * 1024 : !st.isDirectory()) {
            safeRegularSkill = false;
            break;
          }
        } catch {
          safeRegularSkill = false;
          break;
        }
      }
      if (safeRegularSkill) {
        let skillContent: string | null = null;
        try {
          skillContent = readSmallRegularFileNoFollow(currentPath, 64 * 1024);
        } catch {
          skillContent = null;
        }
        if (
          skillContent !== null &&
          LEGACY_BUNDLED_SKILL_SHA256S.has(sha256NormalizedSkillText(skillContent))
        ) {
          findings.push({
            ruleId: "DOC-06",
            severity: "info",
            title: "Outdated official user-level AgentCarry SKILL.md detected",
            detail:
              "~/.agents/skills/agentcarry/SKILL.md matches a prior official release; customized Skill files are never flagged.",
            path: currentPath,
            remediation: 'Run "ac setup --apply --with-skill" to back up and upgrade it in place.',
          });
        }
      }

      // Read-only info check for legacy Pi dogfood shim (skips symlinks, silent when absent).
      const probeSafeRegularFile = (baseDir: string, segments: readonly string[]): string | null => {
        let p = baseDir;
        for (let i = 0; i < segments.length; i += 1) {
          p = join(p, segments[i]!);
          try {
            const st = lstatSync(p);
            if (st.isSymbolicLink()) {
              return null;
            }
            const isLeaf = i === segments.length - 1;
            if (isLeaf ? !st.isFile() : !st.isDirectory()) {
              return null;
            }
          } catch {
            return null;
          }
        }
        return p;
      };

      const piDogfoodPath = probeSafeRegularFile(skillHome, [
        ".pi",
        "agent",
        "extensions",
        "agentcarry-dogfood.js",
      ]);
      if (piDogfoodPath !== null) {
        const hasAgentCarryPiPackageInSettings = (baseDir: string, segments: readonly string[]): boolean => {
          const settingsPath = probeSafeRegularFile(baseDir, segments);
          if (settingsPath === null) {
            return false;
          }
          try {
            const raw = readSmallRegularFileNoFollow(settingsPath, 64 * 1024);
            if (!raw) {
              return false;
            }
            const parsed = JSON.parse(raw) as { readonly packages?: unknown };
            if (!Array.isArray(parsed?.packages)) {
              return false;
            }
            return parsed.packages.some((entry) => {
              const source =
                typeof entry === "string"
                  ? entry
                  : entry && typeof entry === "object" && typeof (entry as { source?: unknown }).source === "string"
                    ? (entry as { source: string }).source
                    : "";
              return /(?:^(?:npm:)?@agentcarry\/cli(?:$|@)|(?:^|[\\/])AgentCarry(?:\.git)?$)/i.test(
                source.trim(),
              );
            });
          } catch {
            return false;
          }
        };

        const hasOfficialPiInstall =
          probeSafeRegularFile(skillHome, [
            ".pi",
            "agent",
            "npm",
            "node_modules",
            "@agentcarry",
            "cli",
            "dist",
            "pi",
            "extension.js",
          ]) !== null ||
          probeSafeRegularFile(repoRoot, [
            ".pi",
            "npm",
            "node_modules",
            "@agentcarry",
            "cli",
            "dist",
            "pi",
            "extension.js",
          ]) !== null ||
          hasAgentCarryPiPackageInSettings(skillHome, [".pi", "agent", "settings.json"]) ||
          hasAgentCarryPiPackageInSettings(repoRoot, [".pi", "settings.json"]);

        if (!hasOfficialPiInstall) {
          findings.push({
            ruleId: "DOC-06",
            severity: "info",
            title: "Pi dogfood telemetry shim found without official AgentCarry Pi extension",
            detail:
              "~/.pi/agent/extensions/agentcarry-dogfood.js only records telemetry and does not inject AgentCarry context; no official @agentcarry/cli Pi package was detected in default ~/.pi/agent or project .pi package locations.",
            path: piDogfoodPath,
            remediation:
              'If you have not installed it via another path, install the official Pi extension with "pi install npm:@agentcarry/cli".',
          });
        } else {
          findings.push({
            ruleId: "DOC-06",
            severity: "info",
            title: "Legacy Pi dogfood shim coexists with official AgentCarry Pi extension",
            detail:
              "Both an official @agentcarry/cli Pi package and ~/.pi/agent/extensions/agentcarry-dogfood.js are present.",
            path: piDogfoodPath,
            remediation:
              "Remove ~/.pi/agent/extensions/agentcarry-dogfood.js if you no longer need separate dogfood telemetry.",
          });
        }
      }
    }
  }

  const ruleSourceEntries = collectedRuleSources.map((s) => s.entry);
  let alwaysLoadedCount = 0;
  let alwaysLoadedTokens = 0;
  let scopedCount = 0;
  let scopedTokens = 0;
  for (const src of ruleSourceEntries) {
    if (src.loadMode === "always_loaded") {
      alwaysLoadedCount += 1;
      alwaysLoadedTokens += src.estimatedTokens;
    } else {
      scopedCount += 1;
      scopedTokens += src.estimatedTokens;
    }
  }
  const ruleSources: RuleSourcesSummary = {
    sources: ruleSourceEntries,
    alwaysLoadedCount,
    alwaysLoadedTokens,
    scopedCount,
    scopedTokens,
    totalTokens: alwaysLoadedTokens + scopedTokens,
    ...(ruleScanBudget.truncated ? { truncated: true } : {}),
  };

  if (ruleScanBudget.truncated) {
    const skippedDirNote =
      ruleScanBudget.skippedDirs.length > 0
        ? ` Skipped oversized rule dir(s) exceeding entry cap: ${ruleScanBudget.skippedDirs.join(", ")}.`
        : "";
    findings.push({
      ruleId: "DOC-02",
      severity: "info",
      title: "Rule source scan hit safety limits and was truncated",
      detail: `Bounded rule inventory enforces max ${Math.round(MAX_DOCTOR_READ_BYTES / 1024)} KiB per file, ${MAX_RULE_DIR_FILES} files / ${MAX_RULE_DIR_SCAN_ENTRIES} entries per rules dir, and ${Math.round(MAX_RULE_SOURCES_TOTAL_BYTES / (1024 * 1024))} MiB total bytes.${skippedDirNote}`,
      ...(repoRoot ? { path: repoRoot } : {}),
      remediation: "Consolidate or prune excess instruction files under .cursor/rules or .claude/rules.",
    });
  }

  // Evaluate always-loaded token budget per host session so mutually exclusive hosts do not trigger false warnings.
  const alwaysLoadedItems = collectedRuleSources.filter((s) => s.entry.loadMode === "always_loaded");
  const repoAgentsItem = alwaysLoadedItems.find(
    (s) => s.entry.scope === "repo" && s.entry.relativePath === "AGENTS.md",
  );
  const explicitlyImportsAgentsMd = (content: string): boolean =>
    /(?:^|\n)\s*@(?:\.\/)?AGENTS\.md\b/i.test(content);

  const hostSessions: Array<{ readonly host: string; readonly entries: InstructionSourceEntry[] }> = [];
  const claudeItems = alwaysLoadedItems.filter((s) => s.entry.host === "claude-code");
  if (claudeItems.length > 0) {
    const entries = claudeItems.map((s) => s.entry);
    const repoClaude = claudeItems.find((s) => s.entry.scope === "repo");
    if (repoAgentsItem && repoClaude && explicitlyImportsAgentsMd(repoClaude.content)) {
      entries.push(repoAgentsItem.entry);
    }
    hostSessions.push({ host: "claude-code", entries });
  }
  const codexSharedItems = alwaysLoadedItems.filter(
    (s) => s.entry.host === "codex-cli" || s.entry.host === "shared" || s.entry.host === "global",
  );
  if (codexSharedItems.length > 0) {
    hostSessions.push({
      host: "codex/agents",
      entries: codexSharedItems.map((s) => s.entry),
    });
  }
  const geminiItems = alwaysLoadedItems.filter((s) => s.entry.host === "gemini-cli");
  if (geminiItems.length > 0) {
    const entries = geminiItems.map((s) => s.entry);
    const repoGemini = geminiItems.find((s) => s.entry.scope === "repo");
    if (repoAgentsItem && repoGemini && explicitlyImportsAgentsMd(repoGemini.content)) {
      entries.push(repoAgentsItem.entry);
    }
    hostSessions.push({ host: "gemini-cli", entries });
  }
  const copilotItems = alwaysLoadedItems.filter((s) => s.entry.host === "github-copilot");
  if (copilotItems.length > 0) {
    hostSessions.push({
      host: "github-copilot",
      entries: copilotItems.map((s) => s.entry),
    });
  }
  for (const extraHost of ["windsurf", "cline"] as const) {
    const items = alwaysLoadedItems.filter((s) => s.entry.host === extraHost);
    if (items.length > 0) {
      const entries = items.map((s) => s.entry);
      const repoItem = items.find((s) => s.entry.scope === "repo");
      if (repoAgentsItem && repoItem && explicitlyImportsAgentsMd(repoItem.content)) {
        entries.push(repoAgentsItem.entry);
      }
      hostSessions.push({ host: extraHost, entries });
    }
  }

  for (const session of hostSessions) {
    const sessionTokens = session.entries.reduce((acc, s) => acc + s.estimatedTokens, 0);
    if (sessionTokens > ALWAYS_LOADED_RULE_BUDGET_WARN_TOKENS) {
      const labels = session.entries
        .map((s) => `${sanitizeTerminalInline(s.relativePath)}(~${s.estimatedTokens}t)`)
        .join(", ");
      findings.push({
        ruleId: "DOC-02",
        severity: "warn",
        title: `Always-loaded instruction sources for ${session.host} exceed ${ALWAYS_LOADED_RULE_BUDGET_WARN_TOKENS} tokens (~${sessionTokens} tokens across ${session.entries.length} file(s))`,
        detail: `Always-loaded instruction files loaded together for ${session.host}: ${labels}.`,
        ...(repoRoot ? { path: repoRoot } : {}),
        remediation:
          "Consolidate standing rules into one concise AGENTS.md and move path-specific rules into AgentCarry scoped L2 via 'ac import --dry-run'.",
      });
    }
  }

  // Low-noise info diagnostic for verbatim duplicated rule lines across distinct instruction sources.
  if (collectedRuleSources.length >= 2) {
    const lineToSources = new Map<string, Set<string>>();
    for (const item of collectedRuleSources) {
      // Skip AgentCarry's managed Cursor continuity bridge file when checking user rule duplication.
      if (item.entry.relativePath === ".cursor/rules/agentcarry.mdc") {
        continue;
      }
      const lines = extractNormalizedSubstantiveRuleLines(item.content);
      for (const line of lines) {
        let set = lineToSources.get(line);
        if (!set) {
          if (lineToSources.size >= MAX_DUPLICATE_UNIQUE_LINES) {
            continue;
          }
          set = new Set<string>();
          lineToSources.set(line, set);
        }
        set.add(item.entry.relativePath);
      }
    }
    let duplicateLineCount = 0;
    const involvedSources = new Set<string>();
    for (const sources of lineToSources.values()) {
      if (sources.size >= 2) {
        duplicateLineCount += 1;
        for (const s of sources) {
          involvedSources.add(sanitizeTerminalInline(s));
        }
      }
    }
    if (duplicateLineCount >= DUPLICATE_RULE_MIN_COUNT && involvedSources.size >= 2) {
      findings.push({
        ruleId: "DOC-02",
        severity: "info",
        title: `Duplicate rule lines detected across ${involvedSources.size} instruction sources (${duplicateLineCount} repeated lines)`,
        detail: `Verbatim duplicated rules across [${[...involvedSources].sort().join(", ")}] risk drift when only one file is edited.`,
        ...(repoRoot ? { path: repoRoot } : {}),
        remediation:
          "Designate one canonical rule source (AGENTS.md or AgentCarry L1/L2) and replace copies with short pointers or 'ac import --dry-run'.",
      });
    }
  }

  const runtime = probeDoctorRuntime();
  if (!runtime.gitSupported) {
    findings.push({
      ruleId: "DOC-01",
      severity: "warn",
      title: `Git >= ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR} is required (detected: ${runtime.gitVersion ?? "unavailable"})`,
      detail:
        runtime.gitVersion !== null
          ? `Detected Git ${runtime.gitVersion}, which is older than the supported minimum Git ${MIN_GIT_MAJOR}.${MIN_GIT_MINOR} required by verification snapshot and worktree probes.`
          : "Could not detect a working Git binary on PATH; AgentCarry requires Git >= 2.31.",
      remediation: "Install or upgrade Git to >= 2.31 and verify with 'git --version'.",
    });
  }

  const errorCount = findings.filter((f) => f.severity === "error").length;
  const warnCount = findings.filter((f) => f.severity === "warn").length;
  const infoCount = findings.filter((f) => f.severity === "info").length;

  const stateHealth = probeDoctorStateHealth(boundDbPath, projectId, options.homeDir);

  return {
    cwd,
    repoRoot,
    initialized,
    projectId,
    workspaceDir,
    workspaceRepos,
    runtime,
    stateHealth,
    ruleSources,
    findings,
    errorCount,
    warnCount,
    infoCount,
    ok: errorCount === 0,
  };
}
