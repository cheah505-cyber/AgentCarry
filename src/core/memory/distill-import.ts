import { lstatSync, readdirSync } from "node:fs";
import { basename } from "node:path";

import { SecurityGateError, scanTextForSecrets } from "../../security/index.js";
import { runMigrations } from "../db/migrations.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import {
  AgentCarryStore,
  EntityNotFoundError,
  MAX_SINGLE_L1_MEMORY_TOKENS,
  estimateBilingualTokens,
  type ActorContext,
  type MemoryCategory,
  type MemoryEntryRecord,
  type MemoryTier,
} from "../db/state-store.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";
import { assertNoSymlinkSegments, readSmallRegularBytesUnderRoot } from "../scope/path-safety.js";
import { normalizePathGlobs } from "./path-glob.js";

const MAX_IMPORT_FILE_BYTES = 512 * 1024;
const DEFAULT_MAX_CANDIDATES = 10;
const MAX_CLAUDE_RULES_FILES = 32;

export interface CandidateMemoryProposal {
  readonly tier?: MemoryTier;
  readonly category: MemoryCategory;
  readonly title: string;
  readonly body: string;
  readonly originWhy: string;
  readonly triggerCond: string;
  readonly extraAnchors: readonly string[];
  readonly pathGlobs?: readonly string[];
}

export interface RejectedProposalItem {
  readonly title: string;
  readonly reason: string;
}

export interface DistillMemoryOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly maxProposals?: number;
  readonly dryRun?: boolean;
  readonly actor: ActorContext;
}

export interface DistillMemoryResult {
  readonly projectId: string;
  readonly scopeId: string;
  readonly dryRun: boolean;
  readonly scannedVerifiedTasks: number;
  readonly scannedCapsules: number;
  readonly candidateCount: number;
  readonly duplicateCount: number;
  readonly proposed: readonly MemoryEntryRecord[];
  readonly quarantined: readonly MemoryEntryRecord[];
  readonly rejected: readonly RejectedProposalItem[];
  readonly preview: readonly CandidateMemoryProposal[];
}

export interface ImportRulesOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  /** Optional relative path inside the repository (defaults to CLAUDE.md / AGENTS.md auto-detect). */
  readonly filePath?: string;
  readonly maxProposals?: number;
  readonly dryRun?: boolean;
  readonly actor: ActorContext;
}

export interface ImportRulesResult {
  readonly projectId: string;
  readonly scopeId: string;
  readonly dryRun: boolean;
  readonly sourceFiles: readonly string[];
  readonly candidateCount: number;
  readonly duplicateCount: number;
  readonly proposed: readonly MemoryEntryRecord[];
  readonly quarantined: readonly MemoryEntryRecord[];
  readonly rejected: readonly RejectedProposalItem[];
  readonly preview: readonly CandidateMemoryProposal[];
}

function normalizeTitleKey(title: string): string {
  return title.toLowerCase().replace(/\s+/g, " ").trim();
}

function clampTextToTokenBudget(text: string, maxTokens: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  const safeMax = Math.max(8, maxTokens);
  if (estimateBilingualTokens(normalized) <= safeMax) {
    return normalized;
  }
  let low = 1;
  let high = normalized.length;
  let best = normalized.slice(0, 1);
  while (low <= high) {
    const mid = Math.floor((low + high) / 2);
    const candidate = `${normalized.slice(0, mid).trim()}...`;
    if (estimateBilingualTokens(candidate) <= safeMax) {
      best = candidate;
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  return best;
}

function fitCandidateBodyToSingleL1Budget(
  title: string,
  rawBody: string,
  originWhy: string,
  triggerCond: string,
): string {
  const overhead =
    estimateBilingualTokens(title) +
    estimateBilingualTokens(originWhy) +
    estimateBilingualTokens(triggerCond) +
    6;
  const availableBodyTokens = Math.max(12, MAX_SINGLE_L1_MEMORY_TOKENS - overhead);
  return clampTextToTokenBudget(rawBody, availableBodyTokens);
}

function findSecretRuleInCandidate(candidate: CandidateMemoryProposal): string | null {
  const fields: string[] = [
    candidate.title,
    candidate.body,
    candidate.originWhy,
    candidate.triggerCond,
    ...candidate.extraAnchors,
    ...(candidate.pathGlobs ?? []),
  ];
  for (const field of fields) {
    const hits = scanTextForSecrets(field);
    if (hits.length > 0) {
      return hits[0]!.ruleId;
    }
  }
  return null;
}

function sanitizeTitleForRejection(title: string): string {
  return scanTextForSecrets(title).length > 0 ? "[REDACTED_SECRET_TITLE]" : title;
}

function sanitizeTextForRejection(text: string): string {
  return scanTextForSecrets(text).length > 0 ? "[REDACTED_SECRET]" : text;
}

interface ParsedClaudeRuleFrontmatter {
  readonly ok: boolean;
  readonly rawPaths: string[];
  readonly description?: string;
  readonly bodyMarkdown: string;
  readonly bodyLineOffset: number;
  readonly errorReason?: string;
}

function unquoteYamlScalar(raw: string): string {
  const trimmed = raw.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1).trim();
  }
  return trimmed;
}

