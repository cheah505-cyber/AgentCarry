import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli } from "../dist/index.js";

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
  it("guards concurrent same-branch handoff saves with --expected-handoff-id", () => {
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

      // 3. Expect "none" fails once an active handoff exists.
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
      ]);
      assert.equal(noneConflict.code, 1);
      assert.match(noneConflict.stderr, /Active handoff mismatch: expected none/);

      // 4. Stale handoff ID fails without replacing active handoff.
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
        "hoff_stale_00000000",
      ]);
      assert.equal(staleConflict.code, 1);
      assert.match(staleConflict.stderr, /Active handoff mismatch: expected hoff_stale_00000000/);

      // Verify first handoff is still active.
      const activeCheck = invoke(["handoff", "show", "--cwd", env.repoDir, "--home", env.homeDir, "--json"]);
      assert.equal(activeCheck.code, 0, activeCheck.stderr);
      const activeJson = JSON.parse(activeCheck.stdout) as { handoff: { handoffId: string } };
      assert.equal(activeJson.handoff.handoffId, firstId);

      // 5. Matching active handoff ID succeeds and archives the previous one.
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

      // 6. Empty flag value is rejected cleanly.
      const emptyFlag = invoke([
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
        "",
      ]);
      assert.equal(emptyFlag.code, 2);
    } finally {
      env.cleanup();
    }
  });
});
