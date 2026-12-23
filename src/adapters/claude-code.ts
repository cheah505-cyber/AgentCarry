import {
  NotAGitRepositoryError,
  ScopeNotInitializedError,
  RECOVERY_HOOK_TIMEOUT_MS,
  RECOVERY_HOOK_THROTTLE_MS,
  recordScopedRecoveryCheckpoint,
  primeScope,
  readExistingManifest,
  resolveGitContext,
} from "../core/index.js";
import { sanitizeTerminalInline, scanTextForSecrets } from "../security/index.js";

/**
 * Claude Code SessionStart hook adapter (DEC-01 / AC-008).
 * - Never trusts caller-supplied project_id or scope_id from stdin JSON.
 * - Resolves the bound scope strictly from cwd -> Git root/worktree/ref.
 * - Fails open on uninitialized repos so Claude Code startup is never blocked.
 * - Emits a single visible systemMessage only when the repository already carries
 *   `.agentcarry/project.toml` but the current worktree/branch scope is unbound.
 * - Never auto-edits ~/.claude/ global configuration.
 */

function hookHasProjectManifest(effectiveCwd: string | undefined, error: unknown): boolean {
  const cwd = effectiveCwd ?? process.cwd();
  if (error instanceof ScopeNotInitializedError) {
    try {
      const git = resolveGitContext(cwd);
      return readExistingManifest(git.worktreePath) !== null;
    } catch {
      return false;
    }
  }
  try {
    return readExistingManifest(cwd) !== null;
  } catch {
    return false;
  }
}

export interface ClaudeSessionStartHookInput {
  readonly session_id?: string;
  readonly cwd?: string;
  readonly source?: string;
  readonly hook_event_name?: string;
  readonly transcript_path?: string;
  readonly [key: string]: unknown;
}

export interface ClaudeSessionStartProtocolOutput {
  readonly continue: true;
  readonly suppressOutput?: boolean;
  readonly systemMessage?: string;
  readonly hookSpecificOutput?: {
    readonly hookEventName: "SessionStart";
    readonly additionalContext: string;
  };
}

export interface ClaudeSessionStartHookResult {
  readonly protocolOutput: ClaudeSessionStartProtocolOutput;
  readonly bound: boolean;
  readonly projectId?: string;
  readonly scopeId?: string;
  readonly staticPrefixSha256?: string;
  readonly totalTokens?: number;
  readonly source: string;
  readonly skipReason?: string;
}

export interface ClaudeSessionStartOptions {
  readonly cwdOverride?: string;
  readonly homeDir?: string;
  readonly tokenBudget?: number;
}

export function parseClaudeSessionStartInput(rawStdin: string): ClaudeSessionStartHookInput {
  const trimmed = rawStdin.trim();
  if (!trimmed) {
    return {};
  }
  const parsed: unknown = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Claude SessionStart hook stdin must be a JSON object");
  }
  return parsed as ClaudeSessionStartHookInput;
}