function isDisallowedUnquotedYamlScalar(rawScalar: string): boolean {
  const trimmed = rawScalar.trim();
  if (trimmed.length === 0) {
    return true;
  }
  const isQuoted =
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2);
  if (isQuoted) {
    return false;
  }
  const lower = trimmed.toLowerCase();
  if (
    lower === "true" ||
    lower === "false" ||
    lower === "null" ||
    lower === "~" ||
    lower === "yes" ||
    lower === "no"
  ) {
    return true;
  }
  if (/^[+-]?\d+(?:\.\d+)?$/.test(trimmed)) {
    return true;
  }
  if (trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.includes(": ")) {
    return true;
  }
  return false;
}

function normalizeImportCandidateRelPath(rawPath: string): string {
  const posixRaw = rawPath.replace(/\\/g, "/");
  const segments = posixRaw.split("/");
  const normalized: string[] = [];
  for (const seg of segments) {
    if (seg === "" || seg === ".") {
      continue;
    }
    normalized.push(seg);
  }
  return normalized.join("/");
}

/**
 * Minimal, zero-dependency, fail-closed frontmatter parser for `.claude/rules/*.md`.
 * Only accepts top-level explicit `paths:` (string scalar, `[a, b]` string list, or `- item` YAML string list).
 * Any missing, nested, empty, non-string, or malformed `paths:` returns `ok: false` so the file is rejected
 * rather than degraded into an unscoped global L1 rule.
 */
