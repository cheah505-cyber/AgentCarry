import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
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
import { join } from "node:path";
import { describe, it } from "node:test";

import { core, runCli } from "../dist/index.js";

const {
  AgentCarryStore,
  CORE_MIGRATIONS,
  ManifestError,
  NestedManifestAmbiguityError,
  NotAGitRepositoryError,
  PathEscapeError,
  ScopeNotInitializedError,
  deriveScopeId,
  ensureLocalInstanceIdentity,
  initProject,
  openNodeSqliteAdapter,
  publishFileExclusiveUnderRoot,
  readSmallRegularFileUnderRoot,
  resolveBoundScope,
  resolveGitContext,
  runMigrations,
} = core;

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempGitRepo(rootDir: string, name: string): string {
  const repoDir = join(rootDir, name);
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "Test User"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repoDir, "README.md"), `# ${name}\n`, "utf8");
  git(repoDir, ["add", "README.md"]);
  git(repoDir, ["commit", "-m", "initial commit"]);
  return realpathSync.native(repoDir);
}

function withSandbox<T>(fn: (sandboxDir: string) => T): T {
  const sandbox = mkdtempSync(join(tmpdir(), "agentcarry-ac004-"));
  try {
    return fn(realpathSync.native(sandbox));
  } finally {
    rmSync(sandbox, { recursive: true, force: true });
  }
}

