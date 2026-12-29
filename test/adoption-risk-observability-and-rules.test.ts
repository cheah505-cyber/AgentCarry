import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { core, runCli } from "../dist/index.js";
import type { CliIo } from "../dist/cli/shared.js";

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

      // Combined always-loaded budget > 4000 tokens triggers DOC-02 warn
      const bigBlock = Array.from({ length: 220 }, (_, i) => `Rule ${i}: enforce deterministic check ${i} across modules.`).join("\n");
      writeFileSync(join(repo, "GEMINI.md"), `# Gemini\nSee AGENTS.md.\n${bigBlock}\n`, "utf8");
      writeFileSync(globalCfg, `# Global\n${bigBlock}\n`, "utf8");
      const bloatReport = core.runDoctor({
        cwd: repo,
        homeDir: acHome,
        globalConfigPaths: [globalCfg],
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(
        bloatReport.findings.some(
          (f) => f.ruleId === "DOC-02" && f.severity === "warn" && f.title.includes("Combined always-loaded instruction sources exceed 4000 tokens"),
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

      // Create 2 tasks and run 1 failing + 2 passing verifications to generate duration samples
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

      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-DUR-2",
        title: "Fail then pass verification task",
        acceptanceCommand: "node -e \"process.exit(1)\"",
        actor: humanActor,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-2", actor: humanActor });
      core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-DUR-2", actor: humanActor });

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
        assert.equal(stats.verification.passed, 1);
        assert.equal(stats.verification.failed, 1);
        assert.equal(stats.verification.durationStats.sampleCount, 2);
        assert.ok((stats.verification.durationStats.avgMs ?? -1) >= 0);
        assert.ok((stats.verification.durationStats.p50Ms ?? -1) >= 0);
        assert.ok((stats.verification.durationStats.p95Ms ?? -1) >= (stats.verification.durationStats.p50Ms ?? 0));
        assert.ok((stats.verification.durationStats.maxMs ?? -1) >= (stats.verification.durationStats.p95Ms ?? 0));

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
        assert.match(io.out(), /Verify Time:\s+samples=2, avg=\d+ms, p50=\d+ms, p95=\d+ms, max=\d+ms/);
        assert.match(io.out(), /Approvals:\s+total=4 \(approved=1, rejected=1, expired=1, pending=1\)/);
      } finally {
        if (process.platform !== "win32") {
          chmodSync(bound.dbPath, 0o600);
        }
      }

      // Pre-v9 legacy DB without approval_requests table must stay read-only and degrade gracefully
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
});
