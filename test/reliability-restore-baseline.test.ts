import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import {
  AgentCarryStore,
  SCHEMA_VERSION,
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  completeScopedTask,
  createProjectBackup,
  hibernateScopedProject,
  initProject,
  openNodeSqliteAdapter,
  parseVerificationEvidenceStrict,
  restoreProjectBackup,
  retireScopedMemory,
  runMigrations,
  setScopedTaskPolicy,
  showScopedTask,
  verifyScopedTask,
  wakeScopedProject,
} from "../dist/core/index.js";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createTempRepo(prefix: string): {
  readonly root: string;
  readonly repoDir: string;
  readonly homeDir: string;
  readonly backupDir: string;
  cleanup(): void;
} {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const repoDir = join(root, "repo");
  const homeDir = join(root, "ac-home");
  const backupDir = join(root, "backups");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(backupDir, { recursive: true });
  git(repoDir, ["init", "-q", "-b", "main"]);
  git(repoDir, ["config", "core.autocrlf", "false"]);
  git(repoDir, ["config", "user.name", "Restore Tester"]);
  git(repoDir, ["config", "user.email", "restore@example.com"]);
  mkdirSync(join(repoDir, "src"), { recursive: true });
  writeFileSync(join(repoDir, "README.md"), "# Restore Baseline\n", "utf8");
  writeFileSync(join(repoDir, "src", "app.txt"), "v1\n", "utf8");
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-q", "-m", "initial"]);
  return {
    root,
    repoDir,
    homeDir,
    backupDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    },
  };
}

function writeCheckScript(root: string, name: string, expectedText = "v1"): string {
  const scriptPath = join(root, name);
  writeFileSync(
    scriptPath,
    `import { readFileSync } from "node:fs";
const v = readFileSync("src/app.txt", "utf8").trim();
process.exit(v === ${JSON.stringify(expectedText)} ? 0 : 1);
`,
    "utf8",
  );
  return `node ${JSON.stringify(scriptPath)}`;
}

