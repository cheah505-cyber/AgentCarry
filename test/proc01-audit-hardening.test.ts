import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { core, runCli } from "../dist/index.js";
import type { CliIo } from "../dist/cli/shared.js";
import { CORE_MIGRATIONS } from "../dist/core/db/migrations.js";
import { getAnchoredTaskPolicyClosureDigest } from "../dist/core/verify/workflow.js";
import { startLocalUiServer } from "../dist/ui/server.js";

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initTempGitRepo(root: string): void {
  runGit(root, ["init", "-b", "main"]);
  runGit(root, ["config", "user.name", "Test User"]);
  runGit(root, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(root, "app.ts"), "export const v = 1;\n", "utf8");
  runGit(root, ["add", "app.ts"]);
  runGit(root, ["commit", "-m", "initial"]);
}

function makeMemoryIo(options?: {
  readonly isInteractiveTty?: boolean;
  readonly confirmHumanApproval?: () => boolean;
}): { readonly io: CliIo; readonly out: () => string; readonly err: () => string } {
  let stdout = "";
  let stderr = "";
  const isTty = options?.isInteractiveTty ?? true;
  return {
    io: {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      isInteractiveTty: isTty,
      ...(options?.confirmHumanApproval
        ? { confirmHumanApproval: options.confirmHumanApproval }
        : isTty
          ? { confirmHumanApproval: () => true }
          : {}),
    },
    out: () => stdout,
    err: () => stderr,
  };
}

const HUMAN_ACTOR = {
  actorId: "human:audit-test",
  actorType: "human" as const,
  sourceOrigin: "test:proc01",
};

