import { createHash } from "node:crypto";

import {
  AgentCarryStore,
  EntityNotFoundError,
  TRUST_BOUNDARY_NOTICE,
  discoverStaticRoutePointers,
  openNodeSqliteAdapter,
  resolveBoundScope,
  sortL1MemoriesDeterministically,
  sortTasksDeterministically,
  type BoundScopeResolution,
  type HandoffRecord,
  type MemoryEntryRecord,
  type TaskRecord,
} from "../core/index.js";

/**
 * Event-driven incremental delta reminder (DEC-06 / AC-008).
 * Replaces fixed every-6-turns prompt injection so unchanged sessions emit zero
 * extra tokens and never disturb Prompt Cache static prefixes.
 */

export const DELTA_TAIL_MARKER = "<!-- agentcarry:delta-tail -->";

export interface ScopeDeltaOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly lastKnownFingerprint?: string;
}

export interface ScopeDeltaResult {
  readonly projectId: string;
  readonly scopeId: string;
  readonly gitRef: string;
  readonly currentFingerprint: string;
  readonly lastKnownFingerprint: string | null;
  readonly changed: boolean;
  readonly openTaskCount: number;
  readonly activeHandoffId: string | null;
  readonly activeL1MemoryCount: number;
  readonly injectionText: string | null;
}

function buildStateDigest(args: {
  readonly projectId: string;
  readonly projectRevision: number;
  readonly scopeId: string;
  readonly scopeRevision: number;
  readonly tasks: readonly TaskRecord[];
  readonly activeHandoff: HandoffRecord | null;
  readonly activeL1Memories: readonly MemoryEntryRecord[];
  readonly staticRoutes: readonly string[];
}): string {
  const payload = {
    projectId: args.projectId,
    projectRevision: args.projectRevision,
    scopeId: args.scopeId,
    scopeRevision: args.scopeRevision,
    tasks: sortTasksDeterministically(args.tasks).map((t) => ({
      id: t.taskId,
      status: t.status,
      rev: t.revision,
    })),
    activeHandoff: args.activeHandoff
      ? { id: args.activeHandoff.handoffId, rev: args.activeHandoff.revision }
      : null,
    activeL1Memories: sortL1MemoriesDeterministically(args.activeL1Memories).map((m) => ({
      id: m.entryId,
      rev: m.revision,
    })),
    staticRoutes: args.staticRoutes,
  };
  return createHash("sha256").update(JSON.stringify(payload), "utf8").digest("hex");
}

function sanitizeInline(text: string): string {
  return text.replace(/\r?\n+/g, " ").trim();
}

export function buildIncrementalDeltaReminder(options: ScopeDeltaOptions = {}): ScopeDeltaResult {
  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    const project = store.getProject(bound.projectId);
    if (!project) {
      throw new EntityNotFoundError("project", bound.projectId);
    }
    const scope = store.getScope(bound.projectId, bound.scopeId);
    if (!scope) {
      throw new EntityNotFoundError("scope", bound.scopeId);
    }
    const tasks = store.listTasks(bound.projectId, bound.scopeId);
    const activeHandoff = store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null;
    const activeL1Memories = store.listActiveL1Memories(bound.projectId);
    const staticRoutes = discoverStaticRoutePointers(bound.worktreePath);

    const currentFingerprint = buildStateDigest({
      projectId: project.projectId,
      projectRevision: project.revision,
      scopeId: scope.scopeId,
      scopeRevision: scope.revision,
      tasks,
      activeHandoff,
      activeL1Memories,
      staticRoutes,
    });

    const openTasks = sortTasksDeterministically(
      tasks.filter((t) => t.status === "in_progress" || t.status === "ready" || t.status === "suspended"),
    );

    const lastKnown = options.lastKnownFingerprint?.trim() || null;
    if (lastKnown !== null && lastKnown === currentFingerprint) {
      return {
        projectId: project.projectId,
        scopeId: scope.scopeId,
        gitRef: scope.gitRef,
        currentFingerprint,
        lastKnownFingerprint: lastKnown,
        changed: false,
        openTaskCount: openTasks.length,
        activeHandoffId: activeHandoff?.handoffId ?? null,
        activeL1MemoryCount: activeL1Memories.length,
        injectionText: null,
      };
    }

    const lines: string[] = [
      DELTA_TAIL_MARKER,
      TRUST_BOUNDARY_NOTICE,
      `- scope_id: ${scope.scopeId} (${scope.gitRef})`,
      `- state_fingerprint: ${currentFingerprint.slice(0, 16)}`,
      `- active_l1_memories: ${activeL1Memories.length}`,
    ];
    if (activeHandoff) {
      lines.push(
        `- active_handoff: ${sanitizeInline(activeHandoff.handoffId)} -> next: ${sanitizeInline(activeHandoff.nextFirstAction)}`,
      );
    }
    if (openTasks.length > 0) {
      const top = openTasks
        .slice(0, 5)
        .map((t) => `[${t.status}/${t.priority}] ${sanitizeInline(t.taskId)} ${sanitizeInline(t.title)}`)
        .join("; ");
      lines.push(`- open_tasks (${openTasks.length}): ${top}`);
    } else {
      lines.push("- open_tasks (0): none");
    }

    return {
      projectId: project.projectId,
      scopeId: scope.scopeId,
      gitRef: scope.gitRef,
      currentFingerprint,
      lastKnownFingerprint: lastKnown,
      changed: true,
      openTaskCount: openTasks.length,
      activeHandoffId: activeHandoff?.handoffId ?? null,
      activeL1MemoryCount: activeL1Memories.length,
      injectionText: `${lines.join("\n")}\n`,
    };
  } finally {
    db.close();
  }
}
