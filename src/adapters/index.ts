/**
 * Capability-matrix host adapter contracts & concrete AC-008 adapters (DEC-01).
 * `verified` stays explicitly `false` until empirically validated against a live
 * host binary on this machine (honest capability reporting).
 */

export interface HostCapabilities {
  readonly sessionStartInjection: boolean;
  readonly preToolBlock: boolean;
  readonly postToolContext: boolean;
  readonly postCompactRecovery: boolean;
  readonly stdioMcp: boolean;
}

export interface HostAdapterDescriptor {
  readonly hostId: string;
  readonly displayName: string;
  readonly verified: boolean;
  readonly minVerifiedVersion?: string;
  readonly protocolAdapterImplemented: boolean;
  readonly capabilities: HostCapabilities;
  readonly fallbackEntrypoint: "cli-wrapper" | "rules-bridge" | "mcp";
  readonly notes: string;
}

export const DEFAULT_HOST_CAPABILITY_MATRIX: readonly HostAdapterDescriptor[] = [
  {
    hostId: "claude-code",
    displayName: "Claude Code",
    verified: false,
    protocolAdapterImplemented: true,
    capabilities: {
      sessionStartInjection: true,
      preToolBlock: false,
      postToolContext: false,
      postCompactRecovery: true,
      stdioMcp: true,
    },
    fallbackEntrypoint: "cli-wrapper",
    notes:
      "SessionStart hook adapter (`ac hook claude-session-start`) and stdio MCP (`ac mcp`) implemented and protocol-tested; live Claude Code binary verification pending (`claude` not installed in local test env).",
  },
  {
    hostId: "codex-cli",
    displayName: "Codex CLI",
    verified: false,
    minVerifiedVersion: "0.174.0",
    protocolAdapterImplemented: true,
    capabilities: {
      sessionStartInjection: false,
      preToolBlock: false,
      postToolContext: false,
      postCompactRecovery: false,
      stdioMcp: true,
    },
    fallbackEntrypoint: "cli-wrapper",
    notes:
      "Detected codex-cli 0.174.0 locally; explicit CLI + `.codex/config.toml` stdio MCP (`ac mcp`) + AGENTS.md bridge implemented and protocol-tested; live 5-task interactive cross-host signoff pending.",
  },
  {
    hostId: "generic-agent",
    displayName: "Generic CLI / IDE Agent",
    verified: true,
    protocolAdapterImplemented: true,
    capabilities: {
      sessionStartInjection: false,
      preToolBlock: false,
      postToolContext: false,
      postCompactRecovery: false,
      stdioMcp: true,
    },
    fallbackEntrypoint: "rules-bridge",
    notes:
      "Vendor-neutral fallback via `AGENTS.md` bridge + explicit `ac` CLI + optional scoped stdio MCP.",
  },
];

export {
  handleClaudeSessionStartHook,
  parseClaudeSessionStartInput,
  renderClaudeCodeHookConfig,
  type ClaudeSessionStartHookInput,
  type ClaudeSessionStartHookResult,
  type ClaudeSessionStartOptions,
  type ClaudeSessionStartProtocolOutput,
} from "./claude-code.js";
export {
  renderAgentsRulesBridge,
  renderCodexMcpConfig,
  type CodexMcpConfigOptions,
} from "./codex-cli.js";
export {
  DELTA_TAIL_MARKER,
  buildIncrementalDeltaReminder,
  type ScopeDeltaOptions,
  type ScopeDeltaResult,
} from "./delta-reminder.js";
export {
  COLDREAD_FORM_ONLY_NOTICE,
  buildColdreadPrompt,
  buildScopedColdreadPrompt,
  renderColdreadScore,
  scoreColdreadAnswer,
  scoreScopedColdreadAnswer,
  type ColdreadCheckItem,
  type ColdreadCheckStatus,
  type ColdreadExpectedState,
  type ColdreadPromptContext,
  type ColdreadScoreResult,
} from "./coldread.js";