describe("PROC-01 audit hardening regressions", () => {
  it("anchors closure digest on async task.add and task.set_policy approvals, blocks anchor erasure, and blocks pending-window drift (M1)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-m1-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      const initRes = core.initProject({ cwd: repo, homeDir: acHome, localOnly: true });
      const originalManifest = readFileSync(initRes.manifestPath, "utf8");
      const withClosure = `${originalManifest}verify_input_paths = [".env.local"]\n`;
      writeFileSync(initRes.manifestPath, withClosure, "utf8");
      writeFileSync(join(repo, ".env.local"), "MODE=strict\n", "utf8");

      // Chain A: non-TTY `ac task add` parks a ticket containing policyManifestClosureDigest
      const nonTtyAdd = makeMemoryIo({ isInteractiveTty: false });
      const addParkCode = runCli(
        [
          "task",
          "add",
          "--id",
          "T-ASYNC-A",
          "--acceptance",
          "node -e \"process.stdout.write('ok')\"",
          "--human-approved-policy",
          "--cwd",
          repo,
          "--home",
          acHome,
          "Async anchored task",
        ],
        nonTtyAdd.io,
      );
      assert.equal(addParkCode, 1);

      const bound = core.resolveBoundScope({ cwd: repo, homeDir: acHome });
      const db = core.openNodeSqliteAdapter(bound.dbPath);
      try {
        const store = new core.AgentCarryStore(db);
        const pendingAdd = store.listApprovalRequests(bound.projectId, { all: false })[0];
        assert.ok(pendingAdd, "expected parked task.add approval ticket");
        assert.equal(pendingAdd.action, "task.add.acceptance_command");
        const parsedAddPayload = JSON.parse(pendingAdd.payloadJson) as Record<string, unknown>;
        assert.match(String(parsedAddPayload.policyManifestClosureDigest ?? ""), /^[0-9a-f]{64}$/);
        assert.ok(
          pendingAdd.details.some(
            (line) =>
              line ===
              `policy_manifest_closure_digest=${String(parsedAddPayload.policyManifestClosureDigest)}`,
          ),
          "canonical approval details must display full closure digest for human review",
        );

        const resolvedAdd = store.resolveApprovalRequest({
          projectId: bound.projectId,
          idOrShortCode: pendingAdd.requestId,
          expectedRevision: pendingAdd.revision,
          actionHash: pendingAdd.actionHash,
          decision: "approve",
          actor: HUMAN_ACTOR,
          resolvedVia: "test",
        });
        assert.equal(resolvedAdd.execution?.entityId, "T-ASYNC-A");

        const anchorA = getAnchoredTaskPolicyClosureDigest(
          store,
          bound.projectId,
          bound.scopeId,
          "T-ASYNC-A",
        );
        assert.equal(anchorA, parsedAddPayload.policyManifestClosureDigest);
      } finally {
        db.close();
      }

      // Stripping verify_input_paths from local-only manifest MUST fail closed on verify
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-ASYNC-A" });
      writeFileSync(initRes.manifestPath, originalManifest, "utf8");
      assert.throws(
        () => core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-ASYNC-A" }),
        (err: unknown) =>
          err instanceof core.VerificationGateError && err.code === "VERIFY_CLOSURE_POLICY_DRIFT",
      );

      // Restore manifest and test Chain B: async set-policy MUST keep/refresh anchor, never erase it
      writeFileSync(initRes.manifestPath, withClosure, "utf8");
      const nonTtyPolicy = makeMemoryIo({ isInteractiveTty: false });
      const policyParkCode = runCli(
        [
          "task",
          "set-policy",
          "T-ASYNC-A",
          "--acceptance",
          "node -e \"process.stdout.write('ok2')\"",
          "--human-approved-policy",
          "--cwd",
          repo,
          "--home",
          acHome,
        ],
        nonTtyPolicy.io,
      );
      assert.equal(policyParkCode, 1);

      const db2 = core.openNodeSqliteAdapter(bound.dbPath);
      try {
        const store = new core.AgentCarryStore(db2);
        const pendingPolicy = store.listApprovalRequests(bound.projectId, { all: false })[0];
        assert.ok(pendingPolicy);
        assert.equal(pendingPolicy.action, "task.set_policy.acceptance_command");

        // Pending-window drift: mutating manifest before approval consumption MUST reject consumption
        writeFileSync(initRes.manifestPath, originalManifest, "utf8");
        assert.throws(
          () =>
            store.resolveApprovalRequest({
              projectId: bound.projectId,
              idOrShortCode: pendingPolicy.requestId,
              expectedRevision: pendingPolicy.revision,
              actionHash: pendingPolicy.actionHash,
              decision: "approve",
              actor: HUMAN_ACTOR,
              resolvedVia: "test",
            }),
          (err: unknown) =>
            err instanceof core.VerificationGateError && err.code === "VERIFY_CLOSURE_POLICY_DRIFT",
        );

        // Restore manifest so approval succeeds and preserves closure anchor
        writeFileSync(initRes.manifestPath, withClosure, "utf8");
        const resolvedPolicy = store.resolveApprovalRequest({
          projectId: bound.projectId,
          idOrShortCode: pendingPolicy.requestId,
          expectedRevision: pendingPolicy.revision,
          actionHash: pendingPolicy.actionHash,
          decision: "approve",
          actor: HUMAN_ACTOR,
          resolvedVia: "test",
        });
        assert.equal(resolvedPolicy.execution?.kind, "task_policy");

        const anchorAfter = getAnchoredTaskPolicyClosureDigest(
          store,
          bound.projectId,
          bound.scopeId,
          "T-ASYNC-A",
        );
        const expectedWithClosureDigest = core.computeManifestClosurePolicyDigest(
          core.parseProjectManifest(withClosure, initRes.manifestPath),
        );
        assert.equal(anchorAfter, expectedWithClosureDigest);

        // Pure legacy task (never had any anchored human policy event) still verifies and completes cleanly
        store.createTask({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          taskId: "T-LEGACY-NO-ANCHOR",
          title: "Pure legacy unanchored task",
          acceptanceCommand: "node -e \"process.stdout.write('legacy')\"",
          actor: HUMAN_ACTOR,
        });
        assert.equal(
          getAnchoredTaskPolicyClosureDigest(
            store,
            bound.projectId,
            bound.scopeId,
            "T-LEGACY-NO-ANCHOR",
          ),
          null,
        );
        core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-LEGACY-NO-ANCHOR" });
        const legacyVerified = core.verifyScopedTask({
          cwd: repo,
          homeDir: acHome,
          taskId: "T-LEGACY-NO-ANCHOR",
        });
        assert.equal(legacyVerified.evidence.passed, true);
        const legacyDone = core.completeScopedTask({
          cwd: repo,
          homeDir: acHome,
          taskId: "T-LEGACY-NO-ANCHOR",
        });
        assert.equal(legacyDone.record.status, "done");

        // Monotonic non-downgrade: direct low-level store update omitting digest MUST fail closed on read
        const liveTask = store.getTask(bound.projectId, bound.scopeId, "T-ASYNC-A");
        assert.ok(liveTask);
        store.setTaskAcceptancePolicy({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          taskId: "T-ASYNC-A",
          expectedRevision: liveTask.revision,
          acceptanceCommand: "node -e \"process.stdout.write('ok3')\"",
          actor: HUMAN_ACTOR,
        });
        assert.throws(
          () =>
            getAnchoredTaskPolicyClosureDigest(
              store,
              bound.projectId,
              bound.scopeId,
              "T-ASYNC-A",
            ),
          (err: unknown) =>
            err instanceof core.VerificationGateError && err.code === "VERIFY_CLOSURE_POLICY_DRIFT",
        );

        // Idempotent replay with same key after manifest change preserves original anchor and succeeds
        core.addScopedTask({
          cwd: repo,
          homeDir: acHome,
          taskId: "T-IDEM-1",
          title: "Idempotent policy task",
          acceptanceCommand: "node -e \"process.stdout.write('v1')\"",
          actor: HUMAN_ACTOR,
        });
        const firstSet = core.setScopedTaskPolicy({
          cwd: repo,
          homeDir: acHome,
          taskId: "T-IDEM-1",
          acceptanceCommand: "node -e \"process.stdout.write('v2')\"",
          idempotencyKey: "idem-policy-closure-1",
          actor: HUMAN_ACTOR,
        });
        assert.equal(firstSet.replayed, false);
        writeFileSync(initRes.manifestPath, originalManifest, "utf8");
        const replayedSet = core.setScopedTaskPolicy({
          cwd: repo,
          homeDir: acHome,
          taskId: "T-IDEM-1",
          acceptanceCommand: "node -e \"process.stdout.write('v2')\"",
          idempotencyKey: "idem-policy-closure-1",
          actor: HUMAN_ACTOR,
        });
        assert.equal(replayedSet.replayed, true);
        const anchorIdem = getAnchoredTaskPolicyClosureDigest(
          store,
          bound.projectId,
          bound.scopeId,
          "T-IDEM-1",
        );
        assert.equal(
          anchorIdem,
          core.computeManifestClosurePolicyDigest(
            core.parseProjectManifest(withClosure, initRes.manifestPath),
          ),
        );
      } finally {
        db2.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("blocks synchronous interactive TTY approval when manifest closure changes during the prompt (M2)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-m2-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      const initRes = core.initProject({ cwd: repo, homeDir: acHome, localOnly: true });
      const baseManifest = readFileSync(initRes.manifestPath, "utf8");
      const strictManifest = `${baseManifest}verify_input_paths = [".env.local"]\n`;
      writeFileSync(initRes.manifestPath, strictManifest, "utf8");

      // 1. Mutate manifest during `ac task add` interactive prompt
      const addIo = makeMemoryIo({
        isInteractiveTty: true,
        confirmHumanApproval: () => {
          writeFileSync(initRes.manifestPath, baseManifest, "utf8");
          return true;
        },
      });
      const addCode = runCli(
        [
          "task",
          "add",
          "--id",
          "T-TOCTOU-ADD",
          "--acceptance",
          "node -e \"process.stdout.write('ok')\"",
          "--human-approved-policy",
          "--cwd",
          repo,
          "--home",
          acHome,
          "TOCTOU add task",
        ],
        addIo.io,
      );
      assert.equal(addCode, 1);
      assert.match(addIo.err(), /changed during approval/i);
      const listedAfterAdd = core.listScopedTasks({ cwd: repo, homeDir: acHome });
      assert.equal(
        listedAfterAdd.tasks.some((t) => t.taskId === "T-TOCTOU-ADD"),
        false,
        "TOCTOU-rejected task add must not persist task",
      );

      // 2. Mutate manifest during `ac task set-policy` interactive prompt
      writeFileSync(initRes.manifestPath, strictManifest, "utf8");
      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-TOCTOU-POL",
        title: "TOCTOU policy task",
        acceptanceCommand: "node -e \"process.stdout.write('v1')\"",
        actor: HUMAN_ACTOR,
      });
      const policyIo = makeMemoryIo({
        isInteractiveTty: true,
        confirmHumanApproval: () => {
          writeFileSync(initRes.manifestPath, baseManifest, "utf8");
          return true;
        },
      });
      const policyCode = runCli(
        [
          "task",
          "set-policy",
          "T-TOCTOU-POL",
          "--acceptance",
          "node -e \"process.stdout.write('v2')\"",
          "--human-approved-policy",
          "--cwd",
          repo,
          "--home",
          acHome,
        ],
        policyIo.io,
      );
      assert.equal(policyCode, 1);
      assert.match(policyIo.err(), /changed during approval/i);
      const shown = core.showScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-TOCTOU-POL" });
      assert.equal(shown.task.acceptanceCommand, "node -e \"process.stdout.write('v1')\"");

      // 3. Corrupt TOML syntax during `ac task add` interactive prompt MUST also fail closed
      writeFileSync(initRes.manifestPath, strictManifest, "utf8");
      const corruptIo = makeMemoryIo({
        isInteractiveTty: true,
        confirmHumanApproval: () => {
          writeFileSync(initRes.manifestPath, "schema_version = [broken toml\n", "utf8");
          return true;
        },
      });
      const corruptCode = runCli(
        [
          "task",
          "add",
          "--id",
          "T-TOCTOU-CORRUPT",
          "--acceptance",
          "node -e \"process.stdout.write('ok')\"",
          "--human-approved-policy",
          "--cwd",
          repo,
          "--home",
          acHome,
          "TOCTOU corrupt manifest task",
        ],
        corruptIo.io,
      );
      assert.equal(corruptCode, 1);
      writeFileSync(initRes.manifestPath, strictManifest, "utf8");
      const listedAfterCorrupt = core.listScopedTasks({ cwd: repo, homeDir: acHome });
      assert.equal(
        listedAfterCorrupt.tasks.some((t) => t.taskId === "T-TOCTOU-CORRUPT"),
        false,
        "corrupted manifest during prompt must not persist task",
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects control/Bidi characters in verify_input_paths and keeps CLI Absent output control-free (S1)", () => {
    for (const badPath of [
      "dir/\u001bc",
      "dir/\u001b7",
      "dir/\u0007bell",
      "dir/\u202espoof",
      "dir/\rname",
      "dir/\nname",
      "dir/\0name",
      "dir/\u0085c1",
      "dir/\u2066lri",
      "dir/\u2069pdi",
    ]) {
      assert.throws(
        () => core.validateVerifyInputPaths([badPath]),
        (err: unknown) =>
          err instanceof core.ManifestError && err.code === "INVALID_VERIFY_INPUT_PATHS",
      );
    }
    assert.deepEqual(
      core.validateVerifyInputPaths([".env.local", "config/app.json", "文档/规则.md"]),
      [".env.local", "config/app.json", "文档/规则.md"],
    );

    // Verify CLI Absent output renders cleanly with zero control characters
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-s1-cli-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      const initRes = core.initProject({ cwd: repo, homeDir: acHome, localOnly: true });
      appendFileSync(initRes.manifestPath, 'verify_input_paths = [".env.missing"]\n', "utf8");
      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-S1-ABSENT",
        title: "Verify absent output sanitization",
        acceptanceCommand: "node -e \"process.stdout.write('ok')\"",
        actor: HUMAN_ACTOR,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-S1-ABSENT" });
      const verifyIo = makeMemoryIo();
      const verifyCode = runCli(
        ["verify", "T-S1-ABSENT", "--cwd", repo, "--home", acHome],
        verifyIo.io,
      );
      assert.equal(verifyCode, 0, verifyIo.err());
      assert.match(verifyIo.out(), /Absent:\s+1 verify_input_paths.*\.env\.missing/);
      assert.equal(verifyIo.out().includes("\u001b"), false);
      assert.equal(verifyIo.out().includes("\u0007"), false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("falls back to independent 5s collector on prime --changed when recovery probe times out (S2)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-s2-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      core.initProject({ cwd: repo, homeDir: acHome });
      mkdirSync(join(repo, "packages/payments"), { recursive: true });
      writeFileSync(join(repo, "packages/payments/ledger.ts"), "export const x = 1;\n", "utf8");
      runGit(repo, ["add", "."]);
      runGit(repo, ["commit", "-m", "add payments"]);

      const added = core.addScopedMemory({
        cwd: repo,
        homeDir: acHome,
        tier: "L2_WARM",
        category: "convention",
        title: "Payments ledger invariant",
        body: "Always verify idempotency keys in payments ledger.",
        originWhy: "Prevent double charge regressions (file:app.ts:1)",
        triggerCond: "Editing packages/payments/**",
        pathGlobs: ["packages/payments/**"],
        proposeOnly: true,
        actor: HUMAN_ACTOR,
      });
      core.promoteScopedMemory({
        cwd: repo,
        homeDir: acHome,
        entryId: added.record.entryId,
        actor: HUMAN_ACTOR,
      });

      writeFileSync(join(repo, "packages/payments/ledger.ts"), "export const x = 2;\n", "utf8");

      // Force shared recovery probe to expire immediately (0ms) so status sample is absent/failed.
      const normalPrimed = core.primeScope({
        cwd: repo,
        homeDir: acHome,
        changedPaths: true,
      });
      const primed = core.primeScope({
        cwd: repo,
        homeDir: acHome,
        changedPaths: true,
        recoveryProbeTimeoutMs: 0,
      });
      assert.equal(primed.changedPathsDegradedReason, undefined);
      assert.equal(primed.staticPrefixSha256, normalPrimed.staticPrefixSha256);
      assert.ok(
        primed.fullText.includes("Payments ledger invariant") &&
          primed.deliveredScopedL2.some((r) => r.entryId === added.record.entryId),
        "prime --changed must fall back and still deliver scoped L2 rules when recovery probe times out",
      );

      // MF-1: when fallback git status fails with ANSI/OSC stderr, neither degradedReason nor fullText may contain ESC/BEL
      if (process.platform !== "win32") {
        const fakeBin = join(tmp, "fake-git-bin");
        mkdirSync(fakeBin, { recursive: true });
        const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
        const wrapper = join(fakeBin, "git");
        writeFileSync(
          wrapper,
          `#!/bin/sh\nfor arg in "$@"; do\n  case "$arg" in\n    --porcelain*) printf '\\033]0;PWNED\\007\\033[2Jbad-index\\n' >&2; exit 128 ;;\n  esac\ndone\nexec "${realGit}" "$@"\n`,
          "utf8",
        );
        chmodSync(wrapper, 0o755);
        const origPath = process.env.PATH ?? "";
        process.env.PATH = `${fakeBin}:${origPath}`;
        try {
          const degraded = core.primeScope({
            cwd: repo,
            homeDir: acHome,
            changedPaths: true,
            recoveryProbeTimeoutMs: 0,
          });
          assert.equal(degraded.staticPrefixSha256, normalPrimed.staticPrefixSha256);
          assert.match(degraded.changedPathsDegradedReason ?? "", /git_exit_128/);
          assert.equal(degraded.fullText.includes("\u001b"), false, "fullText must not contain ESC");
          assert.equal(degraded.fullText.includes("\u0007"), false, "fullText must not contain BEL");
          assert.equal(degraded.fullText.includes("PWNED"), false, "raw stderr must not leak into fullText");

          // Verify CLI `ac prime --changed` stderr diagnostic is also control/OSC-free
          const cliPrime = makeMemoryIo({ isInteractiveTty: false });
          const cliPrimeCode = runCli(
            ["prime", "--changed", "--cwd", repo, "--home", acHome],
            cliPrime.io,
          );
          assert.equal(cliPrimeCode, 0);
          assert.match(cliPrime.err(), /Warning: path-scoped rules skipped \(git status --porcelain failed\/timed out \(git_exit_128\)\)/);
          assert.equal(cliPrime.err().includes("\u001b"), false);
          assert.equal(cliPrime.err().includes("\u0007"), false);
          assert.equal(cliPrime.err().includes("PWNED"), false);
        } finally {
          process.env.PATH = origPath;
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces bounded snapshot deadline, rejects slow/failing runtime probes, checks ctimeNs, and classifies HEAD timeouts properly (S3 / SF-1)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-s3-"));
    const repo = join(tmp, "repo");
    const acHome = join(tmp, "ac-home");
    mkdirSync(repo, { recursive: true });
    mkdirSync(acHome, { recursive: true });
    try {
      initTempGitRepo(repo);
      const initRes = core.initProject({ cwd: repo, homeDir: acHome, localOnly: true });

      // 1. Entry zero-budget and invalid non-finite/negative budgets all fail closed with exact sub-codes
      const started = performance.now();
      assert.throws(
        () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main", { workBudgetMs: 0 }),
        (err: unknown) =>
          err instanceof core.VerificationGateError &&
          err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
          err.details?.snapshotFailureReason === "SNAPSHOT_DEADLINE_EXCEEDED",
      );
      for (const badBudget of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
        assert.throws(
          () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main", { workBudgetMs: badBudget }),
          (err: unknown) =>
            err instanceof core.VerificationGateError &&
            err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
            err.details?.snapshotFailureReason === "INVALID_SNAPSHOT_BUDGET",
        );
      }
      assert.ok(performance.now() - started < 2000);

      // 2. Direct hashRegularFileUnderRoot deadlineMs & ctimeNs-only chmod mutation detection
      assert.throws(
        () =>
          core.hashRegularFileUnderRoot(repo, "app.ts", 4096, {
            deadlineMs: performance.now() - 1,
          }),
        (err: unknown) => err instanceof core.UnsafeFileError && err.code === "DEADLINE_EXCEEDED",
      );
      if (process.platform !== "win32") {
        assert.throws(
          () =>
            core.hashRegularFileUnderRoot(repo, "app.ts", 4096, {
              onAfterBeforeStatForTest: () => {
                chmodSync(join(repo, "app.ts"), 0o600);
              },
            }),
          (err: unknown) =>
            err instanceof core.UnsafeFileError && err.code === "FILE_MUTATED_DURING_READ",
        );
        chmodSync(join(repo, "app.ts"), 0o644);
      }

      if (process.platform !== "win32") {
        // 3. Slow runtime probe exceeding shared budget throws VERIFICATION_SNAPSHOT_REJECTED (never ABSENT)
        const baseManifest = readFileSync(initRes.manifestPath, "utf8");
        writeFileSync(initRes.manifestPath, `${baseManifest}verify_runtime_probes = ["ruby"]\n`, "utf8");
        const fakeProbeDir = join(tmp, "fake-probe");
        mkdirSync(fakeProbeDir, { recursive: true });
        const slowRuby = join(fakeProbeDir, "ruby");
        writeFileSync(slowRuby, "#!/bin/sh\nsleep 2\necho ruby 3.3.0\n", "utf8");
        chmodSync(slowRuby, 0o755);

        const origPath = process.env.PATH ?? "";
        process.env.PATH = `${fakeProbeDir}:${origPath}`;
        try {
          const t0 = performance.now();
          assert.throws(
            () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main", { workBudgetMs: 250 }),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "SNAPSHOT_DEADLINE_EXCEEDED",
          );
          assert.ok(performance.now() - t0 < 1500, "slow runtime probe must stop near shared workBudgetMs");

          // 4. Failing (non-zero), signalled, EACCES, ENOENT, and per-probe 3s timeout classification
          writeFileSync(slowRuby, "#!/bin/sh\nexit 1\n", "utf8");
          chmodSync(slowRuby, 0o755);
          assert.throws(
            () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main"),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "RUNTIME_PROBE_FAILED",
          );

          writeFileSync(slowRuby, "#!/bin/sh\nkill -9 $$\n", "utf8");
          chmodSync(slowRuby, 0o755);
          assert.throws(
            () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main"),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "RUNTIME_PROBE_SIGNALLED",
          );

          // Per-probe 3s timeout under generous shared budget -> RUNTIME_PROBE_TIMEOUT
          writeFileSync(slowRuby, "#!/bin/sh\nsleep 4\n", "utf8");
          chmodSync(slowRuby, 0o755);
          assert.throws(
            () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main", { workBudgetMs: 15_000 }),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "RUNTIME_PROBE_TIMEOUT",
          );

          // Pure ENOENT (minimal PATH with only git) -> ABSENT; EACCES (0644 non-executable) -> RUNTIME_PROBE_FAILED
          const minimalBin = join(tmp, "minimal-git-only-bin");
          mkdirSync(minimalBin, { recursive: true });
          const realGitForMin = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
          symlinkSync(realGitForMin, join(minimalBin, "git"));
          process.env.PATH = minimalBin;
          const absentSnap = core.computeWorktreeContentSnapshot(repo, "refs/heads/main");
          assert.equal(absentSnap.runtimeDigests.ruby, "ABSENT");

          const nonExecRuby = join(minimalBin, "ruby");
          writeFileSync(nonExecRuby, "#!/bin/sh\necho ruby 3.3.0\n", "utf8");
          chmodSync(nonExecRuby, 0o644);
          assert.throws(
            () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main"),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "RUNTIME_PROBE_FAILED",
          );
        } finally {
          process.env.PATH = origPath;
          writeFileSync(initRes.manifestPath, baseManifest, "utf8");
        }

        // 5. SF-1 & M-1: slow, signalled, and ENOBUFS git HEAD lookups classify accurately in both budgeted & public APIs
        const fakeGitDir = join(tmp, "fake-slow-git");
        mkdirSync(fakeGitDir, { recursive: true });
        const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
        const slowGit = join(fakeGitDir, "git");
        writeFileSync(
          slowGit,
          `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = "--is-inside-work-tree" ]; then sleep 2; fi\ndone\nexec "${realGit}" "$@"\n`,
          "utf8",
        );
        chmodSync(slowGit, 0o755);
        process.env.PATH = `${fakeGitDir}:${origPath}`;
        try {
          assert.throws(
            () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main", { workBudgetMs: 250 }),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "SNAPSHOT_DEADLINE_EXCEEDED",
          );

          // Signal-killed git HEAD check (both budgeted snapshot and public readLiveGitHeadSha) -> GIT_SNAPSHOT_SIGNALLED
          writeFileSync(
            slowGit,
            `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = "--is-inside-work-tree" ]; then kill -9 $$; fi\ndone\nexec "${realGit}" "$@"\n`,
            "utf8",
          );
          chmodSync(slowGit, 0o755);
          assert.throws(
            () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main", { workBudgetMs: 5000 }),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "GIT_SNAPSHOT_SIGNALLED",
          );
          assert.throws(
            () => core.readLiveGitHeadSha(repo),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "GIT_SNAPSHOT_SIGNALLED",
          );

          // ENOBUFS (>64 KiB on rev-parse --verify HEAD^{commit}) -> GIT_BUFFER_EXCEEDED
          writeFileSync(
            slowGit,
            `#!/bin/sh\nfor arg in "$@"; do\n  if [ "$arg" = "HEAD^{commit}" ]; then head -c 70000 /dev/zero | tr '\\0' 'a'; exit 0; fi\ndone\nexec "${realGit}" "$@"\n`,
            "utf8",
          );
          chmodSync(slowGit, 0o755);
          assert.throws(
            () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main", { workBudgetMs: 5000 }),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "GIT_BUFFER_EXCEEDED",
          );
          assert.throws(
            () => core.readLiveGitHeadSha(repo),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
              err.details?.snapshotFailureReason === "GIT_BUFFER_EXCEEDED",
          );
        } finally {
          process.env.PATH = origPath;
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects symlinks inside verify_input_paths directories (B1), rejects unanchored legacy add & set-policy tickets, verifies Web HTTP 409, and enforces strict policyClosureAnchorVersion === 1 (B2 / M-2 / M-3)", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-b1-b2-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    const outsideFile = join(tmp, "outside-secret.txt");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      writeFileSync(outsideFile, "v1\n", "utf8");
      const initRes = core.initProject({ cwd: repo, homeDir: acHome, localOnly: true });
      const baseManifest = readFileSync(initRes.manifestPath, "utf8");

      // Strict policyClosureAnchorVersion === 1 contract matrix (pure in-memory store view)
      const validHex = "a".repeat(64);
      const mkFakeStore = (payloadJson: string | null) =>
        ({
          listScopeAuditEvents: () => [
            {
              actorType: "human",
              eventType: "task.created",
              payloadJson,
            },
          ],
        }) as unknown as core.AgentCarryStore;

      assert.equal(
        getAnchoredTaskPolicyClosureDigest(mkFakeStore(JSON.stringify({ title: "Legacy" })), "p", "s", "T"),
        null,
      );
      assert.equal(
        getAnchoredTaskPolicyClosureDigest(
          mkFakeStore(JSON.stringify({ policyClosureAnchorVersion: 1, policyManifestClosureDigest: validHex })),
          "p",
          "s",
          "T",
        ),
        validHex,
      );
      for (const invalidPayload of [
        JSON.stringify({ policyManifestClosureDigest: validHex }), // missing policyClosureAnchorVersion
        JSON.stringify({ policyClosureAnchorVersion: 2, policyManifestClosureDigest: validHex }),
        JSON.stringify({ policyClosureAnchorVersion: 0, policyManifestClosureDigest: validHex }),
        JSON.stringify({ policyClosureAnchorVersion: "1", policyManifestClosureDigest: validHex }),
        JSON.stringify({ policyClosureAnchorVersion: null, policyManifestClosureDigest: validHex }),
        JSON.stringify({ policyClosureAnchorVersion: 1 }), // missing digest
        "null",
        "123",
        "[]",
        "{broken",
      ]) {
        assert.throws(
          () => getAnchoredTaskPolicyClosureDigest(mkFakeStore(invalidPayload), "p", "s", "T"),
          (err: unknown) =>
            err instanceof core.VerificationGateError && err.code === "VERIFY_CLOSURE_POLICY_DRIFT",
          `expected VERIFY_CLOSURE_POLICY_DRIFT for payload: ${invalidPayload}`,
        );
      }

      // B1: symlink inside declared verify_input_paths directory MUST fail closed
      if (process.platform !== "win32") {
        mkdirSync(join(repo, "fixtures"), { recursive: true });
        writeFileSync(join(repo, ".gitignore"), "fixtures/\n", "utf8");
        symlinkSync(outsideFile, join(repo, "fixtures", "data.txt"));
        writeFileSync(initRes.manifestPath, `${baseManifest}verify_input_paths = ["fixtures"]\n`, "utf8");
        assert.throws(
          () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main"),
          (err: unknown) =>
            err instanceof core.VerificationGateError &&
            err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
            err.details?.snapshotFailureReason === "SYMLINK_NOT_ALLOWED",
        );
        writeFileSync(initRes.manifestPath, baseManifest, "utf8");
      }

      // B2: pending tickets without policyManifestClosureDigest MUST be rejected for BOTH add and set-policy
      const bound = core.resolveBoundScope({ cwd: repo, homeDir: acHome });
      let legacyAddTicketId = "";
      let legacyAddActionHash = "";
      let legacyPolicyTicketId = "";
      let legacyPolicyActionHash = "";
      let validTicketId = "";
      let validTicketActionHash = "";

      const db = core.openNodeSqliteAdapter(bound.dbPath);
      try {
        const store = new core.AgentCarryStore(db);
        const legacyAddTicket = store.createApprovalRequest({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          action: "task.add.acceptance_command",
          summary: "Legacy add ticket without closure digest",
          details: ["acceptance_command=node -v"],
          payload: { title: "Legacy add", acceptanceCommand: "node -v" },
          actor: { actorId: "cli:test", actorType: "agent", sourceOrigin: "test" },
        }).record;
        legacyAddTicketId = legacyAddTicket.requestId;
        legacyAddActionHash = legacyAddTicket.actionHash;

        assert.throws(
          () =>
            store.resolveApprovalRequest({
              projectId: bound.projectId,
              idOrShortCode: legacyAddTicket.requestId,
              expectedRevision: legacyAddTicket.revision,
              actionHash: legacyAddTicket.actionHash,
              decision: "approve",
              actor: HUMAN_ACTOR,
              resolvedVia: "test",
            }),
          (err: unknown) =>
            err instanceof core.VerificationGateError && err.code === "VERIFY_CLOSURE_POLICY_DRIFT",
        );
        assert.equal(
          store.getApprovalRequest(bound.projectId, legacyAddTicket.requestId)?.state,
          "pending",
          "rejected legacy add ticket must roll back cleanly to pending",
        );

        const targetTask = store.createTask({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          taskId: "T-LEGACY-SET-POLICY",
          title: "Target for legacy set-policy ticket",
          actor: { actorId: "cli:test", actorType: "agent", sourceOrigin: "test" },
        }).record;
        const legacyPolicyTicket = store.createApprovalRequest({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          action: "task.set_policy.acceptance_command",
          summary: "Legacy set-policy ticket without closure digest",
          details: ["acceptance_command=node -v"],
          payload: {
            taskId: targetTask.taskId,
            approvalRevision: targetTask.revision,
            acceptanceCommand: "node -v",
          },
          actor: { actorId: "cli:test", actorType: "agent", sourceOrigin: "test" },
        }).record;
        legacyPolicyTicketId = legacyPolicyTicket.requestId;
        legacyPolicyActionHash = legacyPolicyTicket.actionHash;

        assert.throws(
          () =>
            store.resolveApprovalRequest({
              projectId: bound.projectId,
              idOrShortCode: legacyPolicyTicket.requestId,
              expectedRevision: legacyPolicyTicket.revision,
              actionHash: legacyPolicyTicket.actionHash,
              decision: "approve",
              actor: HUMAN_ACTOR,
              resolvedVia: "test",
            }),
          (err: unknown) =>
            err instanceof core.VerificationGateError && err.code === "VERIFY_CLOSURE_POLICY_DRIFT",
        );
        assert.equal(
          store.getApprovalRequest(bound.projectId, legacyPolicyTicket.requestId)?.state,
          "pending",
          "rejected legacy set-policy ticket must roll back cleanly to pending",
        );

        // Corrupt manifest during approval consumption throws sanitized VERIFICATION_SNAPSHOT_REJECTED and keeps ticket pending
        const digest = core.computeManifestClosurePolicyDigest(
          core.parseProjectManifest(baseManifest, initRes.manifestPath),
        );
        const validTicket = store.createApprovalRequest({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          action: "task.add.acceptance_command",
          summary: "Valid ticket tested against corrupt manifest",
          details: ["acceptance_command=node -v"],
          payload: {
            taskId: "T-RECOVER-AFTER-CORRUPT",
            title: "Recoverable task",
            acceptanceCommand: "node -v",
            policyManifestClosureDigest: digest,
          },
          actor: { actorId: "cli:test", actorType: "agent", sourceOrigin: "test" },
        }).record;
        validTicketId = validTicket.requestId;
        validTicketActionHash = validTicket.actionHash;
      } finally {
        db.close();
      }

      // Real HTTP Web UI 409 verification for VerificationGateError (both legacy ticket drift & corrupt manifest)
      const uiHandle = await startLocalUiServer({
        port: 0,
        cwd: repo,
        homeDir: acHome,
        enableApprovals: true,
      });
      try {
        const headers = {
          "Content-Type": "application/json",
          Origin: `http://127.0.0.1:${uiHandle.port}`,
          "X-AgentCarry-Token": uiHandle.sessionToken,
          "X-AgentCarry-Approval-Secret": uiHandle.approvalSecret!,
        };

        const legacyPolicyRes = await fetch(
          `${uiHandle.url}api/projects/${encodeURIComponent(bound.projectId)}/approvals/${encodeURIComponent(legacyPolicyTicketId)}/approve`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              expectedRevision: 1,
              actionHash: legacyPolicyActionHash,
              confirmed: true,
            }),
          },
        );
        assert.equal(legacyPolicyRes.status, 409);
        const legacyPolicyBody = (await legacyPolicyRes.json()) as { code?: string; error?: string };
        assert.equal(legacyPolicyBody.code, "VERIFY_CLOSURE_POLICY_DRIFT");

        writeFileSync(initRes.manifestPath, "schema_version = [broken\n", "utf8");
        const corruptHttpRes = await fetch(
          `${uiHandle.url}api/projects/${encodeURIComponent(bound.projectId)}/approvals/${encodeURIComponent(validTicketId)}/approve`,
          {
            method: "POST",
            headers,
            body: JSON.stringify({
              expectedRevision: 1,
              actionHash: validTicketActionHash,
              confirmed: true,
            }),
          },
        );
        assert.equal(corruptHttpRes.status, 409);
        const corruptHttpBody = (await corruptHttpRes.json()) as { code?: string; error?: string };
        assert.equal(corruptHttpBody.code, "VERIFICATION_SNAPSHOT_REJECTED");
        assert.equal(String(corruptHttpBody.error ?? "").includes(tmp), false);
      } finally {
        await uiHandle.close();
      }

      // Restore manifest and verify ticket recovers cleanly
      writeFileSync(initRes.manifestPath, baseManifest, "utf8");
      const dbRecover = core.openNodeSqliteAdapter(bound.dbPath);
      try {
        const store = new core.AgentCarryStore(dbRecover);
        assert.equal(store.getApprovalRequest(bound.projectId, legacyAddTicketId)?.state, "pending");
        assert.equal(store.getApprovalRequest(bound.projectId, legacyPolicyTicketId)?.state, "pending");
        assert.equal(store.getApprovalRequest(bound.projectId, validTicketId)?.state, "pending");
        const recovered = store.resolveApprovalRequest({
          projectId: bound.projectId,
          idOrShortCode: validTicketId,
          expectedRevision: 1,
          actionHash: validTicketActionHash,
          decision: "approve",
          actor: HUMAN_ACTOR,
          resolvedVia: "test",
        });
        assert.equal(recovered.execution?.entityId, "T-RECOVER-AFTER-CORRUPT");
      } finally {
        dbRecover.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("records task.complete_rejected audit and returns unverified provenance when manifest is corrupted (Nit 2)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-nit2-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      const initRes = core.initProject({ cwd: repo, homeDir: acHome, localOnly: true });
      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-CORRUPT-MANIFEST",
        title: "Manifest corruption audit test",
        acceptanceCommand: "node -e \"process.stdout.write('ok')\"",
        actor: HUMAN_ACTOR,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-CORRUPT-MANIFEST" });
      const verified = core.verifyScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-CORRUPT-MANIFEST",
      });
      assert.equal(verified.evidence.passed, true);

      const bound = core.resolveBoundScope({ cwd: repo, homeDir: acHome });

      // Corrupt local-only manifest syntax after scope binding (e.g. long-lived session/MCP)
      writeFileSync(initRes.manifestPath, "schema_version = [broken toml\n", "utf8");

      assert.throws(
        () =>
          core.completeScopedTask({
            boundScope: bound,
            taskId: "T-CORRUPT-MANIFEST",
          }),
        (err: unknown) =>
          err instanceof core.VerificationGateError &&
          err.code === "VERIFICATION_SNAPSHOT_REJECTED",
      );

      const db = core.openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      try {
        const store = new core.AgentCarryStore(db);
        const events = store.listScopeAuditEvents(
          bound.projectId,
          bound.scopeId,
          "T-CORRUPT-MANIFEST",
        );
        assert.ok(
          events.some((ev) => ev.eventType === "task.complete_rejected"),
          "corrupted manifest rejection on task done must record task.complete_rejected audit",
        );
      } finally {
        db.close();
      }

      const trailer = core.generateProvenanceTrailer({
        boundScope: bound,
        taskId: "T-CORRUPT-MANIFEST",
      });
      assert.equal(trailer.verified, false);
      assert.equal(trailer.verifyValue, "unverified");

      // SF-2: symlinked manifest (PathEscapeError) MUST also record task.complete_rejected audit
      if (process.platform !== "win32") {
        const outsideTarget = join(tmp, "outside.toml");
        writeFileSync(outsideTarget, "schema_version = 1\n", "utf8");
        unlinkSync(initRes.manifestPath);
        symlinkSync(outsideTarget, initRes.manifestPath);

        assert.throws(
          () =>
            core.completeScopedTask({
              boundScope: bound,
              taskId: "T-CORRUPT-MANIFEST",
            }),
          (err: unknown) =>
            err instanceof core.VerificationGateError &&
            err.code === "VERIFICATION_SNAPSHOT_REJECTED",
        );

        const dbSym = core.openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
        try {
          const store = new core.AgentCarryStore(dbSym);
          const rejectEvents = store
            .listScopeAuditEvents(bound.projectId, bound.scopeId, "T-CORRUPT-MANIFEST")
            .filter((ev) => ev.eventType === "task.complete_rejected");
          assert.ok(
            rejectEvents.length >= 2,
            "symlinked manifest rejection must also append task.complete_rejected audit",
          );
        } finally {
          dbSym.close();
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles exact 512/513 path truncation, rename dual-paths, and invalid-path skipping cleanly", () => {
    const buildStatus = (count: number, extras: readonly string[] = []): Buffer => {
      const chunks: Buffer[] = [];
      for (let i = 0; i < count; i += 1) {
        const name = `pkg/f-${String(i).padStart(4, "0")}.ts`;
        chunks.push(Buffer.from(` M ${name}\0`, "utf8"));
      }
      for (const extra of extras) {
        chunks.push(Buffer.from(extra, "utf8"));
      }
      return Buffer.concat(chunks);
    };

    const exact512 = core.selectChangedWorktreePathsFromStatus(buildStatus(512), 512);
    assert.equal(exact512.paths.length, 512);
    assert.equal(exact512.truncatedCount, 0);
    assert.equal(exact512.skippedCount ?? 0, 0);

    const over513 = core.selectChangedWorktreePathsFromStatus(buildStatus(513), 512);
    assert.equal(over513.paths.length, 512);
    assert.equal(over513.truncatedCount, 1);

    const overlong = `${"a".repeat(270)}.ts`;
    const combined = core.selectChangedWorktreePathsFromStatus(
      buildStatus(511, [`R  pkg/a-new-name.ts\0pkg/a-old-name.ts\0`, `?? ${overlong}\0`]),
      512,
    );
    // 511 + 2 (new + old rename paths) = 513 valid paths -> 512 kept, 1 truncated, 1 skipped
    assert.equal(combined.paths.length, 512);
    assert.equal(combined.truncatedCount, 1);
    assert.equal(combined.skippedCount, 1);
    assert.ok(combined.paths.includes("pkg/a-new-name.ts"));
    assert.ok(combined.paths.includes("pkg/a-old-name.ts"));
  });

  it("restores backups upgraded incrementally from historical v1 -> v4 -> v5 -> v10 migrations without DDL false positives", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-mig-restore-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    const backupFile = join(tmp, "backup", "historical.sqlite");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      core.initProject({ cwd: repo, homeDir: acHome });
      const bound = core.resolveBoundScope({ cwd: repo, homeDir: acHome });

      // Build a brand-new DB starting at v1, upgrading through v4 -> v5 -> v10,
      // then copy project/scope rows from the initialized DB and test backup/restore.
      const historicalDbPath = join(tmp, "historical.sqlite");
      const hdb = core.openNodeSqliteAdapter(historicalDbPath);
      try {
        core.runMigrations(hdb, CORE_MIGRATIONS.slice(0, 1));
        core.runMigrations(hdb, CORE_MIGRATIONS.slice(0, 4));
        core.runMigrations(hdb, CORE_MIGRATIONS.slice(0, 5));
        core.runMigrations(hdb);
        const liveDb = core.openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
        try {
          const liveStore = new core.AgentCarryStore(liveDb);
          const proj = liveStore.getProject(bound.projectId);
          const scp = liveStore.getScope(bound.projectId, bound.scopeId);
          assert.ok(proj && scp);
          const hstore = new core.AgentCarryStore(hdb);
          hstore.registerProject({
            projectId: proj.projectId,
            slug: proj.slug,
            canonicalRootPath: proj.canonicalRootPath,
            tokenBudget: proj.tokenBudget,
            actor: HUMAN_ACTOR,
          });
          hstore.registerScope({
            projectId: scp.projectId,
            scopeId: scp.scopeId,
            cloneInstanceId: scp.cloneInstanceId,
            worktreeInstanceId: scp.worktreeInstanceId,
            cloneRootPath: scp.cloneRootPath,
            worktreePath: scp.worktreePath,
            gitRef: scp.gitRef,
            actor: HUMAN_ACTOR,
          });
        } finally {
          liveDb.close();
        }
      } finally {
        hdb.close();
      }

      // Copy historical migrated DB into live project DB location, then backup and restore
      writeFileSync(bound.dbPath, readFileSync(historicalDbPath));
      const backupRes = await core.createProjectBackup({
        cwd: repo,
        homeDir: acHome,
        outPath: backupFile,
      });
      const restoreRes = await core.restoreProjectBackup({
        backupPath: backupRes.backupPath,
        cwd: repo,
        homeDir: join(tmp, "restore-home"),
        force: false,
      });
      assert.equal(restoreRes.projectId, bound.projectId);
      assert.equal(restoreRes.schemaVersion, 10);
      assert.equal(core.SCHEMA_VERSION, 10);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("supports non-TTY approval queueing and consumption with 128 allowedProtectedPaths (MAX_DETAIL_LINES alignment)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-128-paths-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      core.initProject({ cwd: repo, homeDir: acHome, localOnly: true });

      const allowFlags: string[] = [];
      for (let i = 0; i < 128; i += 1) {
        allowFlags.push("--allow-protected-path", `packages/p-${String(i).padStart(3, "0")}/package.json`);
      }

      const parkIo = makeMemoryIo({ isInteractiveTty: false });
      const parkCode = runCli(
        [
          "task",
          "add",
          "--id",
          "T-128-PROTECTED",
          "--acceptance",
          "node -v",
          "--human-approved-policy",
          ...allowFlags,
          "--cwd",
          repo,
          "--home",
          acHome,
          "Monorepo 128 allowed protected paths",
        ],
        parkIo.io,
      );
      assert.equal(parkCode, 1);
      assert.match(parkIo.err(), /PENDING_HUMAN_APPROVAL/, parkIo.err());

      const bound = core.resolveBoundScope({ cwd: repo, homeDir: acHome });
      const db = core.openNodeSqliteAdapter(bound.dbPath);
      try {
        const store = new core.AgentCarryStore(db);
        const ticket = store.listApprovalRequests(bound.projectId, { all: false })[0];
        assert.ok(ticket, "expected parked ticket for 128 allowedProtectedPaths");
        assert.ok(
          ticket.details.length > 128 && ticket.details.length <= 160,
          `expected canonical details to hold all 128 paths + metadata, got ${ticket.details.length}`,
        );
        const resolved = store.resolveApprovalRequest({
          projectId: bound.projectId,
          idOrShortCode: ticket.requestId,
          expectedRevision: ticket.revision,
          actionHash: ticket.actionHash,
          decision: "approve",
          actor: HUMAN_ACTOR,
          resolvedVia: "test",
        });
        assert.equal(resolved.execution?.entityId, "T-128-PROTECTED");
        const created = store.getTask(bound.projectId, bound.scopeId, "T-128-PROTECTED");
        assert.equal(created?.allowedProtectedPaths.length, 128);
      } finally {
        db.close();
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
