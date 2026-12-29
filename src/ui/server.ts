import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import {
  AgentCarryStore,
  EntityNotFoundError,
  RevisionConflictError,
  StoreError,
  VERIFICATION_GATE_ERROR_CODES,
  VerificationGateError,
  approvalRecordContainsSecret,
  computeScopedStatsInReadTx,
  deriveScopeId,
  estimatePrimeBaseOverheadTokens,
  exportProjectIndex,
  openNodeSqliteAdapter,
  readExistingManifest,
  readLocalInstanceIdentity,
  redactApprovalRecordForRead,
  resolveAgentCarryHome,
  resolveBoundScope,
  resolveGitContext,
  resolveProjectDbPath,
  runDoctor,
  runMigrations,
  sanitizeHistoryRecord,
  type ActorContext,
  type ApprovalResolutionResult,
  type ApprovalRequestRecord,
  type AuditEventRecord,
  type BoundScopeResolution,
  type CapsuleRecord,
  type MemoryEntryRecord,
  type ProjectRecord,
  type ScopeRecord,
  type ScopedStatsSummary,
  type TaskRecord,
} from "../core/index.js";
import { SecurityGateError, scanTextForSecrets } from "../security/index.js";
import { renderLocalUiHtml } from "./html.js";

export const DEFAULT_UI_PORT = 47890;
const MAX_PORT_FALLBACK_ATTEMPTS = 20;
const LOOPBACK_HOST = "127.0.0.1";
const MAX_JSON_BODY_BYTES = 64 * 1024;
const SAFE_PROJECT_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;

class PayloadTooLargeError extends Error {
  constructor(limitBytes: number) {
    super(`Request body exceeds ${limitBytes} bytes`);
    this.name = "PayloadTooLargeError";
  }
}

export interface UiProjectSummary {
  readonly projectId: string;
  readonly slug: string;
  readonly workspaceId: string;
  readonly canonicalRootPath: string;
  readonly state: ProjectRecord["state"];
  readonly tokenBudget: number;
  readonly revision: number;
  readonly scopeCount: number;
  readonly taskCounts: {
    readonly total: number;
    readonly inProgress: number;
    readonly ready: number;
    readonly done: number;
  };
  readonly activeL1MemoryCount: number;
  readonly proposedMemoryCount: number;
  readonly quarantinedMemoryCount: number;
  readonly pendingApprovalCount: number;
  readonly latestCapsuleState: CapsuleRecord["state"] | null;
}

export type UiApprovalRequestRecord = ApprovalRequestRecord & {
  /** True when secret-like content was detected and display/metadata fields were redacted. */
  readonly secretRedacted: boolean;
};

export interface UiProjectDetail {
  readonly project: ProjectRecord;
  readonly scopes: readonly ScopeRecord[];
  readonly tasks: readonly TaskRecord[];
  readonly memories: readonly MemoryEntryRecord[];
  readonly capsules: readonly CapsuleRecord[];
  readonly auditEvents: readonly AuditEventRecord[];
  /** Read-only projection of the pending approval queue (empty on pre-v9 databases). */
  readonly pendingApprovals: readonly UiApprovalRequestRecord[];
  readonly stats: ScopedStatsSummary | null;
}

export interface StartLocalUiServerOptions {
  readonly port?: number;
  /**
   * When true (default when `port` is omitted), automatically probes consecutive
   * loopback ports (up to 20, then ephemeral 0) if the requested port is EADDRINUSE.
   * When `port` is explicitly provided, defaults to false so callers get deterministic failure.
   */
  readonly fallbackOnPortInUse?: boolean;
  readonly homeDir?: string;
  readonly cwd?: string;
  /**
   * Default `false` (strict read-only console). When `true`, enables POST approval
   * endpoints protected by an out-of-band `approvalSecret` that is NEVER embedded in HTML.
   */
  readonly enableApprovals?: boolean;
  /** Optional caller-supplied out-of-band secret when `enableApprovals` is true. */
  readonly approvalSecret?: string;
}

export interface LocalUiServerHandle {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  /** Present when the requested port was in use and the server auto-fell back to a free port. */
  readonly portFallbackFrom?: number;
  readonly url: string;
  readonly sessionToken: string;
  readonly approvalsEnabled: boolean;
  /** Non-null only when `approvalsEnabled === true`; NEVER served in HTTP HTML responses. */
  readonly approvalSecret: string | null;
  close(): Promise<void>;
}

function sendJson(
  res: ServerResponse,
  statusCode: number,
  payload: unknown,
  closeConnection = false,
): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    ...(closeConnection ? { Connection: "close" } : {}),
  });
  res.end(body);
}

function sendHtml(res: ServerResponse, html: string): void {
  if (res.headersSent || res.writableEnded) {
    return;
  }
  res.writeHead(200, {
    "Content-Type": "text/html; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Content-Security-Policy":
      "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'",
  });
  res.end(html);
}

function isAllowedHostHeader(hostHeader: string | undefined, port: number): boolean {
  if (!hostHeader) {
    return false;
  }
  const normalized = hostHeader.trim().toLowerCase();
  return normalized === `127.0.0.1:${port}` || normalized === `localhost:${port}`;
}

