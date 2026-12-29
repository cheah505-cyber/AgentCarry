import { parseArgs } from "node:util";

import {
  createProjectBackup,
  listProjectBackups,
  verifyProjectBackup,
} from "../../core/index.js";
import {
  DEFAULT_IO,
  emitInvalidArgsError,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  sanitizeTerminalInline,
  type CliIo,
} from "../shared.js";

const BACKUP_HELP_TEXT = `Usage:
  ac backup [--out <path>] [--cwd <path>] [--home <path>] [--json]
  ac backup list [--limit <1..200>] [--cwd <path>] [--home <path>] [--json]
  ac backup verify <backup-file> [--manifest <path>] [--cwd <path>] [--home <path>] [--json]

Create, list, or verify point-in-time consistent SQLite snapshots + SHA-256 manifests
for the currently bound AgentCarry project (uses Node 24+ native node:sqlite backup()).

Backup files are created with restricted permissions (0700/0600) and are never
allowed inside any Git working tree. Keep the original backup filename intact
because "ac backup verify" checks dbFileName against the verified file basename.

Options:
  --out <path>          Output directory or file path outside any Git repository
                        (default: ~/.agentcarry/backups/<project_id>/)
  --limit <1..200>      Max snapshots to show in "ac backup list" (default: 20)
  --manifest <path>     Explicit manifest path for "ac backup verify"
  --cwd <path>          Target directory inside an initialized Git repository
  --home <path>         Override AgentCarry home directory
  --json                Emit machine-readable JSON output
  -h, --help            Show backup help
`;

export type ParsedBackupCliArgs =
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly exitCode: number }
  | {
      readonly kind: "create";
      readonly outPath?: string;
      readonly cwd?: string;
      readonly homeDir?: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "list";
      readonly limit?: number;
      readonly cwd?: string;
      readonly homeDir?: string;
      readonly json: boolean;
    }
  | {
      readonly kind: "verify";
      readonly backupPath: string;
      readonly manifestPath?: string;
      readonly cwd?: string;
      readonly homeDir?: string;
      readonly json: boolean;
    };

