import { closeSync, openSync, writeSync } from "node:fs";
import { parseArgs } from "node:util";

import { DEFAULT_UI_PORT, startLocalUiServer } from "../../ui/server.js";
import {
  DEFAULT_IO,
  hasControllingTty,
  parsePositiveIntFlag,
  rejectEmptyStringFlags,
  type CliIo,
} from "../shared.js";

const UI_HELP_TEXT = `Usage: ac ui [options]

Start the lightweight local-only Web governance console on 127.0.0.1
(multi-project overview, doctor snapshot, and append-only audit trail;
defaults to read-only unless --enable-approvals is explicitly passed).

Options:
  --port <n>            TCP port on 127.0.0.1 (default: ${DEFAULT_UI_PORT}, auto-fallback if busy; use 0 for ephemeral)
  --enable-approvals    Enable pending approval queue (Task policies & Memory) with an out-of-band terminal secret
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

function emitApprovalSecret(secret: string, io: CliIo): void {
  const line = `Approval Secret (out-of-band, enter in browser): ${secret}\n`;
  if (io.writeApprovalSecret) {
    io.writeApprovalSecret(secret);
    return;
  }
  if (io !== DEFAULT_IO) {
    io.stderr(line);
    return;
  }
  if (process.platform === "win32") {
    io.stderr(line);
    return;
  }
  const fd = openSync("/dev/tty", "w");
  try {
    writeSync(fd, line);
  } finally {
    closeSync(fd);
  }
}

export async function runUiCliAsync(args: readonly string[], io: CliIo): Promise<number> {
  const parsed = parseUiCliArgs(args, io);
  if (parsed.kind === "help") {
    return 0;
  }
  if (parsed.kind === "error") {
    return parsed.exitCode;
  }
  if (parsed.enableApprovals && !hasControllingTty(io)) {
    io.stderr(
      'UI_APPROVALS_REQUIRES_TTY: "ac ui --enable-approvals" requires a real interactive terminal so the out-of-band approval secret can be sent to the controlling terminal. Read-only "ac ui" works without a TTY.\n',
    );
    return 1;
  }

  try {
    const handle = await startLocalUiServer({
      ...(parsed.port !== undefined ? { port: parsed.port } : {}),
      enableApprovals: parsed.enableApprovals,
      ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
      ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
    });
    try {
      if (handle.approvalsEnabled && handle.approvalSecret) {
        emitApprovalSecret(handle.approvalSecret, io);
      }
    } catch (error) {
      await handle.close();
      io.stderr(
        `Failed to deliver the out-of-band approval secret to the controlling terminal: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      return 1;
    }
    const bannerLines = [
      `AgentCarry Local Governance Console running at ${handle.url}`,
      ...(handle.portFallbackFrom !== undefined
        ? [`Note: default port ${handle.portFallbackFrom} was in use; bound to ${handle.port} instead.`]
        : []),
      handle.approvalsEnabled
        ? "Mode: APPROVALS ENABLED (out-of-band Approval Secret sent to controlling terminal)"
        : "Mode: READ-ONLY (pass --enable-approvals to enable browser approval queue & memory actions)",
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
