import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import {
  applySetup,
  renderAgentsRulesBridge,
  renderCursorRulesMdc,
} from "../dist/adapters/index.js";
import {
  runBackupCliAsync,
  runCli,
  runRestoreCliAsync,
  type CliIo,
} from "../dist/cli/index.js";
import {
  APPROVAL_ACTIONS,
  AgentCarryStore,
  CORE_MIGRATIONS,
  SCHEMA_VERSION,
  initProject,
  isProtectedTestOrConfigPath,
  openNodeSqliteAdapter,
  primeScope,
  readExistingManifest,
  resolveBoundScope,
  runMigrations,
  showScopedTask,
  type ActorContext,
} from "../dist/core/index.js";
import { AGENTCARRY_MCP_TOOLS } from "../dist/mcp/server.js";
import { renderLocalUiHtml } from "../dist/ui/html.js";
import { startLocalUiServer, type UiProjectSummary } from "../dist/ui/server.js";

const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
const CLI_DIST_PATH = fileURLToPath(new URL("../dist/cli/index.js", import.meta.url));

const SYNTHETIC_SECRET = "ghp_" + "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";

const CLI_ACTOR: ActorContext = {
  actorType: "cli_unverified",
  actorId: "cli:v161-tester",
  sourceOrigin: "test:v161",
};

