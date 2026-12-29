import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
  closeSync,
  constants as fsConstants,
  existsSync,
  fsyncSync,
  lstatSync,
  openSync,
  writeSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";

import {
  assertNoSymlinkPathPrefix,
  ensureSafeOutOfGitBackupDir,
  hasActiveMemoryBoundaryRule,
  publishFileExclusiveUnderRoot,
  readSmallRegularBytesUnderRoot,
  replaceExistingFileUnderRoot,
  resolveAgentCarryHome,
  resolveCanonicalPath,
} from "../core/index.js";
import { scanTextForSecrets } from "../security/index.js";
import { LEGACY_AGENTS_RULES_BRIDGES, renderAgentsRulesBridge } from "./codex-cli.js";

export const AGENTS_BRIDGE_START_MARKER = "<!-- agentcarry:bridge:start -->";
export const AGENTS_BRIDGE_END_MARKER = "<!-- agentcarry:bridge:end -->";
const MAX_SETUP_MERGE_BYTES = 128 * 1024;
const CONTROL_CHAR_RE = /[\0\r\n\p{C}\u00AD\u202A-\u202E\u2066-\u2069\u2028\u2029]/u;
const SAFE_COMMAND_RE = /^[A-Za-z0-9._/@:\\-]+$/;

export interface SetupBackupEntry {
  readonly actionId: string;
  readonly targetPath: string;
  readonly backupFileName: string;
  readonly beforeSha256: string;
  readonly afterSha256?: string;
  readonly fileMode: number;
}

interface MutableSetupBackupEntry {
  readonly actionId: string;
  readonly targetPath: string;
  readonly backupFileName: string;
  readonly beforeSha256: string;
  afterSha256?: string;
  readonly fileMode: number;
}

export interface SetupBackupRun {
  readonly runId: string;
  readonly backupDir: string;
  readonly entries: MutableSetupBackupEntry[];
}

export type HostFileBackupResult =
  | { readonly kind: "absent" }
  | { readonly kind: "backed_up"; readonly entry: SetupBackupEntry }
  | { readonly kind: "failed"; readonly reason: string };

export interface ExistingFileSnapshot {
  readonly content: string;
  readonly bytes: Buffer;
  readonly dev: number;
  readonly ino: number;
  readonly contentSha256: string;
  readonly fileMode: number;
}

export type MergeInspectionResult =
  | { readonly status: "already_configured" }
  | { readonly status: "ready_to_merge"; readonly mergedContent: string; readonly summary: string }
  | { readonly status: "manual_merge_required"; readonly reason: string };

export type UninstallInspectionResult =
  | { readonly status: "not_present" }
  | {
      readonly status: "ready_to_uninstall";
      readonly nextContent: string;
      readonly removeFile: boolean;
      readonly summary: string;
    }
  | { readonly status: "manual_required"; readonly reason: string };

/**
 * Validates `--command <cmd>` across CLI and host adapters (closes M7 / H-03):
 * rejects empty strings, control characters, whitespace, leading `-` option prefixes,
 * `..` path traversal segments, and high-confidence secret patterns.
 */
export function validateSetupCommand(rawCommand: string): string | null {
  if (!rawCommand || rawCommand.trim().length === 0) {
    return "CLI command must be non-empty.";
  }
  if (CONTROL_CHAR_RE.test(rawCommand) || /\s/.test(rawCommand)) {
    return "CLI command must not contain whitespace or control characters.";
  }
  if (rawCommand.startsWith("-")) {
    return 'CLI command must not start with "-" (prevents option confusion in host CLIs).';
  }
  if (rawCommand.includes("..")) {
    return 'CLI command must not contain ".." path traversal segments.';
  }
  if (scanTextForSecrets(rawCommand).length > 0) {
    return "CLI command contains a high-confidence secret pattern.";
  }
  if (!SAFE_COMMAND_RE.test(rawCommand)) {
    return "CLI command contains unsupported characters (allowed: letters, digits, . _ / @ : \\ -).";
  }
  return null;
}

function detectDominantEol(text: string): "\r\n" | "\n" {
  const crlfCount = (text.match(/\r\n/g) ?? []).length;
  const lfOnlyCount = (text.replace(/\r\n/g, "").match(/\n/g) ?? []).length;
  return crlfCount > 0 && crlfCount >= lfOnlyCount ? "\r\n" : "\n";
}

function formatBlockWithEol(lfText: string, eol: "\r\n" | "\n"): string {
  return eol === "\r\n" ? lfText.replace(/\n/g, "\r\n") : lfText;
}

function chmodStrictPosix(targetPath: string, mode: number): void {
  if (process.platform === "win32") {
    return;
  }
  chmodSync(targetPath, mode);
}

export function renderManagedAgentsBridgeBlock(eol: "\r\n" | "\n" = "\n"): string {
  const inner = renderAgentsRulesBridge().replace(/\r\n/g, "\n").trimEnd();
  return formatBlockWithEol(`${AGENTS_BRIDGE_START_MARKER}\n${inner}\n${AGENTS_BRIDGE_END_MARKER}\n`, eol);
}

function renderHostPointerBridgeInner(relPath: string): string {
  if (relPath === "CLAUDE.md") {
    return [
      "## AgentCarry Bridge",
      "",
      "@AGENTS.md",
      "Run `ac prime --changed` before editing; follow `AGENTS.md` for AgentCarry task/verify/handoff rules.",
      "",
    ].join("\n");
  }
  return [
    "## AgentCarry Bridge",
    "",
    "See `AGENTS.md` for standing project rules and run `ac prime --changed` before editing.",
    "",
  ].join("\n");
}

export function renderManagedHostPointerBridgeBlock(
  relPath: string,
  eol: "\r\n" | "\n" = "\n",
): string {
  const inner = renderHostPointerBridgeInner(relPath).replace(/\r\n/g, "\n").trimEnd();
  return formatBlockWithEol(`${AGENTS_BRIDGE_START_MARKER}\n${inner}\n${AGENTS_BRIDGE_END_MARKER}\n`, eol);
}

interface MarkerLineMatch {
  readonly kind: "start" | "end";
  readonly lineStartOffset: number;
  readonly lineEndOffset: number;
  readonly nextLineOffset: number;
}

interface MarkdownScanResult {
  readonly markers: readonly MarkerLineMatch[];
  readonly hasUnclosedFence: boolean;
  readonly hasMalformedMarkerLine: boolean;
  readonly nonFencedProse: string;
}

const MALFORMED_BRIDGE_MARKER_RE = /agentcarry\s*:\s*bridge\s*:\s*(?:start|end)/i;

function rejectIfMergedContentExceedsLimit(
  mergedContent: string,
  targetLabel: string,
): MergeInspectionResult | null {
  const byteLen = Buffer.byteLength(mergedContent, "utf8");
  if (byteLen > MAX_SETUP_MERGE_BYTES) {
    return {
      status: "manual_merge_required",
      reason: `Merging AgentCarry config into ${targetLabel} would produce ${byteLen} bytes, exceeding the ${MAX_SETUP_MERGE_BYTES}-byte automatic merge limit; merge manually so future updates and uninstall remain reversible.`,
    };
  }
  return null;
}

