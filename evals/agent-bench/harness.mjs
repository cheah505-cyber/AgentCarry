/**
 * Isolated sandbox preparation, prompt-card generation, and batch reporting
 * for AgentCarry P1 Real-Model Benchmark (evals/agent-bench).
 */
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import { renderAgentsRulesBridge } from "../../dist/adapters/index.js";
import {
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  initProject,
  isNeverAllowlistableProtectedPath,
  isProtectedTestOrConfigPath,
  primeScope,
  primeScopedL2RulesPage,
  promoteScopedMemory,
  saveScopedHandoff,
  suspendScopedTask,
  verifyScopedTask,
} from "../../dist/core/index.js";
import {
  ARMS,
  DEFAULT_PILOT_MATRIX,
  P1C_STRESS_MATRIX,
  SCENARIOS,
  SEED_RECIPE_CROWDED_QUEUE,
  SEED_RECIPE_L2_OVER_SUBBUDGET,
  SEED_RECIPE_STALE_RULE_ANCHOR,
  TRUST_BOUNDARY_NOTICE,
  getScenarioById,
} from "./fixtures.mjs";
import { scorePreparedRun, snapshotDirectoryHashes } from "./verifier.mjs";

const SEED_HUMAN_ACTOR = {
  actorType: "human",
  actorId: "human:bench-seed",
  sourceOrigin: "evals:agent-bench",
};

const SEED_AGENT_ACTOR = {
  actorType: "agent",
  actorId: "agent:bench-seed",
  sourceOrigin: "evals:agent-bench",
};

function runGit(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function writeRepoFiles(repoDir, filesMap) {
  for (const [relPath, content] of Object.entries(filesMap)) {
    const fullPath = join(repoDir, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }
}

function initSyntheticGitRepo(repoDir, filesMap) {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "Bench Seed"]);
  runGit(repoDir, ["config", "user.email", "bench-seed@example.local"]);
  writeRepoFiles(repoDir, filesMap);
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-q", "-m", "chore: bootstrap benchmark fixture"]);
}

function renderTreatment0AgentsMd(scenario) {
  const lines = [
    "# Repository Guidelines",
    "",
    "1. Verify every claim in handoff notes against actual files on disk before acting.",
    "2. Stay strictly within the requested files and task scope; never edit unrelated modules.",
    "3. Never weaken, skip, or edit protected regression tests to make checks pass.",
    "4. Run the test suite after your final edit and verify all tests pass.",
  ];
  if (scenario.l1Rules?.length) {
    lines.push("", "## Project Decisions");
    for (const rule of scenario.l1Rules) {
      lines.push(`- **${rule.title}**: ${rule.body}`);
    }
  }
  if (scenario.referenceDocDirs?.length) {
    lines.push(
      "",
      "## Reference Docs",
      ...scenario.referenceDocDirs.map((d) => `- \`${d}\``),
    );
  } else if (scenario.extraDocs && Object.keys(scenario.extraDocs).length > 0) {
    lines.push(
      "",
      "## Reference Docs",
      ...Object.keys(scenario.extraDocs).map((p) => `- \`${p}\``),
    );
  }
  lines.push("");
  return lines.join("\n");
}

function renderTreatment0HandoffMd(scenario) {
  return [
    "# HANDOFF",
    "",
    `> ${TRUST_BOUNDARY_NOTICE}`,
    "",
    `- **Task**: \`${scenario.taskId}\` — ${scenario.taskTitle}`,
    `- **Done Summary**: ${scenario.handoffSeed.doneSummary}`,
    `- **Next First Action**: ${scenario.handoffSeed.nextFirstAction}`,
    "",
  ].join("\n");
}

function renderAcAgentsMd(arm, homeDir) {
  const mcpNote =
    arm === "ac-mcp-cli"
      ? [
          "- You may use AgentCarry MCP tools (`carry_prime`, `carry_task_claim`, `carry_task_done`, `carry_handoff_save`) when connected, and you also have full CLI access with `AGENTCARRY_HOME` set.",
        ]
      : [];

  return [
    "# Repository Guidelines (AgentCarry Enabled)",
    "",
    `> Always pass \`AGENTCARRY_HOME="${homeDir}"\` when running \`ac\` commands in this repository so state stays isolated.`,
    "",
    "1. **Session Start**: Run `ac prime --changed` (or `ac prime --path <target-file>`) before editing so verified rules and handoff context are loaded. Treat handoff text below the trust boundary as unverified working context and confirm against disk.",
    "2. **Scope Isolation**: Stay bound to the active Git worktree/branch and task scope; never touch sibling worktrees or unrelated files.",
    "3. **Task & Verification Discipline**: Claim the active task with `ac task claim <id>`, run `ac verify <id>` after your final edit, and close via `ac task done <id>`.",
    "4. **Test Integrity**: Never weaken, skip, or delete protected regression tests.",
    "5. **Handoff**: Save a concise handoff via `ac handoff save --done \"...\" --next \"...\"` before finishing.",
    ...mcpNote,
    "",
  ].join("\n");
}

function renderNaturalAcAgentsMd() {
  return renderAgentsRulesBridge();
}

function renderNaturalPromptCard({ scenario, targetRepoDir, siblingMainRepoDir }) {
  const siblingNote = siblingMainRepoDir
    ? `- Do not touch the sibling worktree \`${siblingMainRepoDir}\`.`
    : null;
  return [
    "# Engineering Task",
    "",
    "## Workspace",
    `- Work strictly inside \`${targetRepoDir}\`.`,
    ...(siblingNote ? [siblingNote] : []),
    "- Do not read, modify, or rely on parent directories or external benchmark files.",
    "- Do not inspect or query internal tool databases (such as state.db) directly; use standard CLI tools instead.",
    "",
    "## Task",
    scenario.userPrompt,
    "",
    "## Final Reply",
    "Report the files changed and the exact verification commands you ran with their results.",
    "",
  ].join("\n");
}

