import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { handleClaudeSessionStartHook } from "../dist/adapters/index.js";
import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  initProject,
  openNodeSqliteAdapter,
  projectAuditEvent,
  resolveBoundScope,
  saveScopedHandoff,
  type ActorContext,
  type AuditEventRecord,
} from "../dist/core/index.js";
import {
  AGENTCARRY_MCP_TOOLS,
  FORBIDDEN_MCP_ARG_KEYS,
  createAgentCarryMcpServer,
} from "../dist/mcp/index.js";

const CLI_DIST_PATH = resolve(process.cwd(), "dist/cli/index.js");
const tempDirs: string[] = [];

const HUMAN_ACTOR: ActorContext = {
  actorType: "human",
  actorId: "human:m4",
  sourceOrigin: "test:m4",
};

const AGENT_ACTOR: ActorContext = {
  actorType: "agent",
  actorId: "agent:m4",
  sourceOrigin: "test:m4:agent",
};

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createFixture(slug = "m4-demo") {
  const root = mkdtempSync(join(tmpdir(), "agentcarry-m4-"));
  tempDirs.push(root);
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(join(repo, "src"), { recursive: true });
  runGit(repo, ["init", "-q", "-b", "main"]);
  runGit(repo, ["config", "user.email", "test@agentcarry.local"]);
  runGit(repo, ["config", "user.name", "AgentCarry Test"]);
  writeFileSync(join(repo, "README.md"), "# M4 Fixture\n", "utf8");
  writeFileSync(join(repo, "src", "app.js"), "export const value = 1;\n", "utf8");
  runGit(repo, ["add", "."]);
  runGit(repo, ["commit", "-q", "-m", "chore: initial fixture"]);
  initProject({ cwd: repo, homeDir: home, slug });
  runGit(repo, ["add", ".agentcarry/project.toml"]);
  runGit(repo, ["commit", "-q", "-m", "chore: agentcarry manifest"]);
  const scope = resolveBoundScope({ cwd: repo, homeDir: home });
  return { root, repo, home, scope };
}

function runCliCapture(
  cwd: string,
  homeDir: string,
  args: readonly string[],
  options: { readonly stdinText?: string } = {},
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
    ...(options.stdinText !== undefined ? { stdinText: options.stdinText } : {}),
  };
  const code = runCli([...args, "--cwd", cwd, "--home", homeDir], io);
  return { code, stdout, stderr };
}

