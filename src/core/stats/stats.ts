import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import { StoreError } from "../db/errors.js";
import { resolveBoundScope, type BoundScopeResolution } from "../scope/init.js";
import { VERIFICATION_GATE_ERROR_CODES } from "../verify/policy.js";

export interface GetScopedStatsOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly allScopes?: boolean;
  readonly days?: number;
}

export interface ScopedStatsSummary {
  readonly scope: BoundScopeResolution;
  readonly scopeMode: "current_scope" | "all_scopes";
  readonly windowDays: number | null;
  readonly windowStartIso: string | null;
  readonly windowEndIso: string | null;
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
    readonly completeRejectionReasons: Readonly<Record<string, number>>;
  };
  readonly security: {
    readonly secretBlocks: number;
    readonly memoryQuarantines: number;
    readonly promptInjectionQuarantines: number;
  };
  readonly totalAuditEvents: number;
}

const MAX_STATS_DAYS = 3650;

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

  const bound = resolveBoundScope({
    ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
    ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
  });
  const allScopes = options.allScopes === true;
  const nowMs = Date.now();
  const windowEndIso = options.days !== undefined ? new Date(nowMs).toISOString() : null;
  const windowStartIso =
    options.days !== undefined
      ? new Date(nowMs - options.days * 86_400_000).toISOString()
      : null;

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  let inReadTx = false;
  try {
    db.exec("BEGIN DEFERRED");
    inReadTx = true;

    const taskRows = allScopes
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
    const memoryTableRow = db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'",
    );
    if (memoryTableRow) {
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

    const activeHandoffRow = allScopes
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

    const eventRows = db.all<{ event_type: string; c: number }>(
      `SELECT event_type, COUNT(*) AS c FROM audit_events WHERE ${whereSql} GROUP BY event_type`,
      params,
    );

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
    const promotionDeniedRows = db.all<{ payload_json: string }>(
      `SELECT payload_json FROM audit_events WHERE ${whereSql} AND event_type = 'memory.promotion_denied'`,
      params,
    );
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

    const rejectionRows = db.all<{ payload_json: string }>(
      `SELECT payload_json FROM audit_events WHERE ${whereSql} AND event_type = 'task.complete_rejected'`,
      params,
    );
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

    return {
      scope: bound,
      scopeMode: allScopes ? "all_scopes" : "current_scope",
      windowDays: options.days ?? null,
      windowStartIso,
      windowEndIso,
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
        completeRejectionReasons: sortedReasons,
      },
      security: {
        secretBlocks,
        memoryQuarantines,
        promptInjectionQuarantines,
      },
      totalAuditEvents,
    };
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
