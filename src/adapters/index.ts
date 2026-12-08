/**
 * Capability-matrix host adapter contracts (DEC-01 / Phase 0 audit L2).
 * Hook capabilities remain explicitly unverified (`false`) until empirically
 * validated against a pinned host version and invocation mode in AC-008.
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
  readonly capabilities: HostCapabilities;
  readonly fallbackEntrypoint: "cli-wrapper" | "rules-bridge" | "mcp";
}

export const DEFAULT_HOST_CAPABILITY_MATRIX: readonly HostAdapterDescriptor[] = [
  {
    hostId: "claude-code",
    displayName: "Claude Code",
    verified: false,
    capabilities: {
      sessionStartInjection: false,
      preToolBlock: false,
      postToolContext: false,
      postCompactRecovery: false,
      stdioMcp: false,
    },
    fallbackEntrypoint: "cli-wrapper",
  },
  {
    hostId: "codex-cli",
    displayName: "Codex CLI",
    verified: false,
    capabilities: {
      sessionStartInjection: false,
      preToolBlock: false,
      postToolContext: false,
      postCompactRecovery: false,
      stdioMcp: false,
    },
    fallbackEntrypoint: "cli-wrapper",
  },
  {
    hostId: "generic-agent",
    displayName: "Generic CLI / IDE Agent",
    verified: false,
    capabilities: {
      sessionStartInjection: false,
      preToolBlock: false,
      postToolContext: false,
      postCompactRecovery: false,
      stdioMcp: false,
    },
    fallbackEntrypoint: "rules-bridge",
  },
];
