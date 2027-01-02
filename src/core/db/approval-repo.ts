import { randomInt, randomUUID } from "node:crypto";

import {
  SecurityGateError,
  sanitizeTerminalInline,
  scanFieldsForSecrets,
  type SecretFinding,
} from "../../security/index.js";
import type { StoreCore } from "./audit-repo.js";
import { EntityNotFoundError, RevisionConflictError, StoreError } from "./errors.js";
import { SCHEMA_VERSION } from "./migrations.js";
import {
  mapMemoryEntryRow,
  sanitizeActorForBlockedAudit,
  sanitizeBlockedEntityId,
  sha256Hex,
  stableJson,
} from "./store-helpers.js";
import {
  APPROVAL_ACTIONS,
  DEFAULT_APPROVAL_TTL_MS,
  MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT,
  MAX_APPROVAL_TTL_MS,
  type ActorContext,
  type ActorType,
  type ApprovalAction,
  type ApprovalExecutionResult,
  type ApprovalRequestRecord,
  type ApprovalResolutionResult,
  type ApprovalState,
  type CreateApprovalRequestInput,
  type MemoryCategory,
  type MemoryEntryRecord,
  type MemoryTier,
  type MutationResult,
  type ResolveApprovalRequestInput,
  type TaskPriority,
} from "./types.js";
import { VerificationGateError, validateAdrRefUnderWorktree } from "../verify/policy.js";
import {
  ManifestError,
  computeManifestClosurePolicyDigest,
  readExistingManifest,
} from "../scope/manifest.js";
import { PathEscapeError, UnsafeFileError } from "../scope/path-safety.js";
import type { MemoryRepository } from "./memory-repo.js";
import type { TaskRepository } from "./task-repo.js";

const APPROVAL_HEX_SHA256_RE = /^[0-9a-f]{64}$/;

function readLiveClosureDigestForApproval(worktreePath: string): string {
  try {
    return computeManifestClosurePolicyDigest(readExistingManifest(worktreePath)?.manifest);
  } catch (error) {
    if (
      error instanceof ManifestError ||
      error instanceof PathEscapeError ||
      error instanceof UnsafeFileError
    ) {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Approval rejected: .agentcarry/project.toml is invalid or unreadable.",
        { snapshotFailureReason: error.code },
      );
    }
    const errCode = typeof (error as { code?: unknown } | undefined)?.code === "string"
      ? (error as { code: string }).code
      : "MANIFEST_UNREADABLE";
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Approval rejected: .agentcarry/project.toml is invalid or unreadable.",
      { snapshotFailureReason: errCode },
    );
  }
}

/** Unambiguous alphabet: no I/O/0/1 so short codes survive verbal/terminal transcription. */
const SHORT_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const SHORT_CODE_LENGTH = 6;
const SHORT_CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{6}$/;
const REQUEST_ID_RE = /^[a-zA-Z0-9._:-]{1,128}$/;
const MAX_SHORT_CODE_ATTEMPTS = 64;
const MAX_SUMMARY_LENGTH = 512;
const MAX_DETAIL_LINES = 160;
const MAX_DETAIL_LINE_LENGTH = 4096;
const MAX_PAYLOAD_JSON_BYTES = 48 * 1024;
const MAX_RESOLUTION_NOTE_LENGTH = 500;

const CONTROL_AND_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g;
const SINGLE_CONTROL_OR_BIDI_RE = /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/g;

export function stripControlAndBidiChars(value: string): string {
  return value.replace(CONTROL_AND_BIDI_RE, "");
}

/**
 * Lossless visible escaping for terminal/dialog/UI display: renders control and Bidi bytes
 * as literal `\xNN` / `\uNNNN` tokens so raw escape sequences never reach a terminal AND
 * text embedded inside OSC/CSI sequences (e.g. `\x1b]0;MARKER\x07`) is never hidden.
 */
export function escapeVisibleControlChars(value: string): string {
  return value.replace(SINGLE_CONTROL_OR_BIDI_RE, (ch) => {
    const code = ch.charCodeAt(0);
    if (ch === "\n") return "\\n";
    if (ch === "\r") return "\\r";
    if (ch === "\t") return "\\t";
    return code <= 0xff
      ? `\\x${code.toString(16).padStart(2, "0")}`
      : `\\u${code.toString(16).padStart(4, "0")}`;
  });
}

/** Recursively scans raw and control/Bidi-deobfuscated string leaves BEFORE trimming/JSON.stringify. */
export function scanRawPayloadForSecrets(
  value: unknown,
  fieldPath = "payload",
  seen: WeakSet<object> = new WeakSet<object>(),
): SecretFinding[] {
  if (typeof value === "string") {
    const raw = scanFieldsForSecrets({ [fieldPath]: value });
    const stripped = stripControlAndBidiChars(value);
    if (stripped === value) {
      return raw;
    }
    return [...raw, ...scanFieldsForSecrets({ [`${fieldPath}:deobfuscated`]: stripped })];
  }
  if (Array.isArray(value)) {
    if (seen.has(value)) {
      return [];
    }
    seen.add(value);
    return value.flatMap((item, index) =>
      scanRawPayloadForSecrets(item, `${fieldPath}[${index}]`, seen),
    );
  }
  if (value !== null && typeof value === "object") {
    if (seen.has(value)) {
      return [];
    }
    seen.add(value);
    return Object.entries(value as Record<string, unknown>).flatMap(([key, child]) =>
      scanRawPayloadForSecrets(child, `${fieldPath}.${key}`, seen),
    );
  }
  return [];
}

const APPROVAL_ACTION_SET: ReadonlySet<string> = new Set<string>(APPROVAL_ACTIONS);

export function isApprovalAction(value: unknown): value is ApprovalAction {
  return typeof value === "string" && APPROVAL_ACTION_SET.has(value);
}

export function isShortApprovalCode(value: string): boolean {
  return SHORT_CODE_RE.test(value);
}

/** Canonical action binding: any edit to project/scope/action/payload invalidates the hash. */
export function computeApprovalActionHash(args: {
  readonly projectId: string;
  readonly scopeId: string | null;
  readonly action: ApprovalAction;
  readonly payloadJson: string;
}): string {
  return sha256Hex({
    projectId: args.projectId,
    scopeId: args.scopeId,
    action: args.action,
    payloadJson: args.payloadJson,
  });
}

function computeApprovalContentHash(args: {
  readonly requestId: string;
  readonly shortCode: string;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly scopeId: string | null;
  readonly action: ApprovalAction;
  readonly summary: string;
  readonly detailsJson: string;
  readonly payloadJson: string;
  readonly actionHash: string;
  readonly state: ApprovalState;
  readonly revision: number;
  readonly requestedByActorType: ActorType;
  readonly requestedByActorId: string;
  readonly sourceOrigin: string;
  readonly resolvedByActorType: ActorType | null;
  readonly resolvedByActorId: string | null;
  readonly resolvedVia: string | null;
  readonly resolutionNote: string | null;
  readonly createdAt: string;
  readonly expiresAt: string;
  readonly resolvedAt: string | null;
}): string {
  return sha256Hex(args);
}

function parseDetailsJson(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return [];
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.filter((item): item is string => typeof item === "string");
  } catch {
    return [];
  }
}

function mapApprovalRow(row: Record<string, unknown>, now: Date): ApprovalRequestRecord {
  const state = String(row.state) as ApprovalState;
  const expiresAt = String(row.expires_at);
  const pendingExpired = state === "pending" && now.getTime() >= Date.parse(expiresAt);
  return {
    requestId: String(row.request_id),
    shortCode: String(row.short_code),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: row.scope_id === null || row.scope_id === undefined ? null : String(row.scope_id),
    action: String(row.action) as ApprovalAction,
    summary: String(row.summary),
    details: parseDetailsJson(row.details_json),
    payloadJson: String(row.payload_json),
    actionHash: String(row.action_hash),
    state,
    // Strictly read-only projection: expiry is computed, never written back on a read path.
    effectiveState: pendingExpired ? "expired" : state,
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    requestedByActorType: String(row.requested_by_actor_type) as ActorType,
    requestedByActorId: String(row.requested_by_actor_id),
    sourceOrigin: String(row.source_origin),
    resolvedByActorType:
      row.resolved_by_actor_type === null || row.resolved_by_actor_type === undefined
        ? null
        : (String(row.resolved_by_actor_type) as ActorType),
    resolvedByActorId:
      row.resolved_by_actor_id === null || row.resolved_by_actor_id === undefined
        ? null
        : String(row.resolved_by_actor_id),
    resolvedVia: row.resolved_via === null || row.resolved_via === undefined ? null : String(row.resolved_via),
    resolutionNote:
      row.resolution_note === null || row.resolution_note === undefined
        ? null
        : String(row.resolution_note),
    createdAt: String(row.created_at),
    expiresAt,
    resolvedAt: row.resolved_at === null || row.resolved_at === undefined ? null : String(row.resolved_at),
    updatedAt: String(row.updated_at),
  };
}

/**
 * Bumps state/revision/resolution columns for a transition while recomputing content_hash
 * from the fully-resolved next record (hash covers every persisted business column).
 */
function buildTransitionFields(args: {
  readonly from: ApprovalRequestRecord;
  readonly nextState: ApprovalState;
  readonly actor: ActorContext;
  readonly resolvedVia: string;
  readonly note: string | null;
  readonly nowIso: string;
}): {
  readonly next: ApprovalRequestRecord;
  readonly contentHash: string;
} {
  const { from } = args;
  const next: ApprovalRequestRecord = {
    ...from,
    state: args.nextState,
    effectiveState: args.nextState,
    revision: from.revision + 1,
    resolvedByActorType: args.actor.actorType,
    resolvedByActorId: args.actor.actorId,
    resolvedVia: args.resolvedVia,
    resolutionNote: args.note,
    resolvedAt: args.nowIso,
    updatedAt: args.nowIso,
  };
  const contentHash = computeApprovalContentHash({
    requestId: next.requestId,
    shortCode: next.shortCode,
    workspaceId: next.workspaceId,
    projectId: next.projectId,
    scopeId: next.scopeId,
    action: next.action,
    summary: next.summary,
    detailsJson: stableJson(next.details),
    payloadJson: next.payloadJson,
    actionHash: next.actionHash,
    state: next.state,
    revision: next.revision,
    requestedByActorType: next.requestedByActorType,
    requestedByActorId: next.requestedByActorId,
    sourceOrigin: next.sourceOrigin,
    resolvedByActorType: next.resolvedByActorType,
    resolvedByActorId: next.resolvedByActorId,
    resolvedVia: next.resolvedVia,
    resolutionNote: next.resolutionNote,
    createdAt: next.createdAt,
    expiresAt: next.expiresAt,
    resolvedAt: next.resolvedAt,
  });
  const hashedNext: ApprovalRequestRecord = { ...next, contentHash };
  return { next: hashedNext, contentHash };
}

