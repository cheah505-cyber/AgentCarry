import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
  statSync,
} from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";

import { assertNoSymlinkSegments, resolveCanonicalPath } from "../core/index.js";
import {
  backupExistingHostFileIfPresent,
  parseStrictJsonObjectNoDuplicates,
  parseStrictJsonValueNoDuplicates,
  readRegularFileSnapshotUnderRoot,
  replaceFileSafelyWithBackup,
  serializeJsonWithinSetupLimit,
  validateSetupCommand,
  type SetupBackupRun,
} from "./setup-merge.js";
import type { SetupHostId } from "./setup.js";

export type NativeGlobalMcpHostId =
  | "codex-cli"
  | "opencode"
  | "antigravity"
  | "pi"
  | "claude-code"
  | "gemini-cli"
  | "github-copilot"
  | "grok-build";

export const NATIVE_GLOBAL_MCP_HOSTS: readonly NativeGlobalMcpHostId[] = [
  "codex-cli",
  "opencode",
  "antigravity",
  "pi",
  "claude-code",
  "gemini-cli",
  "github-copilot",
  "grok-build",
];

/**
 * Grok Build stays probe-only until its TOML persistence semantics are verified:
 * automatic global add/remove is disabled while read-only probing and manual
 * command hints remain available.
 */
export function isNativeGlobalMcpAutoWriteHost(hostId: NativeGlobalMcpHostId): boolean {
  return hostId !== "grok-build";
}

export type NativeMcpProbeState =
  | "missing"
  | "already_configured"
  | "conflict"
  | "unavailable";

export interface NativeMcpProbeResult {
  readonly hostId: NativeGlobalMcpHostId;
  readonly state: NativeMcpProbeState;
  readonly binaryPath: string;
  readonly configPathHint: string;
  readonly detail: string;
  readonly addCommandDisplay: string;
  readonly removeCommandDisplay?: string;
}

export interface NativeMcpExecResult {
  readonly ok: boolean;
  readonly detail: string;
  readonly manualCommand?: string;
  readonly failureKind?: "manual" | "execution_failed";
}

const NATIVE_CLI_TIMEOUT_MS = 10_000;

// Newer hosts run from HOME, not the caller's cwd. Never forward a relative override.
function matchesConfigDir(value: string, expected: string): boolean {
  return isAbsolute(value) && resolveCanonicalPath(value) === resolveCanonicalPath(expected);
}

/**
 * Checks for host-specific config redirection env vars that would cause the host CLI to
 * read/write a different file than `resolveHostConfigPathHint(hostId, homeDir)` (closes R2-H2).
 * Also pins HOME/USERPROFILE to `homeDir` so backup target and child target always match.
 */
function buildVerifiedHostChildEnv(
  hostId: NativeGlobalMcpHostId,
  homeDir: string,
  baseEnv?: NodeJS.ProcessEnv,
): { readonly ok: true; readonly env: NodeJS.ProcessEnv } | { readonly ok: false; readonly reason: string } {
  const sourceEnv = baseEnv ?? process.env;
  const canonicalHome = existsSync(homeDir) ? resolveCanonicalPath(homeDir) : resolve(homeDir);
  const checkRedirect = (varName: string, expectedDir?: string): string | null => {
    const val = sourceEnv[varName];
    if (val === undefined || val === "") {
      return null;
    }
    // Reject whitespace-only redirect env vars (e.g. "  ") instead of forwarding them ambiguously (R2-H2).
    if (val.trim().length === 0) {
      return `Environment variable ${varName} is whitespace-only and ambiguous for ${hostId}; refusing unbacked automatic modification.`;
    }
    if (expectedDir && matchesConfigDir(val, expectedDir)) {
      return null;
    }
    return `Environment variable ${varName} redirects ${hostId} config outside expected home directory; refusing unbacked automatic modification.`;
  };

  const checkDefaultXdgConfigHome = (): string | null => {
    const rawXdg = sourceEnv.XDG_CONFIG_HOME;
    if (rawXdg === undefined || rawXdg === "") {
      return null;
    }
    if (rawXdg.trim().length === 0) {
      return `Environment variable XDG_CONFIG_HOME is whitespace-only and ambiguous for ${hostId}; refusing unbacked automatic modification.`;
    }
    const resolvedXdg = existsSync(rawXdg) ? resolveCanonicalPath(rawXdg) : resolve(rawXdg);
    const expectedHomeConfig = join(canonicalHome, ".config");
    const ambientHome = sourceEnv.HOME;
    const ambientDefaultConfig =
      ambientHome && ambientHome.trim().length > 0
        ? existsSync(join(ambientHome, ".config"))
          ? resolveCanonicalPath(join(ambientHome, ".config"))
          : resolve(join(ambientHome, ".config"))
        : null;
    const isDefaultXdg =
      resolvedXdg ===
        (existsSync(expectedHomeConfig)
          ? resolveCanonicalPath(expectedHomeConfig)
          : resolve(expectedHomeConfig)) ||
      (ambientDefaultConfig !== null && resolvedXdg === ambientDefaultConfig);
    return isDefaultXdg
      ? null
      : `Environment variable XDG_CONFIG_HOME redirects ${hostId} config outside expected home directory; refusing unbacked automatic modification.`;
  };

  if (hostId === "codex-cli") {
    const err = checkRedirect("CODEX_HOME", join(canonicalHome, ".codex"));
    if (err) {
      return { ok: false, reason: err };
    }
  } else if (hostId === "opencode") {
    const err =
      checkRedirect("OPENCODE_CONFIG") ??
      checkRedirect("OPENCODE_CONFIG_DIR", join(canonicalHome, ".config", "opencode")) ??
      checkDefaultXdgConfigHome();
    if (err) {
      return { ok: false, reason: err };
    }
  } else if (hostId === "antigravity") {
    const err =
      checkRedirect("GEMINI_CLI_HOME", canonicalHome) ?? checkDefaultXdgConfigHome();
    if (err) {
      return { ok: false, reason: err };
    }
  } else if (hostId === "pi") {
    const err = checkRedirect("PI_CODING_AGENT_DIR", join(canonicalHome, ".pi", "agent"));
    if (err) {
      return { ok: false, reason: err };
    }
  } else if (hostId === "claude-code") {
    const err = checkRedirect("CLAUDE_CONFIG_DIR", join(canonicalHome, ".claude"));
    if (err) {
      return { ok: false, reason: err };
    }
  } else if (hostId === "gemini-cli") {
    const err = checkRedirect("GEMINI_CLI_HOME", canonicalHome);
    if (err) {
      return { ok: false, reason: err };
    }
  } else if (hostId === "github-copilot") {
    const err = checkRedirect("COPILOT_HOME", join(canonicalHome, ".copilot"));
    if (err) {
      return { ok: false, reason: err };
    }
  } else if (hostId === "grok-build") {
    const err = checkRedirect("GROK_HOME", join(canonicalHome, ".grok"));
    if (err) {
      return { ok: false, reason: err };
    }
  }

  return {
    ok: true,
    env: {
      ...sourceEnv,
      HOME: canonicalHome,
      ...(sourceEnv.XDG_CONFIG_HOME ? { XDG_CONFIG_HOME: join(canonicalHome, ".config") } : {}),
      ...(process.platform === "win32" ? { USERPROFILE: canonicalHome } : {}),
    },
  };
}

