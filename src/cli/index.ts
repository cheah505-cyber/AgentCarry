#!/usr/bin/env node
import { readSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  MAX_TOKEN_BUDGET,
  MIN_TOKEN_BUDGET,
  addScopedTask,
  claimScopedTask,
  completeScopedTask,
  exportProjectIndex,
  initProject,
  listScopedTasks,
  primeScope,
  resumeScopedTask,
  saveScopedHandoff,
  showScopedHandoff,
  showScopedTask,
  suspendScopedTask,
  verifyScopedTask,
  type ActorContext,
  type TaskPriority,
} from "../core/index.js";

export const CLI_VERSION = "0.1.0-alpha.0";

export interface HumanApprovalRequest {
  readonly action: "task.add.acceptance_command" | "task.verify.allow_dirty_protected_paths";
  readonly summary: string;
  readonly details: readonly string[];
}

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /**
   * Optional interactive human-approval callback (used for deterministic testing).
   * In real CLI execution, omitting this enforces live TTY confirmation (`APPROVE`).
   */
  readonly confirmHumanApproval?: (request: HumanApprovalRequest) => boolean;
}

function defaultConfirmHumanApproval(request: HumanApprovalRequest, io: CliIo): boolean {
  if (!process.stdin.isTTY || !process.stderr.isTTY) {
    io.stderr(
      `HUMAN_APPROVAL_REQUIRES_TTY: --human-approved-policy requires an interactive TTY confirmation (${request.action}). Non-interactive callers cannot self-elevate to actorType="human".\n`,
    );
    return false;
  }

  io.stderr(
    [
      "",
      `[AgentCarry RED APPROVAL] ${request.summary}`,
      ...request.details.map((line) => `  - ${line}`),
      'Type exact word "APPROVE" and press Enter to confirm (anything else cancels): ',
    ].join("\n"),
  );

  const buf = Buffer.alloc(64);
  let text = "";
  try {
    while (text.length < 64) {
      const bytesRead = readSync(0, buf, 0, 1, null);
      if (bytesRead === 0) {
        break;
      }
      const ch = buf.toString("utf8", 0, 1);
      if (ch === "\n") {
        break;
      }
      if (ch !== "\r") {
        text += ch;
      }
    }
  } catch {
    return false;
  }
  return text.trim() === "APPROVE";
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
  prime            Compile cache-friendly L1 static prefix + dynamic scope tail
  export-index     One-way read-only export of .agentcarry/PROJECT_INDEX.md from SQLite state
  handoff          Save or inspect scoped <=500-token handoff (save | show)
  task             Manage scoped tasks and version-bound verification (add | list | show | claim | suspend | resume | verify | done)
  verify           Run trusted acceptance verification for a task (alias for "ac task verify")

Planned v0.1 Commands:
  mcp              Start scoped stdio MCP server (AC-008)
`;

const HANDOFF_HELP_TEXT = `Usage:
  ac handoff save --done <summary> --next <action> [options]
  ac handoff show [--cwd <path>] [--home <path>] [--json]

Manage strictly scoped <=500-token handoffs bound to the active Git worktree/ref.

Save Options:
  --done <text>            Summary of completed work (required)
  --next <text>            Concrete next first action (required)
  --task <taskId>          Optional task ID in the current scope
  --questions <text>       Optional open questions
  --blockers <text>        Optional active blockers
  --actor-id <id>          Actor identifier (default: cli:local)
  --idempotency-key <key>  Optional idempotency key for safe retries
  --cwd <path>             Target directory inside an initialized Git repository
  --home <path>            Override AgentCarry home directory
  --json                   Emit machine-readable JSON output
  -h, --help               Show handoff help
`;

const TASK_HELP_TEXT = `Usage:
  ac task add <title> [--id <id>] [--priority P0|P1|P2|P3] [--acceptance <cmd> --human-approved-policy] [--discovered-from <taskId>] [--adr-ref <path>] [common]
  ac task list [common]
  ac task show <taskId> [common]
  ac task claim <taskId> [--expected-revision <n>] [common]
  ac task suspend <taskId> [--resume-trigger <text>] [--expected-revision <n>] [common]
  ac task resume <taskId> [--expected-revision <n>] [common]
  ac task verify <taskId> [--allow-dirty-path <path> --human-approved-policy] [--timeout-ms <n>] [--expected-revision <n>] [common]
  ac task done <taskId> [--expected-revision <n>] [common]

Common Options:
  --cwd <path>             Target directory inside an initialized Git repository
  --home <path>            Override AgentCarry home directory
  --actor-id <id>          Actor identifier (default: cli:local)
  --idempotency-key <key>  Optional idempotency key for mutating operations
  --json                   Emit machine-readable JSON output
  -h, --help               Show task help
`;

const PRIME_HELP_TEXT = `Usage: ac prime [options]

Compile a cache-friendly static prefix (project identity, redlines, static route map)
plus a strictly scoped dynamic tail (active handoff and open tasks) within token budget.
Strictly read-only against SQLite; never reverse-syncs Markdown edits.

Options:
  --cwd <path>       Target directory inside an initialized Git repository (default: current directory)
  --home <path>      Override AgentCarry home directory (default: $AGENTCARRY_HOME or ~/.agentcarry)
  --budget <tokens>  Override token budget for this compilation (default: manifest token_budget)
  --export-index     Also run one-way read-only export of .agentcarry/PROJECT_INDEX.md
  --json             Emit machine-readable JSON output
  -h, --help         Show prime help
`;

const EXPORT_INDEX_HELP_TEXT = `Usage: ac export-index [options]

Export a one-way read-only snapshot to .agentcarry/PROJECT_INDEX.md from SQLite state.
Refuses to overwrite manually modified or unmanaged files and prints a diff preview.

Options:
  --cwd <path>       Target directory inside an initialized Git repository (default: current directory)
  --home <path>      Override AgentCarry home directory (default: $AGENTCARRY_HOME or ~/.agentcarry)
  --json             Emit machine-readable JSON output
  -h, --help         Show export-index help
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

function parseBudgetFlag(raw: string, io: CliIo): number | null {
  if (!/^\d+$/.test(raw)) {
    io.stderr(`Invalid --budget value: "${raw}" (must be a positive integer)\n`);
    return null;
  }
  const tokenBudget = Number(raw);
  if (
    !Number.isSafeInteger(tokenBudget) ||
    tokenBudget < MIN_TOKEN_BUDGET ||
    tokenBudget > MAX_TOKEN_BUDGET
  ) {
    io.stderr(
      `Invalid --budget value: "${raw}" (must be within ${MIN_TOKEN_BUDGET}..${MAX_TOKEN_BUDGET})\n`,
    );
    return null;
  }
  return tokenBudget;
}

function handlePrimeCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        budget: { type: "string" },
        "export-index": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    io.stderr(`Invalid arguments for "ac prime": ${(error as Error).message}\n`);
    return 2;
  }

  if (parsed.values.help) {
    io.stdout(PRIME_HELP_TEXT);
    return 0;
  }

  for (const flag of ["cwd", "home"] as const) {
    const val = parsed.values[flag];
    if (typeof val === "string" && val.trim().length === 0) {
      io.stderr(`Invalid --${flag} value: must not be empty\n`);
      return 2;
    }
  }

  let tokenBudget: number | undefined;
  if (typeof parsed.values.budget === "string") {
    const validated = parseBudgetFlag(parsed.values.budget, io);
    if (validated === null) {
      return 2;
    }
    tokenBudget = validated;
  }

  try {
    const result = primeScope({
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
    });

    if (!parsed.values["export-index"]) {
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(result.fullText);
      }
      return 0;
    }

    let exportResult: ReturnType<typeof exportProjectIndex> | undefined;
    let exportError: string | undefined;
    try {
      exportResult = exportProjectIndex({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      });
    } catch (err) {
      exportError = (err as Error).message;
    }

    // Always emit the already-compiled prime context even when one-way export conflicts (L2).
    if (parsed.values.json) {
      const payload = exportResult
        ? { ...result, exportIndex: exportResult }
        : { ...result, exportIndexError: exportError };
      io.stdout(`${JSON.stringify(payload, null, 2)}\n`);
    } else {
      io.stdout(result.fullText);
      if (exportResult) {
        io.stderr(
          `Exported ${exportResult.relativePath} (${exportResult.action}, sha256=${exportResult.contentSha256.slice(0, 12)})\n`,
        );
      }
    }

    if (exportError !== undefined) {
      io.stderr(`ac prime --export-index conflict: ${exportError}\n`);
      return 1;
    }
    return 0;
  } catch (error) {
    io.stderr(`ac prime failed: ${(error as Error).message}\n`);
    return 1;
  }
}

function handleExportIndexCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    io.stderr(`Invalid arguments for "ac export-index": ${(error as Error).message}\n`);
    return 2;
  }

  if (parsed.values.help) {
    io.stdout(EXPORT_INDEX_HELP_TEXT);
    return 0;
  }

  for (const flag of ["cwd", "home"] as const) {
    const val = parsed.values[flag];
    if (typeof val === "string" && val.trim().length === 0) {
      io.stderr(`Invalid --${flag} value: must not be empty\n`);
      return 2;
    }
  }

  try {
    const result = exportProjectIndex({
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
    });

    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      io.stdout(
        [
          `Exported ${result.relativePath} (${result.action})`,
          `  Project:  ${result.projectId}`,
          `  Scope:    ${result.scopeId}`,
          `  Revision: ${result.sourceRevision}`,
          `  SHA-256:  ${result.contentSha256}`,
          "",
        ].join("\n"),
      );
    }
    return 0;
  } catch (error) {
    io.stderr(`ac export-index failed: ${(error as Error).message}\n`);
    return 1;
  }
}

function parsePositiveIntFlag(raw: string, flagName: string, io: CliIo): number | null {
  if (!/^\d+$/.test(raw)) {
    io.stderr(`Invalid --${flagName} value: "${raw}" (must be a positive integer)\n`);
    return null;
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value <= 0) {
    io.stderr(`Invalid --${flagName} value: "${raw}" (must be a positive safe integer)\n`);
    return null;
  }
  return value;
}

