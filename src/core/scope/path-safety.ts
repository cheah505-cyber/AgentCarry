import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

export class PathEscapeError extends Error {
  readonly code = "PATH_ESCAPE";

  constructor(message: string) {
    super(message);
    this.name = "PathEscapeError";
  }
}

export class UnsafeFileError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "UnsafeFileError";
    this.code = code;
  }
}

function isRelativeEscape(rel: string): boolean {
  return (
    rel === ".." ||
    rel.startsWith(`..${sep}`) ||
    rel.startsWith("../") ||
    isAbsolute(rel)
  );
}

/**
 * Resolves the canonical real path of an existing path, or resolves the nearest
 * existing ancestor and appends the remaining non-existent segments.
 */
export function resolveCanonicalPath(targetPath: string): string {
  const abs = resolve(targetPath);
  if (existsSync(abs)) {
    return realpathSync.native(abs);
  }

  const missingSegments: string[] = [];
  let cursor = abs;
  while (!existsSync(cursor)) {
    const parent = dirname(cursor);
    if (parent === cursor) {
      return abs;
    }
    missingSegments.unshift(cursor.slice(parent.length).replace(/^[/\\]+/, ""));
    cursor = parent;
  }

  const canonicalAncestor = realpathSync.native(cursor);
  return resolve(canonicalAncestor, ...missingSegments);
}

/**
 * Directory-boundary safe containment check:
 * avoids both prefix collisions (/repo/app vs /repo/app2) and dot-prefixed
 * legitimate names (such as `..cache`).
 */
export function isPathInsideRoot(candidateCanonicalPath: string, rootCanonicalPath: string): boolean {
  const rel = relative(rootCanonicalPath, candidateCanonicalPath);
  return rel === "" || !isRelativeEscape(rel);
}

/**
 * Ensures `candidatePath` stays strictly inside `rootCanonicalPath` after symlink resolution.
 */
export function assertPathWithinRoot(rootCanonicalPath: string, candidatePath: string): string {
  const canonicalRoot = resolveCanonicalPath(rootCanonicalPath);
  const canonicalCandidate = resolveCanonicalPath(candidatePath);
  if (!isPathInsideRoot(canonicalCandidate, canonicalRoot)) {
    throw new PathEscapeError(
      `Path "${candidatePath}" resolves to "${canonicalCandidate}", outside root "${canonicalRoot}"`,
    );
  }
  return canonicalCandidate;
}

/**
 * Rejects any symlink along the relative path from `rootCanonicalPath` to `targetPath`
 * (used for security-sensitive control files and managed storage subdirectories).
 */
export function assertNoSymlinkSegments(rootCanonicalPath: string, targetPath: string): string {
  const canonicalRoot = resolveCanonicalPath(rootCanonicalPath);
  const absTarget = resolve(canonicalRoot, targetPath);
  const rel = relative(canonicalRoot, absTarget);
  if (isRelativeEscape(rel)) {
    throw new PathEscapeError(`Target "${targetPath}" escapes root "${canonicalRoot}"`);
  }

  const segments = rel === "" ? [] : rel.split(sep).filter(Boolean);
  let cursor = canonicalRoot;
  for (const segment of segments) {
    cursor = resolve(cursor, segment);
    if (!existsSync(cursor)) {
      break;
    }
    const stat = lstatSync(cursor);
    if (stat.isSymbolicLink()) {
      throw new PathEscapeError(
        `Symlink segment is not allowed for managed path: "${cursor}"`,
      );
    }
  }

  return assertPathWithinRoot(canonicalRoot, absTarget);
}

function splitSafeRelativeTarget(relativeTarget: string): readonly string[] {
  if (!relativeTarget || isAbsolute(relativeTarget)) {
    throw new PathEscapeError(`Relative target must be non-empty and relative: "${relativeTarget}"`);
  }
  const normalized = relativeTarget.replaceAll("\\", "/");
  const rawSegments = normalized.split("/").filter((s) => s.length > 0 && s !== ".");
  if (rawSegments.length === 0) {
    throw new PathEscapeError(`Relative target resolved to empty path: "${relativeTarget}"`);
  }
  for (const seg of rawSegments) {
    if (seg === "..") {
      throw new PathEscapeError(`Parent traversal is forbidden in target "${relativeTarget}"`);
    }
  }
  return rawSegments;
}

