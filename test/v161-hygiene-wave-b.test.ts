import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { buildDialogText } from "../dist/cli/approval-dialog.js";
import { runCli, type CliIo } from "../dist/cli/index.js";
import { formatPendingApprovalNotice } from "../dist/cli/pending-approval.js";
import {
  ALLOWED_VERIFY_RUNTIME_PROBES,
  AgentCarryStore,
  MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT,
  StoreError,
  buildCanonicalApprovalDetails,
  initProject,
  openNodeSqliteAdapter,
  runMigrations,
} from "../dist/core/index.js";
import { AGENTCARRY_MCP_TOOLS, createAgentCarryMcpServer } from "../dist/mcp/server.js";
import { renderLocalUiHtml } from "../dist/ui/html.js";

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.email", "waveb@example.com"]);
  runGit(repoDir, ["config", "user.name", "WaveB Test"]);
  writeFileSync(join(repoDir, "README.md"), "# wave-b\n");
  runGit(repoDir, ["add", "README.md"]);
  runGit(repoDir, ["commit", "-q", "-m", "init"]);
}

function captureCli(args: readonly string[], extra: Partial<CliIo> = {}): {
  code: number;
  stdout: string;
  stderr: string;
} {
  let stdout = "";
  let stderr = "";
  const code = runCli(args, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ...extra,
  });
  return { code, stdout, stderr };
}

