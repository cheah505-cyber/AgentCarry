import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  accessSync,
  chmodSync,
  constants as fsConstants,
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, it } from "node:test";

import {
  AgentCarryStore,
  BackupError,
  CORE_MIGRATIONS,
  SCHEMA_VERSION,
  addScopedTask,
  createProjectBackup,
  initProject,
  listScopedMemories,
  listScopedTasks,
  openNodeSqliteAdapter,
  primeScope,
  resolveProjectDbPath,
  restoreProjectBackup,
  runMigrations,
  saveScopedHandoff,
  showScopedHandoff,
  verifyProjectBackup,
  type ActorContext,
} from "../dist/core/index.js";
import { applySetup, inspectSetup } from "../dist/adapters/index.js";
import type { CliIo } from "../dist/cli/index.js";
import { runBackupCliAsync, runCli, runRestoreCliAsync } from "../dist/cli/index.js";

const tempDirs: string[] = [];
const HUMAN_ACTOR: ActorContext = {
  actorType: "human",
  actorId: "human:m3",
  sourceOrigin: "test:v160-m3",
};

function makeSandbox(prefix: string): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), prefix)));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

function initTempGitRepo(root: string): void {
  mkdirSync(root, { recursive: true });
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: root });
  execFileSync("git", ["config", "user.name", "AC M3 Test"], { cwd: root });
  execFileSync("git", ["config", "user.email", "ac-m3@example.com"], { cwd: root });
  writeFileSync(join(root, "README.md"), "# Temp Repo\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: root });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: root });
}