function openNonBlockingNoFollow(filePath: string): number {
  if (typeof constants.O_NOFOLLOW !== "number") {
    try {
      if (lstatSync(filePath).isSymbolicLink()) {
        throw new PathEscapeError(`Refusing to follow symbolic link while reading "${filePath}"`);
      }
    } catch (error) {
      if (error instanceof PathEscapeError) {
        throw error;
      }
      // Let openSync below report ENOENT or other OS errors consistently.
    }
  }

  const flags =
    constants.O_RDONLY |
    (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0) |
    (typeof constants.O_NONBLOCK === "number" ? constants.O_NONBLOCK : 0);

  try {
    return openSync(filePath, flags);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ELOOP") {
      throw new PathEscapeError(`Refusing to follow symbolic link while reading "${filePath}"`);
    }
    throw error;
  }
}

function openDirectoryNoFollow(dirPath: string): number {
  const flags =
    constants.O_RDONLY |
    (typeof constants.O_DIRECTORY === "number" ? constants.O_DIRECTORY : 0) |
    (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);

  try {
    return openSync(dirPath, flags);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException)?.code;
    if (code === "ELOOP") {
      throw new PathEscapeError(`Refusing to traverse symlink directory "${dirPath}"`);
    }
    if (code === "ENOTDIR") {
      try {
        if (lstatSync(dirPath).isSymbolicLink()) {
          throw new PathEscapeError(`Refusing to traverse symlink directory "${dirPath}"`);
        }
      } catch (statError) {
        if (statError instanceof PathEscapeError) {
          throw statError;
        }
      }
      throw new UnsafeFileError("INVALID_FILE_TYPE", `Expected a directory at "${dirPath}"`);
    }
    throw error;
  }
}

function supportsProcSelfFd(): boolean {
  return process.platform === "linux" && existsSync("/proc/self/fd");
}

/**
 * Walks from `authorizedRootPath` (never re-canonicalizing the root!) down
 * `dirSegments` using kernel-pinned `/proc/self/fd/<fd>` descriptors on Linux.
 * Rejects root replacement, ancestor replacement, or child symlink swaps.
 */
function openPinnedDirectoryOnLinux(
  authorizedRootPath: string,
  dirSegments: readonly string[],
  options: { readonly createIfMissing?: boolean; readonly dirMode?: number } = {},
): { readonly dirFd: number; readonly expectedDirPath: string } {
  if (!isAbsolute(authorizedRootPath)) {
    throw new PathEscapeError(`Authorized root must be absolute: "${authorizedRootPath}"`);
  }

  let curFd = openDirectoryNoFollow(authorizedRootPath);
  let expectedDirPath = authorizedRootPath;
  try {
    const rootActual = realpathSync.native(`/proc/self/fd/${curFd}`);
    if (rootActual !== authorizedRootPath) {
      throw new PathEscapeError(
        `Authorized root "${authorizedRootPath}" resolved to "${rootActual}" (possible root/ancestor replacement)`,
      );
    }

    for (const seg of dirSegments) {
      const nextExpected = join(expectedDirPath, seg);
      const viaFdPath = `/proc/self/fd/${curFd}/${seg}`;

      if (options.createIfMissing) {
        try {
          mkdirSync(viaFdPath, { mode: options.dirMode ?? 0o755 });
        } catch (error) {
          if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") {
            throw error;
          }
        }
      }

      const nextFd = openDirectoryNoFollow(viaFdPath);
      closeSync(curFd);
      curFd = nextFd;
      expectedDirPath = nextExpected;

      const actualDir = realpathSync.native(`/proc/self/fd/${curFd}`);
      if (actualDir !== expectedDirPath || !isPathInsideRoot(actualDir, authorizedRootPath)) {
        throw new PathEscapeError(
          `Directory "${expectedDirPath}" resolved to "${actualDir}", escaping "${authorizedRootPath}"`,
        );
      }
    }

    return { dirFd: curFd, expectedDirPath };
  } catch (error) {
    try {
      closeSync(curFd);
    } catch {
      // Preserve original error.
    }
    throw error;
  }
}

export interface RegularFileReadResult {
  readonly bytes: Buffer;
  readonly contentSha256: string;
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mode: number;
}

export interface RegularFileHashResult {
  readonly contentSha256: string;
  readonly dev: number;
  readonly ino: number;
  readonly size: number;
  readonly mode: number;
}