/**
 * Single unified Markdown scanner outside CommonMark fenced code blocks (``` or ~~~).
 * Tracks unclosed fences and non-canonical marker lines so callers fail closed instead of
 * appending inside an open fence or alongside broken markers (closes B-05/M1/R2-H4/v1.6.5-Nit-2).
 */
function scanMarkdownFencesAndMarkers(raw: string): MarkdownScanResult {
  const markers: MarkerLineMatch[] = [];
  const proseLines: string[] = [];
  let hasMalformedMarkerLine = false;
  let offset = 0;
  let activeFenceChar: "`" | "~" | null = null;
  let activeFenceLen = 0;

  while (offset < raw.length) {
    const nlIdx = raw.indexOf("\n", offset);
    const hasNl = nlIdx !== -1;
    const rawLineEnd = hasNl ? nlIdx : raw.length;
    const lineWithoutCr =
      rawLineEnd > offset && raw.charCodeAt(rawLineEnd - 1) === 0x0d
        ? raw.slice(offset, rawLineEnd - 1)
        : raw.slice(offset, rawLineEnd);
    const nextOffset = hasNl ? nlIdx + 1 : raw.length;

    const fenceMatch = /^[ ]{0,3}(`{3,}|~{3,})(.*)$/.exec(lineWithoutCr);
    if (fenceMatch) {
      const ch = fenceMatch[1]![0] as "`" | "~";
      const len = fenceMatch[1]!.length;
      const tail = fenceMatch[2] ?? "";
      if (activeFenceChar === null) {
        // CommonMark: backtick fence info string cannot contain backticks;
        // such lines are normal prose and fall through to prose/marker scanning below.
        if (!(ch === "`" && tail.includes("`"))) {
          activeFenceChar = ch;
          activeFenceLen = len;
          offset = nextOffset;
          continue;
        }
      } else if (ch === activeFenceChar && len >= activeFenceLen && tail.trim().length === 0) {
        activeFenceChar = null;
        activeFenceLen = 0;
        offset = nextOffset;
        continue;
      }
    }

    if (activeFenceChar === null) {
      proseLines.push(lineWithoutCr);
      const trimmed = lineWithoutCr.trim();
      if (/^<!--\s*agentcarry:bridge:start\s*-->$/.test(trimmed)) {
        markers.push({
          kind: "start",
          lineStartOffset: offset,
          lineEndOffset: rawLineEnd,
          nextLineOffset: nextOffset,
        });
      } else if (/^<!--\s*agentcarry:bridge:end\s*-->$/.test(trimmed)) {
        markers.push({
          kind: "end",
          lineStartOffset: offset,
          lineEndOffset: rawLineEnd,
          nextLineOffset: nextOffset,
        });
      } else if (MALFORMED_BRIDGE_MARKER_RE.test(trimmed)) {
        hasMalformedMarkerLine = true;
      }
    }

    offset = nextOffset;
  }

  return {
    markers,
    hasUnclosedFence: activeFenceChar !== null,
    hasMalformedMarkerLine,
    nonFencedProse: proseLines.join("\n"),
  };
}

function isExactCurrentBridgeInner(innerRaw: string): boolean {
  const normActual = innerRaw.replace(/\r\n/g, "\n").trim();
  const normExpected = renderAgentsRulesBridge().replace(/\r\n/g, "\n").trim();
  return normActual === normExpected;
}

function isLegacyManagedBridgeInner(innerRaw: string): boolean {
  const normActual = innerRaw.replace(/\r\n/g, "\n").trim();
  return LEGACY_AGENTS_RULES_BRIDGES.some(
    (legacy) => normActual === legacy.replace(/\r\n/g, "\n").trim(),
  );
}

/**
 * Inspects an existing AGENTS.md file and determines whether the managed AgentCarry
 * continuity bridge can be safely appended without altering user bytes (closes B-05, M1, M2, M3, R2-H4).
 *
 * - Markers inside fenced code blocks are ignored; unclosed fences fail closed.
 * - Customized content inside managed markers triggers `manual_merge_required` (never clobbered).
 * - Outside the managed block, original bytes (including trailing newlines, mixed EOL, and BOM) are preserved verbatim.
 */
export function inspectAgentsMdMerge(existingContent: string): MergeInspectionResult {
  const eol = detectDominantEol(existingContent);
  const scan = scanMarkdownFencesAndMarkers(existingContent);

  if (scan.hasUnclosedFence) {
    return {
      status: "manual_merge_required",
      reason:
        "AGENTS.md contains an unclosed fenced code block; refusing automatic append to preserve document structure.",
    };
  }
  if (scan.hasMalformedMarkerLine) {
    return {
      status: "manual_merge_required",
      reason:
        "AGENTS.md has malformed or non-canonical AgentCarry bridge marker syntax; resolve manually.",
    };
  }

  const markers = scan.markers;
  if (markers.length > 0) {
    const starts = markers.filter((m) => m.kind === "start");
    const ends = markers.filter((m) => m.kind === "end");
    if (
      starts.length !== 1 ||
      ends.length !== 1 ||
      starts[0]!.lineStartOffset >= ends[0]!.lineStartOffset
    ) {
      return {
        status: "manual_merge_required",
        reason:
          "AGENTS.md has malformed or duplicate AgentCarry bridge markers; resolve manually.",
      };
    }

    const startM = starts[0]!;
    const endM = ends[0]!;
    const currentInner = existingContent.slice(startM.nextLineOffset, endM.lineStartOffset);
    if (isExactCurrentBridgeInner(currentInner)) {
      return { status: "already_configured" };
    }
    if (isLegacyManagedBridgeInner(currentInner)) {
      // Lossless in-place upgrade of an unmodified legacy managed bridge; bytes outside
      // the markers (including mixed EOL and BOM) are preserved verbatim.
      const nextInner = formatBlockWithEol(
        `${renderAgentsRulesBridge().replace(/\r\n/g, "\n").trimEnd()}\n`,
        eol,
      );
      const mergedContent = `${existingContent.slice(0, startM.nextLineOffset)}${nextInner}${existingContent.slice(endM.lineStartOffset)}`;
      const sizeRejection = rejectIfMergedContentExceedsLimit(mergedContent, "AGENTS.md");
      if (sizeRejection) {
        return sizeRejection;
      }
      return {
        status: "ready_to_merge",
        mergedContent,
        summary:
          "Upgrade managed AgentCarry continuity bridge in AGENTS.md to compact template (preserves user text).",
      };
    }

    // Refuse to overwrite a customized managed block (B-05 / M2).
    return {
      status: "manual_merge_required",
      reason:
        "Managed AgentCarry bridge block in AGENTS.md was customized; refusing to overwrite user edits automatically.",
    };
  }

  // Unmanaged file: check non-fenced prose only so fenced documentation examples never
  // false-trigger manual merge or block appending the managed bridge (B-05 / M1).
  if (/AgentCarry|ac prime/i.test(scan.nonFencedProse)) {
    if (hasActiveMemoryBoundaryRule(scan.nonFencedProse)) {
      return { status: "already_configured" };
    }
    return {
      status: "manual_merge_required",
      reason:
        "AGENTS.md already exists without full AgentCarry bridge (including Memory Boundary); merge snippet manually.",
    };
  }

  // Preserve every byte of existingContent verbatim; fail closed when non-empty file has no
  // trailing newline so uninstall is mathematically byte-reversible for every auto-merged file (closes R2-H4).
  if (existingContent.length > 0 && !existingContent.endsWith("\n")) {
    return {
      status: "manual_merge_required",
      reason:
        "Existing AGENTS.md does not end with a trailing newline; append a newline or merge the AgentCarry bridge manually to preserve byte-exact reversibility.",
    };
  }
  const managed = renderManagedAgentsBridgeBlock(eol);
  const mergedContent =
    existingContent.length === 0 ? managed : `${existingContent}${eol}${managed}`;
  const sizeRejection = rejectIfMergedContentExceedsLimit(mergedContent, "AGENTS.md");
  if (sizeRejection) {
    return sizeRejection;
  }
  return {
    status: "ready_to_merge",
    mergedContent,
    summary: "Append managed AgentCarry continuity bridge to existing AGENTS.md (preserves user text).",
  };
}

