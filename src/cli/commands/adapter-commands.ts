import { parseArgs } from "node:util";

import {
  CLAUDE_CHECKPOINT_EVENTS,
  DEFAULT_HOST_CAPABILITY_MATRIX,
  buildIncrementalDeltaReminder,
  buildScopedColdreadPrompt,
  handleClaudeCheckpointHook,
  handleClaudeSessionStartHook,
  parseClaudeCheckpointInput,
  parseClaudeSessionStartInput,
  renderAgentsRulesBridge,
  renderAntigravityMcpConfig,
  renderClaudeCodeHookConfig,
  renderCodexMcpConfig,
  renderColdreadScore,
  renderCursorMcpConfig,
  renderCursorRulesMdc,
  renderGeminiCliConfig,
  scoreScopedColdreadAnswer,
} from "../../adapters/index.js";
import { readSmallRegularFileNoFollow } from "../../core/index.js";
import { startStdioMcpServer } from "../../mcp/index.js";
import {
  DEFAULT_IO,
  parseBudgetFlag,
  readStdinUtf8Bounded,
  rejectEmptyStringFlags,
  type CliIo,
} from "../shared.js";

const MCP_HELP_TEXT = `Usage: ac mcp [options]

Start the strictly scope-bound standard stdio MCP server (7 tools, additionalProperties=false).
Scope (project_id + scope_id) is locked from startup cwd and never exposed as a model parameter.
In non-Git or uninitialized directories it completes handshake in read-only standby mode
(advertising the 7 static tool schemas while failing closed with SCOPE_UNINITIALIZED on every call)
instead of failing startup; DB/path-escape errors still fail closed.

Options:
  --cwd <path>       Target directory inside an initialized Git repository (default: current directory)
  --home <path>      Override AgentCarry home directory (default: $AGENTCARRY_HOME or ~/.agentcarry)
  -h, --help         Show mcp help
`;

const HOOK_HELP_TEXT = `Usage:
  ac hook claude-session-start [--cwd <path>] [--home <path>] [--budget <tokens>]
  ac hook claude-checkpoint [--event PreCompact|Stop|SessionEnd] [--cwd <path>] [--home <path>] [--throttle-sec <n>]
  ac hook delta [--cwd <path>] [--home <path>] [--last-fingerprint <sha>] [--json]

Host hook and event-driven incremental delta entrypoints (never modifies global host configs).
ac hook claude-checkpoint records a deterministic recovery checkpoint for PreCompact/Stop/SessionEnd,
is strictly fail-open (always exit 0 + {"continue":true,"suppressOutput":true} on runtime failures),
ignores stdin project_id/scope_id/transcript_path, and never overwrites handoffs or hibernates projects.
`;

const ADAPTER_HELP_TEXT = `Usage:
  ac adapter matrix [--json]
  ac adapter claude-config [--command <cmd>]
  ac adapter codex-config [--cwd <path>] [--command <cmd>] [--server-name <name>]
  ac adapter cursor-config [--cwd <path>] [--command <cmd>] [--server-name <name>]
  ac adapter cursor-rules
  ac adapter antigravity-config [--cwd <path>] [--command <cmd>] [--server-name <name>]
  ac adapter gemini-config [--cwd <path>] [--command <cmd>] [--server-name <name>]
  ac adapter agents-bridge

Inspect host capability matrix or print read-only config/rule snippets without modifying host files.
`;

const COLDREAD_HELP_TEXT = `Usage:
  ac coldread prompt [--cwd <path>] [--home <path>] [--json]
  ac coldread score --answer-file <path> [--cwd <path>] [--home <path>] [--json]

Cross-host handoff fidelity regression helper (5-question cold-read prompt + form-only scorer).
`;

