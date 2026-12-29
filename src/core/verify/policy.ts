import { lstatSync } from "node:fs";
import { isAbsolute } from "node:path";

import { assertNoSymlinkSegments } from "../scope/path-safety.js";

export const MAX_ACCEPTANCE_COMMAND_LENGTH = 512;
export const MAX_VERIFY_SEED_LENGTH = 128;
export const MAX_VERIFY_ATTEMPTS_LIMIT = 1000;
export const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;
export const MAX_ALLOWED_PROTECTED_PATHS = 128;
export const MAX_ALLOWED_PROTECTED_PATH_LENGTH = 256;

const SAFE_ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

const ISO_TIMESTAMP_WITH_TZ_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-](\d{2}):(\d{2}))$/;

/**
 * Speed-bump blacklist rejecting obvious lifecycle commands masquerading as functional
 * verification commands (including quoted, parenthesized, path-prefixed, or npm/node
 * wrapper forms). Real authority rests on explicit interactive human policy approval
 * plus content-tree evidence binding (DEC-04).
 */
const LIFECYCLE_CLI_PATTERNS: readonly RegExp[] = [
  /(?:^|[\s;&|("'`/])['"`]?(?:ac|agentcarry|shiftgate(?:\.mjs)?|ahp(?:\.mjs)?|\S*handoff\.py)['"`]?\s+(?:--\s+)?['"`]?(?:init|prime|export-index|handoff|task|claim|add|suspend|resume|verify|done|stats|setup|coldread|provenance|doctor|memory|adapter|hook|mcp|ui|distill|import|hibernate|wake|start|pause|complete|block|monitor|stop|help|-h|--help|-v|--version)['"`]?(?:\b|['"`]|$)/i,
  /(?:^|[\s;&|(])['"`]?(?:ac|agentcarry)['"`]?(?:\s*(?:$|[;&|)]))/,
  /\b(?:npm|pnpm|yarn|bun)\s+run\s+ac\b/i,
  /\bdist\/cli\/index\.js\b/i,
];

const UNSAFE_COMMAND_CONTROL_OR_BIDI_RE =
  /[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]/;

/**
 * Speed-bump blacklist rejecting trivial no-op segments (evaluated per shell segment
 * split on `;`, `&&`, `||`, `|`) so `true;true`, `false || true`, `/bin/true`, `sleep 0`,
 * `ls`, or `node -e "process.exit(0)"` are rejected.
 */
const TRIVIAL_NOOP_SEGMENT_RE =
  /^\s*(?:(?:\S*\/)?(?:true|false|:|ls|pwd|date|whoami|uname)|exit\s+0|sleep\s+0(?:\.0+)?|echo(?:\s+.*)?|printf(?:\s+.*)?|node\s+(?:-\w+\s+)*-e\s+['"]\s*(?:process\.exit\(\s*0\s*\);?|\s*)['"])\s*$/i;

export type VerificationGateErrorCode =
  | "INVALID_ENTITY_ID"
  | "INVALID_ACCEPTANCE_COMMAND"
  | "MISSING_ACCEPTANCE_COMMAND"
  | "HUMAN_APPROVAL_REQUIRES_TTY"
  | "VERIFICATION_REQUIRED"
  | "VERIFICATION_FAILED"
  | "VERIFICATION_ATTEMPTS_EXCEEDED"
  | "VERIFICATION_MUTATED_CONTENT"
  | "VERIFICATION_SNAPSHOT_REJECTED"
  | "VERIFY_CLOSURE_POLICY_DRIFT"
  | "ISOLATED_WORKTREE_REQUIRES_CLEAN_TREE"
  | "GIT_INDEX_FLAGGED_PATHS"
  | "PROTECTED_PATH_DIRTY"
  | "PROTECTED_PATH_COMMITTED"
  | "INVALID_ALLOWED_PROTECTED_PATH"
  | "VERIFICATION_EVIDENCE_STALE"
  | "INVALID_VERIFICATION_TIMESTAMP"
  | "INVALID_VERIFICATION_EVIDENCE"
  | "INVALID_VERIFY_SEED"
  | "INVALID_MAX_VERIFY_ATTEMPTS"
  | "INVALID_ADR_REF";

export const VERIFICATION_GATE_ERROR_CODES: ReadonlySet<VerificationGateErrorCode> = new Set([
  "INVALID_ENTITY_ID",
  "INVALID_ACCEPTANCE_COMMAND",
  "MISSING_ACCEPTANCE_COMMAND",
  "HUMAN_APPROVAL_REQUIRES_TTY",
  "VERIFICATION_REQUIRED",
  "VERIFICATION_FAILED",
  "VERIFICATION_ATTEMPTS_EXCEEDED",
  "VERIFICATION_MUTATED_CONTENT",
  "VERIFICATION_SNAPSHOT_REJECTED",
  "VERIFY_CLOSURE_POLICY_DRIFT",
  "ISOLATED_WORKTREE_REQUIRES_CLEAN_TREE",
  "GIT_INDEX_FLAGGED_PATHS",
  "PROTECTED_PATH_DIRTY",
  "PROTECTED_PATH_COMMITTED",
  "INVALID_ALLOWED_PROTECTED_PATH",
  "VERIFICATION_EVIDENCE_STALE",
  "INVALID_VERIFICATION_TIMESTAMP",
  "INVALID_VERIFICATION_EVIDENCE",
  "INVALID_VERIFY_SEED",
  "INVALID_MAX_VERIFY_ATTEMPTS",
  "INVALID_ADR_REF",
]);

function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

const VALID_VERIFICATION_SIGNALS: ReadonlySet<string> = new Set([
  "SIGABRT",
  "SIGALRM",
  "SIGBREAK",
  "SIGBUS",
  "SIGCHLD",
  "SIGCONT",
  "SIGFPE",
  "SIGHUP",
  "SIGILL",
  "SIGINFO",
  "SIGINT",
  "SIGIO",
  "SIGIOT",
  "SIGKILL",
  "SIGLOST",
  "SIGPIPE",
  "SIGPOLL",
  "SIGPROF",
  "SIGPWR",
  "SIGQUIT",
  "SIGSEGV",
  "SIGSTKFLT",
  "SIGSTOP",
  "SIGSYS",
  "SIGTERM",
  "SIGTRAP",
  "SIGTSTP",
  "SIGTTIN",
  "SIGTTOU",
  "SIGUNUSED",
  "SIGURG",
  "SIGUSR1",
  "SIGUSR2",
  "SIGVTALRM",
  "SIGWINCH",
  "SIGXCPU",
  "SIGXFSZ",
]);

export type AuditFailureReason = "AUDIT_WRITE_FAILED" | "STATUS_MISMATCH" | "REVISION_CONFLICT";

const VALID_AUDIT_FAILURE_REASONS: ReadonlySet<string> = new Set([
  "AUDIT_WRITE_FAILED",
  "STATUS_MISMATCH",
  "REVISION_CONFLICT",
]);

/**
 * Extracts only the controlled audit visibility fields from a VerificationGateError
 * without exposing raw untrusted details to CLI or MCP surfaces.
 */
export function extractControlledAuditDetails(
  error: unknown,
): { readonly auditRecorded: boolean; readonly auditFailureReason?: AuditFailureReason } | undefined {
  if (!(error instanceof VerificationGateError) || !error.details) {
    return undefined;
  }
  if (typeof error.details.auditRecorded !== "boolean") {
    return undefined;
  }
  const rawReason = error.details.auditFailureReason;
  const auditFailureReason =
    typeof rawReason === "string" && VALID_AUDIT_FAILURE_REASONS.has(rawReason)
      ? (rawReason as AuditFailureReason)
      : undefined;
  return {
    auditRecorded: error.details.auditRecorded,
    ...(auditFailureReason !== undefined ? { auditFailureReason } : {}),
  };
}

/**
 * Runtime structural validator for stored `verification_evidence_json`.
 * Rejects JSON primitives/null, stringified booleans (`passed: "false"`),
 * non-integer exit codes, unrecognized signals, missing arrays, or malformed optional fields.
 */
export function parseVerificationEvidenceStrict(rawJson: string): VerificationEvidence | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return null;
  }
  const obj = parsed as Record<string, unknown>;
  if (
    obj.schemaVersion !== 1 ||
    typeof obj.taskId !== "string" ||
    typeof obj.projectId !== "string" ||
    typeof obj.scopeId !== "string" ||
    typeof obj.acceptanceCommand !== "string" ||
    typeof obj.commandVersionDigest !== "string" ||
    typeof obj.gitHeadSha !== "string" ||
    typeof obj.gitRef !== "string" ||
    typeof obj.contentTreeDigest !== "string" ||
    !isStringArray(obj.allowDirtyProtectedPaths) ||
    !isStringArray(obj.unexpectedDirtyProtectedPaths) ||
    typeof obj.mutatedDuringVerify !== "boolean" ||
    typeof obj.passed !== "boolean" ||
    typeof obj.exitCode !== "number" ||
    !Number.isSafeInteger(obj.exitCode) ||
    (obj.signal !== null &&
      (typeof obj.signal !== "string" || !VALID_VERIFICATION_SIGNALS.has(obj.signal))) ||
    typeof obj.durationMs !== "number" ||
    !Number.isFinite(obj.durationMs) ||
    obj.durationMs < 0 ||
    typeof obj.stdoutSha256 !== "string" ||
    typeof obj.stderrSha256 !== "string" ||
    typeof obj.outputSnippet !== "string" ||
    typeof obj.verifiedAt !== "string"
  ) {
    return null;
  }
  if (
    obj.attempts !== undefined &&
    (typeof obj.attempts !== "number" || !Number.isSafeInteger(obj.attempts) || obj.attempts < 1)
  ) {
    return null;
  }
  if (obj.seed !== undefined && obj.seed !== null && typeof obj.seed !== "string") {
    return null;
  }
  if (obj.isolatedWorktree !== undefined && typeof obj.isolatedWorktree !== "boolean") {
    return null;
  }
  if (
    obj.baselineGitHeadSha !== undefined &&
    obj.baselineGitHeadSha !== null &&
    typeof obj.baselineGitHeadSha !== "string"
  ) {
    return null;
  }
  if (
    obj.unexpectedCommittedProtectedPaths !== undefined &&
    !isStringArray(obj.unexpectedCommittedProtectedPaths)
  ) {
    return null;
  }
  // Contradictory passing evidence (e.g. passed=true with non-zero exitCode, non-null signal,
  // content mutation, or unexpected dirty/committed protected paths) cannot be produced by the real verifier.
  if (
    obj.passed === true &&
    (obj.exitCode !== 0 ||
      obj.signal !== null ||
      obj.mutatedDuringVerify === true ||
      (obj.unexpectedDirtyProtectedPaths as readonly string[]).length > 0 ||
      (Array.isArray(obj.unexpectedCommittedProtectedPaths) &&
        obj.unexpectedCommittedProtectedPaths.length > 0))
  ) {
    return null;
  }
  return obj as unknown as VerificationEvidence;
}

export class VerificationGateError extends Error {
  readonly code: VerificationGateErrorCode;
  readonly details?: Record<string, unknown>;

  constructor(
    code: VerificationGateErrorCode,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "VerificationGateError";
    this.code = code;
    if (details !== undefined) {
      this.details = details;
    }
  }
}

export interface VerificationEvidence {
  readonly schemaVersion: 1;
  readonly taskId: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly acceptanceCommand: string;
  readonly commandVersionDigest: string;
  readonly gitHeadSha: string;
  readonly gitRef: string;
  readonly contentTreeDigest: string;
  readonly allowDirtyProtectedPaths: readonly string[];
  readonly unexpectedDirtyProtectedPaths: readonly string[];
  readonly mutatedDuringVerify: boolean;
  readonly passed: boolean;
  readonly exitCode: number;
  readonly signal: string | null;
  readonly durationMs: number;
  readonly stdoutSha256: string;
  readonly stderrSha256: string;
  readonly outputSnippet: string;
  readonly verifiedAt: string;
  /** 1-based attempt counter bound to (contentTreeDigest, commandVersionDigest) via append-only audit_events. */
  readonly attempts?: number;
  /** Optional reproducible test seed injected as AGENTCARRY_VERIFY_SEED. */
  readonly seed?: string | null;
  /** True when acceptance verification executed inside a detached temporary Git worktree ([VERIFY-02]). */
  readonly isolatedWorktree?: boolean;
  /** Task-anchored baseline Git HEAD SHA used to audit committed protected-path changes since task policy setup. */
  readonly baselineGitHeadSha?: string | null;
  /** Protected test/config paths modified in commits between baselineGitHeadSha and HEAD without human authorization. */
  readonly unexpectedCommittedProtectedPaths?: readonly string[];
}

export function validateVerifySeed(rawSeed: string): string {
  if (typeof rawSeed !== "string") {
    throw new VerificationGateError("INVALID_VERIFY_SEED", "Verify seed must be a string");
  }
  const seed = rawSeed.trim();
  if (seed.length === 0) {
    throw new VerificationGateError("INVALID_VERIFY_SEED", "Verify seed must not be empty");
  }
  if (seed.length > MAX_VERIFY_SEED_LENGTH) {
    throw new VerificationGateError(
      "INVALID_VERIFY_SEED",
      `Verify seed exceeds ${MAX_VERIFY_SEED_LENGTH} characters`,
    );
  }
  if (/[\r\n\0]/.test(seed)) {
    throw new VerificationGateError(
      "INVALID_VERIFY_SEED",
      "Verify seed must be a single line without NUL or newline characters",
    );
  }
  return seed;
}

export function validateMaxVerifyAttempts(rawMaxAttempts: number): number {
  if (
    typeof rawMaxAttempts !== "number" ||
    !Number.isSafeInteger(rawMaxAttempts) ||
    rawMaxAttempts < 1 ||
    rawMaxAttempts > MAX_VERIFY_ATTEMPTS_LIMIT
  ) {
    throw new VerificationGateError(
      "INVALID_MAX_VERIFY_ATTEMPTS",
      `maxVerifyAttempts must be an integer between 1 and ${MAX_VERIFY_ATTEMPTS_LIMIT}`,
    );
  }
  return rawMaxAttempts;
}

/**
 * Validates entity IDs (`taskId`, `handoffId`) so multiline/control characters cannot
 * inject forged Markdown sections into `ac prime` or `PROJECT_INDEX.md`.
 */
export function validateEntityId(rawId: string, label: string): string {
  if (typeof rawId !== "string" || !SAFE_ENTITY_ID_RE.test(rawId)) {
    throw new VerificationGateError(
      "INVALID_ENTITY_ID",
      `Invalid ${label}: must match ${SAFE_ENTITY_ID_RE.source}`,
    );
  }
  return rawId;
}

function unwrapOuterParens(segment: string): string {
  let current = segment.trim();
  while (current.startsWith("(") && current.endsWith(")")) {
    current = current.slice(1, -1).trim();
  }
  return current;
}

/**
 * Validates that an acceptance command is non-empty, single-line, bounded, and does not
 * trip lifecycle or trivial no-op speed-bump rules (SG-03).
 */
export function validateAcceptanceCommand(rawCommand: string): string {
  if (typeof rawCommand !== "string") {
    throw new VerificationGateError(
      "INVALID_ACCEPTANCE_COMMAND",
      "Acceptance command must be a string",
    );
  }
  const command = rawCommand.trim();
  if (command.length === 0) {
    throw new VerificationGateError(
      "INVALID_ACCEPTANCE_COMMAND",
      "Acceptance command must not be empty",
    );
  }
  if (command.length > MAX_ACCEPTANCE_COMMAND_LENGTH) {
    throw new VerificationGateError(
      "INVALID_ACCEPTANCE_COMMAND",
      `Acceptance command exceeds ${MAX_ACCEPTANCE_COMMAND_LENGTH} characters`,
    );
  }
  if (UNSAFE_COMMAND_CONTROL_OR_BIDI_RE.test(command)) {
    throw new VerificationGateError(
      "INVALID_ACCEPTANCE_COMMAND",
      "Acceptance command must be a single line without control, newline, NUL, or bidirectional override characters",
    );
  }

  for (const pattern of LIFECYCLE_CLI_PATTERNS) {
    if (pattern.test(command)) {
      throw new VerificationGateError(
        "INVALID_ACCEPTANCE_COMMAND",
        "Lifecycle command cannot be used as an acceptance verification command (SG-03)",
      );
    }
  }

  const segments = command
    .split(/(?:&&|\|\||;|\|)/)
    .map(unwrapOuterParens)
    .filter((s) => s.length > 0);
  if (
    segments.length === 0 ||
    segments.every((seg) => TRIVIAL_NOOP_SEGMENT_RE.test(seg)) ||
    // Reject `false || true` fallback-to-true bypasses where the final branch is a no-op.
    (/\|\|/.test(command) && TRIVIAL_NOOP_SEGMENT_RE.test(segments[segments.length - 1]!))
  ) {
    throw new VerificationGateError(
      "INVALID_ACCEPTANCE_COMMAND",
      "Trivial no-op command cannot be used as an acceptance verification command (SG-03)",
    );
  }

  return command;
}

/**
 * Strictly validates ISO-8601 timestamp with real calendar components and valid timezone
 * offset (`±14:00`), rejects future skew (>5 min), and optionally enforces
 * `verifiedAt >= notBeforeIso` (SG-03).
 */
export function validateVerificationTimestamp(args: {
  readonly verifiedAt: string;
  readonly nowMs?: number;
  readonly notBeforeIso?: string;
}): number {
  const match = args.verifiedAt.match(ISO_TIMESTAMP_WITH_TZ_RE);
  if (!match) {
    throw new VerificationGateError(
      "INVALID_VERIFICATION_TIMESTAMP",
      `verifiedAt must be an ISO-8601 timestamp with timezone, got "${args.verifiedAt}"`,
    );
  }

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const tz = match[7]!;

  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) {
    throw new VerificationGateError(
      "INVALID_VERIFICATION_TIMESTAMP",
      `verifiedAt has out-of-range date/time components: "${args.verifiedAt}"`,
    );
  }

  // Reject impossible calendar dates like 2026-02-30 that JS Date.parse silently normalizes.
  const calendarCheck = new Date(Date.UTC(year, month - 1, day));
  if (
    calendarCheck.getUTCFullYear() !== year ||
    calendarCheck.getUTCMonth() !== month - 1 ||
    calendarCheck.getUTCDate() !== day
  ) {
    throw new VerificationGateError(
      "INVALID_VERIFICATION_TIMESTAMP",
      `verifiedAt is not a valid calendar date: "${args.verifiedAt}"`,
    );
  }

  if (tz !== "Z") {
    const tzHours = Number(match[8]);
    const tzMinutes = Number(match[9]);
    if (tzHours > 14 || tzMinutes > 59 || (tzHours === 14 && tzMinutes > 0)) {
      throw new VerificationGateError(
        "INVALID_VERIFICATION_TIMESTAMP",
        `verifiedAt has invalid timezone offset: "${args.verifiedAt}"`,
      );
    }
  }

  const parsedMs = Date.parse(args.verifiedAt);
  if (Number.isNaN(parsedMs)) {
    throw new VerificationGateError(
      "INVALID_VERIFICATION_TIMESTAMP",
      `verifiedAt is not a parseable timestamp: "${args.verifiedAt}"`,
    );
  }
  const nowMs = args.nowMs ?? Date.now();
  if (parsedMs > nowMs + MAX_FUTURE_CLOCK_SKEW_MS) {
    throw new VerificationGateError(
      "INVALID_VERIFICATION_TIMESTAMP",
      `verifiedAt "${args.verifiedAt}" is in the future`,
    );
  }
  if (args.notBeforeIso) {
    const notBeforeMs = Date.parse(args.notBeforeIso);
    // Allow 1s sub-second/clock quantization slack against task creation/claim timestamp.
    if (!Number.isNaN(notBeforeMs) && parsedMs + 1000 < notBeforeMs) {
      throw new VerificationGateError(
        "INVALID_VERIFICATION_TIMESTAMP",
        `verifiedAt "${args.verifiedAt}" predates baseline "${args.notBeforeIso}"`,
      );
    }
  }
  return parsedMs;
}

export function normalizePosixRelPath(rawPath: string): string {
  return rawPath
    .replaceAll("\\", "/")
    .replace(/^\.\//, "")
    .replace(/\/+$/, "");
}

/**
 * Strictly validates a Git-reported relative path for snapshot integrity without
 * lossy rewriting (rejecting backslashes, NUL bytes, traversal segments, and
 * non-canonical forms so tampered files can never collapse into ENOENT/"DELETED").
 */
export function assertCanonicalSnapshotRelPath(
  rawPath: string,
  options: { readonly allowTrailingSlash?: boolean } = {},
): string {
  let candidate = rawPath;
  if (options.allowTrailingSlash && candidate.endsWith("/") && !candidate.endsWith("//")) {
    candidate = candidate.slice(0, -1);
  }
  if (
    candidate.length === 0 ||
    candidate.includes("\0") ||
    candidate.includes("\\") ||
    candidate.startsWith("/") ||
    candidate.endsWith("/") ||
    /^[A-Za-z]:/.test(candidate)
  ) {
    throw new VerificationGateError(
      "VERIFICATION_SNAPSHOT_REJECTED",
      "Refusing worktree snapshot: non-canonical or unsafe relative path reported by Git.",
      { snapshotFailureReason: "UNSAFE_SNAPSHOT_PATH" },
    );
  }
  for (const segment of candidate.split("/")) {
    if (segment.length === 0 || segment === "." || segment === "..") {
      throw new VerificationGateError(
        "VERIFICATION_SNAPSHOT_REJECTED",
        "Refusing worktree snapshot: non-canonical or traversal path segment reported by Git.",
        { snapshotFailureReason: "UNSAFE_SNAPSHOT_PATH" },
      );
    }
  }
  return candidate;
}

const PROTECTED_EXACT_REL_PATHS = new Set([".agentcarry/project.toml"]);

/** Cross-ecosystem lockfile basenames eligible for larger streaming single-file snapshot hashing. */
export const LOCKFILE_BASENAMES: ReadonlySet<string> = new Set([
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "cargo.lock",
  "uv.lock",
  "poetry.lock",
  "go.sum",
  "pipfile.lock",
  "gemfile.lock",
  "composer.lock",
  "flake.lock",
]);

/** Basenames protected at repository root AND inside nested workspace packages. */
const PROTECTED_BASENAMES = new Set([
  ...LOCKFILE_BASENAMES,
  "package.json",
  "pnpm-workspace.yaml",
  "pyproject.toml",
  "pytest.ini",
  "cargo.toml",
  "go.mod",
  "go.work",
  "gemfile",
  "makefile",
  "justfile",
]);

const PROTECTED_PATH_RES: readonly RegExp[] = [
  /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/i,
  /(?:^|\/)(?:\.eslintrc(?:\.[^/]+)?|eslint\.config\.[^/]+)$/i,
  /(?:^|\/)(?:vitest|jest|playwright|cypress|babel)\.(?:config|setup|workspace)\.[^/]+$/i,
  /(?:^|\/)vite\.config\.[^/]+$/i,
  /(?:^|\/)(?:turbo|nx)\.json$/i,
  /(?:^|\/)(?:\.babelrc(?:\.[^/]+)?|\.mocharc(?:\.[^/]+)?|setupTests\.[^/]+|requirements[^/]*\.txt)$/i,
  /^\.github\/workflows\/.+$/i,
  /(?:^|\/)(?:test|tests|__tests__|__snapshots__|spec|specs)\/.+$/i,
  /(?:^|\/)[^/]+_test\.go$/i,
  /(?:^|\/)conftest\.py$/i,
  /\.(?:test|spec)\.[^/]+$/i,
  /\.snap$/i,
];

/**
 * Classifies test suites, governance manifests, and build/test configs (both root and
 * nested workspace packages) whose unexpected dirty edits block verification and completion
 * unless explicitly allowlisted by approved human policy.
 */
export function isProtectedTestOrConfigPath(relativePath: string): boolean {
  const normalized = normalizePosixRelPath(relativePath);
  if (PROTECTED_EXACT_REL_PATHS.has(normalized)) {
    return true;
  }
  const baseName = normalized.slice(normalized.lastIndexOf("/") + 1).toLowerCase();
  if (PROTECTED_BASENAMES.has(baseName)) {
    return true;
  }
  return PROTECTED_PATH_RES.some((re) => re.test(normalized));
}

export function findUnexpectedDirtyProtectedPaths(
  dirtyPaths: readonly string[],
  allowDirtyProtectedPaths: readonly string[] = [],
): string[] {
  const allowedSet = new Set(
    allowDirtyProtectedPaths.map((p) => normalizePosixRelPath(p)).filter((p) => p.length > 0),
  );
  const unexpected: string[] = [];
  for (const raw of dirtyPaths) {
    const norm = normalizePosixRelPath(raw);
    if (!isProtectedTestOrConfigPath(norm)) {
      continue;
    }
    if (!allowedSet.has(norm)) {
      unexpected.push(norm);
    }
  }
  return [...new Set(unexpected)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

const VALID_GIT_SHA_RE = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;

export function validateBaselineGitHeadSha(rawSha: string): string {
  if (typeof rawSha !== "string") {
    throw new VerificationGateError(
      "INVALID_VERIFICATION_EVIDENCE",
      "baselineGitHeadSha must be a string",
    );
  }
  const trimmed = rawSha.trim();
  if (trimmed === "UNBORN" || VALID_GIT_SHA_RE.test(trimmed)) {
    return trimmed;
  }
  throw new VerificationGateError(
    "INVALID_VERIFICATION_EVIDENCE",
    'Invalid baselineGitHeadSha: expected 40/64-hex Git SHA or "UNBORN"',
  );
}

/**
 * Governance manifests and CI workflow pipelines are permanently non-exemptible
 * in task-level allowedProtectedPaths policy.
 */
export function isNeverAllowlistableProtectedPath(normalizedPath: string): boolean {
  const lower = normalizedPath.toLowerCase();
  return (
    lower === ".agentcarry" ||
    lower.startsWith(".agentcarry/") ||
    lower.startsWith(".github/workflows/")
  );
}

/**
 * Validates and deterministically normalizes human-approved task-level allowed
 * protected paths (exact repo-relative POSIX paths only; no wildcards, no traversal,
 * no control/Bidi chars, and never governance manifests or CI workflow files).
 */
export function validateAllowedProtectedPaths(rawPaths: readonly string[]): string[] {
  if (!Array.isArray(rawPaths)) {
    throw new VerificationGateError(
      "INVALID_ALLOWED_PROTECTED_PATH",
      "allowedProtectedPaths must be an array of strings",
    );
  }
  if (rawPaths.length > MAX_ALLOWED_PROTECTED_PATHS) {
    throw new VerificationGateError(
      "INVALID_ALLOWED_PROTECTED_PATH",
      `allowedProtectedPaths cannot exceed ${MAX_ALLOWED_PROTECTED_PATHS} entries`,
    );
  }
  const normalizedSet = new Set<string>();
  for (const raw of rawPaths) {
    if (typeof raw !== "string") {
      throw new VerificationGateError(
        "INVALID_ALLOWED_PROTECTED_PATH",
        "Each allowed protected path must be a string",
      );
    }
    const trimmed = raw.trim();
    if (trimmed.length === 0) {
      throw new VerificationGateError(
        "INVALID_ALLOWED_PROTECTED_PATH",
        "Allowed protected path must not be empty",
      );
    }
    if (trimmed.length > MAX_ALLOWED_PROTECTED_PATH_LENGTH) {
      throw new VerificationGateError(
        "INVALID_ALLOWED_PROTECTED_PATH",
        `Allowed protected path exceeds ${MAX_ALLOWED_PROTECTED_PATH_LENGTH} characters`,
      );
    }
    if (UNSAFE_COMMAND_CONTROL_OR_BIDI_RE.test(trimmed)) {
      throw new VerificationGateError(
        "INVALID_ALLOWED_PROTECTED_PATH",
        "Allowed protected path must not contain control, newline, NUL, or bidirectional override characters",
      );
    }
    if (trimmed.includes("\\") || trimmed.startsWith("/") || /^[A-Za-z]:/.test(trimmed)) {
      throw new VerificationGateError(
        "INVALID_ALLOWED_PROTECTED_PATH",
        `Allowed protected path "${trimmed}" must be a repository-relative POSIX path`,
      );
    }
    if (/[*?[\]{}]/.test(trimmed)) {
      throw new VerificationGateError(
        "INVALID_ALLOWED_PROTECTED_PATH",
        `Allowed protected path "${trimmed}" must be an exact file path (wildcards/globs are forbidden)`,
      );
    }
    const norm = normalizePosixRelPath(trimmed);
    const segments = norm.split("/");
    if (norm.length === 0 || segments.some((s) => s.length === 0 || s === "." || s === "..")) {
      throw new VerificationGateError(
        "INVALID_ALLOWED_PROTECTED_PATH",
        `Allowed protected path "${trimmed}" contains invalid path traversal or empty segments`,
      );
    }
    if (isNeverAllowlistableProtectedPath(norm)) {
      throw new VerificationGateError(
        "INVALID_ALLOWED_PROTECTED_PATH",
        `Governance/CI path "${norm}" cannot be allowlisted in task policy`,
      );
    }
    if (!isProtectedTestOrConfigPath(norm)) {
      throw new VerificationGateError(
        "INVALID_ALLOWED_PROTECTED_PATH",
        `Path "${norm}" is not a protected test/config path and does not require allowlisting`,
      );
    }
    normalizedSet.add(norm);
  }
  return [...normalizedSet].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function normalizeAdrRefString(rawAdrRef: string): string {
  const trimmed = rawAdrRef.trim();
  if (trimmed.length === 0 || isAbsolute(trimmed)) {
    throw new VerificationGateError(
      "INVALID_ADR_REF",
      "ADR reference must be a non-empty repository-relative file path",
    );
  }
  return normalizePosixRelPath(trimmed);
}

export function assertAdrFileExistsUnderWorktree(worktreePath: string, normalized: string): void {
  const checkedAbs = assertNoSymlinkSegments(worktreePath, normalized);
  let stat;
  try {
    stat = lstatSync(checkedAbs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      throw new VerificationGateError(
        "INVALID_ADR_REF",
        `Referenced ADR file does not exist in worktree: "${normalized}"`,
      );
    }
    throw error;
  }
  if (!stat.isFile()) {
    throw new VerificationGateError(
      "INVALID_ADR_REF",
      `Referenced ADR path is not a regular file: "${normalized}"`,
    );
  }
}

export function validateAdrRefUnderWorktree(worktreePath: string, rawAdrRef: string): string {
  const normalized = normalizeAdrRefString(rawAdrRef);
  assertAdrFileExistsUnderWorktree(worktreePath, normalized);
  return normalized;
}
