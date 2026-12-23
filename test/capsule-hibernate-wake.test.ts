import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  CORE_MIGRATIONS,
  SCHEMA_VERSION,
  WakeDriftBlockedError,
  addScopedTask,
  distillScopedMemory,
  exportProjectIndex,
  hibernateScopedProject,
  initProject,
  inspectStaleProjectIndexExports,
  openNodeSqliteAdapter,
  resolveBoundScope,
  runDoctor,
  runMigrations,
  saveScopedHandoff,
  wakeScopedProject,
  type ActorContext,
} from "../dist/core/index.js";

const HUMAN_ACTOR: ActorContext = {
  actorType: "human",
  actorId: "human:tester",
  sourceOrigin: "test:ac009",
};

const CLI_ACTOR: ActorContext = {
  actorType: "cli_unverified",
  actorId: "cli:tester",
  sourceOrigin: "cli:ac009",
};

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initGitRepo(repoDir: string, initialFile = "README.md", content = "# Demo\n"): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "AC009 Tester"]);
  runGit(repoDir, ["config", "user.email", "ac009@example.local"]);
  writeFileSync(join(repoDir, initialFile), content, "utf8");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-q", "-m", "chore: initial commit"]);
}

function createCliBuffer(): { io: CliIo; out: () => string; err: () => string } {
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
    },
    out: () => stdout,
    err: () => stderr,
  };
}

