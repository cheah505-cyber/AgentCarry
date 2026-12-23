import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  CORE_MIGRATIONS,
  SCHEMA_VERSION,
  TRUST_BOUNDARY_NOTICE,
  addScopedTask,
  cancelScopedTask,
  claimScopedTask,
  discoverStaticRoutePointers,
  estimatePrimeBaseOverheadTokens,
  initProject,
  listProjectTasksAcrossRefs,
  openNodeSqliteAdapter,
  primeScope,
  recordScopedRecoveryCheckpoint,
  resolveBoundScope,
  runMigrations,
  saveScopedHandoff,
  verifyScopedTask,
  type ActorContext,
  type ProjectRecord,
  type ScopeRecord,
} from "../dist/core/index.js";
import {
  compilePrimeWithDeltaFingerprint,
  handleClaudeCheckpointHook,
  parseClaudeCheckpointInput,
  renderClaudeCodeHookConfig,
} from "../dist/adapters/index.js";
import { buildSanitizedGitEnv } from "../dist/core/scope/git-scope.js";
import {
  inspectClaudeHookJsonMerge,
  inspectClaudeHookJsonUninstall,
} from "../dist/adapters/setup-merge.js";

const CLI_ACTOR: ActorContext = {
  actorType: "cli_unverified",
  actorId: "cli:m2-tester",
  sourceOrigin: "test:v160-m2",
};
const HOOK_ACTOR: ActorContext = {
  actorType: "system_hook",
  actorId: "hook:claude-code",
  sourceOrigin: "hook:claude:Stop",
};
const HUMAN_ACTOR: ActorContext = {
  actorType: "human",
  actorId: "human:m2-tester",
  sourceOrigin: "test:v160-m2-human",
};

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "AC M2 Tester"]);
  runGit(repoDir, ["config", "user.email", "m2@example.local"]);
  writeFileSync(join(repoDir, "README.md"), "# M2\n", "utf8");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-q", "-m", "chore: init"]);
}

interface Fixture {
  readonly repoDir: string;
  readonly homeDir: string;
  readonly init: ReturnType<typeof initProject>;
}

function makeFixture(slug: string): Fixture {
  const repoDir = createTempDir("ac-m2-repo-");
  const homeDir = createTempDir("ac-m2-home-");
  initGitRepo(repoDir);
  const init = initProject({ cwd: repoDir, homeDir, slug });
  // Commit the manifest so `ac verify` never sees a dirty protected .agentcarry path.
  runGit(repoDir, ["add", ".agentcarry"]);
  runGit(repoDir, ["commit", "-q", "-m", "chore: agentcarry manifest"]);
  return { repoDir, homeDir, init };
}

function cleanupFixture(fixture: Fixture): void {
  rmSync(fixture.repoDir, { recursive: true, force: true });
  rmSync(fixture.homeDir, { recursive: true, force: true });
}

function createCliIo(stdinText?: string): {
  readonly io: CliIo;
  readonly out: () => string;
  readonly err: () => string;
} {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    stdout: (s: string) => {
      stdout += s;
    },
    stderr: (s: string) => {
      stderr += s;
    },
    ...(stdinText !== undefined ? { stdinText } : {}),
  };
  return { io, out: () => stdout, err: () => stderr };
}

function checkpointAuditCount(dbPath: string): number {
  const db = openNodeSqliteAdapter(dbPath, { readOnly: true });
  try {
    const row = db.get<{ n: number }>(
      "SELECT COUNT(*) AS n FROM audit_events WHERE entity_type = 'checkpoint'",
    );
    return Number(row?.n ?? 0);
  } finally {
    db.close();
  }
}

