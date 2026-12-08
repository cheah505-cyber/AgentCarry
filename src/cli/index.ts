#!/usr/bin/env node
import { readSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import {
  DEFAULT_HOST_CAPABILITY_MATRIX,
  buildIncrementalDeltaReminder,
  buildScopedColdreadPrompt,
  handleClaudeSessionStartHook,
  parseClaudeSessionStartInput,
  renderAgentsRulesBridge,
  renderClaudeCodeHookConfig,
  renderCodexMcpConfig,
  renderColdreadScore,
  scoreScopedColdreadAnswer,
} from "../adapters/index.js";
import { startStdioMcpServer } from "../mcp/index.js";

import {
  MAX_TOKEN_BUDGET,
  MIN_TOKEN_BUDGET,
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  completeScopedTask,
  exportProjectIndex,
  initProject,
  listScopedMemories,
  listScopedTasks,
  primeScope,
  promoteScopedMemory,
  quarantineScopedMemory,
  readSmallRegularFileNoFollow,
  resumeScopedTask,
  saveScopedHandoff,
  showScopedHandoff,
  showScopedMemory,
  showScopedTask,
  suspendScopedTask,
  verifyScopedTask,
  type ActorContext,
  type MemoryCategory,
  type MemoryState,
  type MemoryTier,
  type TaskPriority,
} from "../core/index.js";

export const CLI_VERSION = "0.1.0-alpha.0";

export interface HumanApprovalRequest {
  readonly action:
    | "task.add.acceptance_command"
    | "task.verify.allow_dirty_protected_paths"
    | "memory.add.l1_active"
    | "memory.promote.l1_active"
    | "memory.quarantine.l1_active";
  readonly summary: string;
  readonly details: readonly string[];
}

export interface CliIo {
  readonly stdout: (text: string) => void;
  readonly stderr: (text: string) => void;
  /** Optional stdin text injection for deterministic testing of stdin-reading subcommands. */
  readonly stdinText?: string;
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
  memory           Manage L1/L2 memory entries with write-gate, zero-sum replacement, and quarantine (add | list | show | promote | quarantine)
  task             Manage scoped tasks and version-bound verification (add | list | show | claim | suspend | resume | verify | done)
  verify           Run trusted acceptance verification for a task (alias for "ac task verify")
  mcp              Start strictly scope-bound stdio MCP server (7 tools, no project_id param)
  hook             Run host lifecycle hook or event-driven delta reminder (claude-session-start | delta)
  adapter          Inspect host capability matrix or print read-only host config snippets (matrix | claude-config | codex-config | agents-bridge)
  coldread         Generate 5-question cold-read prompt or form-score a cross-host handoff answer (prompt | score)
`;

const MCP_HELP_TEXT = `Usage: ac mcp [options]

Start the strictly scope-bound standard stdio MCP server (7 tools, additionalProperties=false).
Scope (project_id + scope_id) is locked from startup cwd and never exposed as a model parameter.

Options:
  --cwd <path>       Target directory inside an initialized Git repository (default: current directory)
  --home <path>      Override AgentCarry home directory (default: $AGENTCARRY_HOME or ~/.agentcarry)
  -h, --help         Show mcp help
`;

const HOOK_HELP_TEXT = `Usage:
  ac hook claude-session-start [--cwd <path>] [--home <path>] [--budget <tokens>]
  ac hook delta [--cwd <path>] [--home <path>] [--last-fingerprint <sha>] [--json]

Host hook and event-driven incremental delta entrypoints (never modifies global host configs).
`;

const ADAPTER_HELP_TEXT = `Usage:
  ac adapter matrix [--json]
  ac adapter claude-config [--command <cmd>]
  ac adapter codex-config [--cwd <path>] [--command <cmd>] [--server-name <name>]
  ac adapter agents-bridge

Inspect host capability matrix or print read-only config/rule snippets without modifying host files.
`;

const COLDREAD_HELP_TEXT = `Usage:
  ac coldread prompt [--cwd <path>] [--home <path>] [--json]
  ac coldread score --answer-file <path> [--cwd <path>] [--home <path>] [--json]

Cross-host handoff fidelity regression helper (5-question cold-read prompt + form-only scorer).
`;

const MEMORY_HELP_TEXT = `Usage:
  ac memory add --title <text> --body <text> --origin-why <text> --trigger-cond <text> [options]
  ac memory list [--tier L1_HOT|L2_WARM|L3_COLD] [--state active|proposed|quarantined|superseded|archived] [--category <cat>] [common]
  ac memory show <entryId> [common]
  ac memory promote <entryId> --human-approved-policy [--origin-why <text>] [--trigger-cond <text>] [--anchor <kind:ref>] [--replace <entryId>] [--allow-from-quarantine] [common]
  ac memory quarantine <entryId> --reason <text> [--human-approved-policy] [--reexport | --no-reexport] [common]

Manage project memory entries with deterministic write-gate security invariants:
- High-confidence secrets are hard-blocked across all tiers (zero plaintext persistence).
- L1_HOT requires parseable structured evidence anchors in origin_why, concrete trigger_cond,
  L4_HUMAN_VERIFIED approval (--human-approved-policy with interactive TTY confirmation),
  and transactional zero-sum replacement (--replace) once L1 slots or tokens reach ceiling.
- Quarantined or superseded entries are never injected into "ac prime" or PROJECT_INDEX.md.

Add Options:
  --id <entryId>           Optional custom entry ID
  --tier <tier>            L1_HOT | L2_WARM | L3_COLD (default: L2_WARM)
  --category <cat>         overview | convention | friction | module_map | decision (default: convention)
  --title <text>           Concise memory title (required)
  --body <text>            Memory body content (required)
  --origin-why <text>      Reason + structured evidence anchor for L1 (e.g. task:AC-007, adr:DEC-06, commit:484c5c4, file:src/a.ts:10)
  --anchor <kind:ref>      Additional structured evidence anchor (repeatable)
  --trigger-cond <text>    Concrete scenario/path/command when this memory applies (required)
  --propose                Stage L1 entry as proposed instead of direct activation
  --replace <entryId>      Active L1 entry ID to supersede atomically (repeatable)
  --source-origin <origin> Provenance tag (e.g. external:pr_comment forces untrusted classification)
  --human-approved-policy  Confirm via interactive TTY to authorize L4_HUMAN_VERIFIED L1 write/promotion

Common Options:
  --cwd <path>             Target directory inside an initialized Git repository
  --home <path>            Override AgentCarry home directory
  --actor-id <id>          Actor identifier (default: cli:local)
  --idempotency-key <key>  Optional idempotency key for mutating operations
  --json                   Emit machine-readable JSON output
  -h, --help               Show memory help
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

const VALID_MEMORY_TIERS = new Set<MemoryTier>(["L1_HOT", "L2_WARM", "L3_COLD"]);
const VALID_MEMORY_CATEGORIES = new Set<MemoryCategory>([
  "overview",
  "convention",
  "friction",
  "module_map",
  "decision",
]);
const VALID_MEMORY_STATES = new Set<MemoryState>([
  "active",
  "proposed",
  "quarantined",
  "superseded",
  "archived",
]);

function rejectEmptyStringFlags(
  values: Readonly<Record<string, unknown>>,
  flags: readonly string[],
  io: CliIo,
): boolean {
  for (const flag of flags) {
    const val = values[flag];
    if (typeof val === "string" && val.trim().length === 0) {
      io.stderr(`Invalid --${flag} value: must not be empty\n`);
      return true;
    }
  }
  return false;
}

function handleMemoryCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(MEMORY_HELP_TEXT);
    return 0;
  }

  if (sub === "list") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          tier: { type: "string" },
          state: { type: "string" },
          category: { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac memory list": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }

    const tier = typeof parsed.values.tier === "string" ? parsed.values.tier : undefined;
    if (tier !== undefined && !VALID_MEMORY_TIERS.has(tier as MemoryTier)) {
      io.stderr(`Invalid --tier "${tier}" (expected L1_HOT, L2_WARM, or L3_COLD)\n`);
      return 2;
    }
    const state = typeof parsed.values.state === "string" ? parsed.values.state : undefined;
    if (state !== undefined && !VALID_MEMORY_STATES.has(state as MemoryState)) {
      io.stderr(
        `Invalid --state "${state}" (expected active, proposed, quarantined, superseded, or archived)\n`,
      );
      return 2;
    }
    const category = typeof parsed.values.category === "string" ? parsed.values.category : undefined;
    if (category !== undefined && !VALID_MEMORY_CATEGORIES.has(category as MemoryCategory)) {
      io.stderr(
        `Invalid --category "${category}" (expected overview, convention, friction, module_map, or decision)\n`,
      );
      return 2;
    }

    try {
      const result = listScopedMemories({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        filter: {
          ...(tier !== undefined ? { tier: tier as MemoryTier } : {}),
          ...(state !== undefined ? { state: state as MemoryState } : {}),
          ...(category !== undefined ? { category: category as MemoryCategory } : {}),
        },
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.entries.length === 0) {
        io.stdout(`No memory entries matched in project ${result.projectId}.\n`);
      } else {
        for (const entry of result.entries) {
          io.stdout(
            `[${entry.tier}][${entry.state}][${entry.category}] ${entry.entryId} (rev=${entry.revision}, trust=${entry.trustLevel}, tokens=${entry.tokenCount}): ${entry.title}\n`,
          );
        }
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory list failed: ${(error as Error).message}\n`);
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
      io.stderr(`Invalid arguments for "ac memory show": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory show" requires exactly one <entryId>\n`);
      return 2;
    }
    try {
      const result = showScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        const e = result.entry;
        io.stdout(
          [
            `Memory ${e.entryId} [${e.tier}/${e.state}/${e.category}] (rev=${e.revision}, tokens=${e.tokenCount})`,
            `  Title:       ${e.title}`,
            `  Trust:       ${e.trustLevel} (source=${e.sourceOrigin})`,
            `  Trigger:     ${e.triggerCond}`,
            `  Origin Why:  ${e.originWhy}`,
            `  Anchors:     ${e.evidenceAnchors.map((a) => a.raw).join(", ") || "(none)"}`,
            ...(e.quarantineReason ? [`  Quarantine:  ${e.quarantineReason}`] : []),
            ...(e.supersededByEntryId ? [`  Superseded:  ${e.supersededByEntryId}`] : []),
            `  Body:        ${e.body}`,
            "",
          ].join("\n"),
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory show failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "add") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          id: { type: "string" },
          tier: { type: "string" },
          category: { type: "string" },
          title: { type: "string" },
          body: { type: "string" },
          "origin-why": { type: "string" },
          anchor: { type: "string", multiple: true },
          "trigger-cond": { type: "string" },
          propose: { type: "boolean", default: false },
          replace: { type: "string", multiple: true },
          "source-origin": { type: "string" },
          "human-approved-policy": { type: "boolean", default: false },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac memory add": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }

    const tierRaw = typeof parsed.values.tier === "string" ? parsed.values.tier : "L2_WARM";
    if (!VALID_MEMORY_TIERS.has(tierRaw as MemoryTier)) {
      io.stderr(`Invalid --tier "${tierRaw}" (expected L1_HOT, L2_WARM, or L3_COLD)\n`);
      return 2;
    }
    const categoryRaw =
      typeof parsed.values.category === "string" ? parsed.values.category : "convention";
    if (!VALID_MEMORY_CATEGORIES.has(categoryRaw as MemoryCategory)) {
      io.stderr(
        `Invalid --category "${categoryRaw}" (expected overview, convention, friction, module_map, or decision)\n`,
      );
      return 2;
    }

    const title = typeof parsed.values.title === "string" ? parsed.values.title.trim() : "";
    const body = typeof parsed.values.body === "string" ? parsed.values.body.trim() : "";
    const originWhy =
      typeof parsed.values["origin-why"] === "string" ? parsed.values["origin-why"].trim() : "";
    const triggerCond =
      typeof parsed.values["trigger-cond"] === "string" ? parsed.values["trigger-cond"].trim() : "";
    if (!title || !body || !originWhy || !triggerCond) {
      io.stderr(
        `"ac memory add" requires non-empty --title, --body, --origin-why, and --trigger-cond\n`,
      );
      return 2;
    }
    for (const flag of ["cwd", "home", "id", "actor-id", "idempotency-key", "source-origin"] as const) {
      const val = parsed.values[flag];
      if (typeof val === "string" && val.trim().length === 0) {
        io.stderr(`Invalid --${flag} value: must not be empty\n`);
        return 2;
      }
    }

    const anchors = Array.isArray(parsed.values.anchor)
      ? parsed.values.anchor.filter((v): v is string => typeof v === "string")
      : [];
    const replaceIds = Array.isArray(parsed.values.replace)
      ? parsed.values.replace.filter((v): v is string => typeof v === "string")
      : [];
    const sourceOrigin =
      typeof parsed.values["source-origin"] === "string" && parsed.values["source-origin"].trim()
        ? parsed.values["source-origin"].trim()
        : "cli:memory:add";

    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: "memory.add.l1_active",
        summary: `Approve L4_HUMAN_VERIFIED memory write "${title}" (tier=${tierRaw})`,
        details: [
          `tier=${tierRaw}`,
          `category=${categoryRaw}`,
          `title=${title}`,
          `body=${body}`,
          `origin_why=${originWhy}`,
          ...(anchors.length > 0 ? [`anchors=${anchors.join(", ")}`] : []),
          `trigger_cond=${triggerCond}`,
          ...(replaceIds.length > 0 ? [`replace=${replaceIds.join(", ")}`] : []),
        ],
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin,
    });
    if (!actor) {
      return 1;
    }

    try {
      const result = addScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(typeof parsed.values.id === "string" ? { entryId: parsed.values.id } : {}),
        tier: tierRaw as MemoryTier,
        category: categoryRaw as MemoryCategory,
        title,
        body,
        originWhy,
        ...(anchors.length > 0 ? { extraAnchors: anchors } : {}),
        triggerCond,
        ...(parsed.values.propose === true ? { proposeOnly: true } : {}),
        ...(replaceIds.length > 0 ? { replaceEntryIds: replaceIds } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.quarantined) {
        io.stderr(
          `Blocked & quarantined memory ${result.record.entryId} (event=${result.eventId}): ${result.quarantineReason}\n`,
        );
      } else {
        const replacedNote =
          result.supersededEntryIds.length > 0
            ? `, superseded=[${result.supersededEntryIds.join(", ")}]`
            : "";
        io.stdout(
          `Saved memory ${result.record.entryId} [${result.record.tier}/${result.record.state}] (tokens=${result.record.tokenCount}, rev=${result.record.revision}${replacedNote}, replayed=${result.replayed})\n`,
        );
      }
      return result.quarantined ? 1 : 0;
    } catch (error) {
      io.stderr(`ac memory add failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "promote") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          "origin-why": { type: "string" },
          anchor: { type: "string", multiple: true },
          "trigger-cond": { type: "string" },
          replace: { type: "string", multiple: true },
          "allow-from-quarantine": { type: "boolean", default: false },
          "expected-revision": { type: "string" },
          "human-approved-policy": { type: "boolean", default: false },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac memory promote": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (
      rejectEmptyStringFlags(
        parsed.values,
        ["cwd", "home", "actor-id", "idempotency-key", "origin-why", "trigger-cond"],
        io,
      )
    ) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory promote" requires exactly one <entryId>\n`);
      return 2;
    }

    let expectedRevision: number | undefined;
    if (typeof parsed.values["expected-revision"] === "string") {
      const val = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
      if (val === null) return 2;
      expectedRevision = val;
    }
    const anchors = Array.isArray(parsed.values.anchor)
      ? parsed.values.anchor.filter((v): v is string => typeof v === "string")
      : [];
    const replaceIds = Array.isArray(parsed.values.replace)
      ? parsed.values.replace.filter((v): v is string => typeof v === "string")
      : [];

    // Preload exact target snapshot BEFORE human approval so approval displays actual content
    // and binds revision + content_hash against TOCTOU mutation during review (Codex H5).
    let preloadedEntry: ReturnType<typeof showScopedMemory>["entry"];
    try {
      preloadedEntry = showScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      }).entry;
    } catch (error) {
      io.stderr(`ac memory promote failed: ${(error as Error).message}\n`);
      return 1;
    }
    const effectiveOriginWhy =
      typeof parsed.values["origin-why"] === "string"
        ? parsed.values["origin-why"]
        : preloadedEntry.originWhy;
    const effectiveTriggerCond =
      typeof parsed.values["trigger-cond"] === "string"
        ? parsed.values["trigger-cond"]
        : preloadedEntry.triggerCond;
    const lockedRevision = expectedRevision ?? preloadedEntry.revision;
    const lockedContentHash = preloadedEntry.contentHash;

    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: "memory.promote.l1_active",
        summary: `Promote memory entry "${entryId}" (rev=${lockedRevision}) to active L1_HOT`,
        details: [
          `entryId=${entryId}`,
          `revision=${lockedRevision}`,
          `content_hash=${lockedContentHash}`,
          `title=${preloadedEntry.title}`,
          `body=${preloadedEntry.body}`,
          `origin_why=${effectiveOriginWhy}`,
          ...(anchors.length > 0 ? [`extra_anchors=${anchors.join(", ")}`] : []),
          `trigger_cond=${effectiveTriggerCond}`,
          ...(parsed.values["allow-from-quarantine"] === true
            ? ["allow_from_quarantine=true"]
            : []),
          ...(replaceIds.length > 0 ? [`replace=${replaceIds.join(", ")}`] : []),
        ],
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: "cli:memory:promote",
    });
    if (!actor) {
      return 1;
    }

    try {
      const result = promoteScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
        expectedRevision: lockedRevision,
        expectedContentHash: lockedContentHash,
        ...(typeof parsed.values["origin-why"] === "string"
          ? { originWhy: parsed.values["origin-why"] }
          : {}),
        ...(anchors.length > 0 ? { extraAnchors: anchors } : {}),
        ...(typeof parsed.values["trigger-cond"] === "string"
          ? { triggerCond: parsed.values["trigger-cond"] }
          : {}),
        ...(replaceIds.length > 0 ? { replaceEntryIds: replaceIds } : {}),
        ...(parsed.values["allow-from-quarantine"] === true ? { allowFromQuarantine: true } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Promoted memory ${result.record.entryId} -> L1_HOT/active (rev=${result.record.revision}, superseded=[${result.supersededEntryIds.join(", ")}])\n`,
        );
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory promote failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "quarantine") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        options: {
          reason: { type: "string" },
          reexport: { type: "boolean", default: false },
          "no-reexport": { type: "boolean", default: false },
          "expected-revision": { type: "string" },
          "human-approved-policy": { type: "boolean", default: false },
          "actor-id": { type: "string" },
          "idempotency-key": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac memory quarantine": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(MEMORY_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "actor-id", "idempotency-key"], io)) {
      return 2;
    }
    const entryId = parsed.positionals[0];
    if (!entryId || parsed.positionals.length !== 1) {
      io.stderr(`"ac memory quarantine" requires exactly one <entryId>\n`);
      return 2;
    }
    const reason = typeof parsed.values.reason === "string" ? parsed.values.reason.trim() : "";
    if (!reason) {
      io.stderr(`"ac memory quarantine" requires non-empty --reason <text>\n`);
      return 2;
    }
    if (parsed.values.reexport === true && parsed.values["no-reexport"] === true) {
      io.stderr(`Cannot pass both --reexport and --no-reexport\n`);
      return 2;
    }

    let expectedRevision: number | undefined;
    if (typeof parsed.values["expected-revision"] === "string") {
      const val = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
      if (val === null) return 2;
      expectedRevision = val;
    }

    let preloadedEntry: ReturnType<typeof showScopedMemory>["entry"];
    try {
      preloadedEntry = showScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
      }).entry;
    } catch (error) {
      io.stderr(`ac memory quarantine failed: ${(error as Error).message}\n`);
      return 1;
    }
    const lockedRevision = expectedRevision ?? preloadedEntry.revision;
    const lockedContentHash = preloadedEntry.contentHash;

    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: "memory.quarantine.l1_active",
        summary: `Quarantine memory entry "${entryId}" [${preloadedEntry.tier}/${preloadedEntry.trustLevel}] (rev=${lockedRevision})`,
        details: [
          `entryId=${entryId}`,
          `revision=${lockedRevision}`,
          `content_hash=${lockedContentHash}`,
          `title=${preloadedEntry.title}`,
          `body=${preloadedEntry.body}`,
          `reason=${reason}`,
        ],
      },
      ...(typeof parsed.values["actor-id"] === "string"
        ? { actorId: parsed.values["actor-id"] }
        : {}),
      sourceOrigin: "cli:memory:quarantine",
    });
    if (!actor) {
      return 1;
    }

    const reexportIndex =
      parsed.values["no-reexport"] === true
        ? false
        : parsed.values.reexport === true
          ? true
          : undefined;

    try {
      const result = quarantineScopedMemory({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        entryId,
        expectedRevision: lockedRevision,
        expectedContentHash: lockedContentHash,
        reason,
        ...(reexportIndex !== undefined ? { reexportIndex } : {}),
        actor,
        ...(typeof parsed.values["idempotency-key"] === "string"
          ? { idempotencyKey: parsed.values["idempotency-key"] }
          : {}),
      });

      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(
          `Quarantined memory ${result.record.entryId} (rev=${result.record.revision}, reexport=${result.reexportStatus})\n`,
        );
      }
      if (result.reexportStatus === "conflict") {
        io.stderr(
          `Quarantine committed in SQLite, but PROJECT_INDEX.md re-export conflicted:\n${result.reexportConflictMessage ?? ""}\n`,
        );
        return 1;
      }
      return 0;
    } catch (error) {
      io.stderr(`ac memory quarantine failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown memory subcommand: ${sub}\nRun "ac memory --help" for usage.\n`);
  return 2;
}

const SLEEP_SAB = new Int32Array(new SharedArrayBuffer(4));

function sleepSyncMs(ms: number): void {
  Atomics.wait(SLEEP_SAB, 0, 0, ms);
}

/**
 * Truly bounded chunked stdin reader (closing Codex M1 & GLM H-2):
 * stops immediately once `maxBytes + 1` bytes are observed without waiting for EOF
 * or buffering unbounded payloads, and handles non-blocking pipe EAGAIN cleanly.
 */
function readStdinUtf8Bounded(io: CliIo, maxBytes = 256 * 1024): string {
  if (io.stdinText !== undefined) {
    if (Buffer.byteLength(io.stdinText, "utf8") > maxBytes) {
      throw new Error(`STDIN_TOO_LARGE: stdin input exceeds maximum allowed ${maxBytes} bytes`);
    }
    return io.stdinText;
  }

  const chunkSize = 16 * 1024;
  const chunks: Buffer[] = [];
  let totalBytes = 0;
  let eagainRetries = 0;
  const maxEagainRetries = 200; // ~1s max wait on stalled non-blocking fd 0

  while (true) {
    const remainingBudget = maxBytes + 1 - totalBytes;
    const toRead = Math.min(chunkSize, remainingBudget);
    const buf = Buffer.allocUnsafe(toRead);
    let bytesRead: number;
    try {
      bytesRead = readSync(0, buf, 0, toRead, null);
      eagainRetries = 0;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException)?.code;
      if (code === "EINTR") {
        continue;
      }
      if (code === "EAGAIN" || code === "EWOULDBLOCK") {
        eagainRetries += 1;
        if (eagainRetries > maxEagainRetries) {
          throw new Error("STDIN_READ_TIMEOUT: timed out waiting for non-blocking stdin");
        }
        sleepSyncMs(5);
        continue;
      }
      throw error;
    }

    if (bytesRead === 0) {
      break;
    }
    totalBytes += bytesRead;
    if (totalBytes > maxBytes) {
      throw new Error(`STDIN_TOO_LARGE: stdin input exceeds maximum allowed ${maxBytes} bytes`);
    }
    chunks.push(buf.subarray(0, bytesRead));
  }

  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

function handleHookCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(HOOK_HELP_TEXT);
    return 0;
  }

  if (sub === "claude-session-start") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          cwd: { type: "string" },
          home: { type: "string" },
          budget: { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac hook claude-session-start": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(HOOK_HELP_TEXT);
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
      if (validated === null) return 2;
      tokenBudget = validated;
    }

    try {
      const stdinRaw = readStdinUtf8Bounded(io);
      const hookInput = parseClaudeSessionStartInput(stdinRaw);
      const result = handleClaudeSessionStartHook(hookInput, {
        ...(typeof parsed.values.cwd === "string" ? { cwdOverride: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(tokenBudget !== undefined ? { tokenBudget } : {}),
      });
      io.stdout(`${JSON.stringify(result.protocolOutput)}\n`);
      return 0;
    } catch (error) {
      io.stderr(`ac hook claude-session-start failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "delta") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          cwd: { type: "string" },
          home: { type: "string" },
          "last-fingerprint": { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac hook delta": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(HOOK_HELP_TEXT);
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
      const result = buildIncrementalDeltaReminder({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(typeof parsed.values["last-fingerprint"] === "string"
          ? { lastKnownFingerprint: parsed.values["last-fingerprint"] }
          : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.changed && result.injectionText) {
        io.stdout(result.injectionText);
      }
      return 0;
    } catch (error) {
      io.stderr(`ac hook delta failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown hook subcommand: ${sub}\nRun "ac hook --help" for usage.\n`);
  return 2;
}

function handleAdapterCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(ADAPTER_HELP_TEXT);
    return 0;
  }

  if (sub === "matrix") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter matrix": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(ADAPTER_HELP_TEXT);
      return 0;
    }
    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(DEFAULT_HOST_CAPABILITY_MATRIX, null, 2)}\n`);
    } else {
      for (const item of DEFAULT_HOST_CAPABILITY_MATRIX) {
        io.stdout(
          `${item.hostId} (${item.displayName}) | verified=${item.verified} | sessionStart=${item.capabilities.sessionStartInjection} | mcp=${item.capabilities.stdioMcp} | fallback=${item.fallbackEntrypoint}\n`,
        );
      }
    }
    return 0;
  }

  if (sub === "claude-config") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          command: { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter claude-config": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(ADAPTER_HELP_TEXT);
      return 0;
    }
    io.stdout(
      renderClaudeCodeHookConfig({
        ...(typeof parsed.values.command === "string" && parsed.values.command.trim()
          ? { command: parsed.values.command.trim() }
          : {}),
      }),
    );
    return 0;
  }

  if (sub === "codex-config") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          cwd: { type: "string" },
          command: { type: "string" },
          "server-name": { type: "string" },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac adapter codex-config": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(ADAPTER_HELP_TEXT);
      return 0;
    }
    io.stdout(
      renderCodexMcpConfig({
        ...(typeof parsed.values.cwd === "string" && parsed.values.cwd.trim()
          ? { cwd: parsed.values.cwd.trim() }
          : {}),
        ...(typeof parsed.values.command === "string" && parsed.values.command.trim()
          ? { command: parsed.values.command.trim() }
          : {}),
        ...(typeof parsed.values["server-name"] === "string" &&
        parsed.values["server-name"].trim()
          ? { serverName: parsed.values["server-name"].trim() }
          : {}),
      }),
    );
    return 0;
  }

  if (sub === "agents-bridge") {
    io.stdout(renderAgentsRulesBridge());
    return 0;
  }

  io.stderr(`Unknown adapter subcommand: ${sub}\nRun "ac adapter --help" for usage.\n`);
  return 2;
}

function handleColdreadCommand(args: readonly string[], io: CliIo): number {
  const [sub, ...rest] = args;
  if (!sub || sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(COLDREAD_HELP_TEXT);
    return 0;
  }

  if (sub === "prompt") {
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
      io.stderr(`Invalid arguments for "ac coldread prompt": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(COLDREAD_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }
    try {
      const built = buildScopedColdreadPrompt({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(built, null, 2)}\n`);
      } else {
        io.stdout(built.prompt);
      }
      return 0;
    } catch (error) {
      io.stderr(`ac coldread prompt failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  if (sub === "score") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        options: {
          "answer-file": { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac coldread score": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) {
      io.stdout(COLDREAD_HELP_TEXT);
      return 0;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
    }

    try {
      let answerText: string;
      if (typeof parsed.values["answer-file"] === "string") {
        const answerPath = parsed.values["answer-file"].trim();
        if (!answerPath) {
          io.stderr('Invalid --answer-file value: must not be empty\n');
          return 2;
        }
        // Uses O_NOFOLLOW + O_NONBLOCK + bounded chunked reading (closing Codex M1 & GLM H-2).
        answerText = readSmallRegularFileNoFollow(answerPath, 256 * 1024);
      } else {
        answerText = readStdinUtf8Bounded(io);
      }

      const scored = scoreScopedColdreadAnswer({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        answerText,
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(scored, null, 2)}\n`);
      } else {
        io.stdout(renderColdreadScore(scored));
      }
      return scored.exitCode;
    } catch (error) {
      io.stderr(`ac coldread score failed: ${(error as Error).message}\n`);
      return 1;
    }
  }

  io.stderr(`Unknown coldread subcommand: ${sub}\nRun "ac coldread --help" for usage.\n`);
  return 2;
}

export function parseMcpCliArgs(
  args: readonly string[],
  io: CliIo,
): { readonly kind: "help" } | { readonly kind: "error"; readonly exitCode: number } | { readonly kind: "run"; readonly cwd?: string; readonly homeDir?: string } {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    io.stderr(`Invalid arguments for "ac mcp": ${(error as Error).message}\n`);
    return { kind: "error", exitCode: 2 };
  }
  if (parsed.values.help) {
    io.stdout(MCP_HELP_TEXT);
    return { kind: "help" };
  }
  for (const flag of ["cwd", "home"] as const) {
    const val = parsed.values[flag];
    if (typeof val === "string" && val.trim().length === 0) {
      io.stderr(`Invalid --${flag} value: must not be empty\n`);
      return { kind: "error", exitCode: 2 };
    }
  }
  return {
    kind: "run",
    ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
    ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
  };
}

export async function runMcpCliAsync(
  args: readonly string[],
  io: CliIo = DEFAULT_IO,
): Promise<number> {
  const parsed = parseMcpCliArgs(args, io);
  if (parsed.kind === "help") {
    return 0;
  }
  if (parsed.kind === "error") {
    return parsed.exitCode;
  }
  try {
    await startStdioMcpServer({
      ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
      ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
    });
    return 0;
  } catch (error) {
    io.stderr(`ac mcp failed to start: ${(error as Error).message}\n`);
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

  if (first === "prime") {
    return handlePrimeCommand(rest, io);
  }

  if (first === "export-index") {
    return handleExportIndexCommand(rest, io);
  }

  if (first === "handoff") {
    return handleHandoffCommand(rest, io);
  }

  if (first === "memory") {
    return handleMemoryCommand(rest, io);
  }

  if (first === "task") {
    return handleTaskCommand(rest, io);
  }

  if (first === "verify") {
    return handleTaskVerifySubcommand(rest, io);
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
    if (cliArgs[0] === "mcp") {
      void runMcpCliAsync(cliArgs.slice(1)).then((code) => {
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
