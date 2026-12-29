import { createHash, randomBytes } from "node:crypto";
import {
  closeSync,
  constants as fsConstants,
  existsSync,
  fchmodSync,
  fstatSync,
  fsyncSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";

import { sanitizeSafeErrorMessage } from "../../security/index.js";
import { PACKAGE_VERSION } from "../../version.js";
import { CORE_MIGRATIONS, SCHEMA_VERSION } from "../db/migrations.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import { NotAGitRepositoryError, resolveGitContext } from "../scope/git-scope.js";
import {
  ScopeNotInitializedError,
  resolveAgentCarryHome,
  resolveBoundScope,
  resolveProjectDbPath,
} from "../scope/init.js";
import { assertNoNestedManifestAmbiguity, readExistingManifest } from "../scope/manifest.js";
import { isPathInsideRoot, resolveCanonicalPath } from "../scope/path-safety.js";
import {
  BACKUP_FORMAT_VERSION,
  BackupError,
  MAX_BACKUP_MANIFEST_BYTES,
  assertNoSymlinkPathPrefix,
  assertNonWalSqliteSnapshotHeader,
  assertSafePathInput,
  chmodStrictPosix,
  ensureSafeOutOfGitBackupDir,
  formatUtcStamp,
  inspectSqliteSnapshot,
  publishExclusiveBinaryFile,
  sha256FileStreaming,
  verifyProjectBackup,
  writeStagedFileStrict,
  type BackupManifest,
} from "./backup.js";

const SIDECAR_SUFFIXES = ["-wal", "-shm", "-journal"] as const;
const CORE_MUTATION_SUFFIXES = ["", "-wal", "-journal"] as const;
const STREAM_CHUNK_BYTES = 64 * 1024;
const RESTORE_SECURITY_WARNINGS: readonly string[] = [
  "SHA-256 manifest verifies integrity against the paired manifest, not cryptographic origin; only restore backups from trusted storage.",
  'If any "ac mcp", "ac ui", or host agent processes were running against this project, restart them so they reopen the restored database.',
];

export interface RestoreExpectedTarget {
  readonly projectId: string;
  readonly canonicalHomeDir: string;
  readonly canonicalTargetDbPath: string;
  readonly homeDirIdentity?: { readonly dev: number; readonly ino: number };
  readonly targetDbIdentity?: { readonly dev: number; readonly ino: number } | null;
}

export interface RestoreProjectBackupOptions {
  readonly backupPath: string;
  readonly manifestPath?: string;
  readonly force?: boolean;
  /** Explicit human-approval gate required when `force: true` (SDK L3 fail-closed guard). */
  readonly forceApproved?: boolean;
  readonly cwd?: string;
  readonly homeDir?: string;
  /** Optional immutable target identity captured at confirmation time to prevent HOME/target drift (B3-03). */
  readonly expectedTarget?: RestoreExpectedTarget;
}

export type RestorePreBackupKind = "consistent_snapshot" | "raw_quarantine";

export interface RestoreProjectBackupResult {
  readonly restored: true;
  readonly dbPath: string;
  readonly backupPath: string;
  readonly manifestPath: string;
  readonly projectId: string;
  readonly slug: string;
  readonly schemaVersion: number;
  readonly scopeCount: number;
  readonly dbBytes: number;
  readonly dbSha256: string;
  readonly overwroteExisting: boolean;
  readonly preBackupKind?: RestorePreBackupKind;
  readonly preBackupPath?: string;
  readonly preBackupManifestPath?: string;
  readonly scopeCurrentlyBound: boolean;
  readonly warnings: readonly string[];
}

interface FileFingerprint {
  readonly exists: boolean;
  readonly dev?: number;
  readonly ino?: number;
  readonly size?: number;
  readonly mtimeMs?: number;
}

type TargetGroupFingerprint = Readonly<Record<string, FileFingerprint>>;

interface CanonicalSchemaExpectation {
  readonly requiredTables: readonly string[];
  readonly requiredTablesSet: ReadonlySet<string>;
  readonly projectScopedTables: readonly string[];
  readonly tableStructures: ReadonlyMap<string, string>;
  readonly triggers: ReadonlyMap<string, { readonly tblName: string; readonly normalizedSql: string }>;
  readonly indexes: ReadonlyMap<string, { readonly tblName: string; readonly normalizedSql: string }>;
}

function buildTableStructureSignature(
  queryAll: <T extends Record<string, unknown>>(sql: string) => readonly T[],
  tableName: string,
  createSql: string,
): string {
  const quoted = `"${tableName.replaceAll('"', '""')}"`;
  const cols = queryAll<{
    name?: unknown;
    type?: unknown;
    notnull?: unknown;
    dflt_value?: unknown;
    pk?: unknown;
  }>(`PRAGMA table_info(${quoted});`).map((c) => [
    String(c.name ?? ""),
    String(c.type ?? "").toUpperCase(),
    Number(c.notnull ?? 0),
    c.dflt_value === null || c.dflt_value === undefined ? null : String(c.dflt_value),
    Number(c.pk ?? 0),
  ]);

  const indexList = queryAll<{
    name?: unknown;
    unique?: unknown;
    origin?: unknown;
    partial?: unknown;
  }>(`PRAGMA index_list(${quoted});`);
  const inlineUniqueKeys: string[] = [];
  for (const idx of indexList) {
    if (String(idx.origin ?? "") !== "u" || Number(idx.unique ?? 0) !== 1) {
      continue;
    }
    const idxName = String(idx.name ?? "");
    const quotedIdx = `"${idxName.replaceAll('"', '""')}"`;
    const idxCols = queryAll<{ seqno?: unknown; name?: unknown }>(`PRAGMA index_info(${quotedIdx});`)
      .slice()
      .sort((a, b) => Number(a.seqno ?? 0) - Number(b.seqno ?? 0))
      .map((ic) => String(ic.name ?? ""));
    inlineUniqueKeys.push(JSON.stringify({ cols: idxCols, partial: Number(idx.partial ?? 0) }));
  }
  inlineUniqueKeys.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  const foreignKeys = queryAll<{
    id?: unknown;
    seq?: unknown;
    table?: unknown;
    from?: unknown;
    to?: unknown;
    on_update?: unknown;
    on_delete?: unknown;
  }>(`PRAGMA foreign_key_list(${quoted});`)
    .slice()
    .sort((a, b) => Number(a.id ?? 0) - Number(b.id ?? 0) || Number(a.seq ?? 0) - Number(b.seq ?? 0))
    .map((fk) => [
      String(fk.table ?? ""),
      String(fk.from ?? ""),
      String(fk.to ?? ""),
      String(fk.on_update ?? "").toUpperCase(),
      String(fk.on_delete ?? "").toUpperCase(),
    ]);

  return JSON.stringify({
    cols,
    inlineUniqueKeys,
    foreignKeys,
    ddl: normalizeSqlForComparison(createSql),
  });
}

const canonicalSchemaCache = new Map<number, CanonicalSchemaExpectation>();

class PreBackupSourceError extends Error {
  readonly causeError: unknown;

  constructor(causeError: unknown) {
    super(causeError instanceof Error ? causeError.message : String(causeError));
    this.name = "PreBackupSourceError";
    this.causeError = causeError;
  }
}

/**
 * Normalizes SQL keywords/whitespace OUTSIDE single-quoted string literals while preserving
 * EVERY byte and exact character case INSIDE `'...'` literals (handling escaped `''`).
 * Prevents case-variant bypasses on case-sensitive SQLite TEXT comparisons (closes R3-H1 / H-01).
 */
function normalizeSqlForComparison(sql: string): string {
  let out = "";
  let i = 0;
  while (i < sql.length) {
    const ch = sql[i]!;
    if (ch === "'") {
      // Preserve single-quoted string literal verbatim (including escaped '').
      let j = i + 1;
      while (j < sql.length) {
        if (sql[j] === "'") {
          if (sql[j + 1] === "'") {
            j += 2;
            continue;
          }
          j += 1;
          break;
        }
        j += 1;
      }
      out += sql.slice(i, j);
      i = j;
      continue;
    }
    let j = i;
    while (j < sql.length && sql[j] !== "'") {
      j += 1;
    }
    const segment = sql.slice(i, j).replace(/\s+/g, " ").toLowerCase();
    out += segment;
    i = j;
  }
  return out.trim();
}

/**
 * Derives the exact expected tables and canonical trigger definitions `(name, tbl_name, normalizedSql)`
 * for any supported historical schema version `1..SCHEMA_VERSION` by running `CORE_MIGRATIONS`
 * against an ephemeral `:memory:` database (cached per version; closes R2-M1 & R2 H-06).
 */
function getCanonicalSchemaExpectation(schemaVersion: number): CanonicalSchemaExpectation {
  const cached = canonicalSchemaCache.get(schemaVersion);
  if (cached) {
    return cached;
  }
  const mem = openNodeSqliteAdapter(":memory:");
  try {
    mem.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );
    `);
    for (const migration of CORE_MIGRATIONS) {
      if (migration.version > schemaVersion) {
        break;
      }
      if (migration.requiresForeignKeysOff) {
        mem.exec("PRAGMA foreign_keys = OFF;");
      }
      try {
        mem.transaction((tx) => {
          if (migration.up) {
            migration.up(tx);
          } else if (migration.upSql) {
            tx.exec(migration.upSql);
          }
          tx.run(
            `INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)`,
            [migration.version, migration.name, "1970-01-01T00:00:00.000Z"],
          );
        });
      } finally {
        if (migration.requiresForeignKeysOff) {
          mem.exec("PRAGMA foreign_keys = ON;");
        }
      }
    }

    const rows = mem.all<{ type: string; name: string; tbl_name: string; sql: string | null }>(
      `SELECT type, name, tbl_name, sql
       FROM sqlite_schema
       WHERE substr(name, 1, 7) != 'sqlite_'`,
    );

    const requiredTables: string[] = [];
    const projectScopedTables: string[] = [];
    const tableStructures = new Map<string, string>();
    const triggers = new Map<string, { readonly tblName: string; readonly normalizedSql: string }>();
    const indexes = new Map<string, { readonly tblName: string; readonly normalizedSql: string }>();

    const memQueryAll = <T extends Record<string, unknown>>(sql: string): readonly T[] =>
      mem.all<T>(sql);

    for (const row of rows) {
      if (row.type === "table" && typeof row.sql === "string") {
        requiredTables.push(row.name);
        tableStructures.set(row.name, buildTableStructureSignature(memQueryAll, row.name, row.sql));
        const cols = mem.all<{ name: string }>(`PRAGMA table_info("${row.name.replaceAll('"', '""')}");`);
        if (cols.some((c) => c.name === "project_id")) {
          projectScopedTables.push(row.name);
        }
      } else if (row.type === "trigger" && typeof row.sql === "string") {
        triggers.set(row.name, {
          tblName: row.tbl_name,
          normalizedSql: normalizeSqlForComparison(row.sql),
        });
      } else if (row.type === "index" && typeof row.sql === "string") {
        indexes.set(row.name, {
          tblName: row.tbl_name,
          normalizedSql: normalizeSqlForComparison(row.sql),
        });
      }
    }

    const expectation: CanonicalSchemaExpectation = {
      requiredTables,
      requiredTablesSet: new Set(requiredTables),
      projectScopedTables,
      tableStructures,
      triggers,
      indexes,
    };
    canonicalSchemaCache.set(schemaVersion, expectation);
    return expectation;
  } finally {
    mem.close();
  }
}

