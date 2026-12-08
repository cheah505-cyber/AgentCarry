import { parseArgs } from "node:util";

import { DEFAULT_UI_PORT, startLocalUiServer } from "../../ui/server.js";
import { parsePositiveIntFlag, type CliIo } from "../shared.js";

const UI_HELP_TEXT = `Usage: ac ui [options]

Start the lightweight local-only Web governance console on 127.0.0.1
(multi-project overview, snapshot-locked proposal approval, quarantine rollback,
doctor snapshot, and append-only audit trail).

Options:
  --port <n>      TCP port on 127.0.0.1 (default: ${DEFAULT_UI_PORT}; use 0 for ephemeral)
  --home <path>   Override AgentCarry home directory
  --cwd <path>    Target repository for the Doctor panel (default: current directory)
  -h, --help      Show ui help
`;

export type ParsedUiCliArgs =
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly exitCode: number }
  | {
      readonly kind: "run";
      readonly port: number;
      readonly homeDir?: string;
      readonly cwd?: string;
    };

export function parseUiCliArgs(args: readonly string[], io: CliIo): ParsedUiCliArgs {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        port: { type: "string" },
        home: { type: "string" },
        cwd: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`Invalid arguments for "ac ui": ${message}\n`);
    return { kind: "error", exitCode: 2 };
  }

  if (parsed.values.help) {
    io.stdout(UI_HELP_TEXT);
    return { kind: "help" };
  }

  let port = DEFAULT_UI_PORT;
  if (parsed.values.port !== undefined) {
    const rawPort = String(parsed.values.port).trim();
    if (rawPort === "0") {
      port = 0;
    } else {
      const parsedPort = parsePositiveIntFlag(rawPort, "--port", io);
      if (parsedPort === null || parsedPort > 65535) {
        if (parsedPort !== null) {
          io.stderr("Invalid --port value: must be between 0 and 65535\n");
        }
        return { kind: "error", exitCode: 2 };
      }
      port = parsedPort;
    }
  }

  return {
    kind: "run",
    port,
    ...(parsed.values.home !== undefined ? { homeDir: String(parsed.values.home) } : {}),
    ...(parsed.values.cwd !== undefined ? { cwd: String(parsed.values.cwd) } : {}),
  };
}

export async function runUiCliAsync(args: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseUiCliArgs(args, io);
  if (parsed.kind === "help") {
    return 0;
  }
  if (parsed.kind === "error") {
    return parsed.exitCode;
  }

  try {
    const handle = await startLocalUiServer({
      port: parsed.port,
      ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
      ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
    });
    io.stdout(
      [
        `AgentCarry Local Governance Console running at ${handle.url}`,
        "Bound strictly to 127.0.0.1 with per-session CSRF token & snapshot-locked approvals.",
        "Press Ctrl+C to stop.",
      ].join("\n") + "\n",
    );

    await new Promise<void>((resolveStop) => {
      const stop = () => {
        void handle.close().finally(resolveStop);
      };
      process.once("SIGINT", stop);
      process.once("SIGTERM", stop);
    });
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`Failed to start ac ui: ${message}\n`);
    return 1;
  }
}
