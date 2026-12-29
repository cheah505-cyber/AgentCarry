import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { core, runCli } from "../dist/index.js";
import { runBackupCliAsync } from "../dist/cli/index.js";
import type { CliIo } from "../dist/cli/shared.js";
import { renderLocalUiHtml } from "../dist/ui/html.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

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
  writeFileSync(join(root, "app.ts"), "export const ok = true;\n", "utf8");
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

describe("ADOPTION-RISK-P1-P3 Slices A & B: doctor rule-source inventory/conflict checks and stats verification/approval observability", () => {
  it("Slice A: inventories repo/global instruction sources safely, skips symlinks, flags unbridged host files, budget bloat, and cross-source duplicates", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-slice-a-rules-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    const globalCfg = join(tmp, "global-agents.md");
    const outsideRule = join(tmp, "outside-secret.mdc");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });

    try {
      initTempGitRepo(repo);
      core.initProject({ cwd: repo, homeDir: acHome });
      core.exportProjectIndex({ cwd: repo, homeDir: acHome });

      // 3 verbatim substantive lines duplicated between AGENTS.md and a custom Cursor rule
      const sharedLines = [
        "- Always run deterministic unit tests before merging any pull request into main.",
        "- Never store plaintext credentials or private API keys inside repository files.",
        "- Keep database migrations strictly forward-compatible and idempotent across retries.",
      ];
      writeFileSync(
        join(repo, "AGENTS.md"),
        `# Repo Rules\n${sharedLines.join("\n")}\n<!-- agentcarry:bridge:start -->\nRun ac prime --changed.\n<!-- agentcarry:bridge:end -->\n`,
        "utf8",
      );
      writeFileSync(join(repo, "GEMINI.md"), "# Independent Gemini Rules\nFollow local style.\n", "utf8");
      mkdirSync(join(repo, ".github"), { recursive: true });
      writeFileSync(
        join(repo, ".github", "copilot-instructions.md"),
        "# Copilot Rules\nSee AGENTS.md for canonical guidelines.\n",
        "utf8",
      );
      mkdirSync(join(repo, ".cursor", "rules"), { recursive: true });
      writeFileSync(
        join(repo, ".cursor", "rules", "agentcarry.mdc"),
        "---\ndescription: AgentCarry\n---\nRun ac prime --changed.\n",
        "utf8",
      );
      writeFileSync(
        join(repo, ".cursor", "rules", "custom.mdc"),
        `# Custom Cursor Rules\n${sharedLines.join("\n")}\n`,
        "utf8",
      );
      // Out-of-repo symlink inside .cursor/rules MUST be ignored safely.
      writeFileSync(outsideRule, "# Outside file that must never be read\n", "utf8");
      symlinkSync(outsideRule, join(repo, ".cursor", "rules", "escape.mdc"));

      mkdirSync(join(repo, ".claude", "rules"), { recursive: true });
      writeFileSync(join(repo, ".claude", "rules", "style.md"), "# Style\nPrefer strict types.\n", "utf8");

      writeFileSync(globalCfg, "# Global Agent Preferences\nKeep responses concise.\n", "utf8");

      const report = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        globalConfigPaths: [globalCfg, globalCfg], // duplicate path must be deduped
        skipDefaultGlobalConfigs: true,
      });

      assert.equal(report.errorCount, 0);
      // Always-loaded: globalCfg + AGENTS.md + GEMINI.md + .github/copilot-instructions.md = 4
      assert.equal(report.ruleSources.alwaysLoadedCount, 4);
      // Scoped: agentcarry.mdc + custom.mdc + .claude/rules/style.md = 3 (escape.mdc symlink excluded)
      assert.equal(report.ruleSources.scopedCount, 3);
      assert.equal(
        report.ruleSources.sources.some((s) => s.relativePath.includes("escape.mdc")),
        false,
      );

      // GEMINI.md lacks bridge pointer -> DOC-02 warn; copilot-instructions.md references AGENTS.md -> no warn
      assert.equal(
        report.findings.some((f) => f.ruleId === "DOC-02" && f.severity === "warn" && f.title.includes("GEMINI.md")),
        true,
      );
      assert.equal(
        report.findings.some((f) => f.ruleId === "DOC-02" && f.title.includes("copilot-instructions.md")),
        false,
      );
      // 3 verbatim duplicated lines across AGENTS.md and custom.mdc -> low-noise DOC-02 info
      assert.equal(
        report.findings.some((f) => f.ruleId === "DOC-02" && f.severity === "info" && f.title.includes("Duplicate rule lines")),
        true,
      );

      // CLI text output includes Rule Sources summary line
      const io = makeMemoryIo();
      const rc = runCli(
        ["doctor", "--cwd", repo, "--home", acHome, "--global-config", globalCfg, "--skip-global-configs"],
        io.io,
      );
      assert.equal(rc, 0);
      assert.match(io.out(), /Rule Sources: 4 always-loaded \(~\d+ est\. tok\), 3 scoped \(~\d+ est\. tok\)/);

      // Multi-host coexistence where each individual host session stays <= 4000 tokens
      // MUST NOT trigger a false DOC-02 budget warning even when summed across hosts > 4000 tokens.
      const mediumBlock = Array.from(
        { length: 185 },
        (_, i) => `Rule ${i}: enforce deterministic check ${i} across modules.`,
      ).join("\n");
      writeFileSync(join(repo, "AGENTS.md"), `# Repo Rules\n${mediumBlock}\n`, "utf8");
      writeFileSync(join(repo, "GEMINI.md"), `# Gemini\nSee AGENTS.md.\n${mediumBlock}\n`, "utf8");
      core.exportProjectIndex({ cwd: repo, homeDir: acHome });
      const multiHostReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.ok(multiHostReport.ruleSources.alwaysLoadedTokens > 4000);
      assert.equal(
        multiHostReport.findings.some(
          (f) => f.ruleId === "DOC-02" && f.severity === "warn" && f.title.includes("exceed 4000 tokens"),
        ),
        false,
        "mutually exclusive hosts under 4000 tokens each must not warn",
      );
      const strictIo = makeMemoryIo();
      const strictRc = runCli(
        ["doctor", "--cwd", repo, "--home", acHome, "--skip-global-configs", "--strict"],
        strictIo.io,
      );
      assert.equal(strictRc, 0, strictIo.out());

      // Single-host context > 4000 tokens (e.g. global + AGENTS.md or CLAUDE.md @AGENTS.md import) MUST warn.
      writeFileSync(globalCfg, `# Global\n${mediumBlock}\n`, "utf8");
      const bloatReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        globalConfigPaths: [globalCfg],
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(
        bloatReport.findings.some(
          (f) =>
            f.ruleId === "DOC-02" &&
            f.severity === "warn" &&
            f.title.includes("Always-loaded instruction sources for codex/agents exceed 4000 tokens"),
        ),
        true,
      );

      // Single-file > 4000 tokens also warns for its host context.
      const hugeBlock = Array.from(
        { length: 420 },
        (_, i) => `Gemini rule ${i}: enforce deterministic check ${i} across modules.`,
      ).join("\n");
      writeFileSync(join(repo, "GEMINI.md"), `# Gemini\nSee AGENTS.md.\n${hugeBlock}\n`, "utf8");
      const singleFileBloat = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(
        singleFileBloat.findings.some(
          (f) =>
            f.ruleId === "DOC-02" &&
            f.severity === "warn" &&
            f.title.includes("Always-loaded instruction sources for gemini-cli exceed 4000 tokens"),
        ),
        true,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("Slice A security & robustness: linear bridge stripping (anti-ReDoS), bounded dir/byte budget, Bidi/C1 sanitization, parent-dir regular-file check, and default L0 parent symlink rejection", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-slice-a-sec-"));
    const acHome = join(tmp, "ac-home");
    const fakeUserHome = join(tmp, "fake-home");
    const repo = join(fakeUserHome, "repo");
    const outsideDir = join(tmp, "outside");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    try {
      initTempGitRepo(repo);
      core.initProject({ cwd: repo, homeDir: acHome });
      core.exportProjectIndex({ cwd: repo, homeDir: acHome });

      // 1. Parent directory containing a DIRECTORY named AGENTS.md or symlinked CLAUDE.md must NOT trigger upward-bleed warn.
      mkdirSync(join(fakeUserHome, "AGENTS.md"), { recursive: true });
      writeFileSync(join(outsideDir, "CLAUDE.md"), "# Outside\n", "utf8");
      symlinkSync(join(outsideDir, "CLAUDE.md"), join(fakeUserHome, "CLAUDE.md"));
      const parentCheckReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(
        parentCheckReport.findings.some((f) => f.ruleId === "DOC-02" && f.title.includes("Parent directory")),
        false,
      );

      // Even if a regular ~/AGENTS.md exists in user home, skipDefaultGlobalConfigs suppresses home-dir bleed.
      rmSync(join(fakeUserHome, "AGENTS.md"), { recursive: true, force: true });
      writeFileSync(join(fakeUserHome, "AGENTS.md"), "# Personal Home Instructions\n", "utf8");
      const homeSkippedReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(
        homeSkippedReport.findings.some((f) => f.ruleId === "DOC-02" && f.title.includes("Parent directory")),
        false,
      );

      // 2. Default L0 global config behind symlinked host dir (~/.claude -> outsideDir) must be rejected.
      symlinkSync(outsideDir, join(fakeUserHome, ".claude"));
      const symlinkHomeReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
      });
      assert.equal(
        symlinkHomeReport.ruleSources.sources.some((s) => s.scope === "global" && s.host === "claude-code"),
        false,
      );

      // 3. Bidi/RLO filename in .cursor/rules must be excluded, and CLI text output must sanitize control chars.
      mkdirSync(join(repo, ".cursor", "rules"), { recursive: true });
      const sharedDup = [
        "- Always run deterministic unit tests before merging any pull request into main.",
        "- Never store plaintext credentials or private API keys inside repository files.",
        "- Keep database migrations strictly forward-compatible and idempotent across retries.",
      ].join("\n");
      writeFileSync(join(repo, "AGENTS.md"), `# Repo\n${sharedDup}\n`, "utf8");
      writeFileSync(join(repo, ".cursor", "rules", "evil\u202Egnitirw.mdc"), `# Evil\n${sharedDup}\n`, "utf8");
      const bidiReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(
        bidiReport.ruleSources.sources.some((s) => s.relativePath.includes("\u202E")),
        false,
      );
      const bidiIo = makeMemoryIo();
      runCli(["doctor", "--cwd", repo, "--home", acHome, "--skip-global-configs"], bidiIo.io);
      assert.equal(bidiIo.out().includes("\u202E"), false);
      assert.equal(bidiIo.out().includes("\u001b"), false);

      // 4. Anti-ReDoS: 4x ~500 KiB files packed with unclosed bridge:start markers must finish linearly (< 1500ms).
      const unclosedMarker = "<!-- agentcarry:bridge:start -->\n";
      const payload500k = unclosedMarker.repeat(Math.floor((500 * 1024) / unclosedMarker.length));
      for (let i = 0; i < 4; i += 1) {
        writeFileSync(join(repo, ".cursor", "rules", `dos-${i}.mdc`), payload500k, "utf8");
      }
      const t0 = Date.now();
      const dosReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      const elapsedMs = Date.now() - t0;
      assert.ok(elapsedMs < 1500, `Expected linear doctor scan (<1500ms), got ${elapsedMs}ms`);
      assert.equal(dosReport.errorCount, 0);

      // 5. >64 rule files triggers bounded truncation disclosure (info, not error/warn) with deterministic lexicographical order.
      rmSync(join(repo, ".cursor", "rules"), { recursive: true, force: true });
      mkdirSync(join(repo, ".cursor", "rules"), { recursive: true });
      for (let i = 0; i < 70; i += 1) {
        writeFileSync(join(repo, ".cursor", "rules", `r-${String(i).padStart(3, "0")}.mdc`), `# R${i}\n`, "utf8");
      }
      const truncReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(truncReport.ruleSources.truncated, true);
      assert.equal(truncReport.ruleSources.scopedCount, 64);
      assert.equal(
        truncReport.ruleSources.sources.some((s) => s.relativePath === ".cursor/rules/r-000.mdc"),
        true,
      );
      assert.equal(
        truncReport.ruleSources.sources.some((s) => s.relativePath === ".cursor/rules/r-069.mdc"),
        false,
      );
      assert.equal(
        truncReport.findings.some((f) => f.ruleId === "DOC-02" && f.severity === "info" && f.title.includes("truncated")),
        true,
      );

      // 6. Single rule file exceeding 512 KiB also discloses truncation explicitly.
      rmSync(join(repo, ".cursor", "rules"), { recursive: true, force: true });
      mkdirSync(join(repo, ".cursor", "rules"), { recursive: true });
      writeFileSync(join(repo, ".cursor", "rules", "oversize.mdc"), "a".repeat(600 * 1024), "utf8");
      const oversizeReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(oversizeReport.ruleSources.truncated, true);
      assert.equal(
        oversizeReport.ruleSources.sources.some((s) => s.relativePath.includes("oversize.mdc")),
        false,
      );
      assert.equal(
        oversizeReport.findings.some((f) => f.ruleId === "DOC-02" && f.severity === "info" && f.title.includes("truncated")),
        true,
      );

      // 7. Global L0 config exceeding 512 KiB also discloses truncation explicitly (both explicit and default global paths).
      rmSync(join(repo, ".cursor", "rules"), { recursive: true, force: true });
      const oversizeGlobal = join(tmp, "oversize-CLAUDE.md");
      writeFileSync(oversizeGlobal, "g".repeat(600 * 1024), "utf8");
      const oversizeGlobalReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
        globalConfigPaths: [oversizeGlobal],
      });
      assert.equal(oversizeGlobalReport.ruleSources.truncated, true);
      assert.equal(
        oversizeGlobalReport.ruleSources.sources.some((s) => s.path === oversizeGlobal),
        false,
      );
      assert.equal(
        oversizeGlobalReport.findings.some((f) => f.ruleId === "DOC-02" && f.severity === "info" && f.title.includes("truncated")),
        true,
      );

      // 8. Directory exceeding 512-entry hard cap yields identical, order-independent output (no nondeterministic partial sample).
      const fwdRepo = join(tmp, "cap-fwd");
      const revRepo = join(tmp, "cap-rev");
      mkdirSync(join(fwdRepo, ".cursor", "rules"), { recursive: true });
      mkdirSync(join(revRepo, ".cursor", "rules"), { recursive: true });
      initTempGitRepo(fwdRepo);
      initTempGitRepo(revRepo);
      core.initProject({ cwd: fwdRepo, homeDir: acHome });
      core.initProject({ cwd: revRepo, homeDir: acHome });
      for (let i = 0; i < 600; i += 1) {
        writeFileSync(join(fwdRepo, ".cursor", "rules", `r-${String(i).padStart(3, "0")}.mdc`), `# R${i}\n`, "utf8");
      }
      for (let i = 599; i >= 0; i -= 1) {
        writeFileSync(join(revRepo, ".cursor", "rules", `r-${String(i).padStart(3, "0")}.mdc`), `# R${i}\n`, "utf8");
      }
      const fwdCapReport = core.runDoctor({
        cwd: fwdRepo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      const revCapReport = core.runDoctor({
        cwd: revRepo,
        homeDir: acHome,
        memoryHostHome: fakeUserHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(fwdCapReport.ruleSources.truncated, true);
      assert.equal(revCapReport.ruleSources.truncated, true);
      assert.equal(fwdCapReport.ruleSources.scopedCount, 0);
      assert.equal(revCapReport.ruleSources.scopedCount, 0);
      assert.deepEqual(
        fwdCapReport.ruleSources.sources.map((s) => s.relativePath),
        revCapReport.ruleSources.sources.map((s) => s.relativePath),
      );
      assert.equal(
        fwdCapReport.findings.some(
          (f) => f.ruleId === "DOC-02" && f.severity === "info" && f.detail.includes(".cursor/rules"),
        ),
        true,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("Slice B: aggregates read-only verification durationStats and approval intervention counts (incl. pre-v9 compatibility and read-only DB)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-slice-b-stats-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });

    try {
      initTempGitRepo(repo);
      core.initProject({ cwd: repo, homeDir: acHome });
      runGit(repo, ["add", ".agentcarry/project.toml"]);
      runGit(repo, ["commit", "-m", "commit manifest"]);
      const bound = core.resolveBoundScope({ cwd: repo, homeDir: acHome });

      const humanActor: core.ActorContext = {
        actorId: "human:tester",
        actorType: "human",
        sourceOrigin: "test",
      };
      const cliActor: core.ActorContext = {
        actorId: "cli:local",
        actorType: "cli_unverified",
        sourceOrigin: "cli:test",
      };

      // Create 3 tasks:
      // - T-DUR-1: first-pass pass (then edited post-verify to trigger 1 STALE completion rejection)
      // - T-DUR-2: fail then update policy & pass on retry (retryPassTasks = 1)
      // - T-DUR-3: fail only (neverPassedTasks = 1)
      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-DUR-1",
        title: "Pass verification task",
        acceptanceCommand: "node -e \"setTimeout(()=>{}, 15)\"",
        actor: humanActor,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-1", actor: humanActor });
      core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-1", actor: humanActor });
      writeFileSync(join(repo, "app.ts"), "export const ok = false;\n", "utf8");
      assert.throws(() =>
        core.completeScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-1", actor: humanActor }),
      );
      writeFileSync(join(repo, "app.ts"), "export const ok = true;\n", "utf8");

      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-DUR-2",
        title: "Fail then pass verification task",
        acceptanceCommand:
          "node -e \"const fs = require('node:fs'); if (!fs.readFileSync('app.ts', 'utf8').includes('retryOk')) process.exit(1)\"",
        actor: humanActor,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-2", actor: humanActor });
      core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-2", actor: humanActor });
      writeFileSync(join(repo, "app.ts"), "export const ok = true;\n// retryOk\n", "utf8");
      core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-2", actor: humanActor });

      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-DUR-3",
        title: "Failing-only verification task",
        acceptanceCommand: "node -e \"process.exit(1)\"",
        actor: humanActor,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-3", actor: humanActor });
      core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-3", actor: humanActor });

      // Seed 4 approval tickets covering all 4 states: approved(consumed), rejected, expired(pending past TTL), pending(active)
      const closureDigest = core.computeManifestClosurePolicyDigest({
        verifyInputPaths: [],
        verifyRuntimeProbes: [],
      });
      const db = core.openNodeSqliteAdapter(bound.dbPath);
      try {
        const store = new core.AgentCarryStore(db);
        const a1 = store.createApprovalRequest({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          action: "task.add.acceptance_command",
          summary: "Approve task A1",
          details: [],
          payload: {
            taskId: "T-APR-1",
            title: "Approved task",
            priority: "P2",
            acceptanceCommand: "node --version",
            policyManifestClosureDigest: closureDigest,
          },
          actor: cliActor,
        });
        store.resolveApprovalRequest({
          projectId: bound.projectId,
          idOrShortCode: a1.record.requestId,
          decision: "approve",
          expectedRevision: a1.record.revision,
          actionHash: a1.record.actionHash,
          resolvedVia: "cli_tty",
          actor: humanActor,
        });

        const a2 = store.createApprovalRequest({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          action: "task.add.acceptance_command",
          summary: "Reject task A2",
          details: [],
          payload: {
            taskId: "T-APR-2",
            title: "Rejected task",
            priority: "P2",
            acceptanceCommand: "node --version",
          },
          actor: cliActor,
        });
        store.resolveApprovalRequest({
          projectId: bound.projectId,
          idOrShortCode: a2.record.requestId,
          decision: "reject",
          expectedRevision: a2.record.revision,
          actionHash: a2.record.actionHash,
          resolvedVia: "cli_tty",
          actor: humanActor,
        });

        // Expired pending ticket (created in the past with expired TTL)
        const pastCreated = new Date(Date.now() - 600_000);
        store.createApprovalRequest({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          action: "task.add.acceptance_command",
          summary: "Expired task A3",
          details: [],
          payload: {
            taskId: "T-APR-3",
            title: "Expired task",
            priority: "P2",
            acceptanceCommand: "node --version",
          },
          ttlMs: 60_000,
          now: pastCreated,
          actor: cliActor,
        });

        // Active pending ticket
        store.createApprovalRequest({
          projectId: bound.projectId,
          scopeId: bound.scopeId,
          action: "task.add.acceptance_command",
          summary: "Pending task A4",
          details: [],
          payload: {
            taskId: "T-APR-4",
            title: "Pending task",
            priority: "P2",
            acceptanceCommand: "node --version",
          },
          actor: cliActor,
        });
      } finally {
        db.close();
      }

      // Run strictly read-only stats on chmod 0444 DB (POSIX)
      if (process.platform !== "win32") {
        chmodSync(bound.dbPath, 0o444);
      }
      try {
        const stats = core.getScopedStats({ cwd: repo, homeDir: acHome });
        assert.equal(stats.verification.passed, 2);
        assert.equal(stats.verification.failed, 2);
        assert.equal(stats.verification.durationStats.sampleCount, 4);
        assert.ok((stats.verification.durationStats.avgMs ?? -1) >= 0);
        assert.ok((stats.verification.durationStats.p50Ms ?? -1) >= 0);
        assert.ok((stats.verification.durationStats.p95Ms ?? -1) >= (stats.verification.durationStats.p50Ms ?? 0));
        assert.ok((stats.verification.durationStats.maxMs ?? -1) >= (stats.verification.durationStats.p95Ms ?? 0));
        assert.deepEqual(stats.verification.quality, {
          tasksVerified: 3,
          firstPassTasks: 1,
          retryPassTasks: 1,
          neverPassedTasks: 1,
          firstPassRatePct: 33.3,
          slowVerifyThresholdMs: 10_000,
          slowVerifyCount: 0,
          rejectionCategories: {
            failedVerification: 0,
            staleAfterEdit: 1,
            protectedPathBlocked: 0,
            unverifiedCompletion: 0,
            snapshotOrPolicyOther: 0,
          },
        });
        const rcSum = Object.values(stats.verification.quality.rejectionCategories).reduce((a, b) => a + b, 0);
        assert.equal(rcSum, stats.verification.completeRejected);

        assert.deepEqual(stats.approvals, {
          available: true,
          total: 4,
          approved: 1,
          rejected: 1,
          expired: 1,
          pending: 1,
        });

        const io = makeMemoryIo();
        const rc = runCli(["stats", "--cwd", repo, "--home", acHome], io.io);
        assert.equal(rc, 0, io.err());
        assert.match(io.out(), /Verify Time:\s+samples=4, avg=\d+ms, p50=\d+ms, p95=\d+ms, max=\d+ms/);
        assert.match(
          io.out(),
          /Verify Qual:\s+first_pass=33\.3% \(1\/3 tasks, retry_pass=1, never_passed=1\), slow\(>10s\)=0, rej_buckets\(failed_verify=0, stale=1, protected=0, unverified=0, other=0\)/,
        );
        assert.match(io.out(), /Approvals:\s+total=4 \(approved=1, rejected=1, expired=1, pending=1\)/);
      } finally {
        if (process.platform !== "win32") {
          chmodSync(bound.dbPath, 0o600);
        }
      }

      // Malformed/extreme audit_events payloads must degrade safely without overflow
      const edgeRepo = join(tmp, "edge-repo");
      const edgeHome = join(tmp, "edge-home");
      mkdirSync(edgeRepo, { recursive: true });
      mkdirSync(edgeHome, { recursive: true });
      initTempGitRepo(edgeRepo);
      core.initProject({ cwd: edgeRepo, homeDir: edgeHome });
      const edgeBound = core.resolveBoundScope({ cwd: edgeRepo, homeDir: edgeHome });
      const edgeDb = core.openNodeSqliteAdapter(edgeBound.dbPath);
      try {
        const nowIso = new Date().toISOString();
        const insertEvent = `INSERT INTO audit_events (
          event_id, workspace_id, project_id, scope_id, entity_type, entity_id, entity_revision,
          event_type, actor_type, actor_id, source_origin, payload_json, after_json, content_hash, created_at
        ) VALUES (?, ?, ?, ?, 'task', 'T-EDGE', 1, 'task.verified_passed', 'human', 'human:tester', 'test', ?, ?, ?, ?)`;
        // 1) Extreme out-of-range durationMs (1e308) must be rejected so avgMs never overflows to Infinity
        edgeDb.run(insertEvent, [
          "evt_edge_overflow",
          "local-default",
          edgeBound.projectId,
          edgeBound.scopeId,
          JSON.stringify({ durationMs: 1e308 }),
          null,
          "hash_edge_overflow",
          nowIso,
        ]);
        // 2) Negative direct verificationEvidence.durationMs must fall through to valid verificationEvidenceJson.durationMs
        edgeDb.run(insertEvent, [
          "evt_edge_fallback",
          "local-default",
          edgeBound.projectId,
          edgeBound.scopeId,
          "{invalid-json",
          JSON.stringify({
            verificationEvidence: { durationMs: -5 },
            verificationEvidenceJson: JSON.stringify({ durationMs: 250 }),
          }),
          "hash_edge_fallback",
          nowIso,
        ]);
      } finally {
        edgeDb.close();
      }
      const edgeStats = core.getScopedStats({ cwd: edgeRepo, homeDir: edgeHome });
      assert.equal(edgeStats.verification.durationStats.sampleCount, 1);
      assert.equal(edgeStats.verification.durationStats.avgMs, 250);
      assert.equal(edgeStats.verification.durationStats.maxMs, 250);

      // Exhaustive rejectionCategories classification & strict conservation (`sum === completeRejected`)
      const rejRepo = join(tmp, "rej-buckets-repo");
      const rejHome = join(tmp, "rej-buckets-home");
      mkdirSync(rejRepo, { recursive: true });
      mkdirSync(rejHome, { recursive: true });
      initTempGitRepo(rejRepo);
      core.initProject({ cwd: rejRepo, homeDir: rejHome });
      mkdirSync(join(rejRepo, "test"), { recursive: true });
      writeFileSync(join(rejRepo, "test", "guard.test.ts"), "export const v = 1;\n", "utf8");
      runGit(rejRepo, ["add", ".agentcarry/project.toml", "test/guard.test.ts"]);
      runGit(rejRepo, ["commit", "-m", "commit manifest and protected test"]);
      const rejBound = core.resolveBoundScope({ cwd: rejRepo, homeDir: rejHome });

      // Real workflow rejections:
      // 1) MISSING_ACCEPTANCE_COMMAND -> unverifiedCompletion
      core.addScopedTask({
        cwd: rejRepo,
        homeDir: rejHome,
        taskId: "T-REJ-NOCMD",
        title: "No acceptance command",
        actor: humanActor,
      });
      core.claimScopedTask({ cwd: rejRepo, homeDir: rejHome, taskId: "T-REJ-NOCMD", actor: humanActor });
      assert.throws(
        () => core.completeScopedTask({ cwd: rejRepo, homeDir: rejHome, taskId: "T-REJ-NOCMD", actor: humanActor }),
        /MISSING_ACCEPTANCE_COMMAND|acceptanceCommand/,
      );

      // 2) VERIFICATION_FAILED -> failedVerification (separate from verification.failed!)
      core.addScopedTask({
        cwd: rejRepo,
        homeDir: rejHome,
        taskId: "T-REJ-FAIL",
        title: "Failed verify task",
        acceptanceCommand: "node -e \"process.exit(1)\"",
        actor: humanActor,
      });
      core.claimScopedTask({ cwd: rejRepo, homeDir: rejHome, taskId: "T-REJ-FAIL", actor: humanActor });
      core.verifyScopedTask({ cwd: rejRepo, homeDir: rejHome, taskId: "T-REJ-FAIL", actor: humanActor });
      assert.throws(
        () => core.completeScopedTask({ cwd: rejRepo, homeDir: rejHome, taskId: "T-REJ-FAIL", actor: humanActor }),
        /verification failed/,
      );

      // 3) PROTECTED_PATH_DIRTY -> protectedPathBlocked
      core.addScopedTask({
        cwd: rejRepo,
        homeDir: rejHome,
        taskId: "T-REJ-PROT",
        title: "Protected dirty task",
        acceptanceCommand: "node -e \"require('node:fs').statSync('test/guard.test.ts')\"",
        actor: humanActor,
      });
      core.claimScopedTask({ cwd: rejRepo, homeDir: rejHome, taskId: "T-REJ-PROT", actor: humanActor });
      core.verifyScopedTask({ cwd: rejRepo, homeDir: rejHome, taskId: "T-REJ-PROT", actor: humanActor });
      writeFileSync(join(rejRepo, "test", "guard.test.ts"), "export const v = 2;\n", "utf8");
      assert.throws(
        () => core.completeScopedTask({ cwd: rejRepo, homeDir: rejHome, taskId: "T-REJ-PROT", actor: humanActor }),
        /unexpected dirty test\/config path/,
      );

      // 4) Seed VERIFICATION_ATTEMPTS_EXCEEDED + VERIFICATION_EVIDENCE_STALE + CORRUPT_PAYLOAD events directly
      const rejDb = core.openNodeSqliteAdapter(rejBound.dbPath);
      try {
        const nowIso = new Date().toISOString();
        const insertRej = `INSERT INTO audit_events (
          event_id, workspace_id, project_id, scope_id, entity_type, entity_id, entity_revision,
          event_type, actor_type, actor_id, source_origin, payload_json, after_json, content_hash, created_at
        ) VALUES (?, ?, ?, ?, 'task', 'T-REJ-SEED', 1, 'task.complete_rejected', 'human', 'human:tester', 'test', ?, NULL, ?, ?)`;
        rejDb.run(insertRej, [
          "evt_rej_attempts",
          "local-default",
          rejBound.projectId,
          rejBound.scopeId,
          JSON.stringify({ reasonCode: "VERIFICATION_ATTEMPTS_EXCEEDED" }),
          "hash_rej_attempts",
          nowIso,
        ]);
        rejDb.run(insertRej, [
          "evt_rej_stale",
          "local-default",
          rejBound.projectId,
          rejBound.scopeId,
          JSON.stringify({ reasonCode: "VERIFICATION_EVIDENCE_STALE" }),
          "hash_rej_stale",
          nowIso,
        ]);
        rejDb.run(insertRej, [
          "evt_rej_corrupt",
          "local-default",
          rejBound.projectId,
          rejBound.scopeId,
          "{not-json",
          "hash_rej_corrupt",
          nowIso,
        ]);
      } finally {
        rejDb.close();
      }

      const rejStats = core.getScopedStats({ cwd: rejRepo, homeDir: rejHome });
      assert.equal(rejStats.verification.failed, 1);
      assert.equal(rejStats.verification.completeRejected, 6);
      assert.deepEqual(rejStats.verification.quality.rejectionCategories, {
        failedVerification: 1,
        staleAfterEdit: 1,
        protectedPathBlocked: 1,
        unverifiedCompletion: 2,
        snapshotOrPolicyOther: 1,
      });
      const rejBucketSum = Object.values(rejStats.verification.quality.rejectionCategories).reduce(
        (a, b) => a + b,
        0,
      );
      assert.equal(rejBucketSum, rejStats.verification.completeRejected);

      // Pre-v9 legacy DB without approval_requests table (and legacy missing-column table) must stay read-only and degrade gracefully
      const legacyRepo = join(tmp, "legacy-repo");
      const legacyHome = join(tmp, "legacy-home");
      mkdirSync(legacyRepo, { recursive: true });
      mkdirSync(legacyHome, { recursive: true });
      initTempGitRepo(legacyRepo);
      core.initProject({ cwd: legacyRepo, homeDir: legacyHome });
      const legacyBound = core.resolveBoundScope({ cwd: legacyRepo, homeDir: legacyHome });
      const legacyDb = core.openNodeSqliteAdapter(legacyBound.dbPath);
      try {
        legacyDb.exec("DROP TABLE approval_requests");
      } finally {
        legacyDb.close();
      }
      const legacyStats = core.getScopedStats({ cwd: legacyRepo, homeDir: legacyHome });
      assert.deepEqual(legacyStats.approvals, {
        available: false,
        total: 0,
        pending: 0,
        approved: 0,
        rejected: 0,
        expired: 0,
      });

      const partialColsDb = core.openNodeSqliteAdapter(legacyBound.dbPath);
      try {
        partialColsDb.exec("CREATE TABLE approval_requests (project_id TEXT, scope_id TEXT, state TEXT)");
      } finally {
        partialColsDb.close();
      }
      const partialColsStats = core.getScopedStats({ cwd: legacyRepo, homeDir: legacyHome });
      assert.equal(partialColsStats.approvals.available, false);

      // Public CAPABILITIES docs must not carry stale v1.5.0 heading/table-header drift
      for (const rel of ["docs/CAPABILITIES.md", "docs/CAPABILITIES.zh-CN.md"]) {
        const text = readFileSync(join(REPO_ROOT, rel), "utf8");
        assert.equal(text.includes("(Implemented in `v1.5.0`)"), false, `${rel} stale English heading`);
        assert.equal(text.includes("（`v1.5.0` 已实现）"), false, `${rel} stale Chinese heading`);
        assert.equal(text.includes("Current Guarantee (`v1.5.0`)"), false, `${rel} stale English table header`);
        assert.equal(text.includes("`v1.5.0` 真实机制"), false, `${rel} stale Chinese table header`);
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("exposes doctor runtime/verbose rule inventory diagnostics and actionable setup plan summaries", async () => {
    // 1. Git version parser & >=2.31 support boundaries (including ANSI/Bidi-polluted stdout)
    assert.equal(core.parseGitVersionString("git version 2.47.1.windows.1"), "2.47.1");
    assert.equal(core.parseGitVersionString("git version 2.31.0"), "2.31.0");
    assert.equal(core.parseGitVersionString("git version 2.30.9"), "2.30.9");
    assert.equal(core.parseGitVersionString("git version \u001b[31m2.30.9\u202e"), "2.30.9");
    assert.equal(core.parseGitVersionString("no version here"), null);
    assert.equal(core.isGitVersionSupported("2.30.9"), false);
    assert.equal(core.isGitVersionSupported(core.parseGitVersionString("git version \u001b[31m2.30.9\u202e")), false);
    assert.equal(core.isGitVersionSupported("2.31.0"), true);
    assert.equal(core.isGitVersionSupported("2.47.1"), true);
    assert.equal(core.isGitVersionSupported("3.0.0"), true);
    assert.equal(core.isGitVersionSupported(null), false);

    const tmp = mkdtempSync(join(tmpdir(), "ac-ux-diag-"));
    try {
      const repoDir = join(tmp, "repo");
      const homeDir = join(tmp, "ac-home");
      mkdirSync(repoDir, { recursive: true });
      mkdirSync(homeDir, { recursive: true });
      initTempGitRepo(repoDir);
      core.initProject({ cwd: repoDir, homeDir });
      writeFileSync(join(repoDir, "AGENTS.md"), "# Standing Rules\nRun `ac prime --changed`.\n", "utf8");
      // No trailing newline -> manual_merge_required on setup; unbridged on doctor
      writeFileSync(join(repoDir, "CLAUDE.md"), "# Local Claude notes without newline", "utf8");
      // Oversize (>128 KiB) -> blocked on setup
      writeFileSync(join(repoDir, "GEMINI.md"), `${"g".repeat(128 * 1024 + 32)}\n`, "utf8");

      const runCapture = (argv: readonly string[]): { code: number; stdout: string; stderr: string } => {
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
        };
        const code = runCli(argv, io);
        return { code, stdout, stderr };
      };

      // 2. Default doctor stays compact; --verbose surfaces Runtime & Rule Source Inventory
      const compactDoc = runCapture(["doctor", "--cwd", repoDir, "--home", homeDir, "--skip-global-configs"]);
      assert.equal(compactDoc.code, 0);
      assert.equal(compactDoc.stdout.includes("Rule Source Inventory:"), false);
      assert.equal(compactDoc.stdout.includes("Runtime: Node "), false);
      assert.equal(compactDoc.stdout.includes("State DB:"), false);
      assert.equal(compactDoc.stdout.includes("Backups:"), false);

      const verboseDoc = runCapture([
        "doctor",
        "--verbose",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--skip-global-configs",
      ]);
      assert.equal(verboseDoc.code, 0);
      assert.match(verboseDoc.stdout, /Runtime: Node v\d+.*\(OK\), Git \d+\.\d+.*\(OK\), Platform /);
      assert.match(verboseDoc.stdout, /State DB: .*state\.db \(\d+ B\)/);
      assert.equal(
        verboseDoc.stdout.includes('Backups: 0 in '),
        true,
        verboseDoc.stdout,
      );
      assert.equal(verboseDoc.stdout.includes("Rule Source Inventory:"), true);
      assert.equal(verboseDoc.stdout.includes("[repo:shared] AGENTS.md"), true);
      assert.equal(verboseDoc.stdout.includes("[repo:claude-code] CLAUDE.md"), true);
      assert.equal(verboseDoc.stdout.includes("bridged=no"), true);

      // After creating a real verified backup, doctor --verbose & --json report paired backup count (ignoring unpaired/symlinked .db)
      const bk = await core.createProjectBackup({ cwd: repoDir, homeDir });
      const backupDir = dirname(bk.backupPath);
      writeFileSync(join(backupDir, "unpaired-orphan.db"), "orphan", "utf8");
      const outsideDb = join(tmp, "outside.db");
      writeFileSync(outsideDb, "outside", "utf8");
      writeFileSync(`${outsideDb}.manifest.json`, "{}", "utf8");
      symlinkSync(outsideDb, join(backupDir, "symlinked-backup.db"));
      writeFileSync(join(backupDir, "symlinked-backup.db.manifest.json"), "{}", "utf8");

      const jsonDoc = runCapture([
        "doctor",
        "--json",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--skip-global-configs",
      ]);
      assert.equal(jsonDoc.code, 0);
      const parsedDoc = JSON.parse(jsonDoc.stdout) as {
        runtime: { nodeSupported: boolean; gitSupported: boolean; gitVersion: string | null };
        stateHealth: {
          stateDbPath: string | null;
          stateDbBytes: number | null;
          backupDir: string | null;
          backupCount: number;
          latestBackupAt: string | null;
        };
      };
      assert.equal(parsedDoc.runtime.nodeSupported, true);
      assert.equal(parsedDoc.runtime.gitSupported, true);
      assert.ok(parsedDoc.runtime.gitVersion);
      assert.ok(parsedDoc.stateHealth.stateDbPath?.endsWith("state.db"));
      assert.ok((parsedDoc.stateHealth.stateDbBytes ?? 0) > 0);
      assert.equal(parsedDoc.stateHealth.backupCount, 1);
      assert.ok(parsedDoc.stateHealth.latestBackupAt);

      const verboseAfterBackup = runCapture([
        "doctor",
        "--verbose",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--skip-global-configs",
      ]);
      assert.equal(verboseAfterBackup.code, 0);
      assert.match(verboseAfterBackup.stdout, /Backups: 1 in .* \(latest=/);

      // 3. ac setup preview prints status counts and Attention/resolve hint when manual_merge_required/blocked exist
      const setupPreview = runCapture([
        "setup",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--host",
        "claude-code",
        "--host",
        "gemini-cli",
        "--no-skill",
      ]);
      assert.equal(setupPreview.code, 0);
      assert.match(setupPreview.stdout, /Setup Plan \(ready=2, configured=1, manual=2, blocked=1\):/);
      assert.equal(
        setupPreview.stdout.includes("Attention: 3 action(s) require manual review (blocked=1, manual_merge_required=2)"),
        true,
        setupPreview.stdout,
      );

      // After applying the 2 ready repo configs, preview has ready=0 but still flags blocked/manual_merge_required accurately.
      const applyPartial = runCapture([
        "setup",
        "--apply",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--host",
        "claude-code",
        "--host",
        "gemini-cli",
        "--no-skill",
      ]);
      assert.equal(applyPartial.stdout.includes("Note: 2 action(s) require manual follow-up"), false);
      assert.equal(
        applyPartial.stdout.includes(
          "Next step: resolve 1 failed/blocked action(s) (including 1 blocked pre-check), manual_required=2 shown above before retrying.",
        ),
        true,
        applyPartial.stdout,
      );
      const afterPreview = runCapture([
        "setup",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--host",
        "claude-code",
        "--host",
        "gemini-cli",
        "--no-skill",
      ]);
      assert.equal(afterPreview.code, 0);
      assert.match(afterPreview.stdout, /Setup Plan \(ready=0, configured=3, manual=2, blocked=1\):/);
      assert.equal(
        afterPreview.stdout.includes(
          "Next step: resolve 3 action(s) requiring attention (blocked=1, manual_merge_required=2)",
        ),
        true,
        afterPreview.stdout,
      );

      // 4. Pure manual_only preview (ready=0, blocked=0, manual_merge_required=0, manual_only=1) emits optional note
      const cleanRepoDir = join(tmp, "clean-omp-repo");
      const cleanHomeDir = join(tmp, "clean-omp-home");
      mkdirSync(cleanRepoDir, { recursive: true });
      mkdirSync(cleanHomeDir, { recursive: true });
      initTempGitRepo(cleanRepoDir);
      const ompApply = runCapture([
        "setup",
        "--apply",
        "--cwd",
        cleanRepoDir,
        "--home",
        cleanHomeDir,
        "--host",
        "omp",
        "--no-skill",
      ]);
      assert.equal(ompApply.code, 0);
      const ompPreview = runCapture([
        "setup",
        "--cwd",
        cleanRepoDir,
        "--home",
        cleanHomeDir,
        "--host",
        "omp",
        "--no-skill",
      ]);
      assert.equal(ompPreview.code, 0);
      assert.match(ompPreview.stdout, /Setup Plan \(ready=0, configured=2, manual=1, blocked=0\):/);
      assert.equal(
        ompPreview.stdout.includes("Note: 1 optional host entry/entries are manual-only (see [manual_only] above)."),
        true,
        ompPreview.stdout,
      );
      assert.equal(
        ompPreview.stdout.includes('Next step: run "ac prime --changed" to verify your scoped continuity brief.'),
        true,
        ompPreview.stdout,
      );

      // 5. Read-only `ac backup list` (newest-first, --limit pagination, corrupt manifest handling, symlink dir fail-closed)
      const runBackupCapture = async (
        argv: readonly string[],
      ): Promise<{ code: number; stdout: string; stderr: string }> => {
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
        };
        const code = await runBackupCliAsync(argv, io);
        return { code, stdout, stderr };
      };

      const emptyBackupList = await runBackupCapture(["list", "--cwd", cleanRepoDir, "--home", cleanHomeDir, "--json"]);
      assert.equal(emptyBackupList.code, 0, emptyBackupList.stderr);
      const parsedEmptyList = JSON.parse(emptyBackupList.stdout) as { totalCount: number; entries: unknown[]; backupDir: string };
      assert.equal(parsedEmptyList.totalCount, 0);
      assert.equal(parsedEmptyList.entries.length, 0);

      const badLimit = await runBackupCapture(["list", "--limit", "0", "--cwd", cleanRepoDir, "--home", cleanHomeDir]);
      assert.equal(badLimit.code, 2);

      const b1 = await core.createProjectBackup({ cwd: cleanRepoDir, homeDir: cleanHomeDir });
      const b2 = await core.createProjectBackup({ cwd: cleanRepoDir, homeDir: cleanHomeDir });
      const cleanBackupDir = dirname(b1.backupPath);
      // Corrupt manifest and control-char createdAt (NUL injection) must be surfaced as manifestValid=false without crashing or leaking control chars.
      writeFileSync(join(cleanBackupDir, "corrupt-snap.db"), "not-sqlite", "utf8");
      writeFileSync(join(cleanBackupDir, "corrupt-snap.db.manifest.json"), "{broken json", "utf8");
      const nulManifest = JSON.parse(readFileSync(b1.manifestPath, "utf8")) as Record<string, unknown>;
      nulManifest.dbFileName = "nul-created.db";
      nulManifest.createdAt = "2026-01-01T00:00:00Z\u0000";
      writeFileSync(join(cleanBackupDir, "nul-created.db"), "not-sqlite", "utf8");
      writeFileSync(join(cleanBackupDir, "nul-created.db.manifest.json"), JSON.stringify(nulManifest), "utf8");
      const badScopeIdManifest = JSON.parse(readFileSync(b1.manifestPath, "utf8")) as Record<string, unknown>;
      badScopeIdManifest.dbFileName = "nul-scope-id.db";
      badScopeIdManifest.scopes = [{ scopeId: "scope_\u0000evil", gitRef: "refs/heads/main" }];
      badScopeIdManifest.scopeCount = 1;
      writeFileSync(join(cleanBackupDir, "nul-scope-id.db"), "not-sqlite", "utf8");
      writeFileSync(join(cleanBackupDir, "nul-scope-id.db.manifest.json"), JSON.stringify(badScopeIdManifest), "utf8");
      const bidiGitRefManifest = JSON.parse(readFileSync(b1.manifestPath, "utf8")) as Record<string, unknown>;
      bidiGitRefManifest.dbFileName = "bidi-git-ref.db";
      bidiGitRefManifest.scopes = [{ scopeId: "scope_clean", gitRef: "refs/heads/main\u202e" }];
      bidiGitRefManifest.scopeCount = 1;
      writeFileSync(join(cleanBackupDir, "bidi-git-ref.db"), "not-sqlite", "utf8");
      writeFileSync(join(cleanBackupDir, "bidi-git-ref.db.manifest.json"), JSON.stringify(bidiGitRefManifest), "utf8");
      // Unpaired .db and symlinked .db must be ignored.
      writeFileSync(join(cleanBackupDir, "orphan.db"), "orphan", "utf8");
      symlinkSync(b1.backupPath, join(cleanBackupDir, "sym-snap.db"));
      writeFileSync(join(cleanBackupDir, "sym-snap.db.manifest.json"), "{}", "utf8");

      const fullBackupList = core.listProjectBackups({ cwd: cleanRepoDir, homeDir: cleanHomeDir });
      assert.equal(fullBackupList.totalCount, 6);
      assert.equal(fullBackupList.entries.filter((e) => e.manifestValid).length, 2);
      assert.equal(
        fullBackupList.entries.some((e) => e.fileName === "corrupt-snap.db" && e.manifestValid === false),
        true,
      );
      assert.equal(
        fullBackupList.entries.some((e) => e.fileName === "nul-created.db" && e.manifestValid === false),
        true,
      );
      assert.equal(
        fullBackupList.entries.some((e) => e.fileName === "nul-scope-id.db" && e.manifestValid === false),
        true,
      );
      assert.equal(
        fullBackupList.entries.some((e) => e.fileName === "bidi-git-ref.db" && e.manifestValid === false),
        true,
      );
      assert.equal(
        fullBackupList.entries.some((e) => e.fileName === "orphan.db" || e.fileName === "sym-snap.db"),
        false,
      );

      const pagedList = core.listProjectBackups({ cwd: cleanRepoDir, homeDir: cleanHomeDir, limit: 1 });
      assert.equal(pagedList.totalCount, 6);
      assert.equal(pagedList.entries.length, 1);
      assert.ok(b2.backupPath);

      const listText = await runBackupCapture(["list", "--cwd", cleanRepoDir, "--home", cleanHomeDir]);
      assert.equal(listText.code, 0, listText.stderr);
      assert.equal(listText.stdout.includes("AgentCarry Local Backups (6 total, showing 6):"), true, listText.stdout);
      assert.equal(listText.stdout.includes("INVALID_OR_MISMATCHED_MANIFEST"), true, listText.stdout);
      assert.equal(listText.stdout.includes("\u0000"), false);

      // Strictly read-only invariant: listProjectBackups must NOT open state.db or create WAL/SHM sidecars,
      // and both backup list + doctor must handle a chmod 0555 read-only state directory cleanly.
      const cleanStateDir = join(cleanHomeDir, "projects", b1.manifest.projectId);
      for (const f of readdirSync(cleanStateDir)) {
        if (f.endsWith("-wal") || f.endsWith("-shm")) {
          rmSync(join(cleanStateDir, f), { force: true });
        }
      }
      const stateFilesBefore = readdirSync(cleanStateDir).sort();
      assert.deepEqual(stateFilesBefore, ["state.db"]);
      const roCheckList = core.listProjectBackups({ cwd: cleanRepoDir, homeDir: cleanHomeDir });
      assert.equal(roCheckList.totalCount, 6);
      assert.deepEqual(readdirSync(cleanStateDir).sort(), ["state.db"]);
      if (process.platform !== "win32" && typeof process.getuid === "function" && process.getuid() !== 0) {
        chmodSync(cleanStateDir, 0o555);
        try {
          const roCliList = await runBackupCapture(["list", "--cwd", cleanRepoDir, "--home", cleanHomeDir, "--json"]);
          assert.equal(roCliList.code, 0, roCliList.stderr);
          assert.equal((JSON.parse(roCliList.stdout) as { totalCount: number }).totalCount, 6);
          assert.deepEqual(readdirSync(cleanStateDir).sort(), ["state.db"]);

          const roDoctor = core.runDoctor({
            cwd: cleanRepoDir,
            homeDir: cleanHomeDir,
            skipDefaultGlobalConfigs: true,
          });
          assert.equal(roDoctor.initialized, true);
          assert.equal(roDoctor.projectId, b1.manifest.projectId);
          assert.ok((roDoctor.stateHealth.stateDbBytes ?? 0) > 0);
          assert.equal(roDoctor.stateHealth.backupCount, 6);
          assert.equal(
            roDoctor.findings.some((f) => f.ruleId === "DOC-05" && f.severity === "warn"),
            true,
          );
        } finally {
          chmodSync(cleanStateDir, 0o700);
        }
      }

      // Symlinked project backup directory must fail closed.
      const symHome = join(tmp, "sym-backup-home");
      const outsideBackups = join(tmp, "outside-backups");
      mkdirSync(outsideBackups, { recursive: true });
      const symRepo = join(tmp, "sym-backup-repo");
      mkdirSync(symRepo, { recursive: true });
      initTempGitRepo(symRepo);
      const symInit = core.initProject({ cwd: symRepo, homeDir: symHome });
      mkdirSync(join(symHome, "backups"), { recursive: true });
      symlinkSync(outsideBackups, join(symHome, "backups", symInit.projectId));
      assert.throws(
        () => core.listProjectBackups({ cwd: symRepo, homeDir: symHome }),
        (err: unknown) => err instanceof core.BackupError && err.code === "BACKUP_UNSAFE_PATH",
      );

      // 6. Web UI HTML renders doctor runtime + stateHealth strictly via safe text nodes (no innerHTML sinks)
      const uiHtml = renderLocalUiHtml("tok", false);
      assert.equal(uiHtml.includes("Runtime: Node "), true);
      assert.equal(uiHtml.includes("State DB: "), true);
      assert.equal(uiHtml.includes("innerHTML"), false);
      assert.equal(uiHtml.includes("outerHTML"), false);
      assert.equal(uiHtml.includes("insertAdjacentHTML"), false);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