export function inspectAgentsMdUninstall(existingContent: string): UninstallInspectionResult {
  const scan = scanMarkdownFencesAndMarkers(existingContent);
  if (scan.hasUnclosedFence) {
    return {
      status: "manual_required",
      reason: "AGENTS.md contains an unclosed fenced code block; remove bridge manually.",
    };
  }
  if (scan.hasMalformedMarkerLine) {
    return {
      status: "manual_required",
      reason:
        "AGENTS.md has malformed or non-canonical AgentCarry bridge marker syntax; remove manually.",
    };
  }

  const markers = scan.markers;
  if (markers.length === 0) {
    if (/AgentCarry|ac prime/i.test(scan.nonFencedProse)) {
      return {
        status: "manual_required",
        reason: "AGENTS.md contains an unmanaged AgentCarry bridge without markers; edit manually.",
      };
    }
    return { status: "not_present" };
  }

  const starts = markers.filter((m) => m.kind === "start");
  const ends = markers.filter((m) => m.kind === "end");
  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    starts[0]!.lineStartOffset >= ends[0]!.lineStartOffset
  ) {
    return {
      status: "manual_required",
      reason: "AGENTS.md has malformed or duplicate AgentCarry markers; remove manually.",
    };
  }

  const startM = starts[0]!;
  const endM = ends[0]!;
  const currentInner = existingContent.slice(startM.nextLineOffset, endM.lineStartOffset);
  if (!isExactCurrentBridgeInner(currentInner) && !isLegacyManagedBridgeInner(currentInner)) {
    return {
      status: "manual_required",
      reason:
        "Managed AgentCarry bridge block in AGENTS.md contains user customizations; refusing automatic removal.",
    };
  }

  // Preserve exact bytes outside the managed block; only strip the single managed separator EOL (closes M3 / R2-H4).
  const rawBefore = existingContent.slice(0, startM.lineStartOffset);
  const rawAfter = existingContent.slice(endM.nextLineOffset);

  if (rawBefore.length === 0 && rawAfter.length === 0) {
    return {
      status: "ready_to_uninstall",
      nextContent: "",
      removeFile: true,
      summary: "Remove managed AgentCarry bridge block from AGENTS.md.",
    };
  }

  const stripOneTrailingSeparator = (text: string): string => {
    // Strip at most ONE trailing EOL that precedes the managed block when preceded by another EOL.
    if (text.endsWith("\r\n")) {
      const candidate = text.slice(0, -2);
      if (candidate.endsWith("\r\n") || candidate.endsWith("\n")) {
        return candidate;
      }
    } else if (text.endsWith("\n")) {
      const candidate = text.slice(0, -1);
      if (candidate.endsWith("\r\n") || candidate.endsWith("\n")) {
        return candidate;
      }
    }
    return text;
  };

  let nextContent: string;
  if (rawBefore.length > 0 && rawAfter.length === 0) {
    nextContent = stripOneTrailingSeparator(rawBefore);
  } else if (rawBefore.length === 0 && rawAfter.length > 0) {
    // Preserve rawAfter verbatim so user-added leading blank lines after the block are never lost (R2-H4).
    nextContent = rawAfter;
  } else {
    const beforePart = stripOneTrailingSeparator(rawBefore);
    nextContent = `${beforePart}${rawAfter}`;
  }

  return {
    status: "ready_to_uninstall",
    nextContent,
    // Never delete a file that had non-empty user bytes (even whitespace) outside the managed block (R2-H4).
    removeFile: false,
    summary: "Remove managed AgentCarry bridge block from AGENTS.md.",
  };
}

function isExactCurrentHostPointerInner(innerRaw: string, relPath: string): boolean {
  const normActual = innerRaw.replace(/\r\n/g, "\n").trim();
  const normExpected = renderHostPointerBridgeInner(relPath).replace(/\r\n/g, "\n").trim();
  return normActual === normExpected;
}

/**
 * Inspects an existing secondary host instruction file (e.g. CLAUDE.md, GEMINI.md,
 * .github/copilot-instructions.md, .windsurfrules, .clinerules) and determines whether
 * a compact managed pointer to AGENTS.md + `ac prime --changed` can be appended safely.
 *
 * - Never creates files; never duplicates full AGENTS.md prose; never overwrites user edits.
 * - Enforces unclosed-fence checks, single well-formed marker pair, and trailing-newline
 *   reversibility identical to `inspectAgentsMdMerge`.
 */
export function inspectHostPointerBridgeMerge(
  existingContent: string,
  relPath: string,
): MergeInspectionResult {
  const eol = detectDominantEol(existingContent);
  const scan = scanMarkdownFencesAndMarkers(existingContent);

  if (scan.hasUnclosedFence) {
    return {
      status: "manual_merge_required",
      reason: `${relPath} contains an unclosed fenced code block; refusing automatic append to preserve document structure.`,
    };
  }
  if (scan.hasMalformedMarkerLine) {
    return {
      status: "manual_merge_required",
      reason: `${relPath} has malformed or non-canonical AgentCarry bridge marker syntax; resolve manually.`,
    };
  }

  const markers = scan.markers;
  if (markers.length > 0) {
    const starts = markers.filter((m) => m.kind === "start");
    const ends = markers.filter((m) => m.kind === "end");
    if (
      starts.length !== 1 ||
      ends.length !== 1 ||
      starts[0]!.lineStartOffset >= ends[0]!.lineStartOffset
    ) {
      return {
        status: "manual_merge_required",
        reason: `${relPath} has malformed or duplicate AgentCarry bridge markers; resolve manually.`,
      };
    }

    const startM = starts[0]!;
    const endM = ends[0]!;
    const currentInner = existingContent.slice(startM.nextLineOffset, endM.lineStartOffset);
    if (isExactCurrentHostPointerInner(currentInner, relPath)) {
      return { status: "already_configured" };
    }
    return {
      status: "manual_merge_required",
      reason: `Managed AgentCarry bridge block in ${relPath} was customized; refusing to overwrite user edits automatically.`,
    };
  }

  // Unmanaged file: if non-fenced prose already bridges AGENTS.md or ac prime, leave untouched.
  if (/(?<![A-Za-z0-9_-])AGENTS\.md(?![A-Za-z0-9_-])|\bac\s+prime\b/i.test(scan.nonFencedProse)) {
    return { status: "already_configured" };
  }

  if (existingContent.length > 0 && !existingContent.endsWith("\n")) {
    return {
      status: "manual_merge_required",
      reason: `Existing ${relPath} does not end with a trailing newline; append a newline or merge the AgentCarry bridge manually to preserve byte-exact reversibility.`,
    };
  }

  const managed = renderManagedHostPointerBridgeBlock(relPath, eol);
  const mergedContent =
    existingContent.length === 0 ? managed : `${existingContent}${eol}${managed}`;
  const sizeRejection = rejectIfMergedContentExceedsLimit(mergedContent, relPath);
  if (sizeRejection) {
    return sizeRejection;
  }
  return {
    status: "ready_to_merge",
    mergedContent,
    summary: `Append compact managed AgentCarry bridge pointer to existing ${relPath} (preserves user text).`,
  };
}

