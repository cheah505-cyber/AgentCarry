import { lstatSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { parseArgs } from "node:util";

import {
  BackupError,
  NotAGitRepositoryError,
  assertNoNestedManifestAmbiguity,
  readExistingManifest,
  resolveAgentCarryHome,
  resolveCanonicalPath,
  resolveGitContext,
  resolveProjectDbPath,
  restoreProjectBackup,
  type RestoreExpectedTarget,
} from "../../core/index.js";
import {
  DEFAULT_IO,
  defaultConfirmHumanApproval,
  emitInvalidArgsError,
  hasControllingTty,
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
  --force               Allow replacing an existing state.db / sidecars (requires interactive TTY
                        human confirmation; auto pre-backup created first; incompatible with --json)
  --cwd <path>          Target directory inside an initialized Git repository
  --home <path>         Override AgentCarry home directory
  --json                Emit machine-readable JSON output (cold restore only; incompatible with --force)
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

  if (parsed.values.force && parsed.values.json) {
    io.stderr(
      'Cannot combine --json with --force: overwriting an existing state.db requires interactive TTY human confirmation.\n',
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

  let forceApproved = false;
  let resolvedBackupPath = parsed.backupPath;
  let resolvedManifestPath = parsed.manifestPath;
  let boundCwd = parsed.cwd;
  let boundHomeDir = parsed.homeDir;
  let expectedTarget: RestoreExpectedTarget | undefined;

  if (parsed.force) {
    // L3 gate: overwriting an existing governance DB requires interactive TTY human confirmation.
    if (!io.confirmHumanApproval && !hasControllingTty(io)) {
      io.stderr(
        'HUMAN_APPROVAL_REQUIRES_TTY: "ac restore --force" requires an interactive controlling terminal to overwrite an existing state.db.\n',
      );
      return 1;
    }

    // Read-only resolution of the exact overwrite target BEFORE prompting so the human reviews
    // the real project identity, state home, and target state.db path, and execution binds to it (M2-06/M-06 + B3-03).
    const rawCwd = resolve(parsed.cwd ?? process.cwd());
    resolvedBackupPath = isAbsolute(parsed.backupPath)
      ? resolve(parsed.backupPath)
      : resolve(rawCwd, parsed.backupPath);
    resolvedManifestPath =
      parsed.manifestPath !== undefined
        ? isAbsolute(parsed.manifestPath)
          ? resolve(parsed.manifestPath)
          : resolve(rawCwd, parsed.manifestPath)
        : undefined;

    let targetProjectId: string;
    let targetSlug: string;
    let canonicalTargetHome: string;
    let targetDbPath: string;
    try {
      const git = resolveGitContext(rawCwd);
      assertNoNestedManifestAmbiguity(git.canonicalCwd, git.worktreePath);
      const trackedManifest = readExistingManifest(git.worktreePath);
      if (!trackedManifest) {
        throw new BackupError(
          "RESTORE_REPO_NOT_INITIALIZED",
          `Cannot restore: repository "${git.worktreePath}" has no .agentcarry/project.toml. Run "ac init" in the intended project first.`,
        );
      }
      targetProjectId = trackedManifest.manifest.projectId;
      targetSlug = trackedManifest.manifest.slug;
      canonicalTargetHome = resolveCanonicalPath(resolveAgentCarryHome(parsed.homeDir));
      targetDbPath = resolveProjectDbPath(targetProjectId, canonicalTargetHome);
      const canonicalTargetDbPath = resolveCanonicalPath(targetDbPath);

      let homeDirIdentity: { readonly dev: number; readonly ino: number } | undefined;
      try {
        const homeStat = lstatSync(canonicalTargetHome);
        if (homeStat.isSymbolicLink() || !homeStat.isDirectory()) {
          throw new BackupError(
            "BACKUP_UNSAFE_PATH",
            `Target state home "${canonicalTargetHome}" is not a regular directory.`,
          );
        }
        homeDirIdentity = { dev: homeStat.dev, ino: homeStat.ino };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
          throw err;
        }
      }

      let targetDbIdentity: { readonly dev: number; readonly ino: number } | null = null;
      try {
        const dbStat = lstatSync(targetDbPath);
        if (dbStat.isSymbolicLink() || !dbStat.isFile()) {
          throw new BackupError(
            "BACKUP_UNSAFE_PATH",
            `Target state.db "${targetDbPath}" is not a regular file.`,
          );
        }
        targetDbIdentity = { dev: dbStat.dev, ino: dbStat.ino };
      } catch (err) {
        if ((err as NodeJS.ErrnoException)?.code !== "ENOENT") {
          throw err;
        }
      }

      boundCwd = git.worktreePath;
      boundHomeDir = canonicalTargetHome;
      expectedTarget = {
        projectId: targetProjectId,
        canonicalHomeDir: canonicalTargetHome,
        canonicalTargetDbPath,
        ...(homeDirIdentity !== undefined ? { homeDirIdentity } : {}),
        targetDbIdentity,
      };
    } catch (error) {
      if (error instanceof NotAGitRepositoryError) {
        io.stderr(
          `ac restore failed [RESTORE_REPO_NOT_INITIALIZED]: ${sanitizeCliErrorMessage(`Cannot restore into "${rawCwd}": directory is not inside a Git repository with an initialized .agentcarry/project.toml.`)}\n`,
        );
        return 1;
      }
      const code = error instanceof BackupError ? ` [${error.code}]` : "";
      const message = error instanceof Error ? error.message : String(error);
      io.stderr(`ac restore failed${code}: ${sanitizeCliErrorMessage(message)}\n`);
      return 1;
    }

    const confirmFn = io.confirmHumanApproval ?? ((req) => defaultConfirmHumanApproval(req, io));
    const approved = confirmFn({
      action: "restore.force",
      summary: "Overwrite existing project state.db from backup (automatic pre-restore backup created first)",
      details: [
        `Backup file: ${sanitizeCliErrorMessage(resolvedBackupPath)}`,
        ...(resolvedManifestPath
          ? [`Manifest: ${sanitizeCliErrorMessage(resolvedManifestPath)}`]
          : []),
        `Target project: ${sanitizeCliErrorMessage(targetProjectId)} (${sanitizeCliErrorMessage(targetSlug)})`,
        `Target state home: ${sanitizeCliErrorMessage(canonicalTargetHome)}`,
        `Target state.db: ${sanitizeCliErrorMessage(targetDbPath)}`,
        "Replacing state.db rolls back active tasks, L1/L2 memory rules, and audit history to the backup snapshot.",
      ],
    });
    if (!approved) {
      return 1;
    }
    forceApproved = true;
  }

  try {
    const result = await restoreProjectBackup({
      backupPath: resolvedBackupPath,
      ...(resolvedManifestPath !== undefined ? { manifestPath: resolvedManifestPath } : {}),
      force: parsed.force,
      ...(forceApproved ? { forceApproved: true } : {}),
      ...(boundCwd !== undefined ? { cwd: boundCwd } : {}),
      ...(boundHomeDir !== undefined ? { homeDir: boundHomeDir } : {}),
      ...(expectedTarget !== undefined ? { expectedTarget } : {}),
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