export interface ApprovalPayloadLookup {
  getMemoryEntry(entryId: string): MemoryEntryRecord | undefined;
}

function failApprovalPayload(action: ApprovalAction, detail: string): never {
  throw new StoreError(
    "INVALID_APPROVAL_PAYLOAD",
    `Approval payload for ${action} is malformed: ${detail}`,
  );
}

function stringContainsSecret(s: string): boolean {
  if (!s) {
    return false;
  }
  return (
    scanFieldsForSecrets({ field: s }).length > 0 ||
    scanFieldsForSecrets({ field: escapeVisibleControlChars(s) }).length > 0 ||
    scanFieldsForSecrets({ field: stripControlAndBidiChars(s) }).length > 0
  );
}

export function approvalRecordContainsSecret(record: ApprovalRequestRecord): boolean {
  const strings = [
    record.requestId,
    record.shortCode,
    record.workspaceId,
    record.projectId,
    record.scopeId ?? "",
    record.action,
    record.state,
    record.summary,
    ...record.details,
    record.payloadJson,
    record.actionHash,
    record.contentHash,
    record.requestedByActorType,
    record.requestedByActorId,
    record.sourceOrigin,
    record.resolvedByActorType ?? "",
    record.resolvedByActorId ?? "",
    record.resolvedVia ?? "",
    record.resolutionNote ?? "",
    record.createdAt,
    record.expiresAt,
    record.resolvedAt ?? "",
    record.updatedAt,
  ];
  for (const s of strings) {
    if (stringContainsSecret(s)) {
      return true;
    }
  }
  try {
    const parsed: unknown = JSON.parse(record.payloadJson);
    if (parsed && typeof parsed === "object" && scanRawPayloadForSecrets(parsed, "payload").length > 0) {
      return true;
    }
  } catch {
    // Already scanned raw payloadJson string above.
  }
  return false;
}

function redactIfSecret(value: string): string {
  return stringContainsSecret(value) ? "[REDACTED]" : value;
}

const REDACTED_TICKET_MARKER = "[REDACTED: secret-like content detected]";

/**
 * Defensive read projection: if a corrupted/tampered DB row contains a secret pattern in
 * any column, redact all free-text/metadata columns unconditionally and every remaining
 * identifier/timestamp column individually (compile-time exhaustive: no `...record` spread)
 * before returning over CLI text/JSON, HTTP GET/POST, or audit snapshots.
 */
export function redactApprovalRecordForRead(record: ApprovalRequestRecord): ApprovalRequestRecord {
  if (!approvalRecordContainsSecret(record)) {
    return record;
  }
  return {
    requestId: redactIfSecret(record.requestId),
    shortCode: redactIfSecret(record.shortCode),
    workspaceId: redactIfSecret(record.workspaceId),
    projectId: redactIfSecret(record.projectId),
    scopeId: record.scopeId !== null ? redactIfSecret(record.scopeId) : null,
    action: redactIfSecret(record.action) as ApprovalAction,
    summary: REDACTED_TICKET_MARKER,
    details: [REDACTED_TICKET_MARKER],
    payloadJson: JSON.stringify({ redacted: true }),
    actionHash: redactIfSecret(record.actionHash),
    state: redactIfSecret(record.state) as ApprovalState,
    effectiveState: redactIfSecret(record.effectiveState) as ApprovalState,
    revision: record.revision,
    schemaVersion: record.schemaVersion,
    contentHash: redactIfSecret(record.contentHash),
    requestedByActorType: "[REDACTED]" as ActorType,
    requestedByActorId: "[REDACTED]",
    sourceOrigin: "[REDACTED]",
    resolvedByActorType: record.resolvedByActorType ? ("[REDACTED]" as ActorType) : null,
    resolvedByActorId: record.resolvedByActorId ? "[REDACTED]" : null,
    resolvedVia: record.resolvedVia ? "[REDACTED]" : null,
    resolutionNote: record.resolutionNote ? REDACTED_TICKET_MARKER : null,
    createdAt: redactIfSecret(record.createdAt),
    expiresAt: redactIfSecret(record.expiresAt),
    resolvedAt: record.resolvedAt ? "[REDACTED]" : null,
    updatedAt: redactIfSecret(record.updatedAt),
  };
}

/**
 * Shared action/tier/scope contract validation enforced BOTH before a ticket is queued
 * and immediately before its business action executes.
 */
const ALLOWED_PAYLOAD_KEYS: Readonly<Record<ApprovalAction, ReadonlySet<string>>> = {
  "task.add.acceptance_command": new Set([
    "taskId",
    "title",
    "priority",
    "acceptanceCommand",
    "maxVerifyAttempts",
    "defaultBaselineGitHeadSha",
    "policyManifestClosureDigest",
    "allowedProtectedPaths",
    "discoveredFromTaskId",
    "adrRef",
    "idempotencyKey",
  ]),
  "task.set_policy.acceptance_command": new Set([
    "taskId",
    "approvalRevision",
    "expectedRevision",
    "acceptanceCommand",
    "maxVerifyAttempts",
    "baselineGitHeadSha",
    "defaultBaselineGitHeadSha",
    "policyManifestClosureDigest",
    "allowedProtectedPaths",
    "idempotencyKey",
  ]),
  "memory.add.l1_active": new Set([
    "scopeId",
    "worktreePath",
    "entryId",
    "tier",
    "category",
    "title",
    "body",
    "originWhy",
    "extraAnchors",
    "pathGlobs",
    "triggerCond",
    "proposeOnly",
    "replaceEntryIds",
    "reservedPrimeBaseTokens",
    "idempotencyKey",
  ]),
  "memory.promote.l1_active": new Set([
    "scopeId",
    "worktreePath",
    "entryId",
    "expectedRevision",
    "expectedContentHash",
    "originWhy",
    "extraAnchors",
    "triggerCond",
    "replaceEntryIds",
    "allowFromQuarantine",
    "reservedPrimeBaseTokens",
    "idempotencyKey",
  ]),
  "memory.promote.l2_scoped_active": new Set([
    "scopeId",
    "worktreePath",
    "entryId",
    "expectedRevision",
    "expectedContentHash",
    "originWhy",
    "extraAnchors",
    "triggerCond",
    "replaceEntryIds",
    "allowFromQuarantine",
    "reservedPrimeBaseTokens",
    "idempotencyKey",
  ]),
  "memory.quarantine.l1_active": new Set([
    "scopeId",
    "worktreePath",
    "entryId",
    "expectedRevision",
    "expectedContentHash",
    "reason",
    "reexportIndex",
    "idempotencyKey",
  ]),
  "memory.revise.l1_active": new Set([
    "scopeId",
    "worktreePath",
    "entryId",
    "expectedRevision",
    "expectedContentHash",
    "title",
    "body",
    "originWhy",
    "extraAnchors",
    "triggerCond",
    "category",
    "pathGlobs",
    "reservedPrimeBaseTokens",
    "idempotencyKey",
  ]),
  "memory.revise.l2_scoped_active": new Set([
    "scopeId",
    "worktreePath",
    "entryId",
    "expectedRevision",
    "expectedContentHash",
    "title",
    "body",
    "originWhy",
    "extraAnchors",
    "triggerCond",
    "category",
    "pathGlobs",
    "reservedPrimeBaseTokens",
    "idempotencyKey",
  ]),
  "memory.confirm.review": new Set([
    "scopeId",
    "worktreePath",
    "entryId",
    "expectedRevision",
    "expectedContentHash",
    "note",
    "idempotencyKey",
  ]),
  "memory.retire.active": new Set([
    "scopeId",
    "worktreePath",
    "entryId",
    "expectedRevision",
    "expectedContentHash",
    "reason",
    "reexportIndex",
    "idempotencyKey",
  ]),
};

