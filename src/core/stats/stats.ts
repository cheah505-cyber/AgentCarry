import { existsSync } from "node:fs";

import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import type { DbAdapter } from "../index.js";
import { StoreError } from "../db/errors.js";
import { AgentCarryStore } from "../db/state-store.js";
import {
  DEFAULT_MAX_L1_MEMORY_SLOTS,
  DEFAULT_MAX_L1_MEMORY_TOKENS,
  DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS,
  DEFAULT_SCOPED_L2_PRIME_BUDGET,
  type HandoffRecord,
  type MemoryEntryRecord,
  type ProjectRecord,
  type ScopeRecord,
  type TaskRecord,
} from "../db/types.js";
import {
  PrimeBudgetExceededError,
  compilePrimeContext,
  discoverStaticRoutePointers,
} from "../prime/compiler.js";
import {
  evaluateRecoverySnapshot,
  probeWorktreeRecoveryFingerprint,
} from "../prime/recovery.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";
import {
  VERIFICATION_GATE_ERROR_CODES,
  type VerificationGateErrorCode,
} from "../verify/policy.js";

export interface GetScopedStatsOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  /** Optional pre-resolved scope (used by local read-only Web UI across registered projects). */
  readonly boundScope?: BoundScopeResolution;
  readonly allScopes?: boolean;
  readonly days?: number;
}

export type ScopedPrimeBudgetStats =
  | {
      readonly status: "ok";
      readonly tokenBudget: number;
      readonly estimatedTotalTokens: number;
      readonly budgetUsagePct: number;
      readonly estimatedStaticPrefixTokens: number;
      readonly staticPrefixSha256: string;
      readonly estimatedDynamicSuffixTokens: number;
      readonly l1ActiveSlots: number;
      readonly l1MaxSlots: number;
      readonly l1EstimatedTokens: number;
      readonly l1MaxTokens: number;
      readonly l2ScopedActiveSlots: number;
      readonly l2MaxSlots: number;
      readonly l2PerPrimeBudget: number;
      readonly scopedL2Evaluated: false;
      readonly activeHandoffDropped: boolean;
      readonly prunedItemCount: number;
      readonly pruningNoticeStyle: "full" | "compact" | "none";
    }
  | {
      readonly status: "over_budget";
      readonly tokenBudget: number;
      readonly requiredTokens: number;
      readonly estimatedStaticPrefixTokens: number;
      readonly l1ActiveSlots: number;
      readonly l1MaxSlots: number;
      readonly l1EstimatedTokens: number;
      readonly l1MaxTokens: number;
      readonly l2ScopedActiveSlots: number;
      readonly l2MaxSlots: number;
      readonly l2PerPrimeBudget: number;
      readonly scopedL2Evaluated: false;
      readonly activeHandoffDropped: boolean;
    }
  | {
      readonly status: "not_applicable";
      readonly reason: "ALL_SCOPES_AGGREGATION";
    }
  | {
      readonly status: "not_available";
      readonly reason: string;
    };

export interface VerificationDurationStats {
  readonly sampleCount: number;
  readonly avgMs: number | null;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly maxMs: number | null;
}

/**
 * Exhaustive, mutually exclusive partition of `task.complete_rejected` events
 * (`sum(rejectionCategories) === verification.completeRejected`).
 * Command-level verification failures (`task.verified_failed`) are reported
 * separately on `verification.failed`.
 */
export interface VerificationRejectionCategories {
  readonly failedVerification: number;
  readonly staleAfterEdit: number;
  readonly protectedPathBlocked: number;
  readonly unverifiedCompletion: number;
  readonly snapshotOrPolicyOther: number;
}

type RejectionCategoryKey = keyof VerificationRejectionCategories;