export function isNativeGlobalMcpHost(hostId: SetupHostId): hostId is NativeGlobalMcpHostId {
  return (NATIVE_GLOBAL_MCP_HOSTS as readonly string[]).includes(hostId);
}

export function resolveHostConfigPathHint(
  hostId: NativeGlobalMcpHostId,
  homeDir: string,
  env?: NodeJS.ProcessEnv,
): string {
  switch (hostId) {
    case "codex-cli":
      return join(homeDir, ".codex", "config.toml");
    case "opencode":
      return join(homeDir, ".config", "opencode", "opencode.json");
    case "antigravity": {
      const cliPath = join(homeDir, ".gemini", "config", "mcp_config.json");
      if (existsSync(cliPath)) {
        return cliPath;
      }
      const desktopPath = join(homeDir, ".gemini", "antigravity", "mcp_config.json");
      if (existsSync(desktopPath)) {
        return desktopPath;
      }
      return cliPath;
    }
    case "pi":
      return join(homeDir, ".pi", "agent", "mcp.json");
    case "claude-code": {
      const rawClaudeDir = (env ?? process.env).CLAUDE_CONFIG_DIR;
      if (rawClaudeDir) {
        const expectedDir = join(homeDir, ".claude");
        return matchesConfigDir(rawClaudeDir, expectedDir)
          ? join(expectedDir, ".claude.json")
          : "CLAUDE_CONFIG_DIR (custom location; automatic setup disabled)";
      }
      return join(homeDir, ".claude.json");
    }
    case "gemini-cli":
      return join(homeDir, ".gemini", "settings.json");
    case "github-copilot":
      return join(homeDir, ".copilot", "mcp-config.json");
    case "grok-build":
      return join(homeDir, ".grok", "config.toml");
  }
}

export function getNativeMcpAddArgs(
  hostId: NativeGlobalMcpHostId,
  command: string,
): { readonly binaryName: string; readonly args: readonly string[]; readonly display: string } {
  const err = validateSetupCommand(command);
  if (err) {
    throw new Error(`Invalid CLI command for host adapter: ${err}`);
  }
  switch (hostId) {
    case "codex-cli":
      return {
        binaryName: "codex",
        args: ["mcp", "add", "agentcarry", "--", command, "mcp"],
        display: `codex mcp add agentcarry -- ${command} mcp`,
      };
    case "opencode":
      return {
        binaryName: "opencode",
        args: ["mcp", "add", "--global", "agentcarry", "--", command, "mcp"],
        display: `opencode mcp add --global agentcarry -- ${command} mcp`,
      };
    case "antigravity":
      return {
        binaryName: "agy",
        args: ["mcp", "add", "--type", "stdio", "agentcarry", command, "mcp"],
        display: `agy mcp add --type stdio agentcarry ${command} mcp`,
      };
    case "pi":
      return {
        binaryName: "pi",
        args: ["mcp", "add", "agentcarry", "--", command, "mcp"],
        display: `pi mcp add agentcarry -- ${command} mcp`,
      };
    case "claude-code":
      return {
        binaryName: "claude",
        args: ["mcp", "add", "-s", "user", "agentcarry", "--", command, "mcp"],
        display: `claude mcp add -s user agentcarry -- ${command} mcp`,
      };
    case "gemini-cli":
      return {
        binaryName: "gemini",
        args: ["mcp", "add", "-s", "user", "agentcarry", command, "mcp"],
        display: `gemini mcp add -s user agentcarry ${command} mcp`,
      };
    case "github-copilot":
      return {
        binaryName: "copilot",
        args: ["mcp", "add", "agentcarry", "--", command, "mcp"],
        display: `copilot mcp add agentcarry -- ${command} mcp`,
      };
    case "grok-build":
      return {
        binaryName: "grok",
        args: ["mcp", "add", "-s", "user", "agentcarry", "--", command, "mcp"],
        display: `grok mcp add -s user agentcarry -- ${command} mcp`,
      };
  }
}

export function getNativeMcpRemoveArgs(
  hostId: NativeGlobalMcpHostId,
): { readonly binaryName: string; readonly args: readonly string[]; readonly display: string } | null {
  switch (hostId) {
    case "codex-cli":
      return {
        binaryName: "codex",
        args: ["mcp", "remove", "agentcarry"],
        display: "codex mcp remove agentcarry",
      };
    case "opencode":
      return null; // Verified live: `opencode mcp` has list/add/auth/logout, no remove subcommand.
    case "antigravity":
      return {
        binaryName: "agy",
        args: ["mcp", "remove", "agentcarry"],
        display: "agy mcp remove agentcarry",
      };
    case "pi":
      return {
        binaryName: "pi",
        args: ["mcp", "remove", "agentcarry"],
        display: "pi mcp remove agentcarry",
      };
    case "claude-code":
      return {
        binaryName: "claude",
        args: ["mcp", "remove", "-s", "user", "agentcarry"],
        display: "claude mcp remove -s user agentcarry",
      };
    case "gemini-cli":
      return {
        binaryName: "gemini",
        args: ["mcp", "remove", "-s", "user", "agentcarry"],
        display: "gemini mcp remove -s user agentcarry",
      };
    case "github-copilot":
      return {
        binaryName: "copilot",
        args: ["mcp", "remove", "agentcarry"],
        display: "copilot mcp remove agentcarry",
      };
    case "grok-build":
      return {
        binaryName: "grok",
        args: ["mcp", "remove", "-s", "user", "agentcarry"],
        display: "grok mcp remove -s user agentcarry",
      };
  }
}

function getNativeMcpListArgs(hostId: NativeGlobalMcpHostId): readonly string[] {
  switch (hostId) {
    case "codex-cli":
      return ["mcp", "list", "--json"];
    case "opencode":
      return ["mcp", "list"];
    case "antigravity":
      return ["mcp", "list"];
    case "pi":
      return ["mcp", "list", "--json"];
    case "claude-code":
      return ["mcp", "list"];
    case "gemini-cli":
      return ["mcp", "list"];
    case "github-copilot":
      return ["mcp", "list", "--json"];
    case "grok-build":
      return ["mcp", "list"];
  }
}

function shouldRunGlobalCliInHomeCwd(hostId: NativeGlobalMcpHostId): boolean {
  return (
    hostId === "claude-code" ||
    hostId === "gemini-cli" ||
    hostId === "github-copilot" ||
    hostId === "grok-build"
  );
}

