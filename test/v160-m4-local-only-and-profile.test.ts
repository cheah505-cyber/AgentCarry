import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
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
import test from "node:test";

import {
  applySetup,
  inspectSetup,
  sanitizeSetupInspectForJson,
} from "../dist/adapters/index.js";
import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  LOCAL_ONLY_EXCLUDE_END_MARKER,
  LOCAL_ONLY_EXCLUDE_PATTERN,
  LOCAL_ONLY_EXCLUDE_START_MARKER,
  LocalOnlyExcludeError,
  MAX_GIT_EXCLUDE_BYTES,
  createProjectBackup,
  exportProjectIndex,
  initProject,
  inspectLocalOnlyGitState,
  primeScope,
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

    // 6. Backup + Restore --force works cleanly
    const backupRes = await createProjectBackup({ cwd: repo, homeDir: acHome });
    const restoreRes = await restoreProjectBackup({
      backupPath: backupRes.backupPath,
      force: true,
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
    assert.equal(res.gitExcludePath, join(mainRepo, ".git", "info", "exclude"));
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