/**
 * Surgically removes the exact managed AgentCarry pointer block from an existing secondary
 * host instruction file while preserving every user byte verbatim. Never deletes the host file.
 */
export function inspectHostPointerBridgeUninstall(
  existingContent: string,
  relPath: string,
): UninstallInspectionResult {
  const scan = scanMarkdownFencesAndMarkers(existingContent);
  if (scan.hasUnclosedFence) {
    return {
      status: "manual_required",
      reason: `${relPath} contains an unclosed fenced code block; remove bridge manually.`,
    };
  }
  if (scan.hasMalformedMarkerLine) {
    return {
      status: "manual_required",
      reason: `${relPath} has malformed or non-canonical AgentCarry bridge marker syntax; remove manually.`,
    };
  }

  const markers = scan.markers;
  if (markers.length === 0) {
    if (/\bAgentCarry\b|\bac\s+prime\b/i.test(scan.nonFencedProse)) {
      return {
        status: "manual_required",
        reason: `${relPath} contains an unmanaged AgentCarry reference without markers; edit manually.`,
      };
    }
    return { status: "not_present" };
  }

  const starts = markers.filter((m) => m.kind === "start");
  const ends = markers.filter((m) => m.kind === "end");
  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    starts[0]!.lineStartOffset >= ends[0]!.lineStartOffset
  ) {
    return {
      status: "manual_required",
      reason: `${relPath} has malformed or duplicate AgentCarry markers; remove manually.`,
    };
  }

  const startM = starts[0]!;
  const endM = ends[0]!;
  const currentInner = existingContent.slice(startM.nextLineOffset, endM.lineStartOffset);
  if (!isExactCurrentHostPointerInner(currentInner, relPath)) {
    return {
      status: "manual_required",
      reason: `Managed AgentCarry bridge block in ${relPath} contains user customizations; refusing automatic removal.`,
    };
  }

  const rawBefore = existingContent.slice(0, startM.lineStartOffset);
  const rawAfter = existingContent.slice(endM.nextLineOffset);

  const stripOneTrailingSeparator = (text: string): string => {
    if (text.endsWith("\r\n")) {
      const candidate = text.slice(0, -2);
      if (candidate.endsWith("\r\n") || candidate.endsWith("\n")) {
        return candidate;
      }
    } else if (text.endsWith("\n")) {
      const candidate = text.slice(0, -1);
      if (candidate.endsWith("\r\n") || candidate.endsWith("\n")) {
        return candidate;
      }
    }
    return text;
  };

  let nextContent: string;
  if (rawBefore.length === 0 && rawAfter.length === 0) {
    nextContent = "";
  } else if (rawBefore.length > 0 && rawAfter.length === 0) {
    nextContent = stripOneTrailingSeparator(rawBefore);
  } else if (rawBefore.length === 0 && rawAfter.length > 0) {
    nextContent = rawAfter;
  } else {
    nextContent = `${stripOneTrailingSeparator(rawBefore)}${rawAfter}`;
  }

  return {
    status: "ready_to_uninstall",
    nextContent,
    // Secondary host files pre-existed before `ac setup`; restore bytes without deleting the user's file.
    removeFile: false,
    summary: `Remove managed AgentCarry bridge pointer from ${relPath}.`,
  };
}

function canonicalizeDecimalLiteral(
  literal: string,
): { readonly neg: boolean; readonly digits: string; readonly exp10: number } | null {
  const m = /^(-?)(\d+)(?:\.(\d+))?(?:[eE]([+-]?\d+))?$/.exec(literal);
  if (!m) {
    return null;
  }
  const neg = m[1] === "-";
  const intPart = m[2]!;
  const fracPart = m[3] ?? "";
  const expPart = m[4] ? Number.parseInt(m[4], 10) : 0;
  if (!Number.isSafeInteger(expPart)) {
    return null;
  }
  let combined = `${intPart}${fracPart}`;
  let exp10 = expPart - fracPart.length;
  combined = combined.replace(/^0+/, "");
  if (combined.length === 0) {
    return { neg, digits: "0", exp10: 0 };
  }
  const strippedTrailing = combined.replace(/0+$/, "");
  exp10 += combined.length - strippedTrailing.length;
  return { neg, digits: strippedTrailing, exp10 };
}

/**
 * Verifies that ANY RFC 8259 numeric literal (integer, decimal, or scientific notation)
 * round-trips through IEEE-754 `Number` and `JSON.stringify` with zero precision loss
 * or underflow/overflow (closes H-08 / R2-H3: e.g. `9007199254740993.0`, `1e-999`, `1e999`).
 */
function isLosslessJsonNumber(rawNum: string, parsedNum: number): boolean {
  if (!Number.isFinite(parsedNum)) {
    return false;
  }
  const rawCanon = canonicalizeDecimalLiteral(rawNum);
  const serialized = JSON.stringify(parsedNum);
  const parsedCanon = canonicalizeDecimalLiteral(serialized);
  if (!rawCanon || !parsedCanon) {
    return false;
  }
  return (
    rawCanon.neg === parsedCanon.neg &&
    rawCanon.digits === parsedCanon.digits &&
    rawCanon.exp10 === parsedCanon.exp10
  );
}

/**
 * Parses a strict JSON object (RFC 8259) while rejecting:
 * - JSONC comments (`//`, `/*`), trailing commas, non-object roots
 * - Duplicate keys within the same object at any nesting depth (post-decode comparison)
 * - Numbers that cannot round-trip safely through JS Number (e.g. `1e999`, `9007199254740993`, closes H-08)
 */
