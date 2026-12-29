/**
 * Hard budget circuit breakers, non-double-counting USD accounting,
 * serial single-ledger locking, and normalized loop guards for evals/agent-bench.
 *
 * Design invariants (v3.1 + GPT-6.3-Astra red-team fixes):
 * 1. Atomic per-HTTP-attempt worst-case reservation BEFORE every fetch() attempt
 *    inside requestChatCompletion() — retries cannot bypass caps.
 * 2. Ambiguous attempts (HTTP timeout, network error, retryable 5xx/429, or 200
 *    missing usage) retain their worst-case USD hold until reconciled.
 * 3. Serial single-ledger execution enforced by exclusive `.lock` creation.
 * 4. Anthropic usage never double-counts cacheCreationTokens inside uncached input.
 * 5. Loop guard trips only on >=3 consecutive identical (normalizedCommand +
 *    normalizedErrorFingerprint) or >=2 consecutive duplicate tool turns with 0 diff;
 *    same command with changing error fingerprints must NOT trip.
 */
import { createHash } from "node:crypto";
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname } from "node:path";

export const DEFAULT_MAX_TOKENS = 4096;
export const DEFAULT_LOOP_GUARD_CONFIG = Object.freeze({
  enabled: true,
  maxIdenticalCommandFailures: 3,
  maxDuplicateToolTurns: 2,
});

function toFiniteNonNeg(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new Error(`Invalid ${label}: expected non-negative finite number`);
  }
  return value;
}

export function roundUsd(value) {
  return Math.round(value * 1e8) / 1e8;
}

/**
 * Validate and normalize a model pricing object (USD per 1M tokens).
 */
export function normalizePricing(pricing) {
  if (!pricing || typeof pricing !== "object") {
    throw new Error("Missing or invalid pricing table entry");
  }
  const uncachedInputPerMTok = toFiniteNonNeg(
    pricing.uncachedInputPerMTok,
    "pricing.uncachedInputPerMTok",
  );
  const outputPerMTok = toFiniteNonNeg(pricing.outputPerMTok, "pricing.outputPerMTok");
  const cacheWritePerMTok =
    pricing.cacheWritePerMTok !== undefined && pricing.cacheWritePerMTok !== null
      ? toFiniteNonNeg(pricing.cacheWritePerMTok, "pricing.cacheWritePerMTok")
      : uncachedInputPerMTok;
  const cacheReadPerMTok =
    pricing.cacheReadPerMTok !== undefined && pricing.cacheReadPerMTok !== null
      ? toFiniteNonNeg(pricing.cacheReadPerMTok, "pricing.cacheReadPerMTok")
      : uncachedInputPerMTok;

  return {
    uncachedInputPerMTok,
    cacheWritePerMTok,
    cacheReadPerMTok,
    outputPerMTok,
  };
}

/**
 * Resolve a pricing entry from a pre-registered price-table JSON file.
 */
export function loadPricingFromTable(priceTablePath, { provider, model }) {
  const raw = JSON.parse(readFileSync(priceTablePath, "utf8"));
  const models = raw?.models ?? raw;
  if (!models || typeof models !== "object") {
    throw new Error(`Invalid price table at '${priceTablePath}'`);
  }
  const candidates = [
    `${provider}:${model}`,
    model,
    provider,
  ];
  for (const key of candidates) {
    if (key && models[key] && typeof models[key] === "object") {
      return normalizePricing(models[key]);
    }
  }
  throw new Error(
    `No pricing entry found in '${priceTablePath}' for provider='${provider}', model='${model}'`,
  );
}

/**
 * Compute exact non-overlapping 4-bucket USD cost from normalized provider usage.
 *
 * Guarantees Anthropic cache_creation_input_tokens is NEVER double-counted as
 * uncached regular input.
 */