function hashBoundedBytesFromFd(
  fd: number,
  filePath: string,
  maxBytes: number,
  options: {
    readonly allowEmpty?: boolean;
    readonly scratch?: Buffer;
    readonly deadlineMs?: number;
    readonly onAfterBeforeStatForTest?: () => void;
  } = {},
): RegularFileHashResult {
  if (options.deadlineMs !== undefined && performance.now() >= options.deadlineMs) {
    throw new UnsafeFileError(
      "DEADLINE_EXCEEDED",
      `Hashing "${filePath}" exceeded snapshot time budget`,
    );
  }
  const statBefore = fstatSync(fd, { bigint: true });
  if (!statBefore.isFile()) {
    throw new UnsafeFileError("INVALID_FILE_TYPE", `Expected a regular file at "${filePath}"`);
  }
  if (!options.allowEmpty && statBefore.size === 0n) {
    throw new UnsafeFileError("EMPTY_FILE", `File is empty: "${filePath}"`);
  }
  if (statBefore.size > BigInt(maxBytes)) {
    throw new UnsafeFileError(
      "FILE_TOO_LARGE",
      `File "${filePath}" exceeds ${maxBytes} bytes (size=${statBefore.size})`,
    );
  }
  if (options.onAfterBeforeStatForTest) {
    options.onAfterBeforeStatForTest();
  }

  const scratch =
    options.scratch && options.scratch.length > 0
      ? options.scratch
      : Buffer.allocUnsafe(64 * 1024);
  const hash = createHash("sha256");
  let totalRead = 0;

  while (true) {
    if (options.deadlineMs !== undefined && performance.now() >= options.deadlineMs) {
      throw new UnsafeFileError(
        "DEADLINE_EXCEEDED",
        `Hashing "${filePath}" exceeded snapshot time budget`,
      );
    }
    const remainingAllowed = maxBytes - totalRead + 1;
    const toRead = Math.min(scratch.length, remainingAllowed);
    const bytesRead = readSync(fd, scratch, 0, toRead, null);
    if (bytesRead === 0) {
      break;
    }
    totalRead += bytesRead;
    if (totalRead > maxBytes) {
      throw new UnsafeFileError(
        "FILE_TOO_LARGE",
        `File "${filePath}" exceeded ${maxBytes} bytes while reading`,
      );
    }
    hash.update(scratch.subarray(0, bytesRead));
  }

  if (!options.allowEmpty && totalRead === 0) {
    throw new UnsafeFileError("EMPTY_FILE", `File is empty: "${filePath}"`);
  }

  const statAfter = fstatSync(fd, { bigint: true });
  if (
    !statAfter.isFile() ||
    statAfter.dev !== statBefore.dev ||
    statAfter.ino !== statBefore.ino ||
    statAfter.size !== BigInt(totalRead) ||
    statAfter.mtimeNs !== statBefore.mtimeNs ||
    statAfter.ctimeNs !== statBefore.ctimeNs
  ) {
    throw new UnsafeFileError(
      "FILE_MUTATED_DURING_READ",
      `File "${filePath}" changed while hashing`,
    );
  }

  return {
    contentSha256: hash.digest("hex"),
    dev: Number(statBefore.dev),
    ino: Number(statBefore.ino),
    size: totalRead,
    mode: Number(statBefore.mode & 0o777n),
  };
}

function readBoundedBytesFromFd(
  fd: number,
  filePath: string,
  maxBytes: number,
  options: { readonly allowEmpty?: boolean } = {},
): RegularFileReadResult {
  const stat = fstatSync(fd);
  if (!stat.isFile()) {
    throw new UnsafeFileError("INVALID_FILE_TYPE", `Expected a regular file at "${filePath}"`);
  }
  if (!options.allowEmpty && stat.size === 0) {
    throw new UnsafeFileError("EMPTY_FILE", `File is empty: "${filePath}"`);
  }
  if (stat.size > maxBytes) {
    throw new UnsafeFileError(
      "FILE_TOO_LARGE",
      `File "${filePath}" exceeds ${maxBytes} bytes (size=${stat.size})`,
    );
  }

  const buffer = Buffer.alloc(maxBytes + 1);
  let offset = 0;
  while (offset < buffer.length) {
    const bytesRead = readSync(fd, buffer, offset, buffer.length - offset, null);
    if (bytesRead === 0) {
      break;
    }
    offset += bytesRead;
  }

  if (offset > maxBytes) {
    throw new UnsafeFileError(
      "FILE_TOO_LARGE",
      `File "${filePath}" exceeded ${maxBytes} bytes while reading`,
    );
  }
  if (!options.allowEmpty && offset === 0) {
    throw new UnsafeFileError("EMPTY_FILE", `File is empty: "${filePath}"`);
  }

  const bytes = Buffer.from(buffer.subarray(0, offset));
  const contentSha256 = createHash("sha256").update(bytes).digest("hex");
  return {
    bytes,
    contentSha256,
    dev: Number(stat.dev),
    ino: Number(stat.ino),
    size: offset,
    mode: stat.mode & 0o777,
  };
}

