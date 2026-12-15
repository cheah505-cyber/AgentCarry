/**
 * Zero-dependency, deterministic, linear-time path-glob validation and matching
 * for v1.1 [ECO-01] path-scoped L2 rules.
 *
 * Security & DEC-06 invariants:
 * - POSIX case-sensitive relative paths only (rejects leading `/`, drive prefixes, `.` / `..`, `//`, whitespace, backticks, control chars, NUL).
 * - Allowlisted glob syntax: `*` (single-segment non-`/`), `**` (full segment only, zero or more segments), `?` (single code-point non-`/`).
 * - Rejects brace expansion `{a,b}`, negation `!`, character classes `[a-z]`, partial `a**b`, trailing `/`.
 * - Requires at least one literal path segment (no `*` or `?`) so catch-all globs (e.g. double-star or star-slash-star) cannot bypass L1 zero-sum budgets.
 * - Pre-collapses consecutive `**` and caps wildcards per glob to guarantee strict O(P * T) DP matching with zero backtracking / ReDoS.
 * - Error messages never echo raw glob strings (prevents secret leakage into logs/audits).
 */

export const MAX_PATH_GLOBS_PER_ENTRY = 32;
export const MAX_PATH_GLOB_LENGTH = 200;
export const MAX_WILDCARDS_PER_GLOB = 8;
export const MAX_TARGET_PATHS_CLI = 64;
export const MAX_TARGET_PATHS_MCP = 32;
export const MAX_TARGET_PATH_LENGTH = 260;

