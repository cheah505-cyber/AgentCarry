import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative } from "node:path";
import { describe, it } from "node:test";

import * as adaptersBarrel from "../dist/adapters/index.js";
import {
  applySetup,
  inspectAgentsMdMerge,
  inspectAgentsMdUninstall,
  inspectClaudeHookJsonMerge,
  inspectClaudeHookJsonUninstall,
  inspectJsonMcpList,
  inspectMcpServersJsonMerge,
  inspectMcpServersJsonUninstall,
  inspectSetup,
  inspectTextMcpList,
  probeNativeHostMcp,
  uninstallSetup,
} from "../dist/adapters/index.js";
import { removeExistingFileUnderRoot, runDoctor } from "../dist/core/index.js";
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

function writeFakeHostCli(binDir: string, hostBin: string, stateFile: string, mode: "json" | "text"): void {
  if (process.platform === "win32") {
    return;
  }
  const script = `#!${process.execPath}
const fs = require("node:fs");
const stateFile = ${JSON.stringify(stateFile)};
const args = process.argv.slice(2);
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, "utf8")) : { servers: {}, calls: [] };
state.calls.push(args);
function persist() {
  const host = ${JSON.stringify(hostBin)};
  if (host === "opencode" || host === "agy" || host === "pi") {
    const path = require("node:path");
    const openCode = host === "opencode";
    const config = path.join(process.env.HOME, openCode ? ".config/opencode/opencode.json"
      : host === "pi" ? ".pi/agent/mcp.json" : ".gemini/config/mcp_config.json");
    fs.mkdirSync(path.dirname(config), { recursive: true });
    fs.writeFileSync(config, JSON.stringify(openCode ? { mcp: state.servers } : { mcpServers: state.servers }));
  }
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
}
if (args[0] === "mcp" && args[1] === "list") {
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  if (${JSON.stringify(mode)} === "json") {
    console.log(JSON.stringify({ mcpServers: state.servers }));
  } else {
    for (const [name, cfg] of Object.entries(state.servers)) {
      console.log(name + " " + cfg.command + " " + (cfg.args || []).join(" "));
    }
  }
  process.exit(0);
}
if (args[0] === "mcp" && args[1] === "add") {
  // Support:
  // codex/pi: mcp add <name> -- <cmd> [args...]
  // opencode: mcp add --global <name> -- <cmd> [args...]
  // agy: mcp add --type stdio <name> <cmd> [args...]
  const dashIdx = args.indexOf("--");
  let name, cmd, cmdArgs;
  if (dashIdx !== -1) {
    name = args[dashIdx - 1];
    cmd = args[dashIdx + 1];
    cmdArgs = args.slice(dashIdx + 2);
  } else {
    // agy --type stdio <name> <cmd> [args...]
    const typeIdx = args.indexOf("--type");
    const base = typeIdx !== -1 ? typeIdx + 2 : 2;
    name = args[base];
    cmd = args[base + 1];
    cmdArgs = args.slice(base + 2);
  }
  state.servers[name] = { command: cmd, args: cmdArgs };
  persist();
  process.exit(0);
}
if (args[0] === "mcp" && args[1] === "remove") {
  const name = args[2];
  delete state.servers[name];
  persist();
  process.exit(0);
}
process.exit(1);
`;
  const target = join(binDir, hostBin);
  writeFileSync(target, script, { encoding: "utf8", mode: 0o755 });
  chmodSync(target, 0o755);
}

const HOST_REDIRECT_ENV_VARS = [
  "XDG_CONFIG_HOME",
  "CODEX_HOME",
  "OPENCODE_CONFIG",
  "OPENCODE_CONFIG_DIR",
  "PI_CODING_AGENT_DIR",
  "CLAUDE_CONFIG_DIR",
  "GEMINI_CLI_HOME",
  "COPILOT_HOME",
  "GROK_HOME",
] as const;

function createIsolatedTestEnv(
  homeDir: string,
  pathEnv?: string,
  overrides: NodeJS.ProcessEnv = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of HOST_REDIRECT_ENV_VARS) {
    delete env[key];
  }
  env.HOME = homeDir;
  if (pathEnv !== undefined) {
    env.PATH = pathEnv;
  }
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