function readBoundedFromFd(
  fd: number,
  filePath: string,
  maxBytes: number,
  options: { readonly allowEmpty?: boolean } = {},
): string {
  return readBoundedBytesFromFd(fd, filePath, maxBytes, options).bytes.toString("utf8");
}

/**
 * Safely opens and reads a bounded regular UTF-8 file using O_NOFOLLOW | O_NONBLOCK
 * so FIFOs never hang and symlinks are rejected at open() time.
 */
export function readSmallRegularFileNoFollow(
  filePath: string,
  maxBytes: number,
  options: { readonly allowEmpty?: boolean } = {},
): string {
  const fd = openNonBlockingNoFollow(filePath);
  try {
    return readBoundedFromFd(fd, filePath, maxBytes, options);
  } finally {
    closeSync(fd);
  }
}

/**
 * Safely reads a bounded regular file under an already-authorized canonical root
 * without re-canonicalizing the root. On Linux, pins every directory segment via
 * `/proc/self/fd/<fd>` (blocking root replacement, ancestor swap, symlink swap, and FIFO hangs).
 */
/**
 * Safely reads raw bytes plus inode metadata of a bounded regular file under an
 * already-authorized canonical root (blocks symlinks, root swaps, and FIFO hangs).
 */
export function readSmallRegularBytesUnderRoot(
  authorizedRootPath: string,
  relativeTarget: string,
  maxBytes: number,
  options: {
    readonly allowEmpty?: boolean;
    /** Optional hook used strictly by white-box TOCTOU tests between pre-check and open. */
    readonly onBeforeOpenForTest?: () => void;
  } = {},
): RegularFileReadResult {
  if (!isAbsolute(authorizedRootPath)) {
    throw new PathEscapeError(`Authorized root must be absolute: "${authorizedRootPath}"`);
  }
  const segments = splitSafeRelativeTarget(relativeTarget);
  const dirSegments = segments.slice(0, -1);
  const fileName = segments[segments.length - 1]!;
  const expectedPath = join(authorizedRootPath, ...segments);

  if (options.onBeforeOpenForTest) {
    options.onBeforeOpenForTest();
  }

  if (supportsProcSelfFd()) {
    const { dirFd } = openPinnedDirectoryOnLinux(authorizedRootPath, dirSegments);
    try {
      const fd = openNonBlockingNoFollow(`/proc/self/fd/${dirFd}/${fileName}`);
      try {
        const openedCanonicalPath = realpathSync.native(`/proc/self/fd/${fd}`);
        if (
          openedCanonicalPath !== expectedPath ||
          !isPathInsideRoot(openedCanonicalPath, authorizedRootPath)
        ) {
          throw new PathEscapeError(
            `Opened descriptor resolved to "${openedCanonicalPath}", escaping "${expectedPath}"`,
          );
        }
        return readBoundedBytesFromFd(fd, expectedPath, maxBytes, options);
      } finally {
        closeSync(fd);
      }
    } finally {
      closeSync(dirFd);
    }
  }

  // Portable fallback for non-Linux platforms without `/proc/self/fd`.
  if (lstatSync(authorizedRootPath).isSymbolicLink()) {
    throw new PathEscapeError(
      `Refusing to read through symlinked authorized root "${authorizedRootPath}"`,
    );
  }
  assertNoSymlinkSegments(authorizedRootPath, relativeTarget);
  const fd = openNonBlockingNoFollow(expectedPath);
  try {
    const fdStat = fstatSync(fd);
    if (lstatSync(authorizedRootPath).isSymbolicLink()) {
      throw new PathEscapeError(
        `Authorized root "${authorizedRootPath}" was swapped to a symlink during open`,
      );
    }
    assertNoSymlinkSegments(authorizedRootPath, relativeTarget);
    const pathStat = lstatSync(expectedPath);
    if (pathStat.dev !== fdStat.dev || pathStat.ino !== fdStat.ino) {
      throw new PathEscapeError(
        `Path "${expectedPath}" changed inode during open (possible ancestor swap)`,
      );
    }
    return readBoundedBytesFromFd(fd, expectedPath, maxBytes, options);
  } finally {
    closeSync(fd);
  }
}