function matchesExpectedAcCommand(commandVal: unknown, argsVal: unknown, expectedCommand: string): boolean {
  if (Array.isArray(commandVal)) {
    const first = commandVal[0];
    const second = commandVal[1];
    // Array command form (e.g. ["ac", "mcp"]) must NOT carry any separate `args` field (closes R2-B1).
    return (
      argsVal === undefined &&
      typeof first === "string" &&
      (first === expectedCommand || first === "ac" || first === "agentcarry") &&
      second === "mcp" &&
      commandVal.length === 2
    );
  }
  if (typeof commandVal === "string") {
    const trimmed = commandVal.trim();
    if (
      trimmed === `${expectedCommand} mcp` ||
      trimmed === "ac mcp" ||
      trimmed === "agentcarry mcp"
    ) {
      return argsVal === undefined || (Array.isArray(argsVal) && argsVal.length === 0);
    }
    const cmdOk = trimmed === expectedCommand || trimmed === "ac" || trimmed === "agentcarry";
    if (!cmdOk) {
      return false;
    }
    return Array.isArray(argsVal) && argsVal.length === 1 && argsVal[0] === "mcp";
  }
  return false;
}

const ALLOWED_SAFE_MCP_ENTRY_KEYS = new Set([
  "name",
  "id",
  "transport",
  "type",
  "command",
  "args",
  "enabled",
  "disabled",
  "disabled_reason",
  "status",
  "state",
  "connected",
  "scope",
  "source",
  "exposure",
  "tools",
  "cwd",
  "startup_timeout_sec",
  "tool_timeout_sec",
  "auth_status",
  "env",
  "env_vars",
]);

const ALLOWED_SAFE_MCP_RUNTIME_STATES = new Set([
  "connected",
  "disconnected",
  "starting",
  "stopped",
  "idle",
  "error",
  "ready",
  "enabled",
  "disabled",
]);

// Copilot persists an authorization policy; Pi reports a runtime tool inventory.
function isDefaultCopilotTools(tools: unknown): boolean {
  return Array.isArray(tools) && tools.length === 1 && tools[0] === "*";
}