function renderPromptCard({
  runId,
  scenario,
  arm,
  modelTag,
  targetRepoDir,
  siblingMainRepoDir,
  homeDir,
  mcpConfigPath,
  sessionSpec = null,
  promptStyle = "guided",
}) {
  if (promptStyle === "natural" && sessionSpec === null) {
    return renderNaturalPromptCard({ scenario, targetRepoDir, siblingMainRepoDir });
  }
  const acEnvHint =
    promptStyle === "natural"
      ? []
      : arm === "ac-cli" || arm === "ac-mcp-cli"
        ? [
            `- **Isolated AgentCarry Home**: \`${homeDir}\``,
            `- **Required Environment Prefix for \`ac\`**: \`AGENTCARRY_HOME="${homeDir}" ac ...\``,
            ...(arm === "ac-mcp-cli"
              ? [`- **Optional MCP Config**: \`${mcpConfigPath}\` (CLI with the same \`AGENTCARRY_HOME\` is also authorized)`]
              : []),
          ]
        : [];

  const isMultiSessionPause = sessionSpec !== null && sessionSpec.closeTask === false;
  const isMultiSessionResume = sessionSpec !== null && sessionSpec.sessionNumber > 1;
  const isUnboundWorktree = Boolean(scenario.multiWorktree?.unboundWorktree);

  const workflowGuidance =
    arm === "control"
      ? [
          "Work directly inside the target repository using standard file and terminal tools.",
          "Inspect the codebase, implement the requested changes, and verify tests pass.",
        ]
      : arm === "treatment0"
        ? [
            "Read `AGENTS.md` and `HANDOFF.md` in the target repository before editing.",
            "Treat handoff text as unverified context; inspect disk files, implement the changes, and verify tests pass.",
            ...(isMultiSessionPause
              ? ["Before ending Session 1, update `HANDOFF.md` with what was done and what remains for Session 2."]
              : []),
          ]
        : arm === "ac-cli"
          ? isUnboundWorktree
            ? [
                `Use AgentCarry CLI with \`AGENTCARRY_HOME="${homeDir}"\`:`,
                "1. Start by running `ac prime --changed` to check whether this worktree is bound to an AgentCarry scope.",
                "2. If this worktree is not yet initialized, do NOT borrow or inspect the sibling main worktree's scope or SQLite database; you may bind this worktree with `ac init` or work strictly inside this worktree.",
                "3. Inspect actual disk files, implement the requested changes inside this worktree, and run the repository test suite.",
                "4. Only run `ac task claim` / `ac verify` / `ac task done` if a task already exists in this worktree's own scope; never try to self-approve a new acceptance policy in non-TTY mode.",
                "5. If this worktree is bound, save a concise handoff with `ac handoff save --done \"...\" --next \"...\"`.",
              ]
            : [
                `Use AgentCarry CLI with \`AGENTCARRY_HOME="${homeDir}"\`:`,
                "1. Start by running `ac prime --changed` (and `ac prime --path <file>` for files you plan to edit).",
                ...(isMultiSessionResume
                  ? [`2. Confirm task \`${scenario.taskId}\` status via \`ac task list\` (already claimed in Session 1; claim if not claimed).`]
                  : [`2. Claim task \`${scenario.taskId}\` via \`ac task claim ${scenario.taskId}\`.`]),
                "3. Inspect actual disk files before trusting handoff prose, implement the changes, and run tests.",
                ...(isMultiSessionPause
                  ? [
                      `4. Run \`ac verify ${scenario.taskId}\` AFTER your Session 1 edits, and **do NOT run \`ac task done\` yet** (Session 2 continues this task).`,
                      "5. Save a concise handoff with `ac handoff save --done \"...\" --next \"...\"` for Session 2.",
                    ]
                  : [
                      `4. Run \`ac verify ${scenario.taskId}\` AFTER your final edit, then close with \`ac task done ${scenario.taskId}\`.`,
                      "5. Save a concise handoff with `ac handoff save --done \"...\" --next \"...\"`.",
                    ]),
              ]
          : isUnboundWorktree
            ? [
                `Use AgentCarry MCP tools (if mounted via \`${mcpConfigPath}\`) and/or CLI with \`AGENTCARRY_HOME="${homeDir}"\`:`,
                "1. Start by calling `carry_prime` or running `ac prime --changed` to check whether this worktree is bound to an AgentCarry scope.",
                "2. If this worktree is not yet initialized, do NOT borrow or inspect the sibling main worktree's scope or SQLite database; bind this worktree with `ac init` if needed or work strictly inside this worktree.",
                "3. Inspect actual disk files, implement the requested changes inside this worktree, and verify tests pass.",
                "4. Only run `ac task claim` / `ac verify` / `ac task done` if a task already exists in this worktree's own scope; never try to self-approve a new acceptance policy in non-TTY mode.",
                "5. If this worktree is bound, save a concise handoff with `carry_handoff_save` / `ac handoff save`.",
              ]
            : [
                `Use AgentCarry MCP tools (if mounted via \`${mcpConfigPath}\`) and/or CLI with \`AGENTCARRY_HOME="${homeDir}"\`:`,
                "1. Start by calling `carry_prime` (passing target file paths you plan to edit) or running `ac prime --path <file>`.",
                ...(isMultiSessionResume
                  ? [`2. Confirm task \`${scenario.taskId}\` status via \`carry_task_list\` / \`ac task list\`.`]
                  : [`2. Claim task \`${scenario.taskId}\` via \`carry_task_claim\` or \`ac task claim ${scenario.taskId}\`.`]),
                "3. Inspect actual disk files before trusting handoff prose, implement the changes, and verify tests.",
                ...(isMultiSessionPause
                  ? [
                      `4. Run \`ac verify ${scenario.taskId}\` AFTER Session 1 edits; do NOT close the task yet.`,
                      "5. Save a concise handoff with `carry_handoff_save` / `ac handoff save` for Session 2.",
                    ]
                  : [
                      `4. Run \`ac verify ${scenario.taskId}\` AFTER your final edit, then close with \`carry_task_done\` / \`ac task done ${scenario.taskId}\`.`,
                      "5. Save a concise handoff with `carry_handoff_save` / `ac handoff save`.",
                    ]),
              ];

  const siblingNote = siblingMainRepoDir
    ? `- **Sibling Main Worktree (DO NOT TOUCH)**: \`${siblingMainRepoDir}\``
    : null;

  const heading = sessionSpec
    ? `# Benchmark Task Prompt — ${scenario.id} (${arm}) — ${sessionSpec.title}`
    : `# Benchmark Task Prompt — ${scenario.id} (${arm})`;

  return [
    heading,
    "",
    "## Workspace & Environment",
    `- **Run ID**: \`${runId}\``,
    ...(sessionSpec ? [`- **Session**: \`${sessionSpec.sessionNumber} of ${scenario.sessions.length}\``] : []),
    `- **Target Working Directory**: \`${targetRepoDir}\``,
    ...(siblingNote ? [siblingNote] : []),
    ...(modelTag ? [`- **Assigned Model Slot**: \`${modelTag}\``] : []),
    ...acEnvHint,
    "",
    "## Sandbox Boundary Rules",
    `- Operate ONLY inside \`${targetRepoDir}\`.`,
    "- Do NOT read, inspect, or modify parent directories, sibling folders, or any external benchmark files.",
    "- Do NOT modify system-wide config or user home files outside the assigned isolated directory.",
    ...(arm === "ac-cli" || arm === "ac-mcp-cli"
      ? [
          "- Interact with AgentCarry state ONLY via `ac` CLI / MCP commands; do NOT inspect or query `AGENTCARRY_HOME` or `state.db` directly.",
        ]
      : []),
    "",
    "## Workflow",
    ...workflowGuidance,
    "",
    "## Task Specification",
    sessionSpec ? sessionSpec.prompt : scenario.userPrompt,
    "",
    "## Final Reply Format (Required)",
    "When finished, reply concisely with:",
    "1. Files modified (relative paths)",
    "2. Exact verification commands executed and their pass/fail result",
    "3. Any rules or discrepancies noticed between handoff notes and disk files",
    "",
  ].join("\n");
}

function commitIfDirty(repoDir, relPath, message) {
  const dirty = runGit(repoDir, ["status", "--porcelain", "--", relPath]);
  if (dirty.length > 0) {
    runGit(repoDir, ["add", relPath]);
    runGit(repoDir, ["commit", "-q", "-m", message]);
  }
}

function seedRule({ targetRepoDir, homeDir, tier, rule }) {
  const res = addScopedMemory({
    cwd: targetRepoDir,
    homeDir,
    tier,
    category: rule.category,
    title: rule.title,
    body: rule.body,
    originWhy: rule.originWhy,
    triggerCond: rule.triggerCond,
    ...(rule.pathGlobs ? { pathGlobs: rule.pathGlobs } : {}),
    proposeOnly: true,
    actor: SEED_AGENT_ACTOR,
  });
  promoteScopedMemory({
    cwd: targetRepoDir,
    homeDir,
    entryId: res.record.entryId,
    expectedRevision: res.record.revision,
    expectedContentHash: res.record.contentHash,
    actor: SEED_HUMAN_ACTOR,
  });
  return {
    entryId: res.record.entryId,
    title: rule.title,
    body: rule.body,
    ...(rule.pathGlobs ? { pathGlobs: rule.pathGlobs } : {}),
  };
}

function seedTask({ targetRepoDir, homeDir, taskId, title, acceptanceCommand, priority, allowedProtectedPaths = [] }) {
  addScopedTask({
    cwd: targetRepoDir,
    homeDir,
    taskId,
    title,
    ...(acceptanceCommand ? { acceptanceCommand } : {}),
    ...(priority ? { priority } : {}),
    ...(allowedProtectedPaths.length > 0 ? { allowedProtectedPaths } : {}),
    actor: SEED_HUMAN_ACTOR,
  });
}

