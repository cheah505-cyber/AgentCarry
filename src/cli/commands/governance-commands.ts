import { parseArgs } from "node:util";

import {
  InvalidClaudeMemoryDirError,
  distillScopedMemory,
  importRulesToMemory,
  runDoctor,
} from "../../core/index.js";
import { sanitizeTerminalInline } from "../../security/index.js";
import {
  buildCliActor,
  emitInvalidArgsError,
  parsePositiveIntFlag,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  type CliIo,
} from "../shared.js";

const DOCTOR_HELP_TEXT = `Usage: ac doctor [options]

Run read-only repository & workspace governance hygiene diagnostics
(DOC-01..07 single-repo rules + workspace guardrails WS-01..03).

DOC-07 scans repo-local JSON/JSONC MCP configs (.mcp.json, .cursor/mcp.json,
.gemini/settings.json) and an optional explicitly selected Claude memory dir
(check the dir name via /memory in your Claude Code session). Symlinked host
directories and global/user-scope MCP registries are not scanned.

Options:
  --cwd <path>              Target repository directory (default: current directory)
  --home <path>             Override AgentCarry home directory
  --workspace <dir>         Inspect sibling Git repos under a shared workspace directory (dirty tree, 0/0 remote sync, L0 bleed)
  --global-config <path>    Override L0 global config path(s) to scan (repeatable)
  --claude-memory=<dir>     Opt-in single safe project dir name under ~/.claude/projects/<dir>/memory/MEMORY.md for DOC-07 (use = when <dir> starts with "-")
  --skip-global-configs     Skip scanning default ~/.claude, ~/.codex, ~/.gemini files and host memory dirs (overrides --claude-memory)
  --strict                  Exit non-zero on warnings as well as errors
  -v, --verbose             Show runtime versions (Node/Git/OS) and per-file rule source breakdown
  --json                    Emit machine-readable JSON output
  -h, --help                Show doctor help
`;

const DISTILL_HELP_TEXT = `Usage: ac distill [options]

Distill verified immutable history (verified done tasks, capsules) into
proposed L1 memory candidates for human review (never auto-promotes to active).

Options:
  --max <n>                Maximum proposals to generate (default: 10, max: 50)
  --dry-run                Preview candidates without writing to SQLite
  --actor-id <id>          Actor identifier (default: cli:local)
  --cwd <path>             Target directory inside an initialized Git repository
  --home <path>            Override AgentCarry home directory
  --json                   Emit machine-readable JSON output
  -h, --help               Show distill help
`;

const IMPORT_HELP_TEXT = `Usage: ac import [options]

Safely import rule sections from repository CLAUDE.md / AGENTS.md (L1) and
.claude/rules/*.md (path-scoped L2, fail-closed on missing/invalid paths:)
into proposed memory candidates with file:<path>:<line> evidence anchors.

Options:
  --file <rel-path>        Specific relative Markdown file inside the repository
  --max <n>                Maximum proposals to import (default: 10, max: 50)
  --dry-run                Preview candidates without writing to SQLite
  --actor-id <id>          Actor identifier (default: cli:local)
  --cwd <path>             Target directory inside an initialized Git repository
  --home <path>            Override AgentCarry home directory
  --json                   Emit machine-readable JSON output
  -h, --help               Show import help
`;

const DOCTOR_KNOWN_FLAGS = new Set<string>([
  "-h",
  "--help",
  "--cwd",
  "--home",
  "--workspace",
  "--global-config",
  "--claude-memory",
  "--skip-global-configs",
  "--strict",
  "--json",
]);

/**
 * Normalizes `--claude-memory -project-dir` to `--claude-memory=-project-dir` so
 * legitimate Claude project dir names starting with `-` are not misparsed by
 * `node:util` parseArgs as unknown short flags.
 */
function normalizeDoctorArgs(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--claude-memory" && i + 1 < args.length) {
      const next = args[i + 1]!;
      const nextFlagName = next.includes("=") ? next.slice(0, next.indexOf("=")) : next;
      if (next.startsWith("-") && !DOCTOR_KNOWN_FLAGS.has(nextFlagName)) {
        out.push(`--claude-memory=${next}`);
        i += 1;
        continue;
      }
    }
    out.push(arg);
  }
  return out;
}