const REJECTION_CODE_CATEGORY: Readonly<Record<VerificationGateErrorCode, RejectionCategoryKey>> = {
  VERIFICATION_FAILED: "failedVerification",
  VERIFICATION_EVIDENCE_STALE: "staleAfterEdit",
  PROTECTED_PATH_DIRTY: "protectedPathBlocked",
  PROTECTED_PATH_COMMITTED: "protectedPathBlocked",
  VERIFY_CLOSURE_POLICY_DRIFT: "protectedPathBlocked",
  INVALID_ALLOWED_PROTECTED_PATH: "protectedPathBlocked",
  VERIFICATION_REQUIRED: "unverifiedCompletion",
  MISSING_ACCEPTANCE_COMMAND: "unverifiedCompletion",
  INVALID_ACCEPTANCE_COMMAND: "unverifiedCompletion",
  VERIFICATION_ATTEMPTS_EXCEEDED: "unverifiedCompletion",
  VERIFICATION_MUTATED_CONTENT: "snapshotOrPolicyOther",
  VERIFICATION_SNAPSHOT_REJECTED: "snapshotOrPolicyOther",
  ISOLATED_WORKTREE_REQUIRES_CLEAN_TREE: "snapshotOrPolicyOther",
  GIT_INDEX_FLAGGED_PATHS: "snapshotOrPolicyOther",
  INVALID_VERIFICATION_TIMESTAMP: "snapshotOrPolicyOther",
  INVALID_VERIFICATION_EVIDENCE: "snapshotOrPolicyOther",
  HUMAN_APPROVAL_REQUIRES_TTY: "snapshotOrPolicyOther",
  INVALID_ENTITY_ID: "snapshotOrPolicyOther",
  INVALID_VERIFY_SEED: "snapshotOrPolicyOther",
  INVALID_MAX_VERIFY_ATTEMPTS: "snapshotOrPolicyOther",
  INVALID_ADR_REF: "snapshotOrPolicyOther",
};

/**
 * Window-scoped verification quality breakdown derived from `audit_events`.
 * `tasksVerified`/`firstPassTasks`/`retryPassTasks`/`neverPassedTasks` reflect
 * task verification timelines observed within the selected time window.
 */
export interface VerificationQualityStats {
  readonly tasksVerified: number;
  readonly firstPassTasks: number;
  readonly retryPassTasks: number;
  readonly neverPassedTasks: number;
  readonly firstPassRatePct: number | null;
  readonly slowVerifyThresholdMs: number;
  readonly slowVerifyCount: number;
  readonly rejectionCategories: VerificationRejectionCategories;
}

export interface ApprovalInterventionStats {
  readonly available: boolean;
  readonly total: number;
  readonly pending: number;
  readonly approved: number;
  readonly rejected: number;
  readonly expired: number;
}

export interface ScopedStatsSummary {
  readonly scope: BoundScopeResolution;
  readonly scopeMode: "current_scope" | "all_scopes";
  readonly windowDays: number | null;
  readonly windowStartIso: string | null;
  readonly windowEndIso: string | null;
  readonly primeBudget: ScopedPrimeBudgetStats;
  readonly tasks: {
    readonly total: number;
    readonly inProgress: number;
    readonly ready: number;
    readonly suspended: number;
    readonly done: number;
    readonly archived: number;
  };
  readonly memories: {
    readonly l1Active: number;
    readonly l2ScopedActive: number;
    readonly proposed: number;
    readonly quarantined: number;
    readonly superseded: number;
  };
  readonly handoffs: {
    readonly active: number;
    readonly savedEvents: number;
  };
  readonly verification: {
    readonly passed: number;
    readonly failed: number;
    readonly completed: number;
    readonly completeRejected: number;
    readonly cancelled: number;
    readonly policyUpdated: number;
    readonly passRatePct: number | null;
    readonly durationStats: VerificationDurationStats;
    readonly quality: VerificationQualityStats;
    readonly completeRejectionReasons: Readonly<Record<string, number>>;
  };
  readonly approvals: ApprovalInterventionStats;
  readonly security: {
    readonly secretBlocks: number;
    readonly memoryQuarantines: number;
    readonly promptInjectionQuarantines: number;
  };
  readonly totalAuditEvents: number;
}

const MAX_STATS_DAYS = 3650;
const PRIME_BUDGET_LEGACY_SCHEMA_REASON = "LEGACY_SCHEMA_INCOMPATIBLE";
const PRIME_BUDGET_SCOPE_MISSING_REASON = "SCOPE_RECORD_MISSING";
const PRIME_BUDGET_SNAPSHOT_READ_FAILED_REASON = "PRIME_SNAPSHOT_READ_FAILED";
const PRIME_BUDGET_COMPILE_FAILED_REASON = "PRIME_COMPILE_FAILED";
const PRIME_BUDGET_WORKTREE_MISSING_REASON = "WORKTREE_PATH_MISSING";

function isSchemaIncompatibilityError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false;
  }
  return /no such (?:table|column)/i.test(error.message);
}

