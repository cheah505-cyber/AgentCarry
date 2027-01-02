import { existsSync, statSync } from "node:fs";
import { dirname, join, posix, resolve, win32 } from "node:path";
import { fileURLToPath } from "node:url";

import { compilePrimeWithDeltaFingerprint } from "../adapters/delta-reminder.js";
import {
  AgentCarryStore,
  NotAGitRepositoryError,
  ScopeNotInitializedError,
  openNodeSqliteAdapter,
  readExistingManifest,
  resolveBoundScope,
  resolveGitContext,
  type BoundScopeResolution,
  type HandoffRecord,
  type TaskRecord,
} from "../core/index.js";
import { collectChangedWorktreePaths } from "../core/scope/git-scope.js";
import { sanitizeTerminalInline, scanTextForSecrets } from "../security/index.js";

export const PI_STATIC_SECTION_KEY = "agentcarry_static";
export const PI_DYNAMIC_MESSAGE_TYPE = "agentcarry-context";
export const PI_UNBOUND_MESSAGE_TYPE = "agentcarry-unbound-notice";

export interface PiCliInvocation {
  readonly command: string;
  readonly argsPrefix: readonly string[];
  readonly display: string;
  readonly bundledFallback: boolean;
}

export interface ResolveCliInvocationOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform;
  readonly packageRoot?: string;
  readonly isExecutableFile?: (candidatePath: string) => boolean;
}

function defaultIsExecutableFile(candidatePath: string): boolean {
  try {
    const st = statSync(candidatePath);
    if (!st.isFile()) {
      return false;
    }
    if (process.platform === "win32") {
      return true;
    }
    return (st.mode & 0o111) !== 0;
  } catch {
    return false;
  }
}

function quoteDisplayArg(value: string): string {
  if (/^[A-Za-z0-9._/:=-]+$/.test(value)) {
    return value;
  }
  return `"${value.replaceAll("\\", "\\\\").replaceAll('"', '\\"')}"`;
}

export function resolvePackageRootFromModule(): string {
  // Compiled path: <pkg>/dist/pi/runtime.js -> package root is ../..
  const here = dirname(fileURLToPath(import.meta.url));
  return resolve(here, "..", "..");
}

/**
 * Resolves how AgentCarry CLI commands should be invoked from Pi.
 * When a user installs via `pi install npm:@agentcarry/cli` without a global `npm i -g`,
 * `ac` is not on `$PATH`, so we fall back cleanly to the bundled `dist/cli/index.js`.
 */
export function resolveCliInvocation(options: ResolveCliInvocationOptions = {}): PiCliInvocation {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const checkFile = options.isExecutableFile ?? defaultIsExecutableFile;
  const pathEnv = env.PATH ?? env.Path ?? "";
  const isWin = platform === "win32";
  const pathDelimiter = isWin ? ";" : ":";
  const joinPath = isWin ? win32.join : posix.join;
  const names = isWin ? ["ac.cmd", "ac.exe", "ac"] : ["ac"];

  for (const rawDir of pathEnv.split(pathDelimiter)) {
    const dir = rawDir.trim();
    if (!dir) {
      continue;
    }
    for (const name of names) {
      if (checkFile(joinPath(dir, name))) {
        return {
          command: "ac",
          argsPrefix: [],
          display: "ac",
          bundledFallback: false,
        };
      }
    }
  }

  const pkgRoot = options.packageRoot ?? resolvePackageRootFromModule();
  const bundledCli = join(pkgRoot, "dist", "cli", "index.js");
  if (existsSync(bundledCli)) {
    return {
      command: "node",
      argsPrefix: [bundledCli],
      display: `node ${quoteDisplayArg(bundledCli)}`,
      bundledFallback: true,
    };
  }

  return {
    command: "ac",
    argsPrefix: [],
    display: "ac",
    bundledFallback: false,
  };
}

export function sanitizePiErrorMessage(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error ?? "AgentCarry error");
  if (scanTextForSecrets(raw).length > 0) {
    return "[REDACTED]";
  }
  return sanitizeTerminalInline(raw).slice(0, 160);
}

export interface PiScopeSnapshotBound {
  readonly state: "bound";
  readonly bound: BoundScopeResolution;
  readonly slug: string;
  readonly gitRef: string;
  readonly inProgressTaskIds: readonly string[];
  readonly readyCount: number;
  readonly openTaskCount: number;
  readonly activeHandoff: {
    readonly handoffId: string;
    readonly doneSummary: string;
    readonly nextFirstAction: string;
  } | null;
  readonly pendingApprovalCount: number;
}

export interface PiScopeSnapshotUnboundManifest {
  readonly state: "unbound_manifest";
  readonly worktreePath: string;
  readonly slug: string;
  readonly gitRef: string;
}

