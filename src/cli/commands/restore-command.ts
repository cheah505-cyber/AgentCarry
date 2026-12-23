import { parseArgs } from "node:util";

import { BackupError, restoreProjectBackup } from "../../core/index.js";
import {
  DEFAULT_IO,
  emitInvalidArgsError,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  sanitizeTerminalInline,
  type CliIo,
} from "../shared.js";

const RESTORE_HELP_TEXT = `Usage:
  ac restore <backup-file> [--manifest <path>] [--force] [--cwd <path>] [--home <path>] [--json]

Restore a single-file AgentCarry SQLite backup into the currently bound project.
Verifies paired manifest SHA-256 integrity, schema/trigger structure, and project
ownership before touching state.db, refuses to overwrite an existing state.db or
SQLite sidecars unless --force is passed, creates a mandatory pre-restore backup,
and performs an atomic same-directory replacement plus post-restore integrity checks.

Security notes:
  - SHA-256 verifies integrity against the paired manifest, NOT cryptographic origin;
    only restore backups from trusted storage.
  - Stop or restart any running "ac mcp", "ac ui", or host agent processes for this
    project so they reopen the restored database.

Options:
  --manifest <path>     Explicit backup manifest path (default: <backup-file>.manifest.json)
  --force               Allow replacing an existing state.db / sidecars (auto pre-backup first)
  --cwd <path>          Target directory inside an initialized Git repository
  --home <path>         Override AgentCarry home directory
  --json                Emit machine-readable JSON output
  -h, --help            Show restore help
`;

export type ParsedRestoreCliArgs =
  | { readonly kind: "help" }
  | { readonly kind: "error"; readonly exitCode: number }
  | {
      readonly kind: "restore";
      readonly backupPath: string;
      readonly manifestPath?: string;
      readonly force: boolean;
      readonly cwd?: string;
      readonly homeDir?: string;
      readonly json: boolean;
    };

export function parseRestoreCliArgs(
  args: readonly string[],
  io: CliIo = DEFAULT_IO,
): ParsedRestoreCliArgs {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: true,
      strict: true,
      options: {
        manifest: { type: "string" },
        force: { type: "boolean", default: false },
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch {
    return { kind: "error", exitCode: emitInvalidArgsError("ac restore", io) };
  }

  if (parsed.values.help) {
    io.stdout(RESTORE_HELP_TEXT);
    return { kind: "help" };
  }

  if (rejectEmptyStringFlags(parsed.values, ["manifest", "cwd", "home"], io)) {
    return { kind: "error", exitCode: 2 };
  }

  if (parsed.positionals.length !== 1 || parsed.positionals[0]!.trim().length === 0) {
    io.stderr(
      'Usage: ac restore <backup-file> [--manifest <path>] [--force] [--cwd <path>] [--home <path>] [--json]\n',
    );
    return { kind: "error", exitCode: 2 };
  }

  return {
    kind: "restore",
    backupPath: parsed.positionals[0]!,
    ...(typeof parsed.values.manifest === "string"
      ? { manifestPath: parsed.values.manifest }
      : {}),
    force: Boolean(parsed.values.force),
    ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
    ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
    json: Boolean(parsed.values.json),
  };
}

export async function runRestoreCliAsync(
  args: readonly string[],
  io: CliIo = DEFAULT_IO,
): Promise<number> {
  const parsed = parseRestoreCliArgs(args, io);
  if (parsed.kind === "help") {
    return 0;
  }
  if (parsed.kind === "error") {
    return parsed.exitCode;
  }

  try {
    const result = await restoreProjectBackup({
      backupPath: parsed.backupPath,
      ...(parsed.manifestPath !== undefined ? { manifestPath: parsed.manifestPath } : {}),
      force: parsed.force,
      ...(parsed.cwd !== undefined ? { cwd: parsed.cwd } : {}),
      ...(parsed.homeDir !== undefined ? { homeDir: parsed.homeDir } : {}),
    });

    const sanitizedResult = {
      restored: result.restored,
      dbPath: sanitizeCliErrorMessage(result.dbPath),
      backupPath: sanitizeCliErrorMessage(result.backupPath),
      manifestPath: sanitizeCliErrorMessage(result.manifestPath),
      projectId: sanitizeCliErrorMessage(result.projectId),
      slug: sanitizeCliErrorMessage(result.slug),
      schemaVersion: result.schemaVersion,
      scopeCount: result.scopeCount,
      dbBytes: result.dbBytes,
      dbSha256: result.dbSha256,
      overwroteExisting: result.overwroteExisting,
      ...(result.preBackupKind !== undefined ? { preBackupKind: result.preBackupKind } : {}),
      ...(result.preBackupPath !== undefined
        ? { preBackupPath: sanitizeCliErrorMessage(result.preBackupPath) }
        : {}),
      ...(result.preBackupManifestPath !== undefined
        ? { preBackupManifestPath: sanitizeCliErrorMessage(result.preBackupManifestPath) }
        : {}),
      scopeCurrentlyBound: result.scopeCurrentlyBound,
      warnings: result.warnings.map((w) => sanitizeCliErrorMessage(w)),
    };

    if (parsed.json) {
      io.stdout(`${JSON.stringify(sanitizedResult, null, 2)}\n`);
      return 0;
    }

    const lines = [
      "Restored AgentCarry SQLite backup:",
      `  Restored:  ${sanitizeTerminalInline(sanitizedResult.dbPath)}`,
      `  Backup:    ${sanitizeTerminalInline(sanitizedResult.backupPath)}`,
      `  Manifest:  ${sanitizeTerminalInline(sanitizedResult.manifestPath)}`,
      `  Project:   ${sanitizeTerminalInline(sanitizedResult.projectId)} (${sanitizeTerminalInline(sanitizedResult.slug)})`,
      `  Schema:    v${sanitizedResult.schemaVersion} (scopes=${sanitizedResult.scopeCount})`,
      `  SHA-256:   ${sanitizedResult.dbSha256} (${sanitizedResult.dbBytes} bytes)`,
      `  Overwrote: ${sanitizedResult.overwroteExisting ? "yes" : "no"}`,
    ];
    if (sanitizedResult.preBackupKind && sanitizedResult.preBackupPath) {
      lines.push(`  Pre-backup (${sanitizedResult.preBackupKind}): ${sanitizeTerminalInline(sanitizedResult.preBackupPath)}`);
    }
    if (sanitizedResult.preBackupManifestPath) {
      lines.push(`  Pre-backup manifest: ${sanitizeTerminalInline(sanitizedResult.preBackupManifestPath)}`);
    }
    lines.push(`  Scope bound: ${sanitizedResult.scopeCurrentlyBound ? "yes" : "no"}`);
    for (const warning of sanitizedResult.warnings) {
      lines.push(`  Warning:   ${sanitizeTerminalInline(warning)}`);
    }
    lines.push("");
    if (!sanitizedResult.scopeCurrentlyBound) {
      lines.push('Next step: run "ac init" to bind this clone/worktree scope, then run "ac prime --changed".');
    } else {
      lines.push('Next step: run "ac doctor --json" and "ac prime --changed" to verify the restored scope.');
    }
    lines.push("");
    io.stdout(lines.join("\n"));
    return 0;
  } catch (error) {
    const code = error instanceof BackupError ? ` [${error.code}]` : "";
    const message = error instanceof Error ? error.message : String(error);
    io.stderr(`ac restore failed${code}: ${sanitizeCliErrorMessage(message)}\n`);
    return 1;
  }
}
