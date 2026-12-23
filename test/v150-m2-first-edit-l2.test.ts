import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  CORE_MIGRATIONS,
  DYNAMIC_BOUNDARY_MARKER,
  ScopedL2RulesPageError,
  TRUST_BOUNDARY_NOTICE,
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  compilePrimeContext,
  compileScopedL2RulesPage,
  discoverStaticRoutePointers,
  estimateBilingualTokens,
  evaluateRecoverySnapshot,
  getScopedStats,
  initProject,
  openNodeSqliteAdapter,
  primeScope,
  primeScopedL2RulesPage,
  probeWorktreeRecoveryFingerprint,
  promoteScopedMemory,
  quarantineScopedMemory,
  resolveBoundScope,
  runMigrations,
  saveScopedHandoff,
  sortL1MemoriesDeterministically,
  sortTasksDeterministically,
  type ActorContext,
  type HandoffRecord,
  type InitProjectResult,
  type MemoryEntryRecord,
  type PrimeCompileResult,
  type ProjectRecord,
  type ScopeRecord,
  type TaskRecord,
} from "../dist/core/index.js";
import {
  compilePrimeWithDeltaFingerprint,
  handleClaudeSessionStartHook,
} from "../dist/adapters/index.js";
import {
  AGENTCARRY_MCP_TOOLS,
  FORBIDDEN_MCP_ARG_KEYS,
  createAgentCarryMcpServer,
} from "../dist/mcp/index.js";
import { SecurityGateError } from "../dist/security/index.js";

const HUMAN_ACTOR: ActorContext = {
  actorType: "human",
  actorId: "human:m2",
  sourceOrigin: "test:v150m2",
};

const FIXED_TS = "2026-12-15T00:00:00.000Z";

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.email", "test@agentcarry.local"]);
  runGit(repoDir, ["config", "user.name", "AgentCarry Test"]);
  mkdirSync(join(repoDir, "src"), { recursive: true });
  writeFileSync(join(repoDir, "README.md"), "# M2 Test Repo\n", "utf8");
  writeFileSync(join(repoDir, "AGENTS.md"), "# Agent Rules\n", "utf8");
  writeFileSync(join(repoDir, "src", "app.ts"), "export const app = 1;\n", "utf8");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-q", "-m", "chore: init"]);
}

function makeFixture(prefix: string): {
  root: string;
  repoDir: string;
  homeDir: string;
  init: ReturnType<typeof initProject>;
} {
  const root = createTempDir(prefix);
  const repoDir = join(root, "repo");
  const homeDir = join(root, "home");
  initGitRepo(repoDir);
  const init = initProject({ cwd: repoDir, homeDir, slug: "m2-demo" });
  return { root, repoDir, homeDir, init };
}

function captureCli(argv: readonly string[]): {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  };
  const code = runCli(argv, io);
  return { code, stdout, stderr };
}

function seedL2Rule(
  fixture: { readonly repoDir: string; readonly homeDir: string },
  rule: {
    readonly title: string;
    readonly body: string;
    readonly pathGlobs?: readonly string[];
    readonly category?: "convention" | "decision" | "friction";
  },
): MemoryEntryRecord {
  const added = addScopedMemory({
    cwd: fixture.repoDir,
    homeDir: fixture.homeDir,
    tier: "L2_WARM",
    category: rule.category ?? "convention",
    title: rule.title,
    body: rule.body,
    originWhy: `M2 rule fixture (file:src/app.ts:1)`,
    triggerCond: "When editing src/app.ts",
    pathGlobs: [...(rule.pathGlobs ?? ["src/**"])],
    proposeOnly: true,
    actor: HUMAN_ACTOR,
  });
  const promoted = promoteScopedMemory({
    cwd: fixture.repoDir,
    homeDir: fixture.homeDir,
    entryId: added.record.entryId,
    expectedRevision: added.record.revision,
    expectedContentHash: added.record.contentHash,
    actor: HUMAN_ACTOR,
  });
  return promoted.record;
}

function makeSyntheticProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    projectId: "proj_m2_synth",
    workspaceId: "local-default",
    slug: "m2-synth",
    canonicalRootPath: "repo-placeholder",
    state: "ACTIVE",
    tokenBudget: 2400,
    revision: 1,
    schemaVersion: 8,
    contentHash: "h",
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
    ...overrides,
  };
}

function makeSyntheticScope(
  project: ProjectRecord,
  overrides: Partial<ScopeRecord> = {},
): ScopeRecord {
  return {
    scopeId: "scope_m2_synth",
    workspaceId: project.workspaceId,
    projectId: project.projectId,
    cloneInstanceId: "clone_m2",
    worktreeInstanceId: "wt_m2",
    cloneRootPath: "repo-placeholder",
    worktreePath: "repo-placeholder",
    gitRef: "refs/heads/main",
    revision: 1,
    schemaVersion: 8,
    contentHash: "h",
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
    ...overrides,
  };
}

function makeSyntheticTask(
  project: ProjectRecord,
  scope: ScopeRecord,
  taskId: string,
  args: {
    readonly status?: TaskRecord["status"];
    readonly priority?: TaskRecord["priority"];
    readonly title?: string;
    readonly createdAt?: string;
  } = {},
): TaskRecord {
  return {
    taskId,
    workspaceId: project.workspaceId,
    projectId: project.projectId,
    scopeId: scope.scopeId,
    title: args.title ?? `Task ${taskId}`,
    status: args.status ?? "ready",
    priority: args.priority ?? "P1",
    claimedByActorId: args.status === "in_progress" ? "agent:worker" : null,
    claimedAt: args.status === "in_progress" ? FIXED_TS : null,
    acceptanceCommand: null,
    maxVerifyAttempts: null,
    baselineGitHeadSha: null,
    allowedProtectedPaths: [],
    verificationEvidenceJson: null,
    resumeTrigger: args.status === "suspended" ? "Resume later" : null,
    discoveredFromTaskId: null,
    adrRef: null,
    revision: 1,
    schemaVersion: 8,
    contentHash: "h",
    createdAt: args.createdAt ?? FIXED_TS,
    updatedAt: FIXED_TS,
  };
}

function makeSyntheticHandoff(
  project: ProjectRecord,
  scope: ScopeRecord,
  handoffId: string,
  taskId: string | null,
  summary = "Synthetic handoff summary for M2 budget testing.",
): HandoffRecord {
  return {
    handoffId,
    workspaceId: project.workspaceId,
    projectId: project.projectId,
    scopeId: scope.scopeId,
    taskId,
    fromActorId: "agent:worker",
    doneSummary: summary,
    nextFirstAction: "Continue the focused task next.",
    openQuestions: "",
    blockers: "",
    tokenCount: 40,
    state: "active",
    revision: 1,
    schemaVersion: 8,
    contentHash: "h",
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
  };
}

function makeSyntheticL2(
  project: ProjectRecord,
  entryId: string,
  args: {
    readonly title: string;
    readonly body: string;
    readonly pathGlobs?: readonly string[];
    readonly revision?: number;
    readonly contentHash?: string;
  },
): MemoryEntryRecord {
  return {
    entryId,
    workspaceId: project.workspaceId,
    projectId: project.projectId,
    scopeId: null,
    tier: "L2_WARM",
    category: "convention",
    title: args.title,
    body: args.body,
    originWhy: "Synthetic M2 verified rule (file:src/app.ts:1)",
    evidenceAnchors: [],
    pathGlobs: args.pathGlobs ?? ["src/**"],
    triggerCond: "When editing src/app.ts",
    trustLevel: "L4_HUMAN_VERIFIED",
    sourceOrigin: "test:v150m2",
    state: "active",
    quarantineReason: null,
    supersededByEntryId: null,
    tokenCount: 60,
    revision: args.revision ?? 1,
    schemaVersion: 8,
    contentHash: args.contentHash ?? `hash-${entryId}`,
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
  };
}

function renderStoredRuleLineForEstimate(entry: MemoryEntryRecord): string {
  return `- [${entry.category}] \`${entry.entryId}\` **${entry.title}** (paths: \`${entry.pathGlobs.join(", ")}\`): ${entry.body} (trigger: ${entry.triggerCond} | why: ${entry.originWhy})`;
}

function parseMcpJson(result: unknown): Record<string, unknown> & {
  readonly error?: { readonly code?: string; readonly message?: string };
} {
  const rawContent =
    typeof result === "object" && result !== null && "content" in result
      ? result.content
      : undefined;
  let text: string | undefined;
  if (Array.isArray(rawContent)) {
    const first: unknown = rawContent[0];
    if (
      typeof first === "object" &&
      first !== null &&
      "text" in first &&
      typeof first.text === "string"
    ) {
      text = first.text;
    }
  }
  return JSON.parse(text ?? "{}") as Record<string, unknown> & {
    readonly error?: { readonly code?: string; readonly message?: string };
  };
}

