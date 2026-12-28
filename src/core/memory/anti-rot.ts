import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";

import type { DbAdapter } from "../index.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import {
  AgentCarryStore,
  type MemoryEntryRecord,
  type MemoryState,
  type MemoryTier,
} from "../db/state-store.js";
import { buildSanitizedGitEnv } from "../scope/git-scope.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";
import {
  type MemoryAnchorSnapshot,
  isRepoRelativeDocAnchorRef,
  parseFileAnchorRef,
  parseMemoryAnchorSnapshot,
  readAnchorTargetFile,
} from "./anchor-snapshot.js";
import { compilePathGlob, matchCompiledPathGlob } from "./path-glob.js";

const MAX_TRACKED_FILES_OUTPUT_BYTES = 64 * 1024 * 1024;
const GIT_LINT_TIMEOUT_MS = 5000;

export type MemoryLintFindingCode =
  | "STALE_ANCHOR"
  | "ANCHOR_OUT_OF_RANGE"
  | "ANCHOR_DRIFTED"
  | "ANCHOR_UNREADABLE"
  | "STALE_DOC_ANCHOR"
  | "DOC_ANCHOR_CHANGED"
  | "SPARSE_EXCLUDED"
  | "ORPHAN_GLOB"
  | "GLOB_UNVERIFIABLE"
  | "NO_APPROVAL_SNAPSHOT";

export type MemoryLintSeverity = "error" | "warn" | "info";

export interface MemoryLintFinding {
  readonly entryId: string;
  readonly title: string;
  readonly tier: MemoryTier;
  readonly state: MemoryState;
  readonly code: MemoryLintFindingCode;
  readonly severity: MemoryLintSeverity;
  readonly anchor?: string;
  readonly message: string;
  readonly suggestion?: string;
}

export interface LintScopedMemoriesOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly state?: MemoryState;
}

export interface LintScopedMemoriesResult {
  readonly projectId: string;
  readonly scopeId: string;
  readonly state: MemoryState;
  readonly checkedEntries: number;
  readonly findings: readonly MemoryLintFinding[];
  readonly summary: {
    readonly error: number;
    readonly warn: number;
    readonly info: number;
  };
}

function loadLatestApprovalSnapshots(
  db: DbAdapter,
  projectId: string,
): Map<string, MemoryAnchorSnapshot> {
  const snapshots = new Map<string, MemoryAnchorSnapshot>();
  const hasAuditTable = db.get<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'",
  );
  if (!hasAuditTable) {
    return snapshots;
  }
  const rows = db.all<{ entity_id: string; payload_json: string }>(
    `SELECT entity_id, payload_json FROM audit_events
     WHERE project_id = ? AND entity_type = 'memory'
       AND event_type IN ('memory.created', 'memory.promoted', 'memory.reviewed')
     ORDER BY seq ASC`,
    [projectId],
  );
  for (const row of rows) {
    try {
      const payload = JSON.parse(row.payload_json) as { anchorSnapshot?: unknown };
      const snapshot = parseMemoryAnchorSnapshot(payload.anchorSnapshot);
      if (snapshot) {
        snapshots.set(row.entity_id, snapshot);
      }
    } catch {
      // Ignore malformed historical payloads; lint remains read-only and deterministic.
    }
  }
  return snapshots;
}

function listTrackedFiles(worktreePath: string): readonly string[] | null {
  try {
    const raw = execFileSync("git", ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "ls-files", "-z"], {
      cwd: worktreePath,
      encoding: "utf8",
      maxBuffer: MAX_TRACKED_FILES_OUTPUT_BYTES,
      timeout: GIT_LINT_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "ignore"],
      env: buildSanitizedGitEnv(),
    });
    return raw.split("\0").filter((path) => path.length > 0);
  } catch {
    return null;
  }
}

