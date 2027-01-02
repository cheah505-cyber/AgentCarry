import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  AgentCarryStore,
  addScopedTask,
  claimScopedTask,
  completeScopedTask,
  initProject,
  listScopedTasks,
  openNodeSqliteAdapter,
  resumeScopedTask,
  runDoctor,
  runMigrations,
  saveScopedHandoff,
  setScopedTaskPolicy,
  suspendScopedTask,
  verifyScopedTask,
} from "../dist/core/index.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(REPO_ROOT, "dist", "cli", "index.js");

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createTempRepo(prefix: string): {
  readonly root: string;
  readonly repoDir: string;
  readonly homeDir: string;
  cleanup(): void;
} {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const repoDir = join(root, "repo");
  const homeDir = join(root, "ac-home");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  git(repoDir, ["init", "-q", "-b", "main"]);
  git(repoDir, ["config", "core.autocrlf", "false"]);
  git(repoDir, ["config", "user.name", "Race Tester"]);
  git(repoDir, ["config", "user.email", "race@example.com"]);
  mkdirSync(join(repoDir, "src"), { recursive: true });
  writeFileSync(join(repoDir, "README.md"), "# Race Baseline\n", "utf8");
  writeFileSync(join(repoDir, "src", "app.txt"), "good\n", "utf8");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-q", "-m", "initial"]);
  return {
    root,
    repoDir,
    homeDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    },
  };
}

function spawnCliAsync(
  args: readonly string[],
  cwd: string,
): Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [CLI_ENTRY, ...args], {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("close", (code) => {
      resolve({ exitCode: code, stdout, stderr });
    });
  });
}

async function waitForFile(filePath: string, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!existsSync(filePath) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(existsSync(filePath), true, `Timed out waiting for barrier file: ${filePath}`);
}

function killPidBestEffort(pidFile: string): void {
  if (!existsSync(pidFile)) return;
  const pid = Number(readFileSync(pidFile, "utf8").trim());
  if (Number.isSafeInteger(pid) && pid > 0) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already exited.
    }
  }
}

function writeCheckScript(root: string, name: string): string {
  const scriptPath = join(root, name);
  writeFileSync(
    scriptPath,
    `import { readFileSync } from "node:fs";
const v = readFileSync("src/app.txt", "utf8").trim();
process.exit(v === "good" ? 0 : 1);
`,
    "utf8",
  );
  return `node ${JSON.stringify(scriptPath)}`;
}