describe("V161-HYGIENE-01 Wave B: MCP C05/C06/C07 (<=5500B) and Approval C01/C02", () => {
  it("C05/C06/C07: exposes 7 annotated tools <=5500B, lists allowed keys without echoing tainted unknown args, and projects compact carry_task_list with limit/truncation", async () => {
    assert.equal(AGENTCARRY_MCP_TOOLS.length, 7);
    const schemaBytes = Buffer.byteLength(JSON.stringify(AGENTCARRY_MCP_TOOLS), "utf8");
    assert.ok(schemaBytes <= 5500, `Expected MCP tools/list <= 5500B target, got ${schemaBytes}B`);

    const readOnlyNames = new Set(["carry_prime", "carry_handoff_show", "carry_task_list"]);
    const stateMutatingNames = new Set(["carry_handoff_save", "carry_task_claim", "carry_task_done"]);
    for (const tool of AGENTCARRY_MCP_TOOLS) {
      assert.ok(tool.annotations, `Missing annotations on ${tool.name}`);
      assert.equal(tool.annotations?.openWorldHint, false);
      if (readOnlyNames.has(tool.name)) {
        assert.equal(tool.annotations?.readOnlyHint, true);
        assert.equal(tool.annotations?.destructiveHint, false);
        assert.equal(tool.annotations?.idempotentHint, true);
      } else if (stateMutatingNames.has(tool.name)) {
        assert.equal(tool.annotations?.readOnlyHint, false);
        assert.equal(tool.annotations?.destructiveHint, true);
        assert.equal(tool.annotations?.idempotentHint, false);
      } else {
        // carry_memory_propose is strictly append-only (creates a new memory entry).
        assert.equal(tool.name, "carry_memory_propose");
        assert.equal(tool.annotations?.readOnlyHint, false);
        assert.equal(tool.annotations?.destructiveHint, false);
        assert.equal(tool.annotations?.idempotentHint, false);
      }
    }

    const root = createTempDir("ac-hygiene-mcp-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir });
      runGit(repoDir, ["add", ".agentcarry/project.toml"]);
      runGit(repoDir, ["commit", "-q", "-m", "commit manifest"]);

      for (const id of ["T1", "T2", "T3"]) {
        assert.equal(
          captureCli(
            [
              "task",
              "add",
              `Task ${id}`,
              "--id",
              id,
              "--acceptance",
              "node -e 'console.log(123)'",
              "--human-approved-policy",
              "--cwd",
              repoDir,
              "--home",
              homeDir,
            ],
            { isInteractiveTty: true, confirmHumanApproval: () => true },
          ).code,
          0,
        );
      }
      assert.equal(captureCli(["task", "claim", "T1", "--cwd", repoDir, "--home", homeDir]).code, 0);
      assert.equal(captureCli(["verify", "T1", "--cwd", repoDir, "--home", homeDir]).code, 0);

      const handle = createAgentCarryMcpServer({ cwd: repoDir, homeDir });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "wave-b-mcp", version: "1.0.0" });
      await Promise.all([handle.server.connect(serverTransport), client.connect(clientTransport)]);
      try {
        const listed = await client.listTools();
        assert.equal(listed.tools.length, 7);
        assert.ok(Buffer.byteLength(JSON.stringify(listed.tools), "utf8") <= 5500);

        // Unknown argument error lists allowed keys without echoing tainted input.
        const fakeSecret = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
        const badKey = await client.callTool({
          name: "carry_task_list",
          arguments: { [fakeSecret]: "x" },
        });
        assert.equal(badKey.isError, true);
        const badText = (badKey.content as Array<{ text: string }>)[0]!.text;
        assert.ok(!badText.includes(fakeSecret));
        assert.match(badText, /Allowed keys: status, limit/);

        // C07: compact projection omits verificationEvidenceJson, exposes summary & pagination metadata.
        const page = await client.callTool({
          name: "carry_task_list",
          arguments: { limit: 2 },
        });
        assert.ok(!page.isError);
        const payload = JSON.parse((page.content as Array<{ text: string }>)[0]!.text) as {
          totalCount: number;
          truncated: boolean;
          tasks: Array<Record<string, unknown>>;
        };
        assert.equal(payload.totalCount, 3);
        assert.equal(payload.truncated, true);
        assert.equal(payload.tasks.length, 2);

        const full = await client.callTool({
          name: "carry_task_list",
          arguments: {},
        });
        assert.ok(!full.isError);
        const fullPayload = JSON.parse((full.content as Array<{ text: string }>)[0]!.text) as {
          totalCount: number;
          truncated: boolean;
          tasks: Array<Record<string, unknown>>;
        };
        assert.equal(fullPayload.totalCount, 3);
        assert.equal(fullPayload.truncated, false);
        const t1 = fullPayload.tasks.find((t) => t.taskId === "T1")!;
        assert.equal("verificationEvidenceJson" in t1, false);
        assert.equal(t1.hasVerificationEvidence, true);
        const summary = t1.verificationSummary as { passed: boolean; exitCode: number; contentTreeDigestPrefix: string };
        assert.equal(summary.passed, true);
        assert.equal(summary.exitCode, 0);
        assert.equal(summary.contentTreeDigestPrefix.length, 16);

        // Filtered status + limit reports filtered totalCount (T2, T3 are ready; T1 is in_progress).
        const readyPage = await client.callTool({
          name: "carry_task_list",
          arguments: { status: "ready", limit: 1 },
        });
        assert.ok(!readyPage.isError);
        const readyPayload = JSON.parse((readyPage.content as Array<{ text: string }>)[0]!.text) as {
          totalCount: number;
          truncated: boolean;
          tasks: Array<{ taskId: string }>;
        };
        assert.equal(readyPayload.totalCount, 2);
        assert.equal(readyPayload.truncated, true);
        assert.equal(readyPayload.tasks.length, 1);

        // Corrupt verification_evidence_json surfaces { corrupt: true } without leaking raw evidence field.
        const db = openNodeSqliteAdapter(
          initProject({ cwd: repoDir, homeDir }).dbPath,
        );
        try {
          db.run("UPDATE tasks SET verification_evidence_json = '{corrupt' WHERE task_id = 'T2'");
        } finally {
          db.close();
        }
        const corruptList = await client.callTool({ name: "carry_task_list", arguments: {} });
        assert.ok(!corruptList.isError);
        const corruptPayload = JSON.parse((corruptList.content as Array<{ text: string }>)[0]!.text) as {
          tasks: Array<Record<string, unknown>>;
        };
        const t2 = corruptPayload.tasks.find((t) => t.taskId === "T2")!;
        assert.equal("verificationEvidenceJson" in t2, false);
        assert.equal(t2.hasVerificationEvidence, true);
        assert.deepEqual(t2.verificationSummary, { corrupt: true });
      } finally {
        await client.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("C01/C02: separates bound effect from untrusted summary across CLI/Dialog/UI without altering persisted details_json, enforces active pending cap 32 with hash reuse, and emits read-only prior-rejection note", () => {
    const html = renderLocalUiHtml("0".repeat(64), true);
    assert.ok(html.includes("[BOUND EXECUTABLE EFFECT]"));
    assert.ok(html.includes("[UNTRUSTED AGENT SUMMARY]"));
    assert.ok(html.includes("This executes ONLY the bound executable effect above"));

    const root = createTempDir("ac-hygiene-c01c02-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const init = initProject({ cwd: repoDir, homeDir });

      // Queue one ticket non-interactively and check C01 CLI + Dialog formatting.
      const q1 = captureCli([
        "task",
        "add",
        "Check C01",
        "--id",
        "T-C01",
        "--acceptance",
        "node -e 'console.log(1)'",
        "--human-approved-policy",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
      ]);
      assert.equal(q1.code, 1);
      const codeMatch = /code=([A-Z0-9]{6})/.exec(q1.stderr);
      assert.ok(codeMatch, q1.stderr);
      const shortCode = codeMatch[1]!;

      const showRes = captureCli(["approvals", "show", shortCode, "--cwd", repoDir, "--home", homeDir]);
      assert.equal(showRes.code, 0, showRes.stderr);
      assert.match(showRes.stdout, /\[BOUND EXECUTABLE EFFECT\]/);
      assert.match(showRes.stdout, /\[UNTRUSTED AGENT SUMMARY\]/);
      assert.ok(
        showRes.stdout.indexOf("[BOUND EXECUTABLE EFFECT]") <
          showRes.stdout.indexOf("[UNTRUSTED AGENT SUMMARY]"),
      );

      // Re-queuing identical action_hash reuses the active pending ticket (C02).
      const q1Dup = captureCli([
        "task",
        "add",
        "Check C01",
        "--id",
        "T-C01",
        "--acceptance",
        "node -e 'console.log(1)'",
        "--human-approved-policy",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
      ]);
      assert.equal(q1Dup.code, 1);
      assert.ok(q1Dup.stderr.includes(`code=${shortCode}`));
      assert.match(q1Dup.stderr, /reused existing active pending approval ticket/);

      // Rejecting the ticket allows re-queuing with a non-blocking read-only prior-rejection note.
      const rejectRes = captureCli(
        ["approvals", "reject", shortCode, "--reason", "need stricter test", "--cwd", repoDir, "--home", homeDir],
        { isInteractiveTty: true, promptInteractiveLine: () => "y" },
      );
      assert.equal(rejectRes.code, 0, rejectRes.stderr);

      const qAfterReject = captureCli([
        "task",
        "add",
        "Check C01",
        "--id",
        "T-C01",
        "--acceptance",
        "node -e 'console.log(1)'",
        "--human-approved-policy",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
      ]);
      assert.equal(qAfterReject.code, 1);
      assert.match(qAfterReject.stderr, /prior request\(s\) with the same action_hash were rejected/);

      // Check buildDialogText C01 layering + C02 active pending hard cap (32) with expired tickets excluded.
      const db = openNodeSqliteAdapter(init.dbPath);
      try {
        runMigrations(db);
        const store = new AgentCarryStore(db);
        const tickets = store.listApprovalRequests(init.projectId);
        assert.equal(tickets.length, 1);

        // Direct persistence invariant check: details_json equals canonical buildCanonicalApprovalDetails output.
        const rawRow = db.get<{ details_json: string }>(
          "SELECT details_json FROM approval_requests WHERE request_id = ?",
          [tickets[0]!.requestId],
        );
        assert.ok(rawRow);
        const expectedCanonical = buildCanonicalApprovalDetails(
          tickets[0]!.action,
          { scopeId: tickets[0]!.scopeId, worktreePath: init.worktreePath },
          JSON.parse(tickets[0]!.payloadJson) as Record<string, unknown>,
        );
        assert.deepEqual(JSON.parse(rawRow.details_json), expectedCanonical);

        // Low-A: remaining TTL notice reflects actual remaining time rather than static createdAt->expiresAt.
        const nearExpiryNow = new Date(Date.parse(tickets[0]!.expiresAt) - 10_000);
        assert.match(formatPendingApprovalNotice(tickets[0]!, nearExpiryNow), /expires=10s/);

        // Low-B: SQL COUNT(*) prior rejection helper returns exact count.
        assert.equal(
          store.countRejectedApprovalsByActionHash(init.projectId, tickets[0]!.actionHash, tickets[0]!.requestId),
          1,
        );

        const dialog = buildDialogText(tickets[0]!);
        assert.equal(dialog.ok, true);
        if (dialog.ok) {
          assert.match(dialog.text, /\[BOUND EXECUTABLE EFFECT\]/);
          assert.match(dialog.text, /\[UNTRUSTED AGENT SUMMARY\]/);
        }

        const actor = {
          actorId: "cli:local",
          actorType: "cli_unverified" as const,
          sourceOrigin: "cli:task:add",
        };
        const baseNow = new Date();
        // Fill remaining active pending slots up to MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT (32).
        for (let i = 1; i < MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT; i += 1) {
          const created = store.createApprovalRequest({
            projectId: init.projectId,
            scopeId: init.scopeId,
            action: "task.add.acceptance_command",
            summary: `Task cap ${i}`,
            details: [],
            payload: {
              taskId: `T-CAP-${i}`,
              title: `Task cap ${i}`,
              priority: "P2",
              acceptanceCommand: `node -e 'console.log(${i})'`,
            },
            actor,
            now: baseNow,
          });
          assert.equal(created.replayed, false);
        }

        // Duplicate active pending request still reuses even at cap!
        const reusedAtCap = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.add.acceptance_command",
          summary: "Task cap 1",
          details: [],
          payload: {
            taskId: "T-CAP-1",
            title: "Task cap 1",
            priority: "P2",
            acceptanceCommand: "node -e 'console.log(1)'",
          },
          actor,
          now: baseNow,
        });
        assert.equal(reusedAtCap.replayed, true);

        // A 33rd distinct active pending request fails closed with APPROVAL_QUEUE_FULL.
        assert.throws(
          () =>
            store.createApprovalRequest({
              projectId: init.projectId,
              scopeId: init.scopeId,
              action: "task.add.acceptance_command",
              summary: "Task overflow",
              details: [],
              payload: {
                taskId: "T-OVERFLOW",
                title: "Task overflow",
                priority: "P2",
                acceptanceCommand: "node -e 'console.log(999)'",
              },
              actor,
              now: baseNow,
            }),
          (err: unknown) => err instanceof StoreError && err.code === "APPROVAL_QUEUE_FULL",
        );

        // Once existing tickets expire, new tickets are accepted again (expired rows do not count toward cap).
        const afterExpiry = new Date(baseNow.getTime() + 600_000);
        const postExpiry = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.add.acceptance_command",
          summary: "Task post expiry",
          details: [],
          payload: {
            taskId: "T-POST-EXP",
            title: "Task post expiry",
            priority: "P2",
            acceptanceCommand: "node -e 'console.log(777)'",
          },
          actor,
          now: afterExpiry,
        });
        assert.equal(postExpiry.replayed, false);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R2: samples approval creation clock AFTER acquiring BEGIN IMMEDIATE write lock across TTL boundaries", async () => {
    const root = createTempDir("ac-hygiene-r2-lock-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const init = initProject({ cwd: repoDir, homeDir });
      const db = openNodeSqliteAdapter(init.dbPath);
      try {
        runMigrations(db);
        const store = new AgentCarryStore(db);
        const actor = {
          actorId: "cli:local",
          actorType: "cli_unverified" as const,
          sourceOrigin: "cli:task:add",
        };
        const payload = {
          taskId: "T-LOCK-1",
          title: "Lock race test",
          priority: "P2",
          acceptanceCommand: "node -e 'console.log(42)'",
        };

        // 1. Real two-connection SQLite write-lock race crossing TTL.
        const first = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.add.acceptance_command",
          summary: "Lock race test",
          details: [],
          payload,
          ttlMs: 350,
          actor,
        });
        assert.equal(first.replayed, false);

        const holderScript = `
          const { DatabaseSync } = require("node:sqlite");
          const db = new DatabaseSync(process.argv[1]);
          db.exec("PRAGMA busy_timeout = 5000;");
          db.exec("BEGIN IMMEDIATE;");
          process.stdout.write("LOCKED\\n");
          setTimeout(() => {
            db.exec("COMMIT;");
            db.close();
          }, 650);
        `;
        const holder = spawn(process.execPath, ["-e", holderScript, init.dbPath], {
          stdio: ["ignore", "pipe", "pipe"],
        });
        await new Promise<void>((resolve, reject) => {
          holder.stdout.on("data", (chunk: Buffer) => {
            if (chunk.toString("utf8").includes("LOCKED")) resolve();
          });
          holder.on("error", reject);
          holder.on("exit", (code) => {
            if (code !== 0) reject(new Error(`lock holder exited ${code}`));
          });
        });

        // Request enters while original ticket is still active (~250ms left), blocks on BEGIN IMMEDIATE
        // until after original TTL expires (~650ms), and MUST create a fresh live ticket instead of reusing.
        const second = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.add.acceptance_command",
          summary: "Lock race test",
          details: [],
          payload,
          ttlMs: 5000,
          actor,
        });
        await new Promise<void>((resolve) => holder.on("close", () => resolve()));

        assert.equal(second.replayed, false);
        assert.notEqual(second.record.requestId, first.record.requestId);
        assert.equal(second.record.effectiveState, "pending");
        const reloaded = store.getApprovalRequest(init.projectId, second.record.requestId);
        assert.equal(reloaded?.effectiveState, "pending");

        // 2. Deterministic clock-callback check: 32 tickets expire while awaiting lock -> no false APPROVAL_QUEUE_FULL.
        const t0 = new Date(Date.now() + 60_000);
        for (let i = 0; i < MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT; i += 1) {
          store.createApprovalRequest({
            projectId: init.projectId,
            scopeId: init.scopeId,
            action: "task.add.acceptance_command",
            summary: `Cap lock ${i}`,
            details: [],
            payload: {
              taskId: `T-CL-${i}`,
              title: `Cap lock ${i}`,
              priority: "P2",
              acceptanceCommand: `node -e 'console.log(${i})'`,
            },
            ttlMs: 1000,
            actor,
            now: t0,
          });
        }
        let clockCalls = 0;
        const postLock = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.add.acceptance_command",
          summary: "Post lock expiry",
          details: [],
          payload: {
            taskId: "T-CL-AFTER",
            title: "Post lock expiry",
            priority: "P2",
            acceptanceCommand: "node -e 'console.log(999)'",
          },
          ttlMs: 5000,
          actor,
          clock: () => {
            clockCalls += 1;
            return new Date(t0.getTime() + 1500);
          },
        });
        assert.equal(clockCalls, 1);
        assert.equal(postLock.replayed, false);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R4: SECURITY.md C28 runtime probe allowlist matches ALLOWED_VERIFY_RUNTIME_PROBES exactly", () => {
    const securityMd = readFileSync(join(process.cwd(), "SECURITY.md"), "utf8");
    const c28Line = securityMd
      .split("\n")
      .find((line) => line.includes("Runtime Probe Allowlist") && line.includes("(C28)"));
    assert.ok(c28Line, "Missing C28 section in SECURITY.md");
    const listMatch = /`shell: false` \(([^)]+)\)/.exec(c28Line);
    assert.ok(listMatch, `Could not parse C28 allowlist from: ${c28Line}`);
    const documented = [...listMatch[1]!.matchAll(/`([^`]+)`/g)].map((m) => m[1]!).sort();
    const actual = [...ALLOWED_VERIFY_RUNTIME_PROBES].sort();
    assert.deepEqual(documented, actual);
  });
});
