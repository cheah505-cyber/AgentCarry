import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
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
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { core, runCli } from "../dist/index.js";
import type { CliIo } from "../dist/cli/shared.js";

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

function makeMemoryIo(): { readonly io: CliIo; readonly out: () => string; readonly err: () => string } {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      isInteractiveTty: true,
      confirmHumanApproval: () => true,
    },
    out: () => stdout,
    err: () => stderr,
  };
}

function sha256File(filePath: string): string {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

describe("Monorepo M5 + L1/L4 + SP1 hardening & restore structural verification", () => {
  it("rejects glob characters in verify_input_paths and reports absent exact entries clearly on ac verify", () => {
    assert.throws(
      () => core.validateVerifyInputPaths(["packages/*/uv.lock"]),
      (err: unknown) =>
        err instanceof core.ManifestError && err.code === "INVALID_VERIFY_INPUT_PATHS",
    );
    assert.throws(
      () => core.validateVerifyInputPaths(["packages/a/{uv,poetry}.lock"]),
      (err: unknown) =>
        err instanceof core.ManifestError && err.code === "INVALID_VERIFY_INPUT_PATHS",
    );

    const tmp = mkdtempSync(join(tmpdir(), "ac-l4-absent-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      const initRes = core.initProject({ cwd: repo, homeDir: acHome });
      writeFileSync(join(repo, ".gitignore"), ".env.local\n", "utf8");
      appendFileSync(initRes.manifestPath, 'verify_input_paths = [".env.local"]\n', "utf8");
      runGit(repo, ["add", ".agentcarry/project.toml", ".gitignore"]);
      runGit(repo, ["commit", "-m", "configure verify_input_paths"]);

      const human = { actorId: "human:test", actorType: "human" as const, sourceOrigin: "test" };
      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-ABSENT-1",
        title: "Check absent input notice",
        acceptanceCommand: "node --version",
        actor: human,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-ABSENT-1", actor: human });

      // --isolated-worktree must reject when verify_input_paths is non-empty
      assert.throws(
        () =>
          core.verifyScopedTask({
            cwd: repo,
            homeDir: acHome,
            taskId: "T-ABSENT-1",
            isolatedWorktree: true,
            actor: human,
          }),
        (err: unknown) =>
          err instanceof core.VerificationGateError &&
          err.code === "ISOLATED_WORKTREE_REQUIRES_CLEAN_TREE",
      );

      // Standard verify succeeds and surfaces absentInputPaths in both human and JSON output
      const cliText = makeMemoryIo();
      const rcText = runCli(["verify", "T-ABSENT-1", "--cwd", repo, "--home", acHome], cliText.io);
      assert.equal(rcText, 0, cliText.err());
      assert.match(cliText.out(), /Absent:\s+1 verify_input_paths/);
      assert.match(cliText.out(), /\.env\.local/);

      const cliJson = makeMemoryIo();
      const rcJson = runCli(
        ["verify", "T-ABSENT-1", "--cwd", repo, "--home", acHome, "--json"],
        cliJson.io,
      );
      assert.equal(rcJson, 0, cliJson.err());
      const parsed = JSON.parse(cliJson.out()) as {
        absentInputCount?: number;
        absentInputPaths?: string[];
      };
      assert.equal(parsed.absentInputCount, 1);
      assert.deepEqual(parsed.absentInputPaths, [".env.local"]);

      // Creating the previously absent gitignored file invalidates evidence on task done
      writeFileSync(join(repo, ".env.local"), "MODE=prod\n", "utf8");
      assert.throws(
        () => core.completeScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-ABSENT-1", actor: human }),
        (err: unknown) =>
          err instanceof core.VerificationGateError && err.code === "VERIFICATION_EVIDENCE_STALE",
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("protects cross-ecosystem lockfiles/workspace manifests, allows 128 protected paths, and hashes 6 MiB dirty lockfiles", () => {
    for (const rel of [
      "Cargo.lock",
      "packages/a/Cargo.lock",
      "uv.lock",
      "packages/py/uv.lock",
      "poetry.lock",
      "go.sum",
      "pnpm-workspace.yaml",
      "go.work",
      "Pipfile.lock",
      "Gemfile.lock",
      "composer.lock",
      "flake.lock",
    ]) {
      assert.equal(core.isProtectedTestOrConfigPath(rel), true, `expected protected: ${rel}`);
    }

    assert.equal(core.MAX_ALLOWED_PROTECTED_PATHS, 128);
    const valid128 = Array.from({ length: 128 }, (_, i) => `packages/p${i}/package.json`);
    assert.equal(core.validateAllowedProtectedPaths(valid128).length, 128);
    assert.throws(
      () => core.validateAllowedProtectedPaths([...valid128, "packages/p128/package.json"]),
      (err: unknown) =>
        err instanceof core.VerificationGateError && err.code === "INVALID_ALLOWED_PROTECTED_PATH",
    );

    // 6 MiB dirty lockfile succeeds via 64 KiB streaming hash; non-lockfile 5 MiB binary still fails without misleading "stage" wording
    const tmp = mkdtempSync(join(tmpdir(), "ac-dirty-lock6m-"));
    try {
      initTempGitRepo(tmp);
      const lockPayload = "k: v\n".repeat(1_200_000); // ~6 MB
      writeFileSync(join(tmp, "pnpm-lock.yaml"), lockPayload, "utf8");
      const snap = core.computeWorktreeContentSnapshot(tmp, "refs/heads/main");
      const entry = snap.dirtyEntries.find((e) => e.path === "pnpm-lock.yaml");
      assert.ok(entry);
      assert.equal(entry.digest, createHash("sha256").update(lockPayload, "utf8").digest("hex"));

      writeFileSync(join(tmp, "big.bin"), Buffer.alloc(5 * 1024 * 1024, 0x55));
      assert.throws(
        () => core.computeWorktreeContentSnapshot(tmp, "refs/heads/main"),
        (err: unknown) =>
          err instanceof core.VerificationGateError &&
          err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
          !err.message.toLowerCase().includes("or stage"),
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("blocks pre-verify stripping of verify_input_paths in --local-only mode via human closure policy anchoring", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-local-only-anchor-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      writeFileSync(join(repo, ".gitignore"), ".env.secret\n", "utf8");
      runGit(repo, ["add", ".gitignore"]);
      runGit(repo, ["commit", "-m", "ignore env"]);

      const initRes = core.initProject({ cwd: repo, homeDir: acHome, localOnly: true });
      const origManifest = readFileSync(initRes.manifestPath, "utf8");
      writeFileSync(initRes.manifestPath, `${origManifest}verify_input_paths = [".env.secret"]\n`, "utf8");
      writeFileSync(join(repo, ".env.secret"), "FLAG=v1\n", "utf8");

      const human = { actorId: "human:test", actorType: "human" as const, sourceOrigin: "test" };
      const agent = { actorId: "agent:test", actorType: "agent" as const, sourceOrigin: "test" };

      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-LOCAL-ANCHOR",
        title: "Protect local-only verify closure",
        acceptanceCommand: "node --version",
        actor: human,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-LOCAL-ANCHOR", actor: agent });
      core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-LOCAL-ANCHOR", actor: agent });

      // Tamper: non-interactive agent strips verify_input_paths from ignored manifest before re-verify / done
      writeFileSync(initRes.manifestPath, origManifest, "utf8");
      writeFileSync(join(repo, ".env.secret"), "FLAG=v2\n", "utf8");

      assert.throws(
        () => core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-LOCAL-ANCHOR", actor: agent }),
        (err: unknown) =>
          err instanceof core.VerificationGateError && err.code === "VERIFY_CLOSURE_POLICY_DRIFT",
      );

      assert.throws(
        () => core.completeScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-LOCAL-ANCHOR", actor: agent }),
        (err: unknown) =>
          err instanceof core.VerificationGateError &&
          err.code === "VERIFY_CLOSURE_POLICY_DRIFT" &&
          err.details?.auditRecorded === true,
      );

      const prov = core.generateProvenanceTrailer({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-LOCAL-ANCHOR",
      });
      assert.equal(prov.verified, false);
      assert.equal(prov.verifyValue, "unverified");

      // Human re-anchors policy via set-policy -> verify and done succeed
      core.setScopedTaskPolicy({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-LOCAL-ANCHOR",
        acceptanceCommand: "node --version",
        actor: human,
      });
      core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-LOCAL-ANCHOR", actor: agent });
      const done = core.completeScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-LOCAL-ANCHOR",
        actor: agent,
      });
      assert.equal(done.record.status, "done");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("restore canonical check rejects tampered table columns, dropped inline UNIQUE, and non-contiguous schema_migrations", async () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-restore-struct-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    const outDir = join(tmp, "backups");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    mkdirSync(outDir, { recursive: true });
    try {
      initTempGitRepo(repo);
      core.initProject({ cwd: repo, homeDir: acHome });
      runGit(repo, ["add", ".agentcarry/project.toml"]);
      runGit(repo, ["commit", "-m", "commit manifest"]);

      const makeTamperedBackup = async (
        suffix: string,
        mutateDb: (db: DatabaseSync) => void,
      ): Promise<string> => {
        const res = await core.createProjectBackup({
          cwd: repo,
          homeDir: acHome,
          outPath: join(outDir, `${suffix}.sqlite`),
        });
        const db = new DatabaseSync(res.backupPath);
        try {
          mutateDb(db);
        } finally {
          db.close();
        }
        // Recompute manifest SHA-256 & byte size so failure proves structural validation caught it.
        const manifest = JSON.parse(readFileSync(res.manifestPath, "utf8")) as Record<string, unknown>;
        manifest.dbSha256 = sha256File(res.backupPath);
        manifest.dbBytes = readFileSync(res.backupPath).length;
        writeFileSync(res.manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
        return res.backupPath;
      };

      // Case 1: Extra undeclared column in tasks
      const b1 = await makeTamperedBackup("extra-col", (db) => {
        db.exec("ALTER TABLE tasks ADD COLUMN unexpected_tag TEXT;");
      });
      await assert.rejects(
        () =>
          core.restoreProjectBackup({
            cwd: repo,
            backupPath: b1,
            homeDir: join(tmp, "restore-home-1"),
            force: false,
          }),
        (err: unknown) => err instanceof core.BackupError && err.code === "BACKUP_INTEGRITY_FAILED",
      );

      // Case 2: Non-contiguous schema_migrations (delete version=7 while keeping MAX=10)
      const b2 = await makeTamperedBackup("gap-mig", (db) => {
        db.exec("DELETE FROM schema_migrations WHERE version = 7;");
      });
      await assert.rejects(
        () =>
          core.restoreProjectBackup({
            cwd: repo,
            backupPath: b2,
            homeDir: join(tmp, "restore-home-2"),
            force: false,
          }),
        (err: unknown) => err instanceof core.BackupError && err.code === "BACKUP_INTEGRITY_FAILED",
      );

      // Case 3: Drop inline UNIQUE constraint from scopes while preserving named index
      const b3 = await makeTamperedBackup("drop-unique", (db) => {
        db.exec("PRAGMA foreign_keys = OFF;");
        db.exec(`
          CREATE TABLE scopes_tampered (
            scope_id TEXT PRIMARY KEY,
            workspace_id TEXT NOT NULL DEFAULT 'local-default',
            project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
            clone_instance_id TEXT NOT NULL,
            worktree_instance_id TEXT NOT NULL,
            clone_root_path TEXT NOT NULL,
            worktree_path TEXT NOT NULL,
            git_ref TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1),
            schema_version INTEGER NOT NULL DEFAULT 2,
            content_hash TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );
          INSERT INTO scopes_tampered SELECT * FROM scopes;
          DROP TABLE scopes;
          ALTER TABLE scopes_tampered RENAME TO scopes;
          CREATE INDEX IF NOT EXISTS idx_scopes_project ON scopes(project_id);
        `);
        db.exec("PRAGMA foreign_keys = ON;");
      });
      await assert.rejects(
        () =>
          core.restoreProjectBackup({
            cwd: repo,
            backupPath: b3,
            homeDir: join(tmp, "restore-home-3"),
            force: false,
          }),
        (err: unknown) => err instanceof core.BackupError && err.code === "BACKUP_INTEGRITY_FAILED",
      );

      // Control: untampered backup restores cleanly
      const clean = await core.createProjectBackup({
        cwd: repo,
        homeDir: acHome,
        outPath: join(outDir, "clean.sqlite"),
      });
      const restored = await core.restoreProjectBackup({
        cwd: repo,
        backupPath: clean.backupPath,
        homeDir: join(tmp, "restore-home-clean"),
        force: false,
      });
      assert.equal(restored.schemaVersion, core.SCHEMA_VERSION);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("prime --changed recalls tail-alphabet package L2 rules beyond 64 dirty files while keeping staticPrefixSha256 byte-stable", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-prime-l2-512-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(join(repo, "packages", "aaa"), { recursive: true });
    mkdirSync(join(repo, "packages", "zzz", "src"), { recursive: true });
    try {
      initTempGitRepo(repo);
      const initRes = core.initProject({ cwd: repo, homeDir: acHome });
      runGit(repo, ["add", ".agentcarry/project.toml"]);
      runGit(repo, ["commit", "-m", "commit manifest"]);

      // Promote an active L4 path-scoped L2 rule for packages/zzz/**
      const human = { actorId: "human:test", actorType: "human" as const, sourceOrigin: "test" };
      const added = core.addScopedMemory({
        cwd: repo,
        homeDir: acHome,
        tier: "L2_WARM",
        category: "convention",
        title: "Tail package rule",
        body: "Always validate zzz payload checksums before persisting.",
        originWhy: "Monorepo tail-package recall test (file:app.ts:1)",
        triggerCond: "When editing packages/zzz/**",
        pathGlobs: ["packages/zzz/**"],
        proposeOnly: true,
        actor: human,
      });
      core.promoteScopedMemory({
        cwd: repo,
        homeDir: acHome,
        entryId: added.record.entryId,
        actor: human,
      });

      // Create 80 dirty files alphabetically before packages/zzz/**
      for (let i = 0; i < 80; i += 1) {
        writeFileSync(
          join(repo, "packages", "aaa", `file-${String(i).padStart(3, "0")}.ts`),
          `export const n = ${i};\n`,
          "utf8",
        );
      }
      writeFileSync(join(repo, "packages", "zzz", "src", "mod.ts"), "export const z = 1;\n", "utf8");

      const primeChanged = core.primeScope({ cwd: repo, homeDir: acHome, changedPaths: true });
      const primePath = core.primeScope({
        cwd: repo,
        homeDir: acHome,
        paths: ["packages/zzz/src/mod.ts"],
      });
      const primeBare = core.primeScope({ cwd: repo, homeDir: acHome });

      assert.equal(primeChanged.staticPrefixSha256, primePath.staticPrefixSha256);
      assert.equal(primeChanged.staticPrefixSha256, primeBare.staticPrefixSha256);
      assert.ok(
        primeChanged.deliveredScopedL2.some((r) => r.entryId === added.record.entryId),
        "expected packages/zzz/** L2 rule to be delivered despite 80 preceding dirty files",
      );
      assert.equal(primeBare.deliveredScopedL2.length, 0);
      assert.equal(initRes.projectId, primeChanged.projectId);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("SP1: real git sparse-checkout cone repo keeps ac verify fail-closed while read-only ac prime succeeds", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-real-sparse-cone-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(join(repo, "packages", "a"), { recursive: true });
    mkdirSync(join(repo, "packages", "b"), { recursive: true });
    try {
      initTempGitRepo(repo);
      writeFileSync(join(repo, "packages", "a", "a.ts"), "export const a = 1;\n", "utf8");
      writeFileSync(join(repo, "packages", "b", "b.ts"), "export const b = 2;\n", "utf8");
      runGit(repo, ["add", "packages/a/a.ts", "packages/b/b.ts"]);
      runGit(repo, ["commit", "-m", "add packages"]);

      core.initProject({ cwd: repo, homeDir: acHome });
      runGit(repo, ["add", ".agentcarry/project.toml"]);
      runGit(repo, ["commit", "-m", "commit manifest"]);

      const human = { actorId: "human:test", actorType: "human" as const, sourceOrigin: "test" };
      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-SPARSE-1",
        title: "Verify sparse boundary",
        acceptanceCommand: "node --version",
        actor: human,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-SPARSE-1", actor: human });

      // Real cone sparse-checkout excluding packages/b
      runGit(repo, ["sparse-checkout", "init", "--cone"]);
      runGit(repo, ["sparse-checkout", "set", ".agentcarry", "packages/a"]);

      assert.throws(
        () => core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-SPARSE-1", actor: human }),
        (err: unknown) =>
          err instanceof core.VerificationGateError && err.code === "GIT_INDEX_FLAGGED_PATHS",
      );

      // Read-only prime still succeeds cleanly
      const primed = core.primeScope({ cwd: repo, homeDir: acHome, changedPaths: true });
      assert.ok(primed.fullText.includes("T-SPARSE-1"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