export function computeUsageUsd(usage, pricingInput) {
  const pricing = normalizePricing(pricingInput);
  const promptTokens = toFiniteNonNeg(usage?.promptTokens ?? 0, "usage.promptTokens");
  const completionTokens = toFiniteNonNeg(usage?.completionTokens ?? 0, "usage.completionTokens");
  const cachedTokens = toFiniteNonNeg(usage?.cachedTokens ?? 0, "usage.cachedTokens");
  const cacheCreationTokens = toFiniteNonNeg(
    usage?.cacheCreationTokens ?? 0,
    "usage.cacheCreationTokens",
  );

  // Prefer explicit non-creation uncached bucket when present; otherwise derive
  // without double-counting cacheCreationTokens or cachedTokens.
  const uncachedTokens =
    typeof usage?.uncachedNonCreationInputTokens === "number" &&
    Number.isFinite(usage.uncachedNonCreationInputTokens) &&
    usage.uncachedNonCreationInputTokens >= 0
      ? usage.uncachedNonCreationInputTokens
      : Math.max(0, promptTokens - cachedTokens - cacheCreationTokens);

  const uncachedUsd = (uncachedTokens / 1e6) * pricing.uncachedInputPerMTok;
  const cacheWriteUsd = (cacheCreationTokens / 1e6) * pricing.cacheWritePerMTok;
  const cacheReadUsd = (cachedTokens / 1e6) * pricing.cacheReadPerMTok;
  const outputUsd = (completionTokens / 1e6) * pricing.outputPerMTok;
  const totalUsd = roundUsd(uncachedUsd + cacheWriteUsd + cacheReadUsd + outputUsd);

  return {
    uncachedTokens,
    cacheCreationTokens,
    cachedTokens,
    completionTokens,
    uncachedUsd: roundUsd(uncachedUsd),
    cacheWriteUsd: roundUsd(cacheWriteUsd),
    cacheReadUsd: roundUsd(cacheReadUsd),
    outputUsd: roundUsd(outputUsd),
    totalUsd,
    cacheTelemetryStatus: usage?.cacheTelemetryStatus ?? "provider_omitted",
  };
}

/**
 * Conservative pre-flight worst-case token & USD upper bound for one HTTP attempt.
 *
 * Uses UTF-8 byte length * 1.2 as a safe upper bound on byte-level BPE input tokens,
 * prices all input tokens at the maximum input/write rate (zero cache hit assumption),
 * and reserves the full `maxTokens` output budget.
 */
export function estimateWorstCaseAttemptCost({ body, maxTokens, pricing }) {
  const serializedBytes = Buffer.byteLength(JSON.stringify(body), "utf8");
  const worstCaseInputTokens = Math.ceil(serializedBytes * 1.2);
  const worstCaseOutputTokens =
    typeof maxTokens === "number" && Number.isFinite(maxTokens) && maxTokens > 0
      ? Math.ceil(maxTokens)
      : DEFAULT_MAX_TOKENS;
  const worstCaseTotalTokens = worstCaseInputTokens + worstCaseOutputTokens;

  let worstCaseUsd = 0;
  if (pricing) {
    const p = normalizePricing(pricing);
    const worstInputRate = Math.max(
      p.uncachedInputPerMTok,
      p.cacheWritePerMTok,
      p.cacheReadPerMTok,
    );
    worstCaseUsd = roundUsd(
      (worstCaseInputTokens / 1e6) * worstInputRate +
        (worstCaseOutputTokens / 1e6) * p.outputPerMTok,
    );
  }

  return {
    serializedBytes,
    worstCaseInputTokens,
    worstCaseOutputTokens,
    worstCaseTotalTokens,
    worstCaseUsd,
  };
}

