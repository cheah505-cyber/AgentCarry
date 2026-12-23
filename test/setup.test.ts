import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { applySetup, inspectSetup } from "../dist/adapters/index.js";
import { runCli } from "../dist/cli/index.js";

function createTempGitRepo(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  writeFileSync(join(dir, "README.md"), "# Temp Repo\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: dir });
  execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: dir });
  return dir;
}

function createFakeBin(binDir: string, name: string): void {
  const filePath = join(binDir, process.platform === "win32" ? `${name}.cmd` : name);
  writeFileSync(filePath, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", "utf8");
  if (process.platform !== "win32") {
    chmodSync(filePath, 0o755);
  }
}

describe("AC-015: ac setup read-only detection and safe onboarding apply", () => {
  it("inspects hosts, repo, and shared skill strictly read-only without mutating files", () => {
    const repo = createTempGitRepo("ac-setup-inspect-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-home-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-achome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-bin-"));

    try {
      createFakeBin(fakeBin, "claude");
      createFakeBin(fakeBin, "opencode");
      createFakeBin(fakeBin, "pi");
      createFakeBin(fakeBin, "hermes");
      mkdirSync(join(fakeHome, ".cursor"), { recursive: true });
      mkdirSync(join(fakeHome, ".codex"), { recursive: true });
      mkdirSync(join(fakeHome, ".openclaw"), { recursive: true });

      const result = inspectSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
      });

      assert.equal(result.repository.isGitRepo, true);
      assert.equal(result.repository.initialized, false);
      assert.equal(result.sharedSkill.state, "missing");

      const detectedIds = result.detectedHosts.filter((h) => h.detected).map((h) => h.hostId);
      assert.deepEqual(
        detectedIds.sort(),
        ["claude-code", "codex-cli", "cursor", "hermes", "openclaw", "opencode", "pi"].sort(),
      );

      // Must be strictly read-only
      assert.equal(existsSync(join(repo, ".agentcarry", "project.toml")), false);
      assert.equal(existsSync(join(repo, ".claude", "settings.local.json")), false);
      assert.equal(existsSync(join(repo, ".cursor", "mcp.json")), false);
      assert.equal(existsSync(join(fakeHome, ".agents", "skills", "agentcarry", "SKILL.md")), false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
    }
  });

  it("applies missing repo configs and universal SKILL.md idempotently while keeping global configs manual-only", () => {
    const repo = createTempGitRepo("ac-setup-apply-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-home-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-achome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-bin-"));

    try {
      createFakeBin(fakeBin, "claude");
      mkdirSync(join(fakeHome, ".cursor"), { recursive: true });
      mkdirSync(join(fakeHome, ".codex"), { recursive: true });

      // SDK default is fail-closed for the user-level shared Skill (no skillWriteApproved).
      const first = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
      });

      assert.equal(first.failedCount, 0);
      assert.equal(first.appliedCount, 5); // init + claude hook + cursor mcp + cursor rules + AGENTS.md
      assert.equal(first.manualCount, 2); // codex manual_only + skipped shared Skill
      assert.equal(existsSync(join(fakeHome, ".agents", "skills", "agentcarry", "SKILL.md")), false);
      const skillOutcome = first.outcomes.find((o) => o.id === "shared-skill");
      assert.equal(skillOutcome?.outcome, "manual_required");
      assert.match(skillOutcome?.detail ?? "", /Skipped user-level shared Skill/);
      assert.equal(skillOutcome?.manualCommand, "ac setup --apply --with-skill");
      assert.equal(skillOutcome?.pathVisibility, "local-only");
      assert.ok(skillOutcome?.uninstallNote);

      assert.equal(existsSync(join(repo, ".agentcarry", "project.toml")), true);
      assert.equal(existsSync(join(repo, ".claude", "settings.local.json")), true);
      assert.match(
        readFileSync(join(repo, ".claude", "settings.local.json"), "utf8"),
        /ac hook claude-session-start/,
      );
      assert.equal(existsSync(join(repo, ".cursor", "mcp.json")), true);
      assert.equal(existsSync(join(repo, ".cursor", "rules", "agentcarry.mdc")), true);
      assert.equal(existsSync(join(repo, "AGENTS.md")), true);
      // Never auto-edits global Codex config
      assert.equal(existsSync(join(fakeHome, ".codex", "config.toml")), false);

      // Explicit authorization writes the shared Skill safely.
      const second = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        skillWriteApproved: true,
      });

      assert.equal(second.failedCount, 0);
      assert.equal(second.appliedCount, 1);
      assert.equal(second.skippedCount, 5);
      assert.equal(second.manualCount, 1);
      assert.equal(existsSync(join(fakeHome, ".agents", "skills", "agentcarry", "SKILL.md")), true);

      // Re-running applySetup must be 100% idempotent
      const third = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        skillWriteApproved: true,
      });

      assert.equal(third.failedCount, 0);
      assert.equal(third.appliedCount, 0);
      assert.equal(third.skippedCount, 6);
      assert.equal(third.manualCount, 1);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
    }
  });

  it("refuses to overwrite existing custom files and blocks symlink targets", () => {
    const repo = createTempGitRepo("ac-setup-safe-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-home-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-achome-"));
    const outsideDir = mkdtempSync(join(tmpdir(), "ac-setup-outside-"));

    try {
      const customAgents = "# My Existing Project Rules\nDo not overwrite me.\n";
      const customClaude = '{"hooks":{"Stop":[]}}\n';
      const customSkill = "# Custom User Skill\n";
      const outsideTarget = join(outsideDir, "escaped.json");
      writeFileSync(outsideTarget, '{"outside":true}\n', "utf8");

      writeFileSync(join(repo, "AGENTS.md"), customAgents, "utf8");
      mkdirSync(join(repo, ".claude"), { recursive: true });
      writeFileSync(join(repo, ".claude", "settings.local.json"), customClaude, "utf8");
      mkdirSync(join(repo, ".cursor"), { recursive: true });
      symlinkSync(outsideTarget, join(repo, ".cursor", "mcp.json"));

      mkdirSync(join(fakeHome, ".agents", "skills", "agentcarry"), { recursive: true });
      writeFileSync(
        join(fakeHome, ".agents", "skills", "agentcarry", "SKILL.md"),
        customSkill,
        "utf8",
      );

      const res = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        hosts: ["claude-code", "cursor", "codex-cli"],
      });

      // Symlinked .cursor/mcp.json must be blocked
      const cursorMcp = res.outcomes.find((o) => o.id === "host-cursor-mcp");
      assert.equal(cursorMcp?.outcome, "failed");
      assert.equal(readFileSync(outsideTarget, "utf8"), '{"outside":true}\n');

      // Existing user AGENTS.md and strict JSON .claude/settings.local.json are losslessly merged
      // (preserving 100% of user text/hooks and creating out-of-repo backups), while custom SKILL.md stays untouched.
      const mergedAgents = readFileSync(join(repo, "AGENTS.md"), "utf8");
      assert.ok(mergedAgents.startsWith(customAgents.trimEnd()));
      assert.match(mergedAgents, /<!-- agentcarry:bridge:start -->/);
      const mergedClaude = JSON.parse(
        readFileSync(join(repo, ".claude", "settings.local.json"), "utf8"),
      ) as { hooks: { Stop: unknown[]; SessionStart: unknown[]; PreCompact: unknown[]; SessionEnd: unknown[] } };
      // M2: the user's original "Stop": [] group had no entries, so AgentCarry's checkpoint
      // hook becomes the only Stop entry (user arrays are never reordered or dropped).
      assert.deepEqual(mergedClaude.hooks.Stop, [
        { hooks: [{ type: "command", command: "ac hook claude-checkpoint --event Stop" }] },
      ]);
      assert.equal(mergedClaude.hooks.SessionStart.length, 1);
      assert.equal(mergedClaude.hooks.PreCompact.length, 1);
      assert.equal(mergedClaude.hooks.SessionEnd.length, 1);
      assert.equal(
        readFileSync(join(fakeHome, ".agents", "skills", "agentcarry", "SKILL.md"), "utf8"),
        customSkill,
      );

      const agentsOutcome = res.outcomes.find((o) => o.id === "repo-agents-bridge");
      assert.equal(agentsOutcome?.outcome, "applied");
      const claudeOutcome = res.outcomes.find((o) => o.id === "host-claude-hook");
      assert.equal(claudeOutcome?.outcome, "applied");
      const skillOutcome = res.outcomes.find((o) => o.id === "shared-skill");
      assert.equal(skillOutcome?.outcome, "manual_required");

      // Valid externally symlinked user SKILL.md is recognized as linked and left untouched
      const linkedHome = mkdtempSync(join(tmpdir(), "ac-setup-linked-home-"));
      try {
        const externalSkill = join(outsideDir, "external-SKILL.md");
        writeFileSync(externalSkill, "# External Linked Skill\n", "utf8");
        mkdirSync(join(linkedHome, ".agents", "skills", "agentcarry"), { recursive: true });
        symlinkSync(externalSkill, join(linkedHome, ".agents", "skills", "agentcarry", "SKILL.md"));
        const linkedRes = applySetup({
          cwd: repo,
          homeDir: linkedHome,
          agentCarryHomeDir: fakeAcHome,
          pathEnv: "",
          includeInit: false,
          hosts: [],
        });
        assert.equal(linkedRes.inspect.sharedSkill.state, "linked");
        assert.equal(linkedRes.failedCount, 0);
        assert.equal(linkedRes.skippedCount, 1);
        assert.equal(readFileSync(externalSkill, "utf8"), "# External Linked Skill\n");
      } finally {
        rmSync(linkedHome, { recursive: true, force: true });
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(outsideDir, { recursive: true, force: true });
    }
  });

  it("handles non-Git directories gracefully and validates CLI flags", () => {
    const nonGit = mkdtempSync(join(tmpdir(), "ac-setup-nongit-"));
    const repo = createTempGitRepo("ac-setup-cli-");
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-achome-"));
    const prevAcHome = process.env.AGENTCARRY_HOME;
    process.env.AGENTCARRY_HOME = fakeAcHome;

    try {
      const inspectNonGit = inspectSetup({ cwd: nonGit, homeDir: nonGit, pathEnv: "" });
      assert.equal(inspectNonGit.repository.isGitRepo, false);
      const initAction = inspectNonGit.actions.find((a) => a.id === "init-repo");
      assert.equal(initAction?.status, "blocked");

      let out = "";
      let err = "";
      const helpCode = runCli(["setup", "--help"], {
        stdout: (s) => (out += s),
        stderr: (s) => (err += s),
      });
      assert.equal(helpCode, 0);
      assert.match(out, /ac setup/);

      out = "";
      err = "";
      const badHostCode = runCli(["setup", "--host", "not-a-host"], {
        stdout: (s) => (out += s),
        stderr: (s) => (err += s),
      });
      assert.equal(badHostCode, 2);
      assert.match(err, /Invalid --host/);

      out = "";
      err = "";
      const jsonCode = runCli(
        ["setup", "--cwd", repo, "--host", "cursor", "--no-skill", "--json"],
        {
          stdout: (s) => (out += s),
          stderr: (s) => (err += s),
        },
      );
      assert.equal(jsonCode, 0, err);
      const parsed = JSON.parse(out) as { actions: Array<Record<string, unknown>> };
      assert.ok(parsed.actions.length >= 2);
      for (const action of parsed.actions) {
        assert.equal("contentToWrite" in action, false);
      }

      out = "";
      err = "";
      const applyCode = runCli(
        ["setup", "--cwd", repo, "--host", "cursor", "--no-skill", "--apply", "--json"],
        {
          stdout: (s) => (out += s),
          stderr: (s) => (err += s),
        },
      );
      assert.equal(applyCode, 0, err);
      const applied = JSON.parse(out) as { appliedCount: number; failedCount: number };
      assert.equal(applied.failedCount, 0);
      assert.equal(applied.appliedCount, 4); // init + AGENTS.md + .cursor/mcp.json + .cursor/rules/agentcarry.mdc
    } finally {
      if (prevAcHome === undefined) {
        delete process.env.AGENTCARRY_HOME;
      } else {
        process.env.AGENTCARRY_HOME = prevAcHome;
      }
      rmSync(nonGit, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
    }
  });
});