export function parseStrictJsonValueNoDuplicates(raw: string): unknown | undefined {
  const src = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
  let pos = 0;
  const len = src.length;

  const skipWs = (): void => {
    while (pos < len) {
      const ch = src.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0a || ch === 0x0d) {
        pos += 1;
      } else {
        break;
      }
    }
  };

  const parseString = (): string | null => {
    if (src.charCodeAt(pos) !== 0x22 /* " */) {
      return null;
    }
    const start = pos;
    pos += 1;
    while (pos < len) {
      const ch = src.charCodeAt(pos);
      if (ch === 0x5c /* \ */) {
        pos += 2;
        continue;
      }
      if (ch === 0x22 /* " */) {
        pos += 1;
        try {
          return JSON.parse(src.slice(start, pos)) as string;
        } catch {
          return null;
        }
      }
      if (ch < 0x20) {
        return null;
      }
      pos += 1;
    }
    return null;
  };

  const parseValue = (depth: number): boolean => {
    if (depth > 64) {
      return false;
    }
    skipWs();
    if (pos >= len) {
      return false;
    }
    const ch = src[pos]!;
    if (ch === "{") {
      return parseObject(depth + 1);
    }
    if (ch === "[") {
      pos += 1;
      skipWs();
      if (src[pos] === "]") {
        pos += 1;
        return true;
      }
      while (pos < len) {
        if (!parseValue(depth + 1)) {
          return false;
        }
        skipWs();
        if (src[pos] === ",") {
          pos += 1;
          continue;
        }
        if (src[pos] === "]") {
          pos += 1;
          return true;
        }
        return false;
      }
      return false;
    }
    if (ch === '"') {
      return parseString() !== null;
    }
    if (ch === "t" && src.startsWith("true", pos)) {
      pos += 4;
      return true;
    }
    if (ch === "f" && src.startsWith("false", pos)) {
      pos += 5;
      return true;
    }
    if (ch === "n" && src.startsWith("null", pos)) {
      pos += 4;
      return true;
    }
    const numMatch = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(src.slice(pos));
    if (numMatch) {
      const rawNum = numMatch[0];
      const parsedNum = Number(rawNum);
      if (!isLosslessJsonNumber(rawNum, parsedNum)) {
        return false;
      }
      pos += rawNum.length;
      return true;
    }
    return false;
  };

  const parseObject = (depth: number): boolean => {
    if (src[pos] !== "{") {
      return false;
    }
    pos += 1;
    skipWs();
    if (src[pos] === "}") {
      pos += 1;
      return true;
    }
    const seenKeys = new Set<string>();
    while (pos < len) {
      skipWs();
      const key = parseString();
      if (key === null) {
        return false;
      }
      if (seenKeys.has(key)) {
        return false;
      }
      seenKeys.add(key);
      skipWs();
      if (src[pos] !== ":") {
        return false;
      }
      pos += 1;
      if (!parseValue(depth + 1)) {
        return false;
      }
      skipWs();
      if (src[pos] === ",") {
        pos += 1;
        continue;
      }
      if (src[pos] === "}") {
        pos += 1;
        return true;
      }
      return false;
    }
    return false;
  };

  skipWs();
  if (!parseValue(0)) {
    return undefined;
  }
  skipWs();
  if (pos !== len) {
    return undefined;
  }

  try {
    return JSON.parse(src) as unknown;
  } catch {
    return undefined;
  }
}

export function parseStrictJsonObjectNoDuplicates(raw: string): Record<string, unknown> | null {
  const parsed = parseStrictJsonValueNoDuplicates(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  return parsed as Record<string, unknown>;
}

function serializeJsonPreservingBomAndEol(
  value: Record<string, unknown>,
  originalRaw: string,
  pretty = true,
): string {
  const hasBom = originalRaw.charCodeAt(0) === 0xfeff;
  const eol = detectDominantEol(originalRaw);
  const rawJson = pretty ? JSON.stringify(value, null, 2) : JSON.stringify(value);
  const body = formatBlockWithEol(`${rawJson}\n`, eol);
  return hasBom ? `\uFEFF${body}` : body;
}

/**
 * Serializes JSON for uninstall without inflating a compact `<128 KiB` input past
 * `MAX_SETUP_MERGE_BYTES` (closes v1.6.6 audit Nit-1). Falls back to compact JSON
 * preserving BOM/EOL when pretty-printing would exceed the limit, and returns `null`
 * (fail closed -> manual_required) if even compact output would still exceed it.
 */
export function serializeJsonWithinSetupLimit(
  value: Record<string, unknown>,
  originalRaw: string,
): string | null {
  const prettyContent = serializeJsonPreservingBomAndEol(value, originalRaw, true);
  if (Buffer.byteLength(prettyContent, "utf8") <= MAX_SETUP_MERGE_BYTES) {
    return prettyContent;
  }
  const compactContent = serializeJsonPreservingBomAndEol(value, originalRaw, false);
  if (Buffer.byteLength(compactContent, "utf8") <= MAX_SETUP_MERGE_BYTES) {
    return compactContent;
  }
  return null;
}

/** Event names carrying AgentCarry checkpoint hooks (M2: SessionStart + 3 checkpoint events). */
const CLAUDE_MANAGED_HOOK_EVENT_NAMES = [
  "SessionStart",
  "PreCompact",
  "Stop",
  "SessionEnd",
] as const;

type ClaudeManagedHookEventName = (typeof CLAUDE_MANAGED_HOOK_EVENT_NAMES)[number];

function normalizeExpectedBin(expectedCommand: string): string {
  const trimmed = expectedCommand.trim();
  const match = /^(.+)\s+hook\s+claude-session-start$/.exec(trimmed);
  return match ? match[1]!.trim() : trimmed || "ac";
}

function managedHookCommandForEvent(
  eventName: ClaudeManagedHookEventName,
  expectedCommand: string,
): string {
  const bin = normalizeExpectedBin(expectedCommand);
  if (eventName === "SessionStart") {
    return `${bin} hook claude-session-start`;
  }
  return `${bin} hook claude-checkpoint --event ${eventName}`;
}

function managedBinAliases(expectedCommand: string): readonly string[] {
  const bin = normalizeExpectedBin(expectedCommand);
  // Only treat standard `ac` and `agentcarry` aliases as interchangeable; custom binary
  // paths must match strictly so mixed-version hook configs fail closed (closes R2-M04 / N-06).
  if (bin === "ac" || bin === "agentcarry") {
    return ["ac", "agentcarry"];
  }
  return [bin];
}

function isManagedClaudeHookCommandForEvent(
  cmd: unknown,
  expectedCommand: string,
  eventName: ClaudeManagedHookEventName,
): boolean {
  if (typeof cmd !== "string") {
    return false;
  }
  const trimmed = cmd.trim();
  const bins = managedBinAliases(expectedCommand);
  if (eventName === "SessionStart") {
    return bins.some((bin) => trimmed === `${bin} hook claude-session-start`);
  }
  return bins.some((bin) => trimmed === `${bin} hook claude-checkpoint --event ${eventName}`);
}

/**
 * Recognizes ANY AgentCarry Claude hook command (exact, custom binary path, wrong event,
 * whitespace variant, or extra flags) so both merge and uninstall fail closed (closes R2-M04 / N-06).
 */
const ANY_AC_CLAUDE_HOOK_CMD_RE = /(?:^|\s)hook\s+claude-(?:session-start|checkpoint)(?:\s|$)/;

function isAnyAgentCarryClaudeHookCommand(cmd: unknown, expectedCommand: string): boolean {
  if (typeof cmd !== "string") {
    return false;
  }
  const trimmed = cmd.trim();
  if (ANY_AC_CLAUDE_HOOK_CMD_RE.test(trimmed)) {
    return true;
  }
  const bins = managedBinAliases(expectedCommand);
  return bins.some(
    (bin) =>
      trimmed === `${bin} hook claude-session-start` ||
      trimmed.startsWith(`${bin} hook claude-session-start `) ||
      trimmed === `${bin} hook claude-checkpoint` ||
      trimmed.startsWith(`${bin} hook claude-checkpoint `),
  );
}

function isExactManagedHookObjectForEvent(
  hook: unknown,
  expectedCommand: string,
  eventName: ClaudeManagedHookEventName,
): boolean {
  if (!hook || typeof hook !== "object" || Array.isArray(hook)) {
    return false;
  }
  const obj = hook as Record<string, unknown>;
  const keys = Object.keys(obj);
  if (keys.length !== 2 || !keys.includes("type") || !keys.includes("command")) {
    return false;
  }
  return (
    obj.type === "command" &&
    isManagedClaudeHookCommandForEvent(obj.command, expectedCommand, eventName)
  );
}

const DEFAULT_SESSION_START_MATCHERS: readonly string[] = ["", "startup|resume|compact|clear|fork"];

function isDefaultManagedGroupShape(
  obj: Record<string, unknown>,
  eventName: ClaudeManagedHookEventName,
): boolean {
  const otherKeys = Object.keys(obj).filter((k) => k !== "hooks");
  return (
    otherKeys.length === 0 ||
    (eventName === "SessionStart" &&
      otherKeys.length === 1 &&
      otherKeys[0] === "matcher" &&
      typeof obj.matcher === "string" &&
      DEFAULT_SESSION_START_MATCHERS.includes(obj.matcher))
  );
}

/**
 * Shared structured classifier for both merge and uninstall (closes H-05 / M-2):
 * distinguishes `exact_managed` entries in default-shaped groups from `customized`
 * AgentCarry entries (extra fields, custom flags, wrong event, or custom outer matcher).
 */
function inspectClaudeEventList(
  eventList: readonly unknown[],
  expectedCommand: string,
  eventName: ClaudeManagedHookEventName,
): { readonly hasExactManaged: boolean; readonly hasCustomized: boolean } {
  let hasExactManaged = false;
  let hasCustomized = false;
  for (const entry of eventList) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
      continue;
    }
    const obj = entry as Record<string, unknown>;
    if (Array.isArray(obj.hooks)) {
      const groupDefault = isDefaultManagedGroupShape(obj, eventName);
      for (const h of obj.hooks) {
        if (isExactManagedHookObjectForEvent(h, expectedCommand, eventName)) {
          if (groupDefault) {
            hasExactManaged = true;
          } else {
            hasCustomized = true;
          }
          continue;
        }
        if (
          h !== null &&
          typeof h === "object" &&
          !Array.isArray(h) &&
          isAnyAgentCarryClaudeHookCommand((h as Record<string, unknown>).command, expectedCommand)
        ) {
          hasCustomized = true;
        }
      }
      continue;
    }
    if (isAnyAgentCarryClaudeHookCommand(obj.command, expectedCommand)) {
      hasCustomized = true;
    }
  }
  return { hasExactManaged, hasCustomized };
}