export function hashRegularFileUnderRoot(
  authorizedRootPath: string,
  relativeTarget: string,
  maxBytes: number,
  options: {
    readonly allowEmpty?: boolean;
    readonly scratch?: Buffer;
    readonly deadlineMs?: number;
    /** Optional hook used strictly by white-box TOCTOU tests between pre-check and open. */
    readonly onBeforeOpenForTest?: () => void;
    /** Optional hook used strictly by white-box tests after pre-read fstat and before read loop. */
    readonly onAfterBeforeStatForTest?: () => void;
  } = {},
): RegularFileHashResult {
  if (options.deadlineMs !== undefined && performance.now() >= options.deadlineMs) {
    throw new UnsafeFileError(
      "DEADLINE_EXCEEDED",
      `Hashing "${relativeTarget}" exceeded snapshot time budget`,
    );
  }
  if (!isAbsolute(authorizedRootPath)) {
    throw new PathEscapeError(`Authorized root must be absolute: "${authorizedRootPath}"`);
  }
  const segments = splitSafeRelativeTarget(relativeTarget);
  const dirSegments = segments.slice(0, -1);
  const fileName = segments[segments.length - 1]!;
  const expectedPath = join(authorizedRootPath, ...segments);

  if (options.onBeforeOpenForTest) {
    options.onBeforeOpenForTest();
  }

  if (supportsProcSelfFd()) {
    const { dirFd } = openPinnedDirectoryOnLinux(authorizedRootPath, dirSegments);
    try {
      const fd = openNonBlockingNoFollow(`/proc/self/fd/${dirFd}/${fileName}`);
      try {
        const openedCanonicalPath = realpathSync.native(`/proc/self/fd/${fd}`);
        if (
          openedCanonicalPath !== expectedPath ||
          !isPathInsideRoot(openedCanonicalPath, authorizedRootPath)
        ) {
          throw new PathEscapeError(
            `Opened descriptor resolved to "${openedCanonicalPath}", escaping "${expectedPath}"`,
          );
        }
        return hashBoundedBytesFromFd(fd, expectedPath, maxBytes, options);
      } finally {
        closeSync(fd);
      }
    } finally {
      closeSync(dirFd);
    }
  }

  // Portable fallback for non-Linux platforms without `/proc/self/fd`.
  if (lstatSync(authorizedRootPath).isSymbolicLink()) {
    throw new PathEscapeError(
      `Refusing to read through symlinked authorized root "${authorizedRootPath}"`,
    );
  }
  assertNoSymlinkSegments(authorizedRootPath, relativeTarget);
  const fd = openNonBlockingNoFollow(expectedPath);
  try {
    const fdStat = fstatSync(fd);
    if (lstatSync(authorizedRootPath).isSymbolicLink()) {
      throw new PathEscapeError(
        `Authorized root "${authorizedRootPath}" was swapped to a symlink during open`,
      );
    }
    assertNoSymlinkSegments(authorizedRootPath, relativeTarget);
    const pathStat = lstatSync(expectedPath);
    if (pathStat.dev !== fdStat.dev || pathStat.ino !== fdStat.ino) {
      throw new PathEscapeError(
        `Path "${expectedPath}" changed inode during open (possible ancestor swap)`,
      );
    }
    return hashBoundedBytesFromFd(fd, expectedPath, maxBytes, options);
  } finally {
    closeSync(fd);
  }
}

export function readSmallRegularFileUnderRoot(
  authorizedRootPath: string,
  relativeTarget: string,
  maxBytes: number,
  options: {
    readonly allowEmpty?: boolean;
    /** Optional hook used strictly by white-box TOCTOU tests between pre-check and open. */
    readonly onBeforeOpenForTest?: () => void;
  } = {},
): string {
  return readSmallRegularBytesUnderRoot(
    authorizedRootPath,
    relativeTarget,
    maxBytes,
    options,
  ).bytes.toString("utf8");
}

export interface PublishedFileIdentity {
  readonly path: string;
  readonly dev: number;
  readonly ino: number;
  readonly contentSha256: string;
}