export function handleHookCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(HOOK_HELP_TEXT);
    return 0;
  }

  if (sub === "claude-session-start") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          cwd: { type: "string" },
          home: { type: "string" },
          budget: { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac hook claude-session-start": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(HOOK_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }
    let tokenBudget: number | undefined;
    if (typeof parsed.values.budget === "string") {
      const validated = parseBudgetFlag(parsed.values.budget, io);
      if (validated === null) return 2;
      tokenBudget = validated;
    }

    try {
      const stdinRaw = readStdinUtf8Bounded(io);
      const hookInput = parseClaudeSessionStartInput(stdinRaw);
      const result = handleClaudeSessionStartHook(hookInput, {
        ...(typeof parsed.values.cwd === "string" ? { cwdOverride: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(tokenBudget !== undefined ? { tokenBudget } : {}),
      });
      io.stdout(`${JSON.stringify(result.protocolOutput)}\n`);
      return 0;
    } catch (error) {
      io.stderr(`ac hook claude-session-start failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "claude-checkpoint") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          event: { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          "throttle-sec": { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac hook claude-checkpoint": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(HOOK_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "event", "throttle-sec"], io)) {
      return 2;
    }
    const eventInput = typeof parsed.values.event === "string" ? parsed.values.event.trim() : undefined;
    if (eventInput !== undefined && !(CLAUDE_CHECKPOINT_EVENTS as readonly string[]).includes(eventInput)) {
      io.stderr(`Invalid --event for "ac hook claude-checkpoint": expected one of ${CLAUDE_CHECKPOINT_EVENTS.join("|")}\n`);
      return 2;
    }
    let throttleMs: number | undefined;
    if (typeof parsed.values["throttle-sec"] === "string") {
      const rawSec = parsed.values["throttle-sec"].trim();
      const seconds = Number(rawSec);
      if (!/^\d+(?:\.\d+)?$/.test(rawSec) || !Number.isFinite(seconds) || seconds < 0 || seconds > 86400) {
        io.stderr(
          `Invalid --throttle-sec for "ac hook claude-checkpoint": expected a number in [0, 86400]\n`,
        );
        return 2;
      }
      throttleMs = Math.floor(seconds * 1000);
    }

    let stdinRaw = "";
    try {
      stdinRaw = readStdinUtf8Bounded(io);
      const hookInput = parseClaudeCheckpointInput(stdinRaw);
      const result = handleClaudeCheckpointHook(hookInput, {
        ...(typeof parsed.values.cwd === "string" ? { cwdOverride: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(eventInput !== undefined ? { event: eventInput as (typeof CLAUDE_CHECKPOINT_EVENTS)[number] } : {}),
        ...(throttleMs !== undefined ? { throttleMs } : {}),
      });
      io.stdout(`${JSON.stringify(result.protocolOutput)}\n`);
      // Strict fail-open: recording failures never block the host hook protocol.
      return 0;
    } catch {
      // Malformed stdin JSON still fails open (never blocks Claude Code host flow).
      io.stdout(`${JSON.stringify({ continue: true, suppressOutput: true })}\n`);
      return 0;
    }
  }

  if (sub === "delta") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          cwd: { type: "string" },
          home: { type: "string" },
          "last-fingerprint": { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac hook delta": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(HOOK_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }

    try {
      const result = buildIncrementalDeltaReminder({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(typeof parsed.values["last-fingerprint"] === "string"
          ? { lastKnownFingerprint: parsed.values["last-fingerprint"] }
          : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.changed && result.injectionText) {
        io.stdout(result.injectionText);
      }
      return 0;
    } catch (error) {
      io.stderr(`ac hook delta failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown hook subcommand: ${sub}\nRun "ac hook --help" for usage.\n`);
  return 2;
}

export function handleAdapterCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(ADAPTER_HELP_TEXT);
    return 0;
  }

  if (sub === "matrix") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter matrix": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(ADAPTER_HELP_TEXT);
      return 0;
    }
    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(DEFAULT_HOST_CAPABILITY_MATRIX, null, 2)}\n`);
    } else {
      for (const item of DEFAULT_HOST_CAPABILITY_MATRIX) {
        io.stdout(
          `${item.hostId} (${item.displayName}) | verified=${item.verified} | sessionStart=${item.capabilities.sessionStartInjection} | mcp=${item.capabilities.stdioMcp} | fallback=${item.fallbackEntrypoint}\n`,
        );
      }
    }
    return 0;
  }

  if (sub === "claude-config") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          command: { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter claude-config": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(ADAPTER_HELP_TEXT);
      return 0;
    }
    try {
      io.stdout(
        renderClaudeCodeHookConfig({
          ...(typeof parsed.values.command === "string" && parsed.values.command.trim()
            ? { command: parsed.values.command.trim() }
            : {}),
        }),
      );
      return 0;
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter claude-config": ${(error as Error).message}\n`);
      return 2;
    }
  }

  if (sub === "codex-config") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          cwd: { type: "string" },
          command: { type: "string" },
          "server-name": { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter codex-config": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(ADAPTER_HELP_TEXT);
      return 0;
    }
    try {
      io.stdout(
        renderCodexMcpConfig({
          ...(typeof parsed.values.cwd === "string" && parsed.values.cwd.trim()
            ? { cwd: parsed.values.cwd.trim() }
            : {}),
          ...(typeof parsed.values.command === "string" && parsed.values.command.trim()
            ? { command: parsed.values.command.trim() }
            : {}),
          ...(typeof parsed.values["server-name"] === "string" &&
          parsed.values["server-name"].trim()
            ? { serverName: parsed.values["server-name"].trim() }
            : {}),
        }),
      );
      return 0;
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter codex-config": ${(error as Error).message}\n`);
      return 2;
    }
  }

  if (sub === "cursor-config" || sub === "antigravity-config" || sub === "gemini-config") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          cwd: { type: "string" },
          command: { type: "string" },
          "server-name": { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter ${sub}": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(ADAPTER_HELP_TEXT);
      return 0;
    }
    const opts = {
      ...(typeof parsed.values.cwd === "string" && parsed.values.cwd.trim()
        ? { cwd: parsed.values.cwd.trim() }
        : {}),
      ...(typeof parsed.values.command === "string" && parsed.values.command.trim()
        ? { command: parsed.values.command.trim() }
        : {}),
      ...(typeof parsed.values["server-name"] === "string" &&
      parsed.values["server-name"].trim()
        ? { serverName: parsed.values["server-name"].trim() }
        : {}),
    };
    try {
      const rendered =
        sub === "cursor-config"
          ? renderCursorMcpConfig(opts)
          : sub === "antigravity-config"
            ? renderAntigravityMcpConfig(opts)
            : renderGeminiCliConfig(opts);
      io.stdout(rendered);
      return 0;
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter ${sub}": ${(error as Error).message}\n`);
      return 2;
    }
  }

  if (sub === "cursor-rules") {
    io.stdout(renderCursorRulesMdc());
    return 0;
  }

  if (sub === "agents-bridge") {
    io.stdout(renderAgentsRulesBridge());
    return 0;
  }

  io.stderr(`Unknown adapter subcommand: ${sub}\nRun "ac adapter --help" for usage.\n`);
  return 2;
}