function lstatOptional(targetPath: string) {
  try {
    return lstatSync(targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT" || code === "ENOTDIR") {
      return null;
    }
    throw error;
  }
}

function captureTargetCoreFingerprint(targetDbPath: string): TargetGroupFingerprint {
  const entries: Record<string, FileFingerprint> = {};
  for (const suffix of CORE_MUTATION_SUFFIXES) {
    const p = `${targetDbPath}${suffix}`;
    const st = lstatOptional(p);
    if (!st) {
      entries[suffix] = { exists: false };
    } else {
      entries[suffix] = {
        exists: true,
        dev: st.dev,
        ino: st.ino,
        size: st.size,
        mtimeMs: st.mtimeMs,
      };
    }
  }
  return entries;
}

function sameTargetCoreFingerprint(a: TargetGroupFingerprint, b: TargetGroupFingerprint): boolean {
  for (const suffix of CORE_MUTATION_SUFFIXES) {
    const fa = a[suffix];
    const fb = b[suffix];
    if (!fa || !fb) {
      return false;
    }
    // Opening a cleanly-closed WAL-mode DB read-only causes SQLite's WAL reader protocol to
    // materialize an empty 0-byte `-wal` file (0 WAL frames / 0 commits). Treat absent `-wal`
    // and 0-byte `-wal` as equivalent so cleanly-closed `--force` restores succeed (R4-U1).
    if (suffix === "-wal") {
      const aEmpty = !fa.exists || fa.size === 0;
      const bEmpty = !fb.exists || fb.size === 0;
      if (aEmpty && bEmpty) {
        continue;
      }
    }
    if (fa.exists !== fb.exists) {
      return false;
    }
    if (
      fa.exists &&
      (fa.dev !== fb.dev || fa.ino !== fb.ino || fa.size !== fb.size || fa.mtimeMs !== fb.mtimeMs)
    ) {
      return false;
    }
  }
  return true;
}

function assertRegularFileIfExists(
  targetPath: string,
  label: string,
  expectedKind: "target" | "sidecar" = "sidecar",
): boolean {
  let st;
  try {
    st = lstatSync(targetPath);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return false;
    }
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Cannot inspect ${label} "${targetPath}": ${(error as Error).message}`,
    );
  }
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      expectedKind === "target"
        ? `Refusing to replace target state.db because "${targetPath}" is a symlink or non-regular file.`
        : `Refusing to touch ${label} sidecar because "${targetPath}" is a symlink or non-regular file.`,
    );
  }
  return true;
}

function ensureSafeProjectStateDir(dirPath: string, trustedBaseDir: string): string {
  const absDir = resolve(dirPath);
  if (dirname(absDir) === absDir) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Refusing to use filesystem root "${absDir}" as a project state directory.`,
    );
  }
  assertNoSymlinkPathPrefix(absDir, trustedBaseDir);

  const toCreate: string[] = [];
  let cur = absDir;
  while (true) {
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        if (cur !== resolve(trustedBaseDir)) {
          throw new BackupError("BACKUP_UNSAFE_PATH", `State directory ancestor "${cur}" is a symlink.`);
        }
        break;
      }
      if (!st.isDirectory()) {
        throw new BackupError("BACKUP_UNSAFE_PATH", `State directory ancestor "${cur}" is not a directory.`);
      }
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "ENOENT") {
        throw error;
      }
      toCreate.push(cur);
      const parent = dirname(cur);
      if (parent === cur) {
        break;
      }
      cur = parent;
    }
  }

  toCreate.reverse();
  for (const dir of toCreate) {
    mkdirSync(dir, { mode: 0o700 });
    chmodStrictPosix(dir, 0o700);
  }

  const finalStat = lstatSync(absDir);
  if (!finalStat.isDirectory() || finalStat.isSymbolicLink()) {
    throw new BackupError("BACKUP_UNSAFE_PATH", `Project state directory "${absDir}" is not a safe directory.`);
  }
  return resolveCanonicalPath(absDir);
}