export function inspectClaudeHookJsonMerge(
  existingContent: string,
  command: string,
): MergeInspectionResult {
  const parsed = parseStrictJsonObjectNoDuplicates(existingContent);
  if (!parsed) {
    return {
      status: "manual_merge_required",
      reason:
        "Existing .claude/settings.local.json is not safe strict JSON (comments, duplicate keys, unsafe numbers, or invalid syntax); merge hook snippet manually.",
    };
  }

  const hooksVal = parsed.hooks;
  if (hooksVal !== undefined && (hooksVal === null || typeof hooksVal !== "object" || Array.isArray(hooksVal))) {
    return {
      status: "manual_merge_required",
      reason: 'Existing .claude/settings.local.json has non-object "hooks" field; merge manually.',
    };
  }

  const hooksObj: Record<string, unknown> = hooksVal ? { ...(hooksVal as Record<string, unknown>) } : {};

  // Fail-closed: every managed event name present in user config must be an array
  // and must not contain customized AgentCarry hooks (extra flags/fields/matchers).
  const eventStates = new Map<
    ClaudeManagedHookEventName,
    { readonly hasExactManaged: boolean; readonly hasCustomized: boolean }
  >();
  for (const eventName of CLAUDE_MANAGED_HOOK_EVENT_NAMES) {
    const eventVal = hooksObj[eventName];
    if (eventVal !== undefined && !Array.isArray(eventVal)) {
      return {
        status: "manual_merge_required",
        reason: `Existing .claude/settings.local.json has non-array "hooks.${eventName}" field; merge manually.`,
      };
    }
    const state = inspectClaudeEventList(Array.isArray(eventVal) ? eventVal : [], command, eventName);
    if (state.hasCustomized) {
      return {
        status: "manual_merge_required",
        reason: `Existing .claude/settings.local.json has a customized AgentCarry hook under "hooks.${eventName}"; merge manually.`,
      };
    }
    eventStates.set(eventName, state);
  }

  const addedAnyFlags: boolean[] = [];
  const missingEvents: string[] = [];
  for (const eventName of CLAUDE_MANAGED_HOOK_EVENT_NAMES) {
    if (eventStates.get(eventName)?.hasExactManaged) {
      continue;
    }
    const existingList: unknown[] = Array.isArray(hooksObj[eventName]) ? [...(hooksObj[eventName] as unknown[])] : [];
    missingEvents.push(eventName);
    addedAnyFlags.push(true);
    existingList.push({
      hooks: [
        {
          type: "command",
          command: managedHookCommandForEvent(eventName, command),
        },
      ],
    });
    hooksObj[eventName] = existingList;
  }

  if (addedAnyFlags.length === 0) {
    return { status: "already_configured" };
  }

  const merged = {
    ...parsed,
    hooks: hooksObj,
  };

  const mergedContent = serializeJsonPreservingBomAndEol(merged, existingContent);
  const sizeRejection = rejectIfMergedContentExceedsLimit(
    mergedContent,
    ".claude/settings.local.json",
  );
  if (sizeRejection) {
    return sizeRejection;
  }

  return {
    status: "ready_to_merge",
    mergedContent,
    summary: `Merge AgentCarry hooks (${missingEvents.join(", ")}) into existing .claude/settings.local.json (preserves existing hooks).`,
  };
}

