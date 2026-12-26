import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

import {
  AGENTS_MEMORY_BOUNDARY_RULE,
  LEGACY_AGENTS_RULES_BRIDGES,
  MEMORY_BOUNDARY_RULE_MARKER,
  applySetup,
  handleClaudeSessionStartHook,
  inspectSetup,
  renderAgentsRulesBridge,
  renderCursorRulesMdc,
} from "../dist/adapters/index.js";
import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  analyzeClaudeMemoryContent,
  classifyExternalMemoryServer,
  parseStrictJsoncObject,
} from "../dist/core/doctor/memory-coexistence.js";
import {
  DOC07_MEMORY_BOUNDARY_MARKER,
  InvalidClaudeMemoryDirError,
  estimateBilingualTokens,
  hasActiveMemoryBoundaryRule,
  initProject,
  primeScope,
  runDoctor,
  validateClaudeMemoryProjectDir,
} from "../dist/core/index.js";
import { AGENTCARRY_MCP_TOOLS } from "../dist/mcp/index.js";
import { startLocalUiServer } from "../dist/ui/server.js";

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

function httpGetJson(port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port,
        method: "GET",
        path,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          data += chunk;
        });
        res.on("end", () => {
          resolvePromise({ status: res.statusCode ?? 0, body: data });
        });
      },
    );
    req.on("error", rejectPromise);
    req.end();
  });
}