function isAllowedOriginHeader(
  originHeader: string | undefined,
  hostHeader: string | undefined,
): boolean {
  if (!originHeader || !hostHeader) {
    return false;
  }
  const normalizedHost = hostHeader.trim().toLowerCase();
  const normalizedOrigin = originHeader.trim().toLowerCase();
  return normalizedOrigin === `http://${normalizedHost}`;
}

function getSingleHeaderValue(value: string | string[] | undefined): string | undefined {
  if (Array.isArray(value)) {
    return value.length === 1 ? value[0] : undefined;
  }
  return value;
}

function tokensEqualConstantTime(provided: string | undefined, expected: string): boolean {
  if (!provided) {
    return false;
  }
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) {
    return false;
  }
  return timingSafeEqual(a, b);
}

/**
 * Shared gate for every opt-in POST approval route (DEC-04): mode flag, JSON content type,
 * exact Origin, per-session CSRF token, and the out-of-band approval secret. Order is fixed
 * so each rejection has one deterministic status code.
 */
function checkApprovalPostGate(args: {
  readonly approvalsEnabled: boolean;
  readonly approvalSecret: string | null;
  readonly req: IncomingMessage;
  readonly boundPort: number;
  readonly sessionToken: string;
}): { readonly ok: true } | { readonly ok: false; readonly status: number; readonly error: string } {
  if (!args.approvalsEnabled || !args.approvalSecret) {
    return {
      ok: false,
      status: 403,
      error:
        'Web UI is running in read-only mode. Restart with "ac ui --enable-approvals" or use interactive CLI "ac memory promote/quarantine --human-approved-policy".',
    };
  }
  const contentType = getSingleHeaderValue(args.req.headers["content-type"]) ?? "";
  const mediaType = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (mediaType !== "application/json") {
    return { ok: false, status: 415, error: "Content-Type must be application/json" };
  }
  if (
    !isAllowedOriginHeader(
      getSingleHeaderValue(args.req.headers.origin),
      getSingleHeaderValue(args.req.headers.host),
    )
  ) {
    return { ok: false, status: 403, error: "Forbidden Origin header" };
  }
  const providedToken = getSingleHeaderValue(args.req.headers["x-agentcarry-token"]);
  if (!tokensEqualConstantTime(providedToken, args.sessionToken)) {
    return { ok: false, status: 403, error: "Missing or invalid X-AgentCarry-Token" };
  }
  const providedSecret = getSingleHeaderValue(args.req.headers["x-agentcarry-approval-secret"]);
  if (!tokensEqualConstantTime(providedSecret, args.approvalSecret)) {
    return {
      ok: false,
      status: 403,
      error: "Missing or invalid X-AgentCarry-Approval-Secret (out-of-band human secret required)",
    };
  }
  return { ok: true };
}

/**
 * Tri-state PROJECT_INDEX.md refresh restricted to the target bound worktree:
 * `false` never writes; `true` always exports; `undefined` only refreshes an existing index.
 */
function reexportProjectIndexForTarget(
  targetScope: ScopeRecord | undefined,
  homeDir: string | undefined,
  reexportIndex: boolean | undefined,
  expectedProjectId: string,
): { readonly reexportedWorktrees: string[]; readonly skippedReexports: Array<{ worktreePath: string; reason: string }> } {
  if (reexportIndex === false) {
    return { reexportedWorktrees: [], skippedReexports: [] };
  }
  if (!targetScope || !existsSync(targetScope.worktreePath)) {
    return {
      reexportedWorktrees: [],
      skippedReexports: targetScope
        ? [{ worktreePath: targetScope.worktreePath, reason: "worktree_not_found" }]
        : [{ worktreePath: "", reason: "scope_not_found" }],
    };
  }
  let liveBound: BoundScopeResolution;
  try {
    liveBound = resolveBoundScope({
      cwd: targetScope.worktreePath,
      ...(homeDir !== undefined ? { homeDir } : {}),
    });
    if (liveBound.projectId !== expectedProjectId || liveBound.scopeId !== targetScope.scopeId) {
      return {
        reexportedWorktrees: [],
        skippedReexports: [{ worktreePath: targetScope.worktreePath, reason: "scope_binding_drifted" }],
      };
    }
  } catch {
    // Worktree exists on disk, but live scope resolution failed (e.g., checked out an
    // unregistered branch, detached HEAD, or different repo binding).
    return {
      reexportedWorktrees: [],
      skippedReexports: [{ worktreePath: targetScope.worktreePath, reason: "scope_binding_drifted" }],
    };
  }
  const indexPath = join(targetScope.worktreePath, ".agentcarry", "PROJECT_INDEX.md");
  if (reexportIndex !== true && !existsSync(indexPath)) {
    return { reexportedWorktrees: [], skippedReexports: [{ worktreePath: targetScope.worktreePath, reason: "index_not_present" }] };
  }
  try {
    // Reuse the verified liveBound snapshot directly so exportProjectIndex does not re-resolve.
    exportProjectIndex({ boundScope: liveBound });
    return { reexportedWorktrees: [targetScope.worktreePath], skippedReexports: [] };
  } catch (reErr) {
    return {
      reexportedWorktrees: [],
      skippedReexports: [{
        worktreePath: targetScope.worktreePath,
        reason: reErr instanceof Error ? reErr.message : String(reErr),
      }],
    };
  }
}