/**
 * Atomically publishes a new file under `authorizedRootPath` without overwriting
 * existing targets (`EEXIST` on collision) and returns the exact published file identity
 * `(dev, ino, contentSha256)` captured directly from the created file descriptor before
 * hard-link publication (eliminating post-publish re-read ownership races).
 */
export function publishFileExclusiveUnderRootWithIdentity(args: {
  readonly authorizedRootPath: string;
  readonly relativeTarget: string;
  readonly content: string;
  readonly fileMode?: number;
  readonly dirMode?: number;
  /** Optional hook used strictly by white-box TOCTOU tests right before directory/file ops. */
  readonly onBeforePublishForTest?: () => void;
}): PublishedFileIdentity {
  if (!isAbsolute(args.authorizedRootPath)) {
    throw new PathEscapeError(`Authorized root must be absolute: "${args.authorizedRootPath}"`);
  }
  const segments = splitSafeRelativeTarget(args.relativeTarget);
  const dirSegments = segments.slice(0, -1);
  const fileName = segments[segments.length - 1]!;
  const expectedPath = join(args.authorizedRootPath, ...segments);
  const tmpName = `.${fileName}.${process.pid}.${randomUUID()}.tmp`;
  const fileMode = args.fileMode ?? 0o644;
  const bytes = Buffer.from(args.content, "utf8");
  const contentSha256 = createHash("sha256").update(bytes).digest("hex");

  if (args.onBeforePublishForTest) {
    args.onBeforePublishForTest();
  }

  if (supportsProcSelfFd()) {
    const { dirFd } = openPinnedDirectoryOnLinux(args.authorizedRootPath, dirSegments, {
      createIfMissing: true,
      ...(args.dirMode !== undefined ? { dirMode: args.dirMode } : {}),
    });
    const tmpViaFd = `/proc/self/fd/${dirFd}/${tmpName}`;
    const targetViaFd = `/proc/self/fd/${dirFd}/${fileName}`;

    try {
      const writeFlags =
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_WRONLY |
        (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);

      const tmpFd = openSync(tmpViaFd, writeFlags, fileMode);
      let dev = 0;
      let ino = 0;
      try {
        try {
          const tmpActual = realpathSync.native(`/proc/self/fd/${tmpFd}`);
          if (!isPathInsideRoot(tmpActual, args.authorizedRootPath)) {
            throw new PathEscapeError(
              `Temporary publish file "${tmpActual}" escaped "${args.authorizedRootPath}"`,
            );
          }
          let offset = 0;
          while (offset < bytes.length) {
            offset += writeSync(tmpFd, bytes, offset, bytes.length - offset);
          }
          const st = fstatSync(tmpFd);
          dev = st.dev;
          ino = st.ino;
        } finally {
          closeSync(tmpFd);
        }

        linkSync(tmpViaFd, targetViaFd);
      } finally {
        try {
          unlinkSync(tmpViaFd);
        } catch {
          // Ignore temp cleanup errors.
        }
      }

      return { path: expectedPath, dev, ino, contentSha256 };
    } finally {
      closeSync(dirFd);
    }
  }

  // Portable fallback for non-Linux platforms without `/proc/self/fd`.
  if (lstatSync(args.authorizedRootPath).isSymbolicLink()) {
    throw new PathEscapeError(
      `Refusing to publish through symlinked authorized root "${args.authorizedRootPath}"`,
    );
  }
  const dirPath =
    dirSegments.length > 0
      ? assertNoSymlinkSegments(args.authorizedRootPath, join(...dirSegments))
      : args.authorizedRootPath;
  mkdirSync(dirPath, { recursive: true, mode: args.dirMode ?? 0o755 });
  const targetPath = assertNoSymlinkSegments(args.authorizedRootPath, args.relativeTarget);
  const tmpPath = join(dirPath, tmpName);
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  // Opening tmpPath with O_CREAT|O_EXCL guarantees we only ever unlink a temp file we created,
  // even if linkSync(tmpPath, targetPath) subsequently fails with EEXIST (closes M2-03/M-03).
  const tmpFd = openSync(
    tmpPath,
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | noFollow,
    fileMode,
  );
  let dev = 0;
  let ino = 0;
  try {
    try {
      let offset = 0;
      while (offset < bytes.length) {
        offset += writeSync(tmpFd, bytes, offset, bytes.length - offset);
      }
      const st = fstatSync(tmpFd);
      dev = st.dev;
      ino = st.ino;
    } finally {
      closeSync(tmpFd);
    }
    linkSync(tmpPath, targetPath);
  } finally {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup errors.
    }
  }
  return { path: targetPath, dev, ino, contentSha256 };
}