function hasOnlySafeManagedMcpKeys(obj: Record<string, unknown>, allowNestedTransport: boolean): boolean {
  for (const key of Object.keys(obj)) {
    if (!ALLOWED_SAFE_MCP_ENTRY_KEYS.has(key)) {
      return false;
    }
    if (key === "transport" && !allowNestedTransport) {
      return false;
    }
    const val = obj[key];
    if (key === "env") {
      // Only absent, null, or empty plain object `{}` is non-custom; reject `env: []` or populated objects (R2-B1).
      if (val !== undefined && val !== null) {
        if (typeof val !== "object" || Array.isArray(val) || Object.keys(val as Record<string, unknown>).length > 0) {
          return false;
        }
      }
    } else if (key === "env_vars") {
      // Only absent, null, or empty array `[]` is non-custom (reject `env_vars: ["DEMO"]`; R2-B1).
      if (val !== undefined && val !== null) {
        if (!Array.isArray(val) || val.length > 0) {
          return false;
        }
      }
    } else if (
      key === "disabled_reason" ||
      key === "cwd" ||
      key === "startup_timeout_sec" ||
      key === "tool_timeout_sec"
    ) {
      // Real `codex mcp list --json` emits explicit `null` defaults; any non-null value is customized (R2-B1).
      if (val !== undefined && val !== null) {
        return false;
      }
    } else if (key === "auth_status") {
      if (val !== undefined && val !== null && val !== "unsupported") {
        return false;
      }
    } else if (key === "type") {
      if (val !== undefined && val !== "stdio" && val !== "local") {
        return false;
      }
    } else if (key === "enabled" || key === "disabled" || key === "connected") {
      if (val !== undefined && typeof val !== "boolean") {
        return false;
      }
    } else if (key === "state") {
      if (val !== undefined && (typeof val !== "string" || !ALLOWED_SAFE_MCP_RUNTIME_STATES.has(val.toLowerCase()))) {
        return false;
      }
    } else if (key === "exposure") {
      // Pi's default exposure mode is "codemode"; customized exposure modes must be preserved as conflicts.
      if (val !== undefined && val !== "codemode") {
        return false;
      }
    } else if (key === "scope") {
      if (val !== undefined && val !== "global" && val !== "user") {
        return false;
      }
    } else if (key === "source") {
      if (val !== undefined && (typeof val !== "string" || val.trim().length === 0)) {
        return false;
      }
    } else if (key === "tools") {
      if (
        val !== undefined &&
        (!Array.isArray(val) || !val.every((item) => typeof item === "string" && item.trim().length > 0))
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Strictly inspects JSON MCP list output (closes B-04 / R2-B1):
 * - Uses strict no-duplicate-key JSON parsing (rejects duplicate keys like `{"command":"other","command":"ac"}`)
 * - Rejects mutually exclusive container keys coexisting (`mcpServers` + `servers`), nested `transport`,
 *   contradictory `name`/`id`, custom timeouts (`tool_timeout_sec`), `env_vars`, `env:[]`, and mixed outer+inner command
 * - Malformed array items (`[{}]`, `["foo"]`) or unrecognized JSON envelope => `null` (`unavailable`)
 */
export function inspectJsonMcpList(
  stdout: string,
  expectedCommand: string,
  hostId?: NativeGlobalMcpHostId,
): NativeMcpProbeState | null {
  const parsed = parseStrictJsonValueNoDuplicates(stdout);
  if (parsed === undefined) {
    return null;
  }

  const checkEntry = (entry: Record<string, unknown>): NativeMcpProbeState => {
    // Reject contradictory name vs id identifiers (closes R2-B1 Round-4 probe).
    if (
      typeof entry.name === "string" &&
      typeof entry.id === "string" &&
      entry.name !== entry.id
    ) {
      return "conflict";
    }
    const hasTransportObj =
      entry.transport !== undefined &&
      entry.transport !== null &&
      typeof entry.transport === "object" &&
      !Array.isArray(entry.transport);
    const hasTransportString = typeof entry.transport === "string";
    if (entry.transport !== undefined && !hasTransportObj && !hasTransportString) {
      return "conflict";
    }
    if (!hasOnlySafeManagedMcpKeys(entry, true)) {
      return "conflict";
    }
    if (hostId === "github-copilot" && entry.tools !== undefined && !isDefaultCopilotTools(entry.tools)) {
      return "conflict";
    }

    if (hasTransportString) {
      // Real `pi mcp list --json` reports stdio command as `"transport": "ac mcp"` without outer command/args/env.
      if (
        entry.command !== undefined ||
        entry.args !== undefined ||
        entry.env !== undefined ||
        entry.env_vars !== undefined
      ) {
        return "conflict";
      }
      return matchesExpectedAcCommand(entry.transport, undefined, expectedCommand)
        ? "already_configured"
        : "conflict";
    }

    let cmdTarget: Record<string, unknown>;
    if (hasTransportObj) {
      // Do NOT allow mixed outer + inner command/args/env definitions (closes R2-B1 dual-layer conflict).
      if (
        entry.command !== undefined ||
        entry.args !== undefined ||
        entry.env !== undefined ||
        entry.env_vars !== undefined
      ) {
        return "conflict";
      }
      const transport = entry.transport as Record<string, unknown>;
      // Disallow nested `transport` inside `transport` (closes R2-B1 Round-4 probe).
      if (
        !hasOnlySafeManagedMcpKeys(transport, false) ||
        (hostId === "github-copilot" && transport.tools !== undefined && !isDefaultCopilotTools(transport.tools))
      ) {
        return "conflict";
      }
      cmdTarget = transport;
    } else {
      cmdTarget = entry;
    }

    const cmd = cmdTarget.command;
    const args = cmdTarget.args;
    if (cmd === undefined) {
      return "conflict";
    }
    return matchesExpectedAcCommand(cmd, args, expectedCommand) ? "already_configured" : "conflict";
  };

  const inspectServerArray = (items: unknown[]): NativeMcpProbeState | null => {
    const matches: Record<string, unknown>[] = [];
    for (const item of items) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        return null;
      }
      const rec = item as Record<string, unknown>;
      const hasName = typeof rec.name === "string" && rec.name.trim().length > 0;
      const hasId = typeof rec.id === "string" && rec.id.trim().length > 0;
      if (!hasName && !hasId) {
        return null;
      }
      const matchesAgentCarry = rec.name === "agentcarry" || rec.id === "agentcarry";
      if (matchesAgentCarry) {
        matches.push(rec);
      }
    }
    if (matches.length === 0) {
      return "missing";
    }
    if (matches.length > 1) {
      return "conflict";
    }
    return checkEntry(matches[0]!);
  };

  if (Array.isArray(parsed)) {
    return inspectServerArray(parsed);
  }

  if (parsed && typeof parsed === "object") {
    const obj = parsed as Record<string, unknown>;
    // Reject mutually exclusive container envelopes coexisting in the same JSON payload (closes R2-B1 Round-4 probe).
    const presentContainers = (["mcpServers", "servers", "mcp"] as const).filter(
      (k) => obj[k] !== undefined,
    );
    if (presentContainers.length !== 1) {
      return null;
    }
    const container = obj[presentContainers[0]!];
    if (container === undefined || container === null || typeof container !== "object") {
      return null;
    }
    if (Array.isArray(container)) {
      return inspectServerArray(container);
    }
    const map = container as Record<string, unknown>;
    if (Object.prototype.hasOwnProperty.call(map, "agentcarry")) {
      const entry = map.agentcarry;
      return entry && typeof entry === "object" && !Array.isArray(entry)
        ? checkEntry(entry as Record<string, unknown>)
        : "conflict";
    }
    return "missing";
  }

  return null;
}

type TextLineClassification = "missing" | "already_configured" | "ambiguous" | "conflict" | "unavailable";

function classifyTextMcpListInternal(
  stdout: string,
  expectedCommand: string,
): TextLineClassification {
  const trimmedAll = stdout.trim();
  if (
    trimmedAll.length > 0 &&
    (/^(?:error|fatal|usage|unknown\s+command|invalid\s+argument)[\s:]/im.test(trimmedAll) ||
      /\b(?:permission denied|command not found|not recognized|unavailable)\b/i.test(trimmedAll))
  ) {
    return "unavailable";
  }

  const lines = stdout.split(/\r?\n/);
  const allowedCmds = new Set([expectedCommand, "ac", "agentcarry"]);
  let matchedCount = 0;
  let result: TextLineClassification = "missing";

  for (const line of lines) {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) {
      continue;
    }
    const mentionsAgentCarry = tokens.some((tok) => /^agentcarry[:=,]?$/i.test(tok));
    if (!mentionsAgentCarry) {
      continue;
    }
    matchedCount += 1;
    if (matchedCount > 1) {
      return "conflict";
    }
    if (/https?:\/\//i.test(line)) {
      return "conflict";
    }

    // Lock server name strictly to column 0 (tokens[0]) and exact command tokens with ZERO
    // wrapper commands and ZERO trailing custom tokens (closes R2-B1: `other agentcarry mcp`,
    // `agentcarry mcp`, `agentcarry wrapper ac mcp`, `agentcarry ac mcp [custom]`).
    // Real `opencode mcp list` prints a leading status glyph (`✓ agentcarry  connected`) with no
    // command column: treat strictly as `ambiguous` so exact opencode.json corroboration is still required.
    const isStatusOnlyToken = (t: string): boolean =>
      /^\((?:connected|disconnected|enabled|disabled|running|stopped|stdio|local|ok|ready|status:[^)]+)\)$/i.test(t) ||
      /^(?:connected|disconnected|enabled|disabled|running|stopped|stdio|local|ok|ready|status:?|[-|•✓✗]+)$/i.test(t);
    const isNameAtCol0 = /^agentcarry[:=]?$/i.test(tokens[0]!);
    if (!isNameAtCol0) {
      const isLeadingGlyphNameAtCol1 =
        tokens.length >= 2 &&
        /^[✓✔✗✘•●○*-]$/.test(tokens[0]!) &&
        /^agentcarry[:=]?$/i.test(tokens[1]!);
      if (isLeadingGlyphNameAtCol1) {
        const tail = tokens.slice(2);
        const isGlyphStatusOnly = tail.every(isStatusOnlyToken);
        // Real `gemini mcp list` format: `○ agentcarry: ac mcp (stdio) - Disabled`
        // Classify strictly as `ambiguous` so exact `~/.gemini/settings.json` corroboration is still required.
        const isGeminiAnnotatedCmd =
          tail.length >= 3 &&
          allowedCmds.has(tail[0]!) &&
          tail[1] === "mcp" &&
          tail.slice(2).every(isStatusOnlyToken);
        result = isGlyphStatusOnly || isGeminiAnnotatedCmd ? "ambiguous" : "conflict";
        continue;
      }
      result = "conflict";
      continue;
    }

    const rest = tokens.slice(1);
    const isExactThreeToken =
      rest.length === 2 && allowedCmds.has(rest[0]!) && rest[1] === "mcp";
    const isExactFourToken =
      rest.length === 3 &&
      /^(?:stdio|local|\||-|:)$/i.test(rest[0]!) &&
      allowedCmds.has(rest[1]!) &&
      rest[2] === "mcp";
    // Real `agy mcp list` table format: `agentcarry  stdio  enabled  ac mcp`
    const isExactFiveToken =
      rest.length === 4 &&
      /^(?:stdio|local)$/i.test(rest[0]!) &&
      /^(?:enabled|disabled|connected|disconnected|running|stopped|active|ready|ok)$/i.test(rest[1]!) &&
      allowedCmds.has(rest[2]!) &&
      rest[3] === "mcp";

    if (isExactThreeToken || isExactFourToken || isExactFiveToken) {
      result = "already_configured";
      continue;
    }

    // Real `claude mcp list` format: `agentcarry: ac mcp - ✓ Connected` or
    // `agentcarry: ac mcp - - Not checked (...)` — treat strictly as `ambiguous` so exact
    // `~/.claude.json` (or `$CLAUDE_CONFIG_DIR/.claude.json`) corroboration is required.
    const isClaudeAnnotatedCmd =
      /^agentcarry:$/i.test(tokens[0]!) &&
      rest.length >= 3 &&
      allowedCmds.has(rest[0]!) &&
      rest[1] === "mcp" &&
      rest[2] === "-";

    const looksStatusOnly = rest.length === 0 || rest.every(isStatusOnlyToken);
    result = looksStatusOnly || isClaudeAnnotatedCmd ? "ambiguous" : "conflict";
  }

  return result;
}

