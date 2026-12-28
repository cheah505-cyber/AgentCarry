import { createHash, randomUUID } from "node:crypto";

import {
  scanFieldsForSecrets,
  type ParsedEvidenceAnchor,
  type TrustLevel,
} from "../../security/index.js";
import { StoreError } from "./errors.js";
import type {
  ActorContext,
  ActorType,
  AuditEventRecord,
  HandoffRecord,
  HandoffState,
  MemoryCategory,
  MemoryEntryRecord,
  MemoryState,
  MemoryTier,
  ProjectRecord,
  ProjectState,
  ScopeRecord,
  TaskPriority,
  TaskRecord,
  TaskStatus,
} from "./types.js";

/**
 * Locale-independent canonical JSON serializer (code-point key order).
 */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableJson(item)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
}

export function sha256Hex(value: unknown): string {
  return createHash("sha256").update(stableJson(value)).digest("hex");
}

/**
 * Conservative bilingual token estimator:
 * - ASCII (<= 0x7f): 0.25 tok/char
 * - Common CJK ideographs & CJK/fullwidth punctuation: 1.2 tok/char
 *   (calibrated against modern tokenizers where common CJK averages ~0.6-1.2 tok/char)
 * - Other non-ASCII (rare scripts, emoji, supplementary planes): 1.8 tok/char
 */
function isCommonCjkOrPunctCodePoint(cp: number): boolean {
  // Exclude U+3030 (WAVY DASH) and U+303D (PART ALTERNATION MARK) which carry the Unicode Emoji
  // property inside the CJK Symbols and Punctuation block so Emoji-class chars stay at 1.8.
  if (cp === 0x3030 || cp === 0x303d) {
    return false;
  }
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) || // CJK Unified Ideographs
    (cp >= 0x3400 && cp <= 0x4dbf) || // CJK Unified Ideographs Extension A
    (cp >= 0x3000 && cp <= 0x303f) || // CJK Symbols and Punctuation
    (cp >= 0xff01 && cp <= 0xff60) || // Fullwidth ASCII variants & punctuation
    cp === 0x2014 || // EM DASH
    cp === 0x2018 || // LEFT SINGLE QUOTATION MARK
    cp === 0x2019 || // RIGHT SINGLE QUOTATION MARK
    cp === 0x201c || // LEFT DOUBLE QUOTATION MARK
    cp === 0x201d || // RIGHT DOUBLE QUOTATION MARK
    cp === 0x2026 || // HORIZONTAL ELLIPSIS
    cp === 0x00b7 // MIDDLE DOT
  );
}

/**
 * Legacy v1.5.0 bilingual estimator (ASCII=0.25, all non-ASCII=1.8).
 * Retained strictly for cross-version idempotency fingerprint compatibility on historical handoffs.
 */
export function estimateLegacyBilingualTokensV15(text: string): number {
  let estimate = 0;
  for (const ch of text) {
    const codePoint = ch.codePointAt(0) ?? 0;
    estimate += codePoint <= 0x7f ? 0.25 : 1.8;
  }
  return Math.ceil(estimate);
}

export function estimateBilingualTokens(text: string): number {
  // Use exact integer twentieths (5=0.25, 24=1.2, 36=1.8) to avoid IEEE-754 summation drift.
  let twentieths = 0;
  for (const ch of text) {
    const codePoint = ch.codePointAt(0) ?? 0;
    if (codePoint <= 0x7f) {
      twentieths += 5;
    } else if (isCommonCjkOrPunctCodePoint(codePoint)) {
      twentieths += 24;
    } else {
      twentieths += 36;
    }
  }
  return Math.ceil(twentieths / 20);
}

export function normalizeIdempotencyKey(key: string | undefined): string | null {
  if (key === undefined) {
    return null;
  }
  if (typeof key !== "string" || key.trim().length === 0) {
    throw new StoreError(
      "INVALID_IDEMPOTENCY_KEY",
      "idempotencyKey must be a non-empty string when provided",
    );
  }
  return key;
}

