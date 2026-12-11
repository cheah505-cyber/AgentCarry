import { parseArgs } from "node:util";

import {
  addScopedTask,
  claimScopedTask,
  cancelScopedTask,
  completeScopedTask,
  listScopedTasks,
  resumeScopedTask,
  saveScopedHandoff,
  showScopedHandoff,
  showScopedTask,
  suspendScopedTask,
  updateScopedTask,
  verifyScopedTask,
  type TaskPriority,
  type TaskStatus,
} from "../../core/index.js";
import {
  buildCliActor,
  parsePositiveIntFlag,
  rejectEmptyStringFlags,
  type CliIo,
} from "../shared.js";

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
  ac task add <title> [--id <id>] [--priority P0|P1|P2|P3] [--acceptance <cmd> [--max-attempts <n> | --strict-first-pass] --human-approved-policy] [--discovered-from <taskId>] [--adr-ref <path>] [common]
  ac task list [--all | --status ready|in_progress|suspended|done|archived] [common]
                                   (defaults to active tasks: in_progress, ready, suspended; MCP carry_task_list returns all statuses)
  ac task update <taskId> --expected-revision <n> [--title <text>] [--priority P0|P1|P2|P3] [--adr-ref <path> | --clear-adr-ref] [common]
  ac task cancel <taskId> --reason <text> [--expected-revision <n>] [common]
  ac task show <taskId> [common]
  ac task claim <taskId> [--expected-revision <n>] [common]
  ac task suspend <taskId> [--resume-trigger <text>] [--expected-revision <n>] [common]
  ac task resume <taskId> [--expected-revision <n>] [common]
  ac task verify <taskId> [--seed <seed>] [--isolated-worktree] [--allow-dirty-path <path> --human-approved-policy] [--timeout-ms <n>] [--expected-revision <n>] [common]
  ac task done <taskId> [--expected-revision <n>] [common]

Common Options:
  --cwd <path>             Target directory inside an initialized Git repository
  --home <path>            Override AgentCarry home directory
  --actor-id <id>          Actor identifier (default: cli:local)
  --idempotency-key <key>  Optional idempotency key for mutating operations
  --json                   Emit machine-readable JSON output
  -h, --help               Show task help
