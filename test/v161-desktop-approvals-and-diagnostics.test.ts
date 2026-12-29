import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

import { runCli, type CliIo } from "../dist/cli/index.js";
import { buildDialogText, type DialogRunResult } from "../dist/cli/approval-dialog.js";
import {
  DYNAMIC_BOUNDARY_MARKER,
  initProject,
  primeScope,
  runDoctor,
  type ApprovalRequestRecord,
} from "../dist/core/index.js";
import { sha256NormalizedSkillText } from "../dist/core/scope/skill-digests.js";

const REPO_ROOT = resolve(import.meta.dirname, "..");

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function createTempGitRepo(root: string, name: string): string {
  const repoDir = join(root, name);
  mkdirSync(repoDir, { recursive: true });
  git(repoDir, ["init", "-b", "main"]);
  git(repoDir, ["config", "user.name", "Test"]);
  git(repoDir, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(repoDir, "README.md"), `# ${name}\n`, "utf8");
  git(repoDir, ["add", "README.md"]);
  git(repoDir, ["commit", "-m", "init"]);
  return repoDir;
}

function makeCaptureIo(extra: Partial<CliIo> = {}): {
  readonly io: CliIo;
  readonly stdout: () => string;
  readonly stderr: () => string;
} {
  let out = "";
  let err = "";
  return {
    io: {
      stdout: (text) => {
        out += text;
      },
      stderr: (text) => {
        err += text;
      },
      ...extra,
    },
    stdout: () => out,
    stderr: () => err,
  };
}