export function validateApprovalPayloadForAction(
  action: ApprovalAction,
  scopeId: string | null,
  payload: Readonly<Record<string, unknown>>,
  lookup?: ApprovalPayloadLookup,
): void {
  const allowedKeys = ALLOWED_PAYLOAD_KEYS[action];
  for (const key of Object.keys(payload)) {
    if (payload[key] !== undefined && !allowedKeys.has(key)) {
      failApprovalPayload(action, `unexpected payload field "${key}" is not allowed`);
    }
  }
  const hasNonEmptyScope = typeof scopeId === "string" && scopeId.trim().length > 0;

  if (action === "task.add.acceptance_command") {
    if (!hasNonEmptyScope) {
      failApprovalPayload(action, "task actions require a non-empty scope binding");
    }
    const hasPolicyField =
      payload.acceptanceCommand !== undefined ||
      payload.allowedProtectedPaths !== undefined ||
      payload.maxVerifyAttempts !== undefined;
    if (!hasPolicyField) {
      failApprovalPayload(
        action,
        "at least one of acceptanceCommand, allowedProtectedPaths, or maxVerifyAttempts is required",
      );
    }
    if (
      payload.policyManifestClosureDigest !== undefined &&
      (typeof payload.policyManifestClosureDigest !== "string" ||
        !APPROVAL_HEX_SHA256_RE.test(payload.policyManifestClosureDigest))
    ) {
      failApprovalPayload(
        action,
        '"policyManifestClosureDigest" must be a 64-character lowercase hex SHA-256 digest',
      );
    }
    return;
  }

  if (action === "task.set_policy.acceptance_command") {
    if (!hasNonEmptyScope) {
      failApprovalPayload(action, "task actions require a non-empty scope binding");
    }
    if (typeof payload.taskId !== "string" || payload.taskId.trim().length === 0) {
      failApprovalPayload(action, '"taskId" must be a non-empty string');
    }
    if (
      typeof payload.acceptanceCommand !== "string" ||
      payload.acceptanceCommand.trim().length === 0
    ) {
      failApprovalPayload(action, '"acceptanceCommand" must be a non-empty string');
    }
    const expectedRev = payload.expectedRevision;
    const approvalRev = payload.approvalRevision;
    const validRev = (v: unknown): boolean =>
      typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
    if (expectedRev !== undefined && !validRev(expectedRev)) {
      failApprovalPayload(action, '"expectedRevision" must be a positive safe integer');
    }
    if (approvalRev !== undefined && !validRev(approvalRev)) {
      failApprovalPayload(action, '"approvalRevision" must be a positive safe integer');
    }
    if (expectedRev === undefined && approvalRev === undefined) {
      failApprovalPayload(action, '"approvalRevision" or "expectedRevision" is required');
    }
    if (
      payload.policyManifestClosureDigest !== undefined &&
      (typeof payload.policyManifestClosureDigest !== "string" ||
        !APPROVAL_HEX_SHA256_RE.test(payload.policyManifestClosureDigest))
    ) {
      failApprovalPayload(
        action,
        '"policyManifestClosureDigest" must be a 64-character lowercase hex SHA-256 digest',
      );
    }
    return;
  }

  if (!action.startsWith("memory.")) {
    return;
  }
  if (!hasNonEmptyScope) {
    failApprovalPayload(action, "memory actions require a non-empty scope binding");
  }
  if (Object.prototype.hasOwnProperty.call(payload, "scopeId") && payload.scopeId !== scopeId) {
    failApprovalPayload(action, "scopeId must exactly match the bound ticket scope");
  }

  const readEntry = (): MemoryEntryRecord => {
    const entryId = payload.entryId;
    if (typeof entryId !== "string" || entryId.trim().length === 0) {
      failApprovalPayload(action, '"entryId" must be a non-empty string');
    }
    if (!lookup) {
      failApprovalPayload(action, "target memory entry lookup is required for validation");
    }
    const entry = lookup.getMemoryEntry(entryId);
    if (!entry) {
      failApprovalPayload(action, `target memory entry "${entryId}" does not exist`);
    }
    return entry;
  };

  const assertScopedClass = (entry: MemoryEntryRecord, effectiveGlobs: readonly string[]): void => {
    const isScoped = effectiveGlobs.length > 0;
    if (action === "memory.promote.l1_active" || action === "memory.revise.l1_active") {
      if (entry.tier !== "L1_HOT") {
        failApprovalPayload(action, `L1 active actions require target tier "L1_HOT" (got "${entry.tier}")`);
      }
      if (isScoped) {
        failApprovalPayload(action, "L1 active actions require an unscoped entry (pathGlobs must be empty)");
      }
    } else if (
      action === "memory.promote.l2_scoped_active" ||
      action === "memory.revise.l2_scoped_active"
    ) {
      if (entry.tier !== "L2_WARM") {
        failApprovalPayload(action, `scoped L2 actions require target tier "L2_WARM" (got "${entry.tier}")`);
      }
      if (action === "memory.revise.l2_scoped_active" && entry.pathGlobs.length === 0) {
        failApprovalPayload(action, "cannot convert an unscoped L2 entry into a path-scoped L2 rule");
      }
      if (!isScoped) {
        failApprovalPayload(action, "scoped L2 actions require pathGlobs.length > 0");
      }
    }
  };

  if (action === "memory.add.l1_active") {
    if (payload.tier !== "L1_HOT") {
      failApprovalPayload(action, 'tier must be "L1_HOT" for memory.add.l1_active');
    }
    if (payload.proposeOnly === true) {
      failApprovalPayload(action, "proposeOnly=true cannot be queued as an active L1 write");
    }
    return;
  }

  if (
    action === "memory.promote.l1_active" ||
    action === "memory.promote.l2_scoped_active"
  ) {
    const entry = readEntry();
    assertScopedClass(entry, entry.pathGlobs);
    return;
  }

  if (action === "memory.quarantine.l1_active") {
    const entry = readEntry();
    if (entry.tier !== "L1_HOT" || entry.pathGlobs.length > 0) {
      failApprovalPayload(
        action,
        `memory.quarantine.l1_active requires an unscoped L1_HOT entry (got tier="${entry.tier}", pathGlobs=${entry.pathGlobs.length})`,
      );
    }
    return;
  }

  if (
    action === "memory.revise.l1_active" ||
    action === "memory.revise.l2_scoped_active"
  ) {
    const entry = readEntry();
    let globs: readonly string[];
    if (Object.prototype.hasOwnProperty.call(payload, "pathGlobs")) {
      const raw = payload.pathGlobs;
      if (!Array.isArray(raw) || !raw.every((item) => typeof item === "string")) {
        failApprovalPayload(action, '"pathGlobs" must be an array of strings when present');
      }
      globs = raw as string[];
    } else {
      globs = entry.pathGlobs;
    }
    assertScopedClass(entry, globs);
  }
}

const APPROVAL_DETAIL_LABELS: Readonly<Record<string, string>> = {
  acceptanceCommand: "acceptance_command",
  adrRef: "adr_ref",
  allowFromQuarantine: "allow_from_quarantine",
  allowedProtectedPaths: "allowed_protected_path",
  approvalRevision: "approval_revision",
  baselineGitHeadSha: "baseline_git_head",
  defaultBaselineGitHeadSha: "baseline_git_head",
  discoveredFromTaskId: "discovered_from",
  entryId: "entry_id",
  expectedContentHash: "expected_content_hash",
  expectedRevision: "expected_revision",
  extraAnchors: "extra_anchor",
  idempotencyKey: "idempotency_key",
  maxVerifyAttempts: "max_verify_attempts",
  originWhy: "origin_why",
  pathGlobs: "path_glob",
  proposeOnly: "propose_only",
  reexportIndex: "reexport_index",
  replaceEntryIds: "replace_entry_id",
  reservedPrimeBaseTokens: "reserved_prime_base_tokens",
  taskId: "task_id",
  triggerCond: "trigger_cond",
};

function approvalDetailSnakeCase(key: string): string {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
}