/**
 * Strictly inspects plain-text MCP list output (closes B-04 / R2-B1):
 * - Token-level exact `<cmd> mcp` match (never substring match, rejects extra trailing flags/args)
 * - Unrecognized error output => `unavailable`
 * - Ambiguous or conflicting `agentcarry` line => `conflict`
 */
export function inspectTextMcpList(
  stdout: string,
  expectedCommand: string,
): NativeMcpProbeState {
  const cls = classifyTextMcpListInternal(stdout, expectedCommand);
  return cls === "ambiguous" ? "conflict" : cls;
}

function inspectHostConfig(
  hostId: NativeGlobalMcpHostId,
  homeDir: string,
  configPath: string,
  expectedCommand: string,
): NativeMcpProbeState | null {
  if (!configPath.endsWith(".json")) {
    return null;
  }
  try {
    const canonicalHome = resolveCanonicalPath(homeDir);
    const relFromHome = relative(homeDir, configPath);
    if (!relFromHome || relFromHome.startsWith("..") || isAbsolute(relFromHome)) {
      return "unavailable";
    }
    assertNoSymlinkSegments(canonicalHome, relFromHome);
    let lst;
    try {
      lst = lstatSync(join(canonicalHome, relFromHome));
    } catch (error) {
      return (error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" ? "missing" : "unavailable";
    }
    if (!lst.isFile() || lst.isSymbolicLink()) {
      return "unavailable";
    }
    const snap = readRegularFileSnapshotUnderRoot(canonicalHome, relFromHome);
    const parsed = parseStrictJsonObjectNoDuplicates(snap.content);
    if (!parsed) {
      return "unavailable";
    }
    if (hostId === "opencode") {
      const mcp = parsed.mcp;
      if (mcp !== undefined) {
        if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) {
          return "unavailable";
        }
        const mcpObj = mcp as Record<string, unknown>;
        const serversObj =
          mcpObj.servers && typeof mcpObj.servers === "object" && !Array.isArray(mcpObj.servers)
            ? (mcpObj.servers as Record<string, unknown>)
            : null;
        if (mcpObj.servers !== undefined && !serversObj) {
          return "unavailable";
        }
        const hasInServers =
          serversObj !== null && Object.prototype.hasOwnProperty.call(serversObj, "agentcarry");
        const hasDirect = Object.prototype.hasOwnProperty.call(mcpObj, "agentcarry");
        if (hasInServers && hasDirect) {
          return "conflict";
        }
        if (hasInServers && serversObj) {
          return isExactManagedOpenCodeEntry(serversObj.agentcarry, expectedCommand)
            ? "already_configured"
            : "conflict";
        }
        if (hasDirect) {
          return isExactManagedOpenCodeEntry(mcpObj.agentcarry, expectedCommand)
            ? "already_configured"
            : "conflict";
        }
      }
      return "missing";
    }
    const servers = parsed.mcpServers;
    if (servers !== undefined) {
      if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
        return "unavailable";
      }
      const map = servers as Record<string, unknown>;
      if (Object.prototype.hasOwnProperty.call(map, "agentcarry")) {
        const entry = map.agentcarry as Record<string, unknown> | undefined;
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
          return "conflict";
        }
        if (!hasOnlySafeManagedMcpKeys(entry, false)) {
          return "conflict";
        }
        if (hostId === "github-copilot" && !isDefaultCopilotTools(entry.tools)) {
          return "conflict";
        }
        return matchesExpectedAcCommand(entry.command, entry.args, expectedCommand)
          ? "already_configured"
          : "conflict";
      }
    }
    return "missing";
  } catch {
    return "unavailable";
  }
}

interface NativeProbeArgs {
  readonly hostId: NativeGlobalMcpHostId;
  readonly binaryPath: string;
  readonly homeDir: string;
  readonly command: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

export function probeNativeHostMcp(args: NativeProbeArgs): NativeMcpProbeResult {
  return readNativeHostMcp(args, "inspect");
}

function readNativeHostMcp(
  args: NativeProbeArgs,
  purpose: "inspect" | "remove" | "confirm",
): NativeMcpProbeResult {
  const addSpec = getNativeMcpAddArgs(args.hostId, args.command);
  const removeSpec = getNativeMcpRemoveArgs(args.hostId);
  const configPathHint = resolveHostConfigPathHint(args.hostId, args.homeDir, args.env);

  const envRes = buildVerifiedHostChildEnv(args.hostId, args.homeDir, args.env);
  if (!envRes.ok) {
    return {
      hostId: args.hostId,
      state: "unavailable",
      binaryPath: args.binaryPath,
      configPathHint,
      detail: envRes.reason,
      addCommandDisplay: addSpec.display,
      ...(removeSpec ? { removeCommandDisplay: removeSpec.display } : {}),
    };
  }

  const canonicalHome = existsSync(args.homeDir) ? resolveCanonicalPath(args.homeDir) : resolve(args.homeDir);
  const childCwd =
    shouldRunGlobalCliInHomeCwd(args.hostId) && existsSync(canonicalHome) ? canonicalHome : undefined;
  const listArgs = getNativeMcpListArgs(args.hostId);
  const res = spawnSync(args.binaryPath, listArgs, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: args.timeoutMs ?? NATIVE_CLI_TIMEOUT_MS,
    env: envRes.env,
    ...(childCwd ? { cwd: childCwd } : {}),
    shell: false,
  });

  // Only TOML hosts lack a structured disk check. A failed list is never proof of absence.
  const disk = inspectHostConfig(args.hostId, args.homeDir, configPathHint, args.command);
  const stdout = res.stdout?.trim() ?? "";
  const json = args.hostId === "codex-cli" || args.hostId === "pi" || args.hostId === "github-copilot";
  const listed = res.error || res.status !== 0
    ? "unavailable"
    : json
      ? inspectJsonMcpList(stdout, args.command, args.hostId) ?? "unavailable"
      : classifyTextMcpListInternal(stdout, args.command);