describe("MEM-COEXIST-01: Memory Boundary rule bridge, MCP hints, and DOC-07 read-only diagnostics", () => {
  it("Part A: keeps rule/Skill <=80 tokens, MCP increments <=15 tokens, blocks comment/fence marker spoofing, and preserves staticPrefixSha256", () => {
    assert.equal(DOC07_MEMORY_BOUNDARY_MARKER, MEMORY_BOUNDARY_RULE_MARKER);

    const boundaryTokens = estimateBilingualTokens(AGENTS_MEMORY_BOUNDARY_RULE);
    assert.ok(
      boundaryTokens <= 80,
      `Expected AGENTS_MEMORY_BOUNDARY_RULE <= 80 tokens, got ${boundaryTokens}`,
    );

    const agentsBridge = renderAgentsRulesBridge();
    const cursorMdc = renderCursorRulesMdc();
    assert.ok(hasActiveMemoryBoundaryRule(agentsBridge));
    assert.ok(hasActiveMemoryBoundaryRule(cursorMdc));
    // Legacy v1.5.0 bridge must still satisfy DOC-07 Memory Boundary check for unmigrated repos
    assert.ok(LEGACY_AGENTS_RULES_BRIDGES.length >= 1);
    for (const legacyBridge of LEGACY_AGENTS_RULES_BRIDGES) {
      assert.ok(hasActiveMemoryBoundaryRule(legacyBridge));
    }
    // BRIDGE-COMPACT-01: preserve heading, markers, core commands, and compact size (~40%+ shorter)
    assert.match(agentsBridge, /^## AgentCarry Continuity & Governance Bridge\n/m);
    for (const token of [
      "ac prime --changed",
      "carry_prime",
      "project_id",
      "ac task claim <id>",
      "ac verify <id>",
      "ac task done <id>",
      "ac memory add --tier L1_HOT --propose",
      "carry_memory_propose",
      "ac handoff save",
      "Memory Boundary",
      "external memory",
    ]) {
      assert.ok(agentsBridge.includes(token), `Expected compact bridge to preserve "${token}"`);
    }
    const bridgeWords = agentsBridge.trim().split(/\s+/).length;
    assert.ok(
      bridgeWords <= 125,
      `Expected compact AGENTS bridge <= 125 words, got ${bridgeWords}`,
    );
    assert.ok(
      estimateBilingualTokens(agentsBridge) <= 250,
      `Expected compact AGENTS bridge <= 250 tokens, got ${estimateBilingualTokens(agentsBridge)}`,
    );

    // Commented or fenced occurrences of "Memory Boundary" must NOT count as active
    assert.equal(
      hasActiveMemoryBoundaryRule("# Notes\n```md\n" + AGENTS_MEMORY_BOUNDARY_RULE + "\n```\n"),
      false,
    );
    assert.equal(
      hasActiveMemoryBoundaryRule("# Notes\n<!-- " + AGENTS_MEMORY_BOUNDARY_RULE + " -->\n"),
      false,
    );
    assert.equal(
      hasActiveMemoryBoundaryRule("# Notes\nWe discussed Memory Boundary casually.\n"),
      false,
    );

    // SKILL.md invariant #6 must stay <= 80 tokens
    const skillText = readFileSync(resolve("skills", "agentcarry", "SKILL.md"), "utf8");
    const skillRule6 = skillText.split(/\r?\n/).find((l) => l.startsWith("6. **Memory boundary**:"));
    assert.ok(skillRule6, "Expected SKILL.md Core Invariant #6");
    assert.ok(
      estimateBilingualTokens(skillRule6) <= 80,
      `Expected SKILL.md invariant #6 <= 80 tokens, got ${estimateBilingualTokens(skillRule6)}`,
    );

    // MCP tool descriptions preserve original lead sentences and keep token delta <= 15
    assert.equal(AGENTCARRY_MCP_TOOLS.length, 7);
    const handoffTool = AGENTCARRY_MCP_TOOLS.find((t) => t.name === "carry_handoff_save");
    const proposeTool = AGENTCARRY_MCP_TOOLS.find((t) => t.name === "carry_memory_propose");
    const prevHandoffDesc =
      "Save a concise <=500-token handoff in the bound scope. Pre-write secret scanning is enforced.";
    const prevProposeDesc =
      "Propose an L1_HOT candidate or path-scoped L2_WARM rule (staged as proposed for human TTY approval), or record an unscoped L2_WARM note. Secrets and MemoryTrap payloads are deterministically blocked/quarantined.";
    assert.ok(handoffTool?.description?.startsWith("Save a concise <=500-token handoff in the bound scope"));
    assert.ok(proposeTool?.description?.startsWith("Propose an L1_HOT candidate or path-scoped L2_WARM rule"));
    const handoffDelta =
      estimateBilingualTokens(handoffTool?.description ?? "") - estimateBilingualTokens(prevHandoffDesc);
    const proposeDelta =
      estimateBilingualTokens(proposeTool?.description ?? "") - estimateBilingualTokens(prevProposeDesc);
    assert.ok(handoffDelta > 0 && handoffDelta <= 15, `handoff description delta=${handoffDelta}`);
    assert.ok(proposeDelta > 0 && proposeDelta <= 15, `propose description delta=${proposeDelta}`);

    // Static prefix stability + setup outdated-bridge & comment-spoof detection
    const root = createTempDir("ac-mem-parta-");
    const repoDir = join(root, "repo");
    const acHome = join(root, "ac-home");
    const fakeHostHome = join(root, "host-home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir: acHome, slug: "parta-demo" });

      const primeBefore = primeScope({ cwd: repoDir, homeDir: acHome });
      const hookBefore = handleClaudeSessionStartHook({ cwd: repoDir }, { homeDir: acHome });

      writeFileSync(
        join(repoDir, ".mcp.json"),
        JSON.stringify({ mcpServers: { mem0: { command: "npx", args: ["-y", "@mem0/mcp"] } } }),
        "utf8",
      );
      const primeAfter = primeScope({ cwd: repoDir, homeDir: acHome });
      const hookAfter = handleClaudeSessionStartHook({ cwd: repoDir }, { homeDir: acHome });

      assert.equal(primeAfter.staticPrefixSha256, primeBefore.staticPrefixSha256);
      // M2: verify the exact 4-field Recovery Snapshot block occurs once in both outputs and
      // only differs on its dynamic worktree probe fields (.mcp.json dirty flip).
      const recoveryBlockRe =
        /### Recovery Snapshot \(Read-Only\)\n- freshness: [^\n]+\n- previously_stated: [^\n]+\n- currently_provable: [^\n]+\n- unknown: [^\n]+\n/g;
      const beforeCtx = hookBefore.protocolOutput.hookSpecificOutput?.additionalContext ?? "";
      const afterCtx = hookAfter.protocolOutput.hookSpecificOutput?.additionalContext ?? "";
      assert.equal(beforeCtx.match(recoveryBlockRe)?.length, 1);
      assert.equal(afterCtx.match(recoveryBlockRe)?.length, 1);
      assert.equal(
        afterCtx.replace(recoveryBlockRe, ""),
        beforeCtx.replace(recoveryBlockRe, ""),
      );

      // Old bridge with "Memory Boundary" only inside a comment -> still manual_merge_required
      writeFileSync(
        join(repoDir, "AGENTS.md"),
        `# Old Bridge\nRun \`ac prime\`.\n<!-- ${AGENTS_MEMORY_BOUNDARY_RULE} -->\n`,
        "utf8",
      );
      mkdirSync(join(repoDir, ".cursor", "rules"), { recursive: true });
      writeFileSync(
        join(repoDir, ".cursor", "rules", "agentcarry.mdc"),
        "# Old Cursor Rule\nCall `carry_prime`.\n```\nMemory Boundary\n```\n",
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

      // DOC-07 also sees memory_boundary_rule=missing when only commented
      const commentDoctor = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.match(
        commentDoctor.findings.find((f) => f.ruleId === "DOC-07")?.detail ?? "",
        /memory_boundary_rule=missing/,
      );

      // Freshly rendered bridges -> already_configured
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

  it("Part B parser & classifier: handles CR comments, rejects oversized/duplicate/malformed inputs, blocks false positives, and detects runner/httpUrl matrices", () => {
    // CR-only line comment works cleanly
    const crJsonc = '{\r// CR comment mentioning mem0\r"mcpServers":{"ok":{"command":"npx","args":["-y","@mem0/mcp"]}}}';
    const parsedCr = parseStrictJsoncObject(crJsonc);
    assert.ok(parsedCr);
    assert.equal(
      classifyExternalMemoryServer("ok", (parsedCr["mcpServers"] as Record<string, never>)["ok"]),
      "mem0",
    );

    // Direct call rejects >128 KiB input
    const hugeJson = `{"mcpServers":{"mem0":{"command":"npx","args":["${"a".repeat(130 * 1024)}"]}}}`;
    assert.equal(parseStrictJsoncObject(hugeJson), null);

    // Reject duplicate keys, >32 depth, unterminated block comment, trailing garbage
    assert.equal(parseStrictJsoncObject('{"mcpServers":{},"mcpServers":{"mem0":{}}}'), null);
    assert.equal(parseStrictJsoncObject(`${'{"a":'.repeat(40)}1${"}".repeat(40)}`), null);
    assert.equal(parseStrictJsoncObject('{"mcpServers":{}} /* unclosed'), null);
    assert.equal(parseStrictJsoncObject('{"mcpServers":{}} trailing'), null);

    // Prototype keys stay own properties on null-prototype objects without polluting Object.prototype
    const protoDoc = parseStrictJsoncObject(
      '{"mcpServers":{"__proto__":{"command":"npx","args":["-y","@mem0/mcp"]},"constructor":{"command":"uvx","args":["hindsight-mcp"]}}}',
    );
    assert.ok(protoDoc);
    assert.equal(({} as Record<string, unknown>)["command"], undefined);
    const protoServers = protoDoc["mcpServers"] as Record<string, never>;
    assert.equal(classifyExternalMemoryServer("__proto__", protoServers["__proto__"]), "mem0");
    assert.equal(classifyExternalMemoryServer("constructor", protoServers["constructor"]), "hindsight");

    // False-positive guard matrix (Codex H3 + GLM §4.4)
    const nonMatches: Array<[string, Record<string, unknown>]> = [
      ["mem0", {}], // empty declaration
      ["hindsight", { url: "not-a-url" }], // invalid URL
      ["custom", { url: "https:mem0.ai" }], // malformed scheme without //
      ["custom", { url: "https://mem0.ai.evil.example/sse" }],
      ["custom", { url: "https://evil-mem0.ai/sse" }],
      ["zephyr", { command: "npx", args: ["-y", "zephyr-cli"] }],
      ["balleta", { command: "npx", args: ["-y", "balleta-tool"] }],
      ["agentcarry", { command: "ac", args: ["mcp"] }],
      ["ui_pkg", { command: "npx", args: ["-y", "@example/supermemory-ui"] }],
      ["npm_ver", { command: "npm", args: ["--version", "mem0"] }],
      ["py_code", { command: "python3", args: ["-c", "print('ok')", "basic_memory"] }],
      ["npx_pkg_flag", { command: "npx", args: ["-p", "@mem0/mcp", "echo", "hi"] }],
      [
        "neutral_env",
        {
          command: "node",
          args: ["tool.js", "--note", "mem0"],
          env: { MEM0_API_KEY: "SENTINEL_ENV_SECRET_123" },
        },
      ],
      ["disabled_a", { command: "npx", args: ["-y", "@mem0/mcp"], disabled: true }],
      ["disabled_b", { command: "uvx", args: ["hindsight-mcp"], enabled: false }],
    ];
    for (const [key, entry] of nonMatches) {
      assert.equal(
        classifyExternalMemoryServer(key, entry as never),
        null,
        `Expected null for non-match case "${key}"`,
      );
    }

    // Positive runner & transport matrix (GLM M-1 + L-3)
    const positiveMatches: Array<[string, Record<string, unknown>, string]> = [
      ["uv_with", { command: "uv", args: ["run", "--with", "hindsight-mcp", "server.py"] }, "hindsight"],
      ["uvx_ver", { command: "uvx", args: ["--from", "hindsight-mcp>=1.0", "hindsight-mcp"] }, "hindsight"],
      ["uvx_py_flag", { command: "uvx", args: ["-p", "3.12", "mem0ai==0.1.2"] }, "mem0"],
      ["gemini_http", { httpUrl: "https://mcp.supermemory.ai/sse?token=SENTINEL" }, "supermemory"],
      ["py_mod_us", { command: "python3", args: ["-m", "hindsight_mcp"] }, "hindsight"],
      ["py_mod_dot", { command: "python", args: ["-m", "mem0.mcp_server"] }, "mem0"],
      [
        "docker_port",
        { command: "docker", args: ["run", "--rm", "--restart", "always", "localhost:5000/org/mem0-mcp:latest"] },
        "mem0",
      ],
      ["sym_prefix", { command: "npx", args: ["-y", "supermemory-mcp-server@2.0.0"] }, "supermemory"],
    ];
    for (const [key, entry, expected] of positiveMatches) {
      assert.equal(
        classifyExternalMemoryServer(key, entry as never),
        expected,
        `Expected "${expected}" for positive case "${key}"`,
      );
    }
  });

  it("Part B DOC-07 repo scan & local UI /api/doctor: handles invalid UTF-8, aggregates info, preserves --strict exit 0, redacts secrets, and enforces UI host isolation", async () => {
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

      // Uninitialized repo must NOT emit DOC-07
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

      // Initialize repo, add .gemini/settings.json with httpUrl and invalid-UTF-8 .cursor/mcp.json
      initProject({ cwd: repoDir, homeDir: acHome, slug: "doc07-repo" });
      mkdirSync(join(repoDir, ".cursor"), { recursive: true });
      // Invalid UTF-8 bytes in .cursor/mcp.json must be skipped cleanly
      writeFileSync(
        join(repoDir, ".cursor", "mcp.json"),
        Buffer.concat([
          Buffer.from('{"mcpServers":{"hindsight":{"command":"uvx","args":["hindsight-mcp"]}}}'),
          Buffer.from([0xff, 0xfe]),
        ]),
      );
      mkdirSync(join(repoDir, ".gemini"), { recursive: true });
      writeFileSync(
        join(repoDir, ".gemini", "settings.json"),
        JSON.stringify({
          mcpServers: {
            remote_sm: { httpUrl: "https://user:SENTINEL_URL_PASS@mcp.supermemory.ai/sse" },
          },
        }),
        "utf8",
      );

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
      assert.match(doc07[0]!.detail, /repo:\.gemini\/settings\.json/);
      assert.doesNotMatch(doc07[0]!.detail, /cursor/);
      assert.match(doc07[0]!.detail, /categories=\[mem0, supermemory\]/);
      assert.match(doc07[0]!.detail, /memory_boundary_rule=missing/);

      const serialized = JSON.stringify(report);
      assert.equal(serialized.includes("SENTINEL_ENV_SECRET_XYZ"), false);
      assert.equal(serialized.includes("SENTINEL_ARG_SECRET"), false);
      assert.equal(serialized.includes("SENTINEL_URL_PASS"), false);
      assert.equal(serialized.includes("secret_mem0_alias"), false);

      // Adding full Memory Boundary bridge flips status to present and --strict stays exit 0
      writeFileSync(join(repoDir, "AGENTS.md"), renderAgentsRulesBridge(), "utf8");
      const cliBuf = createCliBuffer();
      const exitCode = runCli(
        ["doctor", "--cwd", repoDir, "--home", acHome, "--skip-global-configs", "--strict", "--json"],
        cliBuf.io,
      );
      assert.equal(exitCode, 0, `DOC-07 info must never fail --strict: stderr=${cliBuf.err()}`);
      assert.match(cliBuf.out(), /memory_boundary_rule=present/);

      // Real local UI HTTP `/api/doctor` surfaces repo DOC-07 info and leaks zero host paths/secrets
      const uiHandle = await startLocalUiServer({
        cwd: repoDir,
        homeDir: acHome,
        port: 0,
      });
      try {
        const res = await httpGetJson(uiHandle.port, "/api/doctor");
        assert.equal(res.status, 200);
        const uiJson = JSON.parse(res.body) as {
          ok: boolean;
          findings: Array<{ ruleId: string; severity: string; detail: string }>;
        };
        assert.equal(uiJson.ok, true);
        const uiDoc07 = uiJson.findings.find((f) => f.ruleId === "DOC-07");
        assert.ok(uiDoc07);
        assert.equal(uiDoc07.severity, "info");
        assert.equal(res.body.includes("SENTINEL_ENV_SECRET_XYZ"), false);
        assert.equal(res.body.includes("SENTINEL_URL_PASS"), false);
      } finally {
        await uiHandle.close();
      }

      // Symlinked .gemini/settings.json is skipped safely
      rmSync(join(repoDir, ".gemini", "settings.json"), { force: true });
      symlinkSync(outsideMcp, join(repoDir, ".gemini", "settings.json"));
      const symlinkReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.doesNotMatch(
        symlinkReport.findings.find((f) => f.ruleId === "DOC-07")?.detail ?? "",
        /gemini/,
      );
      assert.equal(JSON.stringify(symlinkReport).includes("escaped-mcp.json"), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("Part B DOC-07 Claude MEMORY.md: handles leading-dash CLI args, Windows reserved/forbidden names, strict whole-line pointer whitelist, >64KiB oversize, and root-pinned symlink rejection", () => {
    for (const bad of [
      "",
      " ",
      ".",
      "..",
      "../escape",
      "a/b",
      "a\\b",
      "C:drive",
      "CON",
      "COM¹",
      "CONIN$",
      "nul.txt",
      "bad?name",
      "bad*name",
      "bad<name>",
      "bad.",
      "bad\nline",
    ]) {
      assert.throws(() => validateClaudeMemoryProjectDir(bad), InvalidClaudeMemoryDirError);
    }
    assert.equal(validateClaudeMemoryProjectDir("-my-repo-dir"), "-my-repo-dir");
    assert.equal(validateClaudeMemoryProjectDir("-中文 项目 dir"), "-中文 项目 dir");

    // Strict whole-line pointer whitelist (Codex H2)
    assert.equal(analyzeClaudeMemoryContent("").status, "empty");
    assert.equal(
      analyzeClaudeMemoryContent(
        "\uFEFF# Project Memory\r\n- Project rules, task state, verification: run `ac prime`; the repo and `ac` win over anything recalled here.\r\n- Keep this file to personal preferences; do not save project rules, task state, or credentials here.\r\n",
      ).status,
      "pointer_only",
    );
    // Same-line appended project rule MUST NOT be silenced as pointer_only
    assert.equal(
      analyzeClaudeMemoryContent(
        "Project rules: run ac prime; also use yarn for all builds.\n",
      ).status,
      "substantive",
    );
    // Code fence mentioning ac prime -> substantive
    assert.equal(analyzeClaudeMemoryContent("```bash\nac prime\n```\n").status, "substantive");
    // Empty first 200 lines + content at line 205 -> empty_within_window (does not claim file is empty)
    const afterLine200 = `${"\n".repeat(205)}Always run pnpm test.\n`;
    assert.equal(analyzeClaudeMemoryContent(afterLine200).status, "empty_within_window");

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

      // 1) Without --claude-memory (with globalConfigPaths: [] for strict zero host access)
      const noFlag = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        globalConfigPaths: [],
        memoryHostHome: fakeHostHome,
      });
      assert.equal(noFlag.findings.some((f) => f.ruleId === "DOC-07"), false);

      // 2) With skipDefaultGlobalConfigs: true -> ignored even if dir supplied
      const skipped = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        claudeMemoryProjectDir: selectedDir,
        memoryHostHome: fakeHostHome,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(skipped.findings.some((f) => f.ruleId === "DOC-07"), false);

      // 3) Explicitly selected -> info finding with honest inspected_non_empty_lines & full redaction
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
      assert.match(
        doc07.detail,
        /claude_memory=selected\(inspected_non_empty_lines=2, max_inspected=200\)/,
      );
      const serialized = JSON.stringify(doc07);
      assert.equal(serialized.includes("SENTINEL_MEMORY_PROSE_SECRET"), false);
      assert.equal(serialized.includes(selectedDir), false);
      assert.equal(serialized.includes("fake-host-home"), false);

      // 4) Oversized (>64 KiB) MEMORY.md emits oversize=true without reading prose (GLM L-2)
      writeFileSync(memoryFile, `SENTINEL_BIG_PROSE_${"x".repeat(70 * 1024)}\n`, "utf8");
      const oversizeReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        globalConfigPaths: [],
        claudeMemoryProjectDir: selectedDir,
        memoryHostHome: fakeHostHome,
      });
      const oversizeDoc07 = oversizeReport.findings.find((f) => f.ruleId === "DOC-07");
      assert.ok(oversizeDoc07);
      assert.match(oversizeDoc07.detail, /claude_memory=selected\(oversize=true, max_bytes=65536\)/);
      assert.equal(JSON.stringify(oversizeDoc07).includes("SENTINEL_BIG_PROSE"), false);

      // 5) Replace with strict 2-line pointer -> silent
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

      // 6) Terminal symlink MEMORY.md -> blocked and silent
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

      // 7) Ancestor symlink (.claude/projects/<dir> -> symlink/junction) -> blocked and silent
      const linkedDirName = "-linked-ancestor";
      const externalProjectDir = join(root, "ext-proj");
      mkdirSync(join(externalProjectDir, "memory"), { recursive: true });
      writeFileSync(
        join(externalProjectDir, "memory", "MEMORY.md"),
        "SENTINEL_ANCESTOR_PROSE\n",
        "utf8",
      );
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

      // 8) Symlinked ~/.claude itself under hostHome -> blocked and silent (Codex B1)
      const linkedHostHome = join(root, "linked-host-home");
      mkdirSync(linkedHostHome, { recursive: true });
      symlinkSync(
        join(fakeHostHome, ".claude"),
        join(linkedHostHome, ".claude"),
        process.platform === "win32" ? "junction" : "dir",
      );
      writeFileSync(join(memoryDir, "MEMORY.md"), "SENTINEL_LINKED_CLAUDE_ROOT\n", "utf8");
      const linkedClaudeReport = runDoctor({
        cwd: repoDir,
        homeDir: acHome,
        globalConfigPaths: [],
        claudeMemoryProjectDir: selectedDir,
        memoryHostHome: linkedHostHome,
      });
      assert.equal(linkedClaudeReport.findings.some((f) => f.ruleId === "DOC-07"), false);
      assert.equal(
        JSON.stringify(linkedClaudeReport).includes("SENTINEL_LINKED_CLAUDE_ROOT"),
        false,
      );

      // 9) CLI accepts leading-dash dir via both `--claude-memory=-dir` and `--claude-memory -dir` (Codex H1)
      for (const cliArgs of [
        ["doctor", "--cwd", repoDir, "--home", acHome, "--skip-global-configs", "--claude-memory=-sample-project"],
        ["doctor", "--cwd", repoDir, "--home", acHome, "--skip-global-configs", "--claude-memory", "-sample-project"],
        ["doctor", "--cwd", repoDir, "--home", acHome, "--skip-global-configs", "--claude-memory=-中文 项目"],
      ]) {
        const okCli = createCliBuffer();
        const code = runCli(cliArgs, okCli.io);
        assert.equal(code, 0, `Expected exit 0 for ${cliArgs.join(" ")}, stderr=${okCli.err()}`);
      }

      // 10) CLI rejects invalid dir names (traversal, COM¹, bad?name) with exit code 2 and zero input echo
      for (const badVal of ["../escape", "COM¹", "bad?name"]) {
        const badCli = createCliBuffer();
        const badCode = runCli(
          ["doctor", "--cwd", repoDir, "--home", acHome, "--skip-global-configs", `--claude-memory=${badVal}`],
          badCli.io,
        );
        assert.equal(badCode, 2, `Expected exit 2 for badVal=${badVal}`);
        assert.match(badCli.err(), /Invalid "--claude-memory"/);
        assert.equal(badCli.err().includes(badVal), false);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