function acquireRestoreLock(safeTargetDir: string): {
  readonly lockPath: string;
  readonly dev: number;
  readonly ino: number;
} {
  const lockPath = join(safeTargetDir, ".ac-restore.lock");
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  let fd = -1;
  let createdIdentity: { readonly dev: number; readonly ino: number } | null = null;
  try {
    fd = openSync(
      lockPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      0o600,
    );
    const st = fstatSync(fd);
    createdIdentity = { dev: st.dev, ino: st.ino };
    const payload = Buffer.from(
      JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() }) + "\n",
      "utf8",
    );
    writeSync(fd, payload, 0, payload.length);
    if (process.platform !== "win32") {
      fchmodSync(fd, 0o600);
    }
    fsyncSync(fd);
    return { lockPath, dev: st.dev, ino: st.ino };
  } catch (error) {
    if (createdIdentity) {
      releaseRestoreLock({ lockPath, dev: createdIdentity.dev, ino: createdIdentity.ino });
    }
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "EEXIST") {
      throw new BackupError(
        "RESTORE_DB_BUSY",
        `Another restore operation appears to be in progress for this project (lock file exists at "${lockPath}"). Wait for it to finish or remove the stale lockfile after confirming no restore is running.`,
      );
    }
    throw new BackupError(
      "RESTORE_FAILED",
      `Failed to acquire restore lock "${lockPath}": ${(error as Error).message}`,
    );
  } finally {
    if (fd !== -1) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function releaseRestoreLock(lock: {
  readonly lockPath: string;
  readonly dev: number;
  readonly ino: number;
}): void {
  try {
    const st = lstatOptional(lock.lockPath);
    if (st && st.isFile() && !st.isSymbolicLink() && st.dev === lock.dev && st.ino === lock.ino) {
      unlinkSync(lock.lockPath);
    }
  } catch {
    // Best-effort lock cleanup.
  }
}

function unlinkIfOwnedIdentity(
  targetPath: string,
  expected: { readonly dev: number; readonly ino: number },
): boolean {
  const st = lstatOptional(targetPath);
  if (!st || st.isSymbolicLink() || !st.isFile()) {
    return false;
  }
  if (st.dev !== expected.dev || st.ino !== expected.ino) {
    return false;
  }
  unlinkSync(targetPath);
  return true;
}

function copyStreamingNoFollowBounded(
  sourcePath: string,
  destPath: string,
  maxBytes?: number,
): { readonly bytes: number; readonly sha256: string; readonly destDev: number; readonly destIno: number } {
  const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
  const nonBlock = typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0;
  const srcFd = openSync(sourcePath, fsConstants.O_RDONLY | noFollow | nonBlock);
  let destFd = -1;
  let destIdentity: { readonly dev: number; readonly ino: number } | null = null;
  let succeeded = false;
  try {
    const srcStat = fstatSync(srcFd);
    if (!srcStat.isFile()) {
      throw new BackupError("BACKUP_UNSAFE_PATH", `Source "${sourcePath}" is not a regular file.`);
    }
    const effectiveMaxBytes = maxBytes ?? srcStat.size;
    destFd = openSync(
      destPath,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
      0o600,
    );
    const destStat = fstatSync(destFd);
    destIdentity = { dev: destStat.dev, ino: destStat.ino };
    const hash = createHash("sha256");
    const buf = Buffer.allocUnsafe(STREAM_CHUNK_BYTES);
    let totalBytes = 0;
    while (true) {
      const n = readSync(srcFd, buf, 0, buf.length, null);
      if (n === 0) {
        break;
      }
      totalBytes += n;
      if (totalBytes > effectiveMaxBytes) {
        throw new BackupError(
          "BACKUP_SHA256_MISMATCH",
          `Source "${sourcePath}" grew beyond expected ${effectiveMaxBytes} bytes during copy.`,
        );
      }
      hash.update(buf.subarray(0, n));
      let written = 0;
      while (written < n) {
        written += writeSync(destFd, buf, written, n - written);
      }
    }
    if (process.platform !== "win32") {
      fchmodSync(destFd, 0o600);
    }
    fsyncSync(destFd);
    succeeded = true;
    return {
      bytes: totalBytes,
      sha256: hash.digest("hex"),
      destDev: destStat.dev,
      destIno: destStat.ino,
    };
  } finally {
    if (destFd !== -1) {
      try {
        closeSync(destFd);
      } catch {
        // Ignore close errors.
      }
    }
    if (!succeeded && destIdentity) {
      try {
        unlinkIfOwnedIdentity(destPath, destIdentity);
      } catch {
        // Best-effort cleanup of our own failed destination file.
      }
    }
    try {
      closeSync(srcFd);
    } catch {
      // Ignore close errors.
    }
  }
}

function assertNoTargetSidecars(targetDbPath: string): void {
  for (const suffix of SIDECAR_SUFFIXES) {
    const sidecar = `${targetDbPath}${suffix}`;
    const st = lstatOptional(sidecar);
    if (st !== null) {
      throw new Error(`Unexpected SQLite sidecar remains after restore: ${sidecar}`);
    }
  }
}

function isSqliteBusyError(error: unknown): boolean {
  if (error instanceof ScopeNotInitializedError) {
    return false;
  }
  if (error instanceof BackupError) {
    return error.code === "RESTORE_DB_BUSY";
  }
  const errcode = (error as { errcode?: unknown } | undefined)?.errcode;
  if (errcode === 5 || errcode === 6) {
    return true;
  }
  const message = error instanceof Error ? error.message : String(error);
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(message);
}

/**
 * Strictly read-only pre-backup lock probe: detects an active EXCLUSIVE lock without ever
 * opening the existing database read-write or triggering SQLite close-time WAL checkpointing.
 */
function probeTargetDbReadOnlyLock(targetDbPath: string): void {
  let roDb: DatabaseSync | null = null;
  try {
    roDb = new DatabaseSync(targetDbPath, { readOnly: true });
    roDb.exec("PRAGMA busy_timeout = 200;");
    roDb.prepare("PRAGMA quick_check(1);").all();
  } catch (error) {
    if (isSqliteBusyError(error)) {
      const message = error instanceof Error ? error.message : String(error);
      throw new BackupError(
        "RESTORE_DB_BUSY",
        `SQLite database "${targetDbPath}" is currently locked by another process (${message}). Stop any running "ac mcp", "ac ui", or host agent processes for this project, then retry.`,
      );
    }
    // Corrupt/unopenable/hot-journal target DBs are handled by the mandatory pre-backup quarantine path.
  } finally {
    if (roDb) {
      try {
        roDb.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}

/**
 * Post-backup exclusive lock check (runs ONLY AFTER a verified consistent pre-restore backup
 * has been safely persisted and pre-swap checks passed): catches active WAL writers (`BEGIN IMMEDIATE`)
 * and fails closed on any unexpected error (R2 H-04).
 */
function probeTargetDbExclusiveLockAfterBackup(
  targetDbPath: string,
  expectedPreBackupFingerprint: TargetGroupFingerprint | null,
): void {
  let db: DatabaseSync | null = null;
  let inTx = false;
  try {
    db = new DatabaseSync(targetDbPath);
    db.exec("PRAGMA busy_timeout = 200;");
    db.exec("PRAGMA wal_autocheckpoint = 0;");
    db.exec("BEGIN EXCLUSIVE;");
    inTx = true;
    // While holding EXCLUSIVE lock (zero concurrent writers possible), re-verify target core
    // fingerprint against pre-backup snapshot so any writer that committed during the busy wait
    // is caught and rejected instead of silently lost (closes R3 B-02).
    if (expectedPreBackupFingerprint) {
      const lockedFingerprint = captureTargetCoreFingerprint(targetDbPath);
      if (!sameTargetCoreFingerprint(expectedPreBackupFingerprint, lockedFingerprint)) {
        throw new BackupError(
          "RESTORE_DB_BUSY",
          `Target database or sidecars changed while acquiring exclusive lock after pre-restore backup; aborting to prevent losing recent commits.`,
        );
      }
    }
    db.exec("ROLLBACK;");
    inTx = false;
  } catch (error) {
    if (inTx && db) {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback cleanup errors.
      }
    }
    if (error instanceof BackupError) {
      throw error;
    }
    const message = error instanceof Error ? error.message : String(error);
    if (isSqliteBusyError(error)) {
      throw new BackupError(
        "RESTORE_DB_BUSY",
        `SQLite database "${targetDbPath}" is currently locked by another writer (${message}). Stop any running "ac mcp", "ac ui", or host agent processes for this project, then retry.`,
      );
    }
    throw new BackupError(
      "RESTORE_FAILED",
      `Failed post-backup exclusive lock verification on "${targetDbPath}": ${sanitizeSafeErrorMessage(message)}`,
    );
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function isQuarantineEligibleSourceError(error: unknown): boolean {
  const actual = error instanceof PreBackupSourceError ? error.causeError : error;
  if (!(error instanceof PreBackupSourceError)) {
    return false;
  }
  if (actual instanceof BackupError) {
    if (actual.code === "BACKUP_SOURCE_MISSING" || actual.code === "BACKUP_INTEGRITY_FAILED") {
      return true;
    }
    if (
      actual.code === "BACKUP_UNSAFE_PATH" ||
      actual.code === "BACKUP_OUTPUT_INSIDE_GIT_REPO" ||
      actual.code === "BACKUP_TARGET_EXISTS" ||
      actual.code === "BACKUP_MANIFEST_INVALID" ||
      actual.code === "BACKUP_SHA256_MISMATCH" ||
      actual.code === "BACKUP_PROJECT_MISMATCH" ||
      actual.code === "RESTORE_DB_BUSY"
    ) {
      return false;
    }
  }
  const errcode = (actual as { errcode?: unknown } | undefined)?.errcode;
  // SQLITE_CORRUPT (11), SQLITE_NOTADB (26), SQLITE_READONLY (8, e.g. hot rollback journal on RO open)
  if (errcode === 11 || errcode === 26 || errcode === 8) {
    return true;
  }
  const message = actual instanceof Error ? actual.message : String(actual);
  return /SQLITE_CORRUPT|SQLITE_NOTADB|SQLITE_READONLY|attempt to write a readonly database|database disk image is malformed|file is not a database|not a database|malformed|no such table|no such column/i.test(
    message,
  );
}

/**
 * Validates AgentCarry schema structure, single-project ownership across ALL project-scoped tables,
 * foreign keys, and exact canonical trigger definitions `(name, tbl_name, normalizedSql)` derived
 * from `CORE_MIGRATIONS` up to `expectedSchemaVersion` (closes R2-M1 & R2 H-06).
 */
function validateRestoreSnapshotStructure(
  dbPath: string,
  expectedProjectId: string,
  expectedSchemaVersion: number,
): void {
  if (!Number.isSafeInteger(expectedSchemaVersion) || expectedSchemaVersion < 1 || expectedSchemaVersion > SCHEMA_VERSION) {
    throw new BackupError(
      "RESTORE_SCHEMA_TOO_NEW",
      `Unsupported snapshot schema version v${expectedSchemaVersion} (supported: v1..v${SCHEMA_VERSION}).`,
    );
  }
  assertNonWalSqliteSnapshotHeader(dbPath);
  const canonical = getCanonicalSchemaExpectation(expectedSchemaVersion);

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });

    const schemaObjects = db
      .prepare(
        "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE substr(name, 1, 7) != 'sqlite_';",
      )
      .all() as Array<{ type?: unknown; name?: unknown; tbl_name?: unknown; sql?: unknown }>;

    const tableNames = new Set<string>();
    const foundTriggers = new Map<string, { readonly tblName: string; readonly normalizedSql: string }>();
    const foundIndexes = new Map<string, { readonly tblName: string; readonly normalizedSql: string }>();

    for (const obj of schemaObjects) {
      const type = typeof obj.type === "string" ? obj.type : "";
      const name = typeof obj.name === "string" ? obj.name : "";
      const tblName = typeof obj.tbl_name === "string" ? obj.tbl_name : "";
      const sql = typeof obj.sql === "string" ? obj.sql : "";
      if (type === "view") {
        throw new BackupError(
          "BACKUP_INTEGRITY_FAILED",
          `Restore snapshot contains unexpected SQLite view "${name}".`,
        );
      }
      if (type === "table") {
        if (/^\s*CREATE\s+VIRTUAL\s+TABLE\b/i.test(sql)) {
          throw new BackupError(
            "BACKUP_INTEGRITY_FAILED",
            `Restore snapshot contains disallowed SQLite virtual table "${name}".`,
          );
        }
        if (!canonical.requiredTablesSet.has(name)) {
          throw new BackupError(
            "BACKUP_INTEGRITY_FAILED",
            `Restore snapshot contains unexpected table "${name}" not defined by canonical schema v${expectedSchemaVersion}.`,
          );
        }
        const expectedStructure = canonical.tableStructures.get(name);
        const actualStructure = buildTableStructureSignature(
          <T extends Record<string, unknown>>(pragmaSql: string) =>
            db!.prepare(pragmaSql).all() as T[],
          name,
          sql,
        );
        if (!expectedStructure || actualStructure !== expectedStructure) {
          throw new BackupError(
            "BACKUP_INTEGRITY_FAILED",
            `Restore snapshot table "${name}" columns, constraints, or DDL do not match canonical schema v${expectedSchemaVersion}.`,
          );
        }
        tableNames.add(name);
      }
      if (type === "index" && sql.length > 0) {
        const expectedIndex = canonical.indexes.get(name);
        const actualNormalizedSql = normalizeSqlForComparison(sql);
        if (
          !expectedIndex ||
          tblName !== expectedIndex.tblName ||
          actualNormalizedSql !== expectedIndex.normalizedSql
        ) {
          throw new BackupError(
            "BACKUP_INTEGRITY_FAILED",
            `Restore snapshot index "${name}" does not match canonical schema v${expectedSchemaVersion}.`,
          );
        }
        foundIndexes.set(name, { tblName, normalizedSql: actualNormalizedSql });
      }
      if (type === "trigger") {
        const expectedTrigger = canonical.triggers.get(name);
        if (!expectedTrigger) {
          throw new BackupError(
            "BACKUP_INTEGRITY_FAILED",
            `Restore snapshot contains unauthorized SQLite trigger "${name}".`,
          );
        }
        const actualNormalizedSql = normalizeSqlForComparison(sql);
        if (
          tblName !== expectedTrigger.tblName ||
          actualNormalizedSql !== expectedTrigger.normalizedSql
        ) {
          throw new BackupError(
            "BACKUP_INTEGRITY_FAILED",
            `Restore snapshot trigger "${name}" definition does not match canonical schema v${expectedSchemaVersion} governance trigger.`,
          );
        }
        foundTriggers.set(name, { tblName, normalizedSql: actualNormalizedSql });
      }
    }

    for (const req of canonical.requiredTables) {
      if (!tableNames.has(req)) {
        throw new BackupError(
          "BACKUP_INTEGRITY_FAILED",
          `Restore snapshot (schema v${expectedSchemaVersion}) is missing required table "${req}".`,
        );
      }
    }

    for (const [reqIndex] of canonical.indexes) {
      if (!foundIndexes.has(reqIndex)) {
        throw new BackupError(
          "BACKUP_INTEGRITY_FAILED",
          `Restore snapshot (schema v${expectedSchemaVersion}) is missing required canonical index "${reqIndex}".`,
        );
      }
    }

    for (const [reqTrigger] of canonical.triggers) {
      if (!foundTriggers.has(reqTrigger)) {
        throw new BackupError(
          "BACKUP_INTEGRITY_FAILED",
          `Restore snapshot (schema v${expectedSchemaVersion}) is missing required governance trigger "${reqTrigger}".`,
        );
      }
    }

    const migrationRows = db
      .prepare("SELECT version FROM schema_migrations ORDER BY version ASC;")
      .all() as Array<{ version?: unknown }>;
    if (
      migrationRows.length !== expectedSchemaVersion ||
      migrationRows.some((row, idx) => Number(row.version) !== idx + 1)
    ) {
      throw new BackupError(
        "BACKUP_INTEGRITY_FAILED",
        `Restore snapshot schema_migrations history is incomplete or non-contiguous for schema v${expectedSchemaVersion}.`,
      );
    }

    const projectRows = db
      .prepare("SELECT project_id FROM projects;")
      .all() as Array<{ project_id?: unknown }>;
    if (projectRows.length !== 1 || projectRows[0]?.project_id !== expectedProjectId) {
      throw new BackupError(
        "BACKUP_PROJECT_MISMATCH",
        `Restore snapshot must contain exclusively project_id "${expectedProjectId}" (found ${projectRows.length} project row(s)).`,
      );
    }

    // Verify EVERY project-scoped table (including audit_events, which has no project FK) belongs solely to expectedProjectId.
    for (const tbl of canonical.projectScopedTables) {
      const quoted = `"${tbl.replaceAll('"', '""')}"`;
      const foreignCountRow = db
        .prepare(`SELECT COUNT(*) AS c FROM ${quoted} WHERE project_id != ?;`)
        .get(expectedProjectId) as { c?: unknown } | undefined;
      if (Number(foreignCountRow?.c ?? 0) !== 0) {
        throw new BackupError(
          "BACKUP_PROJECT_MISMATCH",
          `Restore snapshot table "${tbl}" contains rows belonging to a different project.`,
        );
      }
    }

    const fkRows = db.prepare("PRAGMA foreign_key_check;").all();
    if (fkRows.length > 0) {
      throw new BackupError(
        "BACKUP_INTEGRITY_FAILED",
        `Restore snapshot failed PRAGMA foreign_key_check (${fkRows.length} violation(s)).`,
      );
    }
  } catch (error) {
    if (error instanceof BackupError) {
      throw error;
    }
    throw new BackupError(
      "BACKUP_INTEGRITY_FAILED",
      `Failed structural validation on restore snapshot "${dbPath}": ${(error as Error).message}`,
    );
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}

function isLegacyPathOnlyV1Db(dbPath: string): boolean {
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const cols = db.prepare("PRAGMA table_info(scopes);").all() as Array<{ name?: unknown }>;
    const colNames = new Set(cols.map((c) => String(c.name ?? "")));
    return !colNames.has("clone_instance_id") || !colNames.has("worktree_instance_id");
  } catch {
    return false;
  } finally {
    if (db) {
      try {
        db.close();
      } catch {
        // Ignore close errors.
      }
    }
  }
}

async function createDirectConsistentPreBackup(args: {
  readonly targetDbPath: string;
  readonly backupFilePath: string;
  readonly manifestPath: string;
  readonly backupDir: string;
  readonly projectId: string;
  readonly slug: string;
}): Promise<void> {
  const stagingDir = mkdtempSync(join(args.backupDir, ".ac-restore-prestage-"));
  const stagingDb = join(stagingDir, "snapshot.db");
  const stagingManifest = join(stagingDir, "manifest.json");
  try {
    chmodStrictPosix(stagingDir, 0o700);
    const sourceStat = lstatOptional(args.targetDbPath);
    if (!sourceStat || !sourceStat.isFile() || sourceStat.isSymbolicLink()) {
      throw new PreBackupSourceError(
        new BackupError(
          "BACKUP_SOURCE_MISSING",
          `Target state.db is missing or unsafe; only isolated sidecar may exist at "${args.targetDbPath}".`,
        ),
      );
    }

    // Source validation phase ONLY: catches 0-byte, corrupt, missing-table, or hot-rollback-journal source DBs.
    if (sourceStat.size === 0) {
      throw new PreBackupSourceError(
        new BackupError("BACKUP_INTEGRITY_FAILED", `Target state.db "${args.targetDbPath}" is 0 bytes (truncated).`),
      );
    }
    let sourceDb: DatabaseSync | null = null;
    try {
      sourceDb = new DatabaseSync(args.targetDbPath, { readOnly: true });
      sourceDb.exec("PRAGMA busy_timeout = 5000;");
      const qcRows = sourceDb.prepare("PRAGMA quick_check(1);").all() as Array<{ quick_check?: unknown }>;
      if (qcRows.length !== 1 || qcRows[0]?.quick_check !== "ok") {
        throw new BackupError(
          "BACKUP_INTEGRITY_FAILED",
          `Target state.db "${args.targetDbPath}" failed PRAGMA quick_check.`,
        );
      }
      const migRow = sourceDb
        .prepare("SELECT MAX(version) AS max_version FROM schema_migrations;")
        .get() as { max_version?: unknown } | undefined;
      if (!Number.isSafeInteger(Number(migRow?.max_version)) || Number(migRow?.max_version) < 1) {
        throw new BackupError(
          "BACKUP_INTEGRITY_FAILED",
          `Target state.db "${args.targetDbPath}" is missing valid schema_migrations metadata.`,
        );
      }
    } catch (sourceErr) {
      if (sourceDb) {
        try {
          sourceDb.close();
        } catch {
          // Ignore close errors.
        }
        sourceDb = null;
      }
      if (isSqliteBusyError(sourceErr)) {
        throw new BackupError(
          "RESTORE_DB_BUSY",
          `SQLite database "${args.targetDbPath}" became locked during pre-restore backup. Stop active "ac mcp" / "ac ui" processes and retry.`,
        );
      }
      throw new PreBackupSourceError(sourceErr);
    }

    // Backup copy phase: sourceDb ALREADY passed quick_check(1) & schema_migrations, so ONLY
    // genuine source corruption (SQLITE_CORRUPT=11 / SQLITE_NOTADB=26) degrades to quarantine;
    // destination staging write errors (including SQLITE_READONLY on stagingDb) fail closed (closes R4 C-04).
    try {
      await sqliteBackup(sourceDb, stagingDb);
    } catch (copyErr) {
      if (isSqliteBusyError(copyErr)) {
        throw new BackupError(
          "RESTORE_DB_BUSY",
          `SQLite database "${args.targetDbPath}" became locked during pre-restore backup. Stop active "ac mcp" / "ac ui" processes and retry.`,
        );
      }
      const errcode = (copyErr as { errcode?: unknown } | undefined)?.errcode;
      const msg = copyErr instanceof Error ? copyErr.message : String(copyErr);
      if (
        errcode === 11 ||
        errcode === 26 ||
        /SQLITE_CORRUPT|SQLITE_NOTADB|database disk image is malformed|file is not a database/i.test(msg)
      ) {
        throw new PreBackupSourceError(copyErr);
      }
      throw copyErr;
    } finally {
      try {
        sourceDb.close();
      } catch {
        // Ignore close errors.
      }
    }

    // Output/normalization/publish/self-verify phase: errors here NEVER degrade to quarantine (R3 H-02).
    const stagedRw = new DatabaseSync(stagingDb);
    try {
      const modeRow = stagedRw.prepare("PRAGMA journal_mode = DELETE;").get() as
        | { journal_mode?: unknown }
        | undefined;
      if (String(modeRow?.journal_mode ?? "").toLowerCase() !== "delete") {
        throw new BackupError(
          "BACKUP_INTEGRITY_FAILED",
          `Failed to normalize pre-restore snapshot journal_mode to DELETE (got ${String(modeRow?.journal_mode)}).`,
        );
      }
    } finally {
      stagedRw.close();
    }
    for (const suffix of SIDECAR_SUFFIXES) {
      const sidecar = `${stagingDb}${suffix}`;
      if (existsSync(sidecar)) {
        unlinkSync(sidecar);
      }
    }
    chmodStrictPosix(stagingDb, 0o600);
    const inspected = inspectSqliteSnapshot(stagingDb);
    validateRestoreSnapshotStructure(stagingDb, args.projectId, inspected.schemaVersion);
    const projectRow = inspected.projects.find((p) => p.projectId === args.projectId);
    if (!projectRow) {
      throw new BackupError(
        "BACKUP_PROJECT_MISMATCH",
        `Pre-restore snapshot does not contain project_id "${args.projectId}".`,
      );
    }
    const { sha256: dbSha256, bytes: dbBytes } = sha256FileStreaming(stagingDb);
    const scopes = inspected.scopesByProject.get(args.projectId) ?? [];
    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      acVersion: PACKAGE_VERSION,
      projectId: args.projectId,
      slug: projectRow.slug,
      schemaVersion: inspected.schemaVersion,
      scopeCount: scopes.length,
      scopes,
      createdAt: new Date().toISOString(),
      dbFileName: basename(args.backupFilePath),
      dbBytes,
      dbSha256,
      integrityCheck: "ok",
    };
    const manifestSerialized = `${JSON.stringify(manifest, null, 2)}\n`;
    if (Buffer.byteLength(manifestSerialized, "utf8") > MAX_BACKUP_MANIFEST_BYTES) {
      throw new BackupError(
        "BACKUP_FAILED",
        `Pre-restore backup manifest exceeds ${MAX_BACKUP_MANIFEST_BYTES} byte verification limit.`,
      );
    }
    writeStagedFileStrict(stagingManifest, manifestSerialized, 0o600);
    publishExclusiveBinaryFile(stagingDb, args.backupFilePath);
    publishExclusiveBinaryFile(stagingManifest, args.manifestPath);
    fsyncDirectoryBestEffort(args.backupDir);

    // Self-verify the published pre-restore backup pair with the SAME restore admission checks (R2 H-07).
    const preVerified = verifyProjectBackup({
      backupPath: args.backupFilePath,
      manifestPath: args.manifestPath,
      expectedProjectId: args.projectId,
    });
    validateRestoreSnapshotStructure(
      args.backupFilePath,
      args.projectId,
      preVerified.actualSchemaVersion,
    );
  } finally {
    try {
      rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // Best-effort staging cleanup.
    }
  }
}

function createRawQuarantine(args: {
  readonly targetDbPath: string;
  readonly backupDir: string;
  readonly projectId: string;
  readonly slug: string;
  readonly reason: string;
}): { readonly directory: string; readonly manifestPath: string } {
  const stamp = formatUtcStamp(new Date());
  const rand = randomBytes(4).toString("hex");
  const directory = join(args.backupDir, `pre-restore-quarantine-${stamp}-${rand}`);
  mkdirSync(directory, { mode: 0o700 });
  chmodStrictPosix(directory, 0o700);
  try {
    const files: Array<{ readonly name: string; readonly bytes: number; readonly sha256: string }> = [];
    const candidates: Array<{ readonly suffix: string; readonly name: string }> = [
      { suffix: "", name: "state.db" },
      { suffix: "-wal", name: "state.db-wal" },
      { suffix: "-shm", name: "state.db-shm" },
      { suffix: "-journal", name: "state.db-journal" },
    ];
    for (const candidate of candidates) {
      const sourcePath = `${args.targetDbPath}${candidate.suffix}`;
      const st = lstatOptional(sourcePath);
      if (!st) {
        continue;
      }
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new BackupError(
          "BACKUP_UNSAFE_PATH",
          `Refusing to quarantine symlink or non-regular file "${sourcePath}".`,
        );
      }
      const destPath = join(directory, candidate.name);
      const copied = copyStreamingNoFollowBounded(sourcePath, destPath, st.size);
      files.push({ name: candidate.name, bytes: copied.bytes, sha256: copied.sha256 });
    }
    if (files.length === 0) {
      throw new BackupError(
        "RESTORE_PREBACKUP_FAILED",
        `Target database and sidecars disappeared before quarantine could preserve them.`,
      );
    }
    const manifestPath = join(directory, "quarantine.manifest.json");
    const manifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      kind: "raw_quarantine",
      projectId: args.projectId,
      slug: args.slug,
      createdAt: new Date().toISOString(),
      reason: sanitizeSafeErrorMessage(args.reason),
      files,
    };
    writeStagedFileStrict(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 0o600);
    fsyncDirectoryBestEffort(directory);
    fsyncDirectoryBestEffort(args.backupDir);
    return { directory, manifestPath };
  } catch (error) {
    try {
      rmSync(directory, { recursive: true, force: true });
    } catch {
      // Best-effort quarantine cleanup.
    }
    throw error;
  }
}

