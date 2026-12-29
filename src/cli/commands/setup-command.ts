import { parseArgs } from "node:util";

import {
  SUPPORTED_SETUP_HOSTS,
  SUPPORTED_SETUP_PROFILES,
  applySetup,
  inspectSetup,
  isNativeGlobalMcpHost,
  sanitizeSetupInspectForJson,
  uninstallSetup,
  validateSetupCommand,
  validateSetupProfile,
  type SetupApplyResult,
  type SetupHostId,
  type SetupInspectResult,
  type SetupProfile,
  type SetupUninstallResult,
} from "../../adapters/index.js";
import { scanTextForSecrets } from "../../security/index.js";
import {
  defaultConfirmHumanApproval,
  emitInvalidArgsError,
  hasControllingTty,
  readInteractiveTtyLine,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  sanitizeTerminalInline,
  type CliIo,
} from "../shared.js";

const SETUP_HELP = `Usage:
  ac setup [--cwd <path>] [--home <path>] [--profile minimal|repo] [--host <id> ...] [--apply]
           [--global] [--uninstall] [--no-init] [--no-skill | --with-skill] [--command <cmd>] [--json]

Description:
  Detects repository initialization state, installed AI coding hosts on this machine,
  and the universal AgentCarry SKILL.md status, then shows the minimal onboarding plan.

  - Profiles:
      repo     (default) Initialize repo + AGENTS.md bridge + repo-local host configs
      minimal  Zero-repo-pollution mode: runs local-only init (.git/info/exclude) and skips
               AGENTS.md and repo-local host configs so git status stays empty
  - Non-interactive / --json: strictly read-only by default.
  - Interactive TTY (bare "ac setup"): previews the full plan (including detected native
    global host MCP registrations in repo profile) and asks one [y/N] confirmation (default N = zero writes).
  - Pass --apply to safely create or losslessly merge repo configs (AGENTS.md marker block
    and strict JSON hooks/MCP) with automatic backups under ~/.agentcarry/backups/setup/.
  - Pass --apply --global (interactive TTY confirmation required) to also register AgentCarry
    MCP on detected native-CLI hosts (codex, opencode, agy, pi, claude, gemini, copilot, grok).
  - Pass --uninstall (optionally with --global) to cleanly remove AgentCarry-managed blocks
    and MCP entries without clobbering user edits.
  - User-level shared Skill (~/.agents/skills/agentcarry/SKILL.md, [local-only] outside Git)
    is fail-closed in non-interactive/--json mode unless --with-skill is explicitly passed;
    interactive TTY runs preview the path and ask [Y/n].

Supported --host values:
  ${SUPPORTED_SETUP_HOSTS.join(", ")}

Supported --profile values:
  ${SUPPORTED_SETUP_PROFILES.join(", ")}

Options:
  --cwd <path>       Target repository directory (defaults to current working directory)
  --home <path>      Override AgentCarry home directory (backups & SQLite state)
  --profile <name>   Deployment profile: minimal | repo (default: repo; incompatible with --uninstall)
  --host <id>        Explicitly select host(s) to configure (repeatable)
  --apply            Apply ready_to_apply actions safely (backups saved before modifying files)
  --global           Include detected native global host MCP CLIs (requires interactive TTY)
  --uninstall        Surgically remove AgentCarry-managed repo bridges/nodes (and global MCP with --global)
  --no-init          Skip repository initialization (ac init)
  --no-skill         Skip universal ~/.agents/skills/agentcarry/SKILL.md check/install
  --with-skill       Explicitly authorize writing ~/.agents/skills/agentcarry/SKILL.md
                     in non-interactive / --json mode (mutually exclusive with --no-skill)
  --command <cmd>    CLI command name to embed in generated snippets (default: ac)
  --json             Emit machine-readable JSON output (never interactive)
  -h, --help         Show this help message
`;