export function handleColdreadCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(COLDREAD_HELP_TEXT);
    return 0;
  }

  if (sub === "prompt") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac coldread prompt": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(COLDREAD_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }
    try {
      const built = buildScopedColdreadPrompt({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(built, null, 2)}\n`);
      } else {
        io.stdout(built.prompt);
      }
      return 0;
    } catch (error) {
      io.stderr(`ac coldread prompt failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "score") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          "answer-file": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac coldread score": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(COLDREAD_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }

    try {
      let answerText: string;
      if (typeof parsed.values["answer-file"] === "string") {
        const answerPath = parsed.values["answer-file"].trim();
        if (!answerPath) {
          io.stderr('Invalid --answer-file value: must not be empty\n');
          return 2;
        }
        // Uses O_NOFOLLOW + O_NONBLOCK + bounded chunked reading (closing Codex M1 & GLM H-2).
        answerText = readSmallRegularFileNoFollow(answerPath, 256 * 1024);
      } else {
        answerText = readStdinUtf8Bounded(io);
      }

      const scored = scoreScopedColdreadAnswer({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        answerText,
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(scored, null, 2)}\n`);
      } else {
        io.stdout(renderColdreadScore(scored));
      }
      return scored.exitCode;
    } catch (error) {
      io.stderr(`ac coldread score failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown coldread subcommand: ${sub}\nRun "ac coldread --help" for usage.\n`);
  return 2;
}

export function parseMcpCliArgs(
  args: readonly string[],
  io: CliIo,
):
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly exitCode: number }
  | { readonly kind: "run"; readonly cwd?: string; readonly homeDir?: string } {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    io.stderr(`Invalid arguments for "ac mcp": ${(error as Error).message}\n`);
    return { kind: "error", exitCode: 2 };
  }
  if (parsed.values.help) {
    io.stdout(MCP_HELP_TEXT);
    return { kind: "help" };
  }
  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
    return { kind: "error", exitCode: 2 };
  }
  return {
    kind: "run",
    ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
    ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
  };
}

export async function runMcpCliAsync(
  args: readonly string[],
  io: CliIo = DEFAULT_IO,
): Promise<number> {
  const parsed = parseMcpCliArgs(args, io);
  if (parsed.kind === "help") {
    return 0;
  }
  if (parsed.kind === "error") {
    return parsed.exitCode;
  }
  try {
    await startStdioMcpServer({
      ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
      ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
    });
    return 0;
  } catch (error) {
    io.stderr(`ac mcp failed to start: ${(error as Error).message}\n`);
    return 1;
  }
}
