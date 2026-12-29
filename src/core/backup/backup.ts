import { spawnSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmodSync,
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
  opendirSync,
  openSync,
  readSync,
  rmSync,
  statSync,
  unlinkSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { DatabaseSync, backup as sqliteBackup } from "node:sqlite";

import { scanTextForSecrets } from "../../security/index.js";
import { PACKAGE_VERSION } from "../../version.js";
import { NotAGitRepositoryError, buildSanitizedGitEnv, resolveGitContext } from "../scope/git-scope.js";
import { readExistingManifest } from "../scope/manifest.js";
import {
  readSmallRegularFileNoFollow,
  resolveCanonicalPath,
} from "../scope/path-safety.js";
import {
  ScopeNotInitializedError,
  resolveAgentCarryHome,
  resolveBoundScope,
  resolveLocalProjectBinding,
} from "../scope/init.js";

export const BACKUP_FORMAT_VERSION = 1;
export const MAX_BACKUP_MANIFEST_BYTES = 1024 * 1024;
const SQLITE_HEADER_MAGIC = Buffer.from("SQLite format 3\0", "ascii");
const HASH_CHUNK_BYTES = 64 * 1024;
const CONTROL_CHAR_RE = /[\0\r\n\p{C}\u00AD\u202A-\u202E\u2066-\u2069\u2028\u2029]/u;

export type BackupErrorCode =
  | "BACKUP_OUTPUT_INSIDE_GIT_REPO"
  | "BACKUP_TARGET_EXISTS"
  | "BACKUP_UNSAFE_PATH"
  | "BACKUP_SOURCE_MISSING"
  | "BACKUP_INTEGRITY_FAILED"
  | "BACKUP_SHA256_MISMATCH"
  | "BACKUP_PROJECT_MISMATCH"
  | "BACKUP_MANIFEST_INVALID"
  | "BACKUP_FAILED"
  | "RESTORE_REPO_NOT_INITIALIZED"
  | "RESTORE_TARGET_EXISTS"
  | "RESTORE_TARGET_DRIFT"
  | "RESTORE_FORCE_NOT_APPROVED"
  | "RESTORE_DB_BUSY"
  | "RESTORE_SCHEMA_TOO_NEW"
  | "RESTORE_PREBACKUP_FAILED"
  | "RESTORE_FAILED";

export class BackupError extends Error {
  readonly code: BackupErrorCode;

  constructor(code: BackupErrorCode, message: string) {
    super(message);
    this.name = "BackupError";
    this.code = code;
  }
}

export interface BackupScopeSummary {
  readonly scopeId: string;
  readonly gitRef: string;
}

export interface BackupManifest {
  readonly formatVersion: number;
  readonly acVersion: string;
  readonly projectId: string;
  readonly slug: string;
  readonly schemaVersion: number;
  readonly scopeCount: number;
  readonly scopes: readonly BackupScopeSummary[];
  readonly createdAt: string;
  readonly dbFileName: string;
  readonly dbBytes: number;
  readonly dbSha256: string;
  readonly integrityCheck: "ok";
}

export interface CreateProjectBackupOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly outPath?: string;
  readonly pagesPerStep?: number;
  /** Optional progress callback forwarded to `node:sqlite` `backup()` for observability and concurrency verification. */
  readonly onProgress?: (info: { readonly totalPages: number; readonly remainingPages: number }) => void;
}

export interface CreateProjectBackupResult {
  readonly backupPath: string;
  readonly manifestPath: string;
  readonly pagesCopied: number;
  readonly manifest: BackupManifest;
}

export interface VerifyProjectBackupOptions {
  readonly backupPath: string;
  readonly manifestPath?: string;
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly expectedProjectId?: string;
}

export type BackupVerifyBoundState =
  | "bound"
  | "manifest_only_not_initialized"
  | "repo_uninitialized"
  | "standalone";

export interface VerifyProjectBackupResult {
  readonly valid: true;
  readonly backupPath: string;
  readonly manifestPath: string;
  readonly manifest: BackupManifest;
  readonly actualSchemaVersion: number;
  readonly projectMatched: boolean | null;
  readonly boundState: BackupVerifyBoundState;
}

export interface ListProjectBackupsOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly limit?: number;
}

export interface BackupSnapshotEntry {
  readonly fileName: string;
  readonly backupPath: string;
  readonly manifestPath: string;
  readonly dbBytes: number;
  readonly mtimeIso: string;
  readonly manifestValid: boolean;
  readonly createdAt: string | null;
  readonly schemaVersion: number | null;
  readonly scopeCount: number | null;
}

export interface ListProjectBackupsResult {
  readonly projectId: string;
  readonly slug: string;
  readonly backupDir: string;
  readonly totalCount: number;
  readonly entries: readonly BackupSnapshotEntry[];
  readonly truncated: boolean;
}

export function assertSafePathInput(raw: string, label: string): void {
  if (!raw || raw.trim().length === 0 || CONTROL_CHAR_RE.test(raw)) {
    throw new BackupError("BACKUP_UNSAFE_PATH", `${label} is empty or contains unsafe control characters.`);
  }
  if (scanTextForSecrets(raw).length > 0) {
    throw new BackupError("BACKUP_UNSAFE_PATH", `${label} contains a high-confidence secret pattern.`);
  }
}

export function sha256FileStreaming(
  filePath: string,
  maxBytes?: number,
): {
  readonly sha256: string;
  readonly bytes: number;
  readonly dev: number;
  readonly ino: number;
  readonly mtimeMs: number;
} {
  const openFlags =
    fsConstants.O_RDONLY |
    (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0) |
    (typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0);
  const fd = openSync(filePath, openFlags);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new BackupError("BACKUP_UNSAFE_PATH", `Target "${filePath}" is not a regular file.`);
    }
    const hash = createHash("sha256");
    const buf = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
    let totalBytes = 0;
    while (true) {
      const n = readSync(fd, buf, 0, buf.length, null);
      if (n === 0) {
        break;
      }
      totalBytes += n;
      if (maxBytes !== undefined && totalBytes > maxBytes) {
        throw new BackupError(
          "BACKUP_SHA256_MISMATCH",
          `Target "${filePath}" grew beyond expected ${maxBytes} bytes during digest computation.`,
        );
      }
      hash.update(buf.subarray(0, n));
    }
    return {
      sha256: hash.digest("hex"),
      bytes: totalBytes,
      dev: st.dev,
      ino: st.ino,
      mtimeMs: st.mtimeMs,
    };
  } finally {
    closeSync(fd);
  }
}