  let parsedState: NativeMcpProbeState;
  let reason: string | undefined;
  if (disk === "conflict" || listed === "conflict") {
    parsedState = "conflict";
  } else if (disk === "unavailable" || listed === "unavailable") {
    parsedState = "unavailable";
  } else if (listed === "ambiguous") {
    parsedState = disk === "already_configured" ? "already_configured" : "conflict";
  } else if (
    args.hostId === "grok-build" && listed === "missing" &&
    !/^no (?:mcp )?servers configured\.?$/i.test(stdout)
  ) {
    // With no JSON corroboration, blank or unrecognized text cannot prove deletion.
    parsedState = "unavailable";
  } else if (disk !== null && listed !== disk) {
    // Gemini can hide user servers in untrusted directories. The exact file proves registration,
    // but a hidden server must not authorize removal.
    if (args.hostId === "gemini-cli" && disk === "already_configured" && purpose !== "remove") {
      parsedState = "already_configured";
      reason = "Gemini user configuration contains AgentCarry; the CLI did not list it.";
    } else {
      parsedState = "unavailable";
      reason = `${args.hostId} MCP list and user configuration disagree; inspect manually.`;
    }
  } else {
    parsedState = listed;
  }

  return {
    hostId: args.hostId,
    state: parsedState,
    binaryPath: args.binaryPath,
    configPathHint,
    detail: reason ?? (
      parsedState === "already_configured"
        ? `${args.hostId} already registers the "agentcarry" MCP server.`
        : parsedState === "conflict"
          ? `${args.hostId} already has a customized "agentcarry" MCP entry; refusing to overwrite.`
          : parsedState === "missing"
            ? `Register "agentcarry" MCP via native CLI (${addSpec.display}).`
            : `Unable to confirm ${args.hostId} MCP state; inspect manually.`),
    addCommandDisplay: addSpec.display,
    ...(removeSpec ? { removeCommandDisplay: removeSpec.display } : {}),
  };
}

const BINARY_IDENTITY_SAMPLE_BYTES = 65_536;

export interface NativeBinaryIdentity {
  readonly canonicalPath: string;
  readonly dev: string;
  readonly ino: string;
  readonly size: string;
  readonly mtimeNs: string;
  readonly ctimeNs: string;
  readonly contentSampleSha256: string;
}

export function captureBinaryIdentity(binaryPath: string): NativeBinaryIdentity | null {
  let fd: number | null = null;
  try {
    const canonicalPath = resolveCanonicalPath(binaryPath);
    const preStat = statSync(canonicalPath);
    if (!preStat.isFile()) {
      return null;
    }
    const openFlags =
      constants.O_RDONLY |
      (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0) |
      (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0);
    fd = openSync(canonicalPath, openFlags);
    const st = fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.size > BigInt(Number.MAX_SAFE_INTEGER)) {
      return null;
    }
    const hash = createHash("sha256");
    const fileSize = Number(st.size);
    const headLen = Math.min(fileSize, BINARY_IDENTITY_SAMPLE_BYTES);
    if (headLen > 0) {
      const headBuf = Buffer.allocUnsafe(headLen);
      let readTotal = 0;
      while (readTotal < headLen) {
        const n = readSync(fd, headBuf, readTotal, headLen - readTotal, readTotal);
        if (n <= 0) {
          return null;
        }
        readTotal += n;
      }
      hash.update(headBuf);
    }
    if (fileSize > BINARY_IDENTITY_SAMPLE_BYTES) {
      const tailOffset = Math.max(BINARY_IDENTITY_SAMPLE_BYTES, fileSize - BINARY_IDENTITY_SAMPLE_BYTES);
      const tailLen = fileSize - tailOffset;
      const tailBuf = Buffer.allocUnsafe(tailLen);
      let readTotal = 0;
      while (readTotal < tailLen) {
        const n = readSync(fd, tailBuf, readTotal, tailLen - readTotal, tailOffset + readTotal);
        if (n <= 0) {
          return null;
        }
        readTotal += n;
      }
      hash.update(tailBuf);
    }
    return {
      canonicalPath,
      dev: st.dev.toString(),
      ino: st.ino.toString(),
      size: st.size.toString(),
      mtimeNs: st.mtimeNs.toString(),
      ctimeNs: st.ctimeNs.toString(),
      contentSampleSha256: hash.digest("hex"),
    };
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close error on cleanup
      }
    }
  }
}

export function matchesBinaryIdentity(
  binaryPath: string,
  expected: NativeBinaryIdentity,
): boolean {
  const current = captureBinaryIdentity(binaryPath);
  return (
    current !== null &&
    current.canonicalPath === expected.canonicalPath &&
    current.dev === expected.dev &&
    current.ino === expected.ino &&
    current.size === expected.size &&
    current.mtimeNs === expected.mtimeNs &&
    current.ctimeNs === expected.ctimeNs &&
    current.contentSampleSha256 === expected.contentSampleSha256
  );
}

function confirmNativeChange(
  args: NativeProbeArgs,
  identity: NativeBinaryIdentity,
  configPath: string,
  action: "add" | "remove",
  display: string,
): NativeMcpExecResult {
  const expected = action === "add" ? "already_configured" : "missing";
  if (matchesBinaryIdentity(args.binaryPath, identity)) {
    const probe = readNativeHostMcp(args, "confirm");
    if (probe.configPathHint === configPath && probe.state === expected) {
      return {
        ok: true,
        detail: `${action === "add" ? "Registered" : "Removed"} "agentcarry" MCP via native CLI (${display}).`,
      };
    }
  }
  return {
    ok: false,
    failureKind: "execution_failed",
    detail: `${args.hostId} MCP ${action} exited successfully but read-back did not confirm the change; inspect manually before retrying.`,
  };
}