function parseClaudeRuleFrontmatter(markdown: string): ParsedClaudeRuleFrontmatter {
  const fail = (errorReason: string): ParsedClaudeRuleFrontmatter => ({
    ok: false,
    rawPaths: [],
    bodyMarkdown: "",
    bodyLineOffset: 0,
    errorReason,
  });

  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") {
    return fail("Missing YAML frontmatter ('---') with non-empty 'paths:'");
  }
  let endIdx = -1;
  for (let i = 1; i < lines.length; i += 1) {
    if (lines[i]!.trim() === "---") {
      endIdx = i;
      break;
    }
  }
  if (endIdx < 0) {
    return fail("Unterminated YAML frontmatter ('---')");
  }

  const fmLines = lines.slice(1, endIdx);
  const rawPaths: string[] = [];
  let seenPathsKey = false;
  let inPathsList = false;
  let description: string | undefined;

  for (const rawLine of fmLines) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const isIndented = /^\s/.test(rawLine);

    if (inPathsList) {
      if (/^-\s*$/.test(trimmed)) {
        return fail("Empty entry in frontmatter 'paths:' list");
      }
      if (/^-\s+/.test(trimmed)) {
        const rawItem = trimmed.replace(/^-\s+/, "").trim();
        if (isDisallowedUnquotedYamlScalar(rawItem)) {
          return fail("Non-string or unsupported entry in frontmatter 'paths:' list");
        }
        const item = unquoteYamlScalar(rawItem);
        if (item.length === 0) {
          return fail("Empty entry in frontmatter 'paths:' list");
        }
        rawPaths.push(item);
        continue;
      }
      if (isIndented) {
        return fail("Unsupported nested structure under frontmatter 'paths:'");
      }
      inPathsList = false;
    }

    // Ignore nested keys under other top-level frontmatter fields; never treat indented `paths:` as top-level.
    if (isIndented) {
      continue;
    }

    const keyMatch = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(rawLine);
    if (!keyMatch) {
      continue;
    }
    const key = keyMatch[1]!.toLowerCase();
    const val = keyMatch[2]!.trim();

    if (key === "description" && val.length > 0) {
      description = unquoteYamlScalar(val);
      continue;
    }
    if (key === "paths") {
      if (seenPathsKey) {
        return fail("Duplicate 'paths:' key in frontmatter");
      }
      seenPathsKey = true;
      if (val.length === 0) {
        inPathsList = true;
      } else if (val.startsWith("[") && val.endsWith("]")) {
        const inner = val.slice(1, -1).trim();
        if (inner.length === 0) {
          return fail("Empty inline array in frontmatter 'paths:'");
        }
        for (const part of inner.split(",")) {
          const trimmedPart = part.trim();
          if (isDisallowedUnquotedYamlScalar(trimmedPart)) {
            return fail("Non-string or empty item in frontmatter 'paths:' inline array");
          }
          const item = unquoteYamlScalar(trimmedPart);
          if (item.length === 0) {
            return fail("Empty item in frontmatter 'paths:' inline array");
          }
          rawPaths.push(item);
        }
      } else {
        if (isDisallowedUnquotedYamlScalar(val)) {
          return fail("Frontmatter 'paths:' must be a non-empty string or list of path globs");
        }
        const item = unquoteYamlScalar(val);
        if (item.length === 0) {
          return fail("Empty scalar in frontmatter 'paths:'");
        }
        rawPaths.push(item);
      }
    }
  }

  if (!seenPathsKey || rawPaths.length === 0) {
    return fail("Frontmatter must declare a non-empty top-level 'paths:' list");
  }

  return {
    ok: true,
    rawPaths,
    ...(description !== undefined ? { description } : {}),
    bodyMarkdown: lines.slice(endIdx + 1).join("\n"),
    bodyLineOffset: endIdx + 1,
  };
}

function discoverFlatClaudeRuleFiles(
  worktreePath: string,
  rejected: RejectedProposalItem[],
): string[] {
  let checkedDir: string;
  try {
    checkedDir = assertNoSymlinkSegments(worktreePath, ".claude/rules");
  } catch (error) {
    rejected.push({
      title: "[.claude/rules]",
      reason: sanitizeTextForRejection(error instanceof Error ? error.message : String(error)),
    });
    return [];
  }

  let stat;
  try {
    stat = lstatSync(checkedDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
      return [];
    }
    rejected.push({
      title: "[.claude/rules]",
      reason: sanitizeTextForRejection(error instanceof Error ? error.message : String(error)),
    });
    return [];
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    rejected.push({
      title: "[.claude/rules]",
      reason: ".claude/rules is not a regular directory (symlinks are refused)",
    });
    return [];
  }

  let entries;
  try {
    entries = readdirSync(checkedDir, { withFileTypes: true });
  } catch (error) {
    rejected.push({
      title: "[.claude/rules]",
      reason: sanitizeTextForRejection(error instanceof Error ? error.message : String(error)),
    });
    return [];
  }
  const mdFiles: string[] = [];
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      rejected.push({
        title: sanitizeTitleForRejection(`[.claude/rules/${entry.name}]`),
        reason: "Refused symlink inside .claude/rules",
      });
      continue;
    }
    if (entry.isFile() && entry.name.endsWith(".md")) {
      mdFiles.push(`.claude/rules/${entry.name}`);
    }
  }
  mdFiles.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return mdFiles.slice(0, MAX_CLAUDE_RULES_FILES);
}

function normalizeCandidateDedupKey(title: string, pathGlobs: readonly string[] | undefined): string {
  const globs = pathGlobs && pathGlobs.length > 0 ? JSON.stringify(pathGlobs) : "";
  return `${normalizeTitleKey(title)}|${globs}`;
}