export function inspectClaudeHookJsonUninstall(
  existingContent: string,
  command = "ac",
): UninstallInspectionResult {
  const parsed = parseStrictJsonObjectNoDuplicates(existingContent);
  if (!parsed) {
    return {
      status: "manual_required",
      reason: "Existing .claude/settings.local.json is not safe strict JSON; remove hook manually.",
    };
  }
  const hooksVal = parsed.hooks;
  if (!hooksVal || typeof hooksVal !== "object" || Array.isArray(hooksVal)) {
    return { status: "not_present" };
  }
  const hooksObj = { ...(hooksVal as Record<string, unknown>) };

  // Symmetric pre-scan: ANY customized AgentCarry hook (including mixed groups with custom
  // matchers or extra fields/flags) fails closed to manual_required before mutating anything.
  for (const eventName of CLAUDE_MANAGED_HOOK_EVENT_NAMES) {
    const eventList = hooksObj[eventName];
    if (!Array.isArray(eventList)) {
      continue;
    }
    const state = inspectClaudeEventList(eventList, command, eventName);
    if (state.hasCustomized) {
      return {
        status: "manual_required",
        reason:
          "AgentCarry hook in .claude/settings.local.json has custom fields; refusing automatic removal.",
      };
    }
  }

  let removedAny = false;

  for (const eventName of CLAUDE_MANAGED_HOOK_EVENT_NAMES) {
    const eventList = hooksObj[eventName];
    if (!Array.isArray(eventList)) {
      continue;
    }
    let removedFromThisEvent = false;
    const nextList: unknown[] = [];
    for (const entry of eventList) {
      if (entry && typeof entry === "object" && !Array.isArray(entry)) {
        const obj = entry as Record<string, unknown>;
        if (Array.isArray(obj.hooks)) {
          const filteredHooks: unknown[] = [];
          let removedFromThisEntry = false;
          for (const h of obj.hooks) {
            if (isExactManagedHookObjectForEvent(h, command, eventName)) {
              removedAny = true;
              removedFromThisEvent = true;
              removedFromThisEntry = true;
              continue;
            }
            filteredHooks.push(h);
          }
          // Only modify or drop entries that actually contained our removed hook (closes R2-H3).
          if (!removedFromThisEntry) {
            nextList.push(entry);
            continue;
          }
          if (filteredHooks.length > 0) {
            nextList.push({ ...obj, hooks: filteredHooks });
          }
          continue;
        }
      }
      nextList.push(entry);
    }

    if (!removedFromThisEvent) {
      // Nothing of ours in this event's list; leave user entries (including pre-existing []) untouched.
      continue;
    }
    if (nextList.length === 0) {
      delete hooksObj[eventName];
    } else {
      hooksObj[eventName] = nextList;
    }
  }

  if (!removedAny) {
    return { status: "not_present" };
  }

  const nextRoot = { ...parsed };
  if (Object.keys(hooksObj).length === 0) {
    delete nextRoot.hooks;
  } else {
    nextRoot.hooks = hooksObj;
  }

  const isEmpty = Object.keys(nextRoot).length === 0;
  const nextContent = serializeJsonWithinSetupLimit(nextRoot, existingContent);
  if (nextContent === null) {
    return {
      status: "manual_required",
      reason: `Uninstalling AgentCarry hooks from .claude/settings.local.json would exceed the ${MAX_SETUP_MERGE_BYTES}-byte safety limit; remove manually.`,
    };
  }
  return {
    status: "ready_to_uninstall",
    nextContent,
    removeFile: isEmpty,
    summary: "Remove AgentCarry SessionStart/checkpoint hooks from .claude/settings.local.json.",
  };
}

function classifyManagedMcpNode(
  node: unknown,
  expectedCommand: string,
  allowTrustFalse: boolean,
): "exact_managed" | "customized" {
  if (!node || typeof node !== "object" || Array.isArray(node)) {
    return "customized";
  }
  const obj = node as Record<string, unknown>;
  const keys = Object.keys(obj);
  const allowedKeys = allowTrustFalse
    ? new Set(["command", "args", "trust"])
    : new Set(["command", "args"]);
  if (keys.some((k) => !allowedKeys.has(k))) {
    return "customized";
  }
  if (allowTrustFalse && Object.prototype.hasOwnProperty.call(obj, "trust") && obj.trust !== false) {
    return "customized";
  }
  const cmd = obj.command;
  const args = obj.args;
  if (
    typeof cmd === "string" &&
    (cmd === expectedCommand || cmd === "ac" || cmd === "agentcarry") &&
    Array.isArray(args) &&
    args.length === 1 &&
    args[0] === "mcp"
  ) {
    return "exact_managed";
  }
  return "customized";
}

export function inspectMcpServersJsonMerge(args: {
  readonly existingContent: string;
  readonly command: string;
  readonly fileLabel: string;
  readonly includeGeminiTrustFalse?: boolean;
}): MergeInspectionResult {
  const parsed = parseStrictJsonObjectNoDuplicates(args.existingContent);
  if (!parsed) {
    return {
      status: "manual_merge_required",
      reason: `Existing ${args.fileLabel} is not safe strict JSON (comments, duplicate keys, unsafe numbers, or invalid syntax); merge snippet manually.`,
    };
  }

  const serversVal = parsed.mcpServers;
  if (
    serversVal !== undefined &&
    (serversVal === null || typeof serversVal !== "object" || Array.isArray(serversVal))
  ) {
    return {
      status: "manual_merge_required",
      reason: `Existing ${args.fileLabel} has non-object "mcpServers" field; merge manually.`,
    };
  }

  const serversObj: Record<string, unknown> = serversVal
    ? { ...(serversVal as Record<string, unknown>) }
    : {};

  if (Object.prototype.hasOwnProperty.call(serversObj, "agentcarry")) {
    const matchState = classifyManagedMcpNode(
      serversObj.agentcarry,
      args.command,
      Boolean(args.includeGeminiTrustFalse),
    );
    if (matchState === "exact_managed") {
      return { status: "already_configured" };
    }
    return {
      status: "manual_merge_required",
      reason: `Existing ${args.fileLabel} already defines a custom "mcpServers.agentcarry" entry; refusing to overwrite.`,
    };
  }

  serversObj.agentcarry = args.includeGeminiTrustFalse
    ? { command: args.command, args: ["mcp"], trust: false }
    : { command: args.command, args: ["mcp"] };

  const merged = {
    ...parsed,
    mcpServers: serversObj,
  };

  const mergedContent = serializeJsonPreservingBomAndEol(merged, args.existingContent);
  const sizeRejection = rejectIfMergedContentExceedsLimit(mergedContent, args.fileLabel);
  if (sizeRejection) {
    return sizeRejection;
  }

  return {
    status: "ready_to_merge",
    mergedContent,
    summary: `Merge AgentCarry MCP server into existing ${args.fileLabel} (preserves existing servers).`,
  };
}

export function inspectMcpServersJsonUninstall(args: {
  readonly existingContent: string;
  readonly command: string;
  readonly fileLabel: string;
  readonly allowGeminiTrustFalse?: boolean;
}): UninstallInspectionResult {
  const parsed = parseStrictJsonObjectNoDuplicates(args.existingContent);
  if (!parsed) {
    return {
      status: "manual_required",
      reason: `Existing ${args.fileLabel} is not safe strict JSON; remove mcpServers.agentcarry manually.`,
    };
  }

  const serversVal = parsed.mcpServers;
  if (!serversVal || typeof serversVal !== "object" || Array.isArray(serversVal)) {
    return { status: "not_present" };
  }

  const serversObj = { ...(serversVal as Record<string, unknown>) };
  if (!Object.prototype.hasOwnProperty.call(serversObj, "agentcarry")) {
    return { status: "not_present" };
  }

  if (
    classifyManagedMcpNode(
      serversObj.agentcarry,
      args.command,
      Boolean(args.allowGeminiTrustFalse),
    ) !== "exact_managed"
  ) {
    return {
      status: "manual_required",
      reason: `Existing ${args.fileLabel} has a customized "mcpServers.agentcarry" entry (e.g. extra env/command); refusing automatic removal.`,
    };
  }

  delete serversObj.agentcarry;
  const nextRoot = { ...parsed };
  if (Object.keys(serversObj).length === 0) {
    delete nextRoot.mcpServers;
  } else {
    nextRoot.mcpServers = serversObj;
  }

  const isEmpty = Object.keys(nextRoot).length === 0;
  const nextContent = serializeJsonWithinSetupLimit(nextRoot, args.existingContent);
  if (nextContent === null) {
    return {
      status: "manual_required",
      reason: `Uninstalling AgentCarry MCP server from ${args.fileLabel} would exceed the ${MAX_SETUP_MERGE_BYTES}-byte safety limit; remove manually.`,
    };
  }
  return {
    status: "ready_to_uninstall",
    nextContent,
    removeFile: isEmpty,
    summary: `Remove AgentCarry MCP server from ${args.fileLabel}.`,
  };
}