export function applyNativeHostMcpAdd(args: {
  readonly hostId: NativeGlobalMcpHostId;
  readonly binaryPath: string;
  readonly expectedBinaryIdentity?: NativeBinaryIdentity;
  readonly homeDir: string;
  readonly command: string;
  readonly backupRun: SetupBackupRun;
  readonly actionId: string;
  readonly globalWriteApproved: true;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): NativeMcpExecResult {
  if (args.globalWriteApproved !== true) {
    throw new Error(
      "GLOBAL_WRITE_NOT_APPROVED: Refusing to invoke native host MCP add without explicit human approval.",
    );
  }
  const addSpec = getNativeMcpAddArgs(args.hostId, args.command);
  if (!isNativeGlobalMcpAutoWriteHost(args.hostId)) {
    return {
      ok: false,
      failureKind: "manual",
      detail: `Automatic global MCP management is disabled for ${args.hostId} pending verified host config persistence; run \`${addSpec.display}\` manually.`,
      manualCommand: addSpec.display,
    };
  }
  const envRes = buildVerifiedHostChildEnv(args.hostId, args.homeDir, args.env);
  if (!envRes.ok) {
    return {
      ok: false,
      failureKind: "manual",
      detail: envRes.reason,
    };
  }

  // Verify binary identity BEFORE live probe so a swapped binary is never even probed (R2-H1).
  const identity = args.expectedBinaryIdentity ?? captureBinaryIdentity(args.binaryPath);
  if (!identity || !matchesBinaryIdentity(args.binaryPath, identity)) {
    return {
      ok: false,
      failureKind: "execution_failed",
      detail: `Aborted ${args.hostId} global MCP registration: host binary changed identity before preflight probe.`,
    };
  }

  // Re-verify live host state right before mutating so preview->apply drift cannot overwrite a custom entry (closes R2-H1).
  const liveProbe = probeNativeHostMcp({ ...args, env: envRes.env });
  if (liveProbe.state !== "missing") {
    return {
      ok: false,
      failureKind: "execution_failed",
      detail: `Aborted ${args.hostId} global MCP registration: live host state changed to "${liveProbe.state}" (${liveProbe.detail}).`,
    };
  }

  const canonicalHome = existsSync(args.homeDir) ? resolveCanonicalPath(args.homeDir) : resolve(args.homeDir);
  const configPath = resolveHostConfigPathHint(args.hostId, canonicalHome, envRes.env);

  const backupRes = backupExistingHostFileIfPresent({
    filePath: configPath,
    actionId: args.actionId,
    backupRun: args.backupRun,
    trustedBaseDir: canonicalHome,
  });
  if (backupRes.kind === "failed") {
    return {
      ok: false,
      failureKind: "execution_failed",
      detail: `Skipped ${args.hostId} global MCP registration: cannot back up existing config (${backupRes.reason}).`,
      manualCommand: addSpec.display,
    };
  }

  // Re-verify binary identity IMMEDIATELY before invoking `mcp add` (closes mid-reprobe swap R2-H1).
  if (!matchesBinaryIdentity(args.binaryPath, identity)) {
    return {
      ok: false,
      failureKind: "execution_failed",
      detail: `Aborted ${args.hostId} global MCP registration: host binary changed identity before executing add.`,
    };
  }

  const childCwd =
    shouldRunGlobalCliInHomeCwd(args.hostId) && existsSync(canonicalHome) ? canonicalHome : undefined;
  const res = spawnSync(args.binaryPath, addSpec.args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: args.timeoutMs ?? NATIVE_CLI_TIMEOUT_MS,
    env: envRes.env,
    ...(childCwd ? { cwd: childCwd } : {}),
    shell: false,
  });

  if (res.error || res.status !== 0) {
    const errDetail = res.error ? res.error.message : `exit code ${String(res.status)}`;
    return {
      ok: false,
      failureKind: "execution_failed",
      detail: `Native CLI failed (${addSpec.display}: ${errDetail}).`,
      manualCommand: addSpec.display,
    };
  }

  return confirmNativeChange({ ...args, homeDir: canonicalHome, env: envRes.env }, identity, configPath, "add", addSpec.display);
}

function isExactManagedOpenCodeEntry(entry: unknown, expectedCommand: string): boolean {
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    return false;
  }
  const obj = entry as Record<string, unknown>;
  const allowed = new Set(["type", "command", "args", "enabled"]);
  if (Object.keys(obj).some((k) => !allowed.has(k))) {
    return false;
  }
  if (obj.type !== undefined && obj.type !== "local") {
    return false;
  }
  if (obj.enabled !== undefined && typeof obj.enabled !== "boolean") {
    return false;
  }
  return matchesExpectedAcCommand(obj.command, obj.args, expectedCommand);
}

export function verifyOpenCodeRemovalContent(
  raw: string,
  expectedRoot: Record<string, unknown>,
): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
  const parsed = parseStrictJsonObjectNoDuplicates(raw);
  if (!parsed) {
    return { ok: false, reason: "OpenCode config read-back is not strict JSON." };
  }
  const mcp = parsed.mcp;
  if (!mcp || typeof mcp !== "object" || Array.isArray(mcp)) {
    return { ok: false, reason: "OpenCode config read-back is missing the mcp object." };
  }
  const mcpObj = mcp as Record<string, unknown>;
  const servers =
    mcpObj.servers && typeof mcpObj.servers === "object" && !Array.isArray(mcpObj.servers)
      ? (mcpObj.servers as Record<string, unknown>)
      : null;
  if (
    Object.prototype.hasOwnProperty.call(mcpObj, "agentcarry") ||
    (servers !== null && Object.prototype.hasOwnProperty.call(servers, "agentcarry"))
  ) {
    return { ok: false, reason: 'OpenCode config read-back still contains "agentcarry".' };
  }
  if (JSON.stringify(parsed) !== JSON.stringify(expectedRoot)) {
    return {
      ok: false,
      reason: "OpenCode config read-back does not match the expected post-removal content.",
    };
  }
  return { ok: true };
}

