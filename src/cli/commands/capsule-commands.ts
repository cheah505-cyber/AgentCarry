import { parseArgs } from "node:util";

import { hibernateScopedProject, wakeScopedProject } from "../../core/index.js";
import {
  buildCliActor,
  parsePositiveIntFlag,
  rejectEmptyStringFlags,
  type CliIo,
} from "../shared.js";

const HIBERNATE_HELP_TEXT = `Usage: ac hibernate [options]

Hibernate the bound project into a compact <=500-token cold-start capsule and
report any stale cross-worktree .agentcarry/PROJECT_INDEX.md exports.

Options:
  --reason <text>             Reason for hibernating the project
  --resume-condition <text>   Condition or trigger for resuming work later
  --summary <text>            Optional custom <=500-token cold-start summary
  --expected-revision <n>     Optional optimistic project revision check
  --actor-id <id>             Actor identifier (default: cli:local)
  --idempotency-key <key>     Optional idempotency key for safe retries
  --cwd <path>                Target directory inside an initialized Git repository
  --home <path>               Override AgentCarry home directory
  --json                      Emit machine-readable JSON output
  -h, --help                  Show hibernate help
`;

const WAKE_HELP_TEXT = `Usage: ac wake [options]

Wake the bound project from hibernation, inspect drift since the capsule snapshot
and stale cross-worktree exports, and compile fresh ac prime context.

Options:
  --note <text>               Optional wake note recorded in audit_events
  --allow-drift               Explicitly acknowledge Git HEAD movement since hibernation
  --no-prime                  Skip printing compiled ac prime context on wake
  --expected-revision <n>     Optional optimistic project revision check
  --actor-id <id>             Actor identifier (default: cli:local)
  --idempotency-key <key>     Optional idempotency key for safe retries
  --cwd <path>                Target directory inside an initialized Git repository
  --home <path>               Override AgentCarry home directory
  --json                      Emit machine-readable JSON output
  -h, --help                  Show wake help
`;

