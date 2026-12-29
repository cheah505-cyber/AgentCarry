import assert from "node:assert/strict";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  applySetup,
  inspectSetup,
  sanitizeSetupInspectForJson,
  uninstallSetup,
} from "../dist/adapters/index.js";
import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  LOCAL_ONLY_EXCLUDE_END_MARKER,
  LOCAL_ONLY_EXCLUDE_PATTERN,
  LOCAL_ONLY_EXCLUDE_START_MARKER,
  LocalOnlyExcludeError,
  MAX_GIT_EXCLUDE_BYTES,
  arePathsIgnoredByGit,
  buildSanitizedGitEnv,
  createManifestExclusive,
  createProjectBackup,
  exportProjectIndex,
  initProject,
  inspectLocalOnlyGitState,
  primeScope,
  publishFileExclusiveUnderRootWithIdentity,
  withCommonGitDirLocalOnlyLock,
  restoreProjectBackup,
  runDoctor,
} from "../dist/core/index.js";

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function initGitRepo(dir: string): void {
  runGit(dir, ["init", "-q", "-b", "main"]);
  runGit(dir, ["config", "user.name", "Test User"]);
  runGit(dir, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(dir, "README.md"), "# Demo Repo\n", "utf8");
  writeFileSync(join(dir, "app.txt"), "hello\n", "utf8");
  writeFileSync(
    join(dir, "check.mjs"),
    'import { readFileSync } from "node:fs"; if (readFileSync("app.txt", "utf8").trim() !== "hello") process.exit(1);\n',
    "utf8",
  );
  runGit(dir, ["add", "README.md", "app.txt", "check.mjs"]);
  runGit(dir, ["commit", "-q", "-m", "initial commit"]);
}

function makeCliCapture(overrides: Partial<CliIo> = {}) {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    stdout: (chunk) => {
      stdout += chunk;
    },
    stderr: (chunk) => {
      stderr += chunk;
    },
    isInteractiveTty: false,
    ...overrides,
  };
  return {
    io,
    getStdout: () => stdout,
    getStderr: () => stderr,
  };
}

