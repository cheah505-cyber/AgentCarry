import { parseArgs } from "node:util";

import {
  generateProvenanceTrailer,
  inspectProvenanceLog,
} from "../../core/index.js";
import {
  emitInvalidArgsError,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  type CliIo,
} from "../shared.js";

const PROVENANCE_HELP_TEXT = `Usage:
  ac provenance trailer [--task <task_id>] [--value-only] [--cwd <dir>] [--home <dir>] [--json]
  ac provenance log [--limit <1..200>] [--task <task_id>] [--cwd <dir>] [--home <dir>] [--json]

Notes:
  - Commit trailers are read-only weak-binding provenance hints against local SQLite audit records.
  - Recommended commit sequence: git add -> ac verify <id> -> ac task done <id> -> ac provenance trailer --task <id> -> git commit
  - "ac provenance trailer" exits with code 2 when the target task is unverified or stale.
`;

export function handleProvenanceCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(PROVENANCE_HELP_TEXT);
    return 0;
  }

  if (sub === "trailer") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          task: { type: "string" },
          "value-only": { type: "boolean", default: false },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac provenance trailer", io);
    }

    if (parsed.values.help) {
      io.stdout(PROVENANCE_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["task", "cwd", "home"], io)) {
      return 2;
    }

    try {
      const result = generateProvenanceTrailer({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(typeof parsed.values.task === "string" ? { taskId: parsed.values.task } : {}),
      });

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (parsed.values["value-only"]) {
        io.stdout(`${result.verifyValue}\n`);
      } else {
        io.stdout(`${result.trailerBlock}\n`);
        if (!result.verified && result.reason) {
          io.stderr(
            `Note: task ${result.taskId} is unverified (${sanitizeCliErrorMessage(result.reason)}). Recommended flow: ${result.recommendedWorkflow}\n`,
          );
        }
      }
      return result.verified ? 0 : 2;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      io.stderr(`ac provenance trailer failed: ${sanitizeCliErrorMessage(msg)}\n`);
      return 1;
    }
  }

  if (sub === "log") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          limit: { type: "string" },
          task: { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return emitInvalidArgsError("ac provenance log", io);
    }

    if (parsed.values.help) {
      io.stdout(PROVENANCE_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["task", "cwd", "home"], io)) {
      return 2;
    }

    let limit: number | undefined;
    if (typeof parsed.values.limit === "string") {
      if (!/^\d+$/.test(parsed.values.limit)) {
        io.stderr("Invalid --limit value (must be an integer in 1..200)\n");
        return 2;
      }
      limit = Number(parsed.values.limit);
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
        io.stderr("Invalid --limit value (must be an integer in 1..200)\n");
        return 2;
      }
    }

    try {
      const result = inspectProvenanceLog({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(limit !== undefined ? { limit } : {}),
        ...(typeof parsed.values.task === "string" ? { taskId: parsed.values.task } : {}),
      });

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        if (result.commits.length === 0) {
          io.stdout("No matching commits found.\n");
        } else {
          for (const commit of result.commits) {
            const groupSummary =
              commit.groups.length === 0
                ? ""
                : ` [${commit.groups.map((g) => `${g.taskId ?? "?"}:${g.verifyValue ?? "?"}(${g.status})`).join(", ")}]`;
            io.stdout(
              `${commit.commitSha.slice(0, 8)} [${commit.status}] ${commit.subject}${groupSummary}\n`,
            );
          }
        }
        io.stdout(`Note: ${result.disclaimer}\n`);
      }
      return 0;
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      io.stderr(`ac provenance log failed: ${sanitizeCliErrorMessage(msg)}\n`);
      return 1;
    }
  }

  io.stderr(
    `Unknown provenance subcommand "${sanitizeCliErrorMessage(sub)}". Run "ac provenance --help" for usage.\n`,
  );
  return 2;
}
