import { initProject } from "../core/index.js";
import {
  PI_DYNAMIC_MESSAGE_TYPE,
  PI_STATIC_SECTION_KEY,
  PI_UNBOUND_MESSAGE_TYPE,
  formatAcStatusReport,
  formatFooterStatus,
  formatHandoffReport,
  inspectPiScopeSnapshot,
  preparePiPrimeTurn,
  resolveCliInvocation,
  sanitizePiErrorMessage,
  type PiCliInvocation,
} from "./runtime.js";
import type { PiExtensionAPI, PiExtensionContext } from "./types.js";

export interface AgentCarryPiExtensionOptions {
  readonly homeDir?: string;
  readonly cliInvocation?: PiCliInvocation;
}

const AC_COMMAND_USAGE = "Usage: /ac [status|prime|handoff|init]";

/**
 * Creates a cache-safe, strictly fail-open Pi Coding Agent extension for AgentCarry.
 * - Keeps `systemPromptOptions.sections.agentcarry_static` byte-stable across turns.
 * - Delivers volatile dynamic handoff/task/L2 context only on Turn 1, post-compact,
 *   explicit `/ac prime`, or state delta via a tail custom message (`DEC-04` + `DEC-06`).
 * - Never writes SQLite on automatic hooks and never mutates non-interactively.
 */