function resolveTargetScope(args: {
  readonly scopes: readonly ScopeRecord[];
  readonly preferredScopeId: string | null | undefined;
  readonly preferredWorktreePath?: string | undefined;
}): ScopeRecord | undefined {
  const { scopes, preferredScopeId, preferredWorktreePath } = args;
  if (preferredScopeId) {
    const exact = scopes.find((scope) => scope.scopeId === preferredScopeId);
    if (exact) return exact;
  }
  if (preferredWorktreePath) {
    const byPath = scopes.find((scope) => scope.worktreePath === preferredWorktreePath);
    if (byPath) return byPath;
  }
  return undefined;
}

function parseTicketReexportIndex(record: ApprovalRequestRecord): boolean | undefined {
  try {
    const parsed: unknown = JSON.parse(record.payloadJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const raw = (parsed as Record<string, unknown>).reexportIndex;
      if (typeof raw === "boolean") return raw;
    }
  } catch {
    // Malformed payload falls back to default (undefined) behavior.
  }
  return undefined;
}

function safeDecodePathSegment(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    return null;
  }
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;

  await new Promise<void>((resolveBody, rejectBody) => {
    const cleanup = (): void => {
      req.off("data", onData);
      req.off("end", onEnd);
      req.off("error", onError);
      req.off("aborted", onAborted);
    };
    const onData = (chunk: Buffer | string): void => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      totalBytes += buf.length;
      if (totalBytes > MAX_JSON_BODY_BYTES) {
        cleanup();
        // Pause rather than destroy so the server can flush a clean 413 + Connection: close
        // response instead of resetting the TCP socket with ECONNRESET.
        req.pause();
        rejectBody(new PayloadTooLargeError(MAX_JSON_BODY_BYTES));
        return;
      }
      chunks.push(buf);
    };
    const onEnd = (): void => {
      cleanup();
      resolveBody();
    };
    const onError = (err: Error): void => {
      cleanup();
      rejectBody(err);
    };
    const onAborted = (): void => {
      cleanup();
      rejectBody(new Error("Request body stream aborted"));
    };

    req.on("data", onData);
    req.on("end", onEnd);
    req.on("error", onError);
    req.on("aborted", onAborted);
  });

  const raw = Buffer.concat(chunks, totalBytes).toString("utf8").trim();
  if (!raw) {
    return {};
  }
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Request body must be a JSON object");
  }
  return parsed as Record<string, unknown>;
}

function listAllRegisteredProjects(homeDir?: string): UiProjectSummary[] {
  const acHome = resolveAgentCarryHome(homeDir);
  const projectsRoot = join(acHome, "projects");
  if (!existsSync(projectsRoot)) {
    return [];
  }
  const entries = readdirSync(projectsRoot, { withFileTypes: true }).sort((a, b) =>
    a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
  );
  const summaries: UiProjectSummary[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory() || !SAFE_PROJECT_ID_RE.test(entry.name)) {
      continue;
    }
    let db: ReturnType<typeof openNodeSqliteAdapter> | null = null;
    try {
      const dbPath = resolveProjectDbPath(entry.name, homeDir);
      if (!existsSync(dbPath)) {
        continue;
      }
      db = openNodeSqliteAdapter(dbPath, { readOnly: true });
      const store = new AgentCarryStore(db);
      const project = store.getProject(entry.name);
      if (!project) {
        continue;
      }
      const scopes = store.listScopes(project.projectId);
      let totalTasks = 0;
      let inProgress = 0;
      let ready = 0;
      let done = 0;
      for (const scope of scopes) {
        const tasks = store.listTasks(project.projectId, scope.scopeId);
        totalTasks += tasks.length;
        for (const t of tasks) {
          if (t.status === "in_progress") inProgress += 1;
          else if (t.status === "ready") ready += 1;
          else if (t.status === "done") done += 1;
        }
      }
      const memories = store.listMemoryEntries(project.projectId);
      const latestCapsule = store.getLatestCapsule(project.projectId);
      const pendingApprovalCount = store
        .listApprovalRequests(project.projectId)
        .filter((ticket) => ticket.effectiveState === "pending").length;
      summaries.push({
        projectId: project.projectId,
        slug: project.slug,
        workspaceId: project.workspaceId,
        canonicalRootPath: project.canonicalRootPath,
        state: project.state,
        tokenBudget: project.tokenBudget,
        revision: project.revision,
        scopeCount: scopes.length,
        taskCounts: { total: totalTasks, inProgress, ready, done },
        activeL1MemoryCount: memories.filter((m) => m.tier === "L1_HOT" && m.state === "active").length,
        proposedMemoryCount: memories.filter((m) => m.state === "proposed").length,
        quarantinedMemoryCount: memories.filter((m) => m.state === "quarantined").length,
        pendingApprovalCount,
        latestCapsuleState: latestCapsule?.state ?? null,
      });
    } catch {
      // Isolate unreadable, symlinked, or corrupted project directories cleanly.
    } finally {
      db?.close();
    }
  }
  return summaries;
}