export function handleDoctorCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: normalizeDoctorArgs(args),
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        workspace: { type: "string" },
        "global-config": { type: "string", multiple: true },
        "claude-memory": { type: "string" },
        "skip-global-configs": { type: "boolean", default: false },
        strict: { type: "boolean", default: false },
        verbose: { type: "boolean", short: "v", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch {
    return emitInvalidArgsError("ac doctor", io);
  }

  if (parsed.values.help) {
    io.stdout(DOCTOR_HELP_TEXT);
    return 0;
  }
  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "workspace", "claude-memory"], io)) {
    return 2;
  }

  try {
    const globalConfigs = parsed.values["global-config"] as string[] | undefined;
    const report = runDoctor({
      ...(parsed.values.cwd !== undefined ? { cwd: String(parsed.values.cwd) } : {}),
      ...(parsed.values.home !== undefined ? { homeDir: String(parsed.values.home) } : {}),
      ...(parsed.values.workspace !== undefined
        ? { workspaceDir: String(parsed.values.workspace) }
        : {}),
      ...(globalConfigs && globalConfigs.length > 0 ? { globalConfigPaths: globalConfigs } : {}),
      ...(parsed.values["claude-memory"] !== undefined
        ? { claudeMemoryProjectDir: String(parsed.values["claude-memory"]) }
        : {}),
      ...(parsed.values["skip-global-configs"] ? { skipDefaultGlobalConfigs: true } : {}),
    });

    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      const lines = [
        `AgentCarry Doctor Report (${report.ok ? "OK" : "ISSUES"})`,
        `  Repo: ${report.repoRoot ? sanitizeTerminalInline(report.repoRoot) : "(not a git repo)"} (initialized=${report.initialized})`,
        `  Summary: errors=${report.errorCount}, warnings=${report.warnCount}, info=${report.infoCount}`,
      ];
      if (parsed.values.verbose) {
        const nodeTag = report.runtime.nodeSupported ? "OK" : "UNSUPPORTED <24";
        const gitLabel = report.runtime.gitVersion ?? "unavailable";
        const gitTag = report.runtime.gitSupported ? "OK" : "UNSUPPORTED <2.31";
        lines.push(
          `  Runtime: Node ${sanitizeTerminalInline(report.runtime.nodeVersion)} (${nodeTag}), Git ${sanitizeTerminalInline(gitLabel)} (${gitTag}), Platform ${sanitizeTerminalInline(report.runtime.platform)}/${sanitizeTerminalInline(report.runtime.arch)}`,
        );
        if (report.stateHealth.stateDbPath) {
          const sizeLabel =
            report.stateHealth.stateDbBytes !== null
              ? `${report.stateHealth.stateDbBytes} B`
              : "unavailable";
          lines.push(
            `  State DB: ${sanitizeTerminalInline(report.stateHealth.stateDbPath)} (${sizeLabel})`,
          );
        }
        if (report.stateHealth.backupDir) {
          const backupSuffix =
            report.stateHealth.backupCount > 0
              ? `latest=${report.stateHealth.latestBackupAt ?? "unknown"}${report.stateHealth.backupScanTruncated ? ", truncated" : ""}`
              : 'run "ac backup" to create a verified snapshot';
          lines.push(
            `  Backups: ${report.stateHealth.backupCount} in ${sanitizeTerminalInline(report.stateHealth.backupDir)} (${backupSuffix})`,
          );
        }
      }
      if (report.workspaceDir) {
        lines.push(
          `  Workspace: ${sanitizeTerminalInline(report.workspaceDir)} (${report.workspaceRepos.length} git repo(s) scanned)`,
        );
      }
      if (report.ruleSources.sources.length > 0) {
        lines.push(
          `  Rule Sources: ${report.ruleSources.alwaysLoadedCount} always-loaded (~${report.ruleSources.alwaysLoadedTokens} est. tok), ${report.ruleSources.scopedCount} scoped (~${report.ruleSources.scopedTokens} est. tok)${report.ruleSources.truncated ? " [truncated]" : ""}`,
        );
        if (parsed.values.verbose) {
          lines.push("  Rule Source Inventory:");
          for (const src of report.ruleSources.sources) {
            const modeLabel = src.loadMode === "always_loaded" ? "always-loaded" : "scoped";
            const bridgeLabel =
              src.scope === "repo" && src.loadMode === "always_loaded" && src.relativePath !== "AGENTS.md"
                ? `, bridged=${src.referencesAgentCarry || src.referencesAgentsMd ? "yes" : "no"}`
                : "";
            lines.push(
              `    - [${sanitizeTerminalInline(src.scope)}:${sanitizeTerminalInline(src.host)}] ${sanitizeTerminalInline(src.relativePath)} (~${src.estimatedTokens} est. tok, ${modeLabel}${bridgeLabel})`,
            );
          }
        }
      }
      for (const f of report.findings) {
        lines.push(
          `  [${f.severity.toUpperCase()}][${sanitizeTerminalInline(f.ruleId)}] ${sanitizeTerminalInline(f.title)}`,
        );
        lines.push(`    ${sanitizeTerminalInline(f.detail)}`);
        if (f.remediation) {
          lines.push(`    Fix: ${sanitizeTerminalInline(f.remediation)}`);
        }
      }
      io.stdout(`${lines.join("\n")}\n`);
    }

    if (report.errorCount > 0) {
      return 1;
    }
    if (parsed.values.strict && report.warnCount > 0) {
      return 1;
    }
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`${sanitizeCliErrorMessage(message)}\n`);
    return error instanceof InvalidClaudeMemoryDirError ? 2 : 1;
  }
}