function createTempSandbox(prefix = "ac-v161-"): {
  readonly root: string;
  readonly repoDir: string;
  readonly homeDir: string;
  readonly cleanup: () => void;
} {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const repoDir = join(root, "repo");
  const homeDir = join(root, "home");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "AC v161 Tester"], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "v161@example.local"], { cwd: repoDir, stdio: "ignore" });
  writeFileSync(join(repoDir, "README.md"), "# v1.6.1 Sandbox\n", "utf8");
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" });
  execFileSync("git", ["commit", "-q", "-m", "chore: initial commit"], { cwd: repoDir, stdio: "ignore" });
  return {
    root,
    repoDir,
    homeDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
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

function assertWaitErrorJson(stdout: string, requestId: string): void {
  assert.deepEqual(JSON.parse(stdout), {
    schemaVersion: 1,
    requestId,
    action: null,
    actionHash: null,
    scopeId: null,
    effectiveState: null,
    waitOutcome: "error",
    execution: null,
  });
}

function extractPendingReceipt(stderrText: string): {
  readonly shortCode: string;
  readonly requestId: string;
  readonly actionHash: string;
} {
  const codeMatch = /PENDING_HUMAN_APPROVAL \(code=([A-Z2-9]{6}), expires=5m\)/.exec(stderrText);
  const reqMatch = /request_id=(apr_[A-Za-z0-9._:-]+)/.exec(stderrText);
  const hashMatch = /action_hash=([0-9a-f]{64})/.exec(stderrText);
  assert.ok(codeMatch && reqMatch && hashMatch, `expected receipt fields in stderr:\n${stderrText}`);
  return {
    shortCode: codeMatch[1]!,
    requestId: reqMatch[1]!,
    actionHash: hashMatch[1]!,
  };
}

describe("v1.6.1 APPROVAL-WAIT-01, MCP handoff CAS, SKILL upgrade & PROTECTED_PATH_RES", () => {
  it("P01, P02, P08, P11: emits machine receipt, waits read-only for TTY approval, and enforces real verify + done", () => {
    const sb = createTempSandbox();
    try {
      initProject({ cwd: sb.repoDir, homeDir: sb.homeDir });
      execFileSync("git", ["add", ".agentcarry/project.toml"], { cwd: sb.repoDir, stdio: "ignore" });
      execFileSync("git", ["commit", "-q", "-m", "chore: commit manifest"], { cwd: sb.repoDir, stdio: "ignore" });

      // P01: Non-interactive policy request parks pending ticket with code, request_id, and action_hash.
      const enqBuf = createCliIo();
      const enqExit = runCli(
        [
          "task",
          "add",
          "Wait completion flow",
          "--id",
          "T-WAIT-1",
          "--acceptance",
          'node -e "console.log(process.versions.node)"',
          "--human-approved-policy",
          ...scopeArgs(sb.repoDir, sb.homeDir),
        ],
        enqBuf.io,
      );
      assert.notEqual(enqExit, 0);
      const receipt = extractPendingReceipt(enqBuf.err());
      assert.throws(() => showScopedTask({ cwd: sb.repoDir, homeDir: sb.homeDir, taskId: "T-WAIT-1" }));

      // P08 (pre-consume): `ac approvals show --json` returns `execution: null` while pending.
      const showPendingBuf = createCliIo();
      assert.equal(
        runCli(
          ["approvals", "show", receipt.requestId, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)],
          showPendingBuf.io,
        ),
        0,
      );
      const showPendingJson = JSON.parse(showPendingBuf.out()) as {
        effectiveState: string;
        execution: unknown;
      };
      assert.equal(showPendingJson.effectiveState, "pending");
      assert.equal(showPendingJson.execution, null);

      // P02: Wait polls read-only; during first sleep, an interactive human TTY approves the ticket.
      let sleepCalls = 0;
      const waitBuf = createCliIo({
        watchSleep: () => {
          sleepCalls += 1;
          if (sleepCalls === 1) {
            const approveBuf = createCliIo({
              isInteractiveTty: true,
              promptInteractiveLine: () => "y",
            });
            const approveExit = runCli(
              ["approve", receipt.shortCode, ...scopeArgs(sb.repoDir, sb.homeDir)],
              approveBuf.io,
            );
            assert.equal(approveExit, 0, approveBuf.err());
          }
        },
      });
      const waitExit = runCli(
        [
          "approvals",
          "wait",
          receipt.requestId,
          "--timeout-sec",
          "10",
          "--action-hash",
          receipt.actionHash,
          "--json",
          ...scopeArgs(sb.repoDir, sb.homeDir),
        ],
        waitBuf.io,
      );
      assert.equal(waitExit, 0, waitBuf.err());
      assert.equal(sleepCalls, 1);
      const waitJson = JSON.parse(waitBuf.out()) as {
        schemaVersion: number;
        requestId: string;
        actionHash: string;
        effectiveState: string;
        waitOutcome: string;
        execution: { kind: string; entityId: string; revision: number };
      };
      assert.equal(waitJson.schemaVersion, 1);
      assert.equal(waitJson.requestId, receipt.requestId);
      assert.equal(waitJson.actionHash, receipt.actionHash);
      assert.equal(waitJson.effectiveState, "consumed");
      assert.equal(waitJson.waitOutcome, "completed");
      assert.deepEqual(waitJson.execution, {
        kind: "task",
        entityId: "T-WAIT-1",
        revision: 1,
      });

      // P08 (post-consume): `ac approvals show --json` attaches verified `execution`.
      const showConsumedBuf = createCliIo();
      assert.equal(
        runCli(
          ["approvals", "show", receipt.requestId, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)],
          showConsumedBuf.io,
        ),
        0,
      );
      const showConsumedJson = JSON.parse(showConsumedBuf.out()) as {
        effectiveState: string;
        execution: { kind: string; entityId: string; revision: number };
      };
      assert.equal(showConsumedJson.effectiveState, "consumed");
      assert.deepEqual(showConsumedJson.execution, waitJson.execution);

      // P11: Policy approval does NOT close the task; claim -> verify -> done is still enforced.
      const prematureDone = createCliIo();
      assert.notEqual(
        runCli(["task", "done", "T-WAIT-1", ...scopeArgs(sb.repoDir, sb.homeDir)], prematureDone.io),
        0,
      );
      assert.equal(
        runCli(["task", "claim", "T-WAIT-1", ...scopeArgs(sb.repoDir, sb.homeDir)], createCliIo().io),
        0,
      );
      assert.equal(
        runCli(["verify", "T-WAIT-1", ...scopeArgs(sb.repoDir, sb.homeDir)], createCliIo().io),
        0,
      );
      assert.equal(
        runCli(["task", "done", "T-WAIT-1", ...scopeArgs(sb.repoDir, sb.homeDir)], createCliIo().io),
        0,
      );
      const finalTask = showScopedTask({ cwd: sb.repoDir, homeDir: sb.homeDir, taskId: "T-WAIT-1" });
      assert.equal(finalTask.task.status, "done");
    } finally {
      sb.cleanup();
    }
  });

  it("P03, P04, P07 & 122s long-approval recovery: handles 60s timeouts, Web UI approval at t=122s, and post-restart recovery with zero duplicate execution", async () => {
    const sb = createTempSandbox();
    const ui = await startLocalUiServer({
      port: 0,
      homeDir: sb.homeDir,
      cwd: sb.repoDir,
      enableApprovals: true,
      approvalSecret: "ui-secret-v161-long-wait",
    });
    try {
      const initRes = initProject({ cwd: sb.repoDir, homeDir: sb.homeDir });
      let clockMs = Date.now();

      const enqBuf = createCliIo();
      assert.notEqual(
        runCli(
          [
            "task",
            "add",
            "Approved at 122 seconds",
            "--id",
            "T-122S",
            "--acceptance",
            'node -e "console.log(process.versions.node)"',
            "--human-approved-policy",
            ...scopeArgs(sb.repoDir, sb.homeDir),
          ],
          enqBuf.io,
        ),
        0,
      );
      const receipt = extractPendingReceipt(enqBuf.err());

      // 1st wait (0s -> 60s): P07 timeout returns exit 3, ticket remains pending and uncancelled.
      const wait1 = createCliIo({
        now: () => new Date(clockMs),
        watchSleep: (ms) => {
          clockMs += ms;
        },
      });
      assert.equal(
        runCli(
          [
            "approvals",
            "wait",
            receipt.requestId,
            "--timeout-sec",
            "60",
            "--interval-ms",
            "5000",
            "--json",
            ...scopeArgs(sb.repoDir, sb.homeDir),
          ],
          wait1.io,
        ),
        3,
      );
      const wait1Json = JSON.parse(wait1.out()) as { waitOutcome: string; effectiveState: string };
      assert.equal(wait1Json.waitOutcome, "timeout");
      assert.equal(wait1Json.effectiveState, "pending");

      // 2nd wait (60s -> 120s): still pending at 120s -> exit 3.
      const wait2 = createCliIo({
        now: () => new Date(clockMs),
        watchSleep: (ms) => {
          clockMs += ms;
        },
      });
      assert.equal(
        runCli(
          [
            "approvals",
            "wait",
            receipt.requestId,
            "--timeout-sec",
            "60",
            "--interval-ms",
            "5000",
            "--json",
            ...scopeArgs(sb.repoDir, sb.homeDir),
          ],
          wait2.io,
        ),
        3,
      );

      // P03: Human approves via cross-project Web UI at t=122s while agent is continuing / restarting.
      clockMs += 2000; // t = 122s (within 300s TTL)
      const detailRes = await fetch(`${ui.url}api/projects/${initRes.projectId}`, {
        headers: { Origin: ui.url.slice(0, -1) },
      });
      assert.equal(detailRes.status, 200);
      const detail = (await detailRes.json()) as {
        pendingApprovals: Array<{ requestId: string; revision: number; actionHash: string }>;
      };
      const uiTicket = detail.pendingApprovals.find((t) => t.requestId === receipt.requestId);
      assert.ok(uiTicket);

      const approveRes = await fetch(
        `${ui.url}api/projects/${initRes.projectId}/approvals/${receipt.requestId}/approve`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ui.url.slice(0, -1),
            "X-AgentCarry-Token": ui.sessionToken,
            "X-AgentCarry-Approval-Secret": "ui-secret-v161-long-wait",
          },
          body: JSON.stringify({
            expectedRevision: uiTicket.revision,
            actionHash: uiTicket.actionHash,
            confirmed: true,
          }),
        },
      );
      assert.equal(approveRes.status, 200);

      // P03 & P04: Both immediate online re-poll and simulated restarted session recover exit 0 with zero re-execution.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const resumeBuf = createCliIo({
          now: () => new Date(clockMs),
          watchSleep: () => {
            assert.fail("already-consumed ticket must return immediately without sleeping");
          },
        });
        assert.equal(
          runCli(
            ["approvals", "wait", receipt.requestId, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)],
            resumeBuf.io,
          ),
          0,
        );
        const resumed = JSON.parse(resumeBuf.out()) as {
          waitOutcome: string;
          execution: { kind: string; entityId: string; revision: number };
        };
        assert.equal(resumed.waitOutcome, "completed");
        assert.deepEqual(resumed.execution, { kind: "task", entityId: "T-122S", revision: 1 });
      }

      // Recovery in a separate CLI must use only the original receipt and scope.
      const restarted = JSON.parse(
        execFileSync(
          process.execPath,
          [CLI_DIST_PATH, "approvals", "wait", receipt.requestId, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)],
          { encoding: "utf8", timeout: 15_000 },
        ),
      );
      assert.equal(restarted.waitOutcome, "completed");
      assert.deepEqual(restarted.execution, { kind: "task", entityId: "T-122S", revision: 1 });

      const bound = resolveBoundScope({ cwd: sb.repoDir, homeDir: sb.homeDir });
      const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      try {
        const store = new AgentCarryStore(db);
        const consumedEvents = store
          .listAuditEvents(bound.projectId, receipt.requestId, "approval")
          .filter((e) => e.eventType === "approval.consumed");
        assert.equal(consumedEvents.length, 1, "bound operation must execute at most once");
      } finally {
        db.close();
      }
    } finally {
      await ui.close();
      sb.cleanup();
    }
  });

  it("P05, P06, N10: returns exit 4 on rejection, exit 5 on natural expiry, and performs strictly zero SQLite writes", () => {
    const sb = createTempSandbox();
    try {
      initProject({ cwd: sb.repoDir, homeDir: sb.homeDir });
      const bound = resolveBoundScope({ cwd: sb.repoDir, homeDir: sb.homeDir });

      // P05: Rejected ticket -> exit 4.
      const rejEnq = createCliIo();
      runCli(
        [
          "task",
          "add",
          "Rejected task",
          "--id",
          "T-REJ",
          "--acceptance",
          'node -e "console.log(process.versions.node)"',
          "--human-approved-policy",
          ...scopeArgs(sb.repoDir, sb.homeDir),
        ],
        rejEnq.io,
      );
      const rejReceipt = extractPendingReceipt(rejEnq.err());
      const rejectExit = runCli(
        [
          "approvals",
          "reject",
          rejReceipt.shortCode,
          "--reason",
          "wrong command",
          ...scopeArgs(sb.repoDir, sb.homeDir),
        ],
        createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" }).io,
      );
      assert.equal(rejectExit, 0);

      const waitRejBuf = createCliIo();
      assert.equal(
        runCli(
          ["approvals", "wait", rejReceipt.requestId, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)],
          waitRejBuf.io,
        ),
        4,
      );
      const waitRejJson = JSON.parse(waitRejBuf.out()) as {
        waitOutcome: string;
        effectiveState: string;
        execution: unknown;
      };
      assert.equal(waitRejJson.waitOutcome, "rejected");
      assert.equal(waitRejJson.effectiveState, "rejected");
      assert.equal(waitRejJson.execution, null);
      assert.throws(() => showScopedTask({ cwd: sb.repoDir, homeDir: sb.homeDir, taskId: "T-REJ" }));

      // P06 & N10: Natural expiry via controlled clock -> exit 5, zero mutations to `state` or `audit_events`.
      const expEnq = createCliIo();
      runCli(
        [
          "task",
          "add",
          "Expiring task",
          "--id",
          "T-EXP",
          "--acceptance",
          'node -e "console.log(process.versions.node)"',
          "--human-approved-policy",
          ...scopeArgs(sb.repoDir, sb.homeDir),
        ],
        expEnq.io,
      );
      const expReceipt = extractPendingReceipt(expEnq.err());

      const readDbState = (): { rawState: string; eventCount: number; expiresAt: string } => {
        const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
        try {
          const row = db.get<{ state: string; expires_at: string }>(
            "SELECT state, expires_at FROM approval_requests WHERE request_id = ?",
            [expReceipt.requestId],
          );
          const countRow = db.get<{ cnt: number }>("SELECT COUNT(*) AS cnt FROM audit_events");
          return {
            rawState: row!.state,
            expiresAt: row!.expires_at,
            eventCount: Number(countRow!.cnt),
          };
        } finally {
          db.close();
        }
      };

      const beforeWait = readDbState();
      assert.equal(beforeWait.rawState, "pending");

      let clockMs = Date.parse(beforeWait.expiresAt) - 1000;
      const waitExpBuf = createCliIo({
        now: () => new Date(clockMs),
        watchSleep: (ms) => {
          clockMs += ms;
        },
      });
      assert.equal(
        runCli(
          [
            "approvals",
            "wait",
            expReceipt.requestId,
            "--timeout-sec",
            "10",
            "--interval-ms",
            "500",
            "--json",
            ...scopeArgs(sb.repoDir, sb.homeDir),
          ],
          waitExpBuf.io,
        ),
        5,
      );
      const waitExpJson = JSON.parse(waitExpBuf.out()) as {
        waitOutcome: string;
        effectiveState: string;
        execution: unknown;
      };
      assert.equal(waitExpJson.waitOutcome, "expired");
      assert.equal(waitExpJson.effectiveState, "expired");
      assert.equal(waitExpJson.execution, null);

      const afterWait = readDbState();
      assert.equal(afterWait.rawState, "pending", "read-only wait must never mutate stored state column");
      assert.equal(afterWait.eventCount, beforeWait.eventCount, "read-only wait must append zero audit events");
    } finally {
      sb.cleanup();
    }
  });

  it("P09: ac ui /api/projects reports multi-project pendingApprovalCount (0 on pre-v9 DBs) and renders cross-project navigation with zero persistent secrets", async () => {
    const sb1 = createTempSandbox("ac-v161-ui1-");
    const repo2 = join(sb1.root, "repo2");
    mkdirSync(repo2, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo2, stdio: "ignore" });
    execFileSync("git", ["config", "user.name", "Tester"], { cwd: repo2, stdio: "ignore" });
    execFileSync("git", ["config", "user.email", "t@example.local"], { cwd: repo2, stdio: "ignore" });
    writeFileSync(join(repo2, "README.md"), "# Repo 2\n", "utf8");
    execFileSync("git", ["add", "."], { cwd: repo2, stdio: "ignore" });
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo2, stdio: "ignore" });

    try {
      const p1 = initProject({ cwd: sb1.repoDir, homeDir: sb1.homeDir });
      const p2 = initProject({ cwd: repo2, homeDir: sb1.homeDir });

      // Enqueue 2 pending tickets in repo2, 0 in repo1.
      for (const id of ["T-UI-A", "T-UI-B"]) {
        runCli(
          [
            "task",
            "add",
            id,
            "--id",
            id,
            "--acceptance",
            'node -e "console.log(process.versions.node)"',
            "--human-approved-policy",
            ...scopeArgs(repo2, sb1.homeDir),
          ],
          createCliIo().io,
        );
      }

      // Synthesize a legacy pre-v9 (Schema v8) project DB lacking `approval_requests`.
      const legacyProjId = "ac_proj_legacy_v8_0000000000000000";
      const legacyDir = join(sb1.homeDir, "projects", legacyProjId);
      mkdirSync(legacyDir, { recursive: true });
      const legacyDb = openNodeSqliteAdapter(join(legacyDir, "state.db"));
      try {
        runMigrations(legacyDb, CORE_MIGRATIONS.filter((m) => m.version <= 8));
        const store = new AgentCarryStore(legacyDb);
        store.registerProject({
          projectId: legacyProjId,
          slug: "legacy-v8",
          canonicalRootPath: join(sb1.root, "legacy"),
          actor: CLI_ACTOR,
        });
      } finally {
        legacyDb.close();
      }

      const secret = "top-secret-out-of-band-token-999";
      const ui = await startLocalUiServer({
        port: 0,
        homeDir: sb1.homeDir,
        enableApprovals: true,
        approvalSecret: secret,
      });
      try {
        const res = await fetch(`${ui.url}api/projects`);
        assert.equal(res.status, 200);
        const body = (await res.json()) as { projects: UiProjectSummary[] };
        const byId = new Map(body.projects.map((p) => [p.projectId, p]));
        assert.equal(byId.get(p1.projectId)?.pendingApprovalCount, 0);
        assert.equal(byId.get(p2.projectId)?.pendingApprovalCount, 2);
        assert.equal(byId.get(legacyProjId)?.pendingApprovalCount, 0);

        const html = renderLocalUiHtml("csrf-tok", true);
        assert.ok(html.includes("Total Pending Approvals:"));
        assert.ok(html.includes("Jump to Next Pending"));
        assert.equal(html.includes(secret), false);
        assert.equal(html.includes("localStorage"), false);
      } finally {
        await ui.close();
      }
    } finally {
      sb1.cleanup();
    }
  });

  it("P10 & N08: PROTECTED_PATH_RES blocks dirty and post-baseline committed Go/pytest/Vite/monorepo configs while allowing ordinary scripts/", () => {
    for (const protectedRel of [
      "foo_test.go",
      "pkg/auth/handler_test.go",
      "conftest.py",
      "services/api/conftest.py",
      "vite.config.ts",
      "packages/web/vite.config.mts",
      "turbo.json",
      "nx.json",
      "packages/sub/nx.json",
    ]) {
      assert.equal(
        isProtectedTestOrConfigPath(protectedRel),
        true,
        `expected ${protectedRel} to be protected`,
      );
    }
    for (const allowedRel of ["scripts/helper.mjs", "scripts/build.sh", "src/app.ts", "docs/notes.md"]) {
      assert.equal(
        isProtectedTestOrConfigPath(allowedRel),
        false,
        `expected ${allowedRel} NOT to be classified as protected`,
      );
    }

    const sb = createTempSandbox();
    try {
      mkdirSync(join(sb.repoDir, "scripts"), { recursive: true });
      writeFileSync(join(sb.repoDir, "foo_test.go"), "package main\n", "utf8");
      writeFileSync(join(sb.repoDir, "conftest.py"), "# root fixture\n", "utf8");
      writeFileSync(join(sb.repoDir, "vite.config.ts"), "export default {};\n", "utf8");
      writeFileSync(join(sb.repoDir, "turbo.json"), "{}\n", "utf8");
      writeFileSync(join(sb.repoDir, "nx.json"), "{}\n", "utf8");
      writeFileSync(join(sb.repoDir, "scripts/helper.mjs"), "export const ok = true;\n", "utf8");
      execFileSync("git", ["add", "."], { cwd: sb.repoDir, stdio: "ignore" });
      execFileSync("git", ["commit", "-q", "-m", "chore: seed configs"], { cwd: sb.repoDir, stdio: "ignore" });

      initProject({ cwd: sb.repoDir, homeDir: sb.homeDir });
      execFileSync("git", ["add", ".agentcarry/project.toml"], { cwd: sb.repoDir, stdio: "ignore" });
      execFileSync("git", ["commit", "-q", "-m", "chore: commit manifest"], { cwd: sb.repoDir, stdio: "ignore" });
      assert.equal(
        runCli(
          [
            "task",
            "add",
            "Protected path check",
            "--id",
            "T-PROT",
            "--acceptance",
            'node -e "console.log(process.versions.node)"',
            "--human-approved-policy",
            ...scopeArgs(sb.repoDir, sb.homeDir),
          ],
          createCliIo({ isInteractiveTty: true, confirmHumanApproval: () => true }).io,
        ),
        0,
      );
      assert.equal(
        runCli(["task", "claim", "T-PROT", ...scopeArgs(sb.repoDir, sb.homeDir)], createCliIo().io),
        0,
      );

      // Ordinary scripts/ edit is allowed.
      writeFileSync(join(sb.repoDir, "scripts/helper.mjs"), "export const ok = 2;\n", "utf8");
      assert.equal(
        runCli(["verify", "T-PROT", ...scopeArgs(sb.repoDir, sb.homeDir)], createCliIo().io),
        0,
      );

      // Dirty edit to newly protected path triggers PROTECTED_PATH_DIRTY.
      writeFileSync(join(sb.repoDir, "vite.config.ts"), "export default { test: {} };\n", "utf8");
      const dirtyBuf = createCliIo();
      assert.notEqual(
        runCli(["verify", "T-PROT", ...scopeArgs(sb.repoDir, sb.homeDir)], dirtyBuf.io),
        0,
      );
      assert.match(dirtyBuf.err(), /unexpected dirty test\/config path\(s\): vite\.config\.ts/);

      // Committing unauthorized edit since baseline triggers PROTECTED_PATH_COMMITTED.
      execFileSync("git", ["add", "vite.config.ts"], { cwd: sb.repoDir, stdio: "ignore" });
      execFileSync("git", ["commit", "-q", "-m", "tamper vite config"], { cwd: sb.repoDir, stdio: "ignore" });
      const committedBuf = createCliIo();
      assert.notEqual(
        runCli(["verify", "T-PROT", ...scopeArgs(sb.repoDir, sb.homeDir)], committedBuf.io),
        0,
      );
      assert.match(committedBuf.err(), /vite\.config\.ts/);
    } finally {
      sb.cleanup();
    }
  });

  it("B3: wait emits one JSON error for binding and lookup failures, not for invalid arguments", () => {
    const sb = createTempSandbox();
    try {
      const scope = scopeArgs(sb.repoDir, sb.homeDir);
      const requestId = "apr_missing";
      const args = ["approvals", "wait", requestId, "--json", ...scope];
      const unbound = createCliIo();
      assert.equal(runCli(args, unbound.io), 1);
      assert.match(unbound.err(), /ac approvals wait failed/);
      assertWaitErrorJson(unbound.out(), requestId);

      const { dbPath } = initProject({ cwd: sb.repoDir, homeDir: sb.homeDir });
      const missing = createCliIo();
      assert.equal(runCli(args, missing.io), 1);
      assert.match(missing.err(), /APPROVAL_NOT_FOUND/);
      assertWaitErrorJson(missing.out(), requestId);

      const invalid = createCliIo();
      assert.equal(runCli([...args, "--timeout-sec", "0"], invalid.io), 2);
      assert.equal(invalid.out(), "");
      const text = createCliIo();
      assert.equal(runCli(["approvals", "wait", requestId, ...scope], text.io), 1);
      assert.match(text.err(), /APPROVAL_NOT_FOUND/);
      assert.equal(text.out(), "");

      // Simulate a failed ticket query after binding succeeds, only in this disposable DB.
      const db = openNodeSqliteAdapter(dbPath);
      try {
        db.run("ALTER TABLE approval_requests RENAME COLUMN request_id TO unavailable_id");
      } finally {
        db.close();
      }
      const failedRead = createCliIo();
      assert.equal(runCli(args, failedRead.io), 1);
      assert.match(failedRead.err(), /ac approvals wait failed: .*request_id/);
      assertWaitErrorJson(failedRead.out(), requestId);
    } finally {
      sb.cleanup();
    }
  });

  it("N09: wait projects only safe ticket fields for timeout, rejection and expiry", () => {
    const sb = createTempSandbox();
    try {
      const { dbPath } = initProject({ cwd: sb.repoDir, homeDir: sb.homeDir });
      const scope = scopeArgs(sb.repoDir, sb.homeDir);
      const enq = createCliIo();
      runCli(
        [
          "task", "add", "Projection", "--id", "T-SAFE", "--acceptance", "node --version",
          "--human-approved-policy", ...scope,
        ],
        enq.io,
      );
      const { requestId } = extractPendingReceipt(enq.err());
      for (const [state, outcome, exit] of [
        ["pending", "timeout", 3],
        ["rejected", "rejected", 4],
        ["expired", "expired", 5],
      ] as const) {
        const db = openNodeSqliteAdapter(dbPath);
        try {
          db.run("UPDATE approval_requests SET action_hash = ?, state = ? WHERE request_id = ?", [
            SYNTHETIC_SECRET,
            state,
            requestId,
          ]);
        } finally {
          db.close();
        }
        for (const json of [true, false]) {
          const buf = createCliIo({ watchPollLimit: 1 });
          const args = ["approvals", "wait", requestId, ...scope];
          if (json) args.push("--json");
          assert.equal(runCli(args, buf.io), exit);
          assert.equal(buf.out().includes(SYNTHETIC_SECRET), false);
          assert.equal(buf.err().includes(SYNTHETIC_SECRET), false);
          if (json) {
            const result = JSON.parse(buf.out());
            assert.equal(result.actionHash, "[REDACTED]");
            assert.equal(result.waitOutcome, outcome);
            assert.equal(result.effectiveState, state);
            assert.equal(result.execution, null);
            assert.equal("payload" in result || "payloadJson" in result, false);
          }
        }
      }
    } finally {
      sb.cleanup();
    }
  });

  it("N01..N07, N09, N11, N12: enforces red-team fail-closed wait invariants, zero secret echo, and Schema v10 round-trip", async () => {
    const sb = createTempSandbox();
    const otherSb = createTempSandbox("ac-v161-other-");
    try {
      initProject({ cwd: sb.repoDir, homeDir: sb.homeDir });
      execFileSync("git", ["add", ".agentcarry/project.toml"], { cwd: sb.repoDir, stdio: "ignore" });
      execFileSync("git", ["commit", "-q", "-m", "chore: commit manifest"], { cwd: sb.repoDir, stdio: "ignore" });
      initProject({ cwd: otherSb.repoDir, homeDir: sb.homeDir });

      // N11: Hard architecture invariants.
      assert.equal(SCHEMA_VERSION, 10);
      assert.equal(APPROVAL_ACTIONS.length, 10);
      assert.equal(AGENTCARRY_MCP_TOOLS.length, 7);
      const prime1 = primeScope({ cwd: sb.repoDir, homeDir: sb.homeDir });
      const prime2 = primeScope({ cwd: sb.repoDir, homeDir: sb.homeDir });
      assert.equal(prime1.staticPrefixSha256, prime2.staticPrefixSha256);

      const validManifestDir = join(sb.root, "manifest-check");
      mkdirSync(join(validManifestDir, ".agentcarry"), { recursive: true });
      writeFileSync(
        join(validManifestDir, ".agentcarry", "project.toml"),
        [
          "schema_version = 1",
          'project_id = "ac_proj_00000000000000000000000000000000"',
          'slug = "demo"',
          "token_budget = 2400",
          'verify_input_paths = ["scripts/a.js"]',
          'verify_runtime_probes = ["node"]',
          "",
        ].join("\n"),
        "utf8",
      );
      assert.ok(readExistingManifest(validManifestDir));
      writeFileSync(
        join(validManifestDir, ".agentcarry", "project.toml"),
        [
          "schema_version = 1",
          'project_id = "ac_proj_00000000000000000000000000000000"',
          'slug = "demo"',
          "token_budget = 2400",
          "unknown_breaking_key = true",
          "",
        ].join("\n"),
        "utf8",
      );
      assert.throws(() => readExistingManifest(validManifestDir));

      const enq = createCliIo();
      runCli(
        [
          "task",
          "add",
          "Red team target",
          "--id",
          "T-RED",
          "--acceptance",
          'node -e "console.log(process.versions.node)"',
          "--human-approved-policy",
          ...scopeArgs(sb.repoDir, sb.homeDir),
        ],
        enq.io,
      );
      const receipt = extractPendingReceipt(enq.err());

      // N01: 6-char short code rejected with exit 2.
      assert.equal(
        runCli(["approvals", "wait", receipt.shortCode, ...scopeArgs(sb.repoDir, sb.homeDir)], createCliIo().io),
        2,
      );

      // N02: Out-of-bounds --timeout-sec / --interval-ms rejected with exit 2.
      for (const badArgs of [
        ["--timeout-sec", "61"],
        ["--timeout-sec", "0"],
        ["--timeout-sec", "-1"],
        ["--timeout-sec", "nan"],
        ["--interval-ms", "50"],
        ["--interval-ms", "6000"],
      ]) {
        assert.equal(
          runCli(
            ["approvals", "wait", receipt.requestId, ...badArgs, ...scopeArgs(sb.repoDir, sb.homeDir)],
            createCliIo().io,
          ),
          2,
          `expected exit 2 for ${badArgs.join(" ")}`,
        );
      }

      // N03: Mismatched --action-hash fails closed with exit 1 (APPROVAL_HASH_MISMATCH).
      const hashMismatchBuf = createCliIo();
      assert.equal(
        runCli(
          [
            "approvals",
            "wait",
            receipt.requestId,
            "--action-hash",
            "0".repeat(64),
            "--json",
            ...scopeArgs(sb.repoDir, sb.homeDir),
          ],
          hashMismatchBuf.io,
        ),
        1,
      );
      assert.match(hashMismatchBuf.err(), /APPROVAL_HASH_MISMATCH/);
      assertWaitErrorJson(hashMismatchBuf.out(), receipt.requestId);

      // N04: Cross-project & cross-worktree/branch wait fails closed with exit 1.
      const crossProjBuf = createCliIo();
      assert.equal(
        runCli(
          ["approvals", "wait", receipt.requestId, ...scopeArgs(otherSb.repoDir, sb.homeDir)],
          crossProjBuf.io,
        ),
        1,
      );
      assert.match(crossProjBuf.err(), /APPROVAL_NOT_FOUND/);

      const wt2 = join(sb.root, "wt-feature");
      execFileSync("git", ["worktree", "add", "-q", "-b", "feat/other", wt2], {
        cwd: sb.repoDir,
        stdio: "ignore",
      });
      initProject({ cwd: wt2, homeDir: sb.homeDir });
      const crossScopeBuf = createCliIo();
      assert.equal(
        runCli(["approvals", "wait", receipt.requestId, "--json", ...scopeArgs(wt2, sb.homeDir)], crossScopeBuf.io),
        1,
      );
      assert.match(crossScopeBuf.err(), /APPROVAL_SCOPE_MISMATCH/);
      assertWaitErrorJson(crossScopeBuf.out(), receipt.requestId);

      // N06: Duplicate short_code across historical and live tickets never confuses full requestId wait.
      assert.equal(
        runCli(
          ["approve", receipt.shortCode, ...scopeArgs(sb.repoDir, sb.homeDir)],
          createCliIo({ isInteractiveTty: true, promptInteractiveLine: () => "y" }).io,
        ),
        0,
      );
      const enq2 = createCliIo();
      runCli(
        [
          "task",
          "add",
          "Second ticket",
          "--id",
          "T-RED-2",
          "--acceptance",
          'node -e "console.log(process.versions.node)"',
          "--human-approved-policy",
          ...scopeArgs(sb.repoDir, sb.homeDir),
        ],
        enq2.io,
      );
      const receipt2 = extractPendingReceipt(enq2.err());
      const bound = resolveBoundScope({ cwd: sb.repoDir, homeDir: sb.homeDir });
      const rwDb = openNodeSqliteAdapter(bound.dbPath);
      try {
        // Force identical short_code onto the new pending row (historical row is consumed).
        rwDb.run("UPDATE approval_requests SET short_code = ? WHERE request_id = ?", [
          receipt.shortCode,
          receipt2.requestId,
        ]);
      } finally {
        rwDb.close();
      }
      assert.equal(
        runCli(
          ["approvals", "wait", receipt.requestId, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)],
          createCliIo().io,
        ),
        0,
      );
      assert.equal(
        runCli(
          ["approvals", "wait", receipt2.requestId, "--timeout-sec", "1", ...scopeArgs(sb.repoDir, sb.homeDir)],
          createCliIo({ watchPollLimit: 1, watchSleep: () => {} }).io,
        ),
        3,
      );

      // N05: Tampered `consumed` state without matching `approval.consumed` audit evidence fails closed (exit 1).
      const tamperDb = openNodeSqliteAdapter(bound.dbPath);
      try {
        tamperDb.run("UPDATE approval_requests SET state = 'consumed' WHERE request_id = ?", [
          receipt2.requestId,
        ]);
      } finally {
        tamperDb.close();
      }
      const unverifiedBuf = createCliIo();
      assert.equal(
        runCli(
          ["approvals", "wait", receipt2.requestId, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)],
          unverifiedBuf.io,
        ),
        1,
      );
      assert.match(unverifiedBuf.err(), /APPROVAL_EXECUTION_UNVERIFIED/);
      assertWaitErrorJson(unverifiedBuf.out(), receipt2.requestId);

      // N09: Zero plaintext secret echo in wait/show outputs even if DB row or CLI arg carries a secret.
      const fakeSecret = SYNTHETIC_SECRET;
      const secretArgWait = createCliIo();
      assert.equal(
        runCli(
          ["approvals", "wait", `apr_${fakeSecret}`, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)],
          secretArgWait.io,
        ),
        1,
      );
      assert.equal(secretArgWait.err().includes(fakeSecret), false);
      assert.equal(secretArgWait.out().includes(fakeSecret), false);
      assertWaitErrorJson(secretArgWait.out(), "[REDACTED]");

      const secretDb = openNodeSqliteAdapter(bound.dbPath);
      try {
        secretDb.run("UPDATE approval_requests SET summary = ? WHERE request_id = ?", [
          `leaked ${fakeSecret}`,
          receipt.requestId,
        ]);
      } finally {
        secretDb.close();
      }
      const showSecretBuf = createCliIo();
      assert.equal(
        runCli(
          ["approvals", "show", receipt.requestId, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)],
          showSecretBuf.io,
        ),
        0,
      );
      assert.equal(showSecretBuf.out().includes(fakeSecret), false);
      assert.equal(showSecretBuf.err().includes(fakeSecret), false);
      for (const json of [true, false]) {
        const completed = createCliIo();
        assert.equal(
          runCli(
            ["approvals", "wait", receipt.requestId, ...(json ? ["--json"] : []), ...scopeArgs(sb.repoDir, sb.homeDir)],
            completed.io,
          ),
          0,
        );
        assert.equal(completed.out().includes(fakeSecret) || completed.err().includes(fakeSecret), false);
        if (json) {
          const result = JSON.parse(completed.out());
          assert.equal(result.waitOutcome, "completed");
          assert.equal(result.actionHash, receipt.actionHash);
          assert.equal("summary" in result || "payloadJson" in result, false);
        }
      }

      // A real consumption event must not be accepted for a different ticket hash.
      const mismatchDb = openNodeSqliteAdapter(bound.dbPath);
      try {
        mismatchDb.run("UPDATE approval_requests SET action_hash = ? WHERE request_id = ?", [
          SYNTHETIC_SECRET,
          receipt.requestId,
        ]);
      } finally {
        mismatchDb.close();
      }
      const mismatch = createCliIo();
      assert.equal(
        runCli(["approvals", "wait", receipt.requestId, "--json", ...scopeArgs(sb.repoDir, sb.homeDir)], mismatch.io),
        1,
      );
      assert.match(mismatch.err(), /APPROVAL_EXECUTION_UNVERIFIED/);
      assert.equal(mismatch.err().includes(SYNTHETIC_SECRET), false);
      assertWaitErrorJson(mismatch.out(), receipt.requestId);

      // N07: 4 synchronous high-risk actions remain non-queueable without TTY.
      const beforeTickets = (() => {
        const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
        try {
          return new AgentCarryStore(db).listApprovalRequests(bound.projectId, { all: true }).length;
        } finally {
          db.close();
        }
      })();
      assert.notEqual(
        runCli(["setup", "--apply", "--global", ...scopeArgs(sb.repoDir, sb.homeDir)], createCliIo().io),
        0,
      );
      assert.notEqual(
        runCli(["setup", "--uninstall", "--global", ...scopeArgs(sb.repoDir, sb.homeDir)], createCliIo().io),
        0,
      );
      // Backup + non-TTY restore --force check (N07 & N12).
      const backupBuf = createCliIo();
      assert.equal(
        await runBackupCliAsync(["--json", ...scopeArgs(sb.repoDir, sb.homeDir)], backupBuf.io),
        0,
        backupBuf.err(),
      );
      const backupJson = JSON.parse(backupBuf.out()) as { backupPath: string };
      assert.notEqual(
        await runRestoreCliAsync(
          [backupJson.backupPath, "--force", ...scopeArgs(sb.repoDir, sb.homeDir)],
          createCliIo().io,
        ),
        0,
      );
      writeFileSync(join(sb.repoDir, "package.json"), '{"name":"dirty-prot"}\n', "utf8");
      assert.equal(
        runCli(["task", "claim", "T-RED", ...scopeArgs(sb.repoDir, sb.homeDir)], createCliIo().io),
        0,
      );
      assert.notEqual(
        runCli(
          [
            "verify",
            "T-RED",
            "--allow-dirty-path",
            "package.json",
            "--human-approved-policy",
            ...scopeArgs(sb.repoDir, sb.homeDir),
          ],
          createCliIo().io,
        ),
        0,
      );
      const afterTickets = (() => {
        const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
        try {
          return new AgentCarryStore(db).listApprovalRequests(bound.projectId, { all: true }).length;
        } finally {
          db.close();
        }
      })();
      assert.equal(afterTickets, beforeTickets, "4 high-risk sync TTY actions must never enqueue tickets");

      // N12: Interactive restore round-trip on Schema v10 succeeds cleanly.
      const restoreBuf = createCliIo({
        isInteractiveTty: true,
        confirmHumanApproval: () => true,
      });
      assert.equal(
        await runRestoreCliAsync(
          [backupJson.backupPath, "--force", ...scopeArgs(sb.repoDir, sb.homeDir)],
          restoreBuf.io,
        ),
        0,
        restoreBuf.err(),
      );
    } finally {
      otherSb.cleanup();
      sb.cleanup();
    }
  });

  it("C23, C25 & SKILL upgrade: enforces MCP carry_handoff_save expected_handoff_id CAS (<6144B), upgrades prior official SKILL.md in place while protecting custom edits, and prevents repo rule drift", async () => {
    // C25: Repo self-drift guard for Cursor rules and AGENTS.md managed bridge.
    const cursorMdcOnDisk = readFileSync(join(REPO_ROOT, ".cursor", "rules", "agentcarry.mdc"), "utf8").replaceAll(
      "\r\n",
      "\n",
    );
    assert.equal(cursorMdcOnDisk, renderCursorRulesMdc());
    const agentsMdOnDisk = readFileSync(join(REPO_ROOT, "AGENTS.md"), "utf8").replaceAll("\r\n", "\n");
    assert.ok(
      agentsMdOnDisk.includes(renderAgentsRulesBridge().trim()),
      "AGENTS.md managed continuity bridge must stay in sync with renderAgentsRulesBridge()",
    );

    const sb = createTempSandbox("ac-v161-mcp-skill-");
    try {
      // Keep the official pre-upgrade bytes available in shallow CI checkouts.
      const skillDir = join(sb.homeDir, ".agents", "skills", "agentcarry");
      mkdirSync(skillDir, { recursive: true });
      const targetSkillPath = join(skillDir, "SKILL.md");
      const currentBundledSkill = readFileSync(join(REPO_ROOT, "skills", "agentcarry", "SKILL.md"), "utf8");
      // Verify ALL historical official SKILL.md fixtures (0f18fda, v1.6.0, v1.6.1–v1.6.3) upgrade cleanly with backup.
      for (const fixtureName of [
        "agentcarry-skill-0f18fda.md",
        "agentcarry-skill-v160.md",
        "agentcarry-skill-v163.md",
      ]) {
        const legacyOfficialSkill = readFileSync(
          join(REPO_ROOT, "test", "fixtures", fixtureName),
          "utf8",
        );
        writeFileSync(targetSkillPath, legacyOfficialSkill, "utf8");

        const upgradeApplied = applySetup({
          cwd: sb.repoDir,
          homeDir: sb.homeDir,
          agentCarryHomeDir: sb.homeDir,
          profile: "minimal",
          skillWriteApproved: true,
          pathEnv: "",
        });
        assert.equal(upgradeApplied.failedCount, 0, `${fixtureName}: expected zero failures`);
        assert.equal(
          upgradeApplied.outcomes.find((o) => o.id === "shared-skill")?.outcome,
          "applied",
          `${fixtureName}: expected in-place upgrade`,
        );
        assert.ok(upgradeApplied.backupDir, `${fixtureName}: expected pre-upgrade SKILL.md backup directory`);
        const backupEntries = readdirSync(upgradeApplied.backupDir, { recursive: true })
          .map((rel) => join(upgradeApplied.backupDir!, String(rel)))
          .filter((p) => !p.endsWith("manifest.json") && statSync(p).isFile());
        assert.ok(
          backupEntries.some((p) => readFileSync(p, "utf8") === legacyOfficialSkill),
          `${fixtureName}: expected exact byte-for-byte SKILL.md backup in ${upgradeApplied.backupDir}`,
        );
        assert.equal(readFileSync(targetSkillPath, "utf8"), currentBundledSkill);
      }

      // User-customized SKILL.md must NEVER be overwritten automatically.
      const customSkill = `${currentBundledSkill}\n<!-- custom user note -->\n`;
      writeFileSync(targetSkillPath, customSkill, "utf8");
      const customApplied = applySetup({
        cwd: sb.repoDir,
        homeDir: sb.homeDir,
        agentCarryHomeDir: sb.homeDir,
        profile: "minimal",
        skillWriteApproved: true,
        pathEnv: "",
      });
      assert.equal(customApplied.failedCount, 0);
      assert.equal(readFileSync(targetSkillPath, "utf8"), customSkill);
      assert.equal(
        customApplied.outcomes.find((o) => o.id === "shared-skill")?.outcome,
        "manual_required",
      );

      // C23: Real stdio MCP client tests `carry_handoff_save` `expected_handoff_id` ("none", conflict, and valid replacement).
      const transport = new StdioClientTransport({
        command: process.execPath,
        args: [CLI_DIST_PATH, "mcp", "--cwd", sb.repoDir, "--home", sb.homeDir],
        stderr: "pipe",
      });
      const client = new Client({ name: "v161-cas-client", version: "1.0.0" }, { capabilities: {} });
      await client.connect(transport);
      try {
        const { tools } = await client.listTools();
        assert.equal(tools.length, 7);
        const schemaBytes = Buffer.byteLength(JSON.stringify(tools), "utf8");
        assert.ok(schemaBytes < 6144, `expected MCP tools/list < 6144B, got ${schemaBytes}B`);

        const firstSave = await client.callTool({
          name: "carry_handoff_save",
          arguments: {
            done_summary: "Stage 1 complete",
            next_first_action: "Proceed to Stage 2",
            expected_handoff_id: "none",
            idempotency_key: "mcp-cas-1",
          },
        });
        assert.notEqual(firstSave.isError, true);
        const firstText = ((firstSave.content as Array<{ text: string }>)[0] ?? { text: "{}" }).text;
        const firstId = (JSON.parse(firstText) as { record: { handoffId: string } }).record.handoffId;

        // Concurrent writer expecting "none" fails with HANDOFF_CONFLICT without clobbering.
        const staleSave = await client.callTool({
          name: "carry_handoff_save",
          arguments: {
            done_summary: "Stale concurrent writer",
            next_first_action: "Should fail",
            expected_handoff_id: "none",
            idempotency_key: "mcp-cas-stale",
          },
        });
        assert.equal(staleSave.isError, true);
        const staleErrText = ((staleSave.content as Array<{ text: string }>)[0] ?? { text: "{}" }).text;
        assert.equal(
          (JSON.parse(staleErrText) as { error: { code: string } }).error.code,
          "HANDOFF_CONFLICT",
        );

        // Writer supplying exact `expected_handoff_id` succeeds.
        const secondSave = await client.callTool({
          name: "carry_handoff_save",
          arguments: {
            done_summary: "Stage 2 complete",
            next_first_action: "Proceed to Stage 3",
            expected_handoff_id: firstId,
            idempotency_key: "mcp-cas-2",
          },
        });
        assert.notEqual(secondSave.isError, true);
      } finally {
        await client.close();
      }
    } finally {
      sb.cleanup();
    }
  });
});
