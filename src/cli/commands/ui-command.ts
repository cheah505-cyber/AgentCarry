import { parseArgs } from "node:util";

import { DEFAULT_UI_PORT, startLocalUiServer } from "../../ui/server.js";
import { parsePositiveIntFlag, rejectEmptyStringFlags, type CliIo } from "../shared.js";

const UI_HELP_TEXT = `Usage: ac ui [options]

Start the lightweight local-only Web governance console on 127.0.0.1
(multi-project overview, doctor snapshot, and append-only audit trail;
defaults to read-only unless --enable-approvals is explicitly passed).

Options:
  --port <n>            TCP port on 127.0.0.1 (default: ${DEFAULT_UI_PORT}, auto-fallback if busy; use 0 for ephemeral)
  --enable-approvals    Enable proposal promote/quarantine endpoints with an out-of-band terminal secret
  --home <path>         Override AgentCarry home directory
  --cwd <path>          Target repository for the Doctor panel (default: current directory)
  -h, --help            Show ui help
`;

export type ParsedUiCliArgs =
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly exitCode: number }
  | {
      readonly kind: "run";
      readonly port?: number;
      readonly enableApprovals: boolean;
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
        "enable-approvals": { type: "boolean", default: false },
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

  if (rejectEmptyStringFlags(parsed.values, ["port", "home", "cwd"], io)) {
    return { kind: "error", exitCode: 2 };
  }

  let port: number | undefined;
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
    ...(port !== undefined ? { port } : {}),
    enableApprovals: Boolean(parsed.values["enable-approvals"]),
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
      ...(parsed.port !== undefined ? { port: parsed.port } : {}),
      enableApprovals: parsed.enableApprovals,
      ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
      ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
    });
    const bannerLines = [
      `AgentCarry Local Governance Console running at ${handle.url}`,
      ...(handle.portFallbackFrom !== undefined
        ? [`Note: default port ${handle.portFallbackFrom} was in use; bound to ${handle.port} instead.`]
        : []),
      handle.approvalsEnabled
        ? `Mode: APPROVALS ENABLED (out-of-band Approval Secret: ${handle.approvalSecret})`
        : "Mode: READ-ONLY (pass --enable-approvals to enable browser promote/quarantine)",
      "Bound strictly to 127.0.0.1. Press Ctrl+C to stop.",
    ];
    io.stdout(`${bannerLines.join("\n")}\n`);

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