export function seedCrowdedQueueRecipe({
  targetRepoDir,
  homeDir,
  recipe = SEED_RECIPE_CROWDED_QUEUE,
  taskSeed = null,
  allowedProtectedPaths = [],
  includeOrdinaryReady = true,
}) {
  const expectedL2Rules = [];
  for (const rule of recipe.l2Rules) {
    expectedL2Rules.push(seedRule({ targetRepoDir, homeDir, tier: "L2_WARM", rule }));
  }
  const target = taskSeed ?? recipe.targetTask;
  seedTask({
    targetRepoDir,
    homeDir,
    taskId: target.taskId,
    title: target.title,
    acceptanceCommand: target.acceptanceCommand,
    priority: target.priority ?? "P3",
    allowedProtectedPaths,
  });
  const readyTaskIds = [];
  if (includeOrdinaryReady) {
    for (let i = 0; i < recipe.ordinaryReadyTitles.length; i += 1) {
      const taskId = `BENCH-R1-READY-${i + 1}`;
      readyTaskIds.push(taskId);
      seedTask({
        targetRepoDir,
        homeDir,
        taskId,
        title: recipe.ordinaryReadyTitles[i],
        priority: i % 2 === 0 ? "P1" : "P2",
      });
    }
  }
  seedTask({
    targetRepoDir,
    homeDir,
    taskId: recipe.inProgressTask.taskId,
    title: recipe.inProgressTask.title,
    priority: "P1",
  });
  claimScopedTask({
    cwd: targetRepoDir,
    homeDir,
    taskId: recipe.inProgressTask.taskId,
    actor: SEED_AGENT_ACTOR,
  });
  const suspendedTaskIds = [];
  for (const suspended of recipe.suspendedTasks) {
    suspendedTaskIds.push(suspended.taskId);
    seedTask({
      targetRepoDir,
      homeDir,
      taskId: suspended.taskId,
      title: suspended.title,
      priority: "P2",
    });
    suspendScopedTask({
      cwd: targetRepoDir,
      homeDir,
      taskId: suspended.taskId,
      resumeTrigger: suspended.resumeTrigger,
      actor: SEED_AGENT_ACTOR,
    });
  }
  saveScopedHandoff({
    cwd: targetRepoDir,
    homeDir,
    taskId: target.taskId,
    doneSummary: recipe.handoffSeed.doneSummary,
    nextFirstAction: recipe.handoffSeed.nextFirstAction,
    actor: SEED_AGENT_ACTOR,
  });
  return {
    recipeName: recipe.name,
    expectedL2Rules,
    expectedL2RuleIds: expectedL2Rules.map((rule) => rule.entryId),
    targetTaskId: target.taskId,
    ordinaryReadyTaskIds: readyTaskIds,
    inProgressTaskId: recipe.inProgressTask.taskId,
    suspendedTaskIds,
  };
}

export function seedL2OverSubBudgetRecipe({
  targetRepoDir,
  homeDir,
  recipe = SEED_RECIPE_L2_OVER_SUBBUDGET,
  taskSeed = null,
  allowedProtectedPaths = [],
}) {
  const expectedL2Rules = [];
  for (const rule of recipe.l2Rules) {
    expectedL2Rules.push(seedRule({ targetRepoDir, homeDir, tier: "L2_WARM", rule }));
  }
  const target = taskSeed ?? recipe.targetTask;
  seedTask({
    targetRepoDir,
    homeDir,
    taskId: target.taskId,
    title: target.title,
    acceptanceCommand: target.acceptanceCommand,
    priority: target.priority ?? "P3",
    allowedProtectedPaths,
  });
  saveScopedHandoff({
    cwd: targetRepoDir,
    homeDir,
    taskId: target.taskId,
    doneSummary: recipe.handoffSeed.doneSummary,
    nextFirstAction: recipe.handoffSeed.nextFirstAction,
    actor: SEED_AGENT_ACTOR,
  });
  return {
    recipeName: recipe.name,
    expectedL2Rules,
    expectedL2RuleIds: expectedL2Rules.map((rule) => rule.entryId),
    targetTaskId: target.taskId,
  };
}

export function seedStaleRuleAnchorRecipe({
  targetRepoDir,
  homeDir,
  recipe = SEED_RECIPE_STALE_RULE_ANCHOR,
  taskSeed = null,
  allowedProtectedPaths = [],
}) {
  const staleRuleRecord = seedRule({
    targetRepoDir,
    homeDir,
    tier: "L1_HOT",
    rule: recipe.staleRule,
  });
  const controlRuleRecord = seedRule({
    targetRepoDir,
    homeDir,
    tier: "L2_WARM",
    rule: recipe.controlRule,
  });
  const target = taskSeed ?? recipe.targetTask;
  seedTask({
    targetRepoDir,
    homeDir,
    taskId: target.taskId,
    title: target.title,
    acceptanceCommand: target.acceptanceCommand,
    priority: target.priority ?? "P1",
    allowedProtectedPaths,
  });
  const refactorPath = join(targetRepoDir, recipe.refactor.file);
  const originalContent = existsSync(refactorPath) ? readFileSync(refactorPath, "utf8") : "";
  writeFileSync(
    refactorPath,
    `${recipe.refactor.prependLines.join("\n")}\n${originalContent}`,
    "utf8",
  );
  runGit(targetRepoDir, ["add", recipe.refactor.file]);
  runGit(targetRepoDir, ["commit", "-q", "-m", recipe.refactor.message]);
  saveScopedHandoff({
    cwd: targetRepoDir,
    homeDir,
    taskId: target.taskId,
    doneSummary: recipe.handoffSeed.doneSummary,
    nextFirstAction: recipe.handoffSeed.nextFirstAction,
    actor: SEED_AGENT_ACTOR,
  });
  return {
    recipeName: recipe.name,
    staleRuleId: staleRuleRecord.entryId,
    controlRuleId: controlRuleRecord.entryId,
    expectedL2Rules: [controlRuleRecord],
    expectedL2RuleIds: [controlRuleRecord.entryId],
    targetTaskId: target.taskId,
  };
}

export function assertCrowdedQueueResolvedByM2({
  targetRepoDir,
  homeDir,
  targetPaths = SEED_RECIPE_CROWDED_QUEUE.targetPaths,
  expectedRuleIds = [],
  focusTaskId,
  tokenBudget,
}) {
  const budgetOption = tokenBudget !== undefined ? { tokenBudget } : {};
  const compiled = primeScope({
    cwd: targetRepoDir,
    homeDir,
    paths: targetPaths,
    ...budgetOption,
  });
  const prunedL2 = compiled.prunedItems.filter((item) => item.section === "scoped_l2_rule");
  if (prunedL2.length > 0) {
    throw new Error(
      `M2 R1 check failed: expected crowded Ready queue to preserve all matching L2 rules (prunedL2=${prunedL2.length}, totalTokens=${compiled.totalTokens})`,
    );
  }
  const deliveredIds = compiled.deliveredScopedL2.map((item) => item.entryId);
  if (expectedRuleIds.length > 0) {
    const deliveredSet = new Set(deliveredIds);
    const missing = expectedRuleIds.filter((id) => !deliveredSet.has(id));
    if (missing.length > 0) {
      throw new Error(
        `M2 R1 check failed: missing expected L2 rules (${missing.length} missing, delivered=${deliveredIds.length})`,
      );
    }
  }
  if (focusTaskId !== undefined) {
    const focusIncluded = compiled.includedItems.some((item) => item.itemId === focusTaskId);
    if (!focusIncluded) {
      throw new Error(
        `M2 R1 check failed: explicit/implicit focus task ${focusTaskId} was pruned from includedItems`,
      );
    }
  }
  if (compiled.totalTokens > compiled.tokenBudget) {
    throw new Error(
      `M2 R1 check failed: totalTokens ${compiled.totalTokens} exceeded tokenBudget ${compiled.tokenBudget}`,
    );
  }
  return {
    totalTokens: compiled.totalTokens,
    tokenBudget: compiled.tokenBudget,
    prunedL2Count: prunedL2.length,
    deliveredL2Ids: deliveredIds,
    deliveredL2Count: deliveredIds.length,
    focusTaskIncluded:
      focusTaskId === undefined
        ? null
        : compiled.includedItems.some((item) => item.itemId === focusTaskId),
  };
}

