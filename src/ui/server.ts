import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";

import {
  AgentCarryStore,
  openNodeSqliteAdapter,
  resolveAgentCarryHome,
  resolveProjectDbPath,
  runDoctor,
  type ActorContext,
  type AuditEventRecord,
  type CapsuleRecord,
  type MemoryEntryRecord,
  type ProjectRecord,
  type ScopeRecord,
  type TaskRecord,
} from "../core/index.js";
import { renderLocalUiHtml } from "./html.js";

export const DEFAULT_UI_PORT = 47821;
const LOOPBACK_HOST = "127.0.0.1";
const MAX_JSON_BODY_BYTES = 64 * 1024;
const SAFE_PROJECT_ID_RE = /^[a-zA-Z0-9_-]{3,128}$/;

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
  readonly latestCapsuleState: CapsuleRecord["state"] | null;
}

export interface UiProjectDetail {
  readonly project: ProjectRecord;
  readonly scopes: readonly ScopeRecord[];
  readonly tasks: readonly TaskRecord[];
  readonly memories: readonly MemoryEntryRecord[];
  readonly capsules: readonly CapsuleRecord[];
  readonly auditEvents: readonly AuditEventRecord[];
}

export interface StartLocalUiServerOptions {
  readonly port?: number;
  readonly homeDir?: string;
  readonly cwd?: string;
}

export interface LocalUiServerHandle {
  readonly server: Server;
  readonly host: string;
  readonly port: number;
  readonly url: string;
  readonly sessionToken: string;
  close(): Promise<void>;
}

function sendJson(res: ServerResponse, statusCode: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
  });
  res.end(body);
}

function sendHtml(res: ServerResponse, html: string): void {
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

function isAllowedOriginHeader(originHeader: string | undefined, port: number): boolean {
  if (!originHeader) {
    return true;
  }
  const normalized = originHeader.trim().toLowerCase();
  return normalized === `http://127.0.0.1:${port}` || normalized === `http://localhost:${port}`;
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

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalBytes += buf.length;
    if (totalBytes > MAX_JSON_BODY_BYTES) {
      throw new Error(`Request body exceeds ${MAX_JSON_BODY_BYTES} bytes`);
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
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
    const dbPath = resolveProjectDbPath(entry.name, homeDir);
    if (!existsSync(dbPath)) {
      continue;
    }
    const db = openNodeSqliteAdapter(dbPath);
    try {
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
        latestCapsuleState: latestCapsule?.state ?? null,
      });
    } catch {
      // Skip unreadable or non-project directories safely.
    } finally {
      db.close();
    }
  }
  return summaries;
}

function loadProjectDetail(projectId: string, homeDir?: string): UiProjectDetail | null {
  if (!SAFE_PROJECT_ID_RE.test(projectId)) {
    return null;
  }
  const dbPath = resolveProjectDbPath(projectId, homeDir);
  if (!existsSync(dbPath)) {
    return null;
  }
  const db = openNodeSqliteAdapter(dbPath);
  try {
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
    const memories = store.listMemoryEntries(projectId);
    const capsules = store.listCapsules(projectId);
    const auditEvents = store.listAuditEvents(projectId).slice(-50).reverse();
    return { project, scopes, tasks, memories, capsules, auditEvents };
  } finally {
    db.close();
  }
}

/**
 * Starts the local-only AgentCarry governance Web UI on 127.0.0.1 (AC-010).
 * Enforces Host header check, per-session CSRF token, snapshot-locked approvals,
 * and channel-agnostic human confirmation ("APPROVE").
 */
