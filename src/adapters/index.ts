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
    verified: true,
    minVerifiedVersion: "2.1.339",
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
      "Live-verified on Claude Code 2.1.339 (2026-12-09): SessionStart hook auto-injection and stdio MCP (`ac mcp`, 6 tools) passed 5-task / 3-switch cross-host signoff with Codex CLI (4/4 first-step accuracy, 0 human corrections); see docs/reviews/2026-12-09-ac008-live-signoff.md.",
  },
  {
    hostId: "codex-cli",
    displayName: "Codex CLI",
    verified: true,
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
      "Live-verified on codex-cli 0.174.0 (2026-12-09): explicit `ac` CLI + AGENTS.md bridge + stdio MCP (`ac mcp`, 4 tools) passed 5-task / 3-switch cross-host signoff with Claude Code (4/4 first-step accuracy, 0 human corrections); see docs/reviews/2026-12-09-ac008-live-signoff.md.",
  },
  {
    hostId: "cursor",
    displayName: "Cursor CLI",
    verified: true,
    minVerifiedVersion: "2026.12.04",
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
      "Live-verified on cursor-agent 2026.12.04-3564be9 CLI (desktop IDE not separately tested; 2026-12-09): `.cursor/mcp.json` + `.cursor/rules/agentcarry.mdc` + stdio MCP (`carry_prime`/`carry_task_claim`/`carry_handoff_save`) + `ac verify`/`task done` completed zero-copy cold handoff from Antigravity; see docs/reviews/2026-12-09-ecosystem-live-signoff.md.",
  },
  {
    hostId: "antigravity",
    displayName: "Google Antigravity",
    verified: true,
    minVerifiedVersion: "1.5.26",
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
      "Live-verified on agy 1.5.26 (2026-12-09): `mcp_config.json` + `AGENTS.md` bridge auto-discovered and invoked all 7 stdio MCP tools (`carry_prime`, `carry_handoff_show/save`, `carry_task_list/claim/done`, `carry_memory_propose`) in cross-host signoff with Cursor; see docs/reviews/2026-12-09-ecosystem-live-signoff.md.",
  },
  {
    hostId: "pi",
    displayName: "Pi Coding Agent",
    verified: true,
    minVerifiedVersion: "1.8.0",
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
      "Live-verified on Pi Coding Agent 1.8.0 (2026-12-10): `ac setup --apply` + `AGENTS.md` bridge + `ac prime --path` L2 rule hit + `ac verify`/`task done`/`provenance`/`handoff` completed zero-copy cross-host signoff with OpenClaw (2/2 tasks, 17/17 unit tests, 0 corrections); see docs/reviews/2026-12-10-pi-openclaw-live-signoff.md.",
  },
  {
    hostId: "hermes",
    displayName: "Hermes Agent",
    verified: true,
    minVerifiedVersion: "0.21.1",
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
      "Live-verified on Hermes Agent v0.21.1 (2026-12-09): `ac setup --apply` + `AGENTS.md` bridge + `ac prime --path` L2 rule hit + `ac verify`/`task done`/`provenance`/`handoff` completed zero-copy cross-host signoff with Cursor CLI (2/2 tasks, 16/16 unit tests, 0 corrections); see docs/reviews/2026-12-09-hermes-cursor-live-signoff.md.",
  },
  {
    hostId: "openclaw",
    displayName: "OpenClaw",
    verified: true,
    minVerifiedVersion: "2026.12.6",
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
      "Live-verified on OpenClaw 2026.12.6 (2026-12-10): `ac setup --apply` + `AGENTS.md` bridge + `ac prime --path` L2 rule hit + `ac verify`/`task done`/`provenance`/`handoff` + low-trust proposal gate completed zero-copy cross-host signoff with Pi Coding Agent (2/2 tasks, 17/17 unit tests, 0 corrections); see docs/reviews/2026-12-10-pi-openclaw-live-signoff.md.",
  },
  {
    hostId: "gemini-cli",
    displayName: "Gemini CLI",
    verified: true,
    minVerifiedVersion: "0.71.1",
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
      "Live-verified on Gemini CLI 0.71.1 (2026-12-16): `.gemini/settings.json` (`trust: false`) create/idempotent/uninstall and native `gemini mcp add/list/remove -s user` passed isolated binary verification.",
  },
  {
    hostId: "github-copilot",
    displayName: "GitHub Copilot CLI",
    verified: true,
    minVerifiedVersion: "1.0.127",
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
      "Live-verified on GitHub Copilot CLI 1.0.127 (2026-12-16): native `copilot mcp add/list --json/remove` against `~/.copilot/mcp-config.json` + `AGENTS.md` bridge passed isolated binary verification.",
  },
  {
    hostId: "grok-build",
    displayName: "Grok Build",
    verified: true,
    minVerifiedVersion: "1.0.112",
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
      "Live-verified on Grok Build 1.0.112 (2026-12-16): native `grok mcp add/list/list-tools/remove -s user` against `~/.grok/config.toml` verified all 7 AgentCarry MCP tools.",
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
  CLAUDE_CHECKPOINT_EVENTS,
  handleClaudeCheckpointHook,
  handleClaudeSessionStartHook,
  isClaudeCheckpointEvent,
  parseClaudeCheckpointInput,
  parseClaudeSessionStartInput,
  renderClaudeCodeHookConfig,
  type ClaudeCheckpointEvent,
  type ClaudeCheckpointHookInput,
  type ClaudeCheckpointHookOptions,
  type ClaudeCheckpointHookResult,
  type ClaudeCheckpointProtocolOutput,
  type ClaudeSessionStartHookInput,
  type ClaudeSessionStartHookResult,
  type ClaudeSessionStartOptions,
  type ClaudeSessionStartProtocolOutput,
} from "./claude-code.js";
export {
  AGENTS_MEMORY_BOUNDARY_RULE,
  LEGACY_AGENTS_RULES_BRIDGES,
  MEMORY_BOUNDARY_RULE_MARKER,
  renderAgentsRulesBridge,
  renderCodexMcpConfig,
  type CodexMcpConfigOptions,
} from "./codex-cli.js";
export {
  renderAntigravityMcpConfig,
  renderCursorMcpConfig,
  renderCursorRulesMdc,
  renderGeminiCliConfig,
  type EcosystemMcpConfigOptions,
} from "./ecosystem-hosts.js";
export {
  DELTA_TAIL_MARKER,
  buildIncrementalDeltaReminder,
  compilePrimeWithDeltaFingerprint,
  type PrimeWithFingerprintOptions,
  type PrimeWithFingerprintResult,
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
export {
  SUPPORTED_SETUP_HOSTS,
  SUPPORTED_SETUP_PROFILES,
  applySetup,
  findExecutableOnPath,
  inspectSetup,
  sanitizeSetupInspectForJson,
  uninstallSetup,
  validateSetupProfile,
  type DetectedHostStatus,
  type SetupActionKind,
  type SetupActionStatus,
  type SetupApplyActionOutcome,
  type SetupApplyResult,
  type SetupHostId,
  type SetupInspectResult,
  type SetupOptions,
  type SetupPathVisibility,
  type SetupPlanAction,
  type SetupProfile,
  type SetupRepositoryStatus,
  type SetupSelfCheckSummary,
  type SetupSharedSkillStatus,
  type SetupUninstallOutcome,
  type SetupUninstallResult,
} from "./setup.js";
export {
  AGENTS_BRIDGE_END_MARKER,
  AGENTS_BRIDGE_START_MARKER,
  inspectAgentsMdMerge,
  inspectAgentsMdUninstall,
  inspectClaudeHookJsonMerge,
  inspectClaudeHookJsonUninstall,
  inspectHostPointerBridgeMerge,
  inspectHostPointerBridgeUninstall,
  inspectMcpServersJsonMerge,
  inspectMcpServersJsonUninstall,
  parseStrictJsonObjectNoDuplicates,
  renderManagedAgentsBridgeBlock,
  renderManagedHostPointerBridgeBlock,
  validateSetupCommand,
  type ExistingFileSnapshot,
  type HostFileBackupResult,
  type MergeInspectionResult,
  type SetupBackupEntry,
  type SetupBackupRun,
  type UninstallInspectionResult,
} from "./setup-merge.js";
export {
  NATIVE_GLOBAL_MCP_HOSTS,
  getNativeMcpAddArgs,
  getNativeMcpRemoveArgs,
  inspectJsonMcpList,
  inspectTextMcpList,
  isNativeGlobalMcpAutoWriteHost,
  isNativeGlobalMcpHost,
  probeNativeHostMcp,
  resolveHostConfigPathHint,
  verifyOpenCodeRemovalContent,
  type NativeGlobalMcpHostId,
  type NativeMcpExecResult,
  type NativeMcpProbeResult,
  type NativeMcpProbeState,
} from "./host-native-mcp.js";