function buildUiBoundScope(args: {
  readonly project: ProjectRecord;
  readonly scope: ScopeRecord | null;
  readonly dbPath: string;
}): BoundScopeResolution {
  const { project, scope, dbPath } = args;
  const worktreePath = scope?.worktreePath ?? project.canonicalRootPath;
  const cloneRootPath = scope?.cloneRootPath ?? project.canonicalRootPath;
  // Honor live manifest tokenBudget when available on disk (matching `ac prime` & `ac stats`),
  // falling back cleanly to the stored project.tokenBudget when the worktree is absent.
  let tokenBudget = project.tokenBudget;
  if (existsSync(worktreePath)) {
    try {
      const existing = readExistingManifest(worktreePath);
      if (existing && existing.manifest.projectId === project.projectId) {
        tokenBudget = existing.manifest.tokenBudget;
      }
    } catch {
      // Keep DB tokenBudget on unreadable/legacy manifest without mutating disk.
    }
  }
  return {
    projectId: project.projectId,
    slug: project.slug,
    tokenBudget,
    scopeId: scope?.scopeId ?? "ui_readonly_all_scopes",
    cloneInstanceId: scope?.cloneInstanceId ?? "ui_readonly_all_scopes",
    worktreeInstanceId: scope?.worktreeInstanceId ?? "ui_readonly_all_scopes",
    worktreePath,
    cloneRootPath,
    gitRef: scope?.gitRef ?? "HEAD",
    dbPath,
  };
}

function selectPreferredScope(args: {
  readonly projectId: string;
  readonly scopes: readonly ScopeRecord[];
  readonly preferredScopeId?: string;
  readonly preferredCwd?: string;
}): ScopeRecord | null {
  const { projectId, scopes, preferredScopeId, preferredCwd } = args;
  if (scopes.length === 0) {
    return null;
  }
  if (preferredScopeId !== undefined) {
    return scopes.find((s) => s.scopeId === preferredScopeId) ?? null;
  }
  if (preferredCwd) {
    try {
      // Strictly filesystem/Git read-only scope derivation matched directly against the
      // already-loaded `scopes` array — opens ZERO additional SQLite connections so the
      // entire HTTP request stays strictly within one BEGIN DEFERRED read snapshot.
      const git = resolveGitContext(preferredCwd);
      const manifest = readExistingManifest(git.worktreePath)?.manifest;
      if (manifest && manifest.projectId === projectId) {
        const instance = readLocalInstanceIdentity(git);
        if (instance) {
          const liveScopeId = deriveScopeId({
            projectId,
            cloneInstanceId: instance.cloneInstanceId,
            worktreeInstanceId: instance.worktreeInstanceId,
            cloneRootPath: git.cloneRootPath,
            worktreePath: git.worktreePath,
            gitRef: git.gitRef,
          });
          const exactMatch = scopes.find((s) => s.scopeId === liveScopeId);
          if (exactMatch) {
            return exactMatch;
          }
        }
      }
    } catch {
      // Fall back to direct worktreePath matching when preferredCwd is not a bound Git repo.
    }
    const cwdMatch = scopes.find((s) => s.worktreePath === preferredCwd);
    if (cwdMatch) {
      return cwdMatch;
    }
  }
  const existingOnDisk = scopes.find((s) => existsSync(s.worktreePath));
  return existingOnDisk ?? scopes[0] ?? null;
}

function loadProjectStats(args: {
  readonly projectId: string;
  readonly homeDir?: string;
  readonly preferredCwd?: string;
  readonly scopeId?: string;
  readonly allScopes?: boolean;
  readonly days?: number;
}): { readonly ok: true; readonly stats: ScopedStatsSummary } | { readonly ok: false; readonly status: number; readonly error: string } {
  const { projectId, homeDir, preferredCwd, scopeId, allScopes, days } = args;
  if (!SAFE_PROJECT_ID_RE.test(projectId)) {
    return { ok: false, status: 400, error: "Invalid or malformed projectId" };
  }
  let dbPath: string;
  try {
    dbPath = resolveProjectDbPath(projectId, homeDir);
  } catch {
    return { ok: false, status: 400, error: "Unsafe project DB path" };
  }
  if (!existsSync(dbPath)) {
    return { ok: false, status: 404, error: `Project not found: ${projectId}` };
  }
  const db = openNodeSqliteAdapter(dbPath, { readOnly: true });
  let inReadTx = false;
  try {
    db.exec("BEGIN DEFERRED");
    inReadTx = true;
    const store = new AgentCarryStore(db);
    const project = store.getProject(projectId);
    if (!project) {
      return { ok: false, status: 404, error: `Project not found: ${projectId}` };
    }
    const scopes = store.listScopes(projectId);
    const effectiveAllScopes = allScopes === true || scopes.length === 0;
    let chosenScope: ScopeRecord | null = null;
    if (!effectiveAllScopes) {
      chosenScope = selectPreferredScope({
        projectId,
        scopes,
        ...(scopeId !== undefined ? { preferredScopeId: scopeId } : {}),
        ...(preferredCwd !== undefined ? { preferredCwd } : {}),
      });
      if (scopeId !== undefined && !chosenScope) {
        return { ok: false, status: 404, error: `Scope not found in project: ${scopeId}` };
      }
    }
    const boundScope = buildUiBoundScope({
      project,
      scope: chosenScope,
      dbPath,
    });
    const stats = computeScopedStatsInReadTx(db, boundScope, {
      allScopes: effectiveAllScopes,
      ...(days !== undefined ? { days } : {}),
    });
    return { ok: true, stats };
  } catch (error) {
    if (error instanceof StoreError && error.code === "INVALID_STATS_WINDOW") {
      return { ok: false, status: 400, error: error.message };
    }
    return {
      ok: false,
      status: 500,
      error: error instanceof Error ? error.message : String(error),
    };
  } finally {
    if (inReadTx) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback errors on read-only snapshot close.
      }
    }
    db.close();
  }
}

