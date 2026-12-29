import { parseArgs } from "node:util";

import { getScopedStats } from "../../core/index.js";
import {
  emitInvalidArgsError,
  parsePositiveIntFlag,
  rejectEmptyStringFlags,
  sanitizeCliErrorMessage,
  sanitizeTerminalInline,
  type CliIo,
} from "../shared.js";

const STATS_HELP_TEXT = `Usage:
  ac stats [--all-scopes] [--days <n>] [--cwd <path>] [--home <path>] [--json]

Show read-only governance, verification, and continuity statistics from local SQLite state
(zero business-table writes and zero Schema migrations).

Options:
  --all-scopes             Aggregate across all scopes in the bound project (default: current scope + project-shared rules)
  --days <n>               Limit audit event metrics to the last N days (1..3650)
  --cwd <path>             Target directory inside an initialized Git repository
  --home <path>            Override AgentCarry home directory
  --json                   Emit machine-readable JSON output
  -h, --help               Show stats help
`;

export function handleStatsCommand(args: readonly string[], io: CliIo): number {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: [...args],
      allowPositionals: false,
      options: {
        "all-scopes": { type: "boolean", default: false },
        days: { type: "string" },
        cwd: { type: "string" },
        home: { type: "string" },
        json: { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch {
    return emitInvalidArgsError("ac stats", io);
  }

  if (parsed.values.help) {
    io.stdout(STATS_HELP_TEXT);
    return 0;
  }

  if (rejectEmptyStringFlags(parsed.values, ["cwd", "home", "days"], io)) {
    return 2;
  }

  let days: number | undefined;
  if (typeof parsed.values.days === "string") {
    const val = parsePositiveIntFlag(parsed.values.days, "days", io);
    if (val === null) {
      return 2;
    }
    if (val > 3650) {
      io.stderr("Invalid --days value (must be an integer within 1..3650)\n");
      return 2;
    }
    days = val;
  }

  try {
    const stats = getScopedStats({
      ...(typeof parsed.values.cwd === "string" ? { cwd: parsed.values.cwd } : {}),
      ...(typeof parsed.values.home === "string" ? { homeDir: parsed.values.home } : {}),
      ...(parsed.values["all-scopes"] === true ? { allScopes: true } : {}),
      ...(days !== undefined ? { days } : {}),
    });

    if (parsed.values.json) {
      io.stdout(`${JSON.stringify(stats, null, 2)}\n`);
      return 0;
    }

    const scopeLabel =
      stats.scopeMode === "all_scopes"
        ? `all scopes in ${sanitizeTerminalInline(stats.scope.slug)}`
        : `${sanitizeTerminalInline(stats.scope.scopeId)} (${sanitizeTerminalInline(stats.scope.gitRef)})`;
    const windowLabel = stats.windowDays !== null ? `last ${stats.windowDays}d` : "all time";
    const passRateText =
      stats.verification.passRatePct !== null ? `${stats.verification.passRatePct}%` : "n/a";
    const rejectionEntries = Object.entries(stats.verification.completeRejectionReasons);
    const pb = stats.primeBudget;
    let primeBudgetLine: string;
    if (pb.status === "ok") {
      primeBudgetLine = `  Prime Budget: estimated=${pb.estimatedTotalTokens}/${pb.tokenBudget} (${pb.budgetUsagePct}%), static_prefix=${pb.estimatedStaticPrefixTokens}, L1=${pb.l1ActiveSlots}/${pb.l1MaxSlots} (${pb.l1EstimatedTokens}/${pb.l1MaxTokens} est. tok), L2_stored=${pb.l2ScopedActiveSlots}/${pb.l2MaxSlots} (prime_cap=${pb.l2PerPrimeBudget}, paths_not_evaluated), pruned=${pb.prunedItemCount}${pb.activeHandoffDropped ? " [WARNING: ACTIVE HANDOFF DROPPED]" : ""}`;
    } else if (pb.status === "over_budget") {
      primeBudgetLine = `  Prime Budget: OVER BUDGET (required=${pb.requiredTokens} > budget=${pb.tokenBudget}, static_prefix=${pb.estimatedStaticPrefixTokens}, L1=${pb.l1ActiveSlots}/${pb.l1MaxSlots})${pb.activeHandoffDropped ? " [WARNING: PRIME COULD NOT BE COMPILED; ACTIVE HANDOFF NOT DELIVERED]" : " [WARNING: PRIME COULD NOT BE COMPILED]"}`;
    } else if (pb.status === "not_applicable") {
      primeBudgetLine = "  Prime Budget: n/a (--all-scopes)";
    } else {
      primeBudgetLine = `  Prime Budget: not_available (${sanitizeTerminalInline(pb.reason)})`;
    }

    const qual = stats.verification.quality;
    const firstPassText =
      qual.firstPassRatePct !== null ? `${qual.firstPassRatePct}%` : "n/a";
    const rc = qual.rejectionCategories;
    const lines = [
      `AgentCarry Stats — ${sanitizeTerminalInline(stats.scope.slug)} [${scopeLabel}] (${windowLabel})`,
      `  Tasks:        total=${stats.tasks.total} (in_progress=${stats.tasks.inProgress}, ready=${stats.tasks.ready}, suspended=${stats.tasks.suspended}, done=${stats.tasks.done}, archived=${stats.tasks.archived})`,
      `  Verification: passed=${stats.verification.passed}, failed=${stats.verification.failed} (pass_rate=${passRateText}), completed=${stats.verification.completed}, complete_rejected=${stats.verification.completeRejected}, cancelled=${stats.verification.cancelled}, policy_updated=${stats.verification.policyUpdated}`,
      ...(stats.verification.durationStats.sampleCount > 0
        ? [
            `  Verify Time:  samples=${stats.verification.durationStats.sampleCount}, avg=${stats.verification.durationStats.avgMs}ms, p50=${stats.verification.durationStats.p50Ms}ms, p95=${stats.verification.durationStats.p95Ms}ms, max=${stats.verification.durationStats.maxMs}ms`,
          ]
        : []),
      ...(qual.tasksVerified > 0 || stats.verification.completeRejected > 0
        ? [
            `  Verify Qual:  first_pass=${firstPassText} (${qual.firstPassTasks}/${qual.tasksVerified} tasks, retry_pass=${qual.retryPassTasks}, never_passed=${qual.neverPassedTasks}), slow(>${Math.round(qual.slowVerifyThresholdMs / 1000)}s)=${qual.slowVerifyCount}, rej_buckets(failed_verify=${rc.failedVerification}, stale=${rc.staleAfterEdit}, protected=${rc.protectedPathBlocked}, unverified=${rc.unverifiedCompletion}, other=${rc.snapshotOrPolicyOther})`,
          ]
        : []),
      ...(rejectionEntries.length > 0
        ? [
            `  Rejections:   ${rejectionEntries.map(([code, count]) => `${sanitizeTerminalInline(code)}=${count}`).join(", ")}`,
          ]
        : []),
      ...(stats.approvals.available
        ? [
            `  Approvals:    total=${stats.approvals.total} (approved=${stats.approvals.approved}, rejected=${stats.approvals.rejected}, expired=${stats.approvals.expired}, pending=${stats.approvals.pending})`,
          ]
        : []),
      `  Memory:       L1_active=${stats.memories.l1Active}, L2_scoped_active=${stats.memories.l2ScopedActive}, proposed=${stats.memories.proposed}, quarantined=${stats.memories.quarantined}, superseded=${stats.memories.superseded}`,
      `  Handoffs:     active=${stats.handoffs.active}, saved_events=${stats.handoffs.savedEvents}`,
      `  Security:     secret_blocks=${stats.security.secretBlocks}, memory_quarantines=${stats.security.memoryQuarantines} (prompt_injection=${stats.security.promptInjectionQuarantines})`,
      primeBudgetLine,
      `  Audit Events: ${stats.totalAuditEvents}`,
      "",
    ];
    io.stdout(lines.join("\n"));
    return 0;
  } catch (error) {
    io.stderr(`ac stats failed: ${sanitizeCliErrorMessage((error as Error).message)}\n`);
    return 1;
  }
}