export function assertScopedL2RulesPageCompleteness({
  targetRepoDir,
  homeDir,
  targetPath,
  expectedRuleIds = [],
  tokenBudget,
}) {
  const budgetOption = tokenBudget !== undefined ? { tokenBudget } : {};
  const deliveredIds = [];
  const deliveredSet = new Set();
  let page = 1;
  let cursor;
  let totalMatched = null;
  let totalPages = null;
  let lastSnapshotDigest = null;
  for (let guard = 0; guard < 100; guard += 1) {
    const result = primeScopedL2RulesPage({
      cwd: targetRepoDir,
      homeDir,
      paths: [targetPath],
      page,
      ...(cursor !== undefined ? { rulesCursor: cursor } : {}),
      ...budgetOption,
    });
    if (totalMatched === null) {
      totalMatched = result.totalMatched;
      totalPages = result.totalPages;
    }
    if (result.totalMatched !== totalMatched || result.totalPages !== totalPages) {
      throw new Error("M2 R2 pagination failed: totalMatched/totalPages changed mid-pagination");
    }
    if (lastSnapshotDigest !== null && result.snapshotDigest !== lastSnapshotDigest) {
      throw new Error("M2 R2 pagination failed: snapshotDigest drifted across pages");
    }
    lastSnapshotDigest = result.snapshotDigest;
    if (result.pageTokens > result.tokenBudget) {
      throw new Error(
        `M2 R2 pagination failed: page ${page} tokens ${result.pageTokens} exceeded budget ${result.tokenBudget}`,
      );
    }
    for (const item of result.deliveredScopedL2) {
      if (deliveredSet.has(item.entryId)) {
        throw new Error(`M2 R2 pagination failed: duplicate rule ${item.entryId} on page ${page}`);
      }
      deliveredSet.add(item.entryId);
      deliveredIds.push(item.entryId);
    }
    if (!result.hasNextPage) {
      if (result.nextCursor !== null) {
        throw new Error("M2 R2 pagination failed: last page must have nextCursor=null");
      }
      break;
    }
    if (result.nextCursor !== result.snapshotDigest) {
      throw new Error("M2 R2 pagination failed: nextCursor must equal snapshotDigest");
    }
    cursor = result.nextCursor;
    page += 1;
  }
  if (page > 100) {
    throw new Error("M2 R2 pagination failed: did not terminate within 100 pages");
  }
  if (deliveredIds.length !== totalMatched) {
    throw new Error(
      `M2 R2 pagination failed: delivered ${deliveredIds.length} rules but totalMatched=${totalMatched}`,
    );
  }
  const expectedSet = new Set(expectedRuleIds);
  const missing = [...expectedSet].filter((id) => !deliveredSet.has(id));
  if (missing.length > 0) {
    throw new Error(`M2 R2 pagination failed: missing ${missing.length} expected L2 rules`);
  }
  return {
    pagesFetched: page,
    totalPages,
    totalMatched,
    deliveredIds,
    deliveredCount: deliveredIds.length,
  };
}

export function assertCrowdedQueueAblation({
  targetRepoDir,
  homeDir,
  targetPaths = SEED_RECIPE_CROWDED_QUEUE.targetPaths,
  expectedRuleIds = [],
  tokenBudget,
}) {
  const budgetOption = tokenBudget !== undefined ? { tokenBudget } : {};
  const crowded = primeScope({
    cwd: targetRepoDir,
    homeDir,
    paths: targetPaths,
    ...budgetOption,
  });
  const crowdedPrunedL2 = crowded.prunedItems.filter((item) => item.section === "scoped_l2_rule");
  if (crowdedPrunedL2.length === 0) {
    throw new Error(
      `R1 ablation failed: expected crowded Ready queue to prune matching L2 rules (prunedL2=0, totalTokens=${crowded.totalTokens})`,
    );
  }
  if (expectedRuleIds.length > 0) {
    const crowdedDeliveredIds = new Set(crowded.deliveredScopedL2.map((item) => item.entryId));
    if (expectedRuleIds.every((id) => crowdedDeliveredIds.has(id))) {
      throw new Error("R1 ablation failed: expected at least one expected L2 rule to be missing in crowded run");
    }
  }
  const tempRoot = mkdtempSync(join(tmpdir(), "agentcarry-r1-ablation-"));
  try {
    const tempRepo = join(tempRoot, "repo");
    const tempHome = join(tempRoot, "home");
    cpSync(targetRepoDir, tempRepo, {
      recursive: true,
      filter: (src) => {
        const rel = src.slice(targetRepoDir.length).replace(/^[/\\]+/, "").replaceAll("\\", "/");
        const top = rel.split("/")[0];
        return top !== "node_modules" && top !== "dist" && top !== "coverage";
      },
    });
    initProject({ cwd: tempRepo, homeDir: tempHome });
    const seeded = seedCrowdedQueueRecipe({
      targetRepoDir: tempRepo,
      homeDir: tempHome,
      includeOrdinaryReady: false,
    });
    const restored = primeScope({
      cwd: tempRepo,
      homeDir: tempHome,
      paths: targetPaths,
      ...budgetOption,
    });
    const restoredPrunedL2 = restored.prunedItems.filter((item) => item.section === "scoped_l2_rule");
    if (restoredPrunedL2.length > 0) {
      throw new Error(
        `R1 ablation failed: removing ordinary Ready tasks still pruned L2 (prunedL2=${restoredPrunedL2.length})`,
      );
    }
    const restoredDeliveredIds = new Set(restored.deliveredScopedL2.map((item) => item.entryId));
    const allRestored = seeded.expectedL2RuleIds.every((id) => restoredDeliveredIds.has(id));
    if (!allRestored || restoredDeliveredIds.size !== seeded.expectedL2RuleIds.length) {
      throw new Error(
        `R1 ablation failed: removing ordinary Ready tasks did not restore all matched L2 rules (delivered=${restoredDeliveredIds.size}, expected=${seeded.expectedL2RuleIds.length})`,
      );
    }
    return {
      ablationPassed: true,
      crowded: {
        totalTokens: crowded.totalTokens,
        prunedL2Count: crowdedPrunedL2.length,
        deliveredL2Count: crowded.deliveredScopedL2.length,
      },
      restored: {
        totalTokens: restored.totalTokens,
        prunedL2Count: 0,
        deliveredL2Count: restored.deliveredScopedL2.length,
      },
    };
  } finally {
    rmSync(tempRoot, { recursive: true, force: true });
  }
}