export function handleDistillCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        max: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        "actor-id": { type: "string" },
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch {
    return emitInvalidArgsError("ac distill", io);
  }

  if (parsed.values.help) {
    io.stdout(DISTILL_HELP_TEXT);
    return 0;
  }
  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "actor-id"], io)) {
    return 2;
  }

  try {
    let maxProposals: number | undefined;
    if (parsed.values.max !== undefined) {
      const parsedMax = parsePositiveIntFlag(String(parsed.values.max), "--max", io);
      if (parsedMax === null) {
        return 2;
      }
      maxProposals = parsedMax;
    }
    const actor = buildCliActor({
      ...(parsed.values["actor-id"] !== undefined
        ? { actorId: String(parsed.values["actor-id"]) }
        : {}),
      sourceOrigin: "cli:distill",
      io,
    });
    if (!actor) {
      return 2;
    }

    const result = distillScopedMemory({
      ...(parsed.values.cwd !== undefined ? { cwd: String(parsed.values.cwd) } : {}),
      ...(parsed.values.home !== undefined ? { homeDir: String(parsed.values.home) } : {}),
      ...(maxProposals !== undefined ? { maxProposals } : {}),
      dryRun: Boolean(parsed.values["dry-run"]),
      actor,
    });

    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    const lines = [
      `Distill (${result.dryRun ? "DRY-RUN" : "COMMITTED"}) for project ${result.projectId} (scope=${result.scopeId})`,
      `  Scanned: verified_tasks=${result.scannedVerifiedTasks}, capsules=${result.scannedCapsules}`,
      `  Result: candidates=${result.candidateCount}, proposed=${result.proposed.length}, quarantined=${result.quarantined.length}, rejected=${result.rejected.length}, duplicates=${result.duplicateCount}`,
    ];
    for (const item of result.proposed) {
      lines.push(`  [proposed] ${item.entryId}: ${item.title}`);
    }
    io.stdout(`${lines.join("\n")}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`${sanitizeCliErrorMessage(message)}\n`);
    return 1;
  }
}

export function handleImportCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        file: { type: "string" },
        max: { type: "string" },
        "dry-run": { type: "boolean", default: false },
        "actor-id": { type: "string" },
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch {
    return emitInvalidArgsError("ac import", io);
  }

  if (parsed.values.help) {
    io.stdout(IMPORT_HELP_TEXT);
    return 0;
  }
  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "file", "actor-id"], io)) {
    return 2;
  }

  try {
    let maxProposals: number | undefined;
    if (parsed.values.max !== undefined) {
      const parsedMax = parsePositiveIntFlag(String(parsed.values.max), "--max", io);
      if (parsedMax === null) {
        return 2;
      }
      maxProposals = parsedMax;
    }
    const actor = buildCliActor({
      ...(parsed.values["actor-id"] !== undefined
        ? { actorId: String(parsed.values["actor-id"]) }
        : {}),
      sourceOrigin: "cli:import",
      io,
    });
    if (!actor) {
      return 2;
    }

    const result = importRulesToMemory({
      ...(parsed.values.cwd !== undefined ? { cwd: String(parsed.values.cwd) } : {}),
      ...(parsed.values.home !== undefined ? { homeDir: String(parsed.values.home) } : {}),
      ...(parsed.values.file !== undefined ? { filePath: String(parsed.values.file) } : {}),
      ...(maxProposals !== undefined ? { maxProposals } : {}),
      dryRun: Boolean(parsed.values["dry-run"]),
      actor,
    });

    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    const lines = [
      `Import (${result.dryRun ? "DRY-RUN" : "COMMITTED"}) from [${result.sourceFiles.join(", ") || "none"}]`,
      `  Result: candidates=${result.candidateCount}, proposed=${result.proposed.length}, quarantined=${result.quarantined.length}, rejected=${result.rejected.length}, duplicates=${result.duplicateCount}`,
    ];
    for (const item of result.proposed) {
      lines.push(`  [proposed] ${item.entryId}: ${item.title}`);
    }
    io.stdout(`${lines.join("\n")}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`${sanitizeCliErrorMessage(message)}\n`);
    return 1;
  }
}
