import { parseArgs } from "node:util";

import { listScopedAuditEvents, listScopedScopes } from "../../core/index.js";
import {
  emitInvalidArgsError,
  parsePositiveIntFlag,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  sanitizeTerminalInline,
  summarizeHistoryPayload,
  type CliIo,
} from "../shared.js";

const EVENTS_HELP_TEXT = `Usage:
  ac events [--jsonl] [--all-scopes] [--limit <n>] [--since-seq <n>] [--task <taskId>] [--json] [common]

Read-only sanitized audit event history for the bound scope (or whole project with --all-scopes).

Options:
  --jsonl                  Emit one JSON event per line (JSON Lines)
  --all-scopes             Include all scopes in the bound project (default: current bound scope only)
  --limit <n>              Return at most <n> events (1..9999; default: all matching events)
  --since-seq <n>          Return only events with seq > <n> (non-negative integer cursor)
  --task <taskId>          Filter events to a specific task ID
  --json                   Emit one machine-readable JSON object
  --cwd <path>             Target directory inside an initialized Git repository
  --home <path>            Override AgentCarry home directory
  -h, --help               Show events help
`;

const SCOPE_HELP_TEXT = `Usage:
  ac scope list [--cwd <path>] [--home <path>] [--json]

Read-only listing of clone/worktree/branch scopes registered for the project in the
current repository manifest (works even from an unbound worktree/branch).

List Options:
  --cwd <path>             Target directory inside the project Git repository
  --home <path>            Override AgentCarry home directory
  --json                   Emit machine-readable JSON output
  -h, --help               Show scope help
`;

export function handleEventsCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      options: {
        jsonl: { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        "all-scopes": { type: "boolean", default: false },
        limit: { type: "string" },
        "since-seq": { type: "string" },
        task: { type: "string" },
        cwd: { type: "string" },
        home: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch {
    return emitInvalidArgsError("ac events", io);
  }
  if (parsed.values.help) {
    io.stdout(EVENTS_HELP_TEXT);
    return 0;
  }
  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "limit", "since-seq", "task"], io)) {
    return 2;
  }
  if (parsed.values.jsonl === true && parsed.values.json === true) {
    io.stderr(`Cannot pass both --jsonl and --json\n`);
    return 2;
  }
  let limit: number | undefined;
  if (typeof parsed.values.limit === "string") {
    const parsedLimit = parsePositiveIntFlag(parsed.values.limit, "limit", io);
    if (parsedLimit === null || parsedLimit > 9999) {
      if (parsedLimit !== null) {
        io.stderr(`Invalid --limit: must be between 1 and 9999\n`);
      }
      return 2;
    }
    limit = parsedLimit;
  }
  let sinceSeq: number | undefined;
  if (typeof parsed.values["since-seq"] === "string") {
    const rawSeq = parsed.values["since-seq"].trim();
    if (!/^\d+$/.test(rawSeq)) {
      io.stderr(`Invalid --since-seq: must be a non-negative integer\n`);
      return 2;
    }
    const parsedSeq = Number(rawSeq);
    if (!Number.isSafeInteger(parsedSeq)) {
      io.stderr(`Invalid --since-seq: must be a safe non-negative integer\n`);
      return 2;
    }
    sinceSeq = parsedSeq;
  }
  const taskId = typeof parsed.values.task === "string" ? parsed.values.task : undefined;
  try {
    const result = listScopedAuditEvents({
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      allScopes: parsed.values["all-scopes"] === true,
      ...(limit !== undefined ? { limit } : {}),
      ...(sinceSeq !== undefined ? { sinceSeq } : {}),
      ...(taskId !== undefined ? { taskId } : {}),
    });
    if (parsed.values.jsonl) {
      for (const event of result.events) {
        io.stdout(`${JSON.stringify(event)}\n`);
      }
      return 0;
    }
    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }
    if (result.events.length === 0) {
      io.stdout(
        `No audit events in ${result.allScopes ? "project" : `scope ${sanitizeTerminalInline(result.scope.scopeId)}`}.\n`,
      );
      return 0;
    }
    for (const event of result.events) {
      io.stdout(
        `#${event.seq} ${sanitizeTerminalInline(event.createdAt)} scope=${event.scopeId ? sanitizeTerminalInline(event.scopeId) : "-"} ${sanitizeTerminalInline(event.eventType)} entity=${sanitizeTerminalInline(event.entityType)}:${sanitizeTerminalInline(event.entityId)} rev=${event.entityRevision} actor=${sanitizeTerminalInline(event.actorType)}:${sanitizeTerminalInline(event.actorId)} payload=${summarizeHistoryPayload(event.payload)}\n`,
      );
    }
    if (result.hasMore && result.nextSinceSeq !== null) {
      const safeTaskFlag =
        taskId !== undefined && /^[A-Za-z0-9._:-]{1,64}$/.test(taskId)
          ? ` --task ${taskId}`
          : "";
      const taskNote =
        taskId !== undefined && safeTaskFlag === ""
          ? " (keep your original --task filter)"
          : "";
      io.stdout(
        `... more events available; continue with: ac events --since-seq ${result.nextSinceSeq}${limit !== undefined ? ` --limit ${limit}` : ""}${safeTaskFlag}${result.allScopes ? " --all-scopes" : ""}${taskNote}\n`,
      );
    }
    return 0;
  } catch (error) {
    io.stderr(`ac events failed: ${sanitizeCliErrorMessage((error as Error).message)}\n`);
    return 1;
  }
}

export function handleScopeCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(SCOPE_HELP_TEXT);
    return 0;
  }
  if (sub !== "list") {
    io.stderr(`Unknown scope subcommand: ${sanitizeTerminalInline(sub)}\nRun "ac scope --help" for usage.\n`);
    return 2;
  }
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...rest],
      allowPositionals: false,
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch {
    return emitInvalidArgsError("ac scope list", io);
  }
  if (parsed.values.help) {
    io.stdout(SCOPE_HELP_TEXT);
    return 0;
  }
  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
    return 2;
  }
  try {
    const result = listScopedScopes({
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
    });
    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      io.stdout(
        `Project ${sanitizeTerminalInline(result.slug)} (${sanitizeTerminalInline(result.projectId)}): ${result.scopes.length} scope(s); current=${result.currentScopeId ? sanitizeTerminalInline(result.currentScopeId) : "unbound"}; worktree=${sanitizeTerminalInline(result.worktreePath)} ref=${sanitizeTerminalInline(result.gitRef)}\n`,
      );
      for (const scope of result.scopes) {
        const marker = scope.scopeId === result.currentScopeId ? "*" : " ";
        io.stdout(
          `${marker} ${sanitizeTerminalInline(scope.scopeId)} ref=${sanitizeTerminalInline(scope.gitRef)} worktree=${sanitizeTerminalInline(scope.worktreePath)} clone=${sanitizeTerminalInline(scope.cloneRootPath)}\n`,
        );
      }
    }
    return 0;
  } catch (error) {
    io.stderr(`ac scope list failed: ${sanitizeCliErrorMessage((error as Error).message)}\n`);
    return 1;
  }
}