export function chmodStrictPosix(targetPath: string, mode: number): void {
  if (process.platform === "win32") {
    return;
  }
  chmodSync(targetPath, mode);
}

const OS_TOP_LEVEL_SYMLINK_ALIASES = new Map<string, readonly string[]>([
  ["/home", ["/var/home"]],
  ["/var", ["/private/var"]],
  ["/tmp", ["/private/tmp"]],
  ["/etc", ["/private/etc"]],
]);

function isTrustedOsRootSymlink(segmentPath: string): boolean {
  if (process.platform === "win32") {
    return false;
  }
  const allowedTargets = OS_TOP_LEVEL_SYMLINK_ALIASES.get(segmentPath);
  if (!allowedTargets) {
    return false;
  }
  try {
    const target = resolveCanonicalPath(segmentPath);
    return allowedTargets.includes(target);
  } catch {
    return false;
  }
}

/**
 * Checks every existing ancestor (including dangling symlinks via lstatSync) for symlink segments,
 * while permitting OS-level root aliases (ostree `/home -> /var/home`, macOS `/var -> /private/var`,
 * `/tmp -> /private/tmp`) and optional canonical `trustedBaseDir` ancestors (closes L1/B-02/B-03/R2-M2).
 */
export function assertNoSymlinkPathPrefix(absPath: string, trustedBaseDir?: string): void {
  const resolved = resolve(absPath);
  const resolvedTrusted = trustedBaseDir ? resolve(trustedBaseDir) : undefined;
  const parts: string[] = [];
  let cur = resolved;
  while (true) {
    parts.push(cur);
    const parent = dirname(cur);
    if (parent === cur) {
      break;
    }
    cur = parent;
  }
  parts.reverse();

  let startIndex = 1;
  if (resolvedTrusted) {
    const rel = relative(resolvedTrusted, resolved);
    if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
      const trustedIdx = parts.indexOf(resolvedTrusted);
      if (trustedIdx >= 0) {
        startIndex = trustedIdx + 1;
      }
    }
  }

  for (let i = startIndex; i < parts.length; i += 1) {
    const p = parts[i]!;
    let st;
    try {
      st = lstatSync(p);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        break;
      }
      throw new BackupError("BACKUP_UNSAFE_PATH", `Cannot inspect path segment "${p}".`);
    }
    if (st.isSymbolicLink()) {
      if (i === 1 && isTrustedOsRootSymlink(p)) {
        continue;
      }
      throw new BackupError(
        "BACKUP_UNSAFE_PATH",
        `Refusing to use symlinked path segment "${p}" for backup operation.`,
      );
    }
  }
}

function findNearestExistingDirectory(absPath: string, trustedBaseDir?: string): string {
  const resolvedTrusted = trustedBaseDir ? resolve(trustedBaseDir) : undefined;
  let cur = resolve(absPath);
  while (true) {
    let st;
    try {
      st = lstatSync(cur);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code === "ENOENT") {
        const parent = dirname(cur);
        if (parent === cur) {
          return cur;
        }
        cur = parent;
        continue;
      }
      throw new BackupError("BACKUP_UNSAFE_PATH", `Cannot inspect backup ancestor "${cur}".`);
    }
    if (st.isSymbolicLink()) {
      const isTrustedAncestor =
        (resolvedTrusted !== undefined &&
          (cur === resolvedTrusted || !relative(cur, resolvedTrusted).startsWith(".."))) ||
        isTrustedOsRootSymlink(cur);
      if (isTrustedAncestor) {
        return resolveCanonicalPath(cur);
      }
      throw new BackupError("BACKUP_UNSAFE_PATH", `Refusing symlinked backup ancestor "${cur}".`);
    }
    if (st.isDirectory()) {
      return cur;
    }
    const parent = dirname(cur);
    if (parent === cur) {
      return cur;
    }
    cur = parent;
  }
}

/**
 * Shared guard (used by both `ac backup` and `ac setup` backup runs) that returns true
 * if `absPath` is inside ANY Git worktree OR bare/linked Git directory (closes B-02, L2, R2-M4).
 */
export function isPathInsideAnyGitRepository(absPath: string, trustedBaseDir?: string): boolean {
  const nearestDir = findNearestExistingDirectory(absPath, trustedBaseDir);
  const canonicalDir = resolveCanonicalPath(nearestDir);

  let cur = canonicalDir;
  while (true) {
    const gitEntry = join(cur, ".git");
    try {
      lstatSync(gitEntry);
      return true;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== "ENOENT" && code !== "ENOTDIR") {
        throw new BackupError(
          "BACKUP_UNSAFE_PATH",
          `Cannot verify Git boundary at "${cur}": ${(error as Error).message}`,
        );
      }
      if (
        existsSync(join(cur, "HEAD")) &&
        existsSync(join(cur, "objects")) &&
        existsSync(join(cur, "refs"))
      ) {
        return true;
      }
    }
    const parent = dirname(cur);
    if (parent === cur) {
      break;
    }
    cur = parent;
  }

  for (const probeFlag of ["--is-inside-work-tree", "--is-inside-git-dir"] as const) {
    const probe = spawnSync("git", ["-c", "core.fsmonitor=false", "rev-parse", probeFlag], {
      cwd: canonicalDir,
      shell: false,
      encoding: "utf8",
      timeout: 5000,
      env: {
        ...buildSanitizedGitEnv(),
        LC_ALL: "C",
        LANG: "C",
      },
    });
    if (probe.error) {
      const errCode = (probe.error as NodeJS.ErrnoException).code;
      if (errCode !== "ENOENT") {
        throw new BackupError(
          "BACKUP_UNSAFE_PATH",
          `Git boundary probe failed for "${canonicalDir}": ${probe.error.message}`,
        );
      }
      continue;
    }
    if (probe.status === 0 && probe.stdout.trim() === "true") {
      return true;
    }
  }
  return false;
}

/**
 * Creates a backup directory chain safely outside any Git repository:
 * - Rejects filesystem root directories (`/` or `C:\`)
 * - Rejects any symlink segment below `trustedBaseDir` / OS root aliases (including dangling symlinks)
 * - Rejects paths inside any Git worktree or bare Git dir
 * - Only applies `0o700` to directories NEWLY created by this call (NEVER alters permissions
 *   of pre-existing user directories; closes B-02, B-03, M12, R2-M2).
 */