describe("RELIABILITY-RESTORE-01 historical receipts, legacy compatibility, backup/revocation restore, migrations & clock rollback", () => {
  it("R14: historical passed receipts stay immutable after HEAD advances, and re-verification is recorded separately on a new task", () => {
    const fx = createTempRepo("ac-restore-r14-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const head1 = git(fx.repoDir, ["rev-parse", "HEAD"]);
      const checkV1 = writeCheckScript(fx.root, "r14-v1.mjs", "v1");

      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R14-V1",
        title: "Historical task on v1",
        acceptanceCommand: checkV1,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R14-V1" });
      const v1Pass = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R14-V1" });
      assert.equal(v1Pass.evidence.passed, true);
      const doneV1 = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R14-V1" });
      assert.equal(doneV1.record.status, "done");
      const originalEvidenceJson = doneV1.record.verificationEvidenceJson;
      assert.ok(originalEvidenceJson);

      // Advance repo to HEAD2
      writeFileSync(join(fx.repoDir, "src", "app.txt"), "v2\n", "utf8");
      git(fx.repoDir, ["add", "src/app.txt"]);
      git(fx.repoDir, ["commit", "-q", "-m", "advance to v2"]);
      const head2 = git(fx.repoDir, ["rev-parse", "HEAD"]);
      assert.notEqual(head2, head1);

      // Terminal done task cannot be mutated, re-verified, or re-closed
      assert.throws(
        () =>
          setScopedTaskPolicy({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T-R14-V1",
            acceptanceCommand: writeCheckScript(fx.root, "r14-v2.mjs", "v2"),
            actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
          }),
        /terminal|done/i,
      );
      assert.throws(
        () => verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R14-V1" }),
        /in_progress|done/i,
      );
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R14-V1" }),
        /in_progress|done/i,
      );

      // Re-check on HEAD2 is recorded separately on a new task
      const checkV2 = writeCheckScript(fx.root, "r14-v2-run.mjs", "v2");
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R14-V2",
        title: "Re-verification task on v2",
        acceptanceCommand: checkV2,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R14-V2" });
      verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R14-V2" });
      const doneV2 = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R14-V2" });
      assert.equal(doneV2.record.status, "done");

      // Original receipt remains byte-identical and bound to HEAD1, distinct from V2's HEAD2
      const reloadedV1 = showScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R14-V1" });
      assert.equal(reloadedV1.task.verificationEvidenceJson, originalEvidenceJson);
      const parsedV1 = parseVerificationEvidenceStrict(reloadedV1.task.verificationEvidenceJson!);
      const parsedV2 = parseVerificationEvidenceStrict(doneV2.record.verificationEvidenceJson!);
      assert.equal(parsedV1?.gitHeadSha, head1);
      assert.equal(parsedV2?.gitHeadSha, head2);
      assert.notEqual(parsedV1?.contentTreeDigest, parsedV2?.contentTreeDigest);
      assert.ok(init.dbPath);
    } finally {
      fx.cleanup();
    }
  });

  it("R16: legacy/incomplete or contradictory verification receipts fail closed and are never upgraded to passing guarantees", () => {
    const fx = createTempRepo("ac-restore-r16-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const checkCmd = writeCheckScript(fx.root, "r16-check.mjs", "v1");
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R16",
        title: "Legacy receipt fail-closed target",
        acceptanceCommand: checkCmd,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R16" });
      const validRun = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R16" });
      assert.equal(validRun.evidence.passed, true);

      // (a) Strict parser rejects missing required fields and contradictory pass payloads
      const validObj = JSON.parse(validRun.record.verificationEvidenceJson!) as Record<string, unknown>;
      const missingDigest = { ...validObj };
      delete missingDigest.contentTreeDigest;
      assert.equal(parseVerificationEvidenceStrict(JSON.stringify(missingDigest)), null);

      const missingCmdDigest = { ...validObj };
      delete missingCmdDigest.commandVersionDigest;
      assert.equal(parseVerificationEvidenceStrict(JSON.stringify(missingCmdDigest)), null);

      const contradictoryExit = { ...validObj, passed: true, exitCode: 1 };
      assert.equal(parseVerificationEvidenceStrict(JSON.stringify(contradictoryExit)), null);

      const contradictoryMutated = { ...validObj, passed: true, mutatedDuringVerify: true };
      assert.equal(parseVerificationEvidenceStrict(JSON.stringify(contradictoryMutated)), null);

      const legacySchemaZero = { ...validObj, schemaVersion: 0 };
      assert.equal(parseVerificationEvidenceStrict(JSON.stringify(legacySchemaZero)), null);

      // (b) Injecting an incomplete legacy receipt into SQLite causes completeScopedTask to fail closed
      const rawDb = new DatabaseSync(init.dbPath);
      try {
        rawDb.prepare("UPDATE tasks SET verification_evidence_json = ? WHERE task_id = 'T-R16'").run(
          JSON.stringify(missingDigest),
        );
      } finally {
        rawDb.close();
      }
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R16" }),
        /corrupted|invalid verification_evidence_json/i,
      );

      // (c) Fresh valid verification still succeeds cleanly
      const freshPass = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R16",
        idempotencyKey: "r16-fresh-pass",
      });
      assert.equal(freshPass.evidence.passed, true);
      const done = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R16" });
      assert.equal(done.record.status, "done");
    } finally {
      fx.cleanup();
    }
  });

  it("R33: post-backup revocation restore requires force approval, blocks active writers, preserves independent pre-restore revocation timeline, isolates stale handles, and rejects Git-drifted pass receipts", async () => {
    const fx = createTempRepo("ac-restore-r33-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir });
      git(fx.repoDir, ["add", ".agentcarry/project.toml"]);
      git(fx.repoDir, ["commit", "-q", "-m", "track manifest"]);

      const checkCmd = writeCheckScript(fx.root, "r33-check.mjs", "v1");
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R33",
        title: "Restore revocation boundary target",
        acceptanceCommand: checkCmd,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R33" });
      const passAtT1 = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R33" });
      assert.equal(passAtT1.evidence.passed, true);

      // Create an active L1 rule and a pending approval ticket BEFORE backup B1
      const l1 = addScopedMemory({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        tier: "L1_HOT",
        category: "decision",
        title: "R33 Revocable Rule",
        body: "Original rule before revocation.",
        originWhy: "R33 test (file:README.md:1)",
        triggerCond: "When editing src/app.txt or running backup/restore",
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      const l1EntryId = l1.record.entryId;

      let approvalCode = "";
      let approvalHash = "";
      let approvalRev = 1;
      {
        const db = openNodeSqliteAdapter(init.dbPath);
        try {
          runMigrations(db);
          const store = new AgentCarryStore(db);
          const ticket = store.createApprovalRequest({
            projectId: init.projectId,
            scopeId: init.scopeId,
            action: "task.set_policy.acceptance_command",
            summary: "R33 ticket to be rejected after backup",
            details: ["task_id=T-R33"],
            payload: { taskId: "T-R33", acceptanceCommand: checkCmd, expectedRevision: 3 },
            actor: { actorType: "agent", actorId: "agent:test", sourceOrigin: "test" },
          });
          approvalCode = ticket.record.shortCode;
          approvalHash = ticket.record.actionHash;
          approvalRev = ticket.record.revision;
        } finally {
          db.close();
        }
      }

      // Take backup B1 at T1
      const b1 = await createProjectBackup({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        outPath: join(fx.backupDir, "b1.sqlite"),
      });

      // T2 (POST-BACKUP): revoke L1 rule, reject approval ticket, and advance Git HEAD to v2
      retireScopedMemory({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        entryId: l1EntryId,
        expectedRevision: 1,
        reason: "Revoked at T2 after backup B1",
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      {
        const db = openNodeSqliteAdapter(init.dbPath);
        try {
          const store = new AgentCarryStore(db);
          store.resolveApprovalRequest({
            projectId: init.projectId,
            idOrShortCode: approvalCode,
            actionHash: approvalHash,
            expectedRevision: approvalRev,
            decision: "reject",
            resolvedVia: "cli_tty",
            actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
          });
        } finally {
          db.close();
        }
      }
      writeFileSync(join(fx.repoDir, "src", "app.txt"), "v2\n", "utf8");
      git(fx.repoDir, ["add", "src/app.txt"]);
      git(fx.repoDir, ["commit", "-q", "-m", "advance HEAD post-backup"]);

      // (a) Restore without --force and without forceApproved both fail closed
      await assert.rejects(
        () => restoreProjectBackup({ backupPath: b1.backupPath, cwd: fx.repoDir, homeDir: fx.homeDir }),
        /already exists|RESTORE_TARGET_EXISTS/i,
      );
      await assert.rejects(
        () =>
          restoreProjectBackup({
            backupPath: b1.backupPath,
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            force: true,
          }),
        /human approval|RESTORE_FORCE_NOT_APPROVED/i,
      );

      // (b) Restore while another connection holds an active BEGIN IMMEDIATE write lock MUST fail closed (RESTORE_DB_BUSY)
      const busyWriter = new DatabaseSync(init.dbPath);
      try {
        busyWriter.exec("BEGIN IMMEDIATE;");
        await assert.rejects(
          () =>
            restoreProjectBackup({
              backupPath: b1.backupPath,
              cwd: fx.repoDir,
              homeDir: fx.homeDir,
              force: true,
              forceApproved: true,
            }),
          /busy|locked|active writer|RESTORE_DB_BUSY/i,
        );
      } finally {
        try {
          busyWriter.exec("ROLLBACK;");
        } catch {
          // ignore
        }
        busyWriter.close();
      }

      // (c) Open a live pre-restore handle (actually reading state.db before restore on POSIX)
      // to verify inode isolation after atomic swap
      const staleHandle = process.platform !== "win32" ? new DatabaseSync(init.dbPath) : null;
      if (staleHandle) {
        const preRow = staleHandle
          .prepare("SELECT title FROM tasks WHERE task_id = 'T-R33'")
          .get() as { readonly title?: string } | undefined;
        assert.equal(preRow?.title, "Restore revocation boundary target");
      }
      let restoreResult: Awaited<ReturnType<typeof restoreProjectBackup>>;
      try {
        restoreResult = await restoreProjectBackup({
          backupPath: b1.backupPath,
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          force: true,
          forceApproved: true,
        });
        assert.equal(restoreResult.restored, true);
        assert.equal(restoreResult.preBackupKind, "consistent_snapshot");
        assert.ok(restoreResult.preBackupPath, "Mandatory pre-restore safety backup must preserve T2 revocations");
        assert.ok(restoreResult.warnings.length >= 2);

        // Stale pre-restore handle writing to unlinked old inode MUST NOT leak into newly restored state.db
        if (staleHandle) {
          staleHandle.exec(
            "UPDATE tasks SET title = 'STALE_HANDLE_CORRUPTION' WHERE task_id = 'T-R33'",
          );
        }
      } finally {
        staleHandle?.close();
      }

      const postRestoreTask = showScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R33" });
      assert.equal(postRestoreTask.task.title, "Restore revocation boundary target");

      // (d) Independent revocation timeline in preBackupPath preserves T2 memory.retired & approval.rejected
      const preDb = new DatabaseSync(restoreResult.preBackupPath!, { readOnly: true });
      try {
        const revokedTypes = (
          preDb
            .prepare(
              "SELECT event_type FROM audit_events WHERE event_type IN ('memory.retired', 'approval.rejected') ORDER BY seq ASC",
            )
            .all() as Array<{ readonly event_type: string }>
        ).map((r) => r.event_type);
        assert.deepEqual(revokedTypes, ["memory.retired", "approval.rejected"]);
      } finally {
        preDb.close();
      }

      // (e) Restored T1 pass receipt STILL cannot close against advanced Git HEAD2 (live Git binding holds)
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R33" }),
        /stale|mismatch|digest/i,
      );
    } finally {
      fx.cleanup();
    }
  });

  it("R42: newer schema fails closed, interrupted migration rolls back atomically, and legacy file-only directory receipt cannot close under v2 directory closure", () => {
    const fx = createTempRepo("ac-restore-r42-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir });
      writeFileSync(join(fx.repoDir, ".gitignore"), "out/\n", "utf8");
      const manifestPath = join(fx.repoDir, ".agentcarry", "project.toml");
      writeFileSync(
        manifestPath,
        `${readFileSync(manifestPath, "utf8")}\nverify_input_paths = ["out"]\n`,
        "utf8",
      );
      git(fx.repoDir, ["add", ".gitignore", ".agentcarry/project.toml"]);
      git(fx.repoDir, ["commit", "-q", "-m", "declare ignored directory out"]);
      mkdirSync(join(fx.repoDir, "out"), { recursive: true });
      writeFileSync(join(fx.repoDir, "out", "report.txt"), "ok\n", "utf8");

      // (a) Interrupted migration rolls back cleanly with zero partial DDL left behind
      const db1 = openNodeSqliteAdapter(init.dbPath);
      try {
        assert.throws(
          () =>
            runMigrations(db1, [
              {
                version: SCHEMA_VERSION + 1,
                name: "injected_interrupted_migration",
                up(tx) {
                  tx.exec("CREATE TABLE partial_should_rollback (id INTEGER PRIMARY KEY);");
                  throw new Error("INJECTED_MIGRATION_CRASH");
                },
              },
            ]),
          /INJECTED_MIGRATION_CRASH/,
        );
        const partialTable = db1.get<{ readonly name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'partial_should_rollback'",
        );
        assert.equal(partialTable, undefined, "Interrupted migration must roll back DDL cleanly");
        const verRow = db1.get<{ readonly v: number }>(
          "SELECT MAX(version) AS v FROM schema_migrations",
        );
        assert.equal(Number(verRow?.v), SCHEMA_VERSION);
      } finally {
        db1.close();
      }

      // (b) Future schema (v99 > SCHEMA_VERSION) MUST fail closed with DB_SCHEMA_NEWER_THAN_CLIENT
      const futureDbPath = join(fx.root, "future-schema.db");
      const futureDb = openNodeSqliteAdapter(futureDbPath);
      try {
        runMigrations(futureDb);
        futureDb.run(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
          [99, "future_v99_client", new Date().toISOString()],
        );
        assert.throws(() => runMigrations(futureDb), /DB_SCHEMA_NEWER_THAN_CLIENT/);
      } finally {
        futureDb.close();
      }

      // (c) Legacy directory digest (v1 / mismatched tree digest) cannot close on current v10 client
      const checkCmd = writeCheckScript(fx.root, "r42-check.mjs", "v1");
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R42",
        title: "Cross-version directory digest compatibility",
        acceptanceCommand: checkCmd,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R42" });
      const currentPass = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R42" });
      assert.equal(currentPass.evidence.passed, true);

      // Simulate an older client having persisted a legacy v1 file-only contentTreeDigest
      const tamperedLegacy = {
        ...JSON.parse(currentPass.record.verificationEvidenceJson!),
        contentTreeDigest: "0".repeat(64),
      };
      const rawDb = new DatabaseSync(init.dbPath);
      try {
        rawDb.prepare("UPDATE tasks SET verification_evidence_json = ? WHERE task_id = 'T-R42'").run(
          JSON.stringify(tamperedLegacy),
        );
      } finally {
        rawDb.close();
      }
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R42" }),
        /stale|mismatch|digest/i,
      );

      // Re-verifying on current trusted client closes cleanly
      verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R42",
        idempotencyKey: "r42-trusted-reverify",
      });
      const done = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R42" });
      assert.equal(done.record.status, "done");
    } finally {
      fx.cleanup();
    }
  });

  it("R43: wall-clock rollback before creation or after audit expiry fails closed, rejected/consumed tickets never resurrect, and hibernate/wake preserves revocation state", () => {
    const fx = createTempRepo("ac-restore-r43-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const checkCmd = writeCheckScript(fx.root, "r43-check.mjs", "v1");
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R43",
        title: "Clock rollback & hibernate/wake target",
        acceptanceCommand: checkCmd,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });

      const t0 = new Date("2027-01-02T10:00:00.000Z");
      const tBeforeCreated = new Date("2027-01-02T09:59:00.000Z");
      const tWithinTtl = new Date("2027-01-02T10:02:00.000Z");
      const tAfterExpiry = new Date("2027-01-02T10:06:00.000Z");

      const db = openNodeSqliteAdapter(init.dbPath);
      let rejectedCode = "";
      let rejectedHash = "";
      let consumedCode = "";
      let consumedHash = "";
      try {
        runMigrations(db);
        const store = new AgentCarryStore(db);

        // (a) Clock rolled back BEFORE ticket creation -> approve MUST fail closed
        const ticketA = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.add.acceptance_command",
          summary: "Clock rollback test A",
          details: ["task_id=T-R43-A"],
          payload: { taskId: "T-R43-A", title: "Clock rollback task A", acceptanceCommand: checkCmd },
          actor: { actorType: "agent", actorId: "agent:test", sourceOrigin: "test" },
          now: t0,
        });
        assert.throws(
          () =>
            store.resolveApprovalRequest({
              projectId: init.projectId,
              idOrShortCode: ticketA.record.shortCode,
              actionHash: ticketA.record.actionHash,
              expectedRevision: ticketA.record.revision,
              decision: "approve",
              resolvedVia: "cli_tty",
              actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
              now: tBeforeCreated,
            }),
          /APPROVAL_EXPIRED|predates ticket creation/i,
        );

        // (b) Project audit log advances past ticketA.expiresAt (t0 + 6m), then clock rolls back to t0 + 2m -> approve MUST fail closed
        const laterTicket = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.add.acceptance_command",
          summary: "Later audit event at tAfterExpiry",
          details: ["task_id=T-R43-LATER"],
          payload: { taskId: "T-R43-LATER", title: "Later task", acceptanceCommand: checkCmd },
          actor: { actorType: "agent", actorId: "agent:test", sourceOrigin: "test" },
          now: tAfterExpiry,
        });
        assert.ok(laterTicket.record.requestId);

        assert.throws(
          () =>
            store.resolveApprovalRequest({
              projectId: init.projectId,
              idOrShortCode: ticketA.record.shortCode,
              actionHash: ticketA.record.actionHash,
              expectedRevision: ticketA.record.revision,
              decision: "approve",
              resolvedVia: "cli_tty",
              actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
              now: tWithinTtl,
            }),
          /APPROVAL_EXPIRED|clock rollback/i,
        );

        // (c) Rejecting laterTicket and consuming a fresh ticket -> rolling clock backward CANNOT resurrect either
        store.resolveApprovalRequest({
          projectId: init.projectId,
          idOrShortCode: laterTicket.record.shortCode,
          actionHash: laterTicket.record.actionHash,
          expectedRevision: laterTicket.record.revision,
          decision: "reject",
          resolvedVia: "cli_tty",
          actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
          now: new Date(tAfterExpiry.getTime() + 10_000),
        });
        rejectedCode = laterTicket.record.shortCode;
        rejectedHash = laterTicket.record.actionHash;

        const tConsume = new Date("2027-01-02T10:10:00.000Z");
        const ticketB = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "memory.add.l1_active",
          summary: "Consumed L1 rule ticket B",
          details: ["tier=L1_HOT"],
          payload: {
            tier: "L1_HOT",
            category: "decision",
            title: "R43 Consumed Rule",
            body: "Verified consumed approval cannot resurrect on clock rollback.",
            originWhy: "R43 test (file:README.md:1)",
            triggerCond: "When verifying R43 clock rollback",
          },
          actor: { actorType: "agent", actorId: "agent:test", sourceOrigin: "test" },
          now: tConsume,
        });
        const approvedB = store.resolveApprovalRequest({
          projectId: init.projectId,
          idOrShortCode: ticketB.record.shortCode,
          actionHash: ticketB.record.actionHash,
          expectedRevision: ticketB.record.revision,
          decision: "approve",
          resolvedVia: "cli_tty",
          actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
          now: new Date(tConsume.getTime() + 15_000),
        });
        assert.equal(approvedB.record.state, "consumed");
        consumedCode = ticketB.record.shortCode;
        consumedHash = ticketB.record.actionHash;

        // Clock rolled back after reject/consume still rejects both
        assert.throws(
          () =>
            store.resolveApprovalRequest({
              projectId: init.projectId,
              idOrShortCode: rejectedCode,
              actionHash: rejectedHash,
              expectedRevision: 1,
              decision: "approve",
              resolvedVia: "cli_tty",
              actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
              now: new Date(tAfterExpiry.getTime() + 1_000),
            }),
          /stale|revision|not pending/i,
        );
        assert.throws(
          () =>
            store.resolveApprovalRequest({
              projectId: init.projectId,
              idOrShortCode: consumedCode,
              actionHash: consumedHash,
              expectedRevision: 1,
              decision: "approve",
              resolvedVia: "cli_tty",
              actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
              now: new Date(tConsume.getTime() + 1_000),
            }),
          /stale|revision|not pending/i,
        );
      } finally {
        db.close();
      }

      // (d) Hibernate -> Wake restart boundary: revoked/consumed state persists and normal workflow continues cleanly
      const hib = hibernateScopedProject({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        reason: "R43 restart boundary",
        summaryText: "Hibernate before wake test",
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      assert.ok(hib.capsule.capsuleId);
      const woke = wakeScopedProject({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      assert.equal(woke.capsule?.capsuleId, hib.capsule.capsuleId);

      // Reopen DB after wake: consumed/rejected approvals remain non-resurrectable
      const dbAfterWake = openNodeSqliteAdapter(init.dbPath);
      try {
        const storeAfterWake = new AgentCarryStore(dbAfterWake);
        assert.equal(
          storeAfterWake.getApprovalRequest(init.projectId, rejectedCode)?.state,
          "rejected",
        );
        assert.equal(
          storeAfterWake.getApprovalRequest(init.projectId, consumedCode)?.state,
          "consumed",
        );
      } finally {
        dbAfterWake.close();
      }

      // Normal task can still be claimed, verified, and completed cleanly after wake
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R43" });
      verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R43" });
      const doneAfterWake = completeScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R43",
      });
      assert.equal(doneAfterWake.record.status, "done");
    } finally {
      fx.cleanup();
    }
  });
});
