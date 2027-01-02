/**
 * Minimal structural types for Pi Coding Agent (`@earendil-works/pi-coding-agent`)
 * extensions. Keeping these structural avoids adding a runtime or dev dependency
 * on host-provided Pi packages while remaining strictly type-checked.
 */

export interface PiSystemPromptOptions {
  readonly cwd?: string;
  readonly selectedTools?: string[];
  readonly sections: Record<string, string>;
  readonly promptGuidelines?: string[];
  readonly [key: string]: unknown;
}

export interface PiUiContext {
  notify(message: string, level?: "info" | "warning" | "error"): void;
  setStatus(key: string, text: string | undefined): void;
  confirm(title: string, message: string): Promise<boolean>;
}

export interface PiSessionContextEntry {
  readonly type: string;
  readonly customType?: string;
  readonly details?: unknown;
}

export interface PiSessionManager {
  buildContextEntries?(): readonly PiSessionContextEntry[];
  getBranch?(): readonly PiSessionContextEntry[];
}

export interface PiExtensionContext {
  readonly cwd: string;
  readonly hasUI: boolean;
  readonly ui: PiUiContext;
  readonly agent?: {
    readonly kind?: string;
  };
  readonly sessionManager?: PiSessionManager;
}

export interface PiSessionStartEvent {
  readonly reason?: string;
  readonly previousSessionFile?: string;
}

export interface PiSessionCompactEvent {
  readonly reason?: string;
}

export interface PiSessionTreeEvent {
  readonly newLeafId?: string | null;
  readonly oldLeafId?: string | null;
  readonly summaryEntry?: unknown;
  readonly fromExtension?: boolean;
}

export interface PiSessionShutdownEvent {
  readonly reason?: string;
}

export interface PiBeforeAgentStartEvent {
  readonly messageType?: "user" | "custom";
  readonly prompt?: string;
  readonly systemPrompt: string;
  readonly systemPromptOptions: PiSystemPromptOptions;
}

export interface PiBeforeAgentStartResult {
  readonly message?: {
    readonly customType: string;
    readonly content: string;
    readonly display: boolean;
    readonly details?: Readonly<Record<string, unknown>>;
  };
  readonly systemPrompt?: string;
}

export interface PiCommandSpec {
  readonly description: string;
  handler(args: string, ctx: PiExtensionContext): Promise<void> | void;
}

export interface PiExtensionAPI {
  on(
    event: "session_start",
    handler: (event: PiSessionStartEvent, ctx: PiExtensionContext) => Promise<void> | void,
  ): void;
  on(
    event: "session_compact",
    handler: (event: PiSessionCompactEvent, ctx: PiExtensionContext) => Promise<void> | void,
  ): void;
  on(
    event: "session_tree",
    handler: (event: PiSessionTreeEvent, ctx: PiExtensionContext) => Promise<void> | void,
  ): void;
  on(
    event: "session_shutdown",
    handler: (event: PiSessionShutdownEvent, ctx: PiExtensionContext) => Promise<void> | void,
  ): void;
  on(
    event: "before_agent_start",
    handler: (
      event: PiBeforeAgentStartEvent,
      ctx: PiExtensionContext,
    ) => Promise<PiBeforeAgentStartResult | void> | PiBeforeAgentStartResult | void,
  ): void;
  registerCommand(name: string, spec: PiCommandSpec): void;
}
