import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import {
  applySetup,
  inspectAgentsMdMerge,
  inspectAgentsMdUninstall,
  inspectClaudeHookJsonMerge,
  inspectHostPointerBridgeMerge,
  inspectHostPointerBridgeUninstall,
  inspectMcpServersJsonMerge,
  inspectSetup,
  uninstallSetup,
} from "../dist/adapters/index.js";
import { runDoctor } from "../dist/core/index.js";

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

describe("Direction B2: idempotent managed pointer bridges for existing secondary host instruction files (CLAUDE.md, GEMINI.md, .github/copilot-instructions.md, .windsurfrules, .clinerules)", () => {
  it("appends compact reversible pointer bridges to pre-existing host files, clears doctor DOC-02 warnings, preserves CRLF/bytes on uninstall, and never creates absent files", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-b2-host-bridges-"));
    const homeDir = join(tmp, "home");
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });

    try {
      initTempGitRepo(repo);

      // Seed all 5 secondary host instruction files (incl. CRLF in .windsurfrules) without AGENTS.md bridges.
      const originals: Record<string, string> = {
        "CLAUDE.md": "# Claude Repo Notes\nPrefer strict types.\n",
        "GEMINI.md": "# Gemini Repo Notes\nKeep commits small.\n",
        ".github/copilot-instructions.md": "# Copilot Rules\nUse named exports.\n",
        ".windsurfrules": "# Windsurf Rules\r\nKeep handlers pure.\r\n",
        ".clinerules": "# Cline Rules\nNever disable lint.\n",
      };
      mkdirSync(join(repo, ".github"), { recursive: true });
      for (const [rel, content] of Object.entries(originals)) {
        writeFileSync(join(repo, rel), content, "utf8");
      }

      // First apply under `--profile minimal` (with AND without explicit `--host`) MUST NOT touch any of the 5 repo host files.
      const fakeBin = join(tmp, "bin");
      mkdirSync(fakeBin, { recursive: true });
      const fakeCodex = join(fakeBin, process.platform === "win32" ? "codex.cmd" : "codex");
      writeFileSync(fakeCodex, "#!/bin/sh\nexit 0\n", { mode: 0o755 });

      for (const minOpts of [{ hosts: ["codex-cli"] as const, pathEnv: "" }, { pathEnv: fakeBin }]) {
        const minApply = applySetup({
          cwd: repo,
          homeDir,
          agentCarryHomeDir: acHome,
          profile: "minimal",
          ...minOpts,
        });
        assert.equal(minApply.failedCount, 0);
        for (const [rel, content] of Object.entries(originals)) {
          assert.equal(readFileSync(join(repo, rel), "utf8"), content, `minimal must not touch ${rel}`);
        }
      }

      // Apply under `repo` profile (no explicit `--host` filter -> detects & bridges all 5 existing host files).
      const firstApply = applySetup({
        cwd: repo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        pathEnv: fakeBin,
      });
      assert.equal(firstApply.failedCount, 0, JSON.stringify(firstApply.outcomes));

      for (const rel of Object.keys(originals)) {
        const updated = readFileSync(join(repo, rel), "utf8");
        assert.ok(updated.includes("<!-- agentcarry:bridge:start -->"), `${rel} should have bridge start marker`);
        assert.ok(updated.includes("<!-- agentcarry:bridge:end -->"), `${rel} should have bridge end marker`);
        assert.ok(updated.includes("AGENTS.md"), `${rel} should point to AGENTS.md`);
        assert.ok(updated.includes("ac prime --changed"), `${rel} should reference ac prime --changed`);
      }
      assert.ok(
        readFileSync(join(repo, "CLAUDE.md"), "utf8").includes("@AGENTS.md"),
        "CLAUDE.md pointer should use @AGENTS.md import syntax",
      );
      assert.ok(
        readFileSync(join(repo, ".windsurfrules"), "utf8").includes("\r\n<!-- agentcarry:bridge:start -->\r\n"),
        ".windsurfrules should preserve dominant CRLF line endings",
      );

      // Doctor MUST inventory all 6 always-loaded sources (AGENTS + 5 host files) with ZERO unbridged DOC-02 warnings.
      const docAfter = runDoctor({
        cwd: repo,
        homeDir: acHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(docAfter.errorCount, 0);
      assert.equal(docAfter.ruleSources.alwaysLoadedCount, 6);
      assert.equal(
        docAfter.findings.some((f) => f.ruleId === "DOC-02" && f.severity === "warn"),
        false,
        `Unexpected DOC-02 warning after setup: ${JSON.stringify(docAfter.findings)}`,
      );
      assert.equal(
        docAfter.findings.some((f) => f.ruleId === "DOC-02" && f.title.includes("Duplicate rule lines")),
        false,
        "Compact pointer blocks must not trigger duplicate-line diagnostics",
      );

      // Second apply MUST be 100% idempotent.
      const secondApply = applySetup({
        cwd: repo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        pathEnv: fakeBin,
      });
      assert.equal(secondApply.failedCount, 0);
      assert.equal(secondApply.appliedCount, 0);

      // Full repo uninstall MUST restore all 5 secondary host files byte-for-byte without deleting them.
      const un = uninstallSetup({
        cwd: repo,
        homeDir,
        agentCarryHomeDir: acHome,
        pathEnv: fakeBin,
      });
      assert.equal(un.failedCount, 0, JSON.stringify(un.outcomes));
      for (const [rel, originalContent] of Object.entries(originals)) {
        assert.equal(existsSync(join(repo, rel)), true, `uninstall must never delete pre-existing ${rel}`);
        assert.equal(
          readFileSync(join(repo, rel), "utf8"),
          originalContent,
          `uninstall must restore ${rel} byte-for-byte`,
        );
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("enforces --host scoping, never creates absent host files, skips .clinerules directory, blocks symlink escapes, and respects user customizations/fences/trailing-newline", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-b2-host-sec-"));
    const homeDir = join(tmp, "home");
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    const outsideDir = join(tmp, "outside");
    mkdirSync(homeDir, { recursive: true });
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    try {
      initTempGitRepo(repo);

      // 1. Only CLAUDE.md and GEMINI.md exist; copilot/windsurf do not; .clinerules is a directory (modern Cline mode).
      const claudeOrig = "# Claude\nRule A.\n";
      const geminiOrig = "# Gemini\nRule B.\n";
      writeFileSync(join(repo, "CLAUDE.md"), claudeOrig, "utf8");
      writeFileSync(join(repo, "GEMINI.md"), geminiOrig, "utf8");
      mkdirSync(join(repo, ".clinerules"), { recursive: true });
      writeFileSync(join(repo, ".clinerules", "01-style.md"), "# Style\n", "utf8");

      // Explicit `--host claude-code` MUST bridge ONLY CLAUDE.md and NOT touch GEMINI.md or create absent files.
      const scopedApply = applySetup({
        cwd: repo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        hosts: ["claude-code"],
        pathEnv: "",
      });
      assert.equal(scopedApply.failedCount, 0);
      assert.ok(readFileSync(join(repo, "CLAUDE.md"), "utf8").includes("<!-- agentcarry:bridge:start -->"));
      assert.equal(readFileSync(join(repo, "GEMINI.md"), "utf8"), geminiOrig);
      assert.equal(existsSync(join(repo, ".github", "copilot-instructions.md")), false);
      assert.equal(existsSync(join(repo, ".windsurfrules")), false);

      // Scoped uninstall `--host gemini-cli` MUST leave CLAUDE.md bridged.
      uninstallSetup({
        cwd: repo,
        homeDir,
        agentCarryHomeDir: acHome,
        hosts: ["gemini-cli"],
        pathEnv: "",
      });
      assert.ok(readFileSync(join(repo, "CLAUDE.md"), "utf8").includes("<!-- agentcarry:bridge:start -->"));

      // Directory `.clinerules/` must NOT cause blocked/failed status in inspect or uninstall.
      const inspDir = inspectSetup({
        cwd: repo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        pathEnv: "",
      });
      assert.equal(
        inspDir.actions.some((a) => a.id === "repo-clinerules-bridge"),
        false,
      );

      // 2. Symlinked `.github` parent dir escape and leaf symlink `.windsurfrules` MUST be blocked (fail-closed).
      writeFileSync(join(outsideDir, "copilot-instructions.md"), "# Outside Copilot\n", "utf8");
      writeFileSync(join(outsideDir, "windsurf-secret"), "# Outside Windsurf\n", "utf8");
      symlinkSync(outsideDir, join(repo, ".github"));
      symlinkSync(join(outsideDir, "windsurf-secret"), join(repo, ".windsurfrules"));

      const fakeBin = join(tmp, "bin");
      mkdirSync(fakeBin, { recursive: true });
      writeFileSync(join(fakeBin, process.platform === "win32" ? "codex.cmd" : "codex"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });

      const secPlan = inspectSetup({
        cwd: repo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        pathEnv: fakeBin,
      });
      assert.equal(
        secPlan.actions.find((a) => a.id === "repo-copilot-md-bridge")?.status,
        "blocked",
      );
      assert.equal(
        secPlan.actions.find((a) => a.id === "repo-windsurfrules-bridge")?.status,
        "blocked",
      );
      // Outside files must remain completely untouched.
      assert.equal(readFileSync(join(outsideDir, "copilot-instructions.md"), "utf8"), "# Outside Copilot\n");
      assert.equal(readFileSync(join(outsideDir, "windsurf-secret"), "utf8"), "# Outside Windsurf\n");

      // 3. Unit-level merge/uninstall edge cases: unclosed fence, missing trailing newline, customized block, fenced mention.
      assert.equal(
        inspectHostPointerBridgeMerge("# Rules\n```md\nunclosed\n", "CLAUDE.md").status,
        "manual_merge_required",
      );
      assert.equal(
        inspectHostPointerBridgeMerge("# No trailing newline", "GEMINI.md").status,
        "manual_merge_required",
      );
      assert.equal(
        inspectHostPointerBridgeMerge("# Already bridged\nSee AGENTS.md for rules.\n", "GEMINI.md").status,
        "already_configured",
      );
      // Mention only inside a fenced code block does NOT count as bridged prose.
      assert.equal(
        inspectHostPointerBridgeMerge("# Example\n```md\nSee AGENTS.md\n```\n", "GEMINI.md").status,
        "ready_to_merge",
      );
      // Customized managed block must refuse both overwrite and auto-removal.
      const customized =
        "# Rules\n\n<!-- agentcarry:bridge:start -->\nCustom user note\n<!-- agentcarry:bridge:end -->\n";
      assert.equal(inspectHostPointerBridgeMerge(customized, "CLAUDE.md").status, "manual_merge_required");
      assert.equal(inspectHostPointerBridgeUninstall(customized, "CLAUDE.md").status, "manual_required");

      // 4. Oversize (>128 KiB) host file & `.clinerules -> outsideDir` directory symlink MUST fail closed.
      const oversizeRepo = join(tmp, "oversize-repo");
      const oversizeOutside = join(tmp, "oversize-outside");
      mkdirSync(oversizeRepo, { recursive: true });
      mkdirSync(oversizeOutside, { recursive: true });
      initTempGitRepo(oversizeRepo);
      const bigGemini = `${"x".repeat(128 * 1024 + 16)}\n`;
      writeFileSync(join(oversizeRepo, "GEMINI.md"), bigGemini, "utf8");
      writeFileSync(join(oversizeOutside, "note.md"), "# Outside\n", "utf8");
      symlinkSync(oversizeOutside, join(oversizeRepo, ".clinerules"));

      const oversizePlan = inspectSetup({
        cwd: oversizeRepo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        pathEnv: fakeBin,
      });
      assert.equal(oversizePlan.actions.find((a) => a.id === "repo-gemini-md-bridge")?.status, "blocked");
      assert.equal(oversizePlan.actions.find((a) => a.id === "repo-clinerules-bridge")?.status, "blocked");
      const oversizeApply = applySetup({
        cwd: oversizeRepo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        pathEnv: fakeBin,
      });
      assert.equal(
        oversizeApply.outcomes.find((o) => o.id === "repo-gemini-md-bridge")?.outcome,
        "failed",
      );
      assert.equal(
        oversizeApply.outcomes.find((o) => o.id === "repo-clinerules-bridge")?.outcome,
        "failed",
      );
      assert.equal(readFileSync(join(oversizeRepo, "GEMINI.md"), "utf8"), bigGemini);
      assert.equal(readFileSync(join(oversizeOutside, "note.md"), "utf8"), "# Outside\n");
      const oversizeUninstall = uninstallSetup({
        cwd: oversizeRepo,
        homeDir,
        agentCarryHomeDir: acHome,
        pathEnv: fakeBin,
      });
      assert.equal(
        oversizeUninstall.outcomes.find((o) => o.id === "repo-clinerules-bridge")?.outcome,
        "failed",
      );

      // 5. BOM, mixed EOL, and empty-file roundtrips must preserve exact bytes with removeFile=false.
      for (const sample of ["", "\uFEFF# BOM Rules\r\nLine 2\nLine 3\r\n", "# Mixed\r\nLine 2\n\n"]) {
        const m = inspectHostPointerBridgeMerge(sample, "CLAUDE.md");
        assert.equal(m.status, "ready_to_merge");
        const u = inspectHostPointerBridgeUninstall(m.mergedContent!, "CLAUDE.md");
        assert.equal(u.status, "ready_to_uninstall");
        assert.equal(u.removeFile, false);
        assert.equal(Buffer.from(u.nextContent!, "utf8").equals(Buffer.from(sample, "utf8")), true);
      }

      // 6. Approved plan tamper and live drift after inspect MUST throw APPROVED_PLAN_MISMATCH without writing.
      const casRepo = join(tmp, "cas-repo");
      mkdirSync(casRepo, { recursive: true });
      initTempGitRepo(casRepo);
      const casOrig = "# Claude CAS\nLine 1.\n";
      writeFileSync(join(casRepo, "CLAUDE.md"), casOrig, "utf8");
      const approvedPlan = inspectSetup({
        cwd: casRepo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        hosts: ["claude-code"],
        pathEnv: "",
      });
      const tamperedPlan = {
        ...approvedPlan,
        actions: approvedPlan.actions.map((a) =>
          a.id === "repo-claude-md-bridge" ? { ...a, contentToWrite: "# Tampered\n" } : a,
        ),
      };
      assert.throws(
        () =>
          applySetup({
            cwd: casRepo,
            homeDir,
            agentCarryHomeDir: acHome,
            profile: "repo",
            hosts: ["claude-code"],
            pathEnv: "",
            approvedPlan: tamperedPlan,
          }),
        /APPROVED_PLAN_MISMATCH/,
      );
      assert.equal(readFileSync(join(casRepo, "CLAUDE.md"), "utf8"), casOrig);

      // Live modification after inspect must also be rejected with APPROVED_PLAN_MISMATCH.
      const drifted = "# Claude CAS\nModified concurrently.\n";
      writeFileSync(join(casRepo, "CLAUDE.md"), drifted, "utf8");
      assert.throws(
        () =>
          applySetup({
            cwd: casRepo,
            homeDir,
            agentCarryHomeDir: acHome,
            profile: "repo",
            hosts: ["claude-code"],
            pathEnv: "",
            approvedPlan,
          }),
        /APPROVED_PLAN_MISMATCH/,
      );
      assert.equal(readFileSync(join(casRepo, "CLAUDE.md"), "utf8"), drifted);

      // 7. Doctor flags unbridged .windsurfrules / .clinerules (regular files) as DOC-02 warn and skips symlink/directory safely.
      const docRepo = join(tmp, "doc-repo");
      mkdirSync(docRepo, { recursive: true });
      initTempGitRepo(docRepo);
      writeFileSync(join(docRepo, "AGENTS.md"), "# Standing Rules\n", "utf8");
      writeFileSync(join(docRepo, ".windsurfrules"), "# Windsurf Standalone\n", "utf8");
      writeFileSync(join(docRepo, ".clinerules"), "# Cline Standalone\n", "utf8");
      const docWarn = runDoctor({ cwd: docRepo, homeDir: acHome, skipDefaultGlobalConfigs: true });
      assert.equal(
        docWarn.findings.some((f) => f.ruleId === "DOC-02" && f.severity === "warn" && f.title.includes(".windsurfrules")),
        true,
      );
      assert.equal(
        docWarn.findings.some((f) => f.ruleId === "DOC-02" && f.severity === "warn" && f.title.includes(".clinerules")),
        true,
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("closes v1.6.5 Nit-1: refuses automatic merge when merged bytes would exceed 128 KiB, while exact-limit merges stay reversible", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-v166-nit1-"));
    try {
      const homeDir = join(tmp, "home");
      const acHome = join(tmp, "ac-home");
      const repoDir = join(tmp, "repo");
      mkdirSync(homeDir, { recursive: true });
      mkdirSync(acHome, { recursive: true });
      mkdirSync(repoDir, { recursive: true });
      initTempGitRepo(repoDir);

      const MAX_BYTES = 128 * 1024;

      // Measure exact delta added by CLAUDE.md pointer bridge on a trailing-newline base.
      const probeMerge = inspectHostPointerBridgeMerge("a\n", "CLAUDE.md");
      assert.equal(probeMerge.status, "ready_to_merge");
      const bridgeOverheadBytes =
        Buffer.byteLength(probeMerge.mergedContent!, "utf8") - Buffer.byteLength("a\n", "utf8");

      // 1. Exactly 1 byte over 128 KiB after merge (raw file < 128 KiB): MUST require manual merge and never write an un-uninstallable file.
      const overByOneLen = MAX_BYTES - bridgeOverheadBytes + 1;
      const nearLimitClaude = `${"x".repeat(overByOneLen - 1)}\n`;
      assert.equal(Buffer.byteLength(nearLimitClaude, "utf8") < MAX_BYTES, true);
      assert.equal(
        inspectHostPointerBridgeMerge(nearLimitClaude, "CLAUDE.md").status,
        "manual_merge_required",
      );

      writeFileSync(join(repoDir, "CLAUDE.md"), nearLimitClaude, "utf8");
      const inspectOver = inspectSetup({
        cwd: repoDir,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        hosts: ["claude-code"],
        pathEnv: "",
      });
      assert.equal(
        inspectOver.actions.find((a) => a.id === "repo-claude-md-bridge")?.status,
        "manual_merge_required",
      );
      const applyOver = applySetup({
        cwd: repoDir,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        hosts: ["claude-code"],
        pathEnv: "",
      });
      assert.equal(applyOver.failedCount, 0);
      assert.equal(
        applyOver.outcomes.find((o) => o.id === "repo-claude-md-bridge")?.outcome,
        "manual_required",
      );
      assert.equal(readFileSync(join(repoDir, "CLAUDE.md"), "utf8"), nearLimitClaude);
      const uninstallOver = uninstallSetup({
        cwd: repoDir,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        hosts: ["claude-code"],
        pathEnv: "",
      });
      assert.equal(uninstallOver.failedCount, 0);
      assert.equal(
        uninstallOver.outcomes.find((o) => o.id === "repo-claude-md-bridge")?.outcome,
        "skipped_not_present",
      );

      // 2. Exact 128 KiB post-merge (including multi-byte UTF-8 CJK characters): MUST apply, stay idempotent, and uninstall byte-for-byte.
      const exactRepo = join(tmp, "exact-repo");
      mkdirSync(exactRepo, { recursive: true });
      initTempGitRepo(exactRepo);
      const cjkPrefix = "规".repeat(10); // 30 UTF-8 bytes, 10 UTF-16 code units
      const exactTargetRawBytes = MAX_BYTES - bridgeOverheadBytes;
      const exactClaude = `${cjkPrefix}${"y".repeat(exactTargetRawBytes - Buffer.byteLength(cjkPrefix, "utf8") - 1)}\n`;
      assert.equal(Buffer.byteLength(exactClaude, "utf8"), exactTargetRawBytes);
      const exactMerge = inspectHostPointerBridgeMerge(exactClaude, "CLAUDE.md");
      assert.equal(exactMerge.status, "ready_to_merge");
      assert.equal(Buffer.byteLength(exactMerge.mergedContent!, "utf8"), MAX_BYTES);

      writeFileSync(join(exactRepo, "CLAUDE.md"), exactClaude, "utf8");
      const applyExact = applySetup({
        cwd: exactRepo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        hosts: ["claude-code"],
        pathEnv: "",
      });
      assert.equal(applyExact.failedCount, 0);
      assert.equal(
        applyExact.outcomes.find((o) => o.id === "repo-claude-md-bridge")?.outcome,
        "applied",
      );
      assert.equal(readFileSync(join(exactRepo, "CLAUDE.md")).byteLength, MAX_BYTES);

      // Second inspect must be already_configured (idempotent) and uninstall must restore original bytes verbatim.
      const secondInspect = inspectSetup({
        cwd: exactRepo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        hosts: ["claude-code"],
        pathEnv: "",
      });
      assert.equal(
        secondInspect.actions.find((a) => a.id === "repo-claude-md-bridge")?.status,
        "already_configured",
      );
      const uninstallExact = uninstallSetup({
        cwd: exactRepo,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        hosts: ["claude-code"],
        pathEnv: "",
      });
      assert.equal(uninstallExact.failedCount, 0);
      assert.equal(
        uninstallExact.outcomes.find((o) => o.id === "repo-claude-md-bridge")?.outcome,
        "removed",
      );
      assert.equal(readFileSync(join(exactRepo, "CLAUDE.md"), "utf8"), exactClaude);

      // 3. Same post-merge size cap guards AGENTS.md, Claude hook JSON, and MCP servers JSON.
      const nearLimitAgents = `${"z".repeat(MAX_BYTES - 100)}\n`;
      assert.equal(inspectAgentsMdMerge(nearLimitAgents).status, "manual_merge_required");

      const nearLimitJson = `${JSON.stringify({ padding: "p".repeat(MAX_BYTES - 80) })}\n`;
      assert.equal(Buffer.byteLength(nearLimitJson, "utf8") < MAX_BYTES, true);
      assert.equal(inspectClaudeHookJsonMerge(nearLimitJson, "ac").status, "manual_merge_required");
      assert.equal(
        inspectMcpServersJsonMerge({
          existingContent: nearLimitJson,
          command: "ac",
          fileLabel: "mcp.json",
        }).status,
        "manual_merge_required",
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("closes v1.6.5 Nit-2: fails closed on non-canonical bridge marker lines outside fences while ignoring fenced examples", () => {
    const validPair = inspectHostPointerBridgeMerge("# Valid\n", "CLAUDE.md");
    assert.equal(validPair.status, "ready_to_merge");
    const malformedCases = [
      "# Doc\n<!-- agentcarry:bridge:start\n",
      "# Doc\n<!-- agentcarry:bridge:end\n",
      "# Doc\n<!-- agentcarry:bridge:start --> extra\n",
      "# Doc\nprefix <!-- agentcarry:bridge:start -->\n",
      "# Doc\n<!-- AgentCarry:bridge:start -->\n",
      "# Doc\n<!-- AGENTCARRY:BRIDGE:END -->\n",
      "# Doc\n<!-- agentcarry:bridge:start --><!-- agentcarry:bridge:end -->\n",
      "# Doc\n<!-- agentcarry : bridge : start -->\n",
      "# Doc\n<!-- agentcarry:bridge:start\nSee AGENTS.md for rules.\n",
      "# Doc\n``` `backtick-info` <!-- agentcarry:bridge:start -->\n",
      // Valid managed pair plus an extra malformed marker line elsewhere must still fail closed.
      `${validPair.mergedContent}<!-- agentcarry:bridge:end\n`,
    ];

    for (const sample of malformedCases) {
      assert.equal(
        inspectHostPointerBridgeMerge(sample, "CLAUDE.md").status,
        "manual_merge_required",
        `host merge should reject malformed marker: ${JSON.stringify(sample)}`,
      );
      assert.equal(
        inspectHostPointerBridgeUninstall(sample, "CLAUDE.md").status,
        "manual_required",
        `host uninstall should reject malformed marker: ${JSON.stringify(sample)}`,
      );
      assert.equal(
        inspectAgentsMdMerge(sample).status,
        "manual_merge_required",
        `AGENTS merge should reject malformed marker: ${JSON.stringify(sample)}`,
      );
      assert.equal(
        inspectAgentsMdUninstall(sample).status,
        "manual_required",
        `AGENTS uninstall should reject malformed marker: ${JSON.stringify(sample)}`,
      );
    }

    // Non-canonical marker examples inside ``` or ~~~ fenced code blocks must NOT false-trigger manual mode.
    const fencedExamples = [
      "# Docs\n```markdown\n<!-- agentcarry:bridge:start\n<!-- AgentCarry:bridge:end --> extra\n```\n",
      "# Docs\n~~~html\n<!-- agentcarry:bridge:start --> extra\n<!-- agentcarry:bridge:end\n~~~\n",
    ];
    for (const sample of fencedExamples) {
      const hm = inspectHostPointerBridgeMerge(sample, "GEMINI.md");
      assert.equal(hm.status, "ready_to_merge");
      const hu = inspectHostPointerBridgeUninstall(hm.mergedContent!, "GEMINI.md");
      assert.equal(hu.status, "ready_to_uninstall");
      assert.equal(hu.removeFile, false);
      assert.equal(hu.nextContent, sample);

      const am = inspectAgentsMdMerge(sample);
      assert.equal(am.status, "ready_to_merge");
      const au = inspectAgentsMdUninstall(am.mergedContent!);
      assert.equal(au.status, "ready_to_uninstall");
      assert.equal(au.removeFile, false);
      assert.equal(au.nextContent, sample);
    }
  });

  it("closes v1.6.6 audit Nit-1: compact JSON uninstall stays <= 128 KiB via compact fallback instead of pretty-print inflation", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-v166-json-uninstall-"));
    try {
      const homeDir = join(tmp, "home");
      const acHome = join(tmp, "ac-home");
      const repoDir = join(tmp, "repo");
      mkdirSync(homeDir, { recursive: true });
      mkdirSync(acHome, { recursive: true });
      mkdirSync(join(repoDir, ".claude"), { recursive: true });
      mkdirSync(join(repoDir, ".cursor"), { recursive: true });
      initTempGitRepo(repoDir);

      const MAX_BYTES = 128 * 1024;
      // Compact nested array payload (~44 KiB compact, >154 KiB if pretty-printed with 2-space indents).
      const denseItems = Array.from({ length: 22_000 }, (_, i) => i % 10);

      // 1. Compact .claude/settings.local.json with BOM + CRLF and exact managed SessionStart hook.
      const claudePayload = {
        userDense: denseItems,
        hooks: {
          SessionStart: [
            {
              matcher: "startup|resume|compact|clear|fork",
              hooks: [{ type: "command", command: "ac hook claude-session-start" }],
            },
          ],
        },
      };
      const compactClaudeRaw = `\uFEFF${JSON.stringify(claudePayload)}\r\n`;
      assert.equal(Buffer.byteLength(compactClaudeRaw, "utf8") < MAX_BYTES, true);
      assert.equal(Buffer.byteLength(`${JSON.stringify({ userDense: denseItems }, null, 2)}\r\n`, "utf8") > MAX_BYTES, true);
      writeFileSync(join(repoDir, ".claude", "settings.local.json"), compactClaudeRaw, "utf8");

      // 2. Compact .cursor/mcp.json with exact managed agentcarry server.
      const mcpPayload = {
        userDense: denseItems,
        mcpServers: {
          agentcarry: { command: "ac", args: ["mcp"] },
          other: { command: "echo", args: ["ok"] },
        },
      };
      const compactMcpRaw = `${JSON.stringify(mcpPayload)}\n`;
      assert.equal(Buffer.byteLength(compactMcpRaw, "utf8") < MAX_BYTES, true);
      writeFileSync(join(repoDir, ".cursor", "mcp.json"), compactMcpRaw, "utf8");

      const uninstallRes = uninstallSetup({
        cwd: repoDir,
        homeDir,
        agentCarryHomeDir: acHome,
        pathEnv: "",
      });
      assert.equal(uninstallRes.failedCount, 0);
      assert.equal(
        uninstallRes.outcomes.find((o) => o.id === "host-claude-hook")?.outcome,
        "removed",
      );
      assert.equal(
        uninstallRes.outcomes.find((o) => o.id === "host-cursor-mcp")?.outcome,
        "removed",
      );

      // Both uninstalled files must stay <= 128 KiB, preserve BOM/CRLF & user payload, and remain readable by subsequent inspectSetup.
      const afterClaudeRaw = readFileSync(join(repoDir, ".claude", "settings.local.json"), "utf8");
      assert.equal(Buffer.byteLength(afterClaudeRaw, "utf8") <= MAX_BYTES, true);
      assert.equal(afterClaudeRaw.startsWith("\uFEFF"), true);
      assert.equal(afterClaudeRaw.endsWith("\r\n"), true);
      const afterClaude = JSON.parse(afterClaudeRaw.slice(1)) as Record<string, unknown>;
      assert.equal(afterClaude.hooks, undefined);
      assert.deepEqual(afterClaude.userDense, denseItems);

      const afterMcpRaw = readFileSync(join(repoDir, ".cursor", "mcp.json"), "utf8");
      assert.equal(Buffer.byteLength(afterMcpRaw, "utf8") <= MAX_BYTES, true);
      const afterMcp = JSON.parse(afterMcpRaw) as {
        userDense: number[];
        mcpServers: Record<string, unknown>;
      };
      assert.equal(afterMcp.mcpServers.agentcarry, undefined);
      assert.deepEqual(afterMcp.mcpServers.other, { command: "echo", args: ["ok"] });
      assert.deepEqual(afterMcp.userDense, denseItems);

      // Subsequent inspectSetup must NOT classify either file as blocked (>128 KiB).
      const reInspect = inspectSetup({
        cwd: repoDir,
        homeDir,
        agentCarryHomeDir: acHome,
        profile: "repo",
        pathEnv: "",
      });
      assert.notEqual(
        reInspect.actions.find((a) => a.id === "host-claude-hook")?.status,
        "blocked",
      );
      assert.notEqual(
        reInspect.actions.find((a) => a.id === "host-cursor-mcp")?.status,
        "blocked",
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