export function actorFingerprint(actor: ActorContext): Record<string, string> {
  return {
    actorType: actor.actorType,
    actorId: actor.actorId,
    sourceOrigin: actor.sourceOrigin,
  };
}

export function mapProjectRow(row: Record<string, unknown>): ProjectRecord {
  return {
    projectId: String(row.project_id),
    workspaceId: String(row.workspace_id),
    slug: String(row.slug),
    canonicalRootPath: String(row.canonical_root_path),
    state: row.state as ProjectState,
    tokenBudget: Number(row.token_budget),
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapScopeRow(row: Record<string, unknown>): ScopeRecord {
  return {
    scopeId: String(row.scope_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    cloneInstanceId: String(row.clone_instance_id),
    worktreeInstanceId: String(row.worktree_instance_id),
    cloneRootPath: String(row.clone_root_path),
    worktreePath: String(row.worktree_path),
    gitRef: String(row.git_ref),
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapTaskRow(row: Record<string, unknown>): TaskRecord {
  let allowedProtectedPaths: string[] = [];
  if (
    typeof row.allowed_protected_paths_json === "string" &&
    row.allowed_protected_paths_json.length > 0
  ) {
    try {
      const parsed: unknown = JSON.parse(row.allowed_protected_paths_json);
      if (Array.isArray(parsed)) {
        allowedProtectedPaths = parsed.filter((p): p is string => typeof p === "string");
      }
    } catch {
      allowedProtectedPaths = [];
    }
  }
  return {
    taskId: String(row.task_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: String(row.scope_id),
    title: String(row.title),
    status: row.status as TaskStatus,
    priority: row.priority as TaskPriority,
    claimedByActorId: row.claimed_by_actor_id === null ? null : String(row.claimed_by_actor_id),
    claimedAt: row.claimed_at === null ? null : String(row.claimed_at),
    acceptanceCommand: row.acceptance_command === null ? null : String(row.acceptance_command),
    maxVerifyAttempts:
      row.max_verify_attempts === null || row.max_verify_attempts === undefined
        ? null
        : Number(row.max_verify_attempts),
    baselineGitHeadSha:
      row.baseline_git_head_sha === null || row.baseline_git_head_sha === undefined
        ? null
        : String(row.baseline_git_head_sha),
    allowedProtectedPaths,
    verificationEvidenceJson:
      row.verification_evidence_json === null ? null : String(row.verification_evidence_json),
    resumeTrigger: row.resume_trigger === null ? null : String(row.resume_trigger),
    discoveredFromTaskId:
      row.discovered_from_task_id === null ? null : String(row.discovered_from_task_id),
    adrRef: row.adr_ref === null || row.adr_ref === undefined ? null : String(row.adr_ref),
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapHandoffRow(row: Record<string, unknown>): HandoffRecord {
  return {
    handoffId: String(row.handoff_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: String(row.scope_id),
    taskId: row.task_id === null ? null : String(row.task_id),
    fromActorId: String(row.from_actor_id),
    doneSummary: String(row.done_summary),
    nextFirstAction: String(row.next_first_action),
    openQuestions: String(row.open_questions),
    blockers: String(row.blockers),
    tokenCount: Number(row.token_count),
    state: row.state as HandoffState,
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapMemoryEntryRow(row: Record<string, unknown>): MemoryEntryRecord {
  let evidenceAnchors: ParsedEvidenceAnchor[] = [];
  if (typeof row.evidence_anchors_json === "string" && row.evidence_anchors_json.length > 0) {
    try {
      const parsed = JSON.parse(row.evidence_anchors_json);
      if (Array.isArray(parsed)) {
        evidenceAnchors = parsed as ParsedEvidenceAnchor[];
      }
    } catch {
      evidenceAnchors = [];
    }
  }
  let pathGlobs: string[] = [];
  if (typeof row.path_globs_json === "string" && row.path_globs_json.length > 0) {
    try {
      const parsed = JSON.parse(row.path_globs_json);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        pathGlobs = parsed as string[];
      }
    } catch {
      pathGlobs = [];
    }
  }
  return {
    entryId: String(row.entry_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: row.scope_id === null ? null : String(row.scope_id),
    tier: row.tier as MemoryTier,
    category: row.category as MemoryCategory,
    title: String(row.title),
    body: String(row.body),
    originWhy: String(row.origin_why),
    evidenceAnchors,
    pathGlobs,
    triggerCond: String(row.trigger_cond),
    trustLevel: row.trust_level as TrustLevel,
    sourceOrigin: String(row.source_origin),
    state: row.state as MemoryState,
    quarantineReason: row.quarantine_reason === null ? null : String(row.quarantine_reason),
    supersededByEntryId:
      row.superseded_by_entry_id === null ? null : String(row.superseded_by_entry_id),
    tokenCount: Number(row.token_count),
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function mapAuditEventRow(row: Record<string, unknown>): AuditEventRecord {
  return {
    seq: Number(row.seq),
    eventId: String(row.event_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: row.scope_id === null ? null : String(row.scope_id),
    entityType: row.entity_type as AuditEventRecord["entityType"],
    entityId: String(row.entity_id),
    entityRevision: Number(row.entity_revision),
    eventType: String(row.event_type),
    actorType: row.actor_type as ActorType,
    actorId: String(row.actor_id),
    sourceOrigin: String(row.source_origin),
    idempotencyKey: row.idempotency_key === null ? null : String(row.idempotency_key),
    requestFingerprint: row.request_fingerprint === null ? null : String(row.request_fingerprint),
    schemaVersion: Number(row.schema_version),
    beforeJson: row.before_json === null ? null : String(row.before_json),
    afterJson: row.after_json === null ? null : String(row.after_json),
    payloadJson: String(row.payload_json),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
  };
}

export function sanitizeActorForBlockedAudit(actor: ActorContext): ActorContext {
  const actorIdHasSecret = scanFieldsForSecrets({ actorId: actor.actorId }).length > 0;
  const sourceHasSecret = scanFieldsForSecrets({ sourceOrigin: actor.sourceOrigin }).length > 0;
  if (!actorIdHasSecret && !sourceHasSecret) {
    return actor;
  }
  return {
    actorType: actor.actorType,
    actorId: actorIdHasSecret ? "[REDACTED_SECRET]" : actor.actorId,
    sourceOrigin: sourceHasSecret ? "[REDACTED_SECRET]" : actor.sourceOrigin,
  };
}

/**
 * Ensures user-supplied entity IDs containing high-confidence secrets are never
 * written verbatim into `audit_events.entity_id` on blocked/denied audit records (closing R1).
 */
export function sanitizeBlockedEntityId(
  entityId: string | undefined | null,
  prefix: string,
): string {
  if (!entityId || scanFieldsForSecrets({ entityId }).length > 0) {
    return `${prefix}_${randomUUID()}`;
  }
  return entityId;
}

export function validateL1Limits(
  maxL1Slots: number,
  maxL1Tokens: number,
  maxSingleL1Tokens: number,
  reservedPrimeBaseTokens?: number,
): void {
  if (
    !Number.isSafeInteger(maxL1Slots) ||
    maxL1Slots <= 0 ||
    !Number.isSafeInteger(maxL1Tokens) ||
    maxL1Tokens <= 0 ||
    !Number.isSafeInteger(maxSingleL1Tokens) ||
    maxSingleL1Tokens <= 0
  ) {
    throw new StoreError(
      "INVALID_L1_LIMITS",
      "L1 memory slot and token limits must be positive safe integers",
    );
  }
  if (
    reservedPrimeBaseTokens !== undefined &&
    (!Number.isSafeInteger(reservedPrimeBaseTokens) || reservedPrimeBaseTokens < 0)
  ) {
    throw new StoreError(
      "INVALID_L1_LIMITS",
      "reservedPrimeBaseTokens must be a non-negative safe integer",
    );
  }
}

export function extractSupersededIdsFromPayload(payloadJson: string | undefined): string[] {
  if (!payloadJson) {
    return [];
  }
  try {
    const parsed = JSON.parse(payloadJson) as { supersededEntryIds?: unknown };
    if (
      Array.isArray(parsed.supersededEntryIds) &&
      parsed.supersededEntryIds.every((id) => typeof id === "string")
    ) {
      return [...parsed.supersededEntryIds];
    }
  } catch {
    // Ignore malformed payload JSON.
  }
  return [];
}

function sanitizeInlineForRenderEstimate(text: string): string {
  return text.replace(/\r?\n+/g, " ").trim();
}

/**
 * Estimates the rendered token footprint of the `### Verified L1 Memory` block
 * in `ac prime` static prefix so low-budget projects cannot activate L1 rules
 * that exceed `project.tokenBudget` and self-lock `ac prime`.
 */
export function estimateProjectedL1RenderedTokens(
  entries: readonly {
    readonly category: MemoryCategory;
    readonly entryId: string;
    readonly title: string;
    readonly body: string;
    readonly triggerCond: string;
    readonly originWhy: string;
  }[],
): number {
  if (entries.length === 0) {
    return 0;
  }
  const lines: string[] = ["", "", "### Verified L1 Memory"];
  for (const entry of entries) {
    lines.push(
      `- [${entry.category}] \`${sanitizeInlineForRenderEstimate(entry.entryId)}\` **${sanitizeInlineForRenderEstimate(entry.title)}**: ${sanitizeInlineForRenderEstimate(entry.body)} (trigger: ${sanitizeInlineForRenderEstimate(entry.triggerCond)} | why: ${sanitizeInlineForRenderEstimate(entry.originWhy)})`,
    );
  }
  return estimateBilingualTokens(lines.join("\n"));
}

export function computeMemoryEntryContentHash(args: {
  readonly entryId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string | null;
  readonly tier: MemoryTier;
  readonly category: MemoryCategory;
  readonly title: string;
  readonly body: string;
  readonly originWhy: string;
  readonly evidenceAnchorsJson: string;
  /** Omitted (undefined) when empty so v5 content_hash values remain 100% compatible after v6 upgrade. */
  readonly pathGlobsJson?: string;
  readonly triggerCond: string;
  readonly trustLevel: TrustLevel;
  readonly sourceOrigin: string;
  readonly state: MemoryState;
  readonly quarantineReason: string | null;
  readonly supersededByEntryId: string | null;
  readonly tokenCount: number;
  readonly revision: number;
}): string {
  return sha256Hex(args);
}

export function computeTaskContentHash(args: {
  readonly taskId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly title: string;
  readonly status: TaskStatus;
  readonly priority: TaskPriority;
  readonly claimedByActorId: string | null;
  readonly acceptanceCommand: string | null;
  /** Omitted (undefined) when null so v6 task content_hash values remain 100% compatible after v7 upgrade. */
  readonly maxVerifyAttempts?: number;
  /** Omitted (undefined) when null so v7 task content_hash values remain 100% compatible after v8 upgrade. */
  readonly baselineGitHeadSha?: string;
  /** Omitted (undefined) when empty so v7 task content_hash values remain 100% compatible after v8 upgrade. */
  readonly allowedProtectedPathsJson?: string;
  readonly verificationEvidenceJson: string | null;
  readonly resumeTrigger: string | null;
  readonly discoveredFromTaskId: string | null;
  readonly adrRef: string | null;
  readonly revision: number;
}): string {
  return sha256Hex(args);
}

export function computeHandoffContentHash(args: {
  handoffId: string;
  workspaceId: string;
  projectId: string;
  scopeId: string;
  taskId: string | null;
  fromActorId: string;
  doneSummary: string;
  nextFirstAction: string;
  openQuestions: string;
  blockers: string;
  tokenCount: number;
  state: HandoffState;
  revision: number;
}): string {
  return sha256Hex(args);
}
