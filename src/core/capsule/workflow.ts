import { execFileSync } from "node:child_process";

import { runMigrations } from "../db/migrations.js";
import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import {
  AgentCarryStore,
  EntityNotFoundError,
  MAX_CAPSULE_SUMMARY_TOKENS,
  estimateBilingualTokens,
  type ActorContext,
  type CapsuleRecord,
  type ProjectRecord,
} from "../db/state-store.js";
import { primeScope, type PrimeCompileResult } from "../prime/compiler.js";
import {
  inspectStaleProjectIndexExports,
  type ProjectIndexStalenessReport,
} from "../prime/export-index.js";
import { buildSanitizedGitEnv } from "../scope/git-scope.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";

const GIT_PROBE_TIMEOUT_MS = 5000;

interface GitWorktreeSnapshot {
  readonly headSha: string;
  readonly dirtyCount: number;
}

function probeGitWorktreeSnapshot(worktreePath: string): GitWorktreeSnapshot {
  const env = buildSanitizedGitEnv();
  let headSha = "UNBORN";
  try {
    const rawHead = execFileSync("git", ["-c", "core.fsmonitor=false", "rev-parse", "HEAD"], {
      cwd: worktreePath,
      encoding: "utf8",
      env,
      timeout: GIT_PROBE_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
    if (rawHead) {
      headSha = rawHead;
    }
  } catch {
    headSha = "UNBORN";
  }

  let dirtyCount = 0;
  try {
    const rawStatus = execFileSync(
      "git",
      ["-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z"],
      {
        cwd: worktreePath,
        encoding: "utf8",
        env,
        timeout: GIT_PROBE_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    if (rawStatus.length > 0) {
      // git status --porcelain=v1 -z emits two NUL-terminated entries for renames/copies (R/C):
      // "<XY> <new_path>\0<orig_path>\0". Skip the paired original path so a single `git mv` counts as 1.
      const entries = rawStatus.split("\0");
      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i];
        if (!entry) {
          continue;
        }
        dirtyCount += 1;
        const xy = entry.slice(0, 2);
        if (xy.includes("R") || xy.includes("C")) {
          i += 1;
        }
      }
    }
  } catch {
    dirtyCount = 0;
  }

  return { headSha, dirtyCount };
}

function buildDefaultCapsuleSummary(args: {
  readonly projectSlug: string;
  readonly gitRef: string;
  readonly headSha: string;
  readonly dirtyCount: number;
  readonly reason: string;
  readonly resumeCondition: string;
  readonly inProgressIds: readonly string[];
  readonly readyIds: readonly string[];
  readonly suspendedIds: readonly string[];
  readonly activeHandoffNext: string | null;
}): string {
  const parts: string[] = [
    `Project ${args.projectSlug} hibernated on ${args.gitRef} (${args.headSha.slice(0, 12)}, dirty=${args.dirtyCount}).`,
  ];
  if (args.reason) {
    parts.push(`Reason: ${args.reason}.`);
  }
  if (args.resumeCondition) {
    parts.push(`Resume condition: ${args.resumeCondition}.`);
  }
  parts.push(
    `Tasks: in_progress=[${args.inProgressIds.slice(0, 6).join(",") || "none"}], ready=[${args.readyIds.slice(0, 6).join(",") || "none"}], suspended=[${args.suspendedIds.slice(0, 6).join(",") || "none"}].`,
  );
  if (args.activeHandoffNext) {
    const compactNext = args.activeHandoffNext.replace(/\s+/g, " ").trim().slice(0, 200);
    parts.push(`Next: ${compactNext}`);
  }
  const combined = parts.join(" ");
  if (estimateBilingualTokens(combined) <= MAX_CAPSULE_SUMMARY_TOKENS) {
    return combined;
  }
  let end = combined.length;
  while (end > 16 && estimateBilingualTokens(`${combined.slice(0, end)}...`) > MAX_CAPSULE_SUMMARY_TOKENS) {
    end = Math.floor(end * 0.8);
  }
  return `${combined.slice(0, Math.max(16, end)).trim()}...`;
}

export interface HibernateScopedProjectOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly reason?: string;
  readonly resumeCondition?: string;
  readonly summaryText?: string;
  readonly expectedProjectRevision?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface HibernateScopedProjectResult {
  readonly project: ProjectRecord;
  readonly capsule: CapsuleRecord;
  readonly eventId: string;
  readonly replayed: boolean;
  readonly exportStaleness: ProjectIndexStalenessReport;
}

export function hibernateScopedProject(
  options: HibernateScopedProjectOptions,
): HibernateScopedProjectResult {
  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  const gitSnapshot = probeGitWorktreeSnapshot(bound.worktreePath);
  const db = openNodeSqliteAdapter(bound.dbPath);
  runMigrations(db);
  const store = new AgentCarryStore(db);

  let capsuleResult;
  let updatedProject: ProjectRecord;
  try {
    const project = store.getProject(bound.projectId);
    if (!project) {
      throw new EntityNotFoundError("project", bound.projectId);
    }
    const tasks = store.listTasks(bound.projectId, bound.scopeId);
    const inProgressTaskIds = tasks.filter((t) => t.status === "in_progress").map((t) => t.taskId);
    const readyTaskIds = tasks.filter((t) => t.status === "ready").map((t) => t.taskId);
    const suspendedTaskIds = tasks.filter((t) => t.status === "suspended").map((t) => t.taskId);
    const activeHandoff = store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null;
    const l1MemoryIds = store.listActiveL1Memories(bound.projectId).map((m) => m.entryId);

    const summaryText =
      options.summaryText?.trim() ||
      buildDefaultCapsuleSummary({
        projectSlug: project.slug,
        gitRef: bound.gitRef,
        headSha: gitSnapshot.headSha,
        dirtyCount: gitSnapshot.dirtyCount,
        reason: (options.reason ?? "").trim(),
        resumeCondition: (options.resumeCondition ?? "").trim(),
        inProgressIds: inProgressTaskIds,
        readyIds: readyTaskIds,
        suspendedIds: suspendedTaskIds,
        activeHandoffNext: activeHandoff?.nextFirstAction ?? null,
      });

    capsuleResult = store.hibernateProject({
      workspaceId: project.workspaceId,
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      ...(options.reason !== undefined ? { reason: options.reason } : {}),
      ...(options.resumeCondition !== undefined
        ? { resumeCondition: options.resumeCondition }
        : {}),
      gitRef: bound.gitRef,
      gitHeadSha: gitSnapshot.headSha,
      gitDirtyCount: gitSnapshot.dirtyCount,
      inProgressTaskIds,
      readyTaskIds,
      suspendedTaskIds,
      activeHandoffId: activeHandoff?.handoffId ?? null,
      l1MemoryIds,
      summaryText,
      ...(options.expectedProjectRevision !== undefined
        ? { expectedProjectRevision: options.expectedProjectRevision }
        : {}),
      actor: options.actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });

    const latestProject = store.getProject(bound.projectId);
    if (!latestProject) {
      throw new EntityNotFoundError("project", bound.projectId);
    }
    updatedProject = latestProject;
  } finally {
    db.close();
  }

  let exportStaleness: ProjectIndexStalenessReport;
  try {
    exportStaleness = inspectStaleProjectIndexExports({ boundScope: bound });
  } catch {
    exportStaleness = {
      projectId: bound.projectId,
      currentScopeId: bound.scopeId,
      totalScopes: 0,
      staleCount: 0,
      conflictCount: 0,
      items: [],
    };
  }

  return {
    project: updatedProject,
    capsule: capsuleResult.record,
    eventId: capsuleResult.eventId,
    replayed: capsuleResult.replayed,
    exportStaleness,
  };
}

export class WakeDriftBlockedError extends Error {
  readonly code = "WAKE_HEAD_DRIFT_BLOCKED" as const;
  readonly capsuleId: string;
  readonly capsuleGitRef: string;
  readonly capsuleHeadSha: string;
  readonly currentGitRef: string;
  readonly currentHeadSha: string;

  constructor(args: {
    readonly projectSlug: string;
    readonly capsuleId: string;
    readonly capsuleGitRef: string;
    readonly capsuleHeadSha: string;
    readonly currentGitRef: string;
    readonly currentHeadSha: string;
  }) {
    super(
      `Refusing to wake project "${args.projectSlug}": Git HEAD moved since hibernation (${args.capsuleHeadSha.slice(0, 12)} -> ${args.currentHeadSha.slice(0, 12)}). Rebase/checkout back to the hibernated HEAD or re-run with "--allow-drift" to acknowledge drift.`,
    );
    this.name = "WakeDriftBlockedError";
    this.capsuleId = args.capsuleId;
    this.capsuleGitRef = args.capsuleGitRef;
    this.capsuleHeadSha = args.capsuleHeadSha;
    this.currentGitRef = args.currentGitRef;
    this.currentHeadSha = args.currentHeadSha;
  }
}

export interface WakeDriftSummary {
  readonly scopeChanged: boolean;
  readonly gitRefChanged: boolean;
  readonly gitHeadChanged: boolean;
  readonly driftAcknowledged: boolean;
  readonly dirtyCountDelta: number;
  readonly currentGitRef: string;
  readonly currentGitHeadSha: string;
  readonly currentGitDirtyCount: number;
  readonly warnings: readonly string[];
}

export interface WakeScopedProjectOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly note?: string;
  readonly includePrime?: boolean;
  /** Must be explicitly set when Git HEAD moved relative to the active hibernation capsule ([VERIFY-03]). */
  readonly allowHeadDrift?: boolean;
  readonly expectedProjectRevision?: number;
  readonly actor: ActorContext;
  readonly idempotencyKey?: string;
}

export interface WakeScopedProjectResult {
  readonly project: ProjectRecord;
  readonly capsule: CapsuleRecord | null;
  readonly alreadyActive: boolean;
  readonly eventId: string;
  readonly replayed: boolean;
  readonly drift: WakeDriftSummary;
  readonly exportStaleness: ProjectIndexStalenessReport;
  readonly prime?: PrimeCompileResult;
}

export function wakeScopedProject(options: WakeScopedProjectOptions): WakeScopedProjectResult {
  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  const gitSnapshot = probeGitWorktreeSnapshot(bound.worktreePath);
  const db = openNodeSqliteAdapter(bound.dbPath);
  runMigrations(db);
  const store = new AgentCarryStore(db);

  let wakeResult;
  let driftAcknowledged = false;
  try {
    const preProject = store.getProject(bound.projectId);
    if (preProject && preProject.state === "HIBERNATED") {
      const activeCapsule = store.getActiveCapsule(bound.projectId);
      if (activeCapsule && activeCapsule.gitHeadSha !== gitSnapshot.headSha) {
        if (options.allowHeadDrift !== true) {
          throw new WakeDriftBlockedError({
            projectSlug: preProject.slug,
            capsuleId: activeCapsule.capsuleId,
            capsuleGitRef: activeCapsule.gitRef,
            capsuleHeadSha: activeCapsule.gitHeadSha,
            currentGitRef: bound.gitRef,
            currentHeadSha: gitSnapshot.headSha,
          });
        }
        driftAcknowledged = true;
      }
    }

    wakeResult = store.wakeProject({
      projectId: bound.projectId,
      scopeId: bound.scopeId,
      ...(options.note !== undefined ? { note: options.note } : {}),
      ...(options.expectedProjectRevision !== undefined
        ? { expectedProjectRevision: options.expectedProjectRevision }
        : {}),
      actor: options.actor,
      ...(options.idempotencyKey !== undefined ? { idempotencyKey: options.idempotencyKey } : {}),
    });
  } finally {
    db.close();
  }

  const capsule = wakeResult.record.capsule;
  const warnings: string[] = [];
  const scopeChanged = capsule !== null && capsule.scopeId !== bound.scopeId;
  const gitRefChanged = capsule !== null && capsule.gitRef !== bound.gitRef;
  const gitHeadChanged = capsule !== null && capsule.gitHeadSha !== gitSnapshot.headSha;
  const dirtyCountDelta = capsule !== null ? gitSnapshot.dirtyCount - capsule.gitDirtyCount : 0;

  if (scopeChanged && capsule) {
    warnings.push(
      `Woke in different scope (${bound.scopeId}) than hibernated scope (${capsule.scopeId}).`,
    );
  }
  if (gitRefChanged && capsule) {
    warnings.push(`Git ref changed since hibernation: ${capsule.gitRef} -> ${bound.gitRef}.`);
  }
  if (gitHeadChanged && capsule) {
    warnings.push(
      `Git HEAD changed since hibernation: ${capsule.gitHeadSha.slice(0, 12)} -> ${gitSnapshot.headSha.slice(0, 12)}.`,
    );
  }
  if (dirtyCountDelta !== 0 && capsule) {
    warnings.push(
      `Working tree dirty file count changed since hibernation: ${capsule.gitDirtyCount} -> ${gitSnapshot.dirtyCount}.`,
    );
  }

  let exportStaleness: ProjectIndexStalenessReport;
  try {
    exportStaleness = inspectStaleProjectIndexExports({ boundScope: bound });
  } catch (error) {
    warnings.push(
      `Post-wake export staleness check failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    exportStaleness = {
      projectId: bound.projectId,
      currentScopeId: bound.scopeId,
      totalScopes: 0,
      staleCount: 0,
      conflictCount: 0,
      items: [],
    };
  }
  if (exportStaleness.staleCount > 0) {
    warnings.push(
      `${exportStaleness.staleCount} worktree PROJECT_INDEX.md export(s) are stale; run "ac export-index" inside affected worktrees.`,
    );
  }
  if (exportStaleness.conflictCount > 0) {
    warnings.push(
      `${exportStaleness.conflictCount} worktree PROJECT_INDEX.md file(s) have manual-edit or safety conflicts.`,
    );
  }

  let prime: PrimeCompileResult | undefined;
  if (options.includePrime !== false) {
    try {
      prime = primeScope({ boundScope: bound });
    } catch (error) {
      warnings.push(
        `Post-wake prime compilation failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    project: wakeResult.record.project,
    capsule,
    alreadyActive: wakeResult.record.alreadyActive,
    eventId: wakeResult.eventId,
    replayed: wakeResult.replayed,
    drift: {
      scopeChanged,
      gitRefChanged,
      gitHeadChanged,
      driftAcknowledged,
      dirtyCountDelta,
      currentGitRef: bound.gitRef,
      currentGitHeadSha: gitSnapshot.headSha,
      currentGitDirtyCount: gitSnapshot.dirtyCount,
      warnings,
    },
    exportStaleness,
    ...(prime !== undefined ? { prime } : {}),
  };
}