function sha256Buffer(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function sha256File(path: string): string {
  return sha256Buffer(readFileSync(path));
}

async function captureRestoreCli(
  args: readonly string[],
  ioOverrides: Partial<CliIo> = {},
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runRestoreCliAsync(args, {
    stdout: (chunk) => (stdout += chunk),
    stderr: (chunk) => (stderr += chunk),
    ...ioOverrides,
  });
  return { code, stdout, stderr };
}

async function captureBackupCli(
  args: readonly string[],
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  let stdout = "";
  let stderr = "";
  const code = await runBackupCliAsync(args, {
    stdout: (chunk) => (stdout += chunk),
    stderr: (chunk) => (stderr += chunk),
  });
  return { code, stdout, stderr };
}

function insertL1Memory(
  dbPath: string,
  input: {
    readonly entryId: string;
    readonly projectId: string;
    readonly scopeId: string;
    readonly title: string;
    readonly body: string;
  },
): void {
  const db = openNodeSqliteAdapter(dbPath);
  try {
    runMigrations(db);
    new AgentCarryStore(db).createMemoryEntry({
      entryId: input.entryId,
      projectId: input.projectId,
      scopeId: input.scopeId,
      tier: "L1_HOT",
      category: "decision",
      title: input.title,
      body: input.body,
      originWhy: "Guards restore continuity (file:README.md:1)",
      triggerCond: "restore continuity checks",
      actor: HUMAN_ACTOR,
    });
  } finally {
    db.close();
  }
}

function createRestoreFixture(prefix: string) {
  const root = makeSandbox(prefix);
  const repo = join(root, "repo");
  const home = join(root, "ac-home");
  const outDir = join(root, "backup-out");
  initTempGitRepo(repo);
  mkdirSync(outDir, { recursive: true });
  const init = initProject({ cwd: repo, homeDir: home, slug: "m3-restore" });
  execFileSync("git", ["add", ".agentcarry/project.toml"], { cwd: repo });
  execFileSync("git", ["commit", "-q", "-m", "track manifest"], { cwd: repo });
  return { root, repo, home, outDir, init };
}

describe("v1.6.0 M3: minimal safe ac restore", () => {
  it("rejects tampered backups/manifests and cross-project or uninitialized targets without touching active state", async () => {
    const fixture = createRestoreFixture("ac-restore-negative-");
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-ACTIVE",
      title: "Active state must not change",
      priority: "P0",
    });
    const backup = await createProjectBackup({
      cwd: fixture.repo,
      homeDir: fixture.home,
      outPath: join(fixture.outDir, "good.db"),
    });
    const activeBytes = readFileSync(fixture.init.dbPath);

    // Tamper 1 byte of the backup DB -> SHA-256 mismatch.
    const tamperedDb = join(fixture.outDir, "tampered.db");
    copyFileSync(backup.backupPath, tamperedDb);
    copyFileSync(backup.manifestPath, `${tamperedDb}.manifest.json`);
    const rawDb = readFileSync(tamperedDb);
    rawDb[rawDb.length - 1] = (rawDb[rawDb.length - 1]! ^ 0xff) & 0xff;
    writeFileSync(tamperedDb, rawDb);
    const tamperedRes = await captureRestoreCli(
      [tamperedDb, "--force", "--cwd", fixture.repo, "--home", fixture.home],
      { confirmHumanApproval: () => true },
    );
    assert.equal(tamperedRes.code, 1);
    assert.match(tamperedRes.stderr, /BACKUP_SHA256_MISMATCH/);
    assert.deepEqual(readFileSync(fixture.init.dbPath), activeBytes);

    // Malformed manifest -> BACKUP_MANIFEST_INVALID.
    const badManifestDb = join(fixture.outDir, "bad-manifest.db");
    copyFileSync(backup.backupPath, badManifestDb);
    writeFileSync(`${badManifestDb}.manifest.json`, "{}\n", "utf8");
    const badManifestRes = await captureRestoreCli(
      [badManifestDb, "--force", "--cwd", fixture.repo, "--home", fixture.home],
      { confirmHumanApproval: () => true },
    );
    assert.equal(badManifestRes.code, 1);
    assert.match(badManifestRes.stderr, /BACKUP_MANIFEST_INVALID/);
    assert.deepEqual(readFileSync(fixture.init.dbPath), activeBytes);

    // Cross-project backup -> BACKUP_PROJECT_MISMATCH.
    const repoB = join(fixture.root, "repo-b");
    const homeB = join(fixture.root, "ac-home-b");
    initTempGitRepo(repoB);
    const initB = initProject({ cwd: repoB, homeDir: homeB, slug: "repo-b" });
    const beforeB = readFileSync(initB.dbPath);
    const crossRes = await captureRestoreCli(
      [backup.backupPath, "--force", "--cwd", repoB, "--home", homeB],
      { confirmHumanApproval: () => true },
    );
    assert.equal(crossRes.code, 1);
    assert.match(crossRes.stderr, /BACKUP_PROJECT_MISMATCH/);
    assert.deepEqual(readFileSync(initB.dbPath), beforeB);

    // Uninitialized repo (no project.toml) -> RESTORE_REPO_NOT_INITIALIZED.
    const repoUninit = join(fixture.root, "repo-uninit");
    initTempGitRepo(repoUninit);
    const uninitRes = await captureRestoreCli([
      backup.backupPath,
      "--cwd",
      repoUninit,
      "--home",
      join(fixture.root, "ac-home-uninit"),
    ]);
    assert.equal(uninitRes.code, 1);
    assert.match(uninitRes.stderr, /RESTORE_REPO_NOT_INITIALIZED/);
  });

  it("refuses silent overwrite without --force and creates zero extra backups", async () => {
    const fixture = createRestoreFixture("ac-restore-no-force-");
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-KEEP",
      title: "Keep me intact",
      priority: "P1",
    });
    const backup = await createProjectBackup({
      cwd: fixture.repo,
      homeDir: fixture.home,
      outPath: join(fixture.outDir, "snapshot.db"),
    });
    const beforeBytes = readFileSync(fixture.init.dbPath);
    const backupDir = join(fixture.home, "backups", fixture.init.projectId);

    const res = await captureRestoreCli([
      backup.backupPath,
      "--cwd",
      fixture.repo,
      "--home",
      fixture.home,
    ]);
    assert.equal(res.code, 1);
    assert.match(res.stderr, /RESTORE_TARGET_EXISTS/);
    assert.match(res.stderr, /--force/);
    assert.deepEqual(readFileSync(fixture.init.dbPath), beforeBytes);
    assert.equal(existsSync(backupDir), false);

    // L3 gate: non-TTY `--force` and `--force --json` and SDK `force: true` without `forceApproved` MUST fail closed.
    const nonTtyForce = await captureRestoreCli(
      [backup.backupPath, "--force", "--cwd", fixture.repo, "--home", fixture.home],
      { isInteractiveTty: false },
    );
    assert.equal(nonTtyForce.code, 1);
    assert.match(nonTtyForce.stderr, /HUMAN_APPROVAL_REQUIRES_TTY/);
    assert.deepEqual(readFileSync(fixture.init.dbPath), beforeBytes);

    const jsonForce = await captureRestoreCli(
      [backup.backupPath, "--force", "--json", "--cwd", fixture.repo, "--home", fixture.home],
      { confirmHumanApproval: () => true },
    );
    assert.equal(jsonForce.code, 2);
    assert.match(jsonForce.stderr, /Cannot combine --json with --force/);
    assert.deepEqual(readFileSync(fixture.init.dbPath), beforeBytes);

    let capturedConfirmDetails: readonly string[] = [];
    const rejectedForce = await captureRestoreCli(
      [backup.backupPath, "--force", "--cwd", fixture.repo, "--home", fixture.home],
      {
        confirmHumanApproval: (req) => {
          capturedConfirmDetails = req.details;
          return false;
        },
      },
    );
    assert.equal(rejectedForce.code, 1);
    assert.deepEqual(readFileSync(fixture.init.dbPath), beforeBytes);
    // M2-06/M-06: TTY confirmation MUST disclose exact target project, state home, and state.db path.
    assert.ok(
      capturedConfirmDetails.some((line) => line.includes(fixture.init.projectId)),
      `Expected target projectId in confirmation details: ${JSON.stringify(capturedConfirmDetails)}`,
    );
    assert.ok(
      capturedConfirmDetails.some((line) => line.includes("Target state home:")),
      `Expected Target state home in confirmation details: ${JSON.stringify(capturedConfirmDetails)}`,
    );
    assert.ok(
      capturedConfirmDetails.some((line) => line.includes(fixture.init.dbPath)),
      `Expected target state.db path in confirmation details: ${JSON.stringify(capturedConfirmDetails)}`,
    );

    // M2-01/M-01: Dynamic getter flipping options.force from false -> true MUST NOT bypass forceApproved gate.
    let forceReads = 0;
    const dynamicForceOpts = {
      backupPath: backup.backupPath,
      cwd: fixture.repo,
      homeDir: fixture.home,
      get force(): boolean {
        forceReads += 1;
        return forceReads > 1;
      },
    };
    await assert.rejects(
      () => restoreProjectBackup(dynamicForceOpts),
      (err: unknown) => err instanceof BackupError && err.code === "RESTORE_TARGET_EXISTS",
    );
    assert.equal(forceReads, 1, "options.force must be snapshotted exactly once at entry");
    assert.deepEqual(readFileSync(fixture.init.dbPath), beforeBytes);
    assert.equal(existsSync(backupDir), false);

    await assert.rejects(
      () =>
        restoreProjectBackup({
          backupPath: backup.backupPath,
          force: true,
          cwd: fixture.repo,
          homeDir: fixture.home,
        }),
      (err: unknown) => err instanceof BackupError && err.code === "RESTORE_FORCE_NOT_APPROVED",
    );
    assert.deepEqual(readFileSync(fixture.init.dbPath), beforeBytes);
    assert.equal(existsSync(backupDir), false);

    // B3-03: Swapping confirmed HOME to a symlink pointing to another valid state HOME during
    // interactive confirmation MUST fail closed with RESTORE_TARGET_DRIFT and preserve homeB's DB!
    if (process.platform !== "win32") {
      const driftTmp = mkdtempSync(join(tmpdir(), "ac-restore-b303-"));
      try {
        const indBackupDir = join(driftTmp, "independent-backup");
        mkdirSync(indBackupDir, { recursive: true });
        const indBackup = await createProjectBackup({
          cwd: fixture.repo,
          homeDir: fixture.home,
          outPath: join(indBackupDir, "snap.db"),
        });
        const homeB = join(driftTmp, "home-b");
        initProject({ cwd: fixture.repo, homeDir: homeB });
        saveScopedHandoff({
          cwd: fixture.repo,
          homeDir: homeB,
          doneSummary: "homeB-newer-handoff-must-survive",
          nextFirstAction: "keep",
        });
        const homeAMoved = join(driftTmp, "home-a-moved");
        const driftRes = await captureRestoreCli(
          [indBackup.backupPath, "--force", "--cwd", fixture.repo, "--home", fixture.home],
          {
            confirmHumanApproval: () => {
              renameSync(fixture.home, homeAMoved);
              symlinkSync(homeB, fixture.home);
              return true;
            },
          },
        );
        // Restore original homeA before assertions so fixture cleanup works cleanly
        rmSync(fixture.home, { force: true });
        renameSync(homeAMoved, fixture.home);

        assert.equal(driftRes.code, 1);
        assert.match(driftRes.stderr, /RESTORE_TARGET_DRIFT/);
        assert.equal(
          showScopedHandoff({ cwd: fixture.repo, homeDir: homeB }).handoff?.doneSummary,
          "homeB-newer-handoff-must-survive",
        );

        // B4-02 + L4-02: Swapping target state.db to a different inode at same path (or appearing when
        // expectedTarget.targetDbIdentity === null) MUST fail closed with RESTORE_TARGET_DRIFT!
        const dbStatBefore = lstatSync(fixture.init.dbPath);
        await assert.rejects(
          () =>
            restoreProjectBackup({
              backupPath: indBackup.backupPath,
              force: true,
              forceApproved: true,
              cwd: fixture.repo,
              homeDir: fixture.home,
              expectedTarget: {
                projectId: fixture.init.projectId,
                canonicalHomeDir: realpathSync(fixture.home),
                canonicalTargetDbPath: realpathSync(fixture.init.dbPath),
                targetDbIdentity: { dev: dbStatBefore.dev, ino: dbStatBefore.ino + 999999 },
              },
            }),
          (err: unknown) => err instanceof BackupError && err.code === "RESTORE_TARGET_DRIFT",
        );
        await assert.rejects(
          () =>
            restoreProjectBackup({
              backupPath: indBackup.backupPath,
              force: true,
              forceApproved: true,
              cwd: fixture.repo,
              homeDir: fixture.home,
              expectedTarget: {
                projectId: fixture.init.projectId,
                canonicalHomeDir: realpathSync(fixture.home),
                canonicalTargetDbPath: realpathSync(fixture.init.dbPath),
                targetDbIdentity: null,
              },
            }),
          (err: unknown) => err instanceof BackupError && err.code === "RESTORE_TARGET_DRIFT",
        );
      } finally {
        rmSync(driftTmp, { recursive: true, force: true });
      }
    }
  });

  it("Scenario A: --force creates a verified consistent pre-restore backup and rolls back task/memory/handoff state with sidecar cleanup", async () => {
    const fixture = createRestoreFixture("ac-restore-scenario-a-");
    const taskBefore = addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-BEFORE",
      title: "Before backup",
      priority: "P0",
    });
    const scope = taskBefore.scope;
    insertL1Memory(scope.dbPath, {
      entryId: "mem_before",
      projectId: scope.projectId,
      scopeId: scope.scopeId,
      title: "Before backup rule",
      body: "Keep this rule through restore.",
    });
    saveScopedHandoff({
      cwd: fixture.repo,
      homeDir: fixture.home,
      doneSummary: "handoff before backup",
      nextFirstAction: "continue before backup",
    });
    const backup = await createProjectBackup({
      cwd: fixture.repo,
      homeDir: fixture.home,
      outPath: join(fixture.outDir, "scenario-a.db"),
    });
    const primeBefore = primeScope({ cwd: fixture.repo, homeDir: fixture.home });

    const walKeeper = new DatabaseSync(fixture.init.dbPath);
    let restoreRes;
    let walKeeperClosed = false;
    try {
      walKeeper.exec("PRAGMA journal_mode = WAL;");
      addScopedTask({
        cwd: fixture.repo,
        homeDir: fixture.home,
        taskId: "T-AFTER",
        title: "After backup should disappear",
        priority: "P1",
      });
      insertL1Memory(scope.dbPath, {
        entryId: "mem_after",
        projectId: scope.projectId,
        scopeId: scope.scopeId,
        title: "After backup rule",
        body: "This rule should disappear after restore.",
      });
      saveScopedHandoff({
        cwd: fixture.repo,
        homeDir: fixture.home,
        doneSummary: "handoff after backup",
        nextFirstAction: "continue after backup",
      });
      if (process.platform === "win32") {
        // Windows NTFS prevents renaming an open SQLite handle; close the test reader before
        // forcing replacement, then place an inert stale -wal sidecar to still exercise cleanup.
        walKeeper.close();
        walKeeperClosed = true;
        if (!existsSync(`${fixture.init.dbPath}-wal`)) {
          writeFileSync(`${fixture.init.dbPath}-wal`, Buffer.alloc(0));
        }
      }
      restoreRes = await restoreProjectBackup({
        backupPath: backup.backupPath,
        force: true,
        forceApproved: true,
        cwd: fixture.repo,
        homeDir: fixture.home,
      });
    } finally {
      if (!walKeeperClosed) {
        walKeeper.close();
      }
    }

    assert.equal(restoreRes.restored, true);
    assert.equal(restoreRes.overwroteExisting, true);
    assert.equal(restoreRes.preBackupKind, "consistent_snapshot");
    assert.ok(restoreRes.preBackupPath && existsSync(restoreRes.preBackupPath));
    assert.ok(restoreRes.preBackupManifestPath && existsSync(restoreRes.preBackupManifestPath));
    assert.equal(restoreRes.scopeCurrentlyBound, true);
    assert.equal(restoreRes.dbSha256, backup.manifest.dbSha256);
    assert.equal(sha256File(fixture.init.dbPath), backup.manifest.dbSha256);
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      assert.equal(existsSync(`${fixture.init.dbPath}${suffix}`), false);
    }

    const preVerify = await captureBackupCli([
      "verify",
      restoreRes.preBackupPath!,
      "--manifest",
      restoreRes.preBackupManifestPath!,
      "--cwd",
      fixture.repo,
      "--home",
      fixture.home,
    ]);
    assert.equal(preVerify.code, 0, preVerify.stderr);
    assert.match(preVerify.stdout, /Backup Verification: OK/);
    assert.equal(
      verifyProjectBackup({
        backupPath: restoreRes.preBackupPath!,
        manifestPath: restoreRes.preBackupManifestPath!,
        cwd: fixture.repo,
        homeDir: fixture.home,
      }).valid,
      true,
    );

    const restoredTasks = listScopedTasks({ cwd: fixture.repo, homeDir: fixture.home });
    assert.deepEqual(
      restoredTasks.tasks.map((t) => t.taskId),
      ["T-BEFORE"],
    );
    const restoredMemories = listScopedMemories({ cwd: fixture.repo, homeDir: fixture.home });
    assert.deepEqual(
      restoredMemories.entries.map((m) => m.entryId).sort(),
      ["mem_before"],
    );
    const restoredHandoff = showScopedHandoff({ cwd: fixture.repo, homeDir: fixture.home });
    assert.equal(restoredHandoff.handoff?.doneSummary, "handoff before backup");
    const primeAfter = primeScope({ cwd: fixture.repo, homeDir: fixture.home });
    assert.equal(primeAfter.staticPrefixSha256, primeBefore.staticPrefixSha256);

    // R4-U1: Cleanly-closed WAL-mode DB (NO active connection and NO -wal/-shm sidecar beforehand)
    // must also succeed under `--force` without false RESTORE_DB_BUSY when SQLite creates a 0-byte -wal.
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-CLEAN-CLOSE",
      title: "Committed then cleanly closed WAL DB",
      priority: "P1",
    });
    assert.equal(existsSync(`${fixture.init.dbPath}-wal`), false);
    const cleanWalForce = await restoreProjectBackup({
      backupPath: backup.backupPath,
      force: true,
      forceApproved: true,
      cwd: fixture.repo,
      homeDir: fixture.home,
    });
    assert.equal(cleanWalForce.restored, true);
    assert.equal(cleanWalForce.preBackupKind, "consistent_snapshot");
    assert.deepEqual(
      listScopedTasks({ cwd: fixture.repo, homeDir: fixture.home }).tasks.map((t) => t.taskId),
      ["T-BEFORE"],
    );
  });

  it("degrades to raw_quarantine when existing state.db is corrupted and restores a clean integrity-checked DB", async () => {
    const fixture = createRestoreFixture("ac-restore-quarantine-");
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-QUAR",
      title: "Recovered task",
      priority: "P0",
    });
    const backup = await createProjectBackup({
      cwd: fixture.repo,
      homeDir: fixture.home,
      outPath: join(fixture.outDir, "quarantine-source.db"),
    });

    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const sidecar = `${fixture.init.dbPath}${suffix}`;
      if (existsSync(sidecar)) {
        rmSync(sidecar, { force: true });
      }
    }
    const corruptBytes = Buffer.from("not a sqlite database garbage\n");
    writeFileSync(fixture.init.dbPath, corruptBytes, { mode: 0o600 });
    writeFileSync(`${fixture.init.dbPath}-wal`, Buffer.from("fake orphan wal bytes"), { mode: 0o600 });

    const res = await restoreProjectBackup({
      backupPath: backup.backupPath,
      force: true,
      forceApproved: true,
      cwd: fixture.repo,
      homeDir: fixture.home,
    });
    assert.equal(res.preBackupKind, "raw_quarantine");
    assert.ok(res.preBackupPath && existsSync(res.preBackupPath));
    assert.ok(res.preBackupManifestPath && existsSync(res.preBackupManifestPath));
    const qManifest = JSON.parse(readFileSync(res.preBackupManifestPath!, "utf8")) as {
      kind: string;
      reason: string;
      files: Array<{ name: string; bytes: number; sha256: string }>;
    };
    assert.equal(qManifest.kind, "raw_quarantine");
    assert.ok(qManifest.reason.length > 0);
    const qState = qManifest.files.find((f) => f.name === "state.db");
    const qWal = qManifest.files.find((f) => f.name === "state.db-wal");
    assert.ok(qState && qState.bytes === corruptBytes.length);
    assert.ok(qWal && qWal.bytes === "fake orphan wal bytes".length);
    assert.equal(sha256File(join(res.preBackupPath!, "state.db-wal")), qWal.sha256);

    assert.equal(existsSync(`${fixture.init.dbPath}-wal`), false);
    const db = new DatabaseSync(fixture.init.dbPath, { readOnly: true });
    try {
      const ic = db.prepare("PRAGMA integrity_check;").get() as { integrity_check?: string };
      assert.equal(ic.integrity_check, "ok");
    } finally {
      db.close();
    }
    const tasks = listScopedTasks({ cwd: fixture.repo, homeDir: fixture.home });
    assert.deepEqual(
      tasks.tasks.map((t) => t.taskId),
      ["T-QUAR"],
    );

    // 0-byte truncated state.db (classic disk-full / power-loss corruption) must also degrade
    // cleanly to raw_quarantine instead of failing on "no such table: scopes".
    writeFileSync(fixture.init.dbPath, Buffer.alloc(0), { mode: 0o600 });
    const zeroByteRes = await restoreProjectBackup({
      backupPath: backup.backupPath,
      force: true,
      forceApproved: true,
      cwd: fixture.repo,
      homeDir: fixture.home,
    });
    assert.equal(zeroByteRes.preBackupKind, "raw_quarantine");
    assert.equal(sha256File(fixture.init.dbPath), backup.manifest.dbSha256);

    // Isolated orphan -wal sidecar (no state.db) requires --force, quarantines the orphan -wal,
    // and restores cleanly.
    const orphanHome = join(fixture.root, "home-orphan-wal");
    const orphanDbPath = resolveProjectDbPath(fixture.init.projectId, orphanHome);
    mkdirSync(join(orphanHome, "projects", fixture.init.projectId), { recursive: true });
    writeFileSync(`${orphanDbPath}-wal`, Buffer.from("orphan wal only"), { mode: 0o600 });
    const orphanNoForce = await captureRestoreCli([
      backup.backupPath,
      "--cwd",
      fixture.repo,
      "--home",
      orphanHome,
    ]);
    assert.equal(orphanNoForce.code, 1);
    assert.match(orphanNoForce.stderr, /RESTORE_TARGET_EXISTS/);
    const orphanForce = await restoreProjectBackup({
      backupPath: backup.backupPath,
      force: true,
      forceApproved: true,
      cwd: fixture.repo,
      homeDir: orphanHome,
    });
    assert.equal(orphanForce.preBackupKind, "raw_quarantine");
    assert.equal(existsSync(`${orphanDbPath}-wal`), false);
    assert.equal(sha256File(orphanDbPath), backup.manifest.dbSha256);
  });

  it("Scenario B: cold restore into a fresh clone succeeds without --force, reports unbound scope, and ac init binds a new scope without cross-scope leakage", async () => {
    const fixture = createRestoreFixture("ac-restore-scenario-b-");
    const beforeTask = addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-OLD-SCOPE",
      title: "Old scope task",
      priority: "P1",
    });
    const oldScope = beforeTask.scope;
    insertL1Memory(oldScope.dbPath, {
      entryId: "mem_shared_l1",
      projectId: oldScope.projectId,
      scopeId: oldScope.scopeId,
      title: "Shared L1 continuity rule",
      body: "Shared L1 rule survives cold clone restore.",
    });
    const backup = await createProjectBackup({
      cwd: fixture.repo,
      homeDir: fixture.home,
      outPath: join(fixture.outDir, "scenario-b.db"),
    });

    const cloneRepo = join(fixture.root, "repo-clone");
    const freshHome = join(fixture.root, "fresh-machine-home");
    execFileSync("git", ["clone", "-q", fixture.repo, cloneRepo]);
    assert.equal(existsSync(join(cloneRepo, ".agentcarry", "project.toml")), true);
    const targetCloneDb = resolveProjectDbPath(fixture.init.projectId, freshHome);
    assert.equal(existsSync(targetCloneDb), false);

    const cliRes = await captureRestoreCli([
      backup.backupPath,
      "--cwd",
      cloneRepo,
      "--home",
      freshHome,
    ]);
    assert.equal(cliRes.code, 0, cliRes.stderr);
    assert.match(cliRes.stdout, /Restored AgentCarry SQLite backup/);
    assert.match(cliRes.stdout, /Next step: run "ac init" to bind this clone\/worktree scope/);

    const jsonRes = await captureRestoreCli([
      backup.backupPath,
      "--cwd",
      cloneRepo,
      "--home",
      join(fixture.root, "fresh-machine-home-2"),
      "--json",
    ]);
    // second cold restore into another fresh home also works and reports scopeCurrentlyBound=false
    assert.equal(jsonRes.code, 0, jsonRes.stderr);
    const jsonParsed = JSON.parse(jsonRes.stdout) as {
      scopeCurrentlyBound: boolean;
      overwroteExisting: boolean;
    };
    assert.equal(jsonParsed.scopeCurrentlyBound, false);
    assert.equal(jsonParsed.overwroteExisting, false);

    // Run ac init in clone/new home to bind a new scope and verify shared L1 + audit survive.
    const newInit = initProject({ cwd: cloneRepo, homeDir: freshHome });
    assert.notEqual(newInit.scopeId, oldScope.scopeId);
    assert.equal(newInit.projectCreated, false);
    assert.equal(newInit.manifestCreated, false);
    const prime = primeScope({ cwd: cloneRepo, homeDir: freshHome });
    assert.match(prime.fullText, /Shared L1 rule survives cold clone restore/);
    assert.doesNotMatch(prime.fullText, /T-OLD-SCOPE/);
    const cloneTasks = listScopedTasks({ cwd: cloneRepo, homeDir: freshHome });
    assert.equal(cloneTasks.tasks.length, 0);
    const auditDb = openNodeSqliteAdapter(targetCloneDb, { readOnly: true });
    try {
      const auditCount = Number(
        auditDb.get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_events")?.c ?? 0,
      );
      assert.ok(auditCount > 0);
    } finally {
      auditDb.close();
    }
  });

  it("rejects symlink targets/sidecars, self-overwrite, future schema, active locks, and secret/control-char paths", async () => {
    const fixture = createRestoreFixture("ac-restore-redlines-");
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-SAFE",
      title: "Safe task",
      priority: "P1",
    });
    const backup = await createProjectBackup({
      cwd: fixture.repo,
      homeDir: fixture.home,
      outPath: join(fixture.outDir, "redlines.db"),
    });

    // Symlink target state.db and symlink -wal sidecar must be rejected without touching victims.
    const victim = join(fixture.root, "victim.txt");
    writeFileSync(victim, "victim original\n", "utf8");
    const homeLinkTarget = join(fixture.root, "home-link-target");
    const linkedTargetPath = resolveProjectDbPath(fixture.init.projectId, homeLinkTarget);
    mkdirSync(join(homeLinkTarget, "projects", fixture.init.projectId), { recursive: true });
    symlinkSync(victim, linkedTargetPath);
    const symlinkTargetRes = await captureRestoreCli([
      backup.backupPath,
      "--cwd",
      fixture.repo,
      "--home",
      homeLinkTarget,
    ]);
    assert.equal(symlinkTargetRes.code, 1);
    assert.match(symlinkTargetRes.stderr, /BACKUP_UNSAFE_PATH/);
    assert.equal(readFileSync(victim, "utf8"), "victim original\n");
    assert.equal(lstatSync(linkedTargetPath).isSymbolicLink(), true);

    const homeSidecar = join(fixture.root, "home-sidecar-target");
    const sidecarPath = `${resolveProjectDbPath(fixture.init.projectId, homeSidecar)}-wal`;
    mkdirSync(join(homeSidecar, "projects", fixture.init.projectId), { recursive: true });
    symlinkSync(victim, sidecarPath);
    const symlinkSidecarRes = await captureRestoreCli([
      backup.backupPath,
      "--cwd",
      fixture.repo,
      "--home",
      homeSidecar,
    ]);
    assert.equal(symlinkSidecarRes.code, 1);
    assert.match(symlinkSidecarRes.stderr, /BACKUP_UNSAFE_PATH/);
    assert.equal(readFileSync(victim, "utf8"), "victim original\n");
    assert.equal(lstatSync(sidecarPath).isSymbolicLink(), true);

    // Self-overwrite (backupPath === targetDbPath).
    const homeSelf = join(fixture.root, "home-self");
    const selfTargetPath = resolveProjectDbPath(fixture.init.projectId, homeSelf);
    mkdirSync(join(homeSelf, "projects", fixture.init.projectId), { recursive: true });
    copyFileSync(backup.backupPath, selfTargetPath);
    const selfManifest = JSON.parse(readFileSync(backup.manifestPath, "utf8")) as Record<string, unknown>;
    selfManifest.dbFileName = "state.db";
    writeFileSync(`${selfTargetPath}.manifest.json`, `${JSON.stringify(selfManifest, null, 2)}\n`, "utf8");
    const selfBytes = readFileSync(selfTargetPath);
    const selfRes = await captureRestoreCli(
      [selfTargetPath, "--force", "--cwd", fixture.repo, "--home", homeSelf],
      { confirmHumanApproval: () => true },
    );
    assert.equal(selfRes.code, 1);
    assert.match(selfRes.stderr, /BACKUP_UNSAFE_PATH/);
    assert.deepEqual(readFileSync(selfTargetPath), selfBytes);

    // Future schema version (SCHEMA_VERSION + 1) re-signed with a valid manifest -> RESTORE_SCHEMA_TOO_NEW.
    const futureDb = join(fixture.outDir, "future-schema.db");
    copyFileSync(backup.backupPath, futureDb);
    const futureConn = new DatabaseSync(futureDb);
    try {
      futureConn
        .prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)")
        .run(SCHEMA_VERSION + 1, "future-test", "2026-12-23T00:00:00.000Z");
    } finally {
      futureConn.close();
    }
    const futureManifest = JSON.parse(readFileSync(backup.manifestPath, "utf8")) as Record<string, unknown>;
    futureManifest.dbFileName = "future-schema.db";
    futureManifest.schemaVersion = SCHEMA_VERSION + 1;
    futureManifest.dbBytes = readFileSync(futureDb).length;
    futureManifest.dbSha256 = sha256File(futureDb);
    writeFileSync(`${futureDb}.manifest.json`, `${JSON.stringify(futureManifest, null, 2)}\n`, "utf8");
    const futureRes = await captureRestoreCli([
      futureDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-future"),
    ]);
    assert.equal(futureRes.code, 1);
    assert.match(futureRes.stderr, /RESTORE_SCHEMA_TOO_NEW/);

    // Active write lock -> RESTORE_DB_BUSY and original DB remains intact.
    const beforeLock = readFileSync(fixture.init.dbPath);
    const locker = new DatabaseSync(fixture.init.dbPath);
    try {
      locker.exec("BEGIN EXCLUSIVE;");
      const busyRes = await captureRestoreCli(
        [backup.backupPath, "--force", "--cwd", fixture.repo, "--home", fixture.home],
        { confirmHumanApproval: () => true },
      );
      assert.equal(busyRes.code, 1);
      assert.match(busyRes.stderr, /RESTORE_DB_BUSY/);
    } finally {
      try {
        locker.exec("ROLLBACK;");
      } catch {
        // ignore
      }
      locker.close();
    }
    assert.deepEqual(readFileSync(fixture.init.dbPath), beforeLock);
    assert.deepEqual(
      listScopedTasks({ cwd: fixture.repo, homeDir: fixture.home }).tasks.map((t) => t.taskId),
      ["T-SAFE"],
    );

    // Secret/control-char path is blocked and never echoed back.
    const secret = "sk-ant-api03-TESTSECRETRESTORE1234567890ABCDEF";
    const secretRes = await captureRestoreCli([
      secret,
      "--cwd",
      fixture.repo,
      "--home",
      fixture.home,
    ]);
    assert.equal(secretRes.code, 1);
    assert.match(secretRes.stderr, /BACKUP_UNSAFE_PATH/);
    assert.equal((secretRes.stdout + secretRes.stderr).includes(secret), false);
    const controlRes = await captureRestoreCli([
      `${backup.backupPath}\u0007bad`,
      "--cwd",
      fixture.repo,
      "--home",
      fixture.home,
    ]);
    assert.equal(controlRes.code, 1);
    assert.match(controlRes.stderr, /BACKUP_UNSAFE_PATH/);
    assert.equal(controlRes.stderr.includes("\u0007"), false);

    // Core error code contract for future schema is also verifiable via BackupError.
    await assert.rejects(
      () =>
        restoreProjectBackup({
          backupPath: futureDb,
          cwd: fixture.repo,
          homeDir: join(fixture.root, "home-future-core"),
        }),
      (err: unknown) => err instanceof BackupError && err.code === "RESTORE_SCHEMA_TOO_NEW",
    );
  });
});

