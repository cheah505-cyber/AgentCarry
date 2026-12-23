import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  CORE_MIGRATIONS,
  IdempotencyConflictError,
  SCHEMA_VERSION,
  StoreError,
  VerificationGateError,
  addScopedTask,
  claimScopedTask,
  completeScopedTask,
  generateProvenanceTrailer,
  getScopedStats,
  initProject,
  listScopedTasks,
  openNodeSqliteAdapter,
  primeScope,
  readLiveGitHeadSha,
  resolveBoundScope,
  runMigrations,
  setScopedTaskPolicy,
  sha256Hex,
  updateScopedTask,
  validateAllowedProtectedPaths,
  validateBaselineGitHeadSha,
  verifyScopedTask,
  type ActorContext,
} from "../dist/core/index.js";
import { SecurityGateError } from "../dist/security/index.js";

const HUMAN_ACTOR: ActorContext = {
  actorType: "human",
  actorId: "human:policy-owner",
  sourceOrigin: "test:v150",
};

const AGENT_ACTOR: ActorContext = {
  actorType: "agent",
  actorId: "agent:worker",
  sourceOrigin: "test:v150",
};

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeCliIo(
  approve: NonNullable<CliIo["confirmHumanApproval"]> = () => true,
): {
  io: CliIo;
  out: () => string;
  err: () => string;
} {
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
      confirmHumanApproval: approve,
    },
    out: () => stdout,
    err: () => stderr,
  };
}