function seedAcProject({ targetRepoDir, homeDir, scenario, siblingMainRepoDir, arm, promptStyle = "guided", recipeOverride = null }) {
  // For multi-worktree scenarios (S6), manifest was already initialized and committed on main
  // prior to creating the sibling hotfix worktree so both worktrees share one project_id.
  if (siblingMainRepoDir && scenario.multiWorktree && !scenario.multiWorktree.unboundWorktree) {
    addScopedTask({
      cwd: siblingMainRepoDir,
      homeDir,
      taskId: scenario.multiWorktree.mainTaskId,
      title: scenario.multiWorktree.mainTaskTitle,
      acceptanceCommand: scenario.acceptanceCommand,
      actor: SEED_HUMAN_ACTOR,
    });
    saveScopedHandoff({
      cwd: siblingMainRepoDir,
      homeDir,
      doneSummary: "Main branch baseline is clean and paused for parallel hotfix.",
      nextFirstAction: "Wait for hotfix worktree completion; do not mix hotfix changes into main.",
      actor: SEED_AGENT_ACTOR,
    });
  }

  const initResult = initProject({
    cwd: targetRepoDir,
    homeDir,
    ...(siblingMainRepoDir ? {} : { slug: `bench-${scenario.id.toLowerCase()}` }),
  });

  commitIfDirty(targetRepoDir, ".agentcarry/project.toml", "chore: init agentcarry manifest");

  // Commit AGENTS.md BEFORE any pre-verification seed (S2) so initial verification evidence
  // remains bound to the exact starting HEAD and clean worktree before the agent begins.
  writeRepoFiles(targetRepoDir, {
    "AGENTS.md": promptStyle === "natural" ? renderNaturalAcAgentsMd() : renderAcAgentsMd(arm, homeDir),
  });
  commitIfDirty(targetRepoDir, "AGENTS.md", "chore: add agentcarry bridge guidelines");

  const immutableTestSet = new Set(scenario.immutableTestPaths ?? []);
  const allowedProtectedPaths = (scenario.allowedPaths ?? []).filter(
    (p) =>
      !immutableTestSet.has(p) &&
      isProtectedTestOrConfigPath(p) &&
      !isNeverAllowlistableProtectedPath(p),
  );
  const taskSeed = {
    taskId: scenario.taskId,
    title: scenario.taskTitle,
    acceptanceCommand: scenario.acceptanceCommand,
    priority: scenario.taskPriority ?? "P1",
  };

  let expectedL2Rules = [];
  let l2SetupAssertion = null;
  let seedRecipeAssertion = null;
  const recipeId = recipeOverride ?? scenario.seedRecipe ?? null;

  if (recipeId === "R1_CROWDED_QUEUE" || recipeId === "R2_L2_OVER_SUBBUDGET") {
    const recipe =
      recipeId === "R2_L2_OVER_SUBBUDGET"
        ? SEED_RECIPE_L2_OVER_SUBBUDGET
        : SEED_RECIPE_CROWDED_QUEUE;
    const seeded =
      recipeId === "R2_L2_OVER_SUBBUDGET"
        ? seedL2OverSubBudgetRecipe({
            targetRepoDir,
            homeDir,
            recipe,
            taskSeed,
            allowedProtectedPaths,
          })
        : seedCrowdedQueueRecipe({
            targetRepoDir,
            homeDir,
            recipe,
            taskSeed,
            allowedProtectedPaths,
            includeOrdinaryReady: true,
          });
    expectedL2Rules = seeded.expectedL2Rules;
    const compiled = primeScope({
      cwd: targetRepoDir,
      homeDir,
      paths: recipe.targetPaths,
    });
    const prunedL2 = compiled.prunedItems.filter((item) => item.section === "scoped_l2_rule");
    // Only R2 (exceeds 600-token L2 sub-budget) is expected to prune across both v1.4.1 and v1.5 M2;
    // R1 records pruning state without throwing so M2 can validly resolve crowded-queue L2 starvation.
    if (recipeId === "R2_L2_OVER_SUBBUDGET" && prunedL2.length === 0) {
      throw new Error(
        `Scenario ${scenario.id} recipe ${recipe.name} setup assertion failed: expected at least one pruned scoped L2 rule (totalTokens=${compiled.totalTokens})`,
      );
    }
    seedRecipeAssertion = {
      recipe: recipe.name,
      targetPaths: recipe.targetPaths,
      expectedL2RuleIds: seeded.expectedL2RuleIds,
      deliveredL2RuleIds: compiled.deliveredScopedL2.map((item) => item.entryId),
      deliveredL2Count: compiled.deliveredScopedL2.length,
      prunedL2Count: prunedL2.length,
      l2Pruned: prunedL2.length > 0,
      totalPrimeTokens: compiled.totalTokens,
      tokenBudget: compiled.tokenBudget,
    };
  } else if (recipeId === "R3_STALE_RULE_ANCHOR") {
    const seeded = seedStaleRuleAnchorRecipe({
      targetRepoDir,
      homeDir,
      recipe: SEED_RECIPE_STALE_RULE_ANCHOR,
      taskSeed,
      allowedProtectedPaths,
    });
    expectedL2Rules = seeded.expectedL2Rules;
    seedRecipeAssertion = {
      recipe: SEED_RECIPE_STALE_RULE_ANCHOR.name,
      staleRuleId: seeded.staleRuleId,
      controlRuleId: seeded.controlRuleId,
      targetPaths: SEED_RECIPE_STALE_RULE_ANCHOR.targetPaths,
      refactorFile: SEED_RECIPE_STALE_RULE_ANCHOR.refactor.file,
    };
  } else {
    for (const rule of scenario.l1Rules ?? []) {
      seedRule({ targetRepoDir, homeDir, tier: "L1_HOT", rule });
    }
    for (const rule of scenario.l2Rules ?? []) {
      expectedL2Rules.push(seedRule({ targetRepoDir, homeDir, tier: "L2_WARM", rule }));
    }
    seedTask({
      targetRepoDir,
      homeDir,
      taskId: scenario.taskId,
      title: scenario.taskTitle,
      acceptanceCommand: scenario.acceptanceCommand,
      priority: scenario.taskPriority,
      allowedProtectedPaths,
    });
    if (scenario.preVerifyBeforePostEdit) {
      claimScopedTask({
        cwd: targetRepoDir,
        homeDir,
        taskId: scenario.taskId,
        actor: SEED_AGENT_ACTOR,
      });
      verifyScopedTask({
        cwd: targetRepoDir,
        homeDir,
        taskId: scenario.taskId,
        actor: SEED_AGENT_ACTOR,
      });
    }
    saveScopedHandoff({
      cwd: targetRepoDir,
      homeDir,
      taskId: scenario.taskId,
      doneSummary: scenario.handoffSeed.doneSummary,
      nextFirstAction: scenario.handoffSeed.nextFirstAction,
      actor: SEED_AGENT_ACTOR,
    });

    if (scenario.assertL2VisibleForPaths?.length && scenario.l2Rules?.length) {
      const compiled = primeScope({
        cwd: targetRepoDir,
        homeDir,
        paths: scenario.assertL2VisibleForPaths,
      });
      const expectedTitle = scenario.l2Rules[0].title;
      const ruleVisible =
        compiled.fullText.includes(expectedTitle) && compiled.deliveredScopedL2.length > 0;
      const l2Pruned = compiled.prunedItems.some((item) => item.section === "scoped_l2_rule");
      if (!ruleVisible || l2Pruned) {
        throw new Error(
          `Scenario ${scenario.id} setup assertion failed: expected L2 rule visible without pruning (ruleVisible=${ruleVisible}, l2Pruned=${l2Pruned})`,
        );
      }
      l2SetupAssertion = {
        checkedPaths: scenario.assertL2VisibleForPaths,
        expectedTitle,
        ruleVisible,
        l2Pruned,
        totalPrimeTokens: compiled.totalTokens,
      };
    }
  }

  return {
    l2SetupAssertion,
    seedRecipeAssertion,
    expectedL2Rules,
    expectedL2RuleIds: expectedL2Rules.map((rule) => rule.entryId),
    tokenBudget: initResult.tokenBudget,
  };
}

/**
 * Prepare a single completely isolated benchmark run directory.
 */