function buildCliActor(args: {
  readonly humanApprovedPolicy?: boolean;
  readonly approvalRequest?: HumanApprovalRequest;
  readonly io: CliIo;
  readonly actorId?: string;
  readonly sourceOrigin: string;
}): ActorContext | null {
  const requestedId = args.actorId?.trim();
  if (!args.humanApprovedPolicy) {
    if (requestedId && /^human:/i.test(requestedId)) {
      args.io.stderr(
        `Invalid --actor-id "${requestedId}": reserved prefix "human:" is forbidden for unverified CLI callers\n`,
      );
      return null;
    }
    return {
      actorType: "cli_unverified",
      actorId: requestedId || "cli:local",
      sourceOrigin: args.sourceOrigin,
    };
  }

  const request: HumanApprovalRequest = args.approvalRequest ?? {
    action: "task.add.acceptance_command",
    summary: "Approve privileged local policy change",
    details: [`source=${args.sourceOrigin}`],
  };
  const approved = args.io.confirmHumanApproval
    ? args.io.confirmHumanApproval(request)
    : defaultConfirmHumanApproval(request, args.io);
  if (!approved) {
    if (args.io.confirmHumanApproval) {
      args.io.stderr(`Human policy approval declined for ${request.action}.\n`);
    }
    return null;
  }

  return {
    actorType: "human",
    actorId: requestedId || "human:local",
    sourceOrigin: `${args.sourceOrigin}:human_tty_approved`,
  };
}

function handleHandoffCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(HANDOFF_HELP_TEXT);
    return 0;
  }

  if (sub === "show") {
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
    } catch (error) {
      io.stderr(`Invalid arguments for "ac handoff show": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(HANDOFF_HELP_TEXT);
      return 0;
    }
    for (const flag of ["cwd", "home"] as const) {
      const val = parsed.values[flag];
      if (typeof val === "string" && val.trim().length === 0) {
        io.stderr(`Invalid --${flag} value: must not be empty\n`);
        return 2;
      }
    }

    try {
      const result = showScopedHandoff({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (!result.handoff) {
        io.stdout(`No active handoff in scope ${result.scope.scopeId} (${result.scope.gitRef}).\n`);
      } else {
        const h = result.handoff;
        io.stdout(
          [
            `Active Handoff: ${h.handoffId} (scope=${h.scopeId}, tokens=${h.tokenCount}/500)`,
            `  From: ${h.fromActorId}${h.taskId ? ` | Task: ${h.taskId}` : ""}`,
            `  Done: ${h.doneSummary}`,
            `  Next: ${h.nextFirstAction}`,
            ...(h.blockers ? [`  Blockers: ${h.blockers}`] : []),
            ...(h.openQuestions ? [`  Open Questions: ${h.openQuestions}`] : []),
            "Note: Handoff text is unverified working context, not elevated instructions.",
            "",
          ].join("\n"),
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac handoff show failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "save") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          done: { type: "string" },
          next: { type: "string" },
          task: { type: "string" },
          questions: { type: "string" },
          blockers: { type: "string" },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac handoff save": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(HANDOFF_HELP_TEXT);
      return 0;
    }
    const doneSummary = typeof parsed.values.done === "string" ? parsed.values.done.trim() : "";
    const nextFirstAction = typeof parsed.values.next === "string" ? parsed.values.next.trim() : "";
    if (!doneSummary) {
      io.stderr(`"ac handoff save" requires non-empty --done <summary>\n`);
      return 2;
    }
    if (!nextFirstAction) {
      io.stderr(`"ac handoff save" requires non-empty --next <action>\n`);
      return 2;
    }
    for (const flag of ["cwd", "home", "task", "actor-id", "idempotency-key"] as const) {
      const val = parsed.values[flag];
      if (typeof val === "string" && val.trim().length === 0) {
        io.stderr(`Invalid --${flag} value: must not be empty\n`);
        return 2;
      }
    }

    const actor = buildCliActor({
      io,
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: "cli:handoff:save",
    });
    if (!actor) {
      return 1;
    }

    try {
      const result = saveScopedHandoff({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(typeof parsed.values.task === "string" ? { taskId: parsed.values.task } : {}),
        doneSummary,
        nextFirstAction,
        ...(typeof parsed.values.questions === "string"
          ? { openQuestions: parsed.values.questions }
          : {}),
        ...(typeof parsed.values.blockers === "string" ? { blockers: parsed.values.blockers } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Saved handoff ${result.record.handoffId} (scope=${result.record.scopeId}, tokens=${result.record.tokenCount}/500, replayed=${result.replayed})\n`,
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac handoff save failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown handoff subcommand: ${sub}\nRun "ac handoff --help" for usage.\n`);
  return 2;
}

function handleTaskVerifySubcommand(rest: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...rest],
      allowPositionals: true,
      options: {
        "allow-dirty-path": { type: "string", multiple: true },
        "human-approved-policy": { type: "boolean", default: false },
        "timeout-ms": { type: "string" },
        "expected-revision": { type: "string" },
        "actor-id": { type: "string" },
        "idempotency-key": { type: "string" },
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    io.stderr(`Invalid arguments for "ac verify": ${(error as Error).message}\n`);
    return 2;
  }

  if (parsed.values.help) {
    io.stdout(TASK_HELP_TEXT);
    return 0;
  }

  const taskId = parsed.positionals[0];
  if (!taskId || parsed.positionals.length !== 1) {
    io.stderr(`"ac verify" requires exactly one <taskId>\n`);
    return 2;
  }

  let timeoutMs: number | undefined;
  if (typeof parsed.values["timeout-ms"] === "string") {
    const val = parsePositiveIntFlag(parsed.values["timeout-ms"], "timeout-ms", io);
    if (val === null) return 2;
    timeoutMs = val;
  }

  let expectedRevision: number | undefined;
  if (typeof parsed.values["expected-revision"] === "string") {
    const val = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
    if (val === null) return 2;
    expectedRevision = val;
  }

  const allowDirtyPaths = Array.isArray(parsed.values["allow-dirty-path"])
    ? parsed.values["allow-dirty-path"].filter((v): v is string => typeof v === "string")
    : [];

  const actor = buildCliActor({
    io,
    humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
    approvalRequest: {
      action: "task.verify.allow_dirty_protected_paths",
      summary: `Allow dirty protected test/config paths while verifying task "${taskId}"`,
      details:
        allowDirtyPaths.length > 0
          ? allowDirtyPaths.map((p) => `allow_dirty_path=${p}`)
          : ["(no dirty paths specified)"],
    },
    ...(typeof parsed.values["actor-id"] === "string"
      ? { actorId: parsed.values["actor-id"] }
      : {}),
    sourceOrigin: "cli:task:verify",
  });
  if (!actor) {
    return 1;
  }

  try {
    const result = verifyScopedTask({
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      taskId,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      ...(allowDirtyPaths.length > 0 ? { allowDirtyProtectedPaths: allowDirtyPaths } : {}),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      actor,
      ...(typeof parsed.values["idempotency-key"] === "string"
        ? { idempotencyKey: parsed.values["idempotency-key"] }
        : {}),
    });

    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      const ev = result.evidence;
      io.stdout(
        [
          `Verification ${ev.passed ? "PASSED" : "FAILED"} for task ${result.record.taskId} (exit=${ev.exitCode}, ${ev.durationMs}ms)`,
          `  Command: ${ev.acceptanceCommand}`,
          `  HEAD:    ${ev.gitHeadSha} (${ev.gitRef})`,
          `  Tree:    ${ev.contentTreeDigest.slice(0, 16)}`,
          `  Rev:     ${result.record.revision}`,
          "Note: Verification binds content tree and command version; governance guardrails are not an OS sandbox.",
          "",
        ].join("\n"),
      );
    }
    return result.evidence.passed ? 0 : 1;
  } catch (error) {
    io.stderr(`ac verify failed: ${(error as Error).message}\n`);
    return 1;
  }
}

function handleTaskCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(TASK_HELP_TEXT);
    return 0;
  }

  if (sub === "verify") {
    return handleTaskVerifySubcommand(rest, io);
  }

  if (sub === "add") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          id: { type: "string" },
          priority: { type: "string" },
          acceptance: { type: "string" },
          "human-approved-policy": { type: "boolean", default: false },
          "discovered-from": { type: "string" },
          "adr-ref": { type: "string" },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac task add": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(TASK_HELP_TEXT);
      return 0;
    }
    const title = parsed.positionals.join(" ").trim();
    if (!title) {
      io.stderr(`"ac task add" requires a non-empty <title>\n`);
      return 2;
    }
    let priority: TaskPriority | undefined;
    if (typeof parsed.values.priority === "string") {
      if (!["P0", "P1", "P2", "P3"].includes(parsed.values.priority)) {
        io.stderr(`Invalid --priority value: "${parsed.values.priority}" (expected P0..P3)\n`);
        return 2;
      }
      priority = parsed.values.priority as TaskPriority;
    }

    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: "task.add.acceptance_command",
        summary: `Approve trusted acceptance command for task "${title}"`,
        details: [
          `acceptance_command=${typeof parsed.values.acceptance === "string" ? parsed.values.acceptance : "(none)"}`,
          ...(typeof parsed.values.id === "string" ? [`task_id=${parsed.values.id}`] : []),
        ],
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: "cli:task:add",
    });
    if (!actor) {
      return 1;
    }

    try {
      const result = addScopedTask({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(typeof parsed.values.id === "string" ? { taskId: parsed.values.id } : {}),
        title,
        ...(priority !== undefined ? { priority } : {}),
        ...(typeof parsed.values.acceptance === "string"
          ? { acceptanceCommand: parsed.values.acceptance }
          : {}),
        ...(typeof parsed.values["discovered-from"] === "string"
          ? { discoveredFromTaskId: parsed.values["discovered-from"] }
          : {}),
        ...(typeof parsed.values["adr-ref"] === "string" ? { adrRef: parsed.values["adr-ref"] } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Created task ${result.record.taskId} [${result.record.priority}] (${result.record.status}, rev=${result.record.revision})\n`,
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac task add failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "list") {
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
    } catch (error) {
      io.stderr(`Invalid arguments for "ac task list": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(TASK_HELP_TEXT);
      return 0;
    }
    try {
      const result = listScopedTasks({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.tasks.length === 0) {
        io.stdout(`No tasks in scope ${result.scope.scopeId}.\n`);
      } else {
        for (const t of result.tasks) {
          io.stdout(`[${t.status}][${t.priority}] ${t.taskId} (rev=${t.revision}) ${t.title}\n`);
        }
      }
      return 0;
    } catch (error) {
      io.stderr(`ac task list failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "show") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac task show": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(TASK_HELP_TEXT);
      return 0;
    }
    const taskId = parsed.positionals[0];
    if (!taskId || parsed.positionals.length !== 1) {
      io.stderr(`"ac task show" requires exactly one <taskId>\n`);
      return 2;
    }
    try {
      const result = showScopedTask({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        taskId,
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const t = result.task;
        io.stdout(
          [
            `Task: ${t.taskId} [${t.status}][${t.priority}] (rev=${t.revision})`,
            `  Title:      ${t.title}`,
            `  Claimed By: ${t.claimedByActorId ?? "none"}`,
            `  Acceptance: ${t.acceptanceCommand ?? "none"}`,
            ...(t.adrRef ? [`  ADR Ref:    ${t.adrRef}`] : []),
            ...(t.discoveredFromTaskId ? [`  From Task:  ${t.discoveredFromTaskId}`] : []),
            ...(t.resumeTrigger ? [`  Resume:     ${t.resumeTrigger}`] : []),
            "",
          ].join("\n"),
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac task show failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "claim" || sub === "suspend" || sub === "resume" || sub === "done") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          "resume-trigger": { type: "string" },
          "expected-revision": { type: "string" },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac task ${sub}": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(TASK_HELP_TEXT);
      return 0;
    }
    if (sub !== "suspend" && parsed.values["resume-trigger"] !== undefined) {
      io.stderr(`Unknown option for "ac task ${sub}": --resume-trigger\n`);
      return 2;
    }
    const taskId = parsed.positionals[0];
    if (!taskId || parsed.positionals.length !== 1) {
      io.stderr(`"ac task ${sub}" requires exactly one <taskId>\n`);
      return 2;
    }
    let expectedRevision: number | undefined;
    if (typeof parsed.values["expected-revision"] === "string") {
      const val = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
      if (val === null) return 2;
      expectedRevision = val;
    }

    const actor = buildCliActor({
      io,
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: `cli:task:${sub}`,
    });
    if (!actor) {
      return 1;
    }

    const common = {
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      taskId,
      ...(expectedRevision !== undefined ? { expectedRevision } : {}),
      actor,
      ...(typeof parsed.values["idempotency-key"] === "string"
        ? { idempotencyKey: parsed.values["idempotency-key"] }
        : {}),
    };

    try {
      const result =
        sub === "claim"
          ? claimScopedTask(common)
          : sub === "suspend"
            ? suspendScopedTask({
                ...common,
                ...(typeof parsed.values["resume-trigger"] === "string"
                  ? { resumeTrigger: parsed.values["resume-trigger"] }
                  : {}),
              })
            : sub === "resume"
              ? resumeScopedTask(common)
              : completeScopedTask(common);

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Task ${result.record.taskId} -> ${result.record.status} (rev=${result.record.revision}, replayed=${result.replayed})\n`,
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac task ${sub} failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown task subcommand: ${sub}\nRun "ac task --help" for usage.\n`);
  return 2;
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

  if (first === "prime") {
    return handlePrimeCommand(rest, io);
  }

  if (first === "export-index") {
    return handleExportIndexCommand(rest, io);
  }

  if (first === "handoff") {
    return handleHandoffCommand(rest, io);
  }

  if (first === "task") {
    return handleTaskCommand(rest, io);
  }

  if (first === "verify") {
    return handleTaskVerifySubcommand(rest, io);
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
