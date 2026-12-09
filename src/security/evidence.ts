import { isAbsolute } from "node:path";

/**
 * DEC-06 structured evidence anchor parser & anti-rubber-stamping validator.
 * Persistent L1 rules must carry both a human-readable reason and at least one
 * parseable evidence anchor (task / adr / commit / event / file:line / review)
 * plus a concrete non-placeholder trigger condition.
 */

export type EvidenceAnchorKind = "task" | "adr" | "commit" | "event" | "file" | "review";

export interface ParsedEvidenceAnchor {
  readonly kind: EvidenceAnchorKind;
  readonly ref: string;
  readonly raw: string;
}

export interface ValidatedL1Provenance {
  readonly originWhy: string;
  readonly triggerCond: string;
  readonly reasonSummary: string;
  readonly anchors: readonly ParsedEvidenceAnchor[];
}

export type ProvenanceErrorCode =
  | "MISSING_ORIGIN_WHY"
  | "MISSING_EVIDENCE_ANCHOR"
  | "INVALID_EVIDENCE_ANCHOR"
  | "MISSING_ORIGIN_WHY_REASON"
  | "MISSING_TRIGGER_COND"
  | "GENERIC_TRIGGER_COND";

export class EvidenceValidationError extends Error {
  readonly code: ProvenanceErrorCode;

  constructor(code: ProvenanceErrorCode, message: string) {
    super(message);
    this.name = "EvidenceValidationError";
    this.code = code;
  }
}

const GENERIC_TRIGGER_PLACEHOLDERS = new Set<string>([
  "all",
  "always",
  "any",
  "anything",
  "default",
  "general",
  "global",
  "misc",
  "n/a",
  "na",
  "none",
  "null",
  "tbd",
  "todo",
  "通用",
  "全部",
  "所有",
  "无",
  "待定",
]);

const GENERIC_REASON_PLACEHOLDERS = new Set<string>([
  "best practice",
  "important",
  "misc",
  "n/a",
  "na",
  "none",
  "note",
  "required",
  "rule",
  "tbd",
  "todo",
  "重要",
  "规范",
  "最佳实践",
  "待定",
]);

