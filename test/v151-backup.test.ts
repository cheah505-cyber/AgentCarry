import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, parse as parsePath } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";

import {
  BackupError,
  CORE_MIGRATIONS,
  ManifestError,
  addScopedTask,
  createProjectBackup,
  initProject,
  listScopedTasks,
  openNodeSqliteAdapter,
  primeScope,
  runMigrations,
  saveScopedHandoff,
  verifyProjectBackup,
} from "../dist/core/index.js";
import { runBackupCliAsync } from "../dist/cli/index.js";

function initTempGitRepo(root: string): void {
  execFileSync("git", ["init", "-b", "main"], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["config", "user.name", "AC Test"], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["config", "user.email", "ac-test@example.com"], {
    cwd: root,
    stdio: "ignore",
  });
  writeFileSync(join(root, "README.md"), "# Temp Repo\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: root, stdio: "ignore" });
  execFileSync("git", ["commit", "-m", "init"], { cwd: root, stdio: "ignore" });
}

function captureCliIo(): {
  readonly io: {
    stdout: (chunk: string) => void;
    stderr: (chunk: string) => void;
  };
  readonly getStdout: () => string;
  readonly getStderr: () => string;
} {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (chunk: string) => {
        out += chunk;
      },
      stderr: (chunk: string) => {
        err += chunk;
      },
    },
    getStdout: () => out,
    getStderr: () => err,
  };
}