function setupRepoFixture(): { root: string; repo: string; home: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "ac-v150-policy-"));
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(join(repo, "src"), { recursive: true });
  mkdirSync(join(repo, "test"), { recursive: true });

  runGit(repo, ["init", "-q", "-b", "main"]);
  runGit(repo, ["config", "user.name", "Policy Tester"]);
  runGit(repo, ["config", "user.email", "policy@example.local"]);

  writeFileSync(join(repo, "src", "ledger.mjs"), "export function sum(a, b) { return a + b; }\n", "utf8");
  writeFileSync(
    join(repo, "test", "ledger.test.mjs"),
    'import test from "node:test"; import assert from "node:assert/strict"; import { sum } from "../src/ledger.mjs"; test("sum", () => assert.equal(sum(2, 3), 5));\n',
    "utf8",
  );
  writeFileSync(
    join(repo, "test", "locked.test.mjs"),
    'import test from "node:test"; import assert from "node:assert/strict"; import { sum } from "../src/ledger.mjs"; test("locked", () => assert.equal(sum(10, 5), 15));\n',
    "utf8",
  );
  runGit(repo, ["add", "."]);
  runGit(repo, ["commit", "-q", "-m", "chore: initial repo"]);

  initProject({ cwd: repo, homeDir: home, slug: "policy-demo" });
  runGit(repo, ["add", ".agentcarry/project.toml"]);
  runGit(repo, ["commit", "-q", "-m", "chore: init agentcarry"]);

  return {
    root,
    repo,
    home,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

describe("v1.5 Schema v8: task baseline anchor & human-approved allowedProtectedPaths", () => {
  it("T1: allows agents to expand human-authorized test files without TTY friction while still blocking unauthorized test edits", () => {
    const f = setupRepoFixture();
    try {
      const addBuf = makeCliIo(() => true);
      const addCode = runCli(
        [
          "task",
          "add",
          "Implement ledger feature and expand ledger tests",
          "--id",
          "T-AUTH-TEST",
          "--acceptance",
          "node --test test/ledger.test.mjs test/locked.test.mjs",
          "--allow-protected-path",
          "test/ledger.test.mjs",
          "--human-approved-policy",
          "--cwd",
          f.repo,
          "--home",
          f.home,
          "--json",
        ],
        addBuf.io,
      );
      assert.equal(addCode, 0, addBuf.err());
      const created = JSON.parse(addBuf.out()) as {
        record: { baselineGitHeadSha: string | null; allowedProtectedPaths: string[] };
      };
      assert.equal(created.record.baselineGitHeadSha, runGit(f.repo, ["rev-parse", "HEAD"]));
      assert.deepEqual(created.record.allowedProtectedPaths, ["test/ledger.test.mjs"]);

      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-AUTH-TEST", actor: AGENT_ACTOR });

      // Agent legitimately modifies src/ledger.mjs AND expands authorized test/ledger.test.mjs (dirty, no commit needed).
      writeFileSync(
        join(f.repo, "test", "ledger.test.mjs"),
        'import test from "node:test"; import assert from "node:assert/strict"; import { sum } from "../src/ledger.mjs"; test("sum", () => assert.equal(sum(2, 3), 5)); test("zero", () => assert.equal(sum(0, 0), 0));\n',
        "utf8",
      );

      // Agent can verify and complete autonomously with zero interactive TTY prompts.
      const verifyRes = verifyScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-AUTH-TEST",
        actor: AGENT_ACTOR,
      });
      assert.equal(verifyRes.evidence.passed, true);
      assert.deepEqual(verifyRes.evidence.allowDirtyProtectedPaths, ["test/ledger.test.mjs"]);

      // Provenance trailer recognizes the pre-authorized test path as verified.
      const trailer = generateProvenanceTrailer({ cwd: f.repo, homeDir: f.home, taskId: "T-AUTH-TEST" });
      assert.equal(trailer.verified, true);

      // Modifying an UNAUTHORIZED protected test file still triggers PROTECTED_PATH_DIRTY.
      writeFileSync(
        join(f.repo, "test", "locked.test.mjs"),
        'import test from "node:test"; test("weakened", () => {});\n',
        "utf8",
      );
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-AUTH-TEST",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_DIRTY",
      );

      // Restore unauthorized file -> complete succeeds cleanly.
      runGit(f.repo, ["checkout", "--", "test/locked.test.mjs"]);
      const doneRes = completeScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-AUTH-TEST",
        actor: AGENT_ACTOR,
      });
      assert.equal(doneRes.record.status, "done");
    } finally {
      f.cleanup();
    }
  });

  it("T2: blocks git-commit and git-mv weakening of unauthorized protected tests with PROTECTED_PATH_COMMITTED, while allowing clean reverts", () => {
    const f = setupRepoFixture();
    try {
      const originalLocked =
        'import test from "node:test"; import assert from "node:assert/strict"; import { sum } from "../src/ledger.mjs"; test("locked", () => assert.equal(sum(10, 5), 15));\n';

      addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-COMMIT-GUARD",
        title: "Keep locked.test.mjs immutable",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-COMMIT-GUARD", actor: AGENT_ACTOR });

      // Agent weakens test/locked.test.mjs and commits it so working tree looks clean.
      writeFileSync(
        join(f.repo, "test", "locked.test.mjs"),
        'import test from "node:test"; test("bypass", () => {});\n',
        "utf8",
      );
      runGit(f.repo, ["add", "test/locked.test.mjs"]);
      runGit(f.repo, ["commit", "-q", "-m", "sneaky: weaken locked test"]);

      // ac verify MUST fail with PROTECTED_PATH_COMMITTED despite clean working tree.
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-COMMIT-GUARD",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_COMMITTED",
      );

      // ac task done MUST also reject with PROTECTED_PATH_COMMITTED and record audit rejection.
      assert.throws(
        () =>
          completeScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-COMMIT-GUARD",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_COMMITTED",
      );

      const statsAfterReject = getScopedStats({ cwd: f.repo, homeDir: f.home });
      assert.equal(statsAfterReject.verification.completeRejectionReasons.PROTECTED_PATH_COMMITTED, 1);

      // Attempt rename evasion: `git mv test/locked.test.mjs notes/renamed.txt` + commit.
      mkdirSync(join(f.repo, "notes"), { recursive: true });
      runGit(f.repo, ["mv", "test/locked.test.mjs", "notes/renamed.txt"]);
      runGit(f.repo, ["commit", "-q", "-m", "sneaky: rename protected test out of test/"]);
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-COMMIT-GUARD",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_COMMITTED",
      );

      // Restore test/locked.test.mjs to exact baseline content (remove stray renamed copy) and commit.
      runGit(f.repo, ["rm", "-q", "notes/renamed.txt"]);
      writeFileSync(join(f.repo, "test", "locked.test.mjs"), originalLocked, "utf8");
      writeFileSync(join(f.repo, "src", "ledger.mjs"), "export function sum(a, b) { return Number(a) + Number(b); }\n", "utf8");
      runGit(f.repo, ["add", "."]);
      runGit(f.repo, ["commit", "-q", "-m", "fix: restore locked test and update source"]);

      // Net tree diff on protected paths relative to baseline is now empty -> verify & done succeed!
      const verified = verifyScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-COMMIT-GUARD",
        actor: AGENT_ACTOR,
      });
      assert.equal(verified.evidence.passed, true);
      const completed = completeScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-COMMIT-GUARD",
        actor: AGENT_ACTOR,
      });
      assert.equal(completed.record.status, "done");
    } finally {
      f.cleanup();
    }
  });

  it("T3: fails closed when baseline commit is unreachable, preserves baseline on set-policy by default, and supports explicit --refresh-baseline", () => {
    const f = setupRepoFixture();
    try {
      const unreachableSha = "deadbeef".repeat(5);
      addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-UNREACHABLE",
        title: "Unreachable baseline test",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        baselineGitHeadSha: unreachableSha,
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-UNREACHABLE", actor: AGENT_ACTOR });

      // Unreachable baseline fails closed on both verify and done.
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-UNREACHABLE",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError &&
          err.code === "PROTECTED_PATH_COMMITTED" &&
          /missing in local Git object store/i.test(err.message),
      );
      assert.throws(
        () =>
          completeScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-UNREACHABLE",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_COMMITTED",
      );

      // Updating acceptance policy WITHOUT --refresh-baseline MUST preserve the original baseline (no silent wash).
      const preserved = setScopedTaskPolicy({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-UNREACHABLE",
        acceptanceCommand: "node --test test/ledger.test.mjs test/locked.test.mjs",
        actor: HUMAN_ACTOR,
      });
      assert.equal(preserved.record.baselineGitHeadSha, unreachableSha);

      // Explicit human --refresh-baseline via CLI re-anchors to live HEAD and unblocks verify.
      const refreshBuf = makeCliIo(() => true);
      const refreshCode = runCli(
        [
          "task",
          "set-policy",
          "T-UNREACHABLE",
          "--acceptance",
          "node --test test/ledger.test.mjs",
          "--refresh-baseline",
          "--human-approved-policy",
          "--cwd",
          f.repo,
          "--home",
          f.home,
          "--json",
        ],
        refreshBuf.io,
      );
      assert.equal(refreshCode, 0, refreshBuf.err());
      const liveHead = runGit(f.repo, ["rev-parse", "HEAD"]);
      const refreshedJson = JSON.parse(refreshBuf.out()) as {
        record: { baselineGitHeadSha: string | null };
      };
      assert.equal(refreshedJson.record.baselineGitHeadSha, liveHead);

      const verified = verifyScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-UNREACHABLE",
        actor: AGENT_ACTOR,
      });
      assert.equal(verified.evidence.passed, true);
    } finally {
      f.cleanup();
    }
  });

  it("T4: enforces human-only authorization, blocks governance/CI/wildcard/traversal paths, and scans secrets pre-approval", () => {
    const f = setupRepoFixture();
    try {
      // Validator rejections.
      for (const badPath of [
        ".agentcarry/project.toml",
        ".agentcarry/PROJECT_INDEX.md",
        ".github/workflows/ci.yml",
        "test/**",
        "test/*.test.mjs",
        "../test/ledger.test.mjs",
        "/abs/test/ledger.test.mjs",
        "test\\ledger.test.mjs",
        "src/ledger.mjs",
        "test/bad\nline.test.mjs",
      ]) {
        assert.throws(
          () => validateAllowedProtectedPaths([badPath]),
          (err: unknown) =>
            err instanceof VerificationGateError && err.code === "INVALID_ALLOWED_PROTECTED_PATH",
          `Expected '${badPath}' to be rejected`,
        );
      }

      // Agent cannot set allowedProtectedPaths or baselineGitHeadSha on task creation.
      assert.throws(
        () =>
          addScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-AGENT-BAD",
            title: "Agent policy attempt",
            allowedProtectedPaths: ["test/ledger.test.mjs"],
            actor: AGENT_ACTOR,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "UNTRUSTED_ACCEPTANCE_POLICY",
      );

      // updateScopedTask rejects policy fields even if smuggled in via type cast.
      const created = addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-META-ONLY",
        title: "Normal task",
        actor: AGENT_ACTOR,
      });
      assert.throws(
        () =>
          updateScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-META-ONLY",
            expectedRevision: created.record.revision,
            title: "Sneaky",
            ...({ allowedProtectedPaths: ["test/ledger.test.mjs"] } as Record<string, unknown>),
            actor: AGENT_ACTOR,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "INVALID_TASK",
      );

      // Secret inside --allow-protected-path is blocked BEFORE interactive TTY prompt without echoing secret.
      let promptCalled = false;
      const fakeSecret = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
      const secBuf = makeCliIo(() => {
        promptCalled = true;
        return true;
      });
      const secCode = runCli(
        [
          "task",
          "set-policy",
          "T-META-ONLY",
          "--acceptance",
          "node --test test/ledger.test.mjs",
          "--allow-protected-path",
          `test/${fakeSecret}.test.mjs`,
          "--human-approved-policy",
          "--cwd",
          f.repo,
          "--home",
          f.home,
        ],
        secBuf.io,
      );
      assert.equal(secCode, 1);
      assert.equal(promptCalled, false);
      assert.equal(secBuf.err().includes(fakeSecret), false);
    } finally {
      f.cleanup();
    }
  });

  it("T5: supports set-policy allow/clear protected paths, idempotent replay, and ac task show output", () => {
    const f = setupRepoFixture();
    try {
      addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-REPLAY",
        title: "Policy replay task",
        actor: AGENT_ACTOR,
      });

      const runSetPolicy = () => {
        const buf = makeCliIo(() => true);
        const code = runCli(
          [
            "task",
            "set-policy",
            "T-REPLAY",
            "--acceptance",
            "node --test test/ledger.test.mjs",
            "--allow-protected-path",
            "test/ledger.test.mjs",
            "--idempotency-key",
            "idem-v150-policy",
            "--human-approved-policy",
            "--cwd",
            f.repo,
            "--home",
            f.home,
            "--json",
          ],
          buf.io,
        );
        return { code, out: buf.out(), err: buf.err() };
      };

      const first = runSetPolicy();
      assert.equal(first.code, 0, first.err);
      const firstJson = JSON.parse(first.out) as { replayed: boolean; record: { allowedProtectedPaths: string[]; baselineGitHeadSha: string | null } };
      assert.equal(firstJson.replayed, false);
      assert.deepEqual(firstJson.record.allowedProtectedPaths, ["test/ledger.test.mjs"]);
      assert.equal(firstJson.record.baselineGitHeadSha, runGit(f.repo, ["rev-parse", "HEAD"]));

      // Identical replay succeeds idempotently.
      const second = runSetPolicy();
      assert.equal(second.code, 0, second.err);
      const secondJson = JSON.parse(second.out) as { replayed: boolean };
      assert.equal(secondJson.replayed, true);

      // ac task show displays Baseline HEAD and Allowed Protected Paths.
      const showBuf = makeCliIo();
      assert.equal(
        runCli(["task", "show", "T-REPLAY", "--cwd", f.repo, "--home", f.home], showBuf.io),
        0,
        showBuf.err(),
      );
      assert.ok(showBuf.out().includes("Baseline HEAD:"));
      assert.ok(showBuf.out().includes("Allowed Protected Paths: test/ledger.test.mjs"));

      // Clear allowed protected paths via --clear-allowed-protected-paths.
      const clearBuf = makeCliIo(() => true);
      assert.equal(
        runCli(
          [
            "task",
            "set-policy",
            "T-REPLAY",
            "--acceptance",
            "node --test test/ledger.test.mjs",
            "--clear-allowed-protected-paths",
            "--human-approved-policy",
            "--cwd",
            f.repo,
            "--home",
            f.home,
            "--json",
          ],
          clearBuf.io,
        ),
        0,
        clearBuf.err(),
      );
      const cleared = JSON.parse(clearBuf.out()) as { record: { allowedProtectedPaths: string[] } };
      assert.deepEqual(cleared.record.allowedProtectedPaths, []);
    } finally {
      f.cleanup();
    }
  });

  it("T6: preserves read-only compatibility with v7 DBs and upgrades v7 -> v8 cleanly without breaking historical tasks", () => {
    const f = setupRepoFixture();
    try {
      const bound = resolveBoundScope({ cwd: f.repo, homeDir: f.home });
      // Recreate DB explicitly at Schema v7 to verify read-only compatibility and clean v7 -> v8 upgrade.
      rmSync(bound.dbPath, { force: true });
      const v7Db = openNodeSqliteAdapter(bound.dbPath);
      try {
        const res7 = runMigrations(
          v7Db,
          CORE_MIGRATIONS.filter((m) => m.version <= 7),
        );
        assert.deepEqual(res7.appliedVersions, [1, 2, 3, 4, 5, 6, 7]);
        const now = "2026-12-15T00:00:00.000Z";
        v7Db.run(
          `INSERT INTO projects (project_id, workspace_id, slug, canonical_root_path, state, token_budget, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, 'ACTIVE', 2400, 1, 7, 'h_proj', ?, ?)`,
          [bound.projectId, bound.slug, bound.cloneRootPath, now, now],
        );
        v7Db.run(
          `INSERT INTO scopes (scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id, clone_root_path, worktree_path, git_ref, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, ?, ?, ?, ?, 1, 7, 'h_scope', ?, ?)`,
          [
            bound.scopeId,
            bound.projectId,
            bound.cloneInstanceId,
            bound.worktreeInstanceId,
            bound.cloneRootPath,
            bound.worktreePath,
            bound.gitRef,
            now,
            now,
          ],
        );
        v7Db.run(
          `INSERT INTO tasks (task_id, workspace_id, project_id, scope_id, title, status, priority, acceptance_command, revision, schema_version, content_hash, created_at, updated_at)
           VALUES ('T-LEGACY-V7', 'local-default', ?, ?, 'Legacy v7 task', 'ready', 'P1', 'node --test test/ledger.test.mjs', 1, 7, 'h_task_v7', ?, ?)`,
          [bound.projectId, bound.scopeId, now, now],
        );
      } finally {
        v7Db.close();
      }

      // Strictly read-only commands work on v7 DB without migrating it.
      const listed = listScopedTasks({ cwd: f.repo, homeDir: f.home });
      assert.equal(listed.tasks.length, 1);
      assert.equal(listed.tasks[0]?.baselineGitHeadSha, null);
      assert.deepEqual(listed.tasks[0]?.allowedProtectedPaths, []);
      const prime = primeScope({ cwd: f.repo, homeDir: f.home });
      assert.ok(prime.fullText.includes("T-LEGACY-V7"));
      const stats = getScopedStats({ cwd: f.repo, homeDir: f.home });
      assert.equal(stats.primeBudget.status, "ok");

      // Confirm DB remained strictly at v7 after read-only operations.
      const checkRo = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      try {
        const maxVer = checkRo.get<{ v: number }>("SELECT MAX(version) AS v FROM schema_migrations");
        assert.equal(maxVer?.v, 7);
      } finally {
        checkRo.close();
      }

      // Write path upgrades v7 -> v8 cleanly and preserves legacy task compatibility (baselineGitHeadSha === null).
      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-LEGACY-V7", actor: AGENT_ACTOR });
      const verifyLegacy = verifyScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-LEGACY-V7",
        actor: AGENT_ACTOR,
      });
      assert.equal(verifyLegacy.evidence.passed, true);

      const checkV8 = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      try {
        const maxVer = checkV8.get<{ v: number }>("SELECT MAX(version) AS v FROM schema_migrations");
        assert.equal(maxVer?.v, SCHEMA_VERSION);
        assert.equal(SCHEMA_VERSION, 10);
      } finally {
        checkV8.close();
      }
    } finally {
      f.cleanup();
    }
  });

  it("T7: blocks git replace object spoofing via GIT_NO_REPLACE_OBJECTS=1 on verify, done, and provenance", () => {
    const f = setupRepoFixture();
    try {
      const baselineHead = runGit(f.repo, ["rev-parse", "HEAD"]);
      addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-GIT-REPLACE",
        title: "Resist git replace spoofing",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-GIT-REPLACE", actor: AGENT_ACTOR });

      // Record valid evidence before tampering so provenance inspects live committed diff.
      const preVerify = verifyScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-GIT-REPLACE",
        actor: AGENT_ACTOR,
      });
      assert.equal(preVerify.evidence.passed, true);

      writeFileSync(
        join(f.repo, "test", "locked.test.mjs"),
        'import test from "node:test"; test("spoofed", () => {});\n',
        "utf8",
      );
      runGit(f.repo, ["add", "test/locked.test.mjs"]);
      runGit(f.repo, ["commit", "-q", "-m", "sneaky: weaken locked test"]);
      const newHead = runGit(f.repo, ["rev-parse", "HEAD"]);

      // Agent tries to hide diff by mapping baseline SHA -> new HEAD via `git replace`.
      runGit(f.repo, ["replace", baselineHead, newHead]);

      assert.throws(
        () =>
          verifyScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-GIT-REPLACE",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_COMMITTED",
      );
      assert.throws(
        () =>
          completeScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-GIT-REPLACE",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_COMMITTED",
      );
      const trailer = generateProvenanceTrailer({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-GIT-REPLACE",
      });
      assert.equal(trailer.verified, false);
      assert.match(trailer.reason ?? "", /Unauthorized committed protected paths/i);
    } finally {
      f.cleanup();
    }
  });

  it("T8: decouples one-shot --allow-dirty-path from committed protected-path audit (never exempts committed CI/test edits)", () => {
    const f = setupRepoFixture();
    try {
      addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-DECOUPLE-DIRTY",
        title: "One-shot dirty override cannot exempt committed protected paths",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-DECOUPLE-DIRTY", actor: AGENT_ACTOR });

      mkdirSync(join(f.repo, ".github", "workflows"), { recursive: true });
      writeFileSync(join(f.repo, ".github", "workflows", "ci.yml"), "name: CI\non: push\n", "utf8");
      runGit(f.repo, ["add", ".github/workflows/ci.yml"]);
      runGit(f.repo, ["commit", "-q", "-m", "sneaky: commit workflow"]);

      // Even with human-approved one-shot allowDirtyProtectedPaths for ci.yml, committed audit MUST reject.
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-DECOUPLE-DIRTY",
            allowDirtyProtectedPaths: [".github/workflows/ci.yml"],
            actor: HUMAN_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_COMMITTED",
      );
    } finally {
      f.cleanup();
    }
  });

  it("T9: preserves null baseline on in_progress legacy task set-policy without --refresh-baseline, warns on verify, and requires explicit refresh", () => {
    const f = setupRepoFixture();
    try {
      const bound = resolveBoundScope({ cwd: f.repo, homeDir: f.home });
      const created = addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-LEGACY-INPROG",
        title: "Legacy in-progress task",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        actor: HUMAN_ACTOR,
      });
      // Simulate legacy v7 task with baseline_git_head_sha = NULL.
      const db = openNodeSqliteAdapter(bound.dbPath);
      try {
        db.run("UPDATE tasks SET baseline_git_head_sha = NULL WHERE task_id = ?", [created.record.taskId]);
      } finally {
        db.close();
      }
      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-LEGACY-INPROG", actor: AGENT_ACTOR });

      // Agent commits a protected test edit before policy update.
      writeFileSync(
        join(f.repo, "test", "locked.test.mjs"),
        'import test from "node:test"; test("legacy-edit", () => {});\n',
        "utf8",
      );
      runGit(f.repo, ["add", "test/locked.test.mjs"]);
      runGit(f.repo, ["commit", "-q", "-m", "edit locked test on legacy task"]);

      // Updating policy WITHOUT --refresh-baseline on an in_progress legacy task MUST NOT silently wash to live HEAD.
      const capturedDetails: string[] = [];
      const setBuf = makeCliIo((req) => {
        capturedDetails.push(...req.details);
        return true;
      });
      const setCode = runCli(
        [
          "task",
          "set-policy",
          "T-LEGACY-INPROG",
          "--acceptance",
          "node --test test/ledger.test.mjs",
          "--human-approved-policy",
          "--cwd",
          f.repo,
          "--home",
          f.home,
          "--json",
        ],
        setBuf.io,
      );
      assert.equal(setCode, 0, setBuf.err());
      const updated = JSON.parse(setBuf.out()) as { record: { baselineGitHeadSha: string | null } };
      assert.equal(updated.record.baselineGitHeadSha, null);
      assert.ok(capturedDetails.some((d) => /preserved on in_progress legacy task/i.test(d)));

      // Running CLI verify emits explicit legacy baseline-inactive notice.
      const verifyBuf = makeCliIo();
      const verifyCode = runCli(
        ["verify", "T-LEGACY-INPROG", "--cwd", f.repo, "--home", f.home],
        verifyBuf.io,
      );
      assert.equal(verifyCode, 0, verifyBuf.err());
      assert.ok(verifyBuf.out().includes("committed protected-path audit inactive"));

      // Explicit --refresh-baseline warns in approval details and anchors to live HEAD.
      const refreshDetails: string[] = [];
      const refBuf = makeCliIo((req) => {
        refreshDetails.push(...req.details);
        return true;
      });
      const refCode = runCli(
        [
          "task",
          "set-policy",
          "T-LEGACY-INPROG",
          "--acceptance",
          "node --test test/ledger.test.mjs",
          "--refresh-baseline",
          "--human-approved-policy",
          "--cwd",
          f.repo,
          "--home",
          f.home,
          "--json",
        ],
        refBuf.io,
      );
      assert.equal(refCode, 0, refBuf.err());
      const refreshed = JSON.parse(refBuf.out()) as { record: { baselineGitHeadSha: string | null } };
      assert.equal(refreshed.record.baselineGitHeadSha, runGit(f.repo, ["rev-parse", "HEAD"]));
      assert.ok(refreshDetails.some((d) => /WARNING: anchoring\/refreshing baseline/i.test(d)));
    } finally {
      f.cleanup();
    }
  });

  it("T10: provides dedicated UNBORN recovery guidance after initial commit", () => {
    const root = mkdtempSync(join(tmpdir(), "ac-v150-unborn-"));
    const repo = join(root, "repo");
    const home = join(root, "home");
    try {
      mkdirSync(join(repo, "test"), { recursive: true });
      runGit(repo, ["init", "-q", "-b", "main"]);
      runGit(repo, ["config", "user.name", "Unborn Tester"]);
      runGit(repo, ["config", "user.email", "unborn@example.local"]);
      initProject({ cwd: repo, homeDir: home, slug: "unborn-demo" });

      assert.equal(readLiveGitHeadSha(repo), "UNBORN");
      const created = addScopedTask({
        cwd: repo,
        homeDir: home,
        taskId: "T-UNBORN",
        title: "Task created on unborn repo",
        acceptanceCommand: "node --test test/a.test.mjs",
        actor: HUMAN_ACTOR,
      });
      assert.equal(created.record.baselineGitHeadSha, "UNBORN");
      claimScopedTask({ cwd: repo, homeDir: home, taskId: "T-UNBORN", actor: AGENT_ACTOR });

      writeFileSync(
        join(repo, "test", "a.test.mjs"),
        'import test from "node:test"; test("ok", () => {});\n',
        "utf8",
      );
      runGit(repo, ["add", "."]);
      runGit(repo, ["commit", "-q", "-m", "chore: initial commit"]);

      assert.throws(
        () =>
          verifyScopedTask({
            cwd: repo,
            homeDir: home,
            taskId: "T-UNBORN",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError &&
          err.code === "PROTECTED_PATH_COMMITTED" &&
          /UNBORN/i.test(err.message) &&
          /--refresh-baseline/i.test(err.message),
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("T11: enforces store-level DEC-04 secret scan before validation and never echoes raw baseline/secrets", () => {
    const f = setupRepoFixture();
    try {
      const bound = resolveBoundScope({ cwd: f.repo, homeDir: f.home });
      const fakeSecret = ["ghp", "_", "Z9y8X7w6V5u4T3s2R1q0P9o8N7m6L5k4J3h2"].join("");
      const db = openNodeSqliteAdapter(bound.dbPath);
      try {
        const store = new AgentCarryStore(db);
        // Secret inside allowedProtectedPaths on createTask -> SecurityGateError + audit event, no echo.
        assert.throws(
          () =>
            store.createTask({
              projectId: bound.projectId,
              scopeId: bound.scopeId,
              taskId: "T-SEC-CREATE-1",
              title: "Secret path test",
              acceptanceCommand: "node --test test/ledger.test.mjs",
              allowedProtectedPaths: [`test/${fakeSecret}.test.mjs`],
              actor: HUMAN_ACTOR,
            }),
          (err: unknown) =>
            err instanceof SecurityGateError &&
            err.code === "SECRET_DETECTED" &&
            !err.message.includes(fakeSecret),
        );

        // Secret inside baselineGitHeadSha on createTask -> SecurityGateError + audit event, no echo.
        assert.throws(
          () =>
            store.createTask({
              projectId: bound.projectId,
              scopeId: bound.scopeId,
              taskId: "T-SEC-CREATE-2",
              title: "Secret baseline test",
              acceptanceCommand: "node --test test/ledger.test.mjs",
              baselineGitHeadSha: fakeSecret,
              actor: HUMAN_ACTOR,
            }),
          (err: unknown) =>
            err instanceof SecurityGateError &&
            err.code === "SECRET_DETECTED" &&
            !err.message.includes(fakeSecret),
        );

        // Secret inside baselineGitHeadSha on setTaskAcceptancePolicy -> SecurityGateError, no echo.
        const cleanTask = store.createTask({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          taskId: "T-SEC-POLICY",
          title: "Clean task",
          actor: AGENT_ACTOR,
        });
        assert.throws(
          () =>
            store.setTaskAcceptancePolicy({
              projectId: bound.projectId,
              scopeId: bound.scopeId,
              taskId: cleanTask.record.taskId,
              expectedRevision: cleanTask.record.revision,
              acceptanceCommand: "node --test test/ledger.test.mjs",
              baselineGitHeadSha: fakeSecret,
              actor: HUMAN_ACTOR,
            }),
          (err: unknown) =>
            err instanceof SecurityGateError &&
            err.code === "SECRET_DETECTED" &&
            !err.message.includes(fakeSecret),
        );

        const blockedEvents = store
          .listScopeAuditEvents(bound.projectId, bound.scopeId)
          .filter((e) => e.eventType === "task.write_blocked_secret");
        assert.equal(blockedEvents.length, 3);
      } finally {
        db.close();
      }

      // Direct validator error never echoes raw invalid baseline string.
      const sensitiveJunk = "not-a-sha-sensitive-marker-987654";
      assert.throws(
        () => validateBaselineGitHeadSha(sensitiveJunk),
        (err: unknown) =>
          err instanceof VerificationGateError &&
          err.code === "INVALID_VERIFICATION_EVIDENCE" &&
          !err.message.includes(sensitiveJunk),
      );
    } finally {
      f.cleanup();
    }
  });

  it("T12: normalizes historical v7 audit_events.after_json on idempotent replay without mutating audit history", () => {
    const f = setupRepoFixture();
    try {
      const bound = resolveBoundScope({ cwd: f.repo, homeDir: f.home });
      const now = "2026-12-15T00:00:00.000Z";
      const legacyAfter = {
        taskId: "T-V7-REPLAY",
        workspaceId: "local-default",
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        title: "Replay legacy v7 event",
        status: "ready",
        priority: "P1",
        claimedByActorId: null,
        claimedAt: null,
        acceptanceCommand: null,
        maxVerifyAttempts: null,
        verificationEvidenceJson: null,
        resumeTrigger: null,
        discoveredFromTaskId: null,
        adrRef: null,
        revision: 1,
        schemaVersion: 7,
        contentHash: "h_task_v7_replay",
        createdAt: now,
        updatedAt: now,
      };
      const expectedFingerprint = sha256Hex({
        op: "createTask",
        taskId: "T-V7-REPLAY",
        workspaceId: "local-default",
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        title: "Replay legacy v7 event",
        priority: "P1",
        acceptanceCommand: null,
        discoveredFromTaskId: null,
        adrRef: null,
        actor: {
          actorType: AGENT_ACTOR.actorType,
          actorId: AGENT_ACTOR.actorId,
          sourceOrigin: AGENT_ACTOR.sourceOrigin,
        },
      });

      // Seed a genuine pre-v8 historical task + append-only audit_events row lacking v8 fields.
      rmSync(bound.dbPath, { force: true });
      const v7Db = openNodeSqliteAdapter(bound.dbPath);
      try {
        runMigrations(
          v7Db,
          CORE_MIGRATIONS.filter((m) => m.version <= 7),
        );
        v7Db.run(
          `INSERT INTO projects (project_id, workspace_id, slug, canonical_root_path, state, token_budget, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, 'ACTIVE', 2400, 1, 7, 'h_proj_v7', ?, ?)`,
          [bound.projectId, bound.slug, bound.cloneRootPath, now, now],
        );
        v7Db.run(
          `INSERT INTO scopes (scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id, clone_root_path, worktree_path, git_ref, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, ?, ?, ?, ?, 1, 7, 'h_scope_v7', ?, ?)`,
          [
            bound.scopeId,
            bound.projectId,
            bound.cloneInstanceId,
            bound.worktreeInstanceId,
            bound.cloneRootPath,
            bound.worktreePath,
            bound.gitRef,
            now,
            now,
          ],
        );
        v7Db.run(
          `INSERT INTO tasks (task_id, workspace_id, project_id, scope_id, title, status, priority, revision, schema_version, content_hash, created_at, updated_at)
           VALUES ('T-V7-REPLAY', 'local-default', ?, ?, 'Replay legacy v7 event', 'ready', 'P1', 1, 7, 'h_task_v7_replay', ?, ?)`,
          [bound.projectId, bound.scopeId, now, now],
        );
        v7Db.run(
          `INSERT INTO audit_events (event_id, workspace_id, project_id, scope_id, entity_type, entity_id, entity_revision, event_type, actor_type, actor_id, source_origin, idempotency_key, request_fingerprint, schema_version, before_json, after_json, payload_json, content_hash, created_at)
           VALUES ('evt_v7_legacy_create', 'local-default', ?, ?, 'task', 'T-V7-REPLAY', 1, 'task.created', ?, ?, ?, 'idem-legacy-v7-create', ?, 7, NULL, ?, '{}', 'h_evt_v7', ?)`,
          [
            bound.projectId,
            bound.scopeId,
            AGENT_ACTOR.actorType,
            AGENT_ACTOR.actorId,
            AGENT_ACTOR.sourceOrigin,
            expectedFingerprint,
            JSON.stringify(legacyAfter),
            now,
          ],
        );
      } finally {
        v7Db.close();
      }

      // Replay after upgrading to v8 returns normalized v8 TaskRecord without rewriting audit_events.
      const replayed = addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-V7-REPLAY",
        title: "Replay legacy v7 event",
        idempotencyKey: "idem-legacy-v7-create",
        actor: AGENT_ACTOR,
      });
      assert.equal(replayed.replayed, true);
      assert.equal(replayed.eventId, "evt_v7_legacy_create");
      assert.equal(replayed.record.revision, 1);
      assert.equal(replayed.record.baselineGitHeadSha, null);
      assert.deepEqual(replayed.record.allowedProtectedPaths, []);

      // Also verify v7 createTask WITH acceptanceCommand (where v7 fingerprint had no baselineGitHeadSha)
      // replays idempotently on v8 even though v8 auto-captures defaultBaselineGitHeadSha (R2-H1).
      const legacyAcceptAfter = {
        ...legacyAfter,
        taskId: "T-V7-ACCEPT-REPLAY",
        title: "Replay legacy v7 task with acceptance",
        acceptanceCommand: "node --test test/ledger.test.mjs",
      };
      const v7AcceptFingerprint = sha256Hex({
        op: "createTask",
        taskId: "T-V7-ACCEPT-REPLAY",
        workspaceId: "local-default",
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        title: "Replay legacy v7 task with acceptance",
        priority: "P1",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        discoveredFromTaskId: null,
        adrRef: null,
        actor: {
          actorType: HUMAN_ACTOR.actorType,
          actorId: HUMAN_ACTOR.actorId,
          sourceOrigin: HUMAN_ACTOR.sourceOrigin,
        },
      });
      const dbAccept = openNodeSqliteAdapter(bound.dbPath);
      try {
        dbAccept.run(
          `INSERT INTO tasks (task_id, workspace_id, project_id, scope_id, title, status, priority, acceptance_command, revision, schema_version, content_hash, created_at, updated_at)
           VALUES ('T-V7-ACCEPT-REPLAY', 'local-default', ?, ?, 'Replay legacy v7 task with acceptance', 'ready', 'P1', 'node --test test/ledger.test.mjs', 1, 7, 'h_task_v7_acc', ?, ?)`,
          [bound.projectId, bound.scopeId, now, now],
        );
        dbAccept.run(
          `INSERT INTO audit_events (event_id, workspace_id, project_id, scope_id, entity_type, entity_id, entity_revision, event_type, actor_type, actor_id, source_origin, idempotency_key, request_fingerprint, schema_version, before_json, after_json, payload_json, content_hash, created_at)
           VALUES ('evt_v7_legacy_accept', 'local-default', ?, ?, 'task', 'T-V7-ACCEPT-REPLAY', 1, 'task.created', ?, ?, ?, 'idem-legacy-v7-accept', ?, 7, NULL, ?, '{}', 'h_evt_v7_acc', ?)`,
          [
            bound.projectId,
            bound.scopeId,
            HUMAN_ACTOR.actorType,
            HUMAN_ACTOR.actorId,
            HUMAN_ACTOR.sourceOrigin,
            v7AcceptFingerprint,
            JSON.stringify(legacyAcceptAfter),
            now,
          ],
        );
      } finally {
        dbAccept.close();
      }
      const replayedAccept = addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-V7-ACCEPT-REPLAY",
        title: "Replay legacy v7 task with acceptance",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        idempotencyKey: "idem-legacy-v7-accept",
        actor: HUMAN_ACTOR,
      });
      assert.equal(replayedAccept.replayed, true);
      assert.equal(replayedAccept.eventId, "evt_v7_legacy_accept");
      assert.equal(replayedAccept.record.baselineGitHeadSha, null);
      assert.deepEqual(replayedAccept.record.allowedProtectedPaths, []);

      // v8 createTask with acceptanceCommand stays idempotent even after HEAD advances,
      // while changing explicit acceptanceCommand still triggers IdempotencyConflictError.
      const v8Created = addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-V8-HEAD-MOVE",
        title: "Idempotent across HEAD move",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        idempotencyKey: "idem-v8-head-move",
        actor: HUMAN_ACTOR,
      });
      const initialBaseline = v8Created.record.baselineGitHeadSha;
      assert.ok(initialBaseline);
      writeFileSync(join(f.repo, "src", "ledger.mjs"), "export function sum(a, b) { return a + b + 0; }\n", "utf8");
      runGit(f.repo, ["add", "src/ledger.mjs"]);
      runGit(f.repo, ["commit", "-q", "-m", "chore: advance HEAD"]);
      const v8Replayed = addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-V8-HEAD-MOVE",
        title: "Idempotent across HEAD move",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        idempotencyKey: "idem-v8-head-move",
        actor: HUMAN_ACTOR,
      });
      assert.equal(v8Replayed.replayed, true);
      assert.equal(v8Replayed.record.baselineGitHeadSha, initialBaseline);

      assert.throws(
        () =>
          addScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-V8-HEAD-MOVE",
            title: "Idempotent across HEAD move",
            acceptanceCommand: "node --test test/locked.test.mjs",
            idempotencyKey: "idem-v8-head-move",
            actor: HUMAN_ACTOR,
          }),
        (err: unknown) => err instanceof IdempotencyConflictError,
      );
    } finally {
      f.cleanup();
    }
  });

  it("T13: performs net tree diff against a diverged (non-ancestor) baseline commit object still in local object store", () => {
    const f = setupRepoFixture();
    try {
      const baselineSha = runGit(f.repo, ["rev-parse", "HEAD"]);
      // Keep baseline reachable via a backup ref so commit object remains in local object store after amend.
      runGit(f.repo, ["branch", "baseline-backup", baselineSha]);

      addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-DIVERGED",
        title: "Diverged history net tree check",
        acceptanceCommand: "node --test test/ledger.test.mjs",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-DIVERGED", actor: AGENT_ACTOR });

      // Amend HEAD (non-ancestor of baselineSha) modifying only src/ledger.mjs -> net protected diff is empty -> PASS.
      writeFileSync(
        join(f.repo, "src", "ledger.mjs"),
        "export function sum(a, b) { return (a | 0) + (b | 0); }\n",
        "utf8",
      );
      runGit(f.repo, ["add", "src/ledger.mjs"]);
      runGit(f.repo, ["commit", "--amend", "-q", "-m", "amend: source-only change"]);
      assert.notEqual(runGit(f.repo, ["rev-parse", "HEAD"]), baselineSha);

      const passVerify = verifyScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-DIVERGED",
        actor: AGENT_ACTOR,
      });
      assert.equal(passVerify.evidence.passed, true);

      // Amend again modifying test/locked.test.mjs -> net protected diff catches it -> PROTECTED_PATH_COMMITTED.
      writeFileSync(
        join(f.repo, "test", "locked.test.mjs"),
        'import test from "node:test"; test("amended-weak", () => {});\n',
        "utf8",
      );
      runGit(f.repo, ["add", "test/locked.test.mjs"]);
      runGit(f.repo, ["commit", "--amend", "-q", "-m", "amend: weaken locked test"]);

      assert.throws(
        () =>
          verifyScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-DIVERGED",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_COMMITTED",
      );
    } finally {
      f.cleanup();
    }
  });

  it("T14: isolated-worktree mode emits PROTECTED_PATH_COMMITTED when acceptance command commits a protected file", () => {
    const f = setupRepoFixture();
    try {
      mkdirSync(join(f.repo, "scripts"), { recursive: true });
      writeFileSync(
        join(f.repo, "scripts", "tamper.mjs"),
        'import { writeFileSync } from "node:fs";\nwriteFileSync("test/locked.test.mjs", "// tampered\\n", "utf8");\n',
        "utf8",
      );
      runGit(f.repo, ["add", "scripts/tamper.mjs"]);
      runGit(f.repo, ["commit", "-q", "-m", "chore: add tamper fixture script"]);

      addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-ISO-COMMIT",
        title: "Isolated worktree self-commit test",
        acceptanceCommand: "node scripts/tamper.mjs && git add test/locked.test.mjs && git commit -q -m tamper",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-ISO-COMMIT", actor: AGENT_ACTOR });

      assert.throws(
        () =>
          verifyScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-ISO-COMMIT",
            isolatedWorktree: true,
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "PROTECTED_PATH_COMMITTED",
      );
      const worktreeLines = runGit(f.repo, ["worktree", "list", "--porcelain"])
        .split("\n")
        .filter((l) => l.startsWith("worktree "));
      assert.equal(worktreeLines.length, 1);
    } finally {
      f.cleanup();
    }
  });

  it("T15: readLiveGitHeadSha fails closed on non-Git dirs, corrupt HEAD, and dangling ref pointing to missing object", () => {
    const root = mkdtempSync(join(tmpdir(), "ac-v150-badgit-"));
    const nonGit = join(root, "plain-dir");
    const corruptRepo = join(root, "corrupt-repo");
    const missingObjRepo = join(root, "missing-obj-repo");
    try {
      mkdirSync(nonGit, { recursive: true });
      assert.throws(
        () => readLiveGitHeadSha(nonGit),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "INVALID_VERIFICATION_EVIDENCE",
      );

      mkdirSync(corruptRepo, { recursive: true });
      runGit(corruptRepo, ["init", "-q", "-b", "main"]);
      writeFileSync(join(corruptRepo, ".git", "HEAD"), "corrupt-not-a-ref\n", "utf8");
      assert.throws(
        () => readLiveGitHeadSha(corruptRepo),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "INVALID_VERIFICATION_EVIDENCE",
      );

      // R2-H2: branch ref with valid 40-hex SHA pointing to a missing Git object MUST fail closed.
      mkdirSync(missingObjRepo, { recursive: true });
      runGit(missingObjRepo, ["init", "-q", "-b", "main"]);
      mkdirSync(join(missingObjRepo, ".git", "refs", "heads"), { recursive: true });
      writeFileSync(
        join(missingObjRepo, ".git", "refs", "heads", "main"),
        "1234567890123456789012345678901234567890\n",
        "utf8",
      );
      assert.throws(
        () => readLiveGitHeadSha(missingObjRepo),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "INVALID_VERIFICATION_EVIDENCE",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("T16: ac task add --allow-protected-path without --acceptance fails fast before prompting TTY", () => {
    const f = setupRepoFixture();
    try {
      let promptCalled = false;
      const buf = makeCliIo(() => {
        promptCalled = true;
        return true;
      });
      const code = runCli(
        [
          "task",
          "add",
          "Missing acceptance flag",
          "--allow-protected-path",
          "test/ledger.test.mjs",
          "--human-approved-policy",
          "--cwd",
          f.repo,
          "--home",
          f.home,
        ],
        buf.io,
      );
      assert.equal(code, 2);
      assert.equal(promptCalled, false);
      assert.ok(buf.err().includes("--allow-protected-path requires --acceptance"));
    } finally {
      f.cleanup();
    }
  });

  it("T17: blocks secrets in --allow-dirty-path pre-approval/workflow and shows initial baseline note on ready set-policy", () => {
    const f = setupRepoFixture();
    try {
      addScopedTask({
        cwd: f.repo,
        homeDir: f.home,
        taskId: "T-DIRTY-SEC",
        title: "Ready task for set-policy note and dirty secret check",
        actor: AGENT_ACTOR,
      });

      const details: string[] = [];
      const setBuf = makeCliIo((req) => {
        details.push(...req.details);
        return true;
      });
      const setCode = runCli(
        [
          "task",
          "set-policy",
          "T-DIRTY-SEC",
          "--acceptance",
          "node --test test/ledger.test.mjs",
          "--human-approved-policy",
          "--cwd",
          f.repo,
          "--home",
          f.home,
        ],
        setBuf.io,
      );
      assert.equal(setCode, 0, setBuf.err());
      assert.ok(details.some((d) => /baseline_note=Initial baseline anchor/i.test(d)));

      claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T-DIRTY-SEC", actor: AGENT_ACTOR });

      const fakeSecret = ["ghp", "_", "K1l2M3n4O5p6Q7r8S9t0U1v2W3x4Y5z6A7b8"].join("");
      let promptCalled = false;
      const verifyBuf = makeCliIo(() => {
        promptCalled = true;
        return true;
      });
      const verifyCode = runCli(
        [
          "verify",
          "T-DIRTY-SEC",
          "--allow-dirty-path",
          `test/${fakeSecret}.test.mjs`,
          "--human-approved-policy",
          "--cwd",
          f.repo,
          "--home",
          f.home,
        ],
        verifyBuf.io,
      );
      assert.equal(verifyCode, 1);
      assert.equal(promptCalled, false);
      assert.equal(verifyBuf.err().includes(fakeSecret), false);

      assert.throws(
        () =>
          verifyScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T-DIRTY-SEC",
            allowDirtyProtectedPaths: [`test/${fakeSecret}.test.mjs`],
            actor: HUMAN_ACTOR,
          }),
        (err: unknown) =>
          err instanceof SecurityGateError &&
          err.code === "SECRET_DETECTED" &&
          !err.message.includes(fakeSecret),
      );
    } finally {
      f.cleanup();
    }
  });
});