export function readRegularFileSnapshotUnderRoot(
  authorizedRootPath: string,
  relativeTarget: string,
): ExistingFileSnapshot {
  const canonicalRoot = resolveCanonicalPath(authorizedRootPath);
  const fullPath = join(canonicalRoot, relativeTarget);
  const lst = lstatSync(fullPath);
  if (!lst.isFile() || lst.isSymbolicLink()) {
    throw new Error(`Refusing non-regular or symlinked target "${fullPath}".`);
  }
  const read = readSmallRegularBytesUnderRoot(canonicalRoot, relativeTarget, MAX_SETUP_MERGE_BYTES, {
    allowEmpty: true,
  });
  return {
    content: read.bytes.toString("utf8"),
    bytes: read.bytes,
    dev: read.dev,
    ino: read.ino,
    contentSha256: read.contentSha256,
    fileMode: lst.mode & 0o777,
  };
}

/**
 * Creates a restricted out-of-Git backup run directory under `<acHome>/backups/setup/<runId>`
 * using the shared `ensureSafeOutOfGitBackupDir` primitive (closes B-02).
 */
export function createSetupBackupRun(agentCarryHomeDir?: string): SetupBackupRun {
  const acHomeRaw = resolveAgentCarryHome(agentCarryHomeDir);
  const acHome = existsSync(acHomeRaw) ? resolveCanonicalPath(acHomeRaw) : acHomeRaw;
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const runId = `setup-${stamp}-${randomBytes(4).toString("hex")}`;
  const backupRoot = ensureSafeOutOfGitBackupDir(join(acHome, "backups", "setup"), acHome);
  const backupDir = ensureSafeOutOfGitBackupDir(join(backupRoot, runId), backupRoot);
  return {
    runId,
    backupDir,
    entries: [],
  };
}

export function recordSetupBackupFile(args: {
  readonly run: SetupBackupRun;
  readonly actionId: string;
  readonly targetPath: string;
  readonly bytes: Buffer;
  readonly fileMode: number;
}): SetupBackupEntry {
  const safeBase = basename(args.targetPath).replace(/[^a-zA-Z0-9._-]/g, "_");
  const backupFileName = `${String(args.run.entries.length + 1).padStart(2, "0")}-${safeBase}.bak`;
  const destPath = join(args.run.backupDir, backupFileName);
  const flags =
    fsConstants.O_CREAT |
    fsConstants.O_EXCL |
    fsConstants.O_WRONLY |
    (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0);
  const fd = openSync(destPath, flags, 0o600);
  try {
    let offset = 0;
    while (offset < args.bytes.length) {
      offset += writeSync(fd, args.bytes, offset, args.bytes.length - offset);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodStrictPosix(destPath, 0o600);

  const beforeSha256 = createHash("sha256").update(args.bytes).digest("hex");
  const entry: MutableSetupBackupEntry = {
    actionId: args.actionId,
    targetPath: args.targetPath,
    backupFileName,
    beforeSha256,
    fileMode: args.fileMode,
  };
  args.run.entries.push(entry);
  return entry;
}

export function finalizeSetupBackupManifest(run: SetupBackupRun): string | undefined {
  if (run.entries.length === 0) {
    return undefined;
  }
  const manifest = {
    formatVersion: 1,
    runId: run.runId,
    createdAt: new Date().toISOString(),
    entries: run.entries,
  };
  return publishFileExclusiveUnderRoot({
    authorizedRootPath: run.backupDir,
    relativeTarget: "manifest.json",
    content: `${JSON.stringify(manifest, null, 2)}\n`,
    fileMode: 0o600,
    dirMode: 0o700,
  });
}

export function replaceFileSafelyWithBackup(args: {
  readonly authorizedRootPath: string;
  readonly relativeTarget: string;
  readonly nextContent: string;
  readonly expectedSnapshot: ExistingFileSnapshot;
  readonly backupRun: SetupBackupRun;
  readonly actionId: string;
}): { readonly writtenPath: string; readonly backupEntry: SetupBackupEntry } {
  const canonicalRoot = resolveCanonicalPath(args.authorizedRootPath);
  const targetPath = join(canonicalRoot, args.relativeTarget);
  const backupEntry = recordSetupBackupFile({
    run: args.backupRun,
    actionId: args.actionId,
    targetPath,
    bytes: args.expectedSnapshot.bytes,
    fileMode: args.expectedSnapshot.fileMode,
  }) as MutableSetupBackupEntry;

  const writtenPath = replaceExistingFileUnderRoot({
    authorizedRootPath: canonicalRoot,
    relativeTarget: args.relativeTarget,
    content: args.nextContent,
    expectedDev: args.expectedSnapshot.dev,
    expectedIno: args.expectedSnapshot.ino,
    expectedContentSha256: args.expectedSnapshot.contentSha256,
    fileMode: args.expectedSnapshot.fileMode,
  });
  chmodStrictPosix(writtenPath, args.expectedSnapshot.fileMode);
  backupEntry.afterSha256 = createHash("sha256")
    .update(Buffer.from(args.nextContent, "utf8"))
    .digest("hex");

  return { writtenPath, backupEntry };
}

/**
 * Backs up an existing host config file before invoking a native host CLI.
 * Explicitly distinguishes `absent` vs `backed_up` vs `failed` so callers fail closed
 * whenever an existing config cannot be safely backed up (closes H3 / H-04).
 */
export function backupExistingHostFileIfPresent(args: {
  readonly filePath: string;
  readonly actionId: string;
  readonly backupRun: SetupBackupRun;
  readonly trustedBaseDir?: string;
}): HostFileBackupResult {
  let lst;
  try {
    assertNoSymlinkPathPrefix(args.filePath, args.trustedBaseDir);
    lst = lstatSync(args.filePath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return { kind: "absent" };
    }
    return {
      kind: "failed",
      reason: error instanceof Error ? error.message : "Unable to inspect existing host config path.",
    };
  }

  if (lst.isSymbolicLink()) {
    return {
      kind: "failed",
      reason: "Existing host config is a symlink; refusing unbacked modification.",
    };
  }
  if (!lst.isFile()) {
    return {
      kind: "failed",
      reason: "Existing host config path is not a regular file.",
    };
  }
  if (lst.size > MAX_SETUP_MERGE_BYTES) {
    return {
      kind: "failed",
      reason: `Existing host config exceeds ${MAX_SETUP_MERGE_BYTES} byte backup safety limit.`,
    };
  }

  try {
    const parentCanonical = resolveCanonicalPath(dirname(args.filePath));
    const bytes = readSmallRegularBytesUnderRoot(
      parentCanonical,
      basename(args.filePath),
      MAX_SETUP_MERGE_BYTES,
      { allowEmpty: true },
    ).bytes;
    const entry = recordSetupBackupFile({
      run: args.backupRun,
      actionId: args.actionId,
      targetPath: args.filePath,
      bytes,
      fileMode: lst.mode & 0o777,
    });
    return { kind: "backed_up", entry };
  } catch (error) {
    return {
      kind: "failed",
      reason: error instanceof Error ? error.message : "Failed to back up existing host config.",
    };
  }
}