/**
 * Distills verified immutable history (verified done tasks, capsules) into
 * `proposed` L1 memory candidates for human review (never self-promoting to active).
 */
export function distillScopedMemory(options: DistillMemoryOptions): DistillMemoryResult {
  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  const maxProposals = Math.max(1, Math.min(50, options.maxProposals ?? DEFAULT_MAX_CANDIDATES));
  const dryRun = options.dryRun === true;
  const db = openNodeSqliteAdapter(bound.dbPath, dryRun ? { readOnly: true } : undefined);
  try {
    if (!dryRun) {
      runMigrations(db);
    }
    const store = new AgentCarryStore(db);
    const project = store.getProject(bound.projectId);
    if (!project) {
      throw new EntityNotFoundError("project", bound.projectId);
    }

    const existingEntries = store.listMemoryEntries(bound.projectId);
    const existingTitleKeys = new Set(
      existingEntries
        .filter((e) => e.state === "active" || e.state === "proposed" || e.state === "quarantined")
        .map((e) => normalizeTitleKey(e.title)),
    );

    const tasks = store.listTasks(bound.projectId, bound.scopeId);
    const verifiedDoneTasks = tasks.filter(
      (t) => t.status === "done" && typeof t.verificationEvidenceJson === "string" && t.verificationEvidenceJson.length > 0,
    );
    const capsules = store.listCapsules(bound.projectId);

    const rawCandidates: CandidateMemoryProposal[] = [];

    for (const task of verifiedDoneTasks) {
      let verifiedCommit: string | null = null;
      try {
        const ev = JSON.parse(task.verificationEvidenceJson ?? "{}") as {
          passed?: unknown;
          gitHeadSha?: unknown;
          headSha?: unknown;
        };
        if (ev.passed !== true) {
          continue;
        }
        const sha = typeof ev.gitHeadSha === "string" ? ev.gitHeadSha : typeof ev.headSha === "string" ? ev.headSha : null;
        if (sha && /^[0-9a-f]{7,40}$/i.test(sha)) {
          verifiedCommit = sha;
        }
      } catch {
        continue;
      }
      const title = clampTextToTokenBudget(`Verified pattern from ${task.taskId}: ${task.title}`, 40);
      const originWhy = `Distilled from verified completed task ${task.taskId} in scope ${bound.scopeId} (task:${task.taskId})`;
      const triggerCond = `When modifying code or tests related to ${task.taskId}`;
      const body = fitCandidateBodyToSingleL1Budget(
        title,
        `Completed and verified task ${task.taskId} ("${task.title}")${
          task.acceptanceCommand ? ` via acceptance command "${task.acceptanceCommand}"` : ""
        }. Preserve this verified behavior when modifying related modules.`,
        originWhy,
        triggerCond,
      );
      const anchors = [`task:${task.taskId}`];
      if (verifiedCommit) {
        anchors.push(`commit:${verifiedCommit.slice(0, 12)}`);
      }
      rawCandidates.push({
        category: "convention",
        title,
        body,
        originWhy,
        triggerCond,
        extraAnchors: anchors,
      });
    }

    for (const cap of capsules) {
      if (!cap.reason && !cap.resumeCondition) {
        continue;
      }
      const title = clampTextToTokenBudget(
        `Hibernation lesson (${cap.capsuleId.slice(0, 12)}): ${cap.reason || cap.resumeCondition}`,
        40,
      );
      const capsuleAnchors: string[] = [];
      if (cap.gitHeadSha && /^[0-9a-f]{7,40}$/i.test(cap.gitHeadSha)) {
        capsuleAnchors.push(`commit:${cap.gitHeadSha.slice(0, 12)}`);
      } else {
        const relatedTaskId = [
          ...cap.inProgressTaskIds,
          ...cap.readyTaskIds,
          ...cap.suspendedTaskIds,
        ][0];
        if (relatedTaskId && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(relatedTaskId)) {
          capsuleAnchors.push(`task:${relatedTaskId}`);
        }
      }
      if (capsuleAnchors.length === 0) {
        continue;
      }
      const originWhy = `Distilled from hibernation capsule ${cap.capsuleId} (${capsuleAnchors.join(", ")})`;
      const triggerCond = "When resuming work after a hibernation or context switch";
      const body = fitCandidateBodyToSingleL1Budget(
        title,
        `Hibernation snapshot on ${cap.gitRef}: ${cap.summaryText}`,
        originWhy,
        triggerCond,
      );
      const anchors = capsuleAnchors;
      rawCandidates.push({
        category: "overview",
        title,
        body,
        originWhy,
        triggerCond,
        extraAnchors: anchors,
      });
    }

    let duplicateCount = 0;
    const deduped: CandidateMemoryProposal[] = [];
    const proposed: MemoryEntryRecord[] = [];
    const quarantined: MemoryEntryRecord[] = [];
    const rejected: RejectedProposalItem[] = [];

    for (const candidate of rawCandidates) {
      const secretRule = findSecretRuleInCandidate(candidate);
      if (secretRule) {
        rejected.push({
          title: sanitizeTitleForRejection(candidate.title),
          reason: `SECRET_DETECTED (${secretRule}): redacted from preview and persistence`,
        });
        continue;
      }
      const key = normalizeTitleKey(candidate.title);
      if (existingTitleKeys.has(key)) {
        duplicateCount += 1;
        continue;
      }
      existingTitleKeys.add(key);
      deduped.push(candidate);
      if (deduped.length >= maxProposals) {
        break;
      }
    }

    if (!dryRun) {
      for (const candidate of deduped) {
        try {
          const res = store.createMemoryEntry({
            workspaceId: project.workspaceId,
            projectId: bound.projectId,
            scopeId: bound.scopeId,
            tier: "L1_HOT",
            category: candidate.category,
            title: candidate.title,
            body: candidate.body,
            originWhy: candidate.originWhy,
            extraAnchors: candidate.extraAnchors,
            triggerCond: candidate.triggerCond,
            proposeOnly: true,
            actor: options.actor,
          });
          if (res.quarantined) {
            quarantined.push(res.record);
          } else {
            proposed.push(res.record);
          }
        } catch (error) {
          rejected.push({
            title: sanitizeTitleForRejection(candidate.title),
            reason:
              error instanceof SecurityGateError || error instanceof Error
                ? error.message
                : String(error),
          });
        }
      }
    }

    return {
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      dryRun,
      scannedVerifiedTasks: verifiedDoneTasks.length,
      scannedCapsules: capsules.length,
      candidateCount: deduped.length,
      duplicateCount,
      proposed,
      quarantined,
      rejected,
      preview: deduped,
    };
  } finally {
    db.close();
  }
}

