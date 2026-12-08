import { createHash } from "node:crypto";
import { join } from "node:path";

import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import {
  AgentCarryStore,
  EntityNotFoundError,
  ScopeMismatchError,
  type HandoffRecord,
  type MemoryEntryRecord,
  type ProjectRecord,
  type ScopeRecord,
  type TaskRecord,
} from "../db/state-store.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";
import { AGENTCARRY_DIR_NAME } from "../scope/manifest.js";
import {
  UnsafeFileError,
  publishFileExclusiveUnderRoot,
  readSmallRegularBytesUnderRoot,
  replaceExistingFileUnderRoot,
} from "../scope/path-safety.js";
import {
  TRUST_BOUNDARY_NOTICE,
  discoverStaticRoutePointers,
  sortL1MemoriesDeterministically,
  sortTasksDeterministically,
} from "./compiler.js";

export const PROJECT_INDEX_FILE_NAME = "PROJECT_INDEX.md";
export const EXPORT_FORMAT_VERSION = 1;
/** 1 MiB ceiling aligned with safe bounded text reads (SG-02). */
export const MAX_PROJECT_INDEX_BYTES = 1024 * 1024;

const GENERATED_HEADER_RE =
  /^<!-- agentcarry:generated format=(\d+) project=([a-zA-Z0-9_-]+) scope=([a-zA-Z0-9_-]+) source_rev=(\d+:\d+) content_sha256=([a-f0-9]{64}) -->$/;

const READONLY_WARNING_LINE =
  "<!-- AUTO-GENERATED READ-ONLY SNAPSHOT: DO NOT EDIT MANUALLY. Changes here are NEVER synced back to SQLite. -->";

export type ExportConflictReason =
  | "UNSUPPORTED_BOM"
  | "MISSING_GENERATED_HEADER"
  | "INVALID_GENERATED_HEADER"
  | "PROJECT_MISMATCH"
  | "CONTENT_HASH_MISMATCH";

export class ExportManualEditConflictError extends Error {
  readonly code = "EXPORT_MANUAL_EDIT_CONFLICT";
  readonly targetPath: string;
  readonly reason: ExportConflictReason;
  readonly expectedSha256: string | null;
  readonly actualSha256: string | null;
  readonly diffPreview: string;

  constructor(args: {
    readonly targetPath: string;
    readonly reason: ExportConflictReason;
    readonly expectedSha256: string | null;
    readonly actualSha256: string | null;
    readonly diffPreview: string;
  }) {
    super(
      [
        `Refusing to overwrite manually modified or unmanaged export target "${args.targetPath}" (${args.reason}).`,
        "Export is strictly one-way read-only and never reverse-syncs Markdown edits back to SQLite.",
        args.diffPreview ? `Diff preview:\n${args.diffPreview}` : "",
        "Inspect the diff and remove or revert manual edits before re-exporting.",
      ]
        .filter(Boolean)
        .join("\n"),
    );
    this.name = "ExportManualEditConflictError";
    this.targetPath = args.targetPath;
    this.reason = args.reason;
    this.expectedSha256 = args.expectedSha256;
    this.actualSha256 = args.actualSha256;
    this.diffPreview = args.diffPreview;
  }
}

export interface RenderProjectIndexInput {
  readonly project: ProjectRecord;
  readonly scope: ScopeRecord;
  readonly tasks: readonly TaskRecord[];
  readonly activeHandoff?: HandoffRecord | null;
  readonly l1Memories?: readonly MemoryEntryRecord[];
  readonly staticRoutes?: readonly string[];
}

export interface RenderedProjectIndex {
  readonly content: string;
  readonly bodySha256: string;
  readonly sourceRevision: string;
}

export interface ExportProjectIndexOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  /** Optional hook used strictly by white-box TOCTOU tests right before replace. */
  readonly onBeforeReplaceForTest?: () => void;
}