const DISALLOWED_GLOB_CHARS_RE = /[\u0000-\u001f\u007f\s\\`[\]{}!]/;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:/;

export class PathGlobValidationError extends Error {
  readonly code = "INVALID_PATH_GLOB";

  constructor(message: string) {
    super(message);
    this.name = "PathGlobValidationError";
  }
}

export interface CompiledPathGlob {
  readonly pattern: string;
  readonly segments: readonly string[];
  readonly literalSegmentCount: number;
}

function isLiteralSegment(segment: string): boolean {
  return !segment.includes("*") && !segment.includes("?");
}

function countWildcards(pattern: string): number {
  let count = 0;
  for (let i = 0; i < pattern.length; i += 1) {
    const ch = pattern[i];
    if (ch === "*") {
      count += 1;
      if (pattern[i + 1] === "*") {
        i += 1;
      }
    } else if (ch === "?") {
      count += 1;
    }
  }
  return count;
}

/**
 * Validates and normalizes a single path glob pattern.
 * Never echoes the raw pattern string in error messages.
 */
export function normalizePathGlob(raw: string, index = 0): string {
  if (typeof raw !== "string") {
    throw new PathGlobValidationError(`Path glob at index ${index} must be a string`);
  }
  if (raw.length === 0) {
    throw new PathGlobValidationError(`Path glob at index ${index} must be non-empty`);
  }
  if (raw !== raw.trim() || DISALLOWED_GLOB_CHARS_RE.test(raw)) {
    throw new PathGlobValidationError(
      `Path glob at index ${index} contains disallowed whitespace, control, or unsupported syntax characters`,
    );
  }
  if (raw.length > MAX_PATH_GLOB_LENGTH) {
    throw new PathGlobValidationError(
      `Path glob at index ${index} exceeds maximum length of ${MAX_PATH_GLOB_LENGTH} characters`,
    );
  }
  if (raw.startsWith("/") || raw.endsWith("/") || WINDOWS_DRIVE_RE.test(raw)) {
    throw new PathGlobValidationError(
      `Path glob at index ${index} must be a relative POSIX path without leading/trailing '/' or drive prefix`,
    );
  }
  if (raw.includes("//")) {
    throw new PathGlobValidationError(
      `Path glob at index ${index} must not contain empty path segments ('//')`,
    );
  }

  const rawSegments = raw.split("/");
  const collapsedSegments: string[] = [];
  for (const seg of rawSegments) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      throw new PathGlobValidationError(
        `Path glob at index ${index} contains forbidden '.' or '..' or empty segment`,
      );
    }
    if (seg.includes("**") && seg !== "**") {
      throw new PathGlobValidationError(
        `Path glob at index ${index} must use '**' only as a complete path segment`,
      );
    }
    if (seg === "**" && collapsedSegments[collapsedSegments.length - 1] === "**") {
      continue;
    }
    collapsedSegments.push(seg);
  }

  const normalized = collapsedSegments.join("/");
  if (countWildcards(normalized) > MAX_WILDCARDS_PER_GLOB) {
    throw new PathGlobValidationError(
      `Path glob at index ${index} exceeds maximum wildcard count (${MAX_WILDCARDS_PER_GLOB})`,
    );
  }
  if (!collapsedSegments.some(isLiteralSegment)) {
    throw new PathGlobValidationError(
      `Path glob at index ${index} must contain at least one literal path segment (catch-all globs like '**' or '*/*' are forbidden)`,
    );
  }
  return normalized;
}

/**
 * Validates, normalizes, deduplicates, and deterministically sorts a list of path globs.
 */
export function normalizePathGlobs(rawGlobs: readonly string[] | undefined): string[] {
  if (!rawGlobs || rawGlobs.length === 0) {
    return [];
  }
  if (rawGlobs.length > MAX_PATH_GLOBS_PER_ENTRY) {
    throw new PathGlobValidationError(
      `At most ${MAX_PATH_GLOBS_PER_ENTRY} path globs are allowed per memory entry (received ${rawGlobs.length})`,
    );
  }
  const unique = new Set<string>();
  for (let i = 0; i < rawGlobs.length; i += 1) {
    unique.add(normalizePathGlob(rawGlobs[i]!, i));
  }
  return [...unique].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

export function compilePathGlob(raw: string, index = 0): CompiledPathGlob {
  const pattern = normalizePathGlob(raw, index);
  const segments = pattern.split("/");
  const literalSegmentCount = segments.filter(isLiteralSegment).length;
  return { pattern, segments, literalSegmentCount };
}

/**
 * Validates and normalizes a literal POSIX relative target path (from CLI `--path`,
 * MCP `paths`, or `git status --porcelain=v1 -z`). Does NOT rewrite backslashes
 * so legitimate POSIX filenames are preserved intact.
 */
export function normalizeTargetRelPath(raw: string, index = 0): string {
  if (typeof raw !== "string") {
    throw new PathGlobValidationError(`Target path at index ${index} must be a string`);
  }
  if (raw.length === 0 || raw.length > MAX_TARGET_PATH_LENGTH) {
    throw new PathGlobValidationError(
      `Target path at index ${index} must be 1..${MAX_TARGET_PATH_LENGTH} characters`,
    );
  }
  if (/[\0\r\n\p{C}\u00AD\u2028\u2029\u202A-\u202E\u2066-\u2069]/u.test(raw)) {
    throw new PathGlobValidationError(
      `Target path at index ${index} contains forbidden control or bidirectional formatting characters`,
    );
  }
  let candidate = raw;
  while (candidate.startsWith("./")) {
    candidate = candidate.slice(2);
  }
  if (
    candidate.length === 0 ||
    candidate.startsWith("/") ||
    candidate.endsWith("/") ||
    WINDOWS_DRIVE_RE.test(candidate)
  ) {
    throw new PathGlobValidationError(
      `Target path at index ${index} must be a relative POSIX path`,
    );
  }
  const segments = candidate.split("/");
  for (const seg of segments) {
    if (seg.length === 0 || seg === "." || seg === "..") {
      throw new PathGlobValidationError(
        `Target path at index ${index} contains forbidden '.', '..', or empty segment`,
      );
    }
  }
  return candidate;
}

/**
 * Linear-time O(P * T) DP matcher for a single path segment (`*` and `?` only).
 * Uses Unicode code points (`Array.from`) so `?` matches one code point.
 */
function matchSegment(patternSeg: string, targetSeg: string): boolean {
  if (patternSeg === targetSeg) {
    return true;
  }
  if (!patternSeg.includes("*") && !patternSeg.includes("?")) {
    return false;
  }
  const p = Array.from(patternSeg);
  const t = Array.from(targetSeg);
  const m = p.length;
  const n = t.length;

  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (let i = 1; i <= m; i += 1) {
    const pc = p[i - 1]!;
    curr.fill(0);
    if (pc === "*") {
      let seen = prev[0] === 1;
      curr[0] = seen ? 1 : 0;
      for (let j = 1; j <= n; j += 1) {
        if (prev[j] === 1) {
          seen = true;
        }
        curr[j] = seen ? 1 : 0;
      }
    } else {
      for (let j = 1; j <= n; j += 1) {
        if (prev[j - 1] === 1 && (pc === "?" || pc === t[j - 1])) {
          curr[j] = 1;
        }
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] === 1;
}

/**
 * Linear-time O(S_p * S_t) segment-level DP matcher supporting `**`, `*`, `?`.
 */
export function matchCompiledPathGlob(compiled: CompiledPathGlob, targetRelPath: string): boolean {
  const pSegs = compiled.segments;
  const tSegs = targetRelPath.split("/");
  const m = pSegs.length;
  const n = tSegs.length;

  let prev = new Uint8Array(n + 1);
  let curr = new Uint8Array(n + 1);
  prev[0] = 1;

  for (let i = 1; i <= m; i += 1) {
    const ps = pSegs[i - 1]!;
    curr.fill(0);
    if (ps === "**") {
      let seen = prev[0] === 1;
      curr[0] = seen ? 1 : 0;
      for (let j = 1; j <= n; j += 1) {
        if (prev[j] === 1) {
          seen = true;
        }
        curr[j] = seen ? 1 : 0;
      }
    } else {
      for (let j = 1; j <= n; j += 1) {
        if (prev[j - 1] === 1 && matchSegment(ps, tSegs[j - 1]!)) {
          curr[j] = 1;
        }
      }
    }
    const tmp = prev;
    prev = curr;
    curr = tmp;
  }

  return prev[n] === 1;
}

export function matchPathGlob(pattern: string, targetRelPath: string): boolean {
  const compiled = compilePathGlob(pattern);
  const normalizedTarget = normalizeTargetRelPath(targetRelPath);
  return matchCompiledPathGlob(compiled, normalizedTarget);
}

/**
 * Evaluates a set of validated globs against normalized target paths.
 * Returns the highest literal-segment specificity score among matched globs, or 0 if no match.
 */
export function computeBestGlobMatchSpecificity(
  globs: readonly string[],
  normalizedTargetPaths: readonly string[],
): number {
  if (globs.length === 0 || normalizedTargetPaths.length === 0) {
    return 0;
  }
  let best = 0;
  for (let i = 0; i < globs.length; i += 1) {
    let compiled: CompiledPathGlob;
    try {
      compiled = compilePathGlob(globs[i]!, i);
    } catch {
      continue;
    }
    for (const target of normalizedTargetPaths) {
      if (matchCompiledPathGlob(compiled, target)) {
        if (compiled.literalSegmentCount > best) {
          best = compiled.literalSegmentCount;
        }
        break;
      }
    }
  }
  return best;
}
