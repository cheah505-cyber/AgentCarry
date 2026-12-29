import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  APPROVAL_ACTIONS,
  AgentCarryStore,
  CORE_MIGRATIONS,
  DEFAULT_APPROVAL_TTL_MS,
  MAX_APPROVAL_TTL_MS,
  RevisionConflictError,
  SCHEMA_VERSION,
  StoreError,
  addScopedMemory,
  addScopedTask,
  computeApprovalActionHash,
  computeManifestClosurePolicyDigest,
  exportProjectIndex,
  initProject,
  isShortApprovalCode,
  listScopedTasks,
  openNodeSqliteAdapter,
  primeScope,
  readExistingManifest,
  resolveBoundScope,
  runMigrations,
  showScopedMemory,
  showScopedTask,
  type ActorContext,
  type ApprovalRequestRecord,
} from "../dist/core/index.js";
import {
  DIALOG_SPAWN_OPTIONS,
  buildDialogArgs,
  buildDialogText,
  detectDialogBackend,
  evaluateDialogResult,
} from "../dist/cli/approval-dialog.js";
import { startLocalUiServer, type UiProjectDetail } from "../dist/ui/server.js";
import { renderLocalUiHtml } from "../dist/ui/html.js";
import { SecurityGateError } from "../dist/security/index.js";

const CLI_ACTOR: ActorContext = {
  actorType: "cli_unverified",
  actorId: "cli:tester",
  sourceOrigin: "cli:v160-m1-test",
};
const HUMAN_ACTOR: ActorContext = {
  actorType: "human",
  actorId: "human:tester",
  sourceOrigin: "test:v160-m1",
};

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "AC M1 Tester"]);
  runGit(repoDir, ["config", "user.email", "m1@example.local"]);
  writeFileSync(join(repoDir, "README.md"), "# M1\n", "utf8");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-q", "-m", "chore: init"]);
}

function createCliIo(overrides: Partial<CliIo> = {}): {
  readonly io: CliIo;
  readonly out: () => string;
  readonly err: () => string;
} {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: (chunk: string) => {
        stdout += chunk;
      },
      stderr: (chunk: string) => {
        stderr += chunk;
      },
      isInteractiveTty: false,
      ...overrides,
    },
    out: () => stdout,
    err: () => stderr,
  };
}

function scopeArgs(repoDir: string, homeDir: string): string[] {
  return ["--cwd", repoDir, "--home", homeDir];
}

function extractCode(stderrText: string): string {
  const match = /PENDING_HUMAN_APPROVAL \(code=([A-Z2-9]{6}), expires=5m\)/.exec(stderrText);
  assert.ok(match, `expected PENDING_HUMAN_APPROVAL in stderr:\n${stderrText}`);
  return match[1]!;
}

function runNodeProcess(
  args: readonly string[],
  options: { readonly cwd: string; readonly timeoutMs?: number },
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const entry = fileURLToPath(new URL("../dist/cli/index.js", import.meta.url));
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [entry, ...args], {
      cwd: options.cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      rejectPromise(new Error(`process timed out: ${args.join(" ")}\nstdout=${stdout}\nstderr=${stderr}`));
    }, options.timeoutMs ?? 15_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolvePromise({ code, stdout, stderr });
    });
  });
}

function startNodeProcess(
  args: readonly string[],
  options: { readonly cwd: string },
): { readonly child: ReturnType<typeof spawn>; readonly stdout: () => string; readonly stderr: () => string; readonly waitFor: (needle: string) => Promise<void> } {
  const entry = fileURLToPath(new URL("../dist/cli/index.js", import.meta.url));
  const child = spawn(process.execPath, [entry, ...args], {
    cwd: options.cwd,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => {
    stdout += chunk.toString("utf8");
  });
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  const waitFor = (needle: string): Promise<void> =>
    new Promise((resolvePromise, rejectPromise) => {
      const deadline = Date.now() + 10_000;
      const check = (): void => {
        if (stdout.includes(needle) || stderr.includes(needle)) {
          resolvePromise();
          return;
        }
        if (Date.now() > deadline) {
          rejectPromise(new Error(`timed out waiting for ${needle}\nstdout=${stdout}\nstderr=${stderr}`));
          return;
        }
        setTimeout(check, 25);
      };
      check();
    });
  return { child, stdout: () => stdout, stderr: () => stderr, waitFor };
}

function openWritableStore(repoDir: string, homeDir: string): {
  readonly db: ReturnType<typeof openNodeSqliteAdapter>;
  readonly store: AgentCarryStore;
  readonly bound: ReturnType<typeof resolveBoundScope>;
} {
  const bound = resolveBoundScope({ cwd: repoDir, homeDir });
  const db = openNodeSqliteAdapter(bound.dbPath);
  runMigrations(db);
  return { db, store: new AgentCarryStore(db), bound };
}

function listTicketsAll(repoDir: string, homeDir: string): ApprovalRequestRecord[] {
  const bound = resolveBoundScope({ cwd: repoDir, homeDir });
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    return new AgentCarryStore(db).listApprovalRequests(bound.projectId, { all: true });
  } finally {
    db.close();
  }
}

function snapshotDb(dbPath: string): Record<string, unknown> {
  const db = openNodeSqliteAdapter(dbPath, { readOnly: true });
  try {
    const tables = db
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .map((row) => row.name);
    const counts: Record<string, number> = {};
    for (const table of tables) {
      counts[table] = db.get<{ c: number }>(`SELECT COUNT(*) AS c FROM "${table}"`)?.c ?? 0;
    }
    return {
      schemaVersion: db.get<{ v: number }>("SELECT MAX(version) AS v FROM schema_migrations")?.v ?? 0,
      counts,
      maxAuditSeq: db.get<{ s: number | null }>("SELECT MAX(seq) AS s FROM audit_events")?.s ?? 0,
    };
  } finally {
    db.close();
  }
}

async function rawHttpRequest(args: {
  readonly port: number;
  readonly method: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly body?: string;
}): Promise<{ status: number; body: string }> {
  const { request } = await import("node:http");
  return new Promise((resolvePromise, rejectPromise) => {
    const req = request(
      { hostname: "127.0.0.1", port: args.port, method: args.method, path: args.path, headers: args.headers },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => resolvePromise({ status: res.statusCode ?? 0, body: data }));
      },
    );
    req.on("error", rejectPromise);
    if (args.body) req.write(args.body);
    req.end();
  });
}

function addProposedL1(repoDir: string, homeDir: string, entryId: string): string {
  const result = addScopedMemory({
    cwd: repoDir,
    homeDir,
    entryId,
    tier: "L1_HOT",
    category: "convention",
    title: "Keep approval tickets short-lived",
    body: "Pending human-approval tickets must expire and bind an action hash.",
    originWhy: "M1 decision 2 requires 5-minute tickets (task:M1)",
    triggerCond: "When editing the approval queue",
    proposeOnly: true,
    actor: CLI_ACTOR,
  });
  assert.equal(result.record.state, "proposed");
  return result.record.entryId;
}