interface ParsedMarkdownSection {
  readonly title: string;
  readonly body: string;
  readonly startLine: number;
}

function parseRuleSectionsFromMarkdown(markdown: string): ParsedMarkdownSection[] {
  const lines = markdown.replace(/\r\n/g, "\n").split("\n");
  const sections: ParsedMarkdownSection[] = [];
  let currentTitle: string | null = null;
  let currentStartLine = 1;
  let currentLines: string[] = [];
  let inFence = false;
  let fenceChar = "";

  const flush = (): void => {
    if (!currentTitle) {
      return;
    }
    const body = currentLines
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("<!--"))
      .join(" ")
      .trim();
    if (body.length >= 8) {
      sections.push({
        title: currentTitle,
        body,
        startLine: currentStartLine,
      });
    }
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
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
    if (inFence) {
      continue;
    }
    const headingMatch = /^#{2,3}\s+(.+?)\s*$/.exec(line);
    if (headingMatch) {
      flush();
      currentTitle = headingMatch[1]!.replace(/[`*_]/g, "").trim();
      currentStartLine = i + 1;
      currentLines = [];
    } else if (currentTitle) {
      currentLines.push(line);
    }
  }
  flush();

  // Fallback for single-H1 rule docs with bullet lists and no ##/### headings.
  if (sections.length === 0) {
    const topLines = lines
      .map((l) => l.trim())
      .filter((l) => l.length > 0 && !l.startsWith("<!--") && !l.startsWith("#"));
    const body = topLines.join(" ").trim();
    if (body.length >= 16) {
      const h1 = lines.find((l) => /^#\s+/.test(l))?.replace(/^#\s+/, "").trim() || "Root Rules";
      sections.push({ title: h1, body, startLine: 1 });
    }
  }
  return sections;
}

/**
 * Safely imports rules from repository `CLAUDE.md` / `AGENTS.md` (or a specified relative file)
 * into `proposed` L1 memory candidates with `file:<path>:<line>` evidence anchors and full
 * secret + MemoryTrap write-gate enforcement.
 */
export function importRulesToMemory(options: ImportRulesOptions): ImportRulesResult {
  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  const maxProposals = Math.max(1, Math.min(50, options.maxProposals ?? DEFAULT_MAX_CANDIDATES));
  const dryRun = options.dryRun === true;
  const sourceFiles: string[] = [];
  const rawCandidates: CandidateMemoryProposal[] = [];
  const rejected: RejectedProposalItem[] = [];

  const claudeRuleFiles = options.filePath
    ? []
    : discoverFlatClaudeRuleFiles(bound.worktreePath, rejected);
  const candidateRelPaths = options.filePath
    ? [normalizeImportCandidateRelPath(options.filePath)]
    : ["CLAUDE.md", "AGENTS.md", ...claudeRuleFiles];

  for (const relPath of candidateRelPaths) {
    const isClaudeScopedRule = relPath.startsWith(".claude/rules/");
    let fileRead: ReturnType<typeof readSmallRegularBytesUnderRoot> | null = null;
    try {
      fileRead = readSmallRegularBytesUnderRoot(
        bound.worktreePath,
        relPath,
        MAX_IMPORT_FILE_BYTES,
      );
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        fileRead = null;
      } else if (options.filePath) {
        throw new Error(
          sanitizeTextForRejection(error instanceof Error ? error.message : String(error)),
        );
      } else {
        rejected.push({
          title: sanitizeTitleForRejection(`[${relPath}]`),
          reason: sanitizeTextForRejection(error instanceof Error ? error.message : String(error)),
        });
        continue;
      }
    }
    if (!fileRead) {
      if (options.filePath) {
        throw new Error(`Import source file not found: "${sanitizeTextForRejection(relPath)}"`);
      }
      continue;
    }
    sourceFiles.push(sanitizeTextForRejection(relPath));
    const markdown = fileRead.bytes.toString("utf8");

    if (isClaudeScopedRule) {
      const parsedFm = parseClaudeRuleFrontmatter(markdown);
      if (!parsedFm.ok) {
        rejected.push({
          title: sanitizeTitleForRejection(`[${relPath}]`),
          reason: parsedFm.errorReason ?? "Invalid .claude/rules frontmatter",
        });
        continue;
      }
      let normalizedGlobs: string[];
      try {
        normalizedGlobs = normalizePathGlobs(parsedFm.rawPaths);
      } catch (error) {
        rejected.push({
          title: sanitizeTitleForRejection(`[${relPath}]`),
          reason: error instanceof Error ? error.message : String(error),
        });
        continue;
      }
      if (normalizedGlobs.length === 0) {
        rejected.push({
          title: sanitizeTitleForRejection(`[${relPath}]`),
          reason: "No valid path globs found in .claude/rules frontmatter",
        });
        continue;
      }
      const sections = parseRuleSectionsFromMarkdown(parsedFm.bodyMarkdown);
      const fallbackName = basename(relPath, ".md");
      for (const section of sections) {
        const effectiveTitle =
          parsedFm.description && (sections.length === 1 || section.title === "Root Rules")
            ? parsedFm.description
            : section.title === "Root Rules"
              ? fallbackName
              : section.title;
        const originalLine = section.startLine + parsedFm.bodyLineOffset;
        const anchor = `file:${relPath}:${originalLine}`;
        const title = clampTextToTokenBudget(`[${relPath}] ${effectiveTitle}`, 40);
        const originWhy = `Imported scoped rule from ${relPath} (${anchor})`;
        const triggerCond = `When editing files matching ${normalizedGlobs.join(", ")}`;
        const body = fitCandidateBodyToSingleL1Budget(title, section.body, originWhy, triggerCond);
        rawCandidates.push({
          tier: "L2_WARM",
          category: "convention",
          title,
          body,
          originWhy,
          triggerCond,
          extraAnchors: [anchor],
          pathGlobs: normalizedGlobs,
        });
      }
      continue;
    }

    const sections = parseRuleSectionsFromMarkdown(markdown);
    for (const section of sections) {
      const anchor = `file:${relPath}:${section.startLine}`;
      const title = clampTextToTokenBudget(`[${relPath}] ${section.title}`, 40);
      const originWhy = `Imported from ${relPath} section "${section.title}" (${anchor})`;
      const triggerCond = `When working in this repository (${relPath})`;
      const body = fitCandidateBodyToSingleL1Budget(title, section.body, originWhy, triggerCond);
      rawCandidates.push({
        tier: "L1_HOT",
        category: "convention",
        title,
        body,
        originWhy,
        triggerCond,
        extraAnchors: [anchor],
      });
    }
  }

  const db = openNodeSqliteAdapter(bound.dbPath, dryRun ? { readOnly: true } : undefined);
  try {
    if (!dryRun) {
      runMigrations(db);
    }
    const store = new AgentCarryStore(db);
    const project = store.getProject(bound.projectId);
    if (!project) {
      throw new EntityNotFoundError("project", bound.projectId);
    }

    const existingEntries = store.listMemoryEntries(bound.projectId);
    const existingKeys = new Set(
      existingEntries
        .filter((e) => e.state === "active" || e.state === "proposed" || e.state === "quarantined")
        .map((e) => normalizeCandidateDedupKey(e.title, e.pathGlobs)),
    );

    let duplicateCount = 0;
    const deduped: CandidateMemoryProposal[] = [];
    for (const candidate of rawCandidates) {
      const secretRule = findSecretRuleInCandidate(candidate);
      if (secretRule) {
        rejected.push({
          title: sanitizeTitleForRejection(candidate.title),
          reason: `SECRET_DETECTED (${secretRule}) at ${sanitizeTextForRejection(candidate.extraAnchors[0] ?? "unknown")}: redacted from preview and persistence`,
        });
        continue;
      }
      const key = normalizeCandidateDedupKey(candidate.title, candidate.pathGlobs);
      if (existingKeys.has(key)) {
        duplicateCount += 1;
        continue;
      }
      existingKeys.add(key);
      deduped.push(candidate);
      if (deduped.length >= maxProposals) {
        break;
      }
    }

    const proposed: MemoryEntryRecord[] = [];
    const quarantined: MemoryEntryRecord[] = [];

    if (!dryRun) {
      for (const candidate of deduped) {
        try {
          const res = store.createMemoryEntry({
            workspaceId: project.workspaceId,
            projectId: bound.projectId,
            scopeId: bound.scopeId,
            tier: candidate.tier ?? "L1_HOT",
            category: candidate.category,
            title: candidate.title,
            body: candidate.body,
            originWhy: candidate.originWhy,
            extraAnchors: candidate.extraAnchors,
            ...(candidate.pathGlobs && candidate.pathGlobs.length > 0
              ? { pathGlobs: candidate.pathGlobs }
              : {}),
            triggerCond: candidate.triggerCond,
            proposeOnly: true,
            actor: options.actor,
          });
          if (res.quarantined) {
            quarantined.push(res.record);
          } else {
            proposed.push(res.record);
          }
        } catch (error) {
          rejected.push({
            title: sanitizeTitleForRejection(candidate.title),
            reason:
              error instanceof SecurityGateError || error instanceof Error
                ? error.message
                : String(error),
          });
        }
      }
    }

    return {
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      dryRun,
      sourceFiles,
      candidateCount: deduped.length,
      duplicateCount,
      proposed,
      quarantined,
      rejected,
      preview: deduped,
    };
  } finally {
    db.close();
  }
}