/**
 * Atomically publishes a new file under `authorizedRootPath` without overwriting
 * existing targets (`EEXIST` on collision). On Linux, all directory creation, temp
 * file writes, hard-link publication, and cleanup happen strictly through a
 * kernel-pinned `/proc/self/fd/<dirFd>` descriptor so neither root replacement
 * nor managed subdirectory replacement can redirect writes outside `authorizedRootPath`.
 */
export function publishFileExclusiveUnderRoot(args: {
  readonly authorizedRootPath: string;
  readonly relativeTarget: string;
  readonly content: string;
  readonly fileMode?: number;
  readonly dirMode?: number;
  /** Optional hook used strictly by white-box TOCTOU tests right before directory/file ops. */
  readonly onBeforePublishForTest?: () => void;
}): string {
  return publishFileExclusiveUnderRootWithIdentity(args).path;
}

/**
 * Atomically replaces an existing verified regular file under `authorizedRootPath`
 * only if its current `(dev, ino)` AND raw content SHA-256 still match the verified
 * snapshot (blocking both inode swaps and same-inode in-place editor saves).
 */
export function replaceExistingFileUnderRoot(args: {
  readonly authorizedRootPath: string;
  readonly relativeTarget: string;
  readonly content: string;
  readonly expectedDev: number;
  readonly expectedIno: number;
  readonly expectedContentSha256?: string;
  readonly maxCheckBytes?: number;
  readonly fileMode?: number;
  readonly onBeforeReplaceForTest?: () => void;
}): string {
  if (!isAbsolute(args.authorizedRootPath)) {
    throw new PathEscapeError(`Authorized root must be absolute: "${args.authorizedRootPath}"`);
  }
  const segments = splitSafeRelativeTarget(args.relativeTarget);
  const dirSegments = segments.slice(0, -1);
  const fileName = segments[segments.length - 1]!;
  const expectedPath = join(args.authorizedRootPath, ...segments);
  const tmpName = `.${fileName}.${process.pid}.${randomUUID()}.tmp`;
  const fileMode = args.fileMode ?? 0o644;
  const maxCheckBytes = args.maxCheckBytes ?? 1024 * 1024;

  const assertTargetUnchangedAtPath = (targetPathToCheck: string): void => {
    const fd = openNonBlockingNoFollow(targetPathToCheck);
    try {
      const latest = readBoundedBytesFromFd(fd, expectedPath, maxCheckBytes, { allowEmpty: true });
      if (latest.dev !== args.expectedDev || latest.ino !== args.expectedIno) {
        throw new UnsafeFileError(
          "TARGET_MODIFIED_CONCURRENTLY",
          `Target file "${expectedPath}" changed inode concurrently before replace`,
        );
      }
      if (
        args.expectedContentSha256 !== undefined &&
        latest.contentSha256 !== args.expectedContentSha256
      ) {
        throw new UnsafeFileError(
          "TARGET_MODIFIED_CONCURRENTLY",
          `Target file "${expectedPath}" was modified in place concurrently before replace`,
        );
      }
    } finally {
      closeSync(fd);
    }
  };

  if (args.onBeforeReplaceForTest) {
    args.onBeforeReplaceForTest();
  }

  if (supportsProcSelfFd()) {
    const { dirFd } = openPinnedDirectoryOnLinux(args.authorizedRootPath, dirSegments);
    const tmpViaFd = `/proc/self/fd/${dirFd}/${tmpName}`;
    const targetViaFd = `/proc/self/fd/${dirFd}/${fileName}`;

    try {
      assertTargetUnchangedAtPath(targetViaFd);

      const writeFlags =
        constants.O_CREAT |
        constants.O_EXCL |
        constants.O_WRONLY |
        (typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0);

      const tmpFd = openSync(tmpViaFd, writeFlags, fileMode);
      try {
        try {
          const tmpActual = realpathSync.native(`/proc/self/fd/${tmpFd}`);
          if (!isPathInsideRoot(tmpActual, args.authorizedRootPath)) {
            throw new PathEscapeError(
              `Temporary replace file "${tmpActual}" escaped "${args.authorizedRootPath}"`,
            );
          }
          const bytes = Buffer.from(args.content, "utf8");
          let offset = 0;
          while (offset < bytes.length) {
            offset += writeSync(tmpFd, bytes, offset, bytes.length - offset);
          }
          if (process.platform !== "win32") {
            fchmodSync(tmpFd, fileMode);
          }
        } finally {
          closeSync(tmpFd);
        }

        assertTargetUnchangedAtPath(targetViaFd);
        renameSync(tmpViaFd, targetViaFd);
      } catch (error) {
        try {
          unlinkSync(tmpViaFd);
        } catch {
          // Ignore temp cleanup errors.
        }
        throw error;
      }

      return expectedPath;
    } finally {
      closeSync(dirFd);
    }
  }

  // Portable fallback for non-Linux platforms without `/proc/self/fd`.
  if (lstatSync(args.authorizedRootPath).isSymbolicLink()) {
    throw new PathEscapeError(
      `Refusing to replace through symlinked authorized root "${args.authorizedRootPath}"`,
    );
  }
  const targetPath = assertNoSymlinkSegments(args.authorizedRootPath, args.relativeTarget);
  assertTargetUnchangedAtPath(targetPath);
  const dirPath = dirname(targetPath);
  const tmpPath = join(dirPath, tmpName);
  try {
    writeFileSync(tmpPath, args.content, { encoding: "utf8", mode: fileMode, flag: "wx" });
    assertTargetUnchangedAtPath(targetPath);
    renameSync(tmpPath, targetPath);
  } catch (error) {
    try {
      unlinkSync(tmpPath);
    } catch {
      // Ignore temp cleanup errors.
    }
    throw error;
  }
  return targetPath;
}