describe("v1.6.1 Stage 2: cross-project watch --all --dialog, prime pending approvals, and low-noise doctor checks", () => {
  it("watch --all --dialog: enforces TTY, rejects --cwd combo, scopes each ticket to its verified root, caps per poll, and blocks tampered manifests", () => {
    const root = mkdtempSync(join(tmpdir(), "ac-v161-watch-all-"));
    const acHome = join(root, "ac-home");
    try {
      const repoA = createTempGitRepo(root, "repo-alpha");
      const repoB = createTempGitRepo(root, "repo-beta");
      initProject({ cwd: repoA, homeDir: acHome, slug: "repo-alpha" });
      initProject({ cwd: repoB, homeDir: acHome, slug: "repo-beta" });

      // Queue one pending policy ticket in each repository from non-interactive callers.
      const qA = makeCaptureIo({ isInteractiveTty: false });
      assert.equal(
        runCli(
          [
            "task",
            "add",
            "Alpha task",
            "--id",
            "T-ALPHA-1",
            "--acceptance",
            "node -v",
            "--human-approved-policy",
            "--cwd",
            repoA,
            "--home",
            acHome,
          ],
          qA.io,
        ),
        1,
      );
      assert.match(qA.stderr(), /PENDING_HUMAN_APPROVAL/);

      const qB = makeCaptureIo({ isInteractiveTty: false });
      assert.equal(
        runCli(
          [
            "task",
            "add",
            "Beta task",
            "--id",
            "T-BETA-1",
            "--acceptance",
            "node -v",
            "--human-approved-policy",
            "--cwd",
            repoB,
            "--home",
            acHome,
          ],
          qB.io,
        ),
        1,
      );
      assert.match(qB.stderr(), /PENDING_HUMAN_APPROVAL/);

      // Red-team 1: non-TTY watch --all MUST fail closed with zero dialog calls.
      let nonTtyCalls = 0;
      const nonTty = makeCaptureIo({
        isInteractiveTty: false,
        dialogEnvironment: {
          platform: "linux",
          display: ":0",
          waylandDisplay: undefined,
          path: "/usr/bin",
        },
        dialogRunner: () => {
          nonTtyCalls += 1;
          return { status: 0 };
        },
        watchPollLimit: 1,
        watchSleep: () => {},
      });
      assert.equal(
        runCli(["approvals", "watch", "--all", "--dialog", "--home", acHome], nonTty.io),
        1,
      );
      assert.match(nonTty.stderr(), /APPROVALS_WATCH_REQUIRES_TTY/);
      assert.equal(nonTtyCalls, 0);

      // Red-team 2: --all + --cwd is rejected with exit 2.
      const badCombo = makeCaptureIo({ isInteractiveTty: true });
      assert.equal(
        runCli(["approvals", "watch", "--all", "--cwd", repoA, "--home", acHome], badCombo.io),
        2,
      );

      // Red-team 3: --max-per-poll 1 caps dialogs to 1 and defers the second ticket.
      const seenTexts: string[] = [];
      const seenArgvs: Array<readonly string[]> = [];
      // Inject a fake executable zenity path via PATH so detectDialogBackend succeeds cross-OS.
      const fakeBin = join(root, "fake-bin");
      mkdirSync(fakeBin, { recursive: true });
      const fakeZenity = join(fakeBin, "zenity");
      writeFileSync(fakeZenity, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const cappedWithFakeBin = makeCaptureIo({
        isInteractiveTty: true,
        dialogEnvironment: {
          platform: "linux",
          display: ":0",
          waylandDisplay: undefined,
          path: fakeBin,
        },
        dialogRunner: (_binary, args): DialogRunResult => {
          seenArgvs.push(args);
          const textIdx = args.indexOf("--text");
          const text = textIdx >= 0 ? (args[textIdx + 1] ?? "") : "";
          seenTexts.push(text);
          if (text.includes("Project: repo-alpha")) {
            return { status: 0 };
          }
          return { status: 1 };
        },
        watchPollLimit: 2,
        watchSleep: () => {},
      });
      assert.equal(
        runCli(
          [
            "approvals",
            "watch",
            "--all",
            "--dialog",
            "--max-per-poll",
            "1",
            "--home",
            acHome,
          ],
          cappedWithFakeBin.io,
        ),
        0,
      );
      assert.equal(seenTexts.length, 2, "expected 1 dialog per poll across 2 polls");
      assert.match(cappedWithFakeBin.stderr(), /Deferred 1 additional pending ticket\(s\)/);
      for (const argv of seenArgvs) {
        assert.ok(argv.includes("--no-markup"));
        assert.ok(argv.includes("--default-cancel"));
      }
      assert.ok(seenTexts.some((t) => t.startsWith("Project: repo-alpha (")));
      assert.ok(seenTexts.some((t) => t.startsWith("Project: repo-beta (")));

      // Verify repo-alpha task was created (approved) and repo-beta task was NOT created (rejected).
      const listA = makeCaptureIo();
      assert.equal(runCli(["task", "list", "--cwd", repoA, "--home", acHome], listA.io), 0);
      assert.match(listA.stdout(), /T-ALPHA-1/);

      const listB = makeCaptureIo();
      assert.equal(runCli(["task", "list", "--cwd", repoB, "--home", acHome], listB.io), 0);
      assert.doesNotMatch(listB.stdout(), /T-BETA-1/);

      // Red-team 4: tamper repo-alpha manifest project_id -> watch --all must skip with APPROVAL_SCOPE_MISMATCH.
      const qA2 = makeCaptureIo({ isInteractiveTty: false });
      assert.equal(
        runCli(
          [
            "task",
            "add",
            "Alpha task 2",
            "--id",
            "T-ALPHA-2",
            "--acceptance",
            "node -v",
            "--human-approved-policy",
            "--cwd",
            repoA,
            "--home",
            acHome,
          ],
          qA2.io,
        ),
        1,
      );
      const manifestPath = join(repoA, ".agentcarry", "project.toml");
      const originalManifest = readFileSync(manifestPath, "utf8");
      writeFileSync(
        manifestPath,
        originalManifest.replace(/project_id\s*=\s*"[^"]+"/, 'project_id = "ac_proj_tampered_mismatch"'),
        "utf8",
      );
      let tamperedDialogCalls = 0;
      const tampered = makeCaptureIo({
        isInteractiveTty: true,
        dialogEnvironment: {
          platform: "linux",
          display: ":0",
          waylandDisplay: undefined,
          path: fakeBin,
        },
        dialogRunner: () => {
          tamperedDialogCalls += 1;
          return { status: 0 };
        },
        watchPollLimit: 1,
        watchSleep: () => {},
      });
      assert.equal(
        runCli(["approvals", "watch", "--all", "--dialog", "--home", acHome], tampered.io),
        0,
      );
      assert.equal(tamperedDialogCalls, 0);
      assert.match(tampered.stderr(), /APPROVAL_SCOPE_MISMATCH/);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("prime dynamic tail (T5-X): emits pending_approvals after DYNAMIC_BOUNDARY_MARKER with zero staticPrefixSha256 drift and zero bytes when 0", () => {
    const root = mkdtempSync(join(tmpdir(), "ac-v161-prime-pending-"));
    const acHome = join(root, "ac-home");
    try {
      const repoDir = createTempGitRepo(root, "repo-prime");
      initProject({ cwd: repoDir, homeDir: acHome, slug: "repo-prime" });

      const before = primeScope({ cwd: repoDir, homeDir: acHome });
      assert.equal(before.pendingApprovalCount, 0);
      assert.doesNotMatch(before.fullText, /pending_approvals/);

      // Queue one pending approval ticket.
      const queued = makeCaptureIo({ isInteractiveTty: false });
      assert.equal(
        runCli(
          [
            "task",
            "add",
            "Prime pending test",
            "--id",
            "T-PRIME-1",
            "--acceptance",
            "node -v",
            "--human-approved-policy",
            "--cwd",
            repoDir,
            "--home",
            acHome,
          ],
          queued.io,
        ),
        1,
      );
      const codeMatch = /code=([A-Z0-9]{6})/.exec(queued.stderr());
      assert.ok(codeMatch?.[1], "expected pending approval short code");

      const during = primeScope({ cwd: repoDir, homeDir: acHome });
      assert.equal(during.staticPrefixSha256, before.staticPrefixSha256);
      assert.equal(during.pendingApprovalCount, 1);
      const boundaryIdx = during.fullText.indexOf(DYNAMIC_BOUNDARY_MARKER);
      const pendingIdx = during.fullText.indexOf("pending_approvals: 1");
      assert.ok(boundaryIdx > 0 && pendingIdx > boundaryIdx, "pending_approvals must sit after DYNAMIC_BOUNDARY_MARKER");

      // Approve ticket and confirm dynamic tail returns to 0 bytes.
      const approveIo = makeCaptureIo({
        isInteractiveTty: true,
        promptInteractiveLine: () => "y",
      });
      assert.equal(
        runCli(["approve", codeMatch[1], "--cwd", repoDir, "--home", acHome], approveIo.io),
        0,
      );
      const after = primeScope({ cwd: repoDir, homeDir: acHome });
      assert.equal(after.staticPrefixSha256, before.staticPrefixSha256);
      assert.equal(after.pendingApprovalCount, 0);
      assert.doesNotMatch(after.fullText, /pending_approvals/);
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("doctor low-noise info checks (T3-X + HANDOFF.md info): flags legacy official SKILL.md and long HANDOFF.md as info-only while ignoring custom/symlinked skills and 300-line TASKS.md", () => {
    const root = mkdtempSync(join(tmpdir(), "ac-v161-doctor-info-"));
    const acHome = join(root, "ac-home");
    const fakeUserHome = join(root, "user-home");
    try {
      const repoDir = createTempGitRepo(root, "repo-doc");
      initProject({ cwd: repoDir, homeDir: acHome, slug: "repo-doc" });

      // 300-line external TASKS.md MUST NOT trigger any bloat warning/error.
      const bigTasks = ["# Tasks", ...Array.from({ length: 300 }, (_, i) => `- [ ] Task ${i + 1}`)].join("\n");
      writeFileSync(join(repoDir, "TASKS.md"), `${bigTasks}\n`, "utf8");

      // 90-line HANDOFF.md emits info-only (never warn/error).
      const longHandoff = ["# Handoff", ...Array.from({ length: 90 }, (_, i) => `- line ${i + 1}`)].join("\n");
      writeFileSync(join(repoDir, "HANDOFF.md"), `${longHandoff}\n`, "utf8");

      // Put official v1.6.0 legacy SKILL.md into fakeUserHome.
      const skillDir = join(fakeUserHome, ".agents", "skills", "agentcarry");
      mkdirSync(skillDir, { recursive: true });
      const skillPath = join(skillDir, "SKILL.md");
      const currentSkill = readFileSync(join(REPO_ROOT, "skills", "agentcarry", "SKILL.md"), "utf8");
      assert.equal(currentSkill.includes("`ac status`"), false);
      assert.equal(currentSkill.includes("`ac stats`"), true);

      const v160Skill = readFileSync(join(REPO_ROOT, "test", "fixtures", "agentcarry-skill-v160.md"), "utf8");
      writeFileSync(skillPath, v160Skill, "utf8");

      const report = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
      });
      assert.equal(report.errorCount, 0);
      assert.equal(report.warnCount, 0);
      assert.equal(report.findings.some((f) => f.title.includes("TASKS.md")), false);
      assert.equal(
        report.findings.some((f) => f.severity === "info" && f.title.includes("HANDOFF.md is long")),
        true,
      );
      assert.equal(
        report.findings.some(
          (f) => f.severity === "info" && f.title.includes("Outdated official user-level AgentCarry SKILL.md"),
        ),
        true,
      );

      // Official v1.6.1–v1.6.3 SKILL.md (frozen fixture prior to `ac status` -> `ac stats` fix) MUST be recognized as legacy.
      const v163Skill = readFileSync(join(REPO_ROOT, "test", "fixtures", "agentcarry-skill-v163.md"), "utf8");
      assert.equal(
        sha256NormalizedSkillText(v163Skill),
        "7455a89b8efbc3fbb8c4ec4b8eba706c42aa040830244457bf5e732ecdbd36bb",
      );
      writeFileSync(skillPath, v163Skill, "utf8");
      const v163Report = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
      });
      assert.equal(v163Report.errorCount, 0);
      assert.equal(v163Report.warnCount, 0);
      assert.equal(
        v163Report.findings.some(
          (f) => f.severity === "info" && f.title.includes("Outdated official user-level AgentCarry SKILL.md"),
        ),
        true,
      );
      writeFileSync(skillPath, v160Skill, "utf8");

      // Respect --skip-global-configs (skipDefaultGlobalConfigs).
      const skippedGlobal = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(
        skippedGlobal.findings.some((f) => f.title.includes("Outdated official user-level AgentCarry SKILL.md")),
        false,
      );

      // Customized SKILL.md (even 1 byte different) MUST produce zero findings.
      writeFileSync(skillPath, `${v160Skill}\n<!-- custom -->\n`, "utf8");
      const customReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
      });
      assert.equal(
        customReport.findings.some((f) => f.title.includes("Outdated official user-level AgentCarry SKILL.md")),
        false,
      );

      // Symlinked SKILL.md MUST be skipped without reading target.
      const externalTarget = join(root, "external-v160-skill.md");
      writeFileSync(externalTarget, v160Skill, "utf8");
      rmSync(skillPath, { force: true });
      symlinkSync(externalTarget, skillPath);
      const symlinkReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
      });
      assert.equal(
        symlinkReport.findings.some((f) => f.title.includes("Outdated official user-level AgentCarry SKILL.md")),
        false,
      );

      // Unreadable SKILL.md (chmod 000 on POSIX non-root) MUST NOT abort runDoctor.
      if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
        rmSync(skillPath, { force: true });
        writeFileSync(skillPath, v160Skill, "utf8");
        chmodSync(skillPath, 0o000);
        try {
          const unreadableReport = runDoctor({
            cwd: repoDir,
            homeDir: acHome,
            memoryHostHome: fakeUserHome,
          });
          assert.equal(unreadableReport.errorCount, 0);
          assert.equal(unreadableReport.warnCount, 0);
          assert.equal(
            unreadableReport.findings.some((f) => f.title.includes("Outdated official user-level AgentCarry SKILL.md")),
            false,
          );
        } finally {
          chmodSync(skillPath, 0o600);
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("audit gap closure (M-1, L-1, post-prompt TOCTOU, corrupt/symlink isolation, terminal fallback, dialog bounds, and low tokenBudget)", () => {
    const root = mkdtempSync(join(tmpdir(), "ac-v161-audit-gaps-"));
    const acHome = join(root, "ac-home");
    try {
      // L-1: ~/.agentcarry/projects as a regular file must NOT throw ENOTDIR.
      const brokenHome = join(root, "broken-home");
      mkdirSync(brokenHome, { recursive: true });
      writeFileSync(join(brokenHome, "projects"), "not-a-dir", "utf8");
      const brokenCap = makeCaptureIo({
        isInteractiveTty: true,
        watchPollLimit: 1,
        watchSleep: () => {},
      });
      assert.equal(runCli(["approvals", "watch", "--all", "--home", brokenHome], brokenCap.io), 0);

      // Build repo and queue ticket, plus corrupt DB + symlinked project dir inside acHome/projects.
      const repoDir = createTempGitRepo(root, "repo-gap");
      const init = initProject({ cwd: repoDir, homeDir: acHome, slug: "repo-gap" });
      const projectsRoot = join(acHome, "projects");
      const corruptDir = join(projectsRoot, "ac_proj_corrupt_001");
      mkdirSync(corruptDir, { recursive: true });
      writeFileSync(join(corruptDir, "state.db"), "not-sqlite-bytes", "utf8");
      const symlinkTarget = join(root, "external-proj-dir");
      mkdirSync(symlinkTarget, { recursive: true });
      symlinkSync(symlinkTarget, join(projectsRoot, "ac_proj_symlink_001"));

      const q1 = makeCaptureIo({ isInteractiveTty: false });
      assert.equal(
        runCli(
          [
            "task",
            "add",
            "Gap task 1",
            "--id",
            "T-GAP-1",
            "--acceptance",
            "node -v",
            "--human-approved-policy",
            "--cwd",
            repoDir,
            "--home",
            acHome,
          ],
          q1.io,
        ),
        1,
      );

      // M-1 (transient rebind error): temporarily rename manifest on poll 1, restore before poll 3 -> backs off poll 2, retries on poll 3 and succeeds via terminal fallback.
      const manifestPath = join(repoDir, ".agentcarry", "project.toml");
      const manifestBackup = readFileSync(manifestPath, "utf8");
      rmSync(manifestPath);
      let sleepCalls = 0;
      let promptCalls = 0;
      const retryCap = makeCaptureIo({
        isInteractiveTty: true,
        promptInteractiveLine: () => {
          promptCalls += 1;
          return "y";
        },
        watchPollLimit: 3,
        watchSleep: () => {
          sleepCalls += 1;
          if (sleepCalls === 1) {
            writeFileSync(manifestPath, manifestBackup, "utf8");
          }
        },
      });
      assert.equal(runCli(["approvals", "watch", "--all", "--home", acHome], retryCap.io), 0);
      assert.match(retryCap.stderr(), /will retry in 2 polls/);
      assert.equal(promptCalls, 1, "expected retry on poll 3 after transient manifest absence backoff");
      assert.match(retryCap.stderr(), /\[Project: repo-gap \|/);

      // Post-prompt TOCTOU: tamper manifest INSIDE dialogRunner callback -> must refuse to resolve.
      const q2 = makeCaptureIo({ isInteractiveTty: false });
      assert.equal(
        runCli(
          [
            "task",
            "add",
            "Gap task 2",
            "--id",
            "T-GAP-2",
            "--acceptance",
            "node -v",
            "--human-approved-policy",
            "--cwd",
            repoDir,
            "--home",
            acHome,
          ],
          q2.io,
        ),
        1,
      );
      const fakeBin = join(root, "fake-bin");
      mkdirSync(fakeBin, { recursive: true });
      writeFileSync(join(fakeBin, "zenity"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      const toctouCap = makeCaptureIo({
        isInteractiveTty: true,
        dialogEnvironment: { platform: "linux", display: ":0", waylandDisplay: undefined, path: fakeBin },
        dialogRunner: () => {
          writeFileSync(
            manifestPath,
            manifestBackup.replace(/project_id\s*=\s*"[^"]+"/, 'project_id = "ac_proj_toctou_swap"'),
            "utf8",
          );
          return { status: 0 };
        },
        watchPollLimit: 1,
        watchSleep: () => {},
      });
      assert.equal(runCli(["approvals", "watch", "--all", "--dialog", "--home", acHome], toctouCap.io), 0);
      assert.match(toctouCap.stderr(), /APPROVAL_SCOPE_MISMATCH/);
      // Restore manifest and confirm T-GAP-2 was NOT created.
      writeFileSync(manifestPath, manifestBackup, "utf8");
      const listAfterToctou = makeCaptureIo();
      assert.equal(runCli(["task", "list", "--cwd", repoDir, "--home", acHome], listAfterToctou.io), 0);
      assert.doesNotMatch(listAfterToctou.stdout(), /T-GAP-2/);

      // M-1 (dialog timeout message clarity): timeout maps to skip with clear non-misleading notice.
      const timeoutCap = makeCaptureIo({
        isInteractiveTty: true,
        dialogEnvironment: { platform: "linux", display: ":0", waylandDisplay: undefined, path: fakeBin },
        dialogRunner: () => ({ status: null, error: "ETIMEDOUT" }),
        watchPollLimit: 1,
        watchSleep: () => {},
      });
      assert.equal(runCli(["approvals", "watch", "--all", "--dialog", "--home", acHome], timeoutCap.io), 0);
      assert.match(timeoutCap.stderr(), /not re-prompted this session; restart watch or run "ac approve/);

      // Low tokenBudget: pendingApprovalNotice drops gracefully without evicting active_handoff.
      const saveHandoff = makeCaptureIo();
      assert.equal(
        runCli(
          [
            "handoff",
            "save",
            "--done",
            "Completed core step",
            "--next",
            "Continue next step",
            "--cwd",
            repoDir,
            "--home",
            acHome,
          ],
          saveHandoff.io,
        ),
        0,
      );
      const tightBase = primeScope({ cwd: repoDir, homeDir: acHome, tokenBudget: 2400 });
      assert.equal(tightBase.pendingApprovalCount, 1);
      // Set budget right above totalTokens minus pendingApprovalNotice so notice drops while active_handoff survives.
      const tightBudget = Math.max(250, tightBase.totalTokens - 10);
      const tightResult = primeScope({ cwd: repoDir, homeDir: acHome, tokenBudget: tightBudget });
      assert.equal(tightResult.staticPrefixSha256, tightBase.staticPrefixSha256);
      assert.equal(tightResult.activeHandoffDropped, false);
      assert.ok(tightResult.totalTokens <= tightBudget);

      // buildDialogText Bidi escaping & DIALOG_TEXT_TOO_LONG fail-closed.
      const fakeRecord: ApprovalRequestRecord = {
        requestId: "apr_test_01",
        shortCode: "ABC123",
        workspaceId: "local-default",
        projectId: init.projectId,
        scopeId: init.scopeId,
        action: "task.add.acceptance_command",
        summary: "Safe summary",
        details: ["command=node -v"],
        payloadJson: "{}",
        actionHash: "a".repeat(64),
        contentHash: "b".repeat(64),
        schemaVersion: 10,
        state: "pending",
        effectiveState: "pending",
        revision: 1,
        requestedByActorType: "cli_unverified",
        requestedByActorId: "cli:local",
        sourceOrigin: "cli",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        resolvedAt: null,
        resolvedByActorType: null,
        resolvedByActorId: null,
        resolvedVia: null,
        resolutionNote: null,
      };
      const bidiRes = buildDialogText(fakeRecord, new Date(), {
        projectContext: { slug: "demo\u202Eslug", canonicalRootPath: "/tmp/repo\nfake" },
      });
      assert.equal(bidiRes.ok, true);
      if (bidiRes.ok) {
        assert.ok(!bidiRes.text.includes("\u202E"));
        assert.ok(bidiRes.text.startsWith("Project: demo\\u202eslug (/tmp/repo\\nfake)\n"));
      }
      const tooLongRes = buildDialogText(fakeRecord, new Date(), {
        projectContext: { slug: "demo", canonicalRootPath: `/${"x".repeat(2100)}` },
      });
      assert.deepEqual(tooLongRes, { ok: false, reason: "DIALOG_TEXT_TOO_LONG" });
    } finally {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("M-2 regression: transient backoff and tampered project_id mismatch prevent multi-project starvation and stderr spam under --max-per-poll 1", () => {
    const runStarvationCase = (mode: "transient" | "mismatch"): void => {
      const root = mkdtempSync(join(tmpdir(), `ac-v161-m2-${mode}-`));
      const acHome = join(root, "ac-home");
      try {
        const repoA = createTempGitRepo(root, "repo-a");
        const repoB = createTempGitRepo(root, "repo-b");
        const initA = initProject({ cwd: repoA, homeDir: acHome, slug: "repo-a" });
        const initB = initProject({ cwd: repoB, homeDir: acHome, slug: "repo-b" });

        for (const [repo, id] of [
          [repoA, "T-M2-A"],
          [repoB, "T-M2-B"],
        ] as const) {
          const q = makeCaptureIo({ isInteractiveTty: false });
          assert.equal(
            runCli(
              [
                "task",
                "add",
                `Task ${id}`,
                "--id",
                id,
                "--acceptance",
                "node -v",
                "--human-approved-policy",
                "--cwd",
                repo,
                "--home",
                acHome,
              ],
              q.io,
            ),
            1,
          );
        }

        // Determine which project sorts first in ~/.agentcarry/projects/ and break THAT project.
        const firstProjectId = [initA.projectId, initB.projectId].sort()[0]!;
        const firstIsA = firstProjectId === initA.projectId;
        const brokenRepo = firstIsA ? repoA : repoB;
        const healthySlug = firstIsA ? "repo-b" : "repo-a";
        const manifestPath = join(brokenRepo, ".agentcarry", "project.toml");
        const originalManifest = readFileSync(manifestPath, "utf8");
        if (mode === "transient") {
          rmSync(manifestPath);
        } else {
          writeFileSync(
            manifestPath,
            originalManifest.replace(/project_id\s*=\s*"[^"]+"/, 'project_id = "ac_proj_tampered_unregistered"'),
            "utf8",
          );
        }

        const fakeBin = join(root, "fake-bin");
        mkdirSync(fakeBin, { recursive: true });
        writeFileSync(join(fakeBin, "zenity"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

        const promptedTexts: string[] = [];
        const watchCap = makeCaptureIo({
          isInteractiveTty: true,
          dialogEnvironment: { platform: "linux", display: ":0", waylandDisplay: undefined, path: fakeBin },
          dialogRunner: (_binary, args) => {
            const idx = args.indexOf("--text");
            promptedTexts.push(args[idx + 1] ?? "");
            return { status: 0 };
          },
          watchPollLimit: 6,
          watchSleep: () => {},
        });
        assert.equal(
          runCli(["approvals", "watch", "--all", "--dialog", "--max-per-poll", "1", "--home", acHome], watchCap.io),
          0,
        );

        // Healthy project MUST be reached and approved without starvation even at maxPerPoll=1.
        assert.equal(
          promptedTexts.filter((t) => t.startsWith(`Project: ${healthySlug} (`)).length,
          1,
          `healthy project ${healthySlug} must not be starved in mode=${mode}`,
        );
        const err = watchCap.stderr();
        if (mode === "mismatch") {
          // Tampered unregistered project_id is classified as permanent mismatch (logged once, never retried).
          assert.equal((err.match(/will not re-prompt this session/g) ?? []).length, 1);
          assert.equal((err.match(/will retry in/g) ?? []).length, 0);
        } else {
          // Transient failure backs off exponentially (poll 1 -> +2 -> poll 3 -> +4 -> poll 7; 2 logs in 6 polls).
          const retries = err.match(/will retry in \d+ polls/g) ?? [];
          assert.equal(retries.length, 2, `expected exponential backoff (2 retries in 6 polls), got: ${err}`);
          assert.match(err, /will retry in 2 polls/);
          assert.match(err, /will retry in 4 polls/);
        }
      } finally {
        rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
      }
    };

    runStarvationCase("transient");
    runStarvationCase("mismatch");
  });
});