export function createAgentCarryPiExtension(
  options: AgentCarryPiExtensionOptions = {},
): (pi: PiExtensionAPI) => void {
  return function agentCarryPiExtension(pi: PiExtensionAPI): void {
    const cliInvocation = options.cliInvocation ?? resolveCliInvocation();
    let lastFingerprint: string | undefined;
    let forceDynamicNextTurn = true;
    let unboundNoticeShown = false;

    const refreshStatus = (ctx: PiExtensionContext) => {
      const snapshot = inspectPiScopeSnapshot({
        cwd: ctx.cwd,
        ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
      });
      if (ctx.hasUI) {
        ctx.ui.setStatus("agentcarry", formatFooterStatus(snapshot));
      }
      return snapshot;
    };

    const resetSessionState = () => {
      lastFingerprint = undefined;
      forceDynamicNextTurn = true;
      unboundNoticeShown = false;
    };

    pi.on("session_start", (_event, ctx) => {
      resetSessionState();
      const snapshot = refreshStatus(ctx);
      if (snapshot.state === "unbound_manifest" && ctx.hasUI) {
        ctx.ui.notify(
          `AgentCarry: worktree/branch \`${snapshot.gitRef}\` is unbound for \`${snapshot.slug}\`. Run /ac init or \`${cliInvocation.display} init\`.`,
          "info",
        );
      }
    });

    const findLatestBranchDynamicFingerprint = (ctx: PiExtensionContext): string | undefined => {
      try {
        const entries =
          ctx.sessionManager?.buildContextEntries?.() ?? ctx.sessionManager?.getBranch?.();
        if (!Array.isArray(entries)) {
          return undefined;
        }
        for (let i = entries.length - 1; i >= 0; i -= 1) {
          const entry = entries[i];
          if (
            entry &&
            entry.type === "custom_message" &&
            entry.customType === PI_DYNAMIC_MESSAGE_TYPE &&
            entry.details &&
            typeof entry.details === "object" &&
            typeof (entry.details as { readonly fingerprint?: unknown }).fingerprint === "string"
          ) {
            return (entry.details as { readonly fingerprint: string }).fingerprint;
          }
        }
        return undefined;
      } catch {
        // Fail open if host sessionManager throws during tree transition.
        return undefined;
      }
    };

    pi.on("session_compact", (_event, ctx) => {
      if (ctx.agent?.kind && ctx.agent.kind !== "main") {
        return;
      }
      forceDynamicNextTurn = true;
      refreshStatus(ctx);
    });

    // Reconcile cached fingerprint on `/tree` branch switches without stacking duplicates:
    // - Ignore same-leaf no-op selections (`oldLeafId === newLeafId`).
    // - When Pi's `sessionManager` exposes active branch entries, restore the target branch's
    //   latest dynamic fingerprint so unchanged sibling/round-trip leaves inject 0 duplicates
    //   while stale leaves still re-deliver via fingerprint delta.
    // - Intentionally do NOT force re-injection on `model_select`, which preserves message history.
    pi.on("session_tree", (event, ctx) => {
      if (ctx.agent?.kind && ctx.agent.kind !== "main") {
        return;
      }
      if (
        event.oldLeafId !== undefined &&
        event.newLeafId !== undefined &&
        event.oldLeafId === event.newLeafId
      ) {
        refreshStatus(ctx);
        return;
      }
      const targetBranchFingerprint = findLatestBranchDynamicFingerprint(ctx);
      if (targetBranchFingerprint !== undefined) {
        lastFingerprint = targetBranchFingerprint;
        forceDynamicNextTurn = false;
      } else {
        lastFingerprint = undefined;
        forceDynamicNextTurn = true;
      }
      refreshStatus(ctx);
    });

    pi.on("before_agent_start", (event, ctx) => {
      if (ctx.agent?.kind && ctx.agent.kind !== "main") {
        return undefined;
      }

      const turn = preparePiPrimeTurn({
        cwd: ctx.cwd,
        ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
        ...(lastFingerprint !== undefined ? { lastFingerprint } : {}),
        forceDynamic: forceDynamicNextTurn,
        cliInvocation,
      });

      if (turn.state === "bound") {
        event.systemPromptOptions.sections[PI_STATIC_SECTION_KEY] = turn.staticSection;
        lastFingerprint = turn.fingerprint;
        forceDynamicNextTurn = false;
        if (ctx.hasUI) {
          refreshStatus(ctx);
        }
        if (turn.dynamicMessage !== null) {
          return {
            message: {
              customType: PI_DYNAMIC_MESSAGE_TYPE,
              content: turn.dynamicMessage,
              display: false,
              details: { fingerprint: turn.fingerprint },
            },
          };
        }
        return undefined;
      }

      delete event.systemPromptOptions.sections[PI_STATIC_SECTION_KEY];

      if (turn.state === "unbound_manifest") {
        if (ctx.hasUI) {
          ctx.ui.setStatus("agentcarry", formatFooterStatus(turn));
        }
        if (!unboundNoticeShown) {
          unboundNoticeShown = true;
          return {
            message: {
              customType: PI_UNBOUND_MESSAGE_TYPE,
              content: `AgentCarry: this repository has .agentcarry/project.toml (slug=${turn.slug}), but worktree/branch "${turn.gitRef}" is unbound. Ask the user to run \`/ac init\` or \`${cliInvocation.display} init\` to enable continuity rules and verification.`,
              display: false,
            },
          };
        }
        return undefined;
      }

      if (ctx.hasUI) {
        ctx.ui.setStatus("agentcarry", undefined);
      }
      return undefined;
    });

    pi.on("session_shutdown", (_event, ctx) => {
      resetSessionState();
      if (ctx.hasUI) {
        ctx.ui.setStatus("agentcarry", undefined);
      }
    });

    pi.registerCommand("ac", {
      description: "AgentCarry continuity & governance status (/ac [status|prime|handoff|init])",
      handler: async (rawArgs, ctx) => {
        const subcommand = rawArgs.trim().split(/\s+/)[0]?.toLowerCase() ?? "";

        if (subcommand === "" || subcommand === "status") {
          const snapshot = refreshStatus(ctx);
          ctx.ui.notify(formatAcStatusReport(snapshot, cliInvocation), "info");
          return;
        }

        if (subcommand === "handoff") {
          const snapshot = refreshStatus(ctx);
          ctx.ui.notify(formatHandoffReport(snapshot), "info");
          return;
        }

        if (subcommand === "prime") {
          const turn = preparePiPrimeTurn({
            cwd: ctx.cwd,
            ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
            forceDynamic: true,
            cliInvocation,
          });
          if (turn.state !== "bound") {
            ctx.ui.notify(formatAcStatusReport(turn, cliInvocation), "warning");
            return;
          }
          lastFingerprint = undefined;
          forceDynamicNextTurn = true;
          refreshStatus(ctx);
          ctx.ui.notify(
            `AgentCarry prime queued for next turn (prefix=${turn.staticPrefixSha256.slice(0, 12)}, tokens=${turn.totalTokens}, included=${turn.includedCount}, pruned=${turn.prunedCount}).`,
            "info",
          );
          return;
        }

        if (subcommand === "init") {
          if (!ctx.hasUI) {
            ctx.ui.notify(
              `AgentCarry: /ac init requires interactive confirmation. Run \`${cliInvocation.display} init\` in a terminal.`,
              "warning",
            );
            return;
          }
          const approved = await ctx.ui.confirm(
            "Initialize AgentCarry scope?",
            `Bind this Git worktree/branch in ${ctx.cwd} to local AgentCarry state (creates .agentcarry/project.toml if missing)?`,
          );
          if (!approved) {
            ctx.ui.notify("AgentCarry: /ac init cancelled.", "info");
            return;
          }
          try {
            const initialized = initProject({
              cwd: ctx.cwd,
              ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
            });
            resetSessionState();
            refreshStatus(ctx);
            ctx.ui.notify(
              `AgentCarry initialized (${initialized.slug}, scope=${initialized.scopeId}, ref=${initialized.gitRef}).`,
              "info",
            );
          } catch (error) {
            ctx.ui.notify(
              `AgentCarry init failed: ${sanitizePiErrorMessage(error)}`,
              "error",
            );
          }
          return;
        }

        ctx.ui.notify(AC_COMMAND_USAGE, "warning");
      },
    });
  };
}

const defaultAgentCarryPiExtension = createAgentCarryPiExtension();
export default defaultAgentCarryPiExtension;
