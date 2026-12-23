import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, it } from "node:test";

import { core, runCli } from "../dist/index.js";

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

function initGitRepo(repoDir: string, branch = "main"): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-b", branch]);
  runGit(repoDir, ["config", "user.email", "test@agentcarry.local"]);
  runGit(repoDir, ["config", "user.name", "AgentCarry Test"]);
  writeFileSync(join(repoDir, "README.md"), "# Test Repo\n", "utf8");
  writeFileSync(join(repoDir, "AGENTS.md"), "# Agent Rules\n", "utf8");
  runGit(repoDir, ["add", "README.md", "AGENTS.md"]);
  runGit(repoDir, ["commit", "-m", "init"]);
}

function captureCli(argv: readonly string[]): {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
} {
  let stdout = "";
  let stderr = "";
  const code = runCli(argv, {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  });
  return { code, stdout, stderr };
}

const HUMAN_ACTOR = {
  actorType: "human" as const,
  actorId: "human:tester",
  sourceOrigin: "test:prime",
};

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("AC-005 ac prime compiler and read-only PROJECT_INDEX.md export", () => {
  it("produces byte-identical static prefix across repeated runs, dynamic mutations, index export, and budget overrides", () => {
    const root = createTempDir("ac-prime-stable-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    initGitRepo(repoDir);

    const init = core.initProject({ cwd: repoDir, homeDir, slug: "cache-demo" });

    const run1 = core.primeScope({ cwd: repoDir, homeDir });
    const run2 = core.primeScope({ cwd: repoDir, homeDir });

    assert.equal(run1.staticPrefix, run2.staticPrefix);
    assert.equal(run1.staticPrefixSha256, run2.staticPrefixSha256);
    assert.equal(run1.fullText, run2.fullText);
    assert.ok(run1.fullText.startsWith(run1.staticPrefix));
    assert.ok(run1.fullText.includes(core.DYNAMIC_BOUNDARY_MARKER));
    assert.ok(run1.dynamicSuffix.includes(core.TRUST_BOUNDARY_NOTICE));
    assert.ok(run1.totalTokens <= run1.tokenBudget);

    // Mutate dynamic scope state (tasks + active handoff) and export PROJECT_INDEX.md.
    const db = core.openNodeSqliteAdapter(init.dbPath);
    try {
      const store = new core.AgentCarryStore(db);
      const t1 = store.createTask({
        projectId: init.projectId,
        scopeId: init.scopeId,
        title: "实现 ac prime 静态前缀与动态尾缀",
        priority: "P0",
        actor: HUMAN_ACTOR,
      });
      store.claimTask({
        projectId: init.projectId,
        scopeId: init.scopeId,
        taskId: t1.record.taskId,
        expectedRevision: t1.record.revision,
        actor: HUMAN_ACTOR,
      });
      store.saveHandoff({
        projectId: init.projectId,
        scopeId: init.scopeId,
        taskId: t1.record.taskId,
        doneSummary: "完成编译器基础实现",
        nextFirstAction: "补充预算裁剪测试与 CLI 验收",
        openQuestions: "无",
        blockers: "",
        actor: HUMAN_ACTOR,
      });
    } finally {
      db.close();
    }

    core.exportProjectIndex({ cwd: repoDir, homeDir });

    const run3 = core.primeScope({ cwd: repoDir, homeDir });
    const run4 = core.primeScope({ cwd: repoDir, homeDir, tokenBudget: 1200 });

    // Static prefix must stay 100% byte-identical to protect LLM Prompt Cache.
    assert.equal(run3.staticPrefix, run1.staticPrefix);
    assert.equal(run3.staticPrefixSha256, run1.staticPrefixSha256);
    assert.equal(run4.staticPrefix, run1.staticPrefix);
    assert.equal(run4.staticPrefixSha256, run1.staticPrefixSha256);
    assert.notEqual(run3.dynamicSuffix, run1.dynamicSuffix);
    assert.match(run3.dynamicSuffix, /完成编译器基础实现/);
    assert.match(run3.dynamicSuffix, /实现 ac prime 静态前缀与动态尾缀/);
  });

  it("deterministically prunes lower-priority bilingual items to fit tight budget and rejects redline over-budget", () => {
    const root = createTempDir("ac-prime-budget-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    initGitRepo(repoDir);

    const init = core.initProject({ cwd: repoDir, homeDir, slug: "budget-demo" });
    const db = core.openNodeSqliteAdapter(init.dbPath);
    try {
      const store = new core.AgentCarryStore(db);

      const tInProg = store.createTask({
        taskId: "task_p0_active",
        projectId: init.projectId,
        scopeId: init.scopeId,
        title: "核心高优任务：确保静态前缀稳定且不突破预算",
        priority: "P0",
        actor: HUMAN_ACTOR,
      });
      store.claimTask({
        projectId: init.projectId,
        scopeId: init.scopeId,
        taskId: tInProg.record.taskId,
        expectedRevision: tInProg.record.revision,
        actor: HUMAN_ACTOR,
      });

      store.createTask({
        taskId: "task_p1_ready",
        projectId: init.projectId,
        scopeId: init.scopeId,
        title: "中优待办任务：补充大量中文描述以触发保守非 ASCII 权重计算并测试裁剪确定性",
        priority: "P1",
        actor: HUMAN_ACTOR,
      });

      const tSusp = store.createTask({
        taskId: "task_p3_suspended",
        projectId: init.projectId,
        scopeId: init.scopeId,
        title: "低优挂起任务：等待外部评审确认之后再继续推进长周期重构计划与历史迁移脚本",
        priority: "P3",
        actor: HUMAN_ACTOR,
      });
      store.updateTask({
        projectId: init.projectId,
        scopeId: init.scopeId,
        taskId: tSusp.record.taskId,
        expectedRevision: tSusp.record.revision,
        status: "suspended",
        resumeTrigger: "收到外部接口变更通知",
        actor: HUMAN_ACTOR,
      });

      const tArchived = store.createTask({
        taskId: "task_archived_hidden",
        projectId: init.projectId,
        scopeId: init.scopeId,
        title: "已归档任务绝不应出现在热区",
        priority: "P0",
        actor: HUMAN_ACTOR,
      });
      store.cancelTask({
        projectId: init.projectId,
        scopeId: init.scopeId,
        taskId: tArchived.record.taskId,
        expectedRevision: tArchived.record.revision,
        reason: "archived fixture task",
        actor: HUMAN_ACTOR,
      });

      store.saveHandoff({
        handoffId: "hoff_main",
        projectId: init.projectId,
        scopeId: init.scopeId,
        taskId: "task_p0_active",
        doneSummary: "已完成核心编译器骨架",
        nextFirstAction: "执行确定性预算裁剪验证",
        actor: HUMAN_ACTOR,
      });
    } finally {
      db.close();
    }

    // Full run excludes archived tasks and fits comfortably within default 2400 budget.
    const full = core.primeScope({ cwd: repoDir, homeDir });
    assert.equal(full.prunedItems.length, 0);
    assert.ok(!full.fullText.includes("task_archived_hidden"));
    assert.equal(
      full.includedItems.map((i) => i.itemId).join(","),
      // M2: recovery_snapshot sits between protected items and ready/suspended tasks.
      "hoff_main,task_p0_active,recovery_snapshot,task_p1_ready,task_p3_suspended",
    );

    // Choose a tight budget above the redline floor but below full dynamic output.
    const tightBudget = full.totalTokens - 120;
    const prunedRun1 = core.primeScope({ cwd: repoDir, homeDir, tokenBudget: tightBudget });
    const prunedRun2 = core.primeScope({ cwd: repoDir, homeDir, tokenBudget: tightBudget });

    assert.equal(prunedRun1.fullText, prunedRun2.fullText);
    assert.deepEqual(prunedRun1.includedItems, prunedRun2.includedItems);
    assert.deepEqual(prunedRun1.prunedItems, prunedRun2.prunedItems);
    assert.ok(prunedRun1.prunedItems.length >= 1);
    assert.ok(prunedRun1.totalTokens <= tightBudget);
    assert.equal(
      core.estimateBilingualTokens(prunedRun1.fullText),
      prunedRun1.totalTokens,
    );
    // Highest priority items survive while lowest priority suspended task is pruned first.
    assert.ok(prunedRun1.includedItems.some((item) => item.itemId === "hoff_main"));
    assert.ok(prunedRun1.prunedItems.some((item) => item.itemId === "task_p3_suspended"));

    // Redline over-budget must fail explicitly instead of silently truncating governance rules.
    assert.throws(
      () => core.primeScope({ cwd: repoDir, homeDir, tokenBudget: 80 }),
      (error: unknown) =>
        error instanceof core.PrimeBudgetExceededError &&
        error.code === "PRIME_REDLINE_OVER_BUDGET" &&
        error.requiredTokens > 80,
    );

    // Tight budget that fits skeleton + notice but drops active_handoff surfaces explicit warning (GLM M6).
    const skeletonOnly = core.compilePrimeContext({
      project: {
        projectId: init.projectId,
        workspaceId: "local-default",
        slug: "budget-demo",
        canonicalRootPath: repoDir,
        state: "ACTIVE",
        tokenBudget: 2400,
        revision: 1,
        schemaVersion: core.SCHEMA_VERSION,
        contentHash: "h",
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
      },
      scope: {
        scopeId: init.scopeId,
        workspaceId: "local-default",
        projectId: init.projectId,
        cloneInstanceId: init.cloneInstanceId,
        worktreeInstanceId: init.worktreeInstanceId,
        cloneRootPath: init.cloneRootPath,
        worktreePath: init.worktreePath,
        gitRef: init.gitRef,
        revision: 1,
        schemaVersion: core.SCHEMA_VERSION,
        contentHash: "h",
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
      },
      tasks: [],
      staticRoutes: core.discoverStaticRoutePointers(repoDir),
    });
    const handoffDropBudget = skeletonOnly.totalTokens + 35;
    const dropped = core.primeScope({ cwd: repoDir, homeDir, tokenBudget: handoffDropBudget });
    assert.equal(dropped.activeHandoffDropped, true);
    assert.match(dropped.dynamicSuffix, /ACTIVE HANDOFF DROPPED/);
    assert.ok(dropped.totalTokens <= handoffDropBudget);
  });

  it("enforces strict worktree scope isolation in ac prime and rejects cross-scope inputs", () => {
    const root = createTempDir("ac-prime-isolation-");
    const mainRepo = join(root, "repo-main");
    const wtRepo = join(root, "repo-wt");
    const homeDir = join(root, "home");
    initGitRepo(mainRepo, "main");
    const mainInit = core.initProject({ cwd: mainRepo, homeDir, slug: "iso-demo" });
    runGit(mainRepo, ["add", ".agentcarry/project.toml"]);
    runGit(mainRepo, ["commit", "-m", "add agentcarry manifest"]);
    runGit(mainRepo, ["worktree", "add", "-b", "feat/wt", wtRepo]);

    const wtInit = core.initProject({ cwd: wtRepo, homeDir });
    assert.equal(mainInit.projectId, wtInit.projectId);
    assert.notEqual(mainInit.scopeId, wtInit.scopeId);

    const db = core.openNodeSqliteAdapter(mainInit.dbPath);
    try {
      const store = new core.AgentCarryStore(db);
      store.createTask({
        taskId: "task_main_only",
        projectId: mainInit.projectId,
        scopeId: mainInit.scopeId,
        title: "MAIN_SCOPE_SECRET_TASK",
        priority: "P0",
        actor: HUMAN_ACTOR,
      });
      store.createTask({
        taskId: "task_wt_only",
        projectId: wtInit.projectId,
        scopeId: wtInit.scopeId,
        title: "WT_SCOPE_ONLY_TASK",
        priority: "P0",
        actor: HUMAN_ACTOR,
      });

      const project = store.getProject(mainInit.projectId)!;
      const mainScope = store.getScope(mainInit.projectId, mainInit.scopeId)!;
      const wtTasks = store.listTasks(wtInit.projectId, wtInit.scopeId);
      assert.throws(
        () =>
          core.compilePrimeContext({
            project,
            scope: mainScope,
            tasks: wtTasks,
          }),
        core.ScopeMismatchError,
      );
    } finally {
      db.close();
    }

    const mainPrime = core.primeScope({ cwd: mainRepo, homeDir });
    const wtPrime = core.primeScope({ cwd: wtRepo, homeDir });

    assert.match(mainPrime.dynamicSuffix, /MAIN_SCOPE_SECRET_TASK/);
    assert.doesNotMatch(mainPrime.fullText, /WT_SCOPE_ONLY_TASK/);
    assert.match(wtPrime.dynamicSuffix, /WT_SCOPE_ONLY_TASK/);
    assert.doesNotMatch(wtPrime.fullText, /MAIN_SCOPE_SECRET_TASK/);
  });

  it("exports one-way PROJECT_INDEX.md, preserves CRLF on clean updates, refuses manual edits without overwriting, and never reverse-syncs SQLite", () => {
    const root = createTempDir("ac-export-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    initGitRepo(repoDir);

    const init = core.initProject({ cwd: repoDir, homeDir, slug: "export-demo" });
    const indexPath = join(realpathSync.native(repoDir), core.getProjectIndexRelativePath());

    // 1. Initial creation
    const created = core.exportProjectIndex({ cwd: repoDir, homeDir });
    assert.equal(created.action, "created");
    assert.equal(created.targetPath, indexPath);
    const firstContent = readFileSync(indexPath, "utf8");
    assert.match(firstContent, /^<!-- agentcarry:generated format=1 /);
    assert.match(firstContent, /AUTO-GENERATED READ-ONLY SNAPSHOT/);

    // 2. Unchanged re-export
    const unchanged = core.exportProjectIndex({ cwd: repoDir, homeDir });
    assert.equal(unchanged.action, "unchanged");
    assert.equal(unchanged.bytesWritten, 0);

    // 3. CRLF line endings on unmodified generated file are preserved on legitimate DB-driven update
    writeFileSync(indexPath, firstContent.replace(/\n/g, "\r\n"), "utf8");
    const db = core.openNodeSqliteAdapter(init.dbPath);
    let eventCountBeforeManualEdit = 0;
    try {
      const store = new core.AgentCarryStore(db);
      store.createTask({
        taskId: "task_exported_1",
        projectId: init.projectId,
        scopeId: init.scopeId,
        title: "Verify one-way export update",
        priority: "P1",
        actor: HUMAN_ACTOR,
      });
      eventCountBeforeManualEdit = store.listAuditEvents(init.projectId).length;
    } finally {
      db.close();
    }

    const updated = core.exportProjectIndex({ cwd: repoDir, homeDir });
    assert.equal(updated.action, "updated");
    const updatedRaw = readFileSync(indexPath, "utf8");
    assert.ok(updatedRaw.includes("\r\n"), "Should preserve CRLF EOL of unmodified generated file");
    assert.match(updatedRaw, /Verify one-way export update/);

    // 4. Manual edit must be refused with diff preview and NEVER overwritten
    const manuallyEdited = `${updatedRaw}\r\n## Human Added Notes\r\nDo not clobber me!\r\n`;
    writeFileSync(indexPath, manuallyEdited, "utf8");

    assert.throws(
      () => core.exportProjectIndex({ cwd: repoDir, homeDir }),
      (error: unknown) =>
        error instanceof core.ExportManualEditConflictError &&
        error.code === "EXPORT_MANUAL_EDIT_CONFLICT" &&
        error.reason === "CONTENT_HASH_MISMATCH" &&
        error.diffPreview.includes("Do not clobber me!"),
    );
    assert.equal(readFileSync(indexPath, "utf8"), manuallyEdited);

    // 5. Running ac prime after manual Markdown edit must NEVER reverse-sync into SQLite
    const primeAfterEdit = core.primeScope({ cwd: repoDir, homeDir });
    assert.doesNotMatch(primeAfterEdit.fullText, /Do not clobber me!/);
    const dbCheck = core.openNodeSqliteAdapter(init.dbPath, { readOnly: true });
    try {
      const store = new core.AgentCarryStore(dbCheck);
      assert.equal(store.listAuditEvents(init.projectId).length, eventCountBeforeManualEdit);
    } finally {
      dbCheck.close();
    }
  });

  it("refuses unmanaged files, UTF-16 BOM, symlinks, and concurrent TOCTOU swap on export", () => {
    const root = createTempDir("ac-export-safety-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    const outsideFile = join(root, "outside-secret.md");
    writeFileSync(outsideFile, "OUTSIDE_CONTENT\n", "utf8");
    initGitRepo(repoDir);

    const init = core.initProject({ cwd: repoDir, homeDir, slug: "safety-demo" });
    const indexPath = join(repoDir, core.getProjectIndexRelativePath());

    // Unmanaged file without generated header
    writeFileSync(indexPath, "# Hand-written index\n", "utf8");
    assert.throws(
      () => core.exportProjectIndex({ cwd: repoDir, homeDir }),
      (error: unknown) =>
        error instanceof core.ExportManualEditConflictError &&
        error.reason === "MISSING_GENERATED_HEADER",
    );
    assert.equal(readFileSync(indexPath, "utf8"), "# Hand-written index\n");

    // UTF-16 LE BOM file
    writeFileSync(indexPath, Buffer.from([0xff, 0xfe, 0x23, 0x00, 0x20, 0x00]));
    assert.throws(
      () => core.exportProjectIndex({ cwd: repoDir, homeDir }),
      (error: unknown) =>
        error instanceof core.ExportManualEditConflictError &&
        error.reason === "UNSUPPORTED_BOM",
    );

    // UTF-8 BOM file must also be rejected instead of silently stripped (GLM L1)
    const utf8BomBytes = Buffer.concat([
      Buffer.from([0xef, 0xbb, 0xbf]),
      Buffer.from("# UTF-8 BOM file\n", "utf8"),
    ]);
    writeFileSync(indexPath, utf8BomBytes);
    assert.throws(
      () => core.exportProjectIndex({ cwd: repoDir, homeDir }),
      (error: unknown) =>
        error instanceof core.ExportManualEditConflictError &&
        error.reason === "UNSUPPORTED_BOM",
    );
    assert.equal(readFileSync(indexPath).equals(utf8BomBytes), true);

    // Symlink escaping worktree root
    rmSync(indexPath);
    symlinkSync(outsideFile, indexPath);
    assert.throws(
      () => core.exportProjectIndex({ cwd: repoDir, homeDir }),
      core.PathEscapeError,
    );
    assert.equal(readFileSync(outsideFile, "utf8"), "OUTSIDE_CONTENT\n");

    // Concurrent TOCTOU swap (inode replacement) between verification and atomic replace
    rmSync(indexPath);
    core.exportProjectIndex({ cwd: repoDir, homeDir });
    const db = core.openNodeSqliteAdapter(init.dbPath);
    try {
      const store = new core.AgentCarryStore(db);
      store.createTask({
        taskId: "task_trigger_update",
        projectId: init.projectId,
        scopeId: init.scopeId,
        title: "Trigger update for TOCTOU test",
        priority: "P1",
        actor: HUMAN_ACTOR,
      });
    } finally {
      db.close();
    }

    assert.throws(
      () =>
        core.exportProjectIndex({
          cwd: repoDir,
          homeDir,
          onBeforeReplaceForTest: () => {
            rmSync(indexPath);
            writeFileSync(indexPath, "# User swapped file mid-flight\n", "utf8");
          },
        }),
      (error: unknown) =>
        error instanceof core.UnsafeFileError &&
        error.code === "TARGET_MODIFIED_CONCURRENTLY",
    );
    assert.equal(readFileSync(indexPath, "utf8"), "# User swapped file mid-flight\n");

    // Same-inode in-place edit (appendFileSync) between verify and rename (Codex High #1 + GLM M3)
    rmSync(indexPath);
    core.exportProjectIndex({ cwd: repoDir, homeDir });
    const db2 = core.openNodeSqliteAdapter(init.dbPath);
    try {
      const store = new core.AgentCarryStore(db2);
      store.createTask({
        taskId: "task_trigger_inplace_toctou",
        projectId: init.projectId,
        scopeId: init.scopeId,
        title: "Trigger second update for same-inode TOCTOU test",
        priority: "P1",
        actor: HUMAN_ACTOR,
      });
    } finally {
      db2.close();
    }

    const appendedMarker = "\n<!-- IN-PLACE USER EDIT -->\n";
    assert.throws(
      () =>
        core.exportProjectIndex({
          cwd: repoDir,
          homeDir,
          onBeforeReplaceForTest: () => {
            appendFileSync(indexPath, appendedMarker, "utf8");
          },
        }),
      (error: unknown) =>
        error instanceof core.UnsafeFileError &&
        error.code === "TARGET_MODIFIED_CONCURRENTLY",
    );
    assert.ok(readFileSync(indexPath, "utf8").endsWith(appendedMarker));
  });

  it("supports ac prime and ac export-index via CLI with JSON output and proper exit codes", () => {
    const root = createTempDir("ac-prime-cli-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    initGitRepo(repoDir);

    const helpPrime = captureCli(["prime", "--help"]);
    assert.equal(helpPrime.code, 0);
    assert.match(helpPrime.stdout, /Usage: ac prime/);

    const helpExport = captureCli(["export-index", "--help"]);
    assert.equal(helpExport.code, 0);
    assert.match(helpExport.stdout, /Usage: ac export-index/);

    // Uninitialized repo returns exit code 1
    const uninitPrime = captureCli(["prime", "--cwd", repoDir, "--home", homeDir]);
    assert.equal(uninitPrime.code, 1);
    assert.match(uninitPrime.stderr, /Run "ac init" first/);

    // Invalid budget returns exit code 2
    const badBudget = captureCli(["prime", "--cwd", repoDir, "--home", homeDir, "--budget", "abc"]);
    assert.equal(badBudget.code, 2);

    // Initialize, prime with --export-index --json, then verify manual edit fails CLI export-index
    const initRes = captureCli(["init", "--cwd", repoDir, "--home", homeDir, "--slug", "cli-demo"]);
    assert.equal(initRes.code, 0);

    const primeRes = captureCli([
      "prime",
      "--cwd",
      repoDir,
      "--home",
      homeDir,
      "--export-index",
      "--json",
    ]);
    assert.equal(primeRes.code, 0);
    const parsed = JSON.parse(primeRes.stdout) as {
      readonly slug: string;
      readonly staticPrefixSha256: string;
      readonly exportIndex: { readonly action: string; readonly targetPath: string };
    };
    assert.equal(parsed.slug, "cli-demo");
    assert.equal(parsed.staticPrefixSha256.length, 64);
    assert.equal(parsed.exportIndex.action, "created");

    // Redline over-budget fails with exit code 1
    const overBudget = captureCli(["prime", "--cwd", repoDir, "--home", homeDir, "--budget", "10"]);
    assert.equal(overBudget.code, 1);
    assert.match(overBudget.stderr, /Cannot compile prime context within budget 10/);

    // Manual edit blocks ac export-index with exit code 1
    writeFileSync(parsed.exportIndex.targetPath, "# manual overwrite\n", "utf8");
    const conflictRes = captureCli(["export-index", "--cwd", repoDir, "--home", homeDir]);
    assert.equal(conflictRes.code, 1);
    assert.match(conflictRes.stderr, /Refusing to overwrite manually modified/);

    // ac prime --export-index still emits compiled prime stdout even when export conflicts (GLM L2)
    const primeConflict = captureCli([
      "prime",
      "--cwd",
      repoDir,
      "--home",
      homeDir,
      "--export-index",
    ]);
    assert.equal(primeConflict.code, 1);
    assert.match(primeConflict.stdout, /# AgentCarry Prime Context/);
    assert.match(primeConflict.stderr, /ac prime --export-index conflict/);
  });
});
