import {
  NotAGitRepositoryError,
  ScopeNotInitializedError,
  primeScope,
  readExistingManifest,
  resolveGitContext,
} from "../core/index.js";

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
 * Generates a read-only project-local `.claude/settings.local.json` snippet.
 * Never mutates `~/.claude/` or writes files automatically.
 */
export function renderClaudeCodeHookConfig(options: { readonly command?: string } = {}): string {
  const command = options.command ?? "ac hook claude-session-start";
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
    },
  };
  return `${JSON.stringify(snippet, null, 2)}\n`;
}
