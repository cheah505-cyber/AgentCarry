import { parseArgs } from "node:util";

import {
  SUPPORTED_SETUP_HOSTS,
  applySetup,
  inspectSetup,
  sanitizeSetupInspectForJson,
  type SetupApplyResult,
  type SetupHostId,
  type SetupInspectResult,
} from "../../adapters/index.js";
import { rejectEmptyStringFlags, type CliIo } from "../shared.js";

const SETUP_HELP = `Usage:
  ac setup [--cwd <path>] [--host <id> ...] [--apply] [--no-init] [--no-skill] [--command <cmd>] [--json]

Description:
  Read-only by default. Detects repository initialization state, installed AI coding
  hosts on this machine, and the universal AgentCarry SKILL.md status, then prints
  the minimal onboarding plan.

  Pass --apply to safely create missing repo config files / install the universal
  SKILL.md without ever overwriting existing user files or editing global host configs.

Supported --host values:
  ${SUPPORTED_SETUP_HOSTS.join(", ")}

Options:
  --cwd <path>       Target repository directory (defaults to current working directory)
  --host <id>        Explicitly select host(s) to configure (repeatable)
  --apply            Apply ready_to_apply actions safely (exclusive create, never overwrites)
  --no-init          Skip repository initialization (ac init)
  --no-skill         Skip universal ~/.agents/skills/agentcarry/SKILL.md check/install
  --command <cmd>    CLI command name to embed in generated snippets (default: ac)
  --json             Emit machine-readable JSON output
  -h, --help         Show this help message
`;

function formatInspectText(result: SetupInspectResult): string {
  const lines: string[] = [];
  lines.push("AgentCarry Setup Inspection (read-only)");
  lines.push("");

  lines.push("Repository:");
  if (!result.repository.isGitRepo) {
    lines.push(`  - Status: NOT a Git repository (${result.repository.cwd})`);
  } else {
    lines.push(`  - Root: ${result.repository.repoRoot}`);
    lines.push(`  - Ref: ${result.repository.gitRef ?? "unknown"}`);
    lines.push(
      `  - AgentCarry: ${
        result.repository.initialized && result.repository.scopeBound
          ? `initialized (project=${result.repository.projectId}, scope=${result.repository.scopeId})`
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

  lines.push(`Universal Skill: ${result.sharedSkill.state} (${result.sharedSkill.targetPath})`);
  lines.push("");

  lines.push("Setup Plan:");
  if (result.actions.length === 0) {
    lines.push("  - No actions planned.");
  } else {
    for (const action of result.actions) {
      const manualHint = action.manualCommand ? ` -> run: ${action.manualCommand}` : "";
      lines.push(`  - [${action.status}] ${action.summary} (${action.targetPath})${manualHint}`);
    }
  }

  const readyCount = result.actions.filter((a) => a.status === "ready_to_apply").length;
  lines.push("");
  if (readyCount > 0) {
    lines.push(
      `Next step: run "ac setup --apply" to safely apply ${readyCount} ready action(s) without overwriting existing files.`,
    );
  } else {
    lines.push('Next step: run "ac prime --changed" to verify your scoped continuity brief.');
  }
  return `${lines.join("\n")}\n`;
}

function formatApplyText(result: SetupApplyResult): string {
  const lines: string[] = [];
  lines.push(
    `AgentCarry Setup Apply Summary: applied=${result.appliedCount}, skipped=${result.skippedCount}, manual=${result.manualCount}, failed=${result.failedCount}`,
  );
  lines.push("");
  for (const item of result.outcomes) {
    const manualHint = item.manualCommand ? ` -> run: ${item.manualCommand}` : "";
    lines.push(`  - [${item.outcome}] ${item.detail} (${item.targetPath})${manualHint}`);
  }
  lines.push("");
  if (result.failedCount === 0) {
    lines.push('Next step: run "ac prime --changed" to start your first scoped session.');
  } else {
    lines.push("Some actions failed or were blocked; review the items above before retrying.");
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
        host: { type: "string", multiple: true },
        apply: { type: "boolean", default: false },
        "no-init": { type: "boolean", default: false },
        "no-skill": { type: "boolean", default: false },
        command: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (error) {
    io.stderr(`Invalid arguments for "ac setup": ${(error as Error).message}\n`);
    return 2;
  }

  if (parsed.values.help) {
    io.stdout(SETUP_HELP);
    return 0;
  }

  if (rejectEmptyStringFlags(parsed.values, ["cwd", "command"], io)) {
    return 2;
  }

  const rawHosts = parsed.values.host ?? [];
  const validHostSet = new Set<string>(SUPPORTED_SETUP_HOSTS);
  const hosts: SetupHostId[] = [];
  for (const h of rawHosts) {
    const trimmed = h.trim();
    if (!trimmed || !validHostSet.has(trimmed)) {
      io.stderr(
        `Invalid --host value: "${h}". Supported hosts: ${SUPPORTED_SETUP_HOSTS.join(", ")}\n`,
      );
      return 2;
    }
    hosts.push(trimmed as SetupHostId);
  }

  const setupOptions = {
    ...(parsed.values.cwd ? { cwd: parsed.values.cwd } : {}),
    ...(parsed.values.command ? { command: parsed.values.command } : {}),
    ...(hosts.length > 0 ? { hosts } : {}),
    includeInit: !parsed.values["no-init"],
    includeSkill: !parsed.values["no-skill"],
  };

  try {
    if (!parsed.values.apply) {
      const inspect = inspectSetup(setupOptions);
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(sanitizeSetupInspectForJson(inspect), null, 2)}\n`);
      } else {
        io.stdout(formatInspectText(inspect));
      }
      return 0;
    }

    const applied = applySetup(setupOptions);
    if (parsed.values.json) {
      io.stdout(
        `${JSON.stringify(
          {
            inspect: sanitizeSetupInspectForJson(applied.inspect),
            appliedCount: applied.appliedCount,
            skippedCount: applied.skippedCount,
            manualCount: applied.manualCount,
            failedCount: applied.failedCount,
            outcomes: applied.outcomes,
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
    io.stderr(`Setup failed: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