function fsyncDirectoryBestEffort(dirPath: string): void {
  if (process.platform === "win32") {
    return;
  }
  let fd = -1;
  try {
    fd = openSync(dirPath, fsConstants.O_RDONLY);
    fsyncSync(fd);
  } catch {
    // Best-effort directory durability only.
  } finally {
    if (fd !== -1) {
      try {
        closeSync(fd);
      } catch {
        // Ignore close errors.
      }
    }
  }
}

/**
 * Publishes a cold-restored database via kernel-atomic non-overwriting `linkSync`.
 * Refuses to fall back to non-atomic partial streaming into `targetDbPath` (closes R2 H-01 / R2-L2).
 */
function publishColdRestoreExclusive(
  stagingPath: string,
  targetDbPath: string,
  stagedIdentity: { readonly dev: number; readonly ino: number },
): { readonly dev: number; readonly ino: number } {
  try {
    linkSync(stagingPath, targetDbPath);
    // Remove staging link after hard-link succeeded so only targetDbPath holds the inode.
    try {
      unlinkIfOwnedIdentity(stagingPath, stagedIdentity);
    } catch {
      // Best-effort staging link cleanup.
    }
    return stagedIdentity;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "EEXIST") {
      throw new BackupError(
        "RESTORE_TARGET_EXISTS",
        `Target state.db appeared concurrently at "${targetDbPath}"; refusing to overwrite without --force.`,
      );
    }
    if (
      code === "EPERM" ||
      code === "ENOTSUP" ||
      code === "ENOSYS" ||
      code === "EOPNOTSUPP" ||
      code === "EXDEV"
    ) {
      throw new BackupError(
        "RESTORE_FAILED",
        `Filesystem at "${dirname(targetDbPath)}" does not support atomic non-overwriting hard-link publish (${code}); refusing non-atomic cold restore.`,
      );
    }
    throw new BackupError(
      "RESTORE_FAILED",
      `Failed to publish cold-restored state.db "${targetDbPath}": ${(error as Error).message}`,
    );
  }
}

