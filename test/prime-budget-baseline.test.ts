import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  DYNAMIC_BOUNDARY_MARKER,
  PrimeBudgetExceededError,
  ScopedL2RulesPageError,
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  compilePrimeContext,
  initProject,
  primeScope,
  primeScopedL2RulesPage,
  promoteScopedMemory,
  retireScopedMemory,
  saveScopedHandoff,
  type ActorContext,
  type HandoffRecord,
  type MemoryEntryRecord,
  type PrimeCompileResult,
  type ProjectRecord,
  type ScopeRecord,
  type TaskRecord,
} from "../dist/core/index.js";
import { createAgentCarryMcpServer } from "../dist/mcp/index.js";

const HUMAN_ACTOR: ActorContext = {
  actorType: "human",
  actorId: "human:prime-budget",
  sourceOrigin: "test:prime-budget-01",
};

const FIXED_TS = "2027-01-02T00:00:00.000Z";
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

function captureCli(args: readonly string[]): {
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
  const code = runCli(args, io);
  return { code, stdout, stderr };
}

function createSynthProject(tokenBudget = 2400): {
  readonly project: ProjectRecord;
  readonly scope: ScopeRecord;
  readonly l1Memories: readonly MemoryEntryRecord[];
} {
  const project: ProjectRecord = {
    projectId: "ac_proj_prime_budget_01",
    workspaceId: "local-default",
    slug: "prime-budget-synth",
    canonicalRootPath: "/virtual/prime-budget-synth",
    state: "ACTIVE",
    tokenBudget,
    revision: 1,
    schemaVersion: 10,
    contentHash: "h_proj_pb01",
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
  };
  const scope: ScopeRecord = {
    scopeId: "scope_pb01_main",
    projectId: project.projectId,
    workspaceId: project.workspaceId,
    cloneInstanceId: "clone_pb01",
    worktreeInstanceId: "wt_pb01",
    cloneRootPath: "/virtual/prime-budget-synth",
    worktreePath: "/virtual/prime-budget-synth",
    gitRef: "refs/heads/main",
    revision: 1,
    schemaVersion: 10,
    contentHash: "h_scope_pb01",
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
  };
  const l1Memories: readonly MemoryEntryRecord[] = [
    {
      entryId: "mem_l1_pb_01",
      projectId: project.projectId,
      workspaceId: project.workspaceId,
      scopeId: null,
      tier: "L1_HOT",
      category: "decision",
      state: "active",
      trustLevel: "L4_HUMAN_VERIFIED",
      title: "Keep L1 governance invariant verbatim",
      body: "Never bypass version-bound verification or silent-drop approved L1 policy.",
      originWhy: "PRIME-BUDGET-01 standing baseline (adr:DEC-07)",
      evidenceAnchors: [{ kind: "adr", raw: "adr:DEC-07", ref: "DEC-07" }],
      triggerCond: "Any compilation under tight or wide budgets",
      pathGlobs: [],
      sourceOrigin: "test:prime-budget-01",
      quarantineReason: null,
      tokenCount: 40,
      supersededByEntryId: null,
      revision: 1,
      schemaVersion: 10,
      contentHash: "h_l1_01",
      createdAt: FIXED_TS,
      updatedAt: FIXED_TS,
    },
  ];
  return { project, scope, l1Memories };
}

function makeTask(
  id: string,
  status: "in_progress" | "ready" | "suspended",
  priority: "P0" | "P1" | "P2",
  title: string,
): TaskRecord {
  return {
    taskId: id,
    projectId: "ac_proj_prime_budget_01",
    workspaceId: "local-default",
    scopeId: "scope_pb01_main",
    title,
    status,
    priority,
    claimedByActorId: status === "in_progress" ? "agent:pb" : null,
    claimedAt: status === "in_progress" ? FIXED_TS : null,
    acceptanceCommand: null,
    maxVerifyAttempts: null,
    baselineGitHeadSha: null,
    allowedProtectedPaths: [],
    verificationEvidenceJson: null,
    resumeTrigger: status === "suspended" ? "Resume after gate" : null,
    discoveredFromTaskId: null,
    adrRef: "docs/reliability-delivery-plan.md",
    revision: 1,
    schemaVersion: 10,
    contentHash: `h_task_${id}`,
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
  };
}

