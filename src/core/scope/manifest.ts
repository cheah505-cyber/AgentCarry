import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { basename, dirname, join } from "node:path";

import {
  UnsafeFileError,
  publishFileExclusiveUnderRoot,
  readSmallRegularFileUnderRoot,
} from "./path-safety.js";

export const AGENTCARRY_DIR_NAME = ".agentcarry";
export const PROJECT_MANIFEST_NAME = "project.toml";
export const MANIFEST_SCHEMA_VERSION = 1;
export const DEFAULT_TOKEN_BUDGET = 2400;
export const MIN_TOKEN_BUDGET = 1;
export const MAX_TOKEN_BUDGET = 1_000_000;
export const MAX_MANIFEST_BYTES = 64 * 1024;

const ALLOWED_MANIFEST_KEYS = new Set([
  "schema_version",
  "project_id",
  "slug",
  "token_budget",
]);

/**
 * Strict safe identifier format so a repository manifest cannot inject path
 * traversal characters when deriving `~/.agentcarry/projects/<project_id>/state.db`.
 */
const SAFE_PROJECT_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{3,79}$/;
const SAFE_SLUG_RE = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

export class ManifestError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "ManifestError";
    this.code = code;
  }
}

export class NestedManifestAmbiguityError extends ManifestError {
  readonly nestedManifestPaths: readonly string[];

  constructor(nestedManifestPaths: readonly string[]) {
    super(
      "NESTED_MANIFEST_AMBIGUITY",
      `Nested .agentcarry/project.toml detected without explicit root registration: ${nestedManifestPaths.join(", ")}`,
    );
    this.nestedManifestPaths = nestedManifestPaths;
  }
}

export interface ProjectManifest {
  readonly schemaVersion: number;
  readonly projectId: string;
  readonly slug: string;
  readonly tokenBudget: number;
}

export function validateProjectId(projectId: string): string {
  if (!SAFE_PROJECT_ID_RE.test(projectId)) {
    throw new ManifestError(
      "INVALID_PROJECT_ID",
      `Invalid project_id "${projectId}": must match ${SAFE_PROJECT_ID_RE.source}`,
    );
  }
  return projectId;
}

export function validateTokenBudget(tokenBudget: number): number {
  if (
    !Number.isSafeInteger(tokenBudget) ||
    tokenBudget < MIN_TOKEN_BUDGET ||
    tokenBudget > MAX_TOKEN_BUDGET
  ) {
    throw new ManifestError(
      "INVALID_TOKEN_BUDGET",
      `token_budget must be an integer within ${MIN_TOKEN_BUDGET}..${MAX_TOKEN_BUDGET}, got ${String(tokenBudget)}`,
    );
  }
  return tokenBudget;
}

export function sanitizeSlug(rawName: string): string {
  const cleaned = rawName
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/-+$/, "")
    .slice(0, 64);
  return cleaned || "project";
}

export function generateProjectId(): string {
  return `ac_proj_${randomUUID().replace(/-/g, "")}`;
}

export function serializeProjectManifest(manifest: ProjectManifest): string {
  validateProjectId(manifest.projectId);
  validateTokenBudget(manifest.tokenBudget);
  if (!SAFE_SLUG_RE.test(manifest.slug)) {
    throw new ManifestError("INVALID_SLUG", `Invalid slug "${manifest.slug}"`);
  }

  return [
    "# AgentCarry project manifest (committed to Git; never put secrets or local runtime DB here)",
    `schema_version = ${manifest.schemaVersion}`,
    `project_id = ${JSON.stringify(manifest.projectId)}`,
    `slug = ${JSON.stringify(manifest.slug)}`,
    `token_budget = ${manifest.tokenBudget}`,
    "",
  ].join("\n");
}