test("ac backup creates a single-file WAL-consistent snapshot with manifest, 0600 perms, and passes verify + isolated restore drill", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "ac-backup-test-"));
  try {
    const repoDir = join(sandbox, "repo-alpha");
    const homeDir = join(sandbox, "ac-home");
    const restoreHomeDir = join(sandbox, "ac-home-restore");
    mkdirSync(repoDir, { recursive: true });
    initTempGitRepo(repoDir);

    const init = initProject({ cwd: repoDir, homeDir, slug: "alpha" });
    addScopedTask({
      cwd: repoDir,
      homeDir,
      taskId: "T-BKP-1",
      title: "Verify backup roundtrip",
      priority: "P0",
    });
    saveScopedHandoff({
      cwd: repoDir,
      homeDir,
      doneSummary: "Seeded task before backup",
      nextFirstAction: "Continue after restore",
    });

    // Keep an active WAL writer open while running backup() to verify live WAL consistency.
    const liveWriter = new DatabaseSync(init.dbPath);
    let backupRes;
    try {
      liveWriter.exec("PRAGMA journal_mode = WAL;");
      backupRes = await createProjectBackup({ cwd: repoDir, homeDir });

      // Post-backup write must NOT appear inside the point-in-time snapshot.
      addScopedTask({
        cwd: repoDir,
        homeDir,
        taskId: "T-POST-2",
        title: "Created after snapshot",
        priority: "P1",
      });
    } finally {
      liveWriter.close();
    }

    assert.equal(existsSync(backupRes.backupPath), true);
    assert.equal(existsSync(backupRes.manifestPath), true);
    assert.equal(existsSync(`${backupRes.backupPath}-wal`), false);
    assert.equal(existsSync(`${backupRes.backupPath}-shm`), false);
    assert.equal(backupRes.manifest.projectId, init.projectId);
    assert.equal(backupRes.manifest.slug, "alpha");
    assert.equal(backupRes.manifest.schemaVersion, 10);
    assert.equal(backupRes.manifest.scopeCount, 1);
    assert.equal(backupRes.manifest.integrityCheck, "ok");
    assert.match(backupRes.manifest.dbSha256, /^[a-f0-9]{64}$/);

    if (process.platform !== "win32") {
      assert.equal(statSync(backupRes.backupPath).mode & 0o777, 0o600);
      assert.equal(statSync(backupRes.manifestPath).mode & 0o777, 0o600);
    }

    // Read-only verify passes and does not leave transient WAL sidecars.
    const verified = verifyProjectBackup({
      backupPath: backupRes.backupPath,
      cwd: repoDir,
      homeDir,
    });
    assert.equal(verified.valid, true);
    assert.equal(verified.projectMatched, true);
    assert.equal(existsSync(`${backupRes.backupPath}-wal`), false);
    assert.equal(existsSync(`${backupRes.backupPath}-shm`), false);

    // Isolated restore drill: restore snapshot into a fresh AGENTCARRY_HOME and confirm
    // pre-backup data is intact while post-backup task is absent.
    const restoredProjectDir = join(restoreHomeDir, "projects", init.projectId);
    mkdirSync(restoredProjectDir, { recursive: true });
    copyFileSync(backupRes.backupPath, join(restoredProjectDir, "state.db"));

    const restoredTasks = listScopedTasks({ cwd: repoDir, homeDir: restoreHomeDir });
    assert.deepEqual(
      restoredTasks.tasks.map((t) => t.taskId),
      ["T-BKP-1"],
    );
    const restoredPrime = primeScope({ cwd: repoDir, homeDir: restoreHomeDir });
    assert.match(restoredPrime.fullText, /Seeded task before backup/);
    assert.doesNotMatch(restoredPrime.fullText, /T-POST-2/);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("ac backup refuses Git working tree outputs, existing files, symlinks, tampering, and cross-project mismatch", async () => {
  const sandbox = realpathSync.native(mkdtempSync(join(tmpdir(), "ac-backup-guard-")));
  try {
    const repoA = join(sandbox, "repo-a");
    const repoB = join(sandbox, "repo-b");
    const homeDir = join(sandbox, "ac-home");
    const outsideDir = join(sandbox, "outside");
    mkdirSync(repoA, { recursive: true });
    mkdirSync(repoB, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });
    initTempGitRepo(repoA);
    initTempGitRepo(repoB);

    initProject({ cwd: repoA, homeDir, slug: "repo-a" });
    initProject({ cwd: repoB, homeDir, slug: "repo-b" });

    // 1. Refuse writing inside own Git repo or another sibling Git repo.
    await assert.rejects(
      () => createProjectBackup({ cwd: repoA, homeDir, outPath: join(repoA, "leak.db") }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_OUTPUT_INSIDE_GIT_REPO",
    );
    await assert.rejects(
      () => createProjectBackup({ cwd: repoA, homeDir, outPath: join(repoB, "nested", "leak.db") }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_OUTPUT_INSIDE_GIT_REPO",
    );

    // 2. Refuse symlinked output dir.
    const linkDir = join(sandbox, "link-out");
    symlinkSync(outsideDir, linkDir);
    await assert.rejects(
      () => createProjectBackup({ cwd: repoA, homeDir, outPath: join(linkDir, "snap.db") }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_UNSAFE_PATH",
    );

    // 3. Explicit outside path succeeds, and second write to same path fails closed.
    const explicitFile = join(outsideDir, "repo-a-custom.db");
    const created = await createProjectBackup({ cwd: repoA, homeDir, outPath: explicitFile });
    assert.equal(created.backupPath, explicitFile);
    await assert.rejects(
      () => createProjectBackup({ cwd: repoA, homeDir, outPath: explicitFile }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_TARGET_EXISTS",
    );

    // 4. Cross-project verify mismatch fails closed.
    assert.throws(
      () => verifyProjectBackup({ backupPath: explicitFile, cwd: repoB, homeDir }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_PROJECT_MISMATCH",
    );

    // 5. Tampered backup bytes fail SHA-256 verification.
    const tamperedPath = join(outsideDir, "tampered.db");
    copyFileSync(explicitFile, tamperedPath);
    copyFileSync(created.manifestPath, `${tamperedPath}.manifest.json`);
    const bytes = readFileSync(tamperedPath);
    bytes[bytes.length - 1] = (bytes[bytes.length - 1]! ^ 0xff) & 0xff;
    writeFileSync(tamperedPath, bytes);
    assert.throws(
      () => verifyProjectBackup({ backupPath: tamperedPath, cwd: repoA, homeDir }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_SHA256_MISMATCH",
    );

    // 6. Missing manifest fails closed.
    const orphanPath = join(outsideDir, "orphan.db");
    copyFileSync(explicitFile, orphanPath);
    assert.throws(
      () => verifyProjectBackup({ backupPath: orphanPath, cwd: repoA, homeDir }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_MANIFEST_INVALID",
    );

    // 7. CLI JSON roundtrip works cleanly.
    const cliCreate = captureCliIo();
    const createCode = await runBackupCliAsync(
      ["--out", join(outsideDir, "cli-out"), "--cwd", repoA, "--home", homeDir, "--json"],
      cliCreate.io,
    );
    assert.equal(createCode, 0, cliCreate.getStderr());
    const parsedCreate = JSON.parse(cliCreate.getStdout()) as { backupPath: string };

    const cliVerify = captureCliIo();
    const verifyCode = await runBackupCliAsync(
      ["verify", parsedCreate.backupPath, "--cwd", repoA, "--home", homeDir, "--json"],
      cliVerify.io,
    );
    assert.equal(verifyCode, 0, cliVerify.getStderr());
    const parsedVerify = JSON.parse(cliVerify.getStdout()) as { valid: boolean; projectMatched: boolean };
    assert.equal(parsedVerify.valid, true);
    assert.equal(parsedVerify.projectMatched, true);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("ac backup audit regressions: preserves pre-existing dir mode, rejects dangling symlinks, bare Git repos, filesystem root, and secret-bearing paths", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "ac-backup-audit1-"));
  try {
    const repoDir = join(sandbox, "repo-main");
    const homeDir = join(sandbox, "ac-home");
    const existingUserDir = join(sandbox, "existing-0755");
    const bareRepoDir = join(sandbox, "bare-repo.git");
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(existingUserDir, { recursive: true });
    mkdirSync(bareRepoDir, { recursive: true });
    if (process.platform !== "win32") {
      chmodSync(existingUserDir, 0o755);
    }
    initTempGitRepo(repoDir);
    execFileSync("git", ["init", "--bare", "-q"], { cwd: bareRepoDir });
    initProject({ cwd: repoDir, homeDir, slug: "audit-main" });

    // 1. Pre-existing 0755 directory mode must NOT be narrowed to 0700 (B-03 / M12).
    const res = await createProjectBackup({ cwd: repoDir, homeDir, outPath: existingUserDir });
    assert.equal(existsSync(res.backupPath), true);
    if (process.platform !== "win32") {
      assert.equal(statSync(existingUserDir).mode & 0o777, 0o755);
      assert.equal(statSync(res.backupPath).mode & 0o777, 0o600);
      assert.equal(statSync(res.manifestPath).mode & 0o777, 0o600);
    }

    // 2. Dangling symlink rejected as BACKUP_UNSAFE_PATH (L1).
    if (process.platform !== "win32") {
      const danglingLink = join(sandbox, "dangling-link");
      symlinkSync(join(sandbox, "does-not-exist-target"), danglingLink);
      await assert.rejects(
        () => createProjectBackup({ cwd: repoDir, homeDir, outPath: join(danglingLink, "snap.db") }),
        (err: unknown) => err instanceof BackupError && err.code === "BACKUP_UNSAFE_PATH",
      );
    }

    // 3. Bare Git repository rejected as BACKUP_OUTPUT_INSIDE_GIT_REPO (B-02 / L2).
    await assert.rejects(
      () => createProjectBackup({ cwd: repoDir, homeDir, outPath: join(bareRepoDir, "leak.db") }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_OUTPUT_INSIDE_GIT_REPO",
    );

    // 4. Filesystem root rejected as BACKUP_UNSAFE_PATH (B-03).
    const fsRoot = parsePath(sandbox).root;
    await assert.rejects(
      () => createProjectBackup({ cwd: repoDir, homeDir, outPath: fsRoot }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_UNSAFE_PATH",
    );

    // 5. Output path containing a high-confidence secret pattern rejected (M-05).
    await assert.rejects(
      () =>
        createProjectBackup({
          cwd: repoDir,
          homeDir,
          outPath: join(sandbox, "sk-ant-api03-TESTSECRETVALUE1234567890ABCDEF.db"),
        }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_UNSAFE_PATH",
    );

    // 6. Symlinked AGENTCARRY_HOME (simulating ostree /home -> /var/home or user-linked AC home)
    // succeeds when trusted home is canonicalized, while symlinks INSIDE backups/ remain blocked (R2-M2).
    if (process.platform !== "win32") {
      const linkedAcHome = join(sandbox, "linked-ac-home");
      symlinkSync(homeDir, linkedAcHome);
      const fromLinkedHome = await createProjectBackup({ cwd: repoDir, homeDir: linkedAcHome });
      assert.equal(existsSync(fromLinkedHome.backupPath), true);
    }
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("ac backup verify audit regressions: manifest cross-checks, sidecar guard, fresh-clone disaster recovery, and strict --cwd validation (R2-M1/R2-H5/H-06)", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "ac-backup-audit2-"));
  try {
    const repoDir = join(sandbox, "repo-init");
    const repoOther = join(sandbox, "repo-other");
    const uninitRepoDir = join(sandbox, "repo-uninit");
    const nonGitDir = join(sandbox, "not-a-repo");
    const homeDir = join(sandbox, "ac-home");
    const freshMachineHome = join(sandbox, "fresh-machine-home");
    const outDir = join(sandbox, "out");
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(repoOther, { recursive: true });
    mkdirSync(uninitRepoDir, { recursive: true });
    mkdirSync(nonGitDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });
    initTempGitRepo(repoDir);
    initTempGitRepo(repoOther);
    initTempGitRepo(uninitRepoDir);
    initProject({ cwd: repoDir, homeDir, slug: "verified-slug" });
    initProject({ cwd: repoOther, homeDir, slug: "other-slug" });

    // Commit .agentcarry/project.toml so a fresh git clone simulates real disaster recovery (R2-M1).
    execFileSync("git", ["add", ".agentcarry/project.toml"], { cwd: repoDir, stdio: "ignore" });
    execFileSync("git", ["commit", "-q", "-m", "track manifest"], { cwd: repoDir, stdio: "ignore" });
    const freshCloneDir = join(sandbox, "fresh-clone");
    execFileSync("git", ["clone", "-q", repoDir, freshCloneDir], { stdio: "ignore" });

    const created = await createProjectBackup({ cwd: repoDir, homeDir, outPath: outDir });
    const otherBackup = await createProjectBackup({ cwd: repoOther, homeDir, outPath: outDir });
    const origManifest = JSON.parse(readFileSync(created.manifestPath, "utf8")) as Record<string, unknown>;

    // 1. Standalone verify in a non-Git directory succeeds with projectMatched: null, boundState: "standalone".
    const standalone = verifyProjectBackup({
      backupPath: created.backupPath,
      cwd: nonGitDir,
      homeDir,
    });
    assert.equal(standalone.valid, true);
    assert.equal(standalone.projectMatched, null);
    assert.equal(standalone.boundState, "standalone");

    // 2. Disaster-recovery fresh clone (tracked .agentcarry/project.toml, NO local state.db yet):
    // matching backup verifies & matches project; wrong-project backup fails closed! (R2-M1)
    const freshMatch = verifyProjectBackup({
      backupPath: created.backupPath,
      cwd: freshCloneDir,
      homeDir: freshMachineHome,
    });
    assert.equal(freshMatch.valid, true);
    assert.equal(freshMatch.projectMatched, true);
    assert.equal(freshMatch.boundState, "manifest_only_not_initialized");

    assert.throws(
      () =>
        verifyProjectBackup({
          backupPath: otherBackup.backupPath,
          cwd: freshCloneDir,
          homeDir: freshMachineHome,
        }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_PROJECT_MISMATCH",
    );

    // 3. Uninitialized Git repo without project.toml reports explicit boundState: "repo_uninitialized" (R2-M1).
    const uninitRes = verifyProjectBackup({
      backupPath: created.backupPath,
      cwd: uninitRepoDir,
      homeDir,
    });
    assert.equal(uninitRes.valid, true);
    assert.equal(uninitRes.projectMatched, null);
    assert.equal(uninitRes.boundState, "repo_uninitialized");

    // 4. Nonexistent --cwd and file/dangling symlink --cwd MUST throw BACKUP_UNSAFE_PATH (R2-H5 / R3-L6).
    assert.throws(
      () =>
        verifyProjectBackup({
          backupPath: created.backupPath,
          cwd: join(sandbox, "does-not-exist-cwd"),
          homeDir,
        }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_UNSAFE_PATH",
    );
    if (process.platform !== "win32") {
      const regularFile = join(sandbox, "not-a-dir.txt");
      writeFileSync(regularFile, "hi\n", "utf8");
      const symToFile = join(sandbox, "sym-to-file");
      symlinkSync(regularFile, symToFile);
      assert.throws(
        () =>
          verifyProjectBackup({
            backupPath: created.backupPath,
            cwd: symToFile,
            homeDir,
          }),
        (err: unknown) => err instanceof BackupError && err.code === "BACKUP_UNSAFE_PATH",
      );
    }

    // 4b. Broken .git gitfile + tracked .agentcarry/project.toml MUST throw BACKUP_FAILED, NEVER standalone (R2-H5).
    const brokenRepo = join(sandbox, "broken-gitfile-repo");
    mkdirSync(join(brokenRepo, ".agentcarry"), { recursive: true });
    writeFileSync(join(brokenRepo, ".git"), "gitdir: /nonexistent-git-dir-xyz\n", "utf8");
    copyFileSync(join(repoDir, ".agentcarry", "project.toml"), join(brokenRepo, ".agentcarry", "project.toml"));
    assert.throws(
      () =>
        verifyProjectBackup({
          backupPath: created.backupPath,
          cwd: brokenRepo,
          homeDir,
        }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_FAILED",
    );

    // 5. Corrupt .agentcarry/project.toml MUST throw ManifestError, never swallowed (R2-H5).
    const corruptRepo = join(sandbox, "repo-corrupt");
    mkdirSync(corruptRepo, { recursive: true });
    initTempGitRepo(corruptRepo);
    mkdirSync(join(corruptRepo, ".agentcarry"), { recursive: true });
    writeFileSync(join(corruptRepo, ".agentcarry", "project.toml"), "invalid = [unclosed\n", "utf8");
    assert.throws(
      () =>
        verifyProjectBackup({
          backupPath: created.backupPath,
          cwd: corruptRepo,
          homeDir,
        }),
      (err: unknown) => err instanceof ManifestError,
    );

    // 6. Tampered manifest fields (slug, scopeCount, scopes, dbFileName) fail closed (M5 / H-06).
    const mutateAndAssertInvalid = (label: string, patch: Record<string, unknown>) => {
      const mPath = join(outDir, `tamper-${label}.manifest.json`);
      writeFileSync(mPath, JSON.stringify({ ...origManifest, ...patch }, null, 2), "utf8");
      assert.throws(
        () =>
          verifyProjectBackup({
            backupPath: created.backupPath,
            manifestPath: mPath,
            cwd: repoDir,
            homeDir,
          }),
        (err: unknown) => err instanceof BackupError && err.code === "BACKUP_MANIFEST_INVALID",
        `Expected BACKUP_MANIFEST_INVALID for ${label}`,
      );
    };
    mutateAndAssertInvalid("slug", { slug: "wrong-slug" });
    mutateAndAssertInvalid("scopeCount", { scopeCount: 99 });
    mutateAndAssertInvalid("scopes", { scopes: [] });
    mutateAndAssertInvalid("dbFileName", { dbFileName: "other-name.db" });

    // 7. Stray -wal sidecar adjacent to backup fails closed (integrity guard).
    const withSidecar = join(outDir, "sidecar-copy.db");
    copyFileSync(created.backupPath, withSidecar);
    writeFileSync(
      `${withSidecar}.manifest.json`,
      JSON.stringify({ ...origManifest, dbFileName: "sidecar-copy.db" }, null, 2),
      "utf8",
    );
    writeFileSync(`${withSidecar}-wal`, "stray-wal-bytes", "utf8");
    assert.throws(
      () => verifyProjectBackup({ backupPath: withSidecar, cwd: repoDir, homeDir }),
      (err: unknown) => err instanceof BackupError && err.code === "BACKUP_INTEGRITY_FAILED",
    );
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});

test("ac backup proves real overlapping child-process WAL commits and authentic physical Schema v7 DB compatibility (R2-H9)", async () => {
  const sandbox = mkdtempSync(join(tmpdir(), "ac-backup-conc-"));
  try {
    const repoDir = join(sandbox, "repo-conc");
    const homeDir = join(sandbox, "ac-home");
    const outDir = join(sandbox, "out");
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(outDir, { recursive: true });
    initTempGitRepo(repoDir);
    const init = initProject({ cwd: repoDir, homeDir, slug: "conc-proj" });

    // Seed auxiliary table + payload so backup spans multiple pages while child commits live WAL rows.
    const prepDb = new DatabaseSync(init.dbPath);
    try {
      prepDb.exec("CREATE TABLE IF NOT EXISTS _conc_probe (id INTEGER PRIMARY KEY AUTOINCREMENT, payload TEXT);");
    } finally {
      prepDb.close();
    }

    const readyFile = join(sandbox, "writer-ready");
    const midTriggerFile = join(sandbox, "mid-backup-trigger");
    const midDoneFile = join(sandbox, "mid-backup-done");
    const writerScript = `
      const fs = require("node:fs");
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(process.argv[1]);
      const readyPath = process.argv[2];
      const triggerPath = process.argv[3];
      const donePath = process.argv[4];
      db.exec("PRAGMA busy_timeout = 5000;");
      db.exec("PRAGMA journal_mode = WAL;");
      const stmt = db.prepare("INSERT INTO _conc_probe (payload) VALUES (?)");
      const pad = "x".repeat(2048);
      for (let i = 1; i <= 25; i++) {
        stmt.run("pre-" + i + "-" + pad);
      }
      fs.writeFileSync(readyPath, "ready", "utf8");
      const waitDeadline = Date.now() + 8000;
      const poll = setInterval(() => {
        if (fs.existsSync(triggerPath)) {
          clearInterval(poll);
          for (let i = 26; i <= 60; i++) {
            stmt.run("mid-" + i + "-" + pad);
          }
          fs.writeFileSync(donePath, "done", "utf8");
          db.close();
          process.exit(0);
        } else if (Date.now() > waitDeadline) {
          clearInterval(poll);
          console.error("Timed out waiting for mid-backup trigger");
          db.close();
          process.exit(2);
        }
      }, 5);
    `;
    let childStderr = "";
    const child = spawn(
      process.execPath,
      ["-e", writerScript, init.dbPath, readyFile, midTriggerFile, midDoneFile],
      { stdio: ["ignore", "ignore", "pipe"] },
    );
    child.stderr.on("data", (chunk: Buffer) => {
      childStderr += chunk.toString("utf8");
    });

    let snapPath = "";
    let midStepTriggered = false;
    let midDoneObservedInsideProgress = false;
    try {
      // Deterministic two-way handshake: child commits 25 rows -> backup hits first intermediate page ->
      // backup signals child to commit rows 26..60 DURING backup -> progress callback MUST observe
      // midDoneFile BEFORE returning (closes R2-H9 Round-4 negative control).
      const deadline = Date.now() + 5000;
      while (!existsSync(readyFile)) {
        if (Date.now() > deadline) {
          throw new Error(`Child WAL writer did not signal ready (stderr=${childStderr})`);
        }
        await new Promise((r) => setTimeout(r, 10));
      }
      const sleepBuf = new Int32Array(new SharedArrayBuffer(4));
      const snap = await createProjectBackup({
        cwd: repoDir,
        homeDir,
        outPath: outDir,
        pagesPerStep: 2,
        onProgress: ({ totalPages, remainingPages }) => {
          if (!midStepTriggered && remainingPages > 0 && remainingPages < totalPages) {
            midStepTriggered = true;
            writeFileSync(midTriggerFile, "go", "utf8");
            const midWaitEnd = Date.now() + 3000;
            while (!existsSync(midDoneFile) && Date.now() < midWaitEnd) {
              Atomics.wait(sleepBuf, 0, 0, 5);
            }
            midDoneObservedInsideProgress = existsSync(midDoneFile);
          }
        },
      });
      snapPath = snap.backupPath;
      assert.equal(midStepTriggered, true, "Backup must have executed an intermediate progress step");
      assert.equal(
        midDoneObservedInsideProgress,
        true,
        "Child MUST commit mid-backup rows BEFORE onProgress returns (non-overlapping delayed trigger fails)",
      );
      const verified = verifyProjectBackup({ backupPath: snap.backupPath, cwd: repoDir, homeDir });
      assert.equal(verified.valid, true);
      assert.equal(existsSync(`${snap.backupPath}-wal`), false);
    } finally {
      const exitCode = await new Promise<number | null>((resolveChild) => {
        if (child.exitCode !== null) {
          resolveChild(child.exitCode);
          return;
        }
        child.once("exit", (code) => resolveChild(code));
        setTimeout(() => {
          try {
            child.kill("SIGKILL");
          } catch {
            // ignore
          }
          resolveChild(-1);
        }, 5000);
      });
      assert.equal(exitCode, 0, `Child WAL writer must exit 0 (stderr=${childStderr})`);
    }

    // Verify snapshot contains a valid committed prefix (25 <= snapCount <= liveCount === 60).
    const liveCheck = new DatabaseSync(init.dbPath, { readOnly: true });
    const snapCheck = new DatabaseSync(snapPath, { readOnly: true });
    try {
      const liveRows = (liveCheck.prepare("SELECT COUNT(*) AS c FROM _conc_probe;").get() as { c: number }).c;
      const snapRows = (snapCheck.prepare("SELECT COUNT(*) AS c FROM _conc_probe;").get() as { c: number }).c;
      assert.equal(liveRows, 60);
      assert.ok(snapRows >= 25 && snapRows <= 60, `Expected 25 <= snapRows <= 60, got ${snapRows}`);
    } finally {
      liveCheck.close();
      snapCheck.close();
    }

    // Authentic physical Schema v7 DB test: build DB using ONLY CORE_MIGRATIONS <= 7 (no v8 columns!).
    const repoV7 = join(sandbox, "repo-v7");
    const homeV7 = join(sandbox, "ac-home-v7");
    const outV7 = join(sandbox, "out-v7");
    mkdirSync(repoV7, { recursive: true });
    mkdirSync(outV7, { recursive: true });
    initTempGitRepo(repoV7);
    const initV7 = initProject({ cwd: repoV7, homeDir: homeV7, slug: "legacy-v7" });

    // Read bound project/scope row data, then replace state.db with an authentic v1..v7 physical schema DB.
    const oldDb = new DatabaseSync(initV7.dbPath, { readOnly: true });
    const projRow = oldDb
      .prepare("SELECT * FROM projects WHERE project_id = ?")
      .get(initV7.projectId) as {
      project_id: string;
      workspace_id: string;
      slug: string;
      canonical_root_path: string;
      state: string;
      token_budget: number;
      revision: number;
      content_hash: string;
      created_at: string;
      updated_at: string;
    };
    const scopeRow = oldDb
      .prepare("SELECT * FROM scopes WHERE project_id = ?")
      .get(initV7.projectId) as {
      scope_id: string;
      workspace_id: string;
      project_id: string;
      clone_instance_id: string;
      worktree_instance_id: string;
      clone_root_path: string;
      worktree_path: string;
      git_ref: string;
      revision: number;
      content_hash: string;
      created_at: string;
      updated_at: string;
    };
    oldDb.close();
    rmSync(initV7.dbPath, { force: true });
    rmSync(`${initV7.dbPath}-wal`, { force: true });
    rmSync(`${initV7.dbPath}-shm`, { force: true });

    const adapterV7 = openNodeSqliteAdapter(initV7.dbPath);
    try {
      const migRes = runMigrations(adapterV7, CORE_MIGRATIONS.filter((m) => m.version <= 7));
      assert.equal(migRes.currentVersion, 7);
      adapterV7.run(
        `INSERT INTO projects (project_id, workspace_id, slug, canonical_root_path, state, token_budget, revision, schema_version, content_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          projRow.project_id,
          projRow.workspace_id,
          projRow.slug,
          projRow.canonical_root_path,
          projRow.state,
          projRow.token_budget,
          projRow.revision,
          7,
          projRow.content_hash,
          projRow.created_at,
          projRow.updated_at,
        ],
      );
      adapterV7.run(
        `INSERT INTO scopes (scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id, clone_root_path, worktree_path, git_ref, revision, schema_version, content_hash, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          scopeRow.scope_id,
          scopeRow.workspace_id,
          scopeRow.project_id,
          scopeRow.clone_instance_id,
          scopeRow.worktree_instance_id,
          scopeRow.clone_root_path,
          scopeRow.worktree_path,
          scopeRow.git_ref,
          scopeRow.revision,
          7,
          scopeRow.content_hash,
          scopeRow.created_at,
          scopeRow.updated_at,
        ],
      );
    } finally {
      adapterV7.close();
    }

    const assertPhysicalV7 = (dbFile: string) => {
      const db = new DatabaseSync(dbFile, { readOnly: true });
      try {
        const ver = (db.prepare("SELECT MAX(version) AS v FROM schema_migrations;").get() as { v: number }).v;
        assert.equal(ver, 7);
        const taskCols = (db.prepare("PRAGMA table_info(tasks);").all() as Array<{ name: string }>).map((c) => c.name);
        assert.equal(taskCols.includes("max_verify_attempts"), true, "v7 column must exist");
        assert.equal(taskCols.includes("baseline_git_head_sha"), false, "v8 column must NOT exist");
        assert.equal(taskCols.includes("allowed_protected_paths_json"), false, "v8 column must NOT exist");
      } finally {
        db.close();
      }
    };

    assertPhysicalV7(initV7.dbPath);
    const v7Snap = await createProjectBackup({ cwd: repoV7, homeDir: homeV7, outPath: outV7 });
    assert.equal(v7Snap.manifest.schemaVersion, 7);
    const v7Verified = verifyProjectBackup({
      backupPath: v7Snap.backupPath,
      cwd: repoV7,
      homeDir: homeV7,
    });
    assert.equal(v7Verified.valid, true);
    assert.equal(v7Verified.actualSchemaVersion, 7);

    // BOTH source DB and backed-up snapshot remain genuine physical v7!
    assertPhysicalV7(initV7.dbPath);
    assertPhysicalV7(v7Snap.backupPath);
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
});