describe("AC-004 scope router, symlink safety, worktree/clone isolation, and ac init", () => {
  it("initializes idempotently from a subdirectory (including ..cache & unborn repo) without overwriting manifest or .git/config", () => {
    withSandbox((sandbox) => {
      // 1) Unborn branch (no commits yet) + dot-prefixed `..cache` subdir (M6).
      const unbornRepo = join(sandbox, "unborn-app");
      mkdirSync(unbornRepo, { recursive: true });
      git(unbornRepo, ["init", "-b", "main"]);
      const dotCacheSub = join(unbornRepo, "..cache", "nested");
      mkdirSync(dotCacheSub, { recursive: true });

      const home = join(sandbox, "ac-home");
      const unbornInit = initProject({ cwd: dotCacheSub, homeDir: home });
      assert.equal(unbornInit.gitRef, "refs/heads/main");
      assert.equal(unbornInit.worktreePath, realpathSync.native(unbornRepo));
      const unbornBound = resolveBoundScope({ cwd: dotCacheSub, homeDir: home });
      assert.equal(unbornBound.scopeId, unbornInit.scopeId);

      // Verify default CLI actor is recorded as cli_unverified, never human (M4).
      const unbornDb = openNodeSqliteAdapter(unbornInit.dbPath, { readOnly: true });
      try {
        const events = new AgentCarryStore(unbornDb).listAuditEvents(unbornInit.projectId);
        assert.ok(events.length >= 2);
        assert.equal(events[0]?.actorType, "cli_unverified");
      } finally {
        unbornDb.close();
      }

      // 2) Normal committed repo with deep subdir + trailing-space directory name on POSIX (M6).
      const repo = createTempGitRepo(sandbox, process.platform === "win32" ? "demo app" : "demo app ");
      const subDir = join(repo, "packages", "api", "src");
      mkdirSync(subDir, { recursive: true });

      const gitConfigBefore = readFileSync(join(repo, ".git", "config"), "utf8");
      const first = initProject({ cwd: subDir, homeDir: home });
      assert.equal(first.manifestCreated, true);
      assert.equal(first.projectCreated, true);
      assert.equal(first.scopeCreated, true);
      assert.equal(first.worktreePath, repo);
      assert.equal(first.dbPath, join(home, "projects", first.projectId, "state.db"));
      assert.equal(existsSync(join(repo, ".agentcarry", "local")), false);

      const manifestAfterFirst = readFileSync(first.manifestPath, "utf8");
      const second = initProject({ cwd: repo, homeDir: home, slug: "attempted-overwrite" });
      assert.equal(second.manifestCreated, false);
      assert.equal(second.projectCreated, false);
      assert.equal(second.scopeCreated, false);
      assert.equal(second.projectId, first.projectId);
      assert.equal(second.scopeId, first.scopeId);
      assert.equal(readFileSync(first.manifestPath, "utf8"), manifestAfterFirst);
      assert.equal(readFileSync(join(repo, ".git", "config"), "utf8"), gitConfigBefore);
    });
  });

  it("blocks a new repository at a reused path from inheriting an old clone's scope (B1)", () => {
    withSandbox((sandbox) => {
      const home = join(sandbox, "ac-home");
      const reusedPath = join(sandbox, "reused-slot");

      // Create original repo at reusedPath, init it, and store a task.
      mkdirSync(reusedPath, { recursive: true });
      git(reusedPath, ["init", "-b", "main"]);
      const initOld = initProject({ cwd: reusedPath, homeDir: home });
      const dbOld = openNodeSqliteAdapter(initOld.dbPath);
      try {
        new AgentCarryStore(dbOld).createTask({
          taskId: "T-OLD-CLONE",
          projectId: initOld.projectId,
          scopeId: initOld.scopeId,
          title: "Must never leak to replacement repo",
          actor: { actorType: "human", actorId: "human:will", sourceOrigin: "cli" },
        });
      } finally {
        dbOld.close();
      }

      // Move old repo aside and create a brand-new Git repo at the exact same path,
      // copying only the Git-tracked `.agentcarry/project.toml` and keeping branch `main`.
      const archivedOldPath = join(sandbox, "moved-old-slot");
      renameSync(reusedPath, archivedOldPath);

      mkdirSync(reusedPath, { recursive: true });
      git(reusedPath, ["init", "-b", "main"]);
      mkdirSync(join(reusedPath, ".agentcarry"), { recursive: true });
      copyFileSync(
        join(archivedOldPath, ".agentcarry", "project.toml"),
        join(reusedPath, ".agentcarry", "project.toml"),
      );

      // Without explicit `ac init`, the replacement repo MUST be rejected!
      assert.throws(
        () => resolveBoundScope({ cwd: reusedPath, homeDir: home }),
        ScopeNotInitializedError,
      );

      // Explicit `ac init` assigns fresh local instance IDs and starts an empty scope.
      const initNew = initProject({ cwd: reusedPath, homeDir: home });
      assert.equal(initNew.projectId, initOld.projectId);
      assert.notEqual(initNew.cloneInstanceId, initOld.cloneInstanceId);
      assert.notEqual(initNew.worktreeInstanceId, initOld.worktreeInstanceId);
      assert.notEqual(initNew.scopeId, initOld.scopeId);

      const dbVerify = openNodeSqliteAdapter(initNew.dbPath, { readOnly: true });
      try {
        const store = new AgentCarryStore(dbVerify);
        assert.deepEqual(store.listTasks(initNew.projectId, initNew.scopeId), []);
        assert.deepEqual(
          store.listTasks(initOld.projectId, initOld.scopeId).map((t) => t.taskId),
          ["T-OLD-CLONE"],
        );
      } finally {
        dbVerify.close();
      }
    });
  });

  it("canonicalizes external symlink aliases, rejects out-of-root symlinks, and blocks home/projects symlink redirection (H6)", () => {
    withSandbox((sandbox) => {
      const repo = createTempGitRepo(sandbox, "real-repo");
      const subDir = join(repo, "src", "core");
      mkdirSync(subDir, { recursive: true });

      // External alias into repo works.
      const aliasRepo = join(sandbox, "alias-repo");
      symlinkSync(repo, aliasRepo, "dir");
      const home = join(sandbox, "ac-home");
      const viaAlias = initProject({ cwd: join(aliasRepo, "src", "core"), homeDir: home });
      const viaReal = initProject({ cwd: subDir, homeDir: home });
      assert.equal(viaAlias.worktreePath, repo);
      assert.equal(viaAlias.scopeId, viaReal.scopeId);

      // In-repo symlinks escaping repo are rejected.
      const outsideRepo = createTempGitRepo(sandbox, "outside-repo");
      const outsidePlainDir = join(sandbox, "outside-plain");
      mkdirSync(outsidePlainDir, { recursive: true });
      symlinkSync(outsidePlainDir, join(repo, "escape-plain"), "dir");
      symlinkSync(outsideRepo, join(repo, "escape-other-repo"), "dir");
      assert.throws(() => initProject({ cwd: join(repo, "escape-plain"), homeDir: home }), PathEscapeError);
      assert.throws(() => initProject({ cwd: join(repo, "escape-other-repo"), homeDir: home }), PathEscapeError);

      // Symlinked `home/projects` redirecting outside home must be rejected (H6).
      const hijackedHome = join(sandbox, "hijacked-home");
      const outsideStoreTarget = join(sandbox, "outside-store");
      mkdirSync(hijackedHome, { recursive: true });
      mkdirSync(outsideStoreTarget, { recursive: true });
      symlinkSync(outsideStoreTarget, join(hijackedHome, "projects"), "dir");

      assert.throws(
        () => initProject({ cwd: repo, homeDir: hijackedHome }),
        PathEscapeError,
      );
      assert.equal(existsSync(join(outsideStoreTarget, viaAlias.projectId)), false);

      // Symlinked manifest pointing outside repo must be rejected.
      const guarded = createTempGitRepo(sandbox, "manifest-symlink-repo");
      const outsideManifest = join(outsidePlainDir, "evil.toml");
      writeFileSync(
        outsideManifest,
        'schema_version = 1\nproject_id = "ac_proj_evil1234"\nslug = "evil"\ntoken_budget = 2400\n',
        "utf8",
      );
      mkdirSync(join(guarded, ".agentcarry"), { recursive: true });
      symlinkSync(outsideManifest, join(guarded, ".agentcarry", "project.toml"), "file");
      assert.throws(() => initProject({ cwd: guarded, homeDir: home }), PathEscapeError);

      // Deterministic ancestor-directory & repo-root swap TOCTOU on BOTH read and first publication must fail (H6).
      const swapRepo = createTempGitRepo(sandbox, "ancestor-swap-repo");
      const externalDir = join(sandbox, "external-dir");
      mkdirSync(externalDir, { recursive: true });
      writeFileSync(
        join(externalDir, "project.toml"),
        'schema_version = 1\nproject_id = "ac_proj_ext9999"\nslug = "ext"\ntoken_budget = 2400\n',
        "utf8",
      );
      mkdirSync(join(swapRepo, ".agentcarry"), { recursive: true });
      writeFileSync(
        join(swapRepo, ".agentcarry", "project.toml"),
        'schema_version = 1\nproject_id = "ac_proj_legit99"\nslug = "legit"\ntoken_budget = 2400\n',
        "utf8",
      );

      // 1) Subdirectory (.agentcarry) swapped before read
      assert.throws(
        () =>
          readSmallRegularFileUnderRoot(swapRepo, join(".agentcarry", "project.toml"), 64 * 1024, {
            onBeforeOpenForTest: () => {
              rmSync(join(swapRepo, ".agentcarry"), { recursive: true, force: true });
              symlinkSync(externalDir, join(swapRepo, ".agentcarry"), "dir");
            },
          }),
        PathEscapeError,
      );

      // 2) Entire authorized repo root swapped to external symlink before read
      const rootSwapRepo = createTempGitRepo(sandbox, "root-swap-read-repo");
      const externalRoot = join(sandbox, "external-root");
      mkdirSync(join(externalRoot, ".agentcarry"), { recursive: true });
      writeFileSync(
        join(externalRoot, ".agentcarry", "project.toml"),
        'schema_version = 1\nproject_id = "ac_proj_extroot"\nslug = "extroot"\ntoken_budget = 2400\n',
        "utf8",
      );
      mkdirSync(join(rootSwapRepo, ".agentcarry"), { recursive: true });
      writeFileSync(
        join(rootSwapRepo, ".agentcarry", "project.toml"),
        'schema_version = 1\nproject_id = "ac_proj_origroot"\nslug = "origroot"\ntoken_budget = 2400\n',
        "utf8",
      );
      assert.throws(
        () =>
          readSmallRegularFileUnderRoot(
            rootSwapRepo,
            join(".agentcarry", "project.toml"),
            64 * 1024,
            {
              onBeforeOpenForTest: () => {
                renameSync(rootSwapRepo, `${rootSwapRepo}.moved`);
                symlinkSync(externalRoot, rootSwapRepo, "dir");
              },
            },
          ),
        PathEscapeError,
      );

      // 3) Subdirectory (.agentcarry) swapped before first Manifest publication -> zero external write
      const pubSubSwapRepo = createTempGitRepo(sandbox, "pub-sub-swap-repo");
      const externalPubDir = join(sandbox, "external-pub-target");
      mkdirSync(externalPubDir, { recursive: true });
      assert.throws(
        () =>
          publishFileExclusiveUnderRoot({
            authorizedRootPath: pubSubSwapRepo,
            relativeTarget: join(".agentcarry", "project.toml"),
            content: 'schema_version = 1\n',
            onBeforePublishForTest: () => {
              symlinkSync(externalPubDir, join(pubSubSwapRepo, ".agentcarry"), "dir");
            },
          }),
        PathEscapeError,
      );
      assert.equal(existsSync(join(externalPubDir, "project.toml")), false);

      // 4) Authorized repo root swapped before first Manifest publication -> zero external write
      const pubRootSwapRepo = createTempGitRepo(sandbox, "pub-root-swap-repo");
      const externalPubRoot = join(sandbox, "external-pub-root");
      mkdirSync(externalPubRoot, { recursive: true });
      assert.throws(
        () =>
          publishFileExclusiveUnderRoot({
            authorizedRootPath: pubRootSwapRepo,
            relativeTarget: join(".agentcarry", "project.toml"),
            content: 'schema_version = 1\n',
            onBeforePublishForTest: () => {
              renameSync(pubRootSwapRepo, `${pubRootSwapRepo}.moved`);
              symlinkSync(externalPubRoot, pubRootSwapRepo, "dir");
            },
          }),
        PathEscapeError,
      );
      assert.equal(existsSync(join(externalPubRoot, ".agentcarry")), false);
    });
  });

  it("ignores inherited GIT_DIR/GIT_WORK_TREE env hijacking (GLM H-2) and enforces strict manifest parsing (H3/M3/GLM M-2)", () => {
    withSandbox((sandbox) => {
      const repoA = createTempGitRepo(sandbox, "repo-a");
      const repoB = createTempGitRepo(sandbox, "repo-b");
      const home = join(sandbox, "ac-home");

      const prevGitDir = process.env.GIT_DIR;
      const prevGitWorkTree = process.env.GIT_WORK_TREE;
      const prevCeiling = process.env.GIT_CEILING_DIRECTORIES;
      const subA = join(repoA, "nested", "pkg");
      mkdirSync(subA, { recursive: true });
      process.env.GIT_DIR = join(repoB, ".git");
      process.env.GIT_WORK_TREE = repoB;
      process.env.GIT_CEILING_DIRECTORIES = repoA;
      try {
        const res = initProject({ cwd: subA, homeDir: home });
        assert.equal(res.worktreePath, repoA);
      } finally {
        if (prevGitDir === undefined) {
          delete process.env.GIT_DIR;
        } else {
          process.env.GIT_DIR = prevGitDir;
        }
        if (prevGitWorkTree === undefined) {
          delete process.env.GIT_WORK_TREE;
        } else {
          process.env.GIT_WORK_TREE = prevGitWorkTree;
        }
        if (prevCeiling === undefined) {
          delete process.env.GIT_CEILING_DIRECTORIES;
        } else {
          process.env.GIT_CEILING_DIRECTORIES = prevCeiling;
        }
      }

      // Manifest edge cases: inline comment allowed, duplicate/unknown/empty/oversized/dir rejected.
      const strictRepo = createTempGitRepo(sandbox, "strict-manifest");
      mkdirSync(join(strictRepo, ".agentcarry"), { recursive: true });
      const manifestPath = join(strictRepo, ".agentcarry", "project.toml");

      // Valid inline comment on integer & quoted string.
      writeFileSync(
        manifestPath,
        [
          'schema_version = 1 # v1',
          'project_id = "ac_proj_inline123" # id',
          'slug = "strict-manifest"',
          'token_budget = 2400 # cap',
        ].join("\n"),
        "utf8",
      );
      const ok = initProject({ cwd: strictRepo, homeDir: home });
      assert.equal(ok.projectId, "ac_proj_inline123");
      assert.equal(ok.tokenBudget, 2400);

      // Duplicate key rejected.
      writeFileSync(
        manifestPath,
        'schema_version = 1\nproject_id = "ac_proj_a111"\nproject_id = "ac_proj_b222"\nslug = "dup"\n',
        "utf8",
      );
      assert.throws(
        () => initProject({ cwd: strictRepo, homeDir: home }),
        (err: unknown) => err instanceof ManifestError && err.code === "DUPLICATE_MANIFEST_KEY",
      );

      // Unknown key rejected.
      writeFileSync(
        manifestPath,
        'schema_version = 1\nproject_id = "ac_proj_a111"\nslug = "unk"\ntoken_buget = 1000\n',
        "utf8",
      );
      assert.throws(
        () => initProject({ cwd: strictRepo, homeDir: home }),
        (err: unknown) => err instanceof ManifestError && err.code === "UNKNOWN_MANIFEST_KEY",
      );

      // Empty file rejected.
      writeFileSync(manifestPath, "", "utf8");
      assert.throws(
        () => initProject({ cwd: strictRepo, homeDir: home }),
        (err: unknown) => err instanceof ManifestError && err.code === "INVALID_MANIFEST_FILE",
      );

      // Oversized (>64KB) manifest rejected.
      writeFileSync(manifestPath, `# ${"x".repeat(70 * 1024)}\n`, "utf8");
      assert.throws(
        () => initProject({ cwd: strictRepo, homeDir: home }),
        (err: unknown) => err instanceof ManifestError && err.code === "INVALID_MANIFEST_FILE",
      );

      // Directory masquerading as project.toml rejected.
      rmSync(manifestPath);
      mkdirSync(manifestPath);
      assert.throws(
        () => initProject({ cwd: strictRepo, homeDir: home }),
        (err: unknown) => err instanceof ManifestError && err.code === "INVALID_MANIFEST_FILE",
      );

      // FIFO (named pipe) masquerading as project.toml must fail immediately without hanging (GLM H-3).
      if (process.platform !== "win32") {
        rmSync(manifestPath, { recursive: true });
        execFileSync("mkfifo", [manifestPath]);
        const startMs = Date.now();
        assert.throws(
          () => initProject({ cwd: strictRepo, homeDir: home }),
          (err: unknown) => err instanceof ManifestError && err.code === "INVALID_MANIFEST_FILE",
        );
        assert.ok(Date.now() - startMs < 1000, "FIFO manifest check should fail non-blocking");
      }

      // Path-traversal project_id & nested manifest ambiguity rejected.
      rmSync(manifestPath, { recursive: true });
      writeFileSync(
        manifestPath,
        'schema_version = 1\nproject_id = "../../pwn"\nslug = "bad"\ntoken_budget = 2400\n',
        "utf8",
      );
      assert.throws(
        () => initProject({ cwd: strictRepo, homeDir: home }),
        (err: unknown) => err instanceof ManifestError && err.code === "INVALID_PROJECT_ID",
      );

      writeFileSync(
        manifestPath,
        'schema_version = 1\nproject_id = "ac_proj_valid1234"\nslug = "valid"\ntoken_budget = 2400\n',
        "utf8",
      );
      const nestedDir = join(strictRepo, "vendor", "subpkg");
      mkdirSync(join(nestedDir, ".agentcarry"), { recursive: true });
      writeFileSync(
        join(nestedDir, ".agentcarry", "project.toml"),
        'schema_version = 1\nproject_id = "ac_proj_nested99"\nslug = "nested"\ntoken_budget = 2400\n',
        "utf8",
      );
      assert.throws(
        () => initProject({ cwd: nestedDir, homeDir: home }),
        NestedManifestAmbiguityError,
      );
    });
  });

  it("opens SQLite strictly read-only in resolveBoundScope without changing DELETE journal mode or masking DB errors (M2)", () => {
    withSandbox((sandbox) => {
      const repo = createTempGitRepo(sandbox, "ro-check");
      const home = join(sandbox, "ac-home");

      const init = initProject({ cwd: repo, homeDir: home });

      // Flip DB explicitly to DELETE journal mode.
      const writer = openNodeSqliteAdapter(init.dbPath, { wal: false });
      try {
        writer.exec("PRAGMA journal_mode = DELETE;");
        const modeBefore = writer.get<{ journal_mode: string }>("PRAGMA journal_mode;");
        assert.equal(modeBefore?.journal_mode.toLowerCase(), "delete");
      } finally {
        writer.close();
      }

      // resolveBoundScope must succeed AND preserve DELETE journal mode.
      const bound = resolveBoundScope({ cwd: repo, homeDir: home });
      assert.equal(bound.scopeId, init.scopeId);

      const inspector = openNodeSqliteAdapter(init.dbPath, { readOnly: true });
      try {
        const modeAfter = inspector.get<{ journal_mode: string }>("PRAGMA journal_mode;");
        assert.equal(modeAfter?.journal_mode.toLowerCase(), "delete");
      } finally {
        inspector.close();
      }

      // Corrupting the DB file must surface a real SQLite error, NOT ScopeNotInitializedError.
      writeFileSync(init.dbPath, "not-a-valid-sqlite-database", "utf8");
      assert.throws(
        () => resolveBoundScope({ cwd: repo, homeDir: home }),
        (err: unknown) => !(err instanceof ScopeNotInitializedError),
      );
    });
  });

  it("isolates tasks and handoffs across dual worktrees and fresh clones", () => {
    withSandbox((sandbox) => {
      const mainRepo = createTempGitRepo(sandbox, "multi-wt");
      const sharedHome = join(sandbox, "shared-home");
      const freshMachineHome = join(sandbox, "fresh-machine-home");

      const mainInit = initProject({ cwd: mainRepo, homeDir: sharedHome });
      git(mainRepo, ["add", ".agentcarry/project.toml"]);
      git(mainRepo, ["commit", "-m", "commit manifest"]);

      const hotfixWorktree = join(sandbox, "multi-wt-hotfix");
      git(mainRepo, ["worktree", "add", "-b", "hotfix/login", hotfixWorktree]);
      const canonicalHotfix = realpathSync.native(hotfixWorktree);
      const hotfixInit = initProject({ cwd: canonicalHotfix, homeDir: sharedHome });

      assert.equal(hotfixInit.projectId, mainInit.projectId);
      assert.equal(hotfixInit.cloneInstanceId, mainInit.cloneInstanceId);
      assert.notEqual(hotfixInit.worktreeInstanceId, mainInit.worktreeInstanceId);
      assert.notEqual(hotfixInit.scopeId, mainInit.scopeId);

      const db = openNodeSqliteAdapter(mainInit.dbPath);
      try {
        const store = new AgentCarryStore(db);
        const actor = { actorType: "agent" as const, actorId: "claude:1", sourceOrigin: "cli" };
        store.createTask({
          taskId: "T-MAIN",
          projectId: mainInit.projectId,
          scopeId: mainInit.scopeId,
          title: "Main feature work",
          actor,
        });
        store.createTask({
          taskId: "T-HOTFIX",
          projectId: hotfixInit.projectId,
          scopeId: hotfixInit.scopeId,
          title: "Urgent login patch",
          actor,
        });
        assert.deepEqual(
          store.listTasks(mainInit.projectId, mainInit.scopeId).map((t) => t.taskId),
          ["T-MAIN"],
        );
        assert.deepEqual(
          store.listTasks(hotfixInit.projectId, hotfixInit.scopeId).map((t) => t.taskId),
          ["T-HOTFIX"],
        );
      } finally {
        db.close();
      }

      // Fresh clone on same or new machine must fail before explicit init.
      const cloneBPath = join(sandbox, "clone-b");
      git(sandbox, ["clone", mainRepo, cloneBPath]);
      const cloneB = realpathSync.native(cloneBPath);

      assert.throws(
        () => resolveBoundScope({ cwd: cloneB, homeDir: freshMachineHome }),
        ScopeNotInitializedError,
      );
      assert.equal(existsSync(freshMachineHome), false);
      assert.throws(
        () => resolveBoundScope({ cwd: cloneB, homeDir: sharedHome }),
        ScopeNotInitializedError,
      );

      const initB = initProject({ cwd: cloneB, homeDir: sharedHome });
      assert.equal(initB.manifestCreated, false);
      assert.notEqual(initB.cloneInstanceId, mainInit.cloneInstanceId);
      assert.notEqual(initB.scopeId, mainInit.scopeId);

      const dbB = openNodeSqliteAdapter(initB.dbPath, { readOnly: true });
      try {
        assert.deepEqual(new AgentCarryStore(dbB).listTasks(initB.projectId, initB.scopeId), []);
      } finally {
        dbB.close();
      }
    });
  });

  it("handles detached HEAD, ac init --json, rejects empty CLI flags & oversized budget, and rejects non-Git dirs", () => {
    withSandbox((sandbox) => {
      const repo = createTempGitRepo(sandbox, "cli-repo");
      const home = join(sandbox, "ac-home");

      // Empty CLI flags & out-of-range budget must return exit code 2 (M3 / GLM L-2).
      for (const badArgs of [
        ["init", "--cwd", ""],
        ["init", "--home", "   "],
        ["init", "--slug", ""],
        ["init", "--cwd", repo, "--home", home, "--budget", "99999999999999999999999"],
        ["init", "--cwd", repo, "--home", home, "--budget", "1000001"],
      ]) {
        let errOut = "";
        const code = runCli(badArgs, {
          stdout: () => {},
          stderr: (chunk) => {
            errOut += chunk;
          },
        });
        assert.equal(code, 2, `Expected exit 2 for ${badArgs.join(" ")}, stderr=${errOut}`);
      }

      let stdout = "";
      let stderr = "";
      const code = runCli(["init", "--cwd", repo, "--home", home, "--json"], {
        stdout: (chunk) => {
          stdout += chunk;
        },
        stderr: (chunk) => {
          stderr += chunk;
        },
      });
      assert.equal(code, 0);
      assert.equal(stderr, "");

      const mainResult = JSON.parse(stdout) as { projectId: string; scopeId: string; gitRef: string };
      assert.equal(mainResult.gitRef, "refs/heads/main");

      git(repo, ["checkout", "--detach", "HEAD"]);
      const detached = initProject({ cwd: repo, homeDir: home });
      assert.match(detached.gitRef, /^detached:[0-9a-f]{40}$/);
      assert.notEqual(detached.scopeId, mainResult.scopeId);

      const nonGit = join(sandbox, "plain-dir");
      mkdirSync(nonGit, { recursive: true });
      assert.throws(() => initProject({ cwd: nonGit, homeDir: home }), NotAGitRepositoryError);
    });
  });

  it("upgrades an existing v1 state.db via ac init without losing legacy tasks or auto-binding old scope", () => {
    withSandbox((sandbox) => {
      const repo = join(sandbox, "legacy-upgrade-repo");
      mkdirSync(repo, { recursive: true });
      git(repo, ["init", "-b", "main"]);
      const canonicalRepo = realpathSync.native(repo);
      const home = join(sandbox, "ac-home");

      const projectId = "ac_proj_legacyupg1";
      mkdirSync(join(canonicalRepo, ".agentcarry"), { recursive: true });
      writeFileSync(
        join(canonicalRepo, ".agentcarry", "project.toml"),
        [
          "schema_version = 1",
          `project_id = "${projectId}"`,
          'slug = "legacy-upgrade-repo"',
          "token_budget = 2400",
          "",
        ].join("\n"),
        "utf8",
      );

      // Seed a genuine pre-fix v1 database at the expected path.
      const dbPath = join(home, "projects", projectId, "state.db");
      const v1Db = openNodeSqliteAdapter(dbPath);
      try {
        runMigrations(v1Db, CORE_MIGRATIONS.slice(0, 1));
        const now = "2026-12-08T00:00:00.000Z";
        v1Db.run(
          `INSERT INTO projects (
            project_id, workspace_id, slug, canonical_root_path, state, token_budget,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES (?, 'local-default', 'legacy-upgrade-repo', ?, 'ACTIVE', 2400, 1, 1, 'hp', ?, ?)`,
          [projectId, canonicalRepo, now, now],
        );
        v1Db.run(
          `INSERT INTO scopes (
            scope_id, workspace_id, project_id, clone_root_path, worktree_path, git_ref,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES ('scope_v1_old', 'local-default', ?, ?, ?, 'refs/heads/main', 1, 1, 'hs', ?, ?)`,
          [projectId, canonicalRepo, canonicalRepo, now, now],
        );
        v1Db.run(
          `INSERT INTO tasks (
            task_id, workspace_id, project_id, scope_id, title, status, priority,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES ('T-V1-OLD', 'local-default', ?, 'scope_v1_old', 'Preserved legacy task', 'ready', 'P0', 1, 1, 'ht', ?, ?)`,
          [projectId, now, now],
        );
      } finally {
        v1Db.close();
      }

      // Before explicit ac init, resolveBoundScope MUST reject (does not auto-bind legacy scope).
      assert.throws(
        () => resolveBoundScope({ cwd: canonicalRepo, homeDir: home }),
        ScopeNotInitializedError,
      );

      // Running ac init upgrades v1 -> v2, binds a fresh scope, and preserves legacy tasks separately.
      const initialized = initProject({ cwd: canonicalRepo, homeDir: home });
      assert.equal(initialized.projectId, projectId);
      assert.notEqual(initialized.scopeId, "scope_v1_old");

      const bound = resolveBoundScope({ cwd: canonicalRepo, homeDir: home });
      assert.equal(bound.scopeId, initialized.scopeId);

      const inspectDb = openNodeSqliteAdapter(dbPath, { readOnly: true });
      try {
        const store = new AgentCarryStore(inspectDb);
        assert.deepEqual(store.listTasks(projectId, initialized.scopeId), []);
        assert.deepEqual(
          store.listTasks(projectId, "scope_v1_old").map((t) => t.taskId),
          ["T-V1-OLD"],
        );
      } finally {
        inspectDb.close();
      }
    });
  });

  it("upgrades an instance-aware transitional v1 state.db to v2 preserving the same clone's bound scope", () => {
    withSandbox((sandbox) => {
      const repo = join(sandbox, "instance-v1-upgrade-repo");
      mkdirSync(repo, { recursive: true });
      git(repo, ["init", "-b", "main"]);
      const canonicalRepo = realpathSync.native(repo);
      const home = join(sandbox, "ac-home");

      const projectId = "ac_proj_instv1upg";
      mkdirSync(join(canonicalRepo, ".agentcarry"), { recursive: true });
      writeFileSync(
        join(canonicalRepo, ".agentcarry", "project.toml"),
        [
          "schema_version = 1",
          `project_id = "${projectId}"`,
          'slug = "instance-v1-upgrade-repo"',
          "token_budget = 2400",
          "",
        ].join("\n"),
        "utf8",
      );

      // Establish real local instance IDs and seed an instance-aware v1 DB (schema_migrations=1).
      const gitCtx = resolveGitContext(canonicalRepo);
      const inst = ensureLocalInstanceIdentity(gitCtx);
      const existingScopeId = deriveScopeId({
        projectId,
        cloneInstanceId: inst.cloneInstanceId,
        worktreeInstanceId: inst.worktreeInstanceId,
        cloneRootPath: gitCtx.cloneRootPath,
        worktreePath: gitCtx.worktreePath,
        gitRef: gitCtx.gitRef,
      });

      const dbPath = join(home, "projects", projectId, "state.db");
      const db = openNodeSqliteAdapter(dbPath);
      try {
        db.exec(`
          CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL);
          INSERT INTO schema_migrations VALUES (1, 'v01a_core_schema', '2026-12-08T00:00:00Z');
          CREATE TABLE projects (
            project_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL DEFAULT 'local-default',
            slug TEXT NOT NULL, canonical_root_path TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'ACTIVE',
            token_budget INTEGER NOT NULL DEFAULT 2400, revision INTEGER NOT NULL DEFAULT 1,
            schema_version INTEGER NOT NULL DEFAULT 1, content_hash TEXT NOT NULL,
            created_at TEXT NOT NULL, updated_at TEXT NOT NULL
          );
          CREATE TABLE scopes (
            scope_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL DEFAULT 'local-default',
            project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
            clone_instance_id TEXT NOT NULL, worktree_instance_id TEXT NOT NULL,
            clone_root_path TEXT NOT NULL, worktree_path TEXT NOT NULL, git_ref TEXT NOT NULL,
            revision INTEGER NOT NULL DEFAULT 1, schema_version INTEGER NOT NULL DEFAULT 1,
            content_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
            UNIQUE (project_id, clone_instance_id, worktree_instance_id, worktree_path, git_ref)
          );
          CREATE TABLE tasks (
            task_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL DEFAULT 'local-default',
            project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
            scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE RESTRICT,
            title TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'ready', priority TEXT NOT NULL DEFAULT 'P1',
            claimed_by_actor_id TEXT, claimed_at TEXT, acceptance_command TEXT,
            verification_evidence_json TEXT, resume_trigger TEXT, discovered_from_task_id TEXT,
            revision INTEGER NOT NULL DEFAULT 1, schema_version INTEGER NOT NULL DEFAULT 1,
            content_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
          );
          CREATE TABLE handoffs (
            handoff_id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL DEFAULT 'local-default',
            project_id TEXT NOT NULL REFERENCES projects(project_id) ON DELETE RESTRICT,
            scope_id TEXT NOT NULL REFERENCES scopes(scope_id) ON DELETE RESTRICT,
            task_id TEXT REFERENCES tasks(task_id) ON DELETE SET NULL,
            from_actor_id TEXT NOT NULL, done_summary TEXT NOT NULL, next_first_action TEXT NOT NULL,
            open_questions TEXT NOT NULL DEFAULT '', blockers TEXT NOT NULL DEFAULT '',
            token_count INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'active',
            revision INTEGER NOT NULL DEFAULT 1, schema_version INTEGER NOT NULL DEFAULT 1,
            content_hash TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
          );
          CREATE TABLE audit_events (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, event_id TEXT NOT NULL UNIQUE,
            workspace_id TEXT NOT NULL DEFAULT 'local-default', project_id TEXT NOT NULL,
            scope_id TEXT, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL,
            entity_revision INTEGER NOT NULL, event_type TEXT NOT NULL, actor_type TEXT NOT NULL,
            actor_id TEXT NOT NULL, source_origin TEXT NOT NULL, idempotency_key TEXT UNIQUE,
            request_fingerprint TEXT, schema_version INTEGER NOT NULL DEFAULT 1,
            before_json TEXT, after_json TEXT, payload_json TEXT NOT NULL,
            content_hash TEXT NOT NULL, created_at TEXT NOT NULL
          );
        `);
        const now = "2026-12-08T00:00:00.000Z";
        db.run(
          `INSERT INTO projects VALUES (?, 'local-default', 'instance-v1-upgrade-repo', ?, 'ACTIVE', 2400, 1, 1, 'hp', ?, ?)`,
          [projectId, canonicalRepo, now, now],
        );
        db.run(
          `INSERT INTO scopes VALUES (?, 'local-default', ?, ?, ?, ?, ?, 'refs/heads/main', 1, 1, 'hs', ?, ?)`,
          [existingScopeId, projectId, inst.cloneInstanceId, inst.worktreeInstanceId, canonicalRepo, canonicalRepo, now, now],
        );
        db.run(
          `INSERT INTO tasks VALUES ('T-INST-V1', 'local-default', ?, ?, 'Keep on same clone', 'ready', 'P0', NULL, NULL, NULL, NULL, NULL, NULL, 1, 1, 'ht', ?, ?)`,
          [projectId, existingScopeId, now, now],
        );
      } finally {
        db.close();
      }

      // Same clone upgrades v1 -> v2 cleanly via ac init and continues using its original scope & task.
      const res = initProject({ cwd: canonicalRepo, homeDir: home });
      assert.equal(res.scopeId, existingScopeId);
      assert.equal(res.scopeCreated, false);

      const bound = resolveBoundScope({ cwd: canonicalRepo, homeDir: home });
      assert.equal(bound.scopeId, existingScopeId);

      const verifyDb = openNodeSqliteAdapter(dbPath, { readOnly: true });
      try {
        const tasks = new AgentCarryStore(verifyDb).listTasks(projectId, existingScopeId);
        assert.deepEqual(tasks.map((t) => t.taskId), ["T-INST-V1"]);
      } finally {
        verifyDb.close();
      }
    });
  });
});