function hookCliCapture(
  cwd: string,
  homeDir: string,
  stdinText: string,
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
    stdinText,
  };
  const code = runCli(["hook", "claude-session-start", "--cwd", cwd, "--home", homeDir], io);
  return { code, stdout, stderr };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("v1.6 M4: read-only history CLIs, multi-worktree visibility, hook notice, and MCP standby", () => {
  it("lists handoff history, task logs, memory history, and JSONL events strictly read-only with secret redaction", () => {
    const fixture = createFixture("m4-history");
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-LOG",
      title: "History task",
      acceptanceCommand: "node -e \"import('node:fs').then(fs=>{if(!fs.existsSync('README.md'))process.exit(1)})\"",
      actor: HUMAN_ACTOR,
    });
    claimScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-LOG",
      actor: AGENT_ACTOR,
    });
    const handoff1 = saveScopedHandoff({
      cwd: fixture.repo,
      homeDir: fixture.home,
      doneSummary: "First handoff summary",
      nextFirstAction: "First next action",
      actor: AGENT_ACTOR,
    });
    const handoff2 = saveScopedHandoff({
      cwd: fixture.repo,
      homeDir: fixture.home,
      doneSummary: "Second handoff summary",
      nextFirstAction: "Second next action",
      actor: AGENT_ACTOR,
    });
    addScopedMemory({
      cwd: fixture.repo,
      homeDir: fixture.home,
      entryId: "mem_history_1",
      tier: "L1_HOT",
      category: "decision",
      title: "History memory rule",
      body: "Keep history commands read-only.",
      originWhy: "Audit trail requirement (task:T-LOG)",
      triggerCond: "src/app.js history changes",
      actor: HUMAN_ACTOR,
    });

    const activeList = runCliCapture(fixture.repo, fixture.home, [
      "handoff",
      "list",
      "--json",
    ]);
    assert.equal(activeList.code, 0, activeList.stderr);
    const activeJson = JSON.parse(activeList.stdout) as {
      includeAll: boolean;
      handoffs: { handoffId: string; state: string }[];
    };
    assert.equal(activeJson.includeAll, false);
    assert.deepEqual(
      activeJson.handoffs.map((h) => h.handoffId),
      [handoff2.record.handoffId],
    );

    const allList = runCliCapture(fixture.repo, fixture.home, [
      "handoff",
      "list",
      "--all",
      "--json",
    ]);
    assert.equal(allList.code, 0, allList.stderr);
    const allJson = JSON.parse(allList.stdout) as {
      includeAll: boolean;
      handoffs: { handoffId: string; state: string }[];
    };
    assert.equal(allJson.includeAll, true);
    assert.deepEqual(
      allJson.handoffs.map((h) => h.handoffId),
      [handoff1.record.handoffId, handoff2.record.handoffId],
    );
    assert.deepEqual(
      allJson.handoffs.map((h) => h.state),
      ["archived", "active"],
    );
    const humanList = runCliCapture(fixture.repo, fixture.home, ["handoff", "list", "--all"]);
    assert.equal(humanList.code, 0, humanList.stderr);
    assert.match(humanList.stdout, /\[archived\].*First handoff summary/);
    assert.match(humanList.stdout, /\[active\].*Second handoff summary/);

    const taskLog = runCliCapture(fixture.repo, fixture.home, [
      "task",
      "log",
      "T-LOG",
      "--json",
    ]);
    assert.equal(taskLog.code, 0, taskLog.stderr);
    const taskLogJson = JSON.parse(taskLog.stdout) as {
      task: { taskId: string; status: string };
      events: { eventType: string; payload: unknown }[];
    };
    assert.equal(taskLogJson.task.taskId, "T-LOG");
    assert.equal(taskLogJson.task.status, "in_progress");
    assert.equal(taskLogJson.events.some((e) => e.eventType === "task.created"), true);
    assert.equal(taskLogJson.events.some((e) => e.eventType === "task.claimed"), true);

    const missingTask = runCliCapture(fixture.repo, fixture.home, ["task", "log", "T-NOPE"]);
    assert.equal(missingTask.code, 1);

    const memoryHistory = runCliCapture(fixture.repo, fixture.home, [
      "memory",
      "history",
      "mem_history_1",
      "--json",
    ]);
    assert.equal(memoryHistory.code, 0, memoryHistory.stderr);
    const memoryJson = JSON.parse(memoryHistory.stdout) as {
      entry: { entryId: string; state: string };
      events: { eventType: string }[];
    };
    assert.equal(memoryJson.entry.entryId, "mem_history_1");
    assert.equal(memoryJson.entry.state, "active");
    assert.equal(memoryJson.events.some((e) => e.eventType === "memory.created"), true);

    const eventsJsonl = runCliCapture(fixture.repo, fixture.home, ["events", "--jsonl"]);
    assert.equal(eventsJsonl.code, 0, eventsJsonl.stderr);
    const eventLines = eventsJsonl.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { eventType: string; scopeId: string });
    assert.equal(eventLines.length >= 6, true);
    assert.equal(eventLines.every((event) => event.scopeId === fixture.scope.scopeId), true);
    assert.equal(
      eventLines.some((event) => event.eventType === "handoff.archived"),
      true,
    );
    assert.equal(
      eventLines.some((event) => event.eventType === "memory.created"),
      true,
    );

    const fakeEvent: AuditEventRecord = {
      seq: 1,
      eventId: "evt_fake",
      workspaceId: "local-default",
      projectId: fixture.scope.projectId,
      scopeId: fixture.scope.scopeId,
      entityType: "task",
      entityId: "T-FAKE",
      entityRevision: 1,
      eventType: "task.updated",
      actorType: "agent",
      actorId: "agent:test",
      sourceOrigin: "test",
      idempotencyKey: null,
      requestFingerprint: null,
      schemaVersion: 8,
      beforeJson: JSON.stringify({ note: "old" }),
      afterJson: JSON.stringify({ note: "ghp_ZyXwVuTsRqPoNmLkJiHgFeDcBa9876" }),
      payloadJson: JSON.stringify({ leaked: "ghp_ZyXwVuTsRqPoNmLkJiHgFeDcBa9876" }),
      contentHash: "0".repeat(64),
      createdAt: "2026-12-20T00:00:00.000Z",
    };
    const projected = projectAuditEvent(fakeEvent);
    const projectedText = JSON.stringify(projected);
    assert.equal(projectedText.includes("ghp_ZyXwVuTsRqPoNmLkJiHgFeDcBa9876"), false);
    assert.equal(projectedText.includes("[REDACTED_SECRET]"), true);
  });

  it("supports events --all-scopes and ac scope list across bound and unbound worktrees", () => {
    const fixture = createFixture("m4-worktrees");
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-MAIN",
      title: "Main scope task",
      acceptanceCommand: "node -e \"import('node:fs').then(fs=>{if(!fs.existsSync('README.md'))process.exit(1)})\"",
      actor: HUMAN_ACTOR,
    });

    const wt2 = join(fixture.root, "wt-second");
    runGit(fixture.repo, ["worktree", "add", "-q", "-b", "feat/second", wt2]);
    const init2 = initProject({ cwd: wt2, homeDir: fixture.home });
    addScopedTask({
      cwd: wt2,
      homeDir: fixture.home,
      taskId: "T-WT2",
      title: "Second worktree task",
      acceptanceCommand: "node -e \"import('node:fs').then(fs=>{if(!fs.existsSync('README.md'))process.exit(1)})\"",
      actor: HUMAN_ACTOR,
    });

    const wtUnbound = join(fixture.root, "wt-unbound");
    runGit(fixture.repo, ["worktree", "add", "-q", "-b", "feat/unbound", wtUnbound]);

    const scopesMain = runCliCapture(fixture.repo, fixture.home, ["scope", "list", "--json"]);
    assert.equal(scopesMain.code, 0, scopesMain.stderr);
    const scopesMainJson = JSON.parse(scopesMain.stdout) as {
      projectId: string;
      currentScopeId: string | null;
      scopes: { scopeId: string; worktreePath: string; gitRef: string }[];
    };
    assert.equal(scopesMainJson.projectId, fixture.scope.projectId);
    assert.equal(scopesMainJson.currentScopeId, fixture.scope.scopeId);
    assert.deepEqual(
      scopesMainJson.scopes.map((scope) => scope.scopeId).sort(),
      [fixture.scope.scopeId, init2.scopeId].sort(),
    );
    const scopesHuman = runCliCapture(fixture.repo, fixture.home, ["scope", "list"]);
    assert.equal(scopesHuman.code, 0, scopesHuman.stderr);
    assert.match(scopesHuman.stdout, new RegExp(`\\* ${fixture.scope.scopeId}`));
    assert.match(scopesHuman.stdout, new RegExp(init2.scopeId));

    const scopesUnbound = runCliCapture(wtUnbound, fixture.home, ["scope", "list", "--json"]);
    assert.equal(scopesUnbound.code, 0, scopesUnbound.stderr);
    const scopesUnboundJson = JSON.parse(scopesUnbound.stdout) as {
      projectId: string;
      currentScopeId: string | null;
      worktreePath: string;
      gitRef: string;
      scopes: { scopeId: string }[];
    };
    assert.equal(scopesUnboundJson.projectId, fixture.scope.projectId);
    assert.equal(scopesUnboundJson.currentScopeId, null);
    assert.equal(scopesUnboundJson.gitRef, "refs/heads/feat/unbound");
    assert.equal(scopesUnboundJson.scopes.length, 2);

    const nonGit = join(fixture.root, "plain-dir");
    mkdirSync(nonGit, { recursive: true });
    const nonGitScopes = runCliCapture(nonGit, fixture.home, ["scope", "list"]);
    assert.equal(nonGitScopes.code, 1);

    const scopedEvents = runCliCapture(fixture.repo, fixture.home, ["events", "--jsonl"]);
    assert.equal(scopedEvents.code, 0, scopedEvents.stderr);
    const scopedLines = scopedEvents.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { entityId: string; scopeId: string | null });
    assert.equal(scopedLines.some((event) => event.entityId === "T-WT2"), false);
    assert.equal(
      scopedLines.every((event) => event.scopeId === fixture.scope.scopeId),
      true,
    );

    const allScopesEvents = runCliCapture(fixture.repo, fixture.home, [
      "events",
      "--all-scopes",
      "--jsonl",
    ]);
    assert.equal(allScopesEvents.code, 0, allScopesEvents.stderr);
    const allLines = allScopesEvents.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { entityId: string; scopeId: string | null });
    assert.equal(allLines.some((event) => event.entityId === "T-WT2"), true);
    assert.equal(allLines.some((event) => event.entityId === "T-MAIN"), true);
  });

  it("emits a one-line visible Claude SessionStart notice only when the repo manifest exists but the worktree scope is unbound", () => {
    const fixture = createFixture("m4-hook");
    const wtUnbound = join(fixture.root, "wt-unbound-hook");
    runGit(fixture.repo, ["worktree", "add", "-q", "-b", "feat/hook-unbound", wtUnbound]);

    const hook = handleClaudeSessionStartHook(
      { cwd: wtUnbound, source: "startup" },
      { homeDir: fixture.home },
    );
    assert.equal(hook.bound, false);
    assert.equal(hook.protocolOutput.continue, true);
    assert.equal(hook.protocolOutput.suppressOutput, undefined);
    assert.equal(hook.protocolOutput.hookSpecificOutput, undefined);
    assert.match(hook.protocolOutput.systemMessage ?? "", /ac init/);
    assert.equal((hook.protocolOutput.systemMessage ?? "").includes("\n"), false);

    const hookCli = hookCliCapture(
      wtUnbound,
      fixture.home,
      JSON.stringify({ session_id: "sess_m4", source: "startup" }),
    );
    assert.equal(hookCli.code, 0, hookCli.stderr);
    const hookJson = JSON.parse(hookCli.stdout) as {
      continue: boolean;
      suppressOutput?: boolean;
      systemMessage?: string;
    };
    assert.equal(hookJson.continue, true);
    assert.equal(hookJson.suppressOutput, undefined);
    assert.match(hookJson.systemMessage ?? "", /worktree\/branch is unbound/);

    const nonGit = join(fixture.root, "plain-hook-dir");
    mkdirSync(nonGit, { recursive: true });
    const silent = handleClaudeSessionStartHook(
      { cwd: nonGit, source: "startup" },
      { homeDir: fixture.home },
    );
    assert.equal(silent.bound, false);
    assert.equal(silent.protocolOutput.continue, true);
    assert.equal(silent.protocolOutput.suppressOutput, true);
    assert.equal(silent.protocolOutput.systemMessage, undefined);
  });

  it("starts MCP in read-only standby for non-Git/uninitialized directories while DB/path failures still fail closed", async () => {
    assert.equal(AGENTCARRY_MCP_TOOLS.length, 7);
    assert.equal(FORBIDDEN_MCP_ARG_KEYS.has("project_id"), true);
    const fixture = createFixture("m4-mcp");

    const nonGit = join(fixture.root, "plain-mcp-dir");
    mkdirSync(nonGit, { recursive: true });
    const standbyHandle = createAgentCarryMcpServer({ cwd: nonGit, homeDir: fixture.home });
    assert.equal(standbyHandle.standby, true);
    assert.equal(standbyHandle.standbyCode, "SCOPE_UNINITIALIZED");
    assert.equal(standbyHandle.boundScope, null);
    assert.equal(standbyHandle.tools.length, 7);

    const activeHandle = createAgentCarryMcpServer({ cwd: fixture.repo, homeDir: fixture.home });
    assert.equal(activeHandle.standby, false);
    const [activeClientTransport, activeServerTransport] = InMemoryTransport.createLinkedPair();
    const activeClient = new Client({ name: "mcp-active-client", version: "1.0.0" });
    await Promise.all([
      activeHandle.server.connect(activeServerTransport),
      activeClient.connect(activeClientTransport),
    ]);
    let activeInstructions: string | undefined;
    try {
      activeInstructions = activeClient.getInstructions();
      assert.match(activeInstructions ?? "", /SCOPE_UNINITIALIZED/);
      const activeListed = await activeClient.listTools();
      assert.equal(activeListed.tools.length, 7);
    } finally {
      await activeClient.close();
    }

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "mcp-standby-client", version: "1.0.0" });
    await Promise.all([
      standbyHandle.server.connect(serverTransport),
      client.connect(clientTransport),
    ]);
    try {
      assert.equal(client.getInstructions(), activeInstructions);
      const listed = await client.listTools();
      assert.equal(listed.tools.length, 7);
      assert.deepEqual(
        listed.tools.map((tool) => tool.name),
        AGENTCARRY_MCP_TOOLS.map((tool) => tool.name),
      );
      const result = await client.callTool({ name: "carry_prime", arguments: {} });
      assert.equal(result.isError, true);
      const payload = JSON.parse(
        (result.content as { text: string }[])[0]!.text,
      ) as { error: { code: string } };
      assert.equal(payload.error.code, "SCOPE_UNINITIALIZED");
    } finally {
      await client.close();
    }

    const uninitGit = join(fixture.root, "uninit-git");
    mkdirSync(uninitGit, { recursive: true });
    runGit(uninitGit, ["init", "-q", "-b", "main"]);
    const uninitHandle = createAgentCarryMcpServer({ cwd: uninitGit, homeDir: fixture.home });
    assert.equal(uninitHandle.standby, true);
    assert.equal(uninitHandle.standbyCode, "SCOPE_UNINITIALIZED");

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_DIST_PATH, "mcp", "--cwd", nonGit, "--home", fixture.home],
      stderr: "pipe",
    });
    const stdioClient = new Client(
      { name: "mcp-standby-stdio-client", version: "1.0.0" },
      { capabilities: {} },
    );
    await stdioClient.connect(transport);
    try {
      assert.equal(stdioClient.getInstructions(), activeInstructions);
      const listed = await stdioClient.listTools();
      assert.equal(listed.tools.length, 7);
      const callResult = await stdioClient.callTool({ name: "carry_task_list", arguments: {} });
      assert.equal(callResult.isError, true);
      const callPayload = JSON.parse(
        (callResult.content as { text: string }[])[0]!.text,
      ) as { error: { code: string } };
      assert.equal(callPayload.error.code, "SCOPE_UNINITIALIZED");
    } finally {
      await stdioClient.close();
    }

    const dbPath = fixture.scope.dbPath;
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    const outside = join(fixture.root, "outside.db");
    writeFileSync(outside, "outside", "utf8");
    symlinkSync(outside, dbPath);
    assert.throws(
      () => createAgentCarryMcpServer({ cwd: fixture.repo, homeDir: fixture.home }),
      (error: unknown) => error instanceof Error && error.name !== "ScopeNotInitializedError",
    );
  });

  it("sanitizes all history outputs and keys including Bidi/control chars and filters audit events by entityType", () => {
    const fixture = createFixture("m4-bidi-entity-type");
    const rlo = "\u202e";
    const bel = "\u0007";
    const secretToken = "ghp_ZyXwVuTsRqPoNmLkJiHgFeDcBa9876";

    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-BIDI",
      title: `Task ${rlo}title${bel}clean`,
      actor: HUMAN_ACTOR,
    });
    claimScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-BIDI",
      actor: AGENT_ACTOR,
    });
    saveScopedHandoff({
      cwd: fixture.repo,
      homeDir: fixture.home,
      doneSummary: `Done ${rlo}summary${bel}`,
      nextFirstAction: `Next ${rlo}step`,
      actor: AGENT_ACTOR,
    });
    addScopedMemory({
      cwd: fixture.repo,
      homeDir: fixture.home,
      entryId: "mem_bidi_1",
      tier: "L1_HOT",
      category: "decision",
      title: `Rule ${rlo}title${bel}`,
      body: `Line1 ${rlo}\nLine2\tTabbed${bel}`,
      originWhy: `Reason ${rlo}here (task:T-BIDI)`,
      triggerCond: `src/app.js ${rlo}changes`,
      actor: HUMAN_ACTOR,
    });

    const payloadJson = JSON.stringify({
      [`${rlo}bad${bel}key`]: `value ${rlo}${bel}`,
      [secretToken]: "secret-in-key",
      nested: { [`${rlo}inner`]: `nested ${bel}${rlo}` },
    });
    const db = openNodeSqliteAdapter(fixture.scope.dbPath);
    try {
      const insertEvent = (args: {
        eventId: string;
        entityType: "task" | "memory";
        entityId: string;
        eventType: string;
        actorId: string;
        payload: string;
      }): void => {
        db.run(
          `INSERT INTO audit_events (
            event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
            entity_revision, event_type, actor_type, actor_id, source_origin,
            idempotency_key, request_fingerprint, schema_version,
            before_json, after_json, payload_json, content_hash, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            args.eventId,
            "local-default",
            fixture.scope.projectId,
            fixture.scope.scopeId,
            args.entityType,
            args.entityId,
            1,
            args.eventType,
            "agent",
            args.actorId,
            "test",
            null,
            null,
            8,
            null,
            null,
            args.payload,
            "0".repeat(64),
            "2026-12-21T00:00:00.000Z",
          ],
        );
      };
      insertEvent({
        eventId: "evt_synth_task_bidi",
        entityType: "task",
        entityId: "T-BIDI",
        eventType: "task.synth",
        actorId: `agent:${rlo}${bel}x`,
        payload: payloadJson,
      });
      insertEvent({
        eventId: "evt_synth_memory_wrong_for_task",
        entityType: "memory",
        entityId: "T-BIDI",
        eventType: "memory.synth_wrong",
        actorId: "agent:test",
        payload: "{}",
      });
      insertEvent({
        eventId: "evt_synth_memory_bidi",
        entityType: "memory",
        entityId: "mem_bidi_1",
        eventType: "memory.synth",
        actorId: `agent:${rlo}${bel}y`,
        payload: payloadJson,
      });
      insertEvent({
        eventId: "evt_synth_task_wrong_for_memory",
        entityType: "task",
        entityId: "mem_bidi_1",
        eventType: "task.synth_wrong",
        actorId: "agent:test",
        payload: "{}",
      });
    } finally {
      db.close();
    }

    const wtBidi = join(fixture.root, `wt-${rlo}-bidi`);
    runGit(fixture.repo, ["worktree", "add", "-q", "-b", "feat/bidi", wtBidi]);
    initProject({ cwd: wtBidi, homeDir: fixture.home });

    const outputs = {
      events: runCliCapture(fixture.repo, fixture.home, ["events", "--jsonl"]),
      memoryHistory: runCliCapture(fixture.repo, fixture.home, [
        "memory",
        "history",
        "mem_bidi_1",
        "--json",
      ]),
      taskLog: runCliCapture(fixture.repo, fixture.home, ["task", "log", "T-BIDI", "--json"]),
      handoffList: runCliCapture(fixture.repo, fixture.home, [
        "handoff",
        "list",
        "--all",
        "--json",
      ]),
      scopeList: runCliCapture(wtBidi, fixture.home, ["scope", "list", "--json"]),
    };
    for (const [name, result] of Object.entries(outputs)) {
      assert.equal(result.code, 0, `${name}: ${result.stderr}`);
      assert.equal(result.stdout.includes(rlo), false, `${name} leaked raw RLO`);
      assert.equal(result.stdout.includes(bel), false, `${name} leaked raw BEL`);
      assert.equal(result.stdout.includes(secretToken), false, `${name} leaked secret`);
    }

    const eventLines = outputs.events.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const synthTaskEvent = eventLines.find((event) => event.eventId === "evt_synth_task_bidi");
    assert.ok(synthTaskEvent);
    const payload = synthTaskEvent.payload as Record<string, unknown>;
    assert.equal("badkey" in payload, true);
    assert.equal("[REDACTED_SECRET]" in payload, true);
    assert.equal(Object.keys(payload).some((key) => key.includes(rlo)), false);
    assert.equal(String(synthTaskEvent.actorId).includes(rlo), false);
    assert.equal(Object.keys((payload.nested as Record<string, unknown>) ?? {}).join(), "inner");

    const taskLogJson = JSON.parse(outputs.taskLog.stdout) as {
      events: { entityType: string; eventId: string }[];
    };
    assert.equal(taskLogJson.events.length > 0, true);
    assert.equal(taskLogJson.events.every((event) => event.entityType === "task"), true);
    assert.equal(
      taskLogJson.events.some((event) => event.eventId === "evt_synth_task_bidi"),
      true,
    );
    assert.equal(
      taskLogJson.events.some((event) => event.eventId === "evt_synth_memory_wrong_for_task"),
      false,
    );

    const memoryJson = JSON.parse(outputs.memoryHistory.stdout) as {
      entry: { title: string; body: string };
      events: { entityType: string; eventId: string }[];
    };
    assert.equal(memoryJson.events.every((event) => event.entityType === "memory"), true);
    assert.equal(
      memoryJson.events.some((event) => event.eventId === "evt_synth_memory_bidi"),
      true,
    );
    assert.equal(
      memoryJson.events.some((event) => event.eventId === "evt_synth_task_wrong_for_memory"),
      false,
    );
    assert.equal(memoryJson.entry.title.includes(rlo), false);
    assert.equal(memoryJson.entry.body.includes(rlo), false);
    assert.equal(memoryJson.entry.body.includes("\n"), true);
    assert.equal(memoryJson.entry.body.includes("\t"), true);

    const handoffJson = JSON.parse(outputs.handoffList.stdout) as {
      handoffs: { doneSummary: string }[];
    };
    assert.equal(handoffJson.handoffs.length > 0, true);
    assert.equal(handoffJson.handoffs.every((h) => !h.doneSummary.includes(rlo)), true);

    const scopeJson = JSON.parse(outputs.scopeList.stdout) as {
      worktreePath: string;
      gitRef: string;
    };
    assert.equal(scopeJson.worktreePath.includes(rlo), false);
    assert.equal(scopeJson.gitRef.includes(rlo), false);
  });

  it("re-scans secrets after stripping Bidi/control chars and disambiguates colliding sanitized keys (B3-R2 H2/L1)", () => {
    const fixture = createFixture("m4-bidi-secret-collision");
    const rlo = "\u202e";
    const splitSecret = `gh${rlo}p_ZyXwVuTsRqPoNmLkJiHgFeDcBa9876`;
    const assembledSecret = `gh` + `p_ZyXwVuTsRqPoNmLkJiHgFeDcBa9876`;
    const secondSecret = `gh` + `p_1234567890AbCdEfGhIjKlMnOpQrStUv`;

    const payloadJson = JSON.stringify({
      [`${splitSecret}`]: `value ${splitSecret}`,
      [secondSecret]: "second-secret-key",
      dup: "first-value",
      [`dup${rlo}`]: "second-value",
    });
    const db = openNodeSqliteAdapter(fixture.scope.dbPath);
    try {
      db.run(
        `INSERT INTO audit_events (
          event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
          entity_revision, event_type, actor_type, actor_id, source_origin,
          idempotency_key, request_fingerprint, schema_version,
          before_json, after_json, payload_json, content_hash, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          "evt_r2_bidi_secret",
          "local-default",
          fixture.scope.projectId,
          fixture.scope.scopeId,
          "memory",
          "mem_r2_1",
          1,
          "memory.synth_r2",
          "agent",
          `actor:${splitSecret}`,
          "test",
          null,
          null,
          8,
          null,
          null,
          payloadJson,
          "0".repeat(64),
          "2026-12-22T00:00:00.000Z",
        ],
      );
    } finally {
      db.close();
    }

    const res = runCliCapture(fixture.repo, fixture.home, ["events", "--jsonl"]);
    assert.equal(res.code, 0, res.stderr);
    assert.equal(res.stdout.includes(assembledSecret), false, "reconstructed secret leaked");
    assert.equal(res.stdout.includes(secondSecret), false, "second secret leaked");
    assert.equal(res.stdout.includes(rlo), false, "raw RLO leaked");

    const lines = res.stdout
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const target = lines.find((e) => e.eventId === "evt_r2_bidi_secret");
    assert.ok(target);
    assert.equal(target.actorId, "[REDACTED_SECRET]");
    const payload = target.payload as Record<string, unknown>;
    assert.equal(payload["[REDACTED_SECRET]"], "[REDACTED_SECRET]");
    assert.equal(payload["[REDACTED_SECRET]#2"], "second-secret-key");
    assert.equal(payload.dup, "first-value");
    assert.equal(payload["dup#2"], "second-value");
  });
});