`;

export function handleHandoffCommand(args: readonly string[], io: CliIo): number {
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
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
      return 2;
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
    if (
      rejectEmptyStringFlags(
        parsed.values,
        ["cwd", "home", "task", "actor-id", "idempotency-key"],
        io,
      )
    ) {
      return 2;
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

export function handleTaskVerifySubcommand(rest: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...rest],
      allowPositionals: true,
      options: {
        "allow-dirty-path": { type: "string", multiple: true },
        "human-approved-policy": { type: "boolean", default: false },
        seed: { type: "string" },
        "isolated-worktree": { type: "boolean", default: false },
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
  if (
    rejectEmptyStringFlags(
      parsed.values,
      ["cwd", "home", "seed", "actor-id", "idempotency-key"],
      io,
    )
  ) {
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
      ...(typeof parsed.values.seed === "string" ? { seed: parsed.values.seed } : {}),
      ...(parsed.values["isolated-worktree"] === true ? { isolatedWorktree: true } : {}),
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
          ...(ev.attempts !== undefined
            ? [
                `  Attempts:${` ${ev.attempts}${result.record.maxVerifyAttempts !== null ? `/${result.record.maxVerifyAttempts}` : ""}`}`,
              ]
            : []),
          ...(ev.seed ? [`  Seed:    ${ev.seed}`] : []),
          ...(ev.isolatedWorktree ? ["  Isolated: true (detached worktree)"] : []),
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

export function handleTaskCommand(args: readonly string[], io: CliIo): number {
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
          "max-attempts": { type: "string" },
          "strict-first-pass": { type: "boolean", default: false },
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

    let maxVerifyAttempts: number | undefined;
    if (typeof parsed.values["max-attempts"] === "string") {
      const val = parsePositiveIntFlag(parsed.values["max-attempts"], "max-attempts", io);
      if (val === null) return 2;
      maxVerifyAttempts = val;
    }
    if (parsed.values["strict-first-pass"] === true) {
      if (maxVerifyAttempts !== undefined && maxVerifyAttempts !== 1) {
        io.stderr(
          `Conflicting flags for "ac task add": --strict-first-pass cannot be combined with --max-attempts ${maxVerifyAttempts}\n`,
        );
        return 2;
      }
      maxVerifyAttempts = 1;
    }

    const actor = buildCliActor({
      io,
      humanApprovedPolicy: parsed.values["human-approved-policy"] === true,
      approvalRequest: {
        action: "task.add.acceptance_command",
        summary: `Approve trusted acceptance command for task "${title}"`,
        details: [
          `acceptance_command=${typeof parsed.values.acceptance === "string" ? parsed.values.acceptance : "(none)"}`,
          ...(maxVerifyAttempts !== undefined ? [`max_verify_attempts=${maxVerifyAttempts}`] : []),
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
        ...(maxVerifyAttempts !== undefined ? { maxVerifyAttempts } : {}),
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
          all: { type: "boolean", default: false },
          status: { type: "string" },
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
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "status"], io)) return 2;
    const status = parsed.values.status as TaskStatus | undefined;
    const validStatuses: TaskStatus[] = ["ready", "in_progress", "suspended", "done", "archived"];
    if ((parsed.values.all && status !== undefined) || (status !== undefined && !validStatuses.includes(status))) {
      io.stderr("Use either --all or a valid --status.\n");
      return 2;
    }
    try {
      const fullResult = listScopedTasks({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      });
      const activeStatuses: readonly TaskStatus[] = ["in_progress", "ready", "suspended"];
      const filteredTasks = parsed.values.all
        ? fullResult.tasks
        : status !== undefined
          ? fullResult.tasks.filter((task) => task.status === status)
          : fullResult.tasks.filter((task) => activeStatuses.includes(task.status));
      const hiddenHistoryCount =
        !parsed.values.all && status === undefined
          ? fullResult.tasks.length - filteredTasks.length
          : 0;
      const result = { scope: fullResult.scope, tasks: filteredTasks };
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else if (result.tasks.length === 0) {
        if (hiddenHistoryCount > 0) {
          io.stdout(
            `No active tasks in scope ${result.scope.scopeId} (${hiddenHistoryCount} done/archived hidden; use --all to view).\n`,
          );
        } else if (status !== undefined) {
          io.stdout(`No ${status} tasks in scope ${result.scope.scopeId}.\n`);
        } else {
          io.stdout(`No tasks in scope ${result.scope.scopeId}.\n`);
        }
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

  if (sub === "update" || sub === "cancel") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest], allowPositionals: true,
        options: {
          title: { type: "string" }, priority: { type: "string" },
          "adr-ref": { type: "string" }, "clear-adr-ref": { type: "boolean", default: false },
          reason: { type: "string" },
          "expected-revision": { type: "string" }, "actor-id": { type: "string" },
          "idempotency-key": { type: "string" }, cwd: { type: "string" }, home: { type: "string" },
          json: { type: "boolean", default: false }, help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch (error) {
      io.stderr(`Invalid arguments for "ac task ${sub}": ${(error as Error).message}\n`);
      return 2;
    }
    if (parsed.values.help) { io.stdout(TASK_HELP_TEXT); return 0; }
    if ((sub === "update" && parsed.values.reason !== undefined) ||
        (sub === "cancel" && (parsed.values.title !== undefined || parsed.values.priority !== undefined ||
          parsed.values["adr-ref"] !== undefined || parsed.values["clear-adr-ref"]))) {
      io.stderr(`Invalid option for "ac task ${sub}".\n`);
      return 2;
    }
    if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "actor-id", "idempotency-key", "expected-revision", "title", "priority", "adr-ref", "reason"], io)) return 2;
    const taskId = parsed.positionals[0];
    if (!taskId?.trim() || parsed.positionals.length !== 1) {
      io.stderr(`"ac task ${sub}" requires exactly one task ID.\n`);
      return 2;
    }
    let expectedRevision: number | undefined;
    if (typeof parsed.values["expected-revision"] === "string") {
      const value = parsePositiveIntFlag(parsed.values["expected-revision"], "expected-revision", io);
      if (value === null) return 2;
      expectedRevision = value;
    }
    const title = typeof parsed.values.title === "string" ? parsed.values.title : undefined;
    const priority = typeof parsed.values.priority === "string" ? parsed.values.priority : undefined;
    const adr = typeof parsed.values["adr-ref"] === "string" ? parsed.values["adr-ref"] : undefined;
    const reason = typeof parsed.values.reason === "string" ? parsed.values.reason : undefined;
    if (sub === "update" && (expectedRevision === undefined ||
      (title === undefined && priority === undefined && adr === undefined && !parsed.values["clear-adr-ref"]) ||
      (adr !== undefined && parsed.values["clear-adr-ref"]) ||
      (priority !== undefined && !["P0", "P1", "P2", "P3"].includes(priority)))) {
      io.stderr("Update requires --expected-revision and a valid metadata change; ADR options are exclusive.\n");
      return 2;
    }
    if (sub === "cancel" && (!reason?.trim() || reason.trim().length > 500)) {
      io.stderr("Cancellation requires --reason with 1..500 characters.\n");
      return 2;
    }
    const actor = buildCliActor({
      io, ...(typeof parsed.values["actor-id"] === "string" ? { actorId: parsed.values["actor-id"] } : {}),
      sourceOrigin: `cli:task:${sub}`,
    });
    if (!actor) return 1;
    const common = {
      taskId, actor,
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      ...(typeof parsed.values["idempotency-key"] === "string" ? { idempotencyKey: parsed.values["idempotency-key"] } : {}),
    };
    try {
      const result = sub === "update"
        ? updateScopedTask({
          ...common, expectedRevision: expectedRevision!,
          ...(title !== undefined ? { title } : {}),
          ...(priority !== undefined ? { priority: priority as TaskPriority } : {}),
          ...(parsed.values["clear-adr-ref"] ? { adrRef: null } : adr !== undefined ? { adrRef: adr } : {}),
        })
        : cancelScopedTask({ ...common, reason: reason!, ...(expectedRevision !== undefined ? { expectedRevision } : {}) });
      if (parsed.values.json) io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      else io.stdout(`Task ${result.record.taskId} -> ${result.record.status} (rev=${result.record.revision}, replayed=${result.replayed})\n`);
      return 0;
    } catch (error) {
      io.stderr(`ac task ${sub} failed: ${(error as Error).message}\n`);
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
            ...(t.maxVerifyAttempts !== null ? [`  Max Attempts: ${t.maxVerifyAttempts}`] : []),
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