export interface ExportProjectIndexResult {
  readonly action: "created" | "updated" | "unchanged";
  readonly targetPath: string;
  readonly relativePath: string;
  readonly projectId: string;
  readonly scopeId: string;
  readonly sourceRevision: string;
  readonly contentSha256: string;
  readonly bytesWritten: number;
}

function sha256Utf8(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function sanitizeInline(text: string): string {
  return text.replace(/\r?\n+/g, " ").trim();
}

function hasUnsupportedBom(bytes: Buffer): boolean {
  if (bytes.length < 2) {
    return false;
  }
  const hex = bytes.subarray(0, Math.min(4, bytes.length)).toString("hex");
  return (
    hex.startsWith("efbbbf") ||
    hex.startsWith("fffe") ||
    hex.startsWith("feff") ||
    hex === "0000feff"
  );
}

function detectEol(bytes: Buffer): "\r\n" | "\n" {
  const lfIndex = bytes.lastIndexOf(0x0a);
  return lfIndex > 0 && bytes[lfIndex - 1] === 0x0d ? "\r\n" : "\n";
}

export function getProjectIndexRelativePath(): string {
  return join(AGENTCARRY_DIR_NAME, PROJECT_INDEX_FILE_NAME);
}

/**
 * Pure deterministic one-way renderer for `.agentcarry/PROJECT_INDEX.md`.
 * Contains no wall-clock timestamps so re-exporting unchanged state is byte-identical.
 */
export function renderProjectIndex(input: RenderProjectIndexInput): RenderedProjectIndex {
  const { project, scope } = input;
  if (scope.projectId !== project.projectId) {
    throw new ScopeMismatchError(
      `Scope ${scope.scopeId} belongs to project ${scope.projectId}, not ${project.projectId}`,
    );
  }
  for (const task of input.tasks) {
    if (task.projectId !== project.projectId || task.scopeId !== scope.scopeId) {
      throw new ScopeMismatchError(
        `Task ${task.taskId} belongs to (${task.projectId}, ${task.scopeId}), not (${project.projectId}, ${scope.scopeId})`,
      );
    }
  }
  const activeHandoff =
    input.activeHandoff && input.activeHandoff.state === "active" ? input.activeHandoff : null;
  if (activeHandoff) {
    if (
      activeHandoff.projectId !== project.projectId ||
      activeHandoff.scopeId !== scope.scopeId
    ) {
      throw new ScopeMismatchError(
        `Handoff ${activeHandoff.handoffId} belongs to (${activeHandoff.projectId}, ${activeHandoff.scopeId}), not (${project.projectId}, ${scope.scopeId})`,
      );
    }
  }

  const verifiedL1Memories: MemoryEntryRecord[] = [];
  for (const entry of input.l1Memories ?? []) {
    if (entry.projectId !== project.projectId) {
      throw new ScopeMismatchError(
        `Memory entry ${entry.entryId} belongs to project ${entry.projectId}, not ${project.projectId}`,
      );
    }
    if (
      entry.tier === "L1_HOT" &&
      entry.state === "active" &&
      entry.trustLevel === "L4_HUMAN_VERIFIED"
    ) {
      verifiedL1Memories.push(entry);
    }
  }
  const sortedL1Memories = sortL1MemoriesDeterministically(verifiedL1Memories);

  const inProgress = sortTasksDeterministically(
    input.tasks.filter((t) => t.status === "in_progress"),
  );
  const ready = sortTasksDeterministically(input.tasks.filter((t) => t.status === "ready"));
  const suspended = sortTasksDeterministically(
    input.tasks.filter((t) => t.status === "suspended"),
  );
  const staticRoutes = [...new Set(input.staticRoutes ?? [])].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  const bodyLines: string[] = [
    `# PROJECT_INDEX — ${project.slug}`,
    "",
    TRUST_BOUNDARY_NOTICE,
    "",
    "## 1. Project & Bound Scope",
    `- project_id: \`${project.projectId}\``,
    `- workspace_id: \`${project.workspaceId}\``,
    `- project_state: \`${project.state}\``,
    `- token_budget: \`${project.tokenBudget}\``,
    `- scope_id: \`${scope.scopeId}\``,
    `- git_ref: \`${scope.gitRef}\``,
    `- source_revision: \`project:${project.revision}, scope:${scope.revision}\``,
    "",
    "## 2. Active Focus",
  ];

  if (inProgress.length === 0 && ready.length === 0) {
    bodyLines.push("- (no active or ready tasks in this scope)");
  } else {
    for (const task of inProgress) {
      bodyLines.push(
        `- [in_progress][${task.priority}] \`${sanitizeInline(task.taskId)}\` ${sanitizeInline(task.title)}`,
      );
    }
    for (const task of ready) {
      bodyLines.push(
        `- [ready][${task.priority}] \`${sanitizeInline(task.taskId)}\` ${sanitizeInline(task.title)}`,
      );
    }
  }

  bodyLines.push("", "## 3. Suspended Watchlist");
  if (suspended.length === 0) {
    bodyLines.push("- (none)");
  } else {
    for (const task of suspended) {
      const trigger = task.resumeTrigger ? ` [resume: ${sanitizeInline(task.resumeTrigger)}]` : "";
      bodyLines.push(
        `- [${task.priority}] \`${sanitizeInline(task.taskId)}\` ${sanitizeInline(task.title)}${trigger}`,
      );
    }
  }

  bodyLines.push("", "## 4. Latest Scoped Handoff");
  if (!activeHandoff) {
    bodyLines.push("- (no active handoff in this scope)");
  } else {
    bodyLines.push(
      `- handoff_id: \`${sanitizeInline(activeHandoff.handoffId)}\` (from: \`${sanitizeInline(activeHandoff.fromActorId)}\`)`,
      `- next_first_action: ${sanitizeInline(activeHandoff.nextFirstAction)}`,
    );
    if (activeHandoff.blockers.trim().length > 0) {
      bodyLines.push(`- blockers: ${sanitizeInline(activeHandoff.blockers)}`);
    }
  }

  bodyLines.push("", "## 5. Static Route Map");
  if (staticRoutes.length === 0) {
    bodyLines.push("- (no static repository route pointers detected)");
  } else {
    for (const route of staticRoutes) {
      bodyLines.push(`- \`${route}\``);
    }
  }

  if (sortedL1Memories.length > 0) {
    bodyLines.push("", "## 6. Verified L1 Memory (Read-Only)");
    for (const entry of sortedL1Memories) {
      bodyLines.push(
        `- [${entry.category}] \`${sanitizeInline(entry.entryId)}\` **${sanitizeInline(entry.title)}**: ${sanitizeInline(entry.body)} (trigger: ${sanitizeInline(entry.triggerCond)} | why: ${sanitizeInline(entry.originWhy)})`,
      );
    }
  }

  bodyLines.push(
    "",
    "---",
    "_Generated one-way from `~/.agentcarry/projects/<project_id>/state.db`. Never reverse-synced._",
  );

  const body = `${bodyLines.join("\n")}\n`;
  const bodySha256 = sha256Utf8(body);
  const sourceRevision = `${project.revision}:${scope.revision}`;
  const headerLine = `<!-- agentcarry:generated format=${EXPORT_FORMAT_VERSION} project=${project.projectId} scope=${scope.scopeId} source_rev=${sourceRevision} content_sha256=${bodySha256} -->`;
  const content = `${headerLine}\n${READONLY_WARNING_LINE}\n\n${body}`;

  return {
    content,
    bodySha256,
    sourceRevision,
  };
}

interface ExistingVerificationResult {
  readonly valid: boolean;
  readonly eol: "\r\n" | "\n";
  readonly reason?: ExportConflictReason;
  readonly expectedSha256: string | null;
  readonly actualSha256: string | null;
}

function verifyExistingGeneratedIndex(
  rawBytes: Buffer,
  expectedProjectId: string,
): ExistingVerificationResult {
  const eol = detectEol(rawBytes);
  if (hasUnsupportedBom(rawBytes)) {
    return {
      valid: false,
      eol,
      reason: "UNSUPPORTED_BOM",
      expectedSha256: null,
      actualSha256: null,
    };
  }

  const normalized = rawBytes.toString("utf8").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const firstLine = lines[0] ?? "";
  if (!firstLine.startsWith("<!-- agentcarry:generated")) {
    return {
      valid: false,
      eol,
      reason: "MISSING_GENERATED_HEADER",
      expectedSha256: null,
      actualSha256: sha256Utf8(normalized),
    };
  }

  const match = firstLine.match(GENERATED_HEADER_RE);
  if (!match) {
    return {
      valid: false,
      eol,
      reason: "INVALID_GENERATED_HEADER",
      expectedSha256: null,
      actualSha256: sha256Utf8(normalized),
    };
  }

  const formatVersion = Number(match[1]);
  const declaredProjectId = match[2]!;
  const declaredSha256 = match[5]!;

  if (formatVersion !== EXPORT_FORMAT_VERSION) {
    return {
      valid: false,
      eol,
      reason: "INVALID_GENERATED_HEADER",
      expectedSha256: declaredSha256,
      actualSha256: null,
    };
  }
  if (declaredProjectId !== expectedProjectId) {
    return {
      valid: false,
      eol,
      reason: "PROJECT_MISMATCH",
      expectedSha256: declaredSha256,
      actualSha256: null,
    };
  }

  // Require the exact warning line and blank separator to detect edits anywhere in the header block.
  if (lines[1] !== READONLY_WARNING_LINE || lines[2] !== "") {
    return {
      valid: false,
      eol,
      reason: "CONTENT_HASH_MISMATCH",
      expectedSha256: declaredSha256,
      actualSha256: sha256Utf8(normalized),
    };
  }

  const body = lines.slice(3).join("\n");
  const actualSha256 = sha256Utf8(body);
  if (actualSha256 !== declaredSha256) {
    return {
      valid: false,
      eol,
      reason: "CONTENT_HASH_MISMATCH",
      expectedSha256: declaredSha256,
      actualSha256,
    };
  }

  return {
    valid: true,
    eol,
    expectedSha256: declaredSha256,
    actualSha256,
  };
}

function buildCompactDiffPreview(existingText: string, desiredText: string, maxLines = 16): string {
  const existingLines = existingText.replace(/\r\n/g, "\n").split("\n");
  const desiredLines = desiredText.replace(/\r\n/g, "\n").split("\n");
  const maxLen = Math.max(existingLines.length, desiredLines.length);
  const diffLines: string[] = [];

  for (let i = 0; i < maxLen; i += 1) {
    const oldLine = existingLines[i];
    const newLine = desiredLines[i];
    if (oldLine === newLine) {
      continue;
    }
    if (oldLine !== undefined) {
      diffLines.push(`L${i + 1} - ${oldLine}`);
    }
    if (newLine !== undefined) {
      diffLines.push(`L${i + 1} + ${newLine}`);
    }
    if (diffLines.length >= maxLines) {
      diffLines.push("... (diff truncated)");
      break;
    }
  }

  return diffLines.join("\n");
}

/**
 * Strictly one-way read-only export of `.agentcarry/PROJECT_INDEX.md` from SQLite state.
 * - Never writes back to SQLite (DB opened read-only).
 * - Never silently overwrites manually edited or non-AgentCarry-generated files.
 * - Preserves existing EOL when updating verified unmodified snapshots.
 */
export function exportProjectIndex(
  options: ExportProjectIndexOptions = {},
): ExportProjectIndexResult {
  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  let rendered: RenderedProjectIndex;
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const project = store.getProject(bound.projectId);
    if (!project) {
      throw new EntityNotFoundError("project", bound.projectId);
    }
    const scope = store.getScope(bound.projectId, bound.scopeId);
    if (!scope) {
      throw new EntityNotFoundError("scope", bound.scopeId);
    }
    const tasks = store.listTasks(bound.projectId, bound.scopeId);
    const activeHandoff = store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null;
    const l1Memories = store.listActiveL1Memories(bound.projectId);
    const staticRoutes = discoverStaticRoutePointers(bound.worktreePath);

    rendered = renderProjectIndex({
      project,
      scope,
      tasks,
      activeHandoff,
      l1Memories,
      staticRoutes,
    });
  } finally {
    db.close();
  }

  const relativePath = getProjectIndexRelativePath();
  const targetPath = join(bound.worktreePath, relativePath);

  let existingRead: ReturnType<typeof readSmallRegularBytesUnderRoot> | null = null;
  try {
    existingRead = readSmallRegularBytesUnderRoot(
      bound.worktreePath,
      relativePath,
      MAX_PROJECT_INDEX_BYTES,
      { allowEmpty: true },
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
      throw error;
    }
  }

  if (existingRead === null) {
    const createdBytes = Buffer.byteLength(rendered.content, "utf8");
    if (createdBytes > MAX_PROJECT_INDEX_BYTES) {
      throw new UnsafeFileError(
        "FILE_TOO_LARGE",
        `Generated PROJECT_INDEX.md exceeds ${MAX_PROJECT_INDEX_BYTES} bytes (${createdBytes})`,
      );
    }
    const publishedPath = publishFileExclusiveUnderRoot({
      authorizedRootPath: bound.worktreePath,
      relativeTarget: relativePath,
      content: rendered.content,
      fileMode: 0o644,
      dirMode: 0o755,
    });
    return {
      action: "created",
      targetPath: publishedPath,
      relativePath,
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      sourceRevision: rendered.sourceRevision,
      contentSha256: rendered.bodySha256,
      bytesWritten: createdBytes,
    };
  }

  const verified = verifyExistingGeneratedIndex(existingRead.bytes, bound.projectId);
  if (!verified.valid) {
    const existingText =
      verified.reason === "UNSUPPORTED_BOM"
        ? "(file begins with an unsupported BOM)"
        : existingRead.bytes.toString("utf8");
    throw new ExportManualEditConflictError({
      targetPath,
      reason: verified.reason!,
      expectedSha256: verified.expectedSha256,
      actualSha256: verified.actualSha256,
      diffPreview:
        verified.reason === "UNSUPPORTED_BOM"
          ? "Existing file begins with a UTF-8, UTF-16, or UTF-32 BOM."
          : buildCompactDiffPreview(existingText, rendered.content),
    });
  }

  const contentWithPreservedEol =
    verified.eol === "\r\n" ? rendered.content.replace(/\n/g, "\r\n") : rendered.content;
  const newBytes = Buffer.from(contentWithPreservedEol, "utf8");
  if (newBytes.length > MAX_PROJECT_INDEX_BYTES) {
    throw new UnsafeFileError(
      "FILE_TOO_LARGE",
      `Generated PROJECT_INDEX.md exceeds ${MAX_PROJECT_INDEX_BYTES} bytes (${newBytes.length})`,
    );
  }

  if (existingRead.bytes.equals(newBytes)) {
    return {
      action: "unchanged",
      targetPath,
      relativePath,
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      sourceRevision: rendered.sourceRevision,
      contentSha256: rendered.bodySha256,
      bytesWritten: 0,
    };
  }

  const replacedPath = replaceExistingFileUnderRoot({
    authorizedRootPath: bound.worktreePath,
    relativeTarget: relativePath,
    content: contentWithPreservedEol,
    expectedDev: existingRead.dev,
    expectedIno: existingRead.ino,
    expectedContentSha256: existingRead.contentSha256,
    maxCheckBytes: MAX_PROJECT_INDEX_BYTES,
    fileMode: 0o644,
    ...(options.onBeforeReplaceForTest
      ? { onBeforeReplaceForTest: options.onBeforeReplaceForTest }
      : {}),
  });

  return {
    action: "updated",
    targetPath: replacedPath,
    relativePath,
    projectId: bound.projectId,
    scopeId: bound.scopeId,
    sourceRevision: rendered.sourceRevision,
    contentSha256: rendered.bodySha256,
    bytesWritten: newBytes.length,
  };
}
