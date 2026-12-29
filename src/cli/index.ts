#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

import {
  handleAdapterCommand,
  handleColdreadCommand,
  handleHookCommand,
  parseMcpCliArgs,
  runMcpCliAsync,
} from "./commands/adapter-commands.js";
import {
  parseBackupCliArgs,
  runBackupCliAsync,
} from "./commands/backup-command.js";
import {
  parseRestoreCliArgs,
  runRestoreCliAsync,
} from "./commands/restore-command.js";
import {
  handleHibernateCommand,
  handleWakeCommand,
} from "./commands/capsule-commands.js";
import {
  handleExportIndexCommand,
  handleInitCommand,
  handlePrimeCommand,
} from "./commands/core-commands.js";
import { handleEventsCommand, handleScopeCommand } from "./commands/history-command.js";
import {
  handleDistillCommand,
  handleDoctorCommand,
  handleImportCommand,
} from "./commands/governance-commands.js";
import { handleApproveCommand, handleApprovalsCommand } from "./commands/approval-commands.js";
import { handleMemoryCommand } from "./commands/memory-command.js";
import { handleProvenanceCommand } from "./commands/provenance-command.js";
import { handleSetupCommand } from "./commands/setup-command.js";
import { handleStatsCommand } from "./commands/stats-command.js";
import { parseUiCliArgs, runUiCliAsync } from "./commands/ui-command.js";
import { handleHandoffCommand, handleTaskCommand, handleTaskVerifySubcommand } from "./commands/workflow-commands.js";
import { CLI_VERSION, DEFAULT_IO, type CliIo, type HumanApprovalRequest } from "./shared.js";

export {
  CLI_VERSION,
  parseBackupCliArgs,
  parseMcpCliArgs,
  parseRestoreCliArgs,
  parseUiCliArgs,
  runBackupCliAsync,
  runMcpCliAsync,
  runRestoreCliAsync,
  runUiCliAsync,
  type CliIo,
  type HumanApprovalRequest,
};

const HELP_TEXT = `AgentCarry (智续) v${CLI_VERSION}
Hand off work between Claude Code, Codex, Cursor & Antigravity locally — with verified task completion.

Usage:
  ac <command> [options]
  agentcarry <command> [options]

Global Options:
  -h, --help       Show this help message
  -v, --version    Show CLI version

Daily Workflow (Core 4 Primitives):
  prime            Compile cache-friendly L1 static prefix + dynamic scope tail
  task             Manage scoped tasks and version-bound verification (add | list | show | log | update | set-policy | cancel | claim | suspend | resume | verify | done)
  verify           Run trusted acceptance verification for a task (alias for "ac task verify")
  handoff          Save or inspect scoped <=500-token handoff (save --lesson | show | list --all)

Human-Only Policy Gates (Interactive Terminal):
  approve          [HUMAN TTY ONLY] Resolve a pending human-approval ticket from a real interactive terminal (ac approve <code>; never for agents)
  approvals        Inspect and resolve the shared pending-approval queue (list | show | approve | reject | watch [--dialog] | wait)

Setup, Hygiene & Inspection (CLI-First):
  init             Initialize .agentcarry/project.toml and bind current Git worktree/ref scope
  setup            Detect installed hosts, repo & skill state, and safely apply onboarding plan (read-only by default)
  doctor           Run read-only repo hygiene (DOC-01..07) and workspace guardrails (WS-01..03)
  stats            Show strictly read-only governance, verification, and continuity statistics
  ui               Start local-only Web governance console on 127.0.0.1 (overview, approvals, audit)
  memory           Manage L1/L2 memory entries with write-gate, revisions, review, retirement, and anti-rot lint (add | list | show | history | search | promote | quarantine | revise | confirm | retire | lint)
  import           Safely import rules from CLAUDE.md / AGENTS.md / .claude/rules/*.md into proposed candidates
  distill          Distill verified task/capsule history into proposed L1 candidates (never auto-promotes)
  export-index     One-way read-only export of .agentcarry/PROJECT_INDEX.md from SQLite state

Lifecycle, Backup & Host Integrations (Advanced / Opt-In):
  hibernate        Hibernate bound project into a <=500-token cold-start capsule
  wake             Wake hibernated project, report drift/stale exports, and emit fresh prime context
  backup           Create or verify a consistent single-file SQLite backup + SHA-256 manifest (list | verify)
  restore          Restore an integrity-checked SQLite backup (SHA-256 + forced pre-backup + swap)
  scope            List registered clone/worktree/branch scopes with current-worktree visibility (list)
  events           Read-only sanitized audit event history (--jsonl | --all-scopes)
  provenance       Generate or inspect read-only Git commit provenance trailers (trailer | log)
  mcp              [OPT-IN] Start strictly scope-bound stdio MCP server (7 tools, no project_id param; CLI-first hosts do not need MCP)
  hook             Run host lifecycle hook or event-driven delta reminder (claude-session-start | claude-checkpoint | delta)
  adapter          Inspect host capability matrix or print read-only host config snippets (matrix | claude-config | codex-config | cursor-config | cursor-rules | antigravity-config | gemini-config | agents-bridge)
  coldread         Generate 5-question cold-read prompt or form-score a cross-host handoff answer (prompt | score)
`;