test("v1.6.0 M4: ac init --local-only keeps git status empty, preserves existing exclude rules, and is idempotent", () => {
  const root = createTempDir("ac-m4-local-init-");
  try {
    const repo = join(root, "repo");
    const acHome = join(root, "ac-home");
    mkdirSync(repo, { recursive: true });
    initGitRepo(repo);

    // Pre-populate .git/info/exclude without trailing newline to verify preservation.
    const excludePath = join(repo, ".git", "info", "exclude");
    writeFileSync(excludePath, "# custom rule\n*.local", "utf8");

    const cli1 = makeCliCapture();
    const code1 = runCli(["init", "--local-only", "--cwd", repo, "--home", acHome, "--json"], cli1.io);
    assert.equal(code1, 0, cli1.getStderr());
    const parsed1 = JSON.parse(cli1.getStdout()) as Record<string, unknown>;
    assert.equal(parsed1.localOnly, true);
    assert.equal(parsed1.gitExcludeUpdated, true);
    assert.equal(parsed1.manifestCreated, true);

    assert.equal(runGit(repo, ["status", "--porcelain"]).trim(), "");
    const excludeContent = readFileSync(excludePath, "utf8");
    assert.match(excludeContent, /# custom rule\n\*\.local\n# agentcarry:local-only:start\n\/\.agentcarry\/\n# agentcarry:local-only:end\n$/);

    // Re-running must be strictly idempotent without duplicating the block.
    const cli2 = makeCliCapture();
    const code2 = runCli(["init", "--local-only", "--cwd", repo, "--home", acHome, "--json"], cli2.io);
    assert.equal(code2, 0, cli2.getStderr());
    const parsed2 = JSON.parse(cli2.getStdout()) as Record<string, unknown>;
    assert.equal(parsed2.localOnly, true);
    assert.equal(parsed2.gitExcludeUpdated, false);
    assert.equal(parsed2.manifestCreated, false);
    assert.equal(readFileSync(excludePath, "utf8"), excludeContent);
    assert.equal(
      excludeContent.split(LOCAL_ONLY_EXCLUDE_START_MARKER).length - 1,
      1,
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4: ac init --local-only handles CRLF, empty exclude, missing info dir, and pre-existing manual ignore", () => {
  const root = createTempDir("ac-m4-local-variants-");
  try {
    const acHome = join(root, "ac-home");

    // 1. CRLF preservation
    const repoCrlf = join(root, "repo-crlf");
    mkdirSync(repoCrlf, { recursive: true });
    initGitRepo(repoCrlf);
    const crlfExclude = join(repoCrlf, ".git", "info", "exclude");
    writeFileSync(crlfExclude, "*.tmp\r\n*.bak", "utf8");
    initProject({ cwd: repoCrlf, homeDir: acHome, localOnly: true });
    assert.equal(
      readFileSync(crlfExclude, "utf8"),
      `*.tmp\r\n*.bak\r\n${LOCAL_ONLY_EXCLUDE_START_MARKER}\r\n${LOCAL_ONLY_EXCLUDE_PATTERN}\r\n${LOCAL_ONLY_EXCLUDE_END_MARKER}\r\n`,
    );
    assert.equal(runGit(repoCrlf, ["status", "--porcelain"]).trim(), "");

    // 2. Empty 0-byte exclude file
    const repoEmpty = join(root, "repo-empty");
    mkdirSync(repoEmpty, { recursive: true });
    initGitRepo(repoEmpty);
    writeFileSync(join(repoEmpty, ".git", "info", "exclude"), "", "utf8");
    const emptyRes = initProject({ cwd: repoEmpty, homeDir: acHome, localOnly: true });
    assert.equal(emptyRes.gitExcludeUpdated, true);
    assert.equal(runGit(repoEmpty, ["status", "--porcelain"]).trim(), "");

    // 3. Missing .git/info directory entirely
    const repoNoInfo = join(root, "repo-noinfo");
    mkdirSync(repoNoInfo, { recursive: true });
    initGitRepo(repoNoInfo);
    rmSync(join(repoNoInfo, ".git", "info"), { recursive: true, force: true });
    const noInfoRes = initProject({ cwd: repoNoInfo, homeDir: acHome, localOnly: true });
    assert.equal(noInfoRes.gitExcludeUpdated, true);
    assert.equal(runGit(repoNoInfo, ["status", "--porcelain"]).trim(), "");

    // 4. Pre-existing manual .agentcarry/ ignore -> no-op without modifying file
    const repoManual = join(root, "repo-manual");
    mkdirSync(repoManual, { recursive: true });
    initGitRepo(repoManual);
    const manualExclude = join(repoManual, ".git", "info", "exclude");
    writeFileSync(manualExclude, ".agentcarry/\n", "utf8");
    const manualRes = initProject({ cwd: repoManual, homeDir: acHome, localOnly: true });
    assert.equal(manualRes.gitExcludeUpdated, false);
    assert.equal(readFileSync(manualExclude, "utf8"), ".agentcarry/\n");
    assert.equal(runGit(repoManual, ["status", "--porcelain"]).trim(), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4: full core lifecycle works in a --local-only repo (prime, handoff, verify + manifest tamper detection, isolated-worktree, export-index, doctor, backup/restore)", async () => {
  const root = createTempDir("ac-m4-lifecycle-");
  try {
    const repo = join(root, "repo");
    const acHome = join(root, "ac-home");
    mkdirSync(repo, { recursive: true });
    initGitRepo(repo);

    const initRes = initProject({ cwd: repo, homeDir: acHome, localOnly: true, slug: "local-demo" });
    assert.equal(initRes.localOnly, true);
    assert.equal(runGit(repo, ["status", "--porcelain"]).trim(), "");

    // 1. Prime stability (staticPrefixSha256 byte-stable)
    const prime1 = primeScope({ cwd: repo, homeDir: acHome, changedPaths: true });
    const prime2 = primeScope({ cwd: repo, homeDir: acHome, changedPaths: true });
    assert.equal(prime1.staticPrefixSha256, prime2.staticPrefixSha256);

    // 2. Handoff save/show
    const hSave = makeCliCapture();
    assert.equal(
      runCli(
        ["handoff", "save", "--cwd", repo, "--home", acHome, "--done", "init local-only", "--next", "verify task"],
        hSave.io,
      ),
      0,
      hSave.getStderr(),
    );

    // 3. Task add -> claim -> human-approved verify -> tamper manifest detection -> isolated-worktree verify -> done
    const addCap = makeCliCapture({ confirmHumanApproval: () => true });
    assert.equal(
      runCli(
        [
          "task",
          "add",
          "Verify local-only workflow",
          "--id",
          "T-LOCAL-1",
          "--acceptance",
          "node check.mjs",
          "--human-approved-policy",
          "--cwd",
          repo,
          "--home",
          acHome,
        ],
        addCap.io,
      ),
      0,
      addCap.getStderr(),
    );

    const claimCap = makeCliCapture();
    assert.equal(
      runCli(["task", "claim", "T-LOCAL-1", "--cwd", repo, "--home", acHome], claimCap.io),
      0,
      claimCap.getStderr(),
    );

    const verifyCap1 = makeCliCapture();
    assert.equal(
      runCli(["verify", "T-LOCAL-1", "--cwd", repo, "--home", acHome], verifyCap1.io),
      0,
      verifyCap1.getStderr(),
    );

    // Even when .agentcarry/project.toml is git-ignored via --local-only, mutating it MUST invalidate verify evidence!
    const origManifest = readFileSync(initRes.manifestPath, "utf8");
    writeFileSync(initRes.manifestPath, `${origManifest}# tampered\n`, "utf8");
    const staleDone = makeCliCapture();
    assert.equal(
      runCli(["task", "done", "T-LOCAL-1", "--cwd", repo, "--home", acHome], staleDone.io),
      1,
    );
    assert.match(staleDone.getStderr(), /VERIFICATION_EVIDENCE_STALE|stale/i);

    // Restore manifest and verify with --isolated-worktree, then complete task.
    writeFileSync(initRes.manifestPath, origManifest, "utf8");
    const verifyIso = makeCliCapture();
    assert.equal(
      runCli(["verify", "T-LOCAL-1", "--isolated-worktree", "--cwd", repo, "--home", acHome], verifyIso.io),
      0,
      verifyIso.getStderr(),
    );
    const doneCap = makeCliCapture();
    assert.equal(
      runCli(["task", "done", "T-LOCAL-1", "--cwd", repo, "--home", acHome], doneCap.io),
      0,
      doneCap.getStderr(),
    );

    // 4. Export PROJECT_INDEX.md -> git status must STILL be empty
    const exp = exportProjectIndex({ cwd: repo, homeDir: acHome });
    assert.equal(exp.action, "created");
    assert.equal(runGit(repo, ["status", "--porcelain"]).trim(), "");

    // 5. Doctor strict -> 0 errors / 0 warnings
    const doc = runDoctor({ cwd: repo, homeDir: acHome, skipDefaultGlobalConfigs: true });
    assert.equal(doc.errorCount, 0);
    assert.equal(doc.warnCount, 0);

    // 6. Backup + Restore --force works cleanly (with explicit human forceApproved)
    const backupRes = await createProjectBackup({ cwd: repo, homeDir: acHome });
    const restoreRes = await restoreProjectBackup({
      backupPath: backupRes.backupPath,
      force: true,
      forceApproved: true,
      cwd: repo,
      homeDir: acHome,
    });
    assert.equal(restoreRes.restored, true);
    assert.equal(restoreRes.scopeCurrentlyBound, true);
    assert.equal(runGit(repo, ["status", "--porcelain"]).trim(), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4: ac init --local-only works in a linked git worktree via commonGitDir/info/exclude", () => {
  const root = createTempDir("ac-m4-worktree-");
  try {
    const mainRepo = join(root, "main-repo");
    const wtRepo = join(root, "wt-feature");
    const acHome = join(root, "ac-home");
    mkdirSync(mainRepo, { recursive: true });
    initGitRepo(mainRepo);
    runGit(mainRepo, ["worktree", "add", "-q", "-b", "feature/local", wtRepo]);

    const res = initProject({ cwd: wtRepo, homeDir: acHome, localOnly: true });
    assert.equal(res.localOnly, true);
    assert.equal(res.gitExcludeUpdated, true);
    assert.equal(res.gitExcludePath, realpathSync.native(join(mainRepo, ".git", "info", "exclude")));
    assert.equal(runGit(wtRepo, ["status", "--porcelain"]).trim(), "");
    assert.equal(runGit(mainRepo, ["status", "--porcelain"]).trim(), "");

    const prime = primeScope({ cwd: wtRepo, homeDir: acHome });
    assert.equal(prime.scopeId, res.scopeId);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4: ac init --local-only fails closed on tracked manifest, .gitignore negation override, symlink escape, NUL bytes, and secret flag", () => {
  const root = createTempDir("ac-m4-neg-");
  try {
    const acHome = join(root, "ac-home");

    // 1. Tracked .agentcarry/project.toml -> LOCAL_ONLY_TRACKED_CONFLICT with zero exclude mutation
    const trackedRepo = join(root, "tracked-repo");
    mkdirSync(trackedRepo, { recursive: true });
    initGitRepo(trackedRepo);
    initProject({ cwd: trackedRepo, homeDir: acHome });
    runGit(trackedRepo, ["add", ".agentcarry/project.toml"]);
    runGit(trackedRepo, ["commit", "-q", "-m", "track manifest"]);
    const trackedExcludePath = join(trackedRepo, ".git", "info", "exclude");
    const trackedExcludeBefore = readFileSync(trackedExcludePath, "utf8");
    assert.throws(
      () => initProject({ cwd: trackedRepo, homeDir: acHome, localOnly: true }),
      (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_TRACKED_CONFLICT",
    );
    assert.equal(readFileSync(trackedExcludePath, "utf8"), trackedExcludeBefore);

    // 2. .gitignore directory negation `!/.agentcarry/` -> LOCAL_ONLY_EXCLUDE_OVERRIDDEN + rollback + no manifest created
    const overrideRepo = join(root, "override-repo");
    mkdirSync(overrideRepo, { recursive: true });
    initGitRepo(overrideRepo);
    writeFileSync(join(overrideRepo, ".gitignore"), "!/.agentcarry/\n", "utf8");
    runGit(overrideRepo, ["add", ".gitignore"]);
    runGit(overrideRepo, ["commit", "-q", "-m", "negate agentcarry"]);
    const overrideExcludePath = join(overrideRepo, ".git", "info", "exclude");
    const overrideBefore = readFileSync(overrideExcludePath, "utf8");
    assert.throws(
      () => initProject({ cwd: overrideRepo, homeDir: acHome, localOnly: true }),
      (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_OVERRIDDEN",
    );
    assert.equal(readFileSync(overrideExcludePath, "utf8"), overrideBefore);
    assert.equal(existsSync(join(overrideRepo, ".agentcarry", "project.toml")), false);

    // 3. Existing managed marker negated later inside .git/info/exclude -> refuses duplicate block
    const dupRepo = join(root, "dup-repo");
    mkdirSync(dupRepo, { recursive: true });
    initGitRepo(dupRepo);
    const dupExcludePath = join(dupRepo, ".git", "info", "exclude");
    const dupContent = `${LOCAL_ONLY_EXCLUDE_START_MARKER}\n/.agentcarry/\n${LOCAL_ONLY_EXCLUDE_END_MARKER}\n!/.agentcarry/\n`;
    writeFileSync(dupExcludePath, dupContent, "utf8");
    assert.throws(
      () => initProject({ cwd: dupRepo, homeDir: acHome, localOnly: true }),
      (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_OVERRIDDEN",
    );
    assert.equal(readFileSync(dupExcludePath, "utf8"), dupContent);

    // 4. Symlinked .git/info/exclude escaping outside .git -> blocked & outside target untouched
    const symRepo = join(root, "sym-repo");
    const outsideFile = join(root, "outside-secret.txt");
    mkdirSync(symRepo, { recursive: true });
    initGitRepo(symRepo);
    writeFileSync(outsideFile, "DO_NOT_TOUCH\n", "utf8");
    const symExclude = join(symRepo, ".git", "info", "exclude");
    unlinkSync(symExclude);
    symlinkSync(outsideFile, symExclude);
    assert.throws(() => initProject({ cwd: symRepo, homeDir: acHome, localOnly: true }));
    assert.equal(readFileSync(outsideFile, "utf8"), "DO_NOT_TOUCH\n");
    assert.equal(existsSync(join(symRepo, ".agentcarry", "project.toml")), false);

    // 5. Binary/NUL bytes in .git/info/exclude -> LOCAL_ONLY_EXCLUDE_UNSAFE
    const nulRepo = join(root, "nul-repo");
    mkdirSync(nulRepo, { recursive: true });
    initGitRepo(nulRepo);
    writeFileSync(join(nulRepo, ".git", "info", "exclude"), Buffer.from([0x23, 0x00, 0x0a]));
    assert.throws(
      () => initProject({ cwd: nulRepo, homeDir: acHome, localOnly: true }),
      (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_UNSAFE",
    );

    // 6. Secret in ac init --slug and --budget is blocked before echo (M-5)
    const fakeToken = ["ghp", "1234567890abcdefghijklmnopqrstuvwxyz1234"].join("_");
    const secCap = makeCliCapture();
    assert.equal(
      runCli(["init", "--local-only", "--cwd", nulRepo, "--home", acHome, "--slug", fakeToken], secCap.io),
      2,
    );
    assert.equal(secCap.getStderr().includes(fakeToken), false);

    const secBudgetCap = makeCliCapture();
    assert.equal(
      runCli(["init", "--local-only", "--cwd", nulRepo, "--home", acHome, "--budget", fakeToken], secBudgetCap.io),
      2,
    );
    assert.equal(secBudgetCap.getStderr().includes(fakeToken), false);

    // 7. Non-UTF8 .git/info/exclude is rejected losslessly (M-3)
    const nonUtf8Repo = join(root, "non-utf8-repo");
    mkdirSync(nonUtf8Repo, { recursive: true });
    initGitRepo(nonUtf8Repo);
    const rawInvalidUtf8 = Buffer.from([0x23, 0x20, 0xff, 0xfe, 0x0a]);
    writeFileSync(join(nonUtf8Repo, ".git", "info", "exclude"), rawInvalidUtf8);
    assert.throws(
      () => initProject({ cwd: nonUtf8Repo, homeDir: acHome, localOnly: true }),
      (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_UNSAFE",
    );
    assert.deepEqual(readFileSync(join(nonUtf8Repo, ".git", "info", "exclude")), rawInvalidUtf8);

    // 8. Near-cap .git/info/exclude refuses overflow above MAX_GIT_EXCLUDE_BYTES (M-3)
    const nearCapRepo = join(root, "near-cap-repo");
    mkdirSync(nearCapRepo, { recursive: true });
    initGitRepo(nearCapRepo);
    const nearCapBytes = "#".repeat(MAX_GIT_EXCLUDE_BYTES - 10);
    writeFileSync(join(nearCapRepo, ".git", "info", "exclude"), nearCapBytes, "utf8");
    assert.throws(
      () => initProject({ cwd: nearCapRepo, homeDir: acHome, localOnly: true }),
      (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_UNSAFE",
    );
    assert.equal(readFileSync(join(nearCapRepo, ".git", "info", "exclude"), "utf8"), nearCapBytes);

    // 9. Invalid tokenBudget or empty homeDir fails BEFORE mutating .git/info/exclude (M-4)
    const badOptRepo = join(root, "bad-opt-repo");
    mkdirSync(badOptRepo, { recursive: true });
    initGitRepo(badOptRepo);
    const badOptExclude = join(badOptRepo, ".git", "info", "exclude");
    const badOptBefore = readFileSync(badOptExclude, "utf8");
    assert.throws(() => initProject({ cwd: badOptRepo, homeDir: acHome, localOnly: true, tokenBudget: 0 }));
    assert.equal(readFileSync(badOptExclude, "utf8"), badOptBefore);
    assert.throws(() => initProject({ cwd: badOptRepo, homeDir: "   ", localOnly: true }));
    assert.equal(readFileSync(badOptExclude, "utf8"), badOptBefore);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4: ac setup --apply --profile minimal keeps git status empty, skips repo configs, respects M3 skill fail-closed, and is idempotent", () => {
  const root = createTempDir("ac-m4-setup-minimal-");
  try {
    const repo = join(root, "repo");
    const fakeHome = join(root, "home");
    const acHome = join(root, "ac-home");
    mkdirSync(repo, { recursive: true });
    mkdirSync(fakeHome, { recursive: true });
    initGitRepo(repo);

    // Read-only inspect with --profile minimal and explicit repo-capable hosts
    const inspected = inspectSetup({
      cwd: repo,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      profile: "minimal",
      hosts: ["claude-code", "cursor", "codex-cli", "gemini-cli"],
      pathEnv: "",
    });
    assert.equal(inspected.profile, "minimal");
    const initAction = inspected.actions.find((a) => a.id === "init-repo");
    assert.ok(initAction);
    assert.equal(initAction.status, "ready_to_apply");
    assert.equal(initAction.pathVisibility, "local-only");
    assert.equal(initAction.manualCommand, "ac init --local-only");
    // Must NOT plan AGENTS.md, Claude hook, Cursor MCP/rules, Gemini MCP, or manual global host noise.
    assert.equal(inspected.actions.some((a) => a.id === "repo-agents-bridge"), false);
    assert.equal(inspected.actions.some((a) => a.id === "host-claude-hook"), false);
    assert.equal(inspected.actions.some((a) => a.id === "host-cursor-mcp"), false);
    assert.equal(inspected.actions.some((a) => a.id === "host-gemini-mcp"), false);
    assert.equal(inspected.actions.some((a) => a.kind === "manual_host_config"), false);

    // Sanitized JSON includes profile and never leaks internal localOnlyInit.
    const sanitized = sanitizeSetupInspectForJson(inspected);
    assert.equal(sanitized.profile, "minimal");
    const sanitizedActions = sanitized.actions as Array<Record<string, unknown>>;
    assert.equal(sanitizedActions.every((a) => !("localOnlyInit" in a)), true);

    // Apply in non-interactive/SDK mode (skillWriteApproved omitted -> fail-closed!)
    const applied1 = applySetup({
      cwd: repo,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      profile: "minimal",
      hosts: ["claude-code", "cursor", "codex-cli"],
      pathEnv: "",
    });
    assert.equal(applied1.failedCount, 0);
    assert.equal(applied1.appliedCount, 1);
    const skippedSkill = applied1.outcomes.find((o) => o.id === "shared-skill");
    assert.equal(skippedSkill?.outcome, "manual_required");
    // M-2: minimal profile must NEVER suggest bare `ac setup --apply --with-skill` (which would pollute repo via default repo profile)
    assert.equal(skippedSkill?.manualCommand, "ac setup --apply --profile minimal --with-skill");
    assert.equal(runGit(repo, ["status", "--porcelain"]).trim(), "");
    assert.equal(existsSync(join(repo, ".agentcarry", "project.toml")), true);
    assert.equal(existsSync(join(repo, "AGENTS.md")), false);
    assert.equal(existsSync(join(repo, ".claude", "settings.local.json")), false);
    assert.equal(existsSync(join(repo, ".cursor", "mcp.json")), false);
    assert.equal(existsSync(join(fakeHome, ".agents", "skills", "agentcarry", "SKILL.md")), false);
    assert.equal(inspectLocalOnlyGitState(repo).ignoredByGit, true);

    // Idempotent second run
    const applied2 = applySetup({
      cwd: repo,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      profile: "minimal",
      hosts: ["claude-code", "cursor"],
      pathEnv: "",
    });
    assert.equal(applied2.failedCount, 0);
    assert.equal(applied2.appliedCount, 0);
    const initOutcome2 = applied2.outcomes.find((o) => o.id === "init-repo");
    assert.equal(initOutcome2?.outcome, "skipped_already_configured");
    assert.equal(runGit(repo, ["status", "--porcelain"]).trim(), "");

    // With explicit skillWriteApproved: writes user-level Skill while keeping repo git status empty
    const appliedSkill = applySetup({
      cwd: repo,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      profile: "minimal",
      skillWriteApproved: true,
      pathEnv: "",
    });
    assert.equal(appliedSkill.failedCount, 0);
    assert.equal(existsSync(join(fakeHome, ".agents", "skills", "agentcarry", "SKILL.md")), true);
    assert.equal(runGit(repo, ["status", "--porcelain"]).trim(), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4: ac setup --profile repo vs minimal, approvedPlan anti-drift, tracked conflict, and CLI validation", () => {
  const root = createTempDir("ac-m4-setup-cli-");
  try {
    const repo = join(root, "repo");
    const fakeHome = join(root, "home");
    const acHome = join(root, "ac-home");
    mkdirSync(repo, { recursive: true });
    mkdirSync(fakeHome, { recursive: true });
    initGitRepo(repo);

    // 1. Cross-profile approvedPlan mismatch (including tampered top-level profile) must fail closed (L-1)
    const minimalPlan = inspectSetup({
      cwd: repo,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      profile: "minimal",
      hosts: ["claude-code"],
      pathEnv: "",
    });
    assert.throws(
      () =>
        applySetup({
          cwd: repo,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          profile: "repo",
          hosts: ["claude-code"],
          pathEnv: "",
          approvedPlan: minimalPlan,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    assert.throws(
      () =>
        applySetup({
          cwd: repo,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          profile: "minimal",
          hosts: ["claude-code"],
          pathEnv: "",
          approvedPlan: { ...minimalPlan, profile: "repo" },
        }),
      /APPROVED_PLAN_MISMATCH/,
    );

    // 2. CLI validation: invalid --profile, empty --profile, secret --profile, --profile + --uninstall
    const badProfile = makeCliCapture();
    assert.equal(runCli(["setup", "--profile", "invalid", "--cwd", repo, "--home", acHome], badProfile.io), 2);
    assert.match(badProfile.getStderr(), /Supported profiles: minimal, repo/);

    const emptyProfile = makeCliCapture();
    assert.equal(runCli(["setup", "--profile", "", "--cwd", repo, "--home", acHome], emptyProfile.io), 2);

    const fakeToken = ["ghp", "1234567890abcdefghijklmnopqrstuvwxyz1234"].join("_");
    const secretProfile = makeCliCapture();
    assert.equal(runCli(["setup", "--profile", fakeToken, "--cwd", repo, "--home", acHome], secretProfile.io), 2);
    assert.equal(secretProfile.getStderr().includes(fakeToken), false);

    const uninstallConflict = makeCliCapture();
    assert.equal(
      runCli(["setup", "--uninstall", "--profile", "minimal", "--cwd", repo, "--home", acHome], uninstallConflict.io),
      2,
    );

    // 3. CLI `ac setup --apply --profile minimal --no-skill --json` keeps git status empty
    const cliMinimal = makeCliCapture();
    const minCode = runCli(
      ["setup", "--apply", "--profile", "minimal", "--no-skill", "--host", "claude-code", "--cwd", repo, "--home", acHome, "--json"],
      cliMinimal.io,
    );
    assert.equal(minCode, 0, cliMinimal.getStderr());
    const minJson = JSON.parse(cliMinimal.getStdout()) as {
      inspect: { profile: string };
      appliedCount: number;
      failedCount: number;
    };
    assert.equal(minJson.inspect.profile, "minimal");
    assert.equal(minJson.appliedCount, 1);
    assert.equal(minJson.failedCount, 0);
    assert.equal(runGit(repo, ["status", "--porcelain"]).trim(), "");
    assert.equal(existsSync(join(repo, "AGENTS.md")), false);

    // 4. Explicit `--profile repo` creates AGENTS.md + host config as expected
    const repoFull = join(root, "repo-full");
    mkdirSync(repoFull, { recursive: true });
    initGitRepo(repoFull);
    const cliRepo = makeCliCapture();
    const repoCode = runCli(
      ["setup", "--apply", "--profile", "repo", "--no-skill", "--host", "claude-code", "--cwd", repoFull, "--home", acHome, "--json"],
      cliRepo.io,
    );
    assert.equal(repoCode, 0, cliRepo.getStderr());
    assert.equal(existsSync(join(repoFull, "AGENTS.md")), true);
    assert.equal(existsSync(join(repoFull, ".claude", "settings.local.json")), true);

    // 5. Tracked .agentcarry/project.toml + `--profile minimal` -> blocked (exit 1)
    runGit(repoFull, ["add", ".agentcarry/project.toml"]);
    runGit(repoFull, ["commit", "-q", "-m", "track manifest"]);
    const cliTrackedMin = makeCliCapture();
    const trackedCode = runCli(
      ["setup", "--apply", "--profile", "minimal", "--no-skill", "--cwd", repoFull, "--home", acHome, "--json"],
      cliTrackedMin.io,
    );
    assert.equal(trackedCode, 1);
    const trackedJson = JSON.parse(cliTrackedMin.getStdout()) as {
      failedCount: number;
      inspect: { actions: Array<{ id: string; status: string; pathVisibility: string }> };
    };
    assert.equal(trackedJson.failedCount, 1);
    const blockedInit = trackedJson.inspect.actions.find((a) => a.id === "init-repo");
    assert.equal(blockedInit?.status, "blocked");
    assert.equal(blockedInit?.pathVisibility, "git-tracked");

    // 6. Bare interactive TTY `ac setup --profile minimal --no-skill` applies local-only init without global writes
    const repoTty = join(root, "repo-tty");
    mkdirSync(repoTty, { recursive: true });
    initGitRepo(repoTty);
    const prompts: string[] = [];
    const ttyCap = makeCliCapture({
      isInteractiveTty: true,
      promptInteractiveLine: (p) => {
        prompts.push(p);
        return "y";
      },
    });
    const ttyCode = runCli(
      ["setup", "--profile", "minimal", "--no-skill", "--host", "claude-code", "--cwd", repoTty, "--home", acHome],
      ttyCap.io,
    );
    assert.equal(ttyCode, 0, ttyCap.getStderr());
    assert.equal(prompts.length, 1);
    assert.match(ttyCap.getStdout(), /Profile: minimal/);
    assert.equal(existsSync(join(repoTty, ".agentcarry", "project.toml")), true);
    assert.equal(existsSync(join(repoTty, "AGENTS.md")), false);
    assert.equal(existsSync(join(repoTty, ".claude", "settings.local.json")), false);
    assert.equal(runGit(repoTty, ["status", "--porcelain"]).trim(), "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4 hardening: cross-worktree lock prevents failing worktree from rolling back succeeding worktree exclude (B-02)", async () => {
  const root = createTempDir("ac-m4-b02-wt-");
  try {
    const mainRepo = join(root, "wt-a-negated");
    const wtB = join(root, "wt-b-clean");
    const acHome = join(root, "ac-home");
    mkdirSync(mainRepo, { recursive: true });
    initGitRepo(mainRepo);
    runGit(mainRepo, ["worktree", "add", "-q", "-b", "feature/clean", wtB]);

    // Worktree A negates /.agentcarry/ in its .gitignore while worktree B stays clean.
    writeFileSync(join(mainRepo, ".gitignore"), "!/.agentcarry/\n", "utf8");
    const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..");
    const coreUrl = pathToFileURL(join(repoRoot, "dist/core/index.js")).href;

    const runWorker = (cwd: string) =>
      new Promise<{ code: number | null; stdout: string; stderr: string }>((resolvePromise) => {
        const script = `
          import { initProject } from ${JSON.stringify(coreUrl)};
          try {
            const res = initProject({ cwd: ${JSON.stringify(cwd)}, homeDir: ${JSON.stringify(acHome)}, localOnly: true });
            process.stdout.write(JSON.stringify({ ok: true, gitExcludeUpdated: res.gitExcludeUpdated }));
          } catch (err) {
            process.stderr.write((err && err.code ? err.code + ": " : "") + (err instanceof Error ? err.message : String(err)));
            process.exit(1);
          }
        `;
        const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
          cwd: repoRoot,
          stdio: ["ignore", "pipe", "pipe"],
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (d) => (stdout += String(d)));
        child.stderr.on("data", (d) => (stderr += String(d)));
        child.on("close", (code) => resolvePromise({ code, stdout, stderr }));
      });

    // Launch both worktrees concurrently across 5 rounds to ensure mutual exclusion holds deterministically.
    for (let i = 0; i < 5; i += 1) {
      const [resA, resB] = await Promise.all([runWorker(mainRepo), runWorker(wtB)]);
      assert.equal(resA.code, 1, `Worktree A must fail on negation override (round ${i})`);
      assert.match(resA.stderr, /LOCAL_ONLY_EXCLUDE_OVERRIDDEN/);
      assert.equal(resB.code, 0, `Worktree B must succeed (round ${i}): ${resB.stderr}`);
      assert.equal(
        runGit(wtB, ["status", "--porcelain"]).trim(),
        "",
        `Worktree B git status must stay completely clean (round ${i})`,
      );
      assert.equal(inspectLocalOnlyGitState(wtB, join(mainRepo, ".git")).ignoredByGit, true);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4 hardening: approvedPlan binds full options/actions/live git state and blocks minimal drift (H-01, M-03, H-08, GLM L-1)", () => {
  const root = createTempDir("ac-m4-h01-");
  try {
    const repo = join(root, "repo");
    const fakeHome = join(root, "home");
    const acHome = join(root, "ac-home");
    mkdirSync(repo, { recursive: true });
    mkdirSync(fakeHome, { recursive: true });
    initGitRepo(repo);

    // 1. includeInit / hosts drift between preview and apply -> APPROVED_PLAN_MISMATCH
    const repoPlan = inspectSetup({
      cwd: repo,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      profile: "repo",
      hosts: ["cursor"],
      includeInit: true,
      pathEnv: "",
    });
    assert.throws(
      () =>
        applySetup({
          cwd: repo,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          profile: "repo",
          hosts: ["cursor"],
          includeInit: false,
          pathEnv: "",
          approvedPlan: repoPlan,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    assert.throws(
      () =>
        applySetup({
          cwd: repo,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          profile: "repo",
          hosts: [],
          includeInit: true,
          pathEnv: "",
          approvedPlan: repoPlan,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );

    // 2. Minimal plan tampered with repo-local actions -> APPROVED_PLAN_MISMATCH before any writes
    const minPlan = inspectSetup({
      cwd: repo,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      profile: "minimal",
      hosts: ["cursor"],
      pathEnv: "",
    });
    // GLM L-1: explicit --host in minimal emits a clear note explaining repo-local configs are skipped
    assert.ok(minPlan.notes && minPlan.notes.some((n) => /cursor/.test(n) && /--profile repo/.test(n)));
    assert.ok(minPlan.stateHomeDir && minPlan.stateHomeDir.length > 0);
    const tamperedMinimal = {
      ...minPlan,
      actions: [...minPlan.actions, ...repoPlan.actions.filter((a) => a.id === "repo-agents-bridge")],
    };
    assert.throws(
      () =>
        applySetup({
          cwd: repo,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          profile: "minimal",
          hosts: ["cursor"],
          pathEnv: "",
          approvedPlan: tamperedMinimal,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    assert.equal(existsSync(join(repo, "AGENTS.md")), false);

    // 3. SDK uninstallSetup rejects minimal profile and minimal approvedPlan
    assert.throws(
      () =>
        uninstallSetup({
          cwd: repo,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          approvedPlan: minPlan,
          pathEnv: "",
        }),
      /APPROVED_PLAN_MISMATCH/,
    );

    // 4. Staged manifest after minimal preview -> applySetup rejects stale approvedPlan (H-01)
    initProject({ cwd: repo, homeDir: acHome, localOnly: true });
    const configuredMinPlan = inspectSetup({
      cwd: repo,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      profile: "minimal",
      pathEnv: "",
    });
    runGit(repo, ["add", "-f", ".agentcarry/project.toml"]);
    assert.throws(
      () =>
        applySetup({
          cwd: repo,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          profile: "minimal",
          pathEnv: "",
          approvedPlan: configuredMinPlan,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );

    // 5. Blocked minimal init does NOT install approved Skill (M-03) and does NOT suggest deleting .agentcarry/ (H-08)
    const blockedRes = applySetup({
      cwd: repo,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      profile: "minimal",
      skillWriteApproved: true,
      pathEnv: "",
    });
    assert.equal(blockedRes.failedCount, 2);
    assert.equal(blockedRes.appliedCount, 0);
    assert.equal(existsSync(join(fakeHome, ".agents", "skills", "agentcarry", "SKILL.md")), false);
    const blockedCli = makeCliCapture();
    const blockedCode = runCli(
      ["setup", "--apply", "--profile", "minimal", "--no-skill", "--cwd", repo, "--home", acHome],
      blockedCli.io,
    );
    assert.equal(blockedCode, 1);
    assert.doesNotMatch(blockedCli.getStdout(), /remove \.agentcarry\//i);

    // 6. M-04: Read-only preview Next step preserves --profile minimal, --no-init, and --host
    const repoNextStep = join(root, "repo-next-step");
    mkdirSync(repoNextStep, { recursive: true });
    initGitRepo(repoNextStep);
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    process.env.HOME = fakeHome;
    process.env.USERPROFILE = fakeHome;
    try {
      const previewCli = makeCliCapture();
      assert.equal(
        runCli(
          [
            "setup",
            "--profile",
            "minimal",
            "--no-init",
            "--host",
            "cursor",
            "--cwd",
            repoNextStep,
            "--home",
            acHome,
          ],
          previewCli.io,
        ),
        0,
      );
      assert.match(previewCli.getStdout(), /State Home:/);
      assert.match(previewCli.getStdout(), /Notes:/);
      assert.match(previewCli.getStdout(), /--profile minimal --no-init --host cursor/);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4 hardening: HOME-in-worktree, non-dir HOME, partial ignore, empty info/ rollback, FIFO precheck, and ignore source (H-03, H-07, M-01, L-02, L-03, L-05, GLM L-2)", () => {
  const root = createTempDir("ac-m4-safety-");
  try {
    const acHome = join(root, "ac-home");

    // 1. H-03: Regular file as homeDir fails BEFORE touching manifest or exclude
    const repoFileHome = join(root, "repo-file-home");
    const fileAsHome = join(root, "not-a-dir");
    mkdirSync(repoFileHome, { recursive: true });
    initGitRepo(repoFileHome);
    writeFileSync(fileAsHome, "regular-file\n", "utf8");
    const fileHomeExclude = join(repoFileHome, ".git", "info", "exclude");
    const fileHomeExcludeBefore = readFileSync(fileHomeExclude, "utf8");
    assert.throws(() => initProject({ cwd: repoFileHome, homeDir: fileAsHome, localOnly: true }));
    assert.equal(readFileSync(fileHomeExclude, "utf8"), fileHomeExcludeBefore);
    assert.equal(existsSync(join(repoFileHome, ".agentcarry", "project.toml")), false);

    // 2. H-07: --home directly inside worktree OR via symlink into worktree is rejected in --local-only & --profile minimal
    const repoHomeInside = join(root, "repo-home-inside");
    mkdirSync(repoHomeInside, { recursive: true });
    initGitRepo(repoHomeInside);
    const inTreeHome = join(repoHomeInside, "state");
    assert.throws(
      () => initProject({ cwd: repoHomeInside, homeDir: inTreeHome, localOnly: true }),
      /LOCAL_ONLY_HOME_IN_WORKTREE/,
    );
    assert.equal(runGit(repoHomeInside, ["status", "--porcelain"]).trim(), "");
    const symlinkToInTree = join(root, "sym-home");
    mkdirSync(inTreeHome, { recursive: true });
    symlinkSync(inTreeHome, symlinkToInTree);
    assert.throws(
      () => initProject({ cwd: repoHomeInside, homeDir: symlinkToInTree, localOnly: true }),
      /LOCAL_ONLY_HOME_IN_WORKTREE/,
    );
    const minInspectBlocked = inspectSetup({
      cwd: repoHomeInside,
      homeDir: join(root, "fake-home"),
      agentCarryHomeDir: inTreeHome,
      profile: "minimal",
      pathEnv: "",
    });
    assert.equal(minInspectBlocked.actions.find((a) => a.id === "init-repo")?.status, "blocked");

    // 3. L-02: Ignoring only project.toml & PROJECT_INDEX.md (not the .agentcarry/ directory) does NOT count as ignoredByGit
    const repoPartial = join(root, "repo-partial-ignore");
    mkdirSync(repoPartial, { recursive: true });
    initGitRepo(repoPartial);
    writeFileSync(
      join(repoPartial, ".gitignore"),
      ".agentcarry/project.toml\n.agentcarry/PROJECT_INDEX.md\n",
      "utf8",
    );
    assert.equal(inspectLocalOnlyGitState(repoPartial, join(repoPartial, ".git")).ignoredByGit, false);

    // 4. L-03: Missing .git/info/ + .gitignore negation cleans up newly created empty info/ directory on rollback
    const repoNoInfoNeg = join(root, "repo-noinfo-neg");
    mkdirSync(repoNoInfoNeg, { recursive: true });
    initGitRepo(repoNoInfoNeg);
    writeFileSync(join(repoNoInfoNeg, ".gitignore"), "!/.agentcarry/\n", "utf8");
    rmSync(join(repoNoInfoNeg, ".git", "info"), { recursive: true, force: true });
    assert.throws(
      () => initProject({ cwd: repoNoInfoNeg, homeDir: acHome, localOnly: true }),
      (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_OVERRIDDEN",
    );
    assert.equal(existsSync(join(repoNoInfoNeg, ".git", "info")), false);

    // 5. M-01 + L-05: Existing .gitignore rule reports existing_ignore AND still rejects symlinked info/exclude
    const repoExistingIgnore = join(root, "repo-existing-ignore");
    mkdirSync(repoExistingIgnore, { recursive: true });
    initGitRepo(repoExistingIgnore);
    writeFileSync(join(repoExistingIgnore, ".gitignore"), "/.agentcarry/\n", "utf8");
    const initExisting = initProject({ cwd: repoExistingIgnore, homeDir: acHome, localOnly: true });
    assert.equal(initExisting.localOnlyIgnoreSource, "existing_ignore");
    const inspExisting = inspectSetup({
      cwd: repoExistingIgnore,
      homeDir: join(root, "fake-home"),
      agentCarryHomeDir: acHome,
      profile: "minimal",
      pathEnv: "",
    });
    assert.match(
      inspExisting.actions.find((a) => a.id === "init-repo")?.summary ?? "",
      /existing Git ignore rules/,
    );

    const repoIgnoredSymlink = join(root, "repo-ignored-symlink");
    const outsideVictim = join(root, "outside-victim.txt");
    mkdirSync(repoIgnoredSymlink, { recursive: true });
    initGitRepo(repoIgnoredSymlink);
    writeFileSync(outsideVictim, "SAFE\n", "utf8");
    writeFileSync(join(repoIgnoredSymlink, ".gitignore"), "/.agentcarry/\n", "utf8");
    const exclPath = join(repoIgnoredSymlink, ".git", "info", "exclude");
    unlinkSync(exclPath);
    symlinkSync(outsideVictim, exclPath);
    assert.throws(
      () => initProject({ cwd: repoIgnoredSymlink, homeDir: acHome, localOnly: true }),
      (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_UNSAFE",
    );
    assert.equal(readFileSync(outsideVictim, "utf8"), "SAFE\n");

    // 6. GLM L-2 + M2-02: FIFO at .git/info/exclude fails immediately (<1.5s) across local-only init, in-worktree HOME, and minimal preview (POSIX only)
    if (process.platform !== "win32") {
      const repoFifo = join(root, "repo-fifo");
      mkdirSync(repoFifo, { recursive: true });
      initGitRepo(repoFifo);
      const fifoPath = join(repoFifo, ".git", "info", "exclude");
      unlinkSync(fifoPath);
      const mk = spawnSync("mkfifo", [fifoPath], { encoding: "utf8" });
      if (mk.status === 0) {
        const start1 = performance.now();
        assert.throws(
          () => initProject({ cwd: repoFifo, homeDir: acHome, localOnly: true }),
          (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_UNSAFE",
        );
        assert.ok(performance.now() - start1 < 1500, "FIFO pre-check should fail fast on out-of-repo HOME");

        const start2 = performance.now();
        assert.throws(
          () => initProject({ cwd: repoFifo, homeDir: join(repoFifo, "state"), localOnly: true }),
          (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_UNSAFE",
        );
        assert.ok(performance.now() - start2 < 1500, "FIFO pre-check should fail fast on in-worktree HOME");

        const start3 = performance.now();
        const fifoPreview = inspectSetup({
          cwd: repoFifo,
          homeDir: join(root, "fake-home"),
          agentCarryHomeDir: join(repoFifo, "state"),
          profile: "minimal",
          pathEnv: "",
        });
        assert.equal(fifoPreview.actions.find((a) => a.id === "init-repo")?.status, "blocked");
        assert.ok(performance.now() - start3 < 1500, "minimal preview should fail fast on FIFO exclude");

        // M3-01: Public SDK inspectLocalOnlyGitState(worktreePath) omitting commonGitDir also fails fast (<1.5s)
        const start4 = performance.now();
        assert.throws(
          () => inspectLocalOnlyGitState(repoFifo),
          (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_UNSAFE",
        );
        assert.ok(performance.now() - start4 < 1500, "public SDK inspectLocalOnlyGitState without commonGitDir must fail fast on FIFO");
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("v1.6.0 M4+M5 Round-2 hardening: B2-02 lock/ownership, H2-01..H2-04 setup/HOME guards, M-07 stale lock, M2-03/M2-04", () => {
  const root = createTempDir("ac-m4-r2-");
  try {
    const acHome = join(root, "ac-home");
    const fakeHome = join(root, "fake-home");
    mkdirSync(fakeHome, { recursive: true });

    // 1. B2-02 + M-07: Stale lock recovery, publishedIdentity ownership, non-dir projects precheck, and mixed-mode lock serialization
    const repoLock = join(root, "repo-lock");
    mkdirSync(repoLock, { recursive: true });
    initGitRepo(repoLock);
    const lockPath = join(repoLock, ".git", ".ac-local-only.lock");
    writeFileSync(
      lockPath,
      JSON.stringify({ pid: 999999, createdAt: "2020-01-01T00:00:00.000Z" }) + "\n",
      "utf8",
    );
    const staleStart = performance.now();
    const initAfterStale = initProject({ cwd: repoLock, homeDir: acHome, localOnly: true });
    assert.ok(initAfterStale.projectId.startsWith("ac_proj_"));
    // Live-lock wait timeout is LOCAL_ONLY_LOCK_WAIT_MS (5000ms); Windows parallel CI spawns
    // multiple git.exe processes during initProject and can legitimately take >1.5s even after immediate reclaim.
    const staleReclaimBudgetMs = process.platform === "win32" ? 4000 : 1500;
    assert.ok(
      performance.now() - staleStart < staleReclaimBudgetMs,
      "Stale lock from dead PID must be reclaimed quickly",
    );
    assert.equal(existsSync(lockPath), false);

    // Published identity returned directly from createManifestExclusive
    const repoManifestId = join(root, "repo-manifest-id");
    mkdirSync(repoManifestId, { recursive: true });
    initGitRepo(repoManifestId);
    const createdManifest = createManifestExclusive({ worktreePath: repoManifestId });
    assert.ok(createdManifest.publishedIdentity.dev >= 0);
    assert.ok(createdManifest.publishedIdentity.ino > 0);
    assert.equal(createdManifest.publishedIdentity.contentSha256.length, 64);

    // Non-directory <home>/projects fails BEFORE touching .agentcarry/project.toml or info/exclude
    const repoBadProjects = join(root, "repo-bad-projects");
    const badProjectsHome = join(root, "bad-projects-home");
    mkdirSync(repoBadProjects, { recursive: true });
    mkdirSync(badProjectsHome, { recursive: true });
    initGitRepo(repoBadProjects);
    writeFileSync(join(badProjectsHome, "projects"), "not-a-directory\n", "utf8");
    assert.throws(() => initProject({ cwd: repoBadProjects, homeDir: badProjectsHome, localOnly: true }));
    assert.equal(existsSync(join(repoBadProjects, ".agentcarry", "project.toml")), false);

    // Mixed-mode lock serialization: while a live lock is held, a normal initProject in another process
    // waits/rejects instead of racing to adopt an uncommitted manifest
    const repoMixedLock = join(root, "repo-mixed-lock");
    mkdirSync(repoMixedLock, { recursive: true });
    initGitRepo(repoMixedLock);
    withCommonGitDirLocalOnlyLock(join(repoMixedLock, ".git"), () => {
      const childProbe = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `import { initProject } from ${JSON.stringify(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "core", "index.js")).href)};
           try { initProject({ cwd: ${JSON.stringify(repoMixedLock)}, homeDir: ${JSON.stringify(acHome)} }); process.exit(0); }
           catch (e) { console.error(e && e.code ? e.code : String(e)); process.exit(42); }`,
        ],
        { cwd: dirname(fileURLToPath(import.meta.url)), encoding: "utf8", timeout: 10_000 },
      );
      assert.equal(childProbe.status, 42, `Expected blocked child exit 42, got ${childProbe.status}: ${childProbe.stderr}`);
      assert.match(childProbe.stderr, /LOCAL_ONLY_LOCK_BUSY/);
    });

    // 2. H2-01: uninstallSetup rejects apply-intent plans and omitted/mismatched hosts
    const repoUninst = join(root, "repo-uninst-r2");
    mkdirSync(repoUninst, { recursive: true });
    initGitRepo(repoUninst);
    const applyPlan = inspectSetup({
      cwd: repoUninst,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      hosts: ["cursor"],
      pathEnv: "",
    });
    assert.equal(applyPlan.planBinding?.intent, "apply");
    applySetup({
      cwd: repoUninst,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      hosts: ["cursor"],
      pathEnv: "",
      approvedPlan: applyPlan,
    });
    assert.throws(
      () =>
        uninstallSetup({
          cwd: repoUninst,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          hosts: ["cursor"],
          pathEnv: "",
          approvedPlan: applyPlan,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    const uninstCursorPlan = inspectSetup({
      cwd: repoUninst,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      planIntent: "uninstall",
      hosts: ["cursor"],
      pathEnv: "",
    });
    assert.throws(
      () =>
        uninstallSetup({
          cwd: repoUninst,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          pathEnv: "",
          approvedPlan: uninstCursorPlan,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    assert.throws(
      () =>
        uninstallSetup({
          cwd: repoUninst,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          hosts: [],
          pathEnv: "",
          approvedPlan: uninstCursorPlan,
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    assert.equal(existsSync(join(repoUninst, "AGENTS.md")), true);
    assert.equal(existsSync(join(repoUninst, ".cursor", "mcp.json")), true);

    // 3. H2-02: Tampered contentToWrite on approvedPlan (with original OR forged signature) is rejected
    const repoContentTamper = join(root, "repo-content-tamper");
    mkdirSync(repoContentTamper, { recursive: true });
    initGitRepo(repoContentTamper);
    const cleanPlan = inspectSetup({
      cwd: repoContentTamper,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      hosts: ["cursor"],
      pathEnv: "",
    });
    const tamperedActions = cleanPlan.actions.map((a) =>
      a.id === "repo-agents-bridge" ? { ...a, contentToWrite: "PWNED-CONTENT\n" } : a,
    );
    assert.throws(
      () =>
        applySetup({
          cwd: repoContentTamper,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          hosts: ["cursor"],
          pathEnv: "",
          approvedPlan: { ...cleanPlan, actions: tamperedActions },
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    // Even if a caller recomputes/forges actionSignature over tampered contentToWrite, live re-derivation still blocks it!
    const forgedSig = createHash("sha256")
      .update(
        JSON.stringify(
          tamperedActions.map((a) => ({
            id: a.id,
            kind: a.kind,
            hostId: a.hostId ?? null,
            scope: a.scope,
            targetPath: a.targetPath,
            status: a.status,
            localOnlyInit: a.localOnlyInit === true,
            authorizedRoot: a.authorizedRoot ?? null,
            relativeTarget: a.relativeTarget ?? null,
            contentToWriteSha256:
              a.contentToWrite !== undefined
                ? createHash("sha256").update(a.contentToWrite, "utf8").digest("hex")
                : null,
            expectedSnapshot: a.expectedSnapshot
              ? {
                  dev: a.expectedSnapshot.dev,
                  ino: a.expectedSnapshot.ino,
                  fileMode: a.expectedSnapshot.fileMode,
                  contentSha256: a.expectedSnapshot.contentSha256,
                }
              : null,
            nativeBinaryPath: a.nativeBinaryPath ?? null,
            nativeBinaryIdentity: a.nativeBinaryIdentity
              ? {
                  canonicalPath: a.nativeBinaryIdentity.canonicalPath,
                  dev: a.nativeBinaryIdentity.dev,
                  ino: a.nativeBinaryIdentity.ino,
                  size: a.nativeBinaryIdentity.size,
                  mtimeNs: a.nativeBinaryIdentity.mtimeNs,
                }
              : null,
            manualCommand: a.manualCommand ?? null,
          })),
        ),
        "utf8",
      )
      .digest("hex");
    assert.throws(
      () =>
        applySetup({
          cwd: repoContentTamper,
          homeDir: fakeHome,
          agentCarryHomeDir: acHome,
          hosts: ["cursor"],
          pathEnv: "",
          approvedPlan: {
            ...cleanPlan,
            actions: tamperedActions,
            planBinding: { ...cleanPlan.planBinding!, actionSignature: forgedSig },
          },
        }),
      /APPROVED_PLAN_MISMATCH/,
    );
    assert.equal(existsSync(join(repoContentTamper, "AGENTS.md")), false);

    // 4. H2-03: Interactive Skill-only confirmation stops if a new repo action appears mid-prompt
    const repoSkillDrift = join(root, "repo-skill-drift");
    const driftHome = join(root, "drift-home");
    const onlyGitBin = join(root, "only-git-bin");
    mkdirSync(repoSkillDrift, { recursive: true });
    mkdirSync(driftHome, { recursive: true });
    mkdirSync(onlyGitBin, { recursive: true });
    initGitRepo(repoSkillDrift);
    const gitBin = spawnSync(process.platform === "win32" ? "where" : "which", ["git"], {
      encoding: "utf8",
    }).stdout
      .split(/\r?\n/)[0]
      ?.trim();
    if (gitBin && process.platform !== "win32") {
      symlinkSync(gitBin, join(onlyGitBin, "git"));
    }
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    const prevPath = process.env.PATH;
    process.env.HOME = driftHome;
    process.env.USERPROFILE = driftHome;
    if (gitBin && process.platform !== "win32") {
      process.env.PATH = onlyGitBin;
    }
    try {
      const initPrep = makeCliCapture();
      assert.equal(
        runCli(
          ["setup", "--apply", "--no-skill", "--cwd", repoSkillDrift, "--home", acHome],
          initPrep.io,
        ),
        0,
      );
      const driftCap = makeCliCapture();
      const driftCode = runCli(["setup", "--cwd", repoSkillDrift, "--home", acHome], {
        ...driftCap.io,
        isInteractiveTty: true,
        promptInteractiveLine: () => {
          mkdirSync(join(driftHome, ".cursor"), { recursive: true });
          return "y";
        },
      });
      assert.equal(driftCode, 1);
      assert.match(driftCap.getStderr(), /Setup state changed during Skill confirmation/i);
      assert.equal(existsSync(join(repoSkillDrift, ".cursor", "mcp.json")), false);
      assert.equal(existsSync(join(driftHome, ".agents", "skills", "agentcarry", "SKILL.md")), false);
    } finally {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
      if (prevPath === undefined) delete process.env.PATH;
      else process.env.PATH = prevPath;
    }

    // 5. H2-04: HOME guard rejects fake ac-probe-only ignore, *.db-only ignore (WAL/SHM exposed), and linked worktree HOME inside main worktree
    const repoFakeProbe = join(root, "repo-fake-probe");
    mkdirSync(repoFakeProbe, { recursive: true });
    initGitRepo(repoFakeProbe);
    writeFileSync(join(repoFakeProbe, ".gitignore"), "state/projects/ac-probe/state.db\n", "utf8");
    assert.throws(
      () => initProject({ cwd: repoFakeProbe, homeDir: join(repoFakeProbe, "state"), localOnly: true }),
      /LOCAL_ONLY_HOME_IN_WORKTREE/,
    );

    const repoDbOnly = join(root, "repo-db-only-ignore");
    mkdirSync(repoDbOnly, { recursive: true });
    initGitRepo(repoDbOnly);
    writeFileSync(join(repoDbOnly, ".gitignore"), "*.db\n", "utf8");
    assert.throws(
      () => initProject({ cwd: repoDbOnly, homeDir: join(repoDbOnly, "state"), localOnly: true }),
      /LOCAL_ONLY_HOME_IN_WORKTREE/,
    );

    const repoMainWt = join(root, "repo-main-wt");
    const repoLinkedWt = join(root, "repo-linked-wt");
    mkdirSync(repoMainWt, { recursive: true });
    initGitRepo(repoMainWt);
    runGit(repoMainWt, ["worktree", "add", "-b", "wt-home-check", repoLinkedWt]);
    assert.throws(
      () =>
        initProject({
          cwd: repoLinkedWt,
          homeDir: join(repoMainWt, "unignored-state"),
          localOnly: true,
        }),
      /LOCAL_ONLY_HOME_IN_WORKTREE/,
    );

    // 6. M2-03: publishFileExclusiveUnderRootWithIdentity leaves zero .tmp files on EEXIST
    const pubDir = join(root, "pub-eexist");
    mkdirSync(pubDir, { recursive: true });
    const firstPub = publishFileExclusiveUnderRootWithIdentity({
      authorizedRootPath: pubDir,
      relativeTarget: "target.txt",
      content: "first\n",
    });
    assert.equal(existsSync(firstPub.path), true);
    assert.throws(
      () =>
        publishFileExclusiveUnderRootWithIdentity({
          authorizedRootPath: pubDir,
          relativeTarget: "target.txt",
          content: "second\n",
        }),
      (err: unknown) => (err as NodeJS.ErrnoException)?.code === "EEXIST",
    );
    const leftoverTmp = readdirSync(pubDir).filter((n) => n.endsWith(".tmp"));
    assert.deepEqual(leftoverTmp, []);

    // 7. M2-04: Next step preserves --cwd, --home (quoting spaces), and --global
    const spacedRepo = join(root, "repo with spaces");
    const spacedHome = join(root, "home with spaces");
    mkdirSync(spacedRepo, { recursive: true });
    initGitRepo(spacedRepo);
    const prevHome2 = process.env.HOME;
    process.env.HOME = fakeHome;
    try {
      const nextStepCap = makeCliCapture();
      assert.equal(
        runCli(
          [
            "setup",
            "--profile",
            "minimal",
            "--cwd",
            spacedRepo,
            "--home",
            spacedHome,
          ],
          nextStepCap.io,
        ),
        0,
      );
      assert.ok(nextStepCap.getStdout().includes(`--cwd "${spacedRepo}"`));
      assert.ok(nextStepCap.getStdout().includes(`--home "${spacedHome}"`));

      // L3-01: Dash-prefixed --home=-demo emits --home=-demo (parseable by parseArgs, not --home -demo)
      const dashHomeCap = makeCliCapture();
      assert.equal(
        runCli(
          ["setup", "--profile", "minimal", "--cwd", spacedRepo, "--home=-demo"],
          dashHomeCap.io,
        ),
        0,
      );
      assert.ok(dashHomeCap.getStdout().includes("--home=-demo"));
      assert.equal(dashHomeCap.getStdout().includes("--home -demo"), false);
    } finally {
      if (prevHome2 === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome2;
    }

    // 8. B3-02: Alive-PID lock older than 10 minutes MUST NOT be reclaimed by another process
    const repoOldLiveLock = join(root, "repo-old-live-lock");
    mkdirSync(repoOldLiveLock, { recursive: true });
    initGitRepo(repoOldLiveLock);
    const oldLiveLockPath = join(repoOldLiveLock, ".git", ".ac-local-only.lock");
    const elevenMinAgo = new Date(Date.now() - 11 * 60_000);
    writeFileSync(
      oldLiveLockPath,
      JSON.stringify({ pid: process.pid, createdAt: elevenMinAgo.toISOString() }) + "\n",
      "utf8",
    );
    utimesSync(oldLiveLockPath, elevenMinAgo, elevenMinAgo);
    const oldLiveChild = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `import { initProject } from ${JSON.stringify(pathToFileURL(join(dirname(fileURLToPath(import.meta.url)), "..", "dist", "core", "index.js")).href)};
         try { initProject({ cwd: ${JSON.stringify(repoOldLiveLock)}, homeDir: ${JSON.stringify(acHome)} }); process.exit(0); }
         catch (e) { console.error(e && e.code ? e.code : String(e)); process.exit(43); }`,
      ],
      { cwd: dirname(fileURLToPath(import.meta.url)), encoding: "utf8", timeout: 10_000 },
    );
    assert.equal(oldLiveChild.status, 43, `Alive-PID old lock must NOT be reclaimed: ${oldLiveChild.stderr}`);
    assert.match(oldLiveChild.stderr, /LOCAL_ONLY_LOCK_BUSY/);
    unlinkSync(oldLiveLockPath);

    // 9. H3-02: POSIX literal backslash HOME must not be normalized to `/` for Git ignore probes
    if (process.platform !== "win32") {
      const repoBackslash = join(root, "repo-backslash-home");
      mkdirSync(repoBackslash, { recursive: true });
      initGitRepo(repoBackslash);
      writeFileSync(join(repoBackslash, ".gitignore"), "foo/bar/\n", "utf8");
      const literalBackslashHome = join(repoBackslash, "foo\\bar");
      assert.throws(
        () => initProject({ cwd: repoBackslash, homeDir: literalBackslashHome, localOnly: true }),
        /LOCAL_ONLY_HOME_IN_WORKTREE/,
      );
    }

    // 10. H3-03: Dynamic options.hosts getter in uninstallSetup cannot widen uninstall scope
    const repoDynHosts = join(root, "repo-dyn-hosts");
    mkdirSync(repoDynHosts, { recursive: true });
    initGitRepo(repoDynHosts);
    applySetup({
      cwd: repoDynHosts,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      hosts: ["cursor", "claude-code"],
      pathEnv: "",
    });
    const cursorUninstPlan = inspectSetup({
      cwd: repoDynHosts,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      planIntent: "uninstall",
      hosts: ["cursor"],
      pathEnv: "",
    });
    let hostReadCount = 0;
    const dynUninstOpts = {
      cwd: repoDynHosts,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      pathEnv: "",
      approvedPlan: cursorUninstPlan,
      get hosts(): readonly ("cursor")[] | undefined {
        hostReadCount += 1;
        return hostReadCount === 1 ? ["cursor"] : undefined;
      },
    };
    uninstallSetup(dynUninstOpts as unknown as Parameters<typeof uninstallSetup>[0]);
    assert.equal(hostReadCount, 1, "uninstallSetup must snapshot options.hosts exactly once");
    assert.equal(existsSync(join(repoDynHosts, "AGENTS.md")), true, "AGENTS.md must remain untouched");
    assert.equal(
      existsSync(join(repoDynHosts, ".claude", "settings.local.json")),
      true,
      "Claude config must remain untouched when only cursor was approved",
    );

    // 11. H3-04: Dynamic approvedPlan.actions getter cannot inject actions after signature verification
    const repoDynActions = join(root, "repo-dyn-actions");
    mkdirSync(repoDynActions, { recursive: true });
    initGitRepo(repoDynActions);
    const basePlan = inspectSetup({
      cwd: repoDynActions,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      hosts: ["cursor"],
      includeInit: false,
      includeSkill: false,
      pathEnv: "",
    });
    const emptyPlan = inspectSetup({
      cwd: repoDynActions,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      hosts: [],
      includeInit: false,
      includeSkill: false,
      pathEnv: "",
    });
    const emptyNoReadyPlan = {
      ...emptyPlan,
      actions: emptyPlan.actions.filter((a) => a.status !== "ready_to_apply"),
      planBinding: {
        ...emptyPlan.planBinding!,
        actionSignature: createHash("sha256").update("[]", "utf8").digest("hex"),
      },
    };
    let actionsReadCount = 0;
    const dynPlan = {
      ...emptyNoReadyPlan,
      get actions() {
        actionsReadCount += 1;
        return actionsReadCount === 1 ? [] : basePlan.actions;
      },
    };
    applySetup({
      cwd: repoDynActions,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      hosts: [],
      includeInit: false,
      includeSkill: false,
      pathEnv: "",
      approvedPlan: dynPlan,
    });
    assert.equal(actionsReadCount, 1, "applySetup must snapshot approvedPlan.actions exactly once");
    assert.equal(existsSync(join(repoDynActions, ".cursor", "mcp.json")), false);
    assert.equal(existsSync(join(repoDynActions, "AGENTS.md")), false);

    // 12. L4-01 / P2-01: snapshotSetupOptions & snapshotApprovedPlan read options.env, detectedHosts[].signals,
    // and actions[].expectedSnapshot getters at most once
    let envReadCount = 0;
    inspectSetup({
      cwd: repoDynActions,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      pathEnv: "",
      get env() {
        envReadCount += 1;
        return {};
      },
    } as unknown as Parameters<typeof inspectSetup>[0]);
    assert.equal(envReadCount, 1, "inspectSetup must read options.env getter exactly once");

    let signalsReadCount = 0;
    let snapReadCount = 0;
    const planWithGetters = {
      ...emptyNoReadyPlan,
      detectedHosts: [
        {
          hostId: "cursor" as const,
          displayName: "Cursor",
          detected: true,
          get signals() {
            signalsReadCount += 1;
            return signalsReadCount === 1 ? ["first-signal"] : ["tampered-signal"];
          },
        },
      ],
      actions: emptyPlan.actions.map((a) => ({
        ...a,
        status: "already_configured" as const,
        get expectedSnapshot() {
          snapReadCount += 1;
          return undefined;
        },
      })),
    };
    applySetup({
      cwd: repoDynActions,
      homeDir: fakeHome,
      agentCarryHomeDir: acHome,
      hosts: [],
      includeInit: false,
      includeSkill: false,
      pathEnv: "",
      approvedPlan: planWithGetters as unknown as NonNullable<
        NonNullable<Parameters<typeof applySetup>[0]>["approvedPlan"]
      >,
    });
    assert.equal(signalsReadCount, 1, "snapshotApprovedPlan must read detectedHosts[].signals getter exactly once");
    assert.equal(
      snapReadCount,
      emptyPlan.actions.length,
      "snapshotApprovedPlan must read each action expectedSnapshot getter exactly once",
    );

    // 13. H4-02 / R4-M3: Exclude internal rollback refuses to delete exclude when lock ownership is lost
    const repoLostLock = join(root, "repo-lost-lock");
    mkdirSync(repoLostLock, { recursive: true });
    initGitRepo(repoLostLock);
    writeFileSync(join(repoLostLock, ".gitignore"), "!/.agentcarry/\n", "utf8");
    const lostLockGitDir = join(repoLostLock, ".git");
    withCommonGitDirLocalOnlyLock(lostLockGitDir, () => {
      // Simulate external deletion of the active lockfile before internal exclude rollback triggers
      unlinkSync(join(lostLockGitDir, ".ac-local-only.lock"));
      assert.throws(
        () => initProject({ cwd: repoLostLock, homeDir: acHome, localOnly: true }),
        (err: unknown) =>
          err instanceof LocalOnlyExcludeError &&
          err.code === "LOCAL_ONLY_EXCLUDE_OVERRIDDEN" &&
          /could not be completed/i.test(err.message),
      );
    });
    assert.match(
      readFileSync(join(lostLockGitDir, "info", "exclude"), "utf8"),
      /agentcarry:local-only:start/,
      "Lost-lock rollback must preserve written exclude file instead of deleting under lost lock",
    );

    // 14. M4-01 / R4-L1: Separate gitdir ending with a trailing space still pre-validates FIFO quickly (<1.5s)
    if (process.platform !== "win32") {
      const repoTrailingSpace = join(root, "repo-trailing-space");
      const metaTrailingSpace = join(root, "meta-dir ");
      mkdirSync(repoTrailingSpace, { recursive: true });
      execFileSync("git", ["init", "-q", "-b", "main", "--separate-git-dir", metaTrailingSpace], {
        cwd: repoTrailingSpace,
        env: buildSanitizedGitEnv(),
      });
      const tsFifo = join(metaTrailingSpace, "info", "exclude");
      unlinkSync(tsFifo);
      const mkTs = spawnSync("mkfifo", [tsFifo], { encoding: "utf8" });
      if (mkTs.status === 0) {
        const t0 = performance.now();
        assert.throws(
          () => inspectLocalOnlyGitState(repoTrailingSpace),
          (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_UNSAFE",
        );
        assert.ok(performance.now() - t0 < 1500, "Trailing-space gitdir FIFO must fail fast in inspectLocalOnlyGitState");

        const t1 = performance.now();
        assert.throws(
          () => arePathsIgnoredByGit(repoTrailingSpace, ["a.txt"]),
          (err: unknown) => err instanceof LocalOnlyExcludeError && err.code === "LOCAL_ONLY_EXCLUDE_UNSAFE",
        );
        assert.ok(performance.now() - t1 < 1500, "Trailing-space gitdir FIFO must fail fast in arePathsIgnoredByGit");
      }
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