/**
 * Safely deletes an existing verified regular file under `authorizedRootPath` ONLY if its
 * current `(dev, ino)` and raw content SHA-256 still match the verified snapshot, using a
 * kernel-pinned directory descriptor on Linux (closes B-06 / L10).
 */
export function removeExistingFileUnderRoot(args: {
  readonly authorizedRootPath: string;
  readonly relativeTarget: string;
  readonly expectedDev: number;
  readonly expectedIno: number;
  readonly expectedContentSha256: string;
  readonly maxCheckBytes?: number;
}): string {
  if (!isAbsolute(args.authorizedRootPath)) {
    throw new PathEscapeError(`Authorized root must be absolute: "${args.authorizedRootPath}"`);
  }
  const segments = splitSafeRelativeTarget(args.relativeTarget);
  const dirSegments = segments.slice(0, -1);
  const fileName = segments[segments.length - 1]!;
  const expectedPath = join(args.authorizedRootPath, ...segments);
  const maxCheckBytes = args.maxCheckBytes ?? 1024 * 1024;

  const assertUnchanged = (targetPathToCheck: string): void => {
    const fd = openNonBlockingNoFollow(targetPathToCheck);
    try {
      const latest = readBoundedBytesFromFd(fd, expectedPath, maxCheckBytes, { allowEmpty: true });
      if (latest.dev !== args.expectedDev || latest.ino !== args.expectedIno) {
        throw new UnsafeFileError(
          "TARGET_MODIFIED_CONCURRENTLY",
          `Target file "${expectedPath}" changed inode concurrently before delete`,
        );
      }
      if (latest.contentSha256 !== args.expectedContentSha256) {
        throw new UnsafeFileError(
          "TARGET_MODIFIED_CONCURRENTLY",
          `Target file "${expectedPath}" was modified concurrently before delete`,
        );
      }
    } finally {
      closeSync(fd);
    }
  };

  if (supportsProcSelfFd()) {
    const { dirFd } = openPinnedDirectoryOnLinux(args.authorizedRootPath, dirSegments);
    const targetViaFd = `/proc/self/fd/${dirFd}/${fileName}`;
    try {
      assertUnchanged(targetViaFd);
      unlinkSync(targetViaFd);
      return expectedPath;
    } finally {
      closeSync(dirFd);
    }
  }

  if (lstatSync(args.authorizedRootPath).isSymbolicLink()) {
    throw new PathEscapeError(
      `Refusing to remove through symlinked authorized root "${args.authorizedRootPath}"`,
    );
  }
  const targetPath = assertNoSymlinkSegments(args.authorizedRootPath, args.relativeTarget);
  assertUnchanged(targetPath);
  unlinkSync(targetPath);
  return targetPath;
}
