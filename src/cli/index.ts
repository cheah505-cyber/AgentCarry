#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";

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

Planned v0.1 Commands:
  init             Initialize .agentcarry/project.toml and local scope state (AC-004)
  prime            Compile cache-friendly L1 prefix + active scope suffix (AC-005)
  handoff          Save or inspect scoped <=500-token handoff (AC-006)
  task             Manage scoped tasks and version-bound verification (AC-006)
  mcp              Start scoped stdio MCP server (AC-008)
`;

export function runCli(argv: readonly string[], io: CliIo = DEFAULT_IO): number {
  const [first] = argv;

  if (!first || first === "-h" || first === "--help" || first === "help") {
    io.stdout(HELP_TEXT);
    return 0;
  }

  if (first === "-v" || first === "--version") {
    io.stdout(`${CLI_VERSION}\n`);
    return 0;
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