export function ensureSafeOutOfGitBackupDir(dirPath: string, trustedBaseDir?: string): string {
  const absDir = resolve(dirPath);
  if (dirname(absDir) === absDir) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Refusing to use filesystem root "${absDir}" as a backup directory.`,
    );
  }
  assertNoSymlinkPathPrefix(absDir, trustedBaseDir);
  if (isPathInsideAnyGitRepository(absDir, trustedBaseDir)) {
    throw new BackupError(
      "BACKUP_OUTPUT_INSIDE_GIT_REPO",
      "Refusing to write backup inside a Git repository or working tree.",
    );
  }

  const toCreate: string[] = [];
  let cur = absDir;
  while (true) {
    try {
      const st = lstatSync(cur);
      if (st.isSymbolicLink()) {
        const isTrusted =
          (trustedBaseDir !== undefined && cur === resolve(trustedBaseDir)) ||
          isTrustedOsRootSymlink(cur);
        if (!isTrusted) {
          throw new BackupError("BACKUP_UNSAFE_PATH", `Backup path ancestor "${cur}" is a symlink.`);
        }
        break;
      }
      if (!st.isDirectory()) {
        throw new BackupError("BACKUP_UNSAFE_PATH", `Backup path ancestor "${cur}" is not a safe directory.`);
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
    throw new BackupError("BACKUP_UNSAFE_PATH", `Backup directory "${absDir}" is not a safe directory.`);
  }
  const canonical = resolveCanonicalPath(absDir);
  if (isPathInsideAnyGitRepository(canonical)) {
    throw new BackupError(
      "BACKUP_OUTPUT_INSIDE_GIT_REPO",
      "Refusing to write backup inside a Git repository or working tree.",
    );
  }
  return canonical;
}

export function formatUtcStamp(date: Date): string {
  const iso = date.toISOString();
  return iso.replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
}

export function assertNonWalSqliteSnapshotHeader(dbPath: string): void {
  const openFlags =
    fsConstants.O_RDONLY |
    (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0) |
    (typeof fsConstants.O_NONBLOCK === "number" ? fsConstants.O_NONBLOCK : 0);
  let fd = -1;
  try {
    fd = openSync(dbPath, openFlags);
    const st = fstatSync(fd);
    if (!st.isFile()) {
      throw new BackupError("BACKUP_UNSAFE_PATH", `Snapshot "${dbPath}" is not a regular file.`);
    }
    const header = Buffer.alloc(20);
    const bytesRead = readSync(fd, header, 0, header.length, 0);
    if (bytesRead < 20 || !header.subarray(0, 16).equals(SQLITE_HEADER_MAGIC)) {
      throw new BackupError(
        "BACKUP_INTEGRITY_FAILED",
        `Snapshot "${dbPath}" is not a valid SQLite 3 database file.`,
      );
    }
    // SQLite header bytes 18-19 encode file format write/read versions; value 2 means WAL mode.
    // Rejecting WAL-mode snapshots before opening prevents SQLite from creating transient -shm/-wal files.
    if (header[18] === 2 || header[19] === 2) {
      throw new BackupError(
        "BACKUP_INTEGRITY_FAILED",
        `Snapshot "${dbPath}" uses WAL journal format; expected a self-contained DELETE-journal single-file backup.`,
      );
    }
  } catch (error) {
    if (error instanceof BackupError) {
      throw error;
    }
    throw new BackupError(
      "BACKUP_INTEGRITY_FAILED",
      `Failed to read SQLite header from "${dbPath}": ${(error as Error).message}`,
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

export function inspectSqliteSnapshot(dbPath: string): {
  readonly schemaVersion: number;
  readonly projects: readonly { readonly projectId: string; readonly slug: string }[];
  readonly scopesByProject: ReadonlyMap<string, readonly BackupScopeSummary[]>;
} {
  assertNonWalSqliteSnapshotHeader(dbPath);
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true });
    const icRows = db.prepare("PRAGMA integrity_check;").all() as Array<{
      integrity_check?: unknown;
    }>;
    if (icRows.length !== 1 || icRows[0]?.integrity_check !== "ok") {
      throw new BackupError(
        "BACKUP_INTEGRITY_FAILED",
        `SQLite PRAGMA integrity_check failed on "${dbPath}".`,
      );
    }

    const migrationRow = db
      .prepare("SELECT MAX(version) AS max_version FROM schema_migrations;")
      .get() as { max_version?: unknown } | undefined;
    const schemaVersion = Number(migrationRow?.max_version);
    if (!Number.isSafeInteger(schemaVersion) || schemaVersion < 1) {
      throw new BackupError(
        "BACKUP_INTEGRITY_FAILED",
        `Snapshot "${dbPath}" is missing valid schema_migrations metadata.`,
      );
    }

    const projectRows = db
      .prepare("SELECT project_id, slug FROM projects ORDER BY project_id ASC;")
      .all() as Array<{ project_id?: unknown; slug?: unknown }>;
    const projects = projectRows
      .filter((r) => typeof r.project_id === "string" && typeof r.slug === "string")
      .map((r) => ({
        projectId: r.project_id as string,
        slug: r.slug as string,
      }));
    if (projects.length === 0) {
      throw new BackupError(
        "BACKUP_INTEGRITY_FAILED",
        `Snapshot "${dbPath}" contains no registered AgentCarry project rows.`,
      );
    }

    const scopeRows = db
      .prepare("SELECT project_id, scope_id, git_ref FROM scopes ORDER BY scope_id ASC;")
      .all() as Array<{ project_id?: unknown; scope_id?: unknown; git_ref?: unknown }>;
    const scopesByProject = new Map<string, BackupScopeSummary[]>();
    for (const r of scopeRows) {
      if (
        typeof r.project_id === "string" &&
        typeof r.scope_id === "string" &&
        typeof r.git_ref === "string"
      ) {
        const list = scopesByProject.get(r.project_id) ?? [];
        list.push({ scopeId: r.scope_id, gitRef: r.git_ref });
        scopesByProject.set(r.project_id, list);
      }
    }

    return { schemaVersion, projects, scopesByProject };
  } catch (error) {
    if (error instanceof BackupError) {
      throw error;
    }
    throw new BackupError(
      "BACKUP_INTEGRITY_FAILED",
      `Failed to verify SQLite snapshot "${dbPath}": ${(error as Error).message}`,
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

export function writeStagedFileStrict(filePath: string, content: string, mode = 0o600): void {
  const fd = openSync(
    filePath,
    fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL,
    mode,
  );
  try {
    const bytes = Buffer.from(content, "utf8");
    let offset = 0;
    while (offset < bytes.length) {
      offset += writeSync(fd, bytes, offset, bytes.length - offset);
    }
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  chmodStrictPosix(filePath, mode);
}

/**
 * Exclusively publishes a staged file to `finalPath` with fd-pinned mode, fsync, and identity:
 * - Primary path: atomic hard-link (`linkSync`), then verify opened fd matches `(stagedStat.dev, stagedStat.ino)`
 *   BEFORE `fchmodSync`/`fsyncSync` so a replaced path is never modified or unlinked.
 * - Cross-FS / no-hardlink fallback: exclusive `openSync(O_WRONLY|O_CREAT|O_EXCL|O_NOFOLLOW)` holding `destFd`,
 *   capturing `(dev, ino)` from `fstatSync(destFd)` BEFORE writing/fchmod/fsync and re-verifying `lstatSync(finalPath)`
 *   matches `(dev, ino)` afterwards. On any post-creation failure, fail closed without non-atomic shared-dir unlink
 *   so a concurrently replaced path can never be deleted (closes R2-H6).
 */
export function publishExclusiveBinaryFile(stagedPath: string, finalPath: string): { dev: number; ino: number } {
  const stagedStat = lstatSync(stagedPath);
  let ownedIdentity: { dev: number; ino: number } | null = null;
  let usedCopyFallback = false;

  try {
    linkSync(stagedPath, finalPath);
    ownedIdentity = { dev: stagedStat.dev, ino: stagedStat.ino };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EEXIST") {
      throw new BackupError(
        "BACKUP_TARGET_EXISTS",
        `Refusing to overwrite existing backup file "${finalPath}".`,
      );
    }
    if (
      code === "EPERM" ||
      code === "ENOTSUP" ||
      code === "ENOSYS" ||
      code === "EOPNOTSUPP" ||
      code === "EXDEV"
    ) {
      usedCopyFallback = true;
    } else {
      throw new BackupError(
        "BACKUP_FAILED",
        `Failed to publish backup file "${finalPath}": ${(error as Error).message}`,
      );
    }
  }

  // Never perform non-atomic check-then-unlink (`lstat` + `unlinkSync`) on a shared output
  // directory path: if post-creation finalization fails, fail closed with a clear error while
  // leaving the uncertain path untouched so a concurrent replacement can never be deleted (closes R2-H6).
  if (usedCopyFallback) {
    const noFollow = typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0;
    let srcFd = -1;
    let destFd = -1;
    try {
      srcFd = openSync(stagedPath, fsConstants.O_RDONLY | noFollow);
      try {
        destFd = openSync(
          finalPath,
          fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow,
          0o600,
        );
      } catch (openErr) {
        if ((openErr as NodeJS.ErrnoException).code === "EEXIST") {
          throw new BackupError(
            "BACKUP_TARGET_EXISTS",
            `Refusing to overwrite existing backup file "${finalPath}".`,
          );
        }
        throw openErr;
      }
      const destStat = fstatSync(destFd);
      ownedIdentity = { dev: destStat.dev, ino: destStat.ino };

      const buf = Buffer.allocUnsafe(HASH_CHUNK_BYTES);
      while (true) {
        const bytesRead = readSync(srcFd, buf, 0, buf.length, null);
        if (bytesRead === 0) {
          break;
        }
        let written = 0;
        while (written < bytesRead) {
          written += writeSync(destFd, buf, written, bytesRead - written);
        }
      }
      if (process.platform !== "win32") {
        fchmodSync(destFd, 0o600);
      }
      fsyncSync(destFd);
      const afterPathStat = lstatSync(finalPath);
      if (
        afterPathStat.isSymbolicLink() ||
        afterPathStat.dev !== ownedIdentity.dev ||
        afterPathStat.ino !== ownedIdentity.ino
      ) {
        throw new BackupError(
          "BACKUP_FAILED",
          `Published backup path "${finalPath}" no longer points to the verified file descriptor.`,
        );
      }
      return ownedIdentity;
    } catch (copyErr) {
      if (copyErr instanceof BackupError) {
        throw copyErr;
      }
      throw new BackupError(
        "BACKUP_FAILED",
        `Failed to publish backup file "${finalPath}" (left untouched for manual inspection): ${(copyErr as Error).message}`,
      );
    } finally {
      if (destFd !== -1) {
        try {
          closeSync(destFd);
        } catch {
          // ignore
        }
      }
      if (srcFd !== -1) {
        try {
          closeSync(srcFd);
        } catch {
          // ignore
        }
      }
    }
  }

  try {
    const fd = openSync(
      finalPath,
      fsConstants.O_RDONLY | (typeof fsConstants.O_NOFOLLOW === "number" ? fsConstants.O_NOFOLLOW : 0),
    );
    try {
      const st = fstatSync(fd);
      if (!ownedIdentity || st.dev !== ownedIdentity.dev || st.ino !== ownedIdentity.ino) {
        throw new BackupError(
          "BACKUP_FAILED",
          `Published backup file "${finalPath}" changed identity before finalization.`,
        );
      }
      if (process.platform !== "win32") {
        fchmodSync(fd, 0o600);
      }
      try {
        fsyncSync(fd);
      } catch (fsyncErr) {
        const fCode = (fsyncErr as NodeJS.ErrnoException | undefined)?.code;
        if (fCode !== "EINVAL" && fCode !== "EBADF" && fCode !== "EROFS" && fCode !== "EPERM") {
          throw fsyncErr;
        }
      }
      const afterPathStat = lstatSync(finalPath);
      if (
        afterPathStat.isSymbolicLink() ||
        afterPathStat.dev !== st.dev ||
        afterPathStat.ino !== st.ino
      ) {
        throw new BackupError(
          "BACKUP_FAILED",
          `Published backup path "${finalPath}" no longer points to the verified file descriptor.`,
        );
      }
      return { dev: st.dev, ino: st.ino };
    } finally {
      closeSync(fd);
    }
  } catch (postErr) {
    if (postErr instanceof BackupError) {
      throw postErr;
    }
    throw new BackupError(
      "BACKUP_FAILED",
      `Failed to finalize published backup file "${finalPath}" (left untouched for manual inspection): ${(postErr as Error).message}`,
    );
  }
}

export async function createProjectBackup(
  options: CreateProjectBackupOptions = {},
): Promise<CreateProjectBackupResult> {
  if (options.cwd !== undefined) {
    assertSafePathInput(options.cwd, "--cwd");
  }
  if (options.homeDir !== undefined) {
    assertSafePathInput(options.homeDir, "--home");
  }
  const cwd = options.cwd ?? process.cwd();
  const bound = resolveBoundScope({
    cwd,
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });

  let sourceStat;
  try {
    sourceStat = lstatSync(bound.dbPath);
  } catch {
    throw new BackupError(
      "BACKUP_SOURCE_MISSING",
      `Bound SQLite database does not exist at "${bound.dbPath}".`,
    );
  }
  if (!sourceStat.isFile() || sourceStat.isSymbolicLink()) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Bound SQLite database "${bound.dbPath}" is not a regular file.`,
    );
  }

  const now = new Date();
  const defaultFileName = `${bound.projectId}-${formatUtcStamp(now)}-${randomBytes(4).toString("hex")}.db`;

  let targetDirRaw: string;
  let targetFileName: string;
  let trustedBaseDir: string | undefined;

  if (options.outPath !== undefined) {
    assertSafePathInput(options.outPath, "--out");
    const absOut = isAbsolute(options.outPath) ? resolve(options.outPath) : resolve(cwd, options.outPath);
    assertNoSymlinkPathPrefix(absOut);
    if (isPathInsideAnyGitRepository(absOut)) {
      throw new BackupError(
        "BACKUP_OUTPUT_INSIDE_GIT_REPO",
        "Refusing to write SQLite backup inside a Git repository. Choose an output path outside Git.",
      );
    }

    const trailingSlash =
      options.outPath.endsWith("/") ||
      (process.platform === "win32" && options.outPath.endsWith("\\"));
    let outIsExistingDir = false;
    try {
      const st = lstatSync(absOut);
      if (st.isSymbolicLink()) {
        throw new BackupError("BACKUP_UNSAFE_PATH", `Refusing symlinked output path "${absOut}".`);
      }
      outIsExistingDir = st.isDirectory();
    } catch (error) {
      if ((error as NodeJS.ErrnoException | undefined)?.code !== "ENOENT") {
        throw error;
      }
    }

    if (trailingSlash || outIsExistingDir) {
      targetDirRaw = absOut;
      targetFileName = defaultFileName;
    } else {
      targetDirRaw = dirname(absOut);
      targetFileName = basename(absOut);
    }
  } else {
    const acHome = resolveAgentCarryHome(options.homeDir);
    const canonicalAcHome = existsSync(acHome) ? resolveCanonicalPath(acHome) : acHome;
    trustedBaseDir = canonicalAcHome;
    targetDirRaw = join(canonicalAcHome, "backups", bound.projectId);
    targetFileName = defaultFileName;
  }

  if (!targetFileName || targetFileName === "." || targetFileName === "..") {
    throw new BackupError("BACKUP_UNSAFE_PATH", `Invalid backup filename "${targetFileName}".`);
  }

  const candidateDbPath = join(resolve(targetDirRaw), targetFileName);
  const manifestFileName = `${targetFileName}.manifest.json`;
  const candidateManifestPath = join(resolve(targetDirRaw), manifestFileName);
  if (existsSync(candidateDbPath)) {
    throw new BackupError(
      "BACKUP_TARGET_EXISTS",
      `Refusing to overwrite existing backup file "${candidateDbPath}".`,
    );
  }
  if (existsSync(candidateManifestPath)) {
    throw new BackupError(
      "BACKUP_TARGET_EXISTS",
      `Refusing to overwrite existing backup manifest "${candidateManifestPath}".`,
    );
  }

  const targetDir = ensureSafeOutOfGitBackupDir(targetDirRaw, trustedBaseDir);
  const finalDbPath = join(targetDir, targetFileName);
  const finalManifestPath = join(targetDir, manifestFileName);

  const stagingDir = mkdtempSync(join(targetDir, ".ac-backup-staging-"));
  const stagedDbPath = join(stagingDir, "snapshot.db");
  const stagedManifestPath = join(stagingDir, "manifest.json");
  let publishedIdentity: { dev: number; ino: number } | null = null;

  try {
    chmodStrictPosix(stagingDir, 0o700);
    const sourceDb = new DatabaseSync(bound.dbPath, { readOnly: true });
    let pagesCopied: number;
    try {
      sourceDb.exec("PRAGMA busy_timeout = 5000;");
      pagesCopied = await sqliteBackup(sourceDb, stagedDbPath, {
        rate: options.pagesPerStep ?? 100,
        ...(options.onProgress ? { progress: options.onProgress } : {}),
      });
    } finally {
      sourceDb.close();
    }

    const stagedRw = new DatabaseSync(stagedDbPath);
    try {
      const modeRow = stagedRw.prepare("PRAGMA journal_mode = DELETE;").get() as
        | { journal_mode?: unknown }
        | undefined;
      if (String(modeRow?.journal_mode ?? "").toLowerCase() !== "delete") {
        throw new BackupError(
          "BACKUP_INTEGRITY_FAILED",
          `Failed to normalize backup snapshot journal_mode to DELETE (got ${String(modeRow?.journal_mode)}).`,
        );
      }
    } finally {
      stagedRw.close();
    }
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      const sidecar = `${stagedDbPath}${suffix}`;
      if (existsSync(sidecar)) {
        unlinkSync(sidecar);
      }
    }

    chmodStrictPosix(stagedDbPath, 0o600);

    const inspected = inspectSqliteSnapshot(stagedDbPath);
    const projectRow = inspected.projects.find((p) => p.projectId === bound.projectId);
    if (!projectRow) {
      throw new BackupError(
        "BACKUP_PROJECT_MISMATCH",
        `Backup snapshot does not contain bound project_id "${bound.projectId}".`,
      );
    }

    const { sha256: dbSha256, bytes: dbBytes } = sha256FileStreaming(stagedDbPath);
    const scopes = inspected.scopesByProject.get(bound.projectId) ?? [];

    const manifest: BackupManifest = {
      formatVersion: BACKUP_FORMAT_VERSION,
      acVersion: PACKAGE_VERSION,
      projectId: bound.projectId,
      slug: projectRow.slug,
      schemaVersion: inspected.schemaVersion,
      scopeCount: scopes.length,
      scopes,
      createdAt: now.toISOString(),
      dbFileName: targetFileName,
      dbBytes,
      dbSha256,
      integrityCheck: "ok",
    };

    const manifestSerialized = `${JSON.stringify(manifest, null, 2)}\n`;
    if (Buffer.byteLength(manifestSerialized, "utf8") > MAX_BACKUP_MANIFEST_BYTES) {
      throw new BackupError(
        "BACKUP_FAILED",
        `Generated backup manifest exceeds ${MAX_BACKUP_MANIFEST_BYTES} byte verification limit.`,
      );
    }
    writeStagedFileStrict(stagedManifestPath, manifestSerialized, 0o600);
    publishedIdentity = publishExclusiveBinaryFile(stagedDbPath, finalDbPath);

    let publishedManifestIdentity: { dev: number; ino: number };
    try {
      publishedManifestIdentity = publishExclusiveBinaryFile(stagedManifestPath, finalManifestPath);
    } catch (error) {
      if (error instanceof BackupError) {
        throw error;
      }
      throw new BackupError(
        "BACKUP_FAILED",
        `Failed to publish backup manifest "${finalManifestPath}" (partial backup left untouched for inspection): ${(error as Error).message}`,
      );
    }

    // Verify BOTH final paths still resolve to our verified published identities before reporting success (closes R2-H6).
    const finalDbCheck = lstatSync(finalDbPath);
    const finalManifestCheck = lstatSync(finalManifestPath);
    if (
      finalDbCheck.isSymbolicLink() ||
      finalDbCheck.dev !== publishedIdentity.dev ||
      finalDbCheck.ino !== publishedIdentity.ino ||
      finalManifestCheck.isSymbolicLink() ||
      finalManifestCheck.dev !== publishedManifestIdentity.dev ||
      finalManifestCheck.ino !== publishedManifestIdentity.ino
    ) {
      throw new BackupError(
        "BACKUP_FAILED",
        `Published backup artifacts changed identity before completion; verify output directory manually.`,
      );
    }

    return {
      backupPath: finalDbPath,
      manifestPath: finalManifestPath,
      pagesCopied,
      manifest,
    };
  } finally {
    try {
      rmSync(stagingDir, { recursive: true, force: true });
    } catch {
      // Best-effort staging cleanup.
    }
  }
}