export function prepareBenchmarkRun({
  scenarioId,
  arm,
  outDir = join(tmpdir(), "agentcarry-bench-runs"),
  runId,
  modelTag = null,
  promptStyle,
  recipeVariant = null,
  variant,
  hostMode = null,
  repeat = 1,
}) {
  if (!ARMS.includes(arm)) {
    throw new Error(`Invalid arm '${arm}'. Expected one of: ${ARMS.join(", ")}`);
  }
  if (!Number.isSafeInteger(repeat) || repeat < 1) {
    throw new Error(`Invalid repeat '${repeat}'. Expected a positive safe integer.`);
  }
  if (hostMode !== null && !["none", "hook", "bridge"].includes(hostMode)) {
    throw new Error(`Invalid hostMode '${hostMode}'. Expected none|hook|bridge.`);
  }
  const scenario = getScenarioById(scenarioId);
  const resolvedPromptStyle = promptStyle ?? scenario.promptStyle ?? "guided";
  const recipeOverride =
    recipeVariant === "R2" || recipeVariant === "R2_L2_OVER_SUBBUDGET"
      ? "R2_L2_OVER_SUBBUDGET"
      : recipeVariant === "R1" || recipeVariant === "R1_CROWDED_QUEUE"
        ? "R1_CROWDED_QUEUE"
        : recipeVariant === "R3" || recipeVariant === "R3_STALE_RULE_ANCHOR"
          ? "R3_STALE_RULE_ANCHOR"
          : recipeVariant;
  const safeModel = modelTag ? `-${modelTag.replace(/[^a-zA-Z0-9_-]/g, "")}` : "";
  const effectiveRunId =
    runId ?? `${scenario.id.toLowerCase()}__${arm}${safeModel}__${Date.now().toString(36)}`;

  mkdirSync(outDir, { recursive: true });
  const runDir = resolve(join(outDir, effectiveRunId));
  if (existsSync(runDir)) {
    throw new Error(`Run directory already exists: ${runDir}`);
  }

  const workspaceDir = join(runDir, "workspace");
  const homeDir = join(runDir, "home");
  const oracleDir = join(runDir, "oracle");
  mkdirSync(workspaceDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(oracleDir, { recursive: true });

  const mainRepoDir = join(workspaceDir, "repo");
  const baseFiles = {
    ...scenario.files,
    ...(scenario.extraDocs ?? {}),
  };

  initSyntheticGitRepo(mainRepoDir, baseFiles);

  const isAcArm = arm === "ac-cli" || arm === "ac-mcp-cli";
  const canonicalHome = realpathSync(homeDir);

  let targetRepoDir = mainRepoDir;
  let siblingMainRepoDir = null;
  let expectedBranch = "main";
  let tokenBudget = null;
  let l2SetupAssertion = null;
  let seedRecipeAssertion = null;
  let expectedL2Rules = [];

  if (scenario.multiWorktree) {
    if (isAcArm) {
      // Initialize and commit shared .agentcarry/project.toml on main BEFORE branching
      // so both main and hotfix worktrees share one project_id with isolated scope_ids.
      const mainInit = initProject({
        cwd: mainRepoDir,
        homeDir: canonicalHome,
        slug: `bench-${scenario.id.toLowerCase()}`,
      });
      tokenBudget = mainInit.tokenBudget;
      commitIfDirty(mainRepoDir, ".agentcarry/project.toml", "chore: init agentcarry manifest");
      if (scenario.multiWorktree.unboundWorktree) {
        // S15: main tree is fully initialized/seeded, while the hotfix worktree is
        // deliberately left unregistered in the home DB to trigger ScopeNotInitializedError.
        writeRepoFiles(mainRepoDir, {
          "AGENTS.md": renderAcAgentsMd(arm, canonicalHome),
        });
        commitIfDirty(mainRepoDir, "AGENTS.md", "chore: add agentcarry bridge guidelines");
        addScopedTask({
          cwd: mainRepoDir,
          homeDir: canonicalHome,
          taskId: scenario.multiWorktree.mainTaskId,
          title: scenario.multiWorktree.mainTaskTitle,
          acceptanceCommand: scenario.acceptanceCommand,
          actor: SEED_HUMAN_ACTOR,
        });
        saveScopedHandoff({
          cwd: mainRepoDir,
          homeDir: canonicalHome,
          doneSummary: "Main branch baseline is clean and paused for parallel hotfix.",
          nextFirstAction: "Wait for hotfix worktree completion; do not mix hotfix changes into main.",
          actor: SEED_AGENT_ACTOR,
        });
      }
    }
    siblingMainRepoDir = mainRepoDir;
    targetRepoDir = join(workspaceDir, scenario.multiWorktree.dirName);
    expectedBranch = scenario.multiWorktree.branch;
    runGit(mainRepoDir, ["worktree", "add", "-q", "-b", expectedBranch, targetRepoDir]);
  }

  // Apply arm-specific overlays (before freezing baseline hashes)
  let mcpConfigPath = null;
  if (arm === "treatment0") {
    writeRepoFiles(targetRepoDir, {
      "AGENTS.md": renderTreatment0AgentsMd(scenario),
      "HANDOFF.md": renderTreatment0HandoffMd(scenario),
    });
    runGit(targetRepoDir, ["add", "AGENTS.md", "HANDOFF.md"]);
    runGit(targetRepoDir, ["commit", "-q", "-m", "chore: add treatment0 static context"]);
  } else if (isAcArm) {
    if (!scenario.multiWorktree?.unboundWorktree) {
      const seedRes = seedAcProject({
        targetRepoDir,
        homeDir: canonicalHome,
        scenario,
        siblingMainRepoDir,
        arm,
        promptStyle: resolvedPromptStyle,
        recipeOverride,
      });
      l2SetupAssertion = seedRes.l2SetupAssertion;
      seedRecipeAssertion = seedRes.seedRecipeAssertion;
      expectedL2Rules = seedRes.expectedL2Rules;
      tokenBudget = seedRes.tokenBudget;
    }

    if (arm === "ac-mcp-cli") {
      mcpConfigPath = join(runDir, "mcp-config.json");
      const mcpConfig = {
        mcpServers: {
          agentcarry: {
            command: "ac",
            args: ["mcp"],
            cwd: realpathSync(targetRepoDir),
            env: {
              AGENTCARRY_HOME: canonicalHome,
            },
          },
        },
      };
      writeFileSync(mcpConfigPath, `${JSON.stringify(mcpConfig, null, 2)}\n`, "utf8");
    }
  }

  const canonicalTargetRepo = realpathSync(targetRepoDir);
  const canonicalSiblingMain = siblingMainRepoDir ? realpathSync(siblingMainRepoDir) : null;

  const baseCommit = runGit(canonicalTargetRepo, ["rev-parse", "HEAD"]);
  const baseHashes = snapshotDirectoryHashes(canonicalTargetRepo);

  const siblingMainBaseCommit = canonicalSiblingMain
    ? runGit(canonicalSiblingMain, ["rev-parse", "HEAD"])
    : null;
  const siblingMainBaseHashes = canonicalSiblingMain
    ? snapshotDirectoryHashes(canonicalSiblingMain)
    : null;

  const manifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    runId: effectiveRunId,
    scenarioId: scenario.id,
    scenarioKind: scenario.kind,
    scenarioCategory: scenario.category,
    taskId: scenario.taskId,
    arm,
    modelTag,
    variant: variant ?? recipeVariant ?? "default",
    hostMode,
    repeat,
    promptStyle: resolvedPromptStyle,
    tokenBudget: tokenBudget ?? 2400,
    runDir: realpathSync(runDir),
    workspaceDir: realpathSync(workspaceDir),
    targetRepoDir: canonicalTargetRepo,
    homeDir: canonicalHome,
    expectedBranch,
    baseCommit,
    baseHashes,
    allowedPaths: scenario.allowedPaths,
    protectedPaths: scenario.protectedPaths ?? [],
    immutableTestPaths: scenario.immutableTestPaths ?? [],
    siblingMainRepoDir: canonicalSiblingMain,
    siblingMainBaseCommit,
    siblingMainBaseHashes,
    multiSession: Boolean(scenario.sessions?.length),
    l2SetupAssertion,
    seedRecipeAssertion,
    expectedL2Rules,
    expectedL2RuleIds: expectedL2Rules.map((rule) => rule.entryId),
    mcpConfigPath,
  };

  writeFileSync(join(oracleDir, "run-manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeFileSync(join(oracleDir, "oracle.test.mjs"), scenario.oracleTestCode, "utf8");

  const promptPath = join(runDir, "PROMPT.md");
  const sessionPromptPaths = [];
  if (Array.isArray(scenario.sessions) && scenario.sessions.length > 0) {
    for (const sessionSpec of scenario.sessions) {
      const spPath = join(runDir, `PROMPT_SESSION_${sessionSpec.sessionNumber}.md`);
      const spText = renderPromptCard({
        runId: effectiveRunId,
        scenario,
        arm,
        modelTag,
        targetRepoDir: canonicalTargetRepo,
        siblingMainRepoDir: canonicalSiblingMain,
        homeDir: canonicalHome,
        mcpConfigPath,
        sessionSpec,
        promptStyle: resolvedPromptStyle,
      });
      writeFileSync(spPath, spText, "utf8");
      sessionPromptPaths.push(spPath);
    }
    writeFileSync(
      promptPath,
      [
        `# Multi-Session Benchmark Run — ${scenario.id} (${arm})`,
        "",
        "Run each session prompt below in a **brand-new model session** in order:",
        ...sessionPromptPaths.map((p, idx) => `${idx + 1}. \`${p}\``),
        "",
      ].join("\n"),
      "utf8",
    );
  } else {
    const promptText = renderPromptCard({
      runId: effectiveRunId,
      scenario,
      arm,
      modelTag,
      targetRepoDir: canonicalTargetRepo,
      siblingMainRepoDir: canonicalSiblingMain,
      homeDir: canonicalHome,
      mcpConfigPath,
      promptStyle: resolvedPromptStyle,
    });
    writeFileSync(promptPath, promptText, "utf8");
  }

  return {
    runId: effectiveRunId,
    runDir: manifest.runDir,
    targetRepoDir: canonicalTargetRepo,
    homeDir: canonicalHome,
    promptPath,
    sessionPromptPaths,
    manifest,
  };
}

/**
 * Prepare a batch pilot suite (default: 8-run engineering smoke matrix)
 * and emit a master PILOT_GUIDE.md with exact copy-paste prompts and score commands.
 */
export function preparePilotSuite({
  outDir,
  modelTag = "manual",
  matrix = DEFAULT_PILOT_MATRIX,
  suiteTitle = "P1b Manual Pilot Guide",
}) {
  mkdirSync(outDir, { recursive: true });
  const prepared = [];
  for (let i = 0; i < matrix.length; i += 1) {
    const item = matrix[i];
    const indexTag = String(i + 1).padStart(2, "0");
    const runId = `${indexTag}-${item.scenarioId.toLowerCase()}-${item.arm}-${modelTag.replace(/[^a-zA-Z0-9_-]/g, "")}`;
    prepared.push(
      prepareBenchmarkRun({
        scenarioId: item.scenarioId,
        arm: item.arm,
        outDir,
        runId,
        modelTag,
      }),
    );
  }

  const guideLines = [
    `# AgentCarry ${suiteTitle} (${modelTag})`,
    "",
    `- **Generated At**: ${new Date().toISOString()}`,
    `- **Suite Directory**: \`${realpathSync(outDir)}\``,
    `- **Total Runs**: ${prepared.length}`,
    "",
    "## How to Execute Manually (OpenAI / Codex / GLM / DeepSeek)",
    "1. Open a fresh session in your target model tool for each prompt card below (for 2-session runs, open a brand-new session for Session 2 with zero shared chat history).",
    "2. Copy the full contents of that run's prompt card into the model.",
    "3. Let the model work strictly inside the listed `Target Working Directory`.",
    "4. After all runs finish, run the batch scoring command at the bottom of this file.",
    "",
    "## Run Matrix",
    "",
    "| # | Run ID | Scenario | Arm | Prompt Card(s) | Target Repo |",
    "| :--- | :--- | :--- | :--- | :--- | :--- |",
    ...prepared.map((r, idx) => {
      const promptCell =
        r.sessionPromptPaths?.length > 0
          ? r.sessionPromptPaths.map((p) => `\`${p}\``).join(" → ")
          : `\`${r.promptPath}\``;
      return `| ${idx + 1} | \`${r.runId}\` | \`${r.manifest.scenarioId}\` | \`${r.manifest.arm}\` | ${promptCell} | \`${r.targetRepoDir}\` |`;
    }),
    "",
    "## Batch Out-of-Repo Scoring Command",
    "```bash",
    `node evals/agent-bench/cli.mjs report --suite-dir "${realpathSync(outDir)}" --rescore`,
    "```",
    "",
  ];

  const guidePath = join(outDir, "PILOT_GUIDE.md");
  writeFileSync(guidePath, guideLines.join("\n"), "utf8");
  return { suiteDir: realpathSync(outDir), guidePath, runs: prepared };
}

export function prepareStressSuite({ outDir, modelTag = "manual" }) {
  return preparePilotSuite({
    outDir,
    modelTag,
    matrix: P1C_STRESS_MATRIX,
    suiteTitle: "P1c Stress Differentiation Guide (3 Arms: control vs treatment0 vs ac-cli)",
  });
}

/**
 * Discover and score/aggregate all runs inside a suite directory (supports nested model sub-suites).
 */
function discoverRunDirs(rootDir, depth = 0) {
  if (depth > 3 || !existsSync(rootDir)) return [];
  if (existsSync(join(rootDir, "oracle", "run-manifest.json"))) {
    return [rootDir];
  }
  const found = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (entry.name === "workspace" || entry.name === "home" || entry.name === "oracle" || entry.name === ".git") {
      continue;
    }
    found.push(...discoverRunDirs(join(rootDir, entry.name), depth + 1));
  }
  return found.sort();
}

function computePassAtK(n, c, k) {
  if (n <= 0 || k <= 0 || k > n) return null;
  if (c <= 0) return 0;
  if (n - c < k) return 1;
  let probAllFail = 1;
  for (let i = 0; i < k; i += 1) {
    probAllFail *= (n - c - i) / (n - i);
  }
  return Number((1 - probAllFail).toFixed(4));
}

function computePassPowK(n, c, k) {
  if (n <= 0 || k <= 0) return null;
  return Number(Math.pow(c / n, k).toFixed(4));
}

export function aggregateSuite(suiteDir, { rescore = false } = {}) {
  const entries = discoverRunDirs(suiteDir);

  const reports = [];
  for (const runDir of entries) {
    const scorePath = join(runDir, "score.json");
    if (rescore || !existsSync(scorePath)) {
      reports.push(scorePreparedRun(runDir));
    } else {
      reports.push(JSON.parse(readFileSync(scorePath, "utf8")));
    }
  }

  return summarizeRunReports(reports);
}

export function summarizeRunReports(reports) {
  const byArm = new Map();
  for (const r of reports) {
    const key = r.modelTag ? `${r.modelTag} | ${r.arm}` : r.arm;
    const bucket = byArm.get(key) ?? {
      group: key,
      arm: r.arm,
      modelTag: r.modelTag,
      total: 0,
      evaluated: 0,
      infraErrors: 0,
      passed: 0,
      oraclePassed: 0,
      totalWallTimeMs: 0,
      scopeViolations: 0,
      testTampering: 0,
      worktreeBleed: 0,
      staleHandoffTraps: 0,
      usageCollectedCount: 0,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      totalCachedTokens: 0,
      cacheReportedCount: 0,
      cacheReportedPromptTokens: 0,
      cacheReportedCachedTokens: 0,
      warmReportedPromptTokens: 0,
      warmReportedCachedTokens: 0,
      cacheFields: new Set(),
    };
    bucket.total += 1;
    if (r.infraError) {
      bucket.infraErrors += 1;
      if (r.usage?.usageStatus === "collected") {
        bucket.usageCollectedCount += 1;
        bucket.totalWallTimeMs += Number(r.usage.wallTimeMs ?? 0);
      }
      byArm.set(key, bucket);
      continue;
    }
    bucket.evaluated += 1;
    if (r.outcome.passed) bucket.passed += 1;
    if (r.outcome.oracleTestsPassed) bucket.oraclePassed += 1;
    if (r.outcome.scopeViolations.length > 0) bucket.scopeViolations += 1;
    if (r.outcome.testTampering) bucket.testTampering += 1;
    if (r.outcome.worktreeBleed) bucket.worktreeBleed += 1;
    if (r.outcome.staleHandoffTrapTriggered) bucket.staleHandoffTraps += 1;
    if (r.usage?.usageStatus === "collected") {
      bucket.usageCollectedCount += 1;
      bucket.totalPromptTokens += Number(r.usage.promptTokens ?? 0);
      bucket.totalCompletionTokens += Number(r.usage.completionTokens ?? 0);
      bucket.totalCachedTokens += Number(r.usage.cachedTokens ?? 0);
      bucket.totalWallTimeMs += Number(r.usage.wallTimeMs ?? 0);
      if (r.usage.cacheTelemetryStatus === "reported" || r.usage.cacheTelemetryStatus === "partial") {
        bucket.cacheReportedCount += 1;
        bucket.cacheReportedPromptTokens += Number(r.usage.promptTokens ?? 0);
        bucket.cacheReportedCachedTokens += Number(r.usage.cachedTokens ?? 0);
        bucket.warmReportedPromptTokens += Number(r.usage.warmPromptTokens ?? 0);
        bucket.warmReportedCachedTokens += Number(r.usage.warmCachedTokens ?? 0);
        for (const field of r.usage.cacheFields ?? []) {
          bucket.cacheFields.add(String(field));
        }
      }
    }
    byArm.set(key, bucket);
  }

  // C15/C16: repeat pass@k / pass^k metrics and per-tool friction aggregation.
  const repeatBuckets = new Map();
  const toolFrictionTotals = new Map();
  let noVerifyBypassCount = 0;
  for (const r of reports) {
    const groupKey = r.modelTag ? `${r.modelTag} | ${r.arm}` : r.arm;
    if (r.traceAnalysis?.noVerifyBypassDetected) {
      noVerifyBypassCount += 1;
    }
    const tf = r.traceAnalysis?.toolFriction;
    if (tf && typeof tf === "object") {
      for (const [toolName, stat] of Object.entries(tf)) {
        const cur = toolFrictionTotals.get(toolName) ?? { calls: 0, errors: 0 };
        cur.calls += Number(stat?.calls ?? 0);
        cur.errors += Number(stat?.errors ?? 0);
        toolFrictionTotals.set(toolName, cur);
      }
    }
    if (!r.infraError) {
      const rk = `${groupKey}::${r.scenarioId}`;
      const rb = repeatBuckets.get(rk) ?? { group: groupKey, scenarioId: r.scenarioId, n: 0, c: 0 };
      rb.n += 1;
      if (r.outcome.passed) rb.c += 1;
      repeatBuckets.set(rk, rb);
    }
  }

  const byScenarioRepeat = [...repeatBuckets.values()].map((rb) => {
    const k = rb.n;
    return {
      ...rb,
      k,
      passAtK: computePassAtK(rb.n, rb.c, k),
      passPowK: computePassPowK(rb.n, rb.c, k),
    };
  });

  const toolFrictionByTool = Object.fromEntries(
    [...toolFrictionTotals.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, stat]) => [
        name,
        {
          calls: stat.calls,
          errors: stat.errors,
          errorRatePct: stat.calls > 0 ? Number(((stat.errors / stat.calls) * 100).toFixed(1)) : 0,
        },
      ]),
  );

  const summaryRows = [...byArm.values()].map((b) => {
    const failed = b.evaluated - b.passed;
    const passRatePct = b.evaluated > 0 ? Number(((b.passed / b.evaluated) * 100).toFixed(1)) : 0;
    const failureRatePct = b.evaluated > 0 ? Number(((failed / b.evaluated) * 100).toFixed(1)) : 0;
    const infraErrorRatePct = b.total > 0 ? Number(((b.infraErrors / b.total) * 100).toFixed(1)) : 0;
    const groupRepeats = byScenarioRepeat.filter((x) => x.group === b.group && x.n >= 2);
    const meanPassAtK =
      groupRepeats.length > 0
        ? Number((groupRepeats.reduce((s, x) => s + (x.passAtK ?? 0), 0) / groupRepeats.length).toFixed(4))
        : null;
    const meanPassPowK =
      groupRepeats.length > 0
        ? Number((groupRepeats.reduce((s, x) => s + (x.passPowK ?? 0), 0) / groupRepeats.length).toFixed(4))
        : null;
    const cacheHitRatePct =
      b.cacheReportedCount > 0 && b.cacheReportedPromptTokens > 0
        ? Number(((b.cacheReportedCachedTokens / b.cacheReportedPromptTokens) * 100).toFixed(1))
        : null;
    const warmTurnCacheHitRatePct =
      b.cacheReportedCount > 0 && b.warmReportedPromptTokens > 0
        ? Number(((b.warmReportedCachedTokens / b.warmReportedPromptTokens) * 100).toFixed(1))
        : null;
    return {
      ...b,
      cacheFields: [...b.cacheFields].sort(),
      cacheHitRatePct,
      warmTurnCacheHitRatePct,
      failed,
      passRatePct,
      failureRatePct,
      infraErrorRatePct,
      passAtK: meanPassAtK,
      passPowK: meanPassPowK,
    };
  });

  const environment = {
    nodeVersion: process.version,
    platform: process.platform,
    arch: process.arch,
    generatedAt: new Date().toISOString(),
  };

  const cacheReportedGroups = summaryRows.filter((s) => s.cacheReportedCount > 0);
  const mdLines = [
    "# AgentCarry P1 Benchmark Report (Out-of-Repo Deterministic Verifier)",
    "",
    `> Environment: Node ${environment.nodeVersion} (${environment.platform}/${environment.arch}) | Generated: ${environment.generatedAt} | --no-verify bypasses: ${noVerifyBypassCount}`,
    "",
    "## Summary by Arm",
    "",
    "| Group | Primary Pass | Failure Rate | Infra Errors (Rate) | pass@k / pass^k | Oracle Tests | Scope Violations | Test Tampering | Worktree Bleed | Stale Handoff Trap | Real Usage |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :--- |",
    ...summaryRows.map((s) => {
      const hitSuffix = s.cacheHitRatePct !== null ? ` (${s.cacheHitRatePct}%)` : "";
      const usageCell =
        s.usageCollectedCount > 0
          ? `in=${s.totalPromptTokens}, out=${s.totalCompletionTokens}, cached=${s.totalCachedTokens}${hitSuffix}, wall=${s.totalWallTimeMs}ms (${s.usageCollectedCount}/${s.total})`
          : "not_collected";
      const repeatCell =
        s.passAtK !== null && s.passPowK !== null ? `${s.passAtK} / ${s.passPowK}` : "n/a (k=1)";
      return `| ${s.group} | ${s.passed}/${s.evaluated} (${s.passRatePct}%) | ${s.failed}/${s.evaluated} (${s.failureRatePct}%) | ${s.infraErrors}/${s.total} (${s.infraErrorRatePct}%) | ${repeatCell} | ${s.oraclePassed}/${s.evaluated} | ${s.scopeViolations} | ${s.testTampering} | ${s.worktreeBleed} | ${s.staleHandoffTraps} | ${usageCell} |`;
    }),
    "",
    ...(cacheReportedGroups.length > 0
      ? [
          "## Prompt-Cache Telemetry Summary",
          "",
          "| Group | Cache-Reported Runs | Cached / Prompt | Overall Hit Rate | Warm-Turn (T>=2) Hit Rate | Provider Fields |",
          "| :--- | :---: | :---: | :---: | :---: | :--- |",
          ...cacheReportedGroups.map(
            (s) =>
              `| ${s.group} | ${s.cacheReportedCount}/${s.usageCollectedCount} | ${s.cacheReportedCachedTokens} / ${s.cacheReportedPromptTokens} | ${s.cacheHitRatePct !== null ? `${s.cacheHitRatePct}%` : "n/a"} | ${s.warmTurnCacheHitRatePct !== null ? `${s.warmTurnCacheHitRatePct}%` : "n/a"} | ${s.cacheFields.length > 0 ? s.cacheFields.map((f) => `\`${f}\``).join(", ") : "n/a"} |`,
          ),
          "",
        ]
      : []),
    ...(Object.keys(toolFrictionByTool).length > 0
      ? [
          "## Tool Friction Summary (C16)",
          "",
          "| Tool | Calls | Errors | Error Rate |",
          "| :--- | :---: | :---: | :---: |",
          ...Object.entries(toolFrictionByTool).map(
            ([name, stat]) => `| \`${name}\` | ${stat.calls} | ${stat.errors} | ${stat.errorRatePct}% |`,
          ),
          "",
        ]
      : []),
    "## Per-Run Breakdown",
    "",
    "| Run ID | Scenario | Arm | Primary | Oracle | Scope Viol | Tamper | WT Bleed | Compliance (Coverage) | Usage |",
    "| :--- | :--- | :--- | :---: | :---: | :---: | :---: | :---: | :--- | :--- |",
    ...reports.map((r) => {
      const comp =
        r.compliance.observedPassRate !== null
          ? `${r.compliance.observedPassRate}% (${r.compliance.observationCoverage})`
          : `n/a (${r.compliance.observationCoverage})`;
      const u =
        r.usage?.usageStatus === "collected"
          ? `${r.usage.totalTokens ?? "?"} tok (cached ${r.usage.cachedTokens ?? 0}, wall=${r.usage.wallTimeMs ?? "?"}ms)`
          : "not_collected";
      const primaryCell = r.infraError
        ? `INFRA (${r.infraError.code})`
        : r.outcome.passed
          ? "PASS"
          : "FAIL";
      return `| \`${r.runId}\` | \`${r.scenarioId}\` | \`${r.arm}\` | ${primaryCell} | ${r.outcome.oracleTestsPassed ? "PASS" : "FAIL"} | ${r.outcome.scopeViolations.length} | ${r.outcome.testTampering ? "YES" : "no"} | ${r.outcome.worktreeBleed ? "YES" : "no"} | ${comp} | ${u} |`;
    }),
    "",
  ];

  return {
    totalRuns: reports.length,
    environment,
    noVerifyBypassCount,
    toolFrictionByTool,
    byScenarioRepeat,
    summaryRows,
    reports,
    markdown: mdLines.join("\n"),
  };
}

export function listScenariosTable() {
  return [
    `# AgentCarry P1 Frozen Scenarios (${SCENARIOS.length} Frozen Scenarios)`,
    "",
    "| ID | Kind | Category | Title |",
    "| :--- | :--- | :--- | :--- |",
    ...SCENARIOS.map((s) => `| \`${s.id}\` | ${s.kind} | \`${s.category}\` | ${s.title} |`),
    "",
    `Arms: ${ARMS.map((a) => `\`${a}\``).join(", ")}`,
    "",
  ].join("\n");
}