function formatApprovalDetailValue(value: unknown): string {
  if (typeof value === "string") {
    return escapeVisibleControlChars(value);
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  if (value === null) {
    return "null";
  }
  try {
    return escapeVisibleControlChars(JSON.stringify(value) ?? "null");
  } catch {
    return "[unserializable]";
  }
}

/**
 * Deterministic display derivation from validated payload + bound scope: one array item
 * per line so no authorization parameter is ever hidden by a silent truncation or control
 * sequence stripping.
 */
export function buildCanonicalApprovalDetails(
  action: ApprovalAction,
  scope: { readonly scopeId: string | null; readonly worktreePath?: string | undefined },
  payload: Readonly<Record<string, unknown>>,
  targetEntry?: MemoryEntryRecord,
): string[] {
  const lines: string[] = [`scope_id=${scope.scopeId ?? "(none)"}`];
  if (scope.worktreePath !== undefined && scope.worktreePath.length > 0) {
    lines.push(`worktree_path=${escapeVisibleControlChars(scope.worktreePath)}`);
  }
  if (targetEntry) {
    lines.push(`target_tier=${targetEntry.tier}`);
    lines.push(`target_title=${escapeVisibleControlChars(targetEntry.title)}`);
    lines.push(`target_body=${escapeVisibleControlChars(targetEntry.body)}`);
    lines.push(`target_origin_why=${escapeVisibleControlChars(targetEntry.originWhy)}`);
    lines.push(`target_trigger_cond=${escapeVisibleControlChars(targetEntry.triggerCond)}`);
    if (targetEntry.pathGlobs.length === 0) {
      lines.push("target_path_glob=(empty)");
    } else {
      targetEntry.pathGlobs.forEach((glob, idx) => {
        lines.push(`target_path_glob[${idx}]=${escapeVisibleControlChars(glob)}`);
      });
    }
  }
  const keys = Object.keys(payload)
    .filter((key) => payload[key] !== undefined && key !== "scopeId" && key !== "worktreePath")
    .sort();
  for (const key of keys) {
    const value = payload[key];
    const label = APPROVAL_DETAIL_LABELS[key] ?? approvalDetailSnakeCase(key);
    if (Array.isArray(value)) {
      const singular = APPROVAL_DETAIL_LABELS[key] ?? approvalDetailSnakeCase(key).replace(/s$/, "");
      if (value.length === 0) {
        lines.push(`${singular}=(empty)`);
        continue;
      }
      value.forEach((item, index) => {
        lines.push(`${singular}[${index}]=${formatApprovalDetailValue(item)}`);
      });
      continue;
    }
    lines.push(`${label}=${formatApprovalDetailValue(value)}`);
  }
  if (
    (action === "memory.quarantine.l1_active" || action === "memory.retire.active") &&
    !Object.prototype.hasOwnProperty.call(payload, "reexportIndex")
  ) {
    lines.push("reexport_index=default");
  }
  return lines;
}

export type ApprovalExecutor = (
  record: ApprovalRequestRecord,
  actor: ActorContext,
) => ApprovalExecutionResult;

/**
 * Human-approval ticket queue (M1 / B2). Non-TTY callers park a `pending` ticket bound to
 * an `action_hash`; resolution is a single-transaction compare-and-swap followed by the
 * business side effect, so concurrent approvals can never execute twice.
 */
export class ApprovalRepository {
  readonly #core: StoreCore;

  constructor(core: StoreCore) {
    this.#core = core;
  }

  hasApprovalRequestsTable(): boolean {
    const row = this.#core.db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'approval_requests'",
    );
    return Boolean(row);
  }

  createApprovalRequest(input: CreateApprovalRequestInput): MutationResult<ApprovalRequestRecord> {
    if (!isApprovalAction(input.action)) {
      throw new StoreError(
        "INVALID_APPROVAL_ACTION",
        `Action "${String(input.action)}" is not a queueable approval action`,
      );
    }
    // Raw + deobfuscated secret scan runs BEFORE trimming/cleaning/JSON.stringify and before any
    // length cap, so appended, escaped, or Bidi-split tokens can never slip past the gate.
    const rawSummary = typeof input.summary === "string" ? input.summary : String(input.summary ?? "");
    const rawFindings: SecretFinding[] = [
      ...scanRawPayloadForSecrets(rawSummary, "summary"),
      ...(Array.isArray(input.details)
        ? input.details.flatMap((line, index) =>
            typeof line === "string" ? scanRawPayloadForSecrets(line, `details[${index}]`) : [],
          )
        : []),
      ...scanRawPayloadForSecrets(input.payload ?? {}, "payload"),
    ];
    if (rawFindings.length > 0) {
      const workspaceIdEarly = input.workspaceId ?? "local-default";
      const scopeIdEarly = input.scopeId ?? null;
      const nowEarlyIso = (input.now ?? new Date()).toISOString();
      const requestIdEarly = input.requestId ?? `apr_${randomUUID()}`;
      this.#core.db.transaction(() => {
        const project = this.#core.requireProject(input.projectId);
        if (project.workspaceId !== workspaceIdEarly) {
          throw new StoreError(
            "SCOPE_MISMATCH",
            `Approval workspace "${workspaceIdEarly}" does not match project ${project.projectId} workspace "${project.workspaceId}"`,
          );
        }
        if (scopeIdEarly !== null) {
          this.#core.requireScope(input.projectId, scopeIdEarly);
        }
        this.#core.appendEvent({
          workspaceId: workspaceIdEarly,
          projectId: input.projectId,
          scopeId: scopeIdEarly,
          entityType: "approval",
          entityId: sanitizeBlockedEntityId(requestIdEarly, "blocked_approval"),
          entityRevision: 1,
          eventType: "approval.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: { blocked: true, verdict: "deny", reasonCode: "SECRET_DETECTED", action: input.action },
          now: nowEarlyIso,
        });
      });
      throw new SecurityGateError(
        "SECRET_DETECTED",
        `Approval request blocked: high-confidence secret pattern detected (${rawFindings
          .map((f) => `${f.ruleId}@${f.field}`)
          .join(", ")}). Plaintext secrets are never stored.`,
        { findings: rawFindings },
      );
    }
    const summary = input.summary.trim();
    if (!summary || summary.length > MAX_SUMMARY_LENGTH) {
      throw new StoreError(
        "INVALID_APPROVAL_REQUEST",
        `summary must be 1..${MAX_SUMMARY_LENGTH} characters`,
      );
    }
    if (!Array.isArray(input.details) || input.details.length > MAX_DETAIL_LINES) {
      throw new StoreError(
        "INVALID_APPROVAL_REQUEST",
        `details must be an array of at most ${MAX_DETAIL_LINES} lines`,
      );
    }
    for (const line of input.details) {
      if (typeof line !== "string" || line.length > MAX_DETAIL_LINE_LENGTH) {
        throw new StoreError(
          "INVALID_APPROVAL_REQUEST",
          `each detail line must be a string of at most ${MAX_DETAIL_LINE_LENGTH} characters`,
        );
      }
    }
    const ttlMs = input.ttlMs ?? DEFAULT_APPROVAL_TTL_MS;
    if (
      !Number.isSafeInteger(ttlMs) ||
      ttlMs <= 0 ||
      ttlMs > MAX_APPROVAL_TTL_MS
    ) {
      throw new StoreError(
        "INVALID_APPROVAL_TTL",
        `ttlMs must be a positive safe integer no greater than ${MAX_APPROVAL_TTL_MS}`,
      );
    }
    const requestId = input.requestId ?? `apr_${randomUUID()}`;
    if (!REQUEST_ID_RE.test(requestId)) {
      throw new StoreError(
        "INVALID_APPROVAL_REQUEST",
        `Invalid requestId "${input.requestId}": must match ${REQUEST_ID_RE.source}`,
      );
    }
    const payload = input.payload ?? {};
    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new StoreError("INVALID_APPROVAL_REQUEST", "payload must be a plain object");
    }
    const payloadJson = stableJson(payload);
    if (Buffer.byteLength(payloadJson, "utf8") > MAX_PAYLOAD_JSON_BYTES) {
      throw new StoreError(
        "INVALID_APPROVAL_REQUEST",
        `payload exceeds maximum byte size (${MAX_PAYLOAD_JSON_BYTES})`,
      );
    }
    const workspaceId = input.workspaceId ?? "local-default";
    const scopeId = input.scopeId ?? null;
    if (scopeId !== null && scopeId.trim().length === 0) {
      failApprovalPayload(input.action, "scopeId must be a non-empty string when provided");
    }
    const details = input.details.map((line) => line.trim());

    type TxOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<ApprovalRequestRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TxOutcome = this.#core.db.transaction(() => {
      // Sample clock AFTER acquiring BEGIN IMMEDIATE write lock so lock waits crossing TTL
      // never reuse an expired ticket or miscount expired tickets against the queue cap.
      const now = input.now ?? input.clock?.() ?? new Date();
      const nowIso = now.toISOString();
      const expiresAtIso = new Date(now.getTime() + ttlMs).toISOString();

      const project = this.#core.requireProject(input.projectId);
      if (project.workspaceId !== workspaceId) {
        throw new StoreError(
          "SCOPE_MISMATCH",
          `Approval workspace "${workspaceId}" does not match project ${project.projectId} workspace "${project.workspaceId}"`,
        );
      }
      const scopeRecord = scopeId !== null ? this.#core.requireScope(input.projectId, scopeId) : undefined;

      // Secret gate runs before any persistence or echo path (DEC-04 / mem_dec_readonly_secret).
      const findings = scanFieldsForSecrets({
        requestId,
        summary,
        details: details.join("\n"),
        payloadJson,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
      });
      if (findings.length > 0) {
        this.#core.appendEvent({
          workspaceId,
          projectId: input.projectId,
          scopeId,
          entityType: "approval",
          entityId: sanitizeBlockedEntityId(requestId, "blocked_approval"),
          entityRevision: 1,
          eventType: "approval.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: { blocked: true, verdict: "deny", reasonCode: "SECRET_DETECTED", action: input.action },
          now: nowIso,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Approval request blocked: high-confidence secret pattern detected (${findings
              .map((f) => `${f.ruleId}@${f.field}`)
              .join(", ")}). Plaintext secrets are never stored.`,
            { findings },
          ),
        };
      }

      const lookupMemoryEntry = (entryId: string): MemoryEntryRecord | undefined => {
        const row = this.#core.db.get<Record<string, unknown>>(
          "SELECT * FROM memory_entries WHERE project_id = ? AND entry_id = ?",
          [input.projectId, entryId],
        );
        return row ? mapMemoryEntryRow(row) : undefined;
      };

      validateApprovalPayloadForAction(input.action, scopeId, payload, {
        getMemoryEntry: lookupMemoryEntry,
      });

      const targetEntry =
        input.action.startsWith("memory.") &&
        input.action !== "memory.add.l1_active" &&
        typeof payload.entryId === "string"
          ? lookupMemoryEntry(payload.entryId)
          : undefined;

      // Single source of truth (B-2): derive display details strictly from the validated payload,
      // authoritative bound scope, and target memory entry so what the human sees matches what executes.
      const canonicalDetails = buildCanonicalApprovalDetails(
        input.action,
        { scopeId, worktreePath: scopeRecord?.worktreePath },
        payload,
        targetEntry,
      );
      if (
        canonicalDetails.length > MAX_DETAIL_LINES ||
        canonicalDetails.some((line) => line.length > MAX_DETAIL_LINE_LENGTH)
      ) {
        throw new StoreError(
          "INVALID_APPROVAL_REQUEST",
          `canonical approval details exceed safe limits (max ${MAX_DETAIL_LINES} lines of ${MAX_DETAIL_LINE_LENGTH} chars)`,
        );
      }

      const actionHash = computeApprovalActionHash({
        projectId: input.projectId,
        scopeId,
        action: input.action,
        payloadJson,
      });

      // C02: idempotently reuse an active (non-expired) pending ticket with identical
      // (project, scope, action, action_hash) before enforcing the active-pending queue cap.
      // Note: current APPROVAL_ACTIONS all require a non-null scopeId; the `scope_id IS NULL`
      // branch is a defensive reservation for future project-level approvals.
      const existingPendingRow =
        scopeId === null
          ? this.#core.db.get<Record<string, unknown>>(
              `SELECT * FROM approval_requests
               WHERE project_id = ? AND scope_id IS NULL AND action = ? AND action_hash = ?
                 AND state = 'pending' AND expires_at > ?
               ORDER BY created_at DESC LIMIT 1`,
              [input.projectId, input.action, actionHash, nowIso],
            )
          : this.#core.db.get<Record<string, unknown>>(
              `SELECT * FROM approval_requests
               WHERE project_id = ? AND scope_id = ? AND action = ? AND action_hash = ?
                 AND state = 'pending' AND expires_at > ?
               ORDER BY created_at DESC LIMIT 1`,
              [input.projectId, scopeId, input.action, actionHash, nowIso],
            );
      if (existingPendingRow) {
        const existingRecord = mapApprovalRow(existingPendingRow, now);
        const origEvent = this.#core.db.get<{ event_id: string }>(
          `SELECT event_id FROM audit_events
           WHERE project_id = ? AND entity_type = 'approval' AND entity_id = ?
             AND event_type = 'approval.requested'
           ORDER BY seq ASC LIMIT 1`,
          [input.projectId, existingRecord.requestId],
        );
        return {
          kind: "result",
          value: {
            record: existingRecord,
            eventId: origEvent?.event_id ?? `reused:${existingRecord.requestId}`,
            replayed: true,
          },
        };
      }

      const activePendingRow = this.#core.db.get<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM approval_requests
         WHERE project_id = ? AND state = 'pending' AND expires_at > ?`,
        [input.projectId, nowIso],
      );
      if (Number(activePendingRow?.cnt ?? 0) >= MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT) {
        throw new StoreError(
          "APPROVAL_QUEUE_FULL",
          `Project has reached the maximum of ${MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT} active pending approval requests. Approve, reject, or wait for existing tickets to expire before queuing more.`,
        );
      }

      const shortCode = this.#allocateShortCode(input.projectId);
      const detailsJson = stableJson(canonicalDetails);
      const contentHash = computeApprovalContentHash({
        requestId,
        shortCode,
        workspaceId,
        projectId: input.projectId,
        scopeId,
        action: input.action,
        summary,
        detailsJson,
        payloadJson,
        actionHash,
        state: "pending",
        revision: 1,
        requestedByActorType: input.actor.actorType,
        requestedByActorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        resolvedByActorType: null,
        resolvedByActorId: null,
        resolvedVia: null,
        resolutionNote: null,
        createdAt: nowIso,
        expiresAt: expiresAtIso,
        resolvedAt: null,
      });
      this.#core.db.run(
        `INSERT INTO approval_requests (
          request_id, short_code, workspace_id, project_id, scope_id, action,
          summary, details_json, payload_json, action_hash, state, revision,
          schema_version, content_hash,
          requested_by_actor_type, requested_by_actor_id, source_origin,
          resolved_by_actor_type, resolved_by_actor_id, resolved_via, resolution_note,
          created_at, expires_at, resolved_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, NULL, ?)`,
        [
          requestId,
          shortCode,
          workspaceId,
          input.projectId,
          scopeId,
          input.action,
          summary,
          detailsJson,
          payloadJson,
          actionHash,
          SCHEMA_VERSION,
          contentHash,
          input.actor.actorType,
          input.actor.actorId,
          input.actor.sourceOrigin,
          nowIso,
          expiresAtIso,
          nowIso,
        ],
      );
      const record = this.#requireApproval(input.projectId, requestId, now);
      const eventId = this.#core.appendEvent({
        workspaceId,
        projectId: input.projectId,
        scopeId,
        entityType: "approval",
        entityId: record.requestId,
        entityRevision: record.revision,
        eventType: "approval.requested",
        actor: input.actor,
        idempotencyKey: null,
        requestFingerprint: null,
        before: null,
        after: record,
        payload: {
          action: record.action,
          shortCode: record.shortCode,
          actionHash: record.actionHash,
          expiresAt: record.expiresAt,
        },
        now: nowIso,
      });
      return { kind: "result", value: { record, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  /** Strictly read-only COUNT(*) of prior rejected tickets sharing an action_hash. */
  countRejectedApprovalsByActionHash(
    projectId: string,
    actionHash: string,
    excludeRequestId?: string,
  ): number {
    if (!this.hasApprovalRequestsTable()) {
      return 0;
    }
    const row = excludeRequestId
      ? this.#core.db.get<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM approval_requests
           WHERE project_id = ? AND action_hash = ? AND state = 'rejected' AND request_id != ?`,
          [projectId, actionHash, excludeRequestId],
        )
      : this.#core.db.get<{ cnt: number }>(
          `SELECT COUNT(*) AS cnt FROM approval_requests
           WHERE project_id = ? AND action_hash = ? AND state = 'rejected'`,
          [projectId, actionHash],
        );
    return Number(row?.cnt ?? 0);
  }

  /** Strictly read-only; never flips `state` on expiry (returns `effectiveState` instead). */
  listApprovalRequests(
    projectId: string,
    options: { readonly all?: boolean; readonly now?: Date } = {},
  ): ApprovalRequestRecord[] {
    if (!this.hasApprovalRequestsTable()) {
      return [];
    }
    const now = options.now ?? new Date();
    const rows = options.all
      ? this.#core.db.all<Record<string, unknown>>(
          "SELECT * FROM approval_requests WHERE project_id = ? ORDER BY created_at ASC, request_id ASC",
          [projectId],
        )
      : this.#core.db.all<Record<string, unknown>>(
          "SELECT * FROM approval_requests WHERE project_id = ? AND state = 'pending' ORDER BY created_at ASC, request_id ASC",
          [projectId],
        );
    return rows.map((row) => mapApprovalRow(row, now));
  }

  /** Strictly read-only lookup by full request ID or 6-char short code. */
  getApprovalRequest(
    projectId: string,
    idOrShortCode: string,
    now: Date = new Date(),
  ): ApprovalRequestRecord | undefined {
    if (!this.hasApprovalRequestsTable()) {
      return undefined;
    }
    const key = idOrShortCode.trim();
    if (!key) {
      return undefined;
    }
    const byId = this.#core.db.get<Record<string, unknown>>(
      "SELECT * FROM approval_requests WHERE project_id = ? AND request_id = ?",
      [projectId, key],
    );
    if (byId) {
      return mapApprovalRow(byId, now);
    }
    if (!SHORT_CODE_RE.test(key)) {
      return undefined;
    }
    // Short codes are unique only among a project's *pending* tickets; prefer a live ticket
    // over a resolved one sharing the code so stale approvals resolve to the right row.
    const byCode = this.#core.db.get<Record<string, unknown>>(
      `SELECT * FROM approval_requests
       WHERE project_id = ? AND short_code = ?
       ORDER BY CASE state WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC
       LIMIT 1`,
      [projectId, key],
    );
    return byCode ? mapApprovalRow(byCode, now) : undefined;
  }

  /**
   * Strictly read-only extraction of the verified business execution summary recorded by
   * `approval.consumed` in `audit_events`. Returns `null` whenever the ticket is missing,
   * not `consumed`, lacks a matching `approval.consumed` event, has a mismatched `actionHash`,
   * or carries malformed/secret-tainted execution metadata.
   */
  getConsumedApprovalExecution(
    projectId: string,
    requestId: string,
    now: Date = new Date(),
  ): ApprovalExecutionResult | null {
    if (!this.hasApprovalRequestsTable()) {
      return null;
    }
    const key = requestId.trim();
    if (!key) {
      return null;
    }
    const ticketRow = this.#core.db.get<Record<string, unknown>>(
      "SELECT * FROM approval_requests WHERE project_id = ? AND request_id = ?",
      [projectId, key],
    );
    if (!ticketRow) {
      return null;
    }
    const ticket = mapApprovalRow(ticketRow, now);
    if (ticket.effectiveState !== "consumed") {
      return null;
    }
    const eventRow = this.#core.db.get<{ payload_json?: unknown }>(
      `SELECT payload_json FROM audit_events
       WHERE project_id = ? AND entity_type = 'approval' AND entity_id = ? AND event_type = 'approval.consumed'
       ORDER BY seq DESC
       LIMIT 1`,
      [projectId, key],
    );
    if (!eventRow || typeof eventRow.payload_json !== "string") {
      return null;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(eventRow.payload_json);
    } catch {
      return null;
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    const root = parsed as Record<string, unknown>;
    if (typeof root.actionHash !== "string" || root.actionHash !== ticket.actionHash) {
      return null;
    }
    const execRaw = root.execution;
    if (!execRaw || typeof execRaw !== "object" || Array.isArray(execRaw)) {
      return null;
    }
    const exec = execRaw as Record<string, unknown>;
    const kind = exec.kind;
    if (kind !== "task" && kind !== "task_policy" && kind !== "memory") {
      return null;
    }
    const entityId = exec.entityId;
    if (
      typeof entityId !== "string" ||
      entityId.trim().length === 0 ||
      entityId.length > 256 ||
      sanitizeTerminalInline(entityId) !== entityId ||
      scanFieldsForSecrets({
        entityId,
        withoutIdPrefix: entityId.replace(/^[A-Za-z0-9]{1,16}[_:-]/, ""),
      }).length > 0
    ) {
      return null;
    }
    const revision = exec.revision;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) {
      return null;
    }
    return {
      kind,
      entityId,
      revision,
    };
  }

  /**
   * Atomic resolve. `approve` = CAS `pending -> approved`, run `execute` (any throw rolls
   * the whole transaction back, leaving the ticket `pending`), then `approved -> consumed`.
   * `reject` = single CAS `pending -> rejected`. Both write audit events in-transaction.
   */
  resolveApprovalRequest(
    input: ResolveApprovalRequestInput,
    execute: ApprovalExecutor,
  ): ApprovalResolutionResult {
    if (input.decision !== "approve" && input.decision !== "reject") {
      throw new StoreError(
        "INVALID_APPROVAL_DECISION",
        `Approval decision must be "approve" or "reject" (got ${String(input.decision)})`,
      );
    }
    if (input.actor.actorType !== "human") {
      throw new StoreError(
        "UNTRUSTED_APPROVAL_RESOLUTION",
        `Only a human actor may resolve approval requests (actorType=${input.actor.actorType})`,
      );
    }
    if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 1) {
      throw new StoreError(
        "INVALID_APPROVAL_REVISION",
        "expectedRevision must be a positive safe integer",
      );
    }
    const resolvedVia = input.resolvedVia.trim();
    if (!resolvedVia) {
      throw new StoreError("INVALID_APPROVAL_RESOLUTION", "resolvedVia must be non-empty");
    }

    return this.#core.db.transaction(() => {
      // Clock + validation must be read AFTER acquiring the BEGIN IMMEDIATE write lock so a
      // lock wait crossing TTL reliably reports APPROVAL_EXPIRED.
      const now = input.now ?? input.clock?.() ?? new Date();
      const nowIso = now.toISOString();
      let note: string | null = null;
      if (input.note !== undefined && input.note !== null) {
        const trimmedNote = input.note.trim();
        if (trimmedNote.length > 0) {
          if (trimmedNote.length > MAX_RESOLUTION_NOTE_LENGTH) {
            throw new StoreError(
              "INVALID_APPROVAL_NOTE",
              `resolution note must be at most ${MAX_RESOLUTION_NOTE_LENGTH} characters`,
            );
          }
          // Strip control/Bidi characters by REMOVAL (not replacement) so a split token
          // becomes contiguous again and is caught by the secret scanner.
          const cleanedNote = trimmedNote
            .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g, "")
            .trim();
          const noteFindings = [
            ...scanFieldsForSecrets({ note: trimmedNote }),
            ...scanFieldsForSecrets({ note: cleanedNote }),
          ];
          if (noteFindings.length > 0) {
            throw new SecurityGateError(
              "SECRET_DETECTED",
              `Approval resolution note blocked: high-confidence secret pattern detected (${noteFindings
                .map((f) => `${f.ruleId}@${f.field}`)
                .join(", ")}). Plaintext secrets are never stored.`,
              { findings: noteFindings },
            );
          }
          if (cleanedNote.length > MAX_RESOLUTION_NOTE_LENGTH) {
            throw new StoreError(
              "INVALID_APPROVAL_NOTE",
              `resolution note must be at most ${MAX_RESOLUTION_NOTE_LENGTH} characters`,
            );
          }
          note = cleanedNote.length > 0 ? cleanedNote : null;
        }
      }
      const current = this.#requireApproval(input.projectId, input.idOrShortCode, now);
      const safeCode = redactIfSecret(current.shortCode);
      const safeExpiresAt = redactIfSecret(current.expiresAt);
      const safeRequestId = redactIfSecret(current.requestId);
      // Recompute both the canonical action hash AND canonical display details from the persisted
      // payload + authoritative scope: a rewritten payload_json OR details_json can never be replayed.
      const recomputedHash = computeApprovalActionHash({
        projectId: current.projectId,
        scopeId: current.scopeId,
        action: current.action,
        payloadJson: current.payloadJson,
      });
      if (recomputedHash !== current.actionHash || recomputedHash !== input.actionHash) {
        throw new StoreError(
          "APPROVAL_HASH_MISMATCH",
          `Approval ${safeCode} content hash does not match the request you reviewed; re-run "ac approvals show ${safeCode}" and review again`,
        );
      }
      let parsedCurrentPayload: unknown;
      try {
        parsedCurrentPayload = JSON.parse(current.payloadJson);
      } catch {
        throw new StoreError(
          "APPROVAL_HASH_MISMATCH",
          `Approval ${safeCode} payload is corrupted and cannot be verified`,
        );
      }
      if (
        !parsedCurrentPayload ||
        typeof parsedCurrentPayload !== "object" ||
        Array.isArray(parsedCurrentPayload)
      ) {
        throw new StoreError(
          "APPROVAL_HASH_MISMATCH",
          `Approval ${safeCode} payload is malformed and cannot be verified`,
        );
      }
      const boundScopeRecord =
        current.scopeId !== null
          ? this.#core.requireScope(current.projectId, current.scopeId)
          : undefined;
      const targetEntry =
        current.action.startsWith("memory.") &&
        current.action !== "memory.add.l1_active" &&
        typeof (parsedCurrentPayload as Record<string, unknown>).entryId === "string"
          ? (() => {
              const row = this.#core.db.get<Record<string, unknown>>(
                "SELECT * FROM memory_entries WHERE project_id = ? AND entry_id = ?",
                [current.projectId, String((parsedCurrentPayload as Record<string, unknown>).entryId)],
              );
              return row ? mapMemoryEntryRow(row) : undefined;
            })()
          : undefined;
      const expectedDetails = buildCanonicalApprovalDetails(
        current.action,
        { scopeId: current.scopeId, worktreePath: boundScopeRecord?.worktreePath },
        parsedCurrentPayload as Record<string, unknown>,
        targetEntry,
      );
      const rawDetailsRow = this.#core.db.get<{ details_json: unknown }>(
        "SELECT details_json FROM approval_requests WHERE project_id = ? AND request_id = ?",
        [current.projectId, current.requestId],
      );
      if (
        typeof rawDetailsRow?.details_json !== "string" ||
        rawDetailsRow.details_json !== stableJson(expectedDetails)
      ) {
        throw new StoreError(
          "APPROVAL_HASH_MISMATCH",
          `Approval ${safeCode} display details do not match its bound execution payload`,
        );
      }
      if (current.effectiveState === "expired") {
        throw new StoreError(
          "APPROVAL_EXPIRED",
          `Approval ${safeCode} expired at ${safeExpiresAt}; re-issue the original command to create a fresh ticket`,
        );
      }
      if (current.state !== "pending") {
        throw new RevisionConflictError(safeRequestId, input.expectedRevision, current.revision);
      }

      if (input.decision === "reject") {
        const { next, contentHash } = buildTransitionFields({
          from: current,
          nextState: "rejected",
          actor: input.actor,
          resolvedVia,
          note,
          nowIso,
        });
        const rejected = this.#core.db.run(
          `UPDATE approval_requests
           SET state = 'rejected', revision = ?, content_hash = ?,
               resolved_by_actor_type = ?, resolved_by_actor_id = ?, resolved_via = ?,
               resolution_note = ?, resolved_at = ?, updated_at = ?
           WHERE request_id = ? AND project_id = ? AND state = 'pending'
             AND revision = ? AND action_hash = ? AND expires_at > ?`,
          [
            next.revision,
            contentHash,
            input.actor.actorType,
            input.actor.actorId,
            resolvedVia,
            note,
            nowIso,
            nowIso,
            current.requestId,
            input.projectId,
            input.expectedRevision,
            input.actionHash,
            nowIso,
          ],
        );
        if (rejected.changes !== 1) {
          throw this.#casConflict(input, now);
        }
        const eventId = this.#core.appendEvent({
          workspaceId: next.workspaceId,
          projectId: next.projectId,
          scopeId: next.scopeId,
          entityType: "approval",
          entityId: next.requestId,
          entityRevision: next.revision,
          eventType: "approval.rejected",
          actor: input.actor,
          idempotencyKey: null,
          requestFingerprint: null,
          before: redactApprovalRecordForRead(current),
          after: redactApprovalRecordForRead(next),
          payload: {
            action: next.action,
            actionHash: next.actionHash,
            resolvedVia,
            ...(note ? { note } : {}),
          },
          now: nowIso,
        });
        return { record: next, eventId, replayed: false, decision: "reject" };
      }

      // Fail closed on approve: a secret-tainted ticket is redacted in UI/CLI and must never
      // be blindly approved or executed; humans may only reject it to clear the queue.
      if (approvalRecordContainsSecret(current)) {
        throw new SecurityGateError(
          "SECRET_DETECTED",
          `Approval ${safeCode} contains secret-like content and cannot be approved; reject it instead`,
        );
      }

      // Fail closed on wall-clock rollback (R43): if the current clock predates the ticket's own
      // creation timestamp, or if the project's append-only audit log already advanced past
      // expires_at after this ticket was created, TTL validity cannot be trusted.
      const createdMs = Date.parse(current.createdAt);
      const expiresMs = Date.parse(current.expiresAt);
      if (Number.isFinite(createdMs) && now.getTime() < createdMs) {
        throw new StoreError(
          "APPROVAL_EXPIRED",
          `Approval ${safeCode} cannot be approved because system clock (${nowIso}) predates ticket creation (${redactIfSecret(current.createdAt)}); re-issue the original command after clock sync`,
        );
      }
      if (Number.isFinite(expiresMs)) {
        const createdSeqRow = this.#core.db.get<{ readonly seq: number }>(
          `SELECT seq FROM audit_events
           WHERE project_id = ? AND entity_type = 'approval' AND entity_id = ? AND event_type = 'approval.requested'
           ORDER BY seq DESC LIMIT 1`,
          [current.projectId, current.requestId],
        );
        if (createdSeqRow && Number.isSafeInteger(createdSeqRow.seq)) {
          const latestAfter = this.#core.db.get<{ readonly max_ts: string | null }>(
            `SELECT MAX(created_at) AS max_ts FROM audit_events
             WHERE project_id = ? AND seq > ?`,
            [current.projectId, createdSeqRow.seq],
          );
          const latestAfterMs = latestAfter?.max_ts ? Date.parse(latestAfter.max_ts) : Number.NaN;
          if (Number.isFinite(latestAfterMs) && latestAfterMs >= expiresMs) {
            throw new StoreError(
              "APPROVAL_EXPIRED",
              `Approval ${safeCode} cannot be approved after clock rollback: project audit log already advanced past ${safeExpiresAt}; re-issue the original command to create a fresh ticket`,
            );
          }
        }
      }

      // approve: pending -> approved (CAS), execute, approved -> consumed. All-or-nothing.
      const approvedStep = buildTransitionFields({
        from: current,
        nextState: "approved",
        actor: input.actor,
        resolvedVia,
        note,
        nowIso,
      });
      const approved = this.#core.db.run(
        `UPDATE approval_requests
         SET state = 'approved', revision = ?, content_hash = ?,
             resolved_by_actor_type = ?, resolved_by_actor_id = ?, resolved_via = ?,
             resolution_note = ?, resolved_at = ?, updated_at = ?
         WHERE request_id = ? AND project_id = ? AND state = 'pending'
           AND revision = ? AND action_hash = ? AND expires_at > ?`,
        [
          approvedStep.next.revision,
          approvedStep.contentHash,
          input.actor.actorType,
          input.actor.actorId,
          resolvedVia,
          note,
          nowIso,
          nowIso,
          current.requestId,
          input.projectId,
          input.expectedRevision,
          input.actionHash,
          nowIso,
        ],
      );
      if (approved.changes !== 1) {
        throw this.#casConflict(input, now);
      }
      this.#core.appendEvent({
        workspaceId: approvedStep.next.workspaceId,
        projectId: approvedStep.next.projectId,
        scopeId: approvedStep.next.scopeId,
        entityType: "approval",
        entityId: approvedStep.next.requestId,
        entityRevision: approvedStep.next.revision,
        eventType: "approval.approved",
        actor: input.actor,
        idempotencyKey: null,
        requestFingerprint: null,
        before: current,
        after: approvedStep.next,
        payload: { action: current.action, actionHash: current.actionHash, resolvedVia },
        now: nowIso,
      });

      // Business side effect runs under the same BEGIN IMMEDIATE; any throw (revision drift,
      // L1 slot ceiling, secret gate) rolls back the CAS above so no half-state survives.
      const execution = execute(current, input.actor);

      const consumedStep = buildTransitionFields({
        from: approvedStep.next,
        nextState: "consumed",
        actor: input.actor,
        resolvedVia,
        note,
        nowIso,
      });
      const consumed = this.#core.db.run(
        `UPDATE approval_requests
         SET state = 'consumed', revision = ?, content_hash = ?, updated_at = ?
         WHERE request_id = ? AND project_id = ? AND state = 'approved' AND revision = ?`,
        [consumedStep.next.revision, consumedStep.contentHash, nowIso, current.requestId, input.projectId, approvedStep.next.revision],
      );
      if (consumed.changes !== 1) {
        throw this.#casConflict(input, now);
      }
      const eventId = this.#core.appendEvent({
        workspaceId: consumedStep.next.workspaceId,
        projectId: consumedStep.next.projectId,
        scopeId: consumedStep.next.scopeId,
        entityType: "approval",
        entityId: consumedStep.next.requestId,
        entityRevision: consumedStep.next.revision,
        eventType: "approval.consumed",
        actor: input.actor,
        idempotencyKey: null,
        requestFingerprint: null,
        before: approvedStep.next,
        after: consumedStep.next,
        payload: {
          action: current.action,
          actionHash: current.actionHash,
          resolvedVia,
          execution,
        },
        now: nowIso,
      });
      return {
        record: consumedStep.next,
        eventId,
        replayed: false,
        decision: "approve",
        execution,
      };
    });
  }

  #allocateShortCode(projectId: string): string {
    for (let attempt = 0; attempt < MAX_SHORT_CODE_ATTEMPTS; attempt += 1) {
      let code = "";
      for (let i = 0; i < SHORT_CODE_LENGTH; i += 1) {
        code += SHORT_CODE_ALPHABET[randomInt(SHORT_CODE_ALPHABET.length)];
      }
      const clash = this.#core.db.get<{ request_id: string }>(
        "SELECT request_id FROM approval_requests WHERE project_id = ? AND short_code = ? AND state = 'pending'",
        [projectId, code],
      );
      if (!clash) {
        return code;
      }
    }
    throw new StoreError(
      "APPROVAL_SHORT_CODE_EXHAUSTED",
      "Unable to allocate a unique pending short code after repeated attempts",
    );
  }

  #requireApproval(projectId: string, idOrShortCode: string, now: Date): ApprovalRequestRecord {
    const found = this.getApprovalRequest(projectId, idOrShortCode, now);
    if (!found) {
      throw new EntityNotFoundError("approval", redactIfSecret(idOrShortCode));
    }
    return found;
  }

  #casConflict(input: ResolveApprovalRequestInput, now: Date): Error {
    const latest = this.getApprovalRequest(input.projectId, input.idOrShortCode, now);
    if (!latest) {
      return new EntityNotFoundError("approval", redactIfSecret(input.idOrShortCode));
    }
    return new RevisionConflictError(redactIfSecret(latest.requestId), input.expectedRevision, latest.revision);
  }
}

/**
 * Strict reader over the persisted payload JSON. Every field is type-checked before it
 * reaches a business method; a malformed ticket fails closed with INVALID_APPROVAL_PAYLOAD.
 */
class ApprovalPayloadReader {
  constructor(
    private readonly action: ApprovalAction,
    private readonly payload: Readonly<Record<string, unknown>>,
  ) {}

  reqString(key: string): string {
    const value = this.payload[key];
    if (typeof value !== "string" || value.trim().length === 0) {
      this.fail(key, "must be a non-empty string");
    }
    return value;
  }

  reqNumber(key: string): number {
    const value = this.optNumber(key);
    if (value === undefined) {
      this.fail(key, "must be a positive safe integer");
    }
    return value;
  }

  optString(key: string): string | undefined {
    const value = this.payload[key];
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "string" || value.trim().length === 0) {
      this.fail(key, "must be a non-empty string when present");
    }
    return value;
  }

  optNumber(key: string): number | undefined {
    const value = this.payload[key];
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
      this.fail(key, "must be a positive safe integer when present");
    }
    return value;
  }

  /** `null` is meaningful ("clear") and distinct from "absent" ("leave unchanged"). */
  optNumberOrNull(key: string): number | null | undefined {
    return this.payload[key] === null ? null : this.optNumber(key);
  }

  optStringOrNull(key: string): string | null | undefined {
    return this.payload[key] === null ? null : this.optString(key);
  }

  optBoolean(key: string): boolean | undefined {
    const value = this.payload[key];
    if (value === undefined) {
      return undefined;
    }
    if (typeof value !== "boolean") {
      this.fail(key, "must be a boolean when present");
    }
    return value;
  }

  optStringArray(key: string): string[] | undefined {
    const value = this.payload[key];
    if (value === undefined) {
      return undefined;
    }
    if (
      !Array.isArray(value) ||
      !value.every((item) => typeof item === "string" && item.length > 0)
    ) {
      this.fail(key, "must be an array of non-empty strings when present");
    }
    return [...(value as string[])];
  }

  private fail(key: string, expectation: string): never {
    throw new StoreError(
      "INVALID_APPROVAL_PAYLOAD",
      `Approval payload for ${this.action} is malformed: field "${key}" ${expectation}`,
    );
  }
}

export interface ApprovalExecutionDeps {
  readonly core: Pick<StoreCore, "requireScope">;
  readonly tasks: Pick<TaskRepository, "createTask" | "setTaskAcceptancePolicy">;
  readonly memories: Pick<
    MemoryRepository,
    | "createMemoryEntry"
    | "promoteMemoryEntry"
    | "quarantineMemoryEntry"
    | "reviseMemoryEntry"
    | "confirmMemoryEntry"
    | "retireMemoryEntry"
    | "getMemoryEntry"
  >;
}

const MEMORY_TIERS: ReadonlySet<string> = new Set<MemoryTier>(["L1_HOT", "L2_WARM", "L3_COLD"]);
const MEMORY_CATEGORIES: ReadonlySet<string> = new Set<MemoryCategory>([
  "overview",
  "convention",
  "friction",
  "module_map",
  "decision",
]);
const TASK_PRIORITIES: ReadonlySet<string> = new Set<TaskPriority>(["P0", "P1", "P2", "P3"]);

function invalidPayload(action: ApprovalAction, detail: string): StoreError {
  return new StoreError("INVALID_APPROVAL_PAYLOAD", `Approval payload for ${action} is malformed: ${detail}`);
}

/**
 * Dispatches an approved ticket to the existing store methods. Runs inside the resolver's
 * transaction; every parameter comes from the hash-bound payload, never from the approver's
 * own input, so what executes is exactly what the human reviewed.
 */
export function executeApprovalAction(
  deps: ApprovalExecutionDeps,
  record: ApprovalRequestRecord,
  actor: ActorContext,
): ApprovalExecutionResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(record.payloadJson);
  } catch {
    throw invalidPayload(record.action, "payload is not valid JSON");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw invalidPayload(record.action, "payload must be an object");
  }
  const p = new ApprovalPayloadReader(record.action, parsed as Record<string, unknown>);
  const projectId = record.projectId;
  validateApprovalPayloadForAction(record.action, record.scopeId, parsed as Record<string, unknown>, {
    getMemoryEntry: (entryId) => deps.memories.getMemoryEntry(projectId, entryId),
  });
  const taskScopeId = (): string => {
    if (record.scopeId === null) {
      throw invalidPayload(record.action, "task actions require a scope binding");
    }
    return record.scopeId;
  };

  switch (record.action) {
    case "task.add.acceptance_command": {
      const taskId = p.optString("taskId");
      const priority = p.optString("priority");
      if (priority !== undefined && !TASK_PRIORITIES.has(priority)) {
        throw invalidPayload(record.action, `priority "${priority}" is invalid`);
      }
      const acceptanceCommand = p.optString("acceptanceCommand");
      const maxVerifyAttempts = p.optNumber("maxVerifyAttempts");
      const defaultBaselineGitHeadSha = p.optString("defaultBaselineGitHeadSha");
      const approvedClosureDigest = p.optString("policyManifestClosureDigest");
      const allowedProtectedPaths = p.optStringArray("allowedProtectedPaths");
      const discoveredFromTaskId = p.optString("discoveredFromTaskId");
      const adrRef = p.optString("adrRef");
      const idempotencyKey = p.optString("idempotencyKey");
      let effectiveClosureDigest: string | undefined;
      if (adrRef !== undefined || acceptanceCommand !== undefined) {
        const boundScope = deps.core.requireScope(projectId, taskScopeId());
        if (adrRef !== undefined) {
          validateAdrRefUnderWorktree(boundScope.worktreePath, adrRef);
        }
        if (acceptanceCommand !== undefined) {
          if (approvedClosureDigest === undefined) {
            throw new VerificationGateError(
              "VERIFY_CLOSURE_POLICY_DRIFT",
              "Approval rejected: pending policy ticket lacks a frozen manifest closure digest. Re-submit the request to approve the current closure policy.",
            );
          }
          const liveClosureDigest = readLiveClosureDigestForApproval(boundScope.worktreePath);
          if (liveClosureDigest !== approvedClosureDigest) {
            throw new VerificationGateError(
              "VERIFY_CLOSURE_POLICY_DRIFT",
              "Approval rejected: .agentcarry/project.toml verify_input_paths or verify_runtime_probes changed after the approval request was created. Re-submit the request to approve the updated closure policy.",
            );
          }
          effectiveClosureDigest = approvedClosureDigest;
        }
      }
      const result = deps.tasks.createTask({
        projectId,
        scopeId: taskScopeId(),
        ...(taskId !== undefined ? { taskId } : {}),
        title: p.reqString("title"),
        ...(priority !== undefined ? { priority: priority as TaskPriority } : {}),
        ...(acceptanceCommand !== undefined ? { acceptanceCommand } : {}),
        ...(maxVerifyAttempts !== undefined ? { maxVerifyAttempts } : {}),
        ...(defaultBaselineGitHeadSha !== undefined ? { defaultBaselineGitHeadSha } : {}),
        ...(effectiveClosureDigest !== undefined
          ? { policyManifestClosureDigest: effectiveClosureDigest }
          : {}),
        ...(allowedProtectedPaths !== undefined ? { allowedProtectedPaths } : {}),
        ...(discoveredFromTaskId !== undefined ? { discoveredFromTaskId } : {}),
        ...(adrRef !== undefined ? { adrRef } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        actor,
      });
      return { kind: "task", entityId: result.record.taskId, revision: result.record.revision };
    }
    case "task.set_policy.acceptance_command": {
      const taskId = p.reqString("taskId");
      const approvalRevision = p.optNumber("approvalRevision");
      const explicitExpectedRevisionValue = p.optNumber("expectedRevision");
      const expectedRevision = explicitExpectedRevisionValue ?? approvalRevision;
      if (expectedRevision === undefined) {
        throw invalidPayload(record.action, "field \"approvalRevision\" must be a positive safe integer");
      }
      const maxVerifyAttempts = p.optNumberOrNull("maxVerifyAttempts");
      const baselineGitHeadSha = p.optStringOrNull("baselineGitHeadSha");
      const defaultBaselineGitHeadSha = p.optString("defaultBaselineGitHeadSha");
      const approvedClosureDigest = p.optString("policyManifestClosureDigest");
      const allowedProtectedPaths = p.optStringArray("allowedProtectedPaths");
      const idempotencyKey = p.optString("idempotencyKey");
      const boundScope = deps.core.requireScope(projectId, taskScopeId());
      if (approvedClosureDigest === undefined) {
        throw new VerificationGateError(
          "VERIFY_CLOSURE_POLICY_DRIFT",
          `Approval rejected: pending policy ticket for task ${taskId} lacks a frozen manifest closure digest. Re-submit the request to approve the current closure policy.`,
        );
      }
      const liveClosureDigest = readLiveClosureDigestForApproval(boundScope.worktreePath);
      if (liveClosureDigest !== approvedClosureDigest) {
        throw new VerificationGateError(
          "VERIFY_CLOSURE_POLICY_DRIFT",
          `Approval rejected: .agentcarry/project.toml verify_input_paths or verify_runtime_probes changed after the approval request for task ${taskId} was created. Re-submit the request to approve the updated closure policy.`,
        );
      }
      const effectiveClosureDigest = approvedClosureDigest;
      const result = deps.tasks.setTaskAcceptancePolicy({
        projectId,
        scopeId: taskScopeId(),
        taskId,
        expectedRevision,
        explicitExpectedRevision: explicitExpectedRevisionValue !== undefined,
        ...(approvalRevision !== undefined ? { approvalRevision } : {}),
        acceptanceCommand: p.reqString("acceptanceCommand"),
        ...(maxVerifyAttempts !== undefined ? { maxVerifyAttempts } : {}),
        ...(baselineGitHeadSha !== undefined ? { baselineGitHeadSha } : {}),
        ...(defaultBaselineGitHeadSha !== undefined ? { defaultBaselineGitHeadSha } : {}),
        policyManifestClosureDigest: effectiveClosureDigest,
        ...(allowedProtectedPaths !== undefined ? { allowedProtectedPaths } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        actor,
      });
      return { kind: "task_policy", entityId: result.record.taskId, revision: result.record.revision };
    }
    default:
      break;
  }

  // Memory actions always resolve the authoritative scope/worktree from the verified ticket
  // binding; a duplicated/forged payload worktreePath is ignored.
  if (record.scopeId === null) {
    throw invalidPayload(record.action, "memory actions require a scope binding");
  }
  const authoritativeScope = deps.core.requireScope(projectId, record.scopeId);
  const scopeId = record.scopeId;
  const worktreePath = authoritativeScope.worktreePath;
  const idempotencyKey = p.optString("idempotencyKey");
  p.optBoolean("reexportIndex");

  switch (record.action) {
    case "memory.add.l1_active": {
      const tier = p.reqString("tier");
      const category = p.reqString("category");
      if (!MEMORY_TIERS.has(tier) || !MEMORY_CATEGORIES.has(category)) {
        throw invalidPayload(record.action, "tier/category is invalid");
      }
      const customEntryId = p.optString("entryId");
      const extraAnchors = p.optStringArray("extraAnchors");
      const pathGlobs = p.optStringArray("pathGlobs");
      const proposeOnly = p.optBoolean("proposeOnly");
      const replaceEntryIds = p.optStringArray("replaceEntryIds");
      const reservedPrimeBaseTokens = p.optNumber("reservedPrimeBaseTokens");
      const result = deps.memories.createMemoryEntry({
        projectId,
        scopeId,
        worktreePath,
        ...(customEntryId !== undefined ? { entryId: customEntryId } : {}),
        tier: tier as MemoryTier,
        category: category as MemoryCategory,
        title: p.reqString("title"),
        body: p.reqString("body"),
        originWhy: p.reqString("originWhy"),
        ...(extraAnchors !== undefined ? { extraAnchors } : {}),
        ...(pathGlobs !== undefined ? { pathGlobs } : {}),
        triggerCond: p.reqString("triggerCond"),
        ...(proposeOnly !== undefined ? { proposeOnly } : {}),
        ...(replaceEntryIds !== undefined ? { replaceEntryIds } : {}),
        ...(reservedPrimeBaseTokens !== undefined ? { reservedPrimeBaseTokens } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        actor,
      });
      if (result.quarantined) {
        throw new SecurityGateError(
          "MEMORY_TRAP_QUARANTINED",
          `Approved memory write "${result.record.entryId}" triggered MemoryTrap quarantine and was not activated`,
        );
      }
      return { kind: "memory", entityId: result.record.entryId, revision: result.record.revision };
    }
    case "memory.promote.l1_active":
    case "memory.promote.l2_scoped_active": {
      const entryId = p.reqString("entryId");
      const originWhy = p.optString("originWhy");
      const extraAnchors = p.optStringArray("extraAnchors");
      const triggerCond = p.optString("triggerCond");
      const replaceEntryIds = p.optStringArray("replaceEntryIds");
      const allowFromQuarantine = p.optBoolean("allowFromQuarantine");
      const reservedPrimeBaseTokens = p.optNumber("reservedPrimeBaseTokens");
      const result = deps.memories.promoteMemoryEntry({
        projectId,
        scopeId,
        worktreePath,
        entryId,
        expectedRevision: p.reqNumber("expectedRevision"),
        expectedContentHash: p.reqString("expectedContentHash"),
        ...(originWhy !== undefined ? { originWhy } : {}),
        ...(extraAnchors !== undefined ? { extraAnchors } : {}),
        ...(triggerCond !== undefined ? { triggerCond } : {}),
        ...(replaceEntryIds !== undefined ? { replaceEntryIds } : {}),
        ...(allowFromQuarantine !== undefined ? { allowFromQuarantine } : {}),
        ...(reservedPrimeBaseTokens !== undefined ? { reservedPrimeBaseTokens } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        actor,
      });
      return { kind: "memory", entityId: result.record.entryId, revision: result.record.revision };
    }
    case "memory.quarantine.l1_active": {
      const entryId = p.reqString("entryId");
      const result = deps.memories.quarantineMemoryEntry({
        projectId,
        scopeId,
        entryId,
        expectedRevision: p.reqNumber("expectedRevision"),
        expectedContentHash: p.reqString("expectedContentHash"),
        reason: p.reqString("reason"),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        actor,
      });
      return { kind: "memory", entityId: result.record.entryId, revision: result.record.revision };
    }
    case "memory.revise.l1_active":
    case "memory.revise.l2_scoped_active": {
      const entryId = p.reqString("entryId");
      const title = p.optString("title");
      const body = p.optString("body");
      const originWhy = p.optString("originWhy");
      const extraAnchors = p.optStringArray("extraAnchors");
      const triggerCond = p.optString("triggerCond");
      const category = p.optString("category");
      if (category !== undefined && !MEMORY_CATEGORIES.has(category)) {
        throw invalidPayload(record.action, `category "${category}" is invalid`);
      }
      const pathGlobs = p.optStringArray("pathGlobs");
      const reservedPrimeBaseTokens = p.optNumber("reservedPrimeBaseTokens");
      const result = deps.memories.reviseMemoryEntry({
        projectId,
        scopeId,
        worktreePath,
        entryId,
        expectedRevision: p.reqNumber("expectedRevision"),
        expectedContentHash: p.reqString("expectedContentHash"),
        ...(title !== undefined ? { title } : {}),
        ...(body !== undefined ? { body } : {}),
        ...(originWhy !== undefined ? { originWhy } : {}),
        ...(extraAnchors !== undefined ? { extraAnchors } : {}),
        ...(triggerCond !== undefined ? { triggerCond } : {}),
        ...(category !== undefined ? { category: category as MemoryCategory } : {}),
        ...(pathGlobs !== undefined ? { pathGlobs } : {}),
        activateReplacement: true,
        ...(reservedPrimeBaseTokens !== undefined ? { reservedPrimeBaseTokens } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        actor,
      });
      return { kind: "memory", entityId: result.record.entryId, revision: result.record.revision };
    }
    case "memory.confirm.review": {
      const entryId = p.reqString("entryId");
      const note = p.optString("note");
      const result = deps.memories.confirmMemoryEntry({
        projectId,
        scopeId,
        worktreePath,
        entryId,
        expectedRevision: p.reqNumber("expectedRevision"),
        expectedContentHash: p.reqString("expectedContentHash"),
        ...(note !== undefined ? { note } : {}),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        actor,
      });
      return { kind: "memory", entityId: result.record.entryId, revision: result.record.revision };
    }
    case "memory.retire.active": {
      const entryId = p.reqString("entryId");
      const result = deps.memories.retireMemoryEntry({
        projectId,
        scopeId,
        worktreePath,
        entryId,
        expectedRevision: p.reqNumber("expectedRevision"),
        expectedContentHash: p.reqString("expectedContentHash"),
        reason: p.reqString("reason"),
        ...(idempotencyKey !== undefined ? { idempotencyKey } : {}),
        actor,
      });
      return { kind: "memory", entityId: result.record.entryId, revision: result.record.revision };
    }
    default:
      throw new StoreError(
        "INVALID_APPROVAL_ACTION",
        `Approval action "${record.action}" has no executor`,
      );
  }
}
