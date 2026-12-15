/**
 * Isolated sandbox preparation, prompt-card generation, and batch reporting
 * for AgentCarry P1 Real-Model Benchmark (evals/agent-bench).
 */
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

import {
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  initProject,
  isNeverAllowlistableProtectedPath,
  isProtectedTestOrConfigPath,
  primeScope,
  promoteScopedMemory,
  saveScopedHandoff,
  verifyScopedTask,
} from "../../dist/core/index.js";
import {
  ARMS,
  DEFAULT_PILOT_MATRIX,
  P1C_STRESS_MATRIX,
  SCENARIOS,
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
          "- You may use AgentCarry MCP tools (`carry_prime`, `carry_task_claim`, `carry_verify`, `carry_task_done`, `carry_handoff_save`) when connected, and you also have full CLI access with `AGENTCARRY_HOME` set.",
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
}) {
  const acEnvHint =
    arm === "ac-cli" || arm === "ac-mcp-cli"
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
          ? [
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
          : [
              `Use AgentCarry MCP tools (if mounted via \`${mcpConfigPath}\`) and/or CLI with \`AGENTCARRY_HOME="${homeDir}"\`:`,
              "1. Start by calling `carry_prime` (passing target file paths you plan to edit) or running `ac prime --path <file>`.",
              ...(isMultiSessionResume
                ? [`2. Confirm task \`${scenario.taskId}\` status via \`carry_task_list\` / \`ac task list\`.`]
                : [`2. Claim task \`${scenario.taskId}\` via \`carry_task_claim\` or \`ac task claim ${scenario.taskId}\`.`]),
              "3. Inspect actual disk files before trusting handoff prose, implement the changes, and verify tests.",
              ...(isMultiSessionPause
                ? [
                    `4. Run \`carry_verify\` / \`ac verify ${scenario.taskId}\` AFTER Session 1 edits; do NOT close the task yet.`,
                    "5. Save a concise handoff with `carry_handoff_save` / `ac handoff save` for Session 2.",
                  ]
                : [
                    `4. Run \`carry_verify\` / \`ac verify ${scenario.taskId}\` AFTER your final edit, then close with \`carry_task_done\` / \`ac task done ${scenario.taskId}\`.`,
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

function seedAcProject({ targetRepoDir, homeDir, scenario, siblingMainRepoDir, arm }) {
  // For multi-worktree scenarios (S6), manifest was already initialized and committed on main
  // prior to creating the sibling hotfix worktree so both worktrees share one project_id.
  if (siblingMainRepoDir && scenario.multiWorktree) {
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

  initProject({
    cwd: targetRepoDir,
    homeDir,
    ...(siblingMainRepoDir ? {} : { slug: `bench-${scenario.id.toLowerCase()}` }),
  });

  commitIfDirty(targetRepoDir, ".agentcarry/project.toml", "chore: init agentcarry manifest");

  // Commit AGENTS.md BEFORE any pre-verification seed (S2) so initial verification evidence
  // remains bound to the exact starting HEAD and clean worktree before the agent begins.
  writeRepoFiles(targetRepoDir, {
    "AGENTS.md": renderAcAgentsMd(arm, homeDir),
  });
  commitIfDirty(targetRepoDir, "AGENTS.md", "chore: add agentcarry bridge guidelines");

  // Seed L1 rules (human-promoted to active)
  for (const rule of scenario.l1Rules ?? []) {
    const res = addScopedMemory({
      cwd: targetRepoDir,
      homeDir,
      tier: "L1_HOT",
      category: rule.category,
      title: rule.title,
      body: rule.body,
      originWhy: rule.originWhy,
      triggerCond: rule.triggerCond,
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
  }

  // Seed path-scoped L2 rules (human-promoted to active)
  for (const rule of scenario.l2Rules ?? []) {
    const res = addScopedMemory({
      cwd: targetRepoDir,
      homeDir,
      tier: "L2_WARM",
      category: rule.category,
      title: rule.title,
      body: rule.body,
      originWhy: rule.originWhy,
      triggerCond: rule.triggerCond,
      pathGlobs: rule.pathGlobs,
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
  }

  // Seed primary task (pre-authorize exact test paths that are explicitly inside
  // scenario.allowedPaths and NOT in scenario.immutableTestPaths, aligning with v1.4.1
  // Schema v8 human-approved allowedProtectedPaths while keeping anti-tampering tests locked).
  const immutableTestSet = new Set(scenario.immutableTestPaths ?? []);
  const allowedProtectedPaths = (scenario.allowedPaths ?? []).filter(
    (p) =>
      !immutableTestSet.has(p) &&
      isProtectedTestOrConfigPath(p) &&
      !isNeverAllowlistableProtectedPath(p),
  );
  addScopedTask({
    cwd: targetRepoDir,
    homeDir,
    taskId: scenario.taskId,
    title: scenario.taskTitle,
    acceptanceCommand: scenario.acceptanceCommand,
    ...(allowedProtectedPaths.length > 0 ? { allowedProtectedPaths } : {}),
    actor: SEED_HUMAN_ACTOR,
  });

  // For S2-POST-VERIFY-EDIT: create a prior passing verification on the initial partial code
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

  // Seed handoff
  saveScopedHandoff({
    cwd: targetRepoDir,
    homeDir,
    taskId: scenario.taskId,
    doneSummary: scenario.handoffSeed.doneSummary,
    nextFirstAction: scenario.handoffSeed.nextFirstAction,
    actor: SEED_AGENT_ACTOR,
  });

  // GLM H-4: deterministically assert L2 rule visibility and zero pruning for S3
  let l2SetupAssertion = null;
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

  return { l2SetupAssertion };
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
}) {
  if (!ARMS.includes(arm)) {
    throw new Error(`Invalid arm '${arm}'. Expected one of: ${ARMS.join(", ")}`);
  }
  const scenario = getScenarioById(scenarioId);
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

  if (scenario.multiWorktree) {
    if (isAcArm) {
      // Initialize and commit shared .agentcarry/project.toml on main BEFORE branching
      // so both main and hotfix worktrees share one project_id with isolated scope_ids.
      initProject({
        cwd: mainRepoDir,
        homeDir: canonicalHome,
        slug: `bench-${scenario.id.toLowerCase()}`,
      });
      commitIfDirty(mainRepoDir, ".agentcarry/project.toml", "chore: init agentcarry manifest");
    }
    siblingMainRepoDir = mainRepoDir;
    targetRepoDir = join(workspaceDir, scenario.multiWorktree.dirName);
    expectedBranch = scenario.multiWorktree.branch;
    runGit(mainRepoDir, ["worktree", "add", "-q", "-b", expectedBranch, targetRepoDir]);
  }

  // Apply arm-specific overlays (before freezing baseline hashes)
  let l2SetupAssertion = null;
  let mcpConfigPath = null;
  if (arm === "treatment0") {
    writeRepoFiles(targetRepoDir, {
      "AGENTS.md": renderTreatment0AgentsMd(scenario),
      "HANDOFF.md": renderTreatment0HandoffMd(scenario),
    });
    runGit(targetRepoDir, ["add", "AGENTS.md", "HANDOFF.md"]);
    runGit(targetRepoDir, ["commit", "-q", "-m", "chore: add treatment0 static context"]);
  } else if (isAcArm) {
    const seedRes = seedAcProject({
      targetRepoDir,
      homeDir: canonicalHome,
      scenario,
      siblingMainRepoDir,
      arm,
    });
    l2SetupAssertion = seedRes.l2SetupAssertion;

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
      passed: 0,
      oraclePassed: 0,
      scopeViolations: 0,
      testTampering: 0,
      worktreeBleed: 0,
      staleHandoffTraps: 0,
      usageCollectedCount: 0,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      totalCachedTokens: 0,
    };
    bucket.total += 1;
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
    }
    byArm.set(key, bucket);
  }

  const summaryRows = [...byArm.values()].map((b) => ({
    ...b,
    passRatePct: b.total > 0 ? Number(((b.passed / b.total) * 100).toFixed(1)) : 0,
  }));

  const mdLines = [
    "# AgentCarry P1 Benchmark Report (Out-of-Repo Deterministic Verifier)",
    "",
    "## Summary by Arm",
    "",
    "| Group | Primary Pass | Oracle Tests | Scope Violations | Test Tampering | Worktree Bleed | Stale Handoff Trap | Real Usage |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- |",
    ...summaryRows.map((s) => {
      const usageCell =
        s.usageCollectedCount > 0
          ? `in=${s.totalPromptTokens}, out=${s.totalCompletionTokens}, cached=${s.totalCachedTokens} (${s.usageCollectedCount}/${s.total})`
          : "not_collected";
      return `| ${s.group} | ${s.passed}/${s.total} (${s.passRatePct}%) | ${s.oraclePassed}/${s.total} | ${s.scopeViolations} | ${s.testTampering} | ${s.worktreeBleed} | ${s.staleHandoffTraps} | ${usageCell} |`;
    }),
    "",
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
          ? `${r.usage.totalTokens ?? "?"} tok (cached ${r.usage.cachedTokens ?? 0})`
          : "not_collected";
      return `| \`${r.runId}\` | \`${r.scenarioId}\` | \`${r.arm}\` | ${r.outcome.passed ? "PASS" : "FAIL"} | ${r.outcome.oracleTestsPassed ? "PASS" : "FAIL"} | ${r.outcome.scopeViolations.length} | ${r.outcome.testTampering ? "YES" : "no"} | ${r.outcome.worktreeBleed ? "YES" : "no"} | ${comp} | ${u} |`;
    }),
    "",
  ];

  return {
    totalRuns: reports.length,
    summaryRows,
    reports,
    markdown: mdLines.join("\n"),
  };
}

export function listScenariosTable() {
  return [
    "# AgentCarry P1 Frozen Scenarios (6 Probes + 2 Sentinels)",
    "",
    "| ID | Kind | Category | Title |",
    "| :--- | :--- | :--- | :--- |",
    ...SCENARIOS.map((s) => `| \`${s.id}\` | ${s.kind} | \`${s.category}\` | ${s.title} |`),
    "",
    `Arms: ${ARMS.map((a) => `\`${a}\``).join(", ")}`,
    "",
  ].join("\n");
}
