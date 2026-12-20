import { createHash } from "node:crypto";

import type { ParsedEvidenceAnchor } from "../../security/index.js";
import {
  PathEscapeError,
  UnsafeFileError,
  readSmallRegularBytesUnderRoot,
} from "../scope/path-safety.js";

/**
 * Approval-time anchor snapshot (1A′): stored strictly inside append-only
 * `audit_events.payload_json`, never inside `memory_entries.evidence_anchors_json`
 * and never folded into `computeMemoryEntryContentHash`. It records only
 * hashes, line counts, and optional code symbols (no raw source text).
 */
export const ANCHOR_SNAPSHOT_SCHEME = "anchor-snapshot-v1" as const;
const MAX_ANCHOR_TARGET_BYTES = 1024 * 1024;
const MAX_SYMBOL_LENGTH = 64;

export type AnchorTargetStatus =
  | "resolved"
  | "missing"
  | "unsafe"
  | "too_large"
  | "unreadable";

export interface AnchorTargetSnapshot {
  readonly status: AnchorTargetStatus;
  readonly contentSha256?: string;
  readonly lineCount?: number;
  readonly rangeSha256?: string;
  readonly symbol?: string;
}

export interface AnchorSnapshotEntry {
  readonly raw: string;
  readonly kind: ParsedEvidenceAnchor["kind"];
  readonly ref: string;
  readonly target?: AnchorTargetSnapshot;
}

export interface MemoryAnchorSnapshot {
  readonly scheme: typeof ANCHOR_SNAPSHOT_SCHEME;
  readonly anchors: readonly AnchorSnapshotEntry[];
}

