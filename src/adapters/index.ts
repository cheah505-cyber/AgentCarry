/**
 * Capability-matrix host adapter contracts (DEC-01 / Pre-Phase 0 review).
 * Avoids blanket Tier 1 assumptions across heterogeneous Agent hosts.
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
  readonly minVerifiedVersion?: string;
  readonly capabilities: HostCapabilities;
  readonly fallbackEntrypoint: "cli-wrapper" | "rules-bridge" | "mcp";
}

export const DEFAULT_HOST_CAPABILITY_MATRIX: readonly HostAdapterDescriptor[] = [
  {
    hostId: "claude-code",
    displayName: "Claude Code",
    capabilities: {
      sessionStartInjection: true,
      preToolBlock: true,
      postToolContext: true,
      postCompactRecovery: true,
      stdioMcp: true,
    },
    fallbackEntrypoint: "cli-wrapper",
  },
  {
    hostId: "codex-cli",
    displayName: "Codex CLI",
    capabilities: {
      sessionStartInjection: true,
      preToolBlock: true,
      postToolContext: true,
      postCompactRecovery: false,
      stdioMcp: true,
    },
    fallbackEntrypoint: "cli-wrapper",
  },
  {
    hostId: "generic-agent",
    displayName: "Generic CLI / IDE Agent",
    capabilities: {
      sessionStartInjection: false,
      preToolBlock: false,
      postToolContext: false,
      postCompactRecovery: false,
      stdioMcp: true,
    },
    fallbackEntrypoint: "rules-bridge",
  },
];
