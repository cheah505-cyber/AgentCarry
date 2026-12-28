import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { buildDialogText } from "../dist/cli/approval-dialog.js";
import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  MAX_ACTIVE_PENDING_APPROVALS_PER_PROJECT,
  StoreError,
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
    for (const tool of AGENTCARRY_MCP_TOOLS) {
      assert.ok(tool.annotations, `Missing annotations on ${tool.name}`);
      assert.equal(tool.annotations?.openWorldHint, false);
      assert.equal(tool.annotations?.destructiveHint, false);
      if (readOnlyNames.has(tool.name)) {
        assert.equal(tool.annotations?.readOnlyHint, true);
        assert.equal(tool.annotations?.idempotentHint, true);
      } else {
        assert.equal(tool.annotations?.readOnlyHint, false);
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
});