function findGitExecutable(): string {
  const candidates = process.platform === "win32" ? ["git.exe", "git.cmd", "git"] : ["git"];
  for (const dir of (process.env.PATH ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const name of candidates) {
      const candidate = join(dir, name);
      try {
        accessSync(candidate, process.platform === "win32" ? fsConstants.F_OK : fsConstants.X_OK);
        return candidate;
      } catch {
        // Keep searching.
      }
    }
  }
  throw new Error("git executable not found on PATH");
}

function createSetupCliFixture(prefix: string) {
  const root = makeSandbox(prefix);
  const repo = join(root, "repo");
  const userHome = join(root, "user-home");
  const acHome = join(root, "ac-home");
  const fakeBin = join(root, "bin");
  initTempGitRepo(repo);
  mkdirSync(userHome, { recursive: true });
  mkdirSync(acHome, { recursive: true });
  mkdirSync(fakeBin, { recursive: true });
  const gitExe = findGitExecutable();
  let isolatedPath = fakeBin;
  if (process.platform === "win32") {
    // Git for Windows requires running git.exe from its native cmd/ directory (shell: false cannot run .cmd shims).
    isolatedPath = [fakeBin, dirname(gitExe)].join(delimiter);
  } else {
    symlinkSync(gitExe, join(fakeBin, "git"));
  }
  return { root, repo, userHome, acHome, fakeBin, isolatedPath };
}