export async function restoreProjectBackup(
  options: RestoreProjectBackupOptions,
): Promise<RestoreProjectBackupResult> {
  // Snapshot caller options once at entry so dynamic getters cannot mutate `force` / `forceApproved`
  // or target paths between validation gates and execution (closes M2-01/M-01 and B3-03).
  const backupPathOption = options.backupPath;
  const manifestPathOption = options.manifestPath;
  const cwdOption = options.cwd;
  const homeDirOption = options.homeDir;
  const force = options.force === true;
  const forceApproved = options.forceApproved === true;
  const rawExpectedTarget = options.expectedTarget;
  const expectedTarget: RestoreExpectedTarget | undefined =
    rawExpectedTarget !== undefined
      ? {
          projectId: rawExpectedTarget.projectId,
          canonicalHomeDir: rawExpectedTarget.canonicalHomeDir,
          canonicalTargetDbPath: rawExpectedTarget.canonicalTargetDbPath,
          ...(rawExpectedTarget.homeDirIdentity !== undefined
            ? {
                homeDirIdentity: {
                  dev: rawExpectedTarget.homeDirIdentity.dev,
                  ino: rawExpectedTarget.homeDirIdentity.ino,
                },
              }
            : {}),
          ...(rawExpectedTarget.targetDbIdentity !== undefined
            ? {
                targetDbIdentity:
                  rawExpectedTarget.targetDbIdentity !== null
                    ? {
                        dev: rawExpectedTarget.targetDbIdentity.dev,
                        ino: rawExpectedTarget.targetDbIdentity.ino,
                      }
                    : null,
              }
            : {}),
        }
      : undefined;

  // 1. Input safety and repository binding validation.
  assertSafePathInput(backupPathOption, "backup path");
  if (manifestPathOption !== undefined) {
    assertSafePathInput(manifestPathOption, "--manifest");
  }
  if (cwdOption !== undefined) {
    assertSafePathInput(cwdOption, "--cwd");
  }
  if (homeDirOption !== undefined) {
    assertSafePathInput(homeDirOption, "--home");
  }
  const cwd = resolve(cwdOption ?? process.cwd());
  let cwdStat;
  try {
    cwdStat = statSync(cwd);
  } catch {
    throw new BackupError("BACKUP_UNSAFE_PATH", `Target working directory "${cwd}" does not exist or is unreadable.`);
  }
  if (!cwdStat.isDirectory()) {
    throw new BackupError("BACKUP_UNSAFE_PATH", `Target working directory "${cwd}" is not a directory.`);
  }

  const absBackupInput = isAbsolute(backupPathOption)
    ? resolve(backupPathOption)
    : resolve(cwd, backupPathOption);
  const absManifestInput =
    manifestPathOption !== undefined
      ? isAbsolute(manifestPathOption)
        ? resolve(manifestPathOption)
        : resolve(cwd, manifestPathOption)
      : undefined;

  let git;
  try {
    git = resolveGitContext(cwd);
  } catch (error) {
    if (error instanceof NotAGitRepositoryError) {
      throw new BackupError(
        "RESTORE_REPO_NOT_INITIALIZED",
        `Cannot restore into "${cwd}": directory is not inside a Git repository with an initialized .agentcarry/project.toml.`,
      );
    }
    throw error;
  }
  assertNoNestedManifestAmbiguity(git.canonicalCwd, git.worktreePath);
  const trackedManifest = readExistingManifest(git.worktreePath);
  if (!trackedManifest) {
    throw new BackupError(
      "RESTORE_REPO_NOT_INITIALIZED",
      `Cannot restore: repository "${git.worktreePath}" has no .agentcarry/project.toml. Run "ac init" in the intended project first.`,
    );
  }
  const trackedProjectId = trackedManifest.manifest.projectId;

  // 2. Backup integrity, ownership, schema version, and structural/trigger validation.
  const verified = verifyProjectBackup({
    backupPath: absBackupInput,
    ...(absManifestInput !== undefined ? { manifestPath: absManifestInput } : {}),
    cwd,
    ...(homeDirOption !== undefined ? { homeDir: homeDirOption } : {}),
    expectedProjectId: trackedProjectId,
  });
  if (verified.actualSchemaVersion > SCHEMA_VERSION) {
    throw new BackupError(
      "RESTORE_SCHEMA_TOO_NEW",
      `Backup schema version v${verified.actualSchemaVersion} is newer than this binary supports (v${SCHEMA_VERSION}); refusing to downgrade-write a future database.`,
    );
  }
  const manifest = verified.manifest;

  // 3. Target path safety and self-overwrite defense.
  const acHome = resolveAgentCarryHome(homeDirOption);
  assertSafePathInput(acHome, "AGENTCARRY_HOME");
  const canonicalAcHome = resolveCanonicalPath(acHome);
  let targetDbPath: string;
  try {
    targetDbPath = resolveProjectDbPath(trackedProjectId, homeDirOption);
  } catch (error) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Refusing unsafe target state.db path: ${sanitizeSafeErrorMessage(error instanceof Error ? error.message : String(error))}`,
    );
  }
  const targetDir = dirname(targetDbPath);
  assertNoSymlinkPathPrefix(targetDbPath, canonicalAcHome);
  const targetDirCanonical = resolveCanonicalPath(targetDir);
  if (
    isPathInsideRoot(targetDirCanonical, git.worktreePath) ||
    isPathInsideRoot(targetDirCanonical, git.cloneRootPath)
  ) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Refusing to restore state.db inside the target Git repository worktree: "${targetDir}".`,
    );
  }

  const canonicalBackupPath = resolveCanonicalPath(verified.backupPath);
  const canonicalTargetDbPath = resolveCanonicalPath(targetDbPath);

  const assertTargetDbStatMatchesExpected = (
    dbSt: ReturnType<typeof lstatOptional>,
    phase: "pre-lock" | "locked" | "pre-swap" | "post-move",
  ): void => {
    if (expectedTarget === undefined || expectedTarget.targetDbIdentity === undefined) {
      return;
    }
    if (expectedTarget.targetDbIdentity === null) {
      if (dbSt !== null) {
        throw new BackupError(
          "RESTORE_TARGET_DRIFT",
          `Target state.db appeared at "${targetDbPath}" since confirmation (${phase}).`,
        );
      }
      return;
    }
    if (
      !dbSt ||
      dbSt.isSymbolicLink() ||
      !dbSt.isFile() ||
      dbSt.dev !== expectedTarget.targetDbIdentity.dev ||
      dbSt.ino !== expectedTarget.targetDbIdentity.ino
    ) {
      throw new BackupError(
        "RESTORE_TARGET_DRIFT",
        `Target state.db identity changed at "${targetDbPath}" since confirmation (${phase}).`,
      );
    }
  };

  const assertExpectedTargetUnchanged = (phase: "pre-lock" | "locked" | "pre-swap"): void => {
    if (expectedTarget === undefined) {
      return;
    }
    if (trackedProjectId !== expectedTarget.projectId) {
      throw new BackupError(
        "RESTORE_TARGET_DRIFT",
        `Restore target project changed since confirmation (${phase}): expected "${expectedTarget.projectId}", got "${trackedProjectId}".`,
      );
    }
    const liveCanonicalHome = resolveCanonicalPath(acHome);
    if (liveCanonicalHome !== expectedTarget.canonicalHomeDir) {
      throw new BackupError(
        "RESTORE_TARGET_DRIFT",
        `Restore target HOME drifted since confirmation (${phase}): expected "${expectedTarget.canonicalHomeDir}", resolved "${liveCanonicalHome}".`,
      );
    }
    const liveCanonicalDb = resolveCanonicalPath(targetDbPath);
    if (liveCanonicalDb !== expectedTarget.canonicalTargetDbPath) {
      throw new BackupError(
        "RESTORE_TARGET_DRIFT",
        `Restore target state.db path drifted since confirmation (${phase}): expected "${expectedTarget.canonicalTargetDbPath}", resolved "${liveCanonicalDb}".`,
      );
    }
    if (expectedTarget.homeDirIdentity !== undefined) {
      const homeStat = lstatOptional(expectedTarget.canonicalHomeDir);
      if (
        !homeStat ||
        homeStat.isSymbolicLink() ||
        !homeStat.isDirectory() ||
        homeStat.dev !== expectedTarget.homeDirIdentity.dev ||
        homeStat.ino !== expectedTarget.homeDirIdentity.ino
      ) {
        throw new BackupError(
          "RESTORE_TARGET_DRIFT",
          `Restore target HOME directory identity changed or became a symlink since confirmation (${phase}).`,
        );
      }
      if (acHome === expectedTarget.canonicalHomeDir) {
        const rawHomeStat = lstatOptional(acHome);
        if (
          !rawHomeStat ||
          rawHomeStat.isSymbolicLink() ||
          !rawHomeStat.isDirectory() ||
          rawHomeStat.dev !== expectedTarget.homeDirIdentity.dev ||
          rawHomeStat.ino !== expectedTarget.homeDirIdentity.ino
        ) {
          throw new BackupError(
            "RESTORE_TARGET_DRIFT",
            `Restore target HOME path "${acHome}" was replaced since confirmation (${phase}).`,
          );
        }
      }
    }
    assertTargetDbStatMatchesExpected(lstatOptional(targetDbPath), phase);
  };
  assertExpectedTargetUnchanged("pre-lock");
  if (
    canonicalBackupPath === canonicalTargetDbPath ||
    isPathInsideRoot(canonicalBackupPath, targetDirCanonical)
  ) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Refusing self-overwriting restore: backup file "${verified.backupPath}" is the target state.db or lies inside its directory.`,
    );
  }
  const backupStat = lstatOptional(verified.backupPath);
  const preLockTargetStat = lstatOptional(targetDbPath);
  if (
    backupStat &&
    preLockTargetStat &&
    backupStat.dev === preLockTargetStat.dev &&
    backupStat.ino === preLockTargetStat.ino
  ) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Refusing self-overwriting restore: backup file and target state.db share the same filesystem identity.`,
    );
  }

  const inspectTargetPresence = (): {
    readonly existingTargetStat: ReturnType<typeof lstatOptional>;
    readonly anyTargetOrSidecarExists: boolean;
  } => {
    const dbSt = lstatOptional(targetDbPath);
    if (dbSt !== null) {
      assertRegularFileIfExists(targetDbPath, "target state.db", "target");
    }
    let anyExists = dbSt !== null;
    for (const suffix of SIDECAR_SUFFIXES) {
      const sidecarPath = `${targetDbPath}${suffix}`;
      if (assertRegularFileIfExists(sidecarPath, `state.db${suffix}`, "sidecar")) {
        anyExists = true;
      }
    }
    return { existingTargetStat: dbSt, anyTargetOrSidecarExists: anyExists };
  };

  // 4. Pre-lock overwrite gate (zero filesystem creation / zero backup before this passes).
  if (force && !forceApproved) {
    throw new BackupError(
      "RESTORE_FORCE_NOT_APPROVED",
      'Refusing forced restore without explicit human approval (forceApproved: true). Use an interactive TTY for "ac restore --force".',
    );
  }
  const initialPresence = inspectTargetPresence();
  if (initialPresence.anyTargetOrSidecarExists && !force) {
    throw new BackupError(
      "RESTORE_TARGET_EXISTS",
      `Target state.db or SQLite sidecar already exists at "${targetDbPath}". Re-run with --force to replace it (a forced pre-restore backup is created automatically before any change).`,
    );
  }

  // Acquire per-project restore lock inside safeTargetDir to serialize concurrent restore operations.
  const safeTargetDir = ensureSafeProjectStateDir(targetDir, canonicalAcHome);
  const restoreLock = acquireRestoreLock(safeTargetDir);
  let stagingPath = "";
  let stagedIdentity: { readonly dev: number; readonly ino: number } | null = null;
  let stagingStillPresent = false;

  try {
    assertExpectedTargetUnchanged("locked");
    // Re-check presence under the project restore lock (closes pre-lock cold-restore race).
    const lockedPresence = inspectTargetPresence();
    const existingTargetStat = lockedPresence.existingTargetStat;
    const anyTargetOrSidecarExists = lockedPresence.anyTargetOrSidecarExists;
    if (anyTargetOrSidecarExists && !force) {
      throw new BackupError(
        "RESTORE_TARGET_EXISTS",
        `Target state.db or SQLite sidecar already exists at "${targetDbPath}". Re-run with --force to replace it (a forced pre-restore backup is created automatically before any change).`,
      );
    }

    // 5. Same-directory staging copy with bounded streamed SHA-256 + canonical schema/trigger verification.
    stagingPath = join(
      safeTargetDir,
      `.state.db.restore-${randomBytes(6).toString("hex")}.tmp`,
    );
    const copied = copyStreamingNoFollowBounded(verified.backupPath, stagingPath, manifest.dbBytes);
    stagedIdentity = { dev: copied.destDev, ino: copied.destIno };
    stagingStillPresent = true;
    if (copied.bytes !== manifest.dbBytes || copied.sha256 !== manifest.dbSha256) {
      throw new BackupError(
        "BACKUP_SHA256_MISMATCH",
        `Staged restore copy failed TOCTOU verification (expected ${manifest.dbSha256}/${manifest.dbBytes}B, got ${copied.sha256}/${copied.bytes}B).`,
      );
    }
    const stagedInspection = inspectSqliteSnapshot(stagingPath);
    validateRestoreSnapshotStructure(stagingPath, trackedProjectId, manifest.schemaVersion);
    for (const suffix of SIDECAR_SUFFIXES) {
      if (lstatOptional(`${stagingPath}${suffix}`) !== null) {
        throw new BackupError(
          "BACKUP_UNSAFE_PATH",
          `Staged restore file unexpectedly has SQLite sidecar ${suffix}.`,
        );
      }
    }
    if (stagedInspection.schemaVersion !== manifest.schemaVersion) {
      throw new BackupError("RESTORE_FAILED", "Staged restore snapshot schema changed during staging.");
    }

    // 6. Capture pre-backup target fingerprint -> read-only lock check -> mandatory pre-backup & self-verify.
    let preBackupKind: RestorePreBackupKind | undefined;
    let preBackupPath: string | undefined;
    let preBackupManifestPath: string | undefined;
    let preBackupTargetFingerprint: TargetGroupFingerprint | null = null;

    if (anyTargetOrSidecarExists && force) {
      // Capture BEFORE pre-backup starts so any commit landing during or after snapshot is detected (closes R2 B-01).
      preBackupTargetFingerprint = captureTargetCoreFingerprint(targetDbPath);
      if (existingTargetStat !== null) {
        probeTargetDbReadOnlyLock(targetDbPath);
      }

      try {
        const backupDir = ensureSafeOutOfGitBackupDir(
          join(canonicalAcHome, "backups", trackedProjectId),
          canonicalAcHome,
        );
        const stamp = formatUtcStamp(new Date());
        const unique = randomBytes(4).toString("hex");
        const preBackupFilePath = join(backupDir, `pre-restore-${stamp}-${unique}.db`);
        const preBackupManifest = `${preBackupFilePath}.manifest.json`;

        if (existingTargetStat !== null) {
          try {
            await createDirectConsistentPreBackup({
              targetDbPath,
              backupFilePath: preBackupFilePath,
              manifestPath: preBackupManifest,
              backupDir,
              projectId: trackedProjectId,
              slug: manifest.slug,
            });
            preBackupKind = "consistent_snapshot";
            preBackupPath = preBackupFilePath;
            preBackupManifestPath = preBackupManifest;
          } catch (directErr) {
            if (isSqliteBusyError(directErr)) {
              throw new BackupError(
                "RESTORE_DB_BUSY",
                `SQLite database "${targetDbPath}" became locked during pre-restore backup. Stop active "ac mcp" / "ac ui" processes and retry.`,
              );
            }
            if (!isQuarantineEligibleSourceError(directErr)) {
              throw directErr;
            }
            const quarantine = createRawQuarantine({
              targetDbPath,
              backupDir,
              projectId: trackedProjectId,
              slug: manifest.slug,
              reason: directErr instanceof Error ? directErr.message : String(directErr),
            });
            preBackupKind = "raw_quarantine";
            preBackupPath = quarantine.directory;
            preBackupManifestPath = quarantine.manifestPath;
          }
        } else {
          // Only isolated SQLite sidecar(s) existed; SQLite snapshot is impossible -> raw quarantine.
          const quarantine = createRawQuarantine({
            targetDbPath,
            backupDir,
            projectId: trackedProjectId,
            slug: manifest.slug,
            reason: "Target state.db is missing; only isolated SQLite sidecar file(s) exist.",
          });
          preBackupKind = "raw_quarantine";
          preBackupPath = quarantine.directory;
          preBackupManifestPath = quarantine.manifestPath;
        }
      } catch (backupErr) {
        if (backupErr instanceof BackupError && backupErr.code === "RESTORE_DB_BUSY") {
          throw backupErr;
        }
        throw new BackupError(
          "RESTORE_PREBACKUP_FAILED",
          `Mandatory pre-restore backup failed; original database was left untouched: ${sanitizeSafeErrorMessage(backupErr instanceof Error ? backupErr.message : String(backupErr))}`,
        );
      }
    }

    // Re-verify repo worktree AND manifest binding right before mutating targetDbPath (R2 H-03).
    const preSwapGit = resolveGitContext(cwd);
    const preSwapManifest = readExistingManifest(preSwapGit.worktreePath);
    if (
      preSwapGit.worktreePath !== git.worktreePath ||
      !preSwapManifest ||
      preSwapManifest.manifest.projectId !== trackedProjectId
    ) {
      throw new BackupError(
        "BACKUP_PROJECT_MISMATCH",
        `Repository worktree or project binding drifted during restore (expected "${trackedProjectId}" at "${git.worktreePath}"); aborting before replacing state.db.`,
      );
    }

    // Re-verify staging inode identity before publishing (R1-H1).
    const prePublishStageStat = lstatOptional(stagingPath);
    if (
      !prePublishStageStat ||
      prePublishStageStat.isSymbolicLink() ||
      !prePublishStageStat.isFile() ||
      prePublishStageStat.dev !== stagedIdentity.dev ||
      prePublishStageStat.ino !== stagedIdentity.ino
    ) {
      throw new BackupError(
        "BACKUP_UNSAFE_PATH",
        `Staged restore file "${stagingPath}" changed identity before swap.`,
      );
    }

    // Distinguish target identity/HOME drift (RESTORE_TARGET_DRIFT) from same-inode concurrent SQLite commits (RESTORE_DB_BUSY).
    assertExpectedTargetUnchanged("pre-swap");

    // Verify no commit/mutation landed on state.db / -wal / -journal since BEFORE pre-backup started (closes R2 B-01).
    if (preBackupTargetFingerprint) {
      const liveBeforeLock = captureTargetCoreFingerprint(targetDbPath);
      if (!sameTargetCoreFingerprint(preBackupTargetFingerprint, liveBeforeLock)) {
        throw new BackupError(
          "RESTORE_DB_BUSY",
          `Target database or sidecars changed during or after pre-restore backup; aborting to prevent losing recent commits. Stop concurrent writers and retry.`,
        );
      }
    }

    // Final active WAL writer (`BEGIN IMMEDIATE`) gate ONLY AFTER mandatory pre-backup is verified
    // and all pre-swap binding/identity/fingerprint checks passed (re-checks fingerprint INSIDE
    // EXCLUSIVE lock to prevent losing a commit that landed during the lock wait: R3 B-02).
    if (preBackupKind === "consistent_snapshot" && existingTargetStat !== null) {
      probeTargetDbExclusiveLockAfterBackup(targetDbPath, preBackupTargetFingerprint);
    }

    // 7. Atomic publish (kernel-exclusive non-overwriting linkSync for BOTH cold and --force into emptied slot).
    const oldTempPath = join(safeTargetDir, `.state.db.pre-swap-${randomBytes(6).toString("hex")}`);
    let movedOld = false;
    let oldIdentity: { readonly dev: number; readonly ino: number } | null = null;
    const movedSidecars: Array<{
      readonly suffix: (typeof SIDECAR_SUFFIXES)[number];
      readonly tempPath: string;
      readonly dev: number;
      readonly ino: number;
    }> = [];
    let swappedNew = false;
    let scopeCurrentlyBound = false;
    let publishedIdentity: { readonly dev: number; readonly ino: number } = stagedIdentity;

    try {
      assertExpectedTargetUnchanged("pre-swap");
      const currentTargetStat = lstatOptional(targetDbPath);
      // Re-verify the exact stat actually read for the swap against the authorized expected identity
      // so a replacement occurring right after assertExpectedTargetUnchanged cannot slip through.
      assertTargetDbStatMatchesExpected(currentTargetStat, "pre-swap");
      const anyCurrentSidecar = SIDECAR_SUFFIXES.some(
        (suffix) => lstatOptional(`${targetDbPath}${suffix}`) !== null,
      );
      if (!anyTargetOrSidecarExists) {
        if (currentTargetStat !== null || anyCurrentSidecar) {
          if (expectedTarget?.targetDbIdentity === null && currentTargetStat !== null) {
            throw new BackupError(
              "RESTORE_TARGET_DRIFT",
              `Target state.db appeared at "${targetDbPath}" since confirmation (pre-swap).`,
            );
          }
          throw new BackupError(
            "RESTORE_TARGET_EXISTS",
            `Target state.db or SQLite sidecar appeared concurrently at "${targetDbPath}"; refusing to overwrite without --force.`,
          );
        }
        try {
          publishedIdentity = publishColdRestoreExclusive(stagingPath, targetDbPath, stagedIdentity);
        } catch (pubErr) {
          if (
            expectedTarget?.targetDbIdentity === null &&
            pubErr instanceof BackupError &&
            pubErr.code === "RESTORE_TARGET_EXISTS"
          ) {
            throw new BackupError(
              "RESTORE_TARGET_DRIFT",
              `Target state.db appeared concurrently at "${targetDbPath}" since confirmation (post-move).`,
            );
          }
          throw pubErr;
        }
        stagingStillPresent = false;
        swappedNew = true;
        // Re-check that no sidecar appeared concurrently alongside our freshly linked DB.
        if (SIDECAR_SUFFIXES.some((s) => lstatOptional(`${targetDbPath}${s}`) !== null)) {
          throw new BackupError(
            "RESTORE_TARGET_EXISTS",
            `SQLite sidecar appeared concurrently during cold restore at "${targetDbPath}"; aborting without --force.`,
          );
        }
      } else {
        if (currentTargetStat !== null) {
          if (currentTargetStat.isSymbolicLink() || !currentTargetStat.isFile()) {
            throw new BackupError(
              "BACKUP_UNSAFE_PATH",
              `Refusing to replace target state.db because "${targetDbPath}" became a symlink or non-regular file.`,
            );
          }
          const expectedBeforeMove = { dev: currentTargetStat.dev, ino: currentTargetStat.ino };
          oldIdentity = expectedBeforeMove;
          renameSync(targetDbPath, oldTempPath);
          movedOld = true;
          // Verify the actually moved object BEFORE publishing the new DB (closes post-check swap race):
          // update oldIdentity to the moved file so catch-block non-overwriting rollback preserves it intact
          // and never publishes or deletes an unauthorized inode.
          const movedStat = lstatOptional(oldTempPath);
          oldIdentity =
            movedStat && !movedStat.isSymbolicLink() && movedStat.isFile()
              ? { dev: movedStat.dev, ino: movedStat.ino }
              : null;
          assertTargetDbStatMatchesExpected(movedStat, "post-move");
          if (
            !movedStat ||
            movedStat.isSymbolicLink() ||
            !movedStat.isFile() ||
            movedStat.dev !== expectedBeforeMove.dev ||
            movedStat.ino !== expectedBeforeMove.ino
          ) {
            throw new BackupError(
              "RESTORE_TARGET_DRIFT",
              `Target state.db at "${targetDbPath}" changed identity while moving to pre-swap slot (post-move).`,
            );
          }
        }
        for (const suffix of SIDECAR_SUFFIXES) {
          const sidecarPath = `${targetDbPath}${suffix}`;
          const st = lstatOptional(sidecarPath);
          if (st === null) {
            continue;
          }
          if (st.isSymbolicLink() || !st.isFile()) {
            throw new BackupError(
              "BACKUP_UNSAFE_PATH",
              `Refusing to remove sidecar because "${sidecarPath}" is a symlink or non-regular file.`,
            );
          }
          const sidecarTempPath = `${oldTempPath}${suffix}`;
          renameSync(sidecarPath, sidecarTempPath);
          movedSidecars.push({ suffix, tempPath: sidecarTempPath, dev: st.dev, ino: st.ino });
        }
        // Publish into the now-empty slot via non-overwriting linkSync so a concurrently created
        // third-party DB can NEVER be silently overwritten even in --force mode (closes R3 B-01).
        try {
          publishedIdentity = publishColdRestoreExclusive(stagingPath, targetDbPath, stagedIdentity);
        } catch (pubErr) {
          if (
            expectedTarget?.targetDbIdentity === null &&
            pubErr instanceof BackupError &&
            pubErr.code === "RESTORE_TARGET_EXISTS"
          ) {
            throw new BackupError(
              "RESTORE_TARGET_DRIFT",
              `Target state.db appeared concurrently at "${targetDbPath}" since confirmation (post-move).`,
            );
          }
          throw pubErr;
        }
        stagingStillPresent = false;
        swappedNew = true;
      }

      // Mode 0600 was already applied via fchmodSync on the staged fd (no post-rename path chmod: R1-H1).
      fsyncDirectoryBestEffort(safeTargetDir);

      // Post-write terminal checks: identity, no sidecars, bounded SHA-256, SQLite integrity + canonical structure.
      const postTargetStat = lstatOptional(targetDbPath);
      if (
        !postTargetStat ||
        postTargetStat.isSymbolicLink() ||
        !postTargetStat.isFile() ||
        postTargetStat.dev !== publishedIdentity.dev ||
        postTargetStat.ino !== publishedIdentity.ino
      ) {
        throw new BackupError(
          "RESTORE_FAILED",
          `Restored state.db "${targetDbPath}" changed identity or is no longer a regular file.`,
        );
      }
      assertNoTargetSidecars(targetDbPath);
      const postHash = sha256FileStreaming(targetDbPath, manifest.dbBytes);
      if (postHash.sha256 !== manifest.dbSha256 || postHash.bytes !== manifest.dbBytes) {
        throw new BackupError(
          "RESTORE_FAILED",
          `Restored state.db failed post-restore SHA-256 verification (expected ${manifest.dbSha256}/${manifest.dbBytes}B, got ${postHash.sha256}/${postHash.bytes}B).`,
        );
      }
      const postInspection = inspectSqliteSnapshot(targetDbPath);
      validateRestoreSnapshotStructure(targetDbPath, trackedProjectId, manifest.schemaVersion);
      const projectRow = postInspection.projects.find((p) => p.projectId === manifest.projectId);
      if (!projectRow) {
        throw new BackupError("RESTORE_FAILED", "Restored state.db is missing the verified project row.");
      }
      if (postInspection.schemaVersion !== manifest.schemaVersion) {
        throw new BackupError(
          "RESTORE_FAILED",
          `Restored state.db schema version mismatch (manifest=v${manifest.schemaVersion}, db=v${postInspection.schemaVersion}).`,
        );
      }
      const postScopes = postInspection.scopesByProject.get(manifest.projectId) ?? [];
      const postScopeSig = postScopes.map((s) => JSON.stringify([s.scopeId, s.gitRef])).sort();
      const manifestScopeSig = manifest.scopes.map((s) => JSON.stringify([s.scopeId, s.gitRef])).sort();
      if (
        postScopes.length !== manifest.scopeCount ||
        postScopeSig.length !== manifestScopeSig.length ||
        postScopeSig.some((val, i) => val !== manifestScopeSig[i])
      ) {
        throw new BackupError("RESTORE_FAILED", "Restored state.db scopes do not match the verified manifest.");
      }

      // Re-verify repo manifest is STILL intact before probing scope binding (closes R2 H-03).
      const postGit = resolveGitContext(cwd);
      const postManifest = readExistingManifest(postGit.worktreePath);
      if (
        postGit.worktreePath !== git.worktreePath ||
        !postManifest ||
        postManifest.manifest.projectId !== trackedProjectId
      ) {
        throw new BackupError(
          "BACKUP_PROJECT_MISMATCH",
          `Repository worktree or project manifest drifted during post-restore verification.`,
        );
      }

      // Path-only legacy v1 DBs lack clone_instance_id/worktree_instance_id columns; treat as unbound so `ac init` upgrades cleanly (R2 M-02).
      if (manifest.schemaVersion === 1 && isLegacyPathOnlyV1Db(targetDbPath)) {
        scopeCurrentlyBound = false;
      } else {
        try {
          const bound = resolveBoundScope({
            cwd,
            ...(homeDirOption !== undefined ? { homeDir: homeDirOption } : {}),
            busyTimeoutMs: 500,
          });
          if (
            bound.projectId !== trackedProjectId ||
            resolveCanonicalPath(bound.dbPath) !== canonicalTargetDbPath
          ) {
            throw new BackupError(
              "BACKUP_PROJECT_MISMATCH",
              `Repository scope drifted during post-restore verification (expected "${trackedProjectId}", got "${bound.projectId}").`,
            );
          }
          scopeCurrentlyBound = true;
        } catch (error) {
          if (error instanceof ScopeNotInitializedError) {
            scopeCurrentlyBound = false;
          } else {
            throw error;
          }
        }
      }
      assertNoTargetSidecars(targetDbPath);
    } catch (error) {
      let rollbackSuffix = "";
      let safeToRestoreOldDb = true;
      let safeToRestoreSidecars = false;

      // FIRST verify targetDbPath still exists AND belongs to publishedIdentity BEFORE isolating
      // new-gen sidecars so we never touch a missing/concurrently-replaced target or its WAL (closes R4 C-02).
      if (swappedNew) {
        const curTarget = lstatOptional(targetDbPath);
        const targetStillOurs =
          curTarget !== null &&
          !curTarget.isSymbolicLink() &&
          curTarget.isFile() &&
          curTarget.dev === publishedIdentity.dev &&
          curTarget.ino === publishedIdentity.ino;
        if (!targetStillOurs) {
          safeToRestoreOldDb = false;
          rollbackSuffix += ` Target "${targetDbPath}" is missing or changed identity concurrently; refusing to touch it or its sidecars.`;
        } else {
          for (const suffix of SIDECAR_SUFFIXES) {
            const liveSidecar = `${targetDbPath}${suffix}`;
            const st = lstatOptional(liveSidecar);
            if (!st) {
              continue;
            }
            const newgenIso = `${oldTempPath}-newgen${suffix}`;
            try {
              if (st.isSymbolicLink() || !st.isFile()) {
                safeToRestoreOldDb = false;
                rollbackSuffix += ` Unexpected non-regular sidecar at "${liveSidecar}" prevented automatic rollback.`;
                continue;
              }
              renameSync(liveSidecar, newgenIso);
            } catch (isoErr) {
              safeToRestoreOldDb = false;
              rollbackSuffix += ` Failed to isolate new-generation sidecar "${liveSidecar}" (${sanitizeSafeErrorMessage(isoErr instanceof Error ? isoErr.message : String(isoErr))}); keeping original DB isolated to prevent WAL/DB generation mixing.`;
            }
          }
        }
      }

      if (movedOld) {
        if (!safeToRestoreOldDb) {
          rollbackSuffix += ` Original state.db preserved at "${oldTempPath}".`;
        } else {
          try {
            const oldStillThere = lstatOptional(oldTempPath);
            if (!oldStillThere) {
              rollbackSuffix += ` Rollback failed because pre-swap file "${oldTempPath}" disappeared.`;
            } else {
              // Remove our own published inode first (ownership-checked), then restore oldTempPath
              // via non-overwriting linkSync so a concurrently created third-party file is NEVER overwritten (closes R4 C-02).
              if (swappedNew) {
                const removedOwn = unlinkIfOwnedIdentity(targetDbPath, publishedIdentity);
                if (!removedOwn && lstatOptional(targetDbPath) !== null) {
                  throw new Error(
                    `Target "${targetDbPath}" changed identity concurrently; refusing to overwrite it.`,
                  );
                }
              }
              linkSync(oldTempPath, targetDbPath);
              if (oldIdentity) {
                try {
                  unlinkIfOwnedIdentity(oldTempPath, oldIdentity);
                } catch {
                  // Best-effort cleanup of temp link.
                }
              }
              movedOld = false;
              safeToRestoreSidecars = true;
            }
          } catch (rollbackErr) {
            rollbackSuffix += ` Rollback also failed; original state.db is preserved at "${oldTempPath}" (${sanitizeSafeErrorMessage(rollbackErr instanceof Error ? rollbackErr.message : String(rollbackErr))}).`;
          }
        }
      } else if (swappedNew) {
        // No previous state.db existed: ONLY remove our own failed restored artifact if inode matches publishedIdentity (R2 B-02 / R2-L3).
        if (!safeToRestoreOldDb) {
          rollbackSuffix += ` Left target untouched due to concurrent identity or sidecar anomaly.`;
        } else {
          try {
            const removed = unlinkIfOwnedIdentity(targetDbPath, publishedIdentity);
            if (removed) {
              safeToRestoreSidecars = true;
            } else if (lstatOptional(targetDbPath) !== null) {
              rollbackSuffix += ` Target "${targetDbPath}" did not match our published inode; left untouched for safety.`;
            } else {
              safeToRestoreSidecars = true;
            }
          } catch (cleanupErr) {
            rollbackSuffix += ` Failed to remove partial restored DB at "${targetDbPath}" (${sanitizeSafeErrorMessage(cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr))}).`;
          }
        }
      } else {
        // Failed before swap; only restore moved sidecars if targetDbPath is still absent.
        safeToRestoreSidecars = lstatOptional(targetDbPath) === null;
      }

      // NEVER move old sidecars back next to a newly swapped or unverified DB (closes R1-H2 & R2-M2).
      if (safeToRestoreSidecars) {
        for (const moved of movedSidecars) {
          try {
            if (lstatOptional(moved.tempPath)) {
              renameSync(moved.tempPath, `${targetDbPath}${moved.suffix}`);
            }
          } catch (sidecarErr) {
            rollbackSuffix += ` Original sidecar preserved at "${moved.tempPath}" (${sanitizeSafeErrorMessage(sidecarErr instanceof Error ? sidecarErr.message : String(sidecarErr))}).`;
          }
        }
      } else if (movedSidecars.length > 0) {
        rollbackSuffix += ` Original sidecars kept isolated at ${movedSidecars.map((m) => `"${m.tempPath}"`).join(", ")} to prevent WAL/DB generation mixing.`;
      }

      if (
        error instanceof BackupError &&
        (error.code === "BACKUP_UNSAFE_PATH" ||
          error.code === "RESTORE_TARGET_EXISTS" ||
          error.code === "RESTORE_TARGET_DRIFT" ||
          error.code === "BACKUP_PROJECT_MISMATCH")
      ) {
        throw new BackupError(error.code, `${error.message}${rollbackSuffix}`);
      }
      const message = sanitizeSafeErrorMessage(error instanceof Error ? error.message : String(error));
      throw new BackupError(
        "RESTORE_FAILED",
        `Restore failed during replacement or post-restore verification; original database was ${movedOld ? "preserved at pre-swap path" : "left intact or restored"}: ${message}${rollbackSuffix}`,
      );
    }

    // Best-effort cleanup of pre-swap temp artifacts AFTER restore has passed all terminal checks
    // (ownership-checked, never triggers rollback on a transient unlink error).
    if (movedOld && oldIdentity) {
      try {
        unlinkIfOwnedIdentity(oldTempPath, oldIdentity);
      } catch {
        // Best-effort cleanup only.
      }
    }
    while (movedSidecars.length > 0) {
      const moved = movedSidecars.pop()!;
      try {
        unlinkIfOwnedIdentity(moved.tempPath, { dev: moved.dev, ino: moved.ino });
      } catch {
        // Best-effort cleanup only.
      }
    }

    return {
      restored: true,
      dbPath: targetDbPath,
      backupPath: verified.backupPath,
      manifestPath: verified.manifestPath,
      projectId: manifest.projectId,
      slug: manifest.slug,
      schemaVersion: manifest.schemaVersion,
      scopeCount: manifest.scopeCount,
      dbBytes: manifest.dbBytes,
      dbSha256: manifest.dbSha256,
      overwroteExisting: anyTargetOrSidecarExists,
      ...(preBackupKind !== undefined ? { preBackupKind } : {}),
      ...(preBackupPath !== undefined ? { preBackupPath } : {}),
      ...(preBackupManifestPath !== undefined ? { preBackupManifestPath } : {}),
      scopeCurrentlyBound,
      warnings: RESTORE_SECURITY_WARNINGS,
    };
  } finally {
    if (stagingStillPresent && stagingPath && stagedIdentity) {
      try {
        unlinkIfOwnedIdentity(stagingPath, stagedIdentity);
      } catch {
        // Best-effort staging cleanup.
      }
    }
    releaseRestoreLock(restoreLock);
  }
}