function lintPathGlobs(
  entry: MemoryEntryRecord,
  trackedFiles: readonly string[] | null,
  findings: MemoryLintFinding[],
): void {
  if (entry.pathGlobs.length === 0) {
    return;
  }
  if (trackedFiles === null) {
    findings.push({
      entryId: entry.entryId,
      title: entry.title,
      tier: entry.tier,
      state: entry.state,
      code: "GLOB_UNVERIFIABLE",
      severity: "info",
      message: "Unable to run read-only git ls-files; path-glob liveness check skipped.",
    });
    return;
  }
  const perGlobHits: { readonly glob: string; readonly hits: number }[] = [];
  const matchedPaths = new Set<string>();
  for (const glob of entry.pathGlobs) {
    let hits = 0;
    try {
      const compiled = compilePathGlob(glob);
      for (const relPath of trackedFiles) {
        if (matchCompiledPathGlob(compiled, relPath)) {
          hits += 1;
          matchedPaths.add(relPath);
        }
      }
    } catch {
      hits = 0;
    }
    perGlobHits.push({ glob, hits });
  }
  if (matchedPaths.size === 0) {
    findings.push({
      entryId: entry.entryId,
      title: entry.title,
      tier: entry.tier,
      state: entry.state,
      code: "ORPHAN_GLOB",
      severity: "warn",
      message: `Path glob(s) [${entry.pathGlobs.join(", ")}] match 0 tracked files in the worktree.`,
      suggestion: `Run "ac memory revise ${entry.entryId}" to update the glob or "ac memory retire ${entry.entryId}" after review.`,
    });
    return;
  }
  const deadGlobs = perGlobHits.filter((item) => item.hits === 0).map((item) => item.glob);
  if (deadGlobs.length > 0) {
    findings.push({
      entryId: entry.entryId,
      title: entry.title,
      tier: entry.tier,
      state: entry.state,
      code: "ORPHAN_GLOB",
      severity: "info",
      message: `Path glob(s) [${deadGlobs.join(", ")}] match 0 tracked files (entry still matches ${matchedPaths.size} file(s) via other globs).`,
    });
  }
}

function listSkipWorktreePaths(worktreePath: string): ReadonlySet<string> {
  const excluded = new Set<string>();
  try {
    const raw = execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "-c", "gc.auto=0", "ls-files", "-v", "-z"],
      {
        cwd: worktreePath,
        encoding: "utf8",
        maxBuffer: MAX_TRACKED_FILES_OUTPUT_BYTES,
        timeout: GIT_LINT_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "ignore"],
        env: buildSanitizedGitEnv(),
      },
    );
    for (const entry of raw.split("\0")) {
      if (entry.length > 2 && entry[0] === "S" && entry[1] === " ") {
        excluded.add(entry.slice(2).replace(/\\/g, "/"));
      }
    }
  } catch {
    // Best-effort read-only probe; falls back to empty set so normal missing-file errors apply.
  }
  return excluded;
}