export async function startLocalUiServer(
  options: StartLocalUiServerOptions = {},
): Promise<LocalUiServerHandle> {
  const requestedPort = options.port ?? DEFAULT_UI_PORT;
  const sessionToken = randomBytes(32).toString("hex");
  const html = renderLocalUiHtml(sessionToken);
  const humanUiActor: ActorContext = {
    actorType: "human",
    actorId: "human:web-ui",
    sourceOrigin: "web_ui:local_approved",
  };

  let boundPort = requestedPort;

  const server = createServer((req, res) => {
    void (async () => {
      if (!isAllowedHostHeader(req.headers.host, boundPort)) {
        sendJson(res, 403, { error: "Forbidden Host header (DNS rebinding protection)" });
        return;
      }

      const method = req.method ?? "GET";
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
          ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
          ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
          skipDefaultGlobalConfigs: true,
        });
        sendJson(res, 200, report);
        return;
      }

      const detailMatch = /^\/api\/projects\/([^/]+)$/.exec(pathname);
      if (method === "GET" && detailMatch) {
        const projectId = decodeURIComponent(detailMatch[1]!);
        const detail = loadProjectDetail(projectId, options.homeDir);
        if (!detail) {
          sendJson(res, 404, { error: `Project not found: ${projectId}` });
          return;
        }
        sendJson(res, 200, detail);
        return;
      }

      const actionMatch = /^\/api\/projects\/([^/]+)\/memory\/(promote|quarantine)$/.exec(pathname);
      if (method === "POST" && actionMatch) {
        if (!isAllowedOriginHeader(req.headers.origin, boundPort)) {
          sendJson(res, 403, { error: "Forbidden Origin header" });
          return;
        }
        const providedToken = Array.isArray(req.headers["x-agentcarry-token"])
          ? req.headers["x-agentcarry-token"][0]
          : req.headers["x-agentcarry-token"];
        if (!tokensEqualConstantTime(providedToken, sessionToken)) {
          sendJson(res, 403, { error: "Missing or invalid X-AgentCarry-Token" });
          return;
        }

        const projectId = decodeURIComponent(actionMatch[1]!);
        const action = actionMatch[2]!;
        if (!SAFE_PROJECT_ID_RE.test(projectId)) {
          sendJson(res, 400, { error: "Invalid projectId format" });
          return;
        }
        const dbPath = resolveProjectDbPath(projectId, options.homeDir);
        if (!existsSync(dbPath)) {
          sendJson(res, 404, { error: `Project not found: ${projectId}` });
          return;
        }

        let body: Record<string, unknown>;
        try {
          body = await readJsonBody(req);
        } catch (error) {
          sendJson(res, 400, { error: error instanceof Error ? error.message : String(error) });
          return;
        }

        if (body.confirmPhrase !== "APPROVE") {
          sendJson(res, 403, {
            error: 'Human confirmation required: confirmPhrase must equal exact word "APPROVE".',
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
          const store = new AgentCarryStore(db);
          if (action === "promote") {
            const replaceEntryIds = Array.isArray(body.replaceEntryIds)
              ? body.replaceEntryIds.filter((x): x is string => typeof x === "string")
              : undefined;
            const result = store.promoteMemoryEntry({
              projectId,
              entryId,
              expectedRevision,
              expectedContentHash,
              ...(replaceEntryIds && replaceEntryIds.length > 0 ? { replaceEntryIds } : {}),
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
            sendJson(res, 200, result);
          }
        } catch (error) {
          sendJson(res, 409, { error: error instanceof Error ? error.message : String(error) });
        } finally {
          db.close();
        }
        return;
      }

      sendJson(res, 404, { error: "Not found" });
    })();
  });

  await new Promise<void>((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(requestedPort, LOOPBACK_HOST, () => {
      server.off("error", rejectPromise);
      const addr = server.address() as AddressInfo;
      boundPort = addr.port;
      resolvePromise();
    });
  });

  return {
    server,
    host: LOOPBACK_HOST,
    port: boundPort,
    url: `http://${LOOPBACK_HOST}:${boundPort}/`,
    sessionToken,
    close: () =>
      new Promise<void>((resolveClose, rejectClose) => {
        server.close((err) => {
          if (err) rejectClose(err);
          else resolveClose();
        });
      }),
  };
}