export function handleClaudeSessionStartHook(
  input: ClaudeSessionStartHookInput,
  options: ClaudeSessionStartOptions = {},
): ClaudeSessionStartHookResult {
  const source =
    typeof input.source === "string" && input.source.trim().length > 0
      ? input.source.trim()
      : "startup";

  // Strictly ignore any untrusted project_id/scope_id fields in stdin; resolve exclusively from cwd.
  const effectiveCwd =
    options.cwdOverride ??
    (typeof input.cwd === "string" && input.cwd.trim().length > 0 ? input.cwd.trim() : undefined);

  try {
    const compiled = primeScope({
      ...(effectiveCwd !== undefined ? { cwd: effectiveCwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      ...(options.tokenBudget !== undefined ? { tokenBudget: options.tokenBudget } : {}),
      changedPaths: true,
    });

    return {
      protocolOutput: {
        continue: true,
        hookSpecificOutput: {
          hookEventName: "SessionStart",
          additionalContext: compiled.fullText,
        },
      },
      bound: true,
      projectId: compiled.projectId,
      scopeId: compiled.scopeId,
      staticPrefixSha256: compiled.staticPrefixSha256,
      totalTokens: compiled.totalTokens,
      source,
    };
  } catch (error) {
    if (error instanceof NotAGitRepositoryError || error instanceof ScopeNotInitializedError) {
      if (hookHasProjectManifest(effectiveCwd, error)) {
        const notice =
          error instanceof ScopeNotInitializedError
            ? 'AgentCarry: this repository worktree/branch is unbound; run "ac init" to enable continuity rules and verification.'
            : 'AgentCarry: this directory is not inside a Git repository; run "ac init" inside an AgentCarry repository.';
        return {
          protocolOutput: {
            continue: true,
            systemMessage: notice,
          },
          bound: false,
          source,
          skipReason: error.message,
        };
      }
      return {
        protocolOutput: {
          continue: true,
          suppressOutput: true,
        },
        bound: false,
        source,
        skipReason: error.message,
      };
    }
    throw error;
  }
}

/**
 * Generates a read-only project-local `.claude/settings.local.json` snippet with the
 * SessionStart hook plus the three M2 checkpoint events (PreCompact / Stop / SessionEnd).
 * Never mutates `~/.claude/` or writes files automatically.
 */
export function renderClaudeCodeHookConfig(options: {
  readonly command?: string;
  readonly checkpointCommand?: string;
} = {}): string {
  const explicitCommand = options.command !== undefined;
  const command = options.command ?? "ac hook claude-session-start";
  const trimmed = command.trim();
  const derivedMatch = /^(.+)\s+hook\s+claude-session-start$/.exec(trimmed);
  let checkpointCommand: string;
  if (options.checkpointCommand?.trim()) {
    checkpointCommand = options.checkpointCommand.trim();
  } else if (derivedMatch) {
    checkpointCommand = `${derivedMatch[1]!.trim()} hook claude-checkpoint`;
  } else if (explicitCommand) {
    throw new Error(
      'Cannot derive Claude checkpoint command from custom --command; pass "<bin> hook claude-session-start" or provide checkpointCommand explicitly.',
    );
  } else {
    checkpointCommand = "ac hook claude-checkpoint";
  }
  const checkpointEntry = (event: ClaudeCheckpointEvent) => ({
    hooks: [
      {
        type: "command",
        command: `${checkpointCommand} --event ${event}`,
      },
    ],
  });
  const snippet = {
    hooks: {
      SessionStart: [
        {
          matcher: "startup|resume|compact|clear|fork",
          hooks: [
            {
              type: "command",
              command,
            },
          ],
        },
      ],
      PreCompact: [checkpointEntry("PreCompact")],
      Stop: [checkpointEntry("Stop")],
      SessionEnd: [checkpointEntry("SessionEnd")],
    },
  };
  return `${JSON.stringify(snippet, null, 2)}\n`;
}

/** Whitelisted M2 checkpoint hook events (never trusts arbitrary stdin event names). */
export const CLAUDE_CHECKPOINT_EVENTS = ["PreCompact", "Stop", "SessionEnd"] as const;
export type ClaudeCheckpointEvent = (typeof CLAUDE_CHECKPOINT_EVENTS)[number];

export function isClaudeCheckpointEvent(value: unknown): value is ClaudeCheckpointEvent {
  return (
    typeof value === "string" &&
    (CLAUDE_CHECKPOINT_EVENTS as readonly string[]).includes(value)
  );
}

export interface ClaudeCheckpointHookInput {
  readonly session_id?: string;
  readonly cwd?: string;
  readonly hook_event_name?: string;
  readonly transcript_path?: string;
  readonly prompt?: string;
  readonly [key: string]: unknown;
}

export interface ClaudeCheckpointProtocolOutput {
  readonly continue: true;
  readonly suppressOutput: true;
}

export interface ClaudeCheckpointHookResult {
  readonly protocolOutput: ClaudeCheckpointProtocolOutput;
  readonly written: boolean;
  readonly skippedReason?: string;
  readonly checkpointId?: string;
}

export function parseClaudeCheckpointInput(rawStdin: string): ClaudeCheckpointHookInput {
  const trimmed = rawStdin.trim();
  if (!trimmed) {
    return {};
  }
  const parsed: unknown = JSON.parse(trimmed);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Claude checkpoint hook stdin must be a JSON object");
  }
  return parsed as ClaudeCheckpointHookInput;
}

export interface ClaudeCheckpointHookOptions {
  readonly cwdOverride?: string;
  readonly homeDir?: string;
  /** Explicit event override (CLI --event); otherwise stdin hook_event_name is used. */
  readonly event?: ClaudeCheckpointEvent;
  /** Default 60_000 ms idempotent throttle shared by all checkpoint hook events. */
  readonly throttleMs?: number;
  /** Default 1500 ms per git subprocess so host hooks are never blocked. */
  readonly gitTimeoutMs?: number;
  /** Deterministic clock injection for tests. */
  readonly nowMs?: number;
}

/**
 * Claude Code PreCompact / Stop / SessionEnd deterministic checkpoint hook (M2 Step 2b).
 * - NEVER trusts stdin project_id/scope_id; scope binds strictly from cwd.
 * - NEVER reads transcript_path or any chat content (NO-04: zero LLM, zero dumps).
 * - Strictly fail-open: ANY runtime failure returns `{ continue: true, suppressOutput: true }`
 *   with CLI exit code 0 so the host session is never blocked. Never emits decision:block.
 */
export function handleClaudeCheckpointHook(
  input: ClaudeCheckpointHookInput,
  options: ClaudeCheckpointHookOptions = {},
): ClaudeCheckpointHookResult {
  const FAIL_OPEN: ClaudeCheckpointHookResult = {
    protocolOutput: { continue: true, suppressOutput: true },
    written: false,
  };
  const event = options.event ?? input.hook_event_name;
  if (!isClaudeCheckpointEvent(event)) {
    return { ...FAIL_OPEN, skippedReason: "ignored_non_checkpoint_event" };
  }
  const effectiveCwd =
    options.cwdOverride ??
    (typeof input.cwd === "string" && input.cwd.trim().length > 0 ? input.cwd.trim() : process.cwd());
  const throttleMs = options.throttleMs ?? RECOVERY_HOOK_THROTTLE_MS;
  const gitTimeoutMs = options.gitTimeoutMs ?? RECOVERY_HOOK_TIMEOUT_MS;

  try {
    const result = recordScopedRecoveryCheckpoint({
      cwd: effectiveCwd,
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      triggerSource:
        event === "PreCompact" ? "claude_pre_compact" : event === "Stop" ? "claude_stop" : "claude_session_end",
      actor: {
        actorType: "system_hook",
        actorId: "hook:claude-code",
        sourceOrigin: `hook:claude:${event}`,
      },
      throttleMs,
      gitTimeoutMs,
      ...(options.nowMs !== undefined ? { nowMs: options.nowMs } : {}),
    });
    return {
      protocolOutput: { continue: true, suppressOutput: true },
      written: result.written,
      ...(result.skippedReason !== undefined ? { skippedReason: result.skippedReason } : {}),
      checkpointId: result.record.checkpointId,
    };
  } catch (error) {
    // Fail-open: scan FULL error message BEFORE slicing & sanitize control chars (R2-L01 / R3-L02).
    const fullMsg = error instanceof Error ? error.message : "checkpoint recording failed";
    return {
      ...FAIL_OPEN,
      skippedReason:
        scanTextForSecrets(fullMsg).length > 0
          ? "[REDACTED]"
          : sanitizeTerminalInline(fullMsg).slice(0, 160),
    };
  }
}