export function parseBackupCliArgs(
  args: readonly string[],
  io: CliIo = DEFAULT_IO,
): ParsedBackupCliArgs {
  const [sub, ...rest] = args;

  if (sub === "-h" || sub === "--help" || sub === "help") {
    io.stdout(BACKUP_HELP_TEXT);
    return { kind: "help" };
  }

  if (sub === "list") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: false,
        strict: true,
        options: {
          limit: { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return { kind: "error", exitCode: emitInvalidArgsError("ac backup list", io) };
    }

    if (parsed.values.help) {
      io.stdout(BACKUP_HELP_TEXT);
      return { kind: "help" };
    }

    if (rejectEmptyStringFlags(parsed.values, ["limit", "cwd", "home"], io)) {
      return { kind: "error", exitCode: 2 };
    }

    let limit: number | undefined;
    if (typeof parsed.values.limit === "string") {
      if (!/^[1-9]\d*$/.test(parsed.values.limit.trim())) {
        io.stderr('Invalid --limit value: expected an integer in 1..200.\n');
        return { kind: "error", exitCode: 2 };
      }
      const parsedNum = Number.parseInt(parsed.values.limit.trim(), 10);
      if (!Number.isSafeInteger(parsedNum) || parsedNum < 1 || parsedNum > 200) {
        io.stderr('Invalid --limit value: expected an integer in 1..200.\n');
        return { kind: "error", exitCode: 2 };
      }
      limit = parsedNum;
    }

    return {
      kind: "list",
      ...(limit !== undefined ? { limit } : {}),
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      json: Boolean(parsed.values.json),
    };
  }

  if (sub === "verify") {
    let parsed: ReturnType<typeof parseArgs>;
    try {
      parsed = parseArgs({
        args: [...rest],
        allowPositionals: true,
        strict: true,
        options: {
          manifest: { type: "string" },
          cwd: { type: "string" },
          home: { type: "string" },
          json: { type: "boolean", default: false },
          help: { type: "boolean", short: "h", default: false },
        },
      });
    } catch {
      return { kind: "error", exitCode: emitInvalidArgsError("ac backup verify", io) };
    }

    if (parsed.values.help) {
      io.stdout(BACKUP_HELP_TEXT);
      return { kind: "help" };
    }

    if (rejectEmptyStringFlags(parsed.values, ["manifest", "cwd", "home"], io)) {
      return { kind: "error", exitCode: 2 };
    }

    if (parsed.positionals.length !== 1 || parsed.positionals[0]!.trim().length === 0) {
      io.stderr('Usage: ac backup verify <backup-file> [--manifest <path>] [--json]\n');
      return { kind: "error", exitCode: 2 };
    }

    return {
      kind: "verify",
      backupPath: parsed.positionals[0]!,
      ...(typeof parsed.values.manifest === "string"
        ? { manifestPath: parsed.values.manifest }
        : {}),
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      json: Boolean(parsed.values.json),
    };
  }

  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      strict: true,
      options: {
        out: { type: "string" },
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch {
    return { kind: "error", exitCode: emitInvalidArgsError("ac backup", io) };
  }

  if (parsed.values.help) {
    io.stdout(BACKUP_HELP_TEXT);
    return { kind: "help" };
  }

  if (rejectEmptyStringFlags(parsed.values, ["out", "cwd", "home"], io)) {
    return { kind: "error", exitCode: 2 };
  }

  return {
    kind: "create",
    ...(typeof parsed.values.out === "string" ? { outPath: parsed.values.out } : {}),
    ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
    ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
    json: Boolean(parsed.values.json),
  };
}

export async function runBackupCliAsync(
  args: readonly string[],
  io: CliIo = DEFAULT_IO,
): Promise<number> {
  const parsed = parseBackupCliArgs(args, io);
  if (parsed.kind === "help") {
    return 0;
  }
  if (parsed.kind === "error") {
    return parsed.exitCode;
  }

  try {
    if (parsed.kind === "list") {
      const result = listProjectBackups({
        ...(parsed.limit !== undefined ? { limit: parsed.limit } : {}),
        ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
        ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
      });

      if (parsed.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }

      const truncSuffix = result.truncated ? " [truncated]" : "";
      const lines = [
        `AgentCarry Local Backups (${result.totalCount} total, showing ${result.entries.length}${truncSuffix}):`,
        `  Project:   ${sanitizeTerminalInline(result.projectId)} (${sanitizeTerminalInline(result.slug)})`,
        `  Directory: ${sanitizeTerminalInline(result.backupDir)}`,
      ];
      if (result.entries.length === 0) {
        lines.push('  (no paired backups found; run "ac backup" to create a verified local snapshot)');
      } else {
        for (const entry of result.entries) {
          const manifestLabel = entry.manifestValid
            ? `schema=v${entry.schemaVersion ?? "?"}, scopes=${entry.scopeCount ?? "?"}, created=${sanitizeTerminalInline(entry.createdAt ?? entry.mtimeIso)}`
            : "INVALID_OR_MISMATCHED_MANIFEST";
          lines.push(
            `  - ${sanitizeTerminalInline(entry.fileName)} (${entry.dbBytes} B, ${manifestLabel})`,
          );
        }
        lines.push(
          `  Next step: ac backup verify "${sanitizeTerminalInline(result.entries[0]!.backupPath)}" (or ac restore "${sanitizeTerminalInline(result.entries[0]!.backupPath)}")`,
        );
      }
      lines.push("");
      io.stdout(lines.join("\n"));
      return 0;
    }

    if (parsed.kind === "verify") {
      const result = verifyProjectBackup({
        backupPath: parsed.backupPath,
        ...(parsed.manifestPath !== undefined ? { manifestPath: parsed.manifestPath } : {}),
        ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
        ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
      });

      if (parsed.json) {
        io.stdout(`${JSON.stringify(result, null, 2)}\n`);
        return 0;
      }

      const repoMatchText =
        result.boundState === "bound"
          ? "matched current repo"
          : result.boundState === "manifest_only_not_initialized"
            ? "matched repo manifest (not yet initialized)"
            : result.boundState === "repo_uninitialized"
              ? "repo not initialized (no project.toml)"
              : "standalone (not inside Git repo)";
      const lines = [
        "AgentCarry Backup Verification: OK (paired manifest integrity; origin not cryptographically signed)",
        `  Backup:    ${sanitizeTerminalInline(result.backupPath)}`,
        `  Manifest:  ${sanitizeTerminalInline(result.manifestPath)}`,
        `  Project:   ${sanitizeTerminalInline(result.manifest.projectId)} (${sanitizeTerminalInline(result.manifest.slug)})`,
        `  Schema:    v${result.actualSchemaVersion} (scopes=${result.manifest.scopeCount})`,
        `  SHA-256:   ${result.manifest.dbSha256} (${result.manifest.dbBytes} bytes)`,
        `  RepoMatch: ${repoMatchText}`,
        "",
      ];
      io.stdout(lines.join("\n"));
      return 0;
    }

    const result = await createProjectBackup({
      ...(parsed.outPath !== undefined ? { outPath: parsed.outPath } : {}),
      ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
      ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
    });

    if (parsed.json) {
      io.stdout(`${JSON.stringify(result, null, 2)}\n`);
      return 0;
    }

    const lines = [
      "Created AgentCarry SQLite backup snapshot:",
      `  Backup:   ${sanitizeTerminalInline(result.backupPath)}`,
      `  Manifest: ${sanitizeTerminalInline(result.manifestPath)}`,
      `  Project:  ${sanitizeTerminalInline(result.manifest.projectId)} (${sanitizeTerminalInline(result.manifest.slug)})`,
      `  Schema:   v${result.manifest.schemaVersion} (scopes=${result.manifest.scopeCount}, pages=${result.pagesCopied})`,
      `  SHA-256:  ${result.manifest.dbSha256} (${result.manifest.dbBytes} bytes)`,
      `  Verify:   ac backup verify "${sanitizeTerminalInline(result.backupPath)}"`,
      "",
    ];
    io.stdout(lines.join("\n"));
    return 0;
  } catch (error) {
    io.stderr(`ac backup failed: ${sanitizeCliErrorMessage((error as Error).message)}\n`);
    return 1;
  }
}