function formatSafeShellArgValue(raw: string): string | null {
  if (raw.length === 0) {
    return null;
  }
  if (/[\x00-\x1f\x7f]/.test(raw)) {
    return null;
  }
  if (process.platform === "win32") {
    // Reject trailing backslash so double-quoted arguments can never escape their closing quote.
    if (raw.endsWith("\\")) {
      return null;
    }
    if (/^[A-Za-z0-9_./:\\@+-]+$/.test(raw)) {
      return raw;
    }
    if (/["'`$!%;&|<>()*?]/.test(raw)) {
      return null;
    }
    return `"${raw}"`;
  }
  if (/^[A-Za-z0-9_./:@+-]+$/.test(raw)) {
    return raw;
  }
  // Allow safe double-quoting for paths containing spaces or benign punctuation,
  // rejecting quotes and shell-expansion metacharacters.
  if (/["'`$\\!%;&|<>()*?]/.test(raw)) {
    return null;
  }
  return `"${raw}"`;
}

function formatSafeShellFlag(flag: string, raw: string): string | null {
  const quoted = formatSafeShellArgValue(raw);
  if (quoted === null) {
    return null;
  }
  // Values starting with `-` must use `--flag=<value>` so `parseArgs` does not
  // misread the value as another option flag (closes L3-01).
  return raw.startsWith("-") ? `${flag}=${quoted}` : `${flag} ${quoted}`;
}

function formatInspectText(
  result: SetupInspectResult,
  interactivePreview = false,
  preservedApplyFlags: readonly string[] | null = [],
): string {
  const lines: string[] = [];
  lines.push(
    interactivePreview
      ? "AgentCarry Setup Plan (preview — existing files are backed up before any change)"
      : "AgentCarry Setup Inspection (read-only)",
  );
  lines.push("");

  lines.push("Repository:");
  lines.push(`  - Profile: ${result.profile}`);
  if (result.stateHomeDir) {
    lines.push(`  - State Home: ${sanitizeCliErrorMessage(result.stateHomeDir)}`);
  }
  if (!result.repository.isGitRepo) {
    lines.push(`  - Status: NOT a Git repository (${sanitizeCliErrorMessage(result.repository.cwd)})`);
  } else {
    lines.push(`  - Root: ${sanitizeCliErrorMessage(result.repository.repoRoot ?? result.repository.cwd)}`);
    lines.push(`  - Ref: ${sanitizeCliErrorMessage(result.repository.gitRef ?? "unknown")}`);
    lines.push(
      `  - AgentCarry: ${
        result.repository.initialized && result.repository.scopeBound
          ? `initialized (project=${sanitizeCliErrorMessage(result.repository.projectId ?? "")}, scope=${sanitizeCliErrorMessage(result.repository.scopeId ?? "")})`
          : result.repository.initialized
            ? "manifest present, scope not bound"
            : "not initialized"
      }`,
    );
  }
  lines.push("");

  lines.push("Detected Hosts:");
  const detected = result.detectedHosts.filter((h) => h.detected);
  if (detected.length === 0) {
    lines.push("  - None auto-detected (use --host <id> to target a specific host)");
  } else {
    for (const host of detected) {
      const badge = host.verified ? "verified" : "unverified";
      lines.push(
        `  - ${host.displayName} (${host.hostId}, ${badge}): ${host.signals.join(", ")}`,
      );
    }
  }
  lines.push("");

  lines.push(
    `Universal Skill: ${result.sharedSkill.state} (${sanitizeCliErrorMessage(result.sharedSkill.targetPath)})`,
  );
  lines.push("");

  const readyCount = result.actions.filter((a) => a.status === "ready_to_apply").length;
  const configuredCount = result.actions.filter((a) => a.status === "already_configured").length;
  const manualMergeCount = result.actions.filter((a) => a.status === "manual_merge_required").length;
  const manualOnlyCount = result.actions.filter((a) => a.status === "manual_only").length;
  const blockedCount = result.actions.filter((a) => a.status === "blocked").length;

  lines.push(
    `Setup Plan (ready=${readyCount}, configured=${configuredCount}, manual=${manualMergeCount + manualOnlyCount}, blocked=${blockedCount}):`,
  );
  if (result.actions.length === 0) {
    lines.push("  - No actions planned.");
  } else {
    for (const action of result.actions) {
      const manualHint = action.manualCommand ? ` -> run: ${sanitizeCliErrorMessage(action.manualCommand)}` : "";
      lines.push(
        `  - [${action.status}] (${action.scope}) [${action.pathVisibility}] ${sanitizeCliErrorMessage(action.summary)} (${sanitizeCliErrorMessage(action.targetPath)})${manualHint}`,
      );
      lines.push(`      uninstall: ${sanitizeCliErrorMessage(action.uninstallNote)}`);
    }
  }

  if (result.notes && result.notes.length > 0) {
    lines.push("");
    lines.push("Notes:");
    for (const note of result.notes) {
      lines.push(`  - ${sanitizeCliErrorMessage(note)}`);
    }
  }

  if (!interactivePreview) {
    const attentionCount = blockedCount + manualMergeCount;
    lines.push("");
    if (readyCount > 0) {
      if (preservedApplyFlags === null) {
        lines.push(
          `Next step: re-run your previous command with --apply appended to safely apply ${readyCount} ready action(s) (add --global in an interactive TTY to configure global host MCPs).`,
        );
      } else {
        const extraFlags =
          preservedApplyFlags.length > 0
            ? ` ${preservedApplyFlags.join(" ")}`
            : result.profile === "minimal"
              ? " --profile minimal"
              : "";
        const hasGlobalFlag = preservedApplyFlags.includes("--global");
        const globalHint = hasGlobalFlag
          ? " (interactive TTY required for --global)"
          : " (add --global in an interactive TTY to configure global host MCPs)";
        lines.push(
          `Next step: re-run with --apply (e.g. "ac setup --apply${extraFlags}") to safely apply ${readyCount} ready action(s)${globalHint}.`,
        );
      }
      if (attentionCount > 0) {
        lines.push(
          `Attention: ${attentionCount} action(s) require manual review (blocked=${blockedCount}, manual_merge_required=${manualMergeCount}) — inspect the entries above.`,
        );
      }
    } else if (attentionCount > 0) {
      lines.push(
        `Next step: resolve ${attentionCount} action(s) requiring attention (blocked=${blockedCount}, manual_merge_required=${manualMergeCount}) shown above, then run "ac prime --changed".`,
      );
    } else {
      if (manualOnlyCount > 0) {
        lines.push(
          `Note: ${manualOnlyCount} optional host entry/entries are manual-only (see [manual_only] above).`,
        );
      }
      lines.push('Next step: run "ac prime --changed" to verify your scoped continuity brief.');
    }
  }
  return `${lines.join("\n")}\n`;
}

function formatPreApplyPlan(
  preview: SetupInspectResult,
  opts: { readonly willWriteOrPromptSkill: boolean } = { willWriteOrPromptSkill: true },
): string {
  const ready = preview.actions.filter((a) => a.status === "ready_to_apply");
  const lines: string[] = ["Planned filesystem changes (full target paths):"];
  if (ready.length === 0) {
    lines.push("  - (no ready actions)");
  } else {
    for (const action of ready) {
      const skillSkipNote =
        action.scope === "user_skill" && !opts.willWriteOrPromptSkill
          ? "; will skip without --with-skill"
          : "";
      lines.push(
        `  - [${action.pathVisibility}] ${sanitizeCliErrorMessage(action.targetPath)} (${action.status}, ${action.scope}${skillSkipNote})`,
      );
      lines.push(`      uninstall: ${sanitizeCliErrorMessage(action.uninstallNote)}`);
    }
  }
  return `${lines.join("\n")}\n`;
}

function promptSharedSkillApproval(
  action: SetupInspectResult["actions"][number],
  io: CliIo,
): boolean {
  if (
    scanTextForSecrets(action.targetPath).length > 0 ||
    sanitizeTerminalInline(action.targetPath) !== action.targetPath
  ) {
    io.stderr(
      "Refusing interactive Skill prompt: target path contains control characters or a secret-like pattern.\n",
    );
    return false;
  }
  const prompt = `\nInstall shared user-level Skill at [${action.pathVisibility}] ${sanitizeCliErrorMessage(action.targetPath)}? ${sanitizeCliErrorMessage(action.uninstallNote)} [Y/n]: `;
  const answer = readInteractiveTtyLine(prompt, io);
  if (answer === null) {
    return false;
  }
  const trimmed = answer.trim();
  return trimmed === "" || /^(y|yes)$/i.test(trimmed);
}

function formatApplyText(result: SetupApplyResult): string {
  const lines: string[] = [];
  lines.push(
    `AgentCarry Setup Apply Summary: applied=${result.appliedCount}, skipped=${result.skippedCount}, manual=${result.manualCount}, failed=${result.failedCount}`,
  );
  if (result.backupDir) {
    lines.push(`Backups saved (0700/0600): ${sanitizeCliErrorMessage(result.backupDir)}`);
  }
  lines.push("");
  for (const item of result.outcomes) {
    const manualHint = item.manualCommand ? ` -> run: ${sanitizeCliErrorMessage(item.manualCommand)}` : "";
    const visibility = item.pathVisibility ? ` [${item.pathVisibility}]` : "";
    lines.push(
      `  - [${item.outcome}]${visibility} ${sanitizeCliErrorMessage(item.detail)} (${sanitizeCliErrorMessage(item.targetPath)})${manualHint}`,
    );
    if (item.uninstallNote) {
      lines.push(`      uninstall: ${sanitizeCliErrorMessage(item.uninstallNote)}`);
    }
  }
  if (result.selfCheck) {
    lines.push("");
    lines.push("Self-Check (read-only):");
    lines.push(
      `  - ac prime:  ${result.selfCheck.primeOk ? "OK" : "NOT READY"} (${sanitizeTerminalInline(result.selfCheck.primeDetail)})`,
    );
    lines.push(
      `  - ac doctor: errors=${result.selfCheck.doctorErrors}, warnings=${result.selfCheck.doctorWarnings}`,
    );
  }
  lines.push("");
  if (result.inspect.profile === "minimal") {
    const initOutcome = result.outcomes.find((o) => o.id === "init-repo");
    if (
      initOutcome &&
      (initOutcome.outcome === "applied" || initOutcome.outcome === "skipped_already_configured")
    ) {
      lines.push(
        "Detach local-only setup: remove only AgentCarry's .agentcarry/project.toml and (if not shared by other linked worktrees) the managed AgentCarry block in .git/info/exclude; SQLite state under your state home is preserved.",
      );
    }
  } else {
    lines.push("Undo repo changes: ac setup --uninstall");
  }
  lines.push("");
  if (result.failedCount === 0) {
    if (result.manualCount > 0) {
      lines.push(
        `Note: ${result.manualCount} action(s) require manual follow-up; see [manual_required] entries above.`,
      );
    }
    lines.push('Next step: run "ac prime --changed" to start your first scoped session.');
  } else {
    const blockedCount = result.inspect.actions.filter((a) => a.status === "blocked").length;
    const blockedPart = blockedCount > 0 ? ` (including ${blockedCount} blocked pre-check)` : "";
    const manualPart = result.manualCount > 0 ? `, manual_required=${result.manualCount}` : "";
    lines.push(
      `Next step: resolve ${result.failedCount} failed/blocked action(s)${blockedPart}${manualPart} shown above before retrying.`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function formatUninstallText(result: SetupUninstallResult): string {
  const lines: string[] = [];
  lines.push(
    `AgentCarry Setup Uninstall Summary: removed=${result.removedCount}, skipped=${result.skippedCount}, manual=${result.manualCount}, failed=${result.failedCount}`,
  );
  if (result.backupDir) {
    lines.push(`Pre-uninstall backups saved: ${sanitizeCliErrorMessage(result.backupDir)}`);
  }
  lines.push("");
  for (const item of result.outcomes) {
    const manualHint = item.manualCommand ? ` -> run: ${sanitizeCliErrorMessage(item.manualCommand)}` : "";
    lines.push(
      `  - [${item.outcome}] ${sanitizeCliErrorMessage(item.detail)} (${sanitizeCliErrorMessage(item.targetPath)})${manualHint}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export function handleSetupCommand(argv: readonly string[], io: CliIo): number {
  let parsed;
  try {
    parsed = parseArgs({
      args: [...argv],
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        profile: { type: "string" },
        host: { type: "string", multiple: true },
        apply: { type: "boolean", default: false },
        global: { type: "boolean", default: false },
        uninstall: { type: "boolean", default: false },
        "no-init": { type: "boolean", default: false },
        "no-skill": { type: "boolean", default: false },
        "with-skill": { type: "boolean", default: false },
        command: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch {
    return emitInvalidArgsError("ac setup", io);
  }

  if (parsed.values.help) {
    io.stdout(SETUP_HELP);
    return 0;
  }

  for (const [flagName, flagVal] of [
    ["--cwd", parsed.values.cwd],
    ["--home", parsed.values.home],
    ["--profile", parsed.values.profile],
  ] as const) {
    if (flagVal !== undefined && scanTextForSecrets(flagVal).length > 0) {
      io.stderr(`Invalid ${flagName} value: contains a high-confidence secret pattern.\n`);
      return 2;
    }
  }

  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "command", "profile"], io)) {
    return 2;
  }

  let profile: SetupProfile = "repo";
  if (parsed.values.profile !== undefined) {
    try {
      profile = validateSetupProfile(parsed.values.profile.trim());
    } catch {
      io.stderr(
        `Invalid --profile value: "${sanitizeCliErrorMessage(parsed.values.profile)}". Supported profiles: ${SUPPORTED_SETUP_PROFILES.join(", ")}\n`,
      );
      return 2;
    }
  }

  if (parsed.values.apply && parsed.values.uninstall) {
    io.stderr('Cannot combine --apply and --uninstall in the same "ac setup" invocation.\n');
    return 2;
  }

  if (parsed.values.uninstall && parsed.values.profile !== undefined) {
    io.stderr('Cannot combine --profile and --uninstall in the same "ac setup" invocation.\n');
    return 2;
  }

  if (parsed.values["with-skill"] && parsed.values["no-skill"]) {
    io.stderr('Cannot combine --with-skill and --no-skill in the same "ac setup" invocation.\n');
    return 2;
  }

  if (parsed.values.json && parsed.values.global && (parsed.values.apply || parsed.values.uninstall)) {
    io.stderr(
      'Cannot combine --json with --global and --apply/--uninstall: global host modifications require interactive TTY human confirmation.\n',
    );
    return 2;
  }

  let validatedCommand: string | undefined;
  if (parsed.values.command !== undefined) {
    const commandError = validateSetupCommand(parsed.values.command);
    if (commandError !== null) {
      io.stderr(`Invalid --command value: ${sanitizeCliErrorMessage(commandError)}\n`);
      return 2;
    }
    validatedCommand = parsed.values.command;
  }

  const rawHosts = parsed.values.host ?? [];
  const validHostSet = new Set<string>(SUPPORTED_SETUP_HOSTS);
  const hosts: SetupHostId[] = [];
  for (const h of rawHosts) {
    const trimmed = h.trim();
    if (!trimmed || !validHostSet.has(trimmed)) {
      io.stderr(
        `Invalid --host value: "${sanitizeCliErrorMessage(h)}". Supported hosts: ${SUPPORTED_SETUP_HOSTS.join(", ")}\n`,
      );
      return 2;
    }
    hosts.push(trimmed as SetupHostId);
  }

  let preservedApplyFlags: string[] | null = [];
  if (parsed.values.cwd) {
    const formattedCwd = formatSafeShellFlag("--cwd", parsed.values.cwd);
    if (formattedCwd === null) {
      preservedApplyFlags = null;
    } else {
      preservedApplyFlags.push(formattedCwd);
    }
  }
  if (preservedApplyFlags !== null && parsed.values.home) {
    const formattedHome = formatSafeShellFlag("--home", parsed.values.home);
    if (formattedHome === null) {
      preservedApplyFlags = null;
    } else {
      preservedApplyFlags.push(formattedHome);
    }
  }
  if (preservedApplyFlags !== null) {
    if (profile === "minimal") {
      preservedApplyFlags.push("--profile minimal");
    }
    if (parsed.values.global) {
      preservedApplyFlags.push("--global");
    }
    if (parsed.values["no-init"]) {
      preservedApplyFlags.push("--no-init");
    }
    if (parsed.values["no-skill"]) {
      preservedApplyFlags.push("--no-skill");
    } else if (parsed.values["with-skill"]) {
      preservedApplyFlags.push("--with-skill");
    }
    for (const h of hosts) {
      preservedApplyFlags.push(`--host ${h}`);
    }
    if (validatedCommand) {
      const formattedCmd = formatSafeShellFlag("--command", validatedCommand);
      if (formattedCmd === null) {
        preservedApplyFlags = null;
      } else {
        preservedApplyFlags.push(formattedCmd);
      }
    }
  }

  const setupOptions = {
    ...(parsed.values.cwd ? { cwd: parsed.values.cwd } : {}),
    ...(parsed.values.home ? { agentCarryHomeDir: parsed.values.home } : {}),
    ...(validatedCommand ? { command: validatedCommand } : {}),
    profile,
    ...(hosts.length > 0 ? { hosts } : {}),
    includeInit: !parsed.values["no-init"],
    includeSkill: !parsed.values["no-skill"],
    includeGlobal: Boolean(parsed.values.global),
    probeGlobalHosts: Boolean(parsed.values.global),
  };

  try {
    if (parsed.values.uninstall) {
      let globalWriteApproved = false;
      let approvedPlan: SetupInspectResult | undefined;
      if (parsed.values.global) {
        // Fail closed BEFORE probing or executing any external host CLI when non-TTY (R1-H8).
        if (!io.confirmHumanApproval && !hasControllingTty(io)) {
          io.stderr(
            'HUMAN_APPROVAL_REQUIRES_TTY: "ac setup --uninstall --global" requires an interactive controlling terminal.\n',
          );
          return 1;
        }
        const preview = inspectSetup({
          ...setupOptions,
          planIntent: "uninstall",
          includeGlobal: true,
          probeGlobalHosts: true,
        });
        const globalHostActions = preview.actions.filter(
          (action) =>
            action.hostId !== undefined &&
            isNativeGlobalMcpHost(action.hostId) &&
            (action.scope === "global_host" || action.id === `host-${action.hostId}-global-mcp`),
        );
        const targetDetails = globalHostActions.map(
          (action) =>
            `${action.hostId}: ${action.targetPath} [${action.status}]${action.manualCommand ? ` (manual: ${action.manualCommand})` : ""}`,
        );
        const configuredCount = globalHostActions.filter(
          (action) => action.scope === "global_host" && action.status === "already_configured",
        ).length;
        const confirmFn = io.confirmHumanApproval ?? ((req) => defaultConfirmHumanApproval(req, io));
        const approved = confirmFn({
          action: "setup.uninstall.global",
          summary:
            configuredCount > 0
              ? `Remove AgentCarry MCP registrations from ${configuredCount} configured global host(s) shown in the inspected preview`
              : "Confirm global uninstall scope (no automatic global host removals planned)",
          details: [
            "Removes only matching \"agentcarry\" MCP entries via host native CLIs (backups saved with 0600 permissions).",
            "Does not delete .agentcarry/ or local SQLite databases.",
            ...(targetDetails.length > 0
              ? targetDetails
              : ["No native global host MCP targets were detected in this read-only preview."]),
          ],
        });
        if (!approved) {
          return 1;
        }
        approvedPlan = preview;
        globalWriteApproved = true;
      }

      const uninstalled = uninstallSetup({
        ...setupOptions,
        ...(approvedPlan ? { approvedPlan } : {}),
        ...(globalWriteApproved ? { globalWriteApproved: true } : {}),
      });
      if (parsed.values.json) {
        io.stdout(
          `${JSON.stringify(
            {
              removedCount: uninstalled.removedCount,
              skippedCount: uninstalled.skippedCount,
              manualCount: uninstalled.manualCount,
              failedCount: uninstalled.failedCount,
              outcomes: uninstalled.outcomes.map((o) => ({
                ...o,
                targetPath: sanitizeCliErrorMessage(o.targetPath),
                detail: sanitizeCliErrorMessage(o.detail),
                ...(o.manualCommand
                  ? { manualCommand: sanitizeCliErrorMessage(o.manualCommand) }
                  : {}),
              })),
              ...(uninstalled.backupDir
                ? { backupDir: sanitizeCliErrorMessage(uninstalled.backupDir) }
                : {}),
            },
            null,
            2,
          )}\n`,
        );
      } else {
        io.stdout(formatUninstallText(uninstalled));
      }
      return uninstalled.failedCount > 0 ? 1 : 0;
    }

    const withSkill = Boolean(parsed.values["with-skill"]);
    const noSkill = Boolean(parsed.values["no-skill"]);
    const interactiveTty = !parsed.values.json && hasControllingTty(io);
    const findReadySkill = (plan: SetupInspectResult) =>
      plan.actions.find(
        (action) => action.id === "shared-skill" && action.status === "ready_to_apply",
      );

    if (!parsed.values.apply) {
      if (interactiveTty) {
        const interactiveIncludeGlobal = profile === "repo" || Boolean(parsed.values.global);
        const preview = inspectSetup({
          ...setupOptions,
          includeGlobal: interactiveIncludeGlobal,
          probeGlobalHosts: interactiveIncludeGlobal,
        });
        const readyActions = preview.actions.filter((a) => a.status === "ready_to_apply");
        const blockedCount = preview.actions.filter((a) => a.status === "blocked").length;
        const manualCount = preview.actions.filter(
          (a) => a.status === "manual_merge_required" || a.status === "manual_only",
        ).length;
        io.stdout(formatInspectText(preview, readyActions.length > 0));
        if (readyActions.length === 0) {
          if (blockedCount > 0 || manualCount > 0) {
            io.stdout(
              `No automatic actions are ready (${blockedCount} blocked, ${manualCount} manual). Review the items above.\n`,
            );
          } else {
            io.stdout('Everything detected is already configured. Run "ac prime --changed" to verify.\n');
          }
          return blockedCount > 0 ? 1 : 0;
        }

        const sharedSkillAction = findReadySkill(preview);
        const skillOnly =
          readyActions.length > 0 &&
          readyActions.every((action) => action.kind === "install_shared_skill");
        if (skillOnly && !withSkill && !noSkill && sharedSkillAction) {
          if (!promptSharedSkillApproval(sharedSkillAction, io)) {
            io.stdout("Setup cancelled (no files or host configs were modified).\n");
            return 0;
          }
          // Re-inspect without global writes and refuse if ANY newly ready non-skill action
          // appeared during the confirmation prompt (closes H2-03/H-03).
          const skillOnlyPlan = inspectSetup({
            ...setupOptions,
            includeGlobal: false,
            probeGlobalHosts: false,
          });
          const liveReadyAfterPrompt = skillOnlyPlan.actions.filter(
            (a) => a.status === "ready_to_apply",
          );
          const nonSkillReady = liveReadyAfterPrompt.filter(
            (a) => a.id !== "shared-skill" || a.kind !== "install_shared_skill",
          );
          const liveSkillAction = findReadySkill(skillOnlyPlan);
          if (
            nonSkillReady.length > 0 ||
            !liveSkillAction ||
            liveSkillAction.targetPath !== sharedSkillAction.targetPath
          ) {
            io.stderr(
              'Setup state changed during Skill confirmation (new or modified action detected); re-run "ac setup" to preview and confirm all actions.\n',
            );
            return 1;
          }
          const applied = applySetup({
            ...setupOptions,
            includeGlobal: false,
            probeGlobalHosts: false,
            approvedPlan: skillOnlyPlan,
            skillWriteApproved: true,
          });
          io.stdout(`\n${formatApplyText(applied)}`);
          return applied.failedCount > 0 ? 1 : 0;
        }

        const answer = readInteractiveTtyLine(
          `\nApply ${readyActions.length} ready action(s) above? Existing files will be backed up first [y/N]: `,
          io,
        );
        if (answer === null || !/^(y|yes)$/i.test(answer)) {
          io.stdout("Setup cancelled (no files or host configs were modified).\n");
          return 0;
        }
        let skillWriteApproved = false;
        if (withSkill) {
          skillWriteApproved = true;
        } else if (!noSkill && sharedSkillAction) {
          skillWriteApproved = promptSharedSkillApproval(sharedSkillAction, io);
        }
        const applied = applySetup({
          ...setupOptions,
          includeGlobal: interactiveIncludeGlobal,
          probeGlobalHosts: interactiveIncludeGlobal,
          ...(interactiveIncludeGlobal ? { globalWriteApproved: true } : {}),
          approvedPlan: preview,
          skillWriteApproved,
        });
        io.stdout(`\n${formatApplyText(applied)}`);
        return applied.failedCount > 0 ? 1 : 0;
      }

      const inspect = inspectSetup(setupOptions);
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(sanitizeSetupInspectForJson(inspect), null, 2)}\n`);
      } else {
        io.stdout(formatInspectText(inspect, false, preservedApplyFlags));
      }
      return 0;
    }

    let approvedPlan: SetupInspectResult | undefined;
    let globalWriteApproved = false;
    let skillWriteApproved = false;
    const willWriteOrPromptSkill = withSkill || (!noSkill && interactiveTty);
    if (parsed.values.global) {
      // Fail closed BEFORE probing or executing any external host CLI when non-TTY (R1-H8).
      if (!io.confirmHumanApproval && !hasControllingTty(io)) {
        io.stderr(
          'HUMAN_APPROVAL_REQUIRES_TTY: "ac setup --apply --global" requires an interactive controlling terminal.\n',
        );
        return 1;
      }
      const preview = inspectSetup({
        ...setupOptions,
        includeGlobal: true,
        probeGlobalHosts: true,
      });
      if (!parsed.values.json) {
        io.stdout(formatPreApplyPlan(preview, { willWriteOrPromptSkill }));
      }
      const globalReady = preview.actions.filter(
        (a) => a.scope === "global_host" && a.status === "ready_to_apply",
      );
      const sharedSkillAction = findReadySkill(preview);
      // Unconditionally enforce human TTY confirmation on --apply --global and lock
      // execution to the exact approved plan so plan drift cannot bypass the gate (B-01/H1).
      const confirmFn = io.confirmHumanApproval ?? ((req) => defaultConfirmHumanApproval(req, io));
      const approved = confirmFn({
        action: "setup.apply.global",
        summary:
          globalReady.length > 0
            ? `Register AgentCarry MCP on ${globalReady.length} detected global host(s)`
            : "Confirm global setup scope (0 new global host MCP changes planned)",
        details: [
          ...(globalReady.length > 0
            ? globalReady.map(
                (a) => `${a.hostId ?? a.id}: ${a.manualCommand ?? a.summary} (backup before write)`,
              )
            : ["No new global host MCP registrations are ready_to_apply in this plan."]),
          ...(!noSkill && sharedSkillAction && (withSkill || interactiveTty)
            ? [
                `Shared user skill [${sharedSkillAction.pathVisibility}]: ${sharedSkillAction.targetPath} (${sharedSkillAction.uninstallNote})`,
              ]
            : []),
        ],
      });
      if (!approved) {
        return 1;
      }
      approvedPlan = preview;
      globalWriteApproved = true;
      if (withSkill) {
        skillWriteApproved = true;
      } else if (!noSkill && sharedSkillAction) {
        skillWriteApproved = interactiveTty
          ? promptSharedSkillApproval(sharedSkillAction, io)
          : false;
      }
    } else {
      const preview = inspectSetup(setupOptions);
      if (!parsed.values.json) {
        io.stdout(formatPreApplyPlan(preview, { willWriteOrPromptSkill }));
      }
      const sharedSkillAction = findReadySkill(preview);
      approvedPlan = preview;
      if (withSkill) {
        skillWriteApproved = true;
      } else if (!noSkill && sharedSkillAction) {
        skillWriteApproved = interactiveTty
          ? promptSharedSkillApproval(sharedSkillAction, io)
          : false;
      }
    }

    const applied = applySetup({
      ...setupOptions,
      ...(approvedPlan ? { approvedPlan } : {}),
      ...(globalWriteApproved ? { globalWriteApproved: true } : {}),
      skillWriteApproved,
    });
    if (parsed.values.json) {
      io.stdout(
        `${JSON.stringify(
          {
            inspect: sanitizeSetupInspectForJson(applied.inspect),
            appliedCount: applied.appliedCount,
            skippedCount: applied.skippedCount,
            manualCount: applied.manualCount,
            failedCount: applied.failedCount,
            outcomes: applied.outcomes.map((o) => ({
              ...o,
              targetPath: sanitizeCliErrorMessage(o.targetPath),
              detail: sanitizeCliErrorMessage(o.detail),
              ...(o.pathVisibility ? { pathVisibility: o.pathVisibility } : {}),
              ...(o.uninstallNote
                ? { uninstallNote: sanitizeCliErrorMessage(o.uninstallNote) }
                : {}),
              ...(o.manualCommand
                ? { manualCommand: sanitizeCliErrorMessage(o.manualCommand) }
                : {}),
            })),
            ...(applied.backupDir ? { backupDir: sanitizeCliErrorMessage(applied.backupDir) } : {}),
            ...(applied.selfCheck
              ? {
                  selfCheck: {
                    ...applied.selfCheck,
                    primeDetail: sanitizeCliErrorMessage(applied.selfCheck.primeDetail),
                  },
                }
              : {}),
          },
          null,
          2,
        )}\n`,
      );
    } else {
      io.stdout(formatApplyText(applied));
    }
    return applied.failedCount > 0 ? 1 : 0;
  } catch (error) {
    io.stderr(
      `Setup failed: ${sanitizeCliErrorMessage(error instanceof Error ? error.message : String(error))}\n`,
    );
    return 1;
  }
}