function buildPrimeBudgetStats(args: {
  readonly db: DbAdapter;
  readonly bound: BoundScopeResolution;
  readonly allScopes: boolean;
  readonly existingTables: ReadonlySet<string>;
  readonly l2ScopedActiveSlots: number;
}): ScopedPrimeBudgetStats {
  const { db, bound, allScopes, existingTables, l2ScopedActiveSlots } = args;
  if (allScopes) {
    return { status: "not_applicable", reason: "ALL_SCOPES_AGGREGATION" };
  }
  for (const required of ["projects", "scopes", "tasks"]) {
    if (!existingTables.has(required)) {
      return { status: "not_available", reason: PRIME_BUDGET_LEGACY_SCHEMA_REASON };
    }
  }

  const store = new AgentCarryStore(db);
  let snapshot: {
    readonly project: ProjectRecord;
    readonly scope: ScopeRecord;
    readonly tasks: TaskRecord[];
    readonly activeHandoff: HandoffRecord | null;
    readonly l1Memories: MemoryEntryRecord[];
    readonly activeScopedL2: MemoryEntryRecord[];
  };
  try {
    const project = store.getProject(bound.projectId);
    const scope = store.getScope(bound.projectId, bound.scopeId);
    if (!project || !scope) {
      return { status: "not_available", reason: PRIME_BUDGET_SCOPE_MISSING_REASON };
    }
    snapshot = {
      project,
      scope,
      tasks: store.listTasks(bound.projectId, bound.scopeId),
      activeHandoff: existingTables.has("handoffs")
        ? (store.getActiveHandoff(bound.projectId, bound.scopeId) ?? null)
        : null,
      l1Memories: store.listActiveL1Memories(bound.projectId),
      activeScopedL2: store.listActiveScopedL2Memories(bound.projectId),
    };
  } catch (error) {
    return {
      status: "not_available",
      reason: isSchemaIncompatibilityError(error)
        ? PRIME_BUDGET_LEGACY_SCHEMA_REASON
        : PRIME_BUDGET_SNAPSHOT_READ_FAILED_REASON,
    };
  }

  const { project, scope, tasks, activeHandoff, l1Memories, activeScopedL2 } = snapshot;
  const l1ActiveSlots = l1Memories.length;
  const l1EstimatedTokens = l1Memories.reduce((sum, entry) => sum + entry.tokenCount, 0);
  const l1MaxSlots = DEFAULT_MAX_L1_MEMORY_SLOTS;
  const l1MaxTokens = DEFAULT_MAX_L1_MEMORY_TOKENS;
  const l2MaxSlots = DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS;
  const l2PerPrimeBudget = DEFAULT_SCOPED_L2_PRIME_BUDGET;
  if (!existsSync(bound.worktreePath)) {
    return { status: "not_available", reason: PRIME_BUDGET_WORKTREE_MISSING_REASON };
  }
  const staticRoutes = discoverStaticRoutePointers(bound.worktreePath);

  try {
    // M2 Step 1b: mirror primeScope exactly (read-only probe + snapshot) so stats stay
    // delivery-accurate against `ac prime` output.
    const recoveryCheckpoint = store.getRecoveryCheckpoint(bound.projectId, bound.scopeId) ?? null;
    const latestScopeCapsule = store.getLatestScopeCapsule(bound.projectId, bound.scopeId) ?? null;
    const liveProbe = probeWorktreeRecoveryFingerprint(bound.worktreePath, scope.gitRef, {
      ...(recoveryCheckpoint !== null ? { checkpointHeadSha: recoveryCheckpoint.gitHeadSha } : {}),
    });
    const recoverySnapshot = evaluateRecoverySnapshot({
      scope,
      tasks,
      activeHandoff,
      checkpoint: recoveryCheckpoint,
      latestScopeCapsule,
      liveProbe,
    });
    const compiled = compilePrimeContext({
      project,
      scope,
      tasks,
      activeHandoff,
      l1Memories,
      scopedL2Memories: activeScopedL2,
      activeScopedL2Count: activeScopedL2.length,
      staticRoutes,
      recoverySnapshot,
      tokenBudget: bound.tokenBudget,
    });
    const budgetUsagePct =
      compiled.tokenBudget > 0
        ? Math.round((compiled.totalTokens / compiled.tokenBudget) * 1000) / 10
        : 0;
    return {
      status: "ok",
      tokenBudget: compiled.tokenBudget,
      estimatedTotalTokens: compiled.totalTokens,
      budgetUsagePct,
      estimatedStaticPrefixTokens: compiled.staticPrefixTokens,
      staticPrefixSha256: compiled.staticPrefixSha256,
      estimatedDynamicSuffixTokens: compiled.dynamicSuffixTokens,
      l1ActiveSlots,
      l1MaxSlots,
      l1EstimatedTokens,
      l1MaxTokens,
      l2ScopedActiveSlots,
      l2MaxSlots,
      l2PerPrimeBudget,
      scopedL2Evaluated: false,
      activeHandoffDropped: compiled.activeHandoffDropped,
      prunedItemCount: compiled.prunedItems.length,
      pruningNoticeStyle: compiled.pruningNoticeStyle,
    };
  } catch (error) {
    if (error instanceof PrimeBudgetExceededError) {
      return {
        status: "over_budget",
        tokenBudget: error.tokenBudget,
        requiredTokens: error.requiredTokens,
        estimatedStaticPrefixTokens: error.staticPrefixTokens,
        l1ActiveSlots,
        l1MaxSlots,
        l1EstimatedTokens,
        l1MaxTokens,
        l2ScopedActiveSlots,
        l2MaxSlots,
        l2PerPrimeBudget,
        scopedL2Evaluated: false,
        activeHandoffDropped: activeHandoff !== null,
      };
    }
    return { status: "not_available", reason: PRIME_BUDGET_COMPILE_FAILED_REASON };
  }
}

function compareCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function hasNonEmptyPathGlobs(raw: string | null | undefined): boolean {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return false;
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return (
      Array.isArray(parsed) &&
      parsed.length > 0 &&
      parsed.every((item) => typeof item === "string" && item.trim().length > 0)
    );
  } catch {
    return false;
  }
}

/**
 * Computes strictly read-only governance & continuity statistics on an already-opened
 * read-only `DbAdapter` inside a caller-managed `BEGIN DEFERRED` read snapshot.
 * Performs zero business-table writes and zero Schema migrations.
 */
export function computeScopedStatsInReadTx(
  db: DbAdapter,
  bound: BoundScopeResolution,
  options: { readonly allScopes?: boolean; readonly days?: number } = {},
): ScopedStatsSummary {
  if (options.days !== undefined) {
    if (!Number.isSafeInteger(options.days) || options.days < 1 || options.days > MAX_STATS_DAYS) {
      throw new StoreError(
        "INVALID_STATS_WINDOW",
        `days must be an integer between 1 and ${MAX_STATS_DAYS}`,
      );
    }
  }

  const allScopes = options.allScopes === true;
  const nowMs = Date.now();
  const windowEndIso = options.days !== undefined ? new Date(nowMs).toISOString() : null;
  const windowStartIso =
    options.days !== undefined
      ? new Date(nowMs - options.days * 86_400_000).toISOString()
      : null;

  const existingTables = new Set(
    db
      .all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")
      .map((row) => row.name),
  );

  const taskRows = !existingTables.has("tasks")
    ? []
    : allScopes
      ? db.all<{ status: string; c: number }>(
          "SELECT status, COUNT(*) AS c FROM tasks WHERE project_id = ? GROUP BY status",
          [bound.projectId],
        )
      : db.all<{ status: string; c: number }>(
          "SELECT status, COUNT(*) AS c FROM tasks WHERE project_id = ? AND scope_id = ? GROUP BY status",
          [bound.projectId, bound.scopeId],
        );

  const taskCounts = { inProgress: 0, ready: 0, suspended: 0, done: 0, archived: 0 };
  for (const row of taskRows) {
    const n = Number(row.c) || 0;
    if (row.status === "in_progress") taskCounts.inProgress += n;
    else if (row.status === "ready") taskCounts.ready += n;
    else if (row.status === "suspended") taskCounts.suspended += n;
    else if (row.status === "done") taskCounts.done += n;
    else if (row.status === "archived") taskCounts.archived += n;
  }
  const taskTotal =
    taskCounts.inProgress +
    taskCounts.ready +
    taskCounts.suspended +
    taskCounts.done +
    taskCounts.archived;

  let l1Active = 0;
  let l2ScopedActive = 0;
  let proposed = 0;
  let quarantined = 0;
  let superseded = 0;

  // Graceful read-only compatibility for pre-v4 (no memory_entries) and pre-v6 (no path_globs_json) DBs.
  if (existingTables.has("memory_entries")) {
    const memCols = new Set(
      db.all<{ name: string }>("PRAGMA table_info(memory_entries)").map((c) => c.name),
    );
    const hasPathGlobsCol = memCols.has("path_globs_json");
    const hasTrustLevelCol = memCols.has("trust_level");
    const hasScopeIdCol = memCols.has("scope_id");

    const selectCols = [
      "tier",
      "state",
      hasTrustLevelCol ? "trust_level" : "'L4_HUMAN_VERIFIED' AS trust_level",
      hasPathGlobsCol ? "path_globs_json" : "NULL AS path_globs_json",
      hasScopeIdCol ? "scope_id" : "NULL AS scope_id",
    ].join(", ");

    // Active L4_HUMAN_VERIFIED L1/L2 rules are project-shared (matching `ac prime`),
    // whereas local lifecycle states (proposed/quarantined/superseded) stay scope-isolated
    // under default `current_scope` mode and aggregate across all branches under `--all-scopes`.
    const memoryRows = db.all<{
      tier: string;
      state: string;
      trust_level: string;
      path_globs_json: string | null;
      scope_id: string | null;
    }>(`SELECT ${selectCols} FROM memory_entries WHERE project_id = ?`, [bound.projectId]);

    for (const row of memoryRows) {
      if (row.state === "active") {
        if (row.trust_level === "L4_HUMAN_VERIFIED") {
          const hasGlobs = hasNonEmptyPathGlobs(row.path_globs_json);
          if (row.tier === "L1_HOT" && !hasGlobs) {
            l1Active += 1;
          } else if (row.tier === "L2_WARM" && hasGlobs) {
            l2ScopedActive += 1;
          }
        }
        continue;
      }
      const inCurrentScope =
        allScopes || row.scope_id === null || row.scope_id === bound.scopeId;
      if (!inCurrentScope) {
        continue;
      }
      if (row.state === "proposed") {
        proposed += 1;
      } else if (row.state === "quarantined") {
        quarantined += 1;
      } else if (row.state === "superseded") {
        superseded += 1;
      }
    }
  }

  const activeHandoffRow = !existingTables.has("handoffs")
    ? { c: 0 }
    : allScopes
      ? db.get<{ c: number }>(
          "SELECT COUNT(*) AS c FROM handoffs WHERE project_id = ? AND state = 'active'",
          [bound.projectId],
        )
      : db.get<{ c: number }>(
          "SELECT COUNT(*) AS c FROM handoffs WHERE project_id = ? AND scope_id = ? AND state = 'active'",
          [bound.projectId, bound.scopeId],
        );

  const whereClauses = ["project_id = ?"];
  const params: string[] = [bound.projectId];
  if (!allScopes) {
    whereClauses.push("(scope_id = ? OR scope_id IS NULL)");
    params.push(bound.scopeId);
  }
  if (windowStartIso !== null && windowEndIso !== null) {
    whereClauses.push("created_at >= ?");
    whereClauses.push("created_at <= ?");
    params.push(windowStartIso, windowEndIso);
  }
  const whereSql = whereClauses.join(" AND ");
  const hasAuditEventsTable = existingTables.has("audit_events");

  const eventRows = hasAuditEventsTable
    ? db.all<{ event_type: string; c: number }>(
        `SELECT event_type, COUNT(*) AS c FROM audit_events WHERE ${whereSql} GROUP BY event_type`,
        params,
      )
    : [];

  let totalAuditEvents = 0;
  let verifiedPassed = 0;
  let verifiedFailed = 0;
  let completed = 0;
  let completeRejected = 0;
  let cancelled = 0;
  let policyUpdated = 0;
  let handoffSavedEvents = 0;
  let secretBlocks = 0;
  let memoryQuarantines = 0;

  for (const row of eventRows) {
    const n = Number(row.c) || 0;
    totalAuditEvents += n;
    switch (row.event_type) {
      case "task.verified_passed":
        verifiedPassed += n;
        break;
      case "task.verified_failed":
        verifiedFailed += n;
        break;
      case "task.completed":
        completed += n;
        break;
      case "task.complete_rejected":
        completeRejected += n;
        break;
      case "task.cancelled":
        cancelled += n;
        break;
      case "task.acceptance_policy_updated":
        policyUpdated += n;
        break;
      case "handoff.saved":
        handoffSavedEvents += n;
        break;
      case "memory.write_blocked_secret":
      case "task.write_blocked_secret":
      case "handoff.write_blocked_secret":
      case "capsule.write_blocked_secret":
        secretBlocks += n;
        break;
      case "memory.quarantined":
        memoryQuarantines += n;
        break;
      default:
        break;
    }
  }

  // Count secret blocks emitted via memory.promotion_denied(reasonCode=SECRET_DETECTED).
  const promotionDeniedRows = hasAuditEventsTable
    ? db.all<{ payload_json: string }>(
        `SELECT payload_json FROM audit_events WHERE ${whereSql} AND event_type = 'memory.promotion_denied'`,
        params,
      )
    : [];
  for (const row of promotionDeniedRows) {
    try {
      const parsed = JSON.parse(row.payload_json) as { reasonCode?: unknown } | null;
      if (parsed && parsed.reasonCode === "SECRET_DETECTED") {
        secretBlocks += 1;
      }
    } catch {
      // Ignore malformed legacy payload.
    }
  }

  // Distinguish automated MemoryTrap prompt-injection quarantines from manual quarantines.
  let promptInjectionQuarantines = 0;
  if (memoryQuarantines > 0) {
    const quarantineRows = db.all<{ payload_json: string }>(
      `SELECT payload_json FROM audit_events WHERE ${whereSql} AND event_type = 'memory.quarantined'`,
      params,
    );
    for (const row of quarantineRows) {
      try {
        const parsed = JSON.parse(row.payload_json) as {
          reasonCode?: unknown;
          poisonFindings?: unknown;
        } | null;
        if (
          parsed &&
          (parsed.reasonCode === "MEMORY_TRAP_DETECTED" ||
            (Array.isArray(parsed.poisonFindings) && parsed.poisonFindings.length > 0))
        ) {
          promptInjectionQuarantines += 1;
        }
      } catch {
        // Ignore malformed legacy payload.
      }
    }
  }

  const rejectionRows = hasAuditEventsTable
    ? db.all<{ payload_json: string }>(
        `SELECT payload_json FROM audit_events WHERE ${whereSql} AND event_type = 'task.complete_rejected'`,
        params,
      )
    : [];
  const reasonCounts = new Map<string, number>();
  for (const row of rejectionRows) {
    let reasonCode = "UNKNOWN";
    try {
      const parsed: unknown = JSON.parse(row.payload_json);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        reasonCode = "CORRUPT_PAYLOAD";
      } else {
        const rawCode = (parsed as { reasonCode?: unknown }).reasonCode;
        if (
          typeof rawCode === "string" &&
          VERIFICATION_GATE_ERROR_CODES.has(rawCode as never)
        ) {
          reasonCode = rawCode;
        }
      }
    } catch {
      reasonCode = "CORRUPT_PAYLOAD";
    }
    reasonCounts.set(reasonCode, (reasonCounts.get(reasonCode) ?? 0) + 1);
  }

  // Prototype-safe, deterministic code-point-sorted map preserving conservation of counts.
  const sortedReasons: Record<string, number> = Object.create(null) as Record<string, number>;
  for (const [k, v] of [...reasonCounts.entries()].sort((a, b) => compareCodePoint(a[0], b[0]))) {
    Object.defineProperty(sortedReasons, k, {
      value: v,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  const verifyTotal = verifiedPassed + verifiedFailed;
  const passRatePct =
    verifyTotal > 0 ? Math.round((verifiedPassed / verifyTotal) * 1000) / 10 : null;

  // Read-only verification duration & first-pass quality distribution from existing audit_events (zero Schema migration).
  const MAX_VALID_VERIFY_DURATION_MS = 24 * 60 * 60 * 1000;
  const SLOW_VERIFY_THRESHOLD_MS = 10_000;
  const isValidDurationMs = (value: unknown): value is number =>
    typeof value === "number" &&
    Number.isFinite(value) &&
    value >= 0 &&
    value <= MAX_VALID_VERIFY_DURATION_MS;
  const durationSamples: number[] = [];
  const taskVerifyTimeline = new Map<string, { firstPassed: boolean; everPassed: boolean }>();
  if (hasAuditEventsTable && verifyTotal > 0) {
    const verifyEventRows = db.all<{
      entity_id: string;
      event_type: string;
      payload_json: string;
      after_json: string | null;
    }>(
      `SELECT entity_id, event_type, payload_json, after_json FROM audit_events WHERE ${whereSql} AND event_type IN ('task.verified_passed', 'task.verified_failed') ORDER BY rowid ASC`,
      params,
    );
    for (const row of verifyEventRows) {
      if (typeof row.entity_id === "string" && row.entity_id.length > 0) {
        const passed = row.event_type === "task.verified_passed";
        const existing = taskVerifyTimeline.get(row.entity_id);
        if (!existing) {
          taskVerifyTimeline.set(row.entity_id, { firstPassed: passed, everPassed: passed });
        } else if (passed) {
          existing.everPassed = true;
        }
      }
      let durationMs: number | null = null;
      try {
        const parsedPayload = JSON.parse(row.payload_json) as { durationMs?: unknown } | null;
        if (parsedPayload && isValidDurationMs(parsedPayload.durationMs)) {
          durationMs = parsedPayload.durationMs;
        }
      } catch {
        // Ignore malformed legacy payload.
      }
      if (durationMs === null && typeof row.after_json === "string" && row.after_json.length > 0) {
        try {
          const parsedAfter = JSON.parse(row.after_json) as {
            verificationEvidenceJson?: unknown;
            verificationEvidence?: { durationMs?: unknown } | null;
          } | null;
          const directDuration = parsedAfter?.verificationEvidence?.durationMs;
          if (isValidDurationMs(directDuration)) {
            durationMs = directDuration;
          } else if (
            typeof parsedAfter?.verificationEvidenceJson === "string" &&
            parsedAfter.verificationEvidenceJson.length > 0
          ) {
            const parsedEv = JSON.parse(parsedAfter.verificationEvidenceJson) as {
              durationMs?: unknown;
            } | null;
            if (parsedEv && isValidDurationMs(parsedEv.durationMs)) {
              durationMs = parsedEv.durationMs;
            }
          }
        } catch {
          // Ignore malformed legacy after_json.
        }
      }
      if (durationMs !== null) {
        durationSamples.push(durationMs);
      }
    }
  }
  durationSamples.sort((a, b) => a - b);
  const sampleCount = durationSamples.length;
  const percentileMs = (p: number): number | null => {
    if (sampleCount === 0) return null;
    const idx = Math.min(sampleCount - 1, Math.max(0, Math.ceil((p / 100) * sampleCount) - 1));
    return Math.round(durationSamples[idx]!);
  };
  let runningAvg = 0;
  for (let i = 0; i < sampleCount; i += 1) {
    runningAvg += (durationSamples[i]! - runningAvg) / (i + 1);
  }
  const durationStats: VerificationDurationStats = {
    sampleCount,
    avgMs: sampleCount > 0 ? Math.round(runningAvg) : null,
    p50Ms: percentileMs(50),
    p95Ms: percentileMs(95),
    maxMs: sampleCount > 0 ? Math.round(durationSamples[sampleCount - 1]!) : null,
  };

  let firstPassTasks = 0;
  let retryPassTasks = 0;
  let neverPassedTasks = 0;
  for (const state of taskVerifyTimeline.values()) {
    if (state.firstPassed) {
      firstPassTasks += 1;
    } else if (state.everPassed) {
      retryPassTasks += 1;
    } else {
      neverPassedTasks += 1;
    }
  }
  const tasksVerified = taskVerifyTimeline.size;
  const firstPassRatePct =
    tasksVerified > 0 ? Math.round((firstPassTasks / tasksVerified) * 1000) / 10 : null;
  let slowVerifyCount = 0;
  for (const v of durationSamples) {
    if (v > SLOW_VERIFY_THRESHOLD_MS) {
      slowVerifyCount += 1;
    }
  }
  const rejectionCategories = {
    failedVerification: 0,
    staleAfterEdit: 0,
    protectedPathBlocked: 0,
    unverifiedCompletion: 0,
    snapshotOrPolicyOther: 0,
  };
  for (const [code, count] of Object.entries(sortedReasons)) {
    const bucket: RejectionCategoryKey = Object.prototype.hasOwnProperty.call(
      REJECTION_CODE_CATEGORY,
      code,
    )
      ? REJECTION_CODE_CATEGORY[code as VerificationGateErrorCode]
      : "snapshotOrPolicyOther";
    rejectionCategories[bucket] += count;
  }
  const quality: VerificationQualityStats = {
    tasksVerified,
    firstPassTasks,
    retryPassTasks,
    neverPassedTasks,
    firstPassRatePct,
    slowVerifyThresholdMs: SLOW_VERIFY_THRESHOLD_MS,
    slowVerifyCount,
    rejectionCategories,
  };

  // Read-only human approval intervention stats (gracefully unavailable on pre-v9 DBs).
  let approvals: ApprovalInterventionStats;
  const hasApprovalTable =
    existingTables.has("approval_requests") &&
    (() => {
      const cols = new Set(
        db.all<{ name: string }>("PRAGMA table_info(approval_requests)").map((c) => c.name),
      );
      return (
        cols.has("project_id") &&
        cols.has("scope_id") &&
        cols.has("state") &&
        cols.has("expires_at") &&
        cols.has("created_at")
      );
    })();
  if (!hasApprovalTable) {
    approvals = {
      available: false,
      total: 0,
      pending: 0,
      approved: 0,
      rejected: 0,
      expired: 0,
    };
  } else {
    const approvalRows = db.all<{ state: string; expires_at: string }>(
      `SELECT state, expires_at FROM approval_requests WHERE ${whereSql}`,
      params,
    );
    let pendingCount = 0;
    let approvedCount = 0;
    let rejectedCount = 0;
    let expiredCount = 0;
    for (const row of approvalRows) {
      if (row.state === "consumed" || row.state === "approved") {
        approvedCount += 1;
      } else if (row.state === "rejected") {
        rejectedCount += 1;
      } else if (row.state === "expired") {
        expiredCount += 1;
      } else if (row.state === "pending") {
        const expiresMs = Date.parse(row.expires_at);
        if (Number.isFinite(expiresMs) && nowMs >= expiresMs) {
          expiredCount += 1;
        } else {
          pendingCount += 1;
        }
      }
    }
    approvals = {
      available: true,
      total: pendingCount + approvedCount + rejectedCount + expiredCount,
      pending: pendingCount,
      approved: approvedCount,
      rejected: rejectedCount,
      expired: expiredCount,
    };
  }

  const primeBudget = buildPrimeBudgetStats({
    db,
    bound,
    allScopes,
    existingTables,
    l2ScopedActiveSlots: l2ScopedActive,
  });

  return {
    scope: bound,
    scopeMode: allScopes ? "all_scopes" : "current_scope",
    windowDays: options.days ?? null,
    windowStartIso,
    windowEndIso,
    primeBudget,
    tasks: {
      total: taskTotal,
      ...taskCounts,
    },
    memories: {
      l1Active,
      l2ScopedActive,
      proposed,
      quarantined,
      superseded,
    },
    handoffs: {
      active: Number(activeHandoffRow?.c) || 0,
      savedEvents: handoffSavedEvents,
    },
    verification: {
      passed: verifiedPassed,
      failed: verifiedFailed,
      completed,
      completeRejected,
      cancelled,
      policyUpdated,
      passRatePct,
      durationStats,
      quality,
      completeRejectionReasons: sortedReasons,
    },
    approvals,
    security: {
      secretBlocks,
      memoryQuarantines,
      promptInjectionQuarantines,
    },
    totalAuditEvents,
  };
}

/**
 * Strictly read-only governance & continuity statistics aggregated from SQLite
 * tables and append-only `audit_events` inside a single `BEGIN DEFERRED` read
 * snapshot. Performs zero business-table writes and zero Schema migrations
 * (follows standard SQLite WAL read-only connection behavior).
 */
export function getScopedStats(options: GetScopedStatsOptions = {}): ScopedStatsSummary {
  if (options.days !== undefined) {
    if (!Number.isSafeInteger(options.days) || options.days < 1 || options.days > MAX_STATS_DAYS) {
      throw new StoreError(
        "INVALID_STATS_WINDOW",
        `days must be an integer between 1 and ${MAX_STATS_DAYS}`,
      );
    }
  }

  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  let inReadTx = false;
  try {
    db.exec("BEGIN DEFERRED");
    inReadTx = true;
    return computeScopedStatsInReadTx(db, bound, {
      ...(options.allScopes !== undefined ? { allScopes: options.allScopes } : {}),
      ...(options.days !== undefined ? { days: options.days } : {}),
    });
  } finally {
    if (inReadTx) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // Ignore rollback errors on read-only snapshot close.
      }
    }
    db.close();
  }
}