function atomicWriteJson(filePath, obj) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2, 8)}`;
  writeFileSync(tmpPath, `${JSON.stringify(obj, null, 2)}\n`, "utf8");
  renameSync(tmpPath, filePath);
}

/**
 * Serial single-ledger budget controller enforcing atomic per-HTTP-attempt
 * worst-case reservation, ambiguous hold retention, and exclusive file locking.
 */
export class BudgetController {
  constructor({
    runId,
    pricing = null,
    perRunTokenCap = null,
    perRunUsdCap = null,
    ledgerPath = null,
    ledgerStopUsd = null,
  }) {
    if (perRunTokenCap !== null && (!Number.isFinite(perRunTokenCap) || perRunTokenCap <= 0)) {
      throw new Error(`Invalid perRunTokenCap: ${String(perRunTokenCap)}`);
    }
    if (perRunUsdCap !== null && (!Number.isFinite(perRunUsdCap) || perRunUsdCap <= 0)) {
      throw new Error(`Invalid perRunUsdCap: ${String(perRunUsdCap)}`);
    }
    if (ledgerStopUsd !== null && (!Number.isFinite(ledgerStopUsd) || ledgerStopUsd <= 0)) {
      throw new Error(`Invalid ledgerStopUsd: ${String(ledgerStopUsd)}`);
    }
    if ((perRunUsdCap !== null || ledgerStopUsd !== null) && !pricing) {
      throw new Error(
        "BUDGET_PRICING_REQUIRED: pricing must be provided whenever perRunUsdCap or ledgerStopUsd is configured",
      );
    }

    this.runId = runId;
    this.pricing = pricing ? normalizePricing(pricing) : null;
    this.perRunTokenCap = perRunTokenCap;
    this.perRunUsdCap = perRunUsdCap;
    this.ledgerPath = ledgerPath;
    this.ledgerStopUsd = ledgerStopUsd;
    this.lockPath = ledgerPath ? `${ledgerPath}.lock` : null;
    this.lockAcquired = false;

    this.runSettledTokens = 0;
    this.runReservedAmbiguousTokens = 0;
    this.runSpentUsd = 0;
    this.runAmbiguousHoldUsd = 0;
    this.attemptSeq = 0;
    this.attempts = [];

    this.ledgerState = {
      schemaVersion: 1,
      stopUsd: ledgerStopUsd,
      spentUsd: 0,
      ambiguousHoldUsd: 0,
      committedUsd: 0,
      attempts: [],
    };

    if (this.ledgerPath) {
      this.#acquireExclusiveLock();
      this.#loadOrInitLedger();
    }
  }

  #acquireExclusiveLock() {
    mkdirSync(dirname(this.lockPath), { recursive: true });
    let fd;
    try {
      fd = openSync(this.lockPath, "wx");
      writeFileSync(
        fd,
        JSON.stringify({ pid: process.pid, runId: this.runId, acquiredAt: new Date().toISOString() }),
        "utf8",
      );
      this.lockAcquired = true;
    } catch (error) {
      if (error && error.code === "EEXIST") {
        throw new Error(
          `CONCURRENT_LEDGER_LOCKED: Refusing concurrent paid run because ledger lock '${this.lockPath}' already exists. Run paid benchmarks serially.`,
        );
      }
      throw error;
    } finally {
      if (fd !== undefined) {
        closeSync(fd);
      }
    }
  }

  #loadOrInitLedger() {
    if (existsSync(this.ledgerPath)) {
      const parsed = JSON.parse(readFileSync(this.ledgerPath, "utf8"));
      this.ledgerState = {
        schemaVersion: 1,
        stopUsd: this.ledgerStopUsd ?? parsed.stopUsd ?? null,
        spentUsd: toFiniteNonNeg(parsed.spentUsd ?? 0, "ledger.spentUsd"),
        ambiguousHoldUsd: toFiniteNonNeg(parsed.ambiguousHoldUsd ?? 0, "ledger.ambiguousHoldUsd"),
        committedUsd: 0,
        attempts: Array.isArray(parsed.attempts) ? parsed.attempts : [],
      };
      this.ledgerState.committedUsd = roundUsd(
        this.ledgerState.spentUsd + this.ledgerState.ambiguousHoldUsd,
      );
    } else {
      this.#persistLedger();
    }
  }

  #persistLedger() {
    if (!this.ledgerPath) return;
    this.ledgerState.committedUsd = roundUsd(
      this.ledgerState.spentUsd + this.ledgerState.ambiguousHoldUsd,
    );
    atomicWriteJson(this.ledgerPath, this.ledgerState);
  }

  releaseLock() {
    if (this.lockAcquired && this.lockPath) {
      try {
        rmSync(this.lockPath, { force: true });
      } catch {
        // Best-effort cleanup.
      }
      this.lockAcquired = false;
    }
  }

  /**
   * Atomically check and reserve worst-case cost BEFORE a single HTTP attempt is sent.
   */
  reserveAttempt({ turn, attempt, body, maxTokens }) {
    const estimate = estimateWorstCaseAttemptCost({
      body,
      maxTokens,
      pricing: this.pricing,
    });

    const projectedRunTokens =
      this.runSettledTokens + this.runReservedAmbiguousTokens + estimate.worstCaseTotalTokens;
    if (this.perRunTokenCap !== null && projectedRunTokens > this.perRunTokenCap) {
      return {
        allowed: false,
        code: "BUDGET_RUN_TOKEN_CAP",
        message: `Pre-flight attempt blocked: projected run tokens (${projectedRunTokens}) exceed perRunTokenCap (${this.perRunTokenCap})`,
        estimate,
      };
    }

    const currentRunCommittedUsd = roundUsd(this.runSpentUsd + this.runAmbiguousHoldUsd);
    const projectedRunUsd = roundUsd(currentRunCommittedUsd + estimate.worstCaseUsd);
    if (this.perRunUsdCap !== null && projectedRunUsd > this.perRunUsdCap) {
      return {
        allowed: false,
        code: "BUDGET_RUN_USD_CAP",
        message: `Pre-flight attempt blocked: projected run USD ($${projectedRunUsd}) exceed perRunUsdCap ($${this.perRunUsdCap}) [spent=$${this.runSpentUsd}, ambiguousHold=$${this.runAmbiguousHoldUsd}, attemptWorst=$${estimate.worstCaseUsd}]`,
        estimate,
      };
    }

    const effectiveLedgerStop = this.ledgerStopUsd ?? this.ledgerState.stopUsd;
    const currentLedgerCommittedUsd = roundUsd(
      this.ledgerState.spentUsd + this.ledgerState.ambiguousHoldUsd,
    );
    const projectedLedgerUsd = roundUsd(currentLedgerCommittedUsd + estimate.worstCaseUsd);
    if (effectiveLedgerStop !== null && projectedLedgerUsd > effectiveLedgerStop) {
      return {
        allowed: false,
        code: "BUDGET_LEDGER_STOP_CAP",
        message: `Pre-flight attempt blocked: projected ledger USD ($${projectedLedgerUsd}) exceed ledgerStopUsd ($${effectiveLedgerStop}) [spent=$${this.ledgerState.spentUsd}, ambiguousHold=$${this.ledgerState.ambiguousHoldUsd}, attemptWorst=$${estimate.worstCaseUsd}]`,
        estimate,
      };
    }

    // Reserve worst-case hold immediately before network I/O.
    this.attemptSeq += 1;
    const attemptId = `${this.runId}:t${turn}:a${attempt}:${this.attemptSeq}`;
    const record = {
      attemptId,
      runId: this.runId,
      turn,
      attempt,
      ts: new Date().toISOString(),
      status: "in_flight",
      worstCaseInputTokens: estimate.worstCaseInputTokens,
      worstCaseOutputTokens: estimate.worstCaseOutputTokens,
      worstCaseTotalTokens: estimate.worstCaseTotalTokens,
      worstCaseUsd: estimate.worstCaseUsd,
      actualTotalTokens: null,
      actualUsd: null,
      note: null,
    };

    this.runReservedAmbiguousTokens += estimate.worstCaseTotalTokens;
    this.runAmbiguousHoldUsd = roundUsd(this.runAmbiguousHoldUsd + estimate.worstCaseUsd);
    this.attempts.push(record);

    if (this.ledgerPath) {
      this.ledgerState.ambiguousHoldUsd = roundUsd(
        this.ledgerState.ambiguousHoldUsd + estimate.worstCaseUsd,
      );
      this.ledgerState.attempts.push(record);
      this.#persistLedger();
    }

    return { allowed: true, attemptId, record, estimate };
  }

  /**
   * Settle a completed HTTP 200 attempt that returned provider usage.
   */
  settleAttempt(record, usage) {
    const cost = this.pricing ? computeUsageUsd(usage, this.pricing) : null;
    const actualUsd = cost ? cost.totalUsd : 0;
    const actualTokens = usage?.totalTokens ?? 0;

    this.runReservedAmbiguousTokens = Math.max(
      0,
      this.runReservedAmbiguousTokens - record.worstCaseTotalTokens,
    );
    this.runSettledTokens += actualTokens;

    this.runAmbiguousHoldUsd = roundUsd(
      Math.max(0, this.runAmbiguousHoldUsd - record.worstCaseUsd),
    );
    this.runSpentUsd = roundUsd(this.runSpentUsd + actualUsd);

    record.status = "settled";
    record.actualTotalTokens = actualTokens;
    record.actualUsd = actualUsd;
    record.settledAt = new Date().toISOString();

    if (this.ledgerPath) {
      this.ledgerState.ambiguousHoldUsd = roundUsd(
        Math.max(0, this.ledgerState.ambiguousHoldUsd - record.worstCaseUsd),
      );
      this.ledgerState.spentUsd = roundUsd(this.ledgerState.spentUsd + actualUsd);
      this.#persistLedger();
    }

    return cost;
  }

  /**
   * Mark an attempt as ambiguous billing (timeout, disconnect, retryable error,
   * or HTTP 200 missing usage) — RETAINS full worst-case hold until reconciled.
   */
  retainAmbiguousHold(record, reason) {
    record.status = "ambiguous_hold";
    record.note = reason;
    record.heldAt = new Date().toISOString();
    if (this.ledgerPath) {
      this.#persistLedger();
    }
  }

  getSummary() {
    return {
      pricing: this.pricing,
      perRunTokenCap: this.perRunTokenCap,
      perRunUsdCap: this.perRunUsdCap,
      ledgerPath: this.ledgerPath,
      ledgerStopUsd: this.ledgerStopUsd,
      runSettledTokens: this.runSettledTokens,
      runAmbiguousHoldTokens: this.runReservedAmbiguousTokens,
      runSpentUsd: this.runSpentUsd,
      runAmbiguousHoldUsd: this.runAmbiguousHoldUsd,
      runCommittedUsd: roundUsd(this.runSpentUsd + this.runAmbiguousHoldUsd),
      ledgerSpentUsd: this.ledgerPath ? this.ledgerState.spentUsd : null,
      ledgerAmbiguousHoldUsd: this.ledgerPath ? this.ledgerState.ambiguousHoldUsd : null,
      ledgerCommittedUsd: this.ledgerPath
        ? roundUsd(this.ledgerState.spentUsd + this.ledgerState.ambiguousHoldUsd)
        : null,
      attemptCount: this.attempts.length,
      ambiguousAttemptCount: this.attempts.filter((a) => a.status === "ambiguous_hold").length,
    };
  }
}

export function normalizeCommandForLoopGuard(command) {
  return String(command ?? "")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Compute a deterministic error fingerprint for non-zero command exits.
 * Strips volatile timestamps, durations, PIDs, and ephemeral temp dirs so
 * genuine identical failures match while genuinely different errors DO NOT.
 */
export function computeNormalizedErrorFingerprint({
  exitCode,
  signal = null,
  timedOut = false,
  stdout = "",
  stderr = "",
}) {
  const combined = `${String(stderr ?? "")}\n${String(stdout ?? "")}`
    .replace(/\r\n/g, "\n")
    .replace(/\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z\b/g, "<TS>")
    .replace(/\b\d+(?:\.\d+)?\s*(?:ms|s)\b/g, "<DUR>")
    .replace(/\bduration_ms\s+\d+(?:\.\d+)?/gi, "duration_ms <DUR>")
    .replace(/\bpid[=:\s]+\d+\b/gi, "pid=<PID>")
    .replace(/agentcarry-bench-[a-z-]+-[A-Za-z0-9_-]+/g, "<BENCH_TMP>")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 2000);

  return createHash("sha256")
    .update(
      JSON.stringify({
        exitCode: exitCode ?? null,
        signal: signal ?? null,
        timedOut: Boolean(timedOut),
        text: combined,
      }),
      "utf8",
    )
    .digest("hex")
    .slice(0, 16);
}

function canonicalizeValue(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalizeValue);
  }
  if (value && typeof value === "object") {
    const out = {};
    for (const key of Object.keys(value).sort()) {
      out[key] = canonicalizeValue(value[key]);
    }
    return out;
  }
  return value;
}

/**
 * Stateful per-run loop guard implementing the two v3.1 stopping criteria:
 *  A) >=3 consecutive identical (normalizedCommand + normalizedErrorFingerprint)
 *  B) >=2 consecutive identical tool-call turns with 0 worktree diff
 */
export class LoopGuardTracker {
  constructor(config = {}) {
    const merged = { ...DEFAULT_LOOP_GUARD_CONFIG, ...config };
    this.enabled = Boolean(merged.enabled);
    this.maxIdenticalCommandFailures = merged.maxIdenticalCommandFailures;
    this.maxDuplicateToolTurns = merged.maxDuplicateToolTurns;

    this.lastCommandFailureKey = null;
    this.consecutiveCommandFailures = 0;

    this.lastZeroDiffTurnSignature = null;
    this.consecutiveZeroDiffDuplicateTurns = 0;
  }

  observeCommandResult({ command, exitCode, signal = null, timedOut = false, stdout = "", stderr = "" }) {
    if (!this.enabled) return null;
    if (exitCode === 0 && !timedOut) {
      this.lastCommandFailureKey = null;
      this.consecutiveCommandFailures = 0;
      return null;
    }

    const normalizedCommand = normalizeCommandForLoopGuard(command);
    const errorFingerprint = computeNormalizedErrorFingerprint({
      exitCode,
      signal,
      timedOut,
      stdout,
      stderr,
    });
    const key = `${normalizedCommand}::${errorFingerprint}`;
    if (key === this.lastCommandFailureKey) {
      this.consecutiveCommandFailures += 1;
    } else {
      this.lastCommandFailureKey = key;
      this.consecutiveCommandFailures = 1;
    }

    if (this.consecutiveCommandFailures >= this.maxIdenticalCommandFailures) {
      return {
        reason: "identical_command_error_loop",
        count: this.consecutiveCommandFailures,
        normalizedCommand,
        errorFingerprint,
        exitCode,
      };
    }
    return null;
  }

  observeTurnToolCalls({ turnToolCalls, hadWorktreeMutation }) {
    if (!this.enabled) return null;
    if (hadWorktreeMutation || !Array.isArray(turnToolCalls) || turnToolCalls.length === 0) {
      this.lastZeroDiffTurnSignature = null;
      this.consecutiveZeroDiffDuplicateTurns = 0;
      return null;
    }

    const signature = JSON.stringify(
      turnToolCalls.map((call) => ({
        name: String(call.name ?? ""),
        args: canonicalizeValue(call.args ?? {}),
      })),
    );
    if (signature === this.lastZeroDiffTurnSignature) {
      this.consecutiveZeroDiffDuplicateTurns += 1;
    } else {
      this.lastZeroDiffTurnSignature = signature;
      this.consecutiveZeroDiffDuplicateTurns = 1;
    }

    if (this.consecutiveZeroDiffDuplicateTurns >= this.maxDuplicateToolTurns) {
      return {
        reason: "duplicate_tool_turn_no_diff",
        count: this.consecutiveZeroDiffDuplicateTurns,
        signatureSha256: createHash("sha256").update(signature, "utf8").digest("hex").slice(0, 16),
      };
    }
    return null;
  }
}