describe("AC-009: project hibernate/wake cold-start capsules, stale cross-worktree export detection & multi-project zero-bleed", () => {
  it("upgrades v4 DB cleanly to v5, supports hibernate -> supersede -> wake lifecycle, and blocks secret persistence", () => {
    const root = createTempDir("agentcarry-ac009-v5-");
    try {
      const dbPath = join(root, "state.db");
      const db = openNodeSqliteAdapter(dbPath);
      try {
        const v4Res = runMigrations(
          db,
          CORE_MIGRATIONS.filter((m) => m.version <= 4),
        );
        assert.deepEqual(v4Res.appliedVersions, [1, 2, 3, 4]);

        const v5Res = runMigrations(db);
        assert.deepEqual(v5Res.appliedVersions, [5, 6, 7, 8, 9, 10]);
        assert.equal(v5Res.currentVersion, SCHEMA_VERSION);
        assert.equal(SCHEMA_VERSION, 10);

        const store = new AgentCarryStore(db);
        store.registerProject({
          projectId: "proj_cap",
          slug: "cap-demo",
          canonicalRootPath: root,
          actor: HUMAN_ACTOR,
        });
        store.registerScope({
          scopeId: "scope_main",
          projectId: "proj_cap",
          cloneInstanceId: "clone_1",
          worktreeInstanceId: "wt_1",
          cloneRootPath: root,
          worktreePath: root,
          gitRef: "refs/heads/main",
          actor: HUMAN_ACTOR,
        });

        // Secret write-gate blocks high-confidence secrets before any capsule/event row is written.
        const fakeSecret = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
        assert.throws(
          () =>
            store.hibernateProject({
              projectId: "proj_cap",
              scopeId: "scope_main",
              reason: `leak ${fakeSecret}`,
              gitRef: "refs/heads/main",
              gitHeadSha: "abc123456789",
              gitDirtyCount: 0,
              summaryText: "Valid summary",
              actor: CLI_ACTOR,
            }),
          /SECRET_DETECTED|high-confidence secret/i,
        );
        assert.equal(store.getProject("proj_cap")?.state, "ACTIVE");
        assert.equal(store.listCapsules("proj_cap").length, 0);

        // First hibernate creates active capsule and transitions project to HIBERNATED.
        const first = store.hibernateProject({
          projectId: "proj_cap",
          scopeId: "scope_main",
          reason: "Switching to urgent incident",
          resumeCondition: "After incident postmortem",
          gitRef: "refs/heads/main",
          gitHeadSha: "111111111111",
          gitDirtyCount: 0,
          readyTaskIds: ["T-1"],
          summaryText: "Hibernated cleanly before T-1",
          actor: CLI_ACTOR,
          idempotencyKey: "hib-1",
        });
        assert.equal(first.replayed, false);
        assert.equal(first.record.state, "active");
        assert.equal(store.getProject("proj_cap")?.state, "HIBERNATED");

        // Idempotent replay returns exact same capsule without duplicating rows.
        const replay = store.hibernateProject({
          projectId: "proj_cap",
          scopeId: "scope_main",
          reason: "Switching to urgent incident",
          resumeCondition: "After incident postmortem",
          gitRef: "refs/heads/main",
          gitHeadSha: "111111111111",
          gitDirtyCount: 0,
          readyTaskIds: ["T-1"],
          summaryText: "Hibernated cleanly before T-1",
          actor: CLI_ACTOR,
          idempotencyKey: "hib-1",
        });
        assert.equal(replay.replayed, true);
        assert.equal(replay.record.capsuleId, first.record.capsuleId);

        // Second hibernate supersedes prior active capsule instead of silently overwriting.
        const second = store.hibernateProject({
          projectId: "proj_cap",
          scopeId: "scope_main",
          reason: "Updated pause note",
          gitRef: "refs/heads/main",
          gitHeadSha: "222222222222",
          gitDirtyCount: 1,
          summaryText: "Updated capsule snapshot",
          actor: CLI_ACTOR,
        });
        assert.equal(second.record.state, "active");
        const allCaps = store.listCapsules("proj_cap");
        assert.equal(allCaps.length, 2);
        assert.equal(
          allCaps.find((c) => c.capsuleId === first.record.capsuleId)?.state,
          "superseded",
        );

        // Wake restores project to ACTIVE and marks active capsule woken.
        const woke = store.wakeProject({
          projectId: "proj_cap",
          scopeId: "scope_main",
          note: "Resuming work",
          actor: CLI_ACTOR,
        });
        assert.equal(woke.record.alreadyActive, false);
        assert.equal(woke.record.project.state, "ACTIVE");
        assert.equal(woke.record.capsule?.state, "woken");
        assert.ok(woke.record.capsule?.wokenAt);

        // Second wake is a safe noop returning alreadyActive=true.
        const wakeAgain = store.wakeProject({
          projectId: "proj_cap",
          scopeId: "scope_main",
          actor: CLI_ACTOR,
        });
        assert.equal(wakeAgain.record.alreadyActive, true);
        assert.equal(wakeAgain.record.project.state, "ACTIVE");

        // Append-only trigger on audit_events remains intact after v5 upgrade.
        assert.throws(
          () => db.run("DELETE FROM audit_events WHERE project_id = ?", ["proj_cap"]),
          /audit_events is append-only/,
        );
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("detects stale cross-worktree PROJECT_INDEX.md exports without overwriting and reports Git drift on wake", () => {
    const root = createTempDir("agentcarry-ac009-worktree-");
    const homeDir = join(root, "home");
    const mainRepo = join(root, "repo-main");
    const wtRepo = join(root, "repo-wt-feature");
    try {
      initGitRepo(mainRepo);
      initProject({ cwd: mainRepo, homeDir, slug: "wt-demo" });
      runGit(mainRepo, ["add", ".agentcarry/project.toml"]);
      runGit(mainRepo, ["commit", "-q", "-m", "chore: commit manifest"]);

      // Create second worktree and register its scope + export PROJECT_INDEX.md in both worktrees.
      runGit(mainRepo, ["worktree", "add", "-q", "-b", "feature/wt", wtRepo]);
      initProject({ cwd: wtRepo, homeDir });

      const mainExport = exportProjectIndex({ cwd: mainRepo, homeDir });
      const wtExport = exportProjectIndex({ cwd: wtRepo, homeDir });
      assert.equal(mainExport.action, "created");
      assert.equal(wtExport.action, "created");
      const wtOriginalBytes = readFileSync(wtExport.targetPath, "utf8");

      // Both exports start fresh.
      const freshReport = inspectStaleProjectIndexExports({ cwd: mainRepo, homeDir });
      assert.equal(freshReport.totalScopes, 2);
      assert.equal(freshReport.staleCount, 0);
      assert.equal(freshReport.conflictCount, 0);

      // Hibernating from main bumps project.revision -> both worktrees' PROJECT_INDEX.md become stale.
      const hib = hibernateScopedProject({
        cwd: mainRepo,
        homeDir,
        reason: "End of day pause",
        resumeCondition: "Resume feature/wt review",
        actor: CLI_ACTOR,
      });
      assert.equal(hib.project.state, "HIBERNATED");
      assert.equal(hib.exportStaleness.totalScopes, 2);
      assert.equal(hib.exportStaleness.staleCount, 2);
      assert.ok(
        hib.exportStaleness.items.some(
          (item) => !item.isCurrentScope && item.status === "stale" && item.reason === "SOURCE_REV_STALE",
        ),
      );
      // Read-only guarantee: secondary worktree file was NEVER silently modified.
      assert.equal(readFileSync(wtExport.targetPath, "utf8"), wtOriginalBytes);

      // Introduce Git HEAD + dirty working tree drift before waking.
      writeFileSync(join(mainRepo, "post-hib.txt"), "committed while hibernated\n", "utf8");
      runGit(mainRepo, ["add", "post-hib.txt"]);
      runGit(mainRepo, ["commit", "-q", "-m", "feat: external commit during hibernation"]);
      writeFileSync(join(mainRepo, "dirty.tmp"), "uncommitted\n", "utf8");

      // [VERIFY-03] Strict wake drift gate: refusing silent wake when HEAD moved since hibernation.
      assert.throws(
        () =>
          wakeScopedProject({
            cwd: mainRepo,
            homeDir,
            note: "Silent wake should be blocked",
            actor: CLI_ACTOR,
          }),
        (err: unknown) =>
          err instanceof WakeDriftBlockedError &&
          err.code === "WAKE_HEAD_DRIFT_BLOCKED" &&
          err.message.includes("--allow-drift"),
      );

      // CLI `ac wake` without --allow-drift also fails closed and leaves project HIBERNATED.
      const blockedWakeBuf = createCliBuffer();
      assert.equal(
        runCli(["wake", "--cwd", mainRepo, "--home", homeDir], blockedWakeBuf.io),
        1,
      );
      assert.match(blockedWakeBuf.err(), /--allow-drift/);

      // Explicit acknowledgement (`allowHeadDrift: true`) allows waking and reports drift warnings.
      const wake = wakeScopedProject({
        cwd: mainRepo,
        homeDir,
        note: "Back next morning",
        allowHeadDrift: true,
        actor: CLI_ACTOR,
      });
      assert.equal(wake.project.state, "ACTIVE");
      assert.equal(wake.capsule?.state, "woken");
      assert.equal(wake.drift.gitHeadChanged, true);
      assert.equal(wake.drift.driftAcknowledged, true);
      assert.equal(wake.drift.dirtyCountDelta > 0, true);
      assert.ok(wake.drift.warnings.some((w) => w.includes("Git HEAD changed")));
      assert.ok(wake.drift.warnings.some((w) => w.includes("PROJECT_INDEX.md export(s) are stale")));
      assert.ok(wake.prime?.fullText.includes("project_state: ACTIVE"));

      // CLI `--allow-drift` end-to-end check on a second hibernate -> HEAD move -> wake cycle.
      const hib2 = hibernateScopedProject({
        cwd: mainRepo,
        homeDir,
        reason: "Second pause",
        actor: CLI_ACTOR,
      });
      assert.equal(hib2.project.state, "HIBERNATED");
      writeFileSync(join(mainRepo, "post-hib-2.txt"), "second move\n", "utf8");
      runGit(mainRepo, ["add", "post-hib-2.txt"]);
      runGit(mainRepo, ["commit", "-q", "-m", "feat: second commit during hibernation"]);
      const allowWakeBuf = createCliBuffer();
      assert.equal(
        runCli(
          ["wake", "--allow-drift", "--no-prime", "--cwd", mainRepo, "--home", homeDir, "--json"],
          allowWakeBuf.io,
        ),
        0,
        allowWakeBuf.err(),
      );
      const allowWakeJson = JSON.parse(allowWakeBuf.out()) as {
        project: { state: string };
        drift: { gitHeadChanged: boolean; driftAcknowledged: boolean };
      };
      assert.equal(allowWakeJson.project.state, "ACTIVE");
      assert.equal(allowWakeJson.drift.gitHeadChanged, true);
      assert.equal(allowWakeJson.drift.driftAcknowledged, true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("enforces strict multi-project zero-bleed across hibernate/wake cycles and CLI round-trip", () => {
    const root = createTempDir("agentcarry-ac009-multirepo-");
    const homeDir = join(root, "home");
    const alphaDir = join(root, "proj-alpha");
    const betaDir = join(root, "proj-beta");
    try {
      initGitRepo(alphaDir, "alpha.txt", "alpha-only\n");
      initGitRepo(betaDir, "beta.txt", "beta-only\n");

      const alphaInit = initProject({ cwd: alphaDir, homeDir, slug: "proj-alpha" });
      const betaInit = initProject({ cwd: betaDir, homeDir, slug: "proj-beta" });
      assert.notEqual(alphaInit.projectId, betaInit.projectId);

      saveScopedHandoff({
        cwd: alphaDir,
        homeDir,
        doneSummary: "ALPHA_MARKER_DONE: finished alpha parser",
        nextFirstAction: "ALPHA_MARKER_NEXT: wire alpha CLI",
        actor: CLI_ACTOR,
      });
      saveScopedHandoff({
        cwd: betaDir,
        homeDir,
        doneSummary: "BETA_MARKER_DONE: finished beta renderer",
        nextFirstAction: "BETA_MARKER_NEXT: optimize beta cache",
        actor: CLI_ACTOR,
      });

      // Hibernate proj-alpha via CLI.
      const hibBuf = createCliBuffer();
      assert.equal(
        runCli(
          [
            "hibernate",
            "--cwd",
            alphaDir,
            "--home",
            homeDir,
            "--reason",
            "ALPHA_PAUSE_REASON",
            "--resume-condition",
            "ALPHA_RESUME_TRIGGER",
            "--json",
          ],
          hibBuf.io,
        ),
        0,
        hibBuf.err(),
      );
      const hibJson = JSON.parse(hibBuf.out()) as {
        project: { projectId: string; state: string };
        capsule: { summaryText: string };
      };
      assert.equal(hibJson.project.projectId, alphaInit.projectId);
      assert.equal(hibJson.project.state, "HIBERNATED");
      assert.ok(hibJson.capsule.summaryText.includes("ALPHA_MARKER_NEXT"));
      assert.equal(hibJson.capsule.summaryText.includes("BETA_MARKER"), false);

      // proj-beta remains ACTIVE and unaffected with zero bleed from proj-alpha.
      const betaPrimeBuf = createCliBuffer();
      assert.equal(
        runCli(["prime", "--cwd", betaDir, "--home", homeDir], betaPrimeBuf.io),
        0,
        betaPrimeBuf.err(),
      );
      assert.ok(betaPrimeBuf.out().includes("project_state: ACTIVE"));
      assert.ok(betaPrimeBuf.out().includes("BETA_MARKER_NEXT"));
      assert.equal(betaPrimeBuf.out().includes("ALPHA_MARKER"), false);
      assert.equal(betaPrimeBuf.out().includes("ALPHA_PAUSE_REASON"), false);

      // Wake proj-alpha via CLI and verify exact restoration with zero bleed from proj-beta.
      const wakeBuf = createCliBuffer();
      assert.equal(
        runCli(["wake", "--cwd", alphaDir, "--home", homeDir, "--json"], wakeBuf.io),
        0,
        wakeBuf.err(),
      );
      const wakeJson = JSON.parse(wakeBuf.out()) as {
        project: { projectId: string; state: string };
        capsule: { state: string; reason: string };
        prime: { fullText: string };
      };
      assert.equal(wakeJson.project.projectId, alphaInit.projectId);
      assert.equal(wakeJson.project.state, "ACTIVE");
      assert.equal(wakeJson.capsule.state, "woken");
      assert.equal(wakeJson.capsule.reason, "ALPHA_PAUSE_REASON");
      assert.ok(wakeJson.prime.fullText.includes("ALPHA_MARKER_NEXT"));
      assert.equal(wakeJson.prime.fullText.includes("BETA_MARKER"), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("handles v4 legacy DB read-only preservation (DELETE journal), auto-migration on hibernate, branch-switch staleness, git mv dirty count, and post-commit retry", () => {
    const root = createTempDir("agentcarry-ac009-audit-");
    const homeDir = join(root, "home");
    const repoDir = join(root, "repo");
    try {
      initGitRepo(repoDir);
      const initRes = initProject({ cwd: repoDir, homeDir, slug: "v4-compat" });
      runGit(repoDir, ["add", ".agentcarry/project.toml"]);
      runGit(repoDir, ["commit", "-q", "-m", "chore: manifest"]);

      // Downgrade DB back to genuine v4 schema + DELETE journal mode to simulate Phase 1 upgrade.
      const bound = resolveBoundScope({ cwd: repoDir, homeDir });
      const setupDb = openNodeSqliteAdapter(bound.dbPath);
      try {
        setupDb.exec("DROP TABLE IF EXISTS capsules;");
        setupDb.exec("DELETE FROM schema_migrations WHERE version >= 5;");
        setupDb.exec("PRAGMA journal_mode = DELETE;");
      } finally {
        setupDb.close();
      }

      // Read-only operations must succeed on v4 DB without flipping journal_mode to WAL.
      const docReport = runDoctor({ cwd: repoDir, homeDir, skipDefaultGlobalConfigs: true });
      assert.equal(docReport.initialized, true);
      const stalePre = inspectStaleProjectIndexExports({ cwd: repoDir, homeDir });
      assert.equal(stalePre.totalScopes, 1);
      const dryDistill = distillScopedMemory({ cwd: repoDir, homeDir, dryRun: true, actor: CLI_ACTOR });
      assert.equal(dryDistill.dryRun, true);

      const verifyDb = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      try {
        const mode = verifyDb.get<{ journal_mode: string }>("PRAGMA journal_mode;");
        assert.equal(mode?.journal_mode.toLowerCase(), "delete");
      } finally {
        verifyDb.close();
      }

      // Write path auto-runs Migration v5 cleanly and replays idempotently even after new tasks are added.
      const hib1 = hibernateScopedProject({
        cwd: repoDir,
        homeDir,
        reason: "Retry test",
        idempotencyKey: "hib-retry-key-1",
        actor: CLI_ACTOR,
      });
      assert.equal(hib1.replayed, false);
      assert.equal(hib1.project.state, "HIBERNATED");
      addScopedTask({
        cwd: repoDir,
        homeDir,
        taskId: "T-AFTER-HIB",
        title: "Added after hibernate",
        actor: CLI_ACTOR,
      });
      const hibReplay = hibernateScopedProject({
        cwd: repoDir,
        homeDir,
        reason: "Retry test",
        idempotencyKey: "hib-retry-key-1",
        actor: CLI_ACTOR,
      });
      assert.equal(hibReplay.replayed, true);
      assert.equal(hibReplay.capsule.capsuleId, hib1.capsule.capsuleId);

      // Single `git mv` must count as 1 dirty file (not 2).
      runGit(repoDir, ["mv", "README.md", "README_MOVED.md"]);
      const wokeMv = wakeScopedProject({ cwd: repoDir, homeDir, actor: CLI_ACTOR });
      assert.equal(wokeMv.drift.currentGitDirtyCount, 1);
      runGit(repoDir, ["mv", "README_MOVED.md", "README.md"]);

      // Switching branches in the same worktree must NOT cause permanent false-positive SCOPE_MISMATCH.
      runGit(repoDir, ["checkout", "-q", "-b", "feat/second"]);
      initProject({ cwd: repoDir, homeDir });
      exportProjectIndex({ cwd: repoDir, homeDir });
      const branchReport = inspectStaleProjectIndexExports({ cwd: repoDir, homeDir });
      assert.equal(branchReport.staleCount, 0);
      assert.equal(branchReport.items.length, 1);
      assert.equal(branchReport.items[0]?.status, "fresh");
      assert.equal(initRes.projectId, branchReport.projectId);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