export function applyNativeHostMcpRemove(args: {
  readonly hostId: NativeGlobalMcpHostId;
  readonly binaryPath: string;
  readonly expectedBinaryIdentity?: NativeBinaryIdentity;
  readonly homeDir: string;
  readonly command: string;
  readonly backupRun: SetupBackupRun;
  readonly actionId: string;
  readonly globalWriteApproved: true;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}): NativeMcpExecResult {
  if (args.globalWriteApproved !== true) {
    throw new Error(
      "GLOBAL_WRITE_NOT_APPROVED: Refusing to invoke native host MCP remove without explicit human approval.",
    );
  }
  const removeSpecForCapability = getNativeMcpRemoveArgs(args.hostId);
  if (!isNativeGlobalMcpAutoWriteHost(args.hostId)) {
    const display = removeSpecForCapability?.display ?? `${args.hostId} MCP remove`;
    return {
      ok: false,
      failureKind: "manual",
      detail: `Automatic global MCP management is disabled for ${args.hostId} pending verified host config persistence; remove manually via \`${display}\`.`,
      manualCommand: display,
    };
  }
  const envRes = buildVerifiedHostChildEnv(args.hostId, args.homeDir, args.env);
  if (!envRes.ok) {
    return {
      ok: false,
      failureKind: "manual",
      detail: envRes.reason,
    };
  }

  // Verify binary identity BEFORE live probe so a swapped binary is never even probed (R2-H1 / B3-R2 H1).
  const identity = args.expectedBinaryIdentity ?? captureBinaryIdentity(args.binaryPath);
  if (!identity) {
    return { ok: false, failureKind: "manual", detail: `Cannot identify ${args.hostId} binary.` };
  }
  if (!matchesBinaryIdentity(args.binaryPath, identity)) {
    return {
      ok: false,
      failureKind: "execution_failed",
      detail: `Aborted ${args.hostId} global MCP removal: host binary changed identity before preflight probe.`,
    };
  }
  const liveProbe = readNativeHostMcp({ ...args, env: envRes.env }, "remove");
  if (liveProbe.state !== "already_configured") {
    return {
      ok: false,
      failureKind: "manual",
      detail: `Aborted ${args.hostId} global MCP removal: live host state is "${liveProbe.state}" (${liveProbe.detail}).`,
    };
  }

  const canonicalHome = existsSync(args.homeDir) ? resolveCanonicalPath(args.homeDir) : resolve(args.homeDir);
  const configPath = resolveHostConfigPathHint(args.hostId, canonicalHome, envRes.env);
  const removeSpec = getNativeMcpRemoveArgs(args.hostId);

  if (!removeSpec) {
    // OpenCode has no `opencode mcp remove`: validate symlink chain strictly from homeDir (H-05 / R2-M5).
    const relTarget = ".config/opencode/opencode.json";
    try {
      assertNoSymlinkSegments(canonicalHome, relTarget);
    } catch {
      return {
        ok: false,
        failureKind: "manual",
        detail: "Refusing to modify symlinked OpenCode config path; remove `agentcarry` manually.",
      };
    }

    const fullPath = join(canonicalHome, relTarget);
    let ocStat;
    try {
      ocStat = lstatSync(fullPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
        return {
          ok: false,
          failureKind: "manual",
          detail: "OpenCode global config not found at default path; remove `agentcarry` manually.",
        };
      }
      return {
        ok: false,
        failureKind: "execution_failed",
        detail: "Unable to inspect OpenCode global config path; remove `agentcarry` manually.",
      };
    }
    if (!ocStat.isFile() || ocStat.isSymbolicLink()) {
      return {
        ok: false,
        failureKind: "manual",
        detail: "Refusing to modify symlinked or non-regular OpenCode config path; remove `agentcarry` manually.",
      };
    }

    try {
      const snap = readRegularFileSnapshotUnderRoot(canonicalHome, relTarget);
      const parsed = parseStrictJsonObjectNoDuplicates(snap.content);
      if (!parsed || !parsed.mcp || typeof parsed.mcp !== "object" || Array.isArray(parsed.mcp)) {
        return {
          ok: false,
          failureKind: "manual",
          detail:
            "OpenCode has no `mcp remove` subcommand and opencode.json is non-strict; remove `agentcarry` manually.",
        };
      }
      const mcpObj = { ...(parsed.mcp as Record<string, unknown>) };
      const serversObj =
        mcpObj.servers && typeof mcpObj.servers === "object" && !Array.isArray(mcpObj.servers)
          ? (mcpObj.servers as Record<string, unknown>)
          : null;
      const hasInServers =
        serversObj !== null && Object.prototype.hasOwnProperty.call(serversObj, "agentcarry");
      const hasDirect = Object.prototype.hasOwnProperty.call(mcpObj, "agentcarry");
      let removed = false;
      if (hasInServers && hasDirect) {
        removed = false;
      } else if (hasInServers && serversObj) {
        const servers = { ...serversObj };
        if (isExactManagedOpenCodeEntry(servers.agentcarry, args.command)) {
          delete servers.agentcarry;
          mcpObj.servers = servers;
          removed = true;
        }
      } else if (hasDirect) {
        if (isExactManagedOpenCodeEntry(mcpObj.agentcarry, args.command)) {
          delete mcpObj.agentcarry;
          removed = true;
        }
      }
      if (!removed) {
        return {
          ok: false,
          failureKind: "manual",
          detail: "No exact managed AgentCarry entry found in opencode.json; left untouched.",
        };
      }
      const nextRoot = { ...parsed, mcp: mcpObj };
      const serialized = serializeJsonWithinSetupLimit(nextRoot, snap.content);
      if (serialized === null) {
        return {
          ok: false,
          failureKind: "manual",
          detail:
            "Uninstalling AgentCarry from opencode.json would exceed the 128 KiB safety limit; remove `agentcarry` manually.",
        };
      }
      replaceFileSafelyWithBackup({
        authorizedRootPath: canonicalHome,
        relativeTarget: relTarget,
        nextContent: serialized,
        expectedSnapshot: snap,
        backupRun: args.backupRun,
        actionId: args.actionId,
      });
      let readBack;
      try {
        readBack = readRegularFileSnapshotUnderRoot(canonicalHome, relTarget);
      } catch {
        return {
          ok: false,
          failureKind: "execution_failed",
          detail:
            "Unable to read back opencode.json after removal; inspect manually before retrying.",
        };
      }
      const readBackCheck = verifyOpenCodeRemovalContent(readBack.content, nextRoot);
      if (!readBackCheck.ok) {
        return {
          ok: false,
          failureKind: "execution_failed",
          detail: `OpenCode read-back failed after removal (${readBackCheck.reason}); inspect manually before retrying.`,
        };
      }
      return {
        ok: true,
        detail: 'Removed matching "agentcarry" MCP entry from OpenCode global config (backup saved, read-back verified).',
      };
    } catch {
      return {
        ok: false,
        failureKind: "execution_failed",
        detail: "Unable to safely update opencode.json; remove `agentcarry` entry manually.",
      };
    }
  }

  const backupRes = backupExistingHostFileIfPresent({
    filePath: configPath,
    actionId: args.actionId,
    backupRun: args.backupRun,
    trustedBaseDir: canonicalHome,
  });
  if (backupRes.kind === "failed") {
    return {
      ok: false,
      failureKind: "execution_failed",
      detail: `Skipped ${args.hostId} global MCP removal: cannot back up existing config (${backupRes.reason}).`,
      manualCommand: removeSpec.display,
    };
  }

  if (!matchesBinaryIdentity(args.binaryPath, identity)) {
    return { ok: false, failureKind: "execution_failed", detail: `Aborted ${args.hostId} removal: host binary changed.` };
  }
  const childCwd =
    shouldRunGlobalCliInHomeCwd(args.hostId) && existsSync(canonicalHome) ? canonicalHome : undefined;
  const res = spawnSync(args.binaryPath, removeSpec.args, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: args.timeoutMs ?? NATIVE_CLI_TIMEOUT_MS,
    env: envRes.env,
    ...(childCwd ? { cwd: childCwd } : {}),
    shell: false,
  });

  if (res.error || res.status !== 0) {
    const errDetail = res.error ? res.error.message : `exit code ${String(res.status)}`;
    return {
      ok: false,
      failureKind: "execution_failed",
      detail: `Native CLI remove failed (${removeSpec.display}: ${errDetail}).`,
      manualCommand: removeSpec.display,
    };
  }

  return confirmNativeChange({ ...args, homeDir: canonicalHome, env: envRes.env }, identity, configPath, "remove", removeSpec.display);
}