const FILE_ANCHOR_REF_RE = /^([^\s:#]+):([1-9]\d*)(?:-([1-9]\d*))?$/;
const DOC_EXTENSION_RE = /\.(?:md|markdown|txt|ya?ml|json|toml)$/i;
const DECLARATION_SYMBOL_RE =
  /\b(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|const|let|var)\s+([A-Za-z_$][\w$]*)/;
const METHOD_SYMBOL_RE =
  /^\s*(?:(?:public|private|protected|static|async|get|set|readonly|override)\s+)*([A-Za-z_$][\w$]*)\s*\([^)]*\)\s*(?::[^{]+)?\{/;
const SYMBOL_KEYWORDS: readonly string[] = [
  "if",
  "for",
  "while",
  "switch",
  "catch",
  "return",
  "function",
  "constructor",
  "typeof",
  "await",
  "async",
];

function splitSourceLines(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, "\n");
  if (normalized.length === 0) {
    return [];
  }
  const trimmed = normalized.endsWith("\n") ? normalized.slice(0, -1) : normalized;
  return trimmed.length === 0 ? [""] : trimmed.split("\n");
}

export function parseFileAnchorRef(
  ref: string,
): { readonly path: string; readonly startLine: number; readonly endLine: number } | null {
  const match = FILE_ANCHOR_REF_RE.exec(ref);
  if (!match) {
    return null;
  }
  const path = match[1]!;
  const startLine = Number(match[2]);
  const endLine = match[3] !== undefined ? Number(match[3]) : startLine;
  if (!Number.isSafeInteger(startLine) || !Number.isSafeInteger(endLine) || endLine < startLine) {
    return null;
  }
  return { path, startLine, endLine };
}

export function isRepoRelativeDocAnchorRef(ref: string): boolean {
  return ref.includes("/") || DOC_EXTENSION_RE.test(ref);
}

export function extractSymbolFromLines(lines: readonly string[]): string | undefined {
  for (const line of lines) {
    const decl = DECLARATION_SYMBOL_RE.exec(line);
    if (decl?.[1] && decl[1].length <= MAX_SYMBOL_LENGTH) {
      return decl[1];
    }
    const method = METHOD_SYMBOL_RE.exec(line);
    if (
      method?.[1] &&
      !SYMBOL_KEYWORDS.includes(method[1]) &&
      method[1].length <= MAX_SYMBOL_LENGTH
    ) {
      return method[1];
    }
  }
  return undefined;
}

export interface AnchorFileReadResult {
  readonly status: AnchorTargetStatus;
  readonly text?: string;
  readonly contentSha256?: string;
  readonly lines?: readonly string[];
}

export function readAnchorTargetFile(
  worktreePath: string,
  relativePath: string,
): AnchorFileReadResult {
  try {
    const result = readSmallRegularBytesUnderRoot(worktreePath, relativePath, MAX_ANCHOR_TARGET_BYTES, {
      allowEmpty: true,
    });
    const text = result.bytes.toString("utf8");
    return {
      status: "resolved",
      text,
      contentSha256: result.contentSha256,
      lines: splitSourceLines(text),
    };
  } catch (error) {
    if (error instanceof PathEscapeError) {
      return { status: "unsafe" };
    }
    if (error instanceof UnsafeFileError) {
      return { status: error.code === "FILE_TOO_LARGE" ? "too_large" : "unreadable" };
    }
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return { status: "missing" };
    }
    return { status: "unreadable" };
  }
}

export function captureMemoryAnchorSnapshot(args: {
  readonly worktreePath: string;
  readonly anchors: readonly ParsedEvidenceAnchor[];
}): MemoryAnchorSnapshot {
  const entries: AnchorSnapshotEntry[] = [];
  for (const anchor of args.anchors) {
    if (anchor.kind === "file") {
      const parsed = parseFileAnchorRef(anchor.ref);
      if (!parsed) {
        entries.push({
          raw: anchor.raw,
          kind: anchor.kind,
          ref: anchor.ref,
          target: { status: "unreadable" },
        });
        continue;
      }
      const file = readAnchorTargetFile(args.worktreePath, parsed.path);
      if (file.status !== "resolved" || file.lines === undefined) {
        entries.push({
          raw: anchor.raw,
          kind: anchor.kind,
          ref: anchor.ref,
          target: { status: file.status },
        });
        continue;
      }
      const lineCount = file.lines.length;
      const inRange = parsed.startLine <= lineCount && parsed.endLine <= lineCount;
      const rangeLines = inRange
        ? file.lines.slice(parsed.startLine - 1, parsed.endLine)
        : undefined;
      const symbol = rangeLines ? extractSymbolFromLines(rangeLines) : undefined;
      entries.push({
        raw: anchor.raw,
        kind: anchor.kind,
        ref: anchor.ref,
        target: {
          status: "resolved",
          ...(file.contentSha256 !== undefined ? { contentSha256: file.contentSha256 } : {}),
          lineCount,
          ...(rangeLines !== undefined
            ? {
                rangeSha256: createHash("sha256")
                  .update(rangeLines.join("\n"), "utf8")
                  .digest("hex"),
              }
            : {}),
          ...(symbol !== undefined ? { symbol } : {}),
        },
      });
      continue;
    }
    if (
      (anchor.kind === "adr" || anchor.kind === "review") &&
      isRepoRelativeDocAnchorRef(anchor.ref)
    ) {
      const file = readAnchorTargetFile(args.worktreePath, anchor.ref);
      entries.push({
        raw: anchor.raw,
        kind: anchor.kind,
        ref: anchor.ref,
        target:
          file.status === "resolved" && file.contentSha256 !== undefined
            ? { status: "resolved", contentSha256: file.contentSha256 }
            : { status: file.status },
      });
      continue;
    }
    entries.push({ raw: anchor.raw, kind: anchor.kind, ref: anchor.ref });
  }
  return { scheme: ANCHOR_SNAPSHOT_SCHEME, anchors: entries };
}

function parseTargetSnapshot(raw: unknown): AnchorTargetSnapshot | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  const status = obj.status;
  if (
    status !== "resolved" &&
    status !== "missing" &&
    status !== "unsafe" &&
    status !== "too_large" &&
    status !== "unreadable"
  ) {
    return undefined;
  }
  const out: {
    status: AnchorTargetStatus;
    contentSha256?: string;
    lineCount?: number;
    rangeSha256?: string;
    symbol?: string;
  } = { status };
  if (typeof obj.contentSha256 === "string" && /^[0-9a-f]{64}$/.test(obj.contentSha256)) {
    out.contentSha256 = obj.contentSha256;
  }
  if (typeof obj.lineCount === "number" && Number.isSafeInteger(obj.lineCount) && obj.lineCount >= 0) {
    out.lineCount = obj.lineCount;
  }
  if (typeof obj.rangeSha256 === "string" && /^[0-9a-f]{64}$/.test(obj.rangeSha256)) {
    out.rangeSha256 = obj.rangeSha256;
  }
  if (typeof obj.symbol === "string" && obj.symbol.length > 0 && obj.symbol.length <= MAX_SYMBOL_LENGTH) {
    out.symbol = obj.symbol;
  }
  return out;
}

export function parseMemoryAnchorSnapshot(raw: unknown): MemoryAnchorSnapshot | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return undefined;
  }
  const obj = raw as Record<string, unknown>;
  if (obj.scheme !== ANCHOR_SNAPSHOT_SCHEME || !Array.isArray(obj.anchors)) {
    return undefined;
  }
  const anchors: AnchorSnapshotEntry[] = [];
  for (const item of obj.anchors) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      continue;
    }
    const entry = item as Record<string, unknown>;
    if (typeof entry.raw !== "string" || typeof entry.ref !== "string") {
      continue;
    }
    const kind = entry.kind;
    if (
      kind !== "task" &&
      kind !== "adr" &&
      kind !== "commit" &&
      kind !== "event" &&
      kind !== "file" &&
      kind !== "review"
    ) {
      continue;
    }
    const target = parseTargetSnapshot(entry.target);
    anchors.push({
      raw: entry.raw,
      kind,
      ref: entry.ref,
      ...(target !== undefined ? { target } : {}),
    });
  }
  return { scheme: ANCHOR_SNAPSHOT_SCHEME, anchors };
}