export function handleHibernateCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        reason: { type: "string" },
        "resume-condition": { type: "string" },
        summary: { type: "string" },
        "expected-revision": { type: "string" },
        "actor-id": { type: "string" },
        "idempotency-key": { type: "string" },
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`Invalid arguments for "ac hibernate": ${message}\n`);
    return 2;
  }

  if (parsed.values.help) {
    io.stdout(HIBERNATE_HELP_TEXT);
    return 0;
  }
  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "actor-id", "idempotency-key"], io)) {
    return 2;
  }

  try {
    let expectedProjectRevision: number | undefined;
    if (parsed.values["expected-revision"] !== undefined) {
      const parsedRev = parsePositiveIntFlag(
        String(parsed.values["expected-revision"]),
        "--expected-revision",
        io,
      );
      if (parsedRev === null) {
        return 2;
      }
      expectedProjectRevision = parsedRev;
    }
    const actor = buildCliActor({
      ...(parsed.values["actor-id"] !== undefined
        ? { actorId: String(parsed.values["actor-id"]) }
        : {}),
      sourceOrigin: "cli:hibernate",
      io,
    });
    if (!actor) {
      return 2;
    }
    const result = hibernateScopedProject({
      ...(parsed.values.cwd !== undefined ? { cwd: String(parsed.values.cwd) } : {}),
      ...(parsed.values.home !== undefined ? { homeDir: String(parsed.values.home) } : {}),
      ...(parsed.values.reason !== undefined ? { reason: String(parsed.values.reason) } : {}),
      ...(parsed.values["resume-condition"] !== undefined
        ? { resumeCondition: String(parsed.values["resume-condition"]) }
        : {}),
      ...(parsed.values.summary !== undefined
        ? { summaryText: String(parsed.values.summary) }
        : {}),
      ...(expectedProjectRevision !== undefined ? { expectedProjectRevision } : {}),
      ...(parsed.values["idempotency-key"] !== undefined
        ? { idempotencyKey: String(parsed.values["idempotency-key"]) }
        : {}),
      actor,
    });

    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    const lines = [
      `Hibernated project "${result.project.slug}" (${result.project.projectId}, state=${result.project.state}, rev=${result.project.revision})`,
      `  Capsule: ${result.capsule.capsuleId} (tokens=${result.capsule.tokenCount}/500, replayed=${result.replayed})`,
      `  Snapshot: ref=${result.capsule.gitRef} head=${result.capsule.gitHeadSha.slice(0, 12)} dirty=${result.capsule.gitDirtyCount}`,
      `  Summary: ${result.capsule.summaryText}`,
    ];
    if (result.exportStaleness.staleCount > 0 || result.exportStaleness.conflictCount > 0) {
      lines.push(
        `  Export check: stale=${result.exportStaleness.staleCount}, conflicts=${result.exportStaleness.conflictCount} across ${result.exportStaleness.totalScopes} scope(s)`,
      );
    }
    io.stdout(`${lines.join("\n")}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`${message}\n`);
    return 1;
  }
}

export function handleWakeCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      options: {
        note: { type: "string" },
        "allow-drift": { type: "boolean", default: false },
        "no-prime": { type: "boolean", default: false },
        "expected-revision": { type: "string" },
        "actor-id": { type: "string" },
        "idempotency-key": { type: "string" },
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
      allowPositionals: false,
      strict: true,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`Invalid arguments for "ac wake": ${message}\n`);
    return 2;
  }

  if (parsed.values.help) {
    io.stdout(WAKE_HELP_TEXT);
    return 0;
  }
  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "actor-id", "idempotency-key"], io)) {
    return 2;
  }

  try {
    let expectedProjectRevision: number | undefined;
    if (parsed.values["expected-revision"] !== undefined) {
      const parsedRev = parsePositiveIntFlag(
        String(parsed.values["expected-revision"]),
        "--expected-revision",
        io,
      );
      if (parsedRev === null) {
        return 2;
      }
      expectedProjectRevision = parsedRev;
    }
    const actor = buildCliActor({
      ...(parsed.values["actor-id"] !== undefined
        ? { actorId: String(parsed.values["actor-id"]) }
        : {}),
      sourceOrigin: "cli:wake",
      io,
    });
    if (!actor) {
      return 2;
    }
    const result = wakeScopedProject({
      ...(parsed.values.cwd !== undefined ? { cwd: String(parsed.values.cwd) } : {}),
      ...(parsed.values.home !== undefined ? { homeDir: String(parsed.values.home) } : {}),
      ...(parsed.values.note !== undefined ? { note: String(parsed.values.note) } : {}),
      allowHeadDrift: parsed.values["allow-drift"] === true,
      includePrime: !parsed.values["no-prime"],
      ...(expectedProjectRevision !== undefined ? { expectedProjectRevision } : {}),
      ...(parsed.values["idempotency-key"] !== undefined
        ? { idempotencyKey: String(parsed.values["idempotency-key"]) }
        : {}),
      actor,
    });

    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    const lines = [
      `Woke project "${result.project.slug}" (${result.project.projectId}, state=${result.project.state}, rev=${result.project.revision}, alreadyActive=${result.alreadyActive})`,
    ];
    if (result.capsule) {
      lines.push(
        `  Capsule: ${result.capsule.capsuleId} (state=${result.capsule.state}, rev=${result.capsule.revision})`,
        `  Hibernated Summary: ${result.capsule.summaryText}`,
      );
    }
    if (result.drift.warnings.length > 0) {
      lines.push("  Drift / Export Warnings:");
      for (const warning of result.drift.warnings) {
        lines.push(`    - ${warning}`);
      }
    }
    if (result.prime) {
      lines.push("", result.prime.fullText);
    }
    io.stdout(`${lines.join("\n")}\n`);
    return 0;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`${message}\n`);
    return 1;
  }
}