function parseManifestStrict(raw: string, manifestPath: string): BackupManifest {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BackupError(
      "BACKUP_MANIFEST_INVALID",
      `Backup manifest "${manifestPath}" is not valid JSON.`,
    );
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new BackupError(
      "BACKUP_MANIFEST_INVALID",
      `Backup manifest "${manifestPath}" must be a JSON object.`,
    );
  }
  const m = parsed as Record<string, unknown>;
  if (
    m.formatVersion !== BACKUP_FORMAT_VERSION ||
    typeof m.acVersion !== "string" ||
    m.acVersion.trim().length === 0 ||
    CONTROL_CHAR_RE.test(m.acVersion) ||
    typeof m.projectId !== "string" ||
    m.projectId.length === 0 ||
    CONTROL_CHAR_RE.test(m.projectId) ||
    typeof m.slug !== "string" ||
    m.slug.length === 0 ||
    CONTROL_CHAR_RE.test(m.slug) ||
    typeof m.schemaVersion !== "number" ||
    !Number.isSafeInteger(m.schemaVersion) ||
    m.schemaVersion < 1 ||
    typeof m.scopeCount !== "number" ||
    !Number.isSafeInteger(m.scopeCount) ||
    m.scopeCount < 0 ||
    !Array.isArray(m.scopes) ||
    m.scopeCount !== m.scopes.length ||
    typeof m.createdAt !== "string" ||
    CONTROL_CHAR_RE.test(m.createdAt) ||
    Number.isNaN(Date.parse(m.createdAt)) ||
    typeof m.dbFileName !== "string" ||
    m.dbFileName.length === 0 ||
    CONTROL_CHAR_RE.test(m.dbFileName) ||
    m.dbFileName.includes("/") ||
    m.dbFileName.includes("\\") ||
    typeof m.dbBytes !== "number" ||
    !Number.isSafeInteger(m.dbBytes) ||
    m.dbBytes <= 0 ||
    typeof m.dbSha256 !== "string" ||
    !/^[a-f0-9]{64}$/.test(m.dbSha256) ||
    m.integrityCheck !== "ok"
  ) {
    throw new BackupError(
      "BACKUP_MANIFEST_INVALID",
      `Backup manifest "${manifestPath}" has missing or invalid required fields.`,
    );
  }
  const scopes: BackupScopeSummary[] = [];
  for (const item of m.scopes) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new BackupError(
        "BACKUP_MANIFEST_INVALID",
        `Backup manifest "${manifestPath}" has invalid scope entries.`,
      );
    }
    const scopeId = (item as Record<string, unknown>).scopeId;
    const gitRef = (item as Record<string, unknown>).gitRef;
    if (
      typeof scopeId !== "string" ||
      scopeId.length === 0 ||
      CONTROL_CHAR_RE.test(scopeId) ||
      typeof gitRef !== "string" ||
      gitRef.length === 0 ||
      CONTROL_CHAR_RE.test(gitRef)
    ) {
      throw new BackupError(
        "BACKUP_MANIFEST_INVALID",
        `Backup manifest "${manifestPath}" has invalid scope entries.`,
      );
    }
    scopes.push({ scopeId, gitRef });
  }
  return {
    formatVersion: m.formatVersion,
    acVersion: m.acVersion,
    projectId: m.projectId,
    slug: m.slug,
    schemaVersion: m.schemaVersion,
    scopeCount: m.scopeCount,
    scopes,
    createdAt: m.createdAt,
    dbFileName: m.dbFileName,
    dbBytes: m.dbBytes,
    dbSha256: m.dbSha256,
    integrityCheck: "ok",
  };
}