function makeHandoff(id: string, doneSummary: string, nextFirstAction: string): HandoffRecord {
  return {
    handoffId: id,
    projectId: "ac_proj_prime_budget_01",
    workspaceId: "local-default",
    scopeId: "scope_pb01_main",
    taskId: null,
    fromActorId: "agent:pb",
    doneSummary,
    nextFirstAction,
    openQuestions: "Check whether focus task survives budget pressure",
    blockers: "",
    tokenCount: 120,
    state: "active",
    revision: 1,
    schemaVersion: 10,
    contentHash: `h_hoff_${id}`,
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
  };
}

function makeScopedL2(id: string, glob: string, title: string, body: string): MemoryEntryRecord {
  return {
    entryId: id,
    projectId: "ac_proj_prime_budget_01",
    workspaceId: "local-default",
    scopeId: null,
    tier: "L2_WARM",
    category: "convention",
    state: "active",
    trustLevel: "L4_HUMAN_VERIFIED",
    title,
    body,
    originWhy: `Anchored for ${id} (file:src/core/prime/compiler.ts:1)`,
    evidenceAnchors: [{ kind: "file", raw: "file:src/core/prime/compiler.ts:1", ref: "src/core/prime/compiler.ts:1" }],
    triggerCond: `When editing ${glob}`,
    pathGlobs: [glob],
    sourceOrigin: "test:prime-budget-01",
    quarantineReason: null,
    tokenCount: 70,
    supersededByEntryId: null,
    revision: 1,
    schemaVersion: 10,
    contentHash: `h_l2_${id}`,
    createdAt: FIXED_TS,
    updatedAt: FIXED_TS,
  };
}

function extractDynamicSection(fullText: string): string {
  const idx = fullText.indexOf(DYNAMIC_BOUNDARY_MARKER);
  assert.ok(idx >= 0, "Dynamic boundary marker must be present");
  return fullText.slice(idx + DYNAMIC_BOUNDARY_MARKER.length);
}

/**
 * Verifies task line rendering directly in its task section rather than matching incidental ID
 * mentions inside handoff prose.
 */
function hasRenderedTaskLine(fullText: string, taskId: string): boolean {
  const dynamic = extractDynamicSection(fullText);
  const escaped = taskId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^- \\[P[0-3]\\] \`${escaped}\` `, "m").test(dynamic);
}

function hasRenderedScopedL2Line(fullText: string, entryId: string): boolean {
  const dynamic = extractDynamicSection(fullText);
  const escaped = entryId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`^- \\[[^\\]]+\\] \`${escaped}\` `, "m").test(dynamic);
}