function loadProjectDetail(
  projectId: string,
  homeDir?: string,
  preferredCwd?: string,
): UiProjectDetail | null {
  if (!SAFE_PROJECT_ID_RE.test(projectId)) {
    return null;
  }
  let dbPath: string;
  try {
    dbPath = resolveProjectDbPath(projectId, homeDir);
  } catch {
    return null;
  }
  if (!existsSync(dbPath)) {
    return null;
  }
  const db = openNodeSqliteAdapter(dbPath, { readOnly: true });
  let inReadTx = false;
  try {
    db.exec("BEGIN DEFERRED");
    inReadTx = true;
    const store = new AgentCarryStore(db);
    const project = store.getProject(projectId);
    if (!project) {
      return null;
    }
    const scopes = store.listScopes(projectId);
    const tasks: TaskRecord[] = [];
    for (const scope of scopes) {
      tasks.push(...store.listTasks(projectId, scope.scopeId));
    }
    const safeTasks = sanitizeHistoryRecord(tasks);
    const safeMemories = sanitizeHistoryRecord(store.listMemoryEntries(projectId));
    const safeCapsules = sanitizeHistoryRecord(store.listCapsules(projectId));
    const safeAuditEvents = sanitizeHistoryRecord(
      store.listAuditEvents(projectId, undefined, undefined, { limit: 50, order: "desc" }),
    );
    // Same single read snapshot; defensive secret redaction prevents corrupted DB rows from leaking.
    const pendingApprovals: UiApprovalRequestRecord[] = store
      .listApprovalRequests(projectId)
      .filter((ticket) => ticket.effectiveState === "pending")
      .map((ticket) => {
        const secretRedacted = approvalRecordContainsSecret(ticket);
        return {
          ...redactApprovalRecordForRead(ticket),
          secretRedacted,
        };
      });

    let stats: ScopedStatsSummary | null = null;
    try {
      const chosenScope = selectPreferredScope({
        projectId,
        scopes,
        ...(preferredCwd !== undefined ? { preferredCwd } : {}),
      });
      const boundScope = buildUiBoundScope({ project, scope: chosenScope, dbPath });
      stats = computeScopedStatsInReadTx(db, boundScope, {
        allScopes: chosenScope === null,
      });
    } catch {
      stats = null;
    }

    return {
      project,
      scopes,
      tasks: safeTasks,
      memories: safeMemories,
      capsules: safeCapsules,
      auditEvents: safeAuditEvents,
      pendingApprovals,
      stats,
    };
  } finally {
    if (inReadTx) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback errors on read-only snapshot close.
      }
    }
    db.close();
  }
}

/**
 * Starts the local-only AgentCarry governance Web UI on 127.0.0.1 (AC-010).
 * Defaults to strict read-only mode. When `enableApprovals: true`, POST endpoints
 * require BOTH the per-session CSRF token AND an out-of-band `approvalSecret`
 * (never served in HTML), plus exact `confirmPhrase === "APPROVE"` and snapshot locks.
 */