describe("v1.6.0 M2 deterministic interrupt recovery", () => {
  it("1. schema v10: fresh init lands at v10 with recovery_checkpoints table and append-only audit triggers", () => {
    const fixture = makeFixture("m2-schema-fresh-");
    try {
      assert.equal(SCHEMA_VERSION, 10);
      const db = openNodeSqliteAdapter(fixture.init.dbPath, { readOnly: true });
      try {
        const versions = db
          .all<{ version: number }>("SELECT version FROM schema_migrations ORDER BY version")
          .map((r) => Number(r.version));
        assert.deepEqual(versions, Array.from({ length: 10 }, (_, i) => i + 1));
        const table = db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='recovery_checkpoints'");
        assert.ok(table, "recovery_checkpoints table must exist");
        const triggers = db
          .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='audit_events' ORDER BY name")
          .map((r) => r.name);
        assert.deepEqual(triggers, ["trg_audit_events_no_delete", "trg_audit_events_no_update"]);
      } finally {
        db.close();
      }
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("2. schema v9 -> v10 upgrade preserves audit rows, restores triggers, admits checkpoint events, blocks tampering", () => {
    const fixture = makeFixture("m2-schema-upgrade-");
    try {
      const legacyPath = join(fixture.homeDir, "projects", `${fixture.init.projectId}`, "state-v9.db");
      // Rebuild a true legacy v9 database by replaying migrations 1..9 into a fresh file.
      const legacy = openNodeSqliteAdapter(legacyPath);
      try {
        runMigrations(legacy, CORE_MIGRATIONS.filter((m) => m.version <= 9));
        const preNow = "2026-12-20T00:00:00.000Z";
        legacy.run(
          `INSERT INTO projects (project_id, slug, canonical_root_path, content_hash, created_at, updated_at)
           VALUES (?, 'm2legacy', ?, 'h', ?, ?)`,
          [fixture.init.projectId, fixture.repoDir, preNow, preNow],
        );
        legacy.run(
          `INSERT INTO scopes (scope_id, project_id, clone_instance_id, worktree_instance_id,
             clone_root_path, worktree_path, git_ref, content_hash, created_at, updated_at)
           VALUES ('scope_m2legacy', ?, 'cl_x', 'wt_x', ?, ?, 'refs/heads/main', 'h', ?, ?)`,
          [fixture.init.projectId, fixture.repoDir, fixture.repoDir, preNow, preNow],
        );
        legacy.run(
          `INSERT INTO audit_events (
             event_id, workspace_id, project_id, scope_id, entity_type, entity_id, entity_revision,
             event_type, actor_type, actor_id, source_origin, schema_version, payload_json, content_hash, created_at
           ) VALUES ('evt_v9_hist', 'local-default', ?, 'scope_m2legacy', 'project', ?, 1,
             'project.registered', 'human', 'human:legacy', 'test:v9', 9, '{"v":9}', 'hist_hash', ?)`,
          [fixture.init.projectId, fixture.init.projectId, preNow],
        );
      } finally {
        legacy.close();
      }
      const upgraded = openNodeSqliteAdapter(legacyPath);
      try {
        const res = runMigrations(upgraded);
        assert.deepEqual(res.appliedVersions, [10]);
        assert.equal(res.currentVersion, 10);
        // Historical v9 audit row must survive v10 12-step rebuild byte-for-byte.
        const hist = upgraded.get<{ event_id: string; schema_version: number; payload_json: string }>(
          "SELECT event_id, schema_version, payload_json FROM audit_events WHERE event_id = 'evt_v9_hist'",
        );
        assert.equal(hist?.event_id, "evt_v9_hist");
        assert.equal(hist?.schema_version, 9);
        assert.equal(hist?.payload_json, '{"v":9}');
        // Checkpoint entity events are writable and audited on the migrated DB.
        const store = new AgentCarryStore(upgraded);
        const saved = store.saveRecoveryCheckpoint({
          projectId: fixture.init.projectId,
          scopeId: "scope_m2legacy",
          triggerSource: "claude_stop",
          gitRef: "refs/heads/main",
          gitHeadSha: "a".repeat(40),
          dirtyCount: 0,
          worktreeFingerprint: "b".repeat(64),
          stagedDiffDigest: "c".repeat(64),
          actor: HOOK_ACTOR,
          throttleMs: 0,
        });
        assert.equal(saved.written, true);
        const evt = upgraded.get<{ entity_type: string; event_type: string }>(
          "SELECT entity_type, event_type FROM audit_events WHERE entity_type = 'checkpoint' ORDER BY seq DESC LIMIT 1",
        );
        assert.equal(evt?.entity_type, "checkpoint");
        assert.equal(evt?.event_type, "checkpoint.recorded");
        assert.throws(
          () => upgraded.run("UPDATE audit_events SET payload_json = '{}' WHERE seq = 1"),
          /append-only/,
          "audit_events UPDATE must be blocked by trigger after v10 rebuild",
        );
        assert.throws(
          () => upgraded.run("DELETE FROM audit_events WHERE seq = 1"),
          /append-only/,
        );
      } finally {
        upgraded.close();
      }
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("3. ac prime on an initialized v10 DB stays byte-identical (zero writes, zero migrations)", () => {
    const fixture = makeFixture("m2-readonly-prime-");
    try {
      addScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, title: "T1", actor: CLI_ACTOR });
      const before = readFileSync(fixture.init.dbPath);
      const prime = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      const after = readFileSync(fixture.init.dbPath);
      assert.equal(after.equals(before), true, "ac prime must not write the DB");
      assert.ok(prime.fullText.includes("### Recovery Snapshot (Read-Only)"));
      assert.equal(prime.recovery?.freshness, "UNKNOWN", "scope with zero checkpoints must report UNKNOWN, never FRESH");
      assert.match(prime.fullText, /- freshness: UNKNOWN \(no_checkpoint\)/);
      assert.equal(prime.includedItems.some((i) => i.section === "recovery_snapshot"), true);
      const ro = openNodeSqliteAdapter(fixture.init.dbPath, { readOnly: true });
      try {
        const versions = ro
          .all<{ version: number }>("SELECT version FROM schema_migrations ORDER BY version")
          .map((r) => Number(r.version));
        assert.equal(versions[versions.length - 1], 10);
      } finally {
        ro.close();
      }
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("4. FRESH snapshot: three-column view renders after TRUST_BOUNDARY_NOTICE with stable staticPrefixSha256", () => {
    const fixture = makeFixture("m2-fresh-");
    try {
      addScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, title: "T1", actor: CLI_ACTOR });
      claimScopedTask({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        taskId: (listScopedTaskId(fixture)),
        actor: CLI_ACTOR,
      });
      const prime = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.ok(prime.fullText.includes("### Recovery Snapshot (Read-Only)"));
      const suffix = prime.dynamicSuffix;
      const trustIdx = suffix.indexOf(TRUST_BOUNDARY_NOTICE);
      const recoveryIdx = suffix.indexOf("### Recovery Snapshot (Read-Only)");
      const inProgressIdx = suffix.indexOf("### In-Progress Tasks");
      assert.ok(trustIdx >= 0 && recoveryIdx > trustIdx, "recovery snapshot must follow trust boundary");
      assert.ok(inProgressIdx < 0 || recoveryIdx < inProgressIdx, "recovery snapshot must precede task sections");
      assert.match(suffix, /- freshness: FRESH/);
      assert.match(suffix, /- previously_stated: handoff=-; checkpoint=task_claim \(head=[0-9a-f]{12}, dirty=\d+, fp=[0-9a-f]{12}\)/);
      assert.match(suffix, /- currently_provable: ref=refs\/heads\/main; head=[0-9a-f]{12}; dirty=\d+/);
      assert.match(suffix, /- unknown: /);

      const hash1 = prime.staticPrefixSha256;
      // A further hook checkpoint write + a worktree mutation must never move the static prefix.
      handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "Stop", throttleMs: 0 },
      );
      writeFileSync(join(fixture.repoDir, "dirty.txt"), "work in progress\n", "utf8");
      const prime2 = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.equal(prime2.staticPrefixSha256, hash1, "staticPrefixSha256 must stay byte-stable across checkpoint writes and STALE flips");
      assert.match(prime2.fullText, /- freshness: STALE \(/);
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("5. core DoD 1: same dirty file content edit with unchanged HEAD and dirty count reports STALE (content_fingerprint_changed)", () => {
    const fixture = makeFixture("m2-dod1-");
    try {
      const taskId = "task_dod1";
      addScopedTask({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        taskId,
        title: "DoD1",
        actor: CLI_ACTOR,
      });
      // Dirty the tree BEFORE the claim checkpoint so the snapshot pins this exact content.
      writeFileSync(join(fixture.repoDir, "dirty.txt"), "version A\n", "utf8");
      claimScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId, actor: CLI_ACTOR });
      const fresh = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.ok(fresh.fullText.includes("- freshness: FRESH"), "identical tree must be FRESH");

      // Same file, same dirty count (1), same HEAD — different bytes.
      writeFileSync(join(fixture.repoDir, "dirty.txt"), "version B — edited\n", "utf8");
      const stale = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.match(stale.fullText, /- freshness: STALE \(content_fingerprint_changed\)/);
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("6. core DoD 2: same-name branch rebuild reports STALE (branch_recreated)", () => {
    const fixture = makeFixture("m2-dod2-");
    try {
      runGit(fixture.repoDir, ["checkout", "-q", "-b", "feat/x"]);
      runGit(fixture.repoDir, ["commit", "-q", "--allow-empty", "-m", "feat x work"]);
      initProject({ cwd: fixture.repoDir, homeDir: fixture.homeDir, slug: "m2-dod2" });
      const taskId = "task_dod2";
      addScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId, title: "DoD2", actor: CLI_ACTOR });
      claimScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId, actor: CLI_ACTOR });
      const onBranch = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.ok(onBranch.fullText.includes("- freshness: FRESH"));

      runGit(fixture.repoDir, ["checkout", "-q", "main"]);
      runGit(fixture.repoDir, ["branch", "-D", "feat/x"]);
      runGit(fixture.repoDir, ["checkout", "-q", "-b", "feat/x"]);
      const stale = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.match(stale.fullText, /- freshness: STALE \(branch_recreated/);

      // Same-HEAD same-name branch recreation (branch deleted & recreated at exact prior HEAD commit)
      // must STILL report STALE (branch_recreated) via reflog birth/count lineage.
      const featHead = runGit(fixture.repoDir, ["rev-parse", "HEAD"]);
      runGit(fixture.repoDir, ["commit", "-q", "--allow-empty", "-m", "second feat commit"]);
      const secondHead = runGit(fixture.repoDir, ["rev-parse", "HEAD"]);
      assert.notEqual(secondHead, featHead);
      handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "Stop", throttleMs: 0 },
      );
      assert.equal(primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir }).recovery?.freshness, "FRESH");
      runGit(fixture.repoDir, ["checkout", "-q", "main"]);
      runGit(fixture.repoDir, ["branch", "-D", "feat/x"]);
      runGit(fixture.repoDir, ["checkout", "-q", "-b", "feat/x", secondHead]);
      const sameHeadRecreated = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.equal(sameHeadRecreated.recovery?.liveGitHeadSha, secondHead);
      assert.equal(sameHeadRecreated.recovery?.freshness, "STALE");
      assert.ok(sameHeadRecreated.recovery?.staleReasons.includes("branch_recreated"));
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("7. core DoD 3: kill -9 with no handoff still yields three-column STALE view; handoffs and project state untouched", () => {
    const fixture = makeFixture("m2-dod3-");
    try {
      const taskId = "task_dod3";
      addScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId, title: "DoD3", actor: CLI_ACTOR });
      claimScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId, actor: CLI_ACTOR });
      const hookIo = createCliIo("{}");
      const code = runCli(
        ["hook", "claude-checkpoint", "--event", "PreCompact", "--cwd", fixture.repoDir, "--home", fixture.homeDir],
        hookIo.io,
      );
      assert.equal(code, 0);
      assert.equal(hookIo.out(), '{"continue":true,"suppressOutput":true}\n');

      // Simulated hard interrupt: process dies; new session runs ac prime after file change.
      writeFileSync(join(fixture.repoDir, "crash-edit.txt"), "edited after crash\n", "utf8");
      const prime = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.match(prime.fullText, /### Recovery Snapshot \(Read-Only\)/);
      assert.match(prime.fullText, /- previously_stated: handoff=-; checkpoint=(task_claim|claude_pre_compact)/);
      assert.match(prime.fullText, /- freshness: STALE \((dirty_count_changed|content_fingerprint_changed)/);
      assert.match(prime.fullText, /- currently_provable: .*in_progress=\[task_dod3\]/);

      const db = openNodeSqliteAdapter(fixture.init.dbPath, { readOnly: true });
      try {
        const handoffs = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM handoffs");
        assert.equal(Number(handoffs?.n ?? 0), 0, "recovery must never write handoffs");
        const capsules = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM capsules");
        assert.equal(Number(capsules?.n ?? 0), 0, "recovery must never write capsules");
        const state = db.get<{ state: string }>("SELECT state FROM projects WHERE project_id = ?", [
          fixture.init.projectId,
        ]);
        assert.equal(state?.state, "ACTIVE", "project must never be auto-hibernated");
      } finally {
        db.close();
      }
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("8. budget pressure: tiny budget prunes recovery_snapshot before handoff and in-progress tasks", () => {
    const fixture = makeFixture("m2-budget-");
    try {
      const taskId = "task_budget";
      addScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId, title: "Budget", actor: CLI_ACTOR });
      claimScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId, actor: CLI_ACTOR });
      saveScopedHandoff({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        taskId,
        doneSummary: "Handoff body must survive tiny budgets.",
        nextFirstAction: "Continue the work.",
        actor: CLI_ACTOR,
      });
      const full = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      const protectedTokens = full.includedItems
        .filter((i) => i.section === "active_handoff" || i.section === "in_progress_task")
        .reduce((sum, i) => sum + i.estimatedTokens, 0);
      const { project, scope } = loadProjectScope(fixture);
      const baseOverhead = estimatePrimeBaseOverheadTokens({
        project,
        scope,
        staticRoutes: discoverStaticRoutePointers(fixture.repoDir),
      });
      const prime = primeScope({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        // Slack covers the compact pruning notice itself but is far below the ~100-token
        // recovery snapshot, so recovery degrades while protected items survive.
        tokenBudget: baseOverhead + protectedTokens + 16,
      });
      assert.equal(prime.includedItems.some((i) => i.section === "active_handoff"), true, "handoff must never be evicted by recovery snapshot");
      assert.equal(prime.includedItems.some((i) => i.section === "in_progress_task"), true, "in-progress task must never be evicted");
      const prunedRecovery = prime.prunedItems.find((i) => i.section === "recovery_snapshot");
      assert.ok(prunedRecovery, "recovery snapshot must degrade gracefully under budget pressure");
      assert.ok(!prime.fullText.includes("### Recovery Snapshot (Read-Only)"));
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("9. ac task list --all-refs aggregates same-project scopes read-only with zero cross-project leakage", () => {
    const projA = makeFixture("m2-refs-a-");
    const projB = makeFixture("m2-refs-b-");
    try {
      addScopedTask({ cwd: projA.repoDir, homeDir: projA.homeDir, taskId: "task_a_main", title: "A main", actor: CLI_ACTOR });
      runGit(projA.repoDir, ["checkout", "-q", "-b", "dev"]);
      initProject({ cwd: projA.repoDir, homeDir: projA.homeDir, slug: "m2-refs-a" });
      addScopedTask({ cwd: projA.repoDir, homeDir: projA.homeDir, taskId: "task_a_dev", title: "A dev", actor: CLI_ACTOR });
      claimScopedTask({ cwd: projA.repoDir, homeDir: projA.homeDir, taskId: "task_a_dev", actor: CLI_ACTOR });
      addScopedTask({ cwd: projB.repoDir, homeDir: projB.homeDir, taskId: "task_b", title: "B other project", actor: CLI_ACTOR });

      const before = readFileSync(projA.init.dbPath);
      const result = listProjectTasksAcrossRefs({ cwd: projA.repoDir, homeDir: projA.homeDir });
      assert.equal(readFileSync(projA.init.dbPath).equals(before), true, "all-refs aggregation must be read-only");

      assert.equal(result.scopes.length, 2);
      assert.equal(result.scopes[0]!.isCurrentScope, true, "current scope must sort first");
      assert.equal(result.scopes[0]!.gitRef, "refs/heads/dev");
      const allIds = result.tasks.map((t) => t.task.taskId).sort();
      assert.deepEqual(allIds, ["task_a_dev", "task_a_main"], "same project only");
      assert.equal(result.tasks.some((t) => t.task.taskId === "task_b"), false, "strict zero cross-project leakage");

      const io = createCliIo();
      const code = runCli(["task", "list", "--all-refs", "--cwd", projA.repoDir, "--home", projA.homeDir], io.io);
      assert.equal(code, 0);
      assert.match(io.out(), /\[refs\/heads\/dev \(current\) \| scope_[0-9a-f]+\]/);
      assert.match(io.out(), /\[refs\/heads\/main \| scope_[0-9a-f]+\]/);
      assert.match(io.out(), /task_a_dev/);
      assert.match(io.out(), /task_a_main/);

      const jsonIo = createCliIo();
      const jsonCode = runCli(["task", "list", "--all-refs", "--json", "--cwd", projA.repoDir, "--home", projA.homeDir], jsonIo.io);
      assert.equal(jsonCode, 0);
      const parsed = JSON.parse(jsonIo.out()) as {
        allRefs: boolean;
        scopes: { gitRef: string; isCurrentScope: boolean; tasks: { taskId: string }[] }[];
        tasks: { task: { taskId: string }; gitRef: string; worktreePath: string; isCurrentScope: boolean }[];
      };
      assert.equal(parsed.allRefs, true);
      assert.equal(parsed.scopes.length, 2);
      assert.equal(parsed.tasks.every((t) => typeof t.gitRef === "string" && typeof t.worktreePath === "string" && typeof t.isCurrentScope === "boolean"), true);

      const statusIo = createCliIo();
      const statusCode = runCli(["task", "list", "--all-refs", "--status", "in_progress", "--cwd", projA.repoDir, "--home", projA.homeDir], statusIo.io);
      assert.equal(statusCode, 0);
      assert.match(statusIo.out(), /task_a_dev/);
      assert.doesNotMatch(statusIo.out(), /task_a_main/);

      // Default --all-refs hides archived/done tasks across refs; --all-refs --all includes them;
      // --all-refs --all --status remains mutually exclusive (exit 2).
      addScopedTask({ cwd: projA.repoDir, homeDir: projA.homeDir, taskId: "task_a_cancelled", title: "A cancelled", actor: CLI_ACTOR });
      cancelScopedTask({ cwd: projA.repoDir, homeDir: projA.homeDir, taskId: "task_a_cancelled", reason: "done test", actor: CLI_ACTOR });

      const defaultIo = createCliIo();
      assert.equal(runCli(["task", "list", "--all-refs", "--cwd", projA.repoDir, "--home", projA.homeDir], defaultIo.io), 0);
      assert.doesNotMatch(defaultIo.out(), /task_a_cancelled/, "default --all-refs must hide archived tasks");

      const allIo = createCliIo();
      assert.equal(runCli(["task", "list", "--all-refs", "--all", "--cwd", projA.repoDir, "--home", projA.homeDir], allIo.io), 0);
      assert.match(allIo.out(), /task_a_cancelled/, "--all-refs --all must include archived tasks");

      const mutexIo = createCliIo();
      const mutexCode = runCli(["task", "list", "--all-refs", "--all", "--status", "ready", "--cwd", projA.repoDir, "--home", projA.homeDir], mutexIo.io);
      assert.equal(mutexCode, 2);
    } finally {
      cleanupFixture(projA);
      cleanupFixture(projB);
    }
  });

  it("10. workflow checkpoints: claim and verify (pass and fail) record deterministic checkpoints without breaking the flow", () => {
    const fixture = makeFixture("m2-workflow-ckpt-");
    try {
      const okTask = "task_verify_ok";
      addScopedTask({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        taskId: okTask,
        title: "Verify pass",
        acceptanceCommand:
          "node --eval \"process.exit(require('node:fs').readFileSync('sentinel-ok.txt','utf8').includes('ok')?0:1)\"",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId: okTask, actor: CLI_ACTOR });

      const bound = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      const db = openNodeSqliteAdapter(fixture.init.dbPath, { readOnly: true });
      let checkpoint: ReturnType<AgentCarryStore["getRecoveryCheckpoint"]>;
      try {
        const store = new AgentCarryStore(db);
        checkpoint = store.getRecoveryCheckpoint(fixture.init.projectId, bound.scopeId);
      } finally {
        db.close();
      }
      assert.ok(checkpoint, "claim must record a checkpoint");
      assert.equal(checkpoint!.triggerSource, "task_claim");
      assert.deepEqual(checkpoint!.inProgressTaskIds, [okTask]);
      assert.equal(checkpoint!.lastHookAt, null, "workflow triggers must not set lastHookAt");

      writeFileSync(join(fixture.repoDir, "sentinel-ok.txt"), "ok\n", "utf8");
      const verified = verifyScopedTask({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        taskId: okTask,
        actor: CLI_ACTOR,
      });
      assert.equal(verified.evidence.passed, true);
      const db2 = openNodeSqliteAdapter(fixture.init.dbPath, { readOnly: true });
      try {
        const store = new AgentCarryStore(db2);
        const afterVerify = store.getRecoveryCheckpoint(fixture.init.projectId, bound.scopeId);
        assert.ok(afterVerify);
        assert.equal(afterVerify!.triggerSource, "task_verify");
        assert.equal(afterVerify!.lastVerifySummary?.passed, true);
        assert.equal(afterVerify!.lastVerifySummary?.taskId, okTask);
        assert.equal(afterVerify!.revision, 2);

        // Fail path: a failing acceptance command still records evidence + checkpoint.
        const failTask = "task_verify_fail";
        addScopedTask({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          taskId: failTask,
          title: "Verify fail",
          acceptanceCommand:
            "node --eval \"process.exit(require('node:fs').readFileSync('sentinel-fail.txt','utf8').includes('ok')?0:1)\"",
          actor: HUMAN_ACTOR,
        });
        claimScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId: failTask, actor: CLI_ACTOR });
        writeFileSync(join(fixture.repoDir, "sentinel-fail.txt"), "nope\n", "utf8");
        const failed = verifyScopedTask({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          taskId: failTask,
          actor: CLI_ACTOR,
        });
        assert.equal(failed.evidence.passed, false);
        const afterFail = store.getRecoveryCheckpoint(fixture.init.projectId, bound.scopeId);
        assert.ok(afterFail);
        assert.equal(afterFail!.triggerSource, "task_verify");
        assert.equal(afterFail!.lastVerifySummary?.passed, false);
        assert.equal(afterFail!.lastVerifySummary?.taskId, failTask);
      } finally {
        db2.close();
      }
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("11. claude-checkpoint hook: writes for all three events, throttles 60s, skips unchanged, updates on change", () => {
    const fixture = makeFixture("m2-hook-");
    try {
      const write = (event: "PreCompact" | "Stop" | "SessionEnd", stdinText = "{}"): number => {
        const io = createCliIo(stdinText);
        return runCli(
          ["hook", "claude-checkpoint", "--event", event, "--cwd", fixture.repoDir, "--home", fixture.homeDir],
          io.io,
        );
      };
      assert.equal(write("Stop"), 0);
      const bound = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      const db = openNodeSqliteAdapter(fixture.init.dbPath, { readOnly: true });
      try {
        const store = new AgentCarryStore(db);
        const record = store.getRecoveryCheckpoint(fixture.init.projectId, bound.scopeId);
        assert.ok(record);
        assert.equal(record!.triggerSource, "claude_stop");
        assert.ok(record!.lastHookAt, "hook writes must set lastHookAt");
        const auditAfterFirst = checkpointAuditCount(fixture.init.dbPath);
        assert.ok(auditAfterFirst >= 1);

        // Within 60s: different event, zero write, zero audit.
        const throttled = handleClaudeCheckpointHook(
          { cwd: fixture.repoDir },
          { homeDir: fixture.homeDir, event: "SessionEnd", throttleMs: 60_000 },
        );
        assert.equal(throttled.written, false);
        assert.equal(throttled.skippedReason, "throttled");
        assert.equal(checkpointAuditCount(fixture.init.dbPath), auditAfterFirst);

        // Throttle disabled + identical content: unchanged skip, zero audit.
        const unchanged = handleClaudeCheckpointHook(
          { cwd: fixture.repoDir },
          { homeDir: fixture.homeDir, event: "Stop", throttleMs: 0 },
        );
        assert.equal(unchanged.written, false);
        assert.equal(unchanged.skippedReason, "unchanged");
        assert.equal(checkpointAuditCount(fixture.init.dbPath), auditAfterFirst);

        // Throttle disabled + changed worktree: writes revision 2.
        writeFileSync(join(fixture.repoDir, "changed.txt"), "changed\n", "utf8");
        const updated = handleClaudeCheckpointHook(
          { cwd: fixture.repoDir },
          { homeDir: fixture.homeDir, event: "PreCompact", throttleMs: 0 },
        );
        assert.equal(updated.written, true);
        const updatedRecord = store.getRecoveryCheckpoint(fixture.init.projectId, bound.scopeId);
        assert.equal(updatedRecord!.triggerSource, "claude_pre_compact");
        assert.equal(updatedRecord!.revision, 2);
        assert.equal(checkpointAuditCount(fixture.init.dbPath), auditAfterFirst + 1);
      } finally {
        db.close();
      }
      assert.equal(write("SessionEnd"), 0);
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("12. claude-checkpoint hook: forged stdin fields ignored, secrets redacted, fail-open everywhere", () => {
    const fixture = makeFixture("m2-hook-sec-");
    try {
      // 1. Forged project/scope/transcript fields are ignored; binding comes from cwd only.
      const forgedIo = createCliIo(
        JSON.stringify({
          project_id: "proj_evil",
          scope_id: "scope_evil",
          transcript_path: "/tmp/evil-transcript.jsonl",
          hook_event_name: "SessionStart",
        }),
      );
      const forgedCode = runCli(
        ["hook", "claude-checkpoint", "--event", "Stop", "--cwd", fixture.repoDir, "--home", fixture.homeDir],
        forgedIo.io,
      );
      assert.equal(forgedCode, 0);
      const bound = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      const db = openNodeSqliteAdapter(fixture.init.dbPath, { readOnly: true });
      try {
        const store = new AgentCarryStore(db);
        const record = store.getRecoveryCheckpoint(fixture.init.projectId, bound.scopeId);
        assert.ok(record, "checkpoint must bind to the cwd-derived scope");
        assert.equal(record!.projectId, fixture.init.projectId);
        assert.equal(record!.scopeId, bound.scopeId);
      } finally {
        db.close();
      }

      // 2. Secret-like dirty path is redacted before persistence.
      const secretFileName = "sk-proj-abcdefghijklmnopqrst.txt";
      writeFileSync(join(fixture.repoDir, secretFileName), "dummy\n", "utf8");
      const secretSaved = handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "Stop", throttleMs: 0 },
      );
      assert.equal(secretSaved.written, true);
      const rawDirty = readFileSync(fixture.init.dbPath, "utf8");
      assert.ok(!rawDirty.includes(secretFileName), "secret-like path must never be persisted verbatim");
      assert.ok(rawDirty.includes("[REDACTED_PATH]"));

      // 3. Fail-open: non-Git directory.
      const nonGit = createTempDir("ac-m2-nongit-");
      try {
        const nonGitIo = createCliIo("{}");
        const nonGitCode = runCli(
          ["hook", "claude-checkpoint", "--event", "Stop", "--cwd", nonGit, "--home", fixture.homeDir],
          nonGitIo.io,
        );
        assert.equal(nonGitCode, 0);
        assert.equal(nonGitIo.out(), '{"continue":true,"suppressOutput":true}\n');

        // 4. Fail-open: git repo without AgentCarry init.
        const uninit = createTempDir("ac-m2-uninit-");
        try {
          runGit(uninit, ["init", "-q", "-b", "main"]);
          const uninitIo = createCliIo("{}");
          const uninitCode = runCli(
            ["hook", "claude-checkpoint", "--event", "Stop", "--cwd", uninit, "--home", fixture.homeDir],
            uninitIo.io,
          );
          assert.equal(uninitCode, 0);
          assert.equal(uninitIo.out(), '{"continue":true,"suppressOutput":true}\n');
        } finally {
          rmSync(uninit, { recursive: true, force: true });
        }
      } finally {
        rmSync(nonGit, { recursive: true, force: true });
      }

      // 5. Invalid --event exits 2; negative --throttle-sec exits 2; malformed stdin fails open with exit 0.
      const badEventIo = createCliIo("{}");
      assert.equal(
        runCli(["hook", "claude-checkpoint", "--event", "SessionStart", "--cwd", fixture.repoDir, "--home", fixture.homeDir], badEventIo.io),
        2,
      );
      const badThrottleIo = createCliIo("{}");
      assert.equal(
        runCli(["hook", "claude-checkpoint", "--event", "Stop", "--throttle-sec", "-5", "--cwd", fixture.repoDir, "--home", fixture.homeDir], badThrottleIo.io),
        2,
      );
      const badStdinIo = createCliIo("not-json{");
      assert.equal(
        runCli(["hook", "claude-checkpoint", "--event", "Stop", "--cwd", fixture.repoDir, "--home", fixture.homeDir], badStdinIo.io),
        0,
      );
      assert.equal(badStdinIo.out(), '{"continue":true,"suppressOutput":true}\n');

      // 6. parseClaudeCheckpointInput contract: empty stdin -> {}.
      assert.deepEqual(parseClaudeCheckpointInput(""), {});
      assert.deepEqual(parseClaudeCheckpointInput("  \n"), {});
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("13. claude hook setup: 4-event render derives checkpoint command; merge upgrades legacy installs; uninstall is exact", () => {
    const rendered = JSON.parse(renderClaudeCodeHookConfig({ command: "ac hook claude-session-start" })) as {
      hooks: Record<string, { hooks: { type: string; command: string }[] }[] | { matcher?: string }[]>;
    };
    const hooks = rendered.hooks;
    assert.ok(Array.isArray(hooks.SessionStart));
    const sessionStartGroup = (hooks.SessionStart as { matcher?: string; hooks: { command: string }[] }[])[0]!;
    assert.equal(sessionStartGroup.matcher, "startup|resume|compact|clear|fork");
    assert.equal(sessionStartGroup.hooks[0]!.command, "ac hook claude-session-start");
    for (const event of ["PreCompact", "Stop", "SessionEnd"] as const) {
      const group = (hooks[event] as { hooks: { command: string }[] }[])[0]!;
      assert.equal(group.hooks[0]!.command, `ac hook claude-checkpoint --event ${event}`);
    }

    // Legacy upgrade: old SessionStart-only install + user's own Stop hook -> 3 new events appended.
    const legacy = `${JSON.stringify(
      {
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: "ac hook claude-session-start" }] }],
          Stop: [{ hooks: [{ type: "command", command: "echo user-stop" }] }],
        },
      },
      null,
      2,
    )}\n`;
    const merge = inspectClaudeHookJsonMerge(legacy, "ac");
    assert.equal(merge.status, "ready_to_merge");
    if (merge.status === "ready_to_merge") {
      const merged = JSON.parse(merge.mergedContent) as {
        hooks: {
          SessionStart: unknown[];
          Stop: unknown[];
          PreCompact: unknown[];
          SessionEnd: unknown[];
        };
      };
      assert.equal(merged.hooks.SessionStart.length, 1, "legacy SessionStart must be recognized, not duplicated");
      assert.equal(merged.hooks.Stop.length, 2, "user Stop hook preserved ahead of AgentCarry checkpoint hook");
      assert.deepEqual(merged.hooks.Stop[0], { hooks: [{ type: "command", command: "echo user-stop" }] });
      assert.equal(merged.hooks.PreCompact.length, 1);
      assert.equal(merged.hooks.SessionEnd.length, 1);

      // Second merge is idempotent.
      const mergeAgain = inspectClaudeHookJsonMerge(merge.mergedContent, "ac");
      assert.equal(mergeAgain.status, "already_configured");

      // Clean uninstall removes all four AgentCarry hooks and keeps the user's own.
      const uninst = inspectClaudeHookJsonUninstall(merge.mergedContent, "ac");
      assert.equal(uninst.status, "ready_to_uninstall");
      if (uninst.status === "ready_to_uninstall") {
        assert.equal(uninst.removeFile, false, "user Stop hook must keep the file alive");
        const restored = JSON.parse(uninst.nextContent) as { hooks: Record<string, unknown[]> };
        assert.deepEqual(restored.hooks.Stop, [{ hooks: [{ type: "command", command: "echo user-stop" }] }]);
        assert.equal("PreCompact" in restored.hooks, false);
        assert.equal("SessionEnd" in restored.hooks, false);
        assert.equal("SessionStart" in restored.hooks, false);
      }
    }

    // Custom fields on an AgentCarry checkpoint hook fail closed.
    const customized = `${JSON.stringify(
      {
        hooks: {
          Stop: [{ hooks: [{ type: "command", command: "ac hook claude-checkpoint --event Stop", timeout: 10 }] }],
        },
      },
      null,
      2,
    )}\n`;
    assert.equal(inspectClaudeHookJsonUninstall(customized, "ac").status, "manual_required");

    // Standard fresh install uninstalls to removeFile: true.
    const freshInstall = renderClaudeCodeHookConfig();
    const uninstFresh = inspectClaudeHookJsonUninstall(freshInstall, "ac");
    assert.equal(uninstFresh.status, "ready_to_uninstall");
    if (uninstFresh.status === "ready_to_uninstall") {
      assert.equal(uninstFresh.removeFile, true);
    }

    // Custom binary command (e.g. "/opt/custom/ac") must propagate to ALL 4 events on merge & uninstall.
    const customBin = "/opt/custom/ac";
    const customMerged = inspectClaudeHookJsonMerge("{}\n", customBin);
    assert.equal(customMerged.status, "ready_to_merge");
    if (customMerged.status === "ready_to_merge") {
      const parsedCustom = JSON.parse(customMerged.mergedContent) as {
        hooks: {
          SessionStart: { hooks: { command: string }[] }[];
          PreCompact: { hooks: { command: string }[] }[];
          Stop: { hooks: { command: string }[] }[];
          SessionEnd: { hooks: { command: string }[] }[];
        };
      };
      assert.equal(parsedCustom.hooks.SessionStart[0]!.hooks[0]!.command, `${customBin} hook claude-session-start`);
      assert.equal(parsedCustom.hooks.PreCompact[0]!.hooks[0]!.command, `${customBin} hook claude-checkpoint --event PreCompact`);
      assert.equal(parsedCustom.hooks.Stop[0]!.hooks[0]!.command, `${customBin} hook claude-checkpoint --event Stop`);
      assert.equal(parsedCustom.hooks.SessionEnd[0]!.hooks[0]!.command, `${customBin} hook claude-checkpoint --event SessionEnd`);
      assert.equal(inspectClaudeHookJsonMerge(customMerged.mergedContent, customBin).status, "already_configured");
      const customUninst = inspectClaudeHookJsonUninstall(customMerged.mergedContent, customBin);
      assert.equal(customUninst.status, "ready_to_uninstall");
      if (customUninst.status === "ready_to_uninstall") {
        assert.equal(customUninst.removeFile, true);
      }
    }

    // Removing a legacy SessionStart-only install must NOT delete an unrelated user's empty Stop: [] array.
    const sessionOnlyWithEmptyStop = `${JSON.stringify(
      {
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: "ac hook claude-session-start" }] }],
          Stop: [],
        },
      },
      null,
      2,
    )}\n`;
    const uninstLegacy = inspectClaudeHookJsonUninstall(sessionOnlyWithEmptyStop, "ac");
    assert.equal(uninstLegacy.status, "ready_to_uninstall");
    if (uninstLegacy.status === "ready_to_uninstall") {
      assert.equal(uninstLegacy.removeFile, false);
      const restored = JSON.parse(uninstLegacy.nextContent) as { hooks: Record<string, unknown> };
      assert.deepEqual(restored.hooks, { Stop: [] });
    }
  });

  it("14. real 60s throttle window (nowMs), backward clock skew safety, and over-limit file degradation", () => {
    const fixture = makeFixture("m2-throttle-clock-");
    try {
      const t0 = Date.parse("2026-12-23T10:00:00.000Z");
      const first = handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "Stop", throttleMs: 60_000, nowMs: t0 },
      );
      assert.equal(first.written, true);
      const audits1 = checkpointAuditCount(fixture.init.dbPath);

      // +30s with file edit -> throttled (0 writes, 0 audit).
      writeFileSync(join(fixture.repoDir, "edit1.txt"), "v1\n", "utf8");
      const within = handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "SessionEnd", throttleMs: 60_000, nowMs: t0 + 30_000 },
      );
      assert.equal(within.written, false);
      assert.equal(within.skippedReason, "throttled");
      assert.equal(checkpointAuditCount(fixture.init.dbPath), audits1);

      // Backward clock skew (t0 - 5000ms) with edit -> must NOT stay permanently locked out.
      const skew = handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "PreCompact", throttleMs: 60_000, nowMs: t0 - 5_000 },
      );
      assert.equal(skew.written, true);
      const audits2 = checkpointAuditCount(fixture.init.dbPath);
      assert.equal(audits2, audits1 + 1);

      // +61s after lastHookAt with NO further edits -> unchanged (0 writes, 0 audit).
      const afterUnchanged = handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "Stop", throttleMs: 60_000, nowMs: t0 + 61_000 },
      );
      assert.equal(afterUnchanged.written, false);
      assert.equal(afterUnchanged.skippedReason, "unchanged");
      assert.equal(checkpointAuditCount(fixture.init.dbPath), audits2);

      // +61s after lastHookAt WITH edit -> writes new revision.
      writeFileSync(join(fixture.repoDir, "edit1.txt"), "v2\n", "utf8");
      const afterChanged = handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "Stop", throttleMs: 60_000, nowMs: t0 + 61_000 },
      );
      assert.equal(afterChanged.written, true);
      assert.equal(checkpointAuditCount(fixture.init.dbPath), audits2 + 1);

      // Oversized (>2 MiB) dirty file degrades gracefully to partial=true -> UNKNOWN, never throws or claims FRESH.
      writeFileSync(join(fixture.repoDir, "big.bin"), Buffer.alloc(2 * 1024 * 1024 + 16, 0x61));
      const degradedHook = handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "Stop", throttleMs: 60_000, nowMs: t0 + 130_000 },
      );
      assert.equal(degradedHook.written, true);
      const degradedPrime = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.equal(degradedPrime.recovery?.freshness, "UNKNOWN");
      assert.match(degradedPrime.fullText, /- freshness: UNKNOWN \(probe_degraded\)/);
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("15. R2 red-team closure: reflog entry timestamp (same-commit single-entry rebuild), reflog-disabled UNKNOWN, chmod STALE, and throttled UNKNOWN snapshot", () => {
    const fixture = makeFixture("m2-r2-lineage-");
    try {
      // 1. Single-entry reflog branch rebuild at the EXACT same commit + same reflog message
      //    (differing only in reflog entry timestamp via GIT_COMMITTER_DATE) -> STALE (branch_recreated).
      runGit(fixture.repoDir, ["checkout", "-q", "-b", "feat/single"]);
      initProject({ cwd: fixture.repoDir, homeDir: fixture.homeDir, slug: "m2-r2-lineage" });
      const tBase = Date.parse("2026-12-23T11:00:00.000Z");
      const firstRec = recordScopedRecoveryCheckpoint({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        triggerSource: "claude_stop",
        actor: HOOK_ACTOR,
        throttleMs: 60_000,
        nowMs: tBase,
      });
      assert.equal(firstRec.written, true);
      assert.equal(firstRec.record.branchReflogCount, 1);

      // Throttled fast-path must NEVER return fake FRESH — must return UNKNOWN (throttled_not_probed).
      const throttledRec = recordScopedRecoveryCheckpoint({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        triggerSource: "claude_session_end",
        actor: HOOK_ACTOR,
        throttleMs: 60_000,
        nowMs: tBase + 10_000,
      });
      assert.equal(throttledRec.written, false);
      assert.equal(throttledRec.skippedReason, "throttled");
      assert.equal(throttledRec.snapshot.freshness, "UNKNOWN");
      assert.equal(throttledRec.snapshot.unknownReason, "throttled_not_probed");

      // Recreate feat/single with an explicitly distinct reflog entry timestamp (simulating >=1s later)
      // at the EXACT SAME commit and count=1.
      runGit(fixture.repoDir, ["checkout", "-q", "main"]);
      runGit(fixture.repoDir, ["branch", "-D", "feat/single"]);
      execFileSync("git", ["checkout", "-q", "-b", "feat/single"], {
        cwd: fixture.repoDir,
        env: { ...process.env, GIT_COMMITTER_DATE: "1799000000 +0000" },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const rebuiltPrime = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.equal(rebuiltPrime.recovery?.freshness, "STALE");
      assert.ok(
        rebuiltPrime.recovery?.staleReasons.includes("branch_recreated"),
        `expected branch_recreated for single-entry same-HEAD rebuild, got: ${JSON.stringify(rebuiltPrime.recovery?.staleReasons)}`,
      );

      // 2. Dirty file chmod +x (HEAD unchanged, dirty count unchanged, file bytes unchanged) -> STALE.
      if (process.platform !== "win32") {
        writeFileSync(join(fixture.repoDir, "script.sh"), "#!/bin/sh\necho hi\n", "utf8");
        chmodSync(join(fixture.repoDir, "script.sh"), 0o644);
        recordScopedRecoveryCheckpoint({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          triggerSource: "claude_stop",
          actor: HOOK_ACTOR,
          throttleMs: 0,
          nowMs: tBase + 120_000,
        });
        assert.equal(primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir }).recovery?.freshness, "FRESH");
        chmodSync(join(fixture.repoDir, "script.sh"), 0o755);
        const afterChmod = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
        assert.equal(afterChmod.recovery?.freshness, "STALE");
        assert.ok(afterChmod.recovery?.staleReasons.includes("content_fingerprint_changed"));
      }

      // 3. Disabled/missing reflog on a normal refs/heads/* branch must NEVER report FRESH -> UNKNOWN (reflog_unavailable).
      runGit(fixture.repoDir, ["config", "core.logAllRefUpdates", "false"]);
      rmSync(join(fixture.repoDir, ".git", "logs", "refs", "heads", "feat", "single"), { force: true });
      recordScopedRecoveryCheckpoint({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        triggerSource: "claude_session_end",
        actor: HOOK_ACTOR,
        throttleMs: 0,
        nowMs: tBase + 240_000,
      });
      const noReflogPrime = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.equal(noReflogPrime.recovery?.freshness, "UNKNOWN");
      assert.equal(noReflogPrime.recovery?.unknownReason, "reflog_unavailable");
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("16. R2 red-team closure: setup-merge custom flag/mixed-group matcher fail-closed, custom render error, and CAS concurrency", () => {
    // 1. Customized AC checkpoint hook (--throttle-sec 120) must fail closed on BOTH merge and uninstall (no duplicate injection).
    const withThrottleFlag = `${JSON.stringify(
      {
        hooks: {
          SessionStart: [{ hooks: [{ type: "command", command: "ac hook claude-session-start" }] }],
          Stop: [{ hooks: [{ type: "command", command: "ac hook claude-checkpoint --event Stop --throttle-sec 120" }] }],
        },
      },
      null,
      2,
    )}\n`;
    assert.equal(inspectClaudeHookJsonMerge(withThrottleFlag, "ac").status, "manual_merge_required");
    assert.equal(inspectClaudeHookJsonUninstall(withThrottleFlag, "ac").status, "manual_required");

    // 2. Mixed group with a custom matcher containing an AC hook + user hook must fail closed on BOTH merge and uninstall.
    const mixedCustomMatcher = `${JSON.stringify(
      {
        hooks: {
          SessionStart: [
            {
              matcher: "startup",
              hooks: [
                { type: "command", command: "echo user" },
                { type: "command", command: "ac hook claude-session-start" },
              ],
            },
          ],
        },
      },
      null,
      2,
    )}\n`;
    assert.equal(inspectClaudeHookJsonMerge(mixedCustomMatcher, "ac").status, "manual_merge_required");
    assert.equal(inspectClaudeHookJsonUninstall(mixedCustomMatcher, "ac").status, "manual_required");

    // 3. renderClaudeCodeHookConfig rejects ambiguous custom --command without checkpointCommand (no silent binary switch).
    assert.throws(
      () => renderClaudeCodeHookConfig({ command: "/opt/custom/wrapper.sh" }),
      /Cannot derive Claude checkpoint command/,
    );

    // 4. Stale concurrent checkpoint write (expectedRevision mismatch) returns superseded_concurrent without overwriting.
    const fixture = makeFixture("m2-r2-cas-");
    try {
      const bound = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      const db = openNodeSqliteAdapter(bound.dbPath);
      try {
        const store = new AgentCarryStore(db);
        const first = store.saveRecoveryCheckpoint({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          triggerSource: "task_claim",
          gitRef: bound.gitRef,
          gitHeadSha: "a".repeat(40),
          dirtyCount: 0,
          worktreeFingerprint: "1".repeat(64),
          stagedDiffDigest: "2".repeat(64),
          expectedRevision: null,
          actor: CLI_ACTOR,
          throttleMs: 0,
        });
        assert.equal(first.written, true);
        const staleConcurrent = store.saveRecoveryCheckpoint({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          triggerSource: "claude_stop",
          gitRef: bound.gitRef,
          gitHeadSha: "b".repeat(40),
          dirtyCount: 1,
          worktreeFingerprint: "3".repeat(64),
          stagedDiffDigest: "4".repeat(64),
          expectedRevision: null,
          actor: HOOK_ACTOR,
          throttleMs: 0,
        });
        assert.equal(staleConcurrent.written, false);
        assert.equal(staleConcurrent.skippedReason, "superseded_concurrent");
        assert.equal(staleConcurrent.record.gitHeadSha, "a".repeat(40));
      } finally {
        db.close();
      }
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("17. R2 red-team closure: future-schema DB fail-open in claude-checkpoint and SQL-level same-DB project isolation in --all-refs", () => {
    const fixture = makeFixture("m2-r2-iso-");
    try {
      const bound = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      // 1. Insert a second project+scope+task directly into the SAME SQLite file to prove SQL WHERE isolation.
      const db = openNodeSqliteAdapter(bound.dbPath);
      try {
        const now = new Date().toISOString();
        db.run(
          `INSERT INTO projects (project_id, slug, canonical_root_path, content_hash, created_at, updated_at)
           VALUES ('ac_proj_other_same_db', 'other', ?, 'h', ?, ?)`,
          [fixture.repoDir, now, now],
        );
        db.run(
          `INSERT INTO scopes (scope_id, project_id, clone_instance_id, worktree_instance_id,
             clone_root_path, worktree_path, git_ref, content_hash, created_at, updated_at)
           VALUES ('scope_other_same_db', 'ac_proj_other_same_db', 'cl_o', 'wt_o', ?, ?, 'refs/heads/main', 'h', ?, ?)`,
          [fixture.repoDir, fixture.repoDir, now, now],
        );
        db.run(
          `INSERT INTO tasks (task_id, project_id, scope_id, title, status, priority, content_hash, created_at, updated_at)
           VALUES ('task_other_proj', 'ac_proj_other_same_db', 'scope_other_same_db', 'Leak?', 'ready', 'P0', 'h', ?, ?)`,
          [now, now],
        );
      } finally {
        db.close();
      }
      addScopedTask({ cwd: fixture.repoDir, homeDir: fixture.homeDir, taskId: "task_mine", title: "Mine", actor: CLI_ACTOR });
      const listed = listProjectTasksAcrossRefs({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.deepEqual(listed.tasks.map((t) => t.task.taskId), ["task_mine"]);

      // 2. Future-schema DB must fail-open in claude-checkpoint with exit 0 and zero decision:block.
      const dbFuture = openNodeSqliteAdapter(bound.dbPath);
      try {
        dbFuture.run(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (99, 'v99_future', ?)",
          [new Date().toISOString()],
        );
      } finally {
        dbFuture.close();
      }
      const futureIo = createCliIo("{}");
      const futureCode = runCli(
        ["hook", "claude-checkpoint", "--event", "SessionEnd", "--cwd", fixture.repoDir, "--home", fixture.homeDir],
        futureIo.io,
      );
      assert.equal(futureCode, 0);
      assert.equal(futureIo.out(), '{"continue":true,"suppressOutput":true}\n');
      assert.equal(futureIo.out().includes("decision"), false);
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("18. R3 closure: same-second same-HEAD branch rebuild, staged git mv rename, reflog-gone UNKNOWN, and GIT_TRACE2 env stripping", () => {
    // 1. buildSanitizedGitEnv must strip GIT_CONFIG_PARAMETERS and all GIT_TRACE2* / namespace vars.
    const savedEnv = {
      GIT_CONFIG_PARAMETERS: process.env.GIT_CONFIG_PARAMETERS,
      GIT_TRACE2: process.env.GIT_TRACE2,
      GIT_TRACE2_EVENT: process.env.GIT_TRACE2_EVENT,
      GIT_TRACE2_PERF: process.env.GIT_TRACE2_PERF,
      GIT_TRACE2_BARE: process.env.GIT_TRACE2_BARE,
      GIT_NAMESPACE: process.env.GIT_NAMESPACE,
      GIT_GRAFT_FILE: process.env.GIT_GRAFT_FILE,
      GIT_SHALLOW_FILE: process.env.GIT_SHALLOW_FILE,
    };
    try {
      process.env.GIT_CONFIG_PARAMETERS = "'core.excludesfile'='/tmp/evil'";
      process.env.GIT_TRACE2 = "/tmp/evil.trace2";
      process.env.GIT_TRACE2_EVENT = "/tmp/evil.event";
      process.env.GIT_TRACE2_PERF = "/tmp/evil.perf";
      process.env.GIT_TRACE2_BARE = "/tmp/evil.bare";
      process.env.GIT_NAMESPACE = "evil";
      process.env.GIT_GRAFT_FILE = "/tmp/evil.graft";
      process.env.GIT_SHALLOW_FILE = "/tmp/evil.shallow";
      const clean = buildSanitizedGitEnv();
      assert.equal(clean.GIT_CONFIG_PARAMETERS, undefined);
      assert.equal(clean.GIT_TRACE2, undefined);
      assert.equal(clean.GIT_TRACE2_EVENT, undefined);
      assert.equal(clean.GIT_TRACE2_PERF, undefined);
      assert.equal(clean.GIT_TRACE2_BARE, undefined);
      assert.equal(clean.GIT_NAMESPACE, undefined);
      assert.equal(clean.GIT_GRAFT_FILE, undefined);
      assert.equal(clean.GIT_SHALLOW_FILE, undefined);
      assert.equal(clean.GIT_TERMINAL_PROMPT, "0");
    } finally {
      for (const [k, v] of Object.entries(savedEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }

    const fixture = makeFixture("m2-r3-same-sec-");
    try {
      // 2. Real SAME-SECOND, SAME-HEAD, SAME-MESSAGE, count=1 branch rebuild: pin identical
      //    GIT_COMMITTER_DATE on both creations and assert the reflog text line is byte-identical
      //    so ONLY the nanosecond reflog file birth signature can detect the rebuild (proves A:B-01).
      const pinnedReflogDate = "1799000123 +0000";
      execFileSync("git", ["checkout", "-q", "-b", "feat/same-sec"], {
        cwd: fixture.repoDir,
        env: { ...process.env, GIT_COMMITTER_DATE: pinnedReflogDate },
        stdio: ["ignore", "pipe", "pipe"],
      });
      initProject({ cwd: fixture.repoDir, homeDir: fixture.homeDir, slug: "m2-r3-same-sec" });
      const reflogBefore = runGit(fixture.repoDir, [
        "log",
        "-g",
        "--date=unix",
        "--format=%H|%gd|%gs",
        "refs/heads/feat/same-sec",
        "--",
      ]);
      const t0 = Date.parse("2026-12-23T12:00:00.000Z");
      const rec = recordScopedRecoveryCheckpoint({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        triggerSource: "claude_session_end",
        actor: HOOK_ACTOR,
        throttleMs: 0,
        nowMs: t0,
      });
      assert.equal(rec.written, true);
      assert.equal(rec.record.triggerSource, "claude_session_end");
      assert.equal(rec.record.branchReflogCount, 1);

      runGit(fixture.repoDir, ["checkout", "-q", "main"]);
      runGit(fixture.repoDir, ["branch", "-D", "feat/same-sec"]);
      execFileSync("git", ["checkout", "-q", "-b", "feat/same-sec"], {
        cwd: fixture.repoDir,
        env: { ...process.env, GIT_COMMITTER_DATE: pinnedReflogDate },
        stdio: ["ignore", "pipe", "pipe"],
      });
      const reflogAfter = runGit(fixture.repoDir, [
        "log",
        "-g",
        "--date=unix",
        "--format=%H|%gd|%gs",
        "refs/heads/feat/same-sec",
        "--",
      ]);
      assert.equal(reflogAfter, reflogBefore, "test fixture must guarantee identical 1s reflog text line");
      const rebuilt = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.equal(rebuilt.recovery?.freshness, "STALE");
      assert.ok(rebuilt.recovery?.staleReasons.includes("branch_recreated"));

      // 3. Normal staged rename (`git mv`) must NOT degrade to UNKNOWN/partial — must report STALE cleanly.
      writeFileSync(join(fixture.repoDir, "old-name.txt"), "rename content\n", "utf8");
      runGit(fixture.repoDir, ["add", "old-name.txt"]);
      runGit(fixture.repoDir, ["commit", "-q", "-m", "add rename fixture"]);
      recordScopedRecoveryCheckpoint({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        triggerSource: "claude_stop",
        actor: HOOK_ACTOR,
        throttleMs: 0,
        nowMs: t0 + 65_000,
      });
      assert.equal(primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir }).recovery?.freshness, "FRESH");
      runGit(fixture.repoDir, ["mv", "old-name.txt", "new-name.txt"]);
      const afterRename = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.equal(afterRename.recovery?.freshness, "STALE");
      assert.equal(afterRename.recovery?.degradedReason, undefined, "staged git mv must not degrade probe");

      // 4. Post-checkpoint reflog disappearance yields UNKNOWN (reflog_unavailable), NOT false branch_recreated STALE.
      runGit(fixture.repoDir, ["reset", "-q", "--hard", "HEAD"]);
      recordScopedRecoveryCheckpoint({
        cwd: fixture.repoDir,
        homeDir: fixture.homeDir,
        triggerSource: "claude_stop",
        actor: HOOK_ACTOR,
        throttleMs: 0,
        nowMs: t0 + 130_000,
      });
      rmSync(join(fixture.repoDir, ".git", "logs", "refs", "heads", "feat", "same-sec"), { force: true });
      const reflogGone = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      assert.equal(reflogGone.recovery?.freshness, "UNKNOWN");
      assert.equal(reflogGone.recovery?.unknownReason, "reflog_unavailable");
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("19. R3 closure: branch-switch TOCTOU guard, mixed-binary setup fail-closed, MCP UNKNOWN->UNKNOWN delta flip, and tight Hook deadline", () => {
    // 1. Mixed custom binary path must fail closed on BOTH merge and uninstall (zero mixed-version hook configs).
    const existingDefault = renderClaudeCodeHookConfig({ command: "ac hook claude-session-start" });
    assert.equal(inspectClaudeHookJsonMerge(existingDefault, "/opt/custom/ac").status, "manual_merge_required");
    assert.equal(inspectClaudeHookJsonUninstall(existingDefault, "/opt/custom/ac").status, "manual_required");
    const existingCustom = renderClaudeCodeHookConfig({ command: "/opt/custom/ac hook claude-session-start" });
    assert.equal(inspectClaudeHookJsonMerge(existingCustom, "ac").status, "manual_merge_required");
    assert.equal(inspectClaudeHookJsonUninstall(existingCustom, "ac").status, "manual_required");

    const fixture = makeFixture("m2-r3-guards-");
    try {
      // 2. Branch-switch TOCTOU guard: recording against stale boundScope for branch A after
      //    worktree switched to branch B must return scope_drifted and never overwrite branch A's slot.
      const boundMain = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      const initMainCkpt = recordScopedRecoveryCheckpoint({
        boundScope: boundMain,
        triggerSource: "task_claim",
        actor: CLI_ACTOR,
        throttleMs: 0,
      });
      assert.equal(initMainCkpt.written, true);
      runGit(fixture.repoDir, ["checkout", "-q", "-b", "feat/other"]);
      writeFileSync(join(fixture.repoDir, "other-branch.txt"), "branch B work\n", "utf8");
      const drifted = recordScopedRecoveryCheckpoint({
        boundScope: boundMain,
        triggerSource: "task_verify",
        actor: CLI_ACTOR,
        throttleMs: 0,
      });
      assert.equal(drifted.written, false);
      assert.equal(drifted.skippedReason, "scope_drifted");
      assert.equal(drifted.record.dirtyCount, 0, "branch A slot must not be contaminated by branch B");

      // 3. MCP delta fingerprint must flip changed=true when UNKNOWN (no_checkpoint) becomes UNKNOWN (reflog_unavailable).
      runGit(fixture.repoDir, ["checkout", "-q", "main"]);
      runGit(fixture.repoDir, ["checkout", "-q", "-b", "feat/mcp-delta"]);
      runGit(fixture.repoDir, ["config", "core.logAllRefUpdates", "false"]);
      rmSync(join(fixture.repoDir, ".git", "logs", "refs", "heads", "feat", "mcp-delta"), { force: true });
      initProject({ cwd: fixture.repoDir, homeDir: fixture.homeDir, slug: "m2-r3-guards" });
      const boundDelta = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      const d1 = compilePrimeWithDeltaFingerprint({ boundScope: boundDelta });
      assert.equal(d1.compiled.recovery?.freshness, "UNKNOWN");
      assert.equal(d1.compiled.recovery?.unknownReason, "no_checkpoint");
      recordScopedRecoveryCheckpoint({
        boundScope: boundDelta,
        triggerSource: "claude_stop",
        actor: HOOK_ACTOR,
        throttleMs: 0,
      });
      const d2 = compilePrimeWithDeltaFingerprint({
        boundScope: boundDelta,
        lastKnownFingerprint: d1.currentFingerprint,
      });
      assert.equal(d2.compiled.recovery?.freshness, "UNKNOWN");
      assert.equal(d2.compiled.recovery?.unknownReason, "reflog_unavailable");
      assert.equal(d2.changed, true, "MCP delta must detect recovery diagnostic change across UNKNOWN states");

      // 4. Tight Hook deadline fails open rapidly with exit-0 protocol.
      const start = performance.now();
      const timedOut = handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "Stop", throttleMs: 0, gitTimeoutMs: 1 },
      );
      const elapsed = performance.now() - start;
      assert.deepEqual(timedOut.protocolOutput, { continue: true, suppressOutput: true });
      assert.equal(timedOut.written, false);
      assert.ok(elapsed < 1000, `tight hook deadline must fail open rapidly (took ${elapsed}ms)`);
    } finally {
      cleanupFixture(fixture);
    }
  });

  it("20. R4 closure: Hook never silently migrates legacy v9 DB, symlink target change flips STALE, and invalid event never echoes stdin", () => {
    // 1. Invalid stdin hook_event_name returns fixed reason code with zero echo (closes R3-L02).
    const bogus = handleClaudeCheckpointHook(
      { hook_event_name: "ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8\x1b[31m" },
      {},
    );
    assert.deepEqual(bogus.protocolOutput, { continue: true, suppressOutput: true });
    assert.equal(bogus.written, false);
    assert.equal(bogus.skippedReason, "ignored_non_checkpoint_event");

    const fixture = makeFixture("m2-r4-final-");
    try {
      // 2. Symlink target change with unchanged HEAD & dirty count=1 flips STALE via raw-byte digest (closes R2-H01).
      if (process.platform !== "win32") {
        symlinkSync("target-a", join(fixture.repoDir, "dyn-link"));
        recordScopedRecoveryCheckpoint({
          cwd: fixture.repoDir,
          homeDir: fixture.homeDir,
          triggerSource: "claude_stop",
          actor: HOOK_ACTOR,
          throttleMs: 0,
        });
        assert.equal(primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir }).recovery?.freshness, "FRESH");
        unlinkSync(join(fixture.repoDir, "dyn-link"));
        symlinkSync("target-b", join(fixture.repoDir, "dyn-link"));
        const afterLink = primeScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
        assert.equal(afterLink.recovery?.freshness, "STALE");
        assert.ok(afterLink.recovery?.staleReasons.includes("content_fingerprint_changed"));
      }

      // 3. Hook against a legacy v9 DB must fail-open WITHOUT migrating or mutating DB bytes (closes H-04 / B:L-8).
      const bound = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
      for (const suffix of ["", "-wal", "-shm"]) {
        rmSync(`${bound.dbPath}${suffix}`, { force: true });
      }
      const v9Db = openNodeSqliteAdapter(bound.dbPath, { wal: false });
      try {
        runMigrations(v9Db, CORE_MIGRATIONS.filter((m) => m.version <= 9));
        const store = new AgentCarryStore(v9Db);
        store.registerProject({
          projectId: fixture.init.projectId,
          slug: fixture.init.slug,
          canonicalRootPath: fixture.init.cloneRootPath,
          tokenBudget: fixture.init.tokenBudget,
          actor: HUMAN_ACTOR,
        });
        store.registerScope({
          scopeId: fixture.init.scopeId,
          projectId: fixture.init.projectId,
          cloneInstanceId: fixture.init.cloneInstanceId,
          worktreeInstanceId: fixture.init.worktreeInstanceId,
          cloneRootPath: fixture.init.cloneRootPath,
          worktreePath: fixture.init.worktreePath,
          gitRef: fixture.init.gitRef,
          actor: HUMAN_ACTOR,
        });
      } finally {
        v9Db.close();
      }
      const v9BytesBefore = readFileSync(bound.dbPath);
      const hookV9 = handleClaudeCheckpointHook(
        { cwd: fixture.repoDir },
        { homeDir: fixture.homeDir, event: "Stop", throttleMs: 0 },
      );
      assert.deepEqual(hookV9.protocolOutput, { continue: true, suppressOutput: true });
      assert.equal(hookV9.written, false);
      assert.equal(hookV9.skippedReason, "CHECKPOINT_MIGRATION_REQUIRED");
      assert.equal(readFileSync(bound.dbPath).equals(v9BytesBefore), true, "Hook must never silently upgrade legacy v9 DB");
    } finally {
      cleanupFixture(fixture);
    }
  });
});

function loadProjectScope(fixture: Fixture): { readonly project: ProjectRecord; readonly scope: ScopeRecord } {
  const bound = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const project = store.getProject(bound.projectId);
    const scope = store.getScope(bound.projectId, bound.scopeId);
    if (!project || !scope) {
      throw new Error("Fixture project/scope missing");
    }
    return { project, scope };
  } finally {
    db.close();
  }
}

function listScopedTaskId(fixture: Fixture): string {
  const bound = resolveBoundScope({ cwd: fixture.repoDir, homeDir: fixture.homeDir });
  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const tasks = store.listTasks(bound.projectId, bound.scopeId);
    const open = tasks.find((t) => t.status === "ready" || t.status === "in_progress");
    if (!open) {
      throw new Error(`No open task found in fixture scope ${bound.scopeId}`);
    }
    return open.taskId;
  } finally {
    db.close();
  }
}