function assertCompileCoherence(result: PrimeCompileResult, expectedStaticSha: string): void {
  assert.equal(result.staticPrefixSha256, expectedStaticSha, "staticPrefixSha256 must never drift");
  assert.ok(
    result.totalTokens <= result.tokenBudget,
    `totalTokens (${result.totalTokens}) exceeded tokenBudget (${result.tokenBudget})`,
  );

  const includedKeys = new Set(result.includedItems.map((i) => `${i.section}:${i.itemId}`));
  const prunedKeys = new Set(result.prunedItems.map((i) => `${i.section}:${i.itemId}`));
  for (const k of includedKeys) {
    assert.equal(prunedKeys.has(k), false, `Item ${k} appeared in both includedItems and prunedItems`);
  }

  for (const item of result.includedItems) {
    if (
      item.section === "in_progress_task" ||
      item.section === "ready_task" ||
      item.section === "suspended_task"
    ) {
      assert.equal(
        hasRenderedTaskLine(result.fullText, item.itemId),
        true,
        `Included task ${item.itemId} missing from rendered task section`,
      );
    } else if (item.section === "scoped_l2_rule") {
      assert.equal(
        hasRenderedScopedL2Line(result.fullText, item.itemId),
        true,
        `Included L2 rule ${item.itemId} missing from rendered L2 section`,
      );
    } else if (item.section === "active_handoff") {
      assert.ok(result.fullText.includes("### Active Handoff"), "Included handoff section missing");
    }
  }

  for (const item of result.prunedItems) {
    if (
      item.section === "in_progress_task" ||
      item.section === "ready_task" ||
      item.section === "suspended_task"
    ) {
      assert.equal(
        hasRenderedTaskLine(result.fullText, item.itemId),
        false,
        `Pruned task ${item.itemId} must not appear in rendered task section`,
      );
    } else if (item.section === "scoped_l2_rule") {
      assert.equal(
        hasRenderedScopedL2Line(result.fullText, item.itemId),
        false,
        `Pruned L2 rule ${item.itemId} must not appear in rendered L2 section`,
      );
    } else if (item.section === "active_handoff") {
      assert.equal(result.activeHandoffDropped, true);
      assert.equal(result.fullText.includes("### Active Handoff"), false);
    }
  }

  const prunedL2FromList = result.prunedItems
    .filter((i) => i.section === "scoped_l2_rule")
    .map((i) => i.itemId);
  assert.deepEqual(result.prunedScopedL2Ids, prunedL2FromList);

  const prunedReadyFromList = result.prunedItems
    .filter((i) => i.section === "ready_task")
    .map((i) => i.itemId);
  assert.deepEqual(result.prunedReadyTaskIds, prunedReadyFromList);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

describe("PRIME-BUDGET-01: deterministic budget, focus, pruning coherence, pagination, and CLI/MCP parity (R04/R05)", () => {
  it("keeps staticPrefixSha256 byte-stable, coherent, and symmetric across up/down budget sweeps and focus/handoff/L2 matrix", () => {
    const { project, scope, l1Memories } = createSynthProject(2400);
    const staticRoutes = ["AGENTS.md", "README.md", "TASKS.md"];

    // Crowded workload: 9 in-progress tasks + 1 P0 ready target + 1 suspended task + 3 matched L2 rules.
    const crowdedInProgress = Array.from({ length: 9 }, (_, i) =>
      makeTask(
        `WIP-${i + 1}`,
        "in_progress",
        "P1",
        `In-progress engineering stream #${i + 1} covering deterministic verification bounds`,
      ),
    );
    const targetReady = makeTask(
      "TARGET-READY-01",
      "ready",
      "P0",
      "Target P0 ready task with explicit policy pointer",
    );
    const otherReady = makeTask("OTHER-READY-02", "ready", "P2", "Secondary lower-priority ready task");
    const suspendedTask = makeTask("SUSP-01", "suspended", "P2", "Deferred watchlist task");

    const shortHandoff = makeHandoff(
      "hoff_short",
      "Short checkpoint mentioning TARGET-READY-01 in prose only.",
      "Inspect TARGET-READY-01 next.",
    );
    const longHandoff = makeHandoff(
      "hoff_long",
      `Long checkpoint mentioning TARGET-READY-01 in prose only: ${"verified deterministic snapshot bounds across worktrees; ".repeat(14)}`,
      `Continue careful audit without skipping policy checks: ${"verify static prefix stability and focus warnings; ".repeat(6)}`,
    );

    const scopedL2Rules = [
      makeScopedL2(
        "mem_l2_01",
        "src/core/prime/**",
        "Prime budget coherence rule 1",
        "Never drop approved L1 invariants silently; always report pruned candidates honestly.",
      ),
      makeScopedL2(
        "mem_l2_02",
        "src/core/prime/**",
        "Prime budget coherence rule 2",
        "Keep staticPrefixSha256 byte-identical across all dynamic tails and focus flags.",
      ),
      makeScopedL2(
        "mem_l2_03",
        "src/core/prime/**",
        "Prime budget coherence rule 3",
        "Use rules-page pagination with versioned cursor when scoped L2 rules exceed sub-budget.",
      ),
    ];

    const baselineWide = compilePrimeContext({
      project,
      scope,
      staticRoutes,
      l1Memories,
      tasks: [targetReady, otherReady, suspendedTask],
      activeHandoff: shortHandoff,
      scopedL2Memories: scopedL2Rules,
      targetPaths: ["src/core/prime/compiler.ts"],
      tokenBudget: 2400,
    });
    const canonicalStaticSha = baselineWide.staticPrefixSha256;
    assertCompileCoherence(baselineWide, canonicalStaticSha);

    // 1) Below minimal static + header floor MUST fail explicitly with PrimeBudgetExceededError.
    assert.throws(
      () =>
        compilePrimeContext({
          project,
          scope,
          staticRoutes,
          l1Memories,
          tasks: [targetReady],
          activeHandoff: shortHandoff,
          tokenBudget: 120,
        }),
      (err: unknown) => err instanceof PrimeBudgetExceededError,
    );

    // 2) Cross matrix: hasInProgress x handoffLength x focusMode x matchedL2 x tight/mid/wide budgets.
    const matrixBudgets = [650, 950, 1300, 2400];
    for (const hasInProgress of [false, true]) {
      const tasks = hasInProgress
        ? [...crowdedInProgress, targetReady, otherReady, suspendedTask]
        : [targetReady, otherReady, suspendedTask];
      for (const handoff of [shortHandoff, longHandoff]) {
        for (const focusTaskId of [undefined, "TARGET-READY-01", "NONEXISTENT-TASK"]) {
          for (const useMatchedL2 of [false, true]) {
            for (const budget of matrixBudgets) {
              const res = compilePrimeContext({
                project,
                scope,
                staticRoutes,
                l1Memories,
                tasks,
                activeHandoff: handoff,
                scopedL2Memories: scopedL2Rules,
                targetPaths: useMatchedL2 ? ["src/core/prime/compiler.ts"] : [],
                ...(focusTaskId !== undefined ? { focusTaskId } : {}),
                tokenBudget: budget,
              });
              assertCompileCoherence(res, canonicalStaticSha);

              // Verify approved L1 memory body never degrades under any budget.
              assert.ok(
                res.fullText.includes(
                  "Never bypass version-bound verification or silent-drop approved L1 policy.",
                ),
              );

              // Focus warning contract:
              // - Unknown focus task always yields actionable focusTaskWarning.
              // - Known focus task pruned by budget ALWAYS yields actionable focusTaskWarning (ac task show <id>).
              // - Known focus task included in dynamic section yields no focusTaskWarning.
              if (focusTaskId === "NONEXISTENT-TASK") {
                assert.ok(res.focusTaskWarning, "Missing focus task must produce warning");
                assert.match(res.focusTaskWarning!, /not found/i);
              } else if (focusTaskId === "TARGET-READY-01") {
                const included = hasRenderedTaskLine(res.fullText, "TARGET-READY-01");
                const pruned = res.prunedReadyTaskIds.includes("TARGET-READY-01");
                assert.notEqual(included, pruned, "Focus task must be either rendered or pruned, never both/neither");
                if (pruned) {
                  assert.ok(res.focusTaskWarning, "Pruned focus task must expose actionable focusTaskWarning");
                  assert.match(res.focusTaskWarning!, /ac task show TARGET-READY-01/);
                } else {
                  assert.equal(res.focusTaskWarning, undefined);
                }
              }

              // Implicit focus when no in-progress tasks exist: top P0 ready task is promoted before lower-priority tasks.
              if (!hasInProgress && focusTaskId === undefined && budget >= 950) {
                assert.equal(hasRenderedTaskLine(res.fullText, "TARGET-READY-01"), true);
              }
            }
          }
        }
      }
    }

    // 3) Up-and-down sweep on identical crowded input:
    //    - Strictly deterministic: same budget on way up and way down yields byte-identical output & pruning lists.
    //    - Explicitly observes whether greedy packing exhibits non-monotonic inclusion for a non-focused ready task
    //      without hard-coding token thresholds as product assertions.
    const sweepBudgets = [650, 800, 950, 1100, 1250, 1450, 1800, 1450, 1250, 1100, 950, 800, 650];
    const seenByBudget = new Map<number, PrimeCompileResult>();
    const targetPresenceUp: boolean[] = [];

    for (let idx = 0; idx < sweepBudgets.length; idx += 1) {
      const budget = sweepBudgets[idx]!;
      const res = compilePrimeContext({
        project,
        scope,
        staticRoutes,
        l1Memories,
        tasks: [...crowdedInProgress, targetReady, otherReady, suspendedTask],
        activeHandoff: longHandoff,
        scopedL2Memories: scopedL2Rules,
        targetPaths: ["src/core/prime/compiler.ts"],
        tokenBudget: budget,
      });
      assertCompileCoherence(res, canonicalStaticSha);

      const prior = seenByBudget.get(budget);
      if (prior) {
        assert.equal(res.fullText, prior.fullText, `Up/down sweep differed at budget=${budget}`);
        assert.deepEqual(res.includedItems, prior.includedItems);
        assert.deepEqual(res.prunedItems, prior.prunedItems);
      } else {
        seenByBudget.set(budget, res);
        targetPresenceUp.push(hasRenderedTaskLine(res.fullText, "TARGET-READY-01"));
      }
    }

    // At the widest budget (1800), target ready task is rendered; under tightest budget (650), pruning is non-empty
    // and every pruned candidate is explicitly accounted for.
    assert.equal(targetPresenceUp[targetPresenceUp.length - 1], true);
    assert.ok(seenByBudget.get(650)!.prunedItems.length > 0);

    // 4) Non-monotonic greedy packing boundary sample (very long handoff ~420 tokens):
    //    When a large earlier candidate (handoff) is dropped at tighter budget, smaller ready tasks may fit;
    //    when budget rises enough to include the handoff, the ready task is pruned again until budget widens further.
    //    Verify 100% up/down determinism, zero silent omissions, and explicit activeHandoffDropped disclosure.
    const xlHandoff = makeHandoff(
      "hoff_xl",
      `Long checkpoint: ${"verified snapshot bounds across worktrees and recorded full provenance details; ".repeat(22)}`,
      "Continue careful audit across remaining scopes.",
    );
    const nonMonoSweep = [700, 820, 950, 1150, 950, 820, 700];
    const nonMonoByBudget = new Map<number, PrimeCompileResult>();
    for (const budget of nonMonoSweep) {
      const res = compilePrimeContext({
        project,
        scope,
        staticRoutes,
        l1Memories,
        tasks: [...crowdedInProgress, targetReady],
        activeHandoff: xlHandoff,
        tokenBudget: budget,
      });
      assertCompileCoherence(res, canonicalStaticSha);
      const prev = nonMonoByBudget.get(budget);
      if (prev) {
        assert.equal(res.fullText, prev.fullText);
        assert.deepEqual(res.prunedItems, prev.prunedItems);
        assert.equal(res.activeHandoffDropped, prev.activeHandoffDropped);
      } else {
        nonMonoByBudget.set(budget, res);
      }
    }
    assert.equal(nonMonoByBudget.get(700)!.activeHandoffDropped, true);
    assert.equal(nonMonoByBudget.get(1150)!.activeHandoffDropped, false);
  });

  it("enforces R04 versioned L2 pagination recovery, cross-version cursor rejection, scope isolation, and CLI/MCP output parity", async () => {
    const root = createTempDir("ac-prime-budget-cli-mcp-");
    const repoMain = join(root, "repo-main");
    const repoBranch = join(root, "repo-feature");
    const homeDir = join(root, "ac-home");
    mkdirSync(join(repoMain, "src", "auth"), { recursive: true });

    runGit(repoMain, ["init", "-q", "-b", "main"]);
    runGit(repoMain, ["config", "core.autocrlf", "false"]);
    runGit(repoMain, ["config", "user.name", "Prime Budget Test"]);
    runGit(repoMain, ["config", "user.email", "pb@example.invalid"]);
    writeFileSync(join(repoMain, "README.md"), "# Prime Budget Test\n", "utf8");
    writeFileSync(join(repoMain, "src", "auth", "guard.ts"), "export const guard = true;\n", "utf8");
    runGit(repoMain, ["add", "."]);
    runGit(repoMain, ["commit", "-q", "-m", "init"]);

    initProject({ cwd: repoMain, homeDir });
    runGit(repoMain, ["add", ".agentcarry/project.toml"]);
    runGit(repoMain, ["commit", "-q", "-m", "bind project manifest"]);
    runGit(repoMain, ["worktree", "add", "-q", "-b", "feature/isolated", repoBranch]);
    initProject({ cwd: repoBranch, homeDir });

    // Seed main scope with tasks + long handoff + 4 active scoped L2 rules matching src/auth/**.
    for (let i = 1; i <= 5; i += 1) {
      addScopedTask({
        cwd: repoMain,
        homeDir,
        taskId: `WIP-M${i}`,
        title: `Main active task ${i} with deterministic scope isolation checks`,
        priority: "P1",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: repoMain, homeDir, taskId: `WIP-M${i}` });
    }
    addScopedTask({
      cwd: repoMain,
      homeDir,
      taskId: "READY-FOCUS",
      title: "Focused ready task on main scope",
      priority: "P0",
      actor: HUMAN_ACTOR,
    });
    saveScopedHandoff({
      cwd: repoMain,
      homeDir,
      doneSummary: `Main-only completed context: ${"validated strict boundary isolation; ".repeat(6)}`,
      nextFirstAction: "Inspect READY-FOCUS and auth rules on main only.",
    });

    // Seed isolated feature branch with its own distinct task and handoff.
    addScopedTask({
      cwd: repoBranch,
      homeDir,
      taskId: "FEAT-ONLY-1",
      title: "Feature branch exclusive task",
      priority: "P0",
      actor: HUMAN_ACTOR,
    });
    saveScopedHandoff({
      cwd: repoBranch,
      homeDir,
      doneSummary: "Feature-only work completed cleanly.",
      nextFirstAction: "Continue FEAT-ONLY-1 without main bleed.",
    });

    // Add & promote 4 path-scoped L2 rules with enough body length to trigger L2 sub-budget pruning under tight budget.
    const l2Ids: string[] = [];
    for (let i = 1; i <= 4; i += 1) {
      const added = addScopedMemory({
        cwd: repoMain,
        homeDir,
        tier: "L2_WARM",
        category: "convention",
        title: `Auth scoped invariant #${i}`,
        body: `Rule ${i}: enforce fail-closed authentication checks, redact credentials before diagnostics, and verify token signatures on every handler invocation (${"strict-boundary ".repeat(8)}).`,
        originWhy: `Audit requirement #${i} (file:src/auth/guard.ts:1)`,
        triggerCond: "Before modifying src/auth/**",
        pathGlobs: ["src/auth/**"],
        actor: HUMAN_ACTOR,
      });
      promoteScopedMemory({
        cwd: repoMain,
        homeDir,
        entryId: added.record.entryId,
        actor: HUMAN_ACTOR,
      });
      l2Ids.push(added.record.entryId);
    }

    // 1) Scope isolation check across tight & wide budgets (R05/R06):
    //    feature worktree must never leak main tasks or main handoff, while sharing approved project L2 rules.
    const mainPrimeWide = primeScope({
      cwd: repoMain,
      homeDir,
      paths: ["src/auth/guard.ts"],
      tokenBudget: 2400,
    });
    const featPrimeTight = primeScope({
      cwd: repoBranch,
      homeDir,
      paths: ["src/auth/guard.ts"],
      tokenBudget: 1000,
    });
    const featPrimeWide = primeScope({
      cwd: repoBranch,
      homeDir,
      paths: ["src/auth/guard.ts"],
      tokenBudget: 2400,
    });
    assert.equal(featPrimeTight.staticPrefixSha256, mainPrimeWide.staticPrefixSha256);
    assert.equal(featPrimeWide.staticPrefixSha256, mainPrimeWide.staticPrefixSha256);
    assert.equal(featPrimeWide.fullText.includes("WIP-M1"), false);
    assert.equal(featPrimeWide.fullText.includes("READY-FOCUS"), false);
    assert.equal(featPrimeWide.fullText.includes("Main-only completed context"), false);
    assert.equal(hasRenderedTaskLine(featPrimeWide.fullText, "FEAT-ONLY-1"), true);
    assert.equal(featPrimeWide.deliveredScopedL2.length, 4);

    // 2) Tight budget on main triggers explicit L2 pruning and focus warning when focus task cannot fit.
    const tightCli = captureCli([
      "prime",
      "--cwd",
      repoMain,
      "--home",
      homeDir,
      "--path",
      "src/auth/guard.ts",
      "--task",
      "READY-FOCUS",
      "--budget",
      "850",
      "--json",
    ]);
    assert.equal(tightCli.code, 0, tightCli.stderr);
    const tightCliJson = JSON.parse(tightCli.stdout) as PrimeCompileResult;
    assertCompileCoherence(tightCliJson, mainPrimeWide.staticPrefixSha256);
    assert.ok(tightCliJson.prunedScopedL2Ids.length > 0, "Expected L2 sub-budget pruning under 850 budget");

    // 3) CLI vs MCP carry_prime exact parity on the identical tight budget, path, and focus task.
    const handle = createAgentCarryMcpServer({ cwd: repoMain, homeDir });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await handle.server.connect(serverTransport);
    const mcpClient = new Client({ name: "prime-budget-test", version: "1.0.0" });
    await mcpClient.connect(clientTransport);

    try {
      const mcpTightRes = await mcpClient.callTool({
        name: "carry_prime",
        arguments: {
          paths: ["src/auth/guard.ts"],
          focus_task_id: "READY-FOCUS",
          token_budget: 850,
        },
      });
      assert.equal(mcpTightRes.isError ?? false, false);
      const mcpTightJson = JSON.parse(
        (mcpTightRes.content as Array<{ readonly text: string }>)[0]!.text,
      ) as PrimeCompileResult & { readonly securityBoundary: string };

      assert.equal(mcpTightJson.staticPrefixSha256, tightCliJson.staticPrefixSha256);
      assert.equal(mcpTightJson.totalTokens, tightCliJson.totalTokens);
      assert.deepEqual(mcpTightJson.includedItems, tightCliJson.includedItems);
      assert.deepEqual(mcpTightJson.prunedItems, tightCliJson.prunedItems);
      assert.deepEqual(mcpTightJson.prunedScopedL2Ids, tightCliJson.prunedScopedL2Ids);
      assert.deepEqual(mcpTightJson.prunedReadyTaskIds, tightCliJson.prunedReadyTaskIds);
      assert.equal(mcpTightJson.focusTaskWarning, tightCliJson.focusTaskWarning);
      assert.equal(mcpTightJson.fullText, tightCliJson.fullText);

      // 4) R04 Same-version L2 pagination recovers ALL 4 matched rules across CLI and MCP.
      //    Use a tight page budget (360) so the dedicated rules-only page splits across >=2 pages.
      const pageBudget = 360;
      const page1Cli = captureCli([
        "prime",
        "--cwd",
        repoMain,
        "--home",
        homeDir,
        "--path",
        "src/auth/guard.ts",
        "--rules-page",
        "1",
        "--budget",
        String(pageBudget),
        "--json",
      ]);
      assert.equal(page1Cli.code, 0, page1Cli.stderr);
      const page1 = JSON.parse(page1Cli.stdout) as {
        readonly page: number;
        readonly totalPages: number;
        readonly snapshotDigest: string;
        readonly nextCursor: string | null;
        readonly deliveredScopedL2: readonly { readonly entryId: string }[];
      };
      assert.ok(
        page1.totalPages >= 2,
        `Expected >=2 L2 pages at budget ${pageBudget}, got ${page1.totalPages}`,
      );
      assert.equal(page1.nextCursor, page1.snapshotDigest);

      const deliveredAcrossPages = new Set<string>(page1.deliveredScopedL2.map((r) => r.entryId));
      for (let p = 2; p <= page1.totalPages; p += 1) {
        const mcpPageRes = await mcpClient.callTool({
          name: "carry_prime",
          arguments: {
            paths: ["src/auth/guard.ts"],
            rules_page: p,
            rules_cursor: page1.snapshotDigest,
            token_budget: pageBudget,
          },
        });
        assert.equal(
          mcpPageRes.isError ?? false,
          false,
          (mcpPageRes.content as Array<{ readonly text: string }>)[0]?.text,
        );
        const pagePayload = JSON.parse(
          (mcpPageRes.content as Array<{ readonly text: string }>)[0]!.text,
        ) as {
          readonly snapshotDigest: string;
          readonly deliveredScopedL2: readonly { readonly entryId: string }[];
        };
        assert.equal(pagePayload.snapshotDigest, page1.snapshotDigest);
        for (const r of pagePayload.deliveredScopedL2) {
          deliveredAcrossPages.add(r.entryId);
        }
      }
      assert.deepEqual([...deliveredAcrossPages].sort(), [...l2Ids].sort());

      // 5) R04 Cross-version cursor rejection: retiring an active L2 rule invalidates old rules_cursor
      //    across both direct API and MCP carry_prime (forces fresh re-evaluation).
      retireScopedMemory({
        cwd: repoMain,
        homeDir,
        entryId: l2Ids[0]!,
        reason: "R04 version change invalidates stale cursor",
        actor: HUMAN_ACTOR,
      });

      assert.throws(
        () =>
          primeScopedL2RulesPage({
            cwd: repoMain,
            homeDir,
            paths: ["src/auth/guard.ts"],
            page: 2,
            rulesCursor: page1.snapshotDigest,
            tokenBudget: pageBudget,
          }),
        (err: unknown) =>
          err instanceof ScopedL2RulesPageError && err.code === "RULES_PAGE_SNAPSHOT_CHANGED",
      );

      const staleCursorMcp = await mcpClient.callTool({
        name: "carry_prime",
        arguments: {
          paths: ["src/auth/guard.ts"],
          rules_page: 2,
          rules_cursor: page1.snapshotDigest,
          token_budget: pageBudget,
        },
      });
      assert.equal(staleCursorMcp.isError, true);
      const staleErrText = (staleCursorMcp.content as Array<{ readonly text: string }>)[0]!.text;
      assert.match(staleErrText, /RULES_PAGE_SNAPSHOT_CHANGED|cursor|snapshot/i);
    } finally {
      await mcpClient.close();
      await handle.server.close();
    }
  });
});
