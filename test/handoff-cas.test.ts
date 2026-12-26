import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli } from "../dist/index.js";
import {
  AgentCarryStore,
  openNodeSqliteAdapter,
  resolveBoundScope,
  runMigrations,
} from "../dist/core/index.js";

function initTempRepo(): { root: string; repoDir: string; homeDir: string; cleanup: () => void } {
  const root = mkdtempSync(join(tmpdir(), "ac-handoff-cas-"));
  const repoDir = join(root, "repo");
  const homeDir = join(root, "home");
  execFileSync("git", ["init", "-b", "main", repoDir], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.name", "Test User"], { stdio: "ignore" });
  execFileSync("git", ["-C", repoDir, "config", "user.email", "test@example.com"], {
    stdio: "ignore",
  });
  return {
    root,
    repoDir,
    homeDir,
    cleanup: () => rmSync(root, { recursive: true, force: true }),
  };
}

function invoke(args: string[]): { code: number; stdout: string; stderr: string } {
  let stdout = "";
  let stderr = "";
  const code = runCli(args, {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
  });
  return { code, stdout, stderr };
}

describe("HANDOFF-CAS-01 optional optimistic-lock guard", () => {
  it("guards concurrent same-branch handoff saves, enforces idempotency isolation, and keeps --json stdout empty on failure", () => {
    const env = initTempRepo();
    try {
      const initRes = invoke(["init", "--cwd", env.repoDir, "--home", env.homeDir]);
      assert.equal(initRes.code, 0, initRes.stderr);

      // 1. Expect "none" succeeds when no active handoff exists.
      const first = invoke([
        "handoff",
        "save",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
        "--done",
        "First step",
        "--next",
        "Second step",
        "--expected-handoff-id",
        "none",
        "--idempotency-key",
        "cas-key-1",
        "--json",
      ]);
      assert.equal(first.code, 0, first.stderr);
      const firstJson = JSON.parse(first.stdout) as { record: { handoffId: string }; replayed: boolean };
      assert.equal(firstJson.replayed, false);
      const firstId = firstJson.record.handoffId;

      // 2. Idempotent replay with the same key and expected-handoff-id succeeds.
      const replay = invoke([
        "handoff",
        "save",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
        "--done",
        "First step",
        "--next",
        "Second step",
        "--expected-handoff-id",
        "none",
        "--idempotency-key",
        "cas-key-1",
        "--json",
      ]);
      assert.equal(replay.code, 0, replay.stderr);
      const replayJson = JSON.parse(replay.stdout) as { record: { handoffId: string }; replayed: boolean };
      assert.equal(replayJson.replayed, true);
      assert.equal(replayJson.record.handoffId, firstId);

      // 3. Same idempotency key with different expected-handoff-id (or omitted) is rejected as idempotency conflict.
      const keyConflictDifferent = invoke([
        "handoff",
        "save",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
        "--done",
        "First step",
        "--next",
        "Second step",
        "--expected-handoff-id",
        firstId,
        "--idempotency-key",
        "cas-key-1",
        "--json",
      ]);
      assert.equal(keyConflictDifferent.code, 1);
      assert.equal(keyConflictDifferent.stdout, "");
      assert.match(keyConflictDifferent.stderr, /different request payload/i);

      const keyConflictOmitted = invoke([
        "handoff",
        "save",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
        "--done",
        "First step",
        "--next",
        "Second step",
        "--idempotency-key",
        "cas-key-1",
        "--json",
      ]);
      assert.equal(keyConflictOmitted.code, 1);
      assert.equal(keyConflictOmitted.stdout, "");
      assert.match(keyConflictOmitted.stderr, /different request payload/i);

      // 4. Expect "none" fails once an active handoff exists.
      const noneConflict = invoke([
        "handoff",
        "save",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
        "--done",
        "Stale writer",
        "--next",
        "Should fail",
        "--expected-handoff-id",
        "none",
        "--json",
      ]);
      assert.equal(noneConflict.code, 1);
      assert.equal(noneConflict.stdout, "");
      assert.match(noneConflict.stderr, /\[HANDOFF_CONFLICT\] Active handoff mismatch/);

      // 5. Stale handoff ID fails without echoing raw expected ID or replacing active handoff.
      const staleId = "hoff_stale_00000000";
      const staleConflict = invoke([
        "handoff",
        "save",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
        "--done",
        "Concurrent writer",
        "--next",
        "Should fail",
        "--expected-handoff-id",
        staleId,
      ]);
      assert.equal(staleConflict.code, 1);
      assert.match(staleConflict.stderr, /\[HANDOFF_CONFLICT\] Active handoff mismatch/);
      assert.equal(staleConflict.stderr.includes(staleId), false);

      // Verify first handoff is still active.
      const activeCheck = invoke(["handoff", "show", "--cwd", env.repoDir, "--home", env.homeDir, "--json"]);
      assert.equal(activeCheck.code, 0, activeCheck.stderr);
      const activeJson = JSON.parse(activeCheck.stdout) as { handoff: { handoffId: string } };
      assert.equal(activeJson.handoff.handoffId, firstId);

      // 6. Matching active handoff ID succeeds and archives the previous one.
      const second = invoke([
        "handoff",
        "save",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
        "--done",
        "Second step",
        "--next",
        "Third step",
        "--expected-handoff-id",
        firstId,
        "--json",
      ]);
      assert.equal(second.code, 0, second.stderr);
      const secondJson = JSON.parse(second.stdout) as { record: { handoffId: string } };
      assert.notEqual(secondJson.record.handoffId, firstId);

      // 7. Empty, whitespace-only, and control-char values exit 2 without echoing raw input.
      for (const badVal of ["", "   ", "\t", "hoff_ctrl\u0007"]) {
        const badFlag = invoke([
          "handoff",
          "save",
          "--cwd",
          env.repoDir,
          "--home",
          env.homeDir,
          "--done",
          "Bad flag",
          "--next",
          "Fail",
          "--expected-handoff-id",
          badVal,
        ]);
        assert.equal(badFlag.code, 2, `expected exit 2 for ${JSON.stringify(badVal)}`);
        if (badVal.trim().length > 0) {
          assert.equal(badFlag.stderr.includes(badVal), false);
        }
      }
    } finally {
      env.cleanup();
    }
  });

  it("blocks high-confidence secret tokens in expectedHandoffId without echoing plaintext and records blocked audit", () => {
    const env = initTempRepo();
    try {
      assert.equal(invoke(["init", "--cwd", env.repoDir, "--home", env.homeDir]).code, 0);
      const syntheticToken = `ghp_${"A1b2C3d4".repeat(4)}9999`;

      const cliRes = invoke([
        "handoff",
        "save",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
        "--done",
        "Attempt with token",
        "--next",
        "Should block",
        "--expected-handoff-id",
        syntheticToken,
        "--json",
      ]);
      assert.equal(cliRes.code, 1);
      assert.equal(cliRes.stdout, "");
      assert.equal(cliRes.stderr.includes(syntheticToken), false);
      assert.match(cliRes.stderr, /GITHUB_TOKEN@expectedHandoffId/);

      const bound = resolveBoundScope({ cwd: env.repoDir, homeDir: env.homeDir });
      const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      try {
        const events = db.all("SELECT event_type, payload_json FROM audit_events") as {
          event_type: string;
          payload_json: string;
        }[];
        const blocked = events.filter((row) => row.event_type === "handoff.write_blocked_secret");
        assert.equal(blocked.length, 1);
        assert.equal(JSON.stringify(events).includes(syntheticToken), false);
      } finally {
        db.close();
      }
    } finally {
      env.cleanup();
    }
  });

  it("rolls back saveHandoffWithLessons cleanly on CAS conflict", () => {
    const env = initTempRepo();
    try {
      assert.equal(invoke(["init", "--cwd", env.repoDir, "--home", env.homeDir]).code, 0);
      const bound = resolveBoundScope({ cwd: env.repoDir, homeDir: env.homeDir });
      const db = openNodeSqliteAdapter(bound.dbPath);
      try {
        runMigrations(db);
        const store = new AgentCarryStore(db);
        const first = store.saveHandoff({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          doneSummary: "Initial",
          nextFirstAction: "Next",
          actor: { actorType: "cli_unverified", actorId: "cli:test", sourceOrigin: "test" },
        });
        const beforeHandoffs = db.all("SELECT handoff_id FROM handoffs").length;
        const beforeMemories = db.all("SELECT entry_id FROM memory_entries").length;
        const beforeEvents = db.all("SELECT event_id FROM audit_events").length;

        assert.throws(
          () =>
            store.saveHandoffWithLessons({
              projectId: bound.projectId,
              scopeId: bound.scopeId,
              doneSummary: "Conflicting",
              nextFirstAction: "Should rollback",
              lessons: ["Never overwrite active handoff without matching expected id"],
              expectedHandoffId: "hoff_stale_rollback",
              worktreePath: bound.worktreePath,
              actor: { actorType: "cli_unverified", actorId: "cli:test", sourceOrigin: "test" },
            }),
          (err: Error & { code?: string }) => {
            assert.equal(err.code, "HANDOFF_CONFLICT");
            assert.equal(err.message.includes("hoff_stale_rollback"), false);
            return true;
          },
        );

        assert.equal(db.all("SELECT handoff_id FROM handoffs").length, beforeHandoffs);
        assert.equal(db.all("SELECT entry_id FROM memory_entries").length, beforeMemories);
        assert.equal(db.all("SELECT event_id FROM audit_events").length, beforeEvents);
        assert.equal(
          store.getActiveHandoff(bound.projectId, bound.scopeId)?.handoffId,
          first.record.handoffId,
        );
      } finally {
        db.close();
      }
    } finally {
      env.cleanup();
    }
  });

  it("guides callers to park an approval ticket when ac verify lacks trusted acceptanceCommand", () => {
    const env = initTempRepo();
    try {
      assert.equal(invoke(["init", "--cwd", env.repoDir, "--home", env.homeDir]).code, 0);
      const addRes = invoke([
        "task",
        "add",
        "Missing policy task",
        "--id",
        "T-NO-POLICY",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
      ]);
      assert.equal(addRes.code, 0, addRes.stderr);
      const claimRes = invoke([
        "task",
        "claim",
        "T-NO-POLICY",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
      ]);
      assert.equal(claimRes.code, 0, claimRes.stderr);

      const verifyRes = invoke([
        "verify",
        "T-NO-POLICY",
        "--cwd",
        env.repoDir,
        "--home",
        env.homeDir,
      ]);
      assert.equal(verifyRes.code, 1);
      assert.match(verifyRes.stderr, /no trusted acceptanceCommand configured/);
      assert.match(verifyRes.stderr, /--human-approved-policy/);
      assert.match(verifyRes.stderr, /PENDING_HUMAN_APPROVAL/);
      assert.match(verifyRes.stderr, /ac approve <code>/);
      assert.match(verifyRes.stderr, /ac approvals watch --dialog/);
      assert.match(verifyRes.stderr, /ac ui --enable-approvals/);
    } finally {
      env.cleanup();
    }
  });
});