function parseQuotedStringWithOptionalComment(
  rawVal: string,
  key: string,
  sourcePath: string,
  lineNum: number,
): string {
  let endQuoteIdx = -1;
  let escaped = false;
  for (let i = 1; i < rawVal.length; i += 1) {
    const ch = rawVal[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === "\\") {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      endQuoteIdx = i;
      break;
    }
  }

  if (endQuoteIdx < 0) {
    throw new ManifestError(
      "MALFORMED_MANIFEST",
      `Unterminated quoted string for "${key}" at ${sourcePath}:${lineNum}`,
    );
  }

  const trailing = rawVal.slice(endQuoteIdx + 1).trim();
  if (trailing.length > 0 && !trailing.startsWith("#")) {
    throw new ManifestError(
      "MALFORMED_MANIFEST",
      `Unexpected trailing content for "${key}" at ${sourcePath}:${lineNum}`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawVal.slice(0, endQuoteIdx + 1));
  } catch {
    throw new ManifestError(
      "MALFORMED_MANIFEST",
      `Invalid quoted string for "${key}" at ${sourcePath}:${lineNum}`,
    );
  }
  if (typeof parsed !== "string") {
    throw new ManifestError(
      "MALFORMED_MANIFEST",
      `Expected string value for "${key}" at ${sourcePath}:${lineNum}`,
    );
  }
  return parsed;
}

/**
 * Minimal strict TOML subset parser for `.agentcarry/project.toml`:
 * - allows comments (`# ...`) and optional inline comments on flat key-value lines
 * - rejects duplicate keys, unknown keys, sections, and out-of-range integers
 */
export function parseProjectManifest(rawContent: string, sourcePath: string): ProjectManifest {
  const values = new Map<string, string | number>();

  const lines = rawContent.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const lineNum = i + 1;
    const rawLine = lines[i] ?? "";
    const stripped = rawLine.trim();
    if (!stripped || stripped.startsWith("#")) {
      continue;
    }
    if (stripped.startsWith("[")) {
      throw new ManifestError(
        "UNSUPPORTED_MANIFEST_SECTION",
        `Unsupported TOML section at ${sourcePath}:${lineNum}: ${stripped}`,
      );
    }

    const eqIdx = stripped.indexOf("=");
    if (eqIdx <= 0) {
      throw new ManifestError(
        "MALFORMED_MANIFEST",
        `Malformed line at ${sourcePath}:${lineNum}: ${stripped}`,
      );
    }

    const key = stripped.slice(0, eqIdx).trim();
    const rawVal = stripped.slice(eqIdx + 1).trim();

    if (!ALLOWED_MANIFEST_KEYS.has(key)) {
      throw new ManifestError(
        "UNKNOWN_MANIFEST_KEY",
        `Unknown key "${key}" at ${sourcePath}:${lineNum}`,
      );
    }
    if (values.has(key)) {
      throw new ManifestError(
        "DUPLICATE_MANIFEST_KEY",
        `Duplicate key "${key}" at ${sourcePath}:${lineNum}`,
      );
    }

    if (rawVal.startsWith('"')) {
      values.set(key, parseQuotedStringWithOptionalComment(rawVal, key, sourcePath, lineNum));
    } else {
      const commentIdx = rawVal.indexOf("#");
      const valuePart = (commentIdx >= 0 ? rawVal.slice(0, commentIdx) : rawVal).trim();
      if (/^\d+$/.test(valuePart)) {
        const parsedInt = Number(valuePart);
        if (!Number.isSafeInteger(parsedInt)) {
          throw new ManifestError(
            "MALFORMED_MANIFEST",
            `Integer out of safe range for "${key}" at ${sourcePath}:${lineNum}`,
          );
        }
        values.set(key, parsedInt);
      } else {
        throw new ManifestError(
          "MALFORMED_MANIFEST",
          `Unsupported value for "${key}" at ${sourcePath}:${lineNum}: ${rawVal}`,
        );
      }
    }
  }

  const schemaVersion = values.get("schema_version");
  const projectId = values.get("project_id");
  const slug = values.get("slug");
  const tokenBudget = values.get("token_budget") ?? DEFAULT_TOKEN_BUDGET;

  if (typeof schemaVersion !== "number" || schemaVersion !== MANIFEST_SCHEMA_VERSION) {
    throw new ManifestError(
      "UNSUPPORTED_MANIFEST_VERSION",
      `Unsupported schema_version in ${sourcePath}: ${String(schemaVersion)}`,
    );
  }
  if (typeof projectId !== "string") {
    throw new ManifestError("MISSING_PROJECT_ID", `Missing project_id in ${sourcePath}`);
  }
  if (typeof slug !== "string" || !SAFE_SLUG_RE.test(slug)) {
    throw new ManifestError("INVALID_SLUG", `Invalid or missing slug in ${sourcePath}`);
  }
  if (typeof tokenBudget !== "number") {
    throw new ManifestError("INVALID_TOKEN_BUDGET", `Invalid token_budget in ${sourcePath}`);
  }

  return {
    schemaVersion,
    projectId: validateProjectId(projectId),
    slug,
    tokenBudget: validateTokenBudget(tokenBudget),
  };
}

