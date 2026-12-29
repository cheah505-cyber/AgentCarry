import { parseArgs } from "node:util";

import {
  exportProjectIndex,
  initProject,
  primeScope,
  primeScopedL2RulesPage,
} from "../../core/index.js";
import { scanFieldsForSecrets } from "../../security/index.js";
import {
  emitInvalidArgsError,
  parseBudgetFlag,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  sanitizeTerminalInline,
  type CliIo,
} from "../shared.js";

const INIT_HELP_TEXT = `Usage: ac init [options]

Initialize .agentcarry/project.toml (without overwriting existing files) and
register the current Git clone/worktree/branch scope in ~/.agentcarry/projects/<id>/state.db.

Options:
  --cwd <path>       Target directory inside a Git repository (default: current directory)
  --home <path>      Override AgentCarry home directory (default: $AGENTCARRY_HOME or ~/.agentcarry)
  --slug <name>      Override project slug when creating a new manifest
  --budget <tokens>  Override default L1 token budget when creating a new manifest (default: 2400)
  --local-only       Exclude /.agentcarry/ in .git/info/exclude so git status stays clean (refuses if already tracked)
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
  --task <taskId>    Focus a read-only open task in the bound scope
  --rules-page <n>   Read one complete path-scoped L2 rules page (requires exactly one --path)
  --rules-cursor <d> Continue rules pagination using the snapshot digest from the previous page
  --no-l2-hint       Suppress the one-line path-scoped L2 discovery notice when no paths are supplied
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
        "local-only": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch {
    return emitInvalidArgsError("ac init", io);
  }

  if (parsed.values.help) {
    io.stdout(INIT_HELP_TEXT);
    return 0;
  }

  const initFlagSecrets = scanFieldsForSecrets({
    ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
    ...(typeof parsed.values.home === "string" ? { home: parsed.values.home } : {}),
    ...(typeof parsed.values.slug === "string" ? { slug: parsed.values.slug } : {}),
    ...(typeof parsed.values.budget === "string" ? { budget: parsed.values.budget } : {}),
  });
  if (initFlagSecrets.length > 0) {
    io.stderr(
      `ac init blocked: high-confidence secret pattern detected (${initFlagSecrets
        .map((f) => `${f.ruleId}@${f.field}`)
        .join(", ")}). Plaintext secrets are never displayed or stored.\n`,
    );
    return 2;
  }

  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "slug"], io)) {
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
    const result = initProject({
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      ...(typeof parsed.values.slug === "string" ? { slug: parsed.values.slug } : {}),
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
      ...(parsed.values["local-only"] === true ? { localOnly: true } : {}),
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
          ...(result.localOnly
            ? [
                result.gitExcludeUpdated
                  ? `  Local-only: enabled (updated ${sanitizeCliErrorMessage(result.gitExcludePath ?? ".git/info/exclude")})`
                  : "  Local-only: enabled (already ignored by Git)",
              ]
            : []),
          `  State DB: ${result.dbPath}`,
          "",
        ].join("\n"),
      );
    }
    return 0;
  } catch (error) {
    io.stderr(`ac init failed: ${sanitizeCliErrorMessage((error as Error).message)}\n`);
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
        task: { type: "string" },
        "rules-page": { type: "string" },
        "rules-cursor": { type: "string" },
        "no-l2-hint": { type: "boolean", default: false },
        "export-index": { type: "boolean", default: false },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch {
    return emitInvalidArgsError("ac prime", io);
  }

  if (parsed.values.help) {
    io.stdout(PRIME_HELP_TEXT);
    return 0;
  }

  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home"], io)) {
    return 2;
  }

  const rawTask = typeof parsed.values.task === "string" ? parsed.values.task : undefined;
  const rawRulesPage =
    typeof parsed.values["rules-page"] === "string" ? parsed.values["rules-page"] : undefined;
  const rawRulesCursor =
    typeof parsed.values["rules-cursor"] === "string" ? parsed.values["rules-cursor"] : undefined;
  const newFlagSecrets = scanFieldsForSecrets({
    ...(rawTask !== undefined ? { task: rawTask } : {}),
    ...(rawRulesPage !== undefined ? { rulesPage: rawRulesPage } : {}),
    ...(rawRulesCursor !== undefined ? { rulesCursor: rawRulesCursor } : {}),
  });
  if (newFlagSecrets.length > 0) {
    io.stderr(
      `ac prime blocked: high-confidence secret pattern detected (${newFlagSecrets
        .map((f) => `${f.ruleId}@${f.field}`)
        .join(", ")}). Plaintext secrets are never displayed or stored.\n`,
    );
    return 2;
  }

  let focusTaskId: string | undefined;
  if (rawTask !== undefined) {
    if (rawTask.trim().length === 0) {
      io.stderr("Invalid --task value: must not be empty\n");
      return 2;
    }
    focusTaskId = rawTask.trim();
  }

  let rulesPage: number | undefined;
  if (rawRulesPage !== undefined) {
    if (!/^\d+$/.test(rawRulesPage)) {
      io.stderr("Invalid --rules-page value (must be a positive safe integer)\n");
      return 2;
    }
    const parsedPage = Number(rawRulesPage);
    if (!Number.isSafeInteger(parsedPage) || parsedPage < 1) {
      io.stderr("Invalid --rules-page value (must be a positive safe integer)\n");
      return 2;
    }
    rulesPage = parsedPage;
  }

  let rulesCursor: string | undefined;
  if (rawRulesCursor !== undefined) {
    if (!/^[a-f0-9]{64}$/.test(rawRulesCursor)) {
      io.stderr("Invalid --rules-cursor value (must be a 64-character lowercase hex digest)\n");
      return 2;
    }
    rulesCursor = rawRulesCursor;
  }

  const targetPaths = Array.isArray(parsed.values.path)
    ? parsed.values.path.filter((v): v is string => typeof v === "string")
    : [];
  const changedPaths = parsed.values.changed === true;
  const exportIndex = parsed.values["export-index"] === true;
  const noL2Hint = parsed.values["no-l2-hint"] === true;
  const rulesPageEnabled = rulesPage !== undefined;

  if (rulesCursor !== undefined && !rulesPageEnabled) {
    io.stderr('Cannot use "--rules-cursor" without "--rules-page" on "ac prime".\n');
    return 2;
  }
  if (rulesPageEnabled) {
    if (changedPaths) {
      io.stderr('Cannot combine "--rules-page" and "--changed" on "ac prime".\n');
      return 2;
    }
    if (exportIndex) {
      io.stderr('Cannot combine "--rules-page" and "--export-index" on "ac prime".\n');
      return 2;
    }
    if (focusTaskId !== undefined) {
      io.stderr('Cannot combine "--rules-page" and "--task" on "ac prime".\n');
      return 2;
    }
    if (noL2Hint) {
      io.stderr('Cannot combine "--rules-page" and "--no-l2-hint" on "ac prime".\n');
      return 2;
    }
    if (targetPaths.length !== 1) {
      io.stderr('"--rules-page" requires exactly one "--path <rel-path>" on "ac prime".\n');
      return 2;
    }
  }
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
    if (rulesPage !== undefined) {
      const pageResult = primeScopedL2RulesPage({
        ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
        ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
        ...(tokenBudget !== undefined ? { tokenBudget } : {}),
        paths: targetPaths,
        page: rulesPage,
        ...(rulesCursor !== undefined ? { rulesCursor } : {}),
      });
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(pageResult, null, 2)}\n`);
      } else {
        io.stdout(pageResult.pageText);
      }
      return 0;
    }

    const result = primeScope({
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      ...(tokenBudget !== undefined ? { tokenBudget } : {}),
      ...(targetPaths.length > 0 ? { paths: targetPaths } : {}),
      ...(changedPaths ? { changedPaths: true } : {}),
      ...(focusTaskId !== undefined ? { focusTaskId } : {}),
      ...(noL2Hint ? { includeL2DiscoveryHint: false } : {}),
    });

    if (!parsed.values["export-index"]) {
      if (parsed.values.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      } else {
        io.stdout(result.fullText);
        if (result.changedPathsDegradedReason) {
          io.stderr(
            `Warning: path-scoped rules skipped (${sanitizeTerminalInline(result.changedPathsDegradedReason)})\n`,
          );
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
  } catch {
    return emitInvalidArgsError("ac export-index", io);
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
