#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  MAX_TOKEN_BUDGET,
  MIN_TOKEN_BUDGET,
  initProject,
} from "../core/index.js";

export const CLI_VERSION = "0.1.0-alpha.0";

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
}

const DEFAULT_IO: CliIo = {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
};

const HELP_TEXT = `AgentCarry (智续) v${CLI_VERSION}
Local-first, vendor-neutral AI Agent project continuity & governance CLI.

Usage:
  ac <command> [options]
  agentcarry <command> [options]

Global Options:
  -h, --help       Show this help message
  -v, --version    Show CLI version

Commands:
  init             Initialize .agentcarry/project.toml and bind current Git worktree/ref scope

Planned v0.1 Commands:
  prime            Compile cache-friendly L1 prefix + active scope suffix (AC-005)
  handoff          Save or inspect scoped <=500-token handoff (AC-006)
  task             Manage scoped tasks and version-bound verification (AC-006)
  mcp              Start scoped stdio MCP server (AC-008)
`;

const INIT_HELP_TEXT = `Usage: ac init [options]

Initialize .agentcarry/project.toml (without overwriting existing files) and
register the current Git clone/worktree/branch scope in ~/.agentcarry/projects/<id>/state.db.

Options:
  --cwd <path>       Target directory inside a Git repository (default: current directory)
  --home <path>      Override AgentCarry home directory (default: $AGENTCARRY_HOME or ~/.agentcarry)
  --slug <name>      Override project slug when creating a new manifest
  --budget <tokens>  Override default L1 token budget when creating a new manifest (default: 2400)
  --json             Emit machine-readable JSON output
  -h, --help         Show init help
`;

function handleInitCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        slug: { type: "string" },
        budget: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    io.stderr(`Invalid arguments for "ac init": ${(error as Error).message}\n`);
    return 2;
  }

  if (parsed.values.help) {
    io.stdout(INIT_HELP_TEXT);
    return 0;
  }

  for (const flag of ["cwd", "home", "slug"] as const) {
    const val = parsed.values[flag];
    if (typeof val === "string" && val.trim().length === 0) {
      io.stderr(`Invalid --${flag} value: must not be empty\n`);
      return 2;
    }
  }

  let tokenBudget: number | undefined;
  if (typeof parsed.values.budget === "string") {
    if (!/^\d+$/.test(parsed.values.budget)) {
      io.stderr(`Invalid --budget value: "${parsed.values.budget}" (must be a positive integer)\n`);
      return 2;
    }
    tokenBudget = Number(parsed.values.budget);
    if (
      !Number.isSafeInteger(tokenBudget) ||
      tokenBudget < MIN_TOKEN_BUDGET ||
      tokenBudget > MAX_TOKEN_BUDGET
    ) {
      io.stderr(
        `Invalid --budget value: "${parsed.values.budget}" (must be within ${MIN_TOKEN_BUDGET}..${MAX_TOKEN_BUDGET})\n`,
      );
      return 2;
    }
  }

  try {
    const result = initProject({
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      ...(typeof parsed.values.slug === "string" ? { slug: parsed.values.slug } : {}),
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    });

    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      io.stdout(
        [
          `Initialized AgentCarry project "${result.slug}" (${result.projectId})`,
          `  Scope:    ${result.scopeId} (${result.gitRef})`,
          `  Worktree: ${result.worktreePath}`,
          `  Manifest: ${result.manifestPath} (${result.manifestCreated ? "created" : "existing"})`,
          `  State DB: ${result.dbPath}`,
          "",
        ].join("\n"),
      );
    }
    return 0;
  } catch (error) {
    io.stderr(`ac init failed: ${(error as Error).message}\n`);
    return 1;
  }
}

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
    const exitCode = runCli(process.argv.slice(2));
    process.exitCode = exitCode;
  }
}
