import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { core, runCli } from "../dist/index.js";
import type { CliIo } from "../dist/cli/shared.js";
import { CORE_MIGRATIONS } from "../dist/core/db/migrations.js";
import { getAnchoredTaskPolicyClosureDigest } from "../dist/core/verify/workflow.js";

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
        assert.match(anchorAfter ?? "", /^[0-9a-f]{64}$/);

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
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("rejects control/Bidi characters in verify_input_paths (S1)", () => {
    for (const badPath of ["dir/\u001bc", "dir/\u001b7", "dir/\u0007bell", "dir/\u202espoof"]) {
      assert.throws(
        () => core.validateVerifyInputPaths([badPath]),
        (err: unknown) =>
          err instanceof core.ManifestError && err.code === "INVALID_VERIFY_INPUT_PATHS",
      );
    }
    assert.deepEqual(core.validateVerifyInputPaths([".env.local", "config/app.json"]), [
      ".env.local",
      "config/app.json",
    ]);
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
      const primed = core.primeScope({
        cwd: repo,
        homeDir: acHome,
        changedPaths: true,
        recoveryProbeTimeoutMs: 0,
      });
      assert.equal(primed.changedPathsDegradedReason, undefined);
      assert.ok(
        primed.fullText.includes("Payments ledger invariant") &&
          primed.deliveredScopedL2.some((r) => r.entryId === added.record.entryId),
        "prime --changed must fall back and still deliver scoped L2 rules when recovery probe times out",
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces bounded snapshot deadline across snapshot steps and runtime probes (S3)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-proc01-s3-"));
    const repo = join(tmp, "repo");
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      const started = performance.now();
      assert.throws(
        () => core.computeWorktreeContentSnapshot(repo, "refs/heads/main", { workBudgetMs: 0 }),
        (err: unknown) =>
          err instanceof core.VerificationGateError &&
          err.code === "VERIFICATION_SNAPSHOT_REJECTED",
      );
      const elapsed = performance.now() - started;
      assert.ok(elapsed < 2000, `expected immediate deadline rejection, took ${elapsed}ms`);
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
      assert.equal(restoreRes.schemaVersion, core.SCHEMA_VERSION);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
