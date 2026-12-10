export const MAX_ACCEPTANCE_COMMAND_LENGTH = 512;
export const MAX_VERIFY_SEED_LENGTH = 128;
export const MAX_VERIFY_ATTEMPTS_LIMIT = 1000;
export const MAX_FUTURE_CLOCK_SKEW_MS = 5 * 60 * 1000;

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
  /(?:^|[\s;&|("'`/])['"`]?(?:ac|agentcarry|shiftgate(?:\.mjs)?|ahp(?:\.mjs)?|\S*handoff\.py)['"`]?\s+(?:--\s+)?['"`]?(?:init|prime|export-index|handoff|task|claim|add|suspend|resume|verify|done|coldread|provenance|doctor|memory|adapter|hook|mcp|ui|distill|import|hibernate|wake|start|pause|complete|block|monitor|stop|help|-h|--help|-v|--version)['"`]?(?:\b|['"`]|$)/i,
  /(?:^|[\s;&|(])['"`]?(?:ac|agentcarry)['"`]?(?:\s*(?:$|[;&|)]))/,
  /\b(?:npm|pnpm|yarn|bun)\s+run\s+ac\b/i,
  /\bdist\/cli\/index\.js\b/i,
];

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
  | "ISOLATED_WORKTREE_REQUIRES_CLEAN_TREE"
  | "GIT_INDEX_FLAGGED_PATHS"
  | "PROTECTED_PATH_DIRTY"
  | "VERIFICATION_EVIDENCE_STALE"
  | "INVALID_VERIFICATION_TIMESTAMP"
  | "INVALID_VERIFICATION_EVIDENCE"
  | "INVALID_VERIFY_SEED"
  | "INVALID_MAX_VERIFY_ATTEMPTS"
  | "INVALID_ADR_REF";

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
  if (/[\r\n\0]/.test(command)) {
    throw new VerificationGateError(
      "INVALID_ACCEPTANCE_COMMAND",
      "Acceptance command must be a single line without NUL or newline characters",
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

const PROTECTED_EXACT_REL_PATHS = new Set([".agentcarry/project.toml"]);

/** Basenames protected at repository root AND inside nested workspace packages. */
const PROTECTED_BASENAMES = new Set([
  "package.json",
  "package-lock.json",
  "pnpm-lock.yaml",
  "yarn.lock",
  "bun.lock",
  "bun.lockb",
  "deno.lock",
  "pyproject.toml",
  "pytest.ini",
  "cargo.toml",
  "go.mod",
  "gemfile",
  "makefile",
  "justfile",
]);

const PROTECTED_PATH_RES: readonly RegExp[] = [
  /(?:^|\/)tsconfig(?:\.[^/]+)?\.json$/i,
  /(?:^|\/)(?:\.eslintrc(?:\.[^/]+)?|eslint\.config\.[^/]+)$/i,
  /(?:^|\/)(?:vitest|jest|playwright|cypress|babel)\.(?:config|setup|workspace)\.[^/]+$/i,
  /(?:^|\/)(?:\.babelrc(?:\.[^/]+)?|\.mocharc(?:\.[^/]+)?|setupTests\.[^/]+|requirements[^/]*\.txt)$/i,
  /^\.github\/workflows\/.+$/i,
  /(?:^|\/)(?:test|tests|__tests__|__snapshots__|spec|specs)\/.+$/i,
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