describe("v1.6 M1: approval ticket queue (Schema v9, ac approve / ac approvals, Web UI, Linux dialog)", () => {
  it("migrates v8 -> v9 losslessly, keeps audit_events append-only with the approval entity, and reads v8 DBs without writing", async () => {
    const root = createTempDir("agentcarry-m1-v8-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const init = initProject({ cwd: repoDir, homeDir, slug: "m1-legacy-v8" });
      const bound = resolveBoundScope({ cwd: repoDir, homeDir });

      // Rebuild the project DB strictly at Schema v8 with real business + audit rows.
      rmSync(bound.dbPath, { force: true });
      const v8Db = openNodeSqliteAdapter(bound.dbPath);
      try {
        const v8 = runMigrations(v8Db, CORE_MIGRATIONS.filter((m) => m.version <= 8));
        assert.deepEqual(v8.appliedVersions, [1, 2, 3, 4, 5, 6, 7, 8]);
        const now = "2026-12-20T00:00:00.000Z";
        v8Db.run(
          `INSERT INTO projects (project_id, workspace_id, slug, canonical_root_path, state, token_budget, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, 'ACTIVE', 2400, 1, 8, 'h_proj_v8', ?, ?)`,
          [bound.projectId, bound.slug, bound.cloneRootPath, now, now],
        );
        v8Db.run(
          `INSERT INTO scopes (scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id, clone_root_path, worktree_path, git_ref, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, ?, ?, ?, ?, 1, 8, 'h_scope_v8', ?, ?)`,
          [bound.scopeId, bound.projectId, bound.cloneInstanceId, bound.worktreeInstanceId, bound.cloneRootPath, bound.worktreePath, bound.gitRef, now, now],
        );
        v8Db.run(
          `INSERT INTO tasks (task_id, workspace_id, project_id, scope_id, title, status, priority, revision, schema_version, content_hash, created_at, updated_at)
           VALUES ('T-V8', 'local-default', ?, ?, 'Legacy v8 task', 'ready', 'P1', 1, 8, 'h_task_v8', ?, ?)`,
          [bound.projectId, bound.scopeId, now, now],
        );
        v8Db.run(
          `INSERT INTO audit_events (event_id, workspace_id, project_id, scope_id, entity_type, entity_id, entity_revision, event_type, actor_type, actor_id, source_origin, schema_version, payload_json, content_hash, created_at)
           VALUES ('evt-v8', 'local-default', ?, ?, 'task', 'T-V8', 1, 'task.created', 'human', 'human:x', 'cli', 8, '{}', 'h_evt_v8', ?)`,
          [bound.projectId, bound.scopeId, now],
        );
      } finally {
        v8Db.close();
      }
      const before = snapshotDb(bound.dbPath);

      // A. Read-only paths on a v8 DB: repository, ac prime, and ac ui GET never write or throw.
      const roDb = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      try {
        const roStore = new AgentCarryStore(roDb);
        assert.deepEqual(roStore.listApprovalRequests(bound.projectId), []);
        assert.equal(roStore.listApprovalRequests(bound.projectId, { all: true }).length, 0);
        assert.equal(roStore.getApprovalRequest(bound.projectId, "ABCDEF"), undefined);
      } finally {
        roDb.close();
      }
      const prime = primeScope({ cwd: repoDir, homeDir });
      assert.match(prime.fullText, /T-V8/);
      const listBuf = createCliIo();
      assert.equal(runCli(["approvals", "list", ...scopeArgs(repoDir, homeDir)], listBuf.io), 0);
      assert.match(listBuf.out(), /No pending approvals/);
      assert.equal(runCli(["approvals", "show", "ABCDEF", ...scopeArgs(repoDir, homeDir)], createCliIo().io), 1);

      const roHandle = await startLocalUiServer({ port: 0, homeDir, cwd: repoDir, enableApprovals: true });
      try {
        const detailRes = await fetch(`${roHandle.url}api/projects/${encodeURIComponent(init.projectId)}`);
        assert.equal(detailRes.status, 200);
        const detail = (await detailRes.json()) as UiProjectDetail;
        assert.deepEqual(detail.pendingApprovals, []);
        assert.equal(detail.tasks.length, 1);
        assert.ok(detail.stats !== null);
        // Every read path above left the v8 file byte-for-byte untouched at the row level.
        assert.deepEqual(snapshotDb(bound.dbPath), before);

        // A POST is a write path: it upgrades v8 -> v9 first (never on GET), then fails cleanly on the unknown ticket.
        const roPost = await fetch(
          `${roHandle.url}api/projects/${encodeURIComponent(init.projectId)}/approvals/ABCDEF/approve`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: `http://127.0.0.1:${roHandle.port}`,
              "X-AgentCarry-Token": roHandle.sessionToken,
              "X-AgentCarry-Approval-Secret": roHandle.approvalSecret!,
            },
            body: JSON.stringify({ expectedRevision: 1, actionHash: "0".repeat(64), confirmed: true }),
          },
        );
        assert.equal(roPost.status, 404);
        const afterPost = snapshotDb(bound.dbPath);
        assert.equal(afterPost.schemaVersion, 10);
        assert.equal((afterPost.counts as Record<string, number>).approval_requests, 0);
        assert.equal((afterPost.counts as Record<string, number>).tasks, 1);
        assert.equal(afterPost.maxAuditSeq, before.maxAuditSeq);
      } finally {
        await roHandle.close();
      }

      // B. The upgraded schema preserved every legacy row; the write path is now idempotent.
      const { db, store } = openWritableStore(repoDir, homeDir);
      try {
        const upgraded = runMigrations(db);
        assert.deepEqual(upgraded.appliedVersions, []);
        assert.equal(SCHEMA_VERSION, 10);
        assert.equal(store.getTask(bound.projectId, bound.scopeId, "T-V8")?.title, "Legacy v8 task");
        assert.equal(store.listAuditEvents(bound.projectId).length, 1);
        const table = db.get<{ sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'approval_requests'",
        );
        assert.ok(table?.sql.includes("action_hash TEXT NOT NULL"));
        assert.ok(table?.sql.includes("state IN ('pending', 'approved', 'rejected', 'expired', 'consumed')"));
        const auditSql = db.get<{ sql: string }>(
          "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'audit_events'",
        )?.sql;
        assert.ok(auditSql?.includes("'approval'"));
        // Append-only triggers survived the 12-step rebuild.
        assert.throws(() => db.run("UPDATE audit_events SET event_type = 'tampered' WHERE event_id = 'evt-v8'"), /append-only/);
        assert.throws(() => db.run("DELETE FROM audit_events WHERE event_id = 'evt-v8'"), /append-only/);
        const fk = db.all("PRAGMA foreign_key_check;");
        assert.deepEqual(fk, []);
      } finally {
        db.close();
      }
      const after = snapshotDb(bound.dbPath);
      assert.equal(after.schemaVersion, 10);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("parks non-TTY --human-approved-policy requests as pending tickets (never executes) and refuses non-interactive approval", () => {
    const root = createTempDir("agentcarry-m1-nontty-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "m1-nontty" });
      addProposedL1(repoDir, homeDir, "mem_m1_prop");
      addScopedTask({ cwd: repoDir, homeDir, taskId: "T_PLAIN", title: "Plain task", actor: CLI_ACTOR });

      // 1. ac task add
      const addBuf = createCliIo();
      const addCode = runCli(
        ["task", "add", "Queued task", "--id", "T_QUEUED", "--acceptance", "node -v", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)],
        addBuf.io,
      );
      assert.equal(addCode, 1);
      assert.match(
        addBuf.err(),
        /PENDING_HUMAN_APPROVAL \(code=[A-Z2-9]{6}, expires=5m\): run "ac approve [A-Z2-9]{6}" in your terminal, "ac approvals watch --dialog", or approve in "ac ui --enable-approvals"\./,
      );
      assert.equal(listScopedTasks({ cwd: repoDir, homeDir }).tasks.some((t) => t.taskId === "T_QUEUED"), false);

      // 2. ac task set-policy
      const policyBuf = createCliIo();
      assert.equal(
        runCli(["task", "set-policy", "T_PLAIN", "--acceptance", "node -v", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], policyBuf.io),
        1,
      );
      const policyCode = extractCode(policyBuf.err());
      assert.equal(showScopedTask({ cwd: repoDir, homeDir, taskId: "T_PLAIN" }).task.acceptanceCommand, null);

      // 3. ac memory promote
      const promoteBuf = createCliIo();
      assert.equal(
        runCli(["memory", "promote", "mem_m1_prop", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], promoteBuf.io),
        1,
      );
      extractCode(promoteBuf.err());
      assert.equal(showScopedMemory({ cwd: repoDir, homeDir, entryId: "mem_m1_prop" }).entry.state, "proposed");

      const tickets = listTicketsAll(repoDir, homeDir);
      assert.equal(tickets.length, 3);
      assert.deepEqual(
        tickets.map((t) => t.action).sort(),
        ["memory.promote.l1_active", "task.add.acceptance_command", "task.set_policy.acceptance_command"],
      );
      for (const ticket of tickets) {
        assert.equal(ticket.state, "pending");
        assert.equal(ticket.effectiveState, "pending");
        assert.equal(ticket.revision, 1);
        assert.equal(ticket.requestedByActorType, "cli_unverified");
        assert.match(ticket.shortCode, /^[A-Z2-9]{6}$/);
        assert.equal(ticket.actionHash, computeApprovalActionHash({ projectId: ticket.projectId, scopeId: ticket.scopeId, action: ticket.action, payloadJson: ticket.payloadJson }));
        assert.equal(Date.parse(ticket.expiresAt) - Date.parse(ticket.createdAt), DEFAULT_APPROVAL_TTL_MS);
        assert.ok(MAX_APPROVAL_TTL_MS >= DEFAULT_APPROVAL_TTL_MS);
      }
      assert.equal(new Set(tickets.map((t) => t.shortCode)).size, 3, "pending short codes must not collide");
      // No forged human audit events were recorded by the non-interactive callers.
      const { db, store, bound } = openWritableStore(repoDir, homeDir);
      try {
        const events = store.listAuditEvents(bound.projectId);
        assert.equal(events.filter((e) => e.actorType === "human").length, 0);
        assert.equal(events.filter((e) => e.eventType === "approval.requested").length, 3);
        // Tickets belong to the closed action whitelist only.
        for (const ticket of tickets) {
          assert.ok((APPROVAL_ACTIONS as readonly string[]).includes(ticket.action));
        }
      } finally {
        db.close();
      }

      // 4. Non-interactive approval / reject / watch are all refused (zero elevation).
      const approveBuf = createCliIo();
      assert.equal(runCli(["approve", policyCode, ...scopeArgs(repoDir, homeDir)], approveBuf.io), 1);
      assert.match(approveBuf.err(), /APPROVE_REQUIRES_TTY/);
      const rejectBuf = createCliIo();
      assert.equal(runCli(["approvals", "reject", policyCode, ...scopeArgs(repoDir, homeDir)], rejectBuf.io), 1);
      assert.match(rejectBuf.err(), /APPROVAL_REJECT_REQUIRES_TTY/);
      const watchBuf = createCliIo();
      assert.equal(runCli(["approvals", "watch", ...scopeArgs(repoDir, homeDir)], watchBuf.io), 1);
      assert.match(watchBuf.err(), /APPROVALS_WATCH_REQUIRES_TTY/);
      assert.equal(listScopedTasks({ cwd: repoDir, homeDir }).tasks.some((t) => t.taskId === "T_QUEUED"), false);
      assert.equal(listTicketsAll(repoDir, homeDir).every((t) => t.state === "pending"), true);

      // 5. Read-only list/show work non-interactively (JSON + text).
      const listJson = createCliIo();
      assert.equal(runCli(["approvals", "list", "--json", ...scopeArgs(repoDir, homeDir)], listJson.io), 0);
      const parsed = JSON.parse(listJson.out()) as { approvals: Array<{ shortCode: string; payload: unknown }> };
      assert.equal(parsed.approvals.length, 3);
      assert.ok(parsed.approvals.every((a) => a.payload !== null && typeof a.payload === "object"));
      const listAll = createCliIo();
      assert.equal(runCli(["approvals", "list", "--all", ...scopeArgs(repoDir, homeDir)], listAll.io), 0);
      assert.match(listAll.out(), /\[pending\] [A-Z2-9]{6} task\.add\.acceptance_command — Approve trusted acceptance command/);
      const showJson = createCliIo();
      assert.equal(runCli(["approvals", "show", policyCode, "--json", ...scopeArgs(repoDir, homeDir)], showJson.io), 0);
      assert.equal((JSON.parse(showJson.out()) as { shortCode: string }).shortCode, policyCode);
      assert.equal(runCli(["approvals", "bogus", ...scopeArgs(repoDir, homeDir)], createCliIo().io), 2);
      assert.equal(runCli(["approve", ...scopeArgs(repoDir, homeDir)], createCliIo().io), 2);
      assert.equal(runCli(["approvals", "watch", "--interval-ms", "10", ...scopeArgs(repoDir, homeDir)], createCliIo().io), 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("executes approved tickets atomically (default-decline, consumed, expiry, hash/revision locks, concurrent double-approve)", () => {
    const root = createTempDir("agentcarry-m1-approve-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "m1-approve" });
      addScopedTask({ cwd: repoDir, homeDir, taskId: "T_POL", title: "Policy target", actor: CLI_ACTOR });

      const addBuf = createCliIo();
      runCli(["task", "add", "Queued task", "--id", "T_QUEUED", "--acceptance", "node -v", "--max-attempts", "2", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], addBuf.io);
      const addCode = extractCode(addBuf.err());
      const polBuf = createCliIo();
      runCli(["task", "set-policy", "T_POL", "--acceptance", "node -v", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], polBuf.io);
      const polCode = extractCode(polBuf.err());

      // Default-decline: empty Enter (and anything not y/yes) never executes.
      for (const answer of ["", "n", "no", "yes please", "APPROVE"]) {
        const declineBuf = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => answer });
        assert.equal(runCli(["approve", addCode, ...scopeArgs(repoDir, homeDir)], declineBuf.io), 1, `answer=${JSON.stringify(answer)}`);
        assert.match(declineBuf.err(), /Declined: nothing was executed/);
        assert.match(declineBuf.err(), /\[AgentCarry Approval\] task\.add\.acceptance_command  code=[A-Z2-9]{6}/);
        assert.match(declineBuf.err(), /action_hash=[a-f0-9]{12}/);
        assert.match(declineBuf.err(), /acceptance_command=node -v/);
      }
      assert.equal(listScopedTasks({ cwd: repoDir, homeDir }).tasks.some((t) => t.taskId === "T_QUEUED"), false);
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === addCode)?.state, "pending");

      // Expired tickets report expiry and never execute.
      const { db, store, bound } = openWritableStore(repoDir, homeDir);
      let expiredCode: string;
      try {
        const created = store.createApprovalRequest({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          action: "task.add.acceptance_command",
          summary: "Expired queued task",
          details: ["acceptance_command=node -v"],
          payload: { title: "Expired task", acceptanceCommand: "node -v" },
          actor: CLI_ACTOR,
          now: new Date(Date.now() - DEFAULT_APPROVAL_TTL_MS - 60_000),
        });
        expiredCode = created.record.shortCode;
        assert.equal(created.record.state, "pending");
        // Read against the real clock it projects as expired while storage stays 'pending' (zero writes on read).
        assert.equal(store.getApprovalRequest(bound.projectId, expiredCode)!.effectiveState, "expired");
        // TTL hard ceiling is enforced before any write.
        assert.throws(
          () => store.createApprovalRequest({ projectId: bound.projectId, scopeId: bound.scopeId, action: "task.add.acceptance_command", summary: "x", details: [], payload: {}, actor: CLI_ACTOR, ttlMs: MAX_APPROVAL_TTL_MS + 1 }),
          (error: unknown) => error instanceof StoreError && error.code === "INVALID_APPROVAL_TTL",
        );
        // Store-level locks: hash mismatch, stale revision, non-human resolver.
        const live = store.getApprovalRequest(bound.projectId, addCode)!;
        assert.throws(
          () => store.resolveApprovalRequest({ projectId: bound.projectId, idOrShortCode: addCode, expectedRevision: 1, actionHash: "f".repeat(64), decision: "approve", actor: HUMAN_ACTOR, resolvedVia: "test" }),
          (error: unknown) => error instanceof StoreError && error.code === "APPROVAL_HASH_MISMATCH",
        );
        assert.throws(
          () => store.resolveApprovalRequest({ projectId: bound.projectId, idOrShortCode: addCode, expectedRevision: 1, actionHash: live.actionHash, decision: "approve", actor: CLI_ACTOR, resolvedVia: "test" }),
          (error: unknown) => error instanceof StoreError && error.code === "UNTRUSTED_APPROVAL_RESOLUTION",
        );
        assert.throws(
          () => store.resolveApprovalRequest({ projectId: bound.projectId, idOrShortCode: addCode, expectedRevision: 7, actionHash: live.actionHash, decision: "approve", actor: HUMAN_ACTOR, resolvedVia: "test" }),
          (error: unknown) => error instanceof RevisionConflictError,
        );
        assert.throws(
          () => store.resolveApprovalRequest({ projectId: bound.projectId, idOrShortCode: expiredCode, expectedRevision: 1, actionHash: store.getApprovalRequest(bound.projectId, expiredCode)!.actionHash, decision: "approve", actor: HUMAN_ACTOR, resolvedVia: "test" }),
          (error: unknown) => error instanceof StoreError && error.code === "APPROVAL_EXPIRED",
        );
        // Expired rows are never flipped by reads: still 'pending' in storage, projected as 'expired'.
        assert.equal(db.get<{ state: string }>("SELECT state FROM approval_requests WHERE short_code = ?", [expiredCode])?.state, "pending");
      } finally {
        db.close();
      }
      const expiredBuf = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", expiredCode, ...scopeArgs(repoDir, homeDir)], expiredBuf.io), 1);
      assert.match(expiredBuf.err(), /APPROVAL_EXPIRED/);

      // Approve the task.add ticket: task is created with the exact bound policy and the ticket is consumed.
      const approveBuf = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", addCode, "--json", ...scopeArgs(repoDir, homeDir)], approveBuf.io), 0, approveBuf.err());
      const approved = JSON.parse(approveBuf.out()) as {
        ticket: { state: string; revision: number; resolvedByActorId: string; resolvedVia: string };
        result: { decision: string; execution: { kind: string; entityId: string; revision: number } | null };
      };
      assert.equal(approved.ticket.state, "consumed");
      assert.equal(approved.ticket.revision, 3);
      assert.equal(approved.ticket.resolvedByActorId, "human:local");
      assert.equal(approved.ticket.resolvedVia, "cli:approve");
      assert.equal(approved.result.decision, "approve");
      assert.equal(approved.result.execution?.kind, "task");
      assert.equal(approved.result.execution?.entityId, "T_QUEUED");
      const queued = showScopedTask({ cwd: repoDir, homeDir, taskId: "T_QUEUED" }).task;
      assert.equal(queued.acceptanceCommand, "node -v");
      assert.equal(queued.maxVerifyAttempts, 2);
      assert.equal(typeof queued.baselineGitHeadSha, "string");

      // Replay of an already-consumed ticket fails with a conflict and has no second side effect.
      const replayBuf = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", addCode, ...scopeArgs(repoDir, homeDir)], replayBuf.io), 1);
      assert.match(replayBuf.err(), /APPROVAL_ALREADY_RESOLVED/);

      // Approve the set-policy ticket: policy applied with the approved revision lock.
      const polApprove = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "yes" });
      assert.equal(runCli(["approve", polCode, ...scopeArgs(repoDir, homeDir)], polApprove.io), 0, polApprove.err());
      assert.match(polApprove.out(), /Approved [A-Z2-9]{6} -> task\.set_policy\.acceptance_command: task_policy T_POL \(rev=2\); ticket consumed\./);
      assert.equal(showScopedTask({ cwd: repoDir, homeDir, taskId: "T_POL" }).task.acceptanceCommand, "node -v");

      // Audit trail: requested -> approved -> consumed for each ticket, actor recorded.
      const { db: db2, store: store2, bound: bound2 } = openWritableStore(repoDir, homeDir);
      try {
        const approvalEvents = store2.listAuditEvents(bound2.projectId, undefined, "approval").map((e) => e.eventType);
        assert.deepEqual(approvalEvents.filter((e) => e !== "approval.requested"), ["approval.approved", "approval.consumed", "approval.approved", "approval.consumed"]);
        const consumed = store2.getApprovalRequest(bound2.projectId, addCode)!;
        assert.equal(consumed.state, "consumed");
        assert.equal(consumed.resolvedByActorType, "human");
      } finally {
        db2.close();
      }

      // Reject via interactive CLI leaves the request unexecuted.
      const { db: db3, store: store3, bound: bound3 } = openWritableStore(repoDir, homeDir);
      let rejectCode: string;
      try {
        rejectCode = store3.createApprovalRequest({ projectId: bound3.projectId, scopeId: bound3.scopeId, action: "task.add.acceptance_command", summary: "To be rejected", details: [], payload: { title: "Never", acceptanceCommand: "node -v" }, actor: CLI_ACTOR }).record.shortCode;
      } finally {
        db3.close();
      }
      const rejectDecline = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "" });
      assert.equal(runCli(["approvals", "reject", rejectCode, ...scopeArgs(repoDir, homeDir)], rejectDecline.io), 1);
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === rejectCode)?.state, "pending");
      const rejectBuf = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approvals", "reject", rejectCode, "--reason", "not needed", ...scopeArgs(repoDir, homeDir)], rejectBuf.io), 0, rejectBuf.err());
      assert.match(rejectBuf.out(), /Rejected [A-Z2-9]{6} -> task\.add\.acceptance_command; ticket marked rejected\./);
      const rejected = listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === rejectCode)!;
      assert.equal(rejected.state, "rejected");
      assert.equal(rejected.resolutionNote, "not needed");
      assert.equal(listScopedTasks({ cwd: repoDir, homeDir }).tasks.some((t) => t.title === "Never"), false);

      // Concurrent double-approve across two real processes: exactly one executes.
      const { db: db4, store: store4, bound: bound4 } = openWritableStore(repoDir, homeDir);
      let raceRequest: ApprovalRequestRecord;
      try {
        raceRequest = store4.createApprovalRequest({ projectId: bound4.projectId, scopeId: bound4.scopeId, action: "task.add.acceptance_command", summary: "Race", details: [], payload: { title: "Race task", acceptanceCommand: "node -v", policyManifestClosureDigest: computeManifestClosurePolicyDigest(readExistingManifest(repoDir)?.manifest) }, actor: CLI_ACTOR }).record;
      } finally {
        db4.close();
      }
      const racer = `
        const { AgentCarryStore, openNodeSqliteAdapter, runMigrations } = await import(${JSON.stringify(new URL("../dist/core/index.js", import.meta.url).href)});
        const [dbPath, projectId, requestId, actionHash] = process.argv.slice(2);
        const db = openNodeSqliteAdapter(dbPath);
        runMigrations(db);
        try {
          new AgentCarryStore(db).resolveApprovalRequest({ projectId, idOrShortCode: requestId, expectedRevision: 1, actionHash, decision: "approve", actor: { actorType: "human", actorId: "human:race", sourceOrigin: "test" }, resolvedVia: "test:race" });
          process.exitCode = 0;
        } catch (error) {
          process.exitCode = 1;
          process.stdout.write(String(error && error.code));
        } finally { db.close(); }
      `;
      const racerPath = join(root, "racer.mjs");
      writeFileSync(racerPath, racer, "utf8");
      const runRacer = (): Promise<{ code: number | null; stdout: string; stderr: string }> =>
        new Promise((resolvePromise) => {
          const child = spawn(process.execPath, [racerPath, bound4.dbPath, bound4.projectId, raceRequest.requestId, raceRequest.actionHash], { stdio: ["ignore", "pipe", "pipe"] });
          let stdout = "";
          let stderr = "";
          child.stdout.on("data", (chunk: Buffer) => {
            stdout += chunk.toString("utf8");
          });
          child.stderr.on("data", (chunk: Buffer) => {
            stderr += chunk.toString("utf8");
          });
          child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
        });
      return Promise.all([runRacer(), runRacer()]).then((results) => {
        try {
          const okCount = results.filter((r) => r.code === 0).length;
          assert.equal(okCount, 1, `exactly one racer must succeed: ${JSON.stringify(results)}`);
          assert.equal(results.find((r) => r.code !== 0)?.stdout, "REVISION_CONFLICT");
          assert.equal(listScopedTasks({ cwd: repoDir, homeDir }).tasks.filter((t) => t.title === "Race task").length, 1);
          assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === raceRequest.shortCode)?.state, "consumed");
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      });
    } catch (error) {
      rmSync(root, { recursive: true, force: true });
      throw error;
    }
  });

  it("blocks secrets before any ticket is written (SECRET_DETECTED, zero approval_requests rows)", () => {
    const root = createTempDir("agentcarry-m1-secret-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "m1-secret" });
      const secret = "sk-proj-1234567890abcdef1234567890abcdef1234567890";

      const addBuf = createCliIo();
      const addCode = runCli(["task", "add", "Leaky", "--acceptance", `node -v --key ${secret}`, "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], addBuf.io);
      assert.equal(addCode, 1);
      assert.match(addBuf.err(), /SECRET_DETECTED|secret pattern detected/);
      assert.equal(addBuf.err().includes(secret), false);

      const memBuf = createCliIo();
      const memCode = runCli(
        ["memory", "add", "--tier", "L1_HOT", "--title", "Leaky rule", "--body", `token=${secret}`, "--origin-why", "Leak test (task:M1)", "--trigger-cond", "always", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)],
        memBuf.io,
      );
      assert.equal(memCode, 1);
      assert.match(memBuf.err(), /Approval request blocked: high-confidence secret pattern detected/);
      assert.equal(memBuf.err().includes(secret), false);
      assert.equal(memBuf.err().includes("PENDING_HUMAN_APPROVAL"), false);

      assert.equal(listTicketsAll(repoDir, homeDir).length, 0);
      const { db, store, bound } = openWritableStore(repoDir, homeDir);
      try {
        assert.equal(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM approval_requests")?.c, 0);
        assert.equal(store.listAuditEvents(bound.projectId).filter((e) => e.eventType === "approval.write_blocked_secret").length, 1);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exposes the queue in the Web UI with strict CSRF/Origin/Host/hash/revision/expiry/replay gates and zero-write GETs", async () => {
    const root = createTempDir("agentcarry-m1-ui-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const init = initProject({ cwd: repoDir, homeDir, slug: "m1-ui" });
      addScopedTask({ cwd: repoDir, homeDir, taskId: "T_UI_POL", title: "UI policy target", actor: CLI_ACTOR });
      const addBuf = createCliIo();
      runCli(["task", "add", "UI queued task", "--id", "T_UI_QUEUED", "--acceptance", "node -v", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], addBuf.io);
      const addCode = extractCode(addBuf.err());
      const polBuf = createCliIo();
      runCli(["task", "set-policy", "T_UI_POL", "--acceptance", "node -v", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], polBuf.io);
      const polCode = extractCode(polBuf.err());
      const tickets = listTicketsAll(repoDir, homeDir);
      const addTicket = tickets.find((t) => t.shortCode === addCode)!;
      const polTicket = tickets.find((t) => t.shortCode === polCode)!;

      const roHandle = await startLocalUiServer({ port: 0, homeDir, cwd: repoDir });
      try {
        const roRes = await fetch(`${roHandle.url}api/projects/${encodeURIComponent(init.projectId)}/approvals/${encodeURIComponent(addTicket.requestId)}/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-AgentCarry-Token": roHandle.sessionToken, "X-AgentCarry-Approval-Secret": "x" },
          body: JSON.stringify({ expectedRevision: 1, actionHash: addTicket.actionHash, confirmed: true }),
        });
        assert.equal(roRes.status, 403);
        assert.match(((await roRes.json()) as { error: string }).error, /read-only mode/);
      } finally {
        await roHandle.close();
      }

      const handle = await startLocalUiServer({ port: 0, homeDir, cwd: repoDir, enableApprovals: true });
      try {
        const projectId = encodeURIComponent(init.projectId);
        const approveUrl = `${handle.url}api/projects/${projectId}/approvals/${encodeURIComponent(addTicket.requestId)}/approve`;
        const validHeaders = {
          "Content-Type": "application/json",
          Origin: `http://127.0.0.1:${handle.port}`,
          "X-AgentCarry-Token": handle.sessionToken,
          "X-AgentCarry-Approval-Secret": handle.approvalSecret!,
        };
        const approveBody = JSON.stringify({ expectedRevision: 1, actionHash: addTicket.actionHash, confirmed: true });

        // HTML: no native prompt()/alert(); has the unlock bar, queue, and modal.
        const html = await (await fetch(handle.url)).text();
        assert.equal(html.includes("prompt("), false);
        assert.equal(html.includes("alert("), false);
        assert.ok(html.includes("Unlock Session"));
        assert.ok(html.includes("Pending Approvals Queue"));
        assert.ok(html.includes("Approve & Execute"));
        assert.ok(html.includes("openConfirmModal"));
        assert.equal(html.includes(handle.approvalSecret!), false);
        assert.equal(renderLocalUiHtml("t", false).includes("prompt("), false);

        // GET detail returns the queue inside the single read snapshot with zero writes.
        const before = snapshotDb(init.dbPath);
        const detail = (await (await fetch(`${handle.url}api/projects/${projectId}`)).json()) as UiProjectDetail;
        assert.equal(detail.pendingApprovals.length, 2);
        assert.deepEqual(detail.pendingApprovals.map((t) => t.shortCode).sort(), [addCode, polCode].sort());
        assert.ok(detail.pendingApprovals.every((t) => t.effectiveState === "pending" && t.state === "pending"));
        assert.deepEqual(snapshotDb(init.dbPath), before);

        // Gate matrix: every rejection path, in order.
        const cases: Array<{ name: string; headers: Record<string, string>; body: string; expect: number }> = [
          { name: "no token/secret", headers: { "Content-Type": "application/json" }, body: approveBody, expect: 403 },
          { name: "missing origin", headers: { "Content-Type": "application/json", "X-AgentCarry-Token": handle.sessionToken, "X-AgentCarry-Approval-Secret": handle.approvalSecret! }, body: approveBody, expect: 403 },
          { name: "wrong secret", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${handle.port}`, "X-AgentCarry-Token": handle.sessionToken, "X-AgentCarry-Approval-Secret": "nope" }, body: approveBody, expect: 403 },
          { name: "wrong token", headers: { "Content-Type": "application/json", Origin: `http://127.0.0.1:${handle.port}`, "X-AgentCarry-Token": "0".repeat(64), "X-AgentCarry-Approval-Secret": handle.approvalSecret! }, body: approveBody, expect: 403 },
          { name: "wrong content-type", headers: { "Content-Type": "text/plain", Origin: `http://127.0.0.1:${handle.port}`, "X-AgentCarry-Token": handle.sessionToken, "X-AgentCarry-Approval-Secret": handle.approvalSecret! }, body: approveBody, expect: 415 },
          { name: "application/jsonx", headers: { ...validHeaders, "Content-Type": "application/jsonx" }, body: approveBody, expect: 415 },
          { name: "wrong origin", headers: { ...validHeaders, Origin: "http://evil.example" }, body: approveBody, expect: 403 },
          { name: "missing confirmed", headers: validHeaders, body: JSON.stringify({ expectedRevision: 1, actionHash: addTicket.actionHash }), expect: 403 },
          { name: "confirmed false", headers: validHeaders, body: JSON.stringify({ expectedRevision: 1, actionHash: addTicket.actionHash, confirmed: false }), expect: 403 },
          { name: "wrong actionHash", headers: validHeaders, body: JSON.stringify({ expectedRevision: 1, actionHash: "a".repeat(64), confirmed: true }), expect: 403 },
          { name: "stale revision", headers: validHeaders, body: JSON.stringify({ expectedRevision: 2, actionHash: addTicket.actionHash, confirmed: true }), expect: 409 },
          { name: "missing fields", headers: validHeaders, body: JSON.stringify({ confirmed: true }), expect: 400 },
        ];
        for (const testCase of cases) {
          const res = await fetch(approveUrl, { method: "POST", headers: testCase.headers, body: testCase.body });
          assert.equal(res.status, testCase.expect, `${testCase.name}: ${await res.text()}`);
          if (testCase.expect === 415 || testCase.name === "no token/secret" || testCase.name === "wrong origin") {
            assert.equal(res.headers.get("connection")?.toLowerCase(), "close");
          }
        }
        // Oversized POST body (>64 KiB) on approvals route must return real 413 + Connection: close (no ECONNRESET).
        const oversizedApprove = await fetch(approveUrl, {
          method: "POST",
          headers: validHeaders,
          body: JSON.stringify({ padding: "x".repeat(70 * 1024) }),
        });
        assert.equal(oversizedApprove.status, 413);
        assert.equal(oversizedApprove.headers.get("connection")?.toLowerCase(), "close");
        const { request: httpReq } = await import("node:http");
        const chunked413 = await new Promise<{ status: number; connection: string }>((resolveReq, rejectReq) => {
          let settled = false;
          let timer: ReturnType<typeof setInterval> | null = null;
          const req = httpReq(
            {
              hostname: "127.0.0.1",
              port: handle.port,
              method: "POST",
              path: `/api/projects/${projectId}/approvals/${encodeURIComponent(addTicket.requestId)}/approve`,
              headers: {
                Host: `127.0.0.1:${handle.port}`,
                ...validHeaders,
                "Transfer-Encoding": "chunked",
              },
            },
            (res) => {
              res.resume();
              res.on("end", () => {
                if (timer) clearInterval(timer);
                settled = true;
                resolveReq({
                  status: res.statusCode ?? 0,
                  connection: String(res.headers.connection ?? "").toLowerCase(),
                });
              });
            },
          );
          req.on("error", (err) => {
            if (timer) clearInterval(timer);
            if (!settled) rejectReq(err);
          });
          const block = Buffer.alloc(4096, 65);
          let sent = 0;
          timer = setInterval(() => {
            if (settled || req.destroyed) {
              if (timer) clearInterval(timer);
              return;
            }
            if (sent >= 128 * 1024) {
              if (timer) clearInterval(timer);
              req.end();
              return;
            }
            req.write(block);
            sent += block.length;
          }, 2);
        });
        assert.equal(chunked413.status, 413);
        assert.equal(chunked413.connection, "close");
        assert.deepEqual(snapshotDb(init.dbPath), before);
        const doctorAfter413 = await fetch(`${handle.url}api/doctor`);
        assert.equal(doctorAfter413.status, 200);

        // DNS rebinding protection still applies to the new routes.
        const badHost = await rawHttpRequest({ port: handle.port, method: "POST", path: `/api/projects/${projectId}/approvals/${encodeURIComponent(addTicket.requestId)}/approve`, headers: { Host: `evil.attacker:${handle.port}`, ...validHeaders }, body: approveBody });
        assert.equal(badHost.status, 403);
        const unknownTicket = await fetch(`${handle.url}api/projects/${projectId}/approvals/ZZZZZZ/approve`, { method: "POST", headers: validHeaders, body: approveBody });
        assert.equal(unknownTicket.status, 404);
        // Expired ticket via Web UI -> 409 and nothing executes.
        const { db, store, bound } = openWritableStore(repoDir, homeDir);
        let expired: ApprovalRequestRecord;
        try {
          expired = store.createApprovalRequest({ projectId: bound.projectId, scopeId: bound.scopeId, action: "task.add.acceptance_command", summary: "Expired UI", details: [], payload: { title: "Expired UI task", acceptanceCommand: "node -v" }, actor: CLI_ACTOR, now: new Date(Date.now() - DEFAULT_APPROVAL_TTL_MS - 1_000) }).record;
        } finally {
          db.close();
        }
        const beforeExpired = snapshotDb(init.dbPath);
        const expiredRes = await fetch(`${handle.url}api/projects/${projectId}/approvals/${encodeURIComponent(expired.requestId)}/approve`, {
          method: "POST",
          headers: validHeaders,
          body: JSON.stringify({ expectedRevision: 1, actionHash: expired.actionHash, confirmed: true }),
        });
        assert.equal(expiredRes.status, 409);
        assert.equal(((await expiredRes.json()) as { error: string; code: string }).code, "APPROVAL_EXPIRED");
        // Short code works as the request id; read-only detail no longer lists an expired ticket as pending.
        const afterExpired = (await (await fetch(`${handle.url}api/projects/${projectId}`)).json()) as UiProjectDetail;
        assert.equal(afterExpired.pendingApprovals.length, 2);
        assert.deepEqual(snapshotDb(init.dbPath), beforeExpired);

        // Valid approvals: task.add creates the task with its acceptance command; set-policy applies the policy.
        const okAdd = await fetch(approveUrl, { method: "POST", headers: validHeaders, body: approveBody });
        const okAddText = await okAdd.text();
        assert.equal(okAdd.status, 200, okAddText);
        const okAddJson = JSON.parse(okAddText) as { ticket: { state: string }; result: { execution: { kind: string; entityId: string } } };
        assert.equal(okAddJson.ticket.state, "consumed");
        assert.equal(okAddJson.result.execution.entityId, "T_UI_QUEUED");
        assert.equal(showScopedTask({ cwd: repoDir, homeDir, taskId: "T_UI_QUEUED" }).task.acceptanceCommand, "node -v");
        // Replay -> 409, single task.
        const replay = await fetch(approveUrl, { method: "POST", headers: validHeaders, body: approveBody });
        assert.equal(replay.status, 409);
        assert.equal(listScopedTasks({ cwd: repoDir, homeDir }).tasks.filter((t) => t.taskId === "T_UI_QUEUED").length, 1);

        const okPol = await fetch(`${handle.url}api/projects/${projectId}/approvals/${polCode}/approve`, {
          method: "POST",
          headers: validHeaders,
          body: JSON.stringify({ expectedRevision: 1, actionHash: polTicket.actionHash, confirmed: true }),
        });
        assert.equal(okPol.status, 200, await okPol.text());
        const uiPol = showScopedTask({ cwd: repoDir, homeDir, taskId: "T_UI_POL" }).task;
        assert.equal(uiPol.acceptanceCommand, "node -v");
        assert.equal(uiPol.revision, 2);

        // Reject via Web UI (optional reason) -> rejected, never executed.
        const { db: db2, store: store2, bound: bound2 } = openWritableStore(repoDir, homeDir);
        let rejectTicket: ApprovalRequestRecord;
        try {
          rejectTicket = store2.createApprovalRequest({ projectId: bound2.projectId, scopeId: bound2.scopeId, action: "task.add.acceptance_command", summary: "UI reject", details: [], payload: { title: "UI reject task", acceptanceCommand: "node -v" }, actor: CLI_ACTOR }).record;
        } finally {
          db2.close();
        }
        const rejectNoReason = await fetch(`${handle.url}api/projects/${projectId}/approvals/${rejectTicket.shortCode}/reject`, { method: "POST", headers: validHeaders, body: JSON.stringify({ expectedRevision: 1, actionHash: "b".repeat(64) }) });
        assert.equal(rejectNoReason.status, 403);
        const okReject = await fetch(`${handle.url}api/projects/${projectId}/approvals/${rejectTicket.shortCode}/reject`, {
          method: "POST",
          headers: validHeaders,
          body: JSON.stringify({ expectedRevision: 1, actionHash: rejectTicket.actionHash, reason: "Not wanted", confirmed: true }),
        });
        assert.equal(okReject.status, 200, await okReject.text());
        assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === rejectTicket.shortCode)?.state, "rejected");
        assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === rejectTicket.shortCode)?.resolutionNote, "Not wanted");
        assert.equal(listScopedTasks({ cwd: repoDir, homeDir }).tasks.some((t) => t.title === "UI reject task"), false);

        // Queue drains in the detail view; the resolved tickets disappear from pending.
        const drained = (await (await fetch(`${handle.url}api/projects/${projectId}`)).json()) as UiProjectDetail;
        assert.equal(drained.pendingApprovals.length, 0);

        // Legacy memory routes accept the inline modal's confirmed: true (phrase still accepted elsewhere).
        const entryId = addProposedL1(repoDir, homeDir, "mem_ui_promote");
        const promoteRes = await fetch(`${handle.url}api/projects/${projectId}/memory/promote`, {
          method: "POST",
          headers: validHeaders,
          body: JSON.stringify({ entryId, expectedRevision: showScopedMemory({ cwd: repoDir, homeDir, entryId }).entry.revision, expectedContentHash: showScopedMemory({ cwd: repoDir, homeDir, entryId }).entry.contentHash, confirmed: true }),
        });
        assert.equal(promoteRes.status, 200, await promoteRes.text());
        assert.equal(showScopedMemory({ cwd: repoDir, homeDir, entryId }).entry.state, "active");
        const noConfirm = await fetch(`${handle.url}api/projects/${projectId}/memory/quarantine`, {
          method: "POST",
          headers: validHeaders,
          body: JSON.stringify({ entryId, expectedRevision: 2, expectedContentHash: "c".repeat(64) }),
        });
        assert.equal(noConfirm.status, 403);
      } finally {
        await handle.close();
      }

      // Re-export on quarantine via the queue path refreshes an existing managed index.
      exportProjectIndex({ cwd: repoDir, homeDir });
      const entryId = "mem_ui_quarantine";
      addScopedMemory({ cwd: repoDir, homeDir, entryId, tier: "L1_HOT", category: "convention", title: "Quarantine via queue", body: "Body.", originWhy: "Quarantining through the approval queue must refresh exported snapshots (task:M1)", triggerCond: "When editing the approval queue", actor: HUMAN_ACTOR });
      const qBuf = createCliIo();
      runCli(["memory", "quarantine", entryId, "--reason", "Queue rollback", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], qBuf.io);
      const qCode = extractCode(qBuf.err());
      const qApprove = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", qCode, ...scopeArgs(repoDir, homeDir)], qApprove.io), 0, qApprove.err());
      assert.match(qApprove.err(), /Re-exported \.agentcarry[/\\]PROJECT_INDEX\.md\./);
      assert.equal(showScopedMemory({ cwd: repoDir, homeDir, entryId }).entry.state, "quarantined");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("Linux --dialog: fixed argv (--no-markup/--default-cancel), shell:false, exit 0 only approves, graceful fallback without a desktop session", () => {
    // Pure contract checks on the spawn surface.
    assert.equal(DIALOG_SPAWN_OPTIONS.shell, false);
    assert.equal(DIALOG_SPAWN_OPTIONS.timeout, 60_000);
    const zenityArgs = buildDialogArgs("zenity", "text");
    assert.ok(zenityArgs.includes("--question"));
    assert.ok(zenityArgs.includes("--no-markup"));
    assert.ok(zenityArgs.includes("--default-cancel"));
    assert.ok(zenityArgs.includes("--title") && zenityArgs[zenityArgs.indexOf("--title") + 1] === "AgentCarry Approval");
    assert.ok(zenityArgs.includes("--ok-label") && zenityArgs[zenityArgs.indexOf("--ok-label") + 1] === "Approve");
    assert.ok(zenityArgs.includes("--cancel-label") && zenityArgs[zenityArgs.indexOf("--cancel-label") + 1] === "Reject");
    assert.ok(zenityArgs.includes("--text") && zenityArgs[zenityArgs.indexOf("--text") + 1] === "text");
    assert.equal(detectDialogBackend({ platform: "darwin", display: ":0", waylandDisplay: undefined, path: "/usr/bin" }).ok, false);
    assert.equal(detectDialogBackend({ platform: "win32", display: ":0", waylandDisplay: undefined, path: "/usr/bin" }).ok, false);
    assert.equal(detectDialogBackend({ platform: "linux", display: undefined, waylandDisplay: undefined, path: "/usr/bin" }).ok, false);
    assert.deepEqual(detectDialogBackend({ platform: "linux", display: ":0", waylandDisplay: undefined, path: "/nonexistent" }), { ok: false, reason: "zenity not found on PATH" });
    const root = createTempDir("agentcarry-m1-dialog-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    const binDir = join(root, "bin");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "m1-dialog" });
      mkdirSync(binDir, { recursive: true });
      writeFileSync(join(binDir, "zenity"), "#!/bin/sh\nexit 0\n", "utf8");
      chmodSync(join(binDir, "zenity"), 0o755);
      mkdirSync(join(binDir, "kdialog-only"), { recursive: true });
      writeFileSync(join(binDir, "kdialog-only", "kdialog"), "#!/bin/sh\nexit 1\n", "utf8");
      chmodSync(join(binDir, "kdialog-only", "kdialog"), 0o755);
      const linuxDesktop = { platform: "linux" as const, display: ":0", waylandDisplay: undefined, path: binDir };
      assert.deepEqual(detectDialogBackend(linuxDesktop), { ok: true, backend: "zenity", binary: join(binDir, "zenity") });
      const kdialogOnly = detectDialogBackend({ ...linuxDesktop, path: join(binDir, "kdialog-only") });
      assert.equal(kdialogOnly.ok, false, "kdialog must never be auto-selected");
      assert.match(kdialogOnly.ok ? "" : kdialogOnly.reason, /zenity not found/);

      const enqueue = (title: string): string => {
        const buf = createCliIo();
        const code = runCli(["task", "add", title, "--acceptance", "node -v", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], buf.io);
        assert.equal(code, 1, `expected non-TTY enqueue exit 1 for "${title}", got ${code}: ${buf.err()}`);
        assert.match(buf.err(), /PENDING_HUMAN_APPROVAL/);
        return extractCode(buf.err());
      };
      const dialogIo = (status: number | null): { io: CliIo; calls: Array<{ binary: string; args: readonly string[] }> } => {
        const calls: Array<{ binary: string; args: readonly string[] }> = [];
        const buffer = createCliIo({
          isInteractiveTty: true,
          dialogEnvironment: linuxDesktop,
          dialogRunner: (binary, args) => {
            calls.push({ binary, args });
            return { status };
          },
          watchPollLimit: 1,
          watchSleep: () => {},
          promptInteractiveLine: () => "s",
        });
        return { io: buffer.io, calls };
      };

      // Exit 0 -> approved & executed, argv contains the safety flags and the ticket text.
      const okCode = enqueue("Dialog approved");
      assert.match(okCode, /^[A-Z2-9]{6}$/);
      {
        const ok = dialogIo(0);
        assert.equal(runCli(["approvals", "watch", "--dialog", "--interval-ms", "250", ...scopeArgs(repoDir, homeDir)], ok.io), 0);
        assert.equal(ok.calls.length, 1);
        assert.equal(ok.calls[0]!.binary, join(binDir, "zenity"));
        assert.ok(ok.calls[0]!.args.includes("--no-markup") && ok.calls[0]!.args.includes("--default-cancel"));
        assert.ok(ok.calls[0]!.args.some((a) => a.includes("Dialog approved")));
        assert.ok(ok.calls[0]!.args.some((a) => a.includes("action_hash")));
      }
      // Non-zero exit -> recorded as rejected (never executed).
      const rejectCode = enqueue("Dialog rejected");
      if (rejectCode) {
        const rejected = dialogIo(1);
        assert.equal(runCli(["approvals", "watch", "--dialog", ...scopeArgs(repoDir, homeDir)], rejected.io), 0);
        assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === rejectCode)?.state, "rejected");
        assert.equal(listScopedTasks({ cwd: repoDir, homeDir }).tasks.some((t) => t.title === "Dialog rejected"), false);
      }
      // Timeout/signal/other (status null or unexpected) -> skip; ticket stays pending.
      for (const status of [null, 2, 255]) {
        const skipCode = enqueue(`Dialog skipped ${String(status)}`);
        if (!skipCode) continue;
        const skipped = dialogIo(status);
        assert.equal(runCli(["approvals", "watch", "--dialog", ...scopeArgs(repoDir, homeDir)], skipped.io), 0);
        assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === skipCode)?.state, "pending");
      }
      // No desktop session / no binary / non-Linux -> one-line notice, then terminal prompts.
      for (const env of [
        { platform: "linux" as const, display: undefined, waylandDisplay: undefined, path: binDir },
        { platform: "linux" as const, display: ":0", waylandDisplay: undefined, path: "/nonexistent" },
        { platform: "darwin" as const, display: ":0", waylandDisplay: undefined, path: binDir },
      ]) {
        const fallbackCode = enqueue(`Fallback ${env.platform} ${String(env.path)}`);
        if (!fallbackCode) continue;
        const fallback = createCliIo({ isInteractiveTty: true, dialogEnvironment: env, dialogRunner: () => ({ status: 0 }), watchPollLimit: 1, watchSleep: () => {}, promptInteractiveLine: () => "s" });
        assert.equal(runCli(["approvals", "watch", "--dialog", ...scopeArgs(repoDir, homeDir)], fallback.io), 0);
        assert.match(fallback.err(), /--dialog unavailable \(.+\); falling back to terminal prompts\./);
        assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === fallbackCode)?.state, "pending");
      }
      // Terminal mode: answers are keyed off the ticket currently printed on stderr (cards print before each prompt).
      const termReject = enqueue("Terminal rejected");
      const termApprove = enqueue("Terminal approved");
      const answersByCode = new Map<string, string>([
        [termReject, "r"],
        [termApprove, "y"],
      ]);
      let termStdout = "";
      let termStderr = "";
      const termIo: CliIo = {
        stdout: (chunk) => {
          termStdout += chunk;
        },
        stderr: (chunk) => {
          termStderr += chunk;
        },
        isInteractiveTty: true,
        promptInteractiveLine: () => {
          const codes = [...termStderr.matchAll(/code=([A-Z2-9]{6})/g)];
          return answersByCode.get(codes[codes.length - 1]?.[1] ?? "") ?? "s";
        },
        watchPollLimit: 3,
        watchSleep: () => {},
      };
      assert.equal(runCli(["approvals", "watch", "--interval-ms", "250", ...scopeArgs(repoDir, homeDir)], termIo), 0);
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === termReject)?.state, "rejected");
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === termApprove)?.state, "consumed");
      assert.match(termStdout, /Approved [A-Z2-9]{6} -> task\.add\.acceptance_command: task task_[a-z0-9-]+ \(rev=1\); ticket consumed\./);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("keeps the task card's invariants: static prime prefix untouched, ac prime read-only, action whitelist closed", () => {
    assert.deepEqual([...APPROVAL_ACTIONS], [
      "task.add.acceptance_command",
      "task.set_policy.acceptance_command",
      "memory.add.l1_active",
      "memory.promote.l1_active",
      "memory.promote.l2_scoped_active",
      "memory.quarantine.l1_active",
      "memory.revise.l1_active",
      "memory.revise.l2_scoped_active",
      "memory.confirm.review",
      "memory.retire.active",
    ]);
    const root = createTempDir("agentcarry-m1-invariants-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const init = initProject({ cwd: repoDir, homeDir, slug: "m1-invariants" });
      runGit(repoDir, ["add", ".agentcarry/project.toml"]);
      runGit(repoDir, ["commit", "-q", "-m", "chore: manifest"]);
      const first = primeScope({ cwd: repoDir, homeDir });
      const before = snapshotDb(init.dbPath);
      const second = primeScope({ cwd: repoDir, homeDir });
      assert.equal(first.staticPrefixSha256, second.staticPrefixSha256);
      assert.deepEqual(snapshotDb(init.dbPath), before);
      assert.equal(readdirSync(join(repoDir, ".agentcarry")).includes("PROJECT_INDEX.md"), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("closes Lead Brain audit regressions: memory.add without --id, fail-closed dialog secret redaction, and expired list filtering", () => {
    const root = createTempDir("agentcarry-m1-lead-regressions-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const init = initProject({ cwd: repoDir, homeDir, slug: "m1-lead-regressions" });
      runGit(repoDir, ["add", ".agentcarry/project.toml"]);
      runGit(repoDir, ["commit", "-q", "-m", "chore: manifest"]);

      // 1. memory.add.l1_active without --id must execute cleanly upon approval (not fail reqString('entryId')).
      {
        const addBuf = createCliIo();
        const addCode = runCli(
          [
            "memory",
            "add",
            "--tier",
            "L1_HOT",
            "--category",
            "convention",
            "--title",
            "Auto ID L1 Rule",
            "--body",
            "Always run typecheck before build.",
            "--origin-why",
            "Verified convention (adr:DEC-07)",
            "--trigger-cond",
            "Before any build",
            "--human-approved-policy",
            ...scopeArgs(repoDir, homeDir),
          ],
          addBuf.io,
        );
        assert.equal(addCode, 1);
        const ticketCode = extractCode(addBuf.err());
        const approveBuf = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
        assert.equal(
          runCli(["approve", ticketCode, ...scopeArgs(repoDir, homeDir)], approveBuf.io),
          0,
        );
        assert.match(approveBuf.out(), /Approved [A-Z2-9]{6} -> memory\.add\.l1_active: memory mem_/);
      }

      // 2. buildDialogText must fail-closed redact secrets instead of echoing plaintext + notice.
      const fakeSecret = "sk-proj-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
      const now = new Date("2026-12-23T00:00:00.000Z");
      const fakeTicket: ApprovalRequestRecord = {
        requestId: "apr_secret_test",
        shortCode: "7F3A9C",
        workspaceId: "local-default",
        projectId: init.projectId,
        scopeId: init.scopeId,
        action: "task.add.acceptance_command",
        summary: `Leak check ${fakeSecret}`,
        details: [`acceptance=${fakeSecret}`],
        payloadJson: "{}",
        actionHash: "a".repeat(64),
        state: "pending",
        effectiveState: "pending",
        revision: 1,
        schemaVersion: SCHEMA_VERSION,
        contentHash: "b".repeat(64),
        requestedByActorType: "cli_unverified",
        requestedByActorId: "cli:local",
        sourceOrigin: "cli:test",
        resolvedByActorType: null,
        resolvedByActorId: null,
        resolvedVia: null,
        resolutionNote: null,
        createdAt: "2026-12-23T00:00:00.000Z",
        expiresAt: "2026-12-23T00:05:00.000Z",
        resolvedAt: null,
        updatedAt: "2026-12-23T00:00:00.000Z",
      };
      const dialogText = buildDialogText(fakeTicket, now);
      assert.ok(dialogText.ok);
      assert.equal(dialogText.redacted, true);
      assert.equal(dialogText.text.includes(fakeSecret), false);
      assert.match(dialogText.text, /\[REDACTED: secret-like content detected/);
      assert.match(dialogText.text, /expires: in 5m 0s/);

      // 3. ac approvals list hides expired rows by default; --all shows them.
      const { db, store } = openWritableStore(repoDir, homeDir);
      try {
        store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.add.acceptance_command",
          summary: "Expired ticket visibility test",
          details: ["title=Expired"],
          payload: { title: "Expired", acceptanceCommand: "npm test" },
          ttlMs: 1_000,
          now: new Date(Date.now() - 10_000),
          actor: CLI_ACTOR,
        });
      } finally {
        db.close();
      }
      const defaultList = createCliIo();
      assert.equal(runCli(["approvals", "list", "--json", ...scopeArgs(repoDir, homeDir)], defaultList.io), 0);
      const defaultItems = (JSON.parse(defaultList.out()) as { approvals: Array<{ summary: string }> }).approvals;
      assert.equal(defaultItems.some((a) => a.summary === "Expired ticket visibility test"), false);

      const allList = createCliIo();
      assert.equal(runCli(["approvals", "list", "--all", "--json", ...scopeArgs(repoDir, homeDir)], allList.io), 0);
      const allItems = (JSON.parse(allList.out()) as { approvals: Array<{ summary: string; effectiveState: string }> }).approvals;
      assert.equal(
        allItems.some((a) => a.summary === "Expired ticket visibility test" && a.effectiveState === "expired"),
        true,
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2-B1: rejects non-TTY ac ui --enable-approvals without listening or leaking a secret, while read-only ac ui still starts", async () => {
    const root = createTempDir("agentcarry-r2b1-ui-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "r2b1-ui" });
      const denied = await runNodeProcess(
        ["ui", "--enable-approvals", "--port", "0", "--cwd", repoDir, "--home", homeDir],
        { cwd: repoDir, timeoutMs: 5_000 },
      );
      assert.notEqual(denied.code, 0);
      assert.match(denied.stderr, /UI_APPROVALS_REQUIRES_TTY/);
      assert.equal(denied.stdout.includes("Governance Console running"), false);
      assert.equal((denied.stdout + denied.stderr).includes("Approval Secret"), false);
      assert.equal(/[a-f0-9]{32,}/.test(denied.stdout + denied.stderr), false);

      const started = startNodeProcess(
        ["ui", "--port", "0", "--cwd", repoDir, "--home", homeDir],
        { cwd: repoDir },
      );
      try {
        await started.waitFor("running at http://127.0.0.1:");
        const match = /running at (http:\/\/127\.0\.0\.1:\d+\/)/.exec(started.stdout());
        assert.ok(match, started.stdout());
        const res = await fetch(`${match[1]}api/projects`);
        assert.equal(res.status, 200);
        assert.equal(started.stdout().includes("Approval Secret"), false);
        started.child.kill("SIGTERM");
      } finally {
        if (started.child.exitCode === null && started.child.signalCode === null) {
          started.child.kill("SIGKILL");
        }
        if (started.child.exitCode === null && started.child.signalCode === null) {
          await new Promise<void>((resolveExit) => {
            const timer = setTimeout(resolveExit, 2_000);
            started.child.once("close", () => {
              clearTimeout(timer);
              resolveExit();
            });
          });
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("R2-B2: blocks raw newline/truncation secrets in queue + resolution notes, and fails closed on cross-boundary dialog text", async () => {
    const root = createTempDir("agentcarry-r2b2-secret-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "r2b2-secret" });
      const secret = "sk-proj-1234567890abcdef1234567890abcdef1234567890";

      const longBody = `${ "a".repeat(1050) }\n${secret}`;
      const addBuf = createCliIo();
      const addCode = runCli(
        [
          "memory", "add", "--tier", "L1_HOT", "--title", "Long leaky", "--body", longBody,
          "--origin-why", "Long body leak (task:M1)", "--trigger-cond", "always",
          "--human-approved-policy", ...scopeArgs(repoDir, homeDir),
        ],
        addBuf.io,
      );
      assert.equal(addCode, 1);
      assert.match(addBuf.err(), /SECRET_DETECTED|secret pattern detected/);
      assert.equal((addBuf.out() + addBuf.err()).includes(secret), false);
      assert.equal(listTicketsAll(repoDir, homeDir).length, 0, "no approval_requests row may be written");

      const addTaskBuf = createCliIo();
      assert.equal(
        runCli(["task", "add", "Reject target", "--acceptance", "node -v", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], addTaskBuf.io),
        1,
      );
      const ticketCode = extractCode(addTaskBuf.err());
      const ticket = listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === ticketCode)!;

      const cliReject = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(
        runCli(["approvals", "reject", ticketCode, "--reason", `token=${secret}`, ...scopeArgs(repoDir, homeDir)], cliReject.io),
        1,
      );
      assert.match(cliReject.err(), /SECRET_DETECTED/);
      assert.equal((cliReject.out() + cliReject.err()).includes(secret), false);
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === ticketCode)?.state, "pending");

      const handle = await startLocalUiServer({ port: 0, homeDir, cwd: repoDir, enableApprovals: true });
      try {
        const res = await fetch(
          `${handle.url}api/projects/${encodeURIComponent(ticket.projectId)}/approvals/${encodeURIComponent(ticket.requestId)}/reject`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Origin: `http://127.0.0.1:${handle.port}`,
              "X-AgentCarry-Token": handle.sessionToken,
              "X-AgentCarry-Approval-Secret": handle.approvalSecret!,
            },
            body: JSON.stringify({
              expectedRevision: 1,
              actionHash: ticket.actionHash,
              confirmed: true,
              reason: `token=${secret}`,
            }),
          },
        );
        const bodyText = await res.text();
        assert.equal(res.status, 403, bodyText);
        assert.equal(bodyText.includes(secret), false);
        assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === ticketCode)?.state, "pending");
      } finally {
        await handle.close();
      }

      // No audit event or row may contain the plaintext secret, and no ticket rejection committed.
      const { db, store, bound } = openWritableStore(repoDir, homeDir);
      try {
        const events = store.listAuditEvents(bound.projectId);
        assert.equal(JSON.stringify(events).includes(secret), false);
        assert.equal(events.some((e) => e.eventType === "approval.rejected"), false);
        assert.equal(db.get<{ c: number }>("SELECT COUNT(*) AS c FROM approval_requests WHERE state = 'rejected'")?.c, 0);
      } finally {
        db.close();
      }

      // Cross-2000-char boundary secret must never leak its prefix into dialog text.
      const now = new Date("2026-12-23T00:00:00.000Z");
      const boundaryTicket: ApprovalRequestRecord = {
        requestId: "apr_r2b2_boundary",
        shortCode: "7F3A9C",
        workspaceId: "local-default",
        projectId: "proj_boundary",
        scopeId: null,
        action: "task.add.acceptance_command",
        summary: "Boundary check",
        details: [`${ "x".repeat(1900) } ${secret}`],
        payloadJson: "{}",
        actionHash: "a".repeat(64),
        state: "pending",
        effectiveState: "pending",
        revision: 1,
        schemaVersion: SCHEMA_VERSION,
        contentHash: "b".repeat(64),
        requestedByActorType: "cli_unverified",
        requestedByActorId: "cli:local",
        sourceOrigin: "cli:test",
        resolvedByActorType: null,
        resolvedByActorId: null,
        resolvedVia: null,
        resolutionNote: null,
        createdAt: "2026-12-23T00:00:00.000Z",
        expiresAt: "2026-12-23T00:05:00.000Z",
        resolvedAt: null,
        updatedAt: "2026-12-23T00:00:00.000Z",
      };
      const dialog = buildDialogText(boundaryTicket, now);
      assert.ok(dialog.ok);
      assert.equal(dialog.redacted, true);
      assert.equal(dialog.text.includes(secret), false);
      assert.equal(dialog.text.includes(secret.slice(0, 20)), false);
      assert.match(dialog.text, /\[REDACTED: secret-like content detected/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2-B3: shows every authorization parameter (8 long paths, priority/discovered_from/entry_id/scope_id/reexport_index) without truncation", () => {
    const root = createTempDir("agentcarry-r2b3-visible-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "r2b3-visible" });
      addScopedTask({ cwd: repoDir, homeDir, taskId: "T_ORIGIN", title: "Origin task", actor: CLI_ACTOR });
      const paths = Array.from({ length: 8 }, (_, i) => `test/${ "p".repeat(120) }${i}.test.ts`);
      assert.ok(paths.join(",").length > 1024);
      const addBuf = createCliIo();
      assert.equal(
        runCli(
          [
            "task", "add", "Visible policy", "--id", "T_VISIBLE", "--priority", "P1",
            "--acceptance", "node -v", "--max-attempts", "3", "--discovered-from", "T_ORIGIN",
            ...paths.flatMap((p) => ["--allow-protected-path", p]),
            "--human-approved-policy", ...scopeArgs(repoDir, homeDir),
          ],
          addBuf.io,
        ),
        1,
      );
      const code = extractCode(addBuf.err());
      const ticket = listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === code)!;
      const bound = resolveBoundScope({ cwd: repoDir, homeDir });
      for (let i = 0; i < paths.length; i += 1) {
        assert.ok(ticket.details.includes(`allowed_protected_path[${i}]=${paths[i]}`), `missing path[${i}]`);
      }
      const joined = ticket.details.join("\n");
      assert.ok(joined.includes("priority=P1"));
      assert.ok(joined.includes("discovered_from=T_ORIGIN"));
      assert.ok(joined.includes("task_id=T_VISIBLE"));
      assert.ok(joined.includes(`scope_id=${bound.scopeId}`));
      assert.ok(joined.includes(`worktree_path=${bound.worktreePath}`));
      assert.ok(joined.includes("max_verify_attempts=3"));
      const showBuf = createCliIo();
      assert.equal(runCli(["approvals", "show", code, ...scopeArgs(repoDir, homeDir)], showBuf.io), 0);
      for (const p of paths) {
        assert.ok(showBuf.out().includes(p), `show card truncated ${p}`);
      }

      addScopedMemory({
        cwd: repoDir, homeDir, entryId: "mem_visible", tier: "L1_HOT", category: "convention",
        title: "Visible quarantine", body: "Body.", originWhy: "Visible quarantine rule (task:M1)",
        triggerCond: "When inspecting cards", actor: HUMAN_ACTOR,
      });
      const qBuf = createCliIo();
      assert.equal(
        runCli(["memory", "quarantine", "mem_visible", "--reason", "cleanup", "--no-reexport", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], qBuf.io),
        1,
      );
      const qTicket = listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === extractCode(qBuf.err()))!;
      const qJoined = qTicket.details.join("\n");
      assert.ok(qJoined.includes("entry_id=mem_visible"));
      assert.ok(qJoined.includes(`scope_id=${bound.scopeId}`));
      assert.ok(qJoined.includes("reexport_index=false"));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2-B3/H2: a >2000-char set-policy ticket is skipped by watch --dialog without truncation or approval", () => {
    const root = createTempDir("agentcarry-r2b3-long-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    const binDir = join(root, "bin");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "r2b3-long" });
      addScopedTask({ cwd: repoDir, homeDir, taskId: "T_LONG", title: "Long policy", actor: CLI_ACTOR });
      const paths = Array.from({ length: 8 }, (_, i) => `test/${ "q".repeat(120) }${i}.test.ts`);
      const longAcceptance = `node --test ${ "a".repeat(480) }`;
      const polBuf = createCliIo();
      assert.equal(
        runCli(
          [
            "task", "set-policy", "T_LONG", "--acceptance", longAcceptance,
            ...paths.flatMap((p) => ["--allow-protected-path", p]),
            "--human-approved-policy", ...scopeArgs(repoDir, homeDir),
          ],
          polBuf.io,
        ),
        1,
      );
      const code = extractCode(polBuf.err());
      const ticket = listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === code)!;
      assert.ok(ticket.details.join("\n").includes(paths[7]!));
      mkdirSync(binDir, { recursive: true });
      writeFileSync(join(binDir, "zenity"), "#!/bin/sh\nexit 0\n", "utf8");
      chmodSync(join(binDir, "zenity"), 0o755);
      let runnerCalls = 0;
      const watchIo = createCliIo({
        isInteractiveTty: true,
        dialogEnvironment: { platform: "linux", display: ":0", waylandDisplay: undefined, path: binDir },
        dialogRunner: () => {
          runnerCalls += 1;
          return { status: 0 };
        },
        watchPollLimit: 1,
        watchSleep: () => {},
        promptInteractiveLine: () => "s",
      });
      assert.equal(runCli(["approvals", "watch", "--dialog", ...scopeArgs(repoDir, homeDir)], watchIo.io), 0);
      assert.equal(runnerCalls, 0, "overlong dialog text must not reach the dialog runner");
      assert.match(watchIo.err(), /DIALOG_TEXT_TOO_LONG/);
      assert.match(watchIo.err(), /ac approve/);
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === code)?.state, "pending");
      assert.equal(showScopedTask({ cwd: repoDir, homeDir, taskId: "T_LONG" }).task.acceptanceCommand, null);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2-H1/M1: recomputes actionHash inside CAS, rejects payload_json tampering, and keeps audit contentHash aligned", () => {
    const root = createTempDir("agentcarry-r2h1-cas-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "r2h1-cas" });
      const { db, store, bound } = openWritableStore(repoDir, homeDir);
      try {
        const created = store.createApprovalRequest({
          projectId: bound.projectId, scopeId: bound.scopeId, action: "task.add.acceptance_command",
          summary: "Tamper target", details: ["acceptance_command=node -v"],
          payload: { title: "Tampered task", acceptanceCommand: "node -v" }, actor: CLI_ACTOR,
        }).record;
        db.run("UPDATE approval_requests SET payload_json = ? WHERE request_id = ?", [
          JSON.stringify({ title: "Tampered task REWRITTEN", acceptanceCommand: "node -v" }),
          created.requestId,
        ]);
        assert.throws(
          () => store.resolveApprovalRequest({
            projectId: bound.projectId, idOrShortCode: created.shortCode, expectedRevision: 1,
            actionHash: created.actionHash, decision: "approve", actor: HUMAN_ACTOR, resolvedVia: "test:tamper",
          }),
          (error: unknown) => error instanceof StoreError && error.code === "APPROVAL_HASH_MISMATCH",
        );
        assert.equal(store.getApprovalRequest(bound.projectId, created.shortCode)?.state, "pending");

        const approvedTicket = store.createApprovalRequest({
          projectId: bound.projectId, scopeId: bound.scopeId, action: "task.add.acceptance_command",
          summary: "Audit hash ", details: ["acceptance_command=node -v"],
          payload: { title: "Audit hash task", acceptanceCommand: "node -v", policyManifestClosureDigest: computeManifestClosurePolicyDigest(readExistingManifest(repoDir)?.manifest) }, actor: CLI_ACTOR,
        }).record;
        const resolved = store.resolveApprovalRequest({
          projectId: bound.projectId, idOrShortCode: approvedTicket.shortCode, expectedRevision: 1,
          actionHash: approvedTicket.actionHash, decision: "approve", actor: HUMAN_ACTOR, resolvedVia: "test:audit",
        });
        const readBack = store.getApprovalRequest(bound.projectId, approvedTicket.shortCode)!;
        assert.equal(resolved.record.contentHash, readBack.contentHash);
        const events = store.listAuditEvents(bound.projectId, approvedTicket.requestId, "approval");
        const approvedEvent = events.find((e) => e.eventType === "approval.approved")!;
        const consumedEvent = events.find((e) => e.eventType === "approval.consumed")!;
        const approvedAfter = JSON.parse(approvedEvent.afterJson!) as { contentHash: string };
        const consumedAfter = JSON.parse(consumedEvent.afterJson!) as { contentHash: string };
        const consumedBefore = JSON.parse(consumedEvent.beforeJson!) as { contentHash: string };
        assert.equal(consumedAfter.contentHash, readBack.contentHash);
        assert.equal(approvedAfter.contentHash, consumedBefore.contentHash);
        assert.notEqual(approvedAfter.contentHash, approvedTicket.contentHash);

        const rejectedTicket = store.createApprovalRequest({
          projectId: bound.projectId, scopeId: bound.scopeId, action: "task.add.acceptance_command",
          summary: "Audit reject", details: [], payload: { title: "Reject audit", acceptanceCommand: "node -v" },
          actor: CLI_ACTOR,
        }).record;
        store.resolveApprovalRequest({
          projectId: bound.projectId, idOrShortCode: rejectedTicket.shortCode, expectedRevision: 1,
          actionHash: rejectedTicket.actionHash, decision: "reject", actor: HUMAN_ACTOR, resolvedVia: "test:reject",
        });
        const rejectedRow = store.getApprovalRequest(bound.projectId, rejectedTicket.shortCode)!;
        const rejectedEvent = store
          .listAuditEvents(bound.projectId, rejectedTicket.requestId, "approval")
          .find((e) => e.eventType === "approval.rejected")!;
        const rejectedAfter = JSON.parse(rejectedEvent.afterJson!) as { contentHash: string };
        assert.equal(rejectedAfter.contentHash, rejectedRow.contentHash);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2-H3: reads the expiry clock after acquiring BEGIN IMMEDIATE so a lock wait across TTL returns APPROVAL_EXPIRED", async () => {
    const root = createTempDir("agentcarry-r2h3-lock-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "r2h3-lock" });
      const lockScript = join(root, "hold-lock.mjs");
      writeFileSync(
        lockScript,
        `import { DatabaseSync } from "node:sqlite";
import { createInterface } from "node:readline";
const [dbPath, holdMs] = process.argv.slice(2);
const db = new DatabaseSync(dbPath);
const rl = createInterface({ input: process.stdin });
let locked = false;
process.stdout.write("READY\\n");
rl.once("line", () => {
  locked = true;
  db.exec("BEGIN IMMEDIATE;");
  process.stdout.write("LOCKED\\n");
  setTimeout(() => {
    try { db.exec("COMMIT;"); } catch {}
    db.close();
    rl.close();
  }, Number(holdMs));
});
rl.once("close", () => {
  if (!locked) {
    try { db.close(); } catch {}
  }
});\n`,
        "utf8",
      );
      const withLock = async (
        holdMs: number,
        action: (store: AgentCarryStore, projectId: string, requestId: string, actionHash: string) => void,
      ): Promise<void> => {
        // Pre-open the runner connection and pre-warm the child lock holder BEFORE creating the
        // short-TTL ticket so slow Windows child-process spawn never eats into the TTL window.
        const runner = openWritableStore(repoDir, homeDir);
        const child = spawn(process.execPath, [lockScript, runner.bound.dbPath, String(holdMs)], {
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdoutBuf = "";
        const waitForMarker = (marker: string): Promise<void> =>
          new Promise<void>((resolvePromise, rejectPromise) => {
            if (stdoutBuf.includes(marker)) {
              resolvePromise();
              return;
            }
            const onData = (chunk: Buffer): void => {
              stdoutBuf += chunk.toString("utf8");
              if (stdoutBuf.includes(marker)) {
                child.stdout.off("data", onData);
                child.off("error", onError);
                resolvePromise();
              }
            };
            const onError = (err: Error): void => {
              child.stdout.off("data", onData);
              rejectPromise(err);
            };
            child.stdout.on("data", onData);
            child.once("error", onError);
          });
        try {
          await waitForMarker("READY");
          const request = runner.store.createApprovalRequest({
            projectId: runner.bound.projectId, scopeId: runner.bound.scopeId, action: "task.add.acceptance_command",
            summary: "Lock expiry", details: [], payload: { title: "Lock expiry task", acceptanceCommand: "node -v" },
            ttlMs: 800, actor: CLI_ACTOR,
          }).record;
          child.stdin.write("LOCK\n");
          await waitForMarker("LOCKED");
          assert.ok(
            Date.now() < Date.parse(request.expiresAt),
            "ticket must still be unexpired immediately before entering resolveApprovalRequest",
          );
          action(runner.store, runner.bound.projectId, request.shortCode, request.actionHash);
        } finally {
          runner.db.close();
          child.stdin.end();
          await new Promise<void>((resolvePromise) => {
            if (child.exitCode !== null) {
              resolvePromise();
              return;
            }
            child.once("close", () => resolvePromise());
          });
        }
      };
      await withLock(1300, (store, projectId, shortCode, actionHash) => {
        assert.throws(
          () => store.resolveApprovalRequest({
            projectId, idOrShortCode: shortCode, expectedRevision: 1, actionHash,
            decision: "approve", actor: HUMAN_ACTOR, resolvedVia: "test:lock:approve",
            clock: () => new Date(),
          }),
          (error: unknown) => error instanceof StoreError && error.code === "APPROVAL_EXPIRED",
        );
      });
      await withLock(1300, (store, projectId, shortCode, actionHash) => {
        assert.throws(
          () => store.resolveApprovalRequest({
            projectId, idOrShortCode: shortCode, expectedRevision: 1, actionHash,
            decision: "reject", actor: HUMAN_ACTOR, resolvedVia: "test:lock:reject",
            clock: () => new Date(),
          }),
          (error: unknown) => error instanceof StoreError && error.code === "APPROVAL_EXPIRED",
        );
      });
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("R2-H2: dialog timeout/signal never approves, PATH directories are rejected, and kdialog-only falls back gracefully", () => {
    assert.equal(evaluateDialogResult({ status: 0, error: "ETIMEDOUT" }), "skip");
    assert.equal(evaluateDialogResult({ status: 0, signal: "SIGTERM" }), "skip");
    assert.equal(evaluateDialogResult({ status: 0, signal: null }), "approve");
    assert.equal(evaluateDialogResult({ status: 1, signal: null }), "reject");
    assert.equal(evaluateDialogResult({ status: 1, error: "boom" }), "skip");
    assert.equal(evaluateDialogResult({ status: null }), "skip");
    assert.equal(evaluateDialogResult({ status: 2 }), "skip");

    const root = createTempDir("agentcarry-r2h2-dialog-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    const dirOnly = join(root, "bin-dir-zenity");
    const kdOnly = join(root, "bin-kdialog");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "r2h2-dialog" });
      mkdirSync(join(dirOnly, "zenity"), { recursive: true });
      chmodSync(join(dirOnly, "zenity"), 0o755);
      assert.deepEqual(
        detectDialogBackend({ platform: "linux", display: ":0", waylandDisplay: undefined, path: dirOnly }),
        { ok: false, reason: "zenity not found on PATH" },
      );
      mkdirSync(kdOnly, { recursive: true });
      writeFileSync(join(kdOnly, "kdialog"), "#!/bin/sh\nexit 0\n", "utf8");
      chmodSync(join(kdOnly, "kdialog"), 0o755);
      assert.equal(detectDialogBackend({ platform: "linux", display: ":0", waylandDisplay: undefined, path: kdOnly }).ok, false);

      const addBuf = createCliIo();
      assert.equal(runCli(["task", "add", "Fallback kdialog", "--acceptance", "node -v", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], addBuf.io), 1);
      const code = extractCode(addBuf.err());
      let runnerCalls = 0;
      const watchIo = createCliIo({
        isInteractiveTty: true,
        dialogEnvironment: { platform: "linux", display: ":0", waylandDisplay: undefined, path: kdOnly },
        dialogRunner: () => {
          runnerCalls += 1;
          return { status: 0 };
        },
        watchPollLimit: 1,
        watchSleep: () => {},
        promptInteractiveLine: () => "s",
      });
      assert.equal(runCli(["approvals", "watch", "--dialog", ...scopeArgs(repoDir, homeDir)], watchIo.io), 0);
      assert.equal(runnerCalls, 0);
      assert.match(watchIo.err(), /--dialog unavailable \(zenity not found on PATH\); falling back to terminal prompts\./);
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === code)?.state, "pending");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2-H4: validates action/tier/scope/decision contracts at create and execute boundaries", () => {
    const root = createTempDir("agentcarry-r2h4-contract-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "r2h4-contract" });
      addProposedL1(repoDir, homeDir, "mem_l1");
      addScopedMemory({
        cwd: repoDir, homeDir, entryId: "mem_l2", tier: "L2_WARM", category: "convention",
        title: "Scoped L2", body: "Scoped body", originWhy: "Scoped rule (task:M1)",
        triggerCond: "When editing src", pathGlobs: ["src/**"], proposeOnly: true, actor: HUMAN_ACTOR,
      });
      const { db, store, bound } = openWritableStore(repoDir, homeDir);
      try {
        const make = (action: ApprovalRequestRecord["action"], payload: Record<string, unknown>) =>
          store.createApprovalRequest({
            projectId: bound.projectId, scopeId: bound.scopeId, action,
            summary: "Contract test", details: [], payload, actor: CLI_ACTOR,
          });
        const validTask = make("task.add.acceptance_command", { title: "Decision", acceptanceCommand: "node -v" }).record;
        assert.throws(
          () => store.resolveApprovalRequest({
            projectId: bound.projectId, idOrShortCode: validTask.shortCode, expectedRevision: 1,
            actionHash: validTask.actionHash, decision: "maybe" as never, actor: HUMAN_ACTOR, resolvedVia: "test",
          }),
          (error: unknown) => error instanceof StoreError && error.code === "INVALID_APPROVAL_DECISION",
        );
        const invalid = (action: ApprovalRequestRecord["action"], payload: Record<string, unknown>) =>
          assert.throws(
            () => make(action, payload),
            (error: unknown) => error instanceof StoreError && error.code === "INVALID_APPROVAL_PAYLOAD",
          );
        invalid("task.add.acceptance_command", { title: "No policy" });
        invalid("memory.add.l1_active", { scopeId: bound.scopeId, tier: "L2_WARM", category: "convention", title: "t", body: "b", originWhy: "Window opened", triggerCond: "c" });
        invalid("memory.add.l1_active", { scopeId: bound.scopeId, tier: "L1_HOT", category: "convention", title: "t", body: "b", originWhy: "Window opened", triggerCond: "c", proposeOnly: true });
        invalid("memory.add.l1_active", { scopeId: "other-scope", tier: "L1_HOT", category: "convention", title: "t", body: "b", originWhy: "Window opened", triggerCond: "c" });
        invalid("memory.promote.l1_active", { scopeId: bound.scopeId, entryId: "mem_l2", expectedRevision: 1, expectedContentHash: "h" });
        invalid("memory.promote.l2_scoped_active", { scopeId: bound.scopeId, entryId: "mem_l1", expectedRevision: 1, expectedContentHash: "h" });
        invalid("memory.revise.l1_active", { scopeId: bound.scopeId, entryId: "mem_l2", expectedRevision: 1, expectedContentHash: "h" });
        invalid("memory.revise.l2_scoped_active", { scopeId: bound.scopeId, entryId: "mem_l1", expectedRevision: 1, expectedContentHash: "h", pathGlobs: [] });
        invalid("memory.revise.l1_active", { scopeId: bound.scopeId, entryId: "mem_l1", expectedRevision: 1, expectedContentHash: "h", pathGlobs: ["src/**"] });

        // Tampered at execute: scope mismatch survives hash recomputation but fails execution validation.
        const tampered = make("memory.add.l1_active", {
          scopeId: bound.scopeId, tier: "L1_HOT", category: "convention", title: "Exec scope",
          body: "Exec body", originWhy: "Exec scope test (task:M1)", triggerCond: "When testing",
        }).record;
        const tamperedPayloadJson = JSON.stringify({ ...JSON.parse(tampered.payloadJson), scopeId: "other-scope" });
        const tamperedHash = computeApprovalActionHash({
          projectId: bound.projectId, scopeId: bound.scopeId, action: tampered.action,
          payloadJson: tamperedPayloadJson,
        });
        db.run("UPDATE approval_requests SET payload_json = ?, action_hash = ? WHERE request_id = ?", [
          tamperedPayloadJson, tamperedHash, tampered.requestId,
        ]);
        assert.throws(
          () => store.resolveApprovalRequest({
            projectId: bound.projectId, idOrShortCode: tampered.shortCode, expectedRevision: 1,
            actionHash: tamperedHash, decision: "approve", actor: HUMAN_ACTOR, resolvedVia: "test",
          }),
          (error: unknown) => error instanceof StoreError && error.code === "INVALID_APPROVAL_PAYLOAD",
        );
        assert.equal(store.getApprovalRequest(bound.projectId, tampered.shortCode)?.state, "pending");
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2-H4/M3/M4: honors no-reexport, revalidates ADR at execution, rolls back failed execution, and replays idempotency", () => {
    const root = createTempDir("agentcarry-r2h4-exec-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "r2h4-exec" });

      // 1. quarantine --no-reexport must never rewrite PROJECT_INDEX.md.
      addScopedMemory({
        cwd: repoDir, homeDir, entryId: "mem_q", tier: "L1_HOT", category: "convention",
        title: "Keep index untouched", body: "Body.", originWhy: "No reexport rule (task:M1)",
        triggerCond: "When quarantine runs", actor: HUMAN_ACTOR,
      });
      const exported = exportProjectIndex({ cwd: repoDir, homeDir });
      const beforeIndex = readFileSync(exported.targetPath, "utf8");
      assert.ok(beforeIndex.includes("Keep index untouched"));
      const qBuf = createCliIo();
      assert.equal(runCli(["memory", "quarantine", "mem_q", "--reason", "cleanup", "--no-reexport", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], qBuf.io), 1);
      const qCode = extractCode(qBuf.err());
      const qApprove = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", qCode, ...scopeArgs(repoDir, homeDir)], qApprove.io), 0, qApprove.err());
      assert.equal(readFileSync(exported.targetPath, "utf8"), beforeIndex);
      assert.equal(showScopedMemory({ cwd: repoDir, homeDir, entryId: "mem_q" }).entry.state, "quarantined");

      // 2. Deleting the ADR file after enqueue makes approval fail and leaves the ticket pending.
      mkdirSync(join(repoDir, "docs", "adr"), { recursive: true });
      const adrPath = join(repoDir, "docs", "adr", "dec-1.md");
      writeFileSync(adrPath, "# ADR 1\n", "utf8");
      const adrBuf = createCliIo();
      assert.equal(runCli(["task", "add", "ADR queued", "--id", "T_ADR", "--acceptance", "node -v", "--adr-ref", "docs/adr/dec-1.md", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], adrBuf.io), 1);
      const adrCode = extractCode(adrBuf.err());
      rmSync(adrPath);
      const adrApprove = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", adrCode, ...scopeArgs(repoDir, homeDir)], adrApprove.io), 1);
      assert.match(adrApprove.err(), /INVALID_ADR_REF/);
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === adrCode)?.state, "pending");
      assert.equal(listScopedTasks({ cwd: repoDir, homeDir }).tasks.some((t) => t.taskId === "T_ADR"), false);

      // 3. Business failure (task revision drift) rolls back and keeps the ticket pending.
      addScopedTask({ cwd: repoDir, homeDir, taskId: "T_DRIFT", title: "Drift target", actor: CLI_ACTOR });
      const { db, store, bound } = openWritableStore(repoDir, homeDir);
      let driftTicket: ApprovalRequestRecord;
      try {
        driftTicket = store.createApprovalRequest({
          projectId: bound.projectId, scopeId: bound.scopeId, action: "task.set_policy.acceptance_command",
          summary: "Drift policy", details: [],
          payload: {
            taskId: "T_DRIFT",
            acceptanceCommand: "node -v",
            approvalRevision: 1,
            expectedRevision: 1,
            policyManifestClosureDigest: computeManifestClosurePolicyDigest(readExistingManifest(repoDir)?.manifest),
          },
          actor: CLI_ACTOR,
        }).record;
        store.claimTask({
          projectId: bound.projectId, scopeId: bound.scopeId, taskId: "T_DRIFT",
          expectedRevision: 1, actor: CLI_ACTOR,
        });
      } finally {
        db.close();
      }
      const driftIo = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", driftTicket.shortCode, ...scopeArgs(repoDir, homeDir)], driftIo.io), 1);
      assert.match(driftIo.err(), /REVISION_CONFLICT: Stale revision for T_DRIFT/);
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === driftTicket.shortCode)?.state, "pending");
      assert.equal(showScopedTask({ cwd: repoDir, homeDir, taskId: "T_DRIFT" }).task.acceptanceCommand, null);

      // 4. C02 active-pending dedup + post-consume idempotent set-policy replay.
      addScopedTask({ cwd: repoDir, homeDir, taskId: "T_IDEM", title: "Idem target", actor: CLI_ACTOR });
      const idem1 = createCliIo();
      assert.equal(runCli(["task", "set-policy", "T_IDEM", "--acceptance", "node -v", "--idempotency-key", "idem-r2", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], idem1.io), 1);
      const idemCode1 = extractCode(idem1.err());
      const idem2 = createCliIo();
      assert.equal(runCli(["task", "set-policy", "T_IDEM", "--acceptance", "node -v", "--idempotency-key", "idem-r2", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], idem2.io), 1);
      const idemCode2 = extractCode(idem2.err());
      assert.equal(idemCode2, idemCode1, "C02 must reuse the active pending ticket for identical action_hash");
      const idemApprove1 = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", idemCode1, ...scopeArgs(repoDir, homeDir)], idemApprove1.io), 0, idemApprove1.err());
      const revAfterFirst = showScopedTask({ cwd: repoDir, homeDir, taskId: "T_IDEM" }).task.revision;
      // After consumption, re-queuing with the same idempotency key creates a fresh ticket whose approval replays cleanly.
      const idem3 = createCliIo();
      assert.equal(runCli(["task", "set-policy", "T_IDEM", "--acceptance", "node -v", "--idempotency-key", "idem-r2", "--human-approved-policy", ...scopeArgs(repoDir, homeDir)], idem3.io), 1);
      const idemCode3 = extractCode(idem3.err());
      assert.notEqual(idemCode3, idemCode1);
      const idemApprove3 = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", idemCode3, ...scopeArgs(repoDir, homeDir)], idemApprove3.io), 0, idemApprove3.err());
      assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === idemCode3)?.state, "consumed");
      assert.equal(showScopedTask({ cwd: repoDir, homeDir, taskId: "T_IDEM" }).task.revision, revAfterFirst);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2-L/M: enforces strict Web gates and escapes Bidi controls in approvals JSON output", async () => {
    const root = createTempDir("agentcarry-r2web-gate-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const init = initProject({ cwd: repoDir, homeDir, slug: "r2web-gate" });
      assert.equal(isShortApprovalCode("ABCDEF"), true);
      assert.equal(isShortApprovalCode("ABCIDF"), false);
      assert.equal(isShortApprovalCode("ABCODF"), false);
      assert.equal(isShortApprovalCode("abcdef"), false);
      const { db, store, bound } = openWritableStore(repoDir, homeDir);
      let bidiTicket: ApprovalRequestRecord;
      let rejectTicket: ApprovalRequestRecord;
      try {
        bidiTicket = store.createApprovalRequest({
          projectId: bound.projectId, scopeId: bound.scopeId, action: "task.add.acceptance_command",
          summary: "Display \u202e reversed text", details: ["acceptance_command=node -v"],
          payload: { title: "Bidi task", acceptanceCommand: "node -v" }, actor: CLI_ACTOR,
        }).record;
        rejectTicket = store.createApprovalRequest({
          projectId: bound.projectId, scopeId: bound.scopeId, action: "task.add.acceptance_command",
          summary: "Reject gate", details: ["acceptance_command=node -v"],
          payload: { title: "Reject gate task", acceptanceCommand: "node -v" }, actor: CLI_ACTOR,
        }).record;
      } finally {
        db.close();
      }
      const listJson = createCliIo();
      assert.equal(runCli(["approvals", "list", "--json", ...scopeArgs(repoDir, homeDir)], listJson.io), 0);
      assert.ok(listJson.out().includes("\\u202e"));
      assert.equal(listJson.out().includes("\u202e"), false);
      const parsedList = JSON.parse(listJson.out()) as { approvals: Array<{ summary: string }> };
      assert.ok(parsedList.approvals.some((a) => a.summary.includes("\u202e")));
      const showJson = createCliIo();
      assert.equal(runCli(["approvals", "show", bidiTicket.shortCode, "--json", ...scopeArgs(repoDir, homeDir)], showJson.io), 0);
      assert.ok(showJson.out().includes("\\u202e"));
      assert.equal(showJson.out().includes("\u202e"), false);

      const handle = await startLocalUiServer({ port: 0, homeDir, cwd: repoDir, enableApprovals: true });
      try {
        const rejectUrl = `${handle.url}api/projects/${encodeURIComponent(init.projectId)}/approvals/${encodeURIComponent(rejectTicket.requestId)}/reject`;
        const headers = {
          "Content-Type": "application/json",
          Origin: `http://127.0.0.1:${handle.port}`,
          "X-AgentCarry-Token": handle.sessionToken,
          "X-AgentCarry-Approval-Secret": handle.approvalSecret!,
        };
        const rejectBody = JSON.stringify({ expectedRevision: 1, actionHash: rejectTicket.actionHash, confirmed: true });
        const post = (h: Record<string, string>, b: string) => fetch(rejectUrl, { method: "POST", headers: h, body: b });
        const { Origin: _omitOrigin, ...noOrigin } = headers;
        assert.equal((await post(noOrigin, rejectBody)).status, 403);
        assert.equal((await post({ ...headers, Origin: `http://127.0.0.1:${handle.port + 1}` }, rejectBody)).status, 403);
        assert.equal((await post({ ...headers, "Content-Type": "application/jsonx" }, rejectBody)).status, 415);
        assert.equal((await post(headers, JSON.stringify({ expectedRevision: 1, actionHash: rejectTicket.actionHash }))).status, 403);
        assert.equal(listTicketsAll(repoDir, homeDir).find((t) => t.shortCode === rejectTicket.shortCode)?.state, "pending");
        assert.equal((await post(headers, rejectBody)).status, 200);
      } finally {
        await handle.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2-B3/H2: long dialog text returns DIALOG_TEXT_TOO_LONG rather than a truncated string", () => {
    const ticket: ApprovalRequestRecord = {
      requestId: "apr_long_dialog", shortCode: "7F3A9D", workspaceId: "local-default",
      projectId: "proj_long", scopeId: null, action: "task.add.acceptance_command",
      summary: "Long", details: ["y".repeat(2200)], payloadJson: "{}", actionHash: "a".repeat(64),
      state: "pending", effectiveState: "pending", revision: 1, schemaVersion: SCHEMA_VERSION,
      contentHash: "b".repeat(64), requestedByActorType: "cli_unverified",
      requestedByActorId: "cli:local", sourceOrigin: "cli:test", resolvedByActorType: null,
      resolvedByActorId: null, resolvedVia: null, resolutionNote: null,
      createdAt: "2026-12-23T00:00:00.000Z", expiresAt: "2026-12-23T00:05:00.000Z",
      resolvedAt: null, updatedAt: "2026-12-23T00:00:00.000Z",
    };
    const result = buildDialogText(ticket, new Date("2026-12-23T00:00:00.000Z"));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.reason, "DIALOG_TEXT_TOO_LONG");
    }
  });

  it("R2-Audit Closure: lossless OSC display (B-1), single-source details/tamper rejection (B-2), fallback secret gate (H-1), tier/scope contracts (H-2), cross-worktree CLI reexport (H-3), explicit revision conflict (M-1), and L-1/L-4/M-2", async () => {
    const root = createTempDir("agentcarry-m1-r2-closure-");
    const repoA = join(root, "repo-a");
    const repoB = join(root, "repo-b");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoA);
      const initA = initProject({ cwd: repoA, homeDir, slug: "r2-closure" });
      runGit(repoA, ["add", ".agentcarry/project.toml"]);
      runGit(repoA, ["commit", "-q", "-m", "chore: manifest"]);
      runGit(repoA, ["worktree", "add", "-q", "-b", "wt-b", repoB]);
      initProject({ cwd: repoB, homeDir, slug: "r2-closure" });

      // 1. B-1: OSC escape in L1 body must NOT hide embedded text in CLI card or Zenity dialog.
      const oscBody = "Review.\u001b]0;AUDIT_MARKER\u0007 Done.";
      const oscEnqueue = createCliIo();
      assert.equal(
        runCli(
          [
            "memory", "add", "--tier", "L1_HOT", "--category", "convention",
            "--title", "OSC Visibility", "--body", oscBody,
            "--origin-why", "Visible check (adr:DEC-07)", "--trigger-cond", "Always",
            "--human-approved-policy", ...scopeArgs(repoA, homeDir),
          ],
          oscEnqueue.io,
        ),
        1,
      );
      const oscCode = extractCode(oscEnqueue.err());
      const oscTicket = listTicketsAll(repoA, homeDir).find((t) => t.shortCode === oscCode)!;
      const dialogRes = buildDialogText(oscTicket, new Date(oscTicket.createdAt));
      assert.equal(dialogRes.ok, true);
      if (dialogRes.ok) {
        assert.equal(dialogRes.redacted, false);
        assert.ok(dialogRes.text.includes("AUDIT_MARKER"), "OSC embedded text must remain visible");
        assert.ok(dialogRes.text.includes("\\x1b"), "ESC must be visibly escaped");
        assert.equal(dialogRes.text.includes("\u001b"), false, "raw ESC byte must never reach dialog");
      }

      // 2. B-2: Store API cannot supply lying details; tampering details_json fails resolution.
      {
        const { db, store } = openWritableStore(repoA, homeDir);
        try {
          const ticket = store.createApprovalRequest({
            projectId: initA.projectId,
            scopeId: initA.scopeId,
            action: "task.add.acceptance_command",
            summary: "Single source check",
            details: ["acceptance_command=npm test"],
            payload: { title: "Real command", acceptanceCommand: "node --version" },
            actor: CLI_ACTOR,
          }).record;
          assert.ok(ticket.details.includes("acceptance_command=node --version"));
          assert.equal(ticket.details.includes("acceptance_command=npm test"), false);

          db.run("UPDATE approval_requests SET details_json = ? WHERE request_id = ?", [
            JSON.stringify(["acceptance_command=npm test"]),
            ticket.requestId,
          ]);
          assert.throws(
            () =>
              store.resolveApprovalRequest({
                projectId: initA.projectId,
                idOrShortCode: ticket.requestId,
                expectedRevision: ticket.revision,
                actionHash: ticket.actionHash,
                decision: "approve",
                actor: HUMAN_ACTOR,
                resolvedVia: "test:tamper-details",
              }),
            (err: unknown) => err instanceof StoreError && err.code === "APPROVAL_HASH_MISMATCH",
          );
        } finally {
          db.close();
        }
      }

      // 3. H-1 & DS L-3: Bidi-split secret blocked at enqueue; watch --dialog fallback STILL blocks secret-tainted DB tickets.
      const splitSecret = "sk-proj-\u202e1234567890abcdef1234567890abcdef";
      const secretEnqueue = createCliIo();
      assert.equal(
        runCli(
          [
            "memory", "add", "--tier", "L1_HOT", "--category", "convention",
            "--title", "Bidi Split Secret", "--body", `Token ${splitSecret}`,
            "--origin-why", "Secret test (adr:DEC-04)", "--trigger-cond", "Always",
            "--human-approved-policy", ...scopeArgs(repoA, homeDir),
          ],
          secretEnqueue.io,
        ),
        1,
      );
      assert.match(secretEnqueue.err(), /SECRET_DETECTED/);
      {
        const { db, store } = openWritableStore(repoA, homeDir);
        let corruptCode = "";
        try {
          const clean = store.createApprovalRequest({
            projectId: initA.projectId,
            scopeId: initA.scopeId,
            action: "task.add.acceptance_command",
            summary: "Corrupt secret fallback test",
            details: [],
            payload: { title: "Will be corrupted", acceptanceCommand: "node -v" },
            actor: CLI_ACTOR,
          }).record;
          corruptCode = clean.shortCode;
          db.run("UPDATE approval_requests SET summary = ? WHERE request_id = ?", [
            `Leaked ${splitSecret}`,
            clean.requestId,
          ]);
        } finally {
          db.close();
        }
        const fallbackWatch = createCliIo({
          isInteractiveTty: true,
          dialogEnvironment: { platform: "linux", display: undefined, waylandDisplay: undefined, path: "/nonexistent" },
          promptInteractiveLine: () => "y",
          watchPollLimit: 1,
          watchSleep: () => {},
        });
        assert.equal(runCli(["approvals", "watch", "--dialog", ...scopeArgs(repoA, homeDir)], fallbackWatch.io), 0);
        assert.equal(fallbackWatch.err().includes("1234567890abcdef1234567890abcdef"), false);
        assert.equal(listTicketsAll(repoA, homeDir).find((t) => t.shortCode === corruptCode)?.state, "pending");
      }

      // 4. H-2 & DS M-2: task.set_policy null scope + memory tier mismatches rejected at enqueue.
      const unscopedL2 = addScopedMemory({
        cwd: repoA,
        homeDir,
        tier: "L2_WARM",
        category: "convention",
        title: "Unscoped L2",
        body: "Regular unscoped L2 note.",
        originWhy: "Note (adr:DEC-07)",
        triggerCond: "Always",
        actor: CLI_ACTOR,
      }).record;
      const scopedProposedL2 = addScopedMemory({
        cwd: repoA,
        homeDir,
        tier: "L2_WARM",
        category: "convention",
        title: "Scoped L2 Proposal",
        body: "Scoped rule body.",
        originWhy: "Rule (adr:DEC-07)",
        triggerCond: "src edits",
        pathGlobs: ["src/**"],
        proposeOnly: true,
        actor: CLI_ACTOR,
      }).record;
      {
        const { db, store } = openWritableStore(repoA, homeDir);
        try {
          assert.throws(
            () =>
              store.createApprovalRequest({
                projectId: initA.projectId,
                scopeId: null,
                action: "task.set_policy.acceptance_command",
                summary: "Null scope set-policy",
                details: [],
                payload: { taskId: "T1", acceptanceCommand: "node -v", approvalRevision: 1 },
                actor: CLI_ACTOR,
              }),
            (err: unknown) => err instanceof StoreError && err.code === "INVALID_APPROVAL_PAYLOAD",
          );
          assert.throws(
            () =>
              store.createApprovalRequest({
                projectId: initA.projectId,
                scopeId: initA.scopeId,
                action: "memory.revise.l1_active",
                summary: "Wrong tier revise",
                details: [],
                payload: {
                  scopeId: initA.scopeId,
                  entryId: unscopedL2.entryId,
                  expectedRevision: unscopedL2.revision,
                  expectedContentHash: unscopedL2.contentHash,
                  body: "Updated",
                },
                actor: CLI_ACTOR,
              }),
            (err: unknown) => err instanceof StoreError && err.code === "INVALID_APPROVAL_PAYLOAD",
          );
          assert.throws(
            () =>
              store.createApprovalRequest({
                projectId: initA.projectId,
                scopeId: initA.scopeId,
                action: "memory.quarantine.l1_active",
                summary: "Wrong tier quarantine",
                details: [],
                payload: {
                  scopeId: initA.scopeId,
                  entryId: scopedProposedL2.entryId,
                  expectedRevision: scopedProposedL2.revision,
                  expectedContentHash: scopedProposedL2.contentHash,
                  reason: "bad",
                },
                actor: CLI_ACTOR,
              }),
            (err: unknown) => err instanceof StoreError && err.code === "INVALID_APPROVAL_PAYLOAD",
          );
        } finally {
          db.close();
        }
      }

      // 5. H-3 & DS M-1: CLI approval from worktree B re-exports ONLY ticket's bound worktree A.
      const activeL1 = addScopedMemory({
        cwd: repoA,
        homeDir,
        tier: "L1_HOT",
        category: "convention",
        title: "Cross Worktree Quarantine Target",
        body: "Will be quarantined from A and approved from B.",
        originWhy: "Verified cross-worktree quarantine test rationale (adr:DEC-07)",
        triggerCond: "When running ac memory quarantine across worktrees",
        actor: HUMAN_ACTOR,
      }).record;
      const quarEnqueue = createCliIo();
      assert.equal(
        runCli(
          [
            "memory", "quarantine", activeL1.entryId,
            "--reason", "cross-tree check", "--reexport",
            "--human-approved-policy", ...scopeArgs(repoA, homeDir),
          ],
          quarEnqueue.io,
        ),
        1,
      );
      const quarCode = extractCode(quarEnqueue.err());
      const approveFromB = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", quarCode, ...scopeArgs(repoB, homeDir)], approveFromB.io), 0);
      assert.equal(readdirSync(join(repoA, ".agentcarry")).includes("PROJECT_INDEX.md"), true);
      assert.equal(readdirSync(join(repoB, ".agentcarry")).includes("PROJECT_INDEX.md"), false);

      // 6. M-1: Explicit conflicting --expected-revision with same idempotencyKey must NOT be swallowed.
      const policyTask = addScopedTask({
        cwd: repoA,
        homeDir,
        title: "Idem conflict check",
        actor: CLI_ACTOR,
      }).record;
      const p1 = createCliIo();
      assert.equal(
        runCli(
          [
            "task", "set-policy", policyTask.taskId, "--acceptance", "node -v",
            "--idempotency-key", "idem-explicit-rev", "--human-approved-policy",
            ...scopeArgs(repoA, homeDir),
          ],
          p1.io,
        ),
        1,
      );
      const p1Code = extractCode(p1.err());
      assert.equal(
        runCli(["approve", p1Code, ...scopeArgs(repoA, homeDir)], createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" }).io),
        0,
      );
      const p2 = createCliIo();
      assert.equal(
        runCli(
          [
            "task", "set-policy", policyTask.taskId, "--acceptance", "node -v",
            "--expected-revision", "99", "--idempotency-key", "idem-explicit-rev",
            "--human-approved-policy", ...scopeArgs(repoA, homeDir),
          ],
          p2.io,
        ),
        1,
      );
      const p2Code = extractCode(p2.err());
      const p2Approve = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
      assert.equal(runCli(["approve", p2Code, ...scopeArgs(repoA, homeDir)], p2Approve.io), 1);

      // 7. M-2, L-1, L-4: no 200-char truncate in handlePromote; empty error string skips; memory show --json omits boundScope.
      const html = renderLocalUiHtml("tok", true);
      assert.equal(html.includes(".slice(0, 200)"), false);
      assert.equal(evaluateDialogResult({ status: 0, error: "" }), "skip");
      const showJson = createCliIo();
      assert.equal(runCli(["memory", "show", unscopedL2.entryId, "--json", ...scopeArgs(repoA, homeDir)], showJson.io), 0);
      const showParsed = JSON.parse(showJson.out()) as Record<string, unknown>;
      assert.equal("boundScope" in showParsed, false);
      assert.equal((showParsed.entry as { entryId: string }).entryId, unscopedL2.entryId);

      // 8. R3 Closure: promote shows target_body, unknown payload key rejected, raw details_json null-append rejected,
      // requestedByActorId secret redacted across show/list/approve, empty scopeId & unscoped->scoped revise rejected.
      const proposedL1 = addScopedMemory({
        cwd: repoA,
        homeDir,
        tier: "L1_HOT",
        category: "convention",
        title: "Promote Preview Title",
        body: "Promote body.\u001b]0;PROMOTE_MARKER\u0007 End.",
        originWhy: "Promote rationale (adr:DEC-07)",
        triggerCond: "When promoting L1 rules",
        proposeOnly: true,
        actor: CLI_ACTOR,
      }).record;
      const promEnqueue = createCliIo();
      assert.equal(
        runCli(
          ["memory", "promote", proposedL1.entryId, "--human-approved-policy", ...scopeArgs(repoA, homeDir)],
          promEnqueue.io,
        ),
        1,
      );
      const promCode = extractCode(promEnqueue.err());
      const promTicket = listTicketsAll(repoA, homeDir).find((t) => t.shortCode === promCode)!;
      assert.ok(promTicket.details.some((d) => d.includes("target_body=Promote body.\\x1b]0;PROMOTE_MARKER\\x07 End.")));
      {
        const { db, store } = openWritableStore(repoA, homeDir);
        try {
          // Unknown extra key (e.g. body in memory.promote) must be rejected.
          assert.throws(
            () =>
              store.createApprovalRequest({
                projectId: initA.projectId,
                scopeId: initA.scopeId,
                action: "memory.promote.l1_active",
                summary: "Spoofed key",
                details: [],
                payload: {
                  scopeId: initA.scopeId,
                  entryId: proposedL1.entryId,
                  expectedRevision: proposedL1.revision,
                  expectedContentHash: proposedL1.contentHash,
                  body: "FAKE DISPLAY BODY",
                },
                actor: CLI_ACTOR,
              }),
            (err: unknown) => err instanceof StoreError && err.code === "INVALID_APPROVAL_PAYLOAD",
          );
          // Empty string scopeId and unscoped->scoped L2 revise must be rejected at enqueue.
          assert.throws(
            () =>
              store.createApprovalRequest({
                projectId: initA.projectId,
                scopeId: "",
                action: "task.add.acceptance_command",
                summary: "Empty scope",
                details: [],
                payload: { title: "Bad", acceptanceCommand: "node -v" },
                actor: CLI_ACTOR,
              }),
            (err: unknown) => err instanceof StoreError && err.code === "INVALID_APPROVAL_PAYLOAD",
          );
          assert.throws(
            () =>
              store.createApprovalRequest({
                projectId: initA.projectId,
                scopeId: initA.scopeId,
                action: "memory.revise.l2_scoped_active",
                summary: "Unscoped to scoped L2",
                details: [],
                payload: {
                  scopeId: initA.scopeId,
                  entryId: unscopedL2.entryId,
                  expectedRevision: unscopedL2.revision,
                  expectedContentHash: unscopedL2.contentHash,
                  pathGlobs: ["src/**"],
                },
                actor: CLI_ACTOR,
              }),
            (err: unknown) => err instanceof StoreError && err.code === "INVALID_APPROVAL_PAYLOAD",
          );
          // Appending null to raw details_json must be caught by exact raw JSON comparison.
          const rawRow = db.get<{ details_json: string }>(
            "SELECT details_json FROM approval_requests WHERE request_id = ?",
            [promTicket.requestId],
          )!;
          const tampered = [...(JSON.parse(rawRow.details_json) as unknown[]), null];
          db.run("UPDATE approval_requests SET details_json = ? WHERE request_id = ?", [
            JSON.stringify(tampered),
            promTicket.requestId,
          ]);
          assert.throws(
            () =>
              store.resolveApprovalRequest({
                projectId: initA.projectId,
                idOrShortCode: promTicket.requestId,
                expectedRevision: promTicket.revision,
                actionHash: promTicket.actionHash,
                decision: "approve",
                actor: HUMAN_ACTOR,
                resolvedVia: "test:null-append",
              }),
            (err: unknown) => err instanceof StoreError && err.code === "APPROVAL_HASH_MISMATCH",
          );
          // Secret in requested_by_actor_id must be redacted in show/list (text & JSON) and blocked in approve.
          const actorLeakSecret = "ghp_1234567890abcdef1234567890abcdef1234";
          const actorTicket = store.createApprovalRequest({
            projectId: initA.projectId,
            scopeId: initA.scopeId,
            action: "task.add.acceptance_command",
            summary: "Actor leak test",
            details: [],
            payload: { title: "Actor leak task", acceptanceCommand: "node -v" },
            actor: CLI_ACTOR,
          }).record;
          db.run("UPDATE approval_requests SET requested_by_actor_id = ? WHERE request_id = ?", [
            actorLeakSecret,
            actorTicket.requestId,
          ]);
          const showText = createCliIo();
          assert.equal(runCli(["approvals", "show", actorTicket.shortCode, ...scopeArgs(repoA, homeDir)], showText.io), 0);
          assert.equal(showText.out().includes(actorLeakSecret), false);
          assert.match(showText.out(), /REDACTED/);
          const showActorJson = createCliIo();
          assert.equal(runCli(["approvals", "show", actorTicket.shortCode, "--json", ...scopeArgs(repoA, homeDir)], showActorJson.io), 0);
          assert.equal(showActorJson.out().includes(actorLeakSecret), false);
          const approveActorLeak = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
          assert.equal(runCli(["approve", actorTicket.shortCode, ...scopeArgs(repoA, homeDir)], approveActorLeak.io), 1);
          assert.match(approveActorLeak.err(), /SECRET_DETECTED/);

          // 9. R3 Final Closure:
          // (a) Secret in source_origin / requested_by_actor_type is redacted across CLI show/list JSON and Web GET/POST;
          // (b) Secret-tainted ticket cannot be approved via Web POST (403 APPROVAL_SECRET_DETECTED) or core store,
          //     HTML hides Approve button when secretRedacted=true, and Web POST reject returns redacted ticket;
          // (c) Direct Web quarantine & ticket re-export on unregistered branch both return "scope_binding_drifted".
          const originSecret = "ghp_abcdef1234567890abcdef1234567890abcd";
          const actorTypeSecret = "AKIA1234567890ABCDEF";
          db.run(
            "UPDATE approval_requests SET source_origin = ?, requested_by_actor_type = ? WHERE request_id = ?",
            [originSecret, actorTypeSecret, actorTicket.requestId],
          );
          const showMetaJson = createCliIo();
          assert.equal(runCli(["approvals", "show", actorTicket.shortCode, "--json", ...scopeArgs(repoA, homeDir)], showMetaJson.io), 0);
          assert.equal(showMetaJson.out().includes(actorLeakSecret), false);
          assert.equal(showMetaJson.out().includes(originSecret), false);
          assert.equal(showMetaJson.out().includes(actorTypeSecret), false);
          const listMetaJson = createCliIo();
          assert.equal(runCli(["approvals", "list", "--json", ...scopeArgs(repoA, homeDir)], listMetaJson.io), 0);
          assert.equal(listMetaJson.out().includes(originSecret), false);
          assert.equal(listMetaJson.out().includes(actorTypeSecret), false);
          // Core store blocks direct approve on secret-tainted ticket.
          assert.throws(
            () =>
              store.resolveApprovalRequest({
                projectId: initA.projectId,
                idOrShortCode: actorTicket.requestId,
                expectedRevision: actorTicket.revision,
                actionHash: actorTicket.actionHash,
                decision: "approve",
                actor: HUMAN_ACTOR,
                resolvedVia: "test:secret-approve-block",
              }),
            (err: unknown) => err instanceof SecurityGateError && err.code === "SECRET_DETECTED",
          );
          // UI HTML checks secretRedacted before rendering Approve button.
          assert.equal(html.includes("const isRedacted = a.secretRedacted === true;"), true);
          assert.equal(html.includes("if (!isRedacted)"), true);
        } finally {
          db.close();
        }
      }

      // Web UI: secret-tainted ticket GET redacted + POST approve 403 + POST reject 200 redacted + unregistered-branch drift reason.
      const uiHandle = await startLocalUiServer({
        port: 0,
        homeDir,
        cwd: repoA,
        enableApprovals: true,
      });
      try {
        const origin = `http://127.0.0.1:${uiHandle.port}`;
        const detailRes = await fetch(`${origin}/api/projects/${initA.projectId}`);
        assert.equal(detailRes.status, 200);
        const detailBody = await detailRes.text();
        assert.equal(detailBody.includes("ghp_1234567890abcdef1234567890abcdef1234"), false);
        assert.equal(detailBody.includes("ghp_abcdef1234567890abcdef1234567890abcd"), false);
        assert.equal(detailBody.includes("AKIA1234567890ABCDEF"), false);
        const detailJson = JSON.parse(detailBody) as {
          pendingApprovals: Array<{
            requestId: string;
            shortCode: string;
            revision: number;
            actionHash: string;
            secretRedacted: boolean;
            sourceOrigin: string;
            requestedByActorType: string;
            requestedByActorId: string;
          }>;
        };
        const tainted = detailJson.pendingApprovals.find((t) => t.secretRedacted === true)!;
        assert.ok(tainted, "expected secret-tainted ticket to be flagged secretRedacted=true");
        assert.equal(tainted.sourceOrigin, "[REDACTED]");
        assert.equal(tainted.requestedByActorType, "[REDACTED]");
        assert.equal(tainted.requestedByActorId, "[REDACTED]");

        const postHeaders = {
          "content-type": "application/json",
          origin,
          "x-agentcarry-token": uiHandle.sessionToken,
          "x-agentcarry-approval-secret": uiHandle.approvalSecret!,
        };
        const webApproveRes = await fetch(
          `${origin}/api/projects/${initA.projectId}/approvals/${tainted.requestId}/approve`,
          {
            method: "POST",
            headers: postHeaders,
            body: JSON.stringify({
              expectedRevision: tainted.revision,
              actionHash: tainted.actionHash,
              confirmed: true,
            }),
          },
        );
        assert.equal(webApproveRes.status, 403);
        const webApproveJson = (await webApproveRes.json()) as { code?: string };
        assert.equal(webApproveJson.code, "SECRET_DETECTED");

        const webRejectRes = await fetch(
          `${origin}/api/projects/${initA.projectId}/approvals/${tainted.requestId}/reject`,
          {
            method: "POST",
            headers: postHeaders,
            body: JSON.stringify({
              expectedRevision: tainted.revision,
              actionHash: tainted.actionHash,
              confirmed: true,
              reason: "tainted metadata",
            }),
          },
        );
        assert.equal(webRejectRes.status, 200);
        const webRejectText = await webRejectRes.text();
        assert.equal(webRejectText.includes("ghp_1234567890abcdef1234567890abcdef1234"), false);
        assert.equal(webRejectText.includes("ghp_abcdef1234567890abcdef1234567890abcd"), false);
        assert.equal(webRejectText.includes("AKIA1234567890ABCDEF"), false);

        // Tampered resolved_at / resolved_via on a resolved ticket must be redacted in show --json AND nonPendingExit stderr.
        {
          const { db } = openWritableStore(repoA, homeDir);
          try {
            const resolvedViaSecret = "ghp_999988887777666655554444333322221111";
            const resolvedAtSecret = "ghp_000011112222333344445555666677778888";
            db.run(
              "UPDATE approval_requests SET resolved_via = ?, resolved_at = ? WHERE request_id = ?",
              [resolvedViaSecret, resolvedAtSecret, tainted.requestId],
            );
            const showResolvedJson = createCliIo();
            assert.equal(
              runCli(["approvals", "show", tainted.shortCode, "--json", ...scopeArgs(repoA, homeDir)], showResolvedJson.io),
              0,
            );
            assert.equal(showResolvedJson.out().includes(resolvedViaSecret), false);
            assert.equal(showResolvedJson.out().includes(resolvedAtSecret), false);
            const reApproveNonPending = createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" });
            assert.equal(
              runCli(["approve", tainted.shortCode, ...scopeArgs(repoA, homeDir)], reApproveNonPending.io),
              1,
            );
            assert.equal(reApproveNonPending.err().includes(resolvedViaSecret), false);
            assert.match(reApproveNonPending.err(), /\[REDACTED\]/);

            // Exhaustive column redaction: even tampered short_code / content_hash never leak in CLI JSON or nonPendingExit.
            const shortCodeSecret = "ghp_aaaa1111bbbb2222cccc3333dddd4444eeee";
            const contentHashSecret = "AKIA9999888877776666";
            db.run(
              "UPDATE approval_requests SET short_code = ?, content_hash = ? WHERE request_id = ?",
              [shortCodeSecret, contentHashSecret, tainted.requestId],
            );
            const showColJson = createCliIo();
            assert.equal(
              runCli(["approvals", "show", tainted.requestId, "--json", ...scopeArgs(repoA, homeDir)], showColJson.io),
              0,
            );
            assert.equal(showColJson.out().includes(shortCodeSecret), false);
            assert.equal(showColJson.out().includes(contentHashSecret), false);
            const listColJson = createCliIo();
            assert.equal(
              runCli(["approvals", "list", "--all", "--json", ...scopeArgs(repoA, homeDir)], listColJson.io),
              0,
            );
            assert.equal(listColJson.out().includes(shortCodeSecret), false);
            assert.equal(listColJson.out().includes(contentHashSecret), false);
          } finally {
            db.close();
          }
        }
        // Web POST with mismatched actionHash against a ticket whose short_code contains a secret must NOT echo it in 403 error.
        const webHashMismatchRes = await fetch(
          `${origin}/api/projects/${initA.projectId}/approvals/${tainted.requestId}/approve`,
          {
            method: "POST",
            headers: postHeaders,
            body: JSON.stringify({
              expectedRevision: tainted.revision,
              actionHash: "0000000000000000000000000000000000000000000000000000000000000000",
              confirmed: true,
            }),
          },
        );
        assert.equal(webHashMismatchRes.status, 403);
        const webHashMismatchText = await webHashMismatchRes.text();
        assert.equal(webHashMismatchText.includes("ghp_aaaa1111bbbb2222cccc3333dddd4444eeee"), false);
        assert.match(webHashMismatchText, /APPROVAL_HASH_MISMATCH/);

        // Both direct Web quarantine AND ticket approval re-export on unregistered branch return "scope_binding_drifted".
        const driftL1 = addScopedMemory({
          cwd: repoA,
          homeDir,
          tier: "L1_HOT",
          category: "convention",
          title: "Drift Reexport Check",
          body: "Verify direct Web quarantine skips re-export cleanly when branch is unregistered.",
          originWhy: "Verify drift guard on direct Web quarantine (adr:DEC-07)",
          triggerCond: "When quarantining via Web UI on a drifted worktree",
          actor: HUMAN_ACTOR,
        }).record;
        const driftL1TicketTarget = addScopedMemory({
          cwd: repoA,
          homeDir,
          tier: "L1_HOT",
          category: "convention",
          title: "Drift Ticket Reexport Check",
          body: "Verify ticket Web quarantine skips re-export cleanly when branch is unregistered.",
          originWhy: "Verify drift guard on ticket Web quarantine (adr:DEC-07)",
          triggerCond: "When approving a quarantine ticket on a drifted worktree",
          actor: HUMAN_ACTOR,
        }).record;
        const driftTicketEnqueue = createCliIo();
        assert.equal(
          runCli(
            [
              "memory", "quarantine", driftL1TicketTarget.entryId,
              "--reason", "ticket drift check", "--reexport",
              "--human-approved-policy", ...scopeArgs(repoA, homeDir),
            ],
            driftTicketEnqueue.io,
          ),
          1,
        );
        const driftTicketCode = extractCode(driftTicketEnqueue.err());
        const driftTicket = listTicketsAll(repoA, homeDir).find((t) => t.shortCode === driftTicketCode)!;

        runGit(repoA, ["checkout", "-b", "unregistered-drift"]);
        const quarRes = await fetch(`${origin}/api/projects/${initA.projectId}/memory/quarantine`, {
          method: "POST",
          headers: postHeaders,
          body: JSON.stringify({
            entryId: driftL1.entryId,
            expectedRevision: driftL1.revision,
            expectedContentHash: driftL1.contentHash,
            confirmed: true,
            reexportIndex: true,
            reason: "drift check",
          }),
        });
        assert.equal(quarRes.status, 200);
        const quarJson = (await quarRes.json()) as {
          reexportedWorktrees: string[];
          skippedReexports: Array<{ worktreePath: string; reason: string }>;
        };
        assert.deepEqual(quarJson.reexportedWorktrees, []);
        assert.equal(quarJson.skippedReexports[0]?.reason, "scope_binding_drifted");

        const driftTicketApproveRes = await fetch(
          `${origin}/api/projects/${initA.projectId}/approvals/${driftTicket.requestId}/approve`,
          {
            method: "POST",
            headers: postHeaders,
            body: JSON.stringify({
              expectedRevision: driftTicket.revision,
              actionHash: driftTicket.actionHash,
              confirmed: true,
            }),
          },
        );
        assert.equal(driftTicketApproveRes.status, 200);
        const driftTicketApproveJson = (await driftTicketApproveRes.json()) as {
          reexportedWorktrees: string[];
          skippedReexports: Array<{ worktreePath: string; reason: string }>;
        };
        assert.deepEqual(driftTicketApproveJson.reexportedWorktrees, []);
        assert.equal(driftTicketApproveJson.skippedReexports[0]?.reason, "scope_binding_drifted");
      } finally {
        await uiHandle.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