export function verifyProjectBackup(
  options: VerifyProjectBackupOptions,
): VerifyProjectBackupResult {
  assertSafePathInput(options.backupPath, "backup path");
  if (options.cwd !== undefined) {
    assertSafePathInput(options.cwd, "--cwd");
  }
  if (options.homeDir !== undefined) {
    assertSafePathInput(options.homeDir, "--home");
  }
  const cwd = resolve(options.cwd ?? process.cwd());
  // Validate cwd resolves to an existing directory (rejects missing paths, files, and broken/file symlinks; closes R2-H5 / R3-L6).
  let cwdStat;
  try {
    cwdStat = statSync(cwd);
  } catch {
    throw new BackupError("BACKUP_UNSAFE_PATH", `Target working directory "${cwd}" does not exist or is unreadable.`);
  }
  if (!cwdStat.isDirectory()) {
    throw new BackupError("BACKUP_UNSAFE_PATH", `Target working directory "${cwd}" is not a directory.`);
  }

  const absBackupPath = isAbsolute(options.backupPath)
    ? resolve(options.backupPath)
    : resolve(cwd, options.backupPath);
  assertNoSymlinkPathPrefix(absBackupPath);

  let dbStat;
  try {
    dbStat = lstatSync(absBackupPath);
  } catch {
    throw new BackupError(
      "BACKUP_SOURCE_MISSING",
      `Backup file does not exist at "${absBackupPath}".`,
    );
  }
  if (!dbStat.isFile() || dbStat.isSymbolicLink()) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Backup target "${absBackupPath}" is not a regular file.`,
    );
  }

  const assertNoSidecars = () => {
    for (const suffix of ["-wal", "-shm", "-journal"]) {
      if (existsSync(`${absBackupPath}${suffix}`)) {
        throw new BackupError(
          "BACKUP_INTEGRITY_FAILED",
          `Backup snapshot "${absBackupPath}" has unexpected SQLite sidecar "${suffix}"; expected a self-contained single-file snapshot.`,
        );
      }
    }
  };
  assertNoSidecars();

  const manifestPath =
    options.manifestPath !== undefined
      ? (() => {
          assertSafePathInput(options.manifestPath, "--manifest");
          return isAbsolute(options.manifestPath)
            ? resolve(options.manifestPath)
            : resolve(cwd, options.manifestPath);
        })()
      : `${absBackupPath}.manifest.json`;

  assertNoSymlinkPathPrefix(manifestPath);
  let manifestRaw: string;
  try {
    manifestRaw = readSmallRegularFileNoFollow(manifestPath, MAX_BACKUP_MANIFEST_BYTES);
  } catch {
    throw new BackupError(
      "BACKUP_MANIFEST_INVALID",
      `Backup manifest not found, unsafe, or exceeds size limit at "${manifestPath}".`,
    );
  }

  const manifest = parseManifestStrict(manifestRaw, manifestPath);
  const hashed = sha256FileStreaming(absBackupPath, manifest.dbBytes);
  if (hashed.sha256 !== manifest.dbSha256 || hashed.bytes !== manifest.dbBytes) {
    throw new BackupError(
      "BACKUP_SHA256_MISMATCH",
      `Backup digest/size mismatch for "${absBackupPath}" (expected ${manifest.dbSha256}/${manifest.dbBytes}B, got ${hashed.sha256}/${hashed.bytes}B).`,
    );
  }
  if (manifest.dbFileName !== basename(absBackupPath)) {
    throw new BackupError(
      "BACKUP_MANIFEST_INVALID",
      `Backup filename "${basename(absBackupPath)}" does not match manifest dbFileName "${manifest.dbFileName}".`,
    );
  }

  const inspected = inspectSqliteSnapshot(absBackupPath);
  assertNoSidecars();
  const afterStat = lstatSync(absBackupPath);
  if (
    afterStat.dev !== hashed.dev ||
    afterStat.ino !== hashed.ino ||
    afterStat.size !== hashed.bytes ||
    afterStat.mtimeMs !== hashed.mtimeMs
  ) {
    throw new BackupError(
      "BACKUP_INTEGRITY_FAILED",
      `Backup file "${absBackupPath}" changed concurrently during verification.`,
    );
  }

  if (inspected.schemaVersion !== manifest.schemaVersion) {
    throw new BackupError(
      "BACKUP_INTEGRITY_FAILED",
      `Backup schema version mismatch (manifest=${manifest.schemaVersion}, db=${inspected.schemaVersion}).`,
    );
  }
  const projectRow = inspected.projects.find((p) => p.projectId === manifest.projectId);
  if (!projectRow) {
    throw new BackupError(
      "BACKUP_PROJECT_MISMATCH",
      `Backup SQLite database does not contain manifest project_id "${manifest.projectId}".`,
    );
  }
  if (projectRow.slug !== manifest.slug) {
    throw new BackupError(
      "BACKUP_MANIFEST_INVALID",
      `Backup manifest slug "${manifest.slug}" does not match DB slug "${projectRow.slug}".`,
    );
  }

  const actualScopes = inspected.scopesByProject.get(manifest.projectId) ?? [];
  const actualScopeSig = actualScopes.map((s) => JSON.stringify([s.scopeId, s.gitRef])).sort();
  const manifestScopeSig = manifest.scopes.map((s) => JSON.stringify([s.scopeId, s.gitRef])).sort();
  if (
    actualScopeSig.length !== manifestScopeSig.length ||
    actualScopeSig.some((val, i) => val !== manifestScopeSig[i])
  ) {
    throw new BackupError(
      "BACKUP_MANIFEST_INVALID",
      `Backup manifest scopes do not match scopes recorded inside SQLite database.`,
    );
  }

  let expectedProjectId = options.expectedProjectId;
  let boundState: BackupVerifyBoundState = expectedProjectId !== undefined ? "bound" : "standalone";

  if (expectedProjectId === undefined) {
    let gitCtx: ReturnType<typeof resolveGitContext> | null = null;
    try {
      gitCtx = resolveGitContext(cwd);
    } catch (error) {
      if (!(error instanceof NotAGitRepositoryError)) {
        throw error;
      }
      // Refuse degrading to standalone if ANY ancestor contains a `.git` marker (including a broken gitfile),
      // bare Git repo markers, or `.agentcarry/project.toml` (closes R2-H5 broken-repo bypass).
      let ancestorCur = resolveCanonicalPath(cwd);
      while (true) {
        let hasBrokenGitMarker = false;
        try {
          lstatSync(join(ancestorCur, ".git"));
          hasBrokenGitMarker = true;
        } catch (stErr) {
          const stCode = (stErr as NodeJS.ErrnoException | undefined)?.code;
          if (stCode !== "ENOENT" && stCode !== "ENOTDIR") {
            throw new BackupError(
              "BACKUP_FAILED",
              `Cannot inspect Git marker at "${ancestorCur}": ${(stErr as Error).message}`,
            );
          }
        }
        const hasManifestMarker = existsSync(join(ancestorCur, ".agentcarry", "project.toml"));
        const hasBareMarker =
          existsSync(join(ancestorCur, "HEAD")) &&
          existsSync(join(ancestorCur, "objects")) &&
          existsSync(join(ancestorCur, "refs"));
        if (hasBrokenGitMarker || hasManifestMarker || hasBareMarker) {
          throw new BackupError(
            "BACKUP_FAILED",
            `Repository metadata or broken .git marker detected under "${ancestorCur}", but Git context resolution failed; refusing standalone fallback.`,
          );
        }
        const parent = dirname(ancestorCur);
        if (parent === ancestorCur) {
          break;
        }
        ancestorCur = parent;
      }

      // Verify git itself executed cleanly and explicitly reported clean non-repository traversal (closes R2-H5).
      const gitProbe = spawnSync("git", ["-c", "core.fsmonitor=false", "rev-parse", "--git-dir"], {
        cwd,
        shell: false,
        encoding: "utf8",
        timeout: 5000,
        env: { ...buildSanitizedGitEnv(), LC_ALL: "C", LANG: "C" },
      });
      if (gitProbe.error) {
        throw new BackupError(
          "BACKUP_FAILED",
          `Cannot determine Git repository state for "${cwd}": ${gitProbe.error.message}`,
        );
      }
      const stderrText = typeof gitProbe.stderr === "string" ? gitProbe.stderr : "";
      if (gitProbe.status !== 128 || !/not a git repository \(or any/i.test(stderrText)) {
        throw new BackupError(
          "BACKUP_FAILED",
          `Unexpected Git probe failure (exit ${String(gitProbe.status)}) while verifying "${cwd}".`,
        );
      }
      boundState = "standalone";
    }

    if (gitCtx) {
      try {
        const bound = resolveBoundScope({
          cwd,
          ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
        });
        expectedProjectId = bound.projectId;
        boundState = "bound";
      } catch (error) {
        if (error instanceof ScopeNotInitializedError) {
          // Disaster-recovery path (fresh clone with tracked .agentcarry/project.toml and no state.db yet,
          // or uninitialized repo): still verify manifest project_id if tracked (closes R2-M1 & R2-H5).
          const trackedManifest = readExistingManifest(gitCtx.worktreePath);
          if (trackedManifest) {
            expectedProjectId = trackedManifest.manifest.projectId;
            boundState = "manifest_only_not_initialized";
          } else {
            boundState = "repo_uninitialized";
          }
        } else {
          throw error;
        }
      }
    }
  }

  let projectMatched: boolean | null = null;
  if (expectedProjectId !== undefined) {
    if (manifest.projectId !== expectedProjectId) {
      throw new BackupError(
        "BACKUP_PROJECT_MISMATCH",
        `Backup belongs to project "${manifest.projectId}", which does not match current repository project "${expectedProjectId}".`,
      );
    }
    projectMatched = true;
  }

  return {
    valid: true,
    backupPath: absBackupPath,
    manifestPath,
    manifest,
    actualSchemaVersion: inspected.schemaVersion,
    projectMatched,
    boundState,
  };
}

const DEFAULT_BACKUP_LIST_LIMIT = 20;
const MAX_BACKUP_LIST_LIMIT = 200;
const MAX_BACKUP_LIST_SCAN_ENTRIES = 512;

export function listProjectBackups(options: ListProjectBackupsOptions = {}): ListProjectBackupsResult {
  const limit = options.limit ?? DEFAULT_BACKUP_LIST_LIMIT;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_BACKUP_LIST_LIMIT) {
    throw new BackupError(
      "BACKUP_UNSAFE_PATH",
      `Invalid backup list limit "${String(options.limit)}": expected an integer in 1..${MAX_BACKUP_LIST_LIMIT}.`,
    );
  }
  const cwd = resolve(options.cwd ?? process.cwd());
  // Strictly read-only: validate manifest + local non-cloned instance binding without opening
  // state.db, so listing never creates/mutates WAL/SHM sidecars and works on read-only state dirs.
  const bound = resolveLocalProjectBinding({
    cwd,
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });
  const acHome = resolveAgentCarryHome(options.homeDir);
  const backupsRoot = join(acHome, "backups");
  const backupDir = join(backupsRoot, bound.projectId);

  // Strictly read-only: reject symlinked ancestors or backup directories; return empty when absent.
  for (const dirPath of [backupsRoot, backupDir]) {
    let lst: ReturnType<typeof lstatSync>;
    try {
      lst = lstatSync(dirPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") {
        return {
          projectId: bound.projectId,
          slug: bound.slug,
          backupDir,
          totalCount: 0,
          entries: [],
          truncated: false,
        };
      }
      throw new BackupError(
        "BACKUP_UNSAFE_PATH",
        `Cannot safely inspect backup directory "${dirPath}": ${(error as Error).message}`,
      );
    }
    if (lst.isSymbolicLink() || !lst.isDirectory()) {
      throw new BackupError(
        "BACKUP_UNSAFE_PATH",
        `Refusing to read symlinked or non-directory backup path "${dirPath}".`,
      );
    }
  }

  const collected: Array<{ readonly mtimeMs: number; readonly entry: BackupSnapshotEntry }> = [];
  let truncated = false;
  let dirHandle: ReturnType<typeof opendirSync> | null = null;
  try {
    dirHandle = opendirSync(backupDir);
    let scanned = 0;
    let dirent = dirHandle.readSync();
    while (dirent !== null) {
      scanned += 1;
      if (scanned > MAX_BACKUP_LIST_SCAN_ENTRIES) {
        truncated = true;
        break;
      }
      if (dirent.name.endsWith(".db") && !CONTROL_CHAR_RE.test(dirent.name)) {
        const dbPath = join(backupDir, dirent.name);
        const manifestPath = `${dbPath}.manifest.json`;
        try {
          const dbLst = lstatSync(dbPath);
          const mfLst = lstatSync(manifestPath);
          if (
            dbLst.isFile() &&
            !dbLst.isSymbolicLink() &&
            mfLst.isFile() &&
            !mfLst.isSymbolicLink()
          ) {
            let manifestValid = false;
            let createdAt: string | null = null;
            let schemaVersion: number | null = null;
            let scopeCount: number | null = null;
            try {
              const rawManifest = readSmallRegularFileNoFollow(manifestPath, MAX_BACKUP_MANIFEST_BYTES);
              const parsed = parseManifestStrict(rawManifest, manifestPath);
              if (parsed.projectId === bound.projectId && parsed.dbFileName === dirent.name) {
                manifestValid = true;
                createdAt = parsed.createdAt;
                schemaVersion = parsed.schemaVersion;
                scopeCount = parsed.scopeCount;
              }
            } catch {
              manifestValid = false;
            }
            collected.push({
              mtimeMs: dbLst.mtimeMs,
              entry: {
                fileName: dirent.name,
                backupPath: dbPath,
                manifestPath,
                dbBytes: dbLst.size,
                mtimeIso: new Date(dbLst.mtimeMs).toISOString(),
                manifestValid,
                createdAt,
                schemaVersion,
                scopeCount,
              },
            });
          }
        } catch {
          // Skip unpaired, symlinked, or unreadable entries without failing the whole listing.
        }
      }
      dirent = dirHandle.readSync();
    }
  } finally {
    try {
      dirHandle?.closeSync();
    } catch {
      // Ignore close error.
    }
  }

  collected.sort((a, b) => {
    if (b.mtimeMs !== a.mtimeMs) return b.mtimeMs - a.mtimeMs;
    return b.entry.fileName.localeCompare(a.entry.fileName);
  });

  return {
    projectId: bound.projectId,
    slug: bound.slug,
    backupDir,
    totalCount: collected.length,
    entries: collected.slice(0, limit).map((item) => item.entry),
    truncated,
  };
}