export function runCli(argv: readonly string[], io: CliIo = DEFAULT_IO): number {
  const [first, ...rest] = argv;

  if (!first || first === "-h" || first === "--help" || first === "help") {
    io.stdout(HELP_TEXT);
    return 0;
  }

  if (first === "-v" || first === "--version") {
    io.stdout(`${CLI_VERSION}\n`);
    return 0;
  }

  if (first === "init") {
    return handleInitCommand(rest, io);
  }

  if (first === "setup") {
    return handleSetupCommand(rest, io);
  }

  if (first === "prime") {
    return handlePrimeCommand(rest, io);
  }

  if (first === "export-index") {
    return handleExportIndexCommand(rest, io);
  }

  if (first === "hibernate") {
    return handleHibernateCommand(rest, io);
  }

  if (first === "wake") {
    return handleWakeCommand(rest, io);
  }

  if (first === "doctor") {
    return handleDoctorCommand(rest, io);
  }

  if (first === "distill") {
    return handleDistillCommand(rest, io);
  }

  if (first === "import") {
    return handleImportCommand(rest, io);
  }

  if (first === "handoff") {
    return handleHandoffCommand(rest, io);
  }

  if (first === "memory") {
    return handleMemoryCommand(rest, io);
  }

  if (first === "approve") {
    return handleApproveCommand(rest, io);
  }

  if (first === "approvals") {
    return handleApprovalsCommand(rest, io);
  }

  if (first === "task") {
    return handleTaskCommand(rest, io);
  }

  if (first === "events") {
    return handleEventsCommand(rest, io);
  }

  if (first === "scope") {
    return handleScopeCommand(rest, io);
  }

  if (first === "verify") {
    return handleTaskVerifySubcommand(rest, io);
  }

  if (first === "stats") {
    return handleStatsCommand(rest, io);
  }

  if (first === "provenance") {
    return handleProvenanceCommand(rest, io);
  }

  if (first === "hook") {
    return handleHookCommand(rest, io);
  }

  if (first === "adapter") {
    return handleAdapterCommand(rest, io);
  }

  if (first === "coldread") {
    return handleColdreadCommand(rest, io);
  }

  if (first === "backup") {
    const parsed = parseBackupCliArgs(rest, io);
    if (parsed.kind === "help") {
      return 0;
    }
    if (parsed.kind === "error") {
      return parsed.exitCode;
    }
    io.stderr('Use CLI binary entrypoint ("ac backup") or runBackupCliAsync() to run SQLite backups.\n');
    return 1;
  }

  if (first === "restore") {
    const parsed = parseRestoreCliArgs(rest, io);
    if (parsed.kind === "help") {
      return 0;
    }
    if (parsed.kind === "error") {
      return parsed.exitCode;
    }
    io.stderr('Use CLI binary entrypoint ("ac restore") or runRestoreCliAsync() to restore SQLite backups.\n');
    return 1;
  }

  if (first === "mcp") {
    const parsed = parseMcpCliArgs(rest, io);
    if (parsed.kind === "help") {
      return 0;
    }
    if (parsed.kind === "error") {
      return parsed.exitCode;
    }
    io.stderr('Use CLI binary entrypoint ("ac mcp") or runMcpCliAsync() to start the stdio MCP server.\n');
    return 1;
  }

  if (first === "ui") {
    const parsed = parseUiCliArgs(rest, io);
    if (parsed.kind === "help") {
      return 0;
    }
    if (parsed.kind === "error") {
      return parsed.exitCode;
    }
    io.stderr('Use CLI binary entrypoint ("ac ui") or runUiCliAsync() to start the local Web console.\n');
    return 1;
  }

  io.stderr(`Unknown command: ${first}\nRun "ac --help" for available commands.\n`);
  return 2;
}

const invokedPath = process.argv[1];
if (invokedPath) {
  let resolvedHref: string;
  try {
    resolvedHref = pathToFileURL(realpathSync(invokedPath)).href;
  } catch {
    resolvedHref = pathToFileURL(invokedPath).href;
  }
  if (import.meta.url === resolvedHref) {
    const cliArgs = process.argv.slice(2);
    if (cliArgs[0] === "backup") {
      void runBackupCliAsync(cliArgs.slice(1), DEFAULT_IO).then((code) => {
        if (code !== 0) {
          process.exitCode = code;
        }
      });
    } else if (cliArgs[0] === "restore") {
      void runRestoreCliAsync(cliArgs.slice(1), DEFAULT_IO).then((code) => {
        if (code !== 0) {
          process.exitCode = code;
        }
      });
    } else if (cliArgs[0] === "mcp") {
      void runMcpCliAsync(cliArgs.slice(1)).then((code) => {
        if (code !== 0) {
          process.exitCode = code;
        }
      });
    } else if (cliArgs[0] === "ui") {
      void runUiCliAsync(cliArgs.slice(1), DEFAULT_IO).then((code) => {
        if (code !== 0) {
          process.exitCode = code;
        }
      });
    } else {
      const exitCode = runCli(cliArgs);
      process.exitCode = exitCode;
    }
  }
}