const ENTITY_REF_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const COMMIT_SHA_RE = /^[0-9a-fA-F]{7,40}$/;
const FILE_LINE_REF_RE = /^([^\s:#]+):([1-9]\d*)(?:-([1-9]\d*))?$/;
// Support both ASCII and Chinese full-width delimiters/punctuation around anchors (GLM M-3).
const ANCHOR_TOKEN_RE =
  /(?:^|[\s([{"'`（【「『“‘：，、])(task|adr|commit|event|file|review):([^\s)\]}"'`,;）】」』”’，。；！？：]+)/gi;

function isSafeRepoRelativePath(candidate: string): boolean {
  if (!candidate || candidate.length > 260) {
    return false;
  }
  if (candidate.includes("\0") || candidate.includes("\\")) {
    return false;
  }
  if (isAbsolute(candidate) || candidate.startsWith("/") || candidate.startsWith("~")) {
    return false;
  }
  if (/^[A-Za-z]:/.test(candidate)) {
    return false;
  }
  const segments = candidate.split("/");
  if (segments.some((seg) => seg.length === 0 || seg === "." || seg === "..")) {
    return false;
  }
  return true;
}

function validateSingleAnchor(kind: EvidenceAnchorKind, ref: string): ParsedEvidenceAnchor {
  const trimmedRef = ref.replace(/[.,;:!?。，；：！？）】」』”’]+$/, "");
  if (!trimmedRef) {
    throw new EvidenceValidationError(
      "INVALID_EVIDENCE_ANCHOR",
      `Evidence anchor "${kind}:" is missing a reference value`,
    );
  }

  switch (kind) {
    case "task":
    case "event": {
      if (!ENTITY_REF_RE.test(trimmedRef)) {
        throw new EvidenceValidationError(
          "INVALID_EVIDENCE_ANCHOR",
          `Invalid ${kind} evidence anchor "${kind}:${trimmedRef}"`,
        );
      }
      return { kind, ref: trimmedRef, raw: `${kind}:${trimmedRef}` };
    }
    case "commit": {
      if (!COMMIT_SHA_RE.test(trimmedRef)) {
        throw new EvidenceValidationError(
          "INVALID_EVIDENCE_ANCHOR",
          `Invalid commit evidence anchor "${kind}:${trimmedRef}" (expected 7..40 hex chars)`,
        );
      }
      return { kind, ref: trimmedRef.toLowerCase(), raw: `commit:${trimmedRef.toLowerCase()}` };
    }
    case "adr": {
      if (!ENTITY_REF_RE.test(trimmedRef) && !isSafeRepoRelativePath(trimmedRef)) {
        throw new EvidenceValidationError(
          "INVALID_EVIDENCE_ANCHOR",
          `Invalid ADR evidence anchor "${kind}:${trimmedRef}"`,
        );
      }
      return { kind, ref: trimmedRef, raw: `adr:${trimmedRef}` };
    }
    case "review": {
      if (!isSafeRepoRelativePath(trimmedRef)) {
        throw new EvidenceValidationError(
          "INVALID_EVIDENCE_ANCHOR",
          `Invalid review evidence anchor "${kind}:${trimmedRef}" (must be a safe repo-relative path)`,
        );
      }
      return { kind, ref: trimmedRef, raw: `review:${trimmedRef}` };
    }
    case "file": {
      const match = trimmedRef.match(FILE_LINE_REF_RE);
      if (!match) {
        throw new EvidenceValidationError(
          "INVALID_EVIDENCE_ANCHOR",
          `Invalid file evidence anchor "${kind}:${trimmedRef}" (expected file:<rel-path>:<line> or <start>-<end>)`,
        );
      }
      const relPath = match[1]!;
      const startLine = Number(match[2]);
      const endLine = match[3] !== undefined ? Number(match[3]) : undefined;
      if (!isSafeRepoRelativePath(relPath)) {
        throw new EvidenceValidationError(
          "INVALID_EVIDENCE_ANCHOR",
          `Unsafe path in file evidence anchor "${kind}:${trimmedRef}"`,
        );
      }
      if (endLine !== undefined && endLine < startLine) {
        throw new EvidenceValidationError(
          "INVALID_EVIDENCE_ANCHOR",
          `Invalid line range in file evidence anchor "${kind}:${trimmedRef}"`,
        );
      }
      const normalizedRef =
        endLine !== undefined ? `${relPath}:${startLine}-${endLine}` : `${relPath}:${startLine}`;
      return { kind, ref: normalizedRef, raw: `file:${normalizedRef}` };
    }
  }
}

export function parseEvidenceAnchors(
  originWhy: string,
  extraAnchors?: readonly string[],
): ParsedEvidenceAnchor[] {
  const results: ParsedEvidenceAnchor[] = [];
  const seen = new Set<string>();

  const pushUnique = (anchor: ParsedEvidenceAnchor) => {
    if (!seen.has(anchor.raw)) {
      seen.add(anchor.raw);
      results.push(anchor);
    }
  };

  ANCHOR_TOKEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = ANCHOR_TOKEN_RE.exec(originWhy)) !== null) {
    const kind = match[1]!.toLowerCase() as EvidenceAnchorKind;
    const rawRef = match[2]!;
    pushUnique(validateSingleAnchor(kind, rawRef));
  }

  for (const extra of extraAnchors ?? []) {
    const trimmed = extra.trim();
    const colonIdx = trimmed.indexOf(":");
    if (colonIdx <= 0) {
      throw new EvidenceValidationError(
        "INVALID_EVIDENCE_ANCHOR",
        `Invalid structured anchor "${extra}" (expected <task|adr|commit|event|file|review>:<ref>)`,
      );
    }
    const rawKind = trimmed.slice(0, colonIdx).toLowerCase();
    if (
      rawKind !== "task" &&
      rawKind !== "adr" &&
      rawKind !== "commit" &&
      rawKind !== "event" &&
      rawKind !== "file" &&
      rawKind !== "review"
    ) {
      throw new EvidenceValidationError(
        "INVALID_EVIDENCE_ANCHOR",
        `Unsupported evidence anchor kind "${rawKind}" in "${extra}"`,
      );
    }
    pushUnique(validateSingleAnchor(rawKind, trimmed.slice(colonIdx + 1)));
  }

  return results;
}

export function validateTriggerCondition(triggerCond: string): string {
  const normalized = triggerCond.replace(/\r?\n+/g, " ").trim();
  if (normalized.length < 4) {
    throw new EvidenceValidationError(
      "MISSING_TRIGGER_COND",
      "trigger_cond must describe a concrete trigger scope/scenario (>= 4 characters)",
    );
  }
  if (GENERIC_TRIGGER_PLACEHOLDERS.has(normalized.toLowerCase())) {
    throw new EvidenceValidationError(
      "GENERIC_TRIGGER_COND",
      `trigger_cond "${normalized}" is too generic; specify a concrete directory, command, or failure condition`,
    );
  }
  return normalized;
}

/**
 * Validates `origin_why` and `trigger_cond` for persistent L1 memory promotion.
 * Rejects free-text handwaving lacking a parseable anchor as well as bare anchors without rationale.
 */
export function validateL1Provenance(args: {
  readonly originWhy: string;
  readonly triggerCond: string;
  readonly extraAnchors?: readonly string[];
}): ValidatedL1Provenance {
  const normalizedOrigin = args.originWhy.replace(/\r?\n+/g, " ").trim();
  if (!normalizedOrigin) {
    throw new EvidenceValidationError(
      "MISSING_ORIGIN_WHY",
      "Governed memory requires a non-empty origin_why with a parseable structured evidence anchor",
    );
  }

  const anchors = parseEvidenceAnchors(normalizedOrigin, args.extraAnchors);
  if (anchors.length === 0) {
    throw new EvidenceValidationError(
      "MISSING_EVIDENCE_ANCHOR",
      "Governed memory origin_why must include at least one structured evidence anchor (e.g. task:AC-007, adr:DEC-06, commit:484c5c4, event:evt_123, file:src/a.ts:10, review:docs/reviews/audit.md)",
    );
  }

  // Strip anchor tokens and surrounding punctuation to verify a real human rationale remains.
  let stripped = normalizedOrigin;
  for (const anchor of anchors) {
    stripped = stripped.replaceAll(anchor.raw, " ");
  }
  // Also strip case-insensitive anchor substrings present in original text.
  stripped = stripped
    .replace(
      /(?:^|[\s([{"'`（【「『“‘：，、])(?:task|adr|commit|event|file|review):[^\s)\]}"'`,;）】」』”’，。；！？：]+/gi,
      " ",
    )
    .replace(/[\[\](){}"'`,;:._\-（）【】「」『』“”‘’，。；：！？、]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  if (stripped.length < 6 || GENERIC_REASON_PLACEHOLDERS.has(stripped.toLowerCase())) {
    throw new EvidenceValidationError(
      "MISSING_ORIGIN_WHY_REASON",
      "Governed memory origin_why must explain the failure/decision rationale in addition to its evidence anchor",
    );
  }

  const normalizedTrigger = validateTriggerCondition(args.triggerCond);

  // Append any extra structured anchors not already present in origin_why text so persistence is self-contained.
  const missingFromText = anchors
    .map((a) => a.raw)
    .filter((raw) => !normalizedOrigin.toLowerCase().includes(raw.toLowerCase()));
  const finalOriginWhy =
    missingFromText.length > 0
      ? `${normalizedOrigin} [${missingFromText.join(", ")}]`
      : normalizedOrigin;

  return {
    originWhy: finalOriginWhy,
    triggerCond: normalizedTrigger,
    reasonSummary: stripped,
    anchors,
  };
}