export interface PiScopeSnapshotUninitialized {
  readonly state: "uninitialized";
}

export interface PiScopeSnapshotError {
  readonly state: "error";
  readonly message: string;
}

export type PiScopeSnapshot =
  | PiScopeSnapshotBound
  | PiScopeSnapshotUnboundManifest
  | PiScopeSnapshotUninitialized
  | PiScopeSnapshotError;

function classifyScopeResolutionError(
  cwd: string,
  error: unknown,
): PiScopeSnapshotUnboundManifest | PiScopeSnapshotUninitialized | PiScopeSnapshotError {
  if (error instanceof NotAGitRepositoryError) {
    return { state: "uninitialized" };
  }
  if (error instanceof ScopeNotInitializedError) {
    try {
      const git = resolveGitContext(cwd);
      const existing = readExistingManifest(git.worktreePath);
      if (existing) {
        return {
          state: "unbound_manifest",
          worktreePath: git.worktreePath,
          slug: sanitizeTerminalInline(existing.manifest.slug),
          gitRef: sanitizeTerminalInline(git.gitRef),
        };
      }
    } catch {
      // Fail-open when repo inspection fails.
    }
    return { state: "uninitialized" };
  }
  return {
    state: "error",
    message: sanitizePiErrorMessage(error),
  };
}

/**
 * Strictly read-only inspection of the active AgentCarry scope for Pi UI status & `/ac`.
 * Never mutates SQLite, never runs migrations, and fails open on non-AC directories.
 */
export function inspectPiScopeSnapshot(options: {
  readonly cwd: string;
  readonly homeDir?: string;
}): PiScopeSnapshot {
  let bound: BoundScopeResolution;
  try {
    bound = resolveBoundScope({
      cwd: options.cwd,
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });
  } catch (error) {
    return classifyScopeResolutionError(options.cwd, error);
  }

  let db: ReturnType<typeof openNodeSqliteAdapter> | undefined;
  try {
    db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
    db.exec("BEGIN DEFERRED;");
    try {
      const store = new AgentCarryStore(db);
      const tasks: readonly TaskRecord[] = store.listTasks(bound.projectId, bound.scopeId);
      const activeHandoff: HandoffRecord | undefined = store.getActiveHandoff(
        bound.projectId,
        bound.scopeId,
      );
      const pendingApprovals = store
        .listApprovalRequests(bound.projectId, { all: false })
        .filter(
          (item) =>
            item.effectiveState === "pending" &&
            (item.scopeId === null || item.scopeId === bound.scopeId),
        );

      const inProgressTaskIds = tasks
        .filter((t) => t.status === "in_progress")
        .map((t) => sanitizeTerminalInline(t.taskId));
      const readyCount = tasks.filter((t) => t.status === "ready").length;
      const openTaskCount = tasks.filter(
        (t) => t.status === "in_progress" || t.status === "ready" || t.status === "suspended",
      ).length;

      return {
        state: "bound",
        bound,
        slug: sanitizeTerminalInline(bound.slug),
        gitRef: sanitizeTerminalInline(bound.gitRef),
        inProgressTaskIds,
        readyCount,
        openTaskCount,
        activeHandoff: activeHandoff
          ? {
              handoffId: sanitizeTerminalInline(activeHandoff.handoffId),
              doneSummary: sanitizeTerminalInline(activeHandoff.doneSummary),
              nextFirstAction: sanitizeTerminalInline(activeHandoff.nextFirstAction),
            }
          : null,
        pendingApprovalCount: pendingApprovals.length,
      };
    } finally {
      try {
        db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback cleanup errors on read-only snapshot.
      }
    }
  } catch (error) {
    return {
      state: "error",
      message: sanitizePiErrorMessage(error),
    };
  } finally {
    db?.close();
  }
}

export interface PiPrimeTurnBound {
  readonly state: "bound";
  readonly staticSection: string;
  readonly dynamicMessage: string | null;
  readonly staticPrefixSha256: string;
  readonly fingerprint: string;
  readonly changed: boolean;
  readonly totalTokens: number;
  readonly includedCount: number;
  readonly prunedCount: number;
}

export type PiPrimeTurnResult =
  | PiPrimeTurnBound
  | PiScopeSnapshotUnboundManifest
  | PiScopeSnapshotUninitialized
  | PiScopeSnapshotError;

/**
 * Compiles cache-safe AgentCarry context for a Pi turn in a single read-only SQLite snapshot.
 * - `staticSection` stays byte-stable across turns and belongs in `systemPromptOptions.sections`.
 * - `dynamicMessage` is emitted only on Turn 1, post-compact, explicit `/ac prime`, or state delta,
 *   and belongs in a tail `custom_message` so provider prompt caches are never invalidated.
 */