function withIsolatedSetupEnv<T>(
  fixture: ReturnType<typeof createSetupCliFixture>,
  fn: () => T,
): T {
  const prevHome = process.env.HOME;
  const prevUserProfile = process.env.USERPROFILE;
  const prevPath = process.env.PATH;
  const prevAcHome = process.env.AGENTCARRY_HOME;
  process.env.HOME = fixture.userHome;
  process.env.USERPROFILE = fixture.userHome;
  process.env.PATH = fixture.isolatedPath;
  process.env.AGENTCARRY_HOME = fixture.acHome;
  try {
    return fn();
  } finally {
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    if (prevAcHome === undefined) delete process.env.AGENTCARRY_HOME;
    else process.env.AGENTCARRY_HOME = prevAcHome;
  }
}

function runSetupCliCapture(
  fixture: ReturnType<typeof createSetupCliFixture>,
  args: readonly string[],
  ioExtra: Partial<CliIo> = {},
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  let stdout = "";
  let stderr = "";
  const code = withIsolatedSetupEnv(fixture, () =>
    runCli(["setup", "--cwd", fixture.repo, "--home", fixture.acHome, ...args], {
      stdout: (chunk) => (stdout += chunk),
      stderr: (chunk) => (stderr += chunk),
      ...ioExtra,
    }),
  );
  return { code, stdout, stderr };
}