describe("RELIABILITY-RACE-01 concurrency, interleaving, fault injection & side-effect reconciliation baseline", () => {
  it("R27: dual-client concurrent claim permits strictly one holder, supports same-key replay without --expected-revision, and preserves sequential handover", async () => {
    const fx = createTempRepo("ac-race-r27-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const checkCmd = writeCheckScript(fx.root, "r27-check.mjs");
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R27",
        title: "Dual-client claim race",
        acceptanceCommand: checkCmd,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });

      const [a, b] = await Promise.all([
        spawnCliAsync(
          [
            "task",
            "claim",
            "T-R27",
            "--expected-revision",
            "1",
            "--actor-id",
            "worker-a",
            "--idempotency-key",
            "claim-k-a",
            "--cwd",
            fx.repoDir,
            "--home",
            fx.homeDir,
          ],
          fx.repoDir,
        ),
        spawnCliAsync(
          [
            "task",
            "claim",
            "T-R27",
            "--expected-revision",
            "1",
            "--actor-id",
            "worker-b",
            "--idempotency-key",
            "claim-k-b",
            "--cwd",
            fx.repoDir,
            "--home",
            fx.homeDir,
          ],
          fx.repoDir,
        ),
      ]);

      const succeeded = [a, b].filter((r) => r.exitCode === 0);
      const failed = [a, b].filter((r) => r.exitCode !== 0);
      assert.equal(succeeded.length, 1, `Expected strictly 1 winner; a=${a.exitCode} (${a.stderr}), b=${b.exitCode} (${b.stderr})`);
      assert.equal(failed.length, 1);

      const winnerIsA = a.exitCode === 0;
      const winnerActorId = winnerIsA ? "worker-a" : "worker-b";
      const loserActorId = winnerIsA ? "worker-b" : "worker-a";
      const winnerKey = winnerIsA ? "claim-k-a" : "claim-k-b";

      const countClaimEvents = (): number => {
        const db = openNodeSqliteAdapter(init.dbPath, { readOnly: true });
        try {
          const row = db.get<{ readonly c: number }>(
            "SELECT COUNT(*) AS c FROM audit_events WHERE entity_id = 'T-R27' AND event_type = 'task.claimed'",
          );
          return Number(row?.c ?? 0);
        } finally {
          db.close();
        }
      };
      assert.equal(countClaimEvents(), 1);

      // Same winner replaying via CLI WITHOUT --expected-revision must cleanly replay without creating a new claim event
      const winnerReplayCli = await spawnCliAsync(
        [
          "task",
          "claim",
          "T-R27",
          "--actor-id",
          winnerActorId,
          "--idempotency-key",
          winnerKey,
          "--json",
          "--cwd",
          fx.repoDir,
          "--home",
          fx.homeDir,
        ],
        fx.repoDir,
      );
      assert.equal(winnerReplayCli.exitCode, 0, winnerReplayCli.stderr);
      const winnerReplay = JSON.parse(winnerReplayCli.stdout) as {
        readonly replayed?: boolean;
        readonly record?: { readonly revision?: number; readonly claimedByActorId?: string };
      };
      assert.equal(winnerReplay.replayed, true);
      assert.equal(winnerReplay.record?.revision, 2);
      assert.equal(winnerReplay.record?.claimedByActorId, winnerActorId);
      assert.equal(countClaimEvents(), 1);

      // Different actor reusing winner's idempotencyKey MUST fail closed
      const hijackedReplayCli = await spawnCliAsync(
        [
          "task",
          "claim",
          "T-R27",
          "--actor-id",
          loserActorId,
          "--idempotency-key",
          winnerKey,
          "--cwd",
          fx.repoDir,
          "--home",
          fx.homeDir,
        ],
        fx.repoDir,
      );
      assert.notEqual(hijackedReplayCli.exitCode, 0);
      assert.match(hijackedReplayCli.stderr, /idempotency/i);

      // Sequential handover: suspend (+ replay) -> resume (+ replay) -> claim by second actor
      const susp1 = suspendScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R27",
        resumeTrigger: "handover to worker 2",
        idempotencyKey: "susp-r27-1",
      });
      assert.equal(susp1.record.status, "suspended");
      assert.equal(susp1.replayed, false);
      const suspReplay = suspendScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R27",
        resumeTrigger: "handover to worker 2",
        idempotencyKey: "susp-r27-1",
      });
      assert.equal(suspReplay.replayed, true);
      assert.equal(suspReplay.record.revision, susp1.record.revision);

      const res1 = resumeScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R27",
        idempotencyKey: "res-r27-1",
      });
      assert.equal(res1.record.status, "ready");
      assert.equal(res1.replayed, false);
      const resReplay = resumeScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R27",
        idempotencyKey: "res-r27-1",
      });
      assert.equal(resReplay.replayed, true);
      assert.equal(resReplay.record.revision, res1.record.revision);

      const handoverClaim = claimScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R27",
        actor: { actorType: "agent", actorId: loserActorId, sourceOrigin: "cli:task:claim" },
        idempotencyKey: "claim-handover-2",
      });
      assert.equal(handoverClaim.record.status, "in_progress");
      assert.equal(handoverClaim.record.claimedByActorId, loserActorId);
      assert.equal(countClaimEvents(), 2);
    } finally {
      fx.cleanup();
    }
  });

  it("R28: process barriers around verify read and pre-close reject concurrent mutations without signing old observations to new files", async () => {
    const fx = createTempRepo("ac-race-r28-");
    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const startedFlag = join(fx.root, "r28-started.flag");
      const releaseFlag = join(fx.root, "r28-release.flag");
      const observedFile = join(fx.root, "r28-observed.txt");
      const checkScript = join(fx.root, "r28-check.mjs");
      writeFileSync(
        checkScript,
        `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const val = readFileSync("src/app.txt", "utf8").trim();
writeFileSync(${JSON.stringify(observedFile)}, val, "utf8");
writeFileSync(${JSON.stringify(startedFlag)}, String(process.pid), "utf8");
const deadline = Date.now() + 10000;
const poll = () => {
  if (existsSync(${JSON.stringify(releaseFlag)}) || Date.now() >= deadline) {
    process.exit(val === "good" ? 0 : 1);
  }
  setTimeout(poll, 20);
};
poll();
`,
        "utf8",
      );

      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R28",
        title: "Barrier concurrent write test",
        acceptanceCommand: `node ${JSON.stringify(checkScript)}`,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R28" });

      // (a) Mid-verify concurrent mutation: check reads "good", then concurrent writer flips file to "bad" before check exits
      const verifyPromise = spawnCliAsync(
        ["verify", "T-R28", "--idempotency-key", "r28-mid-mut", "--cwd", fx.repoDir, "--home", fx.homeDir],
        fx.repoDir,
      );
      await waitForFile(startedFlag);
      assert.equal(readFileSync(observedFile, "utf8"), "good");
      writeFileSync(join(fx.repoDir, "src", "app.txt"), "bad\n", "utf8");
      writeFileSync(releaseFlag, "1", "utf8");

      const midRes = await verifyPromise;
      assert.notEqual(midRes.exitCode, 0, "Mid-verify concurrent file mutation must fail verify");
      assert.match(midRes.stderr, /mutat|changed|drift/i);
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R28" }),
        /verification/i,
      );

      // (b) Post-verify / pre-close concurrent mutation: verify passes on "good", then writer mutates file to "bad" before done
      writeFileSync(join(fx.repoDir, "src", "app.txt"), "good\n", "utf8");
      const cleanVerify = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R28",
        idempotencyKey: "r28-clean-pass",
      });
      assert.equal(cleanVerify.evidence.passed, true);

      writeFileSync(join(fx.repoDir, "src", "app.txt"), "bad-after-verify\n", "utf8");
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R28" }),
        /stale|mismatch|digest/i,
      );

      // Restoring "good" and re-verifying allows clean completion
      writeFileSync(join(fx.repoDir, "src", "app.txt"), "good\n", "utf8");
      const finalVerify = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R28",
        idempotencyKey: "r28-final-pass",
      });
      assert.equal(finalVerify.evidence.passed, true);
      const done = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R28" });
      assert.equal(done.record.status, "done");
    } finally {
      fx.cleanup();
    }
  });

  it("R29: approval revocation and policy updates interleaved before, during, and after verify prevent stale authorization from closing", async () => {
    const fx = createTempRepo("ac-race-r29-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const startedFlag = join(fx.root, "r29-started.flag");
      const releaseFlag = join(fx.root, "r29-release.flag");
      const slowScript = join(fx.root, "r29-slow.mjs");
      writeFileSync(
        slowScript,
        `import { existsSync, writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(startedFlag)}, String(process.pid), "utf8");
const deadline = Date.now() + 10000;
const poll = () => {
  if (existsSync(${JSON.stringify(releaseFlag)}) || Date.now() >= deadline) {
    process.exit(0);
  }
  setTimeout(poll, 20);
};
poll();
`,
        "utf8",
      );
      const cmdV1 = `node ${JSON.stringify(slowScript)}`;
      const cmdV2 = writeCheckScript(fx.root, "r29-v2.mjs");
      const cmdV3 = writeCheckScript(fx.root, "r29-v3.mjs");

      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R29",
        title: "Policy revocation interleaving",
        acceptanceCommand: cmdV1,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R29" });

      // (a) Revoked approval ticket cannot later authorize policy change
      const db = openNodeSqliteAdapter(init.dbPath);
      try {
        runMigrations(db);
        const store = new AgentCarryStore(db);
        const ticket = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.set_policy.acceptance_command",
          summary: "Revocable policy update",
          details: ["task_id=T-R29"],
          payload: { taskId: "T-R29", acceptanceCommand: cmdV2, expectedRevision: 2 },
          actor: { actorType: "agent", actorId: "agent:test", sourceOrigin: "test" },
        });
        store.resolveApprovalRequest({
          projectId: init.projectId,
          idOrShortCode: ticket.record.shortCode,
          actionHash: ticket.record.actionHash,
          expectedRevision: ticket.record.revision,
          decision: "reject",
          resolvedVia: "cli_tty",
          actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
        });
        assert.throws(
          () =>
            store.resolveApprovalRequest({
              projectId: init.projectId,
              idOrShortCode: ticket.record.shortCode,
              actionHash: ticket.record.actionHash,
              expectedRevision: ticket.record.revision,
              decision: "approve",
              resolvedVia: "cli_tty",
              actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
            }),
          /not pending|rejected|already|stale/i,
        );
      } finally {
        db.close();
      }

      // (b) Policy change interleaved WHILE verify v1 is in flight -> v1 aborts cleanly and cannot close under v2
      const inFlight = spawnCliAsync(
        ["verify", "T-R29", "--idempotency-key", "r29-inflight-v1", "--cwd", fx.repoDir, "--home", fx.homeDir],
        fx.repoDir,
      );
      await waitForFile(startedFlag);

      setScopedTaskPolicy({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R29",
        acceptanceCommand: cmdV2,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });

      writeFileSync(releaseFlag, "1", "utf8");
      const inFlightRes = await inFlight;
      assert.notEqual(inFlightRes.exitCode, 0);
      assert.match(inFlightRes.stderr, /stale revision/i);

      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R29" }),
        /verification/i,
      );

      // (c) Verify passes under v2, then policy changes to v3 before done -> done MUST reject until re-verified under v3
      const v2Pass = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R29",
        idempotencyKey: "r29-v2-pass",
      });
      assert.equal(v2Pass.evidence.passed, true);

      setScopedTaskPolicy({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R29",
        acceptanceCommand: cmdV3,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R29" }),
        /verification|stale|mismatch|digest/i,
      );

      const v3Pass = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R29",
        idempotencyKey: "r29-v3-pass",
      });
      assert.equal(v3Pass.evidence.passed, true);
      const done = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R29" });
      assert.equal(done.record.status, "done");
    } finally {
      fx.cleanup();
    }
  });

  it("R30 & CM:210-212: post-verify swaps of working tree, Git index, or declared ignored artifact reject done; identical object closes and replays cleanly but rejects post-done tree swap", () => {
    const fx = createTempRepo("ac-race-r30-");
    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir });
      writeFileSync(join(fx.repoDir, ".gitignore"), "out/\n", "utf8");
      const manifestPath = join(fx.repoDir, ".agentcarry", "project.toml");
      writeFileSync(
        manifestPath,
        `${readFileSync(manifestPath, "utf8")}\nverify_input_paths = ["out/artifact.txt"]\n`,
        "utf8",
      );
      git(fx.repoDir, ["add", ".gitignore", ".agentcarry/project.toml"]);
      git(fx.repoDir, ["commit", "-q", "-m", "declare verify_input_paths"]);

      mkdirSync(join(fx.repoDir, "out"), { recursive: true });
      writeFileSync(join(fx.repoDir, "out", "artifact.txt"), "artifact-v1\n", "utf8");

      const checkCmd = writeCheckScript(fx.root, "r30-check.mjs");
      const makeAndVerify = (taskId: string) => {
        addScopedTask({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          taskId,
          title: `R30 target ${taskId}`,
          acceptanceCommand: checkCmd,
          actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
        });
        claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId });
        const v = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId });
        assert.equal(v.evidence.passed, true);
      };

      // (a) Swap Git index while keeping working-tree bytes identical to HEAD!
      makeAndVerify("T-R30-IDX");
      writeFileSync(join(fx.repoDir, "src", "app.txt"), "staged-different\n", "utf8");
      git(fx.repoDir, ["add", "src/app.txt"]);
      writeFileSync(join(fx.repoDir, "src", "app.txt"), "good\n", "utf8"); // working tree matches HEAD, index differs!
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R30-IDX" }),
        /stale|mismatch|digest/i,
      );
      git(fx.repoDir, ["reset", "-q", "HEAD", "--", "src/app.txt"]);

      // (b) Swap declared gitignored artifact by 1 byte
      makeAndVerify("T-R30-ART");
      writeFileSync(join(fx.repoDir, "out", "artifact.txt"), "artifact-v2\n", "utf8");
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R30-ART" }),
        /stale|mismatch|digest/i,
      );
      writeFileSync(join(fx.repoDir, "out", "artifact.txt"), "artifact-v1\n", "utf8");

      // (c) Identical object control closes and same-key replay succeeds without --expected-revision,
      //     but replaying the same done key after mutating the tree MUST fail closed (CM:210-212)
      makeAndVerify("T-R30-CTRL");
      const done1 = completeScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R30-CTRL",
        idempotencyKey: "r30-done-ctrl",
      });
      assert.equal(done1.record.status, "done");
      assert.equal(done1.replayed, false);

      const doneReplaySameTree = completeScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R30-CTRL",
        idempotencyKey: "r30-done-ctrl",
      });
      assert.equal(doneReplaySameTree.replayed, true);
      assert.equal(doneReplaySameTree.record.revision, done1.record.revision);

      writeFileSync(join(fx.repoDir, "src", "app.txt"), "mutated-after-done\n", "utf8");
      assert.throws(
        () =>
          completeScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T-R30-CTRL",
            idempotencyKey: "r30-done-ctrl",
          }),
        /idempotency/i,
      );
    } finally {
      fx.cleanup();
    }
  });

  it("R31 & R32: transaction rollback leaves zero partial state, SQLITE_BUSY and read-only faults produce zero false success while preserving read-only diagnostics and recovery", () => {
    const fx = createTempRepo("ac-race-r31-r32-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const checkCmd = writeCheckScript(fx.root, "r31-check.mjs");
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R31",
        title: "Fault injection target",
        acceptanceCommand: checkCmd,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });

      // (a) R31: Simulated mid-transaction crash rolls back cleanly with zero half-committed rows/events
      const db = openNodeSqliteAdapter(init.dbPath);
      try {
        const beforeEvents = Number(
          db.get<{ readonly c: number }>("SELECT COUNT(*) AS c FROM audit_events")?.c ?? 0,
        );
        assert.throws(() => {
          db.transaction((tx) => {
            tx.run("UPDATE tasks SET title = 'half-written' WHERE task_id = 'T-R31'");
            throw new Error("INJECTED_MID_TX_CRASH");
          });
        }, /INJECTED_MID_TX_CRASH/);
        const afterTask = db.get<{ readonly title: string }>(
          "SELECT title FROM tasks WHERE task_id = 'T-R31'",
        );
        const afterEvents = Number(
          db.get<{ readonly c: number }>("SELECT COUNT(*) AS c FROM audit_events")?.c ?? 0,
        );
        assert.equal(afterTask?.title, "Fault injection target");
        assert.equal(afterEvents, beforeEvents);
      } finally {
        db.close();
      }

      // (b) R32: SQLITE_BUSY write-lock contention -> zero false success, then succeeds once lock released
      const locker = new DatabaseSync(init.dbPath);
      try {
        locker.exec("BEGIN IMMEDIATE;");
        const contendedDb = openNodeSqliteAdapter(init.dbPath, { busyTimeoutMs: 50 });
        try {
          const store = new AgentCarryStore(contendedDb);
          assert.throws(
            () =>
              store.claimTask({
                projectId: init.projectId,
                scopeId: init.scopeId,
                taskId: "T-R31",
                expectedRevision: 1,
                actor: { actorType: "agent", actorId: "agent:busy", sourceOrigin: "test" },
              }),
            /locked|busy/i,
          );
        } finally {
          contendedDb.close();
        }
        // Task remains cleanly ready with rev=1
        const tasksDuringLock = listScopedTasks({ cwd: fx.repoDir, homeDir: fx.homeDir });
        assert.equal(tasksDuringLock.tasks.find((t) => t.taskId === "T-R31")?.status, "ready");
        assert.equal(tasksDuringLock.tasks.find((t) => t.taskId === "T-R31")?.revision, 1);
      } finally {
        try {
          locker.exec("ROLLBACK;");
        } catch {
          // ignore
        }
        locker.close();
      }

      // Lock released -> claim succeeds cleanly
      const claimedAfterLock = claimScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R31",
      });
      assert.equal(claimedAfterLock.record.status, "in_progress");

      // (c) R32: Read-only DB file fault injection (POSIX non-root) -> write fails cleanly, read-only doctor/list succeed, restoring writability recovers
      const canTestPosixChmod =
        process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0;
      if (canTestPosixChmod) {
        chmodSync(init.dbPath, 0o444);
        try {
          assert.throws(
            () =>
              saveScopedHandoff({
                cwd: fx.repoDir,
                homeDir: fx.homeDir,
                doneSummary: "should fail on ro db",
                nextFirstAction: "retry when writable",
              }),
            /readonly|read-only|attempt to write/i,
          );
          // Read-only diagnostics remain usable
          const docRo = runDoctor({ cwd: fx.repoDir, homeDir: fx.homeDir });
          assert.equal(docRo.errorCount, 0);
          const listRo = listScopedTasks({ cwd: fx.repoDir, homeDir: fx.homeDir });
          assert.equal(listRo.tasks.length, 1);
        } finally {
          for (const p of [init.dbPath, `${init.dbPath}-wal`, `${init.dbPath}-shm`]) {
            if (existsSync(p)) {
              chmodSync(p, 0o600);
            }
          }
        }
        // After restoring writability, legitimate write succeeds
        const saved = saveScopedHandoff({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          doneSummary: "recovered after ro fault",
          nextFirstAction: "verify T-R31",
        });
        assert.equal(saved.replayed, false);
      }
    } finally {
      fx.cleanup();
    }
  });

  it("R13, R34 & R35: synthetic side-effect service distinguishes executed-but-dropped response from unreached request, prevents blind duplicate retries, and reconciles cleanly via fresh key", async () => {
    const fx = createTempRepo("ac-race-r34-r35-");
    let serviceHits = 0;
    const server = createServer((req, res) => {
      if (req.method === "POST" && req.url === "/side-effect") {
        serviceHits += 1;
        res.writeHead(200, { "content-type": "application/json", connection: "close" });
        res.end(JSON.stringify({ hit: serviceHits }));
        return;
      }
      res.writeHead(404, { connection: "close" });
      res.end();
    });

    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const { port } = server.address() as AddressInfo;

    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const executedFlag = join(fx.root, "r34-executed.flag");
      const modeFile = join(fx.root, "r34-mode.txt");
      const checkScript = join(fx.root, "r34-client.mjs");
      writeFileSync(
        checkScript,
        `import { readFileSync, writeFileSync } from "node:fs";
const mode = readFileSync(${JSON.stringify(modeFile)}, "utf8").trim();
const resp = await fetch("http://127.0.0.1:${port}/side-effect", { method: "POST" });
if (!resp.ok) process.exit(1);
writeFileSync(${JSON.stringify(executedFlag)}, String(process.pid), "utf8");
if (mode === "drop_after_exec") {
  // Hang simulating dropped response / crash before finalize commits
  setTimeout(() => process.exit(0), 10000);
} else {
  process.exit(0);
}
`,
        "utf8",
      );

      // World B (request never reaches service due to pre-spawn dirty protected path gate): serviceHits stays 0
      writeFileSync(join(fx.repoDir, "package.json"), '{"name":"r34-svc"}\n', "utf8");
      git(fx.repoDir, ["add", "package.json"]);
      git(fx.repoDir, ["commit", "-q", "-m", "add package.json"]);

      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R34",
        title: "Synthetic external side-effect reconciliation",
        acceptanceCommand: `node ${JSON.stringify(checkScript)}`,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R34" });

      writeFileSync(modeFile, "normal", "utf8");
      writeFileSync(join(fx.repoDir, "package.json"), '{"name":"r34-svc","dirty":true}\n', "utf8");
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T-R34",
            idempotencyKey: "r34-unreached-k0",
          }),
        /unexpected dirty test\/config/i,
      );
      assert.equal(serviceHits, 0, "World B: pre-spawn rejection must not reach external service");
      git(fx.repoDir, ["checkout", "--", "package.json"]);

      // World A (request executes on service -> serviceHits=1, then client dies before response/finalize commits)
      writeFileSync(modeFile, "drop_after_exec", "utf8");
      const droppedChild = spawn(
        process.execPath,
        [
          CLI_ENTRY,
          "verify",
          "T-R34",
          "--idempotency-key",
          "r34-dropped-k1",
          "--cwd",
          fx.repoDir,
          "--home",
          fx.homeDir,
        ],
        { cwd: fx.repoDir, stdio: "ignore" },
      );
      await waitForFile(executedFlag);
      assert.equal(serviceHits, 1, "World A: external service executed once before client lost response");

      droppedChild.kill("SIGKILL");
      await new Promise((resolve) => droppedChild.on("close", resolve));
      killPidBestEffort(executedFlag);

      // R34 & R35: Retrying with the same key MUST NOT blindly re-execute the external service,
      // and done MUST refuse (unknown/dropped response is never recorded as passed)
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T-R34",
            idempotencyKey: "r34-dropped-k1",
          }),
        /already reserved by in-flight or interrupted run/i,
      );
      assert.equal(serviceHits, 1, "R35: unverifiable retry with same key must NOT produce duplicate side effect");

      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R34" }),
        /unresolved in-flight or interrupted verification run|verification/i,
      );
      assert.equal(serviceHits, 1);

      // R35 explicit reconciliation: after operator verifies external state and issues a fresh key,
      // normal verification succeeds cleanly and completes the task (async CLI so local HTTP server responds)
      writeFileSync(modeFile, "normal", "utf8");
      const reconciledRes = await spawnCliAsync(
        [
          "verify",
          "T-R34",
          "--idempotency-key",
          "r34-reconciled-k2",
          "--json",
          "--cwd",
          fx.repoDir,
          "--home",
          fx.homeDir,
        ],
        fx.repoDir,
      );
      assert.equal(reconciledRes.exitCode, 0, reconciledRes.stderr);
      const reconciledJson = JSON.parse(reconciledRes.stdout) as {
        readonly replayed?: boolean;
        readonly evidence?: { readonly passed?: boolean };
      };
      assert.equal(reconciledJson.evidence?.passed, true);
      assert.equal(reconciledJson.replayed, false);
      assert.equal(serviceHits, 2);

      // Replaying reconciled key returns cached receipt without touching external service again
      const reconciledReplayRes = await spawnCliAsync(
        [
          "verify",
          "T-R34",
          "--idempotency-key",
          "r34-reconciled-k2",
          "--json",
          "--cwd",
          fx.repoDir,
          "--home",
          fx.homeDir,
        ],
        fx.repoDir,
      );
      assert.equal(reconciledReplayRes.exitCode, 0, reconciledReplayRes.stderr);
      const reconciledReplayJson = JSON.parse(reconciledReplayRes.stdout) as {
        readonly replayed?: boolean;
      };
      assert.equal(reconciledReplayJson.replayed, true);
      assert.equal(serviceHits, 2);

      const done = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R34" });
      assert.equal(done.record.status, "done");
      assert.equal(serviceHits, 2);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fx.cleanup();
    }
  });
});