function longText(seed: string, repeats: number): string {
  return Array.from({ length: repeats }, (_, i) => `${seed} segment ${i + 1}.`).join(" ");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("v1.5 M2 FIRST-EDIT-L2 delivery closure", () => {
  it("1. reorders crowded queue so matched L2 rules beat ordinary Ready tasks within budget", () => {
    const project = makeSyntheticProject();
    const scope = makeSyntheticScope(project);
    const handoff = makeSyntheticHandoff(project, scope, "hoff_m2_crowded", "T_INPROGRESS");
    const inProgress = makeSyntheticTask(project, scope, "T_INPROGRESS", {
      status: "in_progress",
      priority: "P1",
      title: longText("In progress work", 10),
    });
    const readyTasks = Array.from({ length: 8 }, (_, i) =>
      makeSyntheticTask(project, scope, `T_READY_${i + 1}`, {
        priority: i === 0 ? "P0" : "P2",
        title: longText(`Ready backlog item ${i + 1}`, 18),
        createdAt: `2026-12-15T00:00:${String(i).padStart(2, "0")}.000Z`,
      }),
    );
    const l2Rules = [
      makeSyntheticL2(project, "mem_m2_l2_a", {
        title: "Payout fee rule A",
        body: longText("Payout fee rule A requires integer-cent rounding", 6),
      }),
      makeSyntheticL2(project, "mem_m2_l2_b", {
        title: "Payout fee rule B",
        body: longText("Payout fee rule B requires deterministic errors", 6),
      }),
    ];
    const base = compilePrimeContext({
      project,
      scope,
      tasks: [],
      staticRoutes: [],
      tokenBudget: 16000,
    });
    const full = compilePrimeContext({
      project,
      scope,
      tasks: [inProgress, ...readyTasks],
      activeHandoff: handoff,
      scopedL2Memories: l2Rules,
      targetPaths: ["src/app.ts"],
      staticRoutes: [],
      tokenBudget: 16000,
    });
    const estimatedFor = (id: string) =>
      full.includedItems.find((item) => item.itemId === id)?.estimatedTokens ?? 0;
    const wantedTokens = [
      handoff.handoffId,
      "T_INPROGRESS",
      ...l2Rules.map((rule) => rule.entryId),
    ].reduce((sum, id) => sum + estimatedFor(id), 0);
    const tokenBudget = base.totalTokens + wantedTokens + 140;
    assert.ok(tokenBudget < full.totalTokens, "fixture budget must force pruning");

    const compiled = compilePrimeContext({
      project,
      scope,
      tasks: [inProgress, ...readyTasks],
      activeHandoff: handoff,
      scopedL2Memories: l2Rules,
      targetPaths: ["src/app.ts"],
      staticRoutes: [],
      tokenBudget,
    });
    assert.equal(compiled.totalTokens, estimateBilingualTokens(compiled.fullText));
    assert.ok(compiled.totalTokens <= tokenBudget);
    assert.deepEqual(
      compiled.deliveredScopedL2.map((item) => item.entryId).sort(),
      l2Rules.map((rule) => rule.entryId).sort(),
    );
    assert.ok(compiled.includedItems.some((item) => item.itemId === handoff.handoffId));
    assert.ok(compiled.includedItems.some((item) => item.itemId === "T_INPROGRESS"));
    assert.ok(compiled.prunedReadyTaskIds.length > 0);
    for (const rule of l2Rules) {
      assert.ok(compiled.fullText.includes(rule.body));
    }
  });

  it("2. protects explicit focus task and handoff.taskId focus, warns on invalid/closed task, blocks secret input", () => {
    const project = makeSyntheticProject();
    const scope = makeSyntheticScope(project);
    const focusTask = makeSyntheticTask(project, scope, "T_FOCUS_P3", {
      priority: "P3",
      title: longText("Focused P3 task", 12),
    });
    const p0Task = makeSyntheticTask(project, scope, "T_P0_BIG", {
      priority: "P0",
      title: longText("Unrelated huge P0 task", 24),
    });
    const l2Rules = [
      makeSyntheticL2(project, "mem_focus_l2_a", {
        title: "Focus competing rule A",
        body: longText("Focus competing rule A body", 10),
      }),
      makeSyntheticL2(project, "mem_focus_l2_b", {
        title: "Focus competing rule B",
        body: longText("Focus competing rule B body", 10),
      }),
    ];
    const base = compilePrimeContext({
      project,
      scope,
      tasks: [],
      staticRoutes: [],
      tokenBudget: 16000,
    });
    const full = compilePrimeContext({
      project,
      scope,
      tasks: [focusTask, p0Task],
      scopedL2Memories: l2Rules,
      targetPaths: ["src/app.ts"],
      staticRoutes: [],
      tokenBudget: 16000,
    });
    const focusTokens =
      full.includedItems.find((item) => item.itemId === focusTask.taskId)?.estimatedTokens ?? 0;
    const explicitBudget = base.totalTokens + focusTokens + 80;
    const explicit = compilePrimeContext({
      project,
      scope,
      tasks: [focusTask, p0Task],
      scopedL2Memories: l2Rules,
      targetPaths: ["src/app.ts"],
      staticRoutes: [],
      tokenBudget: explicitBudget,
      focusTaskId: focusTask.taskId,
    });
    assert.equal(explicit.focusTaskId, focusTask.taskId);
    assert.equal(explicit.focusTaskWarning, undefined);
    assert.ok(explicit.includedItems.some((item) => item.itemId === focusTask.taskId));
    assert.ok(explicit.totalTokens <= explicitBudget);
    const trustIdx = explicit.fullText.indexOf(TRUST_BOUNDARY_NOTICE);
    const readyIdx = explicit.fullText.indexOf("### Ready Tasks");
    assert.ok(trustIdx >= 0 && readyIdx > trustIdx);
    assert.ok(explicit.fullText.includes(focusTask.taskId));

    const handoff = makeSyntheticHandoff(project, scope, "hoff_focus", focusTask.taskId);
    const implicitFull = compilePrimeContext({
      project,
      scope,
      tasks: [focusTask, p0Task],
      activeHandoff: handoff,
      scopedL2Memories: l2Rules,
      targetPaths: ["src/app.ts"],
      staticRoutes: [],
      tokenBudget: 16000,
    });
    const est = (id: string) =>
      implicitFull.includedItems.find((item) => item.itemId === id)?.estimatedTokens ?? 0;
    const implicitBudget = base.totalTokens + est(handoff.handoffId) + est(focusTask.taskId) + 100;
    const implicit = compilePrimeContext({
      project,
      scope,
      tasks: [focusTask, p0Task],
      activeHandoff: handoff,
      scopedL2Memories: l2Rules,
      targetPaths: ["src/app.ts"],
      staticRoutes: [],
      tokenBudget: implicitBudget,
    });
    assert.equal(implicit.focusTaskId, undefined);
    assert.ok(implicit.includedItems.some((item) => item.itemId === focusTask.taskId));
    assert.ok(implicit.includedItems.some((item) => item.itemId === handoff.handoffId));
    assert.ok(implicit.totalTokens <= implicitBudget);

    const doneTask = makeSyntheticTask(project, scope, "T_DONE", { status: "done" });
    const doneFocus = compilePrimeContext({
      project,
      scope,
      tasks: [doneTask, focusTask],
      staticRoutes: [],
      tokenBudget: 16000,
      focusTaskId: "T_DONE",
    });
    assert.equal(doneFocus.focusTaskId, undefined);
    assert.match(doneFocus.focusTaskWarning ?? "", /Requested focus task "T_DONE" not found or not open/);
    assert.ok(doneFocus.fullText.includes("Requested focus task"));
    const invalidFocus = compilePrimeContext({
      project,
      scope,
      tasks: [focusTask],
      staticRoutes: [],
      tokenBudget: 16000,
      focusTaskId: "bad id with spaces!",
    });
    assert.ok(invalidFocus.focusTaskWarning);
    assert.equal(invalidFocus.fullText.includes("bad id with spaces!"), false);

    // Optional focusTaskWarning must never evict real handoff/tasks/L2 under tight budget.
    const exactWithoutWarning = compilePrimeContext({
      project,
      scope,
      tasks: [focusTask],
      activeHandoff: handoff,
      staticRoutes: [],
      tokenBudget: 16000,
    });
    const tightWithWarning = compilePrimeContext({
      project,
      scope,
      tasks: [focusTask],
      activeHandoff: handoff,
      staticRoutes: [],
      tokenBudget: exactWithoutWarning.totalTokens,
      focusTaskId: "T_DONE",
    });
    assert.ok(tightWithWarning.totalTokens <= exactWithoutWarning.totalTokens);
    assert.ok(tightWithWarning.focusTaskWarning);
    assert.ok(tightWithWarning.includedItems.some((item) => item.itemId === handoff.handoffId));
    assert.ok(tightWithWarning.includedItems.some((item) => item.itemId === focusTask.taskId));
    assert.equal(tightWithWarning.prunedItems.length, 0);

    const secret = `ghp_${"Ab9Cd8Ef7Gh6Ij5Kl4Mn3Op2"}`;
    assert.throws(
      () =>
        compilePrimeContext({
          project,
          scope,
          tasks: [focusTask],
          staticRoutes: [],
          tokenBudget: 16000,
          focusTaskId: secret,
        }),
      (error: unknown) =>
        error instanceof SecurityGateError &&
        error.code === "SECRET_DETECTED" &&
        !error.message.includes(secret),
    );

    const fixture = makeFixture("m2-focus-cli-");
    addScopedTask({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      taskId: "T_FOCUS_CLI",
      title: "Focusable CLI task",
      actor: HUMAN_ACTOR,
    });
    const cliFocus = captureCli([
      "prime",
      "--cwd",
      fixture.repoDir,
      "--home",
      fixture.homeDir,
      "--task",
      "T_FOCUS_CLI",
      "--json",
    ]);
    assert.equal(cliFocus.code, 0, cliFocus.stderr);
    const parsedFocus = JSON.parse(cliFocus.stdout) as { focusTaskId?: string };
    assert.equal(parsedFocus.focusTaskId, "T_FOCUS_CLI");
    const cliSecret = captureCli([
      "prime",
      "--cwd",
      fixture.repoDir,
      "--home",
      fixture.homeDir,
      "--task",
      secret,
    ]);
    assert.equal(cliSecret.code, 2);
    assert.equal(cliSecret.stderr.includes(secret), false);
    assert.match(cliSecret.stderr, /secret pattern detected/i);
  });

  it("3. preserves top-1 highest-priority ready task when L2 rules would otherwise fill budget", () => {
    const project = makeSyntheticProject();
    const scope = makeSyntheticScope(project);
    const p3 = makeSyntheticTask(project, scope, "T_P3", {
      priority: "P3",
      title: longText("P3 task", 12),
    });
    const p1 = makeSyntheticTask(project, scope, "T_P1_TOP", {
      priority: "P1",
      title: longText("Top priority ready task", 12),
    });
    const p2 = makeSyntheticTask(project, scope, "T_P2", {
      priority: "P2",
      title: longText("P2 task", 12),
    });
    const l2Rules = [
      makeSyntheticL2(project, "mem_top1_l2_a", {
        title: "Top1 competing rule A",
        body: longText("Top1 competing rule A body", 10),
      }),
      makeSyntheticL2(project, "mem_top1_l2_b", {
        title: "Top1 competing rule B",
        body: longText("Top1 competing rule B body", 10),
      }),
    ];
    const base = compilePrimeContext({
      project,
      scope,
      tasks: [],
      staticRoutes: [],
      tokenBudget: 16000,
    });
    const full = compilePrimeContext({
      project,
      scope,
      tasks: [p3, p1, p2],
      scopedL2Memories: l2Rules,
      targetPaths: ["src/app.ts"],
      staticRoutes: [],
      tokenBudget: 16000,
    });
    const p1Tokens = full.includedItems.find((item) => item.itemId === p1.taskId)?.estimatedTokens ?? 0;
    const tokenBudget = base.totalTokens + p1Tokens + 80;
    const compiled = compilePrimeContext({
      project,
      scope,
      tasks: [p3, p1, p2],
      scopedL2Memories: l2Rules,
      targetPaths: ["src/app.ts"],
      staticRoutes: [],
      tokenBudget,
    });
    assert.ok(compiled.includedItems.some((item) => item.itemId === p1.taskId));
    assert.equal(compiled.focusTaskId, undefined);
    assert.ok(compiled.totalTokens <= tokenBudget);
    assert.ok(compiled.prunedReadyTaskIds.includes(p3.taskId) || compiled.prunedReadyTaskIds.includes(p2.taskId));
  });

  it("4. discloses pruned L2/Ready IDs in full/compact/none notices and respects +-1 token boundaries", () => {
    const project = makeSyntheticProject();
    const scope = makeSyntheticScope(project);
    const tasks = Array.from({ length: 8 }, (_, i) =>
      makeSyntheticTask(project, scope, `T_NOTICE_${i + 1}`, {
        priority: i === 0 ? "P1" : "P2",
        title: longText(`Notice ready task ${i + 1}`, 90),
        createdAt: `2026-12-15T00:00:${String(i).padStart(2, "0")}.000Z`,
      }),
    );
    const l2Rules = Array.from({ length: 7 }, (_, i) =>
      makeSyntheticL2(project, `mem_notice_${i + 1}`, {
        title: `Notice rule ${i + 1}`,
        body: longText(`Notice rule body ${i + 1}`, 80),
      }),
    );
    const baseTokens = compilePrimeContext({
      project,
      scope,
      tasks: [],
      staticRoutes: [],
      tokenBudget: 16000,
    }).totalTokens;
    const full = compilePrimeContext({
      project,
      scope,
      tasks,
      scopedL2Memories: l2Rules,
      targetPaths: ["src/app.ts"],
      staticRoutes: [],
      tokenBudget: 16000,
    });
    assert.ok(full.totalTokens > baseTokens + 200);

    const firstByStyle = new Map<string, { budget: number; compiled: PrimeCompileResult }>();
    const observedStyles = new Set<string>();
    let prevStyle: string | null = null;
    let boundaryChecked = 0;
    const scanEnd = baseTokens + 600;
    for (let budget = baseTokens + 1; budget <= scanEnd; budget += 1) {
      const compiled = compilePrimeContext({
        project,
        scope,
        tasks,
        scopedL2Memories: l2Rules,
        targetPaths: ["src/app.ts"],
        staticRoutes: [],
        tokenBudget: budget,
      });
      assert.equal(compiled.totalTokens, estimateBilingualTokens(compiled.fullText));
      assert.ok(
        compiled.totalTokens <= budget,
        `budget ${budget} exceeded: total=${compiled.totalTokens}`,
      );
      const prunedL2Ids = compiled.prunedItems
        .filter((item) => item.section === "scoped_l2_rule")
        .map((item) => item.itemId);
      const prunedReadyIds = compiled.prunedItems
        .filter((item) => item.section === "ready_task")
        .map((item) => item.itemId);
      assert.deepEqual(compiled.prunedScopedL2Ids, prunedL2Ids);
      assert.deepEqual(compiled.prunedReadyTaskIds, prunedReadyIds);
      observedStyles.add(compiled.pruningNoticeStyle);
      if (!firstByStyle.has(compiled.pruningNoticeStyle)) {
        firstByStyle.set(compiled.pruningNoticeStyle, { budget, compiled });
      }
      if (prevStyle !== null && prevStyle !== compiled.pruningNoticeStyle && budget < scanEnd) {
        const neighbor = compilePrimeContext({
          project,
          scope,
          tasks,
          scopedL2Memories: l2Rules,
          targetPaths: ["src/app.ts"],
          staticRoutes: [],
          tokenBudget: budget - 1,
        });
        assert.ok(neighbor.totalTokens <= budget - 1);
        assert.ok(compiled.totalTokens <= budget);
        boundaryChecked += 1;
      }
      prevStyle = compiled.pruningNoticeStyle;
    }
    assert.equal(observedStyles.has("full"), true, "expected full pruning notice style");
    assert.equal(observedStyles.has("compact"), true, "expected compact pruning notice style");
    assert.equal(observedStyles.has("none"), true, "expected none pruning notice style");
    assert.ok(boundaryChecked >= 1);

    const fullEntry = firstByStyle.get("full")!;
    assert.ok(fullEntry.compiled.prunedScopedL2Ids.length > 5);
    assert.ok(fullEntry.compiled.prunedReadyTaskIds.length > 5);
    assert.match(fullEntry.compiled.fullText, /Pruned scoped L2:/);
    assert.match(fullEntry.compiled.fullText, /--rules-page 1/);
    const l2Shown = fullEntry.compiled.prunedScopedL2Ids.slice(0, 5).join(", ");
    assert.ok(fullEntry.compiled.fullText.includes(l2Shown));
    assert.match(
      fullEntry.compiled.fullText,
      new RegExp(`\\(\\+${fullEntry.compiled.prunedScopedL2Ids.length - 5} more\\)`),
    );
    assert.match(fullEntry.compiled.fullText, /Pruned ready tasks:/);
    assert.match(
      fullEntry.compiled.fullText,
      new RegExp(`\\(\\+${fullEntry.compiled.prunedReadyTaskIds.length - 5} more\\)`),
    );

    const compactEntry = firstByStyle.get("compact")!;
    assert.ok(compactEntry.compiled.prunedScopedL2Ids.length >= 1);
    assert.ok(
      compactEntry.compiled.dynamicSuffix.includes("pruned:") ||
        compactEntry.compiled.dynamicSuffix.includes("ACTIVE HANDOFF DROPPED"),
    );
    const noneEntry = firstByStyle.get("none")!;
    assert.equal(
      noneEntry.compiled.dynamicSuffix.includes("Budget Pruning Notice"),
      false,
    );
  });

  it("5. delivers single-target rules pages across lifecycle, empty match, errors, and <=600 token cap", () => {
    const fixture = makeFixture("m2-pages-");
    const rules = Array.from({ length: 8 }, (_, i) =>
      seedL2Rule(fixture, {
        title: `Rules page rule ${i + 1}`,
        body: longText(`Rules page deterministic invariant ${i + 1}`, 10),
      }),
    );
    const empty = primeScopedL2RulesPage({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      paths: ["docs/none.ts"],
      page: 1,
    });
    assert.equal(empty.totalMatched, 0);
    assert.equal(empty.totalPages, 0);
    assert.deepEqual(empty.deliveredScopedL2, []);
    assert.equal(empty.hasNextPage, false);
    assert.equal(empty.nextCursor, null);
    assert.equal(empty.snapshotDigest.length, 64);
    assert.ok(empty.pageText.includes(`- project_id: ${fixture.init.projectId}`));
    assert.ok(empty.pageText.includes(`- scope_id: ${fixture.init.scopeId}`));
    assert.ok(empty.pageText.includes("- git_ref:"));
    assert.ok(empty.pageText.includes("- target_path: `docs/none.ts`"));
    assert.ok(empty.pageText.includes("- page: 1/0"));
    assert.ok(empty.pageText.includes(`- snapshot_digest: ${empty.snapshotDigest}`));

    const ruleById = new Map(rules.map((rule) => [rule.entryId, rule]));
    const deliveredIds: string[] = [];
    const seen = new Set<string>();
    let page = 1;
    let cursor: string | undefined;
    let totalPages = 0;
    let snapshotDigest: string | undefined;
    while (true) {
      const res = primeScopedL2RulesPage({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        paths: ["src/app.ts"],
        page,
        ...(cursor !== undefined ? { rulesCursor: cursor } : {}),
      });
      assert.equal(res.page, page);
      assert.ok(res.scopedL2SubBudget <= 600);
      assert.equal(res.pageTokens, estimateBilingualTokens(res.pageText));
      assert.ok(res.pageTokens <= res.tokenBudget);
      if (snapshotDigest === undefined) {
        snapshotDigest = res.snapshotDigest;
      } else {
        assert.equal(res.snapshotDigest, snapshotDigest);
      }
      let pageRuleTokens = 0;
      for (const item of res.deliveredScopedL2) {
        assert.equal(seen.has(item.entryId), false, "rules must not duplicate across pages");
        seen.add(item.entryId);
        deliveredIds.push(item.entryId);
        const stored = ruleById.get(item.entryId)!;
        pageRuleTokens += estimateBilingualTokens(renderStoredRuleLineForEstimate(stored));
        assert.ok(res.pageText.includes(stored.body));
      }
      assert.ok(pageRuleTokens <= 600, `page ${page} rule tokens ${pageRuleTokens} > 600`);
      totalPages = res.totalPages;
      if (!res.hasNextPage) {
        assert.equal(res.nextCursor, null);
        break;
      }
      assert.equal(res.nextCursor, res.snapshotDigest);
      assert.ok(res.pageText.includes(`--rules-page ${page + 1}`));
      assert.ok(res.pageText.includes(`--rules-cursor ${res.nextCursor}`));
      cursor = res.nextCursor;
      page += 1;
    }
    assert.ok(totalPages >= 2);
    assert.equal(deliveredIds.length, rules.length);
    assert.equal(new Set(deliveredIds).size, rules.length);
    assert.deepEqual(deliveredIds.sort(), rules.map((rule) => rule.entryId).sort());

    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: [],
          page: 1,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "RULES_PAGE_REQUIRES_SINGLE_PATH",
    );
    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts", "docs/other.ts"],
          page: 1,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "RULES_PAGE_REQUIRES_SINGLE_PATH",
    );
    for (const badPage of [0, -1, 1.5]) {
      assert.throws(
        () =>
          primeScopedL2RulesPage({
            cwd: fixture.repoDir,
            homeDir: fixture.homeDir,
            paths: ["src/app.ts"],
            page: badPage,
          }),
        (error: unknown) =>
          error instanceof ScopedL2RulesPageError && error.code === "RULES_PAGE_INVALID_PAGE",
      );
    }
    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts"],
          page: totalPages + 1,
          rulesCursor: snapshotDigest!,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError && error.code === "RULES_PAGE_OUT_OF_RANGE",
    );
    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["docs/none.ts"],
          page: 2,
          rulesCursor: empty.snapshotDigest,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError && error.code === "RULES_PAGE_OUT_OF_RANGE",
    );

    const project = makeSyntheticProject();
    const scope = makeSyntheticScope(project);
    const huge = makeSyntheticL2(project, "mem_huge_rule", {
      title: "Huge single rule",
      body: "x".repeat(5000),
    });
    assert.throws(
      () =>
        compileScopedL2RulesPage({
          project,
          scope,
          scopedL2Memories: [huge],
          targetPaths: ["src/app.ts"],
          page: 1,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "SINGLE_RULE_EXCEEDS_PAGE_BUDGET",
    );
  });

  it("6. binds continuation pages to snapshot digest and blocks secret cursors before validation", () => {
    const fixture = makeFixture("m2-cursor-");
    const rules = Array.from({ length: 7 }, (_, i) =>
      seedL2Rule(fixture, {
        title: `Cursor rule ${i + 1}`,
        body: longText(`Cursor binding invariant ${i + 1}`, 10),
      }),
    );
    const page1 = primeScopedL2RulesPage({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      paths: ["src/app.ts"],
      page: 1,
    });
    assert.equal(page1.hasNextPage, true);
    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts"],
          page: 2,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "RULES_PAGE_CURSOR_REQUIRED",
    );
    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts"],
          page: 2,
          rulesCursor: "   ",
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "RULES_PAGE_CURSOR_REQUIRED",
    );
    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts"],
          page: 1,
          rulesCursor: "0".repeat(64),
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "RULES_PAGE_SNAPSHOT_CHANGED",
    );
    const page2 = primeScopedL2RulesPage({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      paths: ["src/app.ts"],
      page: 2,
      rulesCursor: page1.nextCursor!,
    });
    assert.equal(page2.page, 2);

    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts"],
          page: 2,
          rulesCursor: page1.nextCursor!,
          tokenBudget: page1.tokenBudget - 100,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "RULES_PAGE_SNAPSHOT_CHANGED" &&
        /re-read from page 1/.test(error.message) &&
        error.message.includes("规则、作用域或预算已变化"),
    );

    const addedRule = seedL2Rule(fixture, {
      title: "Cursor newly added rule",
      body: longText("Cursor freshly added rule", 10),
    });
    assert.ok(addedRule.entryId);
    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts"],
          page: 2,
          rulesCursor: page1.nextCursor!,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "RULES_PAGE_SNAPSHOT_CHANGED",
    );

    const page1AfterAdd = primeScopedL2RulesPage({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      paths: ["src/app.ts"],
      page: 1,
    });
    const toQuarantine = rules[0]!;
    quarantineScopedMemory({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      entryId: toQuarantine.entryId,
      expectedRevision: toQuarantine.revision,
      expectedContentHash: toQuarantine.contentHash,
      reason: "M2 cursor isolation regression fixture",
      reexportIndex: false,
      actor: HUMAN_ACTOR,
    });
    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts"],
          page: 2,
          rulesCursor: page1AfterAdd.nextCursor!,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "RULES_PAGE_SNAPSHOT_CHANGED",
    );

    const secretCursor = `ghp_${"Ab9Cd8Ef7Gh6Ij5Kl4Mn3Op2"}`;
    assert.throws(
      () =>
        primeScopedL2RulesPage({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts"],
          page: 2,
          rulesCursor: secretCursor,
        }),
      (error: unknown) =>
        error instanceof SecurityGateError &&
        error.code === "SECRET_DETECTED" &&
        !error.message.includes(secretCursor),
    );
    const cliSecretCursor = captureCli([
      "prime",
      "--cwd",
      fixture.repoDir,
      "--home",
      fixture.homeDir,
      "--path",
      "src/app.ts",
      "--rules-page",
      "2",
      "--rules-cursor",
      secretCursor,
    ]);
    assert.equal(cliSecretCursor.code, 2);
    assert.equal(cliSecretCursor.stderr.includes(secretCursor), false);
    assert.match(cliSecretCursor.stderr, /secret pattern detected/i);
  });

  it("7. emits 2A' L2 discovery notice only under exact conditions and never counts as delivered", () => {
    const fixture = makeFixture("m2-hint-");
    const base = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
    assert.equal(base.activeScopedL2Count, 0);
    assert.equal(base.unmatchedL2HintShown, false);
    assert.equal(base.fullText.includes("Path-Scoped L2 Notice"), false);

    seedL2Rule(fixture, {
      title: "Hint-visible scoped rule",
      body: "Guard src/app.ts with deterministic behavior.",
    });
    const withHint = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
    assert.equal(withHint.activeScopedL2Count, 1);
    assert.equal(withHint.unmatchedL2HintShown, true);
    assert.equal(withHint.deliveredScopedL2.length, 0);
    const expectedNotice =
      "> Path-Scoped L2 Notice: 1 active path-scoped rule(s) exist in this project, but 0 were evaluated (no target paths supplied). Before first editing a target file, run `ac prime --path <file>` (or MCP `carry_prime(paths)`).";
    assert.ok(withHint.fullText.includes(expectedNotice));
    const markerIndex = withHint.fullText.indexOf(DYNAMIC_BOUNDARY_MARKER);
    const noticeIndex = withHint.fullText.indexOf(expectedNotice);
    const trustIndex = withHint.fullText.indexOf(TRUST_BOUNDARY_NOTICE);
    assert.ok(markerIndex >= 0 && noticeIndex > markerIndex && noticeIndex < trustIndex);

    const disabledHint = primeScope({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      includeL2DiscoveryHint: false,
    });
    assert.equal(disabledHint.unmatchedL2HintShown, false);
    assert.equal(disabledHint.fullText.includes("Path-Scoped L2 Notice"), false);
    assert.equal(disabledHint.fullText, base.fullText);

    const withPath = primeScope({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      paths: ["src/app.ts"],
    });
    assert.equal(withPath.unmatchedL2HintShown, false);
    assert.equal(withPath.fullText.includes("Path-Scoped L2 Notice"), false);
    assert.equal(withPath.deliveredScopedL2.length, 1);

    const project = makeSyntheticProject();
    const scope = makeSyntheticScope(project);
    const handoff = makeSyntheticHandoff(project, scope, "hoff_hint_tight", "T_HINT_INPROGRESS");
    const inProgress = makeSyntheticTask(project, scope, "T_HINT_INPROGRESS", {
      status: "in_progress",
      priority: "P1",
      title: "Tight hint in-progress task",
    });
    const focusTask = makeSyntheticTask(project, scope, "T_HINT_FOCUS", {
      status: "ready",
      priority: "P3",
      title: "Tight hint focus task",
    });
    const withoutHint = compilePrimeContext({
      project,
      scope,
      tasks: [inProgress, focusTask],
      activeHandoff: handoff,
      activeScopedL2Count: 2,
      includeL2DiscoveryHint: false,
      staticRoutes: [],
      tokenBudget: 16000,
    });
    const tight = compilePrimeContext({
      project,
      scope,
      tasks: [inProgress, focusTask],
      activeHandoff: handoff,
      activeScopedL2Count: 2,
      staticRoutes: [],
      tokenBudget: withoutHint.totalTokens,
    });
    assert.equal(tight.unmatchedL2HintShown, false);
    assert.equal(tight.fullText.includes("Path-Scoped L2 Notice"), false);
    assert.equal(tight.totalTokens, withoutHint.totalTokens);
    assert.ok(tight.includedItems.some((item) => item.itemId === handoff.handoffId));
    assert.ok(tight.includedItems.some((item) => item.itemId === inProgress.taskId));
    assert.ok(tight.includedItems.some((item) => item.itemId === focusTask.taskId));
  });

  it("8. makes delta fingerprints sensitive to pruned L2 identity, active L2 count, focus, and keeps legacy-compatible zeros", () => {
    const fixture = makeFixture("m2-delta-");
    const bound = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
    seedL2Rule(fixture, {
      title: "Rule A first",
      body: longText("Delta rule A body", 8),
    });
    const ruleB = seedL2Rule(fixture, {
      title: "Rule B second",
      body: longText("Delta rule B body", 8),
    });
    const initial = compilePrimeWithDeltaFingerprint({
      boundScope: bound,
      paths: ["src/app.ts"],
    });
    let chosenBudget = initial.compiled.tokenBudget;
    for (let budget = Math.max(330, initial.compiled.staticPrefixTokens + 120); budget <= 2400; budget += 5) {
      let probe: PrimeCompileResult;
      try {
        probe = primeScope({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          paths: ["src/app.ts"],
          tokenBudget: budget,
        });
      } catch {
        continue;
      }
      if (
        probe.deliveredScopedL2.length === 1 &&
        probe.prunedScopedL2Ids.length === 1
      ) {
        chosenBudget = budget;
        break;
      }
    }
    const first = compilePrimeWithDeltaFingerprint({
      boundScope: bound,
      paths: ["src/app.ts"],
      tokenBudget: chosenBudget,
    });
    assert.equal(first.compiled.deliveredScopedL2.length, 1);
    assert.equal(first.compiled.prunedScopedL2Ids.length, 1);
    const deliveredBefore = first.compiled.deliveredScopedL2[0]!.entryId;
    const prunedBefore = first.compiled.prunedScopedL2Ids[0]!;
    quarantineScopedMemory({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      entryId: ruleB.entryId,
      expectedRevision: ruleB.revision,
      expectedContentHash: ruleB.contentHash,
      reason: "M2 fingerprint swap fixture",
      reexportIndex: false,
      actor: HUMAN_ACTOR,
    });
    seedL2Rule(fixture, {
      title: "Rule Z replacement",
      body: longText("Delta rule Z body", 8),
    });
    const swapped = compilePrimeWithDeltaFingerprint({
      boundScope: bound,
      paths: ["src/app.ts"],
      tokenBudget: chosenBudget,
      lastKnownFingerprint: first.currentFingerprint,
    });
    assert.equal(swapped.changed, true);
    assert.equal(swapped.compiled.deliveredScopedL2.length, 1);
    assert.equal(swapped.compiled.deliveredScopedL2[0]!.entryId, deliveredBefore);
    assert.equal(swapped.compiled.prunedScopedL2Ids.length, 1);
    assert.notEqual(swapped.compiled.prunedScopedL2Ids[0], prunedBefore);

    const emptyFixture = makeFixture("m2-delta-empty-");
    const emptyBound = resolveBoundScope({ cwd: emptyFixture.repoDir, homeDir: emptyFixture.homeDir });
    const zeroL2 = compilePrimeWithDeltaFingerprint({ boundScope: emptyBound });
    seedL2Rule(emptyFixture, {
      title: "First scoped L2",
      body: "Introduce first path-scoped rule.",
    });
    const oneL2 = compilePrimeWithDeltaFingerprint({
      boundScope: emptyBound,
      lastKnownFingerprint: zeroL2.currentFingerprint,
    });
    assert.equal(oneL2.changed, true);
    assert.notEqual(oneL2.currentFingerprint, zeroL2.currentFingerprint);
    assert.equal(oneL2.compiled.activeScopedL2Count, 1);
    assert.equal(oneL2.compiled.unmatchedL2HintShown, true);

    addScopedTask({
      cwd: emptyFixture.repoDir,
      homeDir: emptyFixture.homeDir,
      taskId: "T_FOCUS_A",
      title: "Focus task A",
      actor: HUMAN_ACTOR,
    });
    addScopedTask({
      cwd: emptyFixture.repoDir,
      homeDir: emptyFixture.homeDir,
      taskId: "T_FOCUS_B",
      title: "Focus task B",
      actor: HUMAN_ACTOR,
    });
    const focusA = compilePrimeWithDeltaFingerprint({
      boundScope: emptyBound,
      focusTaskId: "T_FOCUS_A",
    });
    const focusAStable = compilePrimeWithDeltaFingerprint({
      boundScope: emptyBound,
      focusTaskId: "T_FOCUS_A",
      lastKnownFingerprint: focusA.currentFingerprint,
    });
    assert.equal(focusAStable.changed, false);
    const focusB = compilePrimeWithDeltaFingerprint({
      boundScope: emptyBound,
      focusTaskId: "T_FOCUS_B",
      lastKnownFingerprint: focusA.currentFingerprint,
    });
    assert.equal(focusB.changed, true);
    assert.notEqual(focusB.currentFingerprint, focusA.currentFingerprint);

    const legacyFixture = makeFixture("m2-delta-legacy-");
    const legacyBound = resolveBoundScope({
      cwd: legacyFixture.repoDir,
      homeDir: legacyFixture.homeDir,
    });
    const legacy = compilePrimeWithDeltaFingerprint({ boundScope: legacyBound });
    const ro = openNodeSqliteAdapter(legacyBound.dbPath, { readOnly: true });
    let store: AgentCarryStore;
    try {
      store = new AgentCarryStore(ro);
      const project = store.getProject(legacyBound.projectId)!;
      const scope = store.getScope(legacyBound.projectId, legacyBound.scopeId)!;
      const tasks = store.listTasks(legacyBound.projectId, legacyBound.scopeId);
      const activeHandoff = store.getActiveHandoff(legacyBound.projectId, legacyBound.scopeId) ?? null;
      const activeL1Memories = store.listActiveL1Memories(legacyBound.projectId);
      const staticRoutes = discoverStaticRoutePointers(legacyBound.worktreePath);
      const legacyProbe = probeWorktreeRecoveryFingerprint(legacyBound.worktreePath, scope.gitRef);
      const legacyRecovery = evaluateRecoverySnapshot({
        scope,
        tasks,
        activeHandoff,
        checkpoint: null,
        latestScopeCapsule: null,
        liveProbe: legacyProbe,
      });
      const payload = {
        projectId: project.projectId,
        projectRevision: project.revision,
        scopeId: scope.scopeId,
        scopeRevision: scope.revision,
        tasks: sortTasksDeterministically(tasks).map((t) => ({
          id: t.taskId,
          status: t.status,
          rev: t.revision,
        })),
        activeHandoff: activeHandoff
          ? { id: activeHandoff.handoffId, rev: activeHandoff.revision }
          : null,
        activeL1Memories: sortL1MemoriesDeterministically(activeL1Memories).map((m) => ({
          id: m.entryId,
          rev: m.revision,
        })),
        staticRoutes,
        // M2 Step 1b: recovery freshness + live fingerprint + delivered content digest joined the
        // digest payload (probe is deterministic, so the golden stays stable on an untouched tree).
        recoveryFreshness: legacyRecovery.freshness,
        recoveryLiveFingerprint: legacyProbe.worktreeFingerprint,
        recoveryContentDigest: createHash("sha256")
          .update(
            JSON.stringify({
              freshness: legacyRecovery.freshness,
              unknownReason: legacyRecovery.unknownReason ?? null,
              staleReasons: legacyRecovery.staleReasons,
              previouslyStated: legacyRecovery.previouslyStated,
              currentlyProvable: legacyRecovery.currentlyProvable,
              unknown: legacyRecovery.unknown,
            }),
            "utf8",
          )
          .digest("hex"),
      };
      const expectedLegacy = createHash("sha256")
        .update(JSON.stringify(payload), "utf8")
        .digest("hex");
      assert.equal(legacy.currentFingerprint, expectedLegacy);
    } finally {
      ro.close();
    }
    assert.equal(legacy.compiled.activeScopedL2Count, 0);
  });

  it("9. keeps CLI, MCP carry_prime, and SessionStart contracts aligned with 7 MCP tools", async () => {
    const fixture = makeFixture("m2-entries-");
    addScopedTask({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      taskId: "T_ENTRY_FOCUS",
      title: "Entry equivalence focus task",
      priority: "P3",
      actor: HUMAN_ACTOR,
    });
    addScopedTask({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      taskId: "T_ENTRY_OTHER",
      title: "Entry equivalence other task",
      priority: "P1",
      actor: HUMAN_ACTOR,
    });
    saveScopedHandoff({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      taskId: "T_ENTRY_FOCUS",
      doneSummary: "Prepared entry equivalence fixture.",
      nextFirstAction: "Compare CLI, MCP, and SessionStart outputs.",
      actor: HUMAN_ACTOR,
    });
    for (let i = 0; i < 8; i += 1) {
      seedL2Rule(fixture, {
        title: `Entry rule ${i + 1}`,
        body: longText(`Entry equivalence invariant ${i + 1}`, 10),
      });
    }

    const cliPage = captureCli([
      "prime",
      "--cwd",
      fixture.repoDir,
      "--home",
      fixture.homeDir,
      "--path",
      "src/app.ts",
      "--rules-page",
      "1",
      "--json",
    ]);
    assert.equal(cliPage.code, 0, cliPage.stderr);
    const cliPageJson = JSON.parse(cliPage.stdout) as Record<string, unknown>;
    const corePage = primeScopedL2RulesPage({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      paths: ["src/app.ts"],
      page: 1,
    });
    assert.equal(cliPageJson.projectId, corePage.projectId);
    assert.equal(cliPageJson.totalPages, corePage.totalPages);
    assert.equal(cliPageJson.snapshotDigest, corePage.snapshotDigest);
    assert.deepEqual(cliPageJson.deliveredScopedL2, corePage.deliveredScopedL2);

    const cliFocus = captureCli([
      "prime",
      "--cwd",
      fixture.repoDir,
      "--home",
      fixture.homeDir,
      "--task",
      "T_ENTRY_FOCUS",
      "--json",
    ]);
    assert.equal(cliFocus.code, 0, cliFocus.stderr);
    const cliFocusJson = JSON.parse(cliFocus.stdout) as Record<string, unknown>;
    assert.equal(cliFocusJson.focusTaskId, "T_ENTRY_FOCUS");
    assert.equal(cliFocusJson.unmatchedL2HintShown, true);
    assert.ok(Number(cliFocusJson.activeScopedL2Count) >= 8);

    const cliNoHint = captureCli([
      "prime",
      "--cwd",
      fixture.repoDir,
      "--home",
      fixture.homeDir,
      "--no-l2-hint",
      "--json",
    ]);
    assert.equal(cliNoHint.code, 0, cliNoHint.stderr);
    const cliNoHintJson = JSON.parse(cliNoHint.stdout) as Record<string, unknown>;
    assert.equal(cliNoHintJson.unmatchedL2HintShown, false);
    assert.equal(String(cliNoHintJson.fullText).includes("Path-Scoped L2 Notice"), false);

    assert.equal(AGENTCARRY_MCP_TOOLS.length, 7);
    const handle = createAgentCarryMcpServer({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "m2-mcp-client", version: "1.0.0" });
    await Promise.all([handle.server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const listed = await client.listTools();
      assert.equal(listed.tools.length, 7);
      const primeTool = listed.tools.find((tool) => tool.name === "carry_prime")!;
      const props = Object.keys(
        (primeTool.inputSchema.properties ?? {}) as Record<string, unknown>,
      );
      for (const key of ["focus_task_id", "rules_page", "rules_cursor", "include_l2_hint"]) {
        assert.ok(props.includes(key), `carry_prime schema must include ${key}`);
      }

      const mcpPageRes = await client.callTool({
        name: "carry_prime",
        arguments: { paths: ["src/app.ts"], rules_page: 1 },
      });
      assert.notEqual(mcpPageRes.isError, true);
      const mcpPageJson = parseMcpJson(mcpPageRes);
      assert.equal(mcpPageJson.projectId, corePage.projectId);
      assert.equal(mcpPageJson.totalPages, corePage.totalPages);
      assert.equal(mcpPageJson.snapshotDigest, corePage.snapshotDigest);
      assert.deepEqual(mcpPageJson.deliveredScopedL2, corePage.deliveredScopedL2);
      assert.equal(typeof mcpPageJson.securityBoundary, "string");

      const mcpCursorMissing = await client.callTool({
        name: "carry_prime",
        arguments: { paths: ["src/app.ts"], rules_cursor: corePage.snapshotDigest },
      });
      assert.equal(mcpCursorMissing.isError, true);
      assert.equal(parseMcpJson(mcpCursorMissing).error?.code, "INVALID_MCP_ARGUMENT");

      for (const conflicting of [
        { paths: ["src/app.ts"], rules_page: 1, focus_task_id: "T_ENTRY_FOCUS" },
        { paths: ["src/app.ts"], rules_page: 1, last_fingerprint: "abc" },
        { paths: ["src/app.ts"], rules_page: 1, include_l2_hint: false },
      ]) {
        const res = await client.callTool({ name: "carry_prime", arguments: conflicting });
        assert.equal(res.isError, true);
        assert.equal(parseMcpJson(res).error?.code, "INVALID_MCP_ARGUMENT");
      }
      const mcpTwoPaths = await client.callTool({
        name: "carry_prime",
        arguments: { paths: ["src/app.ts", "docs/other.ts"], rules_page: 1 },
      });
      assert.equal(mcpTwoPaths.isError, true);
      assert.equal(parseMcpJson(mcpTwoPaths).error?.code, "RULES_PAGE_REQUIRES_SINGLE_PATH");

      const mcpFocusRes = await client.callTool({
        name: "carry_prime",
        arguments: { focus_task_id: "T_ENTRY_FOCUS", include_l2_hint: false },
      });
      assert.notEqual(mcpFocusRes.isError, true);
      const mcpFocusJson = parseMcpJson(mcpFocusRes);
      assert.equal(mcpFocusJson.focusTaskId, "T_ENTRY_FOCUS");
      assert.equal(mcpFocusJson.unmatchedL2HintShown, false);
      assert.equal(String(mcpFocusJson.fullText).includes("Path-Scoped L2 Notice"), false);
      assert.ok(
        (mcpFocusJson.includedItems as ReadonlyArray<{ readonly itemId: string }>).some(
          (item) => item.itemId === "T_ENTRY_FOCUS",
        ),
      );

      const secret = `ghp_${"Ab9Cd8Ef7Gh6Ij5Kl4Mn3Op2"}`;
      for (const args of [
        { focus_task_id: secret },
        { paths: ["src/app.ts"], rules_page: 2, rules_cursor: secret },
      ]) {
        const res = await client.callTool({ name: "carry_prime", arguments: args });
        assert.equal(res.isError, true);
        const parsed = parseMcpJson(res);
        assert.equal(parsed.error?.code, "SECRET_DETECTED");
        assert.equal(JSON.stringify(parsed).includes(secret), false);
      }
      const mcpForbidden = await client.callTool({
        name: "carry_prime",
        arguments: { project_id: "proj_other" },
      });
      assert.equal(mcpForbidden.isError, true);
      assert.equal(parseMcpJson(mcpForbidden).error?.code, "FORBIDDEN_MCP_ARGUMENT");
      assert.ok(FORBIDDEN_MCP_ARG_KEYS.has("project_id"));

      const expectedPrime = primeScope({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        changedPaths: true,
      });
      const hook = handleClaudeSessionStartHook(
        { cwd: fixture.repoDir, source: "startup" },
        { homeDir: fixture.homeDir },
      );
      assert.equal(hook.bound, true);
      assert.equal(hook.staticPrefixSha256, expectedPrime.staticPrefixSha256);
      assert.equal(
        hook.protocolOutput.hookSpecificOutput?.additionalContext,
        expectedPrime.fullText,
      );
    } finally {
      await client.close();
    }
  });

  it("10. keeps staticPrefixSha256 byte-identical across focus, path, hint, and pruning option combinations", () => {
    const fixture = makeFixture("m2-static-");
    const l1 = addScopedMemory({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      tier: "L1_HOT",
      category: "decision",
      title: "Static prefix L1 rule",
      body: "Keep static prefix bytes stable.",
      originWhy: "Static prefix verification (file:src/app.ts:1)",
      triggerCond: "When editing src/app.ts",
      proposeOnly: true,
      actor: HUMAN_ACTOR,
    });
    promoteScopedMemory({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      entryId: l1.record.entryId,
      expectedRevision: l1.record.revision,
      expectedContentHash: l1.record.contentHash,
      actor: HUMAN_ACTOR,
    });
    addScopedTask({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
      taskId: "T_STATIC_1",
      title: longText("Static prefix task", 20),
      actor: HUMAN_ACTOR,
    });
    seedL2Rule(fixture, {
      title: "Static prefix L2",
      body: longText("Static prefix rule body", 10),
    });
    const baseline = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
    const variants = [
      primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir, focusTaskId: "T_STATIC_1" }),
      primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir, paths: ["src/app.ts"] }),
      primeScope({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        includeL2DiscoveryHint: false,
      }),
      primeScope({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        tokenBudget: baseline.totalTokens + 1,
      }),
    ];
    for (const variant of variants) {
      assert.equal(variant.staticPrefixSha256, baseline.staticPrefixSha256);
      assert.equal(variant.staticPrefix, baseline.staticPrefix);
    }
    assert.ok(baseline.staticPrefix.includes("(trigger:"));
    assert.ok(baseline.staticPrefix.includes("| why:"));
  });

  it("11. stays read-only and zero-migration across legacy v3..v9 databases", () => {
    for (const schemaVersion of [3, 4, 5, 6, 7, 8, 9]) {
      const fixture = makeFixture(`m2-legacy-v${schemaVersion}-`);
      const { init, repoDir, homeDir } = fixture;
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(`${init.dbPath}${suffix}`, { force: true });
      }
      const db = openNodeSqliteAdapter(init.dbPath, { wal: false });
      try {
        const migrationRes = runMigrations(
          db,
          CORE_MIGRATIONS.filter((m) => m.version <= schemaVersion),
        );
        assert.deepEqual(
          migrationRes.appliedVersions,
          Array.from({ length: schemaVersion }, (_, i) => i + 1),
        );
        const store = new AgentCarryStore(db);
        store.registerProject({
          projectId: init.projectId,
          slug: init.slug,
          canonicalRootPath: init.cloneRootPath,
          tokenBudget: init.tokenBudget,
          actor: HUMAN_ACTOR,
        });
        store.registerScope({
          scopeId: init.scopeId,
          projectId: init.projectId,
          cloneInstanceId: init.cloneInstanceId,
          worktreeInstanceId: init.worktreeInstanceId,
          cloneRootPath: init.cloneRootPath,
          worktreePath: init.worktreePath,
          gitRef: init.gitRef,
          actor: HUMAN_ACTOR,
        });
        if (schemaVersion === 4 || schemaVersion === 5) {
          db.run(
            `INSERT INTO memory_entries (
              entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
              origin_why, evidence_anchors_json, trigger_cond, trust_level, source_origin,
              state, quarantine_reason, superseded_by_entry_id, token_count, revision,
              schema_version, content_hash, created_at, updated_at
            ) VALUES (?, 'local-default', ?, NULL, 'L2_WARM', 'convention', 'Legacy L2', 'Legacy body',
              'Legacy why', '[]', 'When editing', 'L4_HUMAN_VERIFIED', 'test:legacy',
              'active', NULL, NULL, 12, 1, ?, 'legacy_hash', ?, ?)`,
            [`mem_legacy_v${schemaVersion}`, init.projectId, schemaVersion, FIXED_TS, FIXED_TS],
          );
        }
      } finally {
        db.close();
      }
      const beforeBytes = readFileSync(init.dbPath);
      const bound = resolveBoundScope({ cwd: repoDir, homeDir });
      const prime = primeScope({ cwd: repoDir, homeDir });
      assert.equal(prime.projectId, init.projectId);
      const page = primeScopedL2RulesPage({
        cwd: repoDir,
        homeDir,
        paths: ["src/app.ts"],
        page: 1,
      });
      assert.equal(page.projectId, init.projectId);
      assert.equal(page.totalMatched, 0);
      assert.equal(page.totalPages, 0);
      const fingerprint = compilePrimeWithDeltaFingerprint({ boundScope: bound });
      assert.equal(fingerprint.compiled.projectId, init.projectId);
      const stats = getScopedStats({ cwd: repoDir, homeDir });
      assert.equal(stats.scope.projectId, init.projectId);
      assert.equal(readFileSync(init.dbPath).equals(beforeBytes), true);
      const ro = openNodeSqliteAdapter(init.dbPath, { readOnly: true });
      try {
        const versions = ro
          .all<{ version: number }>("SELECT version FROM schema_migrations ORDER BY version")
          .map((row) => Number(row.version));
        assert.deepEqual(
          versions,
          Array.from({ length: schemaVersion }, (_, i) => i + 1),
        );
        assert.equal(versions[versions.length - 1], schemaVersion);
      } finally {
        ro.close();
      }
    }
  });

  it("12. rejects mutually exclusive rules-page CLI flags with exit code 2", () => {
    const fixture = makeFixture("m2-mutex-");
    const baseArgs = ["prime", "--cwd", fixture.repoDir, "--home", fixture.homeDir];
    const cases: readonly (readonly string[])[] = [
      ["--rules-page", "1", "--changed"],
      ["--rules-page", "1", "--export-index", "--path", "src/app.ts"],
      ["--rules-page", "1", "--task", "T-ANY", "--path", "src/app.ts"],
      ["--rules-page", "1", "--no-l2-hint", "--path", "src/app.ts"],
      ["--rules-page", "1", "--path", "src/app.ts", "--path", "docs/other.ts"],
      ["--rules-page", "1"],
      ["--rules-cursor", "a".repeat(64)],
      ["--rules-page", "0", "--path", "src/app.ts"],
      ["--rules-cursor", "not-a-digest", "--rules-page", "1", "--path", "src/app.ts"],
    ];
    for (const extra of cases) {
      const result = captureCli([...baseArgs, ...extra]);
      assert.equal(result.code, 2, `expected exit 2 for ${extra.join(" ")}: ${result.stderr}`);
    }
  });

  it("13. closes PROC-01 M2 audit regressions (control/Bidi path, final-page footer, empty-page budget, protected-item eviction, suspended focus notice, parseArgs non-echo, MCP projectId)", async () => {
    // (a) GLM H-3: reject control/ANSI/OSC52/Bidi characters in --path across CLI & MCP
    const fixture = makeFixture("m2-audit-reg-");
    const osc52Path = "src/\u001b]52;c;WkVBRA==\u0007.ts";
    const csiPath = "src/\u001b[2J\u001b[H.ts";
    const bidiPath = "src/\u202Egnp.tset.ts";
    const lineSepPath = "src/a\u2028b.ts";
    for (const badPath of [osc52Path, csiPath, bidiPath, lineSepPath]) {
      for (const extra of [[], ["--json"]]) {
        const res = captureCli([
          "prime",
          "--cwd",
          fixture.repoDir,
          "--home",
          fixture.homeDir,
          "--path",
          badPath,
          "--rules-page",
          "1",
          ...extra,
        ]);
        assert.notEqual(res.code, 0);
        const combined = `${res.stdout}${res.stderr}`;
        assert.equal(combined.includes("\u001b"), false);
        assert.equal(combined.includes("\u202E"), false);
        assert.equal(combined.includes("\u2028"), false);
      }
    }

    // (b) GLM L-1: unknown CLI option names (with secret or Bidi) are never echoed
    const secretOpt = `--ghp_${"Ab9Cd8Ef7Gh6Ij5Kl4Mn3Op2"}`;
    const bidiOpt = "--\u202Eevil";
    for (const badOpt of [secretOpt, bidiOpt]) {
      const res = captureCli(["prime", badOpt, "--json"]);
      assert.equal(res.code, 2);
      assert.equal(res.stderr.includes(badOpt), false);
      assert.equal(res.stderr.includes("\u202E"), false);
    }

    // (c) OpenAI H-01: two short rules on a long targetPath fit on 1 final page at budget=256
    const synthProject = makeSyntheticProject({ tokenBudget: 1800 });
    const synthScope = makeSyntheticScope(synthProject, { gitRef: "main" });
    const longTargetPath = `src/${"dir/".repeat(50)}app.ts`;
    const shortRules = [
      makeSyntheticL2(synthProject, "mem_short_0", {
        title: "Test",
        body: "Use tests.",
        pathGlobs: ["src/**"],
        contentHash: "h0",
      }),
      makeSyntheticL2(synthProject, "mem_short_1", {
        title: "Test",
        body: "Use tests.",
        pathGlobs: ["src/**"],
        contentHash: "h1",
      }),
    ];
    const singleFinalPage = compileScopedL2RulesPage({
      project: synthProject,
      scope: synthScope,
      scopedL2Memories: shortRules,
      targetPaths: [longTargetPath],
      page: 1,
      tokenBudget: 256,
    });
    assert.equal(singleFinalPage.totalPages, 1);
    assert.equal(singleFinalPage.deliveredScopedL2.length, 2);
    assert.equal(singleFinalPage.hasNextPage, false);
    assert.ok(singleFinalPage.pageTokens <= 256);

    // (d) OpenAI H-02: empty match page exceeding tokenBudget throws RULES_PAGE_BUDGET_EXCEEDED
    const longRefScope = makeSyntheticScope(synthProject, {
      gitRef: `${"branch/".repeat(80)}main`,
    });
    assert.throws(
      () =>
        compileScopedL2RulesPage({
          project: synthProject,
          scope: longRefScope,
          scopedL2Memories: [],
          targetPaths: [longTargetPath],
          page: 1,
          tokenBudget: 256,
        }),
      (error: unknown) =>
        error instanceof ScopedL2RulesPageError &&
        error.code === "RULES_PAGE_BUDGET_EXCEEDED",
    );

    // (e) OpenAI H-03: adding a low-priority T2 must never evict a protected Top-1 or focus T1
    const t1 = makeSyntheticTask(synthProject, synthScope, "T1", {
      priority: "P1",
      title: "Work",
    });
    const t2 = makeSyntheticTask(synthProject, synthScope, "T2", {
      priority: "P2",
      title: "Large".repeat(30),
    });
    const soloT1 = compilePrimeContext({
      project: synthProject,
      scope: synthScope,
      tasks: [t1],
      staticRoutes: [],
      tokenBudget: 1800,
    });
    for (const focusTaskId of [undefined, "T1"]) {
      const crowded = compilePrimeContext({
        project: synthProject,
        scope: synthScope,
        tasks: [t1, t2],
        staticRoutes: [],
        tokenBudget: soloT1.totalTokens,
        ...(focusTaskId !== undefined ? { focusTaskId } : {}),
      });
      assert.ok(crowded.totalTokens <= soloT1.totalTokens);
      assert.ok(
        crowded.includedItems.some((item) => item.itemId === "T1"),
        `T1 must survive at exact solo budget (focus=${String(focusTaskId)})`,
      );
      assert.deepEqual(crowded.prunedReadyTaskIds, ["T2"]);
    }

    // (f) GLM M-3: pruned suspended focus task is disclosed in prime text when budget allows
    const bigSuspFocus = makeSyntheticTask(synthProject, synthScope, "T_SUSP_FOCUS", {
      status: "suspended",
      priority: "P3",
      title: longText("Huge suspended focus task", 40),
    });
    const smallReady = makeSyntheticTask(synthProject, synthScope, "T_SMALL_READY", {
      status: "ready",
      priority: "P1",
      title: "Small ready task",
    });
    const baseEmpty = compilePrimeContext({
      project: synthProject,
      scope: synthScope,
      tasks: [],
      staticRoutes: [],
      tokenBudget: 1800,
    });
    const suspFocusCompiled = compilePrimeContext({
      project: synthProject,
      scope: synthScope,
      tasks: [bigSuspFocus, smallReady],
      staticRoutes: [],
      tokenBudget: baseEmpty.totalTokens + 90,
      focusTaskId: "T_SUSP_FOCUS",
    });
    assert.ok(suspFocusCompiled.totalTokens <= baseEmpty.totalTokens + 90);
    assert.equal(
      suspFocusCompiled.includedItems.some((item) => item.itemId === "T_SUSP_FOCUS"),
      false,
    );
    assert.match(
      suspFocusCompiled.fullText,
      /Focus task "T_SUSP_FOCUS" was pruned for token budget/,
    );
    assert.match(
      suspFocusCompiled.focusTaskWarning ?? "",
      /Focus task "T_SUSP_FOCUS" was pruned for token budget/,
    );

    // OpenAI R3-03: focus_pruned in compact notice must never evict scoped_l2_ids at tight budget.
    const l2Compete = makeSyntheticL2(synthProject, "mem_focus_l2_a", {
      title: "Check",
      body: "Use stable inputs. ".repeat(60),
      pathGlobs: ["src/**"],
    });
    let sawCompactL2Only = false;
    let sawCompactWithBoth = false;
    for (let b = baseEmpty.totalTokens; b <= baseEmpty.totalTokens + 80; b += 1) {
      let res: PrimeCompileResult;
      try {
        res = compilePrimeContext({
          project: synthProject,
          scope: synthScope,
          tasks: [bigSuspFocus],
          scopedL2Memories: [l2Compete],
          targetPaths: ["src/app.ts"],
          staticRoutes: [],
          tokenBudget: b,
          focusTaskId: "T_SUSP_FOCUS",
        });
      } catch {
        continue;
      }
      assert.ok(res.totalTokens <= b);
      const hasL2 = res.dynamicSuffix.includes("scoped_l2_ids=mem_focus_l2_a");
      const hasFocus = res.dynamicSuffix.includes("focus_pruned=T_SUSP_FOCUS");
      if (hasL2 && !hasFocus) sawCompactL2Only = true;
      if (hasL2 && hasFocus) sawCompactWithBoth = true;
    }
    assert.equal(sawCompactL2Only, true, "tight budget must keep scoped_l2_ids without losing it to focus_pruned");
    assert.equal(sawCompactWithBoth, true, "wider budget must display both scoped_l2_ids and focus_pruned");

    // (g) GLM H-3 + L-7 on MCP: Bidi/ANSI path blocked & changed:false includes projectId
    const handle = createAgentCarryMcpServer({
      cwd: fixture.repoDir,
      homeDir: fixture.homeDir,
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "m2-audit-mcp-client", version: "1.0.0" });
    await Promise.all([handle.server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const mcpBadPath = await client.callTool({
        name: "carry_prime",
        arguments: { paths: [bidiPath], rules_page: 1 },
      });
      assert.equal(mcpBadPath.isError, true);
      assert.equal(JSON.stringify(mcpBadPath).includes("\u202E"), false);

      const firstMcp = parseMcpJson(
        await client.callTool({ name: "carry_prime", arguments: {} }),
      );
      assert.equal(firstMcp.changed, true);
      const secondMcp = parseMcpJson(
        await client.callTool({
          name: "carry_prime",
          arguments: { last_fingerprint: String(firstMcp.currentFingerprint) },
        }),
      );
      assert.equal(secondMcp.changed, false);
      assert.equal(secondMcp.projectId, firstMcp.projectId);
    } finally {
      await client.close();
    }
  });
});
