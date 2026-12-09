import { parseArgs } from "node:util";

import {
  MAX_TOKEN_BUDGET,
  MIN_TOKEN_BUDGET,
  exportProjectIndex,
  initProject,
  primeScope,
} from "../../core/index.js";
import { parseBudgetFlag, rejectEmptyStringFlags, type CliIo } from "../shared.js";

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

const PRIME_HELP_TEXT = `Usage: ac prime [options]

Compile a cache-friendly static prefix (project identity, redlines, static route map)
plus a strictly scoped dynamic tail (active handoff and open tasks) within token budget.
Strictly read-only against SQLite; never reverse-syncs Markdown edits.

Options:
  --cwd <path>       Target directory inside an initialized Git repository (default: current directory)
  --home <path>      Override AgentCarry home directory (default: $AGENTCARRY_HOME or ~/.agentcarry)
  --budget <tokens>  Override token budget for this compilation (default: manifest token_budget)
  --path <rel-path>  Target POSIX relative path to match path-scoped L2 rules (repeatable; mutually exclusive with --changed)
  --changed          Auto-collect modified/untracked Git paths to match path-scoped L2 rules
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

export function handleInitCommand(args: readonly string[], io: CliIo): number {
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

  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "slug"], io)) {
    return 2;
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

export function handlePrimeCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      options: {
        cwd: { type: "string" },
        home: { type: "string" },
        budget: { type: "string" },
        path: { type: "string", multiple: true },
        changed: { type: "boolean", default: false },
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

  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
    return 2;
  }

  const targetPaths = Array.isArray(parsed.values.path)
    ? parsed.values.path.filter((v): v is string => typeof v === "string")
    : [];
  const changedPaths = parsed.values.changed === true;
  if (targetPaths.length > 0 && changedPaths) {
    io.stderr('Cannot combine "--path" and "--changed" on "ac prime"; choose one.\n');
    return 2;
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
      ...(targetPaths.length > 0 ? { paths: targetPaths } : {}),
      ...(changedPaths ? { changedPaths: true } : {}),
    });

    if (!parsed.values["export-index"]) {
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(result.fullText);
        if (result.changedPathsDegradedReason) {
          io.stderr(`Warning: path-scoped rules skipped (${result.changedPathsDegradedReason})\n`);
        } else if (
          (result.truncatedPathCount && result.truncatedPathCount > 0) ||
          (result.skippedPathCount && result.skippedPathCount > 0)
        ) {
          const parts: string[] = [];
          if (result.truncatedPathCount && result.truncatedPathCount > 0) {
            parts.push(`${result.truncatedPathCount} path(s) truncated`);
          }
          if (result.skippedPathCount && result.skippedPathCount > 0) {
            parts.push(`${result.skippedPathCount} unsupported path(s) skipped`);
          }
          io.stderr(`Note: path-scoped rules diagnostic (${parts.join(", ")})\n`);
        }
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

export function handleExportIndexCommand(args: readonly string[], io: CliIo): number {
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

  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
    return 2;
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