export function preparePiPrimeTurn(options: {
  readonly cwd: string;
  readonly homeDir?: string;
  readonly lastFingerprint?: string;
  readonly forceDynamic?: boolean;
  readonly cliInvocation: PiCliInvocation;
}): PiPrimeTurnResult {
  let bound: BoundScopeResolution;
  try {
    bound = resolveBoundScope({
      cwd: options.cwd,
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });
  } catch (error) {
    return classifyScopeResolutionError(options.cwd, error);
  }

  try {
    const changedWorktree = collectChangedWorktreePaths(bound.worktreePath);
    const { changed, currentFingerprint, compiled } = compilePrimeWithDeltaFingerprint({
      boundScope: bound,
      ...(changedWorktree.paths.length > 0 ? { paths: changedWorktree.paths } : {}),
      ...(options.lastFingerprint !== undefined
        ? { lastKnownFingerprint: options.lastFingerprint }
        : {}),
    });

    const staticSection = options.cliInvocation.bundledFallback
      ? `${compiled.staticPrefix}\n\n### Pi Package CLI Entrypoint\n- Global \`ac\` was not found on PATH; run AgentCarry CLI commands via \`${options.cliInvocation.display} <subcommand>\` (for example: \`${options.cliInvocation.display} verify <task_id>\`).`
      : compiled.staticPrefix;

    const shouldEmitDynamic = Boolean(options.forceDynamic) || changed;
    return {
      state: "bound",
      staticSection,
      dynamicMessage: shouldEmitDynamic ? compiled.dynamicSuffix : null,
      staticPrefixSha256: compiled.staticPrefixSha256,
      fingerprint: currentFingerprint,
      changed,
      totalTokens: compiled.totalTokens,
      includedCount: compiled.includedItems.length,
      prunedCount: compiled.prunedItems.length,
    };
  } catch (error) {
    return {
      state: "error",
      message: sanitizePiErrorMessage(error),
    };
  }
}

export function formatFooterStatus(snapshot: PiScopeSnapshot): string | undefined {
  if (snapshot.state === "unbound_manifest") {
    return `AC:${snapshot.slug} unbound (/ac init)`;
  }
  if (snapshot.state !== "bound") {
    return undefined;
  }
  const taskPart =
    snapshot.inProgressTaskIds.length > 0
      ? snapshot.inProgressTaskIds[0]!
      : `${snapshot.readyCount} ready`;
  const pendingPart =
    snapshot.pendingApprovalCount > 0 ? ` | pending:${snapshot.pendingApprovalCount}` : "";
  return `AC:${snapshot.slug} | ${taskPart}${pendingPart}`;
}

export function formatAcStatusReport(
  snapshot: PiScopeSnapshot,
  cliInvocation: PiCliInvocation,
): string {
  if (snapshot.state === "uninitialized") {
    return `AgentCarry: repository is not initialized. Run \`/ac init\` or \`${cliInvocation.display} init\`.`;
  }
  if (snapshot.state === "unbound_manifest") {
    return `AgentCarry: project \`${snapshot.slug}\` has .agentcarry/project.toml, but ref \`${snapshot.gitRef}\` is unbound. Run \`/ac init\` or \`${cliInvocation.display} init\`.`;
  }
  if (snapshot.state === "error") {
    return `AgentCarry: unable to read scope (${snapshot.message}).`;
  }

  const lines = [
    `AgentCarry (${snapshot.slug})`,
    `- ref: ${snapshot.gitRef}`,
    `- scope: ${snapshot.bound.scopeId}`,
    `- tasks: ${snapshot.inProgressTaskIds.length} in_progress (${snapshot.inProgressTaskIds.join(", ") || "none"}), ${snapshot.readyCount} ready, ${snapshot.openTaskCount} open`,
    `- pending approvals: ${snapshot.pendingApprovalCount}`,
    `- handoff: ${snapshot.activeHandoff ? snapshot.activeHandoff.handoffId : "none"}`,
    `- cli: ${cliInvocation.display}${cliInvocation.bundledFallback ? " (bundled fallback)" : ""}`,
  ];
  return lines.join("\n");
}

export function formatHandoffReport(snapshot: PiScopeSnapshot): string {
  if (snapshot.state !== "bound") {
    return "AgentCarry: no bound scope in this directory.";
  }
  if (!snapshot.activeHandoff) {
    return `AgentCarry (${snapshot.slug}): no active handoff in scope ${snapshot.bound.scopeId}.`;
  }
  return [
    `Active Handoff (${snapshot.activeHandoff.handoffId})`,
    `- done: ${snapshot.activeHandoff.doneSummary}`,
    `- next: ${snapshot.activeHandoff.nextFirstAction}`,
  ].join("\n");
}