function lintFileAnchor(args: {
  readonly entry: MemoryEntryRecord;
  readonly worktreePath: string;
  readonly anchorRaw: string;
  readonly anchorRef: string;
  readonly snapshot: MemoryAnchorSnapshot | undefined;
  readonly skipWorktreePaths: ReadonlySet<string>;
  readonly findings: MemoryLintFinding[];
}): void {
  const { entry, worktreePath, anchorRaw, anchorRef, snapshot, skipWorktreePaths, findings } = args;
  const push = (
    code: MemoryLintFindingCode,
    severity: MemoryLintSeverity,
    message: string,
    suggestion?: string,
  ): void => {
    findings.push({
      entryId: entry.entryId,
      title: entry.title,
      tier: entry.tier,
      state: entry.state,
      code,
      severity,
      anchor: anchorRaw,
      message,
      ...(suggestion !== undefined ? { suggestion } : {}),
    });
  };
  const parsed = parseFileAnchorRef(anchorRef);
  if (!parsed) {
    push("ANCHOR_UNREADABLE", "warn", `Stored file anchor "${anchorRaw}" could not be parsed.`);
    return;
  }
  const file = readAnchorTargetFile(worktreePath, parsed.path);
  if (file.status === "missing") {
    const normalizedRel = parsed.path.replace(/\\/g, "/").replace(/^\.\//, "");
    if (skipWorktreePaths.has(normalizedRel)) {
      push(
        "SPARSE_EXCLUDED",
        "info",
        `File anchor "${anchorRaw}" points to a sparse-checkout excluded path ("${normalizedRel}"); content check skipped (fail-closed verification gates still apply).`,
      );
      return;
    }
    push(
      "STALE_ANCHOR",
      "error",
      `File anchor "${anchorRaw}" points to missing file "${parsed.path}".`,
      `Review this rule and run "ac memory revise ${entry.entryId}" or "ac memory retire ${entry.entryId}".`,
    );
    return;
  }
  if (file.status !== "resolved" || file.lines === undefined) {
    push(
      "ANCHOR_UNREADABLE",
      "warn",
      `File anchor "${anchorRaw}" target "${parsed.path}" could not be read safely (status=${file.status}).`,
    );
    return;
  }
  const lineCount = file.lines.length;
  if (parsed.startLine > lineCount || parsed.endLine > lineCount) {
    push(
      "ANCHOR_OUT_OF_RANGE",
      "warn",
      `File anchor "${anchorRaw}" targets line ${parsed.startLine}-${parsed.endLine}, but "${parsed.path}" now has ${lineCount} line(s).`,
    );
    return;
  }
  const rangeLines = file.lines.slice(parsed.startLine - 1, parsed.endLine);
  const currentRangeSha256 = createHash("sha256")
    .update(rangeLines.join("\n"), "utf8")
    .digest("hex");
  const snapshotTarget = snapshot?.anchors.find((item) => item.raw === anchorRaw)?.target;
  if (snapshotTarget?.status !== "resolved" || snapshotTarget.rangeSha256 === undefined) {
    return;
  }
  if (currentRangeSha256 === snapshotTarget.rangeSha256) {
    return;
  }
  const symbol = snapshotTarget.symbol;
  let symbolNote = "";
  let suggestion: string | undefined;
  if (symbol) {
    const escaped = symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const symbolRe = new RegExp(`\\b${escaped}\\b`);
    const hits: number[] = [];
    for (let i = 0; i < file.lines.length; i += 1) {
      if (symbolRe.test(file.lines[i]!)) {
        hits.push(i + 1);
        if (hits.length >= 5) {
          break;
        }
      }
    }
    if (hits.length > 0) {
      suggestion = `Symbol "${symbol}" now appears at line(s) ${hits.join(", ")} in "${parsed.path}". Review with "ac memory revise ${entry.entryId}" or "ac memory confirm ${entry.entryId}".`;
    } else {
      symbolNote = ` Symbol "${symbol}" from the approval snapshot is no longer present in the file.`;
    }
  }
  push(
    "ANCHOR_DRIFTED",
    "warn",
    `File anchor "${anchorRaw}" content changed since its approval snapshot.${symbolNote}`,
    suggestion,
  );
}

function lintDocAnchor(args: {
  readonly entry: MemoryEntryRecord;
  readonly worktreePath: string;
  readonly anchorRaw: string;
  readonly anchorRef: string;
  readonly snapshot: MemoryAnchorSnapshot | undefined;
  readonly skipWorktreePaths: ReadonlySet<string>;
  readonly findings: MemoryLintFinding[];
}): void {
  const { entry, worktreePath, anchorRaw, anchorRef, snapshot, skipWorktreePaths, findings } = args;
  const file = readAnchorTargetFile(worktreePath, anchorRef);
  if (file.status === "missing") {
    const normalizedRel = anchorRef.replace(/\\/g, "/").replace(/^\.\//, "");
    if (skipWorktreePaths.has(normalizedRel)) {
      findings.push({
        entryId: entry.entryId,
        title: entry.title,
        tier: entry.tier,
        state: entry.state,
        code: "SPARSE_EXCLUDED",
        severity: "info",
        anchor: anchorRaw,
        message: `Document anchor "${anchorRaw}" points to a sparse-checkout excluded path ("${normalizedRel}"); content check skipped (fail-closed verification gates still apply).`,
      });
      return;
    }
    findings.push({
      entryId: entry.entryId,
      title: entry.title,
      tier: entry.tier,
      state: entry.state,
      code: "STALE_DOC_ANCHOR",
      severity: "warn",
      anchor: anchorRaw,
      message: `Document anchor "${anchorRaw}" points to missing file "${anchorRef}".`,
    });
    return;
  }
  if (file.status !== "resolved" || file.contentSha256 === undefined) {
    findings.push({
      entryId: entry.entryId,
      title: entry.title,
      tier: entry.tier,
      state: entry.state,
      code: "ANCHOR_UNREADABLE",
      severity: "warn",
      anchor: anchorRaw,
      message: `Document anchor "${anchorRaw}" target "${anchorRef}" could not be read safely (status=${file.status}).`,
    });
    return;
  }
  const snapshotTarget = snapshot?.anchors.find((item) => item.raw === anchorRaw)?.target;
  if (
    snapshotTarget?.status === "resolved" &&
    snapshotTarget.contentSha256 !== undefined &&
    snapshotTarget.contentSha256 !== file.contentSha256
  ) {
    findings.push({
      entryId: entry.entryId,
      title: entry.title,
      tier: entry.tier,
      state: entry.state,
      code: "DOC_ANCHOR_CHANGED",
      severity: "info",
      anchor: anchorRaw,
      message: `Document "${anchorRef}" changed since its approval snapshot; verify "${anchorRaw}" still applies.`,
    });
  }
}

export function lintScopedMemories(
  options: LintScopedMemoriesOptions = {},
): LintScopedMemoriesResult {
  const state: MemoryState = options.state ?? "active";
  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const entries = store.listMemoryEntries(bound.projectId, { state });
    const snapshots = loadLatestApprovalSnapshots(db, bound.projectId);
    const trackedFiles = entries.some((entry) => entry.pathGlobs.length > 0)
      ? listTrackedFiles(bound.worktreePath)
      : [];
    const hasFileOrDocAnchor = entries.some((entry) =>
      entry.evidenceAnchors.some(
        (anchor) =>
          anchor.kind === "file" ||
          ((anchor.kind === "adr" || anchor.kind === "review") &&
            isRepoRelativeDocAnchorRef(anchor.ref)),
      ),
    );
    const skipWorktreePaths = hasFileOrDocAnchor
      ? listSkipWorktreePaths(bound.worktreePath)
      : new Set<string>();
    const findings: MemoryLintFinding[] = [];

    for (const entry of entries) {
      const snapshot = snapshots.get(entry.entryId);
      let hasObservableAnchor = entry.pathGlobs.length > 0;
      for (const anchor of entry.evidenceAnchors) {
        if (anchor.kind === "file") {
          hasObservableAnchor = true;
          lintFileAnchor({
            entry,
            worktreePath: bound.worktreePath,
            anchorRaw: anchor.raw,
            anchorRef: anchor.ref,
            snapshot,
            skipWorktreePaths,
            findings,
          });
          continue;
        }
        if (
          (anchor.kind === "adr" || anchor.kind === "review") &&
          isRepoRelativeDocAnchorRef(anchor.ref)
        ) {
          hasObservableAnchor = true;
          lintDocAnchor({
            entry,
            worktreePath: bound.worktreePath,
            anchorRaw: anchor.raw,
            anchorRef: anchor.ref,
            snapshot,
            skipWorktreePaths,
            findings,
          });
        }
      }
      lintPathGlobs(entry, trackedFiles, findings);
      if (!snapshot && hasObservableAnchor) {
        findings.push({
          entryId: entry.entryId,
          title: entry.title,
          tier: entry.tier,
          state: entry.state,
          code: "NO_APPROVAL_SNAPSHOT",
          severity: "info",
          message:
            "No approval-time anchor snapshot recorded (legacy entry or created without worktree context); drift comparison skipped without backfilling history.",
          suggestion: `After human review, run "ac memory confirm ${entry.entryId} --human-approved-policy" to capture a fresh baseline snapshot.`,
        });
      }
    }

    findings.sort((a, b) => {
      if (a.entryId !== b.entryId) return a.entryId < b.entryId ? -1 : 1;
      if (a.code !== b.code) return a.code < b.code ? -1 : 1;
      const aAnchor = a.anchor ?? "";
      const bAnchor = b.anchor ?? "";
      return aAnchor < bAnchor ? -1 : aAnchor > bAnchor ? 1 : 0;
    });
    const summary = { error: 0, warn: 0, info: 0 };
    for (const finding of findings) {
      summary[finding.severity] += 1;
    }
    return {
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      state,
      checkedEntries: entries.length,
      findings,
      summary,
    };
  } finally {
    db.close();
  }
}
