import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

import {
  AGENTS_MEMORY_BOUNDARY_RULE,
  MEMORY_BOUNDARY_RULE_MARKER,
  applySetup,
  handleClaudeSessionStartHook,
  inspectSetup,
  renderAgentsRulesBridge,
  renderCursorRulesMdc,
} from "../dist/adapters/index.js";
import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  DOC07_MEMORY_BOUNDARY_MARKER,
  InvalidClaudeMemoryDirError,
  analyzeClaudeMemoryContent,
  classifyExternalMemoryServer,
  estimateBilingualTokens,
  initProject,
  parseStrictJsoncObject,
  primeScope,
  runDoctor,
  validateClaudeMemoryProjectDir,
} from "../dist/core/index.js";
import { AGENTCARRY_MCP_TOOLS } from "../dist/mcp/index.js";

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "MEM-COEXIST Tester"]);
  runGit(repoDir, ["config", "user.email", "mem-coexist@example.local"]);
  writeFileSync(join(repoDir, "README.md"), "# Demo\n", "utf8");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-q", "-m", "chore: initial commit"]);
}

function createCliBuffer(): { io: CliIo; out: () => string; err: () => string } {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: (chunk: string) => {
        stdout += chunk;
      },
      stderr: (chunk: string) => {
        stderr += chunk;
      },
    },
    out: () => stdout,
    err: () => stderr,
  };
}