export async function startLocalUiServer(
  options: StartLocalUiServerOptions = {},
): Promise<LocalUiServerHandle> {
  const requestedPort = options.port ?? DEFAULT_UI_PORT;
  const effectiveCwd = options.cwd ?? process.cwd();
  const allowPortFallback =
    options.fallbackOnPortInUse ?? (options.port === undefined);
  const approvalsEnabled = options.enableApprovals === true;
  const sessionToken = randomBytes(32).toString("hex");
  const approvalSecret = approvalsEnabled
    ? (options.approvalSecret?.trim() || randomBytes(24).toString("hex"))
    : null;
  const html = renderLocalUiHtml(sessionToken, approvalsEnabled);
  const humanUiActor: ActorContext = {
    actorType: "human",
    actorId: "human:web-ui",
    sourceOrigin: "web_ui:local_out_of_band_approved",
  };

  let boundPort = requestedPort;

  const server = createServer((req, res) => {
    void (async () => {
      try {
        const method = req.method ?? "GET";
        const hasUnreadBodyRisk = method !== "GET" && method !== "HEAD";
        if (!isAllowedHostHeader(getSingleHeaderValue(req.headers.host), boundPort)) {
          sendJson(res, 403, { error: "Forbidden Host header (DNS rebinding protection)" }, hasUnreadBodyRisk);
          return;
        }

        const parsedUrl = new URL(req.url ?? "/", `http://${LOOPBACK_HOST}:${boundPort}`);
        const pathname = parsedUrl.pathname;

        if (method === "GET" && pathname === "/") {
          sendHtml(res, html);
          return;
        }

        if (method === "GET" && pathname === "/api/projects") {
          sendJson(res, 200, { projects: listAllRegisteredProjects(options.homeDir) });
          return;
        }

        if (method === "GET" && pathname === "/api/doctor") {
          const report = runDoctor({
            cwd: effectiveCwd,
            ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
            skipDefaultGlobalConfigs: true,
          });
          sendJson(res, 200, report);
          return;
        }

        const detailMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);
        if (method === "GET" && detailMatch) {
          const projectId = safeDecodePathSegment(detailMatch[1]!);
          if (!projectId) {
            sendJson(res, 400, { error: "Malformed URL encoding in projectId" });
            return;
          }
          const detail = loadProjectDetail(projectId, options.homeDir, effectiveCwd);
          if (!detail) {
            sendJson(res, 404, { error: `Project not found: ${projectId}` });
            return;
          }
          sendJson(res, 200, detail);
          return;
        }

        const statsMatch = /^\/api\/projects\/([^/]+)\/stats$/.exec(pathname);
        if (method === "GET" && statsMatch) {
          const projectId = safeDecodePathSegment(statsMatch[1]!);
          if (!projectId) {
            sendJson(res, 400, { error: "Malformed URL encoding in projectId" });
            return;
          }
          const allScopesParam = parsedUrl.searchParams.get("allScopes");
          const allScopes = allScopesParam === "1" || allScopesParam === "true";
          const rawScopeId = parsedUrl.searchParams.get("scopeId");
          const scopeId =
            rawScopeId !== null && rawScopeId.trim().length > 0 ? rawScopeId.trim() : undefined;
          if (allScopes && scopeId !== undefined) {
            sendJson(res, 400, { error: "allScopes=1 cannot be combined with scopeId" });
            return;
          }
          const rawDays = parsedUrl.searchParams.get("days");
          let days: number | undefined;
          if (rawDays !== null && rawDays.trim().length > 0) {
            if (!/^\d+$/.test(rawDays.trim())) {
              sendJson(res, 400, { error: "days must be a positive integer" });
              return;
            }
            days = Number.parseInt(rawDays.trim(), 10);
          }
          const statsRes = loadProjectStats({
            projectId,
            ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
            preferredCwd: effectiveCwd,
            ...(scopeId !== undefined ? { scopeId } : {}),
            allScopes,
            ...(days !== undefined ? { days } : {}),
          });
          if (!statsRes.ok) {
            sendJson(res, statsRes.status, { error: statsRes.error });
            return;
          }
          sendJson(res, 200, statsRes.stats);
          return;
        }

        const actionMatch = /^\/api\/projects\/([^/]+)\/memory\/(promote|quarantine)$/.exec(pathname);
        if (method === "POST" && actionMatch) {
          const gate = checkApprovalPostGate({ approvalsEnabled, approvalSecret, req, boundPort, sessionToken });
          if (!gate.ok) {
            sendJson(res, gate.status, { error: gate.error }, true);
            return;
          }

          const projectId = safeDecodePathSegment(actionMatch[1]!);
          if (!projectId || !SAFE_PROJECT_ID_RE.test(projectId)) {
            sendJson(res, 400, { error: "Invalid or malformed projectId" }, true);
            return;
          }
          const action = actionMatch[2]!;
          let dbPath: string;
          try {
            dbPath = resolveProjectDbPath(projectId, options.homeDir);
          } catch {
            sendJson(res, 400, { error: "Unsafe project DB path" }, true);
            return;
          }
          if (!existsSync(dbPath)) {
            sendJson(res, 404, { error: `Project not found: ${projectId}` }, true);
            return;
          }

          let body: Record<string, unknown>;
          try {
            body = await readJsonBody(req);
          } catch (error) {
            if (error instanceof PayloadTooLargeError) {
              sendJson(res, 413, { error: error.message }, true);
              return;
            }
            sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) }, true);
            return;
          }

          // `confirmed: true` is emitted by the inline approval dialog (M1); the legacy exact
          // phrase stays accepted so older clients and tests keep working. Anything else is refused.
          if (body.confirmed !== true && body.confirmPhrase !== "APPROVE") {
            sendJson(res, 403, {
              error: "Human confirmation required: confirm the inline dialog (confirmed: true).",
            });
            return;
          }
          const entryId = typeof body.entryId === "string" ? body.entryId.trim() : "";
          const expectedRevision =
            typeof body.expectedRevision === "number" && Number.isInteger(body.expectedRevision)
              ? body.expectedRevision
              : NaN;
          const expectedContentHash =
            typeof body.expectedContentHash === "string" ? body.expectedContentHash.trim() : "";

          if (!entryId || !Number.isFinite(expectedRevision) || !expectedContentHash) {
            sendJson(res, 400, {
              error: "entryId, integer expectedRevision, and expectedContentHash are required",
            });
            return;
          }

          const db = openNodeSqliteAdapter(dbPath);
          try {
            runMigrations(db);
            const store = new AgentCarryStore(db);
            const project = store.getProject(projectId);
            const scopes = store.listScopes(projectId);
            if (action === "promote") {
              const existingEntry = store.getMemoryEntry(projectId, entryId);
              const isScopedL2 = (existingEntry?.pathGlobs.length ?? 0) > 0;
              const replaceEntryIds = Array.isArray(body.replaceEntryIds)
                ? body.replaceEntryIds.filter((x): x is string => typeof x === "string")
                : undefined;
              if (isScopedL2 && replaceEntryIds && replaceEntryIds.length > 0) {
                sendJson(res, 400, {
                  error: {
                    code: "UI_REPLACEMENT_UNSUPPORTED",
                    message:
                      'Web UI does not support zero-sum replacement for scoped L2 rules; use CLI "ac memory promote --replace <id> --human-approved-policy".',
                  },
                });
                return;
              }
              let reservedPrimeBaseTokens: number | undefined;
              if (!isScopedL2 && project && scopes.length > 0) {
                const maxOverhead = Math.max(
                  ...scopes.map((s) =>
                    estimatePrimeBaseOverheadTokens({
                      project,
                      scope: s,
                    }),
                  ),
                );
                reservedPrimeBaseTokens = maxOverhead;
              }
              const result = store.promoteMemoryEntry({
                projectId,
                entryId,
                expectedRevision,
                expectedContentHash,
                ...(replaceEntryIds && replaceEntryIds.length > 0 ? { replaceEntryIds } : {}),
                ...(reservedPrimeBaseTokens !== undefined ? { reservedPrimeBaseTokens } : {}),
                actor: humanUiActor,
              });
              sendJson(res, 200, result);
            } else {
              const reason =
                typeof body.reason === "string" && body.reason.trim().length > 0
                  ? body.reason.trim()
                  : "Quarantined via local Web UI";
              const result = store.quarantineMemoryEntry({
                projectId,
                entryId,
                expectedRevision,
                expectedContentHash,
                reason,
                actor: humanUiActor,
              });
              // Re-export only the target bound worktree, honoring tri-state reexportIndex semantics.
              const targetScope = resolveTargetScope({
                scopes,
                preferredScopeId: result.record.scopeId,
                preferredWorktreePath: effectiveCwd,
              });
              const reexportIndex =
                typeof body.reexportIndex === "boolean" ? body.reexportIndex : undefined;
              const reexport = reexportProjectIndexForTarget(
                targetScope,
                options.homeDir,
                reexportIndex,
                projectId,
              );
              sendJson(res, 200, { ...result, ...reexport });
            }
          } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            if (error instanceof EntityNotFoundError) {
              sendJson(res, 404, { error: msg });
            } else if (error instanceof SecurityGateError) {
              sendJson(res, 403, { error: msg });
            } else if (error instanceof RevisionConflictError || error instanceof StoreError) {
              const userMessage =
                error instanceof StoreError && error.code === "L2_ZERO_SUM_REPLACEMENT_REQUIRED"
                  ? `Scoped L2_WARM budget reached. Use CLI: ac memory promote ${entryId} --replace <oldEntryId> --human-approved-policy`
                  : msg;
              sendJson(res, 409, { error: userMessage });
            } else {
              sendJson(res, 500, { error: msg });
            }
          } finally {
            db.close();
          }
          return;
        }

        // M1 ticket queue: approve (atomic execute) / reject a pending human-approval ticket.
        const ticketMatch = /^\/api\/projects\/([^/]+)\/approvals\/([^/]+)\/(approve|reject)$/.exec(pathname);
        if (method === "POST" && ticketMatch) {
          const gate = checkApprovalPostGate({ approvalsEnabled, approvalSecret, req, boundPort, sessionToken });
          if (!gate.ok) {
            sendJson(res, gate.status, { error: gate.error }, true);
            return;
          }
          const projectId = safeDecodePathSegment(ticketMatch[1]!);
          const requestId = safeDecodePathSegment(ticketMatch[2]!);
          if (
            !projectId ||
            !SAFE_PROJECT_ID_RE.test(projectId) ||
            !requestId ||
            requestId.length === 0 ||
            requestId.length > 128
          ) {
            sendJson(res, 400, { error: "Invalid or malformed projectId / requestId" }, true);
            return;
          }
          const decision = ticketMatch[3] as "approve" | "reject";
          let dbPath: string;
          try {
            dbPath = resolveProjectDbPath(projectId, options.homeDir);
          } catch {
            sendJson(res, 400, { error: "Unsafe project DB path" }, true);
            return;
          }
          if (!existsSync(dbPath)) {
            sendJson(res, 404, { error: `Project not found: ${projectId}` }, true);
            return;
          }

          let body: Record<string, unknown>;
          try {
            body = await readJsonBody(req);
          } catch (error) {
            if (error instanceof PayloadTooLargeError) {
              sendJson(res, 413, { error: error.message }, true);
              return;
            }
            sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) }, true);
            return;
          }

          const expectedRevision =
            typeof body.expectedRevision === "number" &&
            Number.isInteger(body.expectedRevision) &&
            body.expectedRevision >= 1
              ? body.expectedRevision
              : NaN;
          const actionHash = typeof body.actionHash === "string" ? body.actionHash.trim() : "";
          const reason =
            typeof body.reason === "string" && body.reason.trim().length > 0
              ? body.reason.trim()
              : undefined;
          if (!Number.isFinite(expectedRevision) || !actionHash) {
            sendJson(res, 400, { error: "integer expectedRevision and actionHash are required" });
            return;
          }
          if (body.confirmed !== true) {
            sendJson(res, 403, {
              error: `Human confirmation required: confirmed must be true (${decision}).`,
            });
            return;
          }

          const db = openNodeSqliteAdapter(dbPath);
          try {
            runMigrations(db);
            const store = new AgentCarryStore(db);
            const result: ApprovalResolutionResult = store.resolveApprovalRequest({
              projectId,
              idOrShortCode: requestId,
              expectedRevision,
              actionHash,
              decision,
              actor: humanUiActor,
              resolvedVia: "web_ui:local",
              ...(reason !== undefined ? { note: reason } : {}),
            });
            const safeRecord = redactApprovalRecordForRead(result.record);
            const response: Record<string, unknown> = {
              ticket: {
                ...safeRecord,
                secretRedacted: approvalRecordContainsSecret(result.record),
              },
              result: { decision: result.decision, execution: result.execution ?? null, eventId: result.eventId },
            };
            if (
              result.execution?.kind === "memory" &&
              (result.record.action === "memory.quarantine.l1_active" ||
                result.record.action === "memory.retire.active")
            ) {
              const targetScope = resolveTargetScope({
                scopes: store.listScopes(projectId),
                preferredScopeId: result.record.scopeId,
              });
              Object.assign(
                response,
                reexportProjectIndexForTarget(
                  targetScope,
                  options.homeDir,
                  parseTicketReexportIndex(result.record),
                  projectId,
                ),
              );
            }
            sendJson(res, 200, response);
          } catch (error) {
            const rawMsg = error instanceof Error ? error.message : String(error);
            const msg =
              scanTextForSecrets(rawMsg).length > 0
                ? "[REDACTED: error details contained secret-like content]"
                : rawMsg;
            const code = (error as { code?: unknown } | null)?.code;
            if (error instanceof EntityNotFoundError) {
              sendJson(res, 404, { error: msg });
            } else if (code === "APPROVAL_HASH_MISMATCH" || error instanceof SecurityGateError) {
              sendJson(res, 403, { error: msg, code: typeof code === "string" ? code : "FORBIDDEN" });
            } else if (
              error instanceof RevisionConflictError ||
              error instanceof StoreError ||
              error instanceof VerificationGateError ||
              (typeof code === "string" && VERIFICATION_GATE_ERROR_CODES.has(code as never))
            ) {
              // Covers APPROVAL_EXPIRED, replay after resolve, closure drift, and concurrent approval races.
              sendJson(res, 409, { error: msg, code: typeof code === "string" ? code : "REVISION_CONFLICT" });
            } else {
              sendJson(res, 500, { error: msg });
            }
          } finally {
            db.close();
          }
          return;
        }

        sendJson(res, 404, { error: "Not found" }, hasUnreadBodyRisk);
      } catch (error) {
        sendJson(
          res,
          500,
          { error: error instanceof Error ? error.message : "Internal server error" },
          true,
        );
      }
    })();
  });

  server.requestTimeout = 15_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  const tryListen = (portToTry: number): Promise<number> =>
    new Promise<number>((resolvePromise, rejectPromise) => {
      server.once("error", rejectPromise);
      server.listen(portToTry, LOOPBACK_HOST, () => {
        server.off("error", rejectPromise);
        const addr = server.address() as AddressInfo;
        resolvePromise(addr.port);
      });
    });

  let portFallbackFrom: number | undefined;
  if (!allowPortFallback || requestedPort === 0) {
    boundPort = await tryListen(requestedPort);
  } else {
    let listenedPort: number | null = null;
    for (let offset = 0; offset <= MAX_PORT_FALLBACK_ATTEMPTS; offset += 1) {
      const candidate = requestedPort + offset;
      if (candidate > 65535) {
        break;
      }
      try {
        listenedPort = await tryListen(candidate);
        if (offset > 0) {
          portFallbackFrom = requestedPort;
        }
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException | undefined)?.code;
        if (code !== "EADDRINUSE") {
          throw error;
        }
      }
    }
    if (listenedPort === null) {
      listenedPort = await tryListen(0);
      portFallbackFrom = requestedPort;
    }
    boundPort = listenedPort;
  }

  return {
    server,
    host: LOOPBACK_HOST,
    port: boundPort,
    ...(portFallbackFrom !== undefined ? { portFallbackFrom } : {}),
    url: `http://${LOOPBACK_HOST}:${boundPort}/`,
    sessionToken,
    approvalsEnabled,
    approvalSecret,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.closeIdleConnections?.();
        server.close((err) => {
          if (err) rejectClose(err);
          else resolveClose();
        });
        server.closeAllConnections?.();
      }),
  };
}
