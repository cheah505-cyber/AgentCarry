import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { runCli } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  LEGACY_BUNDLED_SKILL_SHA256S,
  addScopedTask,
  claimScopedTask,
  completeScopedTask,
  initProject,
  openNodeSqliteAdapter,
  primeScope,
  runDoctor,
  runMigrations,
  setScopedTaskPolicy,
  verifyScopedTask,
} from "../dist/core/index.js";
import { createAgentCarryPiExtension } from "../dist/pi/extension.js";
import { inspectPiScopeSnapshot } from "../dist/pi/runtime.js";
import type {
  PiBeforeAgentStartEvent,
  PiBeforeAgentStartResult,
  PiExtensionAPI,
  PiExtensionContext,
} from "../dist/pi/types.js";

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
  git(repoDir, ["config", "user.name", "Test User"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repoDir, "README.md"), "# Test Repo\n", "utf8");
  writeFileSync(join(repoDir, "app.txt"), "v1\n", "utf8");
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

describe("v1.6.9 safety & hygiene fixes", () => {
  it("isolates scoped pending_approvals in prime and Pi status while preserving project-wide approval listing and staticPrefixSha256", () => {
    const fx = createTempRepo("ac-v169-approvals-");
    try {
      const mainInit = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir });
      git(fx.repoDir, ["add", ".agentcarry/project.toml"]);
      git(fx.repoDir, ["commit", "-q", "-m", "track manifest"]);
      const worktreeB = join(fx.root, "repo-feat");
      git(fx.repoDir, ["worktree", "add", "-q", "-b", "feat/other", worktreeB]);
      const featInit = initProject({ cwd: worktreeB, homeDir: fx.homeDir });
      assert.equal(featInit.projectId, mainInit.projectId);
      assert.notEqual(featInit.scopeId, mainInit.scopeId);

      const baselinePrimeMain = primeScope({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
      });
      const baselinePrimeFeat = primeScope({
        cwd: worktreeB,
        homeDir: fx.homeDir,
      });
      assert.equal(baselinePrimeMain.pendingApprovalCount, 0);
      assert.equal(baselinePrimeFeat.pendingApprovalCount, 0);

      const db = openNodeSqliteAdapter(mainInit.dbPath);
      try {
        runMigrations(db);
        const store = new AgentCarryStore(db);
        // 1) Branch-scoped approval on main ONLY
        store.createApprovalRequest({
          projectId: mainInit.projectId,
          scopeId: mainInit.scopeId,
          action: "task.add.acceptance_command",
          summary: "Main branch task approval",
          details: ["task_id=T1"],
          payload: {
            taskId: "T1",
            title: "Main branch task",
            acceptanceCommand: "npm test",
          },
          actor: { actorType: "agent", actorId: "test:agent", sourceOrigin: "test" },
        });

        const primeMain1 = primeScope({ cwd: fx.repoDir, homeDir: fx.homeDir });
        const primeFeat1 = primeScope({ cwd: worktreeB, homeDir: fx.homeDir });
        assert.equal(primeMain1.pendingApprovalCount, 1);
        assert.equal(primeFeat1.pendingApprovalCount, 0);
        assert.equal(primeMain1.staticPrefixSha256, baselinePrimeMain.staticPrefixSha256);
        assert.equal(primeFeat1.staticPrefixSha256, baselinePrimeFeat.staticPrefixSha256);
        assert.match(primeMain1.fullText, /### Pending Approvals/);
        assert.doesNotMatch(primeFeat1.fullText, /### Pending Approvals/);

        const piMain1 = inspectPiScopeSnapshot({ cwd: fx.repoDir, homeDir: fx.homeDir });
        const piFeat1 = inspectPiScopeSnapshot({ cwd: worktreeB, homeDir: fx.homeDir });
        assert.equal(piMain1.state, "bound");
        assert.equal(piFeat1.state, "bound");
        assert.equal(piMain1.pendingApprovalCount, 1);
        assert.equal(piFeat1.pendingApprovalCount, 0);

        // Cross-worktree approval listing MUST remain project-wide so approvers in worktree B
        // can still inspect and approve tickets targeting worktree A.
        const projectWide = store.listApprovalRequests(mainInit.projectId, { all: false });
        assert.equal(projectWide.length, 1);
        assert.equal(projectWide[0]!.scopeId, mainInit.scopeId);

        // 2) Approval scoped to feat/other stays isolated from main, while project-wide listing sees both.
        store.createApprovalRequest({
          projectId: mainInit.projectId,
          scopeId: featInit.scopeId,
          action: "task.add.acceptance_command",
          summary: "Feat branch task approval",
          details: ["task_id=T2"],
          payload: {
            taskId: "T2",
            title: "Feat branch task",
            acceptanceCommand: "npm test",
          },
          actor: { actorType: "agent", actorId: "test:agent", sourceOrigin: "test" },
        });

        const primeMain2 = primeScope({ cwd: fx.repoDir, homeDir: fx.homeDir });
        const primeFeat2 = primeScope({ cwd: worktreeB, homeDir: fx.homeDir });
        assert.equal(primeMain2.pendingApprovalCount, 1);
        assert.equal(primeFeat2.pendingApprovalCount, 1);
        assert.equal(store.listApprovalRequests(mainInit.projectId, { all: false }).length, 2);

        // 3) Legacy unscoped project-level ticket (scope_id IS NULL) remains visible in both scopes.
        db.run(
          "UPDATE approval_requests SET scope_id = NULL WHERE project_id = ? AND scope_id = ?",
          [mainInit.projectId, featInit.scopeId],
        );
        const primeMain3 = primeScope({ cwd: fx.repoDir, homeDir: fx.homeDir });
        const primeFeat3 = primeScope({ cwd: worktreeB, homeDir: fx.homeDir });
        assert.equal(primeMain3.pendingApprovalCount, 2);
        assert.equal(primeFeat3.pendingApprovalCount, 1);
      } finally {
        db.close();
      }
    } finally {
      fx.cleanup();
    }
  });

  it("resets Pi extension fingerprint on session_tree without registering model_select re-injection", () => {
    const fx = createTempRepo("ac-v169-pi-tree-");
    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });

      const handlers = new Map<string, (...args: any[]) => any>();
      const api: PiExtensionAPI = {
        on(event: string, handler: (...args: any[]) => any) {
          handlers.set(event, handler);
        },
        registerCommand() {
          // no-op
        },
      };

      createAgentCarryPiExtension({ homeDir: fx.homeDir })(api);
      assert.equal(handlers.has("session_tree"), true);
      assert.equal(handlers.has("model_select"), false);

      const ctx: PiExtensionContext = {
        cwd: fx.repoDir,
        hasUI: true,
        ui: {
          notify() {},
          setStatus() {},
          async confirm() {
            return false;
          },
        },
      };

      const makeBeforeStartEvent = (): PiBeforeAgentStartEvent => ({
        systemPrompt: "",
        systemPromptOptions: { sections: {} },
      });

      const beforeStart = handlers.get("before_agent_start")!;
      const sessionTree = handlers.get("session_tree")!;

      // Turn 1: injects dynamic message with persisted fingerprint details
      const turn1 = beforeStart(makeBeforeStartEvent(), ctx) as PiBeforeAgentStartResult | undefined;
      assert.ok(turn1?.message?.content);
      assert.equal(typeof turn1?.message?.details?.fingerprint, "string");
      const fp1 = turn1!.message!.details!.fingerprint as string;

      // Turn 2: unchanged state skips duplicate injection
      const turn2 = beforeStart(makeBeforeStartEvent(), ctx) as PiBeforeAgentStartResult | undefined;
      assert.equal(turn2, undefined);

      // Same-leaf no-op /tree selection must NOT re-inject a duplicate message
      sessionTree({ oldLeafId: "leaf-a", newLeafId: "leaf-a", fromExtension: false }, ctx);
      const turnAfterNoop = beforeStart(makeBeforeStartEvent(), ctx) as PiBeforeAgentStartResult | undefined;
      assert.equal(turnAfterNoop, undefined);

      // Subagent session_tree must NOT clobber main agent state
      sessionTree(
        { oldLeafId: "leaf-a", newLeafId: "leaf-sub", fromExtension: false },
        { ...ctx, agent: { kind: "subagent" } },
      );
      const turnAfterSubagent = beforeStart(makeBeforeStartEvent(), ctx) as PiBeforeAgentStartResult | undefined;
      assert.equal(turnAfterSubagent, undefined);

      // Round-trip / sibling jump where target branch ALREADY has matching fingerprint injects 0 duplicates
      const ctxWithBranchMatch: PiExtensionContext = {
        ...ctx,
        sessionManager: {
          buildContextEntries: () => [
            { type: "custom_message", customType: "agentcarry-context", details: { fingerprint: fp1 } },
          ],
        },
      };
      sessionTree({ oldLeafId: "leaf-b", newLeafId: "leaf-a", fromExtension: false }, ctxWithBranchMatch);
      const turnAfterSiblingMatch = beforeStart(makeBeforeStartEvent(), ctxWithBranchMatch) as
        | PiBeforeAgentStartResult
        | undefined;
      assert.equal(turnAfterSiblingMatch, undefined);

      // Jumping to an older leaf where sessionManager throws must fail open without throwing
      const ctxThrowingManager: PiExtensionContext = {
        ...ctx,
        sessionManager: {
          buildContextEntries: () => {
            throw new Error("corrupt tree");
          },
        },
      };
      assert.doesNotThrow(() =>
        sessionTree({ oldLeafId: "leaf-a", newLeafId: "leaf-err", fromExtension: false }, ctxThrowingManager),
      );

      // Jumping to an older leaf lacking any dynamic snapshot (or with stale fingerprint) re-delivers
      const ctxEmptyBranch: PiExtensionContext = {
        ...ctx,
        sessionManager: { buildContextEntries: () => [] },
      };
      sessionTree({ oldLeafId: "leaf-a", newLeafId: "leaf-old", fromExtension: false }, ctxEmptyBranch);
      const turn3 = beforeStart(makeBeforeStartEvent(), ctxEmptyBranch) as PiBeforeAgentStartResult | undefined;
      assert.ok(turn3?.message?.content);

      // Turn 4: stable again, no repeated stacking
      const turn4 = beforeStart(makeBeforeStartEvent(), ctxEmptyBranch) as PiBeforeAgentStartResult | undefined;
      assert.equal(turn4, undefined);
    } finally {
      fx.cleanup();
    }
  });

  it("clarifies --lesson proposed visibility in handoff receipt, registers v1.6.4-v1.6.8 skill digest, and flags Pi dogfood shim as info-only in doctor", async () => {
    assert.equal(
      LEGACY_BUNDLED_SKILL_SHA256S.has(
        "85b3622821669ea9bd82f74d103f6f8bf1df5a4c546ea261ac5bc1388e954fee",
      ),
      true,
    );

    const fx = createTempRepo("ac-v169-receipt-doc-");
    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });

      // 1) --lesson receipt explicitly warns it is NOT visible in next ac prime
      let stdout = "";
      let stderr = "";
      const code = await runCli(
        [
          "handoff",
          "save",
          "--done",
          "Switched to Route B",
          "--next",
          "Run tests",
          "--lesson",
          "Use Route B for exports",
          "--cwd",
          fx.repoDir,
          "--home",
          fx.homeDir,
        ],
        {
          stdout: (s) => {
            stdout += s;
          },
          stderr: (s) => {
            stderr += s;
          },
        },
      );
      assert.equal(code, 0, stderr);
      assert.match(stdout, /NOT visible in next "ac prime" until promoted/);
      assert.match(stdout, /put active decisions\/rejections in --done/);

      // 2) doctor info-only check for Pi dogfood shim
      const fakeUserHome = join(fx.root, "fake-user-home");
      mkdirSync(fakeUserHome, { recursive: true });

      // Clean home: no Pi dogfood finding
      const docClean = runDoctor({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        memoryHostHome: fakeUserHome,
      });
      assert.equal(
        docClean.findings.some((f) => f.title.includes("Pi dogfood")),
        false,
      );

      // Dogfood shim WITHOUT official Pi package -> info finding
      const piExtDir = join(fakeUserHome, ".pi", "agent", "extensions");
      mkdirSync(piExtDir, { recursive: true });
      const dogfoodFile = join(piExtDir, "agentcarry-dogfood.js");
      writeFileSync(dogfoodFile, "// dogfood telemetry shim\n", "utf8");

      const docShimOnly = runDoctor({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        memoryHostHome: fakeUserHome,
      });
      const shimFinding = docShimOnly.findings.find((f) =>
        f.title.includes("Pi dogfood telemetry shim found without official"),
      );
      assert.ok(shimFinding);
      assert.equal(shimFinding.severity, "info");

      // skipDefaultGlobalConfigs suppresses it
      const docSkipped = runDoctor({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(
        docSkipped.findings.some((f) => f.title.includes("Pi dogfood")),
        false,
      );

      // Unrelated package name containing substring "@agentcarry/cli-fork" must NOT be treated as official
      const piSettingsPath = join(fakeUserHome, ".pi", "agent", "settings.json");
      writeFileSync(
        piSettingsPath,
        JSON.stringify({ packages: ["npm:@agentcarry/cli-fork@1.0.0"] }),
        "utf8",
      );
      const docForkPkg = runDoctor({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        memoryHostHome: fakeUserHome,
      });
      assert.ok(
        docForkPkg.findings.some(
          (f) => f.severity === "info" && f.title.includes("Pi dogfood telemetry shim found without official"),
        ),
      );

      // Non-default git/local install in ~/.pi/agent/settings.json must be recognized as coexistence (not missing)
      writeFileSync(
        piSettingsPath,
        JSON.stringify({ packages: ["git:github.com/cheah505-cyber/AgentCarry"] }),
        "utf8",
      );
      const docGitPkg = runDoctor({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        memoryHostHome: fakeUserHome,
      });
      assert.ok(
        docGitPkg.findings.some(
          (f) => f.severity === "info" && f.title.includes("Legacy Pi dogfood shim coexists"),
        ),
      );
      rmSync(piSettingsPath);

      // Coexistence when official package entrypoint also exists
      const piOfficialDir = join(
        fakeUserHome,
        ".pi",
        "agent",
        "npm",
        "node_modules",
        "@agentcarry",
        "cli",
        "dist",
        "pi",
      );
      mkdirSync(piOfficialDir, { recursive: true });
      writeFileSync(join(piOfficialDir, "extension.js"), "export default function(){}\n", "utf8");

      const docCoexist = runDoctor({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        memoryHostHome: fakeUserHome,
      });
      assert.ok(
        docCoexist.findings.some(
          (f) => f.severity === "info" && f.title.includes("Legacy Pi dogfood shim coexists"),
        ),
      );

      // Symlinked dogfood file is ignored safely (skip symlink creation on Windows without symlink privileges)
      if (process.platform !== "win32") {
        rmSync(dogfoodFile);
        const outsideTarget = join(fx.root, "outside.js");
        writeFileSync(outsideTarget, "// external\n", "utf8");
        symlinkSync(outsideTarget, dogfoodFile);
        const docSymlink = runDoctor({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          memoryHostHome: fakeUserHome,
        });
        assert.equal(
          docSymlink.findings.some((f) => f.title.includes("Pi dogfood")),
          false,
        );
      }
    } finally {
      fx.cleanup();
    }
  });

  it("blocks concurrent duplicate verify idempotency keys across real processes so side effects run strictly once", async () => {
    const fx = createTempRepo("ac-v169-race-");
    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const counterFile = join(fx.root, "verify-runs.log");
      const slowCheckScript = join(fx.root, "slow-check.mjs");
      writeFileSync(
        slowCheckScript,
        `import { appendFileSync } from "node:fs";
appendFileSync(${JSON.stringify(counterFile)}, String(process.pid) + "\\n");
setTimeout(() => process.exit(0), 350);
`,
        "utf8",
      );
      const cmd = `node ${JSON.stringify(slowCheckScript)}`;

      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T1",
        title: "Concurrent verify target",
        acceptanceCommand: cmd,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T2",
        title: "Different task for conflict test",
        acceptanceCommand: cmd,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T1" });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T2" });

      // Launch two real CLI processes simultaneously with the SAME idempotency key
      const [r1, r2] = await Promise.all([
        spawnCliAsync(
          ["verify", "T1", "--idempotency-key", "race-key-001", "--cwd", fx.repoDir, "--home", fx.homeDir],
          fx.repoDir,
        ),
        spawnCliAsync(
          ["verify", "T1", "--idempotency-key", "race-key-001", "--cwd", fx.repoDir, "--home", fx.homeDir],
          fx.repoDir,
        ),
      ]);

      const runs = readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean);
      assert.equal(runs.length, 1, `Expected acceptance command to execute strictly once, got ${runs.length}`);

      const codes = [r1.exitCode, r2.exitCode].sort();
      assert.equal(codes[0], 0, `Expected one winner with exit 0; r1=${r1.exitCode} (${r1.stderr}), r2=${r2.exitCode} (${r2.stderr})`);
      const loser = r1.exitCode === 0 ? r2 : r1;
      assert.notEqual(loser.exitCode, 0);
      assert.match(loser.stderr, /already reserved by in-flight or interrupted run/i);

      // Replaying the completed key returns cached result WITHOUT running the command again
      const replay = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T1",
        idempotencyKey: "race-key-001",
      });
      assert.equal(replay.replayed, true);
      const runsAfterReplay = readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean);
      assert.equal(runsAfterReplay.length, 1);

      // Reusing the same key on a different task MUST fail closed without running the command
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T2",
            idempotencyKey: "race-key-001",
          }),
        /idempotency/i,
      );
      const runsAfterConflict = readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean);
      assert.equal(runsAfterConflict.length, 1);
    } finally {
      fx.cleanup();
    }
  });

  it("fails closed on SIGKILL crash orphan for both same-key retry and task done, then allows clean recovery with a fresh key", async () => {
    const fx = createTempRepo("ac-v169-crash-");
    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const startedFlag = join(fx.root, "started.flag");
      const hangSwitch = join(fx.root, "should-hang.flag");
      const counterFile = join(fx.root, "crash-runs.log");
      const checkScript = join(fx.root, "crashable-check.mjs");
      writeFileSync(
        checkScript,
        `import { appendFileSync, existsSync, writeFileSync } from "node:fs";
appendFileSync(${JSON.stringify(counterFile)}, String(process.pid) + "\\n");
if (existsSync(${JSON.stringify(hangSwitch)})) {
  writeFileSync(${JSON.stringify(startedFlag)}, String(process.pid));
  setTimeout(() => process.exit(0), 2500);
} else {
  process.exit(0);
}
`,
        "utf8",
      );
      const cmd = `node ${JSON.stringify(checkScript)}`;

      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T1",
        title: "Crash-resilient verify task",
        acceptanceCommand: cmd,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T1" });

      // 1) Initial clean pass establishes prior passed evidence
      const initialPass = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T1",
      });
      assert.equal(initialPass.evidence.passed, true);

      // 2) Second verify with idempotency key hangs after claiming, then gets SIGKILLed
      writeFileSync(hangSwitch, "1", "utf8");
      const child = spawn(
        process.execPath,
        [
          CLI_ENTRY,
          "verify",
          "T1",
          "--idempotency-key",
          "crash-key-001",
          "--cwd",
          fx.repoDir,
          "--home",
          fx.homeDir,
        ],
        { cwd: fx.repoDir, stdio: "ignore" },
      );

      const deadline = Date.now() + 5000;
      while (!existsSync(startedFlag) && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 25));
      }
      assert.equal(existsSync(startedFlag), true, "Expected child verification process to start");

      child.kill("SIGKILL");
      await new Promise((resolve) => child.on("close", resolve));
      // On Windows, killing the parent CLI process does not terminate its spawned grandchild script;
      // clean up the grandchild PID so its cwd handle does not block temp-dir removal (EPERM).
      const grandchildPid = Number(readFileSync(startedFlag, "utf8").trim());
      if (Number.isSafeInteger(grandchildPid) && grandchildPid > 0) {
        try {
          process.kill(grandchildPid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }

      const runsAfterCrash = readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean);
      assert.equal(runsAfterCrash.length, 2);

      // 3) Retrying with the crashed key MUST fail closed and NEVER re-run the command
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T1",
            idempotencyKey: "crash-key-001",
          }),
        /already reserved by in-flight or interrupted run/i,
      );
      const runsAfterRetry = readFileSync(counterFile, "utf8").trim().split("\n").filter(Boolean);
      assert.equal(runsAfterRetry.length, 2);

      // 4) task done MUST fail closed instead of accepting the stale pre-crash pass
      assert.throws(
        () =>
          completeScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T1",
          }),
        /unresolved in-flight or interrupted verification run/i,
      );

      // 5) Recovery: after inspecting the working tree, a fresh verify pass clears the gate and allows done
      rmSync(hangSwitch, { force: true });
      const recoveryPass = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T1",
        idempotencyKey: "recovery-key-002",
      });
      assert.equal(recoveryPass.evidence.passed, true);
      assert.equal(recoveryPass.replayed, false);

      const done = completeScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T1",
      });
      assert.equal(done.record.status, "done");
    } finally {
      fx.cleanup();
    }
  });

  it("PROC-01 regressions: pre-spawn gate throws leave no orphan claim, policy changes reject stale replay, replay avoids checkpoint side effects, and earlier pass cannot mask newer crashed claim", async () => {
    const fx = createTempRepo("ac-v169-proc01-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      writeFileSync(
        join(fx.repoDir, "package.json"),
        '{"name":"proc01-test","version":"1.0.0"}\n',
        "utf8",
      );
      git(fx.repoDir, ["add", "package.json"]);
      git(fx.repoDir, ["commit", "-q", "-m", "add package.json"]);

      const slowScript = join(fx.root, "slow-pass.mjs");
      const k1Started = join(fx.root, "k1-started.flag");
      const k1Release = join(fx.root, "k1-release.flag");
      const k2Started = join(fx.root, "k2-started.flag");
      const modeFile = join(fx.root, "mode.txt");
      writeFileSync(modeFile, "fast", "utf8");
      writeFileSync(
        slowScript,
        `import { existsSync, readFileSync, writeFileSync } from "node:fs";
const mode = readFileSync(${JSON.stringify(modeFile)}, "utf8").trim();
if (mode === "k1_slow") {
  writeFileSync(${JSON.stringify(k1Started)}, String(process.pid));
  const deadline = Date.now() + 15000;
  const poll = () => {
    if (existsSync(${JSON.stringify(k1Release)}) || Date.now() >= deadline) {
      process.exit(0);
    }
    setTimeout(poll, 20);
  };
  poll();
} else if (mode === "k2_hang") {
  writeFileSync(${JSON.stringify(k2Started)}, String(process.pid));
  setTimeout(() => process.exit(0), 2500);
} else {
  process.exit(0);
}
`,
        "utf8",
      );
      const cmd1 = `node ${JSON.stringify(slowScript)}`;

      // P1-1: Pre-spawn dirty protected path throw MUST NOT leave orphan claim or poison prior pass
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-PRESPAWN",
        title: "Pre-spawn gate isolation",
        acceptanceCommand: cmd1,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-PRESPAWN" });
      const pass1 = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-PRESPAWN" });
      assert.equal(pass1.evidence.passed, true);

      // Dirty protected package.json -> pre-spawn PROTECTED_PATH_DIRTY must not persist claim
      writeFileSync(join(fx.repoDir, "package.json"), '{"name":"proc01-test","version":"9.9.9"}\n', "utf8");
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T-PRESPAWN",
            idempotencyKey: "pre-spawn-dirty-key",
          }),
        /unexpected dirty test\/config/i,
      );
      // Revert dirty package.json: prior pass is still intact and task done succeeds cleanly!
      git(fx.repoDir, ["checkout", "--", "package.json"]);
      const donePre = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-PRESPAWN" });
      assert.equal(donePre.record.status, "done");

      // P1-3 & P1-4: Policy mutation rejects old replay, and normal replay skips checkpoint mutation
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-POLICY",
        title: "Policy replay & checkpoint test",
        acceptanceCommand: cmd1,
        maxVerifyAttempts: 1,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-POLICY" });
      const firstRun = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-POLICY",
        idempotencyKey: "policy-key-1",
      });
      assert.equal(firstRun.replayed, false);

      // Count checkpoints before replay
      const countCheckpoints = (): number => {
        const db = openNodeSqliteAdapter(init.dbPath, { readOnly: true });
        try {
          const row = db.get<{ readonly c: number }>(
            "SELECT COUNT(*) AS c FROM audit_events WHERE event_type = 'checkpoint.saved'",
          );
          return Number(row?.c ?? 0);
        } finally {
          db.close();
        }
      };
      const cpBeforeReplay = countCheckpoints();
      const replayedRun = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-POLICY",
        idempotencyKey: "policy-key-1",
      });
      assert.equal(replayedRun.replayed, true);
      assert.equal(countCheckpoints(), cpBeforeReplay, "Replay must not write recovery_checkpoints");

      // Reserved "verify-claim:" prefix MUST be rejected for callers so they cannot squat internal claim keys
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T-POLICY",
            idempotencyKey: "verify-claim:0000000000000000000000000000000000000000000000000000000000000000",
          }),
        /reserved/i,
      );

      // Tightening ONLY maxVerifyAttempts (same command/baseline) MUST invalidate old key replay
      setScopedTaskPolicy({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-POLICY",
        acceptanceCommand: cmd1,
        maxVerifyAttempts: 2,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T-POLICY",
            idempotencyKey: "policy-key-1",
          }),
        /idempotency/i,
      );

      // Mutate acceptanceCommand via setScopedTaskPolicy -> replaying old key MUST fail closed
      setScopedTaskPolicy({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-POLICY",
        acceptanceCommand: `${cmd1} --v2`,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      assert.throws(
        () =>
          verifyScopedTask({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T-POLICY",
            idempotencyKey: "policy-key-1",
          }),
        /idempotency/i,
      );

      // P1-2: Different-key concurrency — earlier-started k1 finishing MUST NOT mask newer SIGKILL'd k2
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-MASK",
        title: "Cross-key overlap masking test",
        acceptanceCommand: cmd1,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-MASK" });

      // Start k1 (takes 650ms)
      writeFileSync(modeFile, "k1_slow", "utf8");
      const p1Promise = spawnCliAsync(
        ["verify", "T-MASK", "--idempotency-key", "overlap-k1", "--cwd", fx.repoDir, "--home", fx.homeDir],
        fx.repoDir,
      );
      const d1 = Date.now() + 5000;
      while (!existsSync(k1Started) && Date.now() < d1) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(existsSync(k1Started), true);

      // Start k2 AFTER k1 claimed, then SIGKILL k2 before k1 finishes
      writeFileSync(modeFile, "k2_hang", "utf8");
      const p2 = spawn(
        process.execPath,
        [CLI_ENTRY, "verify", "T-MASK", "--idempotency-key", "overlap-k2", "--cwd", fx.repoDir, "--home", fx.homeDir],
        { cwd: fx.repoDir, stdio: "ignore" },
      );
      const d2 = Date.now() + 5000;
      while (!existsSync(k2Started) && Date.now() < d2) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(existsSync(k2Started), true);
      p2.kill("SIGKILL");
      await new Promise((resolve) => p2.on("close", resolve));
      const k2GrandchildPid = Number(readFileSync(k2Started, "utf8").trim());
      if (Number.isSafeInteger(k2GrandchildPid) && k2GrandchildPid > 0) {
        try {
          process.kill(k2GrandchildPid, "SIGKILL");
        } catch {
          // Already exited.
        }
      }

      // Wait for earlier-started k1 to finish and commit task.verified_passed (released deterministically via barrier)
      writeFileSync(k1Release, "1", "utf8");
      const r1 = await p1Promise;
      assert.equal(r1.exitCode, 0, r1.stderr);

      // Even though k1's verified_passed has a higher seq than k2's claim, completeTask MUST reject
      // because k2 was claimed AFTER k1 started and never resolved.
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-MASK" }),
        /newer unresolved in-flight or interrupted verification run/i,
      );

      // Fresh recovery verify started AFTER k2 crashed clears the gate cleanly
      writeFileSync(modeFile, "fast", "utf8");
      const k3 = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-MASK",
        idempotencyKey: "overlap-k3-recover",
      });
      assert.equal(k3.evidence.passed, true);
      const doneMask = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-MASK" });
      assert.equal(doneMask.record.status, "done");

      // Cross-key overlap where slow MK1 finishes AFTER fast MK2 commits -> MK1 hits RevisionConflictError
      // and records terminal task.verify_aborted paired with its claimEventId (not a permanent orphan)
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-ABORT",
        title: "Cross-key revision conflict abort pairing",
        acceptanceCommand: cmd1,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-ABORT" });

      rmSync(k1Started, { force: true });
      rmSync(k1Release, { force: true });
      writeFileSync(modeFile, "k1_slow", "utf8");
      const mk1Promise = spawnCliAsync(
        ["verify", "T-ABORT", "--idempotency-key", "mk1-slow", "--cwd", fx.repoDir, "--home", fx.homeDir],
        fx.repoDir,
      );
      const d3 = Date.now() + 5000;
      while (!existsSync(k1Started) && Date.now() < d3) {
        await new Promise((r) => setTimeout(r, 20));
      }
      assert.equal(existsSync(k1Started), true);

      writeFileSync(modeFile, "fast", "utf8");
      const mk2Res = await spawnCliAsync(
        ["verify", "T-ABORT", "--idempotency-key", "mk2-fast", "--cwd", fx.repoDir, "--home", fx.homeDir],
        fx.repoDir,
      );
      assert.equal(mk2Res.exitCode, 0, mk2Res.stderr);

      // Release mk1 only after mk2 has committed rev=3 so mk1 deterministically hits RevisionConflictError.
      writeFileSync(k1Release, "1", "utf8");
      const mk1Res = await mk1Promise;
      assert.notEqual(mk1Res.exitCode, 0);
      assert.match(mk1Res.stderr, /stale revision/i);

      // Verify task.verify_aborted was persisted paired with MK1's claimEventId
      const dbAbort = openNodeSqliteAdapter(init.dbPath, { readOnly: true });
      try {
        const aborted = dbAbort.all<{ readonly event_type: string; readonly payload_json: string }>(
          `SELECT event_type, payload_json FROM audit_events
           WHERE entity_id = 'T-ABORT' AND event_type = 'task.verify_aborted'`,
        );
        assert.equal(aborted.length, 1);
        const payload = JSON.parse(aborted[0]!.payload_json) as {
          readonly claimEventId?: string;
          readonly reasonCode?: string;
        };
        assert.ok(payload.claimEventId);
        assert.equal(payload.reasonCode, "REVISION_CONFLICT");
      } finally {
        dbAbort.close();
      }
      // Since MK2 passed cleanly and MK1 resolved cleanly via verify_aborted, task done succeeds
      const doneAbort = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-ABORT" });
      assert.equal(doneAbort.record.status, "done");
    } finally {
      fx.cleanup();
    }
  });
});