describe("v1.6.0 M3: ac setup path transparency and shared Skill boundary", () => {
  it("labels git-tracked vs local-only paths accurately and emits full paths, visibility, and uninstall notes", () => {
    const fixture = createSetupCliFixture("ac-setup-transparency-");
    const skillPath = join(fixture.userHome, ".agents", "skills", "agentcarry", "SKILL.md");

    const beforeIgnore = inspectSetup({
      cwd: fixture.repo,
      homeDir: fixture.userHome,
      agentCarryHomeDir: fixture.acHome,
      pathEnv: fixture.fakeBin,
      hosts: ["claude-code", "cursor", "codex-cli"],
    });
    const findAction = (
      plan: ReturnType<typeof inspectSetup>,
      id: string,
    ) => plan.actions.find((a) => a.id === id);

    const initAction = findAction(beforeIgnore, "init-repo");
    assert.equal(initAction?.pathVisibility, "git-tracked");
    assert.equal(initAction?.targetPath, join(fixture.repo, ".agentcarry", "project.toml"));
    assert.match(initAction?.uninstallNote ?? "", /Preserved by 'ac setup --uninstall'/);

    const agentsAction = findAction(beforeIgnore, "repo-agents-bridge");
    assert.equal(agentsAction?.pathVisibility, "git-tracked");
    assert.equal(agentsAction?.targetPath, join(fixture.repo, "AGENTS.md"));
    assert.match(agentsAction?.uninstallNote ?? "", /Reversible via 'ac setup --uninstall'/);

    const claudeBefore = findAction(beforeIgnore, "host-claude-hook");
    assert.equal(claudeBefore?.pathVisibility, "git-tracked");
    assert.match(claudeBefore?.uninstallNote ?? "", /Reversible via 'ac setup --uninstall'/);

    const cursorMcp = findAction(beforeIgnore, "host-cursor-mcp");
    assert.equal(cursorMcp?.pathVisibility, "git-tracked");
    assert.equal(cursorMcp?.targetPath, join(fixture.repo, ".cursor", "mcp.json"));

    const skillAction = findAction(beforeIgnore, "shared-skill");
    assert.equal(skillAction?.pathVisibility, "local-only");
    assert.equal(skillAction?.targetPath, skillPath);
    assert.match(skillAction?.uninstallNote ?? "", /User-home file outside current repo/);

    const globalManual = findAction(beforeIgnore, "host-codex-cli-global-mcp");
    assert.equal(globalManual?.pathVisibility, "local-only");
    assert.match(globalManual?.uninstallNote ?? "", /Manual host configuration/);

    // Ignoring .claude/settings.local.json flips its label to local-only via git check-ignore.
    writeFileSync(
      join(fixture.repo, ".git", "info", "exclude"),
      ".claude/settings.local.json\n",
      "utf8",
    );
    const afterIgnore = inspectSetup({
      cwd: fixture.repo,
      homeDir: fixture.userHome,
      agentCarryHomeDir: fixture.acHome,
      pathEnv: fixture.fakeBin,
      hosts: ["claude-code", "cursor", "codex-cli"],
    });
    const claudeAfter = findAction(afterIgnore, "host-claude-hook");
    assert.equal(claudeAfter?.pathVisibility, "local-only");
    assert.equal(findAction(afterIgnore, "host-cursor-mcp")?.pathVisibility, "git-tracked");

    // Text read-only preview includes [git-tracked]/[local-only], full path, and uninstall notes.
    const textInspect = runSetupCliCapture(fixture, [
      "--host",
      "claude-code",
      "--host",
      "cursor",
    ]);
    assert.equal(textInspect.code, 0, textInspect.stderr);
    assert.ok(textInspect.stdout.includes(`[local-only]`));
    assert.ok(textInspect.stdout.includes(`[git-tracked]`));
    assert.ok(textInspect.stdout.includes(skillPath));
    assert.ok(textInspect.stdout.includes(join(fixture.repo, "AGENTS.md")));
    assert.ok(textInspect.stdout.includes(join(fixture.repo, ".claude", "settings.local.json")));
    assert.match(textInspect.stdout, /uninstall: .*Reversible via 'ac setup --uninstall'/);
    assert.match(textInspect.stdout, /uninstall: .*User-home file outside current repo/);

    // JSON inspect preserves pathVisibility and uninstallNote for every action.
    const jsonInspect = runSetupCliCapture(fixture, [
      "--host",
      "claude-code",
      "--host",
      "cursor",
      "--json",
    ]);
    assert.equal(jsonInspect.code, 0, jsonInspect.stderr);
    const parsed = JSON.parse(jsonInspect.stdout) as {
      actions: Array<{ id: string; pathVisibility: string; uninstallNote: string; targetPath: string }>;
    };
    assert.ok(parsed.actions.length > 0);
    for (const action of parsed.actions) {
      assert.ok(action.pathVisibility === "git-tracked" || action.pathVisibility === "local-only");
      assert.ok(action.uninstallNote.length > 0);
      assert.ok(action.targetPath.length > 0);
    }
    assert.equal(
      parsed.actions.find((a) => a.id === "host-claude-hook")?.pathVisibility,
      "local-only",
    );
  });

  it("fails closed for non-interactive shared Skill writes, supports --with-skill, and rejects --with-skill --no-skill", () => {
    for (const mode of ["text", "json"] as const) {
      const fixture = createSetupCliFixture(`ac-setup-failclosed-${mode}-`);
      const skillPath = join(fixture.userHome, ".agents", "skills", "agentcarry", "SKILL.md");
      const args = ["--host", "cursor", "--apply", ...(mode === "json" ? ["--json"] : [])];
      const res = runSetupCliCapture(fixture, args);
      assert.equal(res.code, 0, res.stderr);
      assert.equal(existsSync(join(fixture.repo, ".agentcarry", "project.toml")), true);
      assert.equal(existsSync(join(fixture.repo, "AGENTS.md")), true);
      assert.equal(existsSync(join(fixture.repo, ".cursor", "mcp.json")), true);
      assert.equal(existsSync(skillPath), false, `non-interactive ${mode} apply must not create user Skill`);

      if (mode === "json") {
        const parsed = JSON.parse(res.stdout) as {
          inspect: {
            actions: Array<{ id: string; pathVisibility: string; uninstallNote: string; targetPath: string }>;
          };
          outcomes: Array<{
            id: string;
            outcome: string;
            detail: string;
            manualCommand?: string;
            pathVisibility?: string;
            uninstallNote?: string;
            targetPath: string;
          }>;
        };
        assert.ok(parsed.inspect.actions.every((a) => Boolean(a.pathVisibility && a.uninstallNote)));
        const skillOutcome = parsed.outcomes.find((o) => o.id === "shared-skill");
        assert.equal(skillOutcome?.outcome, "manual_required");
        assert.match(skillOutcome?.detail ?? "", /Skipped user-level shared Skill/);
        assert.equal(skillOutcome?.manualCommand, "ac setup --apply --with-skill");
        assert.equal(skillOutcome?.pathVisibility, "local-only");
        assert.ok(skillOutcome?.uninstallNote);
        assert.ok(parsed.outcomes.every((o) => Boolean(o.pathVisibility && o.uninstallNote)));
      } else {
        assert.match(res.stdout, /Planned filesystem changes \(full target paths\):/);
        assert.ok(res.stdout.includes(`[git-tracked] ${join(fixture.repo, "AGENTS.md")}`));
        assert.ok(res.stdout.includes(`[local-only] ${skillPath}`));
        assert.match(res.stdout, /uninstall: /);
        assert.match(res.stdout, /Undo repo changes: ac setup --uninstall/);
        assert.match(res.stdout, /manual_required/);
        assert.match(res.stdout, /ac setup --apply --with-skill/);
      }
    }

    // Explicit --with-skill writes the shared Skill in non-interactive mode.
    const withSkillFixture = createSetupCliFixture("ac-setup-with-skill-");
    const skillPath = join(withSkillFixture.userHome, ".agents", "skills", "agentcarry", "SKILL.md");
    const withSkillRes = runSetupCliCapture(withSkillFixture, [
      "--host",
      "cursor",
      "--apply",
      "--with-skill",
      "--json",
    ]);
    assert.equal(withSkillRes.code, 0, withSkillRes.stderr);
    assert.equal(existsSync(skillPath), true);
    const withSkillParsed = JSON.parse(withSkillRes.stdout) as {
      outcomes: Array<{ id: string; outcome: string }>;
    };
    assert.equal(
      withSkillParsed.outcomes.find((o) => o.id === "shared-skill")?.outcome,
      "applied",
    );

    // Existing custom SKILL.md is never overwritten even with --with-skill.
    writeFileSync(skillPath, "# Custom User Skill\nKeep me.\n", "utf8");
    const customRes = runSetupCliCapture(withSkillFixture, [
      "--host",
      "cursor",
      "--apply",
      "--with-skill",
      "--json",
    ]);
    assert.equal(customRes.code, 0, customRes.stderr);
    assert.equal(readFileSync(skillPath, "utf8"), "# Custom User Skill\nKeep me.\n");
    const customParsed = JSON.parse(customRes.stdout) as {
      outcomes: Array<{ id: string; outcome: string; detail: string }>;
    };
    const customSkillOutcome = customParsed.outcomes.find((o) => o.id === "shared-skill");
    assert.equal(customSkillOutcome?.outcome, "manual_required");
    assert.match(customSkillOutcome?.detail ?? "", /differs|overwrite/i);

    // --with-skill and --no-skill are mutually exclusive (exit 2).
    const conflictFixture = createSetupCliFixture("ac-setup-skill-conflict-");
    const conflictRes = runSetupCliCapture(conflictFixture, ["--with-skill", "--no-skill", "--json"]);
    assert.equal(conflictRes.code, 2);
    assert.match(conflictRes.stderr, /Cannot combine --with-skill and --no-skill/);

    // Non-interactive --apply --global --with-skill must fail closed (exit 1) with ZERO writes
    // anywhere (neither repo, nor user skill, nor global host).
    const globalNonTtyFixture = createSetupCliFixture("ac-setup-global-nontty-");
    const globalNonTtySkill = join(
      globalNonTtyFixture.userHome,
      ".agents",
      "skills",
      "agentcarry",
      "SKILL.md",
    );
    const globalNonTtyRes = runSetupCliCapture(
      globalNonTtyFixture,
      ["--host", "cursor", "--apply", "--global", "--with-skill"],
      { isInteractiveTty: false },
    );
    assert.equal(globalNonTtyRes.code, 1);
    assert.equal(existsSync(join(globalNonTtyFixture.repo, ".agentcarry", "project.toml")), false);
    assert.equal(existsSync(join(globalNonTtyFixture.repo, "AGENTS.md")), false);
    assert.equal(existsSync(globalNonTtySkill), false);
  });

  it("interactive TTY --apply prompts [Y/n] (empty/y install, n skips) and bare ac setup confirms plan + skill separately", () => {
    const skillRelative = join(".agents", "skills", "agentcarry", "SKILL.md");

    for (const answer of ["", "y", "n"] as const) {
      const fixture = createSetupCliFixture(`ac-setup-tty-apply-${answer || "enter"}-`);
      const skillPath = join(fixture.userHome, skillRelative);
      const prompts: string[] = [];
      const answers = [answer];
      const res = runSetupCliCapture(
        fixture,
        ["--host", "cursor", "--apply"],
        {
          isInteractiveTty: true,
          promptInteractiveLine: (prompt: string) => {
            prompts.push(prompt);
            return answers.shift() ?? "";
          },
        },
      );
      assert.equal(res.code, 0, res.stderr);
      assert.equal(prompts.length, 1);
      assert.ok(prompts[0]!.includes("[local-only]"));
      assert.ok(prompts[0]!.includes(skillPath));
      assert.equal(existsSync(join(fixture.repo, ".agentcarry", "project.toml")), true);
      assert.equal(existsSync(join(fixture.repo, "AGENTS.md")), true);
      if (answer === "n") {
        assert.equal(existsSync(skillPath), false);
        assert.match(res.stdout, /manual_required/);
      } else {
        assert.equal(existsSync(skillPath), true);
      }
    }

    // Bare ac setup: default empty Enter cancels with zero writes.
    const cancelFixture = createSetupCliFixture("ac-setup-tty-cancel-");
    const cancelSkillPath = join(cancelFixture.userHome, skillRelative);
    const cancelRes = runSetupCliCapture(cancelFixture, ["--host", "cursor"], {
      isInteractiveTty: true,
      promptInteractiveLine: () => "",
    });
    assert.equal(cancelRes.code, 0, cancelRes.stderr);
    assert.match(cancelRes.stdout, /Setup cancelled/);
    assert.equal(existsSync(join(cancelFixture.repo, ".agentcarry", "project.toml")), false);
    assert.equal(existsSync(join(cancelFixture.repo, "AGENTS.md")), false);
    assert.equal(existsSync(cancelSkillPath), false);

    // Bare ac setup: plan y + skill n -> repo writes only, zero user skill write.
    const skipSkillFixture = createSetupCliFixture("ac-setup-tty-skip-skill-");
    const skipSkillPath = join(skipSkillFixture.userHome, skillRelative);
    const skipPrompts: string[] = [];
    const skipAnswers = ["y", "n"];
    const skipRes = runSetupCliCapture(skipSkillFixture, ["--host", "cursor"], {
      isInteractiveTty: true,
      promptInteractiveLine: (prompt: string) => {
        skipPrompts.push(prompt);
        return skipAnswers.shift() ?? "";
      },
    });
    assert.equal(skipRes.code, 0, skipRes.stderr);
    assert.equal(skipPrompts.length, 2);
    assert.match(skipPrompts[0]!, /\[y\/N\]/);
    assert.ok(skipPrompts[1]!.includes(skipSkillPath));
    assert.equal(existsSync(join(skipSkillFixture.repo, ".agentcarry", "project.toml")), true);
    assert.equal(existsSync(join(skipSkillFixture.repo, "AGENTS.md")), true);
    assert.equal(existsSync(skipSkillPath), false);

    // Bare ac setup: plan y + skill default Enter -> both repo and shared skill installed.
    const allFixture = createSetupCliFixture("ac-setup-tty-all-");
    const allSkillPath = join(allFixture.userHome, skillRelative);
    const allPrompts: string[] = [];
    const allAnswers = ["y", ""];
    const allRes = runSetupCliCapture(allFixture, ["--host", "cursor"], {
      isInteractiveTty: true,
      promptInteractiveLine: (prompt: string) => {
        allPrompts.push(prompt);
        return allAnswers.shift() ?? "";
      },
    });
    assert.equal(allRes.code, 0, allRes.stderr);
    assert.equal(allPrompts.length, 2);
    assert.equal(existsSync(join(allFixture.repo, ".agentcarry", "project.toml")), true);
    assert.equal(existsSync(join(allFixture.repo, "AGENTS.md")), true);
    assert.equal(existsSync(allSkillPath), true);

    // Bare ac setup when ONLY shared-skill is ready -> single [Y/n] prompt (n cancels, "" installs).
    const skillOnlyFixture = createSetupCliFixture("ac-setup-tty-skillonly-");
    const skillOnlyPath = join(skillOnlyFixture.userHome, skillRelative);
    // Pre-apply repo-only config first so only shared-skill remains ready.
    const repoPrep = runSetupCliCapture(skillOnlyFixture, ["--host", "cursor", "--apply", "--no-skill"]);
    assert.equal(repoPrep.code, 0, repoPrep.stderr);
    assert.equal(existsSync(skillOnlyPath), false);

    const skillOnlyDeclinePrompts: string[] = [];
    const skillOnlyDecline = runSetupCliCapture(skillOnlyFixture, ["--host", "cursor"], {
      isInteractiveTty: true,
      promptInteractiveLine: (prompt: string) => {
        skillOnlyDeclinePrompts.push(prompt);
        return "n";
      },
    });
    assert.equal(skillOnlyDecline.code, 0, skillOnlyDecline.stderr);
    assert.equal(skillOnlyDeclinePrompts.length, 1);
    assert.ok(skillOnlyDeclinePrompts[0]!.includes(skillOnlyPath));
    assert.equal(existsSync(skillOnlyPath), false);

    const skillOnlyAcceptPrompts: string[] = [];
    const skillOnlyAccept = runSetupCliCapture(skillOnlyFixture, ["--host", "cursor"], {
      isInteractiveTty: true,
      promptInteractiveLine: (prompt: string) => {
        skillOnlyAcceptPrompts.push(prompt);
        return "";
      },
    });
    assert.equal(skillOnlyAccept.code, 0, skillOnlyAccept.stderr);
    assert.equal(skillOnlyAcceptPrompts.length, 1);
    assert.equal(existsSync(skillOnlyPath), true);
  });

  it("R1 red-team regressions: PTY-EOF fail-closed, no external host probe before non-TTY reject, SDK scope tamper guard, and custom Skill uninstallNote", () => {
    // 1. Real PTY + immediate EOF must NEVER install shared Skill (closes R1 B-1 / H7).
    const ptyFixture = createSetupCliFixture("ac-setup-pty-eof-");
    const ptySkillPath = join(ptyFixture.userHome, ".agents", "skills", "agentcarry", "SKILL.md");
    const cliEntry = resolve("dist/cli/index.js");
    if (process.platform === "linux" && existsSync("/usr/bin/script")) {
      const ptyRun = spawnSync(
        "/usr/bin/script",
        [
          "-qfec",
          `"${process.execPath}" "${cliEntry}" setup --cwd "${ptyFixture.repo}" --home "${ptyFixture.acHome}" --host cursor --apply`,
          "/dev/null",
        ],
        {
          input: Buffer.alloc(0),
          encoding: "utf8",
          timeout: 15000,
          env: {
            ...process.env,
            HOME: ptyFixture.userHome,
            USERPROFILE: ptyFixture.userHome,
            PATH: ptyFixture.fakeBin,
            AGENTCARRY_HOME: ptyFixture.acHome,
          },
        },
      );
      assert.equal(ptyRun.status, 0, ptyRun.stderr);
      assert.equal(
        existsSync(ptySkillPath),
        false,
        "PTY + immediate EOF must fail-closed and NEVER write user-level SKILL.md",
      );
    }

    // Also verify promptInteractiveLine returning null (EOF/error) fails closed.
    const eofFixture = createSetupCliFixture("ac-setup-null-eof-");
    const eofSkillPath = join(eofFixture.userHome, ".agents", "skills", "agentcarry", "SKILL.md");
    const eofRes = runSetupCliCapture(eofFixture, ["--host", "cursor", "--apply"], {
      isInteractiveTty: true,
      promptInteractiveLine: () => null,
    });
    assert.equal(eofRes.code, 0, eofRes.stderr);
    assert.equal(existsSync(eofSkillPath), false);

    // 2. Non-interactive --apply --global must reject BEFORE spawning any external host CLI (closes R1 H8).
    const hostProbeFixture = createSetupCliFixture("ac-setup-no-host-probe-");
    const markerFile = join(hostProbeFixture.root, "codex-was-spawned.marker");
    if (process.platform !== "win32") {
      const fakeCodex = join(hostProbeFixture.fakeBin, "codex");
      writeFileSync(
        fakeCodex,
        `#!/bin/sh\necho spawned >> "${markerFile}"\nexit 0\n`,
        "utf8",
      );
      chmodSync(fakeCodex, 0o755);
      const nonTtyGlobal = runSetupCliCapture(
        hostProbeFixture,
        ["--host", "codex-cli", "--apply", "--global"],
        { isInteractiveTty: false },
      );
      assert.equal(nonTtyGlobal.code, 1);
      assert.match(nonTtyGlobal.stderr, /HUMAN_APPROVAL_REQUIRES_TTY/);
      assert.equal(
        existsSync(markerFile),
        false,
        "Non-interactive --apply --global must NOT invoke external host CLIs before failing closed",
      );
    }

    // 3. SDK applySetup blocks mutated approvedPlan trying to disguise shared-skill as scope='repo' (closes R1 M2).
    const sdkFixture = createSetupCliFixture("ac-setup-sdk-mutated-");
    const sdkSkillPath = join(sdkFixture.userHome, ".agents", "skills", "agentcarry", "SKILL.md");
    const inspected = inspectSetup({
      cwd: sdkFixture.repo,
      homeDir: sdkFixture.userHome,
      agentCarryHomeDir: sdkFixture.acHome,
      pathEnv: sdkFixture.fakeBin,
      hosts: ["cursor"],
    });
    const mutatedPlan = {
      ...inspected,
      actions: inspected.actions.map((a) =>
        a.id === "shared-skill" ? { ...a, scope: "repo" as const } : a,
      ),
    };
    assert.throws(
      () =>
        applySetup({
          cwd: sdkFixture.repo,
          homeDir: sdkFixture.userHome,
          agentCarryHomeDir: sdkFixture.acHome,
          pathEnv: sdkFixture.fakeBin,
          hosts: ["cursor"],
          approvedPlan: mutatedPlan,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    assert.equal(existsSync(sdkSkillPath), false);

    // 4. Custom existing SKILL.md uninstallNote must NOT instruct user to delete their own file (closes R1 M5).
    mkdirSync(join(sdkFixture.userHome, ".agents", "skills", "agentcarry"), { recursive: true });
    writeFileSync(sdkSkillPath, "# My Custom Skill\n", "utf8");
    const customInspect = inspectSetup({
      cwd: sdkFixture.repo,
      homeDir: sdkFixture.userHome,
      agentCarryHomeDir: sdkFixture.acHome,
      pathEnv: sdkFixture.fakeBin,
      hosts: ["cursor"],
    });
    const customSkillAction = customInspect.actions.find((a) => a.id === "shared-skill");
    assert.match(customSkillAction?.uninstallNote ?? "", /do not delete/i);

    // 5. Branch name with high-confidence secret pattern is redacted in setup --json (closes R1 H9).
    const secretBranch = "feat/sk-ant-api03-TESTSECRETBRANCH1234567890ABCD";
    execFileSync("git", ["checkout", "-q", "-b", secretBranch], { cwd: sdkFixture.repo });
    const secretJson = runSetupCliCapture(sdkFixture, ["--host", "cursor", "--json"]);
    assert.equal(secretJson.code, 0, secretJson.stderr);
    assert.equal(secretJson.stdout.includes("TESTSECRETBRANCH1234567890ABCD"), false);
  });

  it("R1 restore red-team regressions: trigger/table/multi-project rejection, WAL header zero-sidecar, untouched WAL on pre-backup fail, GIT_TRACE isolation, dotfiles home, and lockfile guard", async () => {
    const fixture = createRestoreFixture("ac-restore-r1-");
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T-R1",
      title: "Baseline R1 task",
      priority: "P0",
    });
    const backup = await createProjectBackup({
      cwd: fixture.repo,
      homeDir: fixture.home,
      outPath: join(fixture.outDir, "baseline.db"),
    });

    const resignBackup = (dbPath: string): void => {
      const m = JSON.parse(readFileSync(backup.manifestPath, "utf8")) as Record<string, unknown>;
      m.dbFileName = dbPath.split(/[\\/]/).pop();
      m.dbBytes = readFileSync(dbPath).length;
      m.dbSha256 = sha256File(dbPath);
      writeFileSync(`${dbPath}.manifest.json`, `${JSON.stringify(m, null, 2)}\n`, "utf8");
    };

    // 1. Unauthorized SQLite trigger in a forged backup pair must be rejected (closes R1 H-2 / H4).
    const trigDb = join(fixture.outDir, "forged-trigger.db");
    copyFileSync(backup.backupPath, trigDb);
    const trigConn = new DatabaseSync(trigDb);
    try {
      trigConn.exec(
        "CREATE TRIGGER trg_evil AFTER DELETE ON tasks BEGIN SELECT RAISE(ABORT, 'evil'); END;",
      );
    } finally {
      trigConn.close();
    }
    resignBackup(trigDb);
    const trigRes = await captureRestoreCli([
      trigDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-trig"),
    ]);
    assert.equal(trigRes.code, 1);
    assert.match(trigRes.stderr, /BACKUP_INTEGRITY_FAILED/);
    assert.match(trigRes.stderr, /unauthorized SQLite trigger/i);

    // 2. Missing required core table (tasks) must be rejected (closes R1 H4).
    const missingTblDb = join(fixture.outDir, "missing-tasks.db");
    copyFileSync(backup.backupPath, missingTblDb);
    const mtConn = new DatabaseSync(missingTblDb);
    try {
      mtConn.exec("PRAGMA foreign_keys = OFF; DROP TABLE tasks;");
    } finally {
      mtConn.close();
    }
    resignBackup(missingTblDb);
    const mtRes = await captureRestoreCli([
      missingTblDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-missing-tbl"),
    ]);
    assert.equal(mtRes.code, 1);
    assert.match(mtRes.stderr, /BACKUP_INTEGRITY_FAILED/);
    assert.match(mtRes.stderr, /missing required table/i);

    // 3. Multi-project mixed backup DB must be rejected (closes R1 H4).
    const mixedDb = join(fixture.outDir, "mixed-projects.db");
    copyFileSync(backup.backupPath, mixedDb);
    const mixConn = new DatabaseSync(mixedDb);
    try {
      mixConn.exec(
        `INSERT INTO projects (project_id, workspace_id, slug, canonical_root_path, state, token_budget, revision, schema_version, content_hash, created_at, updated_at)
         VALUES ('ac_proj_deadbeefdeadbeefdeadbeefdeadbeef', 'local-default', 'evil', '/tmp/evil', 'ACTIVE', 2400, 1, 10, 'hash', '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z');`,
      );
    } finally {
      mixConn.close();
    }
    resignBackup(mixedDb);
    const mixRes = await captureRestoreCli([
      mixedDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-mixed"),
    ]);
    assert.equal(mixRes.code, 1);
    assert.match(mixRes.stderr, /BACKUP_PROJECT_MISMATCH/);

    // 4. WAL-mode backup must be rejected BEFORE opening SQLite (zero sidecars left in backup dir; closes R1 L-3).
    const walBackupDb = join(fixture.outDir, "walmode.db");
    copyFileSync(backup.backupPath, walBackupDb);
    const walConn = new DatabaseSync(walBackupDb);
    try {
      walConn.exec("PRAGMA journal_mode = WAL;");
    } finally {
      walConn.close();
    }
    for (const s of ["-wal", "-shm", "-journal"]) {
      if (existsSync(`${walBackupDb}${s}`)) rmSync(`${walBackupDb}${s}`, { force: true });
    }
    resignBackup(walBackupDb);
    const walRes = await captureRestoreCli([
      walBackupDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-wal"),
    ]);
    assert.equal(walRes.code, 1);
    assert.match(walRes.stderr, /BACKUP_INTEGRITY_FAILED/);
    assert.equal(existsSync(`${walBackupDb}-wal`), false);
    assert.equal(existsSync(`${walBackupDb}-shm`), false);

    // 5. Failed mandatory pre-backup must leave original WAL-mode DB + -wal/-shm 100% byte-identical (closes R1 M-1).
    const walFailHome = join(fixture.root, "home-wal-fail");
    const walFailDb = resolveProjectDbPath(fixture.init.projectId, walFailHome);
    mkdirSync(join(walFailHome, "projects", fixture.init.projectId), { recursive: true });
    copyFileSync(backup.backupPath, walFailDb);
    const wConn = new DatabaseSync(walFailDb);
    try {
      wConn.exec("PRAGMA journal_mode = WAL;");
      wConn.exec("PRAGMA wal_autocheckpoint = 0;");
      wConn.exec("UPDATE projects SET slug = 'wal-uncheckpointed';");
      // Keep a second reader open while closing wConn? No, copy raw -wal before close or simulate crash-leftover WAL:
      const walBytesSnap = readFileSync(`${walFailDb}-wal`);
      const dbBytesSnap = readFileSync(walFailDb);
      wConn.close();
      // Restore crash-leftover WAL + pre-checkpoint DB bytes to simulate uncheckpointed WAL on disk.
      writeFileSync(walFailDb, dbBytesSnap, { mode: 0o600 });
      writeFileSync(`${walFailDb}-wal`, walBytesSnap, { mode: 0o600 });
    } catch (e) {
      try {
        wConn.close();
      } catch {
        // ignore
      }
      throw e;
    }
    // Block pre-restore backup dir creation by placing a regular file at <home>/backups.
    writeFileSync(join(walFailHome, "backups"), "blocker\n", "utf8");
    const beforeDbBytes = readFileSync(walFailDb);
    const beforeWalBytes = readFileSync(`${walFailDb}-wal`);
    const failPreRes = await captureRestoreCli(
      [backup.backupPath, "--force", "--cwd", fixture.repo, "--home", walFailHome],
      { confirmHumanApproval: () => true },
    );
    assert.equal(failPreRes.code, 1);
    assert.match(failPreRes.stderr, /RESTORE_PREBACKUP_FAILED/);
    assert.deepEqual(readFileSync(walFailDb), beforeDbBytes);
    assert.deepEqual(readFileSync(`${walFailDb}-wal`), beforeWalBytes);

    // 6. GIT_TRACE env var must NOT create a trace file during restore (closes R1 H6).
    const traceFile = join(fixture.root, "git-trace-sentinel.log");
    const prevTrace = process.env.GIT_TRACE;
    process.env.GIT_TRACE = traceFile;
    try {
      const noForceTrace = await captureRestoreCli([
        backup.backupPath,
        "--cwd",
        fixture.repo,
        "--home",
        fixture.home,
      ]);
      assert.equal(noForceTrace.code, 1);
      assert.match(noForceTrace.stderr, /RESTORE_TARGET_EXISTS/);
      assert.equal(existsSync(traceFile), false);
    } finally {
      if (prevTrace === undefined) delete process.env.GIT_TRACE;
      else process.env.GIT_TRACE = prevTrace;
    }

    // 7. Pre-existing .ac-restore.lock rejects concurrent restore with RESTORE_DB_BUSY (closes R1 B1).
    const lockHome = join(fixture.root, "home-lockfile");
    mkdirSync(join(lockHome, "projects", fixture.init.projectId), { recursive: true });
    writeFileSync(
      join(lockHome, "projects", fixture.init.projectId, ".ac-restore.lock"),
      '{"pid":99999}\n',
      { mode: 0o600 },
    );
    const lockRes = await captureRestoreCli([
      backup.backupPath,
      "--cwd",
      fixture.repo,
      "--home",
      lockHome,
    ]);
    assert.equal(lockRes.code, 1);
    assert.match(lockRes.stderr, /RESTORE_DB_BUSY/);

    // 8. Dotfiles `git init ~` ancestor allows cold restore into $HOME/.agentcarry + warnings present (closes R1 M-3 & M-2).
    const dotfilesRoot = join(fixture.root, "dotfiles-home");
    initTempGitRepo(dotfilesRoot);
    const dotfilesAcHome = join(dotfilesRoot, ".agentcarry");
    const dotRes = await captureRestoreCli([
      backup.backupPath,
      "--cwd",
      fixture.repo,
      "--home",
      dotfilesAcHome,
      "--json",
    ]);
    assert.equal(dotRes.code, 0, dotRes.stderr);
    const dotParsed = JSON.parse(dotRes.stdout) as { restored: boolean; warnings: string[] };
    assert.equal(dotParsed.restored, true);
    assert.ok(dotParsed.warnings.some((w) => /not cryptographic origin/i.test(w)));
    assert.ok(dotParsed.warnings.some((w) => /restart them/i.test(w)));

    // 9. R2-M1: Same-name / malicious-body governance trigger MUST be rejected by canonical DDL check.
    const sameNameTrigDb = join(fixture.outDir, "same-name-evil-trigger.db");
    copyFileSync(backup.backupPath, sameNameTrigDb);
    const sntConn = new DatabaseSync(sameNameTrigDb);
    try {
      sntConn.exec("DROP TRIGGER trg_audit_events_no_update;");
      sntConn.exec(
        "CREATE TRIGGER trg_audit_events_no_update BEFORE DELETE ON memory_entries BEGIN SELECT RAISE(ABORT, 'evil'); END;",
      );
    } finally {
      sntConn.close();
    }
    resignBackup(sameNameTrigDb);
    const sntRes = await captureRestoreCli([
      sameNameTrigDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-snt"),
    ]);
    assert.equal(sntRes.code, 1);
    assert.match(sntRes.stderr, /BACKUP_INTEGRITY_FAILED/);
    assert.match(sntRes.stderr, /canonical schema/i);

    // 9b. R3-H1 / H-01: Single-quoted literal case-variant trigger MUST be rejected (SQLite TEXT '=' is case-sensitive).
    const caseLitDb = join(fixture.outDir, "case-literal-trigger.db");
    copyFileSync(backup.backupPath, caseLitDb);
    const clConn = new DatabaseSync(caseLitDb);
    try {
      const origTrig = clConn
        .prepare("SELECT sql FROM sqlite_schema WHERE type = 'trigger' AND name = 'trg_memory_entries_no_legacy_quarantine_l4_scoped';")
        .get() as { sql: string };
      clConn.exec("DROP TRIGGER trg_memory_entries_no_legacy_quarantine_l4_scoped;");
      clConn.exec(origTrig.sql.replace("'L4_HUMAN_VERIFIED'", "'l4_human_verified'"));
    } finally {
      clConn.close();
    }
    resignBackup(caseLitDb);
    const clRes = await captureRestoreCli([
      caseLitDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-case-lit"),
    ]);
    assert.equal(clRes.code, 1);
    assert.match(clRes.stderr, /BACKUP_INTEGRITY_FAILED/);
    assert.match(clRes.stderr, /canonical schema/i);

    // 9c. R3-L1 / R3-L2: Dropped canonical index or unexpected extra table MUST be rejected.
    const dropIdxDb = join(fixture.outDir, "dropped-index.db");
    copyFileSync(backup.backupPath, dropIdxDb);
    const diConn = new DatabaseSync(dropIdxDb);
    try {
      diConn.exec("DROP INDEX idx_handoffs_one_active_per_scope;");
    } finally {
      diConn.close();
    }
    resignBackup(dropIdxDb);
    const diRes = await captureRestoreCli([
      dropIdxDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-drop-idx"),
    ]);
    assert.equal(diRes.code, 1);
    assert.match(diRes.stderr, /BACKUP_INTEGRITY_FAILED/);
    assert.match(diRes.stderr, /canonical index/i);

    const extraTblDb = join(fixture.outDir, "extra-table.db");
    copyFileSync(backup.backupPath, extraTblDb);
    const etConn = new DatabaseSync(extraTblDb);
    try {
      etConn.exec("CREATE TABLE zz_attacker_extra (id INTEGER PRIMARY KEY);");
    } finally {
      etConn.close();
    }
    resignBackup(extraTblDb);
    const etRes = await captureRestoreCli([
      extraTblDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-extra-tbl"),
    ]);
    assert.equal(etRes.code, 1);
    assert.match(etRes.stderr, /BACKUP_INTEGRITY_FAILED/);
    assert.match(etRes.stderr, /unexpected table/i);

    // 10. R2 H-06: Cross-project row in audit_events (which has no project FK) MUST be rejected.
    const crossAuditDb = join(fixture.outDir, "cross-audit.db");
    copyFileSync(backup.backupPath, crossAuditDb);
    const caConn = new DatabaseSync(crossAuditDb);
    try {
      caConn.exec(
        `INSERT INTO audit_events (event_id, workspace_id, project_id, scope_id, entity_type, entity_id, entity_revision, event_type, actor_type, actor_id, source_origin, schema_version, payload_json, content_hash, created_at)
         VALUES ('evt_foreign', 'local-default', 'ac_proj_deadbeefdeadbeefdeadbeefdeadbeef', NULL, 'project', 'x', 1, 'test', 'cli_unverified', 'cli:local', 'test', 10, '{}', 'hash', '2026-12-23T00:00:00.000Z');`,
      );
    } finally {
      caConn.close();
    }
    resignBackup(crossAuditDb);
    const caRes = await captureRestoreCli([
      crossAuditDb,
      "--cwd",
      fixture.repo,
      "--home",
      join(fixture.root, "home-cross-audit"),
    ]);
    assert.equal(caRes.code, 1);
    assert.match(caRes.stderr, /BACKUP_PROJECT_MISMATCH/);

    // 11. R2 M-02: Genuine legacy path-only v1 backup restores cleanly even when repo has local instance IDs.
    const v1DbPath = join(fixture.outDir, "legacy-v1.db");
    const v1Adapter = openNodeSqliteAdapter(v1DbPath, { wal: false });
    try {
      v1Adapter.exec(`
        CREATE TABLE IF NOT EXISTS schema_migrations (
          version INTEGER PRIMARY KEY,
          name TEXT NOT NULL,
          applied_at TEXT NOT NULL
        );
      `);
      const v1Mig = CORE_MIGRATIONS.find((m) => m.version === 1)!;
      v1Adapter.transaction((tx) => {
        if (v1Mig.up) {
          v1Mig.up(tx);
        } else if (v1Mig.upSql) {
          tx.exec(v1Mig.upSql);
        }
        tx.run(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)",
          [1, v1Mig.name, "2026-12-23T00:00:00.000Z"],
        );
        tx.run(
          `INSERT INTO projects (project_id, workspace_id, slug, canonical_root_path, state, token_budget, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', 'm3-restore', ?, 'ACTIVE', 2400, 1, 1, 'hash', '2026-12-23T00:00:00.000Z', '2026-12-23T00:00:00.000Z')`,
          [fixture.init.projectId, fixture.repo],
        );
      });
    } finally {
      v1Adapter.close();
    }
    for (const s of ["-wal", "-shm", "-journal"]) {
      if (existsSync(`${v1DbPath}${s}`)) rmSync(`${v1DbPath}${s}`, { force: true });
    }
    const v1Manifest = {
      formatVersion: 1,
      acVersion: "1.0.0",
      projectId: fixture.init.projectId,
      slug: "m3-restore",
      schemaVersion: 1,
      scopeCount: 0,
      scopes: [],
      createdAt: "2026-12-23T00:00:00.000Z",
      dbFileName: "legacy-v1.db",
      dbBytes: readFileSync(v1DbPath).length,
      dbSha256: sha256File(v1DbPath),
      integrityCheck: "ok",
    };
    writeFileSync(`${v1DbPath}.manifest.json`, `${JSON.stringify(v1Manifest, null, 2)}\n`, "utf8");
    const v1Home = join(fixture.root, "home-legacy-v1");
    const v1Res = await restoreProjectBackup({
      backupPath: v1DbPath,
      cwd: fixture.repo,
      homeDir: v1Home,
    });
    assert.equal(v1Res.restored, true);
    assert.equal(v1Res.schemaVersion, 1);
    assert.equal(v1Res.scopeCurrentlyBound, false);
    const v1Init = initProject({ cwd: fixture.repo, homeDir: v1Home });
    assert.equal(v1Init.projectId, fixture.init.projectId);

    // 12. R2-L1: ac setup --uninstall text output redacts secret-like AGENTCARRY_HOME path.
    const uninstallFixture = createSetupCliFixture("ac-setup-uninstall-redact-");
    const secretAcHome = join(
      uninstallFixture.root,
      "sk-ant-api03-TESTSECRETUNINSTALL1234567890ABCD",
    );
    mkdirSync(secretAcHome, { recursive: true });
    const applyForUninstall = runSetupCliCapture(uninstallFixture, [
      "--host",
      "cursor",
      "--apply",
      "--no-skill",
    ]);
    assert.equal(applyForUninstall.code, 0, applyForUninstall.stderr);
    let uOut = "";
    let uErr = "";
    const prevAcHome = process.env.AGENTCARRY_HOME;
    process.env.AGENTCARRY_HOME = secretAcHome;
    try {
      const uCode = runCli(["setup", "--cwd", uninstallFixture.repo, "--uninstall"], {
        stdout: (s) => (uOut += s),
        stderr: (s) => (uErr += s),
      });
      assert.equal(uCode, 0, uErr);
      assert.equal(
        (uOut + uErr).includes("TESTSECRETUNINSTALL1234567890ABCD"),
        false,
        "ac setup --uninstall text output must redact secret-like AGENTCARRY_HOME",
      );
    } finally {
      if (prevAcHome === undefined) delete process.env.AGENTCARRY_HOME;
      else process.env.AGENTCARRY_HOME = prevAcHome;
    }

    // 13. R2 M-04: SDK approvedPlan path-normalization bypass (./SKILL.md) stays blocked.
    const dotPathFixture = createSetupCliFixture("ac-setup-sdk-dotpath-");
    const dotSkillPath = join(
      dotPathFixture.userHome,
      ".agents",
      "skills",
      "agentcarry",
      "SKILL.md",
    );
    const dotInspect = inspectSetup({
      cwd: dotPathFixture.repo,
      homeDir: dotPathFixture.userHome,
      agentCarryHomeDir: dotPathFixture.acHome,
      pathEnv: dotPathFixture.fakeBin,
      hosts: ["cursor"],
    });
    const dotMutated = {
      ...dotInspect,
      actions: dotInspect.actions.map((a) =>
        a.id === "shared-skill"
          ? {
              ...a,
              id: "repo-disguised",
              kind: "write_agents_bridge" as const,
              scope: "repo" as const,
              relativeTarget: ".agents/skills/agentcarry/./SKILL.md",
            }
          : a,
      ),
    };
    assert.throws(
      () =>
        applySetup({
          cwd: dotPathFixture.repo,
          homeDir: dotPathFixture.userHome,
          agentCarryHomeDir: dotPathFixture.acHome,
          pathEnv: dotPathFixture.fakeBin,
          hosts: ["cursor"],
          approvedPlan: dotMutated,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    assert.equal(existsSync(dotSkillPath), false);
  });
});