export function getManifestRelativePath(): string {
  return join(AGENTCARRY_DIR_NAME, PROJECT_MANIFEST_NAME);
}

/**
 * Checks intermediate directories between `canonicalCwd` and `worktreePath` for
 * nested `.agentcarry/project.toml` files so nested subtrees cannot silently hijack scope.
 */
export function assertNoNestedManifestAmbiguity(
  canonicalCwd: string,
  worktreePath: string,
): void {
  const nestedFound: string[] = [];
  let cursor = canonicalCwd;
  while (cursor !== worktreePath) {
    const candidate = join(cursor, AGENTCARRY_DIR_NAME, PROJECT_MANIFEST_NAME);
    if (existsSync(candidate)) {
      nestedFound.push(candidate);
    }
    const parent = dirname(cursor);
    if (parent === cursor) {
      break;
    }
    cursor = parent;
  }

  if (nestedFound.length > 0) {
    throw new NestedManifestAmbiguityError(nestedFound);
  }
}

export function readExistingManifest(worktreePath: string): {
  readonly manifestPath: string;
  readonly manifest: ProjectManifest;
} | null {
  const relPath = getManifestRelativePath();
  const manifestPath = join(worktreePath, relPath);

  let raw: string;
  try {
    raw = readSmallRegularFileUnderRoot(worktreePath, relPath, MAX_MANIFEST_BYTES);
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
      return null;
    }
    if (error instanceof UnsafeFileError) {
      throw new ManifestError("INVALID_MANIFEST_FILE", error.message);
    }
    throw error;
  }

  return {
    manifestPath,
    manifest: parseProjectManifest(raw, manifestPath),
  };
}

/**
 * Atomically publishes `.agentcarry/project.toml` without overwriting an existing file,
 * pinned to a kernel directory descriptor on Linux to prevent root or `.agentcarry`
 * replacement from redirecting writes outside `worktreePath`.
 */
export function createManifestExclusive(args: {
  readonly worktreePath: string;
  readonly slug?: string;
  readonly tokenBudget?: number;
}): {
  readonly manifestPath: string;
  readonly manifest: ProjectManifest;
} {
  const manifest: ProjectManifest = {
    schemaVersion: MANIFEST_SCHEMA_VERSION,
    projectId: generateProjectId(),
    slug: sanitizeSlug(args.slug ?? basename(args.worktreePath)),
    tokenBudget: validateTokenBudget(args.tokenBudget ?? DEFAULT_TOKEN_BUDGET),
  };

  const manifestPath = publishFileExclusiveUnderRoot({
    authorizedRootPath: args.worktreePath,
    relativeTarget: getManifestRelativePath(),
    content: serializeProjectManifest(manifest),
    fileMode: 0o644,
    dirMode: 0o755,
  });

  return { manifestPath, manifest };
}