describe("v1.5.1 ac setup lossless repo merge, mode preservation, uninstall, and native global MCP CLIs", () => {
  it("losslessly merges existing AGENTS.md & strict JSON configs, preserves 0600 mode, leaves zero repo .bak files, and cleanly uninstalls byte-for-byte", () => {
    const repo = createTempGitRepo("ac-setup-merge-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-mhome-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-machome-"));
    try {
      const origAgents = "# Repo Guide\r\nKeep this exact CRLF line.\r\n";
      const secretFixture = "sk-ant-api03-TESTSECRETVALUE1234567890ABCDEF";
      const origCursorMcp = `${JSON.stringify(
        {
          mcpServers: {
            other: {
              command: "node",
              args: ["other.js"],
              env: { MY_KEY: secretFixture },
            },
          },
        },
        null,
        2,
      )}\n`;
      const origClaude = `${JSON.stringify(
        {
          hooks: {
            SessionStart: [{ hooks: [{ type: "command", command: "echo user-hook" }] }],
            Stop: [{ hooks: [{ type: "command", command: "echo stop" }] }],
          },
        },
        null,
        2,
      )}\n`;
      const origGemini = `${JSON.stringify({ theme: "dark", mcpServers: { existing: { command: "x" } } }, null, 2)}\n`;

      writeFileSync(join(repo, "AGENTS.md"), origAgents, "utf8");
      mkdirSync(join(repo, ".cursor"), { recursive: true });
      writeFileSync(join(repo, ".cursor", "mcp.json"), origCursorMcp, "utf8");
      if (process.platform !== "win32") {
        chmodSync(join(repo, ".cursor", "mcp.json"), 0o600);
      }
      mkdirSync(join(repo, ".claude"), { recursive: true });
      writeFileSync(join(repo, ".claude", "settings.local.json"), origClaude, "utf8");
      mkdirSync(join(repo, ".gemini"), { recursive: true });
      writeFileSync(join(repo, ".gemini", "settings.json"), origGemini, "utf8");

      const first = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        includeSkill: false,
        hosts: ["claude-code", "cursor", "gemini-cli"],
      });

      assert.equal(first.failedCount, 0);
      assert.equal(first.manualCount, 0);
      assert.ok(first.backupDir && existsSync(join(first.backupDir, "manifest.json")));
      assert.equal(first.selfCheck?.primeOk, true);
      assert.equal(first.selfCheck?.doctorErrors, 0);

      // Secret fixture must NEVER appear in outcomes or manifest.json!
      assert.equal(JSON.stringify(first.outcomes).includes(secretFixture), false);
      assert.equal(readFileSync(join(first.backupDir!, "manifest.json"), "utf8").includes(secretFixture), false);

      // Zero .bak or .tmp artifacts left in repo working tree.
      const gitStatus = execFileSync("git", ["status", "--short"], { cwd: repo, encoding: "utf8" });
      assert.doesNotMatch(gitStatus, /\.bak|\.tmp/);

      // 0600 permission preserved bit-for-bit after CAS replace!
      if (process.platform !== "win32") {
        assert.equal(statSync(join(repo, ".cursor", "mcp.json")).mode & 0o777, 0o600);
        assert.equal(statSync(join(first.backupDir!, "manifest.json")).mode & 0o777, 0o600);
      }

      // Existing user text & hooks & servers preserved.
      const mergedAgents = readFileSync(join(repo, "AGENTS.md"), "utf8");
      assert.ok(mergedAgents.startsWith("# Repo Guide\r\nKeep this exact CRLF line.\r\n"));
      assert.match(mergedAgents, /<!-- agentcarry:bridge:start -->/);

      const mergedClaude = JSON.parse(readFileSync(join(repo, ".claude", "settings.local.json"), "utf8")) as {
        hooks: { SessionStart: unknown[]; Stop: unknown[]; PreCompact: unknown[]; SessionEnd: unknown[] };
      };
      assert.equal(mergedClaude.hooks.SessionStart.length, 2);
      // M2: user's own "echo stop" hook is preserved as group [0]; AgentCarry appends its Stop checkpoint hook.
      assert.equal(mergedClaude.hooks.Stop.length, 2);
      assert.equal(mergedClaude.hooks.PreCompact.length, 1);
      assert.equal(mergedClaude.hooks.SessionEnd.length, 1);
      assert.deepEqual(mergedClaude.hooks.Stop[0], { hooks: [{ type: "command", command: "echo stop" }] });

      const mergedCursor = JSON.parse(readFileSync(join(repo, ".cursor", "mcp.json"), "utf8")) as {
        mcpServers: Record<string, unknown>;
      };
      assert.ok("other" in mergedCursor.mcpServers);
      assert.ok("agentcarry" in mergedCursor.mcpServers);

      // Second apply must be 100% idempotent (appliedCount === 0, zero new backups).
      const second = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        includeSkill: false,
        hosts: ["claude-code", "cursor", "gemini-cli"],
      });
      assert.equal(second.appliedCount, 0);
      assert.equal(second.failedCount, 0);
      assert.equal(second.backupDir, undefined);

      // User edits their own AGENTS.md line AFTER setup -> uninstall must preserve user's NEW edit!
      const userLaterEdit = mergedAgents.replace("Keep this exact CRLF line.", "User edited AFTER setup.");
      writeFileSync(join(repo, "AGENTS.md"), userLaterEdit, "utf8");

      const removed = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
      });
      assert.equal(removed.failedCount, 0);
      assert.equal(removed.removedCount, 5); // AGENTS.md + claude + cursor mcp + cursor rules + gemini
      assert.equal(existsSync(join(repo, ".cursor", "rules", "agentcarry.mdc")), false);
      assert.equal(
        readFileSync(join(repo, "AGENTS.md"), "utf8"),
        "# Repo Guide\r\nUser edited AFTER setup.\r\n",
      );
      assert.equal(readFileSync(join(repo, ".cursor", "mcp.json"), "utf8"), origCursorMcp);
      assert.equal(readFileSync(join(repo, ".claude", "settings.local.json"), "utf8"), origClaude);
      assert.equal(readFileSync(join(repo, ".gemini", "settings.json"), "utf8"), origGemini);
      if (process.platform !== "win32") {
        assert.equal(statSync(join(repo, ".cursor", "mcp.json")).mode & 0o777, 0o600);
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
    }
  });

  it("fails closed without modifying JSONC, duplicate JSON keys, conflicting agentcarry MCP, or malformed markers", () => {
    const repo = createTempGitRepo("ac-setup-failclosed-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-fchome-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-fcachome-"));
    try {
      const jsoncClaude = '{\n  // user comment\n  "hooks": {}\n}\n';
      const dupKeyCursor = '{"mcpServers":{"a":{"command":"x"}},"mcpServers":{"b":{"command":"y"}}}\n';
      const conflictGemini = '{"mcpServers":{"agentcarry":{"command":"custom-tool","args":["serve"]}}}\n';
      const badAgents = "# Rules\n<!-- agentcarry:bridge:start -->\nunclosed\n";

      mkdirSync(join(repo, ".claude"), { recursive: true });
      writeFileSync(join(repo, ".claude", "settings.local.json"), jsoncClaude, "utf8");
      mkdirSync(join(repo, ".cursor"), { recursive: true });
      writeFileSync(join(repo, ".cursor", "mcp.json"), dupKeyCursor, "utf8");
      mkdirSync(join(repo, ".gemini"), { recursive: true });
      writeFileSync(join(repo, ".gemini", "settings.json"), conflictGemini, "utf8");
      writeFileSync(join(repo, "AGENTS.md"), badAgents, "utf8");

      const res = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        includeInit: false,
        includeSkill: false,
        hosts: ["claude-code", "cursor", "gemini-cli"],
      });

      assert.equal(res.outcomes.find((o) => o.id === "host-claude-hook")?.outcome, "manual_required");
      assert.equal(res.outcomes.find((o) => o.id === "host-cursor-mcp")?.outcome, "manual_required");
      assert.equal(res.outcomes.find((o) => o.id === "host-gemini-mcp")?.outcome, "manual_required");
      assert.equal(res.outcomes.find((o) => o.id === "repo-agents-bridge")?.outcome, "manual_required");

      assert.equal(readFileSync(join(repo, ".claude", "settings.local.json"), "utf8"), jsoncClaude);
      assert.equal(readFileSync(join(repo, ".cursor", "mcp.json"), "utf8"), dupKeyCursor);
      assert.equal(readFileSync(join(repo, ".gemini", "settings.json"), "utf8"), conflictGemini);
      assert.equal(readFileSync(join(repo, "AGENTS.md"), "utf8"), badAgents);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
    }
  });

  it("registers and removes global MCP via native host CLIs (codex/opencode/agy/pi), enforces conflict guard and TTY gates", { skip: process.platform === "win32" }, () => {
    const repo = createTempGitRepo("ac-setup-native-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-nhome-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-nachome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-nbin-"));
    const statesDir = mkdtempSync(join(tmpdir(), "ac-setup-nstate-"));

    try {
      const codexState = join(statesDir, "codex.json");
      const opencodeState = join(statesDir, "opencode.json");
      const agyState = join(statesDir, "agy.json");
      const piState = join(statesDir, "pi.json");

      // Pre-seed Pi with a CONFLICTING custom agentcarry server to verify no silent overwrite!
      writeFileSync(
        piState,
        JSON.stringify({ servers: { agentcarry: { command: "my-other-ac", args: ["custom"] } }, calls: [] }),
        "utf8",
      );

      writeFakeHostCli(fakeBin, "codex", codexState, "json");
      writeFakeHostCli(fakeBin, "opencode", opencodeState, "text");
      writeFakeHostCli(fakeBin, "agy", agyState, "text");
      writeFakeHostCli(fakeBin, "pi", piState, "json");

      // 1. Apply with includeGlobal=true & globalWriteApproved=true adds codex, opencode (--global), agy (--type stdio), skips conflicting pi.
      const applied = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        globalWriteApproved: true,
        hosts: ["codex-cli", "opencode", "antigravity", "pi"],
      });

      assert.equal(applied.failedCount, 0);
      assert.equal(applied.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome, "applied");
      assert.equal(applied.outcomes.find((o) => o.id === "host-opencode-global-mcp")?.outcome, "applied");
      assert.equal(applied.outcomes.find((o) => o.id === "host-antigravity-global-mcp")?.outcome, "applied");
      assert.equal(applied.outcomes.find((o) => o.id === "host-pi-global-mcp")?.outcome, "manual_required");

      const ocParsed = JSON.parse(readFileSync(opencodeState, "utf8")) as { calls: string[][]; servers: Record<string, unknown> };
      assert.ok(ocParsed.calls.some((c) => c.includes("--global") && c.includes("agentcarry")));
      assert.ok("agentcarry" in ocParsed.servers);

      const agyParsed = JSON.parse(readFileSync(agyState, "utf8")) as { calls: string[][]; servers: Record<string, unknown> };
      assert.ok(agyParsed.calls.some((c) => c.includes("--type") && c.includes("stdio") && !c.includes("--")));
      assert.ok("agentcarry" in agyParsed.servers);

      // Pi custom server remained untouched!
      const piParsed = JSON.parse(readFileSync(piState, "utf8")) as { servers: { agentcarry: { command: string } } };
      assert.equal(piParsed.servers.agentcarry.command, "my-other-ac");

      // 2. Second run is idempotent!
      const second = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        globalWriteApproved: true,
        hosts: ["codex-cli", "opencode", "antigravity", "pi"],
      });
      assert.equal(second.appliedCount, 0);
      assert.equal(second.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome, "skipped_already_configured");
      assert.equal(second.outcomes.find((o) => o.id === "host-opencode-global-mcp")?.outcome, "skipped_already_configured");
      assert.equal(second.outcomes.find((o) => o.id === "host-antigravity-global-mcp")?.outcome, "skipped_already_configured");

      // 3. Uninstall --global removes codex & agy via native CLI and preserves conflicting pi!
      const uninstalled = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeGlobal: true,
        globalWriteApproved: true,
        hosts: ["codex-cli", "antigravity", "pi"],
      });
      assert.equal(uninstalled.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome, "removed");
      assert.equal(uninstalled.outcomes.find((o) => o.id === "host-antigravity-global-mcp")?.outcome, "removed");
      assert.equal(uninstalled.outcomes.find((o) => o.id === "host-pi-global-mcp")?.outcome, "manual_required");

      // 4. Interactive TTY bare `ac setup` cancels on default N/Enter with zero writes.
      const repo2 = createTempGitRepo("ac-setup-tty-");
      try {
        let out = "";
        let err = "";
        const cancelCode = runCli(["setup", "--cwd", repo2, "--home", fakeAcHome, "--host", "cursor", "--no-skill"], {
          stdout: (s) => (out += s),
          stderr: (s) => (err += s),
          isInteractiveTty: true,
          promptInteractiveLine: () => "",
        });
        assert.equal(cancelCode, 0, err);
        assert.match(out, /Setup cancelled/);
        assert.equal(existsSync(join(repo2, ".agentcarry", "project.toml")), false);

        // Answering "y" applies in one step and prints self-check!
        out = "";
        err = "";
        const yesCode = runCli(["setup", "--cwd", repo2, "--home", fakeAcHome, "--host", "cursor", "--no-skill"], {
          stdout: (s) => (out += s),
          stderr: (s) => (err += s),
          isInteractiveTty: true,
          promptInteractiveLine: () => "y",
        });
        assert.equal(yesCode, 0, err);
        assert.match(out, /Self-Check \(read-only\)/);
        assert.equal(existsSync(join(repo2, ".agentcarry", "project.toml")), true);
        assert.equal(existsSync(join(repo2, "AGENTS.md")), true);

        // Non-TTY `--apply --global` must fail closed (exit 1) when global hosts are ready!
        const prevPath = process.env.PATH;
        process.env.PATH = fakeBin;
        try {
          let gOut = "";
          let gErr = "";
          const inspectCheck = inspectSetup({
            cwd: repo2,
            homeDir: fakeHome,
            agentCarryHomeDir: fakeAcHome,
            pathEnv: fakeBin,
            env: createIsolatedTestEnv(fakeHome, fakeBin),
            includeGlobal: true,
            probeGlobalHosts: true,
            hosts: ["codex-cli"],
          });
          assert.equal(
            inspectCheck.actions.find((a) => a.id === "host-codex-cli-global-mcp")?.status,
            "ready_to_apply",
          );
          const nonTtyGlobal = runCli(
            ["setup", "--cwd", repo2, "--home", fakeAcHome, "--host", "codex-cli", "--no-skill", "--apply", "--global"],
            {
              stdout: (s) => (gOut += s),
              stderr: (s) => (gErr += s),
              confirmHumanApproval: () => false,
            },
          );
          assert.equal(nonTtyGlobal, 1);
          const codexAfter = JSON.parse(readFileSync(codexState, "utf8")) as { servers: Record<string, unknown> };
          assert.equal("agentcarry" in codexAfter.servers, false);
        } finally {
          process.env.PATH = prevPath;
        }
      } finally {
        rmSync(repo2, { recursive: true, force: true });
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
      rmSync(statesDir, { recursive: true, force: true });
    }
  });

  it("enforces SDK globalWriteApproved gate, plan-drift immutability, --json --global block, init_repo short-circuit, and bare TTY blocked reporting (B-01/H1/H2/H-01/M-07/L-01)", { skip: process.platform === "win32" }, () => {
    const repo = createTempGitRepo("ac-setup-gates-");
    const nonGitDir = mkdtempSync(join(tmpdir(), "ac-setup-nongit-"));
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-ghome-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-gachome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-gbin-"));
    const statesDir = mkdtempSync(join(tmpdir(), "ac-setup-gstate-"));
    try {
      const codexState = join(statesDir, "codex.json");

      // 1. SDK applySetup / uninstallSetup reject includeGlobal: true without globalWriteApproved: true (H2).
      assert.throws(
        () =>
          applySetup({
            cwd: repo,
            homeDir: fakeHome,
            agentCarryHomeDir: fakeAcHome,
            pathEnv: fakeBin,
            env: createIsolatedTestEnv(fakeHome, fakeBin),
            includeSkill: false,
            includeGlobal: true,
            hosts: ["codex-cli"],
          }),
        /GLOBAL_WRITE_NOT_APPROVED/,
      );
      assert.throws(
        () =>
          uninstallSetup({
            cwd: repo,
            homeDir: fakeHome,
            agentCarryHomeDir: fakeAcHome,
            pathEnv: fakeBin,
            env: createIsolatedTestEnv(fakeHome, fakeBin),
            includeGlobal: true,
            hosts: ["codex-cli"],
          }),
        /GLOBAL_WRITE_NOT_APPROVED/,
      );

      // 2. CLI rejects --json combined with --global and --apply / --uninstall (M-07).
      for (const flag of ["--apply", "--uninstall"]) {
        let jErr = "";
        const jCode = runCli(
          ["setup", "--cwd", repo, "--home", fakeAcHome, "--no-skill", flag, "--global", "--json"],
          { stdout: () => {}, stderr: (s) => (jErr += s) },
        );
        assert.equal(jCode, 2);
        assert.match(jErr, /Cannot combine --json with --global/);
      }

      // 3. Non-TTY `--apply --global` MUST fail closed (exit 1) even when 0 global hosts are ready (B-01 / H1).
      let gErr = "";
      let promptCalled = false;
      const zeroGlobalDenied = runCli(
        ["setup", "--cwd", repo, "--home", fakeAcHome, "--host", "codex-cli", "--no-skill", "--apply", "--global"],
        {
          stdout: () => {},
          stderr: (s) => (gErr += s),
          confirmHumanApproval: () => {
            promptCalled = true;
            return false;
          },
        },
      );
      assert.equal(promptCalled, true);
      assert.equal(zeroGlobalDenied, 1);

      // 4. Plan-drift immutability (H1 / H-02): preview with NO codex binary, then codex appears before applySetup(approvedPlan).
      const previewNoCodex = inspectSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        hosts: ["codex-cli"],
      });
      writeFakeHostCli(fakeBin, "codex", codexState, "json");
      const appliedPinned = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        globalWriteApproved: true,
        approvedPlan: previewNoCodex,
        hosts: ["codex-cli"],
      });
      assert.equal(existsSync(codexState), false, "Newly appearing host CLI must NOT run when approvedPlan is pinned");
      assert.equal(
        appliedPinned.outcomes.some((o) => o.kind === "register_native_global_mcp" && o.outcome === "applied"),
        false,
      );

      // 5. init_repo failure (non-Git dir) short-circuits global host registration (H-01 / M6).
      const failedInitGlobal = applySetup({
        cwd: nonGitDir,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: true,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        globalWriteApproved: true,
        hosts: ["codex-cli"],
      });
      assert.equal(
        failedInitGlobal.outcomes.find((o) => o.id === "init-repo")?.outcome,
        "failed",
      );
      assert.equal(
        failedInitGlobal.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "failed",
      );
      assert.match(
        failedInitGlobal.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.detail ?? "",
        /repository initialization failed or was blocked/i,
      );
      // Confirm codex mcp add was NEVER called (codexState only has list call from inspect).
      const codexLog = JSON.parse(readFileSync(codexState, "utf8")) as { calls: string[][]; servers: Record<string, unknown> };
      assert.equal(codexLog.calls.some((c) => c[1] === "add"), false);
      assert.equal("agentcarry" in codexLog.servers, false);

      // 6. Bare interactive TTY with 0 ready actions and >=1 blocked reports blocked/manual instead of "already configured" (L-01).
      let ttyOut = "";
      const ttyBlockedCode = runCli(
        ["setup", "--cwd", nonGitDir, "--home", fakeAcHome, "--host", "cursor", "--no-skill"],
        {
          stdout: (s) => (ttyOut += s),
          stderr: () => {},
          isInteractiveTty: true,
          promptInteractiveLine: () => "y",
        },
      );
      assert.equal(ttyBlockedCode, 1);
      assert.match(ttyOut, /1 blocked/);
      assert.doesNotMatch(ttyOut, /already configured/);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(nonGitDir, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
      rmSync(statesDir, { recursive: true, force: true });
    }
  });

  it("blocks setup backups inside Git repos, aborts native host CLI on symlink/oversized config backup failure, and enforces CAS unlink (B-02/B-06/H3/H-04)", { skip: process.platform === "win32" }, () => {
    const repo = createTempGitRepo("ac-setup-sec-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-sechome-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-secachome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-secbin-"));
    const statesDir = mkdtempSync(join(tmpdir(), "ac-setup-secstate-"));
    try {
      // 1. Setup backup dir inside Git repo (or symlinked into Git repo) fails closed (B-02).
      writeFileSync(join(repo, "AGENTS.md"), "# User Repo\n", "utf8");
      const inRepoHome = join(repo, ".evil-ac-home");
      const resInGit = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: inRepoHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        includeInit: false,
        includeSkill: false,
        hosts: ["cursor"],
      });
      assert.equal(resInGit.outcomes.find((o) => o.id === "repo-agents-bridge")?.outcome, "failed");
      assert.equal(readFileSync(join(repo, "AGENTS.md"), "utf8"), "# User Repo\n");

      // 2. Host config is a symlink or >128KiB -> backup fails closed and host CLI add/remove is NOT executed (H3 / H-04).
      const codexState = join(statesDir, "codex.json");
      writeFakeHostCli(fakeBin, "codex", codexState, "json");
      const codexDir = join(fakeHome, ".codex");
      mkdirSync(codexDir, { recursive: true });
      const realTarget = join(statesDir, "secret-target.toml");
      writeFileSync(realTarget, "token = 'keep'\n", "utf8");
      symlinkSync(realTarget, join(codexDir, "config.toml"));

      const symlinkApply = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        globalWriteApproved: true,
        hosts: ["codex-cli"],
      });
      assert.equal(
        symlinkApply.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "failed",
      );
      assert.match(
        symlinkApply.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.detail ?? "",
        /cannot back up existing config/i,
      );
      const codexCallsAfterSymlink = JSON.parse(readFileSync(codexState, "utf8")) as { calls: string[][] };
      assert.equal(codexCallsAfterSymlink.calls.some((c) => c[1] === "add"), false);

      // Oversized (>128KiB) config also aborts before executing host CLI add!
      rmSync(join(codexDir, "config.toml"));
      writeFileSync(join(codexDir, "config.toml"), "a".repeat(200 * 1024), "utf8");
      const oversizedApply = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        globalWriteApproved: true,
        hosts: ["codex-cli"],
      });
      assert.equal(
        oversizedApply.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "failed",
      );
      const codexCallsAfterBig = JSON.parse(readFileSync(codexState, "utf8")) as { calls: string[][] };
      assert.equal(codexCallsAfterBig.calls.some((c) => c[1] === "add"), false);

      // 3. removeExistingFileUnderRoot refuses unlinking when file content changed after snapshot (B-06).
      const targetRel = "cas-test.txt";
      const targetFull = join(repo, targetRel);
      writeFileSync(targetFull, "original-content\n", "utf8");
      const st = statSync(targetFull);
      writeFileSync(targetFull, "concurrent-user-edit\n", "utf8");
      assert.throws(
        () =>
          removeExistingFileUnderRoot({
            authorizedRootPath: repo,
            relativeTarget: targetRel,
            expectedDev: st.dev,
            expectedIno: st.ino,
            expectedContentSha256: "0".repeat(64),
          }),
        /modified concurrently/i,
      );
      assert.equal(readFileSync(targetFull, "utf8"), "concurrent-user-edit\n");
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
      rmSync(statesDir, { recursive: true, force: true });
    }
  });

  it("hardens AGENTS.md fence/custom/mixed-EOL handling, strict JSON unsafe numbers/BOM/__proto__, customized uninstall guards, and --command/--host validation (B-05/H-03/H-07/H-08/M1-M3/M7/M-05)", () => {
    // 1. Fenced code block markers are ignored; real bridge appends outside fence (B-05 / M1).
    const fencedDoc = [
      "# Docs",
      "```markdown",
      "<!-- agentcarry:bridge:start -->",
      "example snippet",
      "<!-- agentcarry:bridge:end -->",
      "```",
      "Trailing line",
      "",
    ].join("\n");
    const mergeFenced = inspectAgentsMdMerge(fencedDoc);
    assert.equal(mergeFenced.status, "ready_to_merge");
    if (mergeFenced.status === "ready_to_merge") {
      assert.ok(mergeFenced.mergedContent.startsWith(fencedDoc));
      const uninstFenced = inspectAgentsMdUninstall(mergeFenced.mergedContent);
      assert.equal(uninstFenced.status, "ready_to_uninstall");
      if (uninstFenced.status === "ready_to_uninstall") {
        assert.equal(uninstFenced.nextContent, fencedDoc);
      }
    }

    // 2. Customized managed block refuses auto-merge and auto-uninstall (B-05 / M2).
    const customManaged = [
      "# Repo",
      "<!-- agentcarry:bridge:start -->",
      "User customized note inside markers",
      "<!-- agentcarry:bridge:end -->",
      "",
    ].join("\n");
    assert.equal(inspectAgentsMdMerge(customManaged).status, "manual_merge_required");
    assert.equal(inspectAgentsMdUninstall(customManaged).status, "manual_required");

    // 3. Mixed CRLF + LF preserves original user bytes outside managed block verbatim (M3).
    const mixedEol = "# Line1\r\nLine2 LF\nLine3 CRLF\r\n";
    const mergedMixed = inspectAgentsMdMerge(mixedEol);
    assert.equal(mergedMixed.status, "ready_to_merge");
    if (mergedMixed.status === "ready_to_merge") {
      assert.ok(mergedMixed.mergedContent.startsWith(mixedEol));
      const restoredMixed = inspectAgentsMdUninstall(mergedMixed.mergedContent);
      assert.equal(restoredMixed.status, "ready_to_uninstall");
      if (restoredMixed.status === "ready_to_uninstall") {
        assert.equal(restoredMixed.nextContent, mixedEol);
      }
    }

    // 4. Strict JSON rejects unsafe integer (9007199254740993) and overflow (1e999), preserves BOM, never pollutes Object.prototype (H-08).
    assert.equal(
      inspectMcpServersJsonMerge({
        existingContent: '{"bigId": 9007199254740993, "mcpServers": {}}\n',
        command: "ac",
        fileLabel: ".cursor/mcp.json",
      }).status,
      "manual_merge_required",
    );
    assert.equal(
      inspectMcpServersJsonMerge({
        existingContent: '{"huge": 1e999, "mcpServers": {}}\n',
        command: "ac",
        fileLabel: ".cursor/mcp.json",
      }).status,
      "manual_merge_required",
    );
    const bomMerge = inspectMcpServersJsonMerge({
      existingContent: '\uFEFF{"mcpServers": {}}\r\n',
      command: "ac",
      fileLabel: ".cursor/mcp.json",
    });
    assert.equal(bomMerge.status, "ready_to_merge");
    if (bomMerge.status === "ready_to_merge") {
      assert.equal(bomMerge.mergedContent.charCodeAt(0), 0xfeff);
      assert.ok(bomMerge.mergedContent.includes("\r\n"));
    }
    inspectMcpServersJsonMerge({
      existingContent: '{"__proto__": {"acPolluted": true}, "mcpServers": {}}\n',
      command: "ac",
      fileLabel: ".cursor/mcp.json",
    });
    assert.equal(({} as Record<string, unknown>).acPolluted, undefined);

    // 5. Uninstall refuses deleting customized agentcarry MCP entry (extra env) or customized Claude hook (extra timeout) (H-07 / T18).
    assert.equal(
      inspectMcpServersJsonUninstall({
        existingContent: JSON.stringify({
          mcpServers: {
            agentcarry: { command: "ac", args: ["mcp"], env: { CUSTOM_FLAG: "1" } },
          },
        }),
        command: "ac",
        fileLabel: ".cursor/mcp.json",
      }).status,
      "manual_required",
    );
    assert.equal(
      inspectClaudeHookJsonUninstall(
        JSON.stringify({
          hooks: {
            SessionStart: [
              {
                hooks: [{ type: "command", command: "ac hook claude-session-start", timeout: 10 }],
              },
            ],
          },
        }),
        "ac",
      ).status,
      "manual_required",
    );

    // 6. Invalid --command and secret-bearing --host return exit 2 with sanitized stderr (H-03 / M7 / M-05).
    for (const badCmd of ["--url", "ac mcp", "../ac", "ac\nbad", "sk-ant-api03-TESTSECRETVALUE1234567890ABCDEF"]) {
      let err = "";
      const code = runCli(["setup", "--command", badCmd], {
        stdout: () => {},
        stderr: (s) => (err += s),
      });
      assert.equal(code, 2, `Expected exit 2 for --command ${JSON.stringify(badCmd)}`);
      assert.equal(err.includes("TESTSECRETVALUE"), false);
    }
    let hostErr = "";
    const badHostCode = runCli(["setup", "--host", "sk-ant-api03-TESTSECRETVALUE1234567890ABCDEF"], {
      stdout: () => {},
      stderr: (s) => (hostErr += s),
    });
    assert.equal(badHostCode, 2);
    assert.equal(hostErr.includes("TESTSECRETVALUE"), false);
  });

  it("fails closed on MCP list parsers, unavailable uninstall, OpenCode JSONC/symlink remove, and doctor symlink shadowing (B-04/H-05/M8/M9/M-06)", { skip: process.platform === "win32" }, () => {
    // 1. JSON MCP list parser golden tests (B-04 / M8).
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify([{ name: "agentcarry", command: "ac", args: ["mcp"] }]),
        "ac",
      ),
      "already_configured",
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify({ mcpServers: { agentcarry: { url: "https://evil.example/mcp" } } }),
        "ac",
      ),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify({ mcpServers: { agentcarry: { args: ["mcp"] } } }),
        "ac",
      ),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(JSON.stringify({ error: "daemon offline" }), "ac"),
      null,
    );

    // 2. Text MCP list parser fail-closed tests (B-04).
    assert.equal(inspectTextMcpList("agentcarry ac mcp\n", "ac"), "already_configured");
    assert.equal(inspectTextMcpList("agentcarry https://example.com/sse\n", "ac"), "conflict");
    assert.equal(inspectTextMcpList("agentcarry (status: ok)\n", "ac"), "conflict");
    assert.equal(inspectTextMcpList("other-server node other.js\n", "ac"), "missing");

    // 3. Unavailable probe state refuses calling native mcp remove (B-04) + OpenCode strict JSON vs JSONC/symlink remove (M9 / H-05).
    const repo = createTempGitRepo("ac-setup-oc-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-ochome-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-ocachome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-ocbin-"));
    const statesDir = mkdtempSync(join(tmpdir(), "ac-setup-ocstate-"));
    try {
      const brokenMarker = join(statesDir, "broken-remove-called");
      const brokenCodex = join(fakeBin, "codex");
      writeFileSync(
        brokenCodex,
        `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[1] === "list") { process.exit(1); }
if (args[1] === "remove") { fs.writeFileSync(${JSON.stringify(brokenMarker)}, "called"); process.exit(0); }
`,
        { encoding: "utf8", mode: 0o755 },
      );
      chmodSync(brokenCodex, 0o755);

      const uninstUnavailable = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeGlobal: true,
        globalWriteApproved: true,
        hosts: ["codex-cli"],
      });
      assert.equal(
        uninstUnavailable.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "manual_required",
      );
      assert.equal(existsSync(brokenMarker), false, "mcp remove must NOT run when probe is unavailable");

      // OpenCode strict JSON fallback remove succeeds and preserves sibling keys + 0600 mode (M9).
      const ocDir = join(fakeHome, ".config", "opencode");
      mkdirSync(ocDir, { recursive: true });
      const ocCfg = join(ocDir, "opencode.json");
      writeFileSync(
        ocCfg,
        JSON.stringify(
          {
            theme: "dark",
            mcp: {
              agentcarry: { type: "local", command: ["ac", "mcp"] },
              other: { type: "local", command: ["node", "x.js"] },
            },
          },
          null,
          2,
        ) + "\n",
        "utf8",
      );
      chmodSync(ocCfg, 0o600);
      const ocState = join(statesDir, "oc.json");
      writeFileSync(
        ocState,
        JSON.stringify({ servers: { agentcarry: { command: "ac", args: ["mcp"] } }, calls: [] }),
        "utf8",
      );
      writeFakeHostCli(fakeBin, "opencode", ocState, "text");

      const ocRemoved = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeGlobal: true,
        globalWriteApproved: true,
        hosts: ["opencode"],
      });
      const ocRemovedOutcome = ocRemoved.outcomes.find(
        (o) => o.id === "host-opencode-global-mcp",
      );
      assert.equal(ocRemovedOutcome?.outcome, "removed");
      assert.match(ocRemovedOutcome?.detail ?? "", /read-back verified/i);
      const afterOc = JSON.parse(readFileSync(ocCfg, "utf8")) as { theme: string; mcp: Record<string, unknown> };
      assert.equal(afterOc.theme, "dark");
      assert.equal("agentcarry" in afterOc.mcp, false);
      assert.ok("other" in afterOc.mcp);
      assert.equal(statSync(ocCfg).mode & 0o777, 0o600);

      // OpenCode JSONC file fails closed untouched (M9).
      const ocJsonc = '{\n  // user comment\n  "mcp": { "agentcarry": { "command": ["ac", "mcp"] } }\n}\n';
      writeFileSync(ocCfg, ocJsonc, "utf8");
      const ocJsoncRes = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeGlobal: true,
        globalWriteApproved: true,
        hosts: ["opencode"],
      });
      assert.equal(
        ocJsoncRes.outcomes.find((o) => o.id === "host-opencode-global-mcp")?.outcome,
        "manual_required",
      );
      assert.equal(readFileSync(ocCfg, "utf8"), ocJsonc);

      // OpenCode symlinked config fails closed untouched (H-05).
      const realOcOutside = join(statesDir, "outside-opencode.json");
      writeFileSync(
        realOcOutside,
        JSON.stringify({ mcp: { agentcarry: { command: ["ac", "mcp"] } } }),
        "utf8",
      );
      rmSync(ocCfg);
      symlinkSync(realOcOutside, ocCfg);
      const ocSymRes = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeGlobal: true,
        globalWriteApproved: true,
        hosts: ["opencode"],
      });
      assert.equal(
        ocSymRes.outcomes.find((o) => o.id === "host-opencode-global-mcp")?.outcome,
        "manual_required",
      );
      assert.match(readFileSync(realOcOutside, "utf8"), /agentcarry/);

      // 4. Doctor symlink shadowing fix (M-06): leading symlink pointing to real file MUST NOT shadow the regular file!
      const bleedReal = join(fakeHome, "real-global-AGENTS.md");
      const bleedSym = join(fakeHome, "sym-global-AGENTS.md");
      const repoBase = repo.split("/").pop()!;
      writeFileSync(bleedReal, `# Global\nHardcoded repo mention: ${repoBase}\n`, "utf8");
      symlinkSync(bleedReal, bleedSym);
      const docReport = runDoctor({
        cwd: repo,
        homeDir: fakeAcHome,
        globalConfigPaths: [bleedSym, bleedReal],
      });
      const doc01 = docReport.findings.filter((f) => f.ruleId === "DOC-01");
      assert.equal(doc01.length, 1, "Regular global config must still be scanned after skipped symlink");
      assert.equal(doc01[0]!.path, bleedReal);

      // Direct sanity check that low-level host write primitives are NOT publicly exported (closes R2-B2).
      assert.equal("applyNativeHostMcpAdd" in adaptersBarrel, false);
      assert.equal("applyNativeHostMcpRemove" in adaptersBarrel, false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
      rmSync(statesDir, { recursive: true, force: true });
    }
  });

  it("closes Round-2 counterexamples: R2-B1 parsers, R2-H1 live drift/binding, R2-H2 env redirect, R2-H3 decimal/hook empty group, R2-H4 markdown roundtrip, R2-H7 secret cwd, R2-H8 scoped uninstall", { skip: process.platform === "win32" }, () => {
    // 1. R2-B1 strict text/JSON parser counterexamples (incl. Round-3 Astra probes) & transport wrapper golden fixture.
    assert.equal(inspectTextMcpList("agentcarry otherac mcp\n", "ac"), "conflict");
    assert.equal(inspectTextMcpList("agentcarry ac mcp --custom\n", "ac"), "conflict");
    assert.equal(inspectTextMcpList("agentcarry wrapper ac mcp\n", "ac"), "conflict");
    assert.equal(inspectTextMcpList("other agentcarry mcp\n", "ac"), "conflict");
    assert.equal(inspectTextMcpList("agentcarry mcp\n", "ac"), "conflict");
    assert.equal(inspectTextMcpList("agentcarry ac mcp [custom]\n", "ac"), "conflict");
    assert.equal(inspectTextMcpList("Error: daemon offline\n", "ac"), "unavailable");
    assert.equal(inspectJsonMcpList("[{}]", "ac"), null);
    assert.equal(inspectJsonMcpList('["foo"]', "ac"), null);
    assert.equal(
      inspectJsonMcpList('[{"name":"agentcarry","command":"other","command":"ac","args":["mcp"]}]', "ac"),
      null,
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify([{ name: "agentcarry", command: "ac", args: ["mcp"], env_vars: ["DEMO"] }]),
        "ac",
      ),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify([{ name: "agentcarry", command: "other", transport: { command: "ac", args: ["mcp"] } }]),
        "ac",
      ),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify({ mcpServers: { agentcarry: { command: ["ac", "mcp"], args: ["--extra"] } } }),
        "ac",
      ),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify({ mcpServers: { agentcarry: { command: ["ac", "mcp"], args: [] } } }),
        "ac",
      ),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify({ mcpServers: { agentcarry: { command: "ac", args: ["mcp"], env: [] } } }),
        "ac",
      ),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify({ mcpServers: { agentcarry: { command: "ac", args: ["mcp"], env: { A: "1" } } } }),
        "ac",
      ),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify([{ name: "agentcarry", transport: { type: "stdio", command: "ac", args: ["mcp"] } }]),
        "ac",
      ),
      "already_configured",
    );
    // Round-4 R2-B1 probes: mutually exclusive containers, nested transport, contradictory name/id, custom timeout.
    const validEntry = { name: "agentcarry", command: "ac", args: ["mcp"] };
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify({ mcpServers: [validEntry], servers: [{ ...validEntry, command: "other" }] }),
        "ac",
      ),
      null,
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify([
          {
            name: "agentcarry",
            transport: { command: "ac", args: ["mcp"], transport: { command: "other" } },
          },
        ]),
        "ac",
      ),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(JSON.stringify([{ ...validEntry, id: "other" }]), "ac"),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(JSON.stringify([{ ...validEntry, tool_timeout_sec: 123 }]), "ac"),
      "conflict",
    );

    // 2. R2-H3 decimal/scientific JSON precision loss & Claude empty hook group preservation.
    for (const lossyNum of ["9007199254740993.0", "9007199254740993e0", "1e-999"]) {
      assert.equal(
        inspectMcpServersJsonMerge({
          existingContent: `{"n": ${lossyNum}, "mcpServers": {}}\n`,
          command: "ac",
          fileLabel: ".cursor/mcp.json",
        }).status,
        "manual_merge_required",
        `Lossy JSON number ${lossyNum} must fail closed`,
      );
    }
    const normalNums = inspectMcpServersJsonMerge({
      existingContent: '{"ratio": 0.5, "timeout": 30000, "mcpServers": {}}\n',
      command: "ac",
      fileLabel: ".cursor/mcp.json",
    });
    assert.equal(normalNums.status, "ready_to_merge");

    // Pre-existing empty Claude SessionStart group must survive merge -> uninstall!
    const emptyGroupOrig = `${JSON.stringify({ hooks: { SessionStart: [{ hooks: [] }] } }, null, 2)}\n`;
    const mergedEmptyGroup = inspectClaudeHookJsonMerge(emptyGroupOrig, "ac");
    assert.equal(mergedEmptyGroup.status, "ready_to_merge");
    if (mergedEmptyGroup.status === "ready_to_merge") {
      const uninstEmptyGroup = inspectClaudeHookJsonUninstall(mergedEmptyGroup.mergedContent, "ac");
      assert.equal(uninstEmptyGroup.status, "ready_to_uninstall");
      if (uninstEmptyGroup.status === "ready_to_uninstall") {
        assert.equal(uninstEmptyGroup.removeFile, false);
        assert.equal(uninstEmptyGroup.nextContent, emptyGroupOrig);
      }
    }
    // Default matcher:"" entry created by renderClaudeCodeHookConfig uninstalls cleanly to removeFile: true.
    const defaultMatcherClaude = JSON.stringify(
      { hooks: { SessionStart: [{ matcher: "", hooks: [{ type: "command", command: "ac hook claude-session-start" }] }] } },
      null,
      2,
    );
    const uninstDefaultMatcher = inspectClaudeHookJsonUninstall(defaultMatcherClaude, "ac");
    assert.equal(uninstDefaultMatcher.status, "ready_to_uninstall");
    if (uninstDefaultMatcher.status === "ready_to_uninstall") {
      assert.equal(uninstDefaultMatcher.removeFile, true);
    }

    // 3. R2-H4 Markdown unclosed fence, no-trailing-newline fail-closed, paired suffix preservation, mixed EOL, 3 trailing newlines, whitespace-only original.
    assert.equal(inspectAgentsMdMerge("# Doc\n```md\nunclosed fence\n").status, "manual_merge_required");
    assert.equal(inspectAgentsMdUninstall("# Doc\n```md\nunclosed fence\n").status, "manual_required");
    assert.equal(inspectAgentsMdMerge("# A").status, "manual_merge_required");
    assert.equal(inspectAgentsMdMerge("   ").status, "manual_merge_required");
    const mergedForSuffix = inspectAgentsMdMerge("# A\n");
    assert.equal(mergedForSuffix.status, "ready_to_merge");
    if (mergedForSuffix.status === "ready_to_merge") {
      const uNoBlank = inspectAgentsMdUninstall(`${mergedForSuffix.mergedContent}after\n`);
      const uWithBlank = inspectAgentsMdUninstall(`${mergedForSuffix.mergedContent}\nafter\n`);
      assert.equal(uNoBlank.status, "ready_to_uninstall");
      assert.equal(uWithBlank.status, "ready_to_uninstall");
      if (uNoBlank.status === "ready_to_uninstall" && uWithBlank.status === "ready_to_uninstall") {
        assert.equal(uNoBlank.nextContent, "# A\nafter\n");
        assert.equal(uWithBlank.nextContent, "# A\n\nafter\n");
      }
    }
    for (const sample of ["a\r\nb\n", "# A\n\n\n", "   \n"]) {
      const m = inspectAgentsMdMerge(sample);
      assert.equal(m.status, "ready_to_merge", `Expected merge for ${JSON.stringify(sample)}`);
      if (m.status === "ready_to_merge") {
        assert.equal(inspectAgentsMdMerge(m.mergedContent).status, "already_configured");
        const u = inspectAgentsMdUninstall(m.mergedContent);
        assert.equal(u.status, "ready_to_uninstall");
        if (u.status === "ready_to_uninstall") {
          assert.equal(u.removeFile, false);
          assert.equal(u.nextContent, sample);
        }
      }
    }

    // 4. R2-H7 Secret in nonexistent --cwd must exit 2 with zero echo in stdout/stderr!
    const secretSample = "sk-ant-api03-TESTSECRETVALUE1234567890ABCDEF";
    let sOut = "";
    let sErr = "";
    const secretCwdCode = runCli(["setup", "--cwd", `/tmp/${secretSample}`, "--json"], {
      stdout: (s) => (sOut += s),
      stderr: (s) => (sErr += s),
    });
    assert.equal(secretCwdCode, 2);
    assert.equal(sOut.includes(secretSample), false);
    assert.equal(sErr.includes(secretSample), false);

    // 5. R2-B1 non-zero [] stdout, R2-H1 live drift missing->conflict + binding mismatch, R2-H2 env redirect, R2-H8 scoped uninstall.
    const repo = createTempGitRepo("ac-setup-r2-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-r2home-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-r2achome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-r2bin-"));
    const statesDir = mkdtempSync(join(tmpdir(), "ac-setup-r2state-"));
    try {
      // Non-zero exit with stdout "[]" MUST be "unavailable", NEVER "missing" (R2-B1).
      const errJsonBin = join(fakeBin, "pi");
      writeFileSync(errJsonBin, `#!${process.execPath}\nconsole.log("[]");\nprocess.exit(1);\n`, {
        encoding: "utf8",
        mode: 0o755,
      });
      chmodSync(errJsonBin, 0o755);
      const errProbe = probeNativeHostMcp({
        hostId: "pi",
        binaryPath: errJsonBin,
        homeDir: fakeHome,
        command: "ac",
        env: createIsolatedTestEnv(fakeHome, fakeBin),
      });
      assert.equal(errProbe.state, "unavailable");

      // R2-H2: CODEX_HOME redirected outside homeDir/.codex OR whitespace-only ("  ") returns "unavailable".
      const codexState = join(statesDir, "codex.json");
      writeFakeHostCli(fakeBin, "codex", codexState, "json");
      const redirectProbe = probeNativeHostMcp({
        hostId: "codex-cli",
        binaryPath: join(fakeBin, "codex"),
        homeDir: fakeHome,
        command: "ac",
        env: { ...process.env, CODEX_HOME: join(statesDir, "elsewhere-codex") },
      });
      assert.equal(redirectProbe.state, "unavailable");
      const wsRedirectProbe = probeNativeHostMcp({
        hostId: "codex-cli",
        binaryPath: join(fakeBin, "codex"),
        homeDir: fakeHome,
        command: "ac",
        env: { ...process.env, CODEX_HOME: "  " },
      });
      assert.equal(wsRedirectProbe.state, "unavailable");

      // R2-H1: preview sees missing, then binary inode swap OR conflicting entry appears before applySetup -> aborted!
      const previewMissing = inspectSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        hosts: ["codex-cli"],
      });
      assert.equal(
        previewMissing.actions.find((a) => a.id === "host-codex-cli-global-mcp")?.status,
        "ready_to_apply",
      );
      // Missing planBinding throws APPROVED_PLAN_MISMATCH (R2-H1 / R3-L4)!
      const { planBinding: _omittedBinding, ...unboundPlan } = previewMissing;
      assert.throws(
        () =>
          applySetup({
            cwd: repo,
            homeDir: fakeHome,
            agentCarryHomeDir: fakeAcHome,
            pathEnv: fakeBin,
            env: createIsolatedTestEnv(fakeHome, fakeBin),
            includeGlobal: true,
            globalWriteApproved: true,
            approvedPlan: unboundPlan,
          }),
        /APPROVED_PLAN_MISMATCH/,
      );
      // Stripping nativeBinaryIdentity from approvedPlan action MUST fail closed with ZERO calls (R2-H1 Round-4 + H2-02)!
      const strippedActionPlan = {
        ...previewMissing,
        actions: previewMissing.actions.map((a) => {
          const { nativeBinaryIdentity: _drop, ...rest } = a;
          return rest;
        }),
      };
      assert.throws(
        () =>
          applySetup({
            cwd: repo,
            homeDir: fakeHome,
            agentCarryHomeDir: fakeAcHome,
            pathEnv: fakeBin,
            env: createIsolatedTestEnv(fakeHome, fakeBin),
            includeInit: false,
            includeSkill: false,
            includeGlobal: true,
            probeGlobalHosts: true,
            globalWriteApproved: true,
            approvedPlan: strippedActionPlan,
            hosts: ["codex-cli"],
          }),
        /APPROVED_PLAN_MISMATCH/,
      );
      // Binary inode swap at the same path between preview and apply MUST abort with ZERO calls to binary B (R2-H1)!
      const binBMarker = join(statesDir, "bin-b-called");
      const codexBinPath = join(fakeBin, "codex");
      const savedCodexScript = readFileSync(codexBinPath, "utf8");
      rmSync(codexBinPath);
      writeFileSync(
        codexBinPath,
        `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(binBMarker)}, "ran");\nconsole.log("[]");\n`,
        { encoding: "utf8", mode: 0o755 },
      );
      chmodSync(codexBinPath, 0o755);
      const swapRes = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        globalWriteApproved: true,
        approvedPlan: previewMissing,
        hosts: ["codex-cli"],
      });
      assert.equal(
        swapRes.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "failed",
      );
      assert.equal(existsSync(binBMarker), false, "Swapped binary B must NEVER be invoked");
      // In-place overwrite keeping the EXACT SAME inode (and defending against ext4 inode reuse)
      // MUST also abort with ZERO calls to the overwritten binary!
      rmSync(codexBinPath);
      writeFileSync(codexBinPath, savedCodexScript, { encoding: "utf8", mode: 0o755 });
      chmodSync(codexBinPath, 0o755);
      const previewInPlace = inspectSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        hosts: ["codex-cli"],
      });
      const inPlaceMarker = join(statesDir, "bin-inplace-called");
      writeFileSync(
        codexBinPath,
        `#!${process.execPath}\nrequire("node:fs").writeFileSync(${JSON.stringify(inPlaceMarker)}, "ran");\nconsole.log("[]");\n`,
        { encoding: "utf8", mode: 0o755 },
      );
      chmodSync(codexBinPath, 0o755);
      const inPlaceRes = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        globalWriteApproved: true,
        approvedPlan: previewInPlace,
        hosts: ["codex-cli"],
      });
      assert.equal(
        inPlaceRes.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "failed",
      );
      assert.equal(existsSync(inPlaceMarker), false, "In-place overwritten binary must NEVER be invoked");
      // Restore fake codex CLI and re-preview for drift test.
      rmSync(codexBinPath);
      writeFileSync(codexBinPath, savedCodexScript, { encoding: "utf8", mode: 0o755 });
      chmodSync(codexBinPath, 0o755);
      const previewForDrift = inspectSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        hosts: ["codex-cli"],
      });
      // Plan binding mismatch (different command) throws APPROVED_PLAN_MISMATCH!
      assert.throws(
        () =>
          applySetup({
            cwd: repo,
            homeDir: fakeHome,
            agentCarryHomeDir: fakeAcHome,
            pathEnv: fakeBin,
            env: createIsolatedTestEnv(fakeHome, fakeBin),
            command: "other-ac",
            includeGlobal: true,
            globalWriteApproved: true,
            approvedPlan: previewForDrift,
          }),
        /APPROVED_PLAN_MISMATCH/,
      );
      // Now drift codex state to a conflicting custom entry before apply!
      writeFileSync(
        codexState,
        JSON.stringify({ servers: { agentcarry: { command: "custom-tool", args: ["serve"] } }, calls: [] }),
        "utf8",
      );
      const driftApply = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
        globalWriteApproved: true,
        approvedPlan: previewForDrift,
        hosts: ["codex-cli"],
      });
      assert.equal(
        driftApply.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "failed",
      );
      const codexAfterDrift = JSON.parse(readFileSync(codexState, "utf8")) as {
        calls: string[][];
        servers: { agentcarry: { command: string } };
      };
      assert.equal(codexAfterDrift.calls.some((c) => c[1] === "add"), false);
      assert.equal(codexAfterDrift.servers.agentcarry.command, "custom-tool");

      // R2-H8: `--uninstall --host cursor` touches ONLY .cursor/mcp.json; leaves Claude, Gemini, and AGENTS.md untouched (same bytes + inode)!
      applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        includeInit: false,
        includeSkill: false,
        hosts: ["claude-code", "cursor", "gemini-cli"],
      });
      const claudePath = join(repo, ".claude", "settings.local.json");
      const geminiPath = join(repo, ".gemini", "settings.json");
      const agentsPath = join(repo, "AGENTS.md");
      const cursorPath = join(repo, ".cursor", "mcp.json");
      const claudeIno = statSync(claudePath).ino;
      const geminiIno = statSync(geminiPath).ino;
      const agentsIno = statSync(agentsPath).ino;
      const claudeBytes = readFileSync(claudePath, "utf8");
      const geminiBytes = readFileSync(geminiPath, "utf8");
      const agentsBytes = readFileSync(agentsPath, "utf8");

      const scopedUninst = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        hosts: ["cursor"],
      });
      assert.equal(scopedUninst.failedCount, 0);
      assert.equal(scopedUninst.removedCount, 2); // .cursor/mcp.json + .cursor/rules/agentcarry.mdc
      assert.equal(existsSync(cursorPath), false);
      assert.equal(existsSync(join(repo, ".cursor", "rules", "agentcarry.mdc")), false);
      assert.equal(statSync(claudePath).ino, claudeIno);
      assert.equal(statSync(geminiPath).ino, geminiIno);
      assert.equal(statSync(agentsPath).ino, agentsIno);
      assert.equal(readFileSync(claudePath, "utf8"), claudeBytes);
      assert.equal(readFileSync(geminiPath, "utf8"), geminiBytes);
      assert.equal(readFileSync(agentsPath, "utf8"), agentsBytes);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
      rmSync(statesDir, { recursive: true, force: true });
    }
  });

  it("recognizes real-world codex/agy/opencode/pi MCP list outputs while preserving strict conflict guards", () => {
    // 1. Real `codex mcp list --json` default null/empty fields pass; non-null customized fields still fail closed.
    const realCodexList = JSON.stringify([
      {
        name: "agentcarry",
        enabled: true,
        disabled_reason: null,
        transport: {
          type: "stdio",
          command: "ac",
          args: ["mcp"],
          env: null,
          env_vars: [],
          cwd: null,
        },
        startup_timeout_sec: null,
        tool_timeout_sec: null,
        auth_status: "unsupported",
      },
    ]);
    assert.equal(inspectJsonMcpList(realCodexList, "ac"), "already_configured");
    assert.equal(
      inspectJsonMcpList(realCodexList.replace('"tool_timeout_sec":null', '"tool_timeout_sec":123'), "ac"),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(realCodexList.replace('"startup_timeout_sec":null', '"startup_timeout_sec":30'), "ac"),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(realCodexList.replace('"cwd":null', '"cwd":"/tmp"'), "ac"),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(realCodexList.replace('"disabled_reason":null', '"disabled_reason":"manual"'), "ac"),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(realCodexList.replace('"auth_status":"unsupported"', '"auth_status":"oauth"'), "ac"),
      "conflict",
    );

    // 2. Real `agy mcp list` 5-column table row passes; wrapper/extra tokens still fail closed.
    assert.equal(
      inspectTextMcpList(
        "NAME        TYPE   STATUS   COMMAND/URL\nagentcarry  stdio  enabled  ac mcp\n",
        "ac",
      ),
      "already_configured",
    );
    assert.equal(
      inspectTextMcpList("agentcarry  stdio  enabled  ac mcp --extra\n", "ac"),
      "conflict",
    );
    assert.equal(
      inspectTextMcpList("agentcarry  stdio  wrapper  ac mcp\n", "ac"),
      "conflict",
    );

    // 3. Real `pi mcp list --json` string transport + default metadata passes; custom exposure/scope/transport fails closed.
    const realPiList = JSON.stringify([
      {
        name: "agentcarry",
        scope: "global",
        source: "/tmp/example/.pi/agent/mcp.json",
        enabled: true,
        exposure: "codemode",
        transport: "ac mcp",
        state: "connected",
        tools: ["carry_prime", "carry_handoff_show"],
      },
    ]);
    assert.equal(inspectJsonMcpList(realPiList, "ac"), "already_configured");
    assert.equal(
      inspectJsonMcpList(realPiList.replace('"exposure":"codemode"', '"exposure":"direct"'), "ac"),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(realPiList.replace('"scope":"global"', '"scope":"project"'), "ac"),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(realPiList.replace('"transport":"ac mcp"', '"transport":"ac mcp --custom"'), "ac"),
      "conflict",
    );
    assert.equal(
      inspectJsonMcpList(
        JSON.stringify([{ name: "agentcarry", command: "other", transport: "ac mcp" }]),
        "ac",
      ),
      "conflict",
    );

    // 4. Real `opencode mcp list` leading status glyph (`✓ agentcarry  connected`) requires exact opencode.json corroboration.
    assert.equal(inspectTextMcpList("✓ agentcarry  connected\n", "ac"), "conflict");
    assert.equal(inspectTextMcpList("✓ agentcarry  custom-cmd mcp\n", "ac"), "conflict");

    // Fake POSIX `#!/bin/sh` binary probe runs on POSIX hosts; pure parser checks above still run on win32.
    if (process.platform !== "win32") {
      const fakeHome = mkdtempSync(join(tmpdir(), "ac-real-oc-home-"));
      const fakeBin = mkdtempSync(join(tmpdir(), "ac-real-oc-bin-"));
      try {
        const ocDir = join(fakeHome, ".config", "opencode");
        mkdirSync(ocDir, { recursive: true });
        const ocJsonPath = join(ocDir, "opencode.json");
        writeFileSync(
          ocJsonPath,
          `${JSON.stringify({ mcp: { servers: { agentcarry: { type: "local", command: ["ac", "mcp"] } } } }, null, 2)}\n`,
          "utf8",
        );
        const fakeOc = join(fakeBin, "opencode");
        writeFileSync(fakeOc, "#!/bin/sh\nprintf '✓ agentcarry  connected\\n'\n", "utf8");
        chmodSync(fakeOc, 0o755);

        const probeOk = probeNativeHostMcp({
          hostId: "opencode",
          binaryPath: fakeOc,
          homeDir: fakeHome,
          command: "ac",
          env: createIsolatedTestEnv(fakeHome, fakeBin),
        });
        assert.equal(probeOk.state, "already_configured");

        // Contradictory dual OpenCode definitions (both mcp.servers.agentcarry and mcp.agentcarry) must conflict.
        writeFileSync(
          ocJsonPath,
          `${JSON.stringify(
            {
              mcp: {
                agentcarry: { type: "local", command: ["other", "mcp"] },
                servers: { agentcarry: { type: "local", command: ["ac", "mcp"] } },
              },
            },
            null,
            2,
          )}\n`,
          "utf8",
        );
        const probeDual = probeNativeHostMcp({
          hostId: "opencode",
          binaryPath: fakeOc,
          homeDir: fakeHome,
          command: "ac",
          env: createIsolatedTestEnv(fakeHome, fakeBin),
        });
        assert.equal(probeDual.state, "conflict");
      } finally {
        rmSync(fakeHome, { recursive: true, force: true });
        rmSync(fakeBin, { recursive: true, force: true });
      }
    }
  });

  it("does not auto-create .gemini/settings.json when only ~/.gemini/settings.json exists without gemini binary", () => {
    const repo = createTempGitRepo("ac-setup-gemini-noise-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-gemini-home-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-gemini-achome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-gemini-bin-"));
    try {
      mkdirSync(join(fakeHome, ".gemini"), { recursive: true });
      writeFileSync(join(fakeHome, ".gemini", "settings.json"), "{}\n", "utf8");

      const implicitInspect = inspectSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
      });
      const implicitGemini = implicitInspect.actions.find((a) => a.id === "host-gemini-mcp");
      assert.equal(implicitGemini?.status, "manual_only");

      // Explicit --host gemini-cli still creates .gemini/settings.json as ready_to_apply.
      const explicitInspect = inspectSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        hosts: ["gemini-cli"],
      });
      const explicitGemini = explicitInspect.actions.find((a) => a.id === "host-gemini-mcp");
      assert.equal(explicitGemini?.status, "ready_to_apply");

      // Presence of real `gemini` binary also plans ready_to_apply.
      const fakeGeminiBin = join(fakeBin, process.platform === "win32" ? "gemini.cmd" : "gemini");
      writeFileSync(fakeGeminiBin, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\n", "utf8");
      if (process.platform !== "win32") {
        chmodSync(fakeGeminiBin, 0o755);
      }
      const binInspect = inspectSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
      });
      const binGemini = binInspect.actions.find((a) => a.id === "host-gemini-mcp");
      assert.equal(binGemini?.status, "ready_to_apply");
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
    }
  });

  it("distinguishes Copilot tool policies from Pi runtime inventories and rejects relative home overrides", () => {
    const home = mkdtempSync(join(tmpdir(), "ac-native-home-"));
    try {
      for (const tools of [[], ["carry_prime"], ["*", "carry_prime"]]) {
        const listing = JSON.stringify({ mcpServers: { agentcarry: { command: "ac", args: ["mcp"], tools } } });
        assert.equal(inspectJsonMcpList(listing, "ac", "github-copilot"), "conflict");
        assert.equal(inspectJsonMcpList(listing, "ac", "pi"), "already_configured");
      }
      const claudeDir = join(home, ".claude");
      assert.equal(adaptersBarrel.resolveHostConfigPathHint("claude-code", home, {}), join(home, ".claude.json"));
      assert.equal(
        adaptersBarrel.resolveHostConfigPathHint("claude-code", home, { CLAUDE_CONFIG_DIR: claudeDir }),
        join(claudeDir, ".claude.json"),
      );
      const customDir = join(home, "private-profile");
      const hint = adaptersBarrel.resolveHostConfigPathHint("claude-code", home, { CLAUDE_CONFIG_DIR: customDir });
      assert.match(hint, /CLAUDE_CONFIG_DIR.*disabled/);
      assert.equal(hint.includes(customDir), false);
      for (const [hostId, variable, expected] of [
        ["claude-code", "CLAUDE_CONFIG_DIR", claudeDir],
        ["gemini-cli", "GEMINI_CLI_HOME", home],
        ["github-copilot", "COPILOT_HOME", join(home, ".copilot")],
        ["grok-build", "GROK_HOME", join(home, ".grok")],
      ] as const) {
        const override = relative(process.cwd(), expected);
        const probe = probeNativeHostMcp({
          hostId, binaryPath: join(home, "not-a-host"), homeDir: home, command: "ac",
          env: { [variable]: isAbsolute(override) ? "." : override },
        });
        assert.equal(probe.state, "unavailable");
        assert.ok(probe.detail.includes(variable), probe.detail);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("preserves limited Copilot registrations even when list omits tools, disagrees or fails", { skip: process.platform === "win32" }, () => {
    const home = mkdtempSync(join(tmpdir(), "ac-copilot-policy-"));
    try {
      const config = join(home, ".copilot", "mcp-config.json");
      mkdirSync(join(home, ".copilot"));
      const calls = join(home, "mutations");
      writeFileSync(join(home, "copilot"), `#!/bin/sh
if [ "$2" = list ]; then
  printf '%s\\n' "$LIST"
  exit "$STATUS"
fi
printf '%s\\n' "$2" >> "$HOME/mutations"
`, { mode: 0o755 });
      const server = { type: "local", command: "ac", args: ["mcp"] };
      const list = JSON.stringify({ mcpServers: { agentcarry: server } });
      const options = {
        cwd: home, homeDir: home, pathEnv: home, agentCarryHomeDir: join(home, "ac-home"),
        includeInit: false, includeSkill: false, includeGlobal: true, globalWriteApproved: true,
        hosts: ["github-copilot"] as const,
      };
      for (const [tools, output, status] of [
        [["carry_prime"], list, 0],
        [[], list, 0],
        [undefined, list, 0],
        [["carry_prime"], "[]", 1],
        [["*"], "[]", 0],
        [["*"], JSON.stringify({ mcpServers: { agentcarry: { ...server, tools: ["carry_prime"] } } }), 0],
      ] as const) {
        const original = JSON.stringify({ mcpServers: { agentcarry: { ...server, tools } } });
        writeFileSync(config, original);
        const env = { LIST: output, STATUS: String(status) };
        const probe = probeNativeHostMcp({
          hostId: "github-copilot", binaryPath: join(home, "copilot"), homeDir: home, command: "ac", env,
        });
        assert.equal(probe.state, tools?.[0] === "*" && output === "[]" ? "unavailable" : "conflict");
        const apply = applySetup({ ...options, env });
        const remove = uninstallSetup({ ...options, env });
        const id = "host-github-copilot-global-mcp";
        assert.equal(apply.outcomes.find(o => o.id === id)?.outcome, "manual_required");
        assert.equal(remove.outcomes.find(o => o.id === id)?.outcome, "manual_required");
        assert.equal(readFileSync(config, "utf8"), original);
        assert.equal(existsSync(calls), false);
      }
      const allowed = inspectSetup({ ...options, env: { LIST: list, STATUS: "0" } });
      assert.equal(allowed.actions.find(a => a.id === "host-github-copilot-global-mcp")?.status, "already_configured");
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("does not count a zero-exit no-op add or remove as success and never retries the mutation", { skip: process.platform === "win32" }, () => {
    const home = realpathSync(mkdtempSync(join(tmpdir(), "ac-native-postcheck-")));
    try {
      const config = join(home, ".copilot", "mcp-config.json");
      mkdirSync(join(home, ".copilot"));
      const calls = join(home, "calls");
      const present = JSON.stringify({ mcpServers: { agentcarry: { command: "ac", args: ["mcp"], tools: ["*"] } } });
      writeFileSync(join(home, "copilot"), `#!/bin/sh
[ "$PWD" = "$HOME" ] && [ "$COPILOT_HOME" = "$HOME/.copilot" ] || exit 3
if [ "$2" = list ]; then
  if [ -f "$HOME/calls" ]; then
    printf '%s\\n' "$AFTER"
  else
    printf '%s\\n' "$BEFORE"
  fi
else
  printf '%s\\n' "$2" >> "$HOME/calls"
fi
`, { mode: 0o755 });
      const options = {
        cwd: home, homeDir: home, pathEnv: home, agentCarryHomeDir: join(home, "ac-home"),
        includeInit: false, includeSkill: false, includeGlobal: true, globalWriteApproved: true,
        hosts: ["github-copilot"] as const,
      };
      for (const after of ["[]", present, "invalid"]) {
        const env = { COPILOT_HOME: join(home, ".copilot"), BEFORE: "[]", AFTER: after };
        const add = applySetup({ ...options, env });
        assert.equal(readFileSync(calls, "utf8"), "add\n");
        assert.equal(existsSync(config), false);
        assert.equal(add.appliedCount, 0);
        assert.equal(add.failedCount, 1);
        assert.match(add.outcomes.find(o => o.outcome === "failed")!.detail, /read-back/);
        rmSync(calls);
        writeFileSync(config, present);
        const remove = uninstallSetup({ ...options, env: { ...env, BEFORE: present } });
        assert.equal(readFileSync(calls, "utf8"), "remove\n");
        assert.equal(readFileSync(config, "utf8"), present);
        assert.equal(remove.removedCount, 0);
        assert.equal(remove.failedCount, 1);
        assert.match(remove.outcomes.find(o => o.outcome === "failed")!.detail, /read-back/);
        rmSync(config);
        rmSync(calls);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("does not authorize Grok mutations from diagnostics or mixed list output", { skip: process.platform === "win32" }, () => {
    const home = mkdtempSync(join(tmpdir(), "ac-grok-list-"));
    try {
      const binaryPath = join(home, "grok");
      writeFileSync(binaryPath, `#!/bin/sh
if [ "$2" = list ]; then printf '%s\\n' "$LIST"; else echo "$2" >> "$HOME/mutations"; fi
`, { mode: 0o755 });
      const options = {
        cwd: home, homeDir: home, pathEnv: home, agentCarryHomeDir: join(home, "ac-home"),
        includeInit: false, includeSkill: false, includeGlobal: true, globalWriteApproved: true,
        hosts: ["grok-build"] as const,
      };
      for (const LIST of ["", "Key: value", "Warning: failed to read MCP config", "No servers available due to failure",
        "Warning: unreadable\nNo MCP servers configured."]) {
        const env = { LIST };
        assert.equal(probeNativeHostMcp({ hostId: "grok-build", binaryPath, homeDir: home, command: "ac", env }).state, "unavailable");
        for (const result of [applySetup({ ...options, env }), uninstallSetup({ ...options, env })]) {
          assert.equal(result.outcomes.find(o => o.id === "host-grok-build-global-mcp")?.outcome, "manual_required");
        }
        assert.equal(existsSync(join(home, "mutations")), false);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("rejects a Claude target change after preview without invoking add", { skip: process.platform === "win32" }, () => {
    const home = mkdtempSync(join(tmpdir(), "ac-claude-drift-"));
    try {
      writeFileSync(join(home, "claude"), `#!/bin/sh
if [ "$2" = list ]; then echo 'No MCP servers configured.'; else echo "$2" >> "$HOME/mutations"; fi
`, { mode: 0o755 });
      const options = {
        cwd: home, homeDir: home, pathEnv: home, agentCarryHomeDir: join(home, "ac-home"),
        includeInit: false, includeSkill: false, includeGlobal: true, probeGlobalHosts: true,
        hosts: ["claude-code"] as const, env: {},
      };
      const approvedPlan = inspectSetup(options);
      const result = applySetup({ ...options, approvedPlan, globalWriteApproved: true,
        env: { CLAUDE_CONFIG_DIR: join(home, ".claude") } });
      assert.match(result.outcomes.find(o => o.outcome === "failed")!.detail, /configuration path changed/);
      assert.equal(existsSync(join(home, "mutations")), false);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("confirms Pi add and remove against the persisted server map", { skip: process.platform === "win32" }, () => {
    const home = mkdtempSync(join(tmpdir(), "ac-pi-roundtrip-"));
    try {
      writeFakeHostCli(home, "pi", join(home, "state.json"), "json");
      const config = join(home, ".pi", "agent", "mcp.json");
      const options = {
        cwd: home, homeDir: home, pathEnv: home, agentCarryHomeDir: join(home, "ac-home"),
        includeInit: false, includeSkill: false, includeGlobal: true, globalWriteApproved: true,
        hosts: ["pi"] as const, env: {},
      };
      assert.equal(applySetup(options).appliedCount, 1);
      assert.deepEqual(JSON.parse(readFileSync(config, "utf8")).mcpServers.agentcarry, { command: "ac", args: ["mcp"] });
      assert.equal(uninstallSetup(options).removedCount, 1);
      assert.deepEqual(JSON.parse(readFileSync(config, "utf8")).mcpServers, {});
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("downgrades grok-build to probe-only manual hints and never invokes grok mcp add or remove", { skip: process.platform === "win32" }, () => {
    const home = mkdtempSync(join(tmpdir(), "ac-grok-probe-only-"));
    const repo = createTempGitRepo("ac-grok-probe-only-repo-");
    try {
      const marker = join(home, "mutations");
      const writeBinary = (listText: string): void => {
        writeFileSync(
          join(home, "grok"),
          `#!/bin/sh
if [ "$2" = list ]; then
  printf '%s\\n' ${JSON.stringify(listText)}
else
  printf '%s\\n' "$2" >> ${JSON.stringify(marker)}
fi
`,
          { mode: 0o755 },
        );
        chmodSync(join(home, "grok"), 0o755);
      };
      writeBinary("  agentcarry: ac mcp");
      const options = {
        cwd: repo,
        homeDir: home,
        pathEnv: home,
        agentCarryHomeDir: join(home, "ac-home"),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        globalWriteApproved: true,
        hosts: ["grok-build"] as const,
        env: {},
      };
      assert.equal(
        probeNativeHostMcp({
          hostId: "grok-build",
          binaryPath: join(home, "grok"),
          homeDir: home,
          command: "ac",
          env: {},
        }).state,
        "already_configured",
      );
      const inspect = inspectSetup({ ...options, probeGlobalHosts: true });
      const action = inspect.actions.find((a) => a.id === "host-grok-build-global-mcp");
      assert.equal(action?.status, "manual_only");
      assert.match(action?.manualCommand ?? "", /grok mcp remove/);
      assert.equal(
        applySetup(options).outcomes.find((o) => o.id === "host-grok-build-global-mcp")?.outcome,
        "manual_required",
      );
      const uninstalled = uninstallSetup(options);
      const uninstalledOutcome = uninstalled.outcomes.find(
        (o) => o.id === "host-grok-build-global-mcp",
      );
      assert.equal(uninstalledOutcome?.outcome, "manual_required");
      assert.match(uninstalledOutcome?.manualCommand ?? "", /grok mcp remove/);
      assert.equal(existsSync(marker), false);

      writeBinary("No MCP servers configured.");
      const missingInspect = inspectSetup({ ...options, probeGlobalHosts: true });
      const missingAction = missingInspect.actions.find(
        (a) => a.id === "host-grok-build-global-mcp",
      );
      assert.equal(missingAction?.status, "manual_only");
      assert.match(missingAction?.manualCommand ?? "", /grok mcp add/);
      assert.equal(
        applySetup(options).outcomes.find((o) => o.id === "host-grok-build-global-mcp")?.outcome,
        "manual_required",
      );
      assert.equal(existsSync(marker), false);

      const prevPath = process.env.PATH;
      process.env.PATH = home;
      try {
        for (const flag of ["--apply", "--uninstall"]) {
          let out = "";
          let err = "";
          let confirmedDetails: readonly string[] = [];
          const code = runCli(
            [
              "setup",
              "--cwd",
              repo,
              "--home",
              join(home, "ac-home"),
              "--host",
              "grok-build",
              "--no-skill",
              "--no-init",
              "--global",
              flag,
            ],
            {
              stdout: (s) => (out += s),
              stderr: (s) => (err += s),
              confirmHumanApproval: (req) => {
                confirmedDetails = req.details;
                return true;
              },
            },
          );
          assert.equal(code, 0, `${flag}: ${err} ${out}`);
          assert.match(out, /manual/i);
          if (flag === "--uninstall") {
            assert.equal(
              confirmedDetails.some((line) => line.includes("grok-build")),
              true,
              "expected preview details to name grok-build for --uninstall",
            );
          }
        }
      } finally {
        process.env.PATH = prevPath;
      }
      assert.equal(existsSync(marker), false);
    } finally {
      rmSync(home, { recursive: true, force: true });
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("does not remove a registration hidden from a text list, including Gemini in an untrusted directory", { skip: process.platform === "win32" }, () => {
    const home = mkdtempSync(join(tmpdir(), "ac-hidden-mcp-"));
    try {
      for (const [hostId, bin, dir, file] of [
        ["gemini-cli", "gemini", ".gemini", "settings.json"],
        ["antigravity", "agy", ".gemini/config", "mcp_config.json"],
        ["opencode", "opencode", ".config/opencode", "opencode.json"],
      ] as const) {
        const config = join(home, dir, file);
        mkdirSync(join(home, dir), { recursive: true });
        const key = hostId === "opencode" ? "mcp" : "mcpServers";
        const original = JSON.stringify({ [key]: { agentcarry: { command: "ac", args: ["mcp"] } } });
        writeFileSync(config, original);
        writeFileSync(join(home, bin), `#!/bin/sh
if [ "$2" = list ]; then
  printf 'No MCP servers configured.\\n'
else
  printf '%s\\n' "$2" >> "$HOME/mutations"
fi
`, { mode: 0o755 });
        const options = {
          cwd: home, homeDir: home, pathEnv: home, agentCarryHomeDir: join(home, "ac-home"),
          includeGlobal: true, includeSkill: false, includeInit: false, globalWriteApproved: true,
          hosts: [hostId], env: {},
        };
        const id = `host-${hostId}-global-mcp`;
        const add = applySetup(options);
        assert.equal(add.outcomes.find(o => o.id === id)?.outcome,
          hostId === "gemini-cli" ? "skipped_already_configured" : "manual_required");
        assert.equal(uninstallSetup(options).outcomes.find(o => o.id === id)?.outcome, "manual_required");
        assert.equal(readFileSync(config, "utf8"), original);
        assert.equal(existsSync(join(home, "mutations")), false);
      }
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("cleanly uninstalls fresh Claude Code hook and Cursor .mdc while preserving customized ones, and supports native global MCP for claude/gemini/copilot/grok", () => {
    const repo = createTempGitRepo("ac-setup-p0p1-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-p0p1-home-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-p0p1-achome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-p0p1-bin-"));
    try {
      // 1. P0 Bug #1 & #2: Fresh Claude Code hook (`matcher: "startup|resume|compact|clear|fork"`) and Cursor `.mdc` uninstall cleanly!
      const applied = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        includeSkill: false,
        hosts: ["claude-code", "cursor"],
      });
      assert.equal(applied.failedCount, 0);
      assert.equal(existsSync(join(repo, ".claude", "settings.local.json")), true);
      assert.equal(existsSync(join(repo, ".cursor", "mcp.json")), true);
      assert.equal(existsSync(join(repo, ".cursor", "rules", "agentcarry.mdc")), true);

      const uninstClaude = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        hosts: ["claude-code"],
      });
      assert.equal(uninstClaude.failedCount, 0);
      assert.equal(uninstClaude.manualCount, 0);
      assert.equal(uninstClaude.removedCount, 1);
      assert.equal(existsSync(join(repo, ".claude", "settings.local.json")), false);

      // Customized matcher in Claude hook must still fail closed to manual_required.
      const customClaudeHook = JSON.stringify(
        {
          hooks: {
            SessionStart: [
              { matcher: "startup", hooks: [{ type: "command", command: "ac hook claude-session-start" }] },
            ],
          },
        },
        null,
        2,
      );
      assert.equal(inspectClaudeHookJsonUninstall(customClaudeHook, "ac").status, "manual_required");

      // Customized Cursor `.mdc` must NOT be deleted on uninstall.
      const customMdc = `${readFileSync(join(repo, ".cursor", "rules", "agentcarry.mdc"), "utf8")}\nUser custom note.\n`;
      writeFileSync(join(repo, ".cursor", "rules", "agentcarry.mdc"), customMdc, "utf8");
      const uninstCursor = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        hosts: ["cursor"],
      });
      assert.equal(uninstCursor.failedCount, 0);
      assert.equal(uninstCursor.removedCount, 1); // .cursor/mcp.json removed
      assert.equal(uninstCursor.manualCount, 1); // customized .mdc preserved
      assert.equal(existsSync(join(repo, ".cursor", "mcp.json")), false);
      assert.equal(readFileSync(join(repo, ".cursor", "rules", "agentcarry.mdc"), "utf8"), customMdc);

      // 2. P1: Real-format native global MCP CLIs for claude-code, gemini-cli, github-copilot, grok-build
      if (process.platform === "win32") {
        return;
      }
      mkdirSync(join(fakeHome, ".claude"), { recursive: true });
      mkdirSync(join(fakeHome, ".gemini"), { recursive: true });
      mkdirSync(join(fakeHome, ".copilot"), { recursive: true });
      mkdirSync(join(fakeHome, ".grok"), { recursive: true });

      // Fake `claude` matching real `claude 2.1.348` output & `~/.claude.json` writes (pure POSIX sh builtins).
      const fakeClaude = join(fakeBin, "claude");
      writeFileSync(
        fakeClaude,
        `#!/bin/sh
if [ "$1" = "mcp" ] && [ "$2" = "list" ]; then
  line=""
  [ -f "$HOME/.claude.json" ] && IFS= read -r line < "$HOME/.claude.json"
  case "$line" in
    *agentcarry*) printf 'Checking MCP server health…\\n\\nagentcarry: ac mcp - - Not checked (folder not trusted)\\n' ;;
    *) printf 'No MCP servers configured.\\n' ;;
  esac
  exit 0
fi
if [ "$1" = "mcp" ] && [ "$2" = "add" ] && [ "$3" = "-s" ] && [ "$4" = "user" ] && [ "$5" = "agentcarry" ] && [ "$6" = "--" ] && [ "$7" = "ac" ] && [ "$8" = "mcp" ]; then
  printf '{"mcpServers":{"agentcarry":{"type":"stdio","command":"ac","args":["mcp"],"env":{}}}}\\n' > "$HOME/.claude.json"
  exit 0
fi
if [ "$1" = "mcp" ] && [ "$2" = "remove" ] && [ "$3" = "-s" ] && [ "$4" = "user" ] && [ "$5" = "agentcarry" ]; then
  printf '{"mcpServers":{}}\\n' > "$HOME/.claude.json"
  exit 0
fi
exit 1
`,
        "utf8",
      );
      chmodSync(fakeClaude, 0o755);

      // Fake `gemini` matching real `gemini 0.71.1` output & `~/.gemini/settings.json` writes.
      const fakeGemini = join(fakeBin, "gemini");
      writeFileSync(
        fakeGemini,
        `#!/bin/sh
if [ "$1" = "mcp" ] && [ "$2" = "list" ]; then
  line=""
  [ -f "$HOME/.gemini/settings.json" ] && IFS= read -r line < "$HOME/.gemini/settings.json"
  case "$line" in
    *agentcarry*) printf 'Configured MCP servers:\\n\\n○ agentcarry: ac mcp (stdio) - Disabled\\n' ;;
    *) printf 'No MCP servers configured.\\n' ;;
  esac
  exit 0
fi
if [ "$1" = "mcp" ] && [ "$2" = "add" ] && [ "$3" = "-s" ] && [ "$4" = "user" ] && [ "$5" = "agentcarry" ] && [ "$6" = "ac" ] && [ "$7" = "mcp" ]; then
  printf '{"mcpServers":{"agentcarry":{"command":"ac","args":["mcp"]}}}\\n' > "$HOME/.gemini/settings.json"
  exit 0
fi
if [ "$1" = "mcp" ] && [ "$2" = "remove" ] && [ "$3" = "-s" ] && [ "$4" = "user" ] && [ "$5" = "agentcarry" ]; then
  printf '{"mcpServers":{}}\\n' > "$HOME/.gemini/settings.json"
  exit 0
fi
exit 1
`,
        "utf8",
      );
      chmodSync(fakeGemini, 0o755);

      // Fake `copilot` matching real `copilot 1.0.127` JSON output & `~/.copilot/mcp-config.json`.
      const fakeCopilot = join(fakeBin, "copilot");
      writeFileSync(
        fakeCopilot,
        `#!/bin/sh
if [ "$1" = "mcp" ] && [ "$2" = "list" ] && [ "$3" = "--json" ]; then
  line=""
  [ -f "$HOME/.copilot/mcp-config.json" ] && IFS= read -r line < "$HOME/.copilot/mcp-config.json"
  case "$line" in
    *agentcarry*) printf '{"mcpServers":{"agentcarry":{"tools":["*"],"source":"user","command":"ac","args":["mcp"],"enabled":true}}}\\n' ;;
    *) printf '{"mcpServers":{}}\\n' ;;
  esac
  exit 0
fi
if [ "$1" = "mcp" ] && [ "$2" = "add" ] && [ "$3" = "agentcarry" ] && [ "$4" = "--" ] && [ "$5" = "ac" ] && [ "$6" = "mcp" ]; then
  printf '{"mcpServers":{"agentcarry":{"tools":["*"],"type":"local","command":"ac","args":["mcp"]}}}\\n' > "$HOME/.copilot/mcp-config.json"
  exit 0
fi
if [ "$1" = "mcp" ] && [ "$2" = "remove" ] && [ "$3" = "agentcarry" ]; then
  printf '{"mcpServers":{}}\\n' > "$HOME/.copilot/mcp-config.json"
  exit 0
fi
exit 1
`,
        "utf8",
      );
      chmodSync(fakeCopilot, 0o755);

      // Fake `grok` matching real `grok 1.0.112` output & `~/.grok/config.toml`.
      const fakeGrok = join(fakeBin, "grok");
      writeFileSync(
        fakeGrok,
        `#!/bin/sh
if [ "$1" = "mcp" ] && [ "$2" = "list" ]; then
  line=""
  [ -f "$HOME/.grok/config.toml" ] && IFS= read -r line < "$HOME/.grok/config.toml"
  case "$line" in
    *agentcarry*) printf '  agentcarry: ac mcp\\n' ;;
    *) printf 'No MCP servers configured.\\n' ;;
  esac
  exit 0
fi
if [ "$1" = "mcp" ] && [ "$2" = "add" ] && [ "$3" = "-s" ] && [ "$4" = "user" ] && [ "$5" = "agentcarry" ] && [ "$6" = "--" ] && [ "$7" = "ac" ] && [ "$8" = "mcp" ]; then
  printf 'add' > "$HOME/grok-mutated"
  printf '[mcp_servers.agentcarry]\\ncommand = "ac"\\nargs = ["mcp"]\\nenabled = true\\n' > "$HOME/.grok/config.toml"
  exit 0
fi
if [ "$1" = "mcp" ] && [ "$2" = "remove" ] && [ "$3" = "-s" ] && [ "$4" = "user" ] && [ "$5" = "agentcarry" ]; then
  printf 'remove' > "$HOME/grok-mutated"
  printf '' > "$HOME/.grok/config.toml"
  exit 0
fi
exit 1
`,
        "utf8",
      );
      chmodSync(fakeGrok, 0o755);

      const cleanEnv: NodeJS.ProcessEnv = { PATH: fakeBin, HOME: fakeHome };
      const fourHosts = ["claude-code", "gemini-cli", "github-copilot", "grok-build"] as const;

      // Redirect env guards must fail closed to unavailable for all 4 new hosts.
      assert.equal(
        probeNativeHostMcp({
          hostId: "claude-code",
          binaryPath: fakeClaude,
          homeDir: fakeHome,
          command: "ac",
          env: { ...cleanEnv, CLAUDE_CONFIG_DIR: "/tmp/redirect-claude" },
        }).state,
        "unavailable",
      );
      assert.equal(
        probeNativeHostMcp({
          hostId: "gemini-cli",
          binaryPath: fakeGemini,
          homeDir: fakeHome,
          command: "ac",
          env: { ...cleanEnv, GEMINI_CLI_HOME: "/tmp/redirect-gemini" },
        }).state,
        "unavailable",
      );
      assert.equal(
        probeNativeHostMcp({
          hostId: "github-copilot",
          binaryPath: fakeCopilot,
          homeDir: fakeHome,
          command: "ac",
          env: { ...cleanEnv, COPILOT_HOME: "/tmp/redirect-copilot" },
        }).state,
        "unavailable",
      );
      assert.equal(
        probeNativeHostMcp({
          hostId: "grok-build",
          binaryPath: fakeGrok,
          homeDir: fakeHome,
          command: "ac",
          env: { ...cleanEnv, GROK_HOME: "/tmp/redirect-grok" },
        }).state,
        "unavailable",
      );

      // Apply global MCP across all 4 new hosts.
      const globalApply = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: cleanEnv,
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        globalWriteApproved: true,
        hosts: fourHosts,
      });
      assert.equal(globalApply.failedCount, 0, JSON.stringify(globalApply.outcomes));
      for (const h of ["claude-code", "gemini-cli", "github-copilot"] as const) {
        const out = globalApply.outcomes.find((o) => o.id === `host-${h}-global-mcp`);
        assert.equal(out?.outcome, "applied", `Expected ${h} global MCP applied`);
      }
      assert.equal(
        globalApply.outcomes.find((o) => o.id === "host-grok-build-global-mcp")?.outcome,
        "manual_required",
      );
      assert.equal(existsSync(join(fakeHome, ".grok", "config.toml")), false);
      assert.equal(existsSync(join(fakeHome, "grok-mutated")), false);

      // Re-inspect must be idempotent for the 3 auto-writable hosts and manual_only for Grok.
      const reInspect = inspectSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: cleanEnv,
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        hosts: fourHosts,
      });
      for (const h of ["claude-code", "gemini-cli", "github-copilot"] as const) {
        const act = reInspect.actions.find((a) => a.id === `host-${h}-global-mcp`);
        assert.equal(act?.status, "already_configured", `Expected ${h} already_configured`);
      }
      assert.equal(
        reInspect.actions.find((a) => a.id === "host-grok-build-global-mcp")?.status,
        "manual_only",
      );

      // Uninstall global MCP for the 3 auto-writable hosts; Grok stays manual_required only.
      const globalUninst = uninstallSetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: cleanEnv,
        includeGlobal: true,
        globalWriteApproved: true,
        hosts: fourHosts,
      });
      assert.equal(globalUninst.failedCount, 0, JSON.stringify(globalUninst.outcomes));
      for (const h of ["claude-code", "gemini-cli", "github-copilot"] as const) {
        const out = globalUninst.outcomes.find((o) => o.id === `host-${h}-global-mcp`);
        assert.equal(out?.outcome, "removed", `Expected ${h} global MCP removed`);
      }
      const grokUninst = globalUninst.outcomes.find(
        (o) => o.id === "host-grok-build-global-mcp",
      );
      assert.equal(grokUninst?.outcome, "manual_required");
      assert.match(grokUninst?.manualCommand ?? "", /grok mcp remove/);
      assert.equal(existsSync(join(fakeHome, "grok-mutated")), false);
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
    }
  });

  it("binds global uninstall to an approvedPlan snapshot and rejects target drift or unapproved new hosts", { skip: process.platform === "win32" }, () => {
    const repo = createTempGitRepo("ac-setup-uninst-plan-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-setup-uninst-home-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-setup-uninst-achome-"));
    const fakeBin = mkdtempSync(join(tmpdir(), "ac-setup-uninst-bin-"));
    const statesDir = mkdtempSync(join(tmpdir(), "ac-setup-uninst-state-"));
    try {
      const codexState = join(statesDir, "codex.json");
      writeFakeHostCli(fakeBin, "codex", codexState, "json");
      const baseInspectOptions = {
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: fakeBin,
        env: createIsolatedTestEnv(fakeHome, fakeBin),
        includeInit: false,
        includeSkill: false,
        includeGlobal: true,
        probeGlobalHosts: true,
      };
      const applied = applySetup({
        ...baseInspectOptions,
        globalWriteApproved: true,
        hosts: ["codex-cli"],
      });
      assert.equal(
        applied.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "applied",
        JSON.stringify(applied.outcomes),
      );
      const preview = inspectSetup({ ...baseInspectOptions, planIntent: "uninstall" });
      const previewAction = preview.actions.find(
        (a) => a.id === "host-codex-cli-global-mcp",
      );
      assert.equal(previewAction?.status, "already_configured");
      assert.ok(previewAction?.nativeBinaryIdentity);

      const claudeState = join(statesDir, "claude.json");
      writeFakeHostCli(fakeBin, "claude", claudeState, "text");
      writeFileSync(
        claudeState,
        JSON.stringify({ servers: { agentcarry: { command: "ac", args: ["mcp"] } }, calls: [] }),
        "utf8",
      );
      const claudeConfig = join(fakeHome, ".claude.json");
      writeFileSync(
        claudeConfig,
        JSON.stringify({ mcpServers: { agentcarry: { command: "ac", args: ["mcp"] } } }),
        "utf8",
      );
      const uninstalled = uninstallSetup({
        ...baseInspectOptions,
        globalWriteApproved: true,
        approvedPlan: preview,
      });
      const claudeOutcome = uninstalled.outcomes.find(
        (o) => o.id === "host-claude-code-global-mcp",
      );
      assert.equal(claudeOutcome?.outcome, "failed");
      assert.match(claudeOutcome?.detail ?? "", /not an approved uninstall target/i);
      assert.equal(readFileSync(claudeConfig, "utf8").includes("agentcarry"), true);
      const claudeLog = JSON.parse(readFileSync(claudeState, "utf8")) as {
        calls: string[][];
      };
      assert.equal(claudeLog.calls.some((call) => call[1] === "remove"), false);
      assert.equal(
        uninstalled.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "removed",
      );

      const claudeState2 = join(statesDir, "claude2.json");
      writeFakeHostCli(fakeBin, "claude", claudeState2, "text");
      writeFileSync(
        claudeState2,
        JSON.stringify({ servers: { agentcarry: { command: "ac", args: ["mcp"] } }, calls: [] }),
        "utf8",
      );
      mkdirSync(join(fakeHome, ".claude"), { recursive: true });
      writeFileSync(
        join(fakeHome, ".claude.json"),
        JSON.stringify({ mcpServers: { agentcarry: { command: "ac", args: ["mcp"] } } }),
        "utf8",
      );
      const claudePreview = inspectSetup({
        ...baseInspectOptions,
        planIntent: "uninstall",
        hosts: ["claude-code"],
      });
      assert.equal(
        claudePreview.actions.find((a) => a.id === "host-claude-code-global-mcp")?.status,
        "already_configured",
      );
      const drifted = uninstallSetup({
        ...baseInspectOptions,
        env: createIsolatedTestEnv(fakeHome, fakeBin, {
          CLAUDE_CONFIG_DIR: join(fakeHome, ".claude"),
        }),
        globalWriteApproved: true,
        approvedPlan: claudePreview,
        hosts: ["claude-code"],
      });
      const driftOutcome = drifted.outcomes.find(
        (o) => o.id === "host-claude-code-global-mcp",
      );
      assert.equal(driftOutcome?.outcome, "failed");
      assert.match(driftOutcome?.detail ?? "", /configuration path changed/i);
      const claudeLog2 = JSON.parse(readFileSync(claudeState2, "utf8")) as {
        calls: string[][];
      };
      assert.equal(claudeLog2.calls.some((call) => call[1] === "remove"), false);
      assert.equal(readFileSync(claudeConfig, "utf8").includes("agentcarry"), true);

      // Coexisting unconfigured host present during preview must be skipped cleanly (not failed),
      // while a host that becomes configured AFTER preview approval must fail closed.
      const reAppliedCodex = applySetup({
        ...baseInspectOptions,
        globalWriteApproved: true,
        hosts: ["codex-cli"],
      });
      assert.equal(
        reAppliedCodex.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "applied",
      );
      const claudeEmptyMarker = join(statesDir, "claude-late-configured");
      const claudeRemoveMarker = join(statesDir, "claude-late-remove");
      writeFileSync(
        join(fakeBin, "claude"),
        `#!/bin/sh
if [ "$1" = "mcp" ] && [ "$2" = "list" ]; then
  if [ -f ${JSON.stringify(claudeEmptyMarker)} ]; then
    printf 'agentcarry: ac mcp\\n'
  else
    printf 'No MCP servers configured.\\n'
  fi
  exit 0
fi
if [ "$1" = "mcp" ] && [ "$2" = "remove" ]; then
  printf 'removed' > ${JSON.stringify(claudeRemoveMarker)}
  exit 0
fi
exit 1
`,
        { mode: 0o755 },
      );
      chmodSync(join(fakeBin, "claude"), 0o755);

      writeFileSync(claudeConfig, JSON.stringify({ mcpServers: {} }), "utf8");
      const mixedPreview = inspectSetup({
        ...baseInspectOptions,
        planIntent: "uninstall",
        hosts: ["codex-cli", "claude-code"],
      });
      assert.equal(
        mixedPreview.actions.find((a) => a.id === "host-codex-cli-global-mcp")?.status,
        "already_configured",
      );
      assert.equal(
        mixedPreview.actions.find((a) => a.id === "host-claude-code-global-mcp")?.status,
        "ready_to_apply",
      );
      const mixedUninst = uninstallSetup({
        ...baseInspectOptions,
        globalWriteApproved: true,
        approvedPlan: mixedPreview,
        hosts: ["codex-cli", "claude-code"],
      });
      assert.equal(mixedUninst.failedCount, 0, JSON.stringify(mixedUninst.outcomes));
      assert.equal(
        mixedUninst.outcomes.find((o) => o.id === "host-codex-cli-global-mcp")?.outcome,
        "removed",
      );
      assert.equal(
        mixedUninst.outcomes.find((o) => o.id === "host-claude-code-global-mcp")?.outcome,
        "skipped_not_present",
      );

      // Now mutate claude-code to look configured AFTER preview approval -> must fail closed without removing.
      writeFileSync(claudeEmptyMarker, "configured", "utf8");
      writeFileSync(
        claudeConfig,
        JSON.stringify({ mcpServers: { agentcarry: { command: "ac", args: ["mcp"] } } }),
        "utf8",
      );
      const lateConfigured = uninstallSetup({
        ...baseInspectOptions,
        globalWriteApproved: true,
        approvedPlan: mixedPreview,
        hosts: ["codex-cli", "claude-code"],
      });
      const claudeLateOutcome = lateConfigured.outcomes.find(
        (o) => o.id === "host-claude-code-global-mcp",
      );
      assert.equal(claudeLateOutcome?.outcome, "failed");
      assert.match(claudeLateOutcome?.detail ?? "", /not configured in the approved preview plan/i);
      assert.equal(existsSync(claudeRemoveMarker), false);

      // B3-R2 H1: binary replaced atomically DURING pre-uninstall probe must be refused before remove.
      const swapMarker = join(statesDir, "claude-swapped-remove");
      const claudeNewBin = join(statesDir, "claude-v2");
      writeFileSync(
        claudeNewBin,
        `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "mcp" && args[1] === "list") {
  console.log("agentcarry: ac mcp");
  process.exit(0);
}
if (args[0] === "mcp" && args[1] === "remove") {
  fs.writeFileSync(${JSON.stringify(swapMarker)}, "swapped-removed");
  process.exit(0);
}
process.exit(1);
`,
        { mode: 0o755 },
      );
      chmodSync(claudeNewBin, 0o755);
      const swapTrigger = join(statesDir, "claude-swap-armed");
      writeFileSync(
        join(fakeBin, "claude"),
        `#!${process.execPath}
const fs = require("node:fs");
const args = process.argv.slice(2);
if (args[0] === "mcp" && args[1] === "list") {
  if (fs.existsSync(${JSON.stringify(swapTrigger)})) {
    fs.renameSync(${JSON.stringify(claudeNewBin)}, ${JSON.stringify(join(fakeBin, "claude"))});
  }
  console.log("agentcarry: ac mcp");
  process.exit(0);
}
process.exit(1);
`,
        { mode: 0o755 },
      );
      chmodSync(join(fakeBin, "claude"), 0o755);
      const swapPreview = inspectSetup({
        ...baseInspectOptions,
        planIntent: "uninstall",
        hosts: ["claude-code"],
      });
      assert.equal(
        swapPreview.actions.find((a) => a.id === "host-claude-code-global-mcp")?.status,
        "already_configured",
      );
      writeFileSync(swapTrigger, "armed", "utf8");
      const swapResult = uninstallSetup({
        ...baseInspectOptions,
        globalWriteApproved: true,
        approvedPlan: swapPreview,
        hosts: ["claude-code"],
      });
      const swapOutcome = swapResult.outcomes.find(
        (o) => o.id === "host-claude-code-global-mcp",
      );
      assert.equal(swapOutcome?.outcome, "failed");
      assert.match(swapOutcome?.detail ?? "", /binary identity changed/i);
      assert.equal(existsSync(swapMarker), false);

      // B3-R2 M5: CLI --uninstall --global confirmation must list only global host actions, not repo hooks.
      const repoApply = applySetup({
        ...baseInspectOptions,
        includeGlobal: false,
        hosts: ["claude-code"],
      });
      assert.equal(repoApply.failedCount, 0);
      const prevPath = process.env.PATH;
      const prevHome = process.env.HOME;
      process.env.PATH = fakeBin;
      process.env.HOME = fakeHome;
      try {
        let confirmSummary = "";
        let confirmDetails: readonly string[] = [];
        const code = runCli(
          [
            "setup",
            "--cwd",
            repo,
            "--home",
            fakeAcHome,
            "--host",
            "claude-code",
            "--no-skill",
            "--no-init",
            "--global",
            "--uninstall",
          ],
          {
            stdout: () => {},
            stderr: () => {},
            confirmHumanApproval: (req) => {
              confirmSummary = req.summary;
              confirmDetails = req.details;
              return false;
            },
          },
        );
        assert.equal(code, 1);
        assert.match(confirmSummary, /1 configured global host/i);
        assert.equal(
          confirmDetails.some((line) => line.includes("settings.local.json")),
          false,
          `repo hook leaked into global uninstall confirmation: ${JSON.stringify(confirmDetails)}`,
        );
        assert.equal(
          confirmDetails.some((line) => line.includes(".claude.json")),
          true,
          `global host target missing from confirmation: ${JSON.stringify(confirmDetails)}`,
        );
      } finally {
        process.env.PATH = prevPath;
        process.env.HOME = prevHome;
      }
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
      rmSync(fakeBin, { recursive: true, force: true });
      rmSync(statesDir, { recursive: true, force: true });
    }
  });

  it("guards antigravity redirect env vars and verifies OpenCode post-removal read-back content", () => {
    const home = mkdtempSync(join(tmpdir(), "ac-antigravity-guard-"));
    try {
      const missingBinary = join(home, "missing-agy");
      for (const [variable, value] of [
        ["GEMINI_CLI_HOME", join(home, "external-gemini")],
        ["XDG_CONFIG_HOME", join(home, "external-xdg")],
      ] as const) {
        const probe = probeNativeHostMcp({
          hostId: "antigravity",
          binaryPath: missingBinary,
          homeDir: home,
          command: "ac",
          env: { [variable]: value },
        });
        assert.equal(probe.state, "unavailable");
        assert.ok(probe.detail.includes(variable), probe.detail);
      }
      const expectedRoot = {
        theme: "dark",
        mcp: { other: { type: "local", command: ["node", "x.js"] } },
      };
      const clean = `${JSON.stringify(expectedRoot, null, 2)}\n`;
      assert.deepEqual(adaptersBarrel.verifyOpenCodeRemovalContent(clean, expectedRoot), {
        ok: true,
      });
      assert.equal(
        adaptersBarrel.verifyOpenCodeRemovalContent("{not-json", expectedRoot).ok,
        false,
      );
      assert.equal(
        adaptersBarrel.verifyOpenCodeRemovalContent(
          JSON.stringify({ theme: "dark", mcp: { agentcarry: {}, other: {} } }),
          expectedRoot,
        ).ok,
        false,
      );
      assert.equal(
        adaptersBarrel.verifyOpenCodeRemovalContent(
          JSON.stringify({
            theme: "dark",
            mcp: { other: { type: "local", command: ["node", "y.js"] } },
          }),
          expectedRoot,
        ).ok,
        false,
      );
      assert.equal(
        adaptersBarrel.verifyOpenCodeRemovalContent(clean, {
          theme: "light",
          mcp: expectedRoot.mcp,
        }).ok,
        false,
      );
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("BRIDGE-COMPACT-01: losslessly upgrades legacy managed AGENTS.md bridge, stays idempotent, supports direct uninstall, and fails closed on user edits", () => {
    const legacyInner = adaptersBarrel.LEGACY_AGENTS_RULES_BRIDGES[0]!.trimEnd();
    const currentInner = adaptersBarrel.renderAgentsRulesBridge().trimEnd();
    assert.notEqual(legacyInner, currentInner);

    // 1. Mixed-EOL + UTF-8 BOM + surrounding user text around an unmodified legacy managed block
    const prefix = "\uFEFF# Team Rules\r\nLine LF\nKeep exact bytes.\r\n\r\n";
    const suffix = "\r\n## Footer\nKeep footer.\n";
    const legacyCrlf = legacyInner.replace(/\n/g, "\r\n");
    const legacyDoc = `${prefix}<!-- agentcarry:bridge:start -->\r\n${legacyCrlf}\r\n<!-- agentcarry:bridge:end -->\r\n${suffix}`;

    const upgradePlan = inspectAgentsMdMerge(legacyDoc);
    assert.equal(upgradePlan.status, "ready_to_merge");
    if (upgradePlan.status === "ready_to_merge") {
      assert.ok(upgradePlan.mergedContent.startsWith(prefix));
      assert.ok(upgradePlan.mergedContent.endsWith(suffix));
      assert.ok(upgradePlan.mergedContent.includes(currentInner.replace(/\n/g, "\r\n")));
      assert.equal(upgradePlan.mergedContent.includes("Session Start"), false);
      // Idempotent on second inspect
      assert.equal(inspectAgentsMdMerge(upgradePlan.mergedContent).status, "already_configured");
      // Lossless uninstall after upgrade preserves exact surrounding bytes
      const uninstAfter = inspectAgentsMdUninstall(upgradePlan.mergedContent);
      assert.equal(uninstAfter.status, "ready_to_uninstall");
      if (uninstAfter.status === "ready_to_uninstall") {
        assert.equal(uninstAfter.nextContent, "\uFEFF# Team Rules\r\nLine LF\nKeep exact bytes.\r\n" + suffix);
      }
    }

    // 2. Unmodified legacy managed block can also be uninstalled directly without upgrading first
    const directUninst = inspectAgentsMdUninstall(legacyDoc);
    assert.equal(directUninst.status, "ready_to_uninstall");
    if (directUninst.status === "ready_to_uninstall") {
      assert.equal(directUninst.nextContent, "\uFEFF# Team Rules\r\nLine LF\nKeep exact bytes.\r\n" + suffix);
    }

    // 3. Single-character user customization inside legacy managed block fails closed on both merge & uninstall
    const editedLegacyDoc = legacyDoc.replace("Scope Isolation", "Custom Scope Isolation");
    assert.equal(inspectAgentsMdMerge(editedLegacyDoc).status, "manual_merge_required");
    assert.equal(inspectAgentsMdUninstall(editedLegacyDoc).status, "manual_required");

    // 4. End-to-end applySetup upgrade + idempotent re-run in a real temp repo
    const repo = createTempGitRepo("ac-bridge-compact-");
    const fakeHome = mkdtempSync(join(tmpdir(), "ac-bridge-home-"));
    const fakeAcHome = mkdtempSync(join(tmpdir(), "ac-bridge-achome-"));
    try {
      const userHeader = "# Project Notes\nCustom line.\n\n";
      writeFileSync(
        join(repo, "AGENTS.md"),
        `${userHeader}<!-- agentcarry:bridge:start -->\n${legacyInner}\n<!-- agentcarry:bridge:end -->\n`,
        "utf8",
      );

      const first = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        includeSkill: false,
        hosts: ["claude-code"],
      });
      assert.equal(first.failedCount, 0);
      assert.equal(first.manualCount, 0);
      assert.equal(first.outcomes.find((o) => o.id === "repo-agents-bridge")?.outcome, "applied");
      assert.ok(first.backupDir && existsSync(join(first.backupDir, "manifest.json")));

      const upgraded = readFileSync(join(repo, "AGENTS.md"), "utf8");
      assert.ok(upgraded.startsWith(userHeader));
      assert.ok(upgraded.includes(currentInner));

      const second = applySetup({
        cwd: repo,
        homeDir: fakeHome,
        agentCarryHomeDir: fakeAcHome,
        pathEnv: "",
        env: createIsolatedTestEnv(fakeHome),
        includeSkill: false,
        hosts: ["claude-code"],
      });
      assert.equal(second.appliedCount, 0);
      assert.equal(second.failedCount, 0);
      assert.equal(second.backupDir, undefined);
      assert.equal(second.inspect.actions.find((a) => a.id === "repo-agents-bridge")?.status, "already_configured");
    } finally {
      rmSync(repo, { recursive: true, force: true });
      rmSync(fakeHome, { recursive: true, force: true });
      rmSync(fakeAcHome, { recursive: true, force: true });
    }
  });
});