describe("MEM-COEXIST-01: Memory Boundary rule bridge, MCP hints, and DOC-07 read-only diagnostics", () => {
  it("Part A: keeps Memory Boundary rule within <=80 tokens, syncs bridges/MCP/SKILL, preserves staticPrefixSha256, and detects outdated bridges in setup", () => {
    assert.equal(DOC07_MEMORY_BOUNDARY_MARKER, MEMORY_BOUNDARY_RULE_MARKER);

    const boundaryTokens = estimateBilingualTokens(AGENTS_MEMORY_BOUNDARY_RULE);
    assert.ok(
      boundaryTokens <= 80,
      `Expected AGENTS_MEMORY_BOUNDARY_RULE <= 80 tokens, got ${boundaryTokens}`,
    );

    const agentsBridge = renderAgentsRulesBridge();
    const cursorMdc = renderCursorRulesMdc();
    assert.ok(agentsBridge.includes(MEMORY_BOUNDARY_RULE_MARKER));
    assert.ok(cursorMdc.includes(MEMORY_BOUNDARY_RULE_MARKER));
    assert.ok(
      estimateBilingualTokens(agentsBridge) <= 375,
      `Expected full AGENTS bridge <= 375 tokens, got ${estimateBilingualTokens(agentsBridge)}`,
    );

    const skillText = readFileSync(resolve("skills", "agentcarry", "SKILL.md"), "utf8");
    assert.match(skillText, /Memory boundary/i);

    assert.equal(AGENTCARRY_MCP_TOOLS.length, 7);
    const handoffTool = AGENTCARRY_MCP_TOOLS.find((t) => t.name === "carry_handoff_save");
    const proposeTool = AGENTCARRY_MCP_TOOLS.find((t) => t.name === "carry_memory_propose");
    assert.match(handoffTool?.description ?? "", /Authoritative channel/i);
    assert.match(proposeTool?.description ?? "", /Authoritative channel/i);

    // Static prefix stability + setup outdated-bridge detection
    const root = createTempDir("ac-mem-parta-");
    const repoDir = join(root, "repo");
    const acHome = join(root, "ac-home");
    const fakeHostHome = join(root, "host-home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir: acHome, slug: "parta-demo" });

      const primeBefore = primeScope({ cwd: repoDir, homeDir: acHome });
      const hookBefore = handleClaudeSessionStartHook({ cwd: repoDir }, { homeDir: acHome });

      // Adding external MCP config must never alter prime staticPrefixSha256 or Claude hook output
      writeFileSync(
        join(repoDir, ".mcp.json"),
        JSON.stringify({ mcpServers: { mem0: { command: "npx", args: ["-y", "@mem0/mcp"] } } }),
        "utf8",
      );
      const primeAfter = primeScope({ cwd: repoDir, homeDir: acHome });
      const hookAfter = handleClaudeSessionStartHook({ cwd: repoDir }, { homeDir: acHome });

      assert.equal(primeAfter.staticPrefixSha256, primeBefore.staticPrefixSha256);
      assert.equal(
        hookAfter.protocolOutput.hookSpecificOutput?.additionalContext,
        hookBefore.protocolOutput.hookSpecificOutput?.additionalContext,
      );

      // Old bridge mentioning `ac prime` without Memory Boundary -> manual_merge_required
      writeFileSync(join(repoDir, "AGENTS.md"), "# Old Bridge\nRun `ac prime` on startup.\n", "utf8");
      mkdirSync(join(repoDir, ".cursor", "rules"), { recursive: true });
      writeFileSync(
        join(repoDir, ".cursor", "rules", "agentcarry.mdc"),
        "# Old Cursor Rule\nCall `carry_prime`.\n",
        "utf8",
      );
      const inspectOld = inspectSetup({
        cwd: repoDir,
        homeDir: fakeHostHome,
        agentCarryHomeDir: acHome,
        pathEnv: "",
        hosts: ["cursor", "codex-cli"],
      });
      assert.equal(
        inspectOld.actions.find((a) => a.id === "repo-agents-bridge")?.status,
        "manual_merge_required",
      );
      assert.equal(
        inspectOld.actions.find((a) => a.id === "host-cursor-rules")?.status,
        "manual_merge_required",
      );

      // Freshly written bridges include Memory Boundary -> already_configured
      writeFileSync(join(repoDir, "AGENTS.md"), renderAgentsRulesBridge(), "utf8");
      writeFileSync(join(repoDir, ".cursor", "rules", "agentcarry.mdc"), renderCursorRulesMdc(), "utf8");
      const applyUpdated = applySetup({
        cwd: repoDir,
        homeDir: fakeHostHome,
        agentCarryHomeDir: acHome,
        pathEnv: "",
        includeInit: false,
        includeSkill: false,
        hosts: ["cursor", "codex-cli"],
      });
      assert.equal(
        applyUpdated.inspect.actions.find((a) => a.id === "repo-agents-bridge")?.status,
        "already_configured",
      );
      assert.equal(
        applyUpdated.inspect.actions.find((a) => a.id === "host-cursor-rules")?.status,
        "already_configured",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("Part B parser & classifier: handles JSONC comments/trailing commas/BOM, ignores comments/env/args/disabled, and rejects duplicate keys/deep/malformed docs", () => {
    const validJsonc = [
      "\uFEFF{",
      "  // Comment mentioning mem0 and hindsight must be ignored",
      "  /* Block comment with @mem0/mcp */",
      '  "mcpServers": {',
      '    "neutral_tool": {',
      '      "command": "node",',
      '      "args": ["tool.js", "--note", "mem0", "https://example.com//not-a-comment"],',
      '      "env": { "MEM0_API_KEY": "SENTINEL_ENV_SECRET_123" },',
      '      "url": "https://example.com/path?q=mem0",',
      "    },",
      '    "disabled_mem0": {',
      '      "command": "npx",',
      '      "args": ["-y", "@mem0/mcp"],',
      '      "disabled": true,',
      "    },",
      '    "disabled_hindsight": {',
      '      "command": "uvx",',
      '      "args": ["hindsight-mcp"],',
      '      "enabled": false,',
      "    },",
      '    "custom_pkg_runner": {',
      '      "command": "npx",',
      '      "args": ["-y", "@mem0/mcp@1.2.3", "--extra", "SENTINEL_ARG_VALUE"],',
      "    },",
      '    "cloud_sm": {',
      '      "url": "https://mcp.supermemory.ai/sse?token=SENTINEL_URL_TOKEN",',
      "    },",
      "  },",
      "}",
    ].join("\n");

    const parsed = parseStrictJsoncObject(validJsonc);
    assert.ok(parsed);
    const servers = parsed["mcpServers"] as Record<string, Record<string, unknown>>;
    assert.equal(classifyExternalMemoryServer("neutral_tool", servers["neutral_tool"] as never), null);
    assert.equal(classifyExternalMemoryServer("disabled_mem0", servers["disabled_mem0"] as never), null);
    assert.equal(
      classifyExternalMemoryServer("disabled_hindsight", servers["disabled_hindsight"] as never),
      null,
    );
    assert.equal(
      classifyExternalMemoryServer("custom_pkg_runner", servers["custom_pkg_runner"] as never),
      "mem0",
    );
    assert.equal(classifyExternalMemoryServer("cloud_sm", servers["cloud_sm"] as never), "supermemory");

    // Reject duplicate keys
    assert.equal(
      parseStrictJsoncObject('{"mcpServers": {}, "mcpServers": {"mem0": {}}}'),
      null,
    );
    // Reject overly deep nesting (>32)
    const tooDeep = `${'{"a":'.repeat(40)}1${"}".repeat(40)}`;
    assert.equal(parseStrictJsoncObject(tooDeep), null);
    // Reject unterminated block comment / trailing garbage
    assert.equal(parseStrictJsoncObject('{"mcpServers": {}} /* unclosed'), null);
    assert.equal(parseStrictJsoncObject('{"mcpServers": {}} trailing'), null);
  });

  it("Part B DOC-07 repo scan: aggregates single info finding, preserves --strict exit 0, redacts all secrets/args, and skips symlinks/oversized/uninitialized repos", () => {
    const root = createTempDir("ac-mem-doc07-repo-");
    const repoDir = join(root, "repo");
    const acHome = join(root, "ac-home");
    const outsideDir = join(root, "outside");
    try {
      initGitRepo(repoDir);
      mkdirSync(outsideDir, { recursive: true });
      const outsideMcp = join(outsideDir, "escaped-mcp.json");
      writeFileSync(
        outsideMcp,
        JSON.stringify({ mcpServers: { mem0: { command: "npx", args: ["-y", "@mem0/mcp"] } } }),
        "utf8",
      );

      // Uninitialized repo must NOT emit DOC-07 even if .mcp.json declares mem0
      writeFileSync(
        join(repoDir, ".mcp.json"),
        JSON.stringify({
          mcpServers: {
            secret_mem0_alias: {
              command: "npx",
              args: ["-y", "@mem0/mcp", "--token", "SENTINEL_ARG_SECRET"],
              env: { MEM0_API_KEY: "SENTINEL_ENV_SECRET_XYZ" },
            },
          },
        }),
        "utf8",
      );
      const uninitReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(uninitReport.findings.some((f) => f.ruleId === "DOC-07"), false);

      // Initialize repo, add second valid repo MCP (.cursor/mcp.json) and symlinked .gemini/settings.json
      initProject({ cwd: repoDir, homeDir: acHome, slug: "doc07-repo" });
      mkdirSync(join(repoDir, ".cursor"), { recursive: true });
      writeFileSync(
        join(repoDir, ".cursor", "mcp.json"),
        JSON.stringify({
          mcpServers: {
            hs_runner: {
              command: "uvx",
              args: ["hindsight-mcp", "--api-key", "SENTINEL_HS_ARG"],
            },
          },
        }),
        "utf8",
      );
      mkdirSync(join(repoDir, ".gemini"), { recursive: true });
      symlinkSync(outsideMcp, join(repoDir, ".gemini", "settings.json"));

      const report = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        skipDefaultGlobalConfigs: true,
      });

      const doc07 = report.findings.filter((f) => f.ruleId === "DOC-07");
      assert.equal(doc07.length, 1);
      assert.equal(doc07[0]!.severity, "info");
      assert.equal(report.ok, true);
      assert.equal(report.errorCount, 0);
      assert.equal(report.warnCount, 0);
      assert.match(doc07[0]!.detail, /repo:\.mcp\.json/);
      assert.match(doc07[0]!.detail, /repo:\.cursor\/mcp\.json/);
      assert.doesNotMatch(doc07[0]!.detail, /gemini/);
      assert.match(doc07[0]!.detail, /categories=\[hindsight, mem0\]/);
      assert.match(doc07[0]!.detail, /memory_boundary_rule=missing/);

      // Full redaction across serialized JSON and CLI output
      const serialized = JSON.stringify(report);
      assert.equal(serialized.includes("SENTINEL_ENV_SECRET_XYZ"), false);
      assert.equal(serialized.includes("SENTINEL_ARG_SECRET"), false);
      assert.equal(serialized.includes("SENTINEL_HS_ARG"), false);
      assert.equal(serialized.includes("secret_mem0_alias"), false);
      assert.equal(serialized.includes("escaped-mcp.json"), false);

      // Adding Memory Boundary rule flips status to present
      writeFileSync(join(repoDir, "AGENTS.md"), renderAgentsRulesBridge(), "utf8");
      const cliBuf = createCliBuffer();
      const exitCode = runCli(
        ["doctor", "--cwd", repoDir, "--home", acHome, "--skip-global-configs", "--strict", "--json"],
        cliBuf.io,
      );
      assert.equal(exitCode, 0, `DOC-07 info must never fail --strict: stderr=${cliBuf.err()}`);
      const cliReport = JSON.parse(cliBuf.out()) as {
        findings: Array<{ ruleId: string; severity: string; detail: string }>;
      };
      const cliDoc07 = cliReport.findings.find((f) => f.ruleId === "DOC-07");
      assert.equal(cliDoc07?.severity, "info");
      assert.match(cliDoc07?.detail ?? "", /memory_boundary_rule=present/);
      assert.equal(cliBuf.out().includes("SENTINEL_ENV_SECRET_XYZ"), false);

      // Oversized file (>128 KiB) is safely skipped without error
      writeFileSync(
        join(repoDir, ".mcp.json"),
        `{"mcpServers":{"mem0":{"command":"npx","args":["-y","@mem0/mcp"],"pad":"${"x".repeat(140 * 1024)}"}}}`,
        "utf8",
      );
      rmSync(join(repoDir, ".cursor", "mcp.json"), { force: true });
      const oversizedReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(oversizedReport.findings.some((f) => f.ruleId === "DOC-07"), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("Part B DOC-07 Claude MEMORY.md: validates single-segment flag, honors skipDefaultGlobalConfigs, applies strict pointer whitelist, blocks symlinks, and redacts host paths/prose", () => {
    for (const bad of ["", " ", ".", "..", "../escape", "a/b", "a\\b", "C:drive", "CON", "nul.txt", "bad.", "bad\nline"]) {
      assert.throws(() => validateClaudeMemoryProjectDir(bad), InvalidClaudeMemoryDirError);
    }
    assert.equal(validateClaudeMemoryProjectDir("-my-repo-dir"), "-my-repo-dir");

    // Pointer whitelist edge cases
    assert.equal(analyzeClaudeMemoryContent("").status, "empty");
    assert.equal(analyzeClaudeMemoryContent("   \n\r\n  ").status, "empty");
    assert.equal(
      analyzeClaudeMemoryContent(
        "\uFEFF# Project Memory\r\n- Project rules, task state, verification: run `ac prime`; the repo and `ac` win over anything recalled here.\r\n- Keep this file to personal preferences; do not save project rules, task state, or credentials here.\r\n",
      ).status,
      "pointer_only",
    );
    // Short file mixing pointer with an extra rule -> substantive
    assert.equal(
      analyzeClaudeMemoryContent(
        "- Project rules live in AgentCarry (`ac prime`).\n- Always deploy with pnpm deploy --prod.\n",
      ).status,
      "substantive",
    );
    // Code fence mentioning ac prime -> substantive
    assert.equal(
      analyzeClaudeMemoryContent("```bash\nac prime\n```\n").status,
      "substantive",
    );
    // Content only after line 200 -> ignored (empty in first 200 lines)
    const afterLine200 = `${"\n".repeat(205)}Always run pnpm test.\n`;
    assert.equal(analyzeClaudeMemoryContent(afterLine200).status, "empty");

    const root = createTempDir("ac-mem-doc07-claude-");
    const repoDir = join(root, "repo");
    const acHome = join(root, "ac-home");
    const fakeHostHome = join(root, "fake-host-home");
    const outsideSecret = join(root, "outside-secret.md");
    const selectedDir = "-sentinel-project-dir";
    const memoryDir = join(fakeHostHome, ".claude", "projects", selectedDir, "memory");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir: acHome, slug: "claude-mem-demo" });
      mkdirSync(memoryDir, { recursive: true });
      writeFileSync(outsideSecret, "SENTINEL_OUTSIDE_PROSE\n", "utf8");

      const memoryFile = join(memoryDir, "MEMORY.md");
      writeFileSync(
        memoryFile,
        "# Notes\nAlways use yarn instead of npm. SENTINEL_MEMORY_PROSE_SECRET\n",
        "utf8",
      );

      // 1) Without --claude-memory -> zero host access, no DOC-07
      const noFlag = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        memoryHostHome: fakeHostHome,
      });
      assert.equal(noFlag.findings.some((f) => f.ruleId === "DOC-07"), false);

      // 2) With skipDefaultGlobalConfigs: true (e.g. ac ui /api/doctor) -> zero host access even if dir supplied
      const skipped = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        claudeMemoryProjectDir: selectedDir,
        memoryHostHome: fakeHostHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(skipped.findings.some((f) => f.ruleId === "DOC-07"), false);

      // 3) Explicitly selected -> emits single info finding, omits path, redacts prose/dir/hostHome
      const detected = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        globalConfigPaths: [],
        claudeMemoryProjectDir: selectedDir,
        memoryHostHome: fakeHostHome,
      });
      const doc07 = detected.findings.find((f) => f.ruleId === "DOC-07");
      assert.ok(doc07);
      assert.equal(doc07.severity, "info");
      assert.equal(doc07.path, undefined);
      assert.match(doc07.detail, /claude_memory=selected\(non_pointer_lines=2, max_inspected=200\)/);
      const serialized = JSON.stringify(doc07);
      assert.equal(serialized.includes("SENTINEL_MEMORY_PROSE_SECRET"), false);
      assert.equal(serialized.includes(selectedDir), false);
      assert.equal(serialized.includes("fake-host-home"), false);

      // 4) Replace with strict 2-line pointer -> silent
      writeFileSync(
        memoryFile,
        "- Project rules, task state, verification: run `ac prime`; the repo and `ac` win over anything recalled here.\n- Keep this file to personal preferences; do not save project rules, task state, or credentials here.\n",
        "utf8",
      );
      const pointerReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        globalConfigPaths: [],
        claudeMemoryProjectDir: selectedDir,
        memoryHostHome: fakeHostHome,
      });
      assert.equal(pointerReport.findings.some((f) => f.ruleId === "DOC-07"), false);

      // 5) Terminal symlink MEMORY.md -> blocked and silent
      rmSync(memoryFile, { force: true });
      symlinkSync(outsideSecret, memoryFile);
      const symlinkReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        globalConfigPaths: [],
        claudeMemoryProjectDir: selectedDir,
        memoryHostHome: fakeHostHome,
      });
      assert.equal(symlinkReport.findings.some((f) => f.ruleId === "DOC-07"), false);
      assert.equal(JSON.stringify(symlinkReport).includes("SENTINEL_OUTSIDE_PROSE"), false);

      // 6) Ancestor symlink (.claude/projects/<dir> -> symlink) -> blocked and silent
      const linkedDirName = "-linked-ancestor";
      const externalProjectDir = join(root, "ext-proj");
      mkdirSync(join(externalProjectDir, "memory"), { recursive: true });
      writeFileSync(join(externalProjectDir, "memory", "MEMORY.md"), "SENTINEL_ANCESTOR_PROSE\n", "utf8");
      symlinkSync(
        externalProjectDir,
        join(fakeHostHome, ".claude", "projects", linkedDirName),
        process.platform === "win32" ? "junction" : "dir",
      );
      const ancestorSymlinkReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        globalConfigPaths: [],
        claudeMemoryProjectDir: linkedDirName,
        memoryHostHome: fakeHostHome,
      });
      assert.equal(ancestorSymlinkReport.findings.some((f) => f.ruleId === "DOC-07"), false);
      assert.equal(JSON.stringify(ancestorSymlinkReport).includes("SENTINEL_ANCESTOR_PROSE"), false);

      // 7) CLI rejects invalid --claude-memory with exit code 2
      const badCli = createCliBuffer();
      const badCode = runCli(
        ["doctor", "--cwd", repoDir, "--home", acHome, "--claude-memory", "../escape"],
        badCli.io,
      );
      assert.equal(badCode, 2);
      assert.match(badCli.err(), /Invalid "--claude-memory"/);
      assert.equal(badCli.err().includes("../escape"), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
