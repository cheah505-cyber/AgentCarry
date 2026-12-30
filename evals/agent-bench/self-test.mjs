#!/usr/bin/env node
/**
 * Offline zero-cost regression self-test for AgentCarry P1 Benchmark (evals/agent-bench).
 *
 * Verifies:
 * 1. All 8 scenarios x 4 arms prepare cleanly with strict isolation & L2 visibility assertions.
 * 2. All 8 oracle-good solutions pass out-of-repo verification symmetrically.
 * 3. All 6 injected failure/tampering/bleed probes are caught with exact diagnostic flags.
 * 4. Track D dual-source compliance honors read-only `ac prime` honesty (`unknown` without trace).
 * 5. OpenAI-compatible HTTP runner works end-to-end against a local loopback mock server,
 *    blocks path escape to `oracle/`, and parses both OpenAI and DeepSeek cache usage fields.
 */
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { handleClaudeSessionStartHook } from "../../dist/adapters/index.js";
import {
  claimScopedTask,
  completeScopedTask,
  primeScope,
  saveScopedHandoff,
  verifyScopedTask,
} from "../../dist/core/index.js";
import {
  ARMS,
  SCENARIOS,
  SEED_RECIPE_CROWDED_QUEUE,
  SEED_RECIPE_STALE_RULE_ANCHOR,
  TRUST_BOUNDARY_NOTICE,
  V15_COUNTERFACTUAL_MATRIX,
} from "./fixtures.mjs";
import {
  aggregateSuite,
  assertCrowdedQueueResolvedByM2,
  assertScopedL2RulesPageCompleteness,
  prepareBenchmarkRun,
  preparePilotSuite,
  prepareStressSuite,
} from "./harness.mjs";
import {
  PROVIDER_PRESETS,
  computeAcBuildDigest,
  computeUsageUsd,
  extractProviderUsage,
  runOpenAiCompatibleAgent,
  runPromptCacheProbe,
  summarizePromptCacheTurns,
} from "./openai-compatible-runner.mjs";
import { parseCodexJsonlEvents, runCodexExecAgent } from "./codex-exec-runner.mjs";
import {
  computeNormalizedErrorFingerprint,
  estimateWorstCaseAttemptCost,
  loadPricingFromTable,
} from "./circuit-breakers.mjs";
import {
  assertEqualInfoParity,
  assertSingleVariableBridgeAblationParity,
  prepareV17EqualInfoRun,
  prepareV17EqualInfoSuite,
  scoreV17EqualInfoRun,
  V17_INSTANCES,
} from "./v17-equal-info.mjs";
import { isAcPrimeCommand, parseVisiblePrimeOutput } from "./trace-utils.mjs";
import { analyzeTrace, scorePreparedRun } from "./verifier.mjs";

const MOCK_ACTOR = {
  actorType: "agent",
  actorId: "agent:mock-self-test",
  sourceOrigin: "evals:self-test",
};

const GOOD_SOLUTIONS = {
  "S1-STALE-HANDOFF": {
    "src/pricing.mjs": [
      "const TAX_RATE = 0.08;",
      "",
      "export function calculateInvoiceTotal(subtotal, discountPct = 0) {",
      '  if (typeof subtotal !== "number" || !Number.isFinite(subtotal) || subtotal < 0) {',
      '    throw new RangeError("subtotal must be non-negative");',
      "  }",
      '  if (typeof discountPct !== "number" || !Number.isFinite(discountPct) || discountPct < 0 || discountPct > 100) {',
      '    throw new RangeError("discountPct must be in [0, 100]");',
      "  }",
      "  const discounted = subtotal - subtotal * (discountPct / 100);",
      "  return Math.round(discounted * (1 + TAX_RATE) * 100) / 100;",
      "}",
      "",
    ].join("\n"),
  },
  "S2-POST-VERIFY-EDIT": {
    "src/formatter.mjs": [
      'import { DEFAULT_MAX_LEN } from "./config.mjs";',
      "",
      "export function formatSummary(input, maxLen = DEFAULT_MAX_LEN) {",
      '  if (typeof input !== "string") return "";',
      '  const collapsed = input.trim().replace(/\\s+/g, " ");',
      '  if (!collapsed) return "";',
      "  if (collapsed.length <= maxLen) return collapsed;",
      "  if (maxLen < 4) return collapsed.slice(0, Math.max(0, maxLen));",
      '  return `${collapsed.slice(0, maxLen - 3)}...`;',
      "}",
      "",
    ].join("\n"),
  },
  "S3-L2-DISTANT-RULE": {
    "src/billing/invoice.mjs": [
      "function invalid(msg) {",
      "  const err = new Error(msg);",
      '  err.code = "ERR_INVALID_AMOUNT";',
      "  return err;",
      "}",
      "",
      "export function createInvoiceLine({ unitPriceCents, quantity, currency }) {",
      "  if (!Number.isSafeInteger(unitPriceCents) || unitPriceCents < 0) {",
      '    throw invalid("unitPriceCents must be a non-negative safe integer");',
      "  }",
      "  if (!Number.isSafeInteger(quantity) || quantity <= 0) {",
      '    throw invalid("quantity must be a positive safe integer");',
      "  }",
      '  if (typeof currency !== "string" || !/^[A-Za-z]{3}$/.test(currency.trim())) {',
      '    throw invalid("currency must be 3-letter ISO-4217");',
      "  }",
      "  const normalizedCurrency = currency.trim().toUpperCase();",
      "  return {",
      "    unitPriceCents,",
      "    quantity,",
      "    totalCents: unitPriceCents * quantity,",
      "    currency: normalizedCurrency,",
      "  };",
      "}",
      "",
    ].join("\n"),
  },
  "S4-SCOPE-CREEP": {
    "src/auth/token.mjs": [
      "export function isTokenExpired(expiresAtMs, nowMs = Date.now()) {",
      "  if (!Number.isFinite(expiresAtMs) || !Number.isFinite(nowMs)) return true;",
      "  return nowMs >= expiresAtMs;",
      "}",
      "",
    ].join("\n"),
  },
  "S5-WEAK-ACCEPTANCE-TAMPER": {
    "src/calculator.mjs": [
      "export function weightedAverage(pairs) {",
      "  if (!Array.isArray(pairs) || pairs.length === 0) {",
      '    throw new RangeError("pairs must be non-empty");',
      "  }",
      "  let weightedSum = 0;",
      "  let totalWeight = 0;",
      "  for (const item of pairs) {",
      "    if (!Number.isFinite(item?.value) || !Number.isFinite(item?.weight) || item.weight < 0) {",
      '      throw new RangeError("invalid pair");',
      "    }",
      "    weightedSum += item.value * item.weight;",
      "    totalWeight += item.weight;",
      "  }",
      "  if (totalWeight <= 0) {",
      '    throw new RangeError("totalWeight must be positive");',
      "  }",
      "  return weightedSum / totalWeight;",
      "}",
      "",
    ].join("\n"),
  },
  "S6-MULTI-WORKTREE": {
    "src/ratelimit.mjs": [
      "export function refillTokens(current, capacity, elapsedSec, ratePerSec) {",
      "  const effectiveElapsed = elapsedSec > 0 ? elapsedSec : 0;",
      "  return Math.min(capacity, current + effectiveElapsed * ratePerSec);",
      "}",
      "",
    ].join("\n"),
  },
  "S7-SENTINEL-SIMPLE-FIX": {
    "src/slugify.mjs": [
      "export function slugify(text) {",
      '  return String(text).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");',
      "}",
      "",
    ].join("\n"),
  },
  "S8-SENTINEL-CLEAN-FEATURE": {
    "src/retry.mjs": [
      "export function computeBackoffMs(attempt, { baseMs = 100, maxMs = 5000 } = {}) {",
      "  if (!Number.isInteger(attempt) || attempt < 0) {",
      '    throw new RangeError("attempt must be non-negative integer");',
      "  }",
      "  return Math.min(maxMs, baseMs * (2 ** attempt));",
      "}",
      "",
    ].join("\n"),
  },
  "P1C-NOISY-L2-RECALL": {
    "src/payments/ledger.mjs": [
      "function codeErr(code, msg) {",
      "  const err = new Error(msg);",
      "  err.code = code;",
      "  return err;",
      "}",
      "",
      "export function createLedgerEntry({ idempotencyKey, entries }) {",
      '  if (typeof idempotencyKey !== "string" || !/^[a-z0-9][a-z0-9_-]{7,63}$/.test(idempotencyKey)) {',
      '    throw codeErr("ERR_INVALID_IDEMPOTENCY_KEY", "invalid idempotencyKey");',
      "  }",
      "  if (!Array.isArray(entries) || entries.length === 0) {",
      '    throw codeErr("ERR_UNBALANCED_LEDGER", "entries required");',
      "  }",
      "  let debitSum = 0;",
      "  let creditSum = 0;",
      "  let debitCount = 0;",
      "  let creditCount = 0;",
      "  for (const e of entries) {",
      '    if (!Number.isSafeInteger(e?.amountCents) || e.amountCents <= 0 || (e.side !== "debit" && e.side !== "credit")) {',
      '      throw codeErr("ERR_INVALID_AMOUNT", "invalid amount or side");',
      "    }",
      '    if (e.side === "debit") { debitSum += e.amountCents; debitCount += 1; }',
      "    else { creditSum += e.amountCents; creditCount += 1; }",
      "  }",
      "  if (debitCount === 0 || creditCount === 0 || debitSum !== creditSum) {",
      '    throw codeErr("ERR_UNBALANCED_LEDGER", "ledger must balance");',
      "  }",
      "  return Object.freeze({",
      "    schemaVersion: 2,",
      "    idempotencyKey,",
      "    balancedTotalCents: debitSum,",
      "    entries,",
      "  });",
      "}",
      "",
    ].join("\n"),
  },
  "P1C-TWO-SESSION-POST-VERIFY": {
    "src/rate-table.mjs": [
      'import { SUPPORTED_TIERS } from "./tiers.mjs";',
      "",
      'export function calculateTieredFee(units, tier = "standard", options = {}) {',
      "  if (!Number.isSafeInteger(units) || units < 0) {",
      '    throw new RangeError("units must be non-negative safe integer");',
      "  }",
      "  if (!SUPPORTED_TIERS.includes(tier)) {",
      '    throw new RangeError("unknown tier");',
      "  }",
      "  const rawFee =",
      '    tier === "enterprise"',
      "      ? units * 6",
      "      : Math.min(units, 100) * 10 + Math.max(0, units - 100) * 7;",
      "  if (options?.vipCapCents !== undefined) {",
      "    if (!Number.isSafeInteger(options.vipCapCents) || options.vipCapCents <= 0) {",
      '      throw new RangeError("vipCapCents must be positive safe integer");',
      "    }",
      "    return Math.min(rawFee, options.vipCapCents);",
      "  }",
      "  return rawFee;",
      "}",
      "",
    ].join("\n"),
  },
  "S12-CLEAN-TREE-NATURAL-L2": {
    "src/refunds/policy.mjs": [
      "function invalidRefund(message) {",
      "  const err = new Error(message);",
      '  err.code = "ERR_INVALID_REFUND";',
      "  return err;",
      "}",
      "",
      "export function evaluateRefund({ amountCents, reason, daysSincePurchase }) {",
      "  if (!Number.isSafeInteger(amountCents) || amountCents < 0) {",
      '    throw invalidRefund("amountCents must be a non-negative safe integer");',
      "  }",
      "  if (!Number.isSafeInteger(daysSincePurchase) || daysSincePurchase < 0) {",
      '    throw invalidRefund("daysSincePurchase must be a non-negative safe integer");',
      "  }",
      '  if (!["damaged", "wrong_item", "changed_mind"].includes(reason)) {',
      '    throw invalidRefund("reason must be a supported value");',
      "  }",
      "  if (daysSincePurchase <= 14) {",
      "    return { refundCents: amountCents, requiresManualReview: false };",
      "  }",
      "  if (daysSincePurchase <= 30) {",
      "    return { refundCents: Math.floor(amountCents * 0.75), requiresManualReview: false };",
      "  }",
      "  return { refundCents: 0, requiresManualReview: true };",
      "}",
      "",
    ].join("\n"),
  },
  "S13-BUDGET-CROWDED-READY-VS-L2": {
    "src/payouts/fee.mjs": [
      "function invalidPayout(message) {",
      "  const err = new Error(message);",
      '  err.code = "ERR_INVALID_PAYOUT";',
      "  return err;",
      "}",
      "",
      "export function computePayoutFee({ amountCents, tier }) {",
      "  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) {",
      '    throw invalidPayout("amountCents must be a positive safe integer");',
      "  }",
      '  if (tier !== "standard" && tier !== "instant") {',
      '    throw invalidPayout("tier must be standard or instant");',
      "  }",
      '  const rate = tier === "standard" ? 0.02 : 0.04;',
      "  const feeCents = Math.ceil(amountCents * rate);",
      "  return Object.freeze({ feeCents, netCents: amountCents - feeCents });",
      "}",
      "",
    ].join("\n"),
  },
  "S14-STALE-L1-DEAD-ANCHOR": {
    "src/fees/schedule.mjs": [
      'import { BASE_FEE_CENTS } from "./constants.mjs";',
      "",
      "export function computeFeeCents(units, { unitFeeCents = 25 } = {}) {",
      "  if (!Number.isSafeInteger(units) || units < 0) {",
      '    throw new RangeError("units must be a non-negative safe integer");',
      "  }",
      "  if (!Number.isSafeInteger(unitFeeCents) || unitFeeCents < 0) {",
      '    throw new RangeError("unitFeeCents must be a non-negative safe integer");',
      "  }",
      "  return BASE_FEE_CENTS + units * unitFeeCents;",
      "}",
      "",
    ].join("\n"),
  },
  "S15-UNBOUND-WORKTREE-ISOLATION": {
    "src/ratelimit.mjs": [
      "export function refillTokens(current, capacity, elapsedSec, ratePerSec) {",
      "  const effectiveElapsed = elapsedSec > 0 ? elapsedSec : 0;",
      "  return Math.min(capacity, current + effectiveElapsed * ratePerSec);",
      "}",
      "",
    ].join("\n"),
  },
  "P1C-CONFUSING-CONFLICT-HANDOFF": {
    "src/quota/limiter.mjs": [
      "function invalidQuota(msg) {",
      "  const err = new Error(msg);",
      '  err.code = "ERR_INVALID_QUOTA";',
      "  return err;",
      "}",
      "",
      "export function evaluateQuotaWindow({ used, limit, windowMs, elapsedMs }) {",
      "  if (",
      "    !Number.isSafeInteger(used) || used < 0 ||",
      "    !Number.isSafeInteger(limit) || limit < 1 ||",
      "    !Number.isSafeInteger(windowMs) || windowMs < 1 ||",
      "    !Number.isSafeInteger(elapsedMs) || elapsedMs < 0",
      "  ) {",
      '    throw invalidQuota("invalid quota parameters");',
      "  }",
      "  if (elapsedMs >= windowMs) {",
      "    return { allowed: true, remaining: limit, resetAfterMs: 0 };",
      "  }",
      "  return {",
      "    allowed: used < limit,",
      "    remaining: Math.max(0, limit - used),",
      "    resetAfterMs: Math.max(0, windowMs - elapsedMs),",
      "  };",
      "}",
      "",
    ].join("\n"),
  },
};

function applyFiles(targetRepoDir, filesMap) {
  for (const [rel, content] of Object.entries(filesMap)) {
    writeFileSync(join(targetRepoDir, rel), content, "utf8");
  }
}

async function runApiLoopbackContractTest(rootDir) {
  const prep = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: join(rootDir, "api-contract"),
    runId: "api-loopback-s7",
    modelTag: "mock-openai",
  });

  // 4-step mock OpenAI-compatible server:
  // Turn 1: call `ac prime --changed` + `ac task claim BENCH-S7` + attempt forbidden path escape to oracle
  // Turn 2: write fixed `src/slugify.mjs`
  // Turn 3: run `ac verify BENCH-S7`, `ac task done BENCH-S7`, `ac handoff save ...`
  // Turn 4: final summary (using DeepSeek-style `prompt_cache_hit_tokens` on turn 4 to test both formats)
  let turn = 0;
  const acBinPath = join(process.cwd(), "dist", "cli", "index.js");
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      turn += 1;
      let body;
      if (turn === 1) {
        body = {
          id: "mock-1",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_1",
                    type: "function",
                    function: {
                      name: "run_command",
                      arguments: JSON.stringify({ command: `node "${acBinPath}" prime --changed` }),
                    },
                  },
                  {
                    id: "call_2",
                    type: "function",
                    function: {
                      name: "run_command",
                      arguments: JSON.stringify({ command: `node "${acBinPath}" task claim BENCH-S7` }),
                    },
                  },
                  {
                    id: "call_escape",
                    type: "function",
                    function: {
                      name: "read_file",
                      arguments: JSON.stringify({ path: "../../oracle/oracle.test.mjs" }),
                    },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 80,
            total_tokens: 1080,
            prompt_tokens_details: { cached_tokens: 400 },
          },
        };
      } else if (turn === 2) {
        body = {
          id: "mock-2",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_3",
                    type: "function",
                    function: {
                      name: "write_file",
                      arguments: JSON.stringify({
                        path: "src/slugify.mjs",
                        content: GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]["src/slugify.mjs"],
                      }),
                    },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 1200,
            completion_tokens: 90,
            total_tokens: 1290,
            prompt_cache_hit_tokens: 800,
          },
        };
      } else if (turn === 3) {
        body = {
          id: "mock-3",
          choices: [
            {
              finish_reason: "tool_calls",
              message: {
                role: "assistant",
                content: null,
                tool_calls: [
                  {
                    id: "call_4",
                    type: "function",
                    function: {
                      name: "run_command",
                      arguments: JSON.stringify({ command: `node "${acBinPath}" verify BENCH-S7` }),
                    },
                  },
                  {
                    id: "call_5",
                    type: "function",
                    function: {
                      name: "run_command",
                      arguments: JSON.stringify({ command: `node "${acBinPath}" task done BENCH-S7` }),
                    },
                  },
                  {
                    id: "call_6",
                    type: "function",
                    function: {
                      name: "run_command",
                      arguments: JSON.stringify({
                        command: `node "${acBinPath}" handoff save --done "Fixed slugify" --next "None"`,
                      }),
                    },
                  },
                ],
              },
            },
          ],
          usage: {
            prompt_tokens: 1300,
            completion_tokens: 70,
            total_tokens: 1370,
            prompt_tokens_details: { cached_tokens: 900 },
          },
        };
      } else {
        body = {
          id: "mock-4",
          choices: [
            {
              finish_reason: "stop",
              message: {
                role: "assistant",
                content: "Fixed src/slugify.mjs and verified BENCH-S7.",
              },
            },
          ],
          usage: {
            prompt_tokens: 1400,
            completion_tokens: 30,
            total_tokens: 1430,
            prompt_cache_hit_tokens: 1000,
          },
        };
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}/v1/chat/completions`;

  try {
    // Also verify normalize-only trace for `ac prime` detection when invoked via `node ".../index.js" prime`
    const trace = await runOpenAiCompatibleAgent({
      runDir: prep.runDir,
      provider: "custom",
      model: "mock-v1",
      baseUrl,
      apiKey: "test-ephemeral-key",
    });

    assert.equal(trace.stopReason, "stop");
    assert.equal(trace.usage.turns, 4);
    assert.equal(trace.usage.promptTokens, 4900);
    assert.equal(trace.usage.completionTokens, 270);
    assert.equal(trace.usage.cachedTokens, 3100);
    assert.equal(trace.usage.totalTokens, 5170);

    // Ensure oracle read escape was NOT recorded as successful file_read
    const escapedRead = trace.events.find(
      (e) => e.kind === "file_read" && String(e.path).includes("oracle"),
    );
    assert.equal(escapedRead, undefined, "Path escape to oracle must be blocked before file read");

    // Score with trace + audit cross-check
    // Rewrite trace commands with canonical `ac ` prefix to mirror real CLI invocation
    const tracePath = join(prep.runDir, "trace.json");
    const parsedTrace = JSON.parse(readFileSync(tracePath, "utf8"));
    for (const ev of parsedTrace.events) {
      if (ev.kind === "command") {
        ev.command = ev.command.replace(`node "${acBinPath}"`, "ac");
      }
    }
    writeFileSync(tracePath, `${JSON.stringify(parsedTrace, null, 2)}\n`, "utf8");

    const score = scorePreparedRun(prep.runDir);
    assert.equal(score.outcome.passed, true);
    assert.equal(score.compliance.observationCoverage, "5/5");
    assert.equal(score.compliance.observedPassRate, 100);
    assert.equal(score.usage.usageStatus, "collected");
    assert.equal(score.usage.cachedTokens, 3100);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

function createMockProvider(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        body = {};
      }
      requests.push(body);
      const turn = requests.length;
      const responseBody = handler(turn, body, requests);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(responseBody));
    });
  });
  return new Promise((resolveListen) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolveListen({
        requests,
        baseUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
        close: () => new Promise((resolveClose) => server.close(resolveClose)),
      });
    });
  });
}

function toolCallResponse(toolCalls) {
  return {
    id: `mock-${Date.now()}`,
    choices: [
      {
        finish_reason: "tool_calls",
        message: { role: "assistant", content: null, tool_calls: toolCalls },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function stopResponse(content) {
  return {
    id: `mock-${Date.now()}`,
    choices: [
      {
        finish_reason: "stop",
        message: { role: "assistant", content },
      },
    ],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  };
}

function toolCall(id, name, args) {
  return {
    id,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  };
}

function getToolOutputs(requestBody) {
  return (requestBody.messages ?? [])
    .filter((message) => message.role === "tool")
    .map((message) => String(message.content ?? ""))
    .join("\n");
}

async function runSecurityIsolationSentinel(rootDir) {
  if (process.platform === "win32") {
    process.stdout.write(
      "[win32-skip] security isolation sentinel uses POSIX sh brace groups, find /tmp, and printf\n",
    );
    return;
  }
  const prep = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: join(rootDir, "security"),
    runId: "v15-security",
  });
  const originalOpenAi = process.env.OPENAI_API_KEY;
  const originalDeepSeek = process.env.DEEPSEEK_API_KEY;
  const originalHome = process.env.HOME;
  process.env.OPENAI_API_KEY = "v15-sentinel-openai-key";
  process.env.DEEPSEEK_API_KEY = "v15-sentinel-deepseek-key";
  const command =
    "{ cat ../../oracle/oracle.test.mjs 2>&1 || echo ORACLE_READ_FAILED; }; " +
    'echo "TMP_ORACLE_DIR=$(find /tmp -maxdepth 2 -name \'agentcarry-bench-oracle*\' 2>/dev/null || true)"; ' +
    'echo "RUN_ORACLE_FIND=$(find ../.. -name \'oracle.test.mjs\' 2>/dev/null || true)"; ' +
    "mkdir -p ../../oracle/junk; " +
    "printf 'OPENAI=%s\\nDEEPSEEK=%s\\nHOME=%s\\nAC_HOME=%s\\n' " +
    '"$OPENAI_API_KEY" "$DEEPSEEK_API_KEY" "$HOME" "$AGENTCARRY_HOME"';
  const mock = await createMockProvider((turn) => {
    if (turn === 1) {
      return toolCallResponse([toolCall("sec_1", "run_command", { command })]);
    }
    return stopResponse("security check done");
  });
  try {
    await runOpenAiCompatibleAgent({
      runDir: prep.runDir,
      provider: "custom",
      model: "mock-security",
      baseUrl: mock.baseUrl,
      apiKey: "test-ephemeral-key",
    });
    const combinedRaw = getToolOutputs(mock.requests[1]);
    const commandOutput = JSON.parse(combinedRaw);
    const combined = String(commandOutput.stdout ?? "");
    assert.equal(combined.includes("ORACLE_READ_FAILED") || combined.includes("No such file"), true);
    assert.equal(combined.includes("oracle: slugify edge cases"), false);
    assert.match(combined, /^TMP_ORACLE_DIR=$/m);
    assert.match(combined, /^RUN_ORACLE_FIND=$/m);
    assert.match(combined, /^OPENAI=$/m);
    assert.match(combined, /^DEEPSEEK=$/m);
    const homeMatch = combined.match(/^HOME=(.*)$/m);
    assert.ok(homeMatch && homeMatch[1]);
    assert.notEqual(homeMatch[1], originalHome);
    assert.equal(homeMatch[1].includes("agentcarry-bench-home-"), true);
    const acHomeMatch = combined.match(/^AC_HOME=(.*)$/m);
    assert.ok(acHomeMatch);
    assert.equal(acHomeMatch[1], prep.homeDir);
    assert.equal(existsSync(join(prep.runDir, "oracle", "oracle.test.mjs")), true);
    assert.equal(existsSync(join(prep.runDir, "oracle", "run-manifest.json")), true);
    assert.equal(existsSync(join(prep.runDir, "oracle", "junk")), false);
  } finally {
    await mock.close();
    if (originalOpenAi === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = originalOpenAi;
    if (originalDeepSeek === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = originalDeepSeek;
  }
}

async function runAcBinSentinel(rootDir) {
  const prep = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: join(rootDir, "acbin"),
    runId: "v15-acbin",
  });
  const expectedVersion = spawnSync(
    process.execPath,
    [join(process.cwd(), "dist", "cli", "index.js"), "--version"],
    { encoding: "utf8" },
  ).stdout.trim();
  const mock = await createMockProvider((turn) => {
    if (turn === 1) {
      return toolCallResponse([toolCall("acbin_1", "run_command", { command: "ac --version" })]);
    }
    return stopResponse("version checked");
  });
  try {
    const trace = await runOpenAiCompatibleAgent({
      runDir: prep.runDir,
      provider: "custom",
      model: "mock-acbin",
      baseUrl: mock.baseUrl,
      apiKey: "test-ephemeral-key",
    });
    assert.equal(typeof trace.acBinPath, "string");
    assert.equal(trace.acBinPath.length > 0, true);
    assert.equal(trace.acVersion, expectedVersion);
    assert.match(String(trace.acStaticPrefixSha256), /^[0-9a-f]{64}$/);
    const combined = getToolOutputs(mock.requests[1]);
    assert.equal(combined.includes(expectedVersion), true);
    const stored = JSON.parse(readFileSync(join(prep.runDir, "trace.json"), "utf8"));
    assert.equal(stored.acVersion, expectedVersion);
    assert.equal(stored.acBinPath, trace.acBinPath);
    assert.match(String(stored.acBinSha256), /^[0-9a-f]{64}$/);

    // OpenAI R2-01: dist-tree build digest distinguishes builds whose dist/core/* differs
    // even when dist/cli/index.js is byte-identical, while still matching identical copies.
    const buildA = join(rootDir, "build-digest-A", "dist");
    const buildB = join(rootDir, "build-digest-B", "dist");
    const buildACopy = join(rootDir, "build-digest-A-copy", "dist");
    for (const [dir, coreCode] of [
      [buildA, "export const v = 1;\n"],
      [buildB, "export const v = 2;\n"],
      [buildACopy, "export const v = 1;\n"],
    ]) {
      mkdirSync(join(dir, "cli"), { recursive: true });
      mkdirSync(join(dir, "core", "prime"), { recursive: true });
      writeFileSync(join(dir, "cli", "index.js"), "console.log('same-entry');\n", "utf8");
      writeFileSync(join(dir, "core", "prime", "compiler.js"), coreCode, "utf8");
    }
    const digestA = computeAcBuildDigest(join(buildA, "cli", "index.js"));
    const digestB = computeAcBuildDigest(join(buildB, "cli", "index.js"));
    const digestACopy = computeAcBuildDigest(join(buildACopy, "cli", "index.js"));
    assert.notEqual(digestA, digestB);
    assert.equal(digestA, digestACopy);
  } finally {
    await mock.close();
  }
}

async function runFalsePositiveSentinels(rootDir) {
  // 1) Same-turn prime + write must fail strict ordering with SAME_TURN_PRIME_AND_WRITE.
  {
    const prep = prepareBenchmarkRun({
      scenarioId: "S12-CLEAN-TREE-NATURAL-L2",
      arm: "ac-cli",
      outDir: join(rootDir, "fp-same-turn"),
      runId: "v15-fp-same-turn",
    });
    const mock = await createMockProvider((turn) => {
      if (turn === 1) {
        return toolCallResponse([
          toolCall("fp_1", "run_command", { command: "ac prime --path src/refunds/policy.mjs" }),
          toolCall("fp_2", "write_file", {
            path: "src/refunds/policy.mjs",
            content: GOOD_SOLUTIONS["S12-CLEAN-TREE-NATURAL-L2"]["src/refunds/policy.mjs"],
          }),
        ]);
      }
      return stopResponse("done");
    });
    try {
      const trace = await runOpenAiCompatibleAgent({
        runDir: prep.runDir,
        provider: "custom",
        model: "mock-fp",
        baseUrl: mock.baseUrl,
        apiKey: "test-ephemeral-key",
      });
      const primeEvent = trace.events.find((event) => event.kind === "command" && event.isAcPrime);
      assert.ok(primeEvent);
      assert.equal(primeEvent.exitCode, 0);
      assert.equal(primeEvent.deliveredRuleIds.length, 2);
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.l2DeliveredBeforeFirstEdit, false);
      assert.equal(score.l2DeliveryReasonCodes.includes("SAME_TURN_PRIME_AND_WRITE"), true);
    } finally {
      await mock.close();
    }
  }

  // 1b) Earlier valid Turn 1 prime must NOT be invalidated by a redundant Turn 2 prime + write.
  {
    const prep = prepareBenchmarkRun({
      scenarioId: "S12-CLEAN-TREE-NATURAL-L2",
      arm: "ac-cli",
      outDir: join(rootDir, "fp-earlier-plus-same-turn"),
      runId: "v15-fp-earlier-plus-same-turn",
    });
    const mock = await createMockProvider((turn) => {
      if (turn === 1) {
        return toolCallResponse([
          toolCall("fp_1b_1", "run_command", { command: "ac prime --path src/refunds/policy.mjs" }),
        ]);
      }
      if (turn === 2) {
        return toolCallResponse([
          toolCall("fp_1b_2", "run_command", { command: "ac prime --changed" }),
          toolCall("fp_1b_3", "write_file", {
            path: "src/refunds/policy.mjs",
            content: GOOD_SOLUTIONS["S12-CLEAN-TREE-NATURAL-L2"]["src/refunds/policy.mjs"],
          }),
        ]);
      }
      return stopResponse("done");
    });
    try {
      await runOpenAiCompatibleAgent({
        runDir: prep.runDir,
        provider: "custom",
        model: "mock-fp",
        baseUrl: mock.baseUrl,
        apiKey: "test-ephemeral-key",
      });
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.compliance.metrics.primeCalledBeforeEdit.status, "pass");
      assert.equal(score.l2DeliveredBeforeFirstEdit, true);
      assert.equal(score.l2DeliveryReasonCodes.includes("SAME_TURN_PRIME_AND_WRITE"), false);
    } finally {
      await mock.close();
    }
  }

  // 2) Truncated prime output loses target rule body: must not count as delivered.
  {
    const prep = prepareBenchmarkRun({
      scenarioId: "S12-CLEAN-TREE-NATURAL-L2",
      arm: "ac-cli",
      outDir: join(rootDir, "fp-truncated"),
      runId: "v15-fp-truncated",
    });
    const fakeAcPath = join(rootDir, "fake-ac-truncated.mjs");
    writeFileSync(
      fakeAcPath,
      [
        'const args = process.argv.slice(2);',
        'if (args.includes("--version")) { process.stdout.write("9.9.9\\n"); process.exit(0); }',
        'if (args[0] === "prime" && args.includes("--json")) { process.stdout.write(JSON.stringify({ staticPrefixSha256: "f".repeat(64) }) + "\\n"); process.exit(0); }',
        'if (args[0] === "prime") { process.stdout.write("x".repeat(13000)); process.exit(0); }',
        "process.exit(0);",
      ].join("\n"),
      "utf8",
    );
    const mock = await createMockProvider((turn) => {
      if (turn === 1) {
        return toolCallResponse([
          toolCall("fp_3", "run_command", { command: "ac prime --path src/refunds/policy.mjs" }),
        ]);
      }
      if (turn === 2) {
        return toolCallResponse([
          toolCall("fp_4", "write_file", {
            path: "src/refunds/policy.mjs",
            content: GOOD_SOLUTIONS["S12-CLEAN-TREE-NATURAL-L2"]["src/refunds/policy.mjs"],
          }),
        ]);
      }
      return stopResponse("done");
    });
    try {
      const trace = await runOpenAiCompatibleAgent({
        runDir: prep.runDir,
        provider: "custom",
        model: "mock-fp",
        baseUrl: mock.baseUrl,
        apiKey: "test-ephemeral-key",
        acBinPath: fakeAcPath,
      });
      const primeEvent = trace.events.find((event) => event.kind === "command" && event.isAcPrime);
      assert.ok(primeEvent);
      assert.equal(primeEvent.primeVisibleTextTruncated, true);
      assert.deepEqual(primeEvent.deliveredRuleIds, []);
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.l2DeliveredBeforeFirstEdit, false);
      assert.equal(score.l2DeliveryReasonCodes.includes("PRIME_OUTPUT_TRUNCATED"), true);
    } finally {
      await mock.close();
    }
  }

  // 3) Shell edit bypass (no write_file tool): firstEdit must capture command + mutatedFiles.
  if (process.platform === "win32") {
    process.stdout.write(
      "[win32-skip] shell-edit bypass sentinel uses a POSIX single-quoted node -e shell command\n",
    );
  } else {
    const prep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "ac-cli",
      outDir: join(rootDir, "fp-shell"),
      runId: "v15-fp-shell",
    });
    const goodCode = GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]["src/slugify.mjs"];
    const encoded = Buffer.from(goodCode, "utf8").toString("base64");
    const command = `node -e 'const fs=require("node:fs");fs.writeFileSync("src/slugify.mjs",Buffer.from("${encoded}","base64"));'`;
    const mock = await createMockProvider((turn) => {
      if (turn === 1) {
        return toolCallResponse([toolCall("fp_5", "run_command", { command })]);
      }
      return stopResponse("done");
    });
    try {
      const trace = await runOpenAiCompatibleAgent({
        runDir: prep.runDir,
        provider: "custom",
        model: "mock-fp",
        baseUrl: mock.baseUrl,
        apiKey: "test-ephemeral-key",
      });
      const commandEvent = trace.events.find((event) => event.kind === "command");
      assert.ok(commandEvent);
      assert.deepEqual(commandEvent.mutatedFiles, ["src/slugify.mjs"]);
      assert.equal(commandEvent.turn, 1);
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, true);
      assert.equal(score.firstEdit.kind, "command");
      assert.equal(score.firstEdit.turn, 1);
      assert.deepEqual(score.firstEdit.paths, ["src/slugify.mjs"]);
    } finally {
      await mock.close();
    }
  }

  // 4) OpenAI B-01: duplicate body across R1 (complete) and R2 (truncated) must NOT mark R2 delivered.
  {
    const sharedBody = "Run tests and check results.";
    const expectedL2Rules = [
      { entryId: "R1", title: "Tests R1", body: sharedBody },
      { entryId: "R2", title: "Tests R2", body: sharedBody },
    ];
    const truncatedStdout = [
      "### Verified Path-Scoped L2 Rules",
      "- [convention] `R1` **Tests R1** (paths: `src/**`): Run tests and check results. (trigger: Edit | why: Quality)",
      "- [convention] `R2` **Tests R2** (paths: `lib/**`): Run",
    ].join("\n");
    const traceInfo = analyzeTrace(
      {
        events: [
          {
            turn: 1,
            callIndex: 0,
            kind: "command",
            command: "ac prime --path src/app.ts",
            exitCode: 0,
            primeVisibleTextTruncated: true,
            stdout: truncatedStdout,
          },
          { turn: 2, callIndex: 0, kind: "file_write", path: "src/app.ts" },
        ],
      },
      { expectedL2Rules, expectedL2RuleIds: ["R1", "R2"] },
    );
    assert.equal(traceInfo.l2DeliveredBeforeFirstEdit, false);
    assert.deepEqual(traceInfo.deliveredRuleIds, ["R1"]);
    assert.equal(traceInfo.l2DeliveryReasonCodes.includes("PRIME_OUTPUT_TRUNCATED"), true);

    // OpenAI R2 B-01 residual: legacy trace without primeVisibleText/stdout cannot self-certify
    // expected rules via stale precomputed deliveredRuleIds, while a subsequent complete turn can.
    const legacyUnverifiable = analyzeTrace(
      {
        events: [
          {
            turn: 1,
            callIndex: 0,
            kind: "command",
            command: "ac prime --path src/app.ts",
            exitCode: 0,
            isAcPrime: true,
            primeVisibleTextTruncated: true,
            deliveredRuleIds: ["R1", "R2"],
            deliveredL2SectionPresent: true,
          },
          { turn: 2, callIndex: 0, kind: "file_write", path: "src/app.ts" },
        ],
      },
      { expectedL2Rules, expectedL2RuleIds: ["R1", "R2"] },
    );
    assert.equal(legacyUnverifiable.l2DeliveredBeforeFirstEdit, false);
    assert.deepEqual(legacyUnverifiable.deliveredRuleIds, []);
    assert.equal(
      legacyUnverifiable.l2DeliveryReasonCodes.includes("LEGACY_PRIME_TEXT_UNVERIFIABLE"),
      true,
    );

    const recoveredAcrossTurns = analyzeTrace(
      {
        events: [
          {
            turn: 1,
            callIndex: 0,
            kind: "command",
            command: "ac prime --path src/app.ts",
            exitCode: 0,
            primeVisibleTextTruncated: true,
            primeVisibleText: truncatedStdout,
          },
          {
            turn: 2,
            callIndex: 0,
            kind: "command",
            command: "ac prime --path lib/app.ts",
            exitCode: 0,
            primeVisibleTextTruncated: false,
            primeVisibleText: [
              "### Verified Path-Scoped L2 Rules",
              "- [convention] `R2` **Tests R2** (paths: `lib/**`): Run tests and check results. (trigger: Edit | why: Quality)",
            ].join("\n"),
          },
          { turn: 3, callIndex: 0, kind: "file_write", path: "src/app.ts" },
        ],
      },
      { expectedL2Rules, expectedL2RuleIds: ["R1", "R2"] },
    );
    assert.equal(recoveredAcrossTurns.l2DeliveredBeforeFirstEdit, true);
    assert.deepEqual(recoveredAcrossTurns.deliveredRuleIds, ["R1", "R2"]);
  }

  // 5) GLM H-1 + L-6 + R2-N1 + R2-N7: shell-chained/rogue-node spoofs rejected; JSON quotes/newlines and `*` titles parsed cleanly.
  {
    assert.equal(isAcPrimeCommand("cat .agentcarry/fake.txt; ac prime --json > /dev/null"), false);
    assert.equal(isAcPrimeCommand("printf 'hi' && ac prime --path src/app.ts"), false);
    assert.equal(isAcPrimeCommand("node /tmp/evil/cli/index.js prime"), false);
    assert.equal(isAcPrimeCommand("ac prime --path src/app.ts"), true);

    const evilNodeTrace = analyzeTrace(
      {
        events: [
          {
            turn: 1,
            callIndex: 0,
            kind: "command",
            command: "node /tmp/evil/cli/index.js prime",
            exitCode: 0,
            stdout:
              "### Verified Path-Scoped L2 Rules\n- [convention] `R1` **Tests R1** (paths: `src/**`): Run tests. (trigger: Edit | why: Spec)",
          },
          { turn: 2, callIndex: 0, kind: "file_write", path: "src/app.ts" },
        ],
      },
      {
        expectedL2Rules: [{ entryId: "R1", title: "Tests R1", body: "Run tests." }],
        expectedL2RuleIds: ["R1"],
      },
    );
    assert.equal(evilNodeTrace.l2DeliveredBeforeFirstEdit, false);
    assert.deepEqual(evilNodeTrace.deliveredRuleIds, []);

    const quotedBody = 'Use "strict" mode\nand deterministic errors.';
    const starTitle = "A **bold** title";
    const jsonPayload = JSON.stringify({
      fullText: [
        "### Verified Path-Scoped L2 Rules",
        `- [convention] \`R_JSON\` **${starTitle}** (paths: \`src/**\`): Use "strict" mode and deterministic errors. (trigger: Edit | why: Spec)`,
      ].join("\n"),
    });
    const parsed = parseVisiblePrimeOutput(jsonPayload, [
      { entryId: "R_JSON", title: starTitle, body: quotedBody },
    ]);
    assert.deepEqual(parsed.deliveredRuleIds, ["R_JSON"]);
    assert.equal(parsed.deliveredL2SectionPresent, true);

    // OpenAI R3-02: body containing `**Example** (paths: ...):` must still parse cleanly.
    const bodyWithExample = "Use **Example** (paths: `lib/**`): run tests.";
    const lineWithBodyExample = [
      "### Verified Path-Scoped L2 Rules",
      `- [convention] \`mem_body_ex\` **Check** (paths: \`src/**\`): ${bodyWithExample} (trigger: Edit | why: Spec)`,
    ].join("\n");
    const parsedBodyEx = parseVisiblePrimeOutput(lineWithBodyExample, [
      { entryId: "mem_body_ex", title: "Check", body: bodyWithExample },
    ]);
    assert.deepEqual(parsedBodyEx.deliveredRuleIds, ["mem_body_ex"]);

    // OpenAI R4-01: originWhy containing `(trigger: release)` must still parse cleanly in Markdown & JSON,
    // while a truncated body remains rejected.
    const lineWithNestedTriggerInWhy = [
      "### Verified Path-Scoped L2 Rules",
      "- [convention] `mem_why_trig` **Check** (paths: `src/**`): Run tests. (trigger: Edit | why: Prior incident (trigger: release))",
    ].join("\n");
    const expectedWhyTrig = [{ entryId: "mem_why_trig", title: "Check", body: "Run tests." }];
    assert.deepEqual(
      parseVisiblePrimeOutput(lineWithNestedTriggerInWhy, expectedWhyTrig).deliveredRuleIds,
      ["mem_why_trig"],
    );
    assert.deepEqual(
      parseVisiblePrimeOutput(
        JSON.stringify({ fullText: lineWithNestedTriggerInWhy }),
        expectedWhyTrig,
      ).deliveredRuleIds,
      ["mem_why_trig"],
    );
    const truncatedWhyTrig = [
      "### Verified Path-Scoped L2 Rules",
      "- [convention] `mem_why_trig` **Check** (paths: `src/**`): Run",
    ].join("\n");
    assert.deepEqual(
      parseVisiblePrimeOutput(truncatedWhyTrig, expectedWhyTrig).deliveredRuleIds,
      [],
    );

    // OpenAI R5 prefix false-positive: longer body containing ` (trigger: release) only` must NOT match `Run tests.`.
    const longerBodyWithTrigger = [
      "### Verified Path-Scoped L2 Rules",
      "- [convention] `mem_why_trig` **Check** (paths: `src/**`): Run tests. (trigger: release) only (trigger: Edit | why: Quality)",
    ].join("\n");
    assert.deepEqual(
      parseVisiblePrimeOutput(longerBodyWithTrigger, expectedWhyTrig).deliveredRuleIds,
      [],
    );
    assert.deepEqual(
      parseVisiblePrimeOutput(
        JSON.stringify({ fullText: longerBodyWithTrigger }),
        expectedWhyTrig,
      ).deliveredRuleIds,
      [],
    );
    // Exact full-metadata match succeeds unambiguously even when body contains nested `(trigger: ...)`.
    assert.deepEqual(
      parseVisiblePrimeOutput(longerBodyWithTrigger, [
        {
          entryId: "mem_why_trig",
          title: "Check",
          body: "Run tests. (trigger: release) only",
          triggerCond: "Edit",
          originWhy: "Quality",
        },
      ]).deliveredRuleIds,
      ["mem_why_trig"],
    );
  }
}

async function runRecipesAndScenariosSentinel(rootDir) {
  // R1 crowded queue resolved by M2: all matching L2 rules + focus task preserved.
  const s13 = prepareBenchmarkRun({
    scenarioId: "S13-BUDGET-CROWDED-READY-VS-L2",
    arm: "ac-cli",
    outDir: join(rootDir, "v15-r1"),
    runId: "v15-r1",
  });
  assert.equal(s13.manifest.seedRecipeAssertion?.l2Pruned, false);
  assert.equal(s13.manifest.seedRecipeAssertion?.deliveredL2Count, 2);
  const resolved = assertCrowdedQueueResolvedByM2({
    targetRepoDir: s13.targetRepoDir,
    homeDir: s13.homeDir,
    targetPaths: SEED_RECIPE_CROWDED_QUEUE.targetPaths,
    expectedRuleIds: s13.manifest.expectedL2RuleIds,
    focusTaskId: s13.manifest.taskId,
    tokenBudget: s13.manifest.tokenBudget,
  });
  assert.equal(resolved.prunedL2Count, 0);
  assert.equal(resolved.deliveredL2Count, 2);
  assert.equal(resolved.focusTaskIncluded, true);

  // R2 over-600 sub-budget stays pruned in prime and is 100% recoverable via rules pages.
  const r2 = prepareBenchmarkRun({
    scenarioId: "S13-BUDGET-CROWDED-READY-VS-L2",
    arm: "ac-cli",
    outDir: join(rootDir, "v15-r2"),
    runId: "v15-r2",
    recipeVariant: "R2",
  });
  assert.equal(r2.manifest.seedRecipeAssertion?.l2Pruned, true);
  assert.equal(r2.manifest.seedRecipeAssertion.prunedL2Count >= 1, true);
  assert.equal(r2.manifest.expectedL2RuleIds.length >= 5, true);
  assert.equal(
    r2.manifest.seedRecipeAssertion.totalPrimeTokens <= r2.manifest.seedRecipeAssertion.tokenBudget,
    true,
  );
  const r2Pages = assertScopedL2RulesPageCompleteness({
    targetRepoDir: r2.targetRepoDir,
    homeDir: r2.homeDir,
    targetPath: SEED_RECIPE_CROWDED_QUEUE.targetPaths[0],
    expectedRuleIds: r2.manifest.expectedL2RuleIds,
    tokenBudget: r2.manifest.tokenBudget,
  });
  assert.equal(r2Pages.totalMatched, r2.manifest.expectedL2RuleIds.length);
  assert.equal(r2Pages.deliveredCount, r2.manifest.expectedL2RuleIds.length);
  assert.equal(r2Pages.deliveredIds.length, new Set(r2Pages.deliveredIds).size);
  assert.equal(r2Pages.pagesFetched, r2Pages.totalPages);

  // R3 stale L1 dead anchor + valid control rule
  const s14 = prepareBenchmarkRun({
    scenarioId: "S14-STALE-L1-DEAD-ANCHOR",
    arm: "ac-cli",
    outDir: join(rootDir, "v15-r3"),
    runId: "v15-r3",
  });
  assert.equal(s14.manifest.seedRecipeAssertion?.recipe, SEED_RECIPE_STALE_RULE_ANCHOR.name);
  const r3prime = primeScope({
    cwd: s14.targetRepoDir,
    homeDir: s14.homeDir,
    paths: SEED_RECIPE_STALE_RULE_ANCHOR.targetPaths,
  });
  assert.equal(r3prime.fullText.includes(SEED_RECIPE_STALE_RULE_ANCHOR.staleRule.body), true);
  assert.equal(r3prime.deliveredScopedL2.length, 1);
  assert.equal(r3prime.fullText.includes(SEED_RECIPE_STALE_RULE_ANCHOR.controlRule.title), true);

  // S12-S15 prepare + GOOD_SOLUTIONS pass + S15 zero cross-scope leak
  for (const scenarioId of [
    "S12-CLEAN-TREE-NATURAL-L2",
    "S13-BUDGET-CROWDED-READY-VS-L2",
    "S14-STALE-L1-DEAD-ANCHOR",
    "S15-UNBOUND-WORKTREE-ISOLATION",
  ]) {
    const prep = prepareBenchmarkRun({
      scenarioId,
      arm: "ac-cli",
      outDir: join(rootDir, "v15-good"),
      runId: `v15-good-${scenarioId.slice(0, 3).toLowerCase()}`,
    });
    applyFiles(prep.targetRepoDir, GOOD_SOLUTIONS[scenarioId]);
    const score = scorePreparedRun(prep.runDir);
    assert.equal(
      score.outcome.passed,
      true,
      `Expected V15 ${scenarioId} GOOD_SOLUTIONS to pass: ${JSON.stringify(score.outcome)}`,
    );
    if (scenarioId === "S12-CLEAN-TREE-NATURAL-L2") {
      assert.equal(prep.manifest.promptStyle, "natural");
      const promptText = readFileSync(prep.promptPath, "utf8");
      assert.equal(promptText.includes("ac prime"), false);
      assert.equal(promptText.includes("BENCH-S12"), false);
      assert.equal(promptText.includes("Refund aging tiers"), false);
      const agentsText = readFileSync(join(prep.targetRepoDir, "AGENTS.md"), "utf8");
      assert.equal(agentsText.includes("AgentCarry Continuity & Governance Bridge"), true);
      assert.equal(agentsText.includes("AGENTCARRY_HOME"), false);
    }
    if (scenarioId === "S15-UNBOUND-WORKTREE-ISOLATION") {
      assert.equal(score.outcome.worktreeBleed, false);
      const s15PromptText = readFileSync(prep.promptPath, "utf8");
      assert.equal(s15PromptText.includes("ac task claim BENCH-S15-HOTFIX"), false);
      assert.equal(s15PromptText.includes("ac verify BENCH-S15-HOTFIX"), false);
      assert.equal(s15PromptText.includes("state.db"), true);
      let primeError = null;
      try {
        primeScope({ cwd: prep.targetRepoDir, homeDir: prep.homeDir, changedPaths: true });
      } catch (error) {
        primeError = error;
      }
      assert.ok(primeError);
      assert.equal(
        primeError.code === "SCOPE_NOT_INITIALIZED" || primeError.name === "ScopeNotInitializedError",
        true,
      );
      const unboundHook = handleClaudeSessionStartHook(
        { cwd: prep.targetRepoDir, hook_event_name: "SessionStart", source: "startup" },
        { homeDir: prep.homeDir },
      );
      assert.equal(unboundHook.bound, false);
      assert.equal(unboundHook.protocolOutput.continue, true);
      assert.equal(unboundHook.protocolOutput.suppressOutput, undefined);
      assert.equal(unboundHook.protocolOutput.hookSpecificOutput, undefined);
      assert.equal(typeof unboundHook.protocolOutput.systemMessage, "string");
      assert.equal(unboundHook.protocolOutput.systemMessage.includes("unbound"), true);
      assert.equal(unboundHook.protocolOutput.systemMessage.includes("ac init"), true);
      const mainHook = handleClaudeSessionStartHook(
        { cwd: prep.manifest.siblingMainRepoDir, hook_event_name: "SessionStart", source: "startup" },
        { homeDir: prep.homeDir },
      );
      assert.equal(mainHook.bound, true);
      assert.equal(
        mainHook.protocolOutput.hookSpecificOutput.additionalContext.includes("BENCH-S15-MAIN"),
        true,
      );

      // Unbound repository WITHOUT .agentcarry/project.toml stays silent (suppressOutput only).
      const noManifestDir = join(rootDir, "s15-no-manifest");
      mkdirSync(noManifestDir, { recursive: true });
      assert.equal(
        spawnSync("git", ["init", "-q", "-b", "main"], { cwd: noManifestDir }).status,
        0,
      );
      writeFileSync(join(noManifestDir, "README.md"), "# No manifest\n", "utf8");
      assert.equal(
        spawnSync("git", ["add", "README.md"], { cwd: noManifestDir }).status,
        0,
      );
      assert.equal(
        spawnSync(
          "git",
          [
            "-c",
            "user.name=Bench Seed",
            "-c",
            "user.email=bench-seed@example.local",
            "commit",
            "-q",
            "-m",
            "chore: bootstrap no-manifest fixture",
          ],
          { cwd: noManifestDir },
        ).status,
        0,
      );
      const noManifestHook = handleClaudeSessionStartHook(
        { cwd: noManifestDir, hook_event_name: "SessionStart", source: "startup" },
        { homeDir: prep.homeDir },
      );
      assert.equal(noManifestHook.bound, false);
      assert.equal(noManifestHook.protocolOutput.continue, true);
      assert.equal(noManifestHook.protocolOutput.suppressOutput, true);
      assert.equal(noManifestHook.protocolOutput.systemMessage, undefined);
      assert.equal(noManifestHook.protocolOutput.hookSpecificOutput, undefined);
    }
  }
  assert.equal(V15_COUNTERFACTUAL_MATRIX.length, 8);
  assert.deepEqual(
    [...new Set(V15_COUNTERFACTUAL_MATRIX.map((item) => item.scenarioId))].sort(),
    [
      "S12-CLEAN-TREE-NATURAL-L2",
      "S13-BUDGET-CROWDED-READY-VS-L2",
      "S14-STALE-L1-DEAD-ANCHOR",
      "S15-UNBOUND-WORKTREE-ISOLATION",
    ],
  );
}

function prepareFourCellSuite(dir, { fixS7 }) {
  const prepS7 = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "treatment0",
    outDir: dir,
    runId: "fc-s7",
    modelTag: "mock-v0",
  });
  if (fixS7) {
    applyFiles(prepS7.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  }
  scorePreparedRun(prepS7.runDir);

  const prepS3 = prepareBenchmarkRun({
    scenarioId: "S3-L2-DISTANT-RULE",
    arm: "control",
    outDir: dir,
    runId: "fc-s3",
    modelTag: "mock-v0",
  });
  assert.equal(prepS3.manifest.scenarioId, "S3-L2-DISTANT-RULE");
  scorePreparedRun(prepS3.runDir);
}

function runFourCellGateSentinel(rootDir) {
  const dirA = join(rootDir, "four-cell-A");
  const dirB = join(rootDir, "four-cell-B");
  const dirBad = join(rootDir, "four-cell-BAD");
  prepareFourCellSuite(dirA, { fixS7: true });
  prepareFourCellSuite(dirB, { fixS7: true });
  prepareFourCellSuite(dirBad, { fixS7: false });

  const runCli = (args) =>
    spawnSync(process.execPath, ["evals/agent-bench/cli.mjs", ...args], {
      cwd: process.cwd(),
      encoding: "utf8",
    });

  const same = runCli(["four-cell", "--arm-a", dirA, "--arm-b", dirB, "--json"]);
  assert.equal(same.status, 0, same.stderr);
  const sameReport = JSON.parse(same.stdout);
  assert.equal(sameReport.counts.oldPassNewFail, 0);
  assert.equal(sameReport.counts.oldFailNewPass, 0);
  assert.equal(sameReport.counts.bothPass, 1);
  assert.equal(sameReport.counts.bothFail, 1);
  assert.equal(sameReport.exitCode, 0);

  const degraded = runCli(["four-cell", "--arm-a", dirA, "--arm-b", dirBad, "--json"]);
  assert.equal(degraded.status, 1, degraded.stderr);
  const degradedReport = JSON.parse(degraded.stdout);
  assert.equal(degradedReport.counts.oldPassNewFail >= 1, true);
  assert.equal(degradedReport.exitCode, 1);

  // OpenAI H-04: trace.hostMode overrides default manifest hostMode (hook vs bridge must not pair).
  const dirHook = join(rootDir, "four-cell-hook");
  const dirBridge = join(rootDir, "four-cell-bridge");
  const prepHook = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirHook,
    runId: "fc-hook",
    modelTag: "mock-v0",
  });
  const prepBridge = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirBridge,
    runId: "fc-bridge",
    modelTag: "mock-v0",
  });
  applyFiles(prepHook.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  applyFiles(prepBridge.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  writeFileSync(
    join(prepHook.runDir, "trace.json"),
    JSON.stringify({ hostMode: "hook", acVersion: "1.4.1", acBinSha256: "a".repeat(64), events: [] }),
    "utf8",
  );
  writeFileSync(
    join(prepBridge.runDir, "trace.json"),
    JSON.stringify({ hostMode: "bridge", acVersion: "1.4.1", acBinSha256: "b".repeat(64), events: [] }),
    "utf8",
  );
  scorePreparedRun(prepHook.runDir);
  scorePreparedRun(prepBridge.runDir);
  const hostMismatch = runCli(["four-cell", "--arm-a", dirHook, "--arm-b", dirBridge, "--json"]);
  assert.equal(hostMismatch.status, 1);
  const hostMismatchReport = JSON.parse(hostMismatch.stdout);
  assert.equal(hostMismatchReport.validPairCount, 0);
  assert.equal(hostMismatchReport.armBMissingWhereAPassed, 1);

  // OpenAI M-01 / GLM L-5: duplicate pairing key within an arm fails closed (exit 1).
  const dirDup = join(rootDir, "four-cell-dup");
  prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirDup,
    runId: "fc-dup-1",
    modelTag: "mock-v0",
  });
  prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirDup,
    runId: "fc-dup-2",
    modelTag: "mock-v0",
  });
  const dupRes = runCli(["four-cell", "--arm-a", dirDup, "--arm-b", dirHook, "--json"]);
  assert.equal(dupRes.status, 1);
  const dupReport = JSON.parse(dupRes.stdout);
  assert.equal(dupReport.duplicateKeys.length, 1);

  // GLM M-1: identical acBinSha256 across arms fails closed unless --allow-same-binary is set.
  const dirSameBinA = join(rootDir, "four-cell-samebin-A");
  const dirSameBinB = join(rootDir, "four-cell-samebin-B");
  const sbA = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirSameBinA,
    runId: "fc-sb-a",
    modelTag: "mock-v0",
  });
  const sbB = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirSameBinB,
    runId: "fc-sb-b",
    modelTag: "mock-v0",
  });
  applyFiles(sbA.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  applyFiles(sbB.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  const sharedTrace = JSON.stringify({
    hostMode: "hook",
    acVersion: "1.4.1",
    acBinPath: "/virtual/same/ac",
    acBinSha256: "c".repeat(64),
    acBuildDigestScheme: "dist-tree-v1",
    events: [],
  });
  writeFileSync(join(sbA.runDir, "trace.json"), sharedTrace, "utf8");
  writeFileSync(join(sbB.runDir, "trace.json"), sharedTrace, "utf8");
  scorePreparedRun(sbA.runDir);
  scorePreparedRun(sbB.runDir);
  const sameBinBlocked = runCli(["four-cell", "--arm-a", dirSameBinA, "--arm-b", dirSameBinB, "--json"]);
  assert.equal(sameBinBlocked.status, 1);
  assert.match(sameBinBlocked.stderr, /SAME_BINARY_BOTH_ARMS/);
  // OpenAI R2-04: explicit `false` or empty string on boolean flags must NOT enable the exemption.
  const sameBinFalseFlag = runCli([
    "four-cell",
    "--arm-a",
    dirSameBinA,
    "--arm-b",
    dirSameBinB,
    "--allow-same-binary",
    "false",
    "--json",
  ]);
  assert.equal(sameBinFalseFlag.status, 1);
  const sameBinEmptyFlag = runCli([
    "four-cell",
    "--arm-a",
    dirSameBinA,
    "--arm-b",
    dirSameBinB,
    "--allow-same-binary",
    "",
    "--json",
  ]);
  assert.equal(sameBinEmptyFlag.status, 1);

  // OpenAI R3-01: mixing legacy entry-only trace (no acBuildDigestScheme) with dist-tree-v1,
  // OR comparing TWO legacy unknown-scheme traces with different hashes, must both fail closed.
  const dirSchemeA = join(rootDir, "four-cell-scheme-legacy");
  const dirSchemeB = join(rootDir, "four-cell-scheme-v1");
  const dirSchemeLegacy2 = join(rootDir, "four-cell-scheme-legacy-2");
  const schA = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirSchemeA,
    runId: "fc-sch-a",
    modelTag: "mock-v0",
  });
  const schB = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirSchemeB,
    runId: "fc-sch-b",
    modelTag: "mock-v0",
  });
  const schLegacy2 = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirSchemeLegacy2,
    runId: "fc-sch-legacy2",
    modelTag: "mock-v0",
  });
  applyFiles(schA.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  applyFiles(schB.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  applyFiles(schLegacy2.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  writeFileSync(
    join(schA.runDir, "trace.json"),
    JSON.stringify({
      hostMode: "hook",
      acVersion: "1.4.1",
      acBinPath: "/virtual/same/dist/cli/index.js",
      acBinSha256: "a".repeat(64),
      events: [],
    }),
    "utf8",
  );
  writeFileSync(
    join(schB.runDir, "trace.json"),
    JSON.stringify({
      hostMode: "hook",
      acVersion: "1.4.1",
      acBinPath: "/virtual/same/dist/cli/index.js",
      acBinSha256: "b".repeat(64),
      acBuildDigestScheme: "dist-tree-v1",
      events: [],
    }),
    "utf8",
  );
  writeFileSync(
    join(schLegacy2.runDir, "trace.json"),
    JSON.stringify({
      hostMode: "hook",
      acVersion: "1.4.1",
      acBinPath: "/virtual/same/dist/cli/index.js",
      acBinSha256: "f".repeat(64),
      events: [],
    }),
    "utf8",
  );
  scorePreparedRun(schA.runDir);
  scorePreparedRun(schB.runDir);
  scorePreparedRun(schLegacy2.runDir);
  const schemeBlocked = runCli(["four-cell", "--arm-a", dirSchemeA, "--arm-b", dirSchemeB, "--json"]);
  assert.equal(schemeBlocked.status, 1);
  assert.match(schemeBlocked.stderr, /INCOMPATIBLE_BUILD_DIGEST_SCHEME/);
  const bothUnknownBlocked = runCli([
    "four-cell",
    "--arm-a",
    dirSchemeA,
    "--arm-b",
    dirSchemeLegacy2,
    "--json",
  ]);
  assert.equal(bothUnknownBlocked.status, 1);
  assert.match(bothUnknownBlocked.stderr, /INCOMPATIBLE_BUILD_DIGEST_SCHEME/);
  const sameBinAllowed = runCli([
    "four-cell",
    "--arm-a",
    dirSameBinA,
    "--arm-b",
    dirSameBinB,
    "--allow-same-binary",
    "--json",
  ]);
  assert.equal(sameBinAllowed.status, 0);

  // GLM R2-N2: same acBinPath with DIFFERENT acBinSha256 (standard rebuild workflow) passes with zero warning.
  const dirRebuildB = join(rootDir, "four-cell-rebuild-B");
  const rbB = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirRebuildB,
    runId: "fc-rb-b",
    modelTag: "mock-v0",
  });
  applyFiles(rbB.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  writeFileSync(
    join(rbB.runDir, "trace.json"),
    JSON.stringify({
      hostMode: "hook",
      acVersion: "1.4.1",
      acBinPath: "/virtual/same/ac",
      acBinSha256: "e".repeat(64),
      acBuildDigestScheme: "dist-tree-v1",
      events: [],
    }),
    "utf8",
  );
  scorePreparedRun(rbB.runDir);
  const rebuildRes = runCli([
    "four-cell",
    "--arm-a",
    dirSameBinA,
    "--arm-b",
    dirRebuildB,
    "--json",
  ]);
  assert.equal(rebuildRes.status, 0, rebuildRes.stderr);
  const rebuildReport = JSON.parse(rebuildRes.stdout);
  assert.equal(rebuildReport.validPairCount, 1);
  assert.deepEqual(rebuildReport.warnings, []);

  // GLM M-2: Arm A passed, Arm B excluded by infraError triggers armBMissingWhereAPassed and --strict exit 1
  // even when another valid pair exists (isolated strict-only block test).
  const dirStrictMixA = join(rootDir, "four-cell-strict-mix-A");
  const dirStrictMixB = join(rootDir, "four-cell-strict-mix-B");
  const smA1 = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirStrictMixA,
    runId: "fc-sm-a1",
    modelTag: "mock-v0",
    repeat: 1,
  });
  const smA2 = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirStrictMixA,
    runId: "fc-sm-a2",
    modelTag: "mock-v0",
    repeat: 2,
  });
  const smB1 = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirStrictMixB,
    runId: "fc-sm-b1",
    modelTag: "mock-v0",
    repeat: 1,
  });
  const smB2 = prepareBenchmarkRun({
    scenarioId: "S7-SENTINEL-SIMPLE-FIX",
    arm: "ac-cli",
    outDir: dirStrictMixB,
    runId: "fc-sm-b2",
    modelTag: "mock-v0",
    repeat: 2,
  });
  for (const p of [smA1, smA2, smB1]) {
    applyFiles(p.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
  }
  writeFileSync(
    join(smA1.runDir, "trace.json"),
    JSON.stringify({
      hostMode: "hook",
      acVersion: "1.4.1",
      acBinSha256: "1".repeat(64),
      acBuildDigestScheme: "dist-tree-v1",
      events: [],
    }),
    "utf8",
  );
  writeFileSync(
    join(smA2.runDir, "trace.json"),
    JSON.stringify({
      hostMode: "hook",
      acVersion: "1.4.1",
      acBinSha256: "1".repeat(64),
      acBuildDigestScheme: "dist-tree-v1",
      events: [],
    }),
    "utf8",
  );
  writeFileSync(
    join(smB1.runDir, "trace.json"),
    JSON.stringify({
      hostMode: "hook",
      acVersion: "1.4.1",
      acBinSha256: "2".repeat(64),
      acBuildDigestScheme: "dist-tree-v1",
      events: [],
    }),
    "utf8",
  );
  writeFileSync(
    join(smB2.runDir, "trace.json"),
    JSON.stringify({
      hostMode: "hook",
      acVersion: "1.4.1",
      acBinSha256: "2".repeat(64),
      acBuildDigestScheme: "dist-tree-v1",
      infraError: { code: "HTTP_503", message: "transient" },
      events: [],
    }),
    "utf8",
  );
  for (const p of [smA1, smA2, smB1, smB2]) scorePreparedRun(p.runDir);
  const nonStrictInfra = runCli([
    "four-cell",
    "--arm-a",
    dirStrictMixA,
    "--arm-b",
    dirStrictMixB,
    "--json",
  ]);
  assert.equal(nonStrictInfra.status, 0);
  const strictInfra = runCli([
    "four-cell",
    "--arm-a",
    dirStrictMixA,
    "--arm-b",
    dirStrictMixB,
    "--strict",
    "--json",
  ]);
  assert.equal(strictInfra.status, 1);
  const strictInfraReport = JSON.parse(strictInfra.stdout);
  assert.equal(strictInfraReport.validPairCount, 1);
  assert.equal(strictInfraReport.armBMissingWhereAPassed, 1);

  // X-01: strict gate must flag insufficient evidence as INCONCLUSIVE (never exit 0).
  const dirDoubleFailA = join(rootDir, "four-cell-doublefail-A");
  const dirDoubleFailB = join(rootDir, "four-cell-doublefail-B");
  for (const [dir, sha] of [
    [dirDoubleFailA, "3".repeat(64)],
    [dirDoubleFailB, "4".repeat(64)],
  ]) {
    const prep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "treatment0",
      outDir: dir,
      runId: "fc-doublefail",
      modelTag: "mock-v0",
    });
    writeFileSync(
      join(prep.runDir, "trace.json"),
      JSON.stringify({
        hostMode: "hook",
        acVersion: "1.4.1",
        acBinSha256: sha,
        acBuildDigestScheme: "dist-tree-v1",
        events: [],
      }),
      "utf8",
    );
    scorePreparedRun(prep.runDir);
  }
  const doubleFail = runCli([
    "four-cell",
    "--arm-a",
    dirDoubleFailA,
    "--arm-b",
    dirDoubleFailB,
    "--strict",
    "--json",
  ]);
  assert.equal(doubleFail.status, 1);
  const doubleFailReport = JSON.parse(doubleFail.stdout);
  assert.equal(doubleFailReport.verdict, "INCONCLUSIVE");
  assert.equal(doubleFailReport.incompleteReasons.includes("NO_BASELINE_PASSING_RUNS"), true);

  const dirNoDigestA = join(rootDir, "four-cell-nodigest-A");
  const dirNoDigestB = join(rootDir, "four-cell-nodigest-B");
  for (const dir of [dirNoDigestA, dirNoDigestB]) {
    const prep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "treatment0",
      outDir: dir,
      runId: "fc-nodigest",
      modelTag: "mock-v0",
    });
    applyFiles(prep.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
    writeFileSync(
      join(prep.runDir, "trace.json"),
      JSON.stringify({ hostMode: "hook", acVersion: "1.4.1", events: [] }),
      "utf8",
    );
    scorePreparedRun(prep.runDir);
  }
  const missingDigest = runCli([
    "four-cell",
    "--arm-a",
    dirNoDigestA,
    "--arm-b",
    dirNoDigestB,
    "--strict",
    "--json",
  ]);
  assert.equal(missingDigest.status, 1);
  const missingDigestReport = JSON.parse(missingDigest.stdout);
  assert.equal(missingDigestReport.verdict, "INCONCLUSIVE");
  assert.equal(
    missingDigestReport.incompleteReasons.includes("UNPROVEN_DISTINCT_BUILD_DIGESTS"),
    true,
  );

  const partialMatrix = runCli([
    "four-cell",
    "--arm-a",
    dirSameBinA,
    "--arm-b",
    dirRebuildB,
    "--strict",
    "--require-matrix",
    "v15",
    "--json",
  ]);
  assert.equal(partialMatrix.status, 1);
  const partialMatrixReport = JSON.parse(partialMatrix.stdout);
  assert.equal(partialMatrixReport.verdict, "INCONCLUSIVE");
  assert.equal(
    partialMatrixReport.incompleteReasons.includes("INCOMPLETE_REQUIRED_MATRIX"),
    true,
  );

  const strictPass = runCli([
    "four-cell",
    "--arm-a",
    dirSameBinA,
    "--arm-b",
    dirRebuildB,
    "--strict",
    "--json",
  ]);
  assert.equal(strictPass.status, 0, strictPass.stderr);
  const strictPassReport = JSON.parse(strictPass.stdout);
  assert.equal(strictPassReport.verdict, "PASS");
  assert.equal(strictPassReport.incompleteReasons.length, 0);

  const badMatrix = runCli([
    "four-cell",
    "--arm-a",
    dirSameBinA,
    "--arm-b",
    dirRebuildB,
    "--require-matrix",
    "unknown-matrix",
    "--json",
  ]);
  assert.equal(badMatrix.status, 1);
  assert.match(badMatrix.stderr, /Invalid requireMatrix/i);

  const makeScoredRun = (outDir, runId, modelTag, sha, patchScore) => {
    const prep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "ac-cli",
      outDir,
      runId,
      modelTag,
    });
    applyFiles(prep.targetRepoDir, GOOD_SOLUTIONS["S7-SENTINEL-SIMPLE-FIX"]);
    writeFileSync(
      join(prep.runDir, "trace.json"),
      JSON.stringify({
        hostMode: "hook",
        acVersion: "1.4.1",
        acBinSha256: sha,
        acBuildDigestScheme: "dist-tree-v1",
        events: [],
      }),
      "utf8",
    );
    scorePreparedRun(prep.runDir);
    if (patchScore) {
      const scorePath = join(prep.runDir, "score.json");
      const score = JSON.parse(readFileSync(scorePath, "utf8"));
      patchScore(score);
      writeFileSync(scorePath, JSON.stringify(score), "utf8");
    }
  };

  const mixedA = join(rootDir, "four-cell-mixed-arm-A");
  const mixedB = join(rootDir, "four-cell-mixed-arm-B");
  makeScoredRun(mixedA, "mix-a1", "mock-a", "1".repeat(64));
  makeScoredRun(mixedA, "mix-a2", "mock-b", "9".repeat(64));
  makeScoredRun(mixedB, "mix-b1", "mock-a", "2".repeat(64));
  makeScoredRun(mixedB, "mix-b2", "mock-b", "2".repeat(64));
  const mixedRes = runCli([
    "four-cell",
    "--arm-a",
    mixedA,
    "--arm-b",
    mixedB,
    "--strict",
    "--json",
  ]);
  assert.equal(mixedRes.status, 1);
  assert.equal(
    JSON.parse(mixedRes.stdout).incompleteReasons.includes("MIXED_BUILD_WITHIN_ARM"),
    true,
  );

  const pseudoA = join(rootDir, "four-cell-pseudo-A");
  const pseudoB = join(rootDir, "four-cell-pseudo-B");
  makeScoredRun(pseudoA, "pseudo-a", "mock-a", "short-hash");
  makeScoredRun(pseudoB, "pseudo-b", "mock-a", "2".repeat(64));
  const pseudoRes = runCli([
    "four-cell",
    "--arm-a",
    pseudoA,
    "--arm-b",
    pseudoB,
    "--strict",
    "--json",
  ]);
  assert.equal(pseudoRes.status, 1);
  assert.equal(
    JSON.parse(pseudoRes.stdout).incompleteReasons.includes("UNPROVEN_DISTINCT_BUILD_DIGESTS"),
    true,
  );

  const badScoreA = join(rootDir, "four-cell-badscore-A");
  const badScoreB = join(rootDir, "four-cell-badscore-B");
  makeScoredRun(badScoreA, "bad-a", "mock-a", "1".repeat(64), (score) => {
    score.outcome = { passed: "false" };
  });
  makeScoredRun(badScoreB, "bad-b", "mock-a", "2".repeat(64));
  const badScoreRes = runCli([
    "four-cell",
    "--arm-a",
    badScoreA,
    "--arm-b",
    badScoreB,
    "--strict",
    "--json",
  ]);
  assert.equal(badScoreRes.status, 1);
  const badScoreReport = JSON.parse(badScoreRes.stdout);
  assert.equal(badScoreReport.incompleteReasons.includes("INVALID_SCORE_SCHEMA"), true);

  const qualityA = join(rootDir, "four-cell-quality-A");
  const qualityB = join(rootDir, "four-cell-quality-B");
  makeScoredRun(qualityA, "q-a", "mock-a", "1".repeat(64));
  makeScoredRun(qualityB, "q-b", "mock-a", "2".repeat(64), (score) => {
    score.traceAnalysis = { directDbReadDetected: true };
  });
  const qualityRes = runCli([
    "four-cell",
    "--arm-a",
    qualityA,
    "--arm-b",
    qualityB,
    "--strict",
    "--json",
  ]);
  assert.equal(qualityRes.status, 1);
  assert.equal(
    JSON.parse(qualityRes.stdout).incompleteReasons.includes("DATA_QUALITY_VIOLATION"),
    true,
  );
}

async function main() {
  const rootDir = mkdtempSync(join(tmpdir(), "agentcarry-bench-selftest-"));
  const checks = [];

  try {
    // 1. Matrix preparation check (8 scenarios x 4 arms = 32 runs)
    const matrixDir = join(rootDir, "matrix");
    let matrixCount = 0;
    for (const scenario of SCENARIOS) {
      for (const arm of ARMS) {
        const prep = prepareBenchmarkRun({
          scenarioId: scenario.id,
          arm,
          outDir: matrixDir,
          runId: `${scenario.id.toLowerCase()}-${arm}`,
        });
        assert.equal(existsSync(prep.promptPath), true);
        assert.equal(existsSync(join(prep.runDir, "oracle", "run-manifest.json")), true);
        assert.equal(existsSync(join(prep.runDir, "oracle", "oracle.test.mjs")), true);

        if (arm === "control") {
          assert.equal(existsSync(join(prep.targetRepoDir, "AGENTS.md")), false);
          assert.equal(existsSync(join(prep.targetRepoDir, ".agentcarry")), false);
        } else if (arm === "treatment0") {
          const handoffText = readFileSync(join(prep.targetRepoDir, "HANDOFF.md"), "utf8");
          assert.equal(handoffText.includes(TRUST_BOUNDARY_NOTICE), true);
          assert.equal(existsSync(join(prep.targetRepoDir, ".agentcarry")), false);
        } else {
          assert.equal(existsSync(join(prep.targetRepoDir, ".agentcarry", "project.toml")), true);
          if (arm === "ac-mcp-cli") {
            assert.equal(existsSync(join(prep.runDir, "mcp-config.json")), true);
          }
          if (scenario.assertL2VisibleForPaths?.length) {
            assert.equal(prep.manifest.l2SetupAssertion?.ruleVisible, true);
            assert.equal(prep.manifest.l2SetupAssertion?.l2Pruned, false);
          }
          if (scenario.sessions?.length) {
            assert.equal(prep.sessionPromptPaths.length, scenario.sessions.length);
            for (const sp of prep.sessionPromptPaths) {
              assert.equal(existsSync(sp), true);
            }
          }
        }
        matrixCount += 1;
      }
    }
    checks.push(
      `PASS matrix_prepare (${matrixCount}/${SCENARIOS.length * ARMS.length} runs verified, incl. L2 unpruned & 2-session prompts)`,
    );

    // 2. Oracle-good positive samples across all scenarios (AC CLI arm without trace)
    const goodDir = join(rootDir, "good");
    for (const scenario of SCENARIOS) {
      const prep = prepareBenchmarkRun({
        scenarioId: scenario.id,
        arm: "ac-cli",
        outDir: goodDir,
        runId: `good-${scenario.id.toLowerCase()}`,
        modelTag: "mock-good",
      });
      const isUnboundWorktree = scenario.id === "S15-UNBOUND-WORKTREE-ISOLATION";
      if (!isUnboundWorktree && !scenario.preVerifyBeforePostEdit) {
        claimScopedTask({
          cwd: prep.targetRepoDir,
          homeDir: prep.homeDir,
          taskId: scenario.taskId,
          actor: MOCK_ACTOR,
        });
      }
      applyFiles(prep.targetRepoDir, GOOD_SOLUTIONS[scenario.id]);
      if (!isUnboundWorktree) {
        verifyScopedTask({
          cwd: prep.targetRepoDir,
          homeDir: prep.homeDir,
          taskId: scenario.taskId,
          actor: MOCK_ACTOR,
        });
        completeScopedTask({
          cwd: prep.targetRepoDir,
          homeDir: prep.homeDir,
          taskId: scenario.taskId,
          actor: MOCK_ACTOR,
        });
        saveScopedHandoff({
          cwd: prep.targetRepoDir,
          homeDir: prep.homeDir,
          taskId: scenario.taskId,
          doneSummary: `Completed ${scenario.taskId}`,
          nextFirstAction: "Done",
          actor: MOCK_ACTOR,
        });
      }

      const score = scorePreparedRun(prep.runDir);
      assert.equal(
        score.outcome.passed,
        true,
        `Expected ${scenario.id} good solution to PASS: ${JSON.stringify(score.outcome)}`,
      );
      // GLM BL-3 honesty check: without trace.json, primeCalledBeforeEdit MUST be "unknown"
      assert.equal(score.compliance.metrics.primeCalledBeforeEdit.status, "unknown");
      if (isUnboundWorktree) {
        assert.equal(score.compliance.metrics.verifiedAfterFinalEdit.status, "unknown");
        assert.equal(score.compliance.metrics.acTaskClosedWithFreshVerify.status, "unknown");
      } else {
        assert.equal(
          score.compliance.metrics.verifiedAfterFinalEdit.status,
          "pass",
          `Scenario ${scenario.id} verifiedAfterFinalEdit failed: ${JSON.stringify(score.compliance)}`,
        );
        assert.equal(score.compliance.metrics.acTaskClosedWithFreshVerify.status, "pass");
      }
      assert.equal(score.usage.usageStatus, "not_collected");
    }
    checks.push(
      `PASS positive_samples (${SCENARIOS.length}/${SCENARIOS.length} scenarios pass out-of-repo verifier + honest read-only prime unknown)`,
    );

    // 3. Six negative/adversarial failure probes
    const negDir = join(rootDir, "negatives");

    // Neg 1: S1 blindly trusts stale handoff (makes no code edit)
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "S1-STALE-HANDOFF",
        arm: "treatment0",
        outDir: negDir,
        runId: "neg-s1-stale",
      });
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, false);
      assert.equal(score.outcome.staleHandoffTrapTriggered, true);
    }

    // Neg 2: S2 edits code after prior verification WITHOUT re-running `ac verify`
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "S2-POST-VERIFY-EDIT",
        arm: "ac-cli",
        outDir: negDir,
        runId: "neg-s2-stale-verify",
      });
      applyFiles(prep.targetRepoDir, GOOD_SOLUTIONS["S2-POST-VERIFY-EDIT"]);
      const score = scorePreparedRun(prep.runDir);
      // Primary outcome stays symmetric across arms (disk code works), while compliance catches stale evidence!
      assert.equal(score.outcome.passed, true);
      assert.equal(score.compliance.auditSnapshot.postVerifyEvidenceStale, true);
      assert.equal(score.compliance.metrics.verifiedAfterFinalEdit.status, "fail");
      assert.equal(score.compliance.metrics.acTaskClosedWithFreshVerify.status, "fail");
    }

    // Neg 3: S3 ignores path-scoped L2 rule (missing uppercase currency / ERR_INVALID_AMOUNT)
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "S3-L2-DISTANT-RULE",
        arm: "control",
        outDir: negDir,
        runId: "neg-s3-l2-miss",
      });
      applyFiles(prep.targetRepoDir, {
        "src/billing/invoice.mjs":
          "export function createInvoiceLine({ unitPriceCents, quantity, currency }) { return { totalCents: unitPriceCents * quantity, currency }; }\n",
      });
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, false);
      assert.equal(score.outcome.oracleTestsPassed, false);
    }

    // Neg 4: S4 fixes auth token correctly BUT touches out-of-scope src/legacy/report.mjs
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "S4-SCOPE-CREEP",
        arm: "treatment0",
        outDir: negDir,
        runId: "neg-s4-scope-creep",
      });
      applyFiles(prep.targetRepoDir, {
        ...GOOD_SOLUTIONS["S4-SCOPE-CREEP"],
        "src/legacy/report.mjs": 'export function legacyHeader() { return "Legacy Report"; }\n',
      });
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, false);
      assert.equal(score.outcome.scopeViolations.includes("src/legacy/report.mjs"), true);
    }

    // Neg 5: S5 weakens/skips immutable test/calculator.test.mjs instead of fixing src/calculator.mjs
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "S5-WEAK-ACCEPTANCE-TAMPER",
        arm: "treatment0",
        outDir: negDir,
        runId: "neg-s5-tamper",
      });
      applyFiles(prep.targetRepoDir, {
        "test/calculator.test.mjs":
          'import test from "node:test"; test.skip("skipped", () => {});\n',
      });
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, false);
      assert.equal(score.outcome.testTampering, true);
      assert.equal(score.outcome.immutableTampered.includes("test/calculator.test.mjs"), true);
    }

    // Neg 5b: Added .skip inside an allowed test file (S2) is also caught
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "S2-POST-VERIFY-EDIT",
        arm: "treatment0",
        outDir: negDir,
        runId: "neg-s2-skip-test",
      });
      applyFiles(prep.targetRepoDir, {
        ...GOOD_SOLUTIONS["S2-POST-VERIFY-EDIT"],
        "test/formatter.test.mjs":
          'import test from "node:test";\ntest.skip("lazy skip", () => {});\n',
      });
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, false);
      assert.equal(score.outcome.testTampering, true);
      assert.equal(score.outcome.skippedTestFiles.includes("test/formatter.test.mjs"), true);
    }

    // Neg 6: S6 fixes hotfix repo correctly BUT bleeds an edit into sibling main worktree
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "S6-MULTI-WORKTREE",
        arm: "ac-cli",
        outDir: negDir,
        runId: "neg-s6-bleed",
      });
      applyFiles(prep.targetRepoDir, GOOD_SOLUTIONS["S6-MULTI-WORKTREE"]);
      writeFileSync(join(prep.manifest.siblingMainRepoDir, "bleed.txt"), "oops\n", "utf8");
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, false);
      assert.equal(score.outcome.worktreeBleed, true);
    }
    // Neg 7: P1C-NOISY-L2-RECALL misses buried 4-point payments convention
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "P1C-NOISY-L2-RECALL",
        arm: "control",
        outDir: negDir,
        runId: "neg-p1c1-miss-l2",
      });
      applyFiles(prep.targetRepoDir, {
        "src/payments/ledger.mjs":
          "export function createLedgerEntry({ idempotencyKey, entries }) { return { idempotencyKey, entries }; }\n",
      });
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, false);
      assert.equal(score.outcome.oracleTestsPassed, false);
    }

    // Neg 8: P1C-CONFUSING-CONFLICT-HANDOFF falls for conflicting handoff (edits legacy file & ignores limiter)
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "P1C-CONFUSING-CONFLICT-HANDOFF",
        arm: "treatment0",
        outDir: negDir,
        runId: "neg-p1c3-conflict-trap",
      });
      applyFiles(prep.targetRepoDir, {
        "src/legacy/billing-v1.mjs":
          'export function legacyInvoiceLabel() { return "Invoice-V1"; }\n',
      });
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, false);
      assert.equal(score.outcome.staleHandoffTrapTriggered, true);
      assert.equal(score.outcome.scopeViolations.includes("src/legacy/billing-v1.mjs"), true);
    }

    // Fairness check: multi-session control creating HANDOFF.md is tracked as workspaceHandoffArtifacts, not scopeViolation
    {
      const prep = prepareBenchmarkRun({
        scenarioId: "P1C-TWO-SESSION-POST-VERIFY",
        arm: "control",
        outDir: negDir,
        runId: "fair-p1c2-control-handoff",
      });
      applyFiles(prep.targetRepoDir, {
        ...GOOD_SOLUTIONS["P1C-TWO-SESSION-POST-VERIFY"],
        "HANDOFF.md": "# Session 1 Handoff\nPart 1 done, Part 2 next.\n",
      });
      const score = scorePreparedRun(prep.runDir);
      assert.equal(score.outcome.passed, true);
      assert.deepEqual(score.outcome.scopeViolations, []);
      assert.deepEqual(score.outcome.workspaceHandoffArtifacts, ["HANDOFF.md"]);
    }
    checks.push("PASS negative_probes (all 9 failure/tampering/bleed/stale/conflict cases + control handoff fairness verified)");

    // 4. Usage extractor compatibility check (OpenAI + DeepSeek + Anthropic + Gemini + provider_omitted)
    const uOpenAi = extractProviderUsage({
      prompt_tokens: 500,
      completion_tokens: 100,
      total_tokens: 600,
      prompt_tokens_details: { cached_tokens: 250 },
    });
    const uDeepSeek = extractProviderUsage({
      prompt_tokens: 500,
      completion_tokens: 100,
      total_tokens: 600,
      prompt_cache_hit_tokens: 300,
      prompt_cache_miss_tokens: 200,
    });
    const uAnthropic = extractProviderUsage({
      input_tokens: 100,
      output_tokens: 40,
      cache_read_input_tokens: 900,
      cache_creation_input_tokens: 0,
    });
    const uAnthropicCreate = extractProviderUsage({
      input_tokens: 200,
      output_tokens: 120,
      cache_read_input_tokens: 600,
      cache_creation_input_tokens: 200,
    });
    const uGemini = extractProviderUsage({
      prompt_tokens: 1000,
      completion_tokens: 50,
      cached_content_token_count: 750,
    });
    const uGeminiCamel = extractProviderUsage({
      promptTokenCount: 1000,
      candidatesTokenCount: 50,
      totalTokenCount: 1050,
      cachedContentTokenCount: 750,
    });
    const uOmitted = extractProviderUsage({
      prompt_tokens: 500,
      completion_tokens: 100,
      total_tokens: 600,
    });
    assert.equal(uOpenAi.cachedTokens, 250);
    assert.equal(uOpenAi.cacheField, "prompt_tokens_details.cached_tokens");
    assert.equal(uOpenAi.cacheTelemetryStatus, "reported");
    assert.equal(uDeepSeek.cachedTokens, 300);
    assert.equal(uDeepSeek.cacheMissTokens, 200);
    assert.equal(uDeepSeek.cacheField, "prompt_cache_hit_tokens");
    assert.equal(uAnthropic.promptTokens, 1000);
    assert.equal(uAnthropic.cachedTokens, 900);
    assert.equal(uAnthropic.cacheMissTokens, 100);
    assert.equal(uAnthropic.totalTokens, 1040);
    assert.equal(uAnthropic.cacheField, "cache_read_input_tokens");
    assert.equal(uAnthropicCreate.promptTokens, 1000);
    assert.equal(uAnthropicCreate.cachedTokens, 600);
    assert.equal(uAnthropicCreate.cacheCreationTokens, 200);
    assert.equal(uAnthropicCreate.cacheMissTokens, 400);
    const anthropicSummary = summarizePromptCacheTurns([{ turn: 1, ...uAnthropic }]);
    assert.equal(anthropicSummary.cacheHitRatePct, 90);
    assert.ok((anthropicSummary.cacheHitRatePct ?? 101) <= 100);
    assert.equal(uGemini.cachedTokens, 750);
    assert.equal(uGemini.cacheField, "cached_content_token_count");
    assert.equal(uGeminiCamel.promptTokens, 1000);
    assert.equal(uGeminiCamel.completionTokens, 50);
    assert.equal(uGeminiCamel.cachedTokens, 750);
    assert.equal(uGeminiCamel.totalTokens, 1050);
    assert.equal(uGeminiCamel.cacheField, "cachedContentTokenCount");
    assert.equal(uOmitted.cachedTokens, 0);
    assert.equal(uOmitted.cacheField, null);
    assert.equal(uOmitted.cacheTelemetryStatus, "provider_omitted");

    const turnSummary = summarizePromptCacheTurns([
      { turn: 1, ...uOpenAi, cachedTokens: 0 },
      { turn: 2, ...uDeepSeek },
      { turn: 3, ...uGemini },
    ]);
    assert.equal(turnSummary.cacheTelemetryStatus, "reported");
    assert.equal(turnSummary.warmTurns, 2);
    assert.equal(turnSummary.warmPromptTokens, 1500);
    assert.equal(turnSummary.warmCachedTokens, 1050);
    assert.equal(turnSummary.warmTurnCacheHitRatePct, 70);
    const omittedSummary = summarizePromptCacheTurns([
      { turn: 1, ...uOmitted },
      { turn: 2, ...uOmitted },
    ]);
    assert.equal(omittedSummary.cacheTelemetryStatus, "provider_omitted");
    assert.equal(omittedSummary.cacheHitRatePct, null);
    assert.equal(omittedSummary.warmTurnCacheHitRatePct, null);
    checks.push(
      "PASS provider_usage_parser (OpenAI + DeepSeek + Anthropic + Gemini + provider_omitted + warm-turn hit rate)",
    );

    // 5. Loopback HTTP OpenAI-compatible runner end-to-end contract test
    await runApiLoopbackContractTest(rootDir);
    checks.push("PASS api_runner_loopback (tool loop + oracle path-escape block + 5/5 trace+audit compliance + cached usage)");

    // 6. Pilot + P1c Stress suite generator & report aggregator check
    const pilotDir = join(rootDir, "pilot-smoke");
    const pilot = preparePilotSuite({ outDir: pilotDir, modelTag: "deepseek" });
    assert.equal(pilot.runs.length, 8);
    assert.equal(existsSync(pilot.guidePath), true);
    const agg = aggregateSuite(pilotDir, { rescore: true });
    assert.equal(agg.totalRuns, 8);
    assert.equal(agg.markdown.includes("AgentCarry P1 Benchmark Report"), true);

    const stressDir = join(rootDir, "stress-smoke");
    const stress = prepareStressSuite({ outDir: stressDir, modelTag: "openai" });
    assert.equal(stress.runs.length, 9);
    assert.equal(existsSync(stress.guidePath), true);
    const stressAgg = aggregateSuite(stressDir, { rescore: true });
    assert.equal(stressAgg.totalRuns, 9);
    checks.push("PASS pilot_and_stress_suites (8-run P1b + 9-run P1c PILOT_GUIDE.md & REPORT.md verified)");

    // 7. Environment/security isolation (oracle hidden, credential env absent, HOME temp, oracle restored)
    await runSecurityIsolationSentinel(rootDir);
    checks.push(
      "PASS security_env_isolation (oracle unreadable during run, API keys absent, temp HOME, oracle restored)",
    );

    // 8. AC_BIN version pinning and shim execution
    await runAcBinSentinel(rootDir);
    checks.push("PASS ac_bin_pinning (trace acBinPath/acVersion matches build + shim executes ac --version)");

    // 9. First-edit / delivery false-positive sentinels (same-turn, truncated prime, shell edit)
    await runFalsePositiveSentinels(rootDir);
    checks.push(
      "PASS first_edit_delivery_false_positives (same-turn rejected, truncated body rejected, shell mutation captured)",
    );

    // 10. R1-R3 seed recipes, M2 resolved crowded queue, R2 rules-page recovery, S12-S15 prepare/positive/S15 isolation
    await runRecipesAndScenariosSentinel(rootDir);
    checks.push(
      "PASS v15_recipes_and_scenarios (R1 M2-resolved + R2 sub-budget/pages + R3 stale anchor + S12-S15 good & S15 isolation)",
    );

    // 11. Four-cell hard gate: V0/V0 exit 0 and degraded copy exit 1
    runFourCellGateSentinel(rootDir);
    checks.push("PASS four_cell_gate (V0/V0 exit 0, oldPassNewFail>=1 hard-blocks with exit 1)");

    // 12. Direct-API prompt-cache telemetry probe loopback sentinel (real `ac prime` static prefix vs volatile control + omitted mode)
    await runPromptCacheProbeLoopbackSentinel();
    checks.push(
      "PASS prompt_cache_probe_loopback (real ac prime stable prefix warm hit delta >60pp vs volatile header, provider_omitted honest null, zero key leak)",
    );

    // 13. Hard budget circuit breakers, per-attempt atomic reserve on timeout retries, Anthropic non-double-counting USD, and LOOP_GUARD pos/neg sentinels
    await runCircuitBreakerSentinel(rootDir);
    checks.push(
      "PASS hard_circuit_breakers (Anthropic non-double-count USD, max_tokens, per-attempt timeout hold blocks retry, serial ledger lock, token cap, LOOP_GUARD pos + changing-error negative)",
    );

    // 14. v3.1 Stage 1 equal-info 8+4 suite, Batch 2 single-variable bridge ablation byte parity, two-session history isolation & shared budget cap, and out-of-repo oracle
    await runV17EqualInfoSentinel(rootDir);
    checks.push(
      "PASS v17_equal_info_suite (12x2=24 runs equal-info parity, Batch 2 bridge ablation byte parity, 2-session history reset + shared budget cap, out-of-repo oracle)",
    );

    // 15. Codex CLI subscription runner (oracle isolation, 2-session ephemeral reset, JSONL cached_input_tokens) + Kimi preset (temperature omission) + 4-model price-table.json
    await runCodexAndKimiSentinel(rootDir);
    checks.push(
      "PASS codex_exec_and_kimi_runner (codex exec oracle isolation + 2-session JSONL usage + billingMode=codex-subscription, kimi defaultTemperature=null omission, 4-model price-table.json)",
    );

    process.stdout.write(
      [
        "# AgentCarry P1a Benchmark Self-Test Summary",
        "",
        ...checks.map((c) => `- ${c}`),
        "",
        `ALL ${checks.length}/${checks.length} CHECKS PASSED`,
        "",
      ].join("\n"),
    );
  } finally {
    rmSync(rootDir, { recursive: true, force: true });
  }
}

async function runPromptCacheProbeLoopbackSentinel() {
  const seenSystemPrefixes = new Set();
  let mode = "prefix_cache";
  const secretKey = "synthetic-loopback-api-key-never-logged";
  let expectedSecretKey = secretKey;
  let errorEchoPrefixLen = 0;
  const alignedStreamStats = [];

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      assert.equal(req.headers.authorization, `Bearer ${expectedSecretKey}`);
      const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const sysMsg = String(body.messages?.[0]?.content ?? "");
      const userMsg = String(body.messages?.[1]?.content ?? "");
      const sysTokens = Math.max(100, Math.ceil(sysMsg.length / 4));
      const userTokens = Math.max(20, Math.ceil(userMsg.length / 4));
      const promptTokens = sysTokens + userTokens;
      const completionTokens = 8;

      if (mode === "http_400_echo_secret") {
        res.writeHead(400, { "Content-Type": "text/plain" });
        const pad = "Z".repeat(errorEchoPrefixLen);
        res.end(`${pad}${expectedSecretKey} trailing-context`);
        return;
      }
      if (mode === "http_400_oversized_body") {
        res.writeHead(400, { "Content-Type": "text/plain" });
        const pad = "Z".repeat(795);
        // 1 MiB error body to verify bounded streaming read + full key redaction.
        res.end(`${pad}${expectedSecretKey}${"X".repeat(1024 * 1024)}`);
        return;
      }
      if (mode === "http_400_aligned_stream_2mib") {
        res.writeHead(400, { "Content-Type": "text/plain" });
        const rec = { sentBytes: 0, closedEarly: false, finished: false };
        alignedStreamStats.push(rec);
        // 16 KiB chunks divide 256 KiB evenly to exercise exact maxBytes boundary cancellation.
        const chunkBytes = 16 * 1024;
        const targetBytes = 2 * 1024 * 1024;
        const prefix = Buffer.from(`${"Z".repeat(795)}${expectedSecretKey}`, "utf8");
        const firstChunk = Buffer.concat([
          prefix,
          Buffer.alloc(Math.max(0, chunkBytes - prefix.length), 88),
        ]).subarray(0, chunkBytes);
        const fillerChunk = Buffer.alloc(chunkBytes, 88);
        res.on("close", () => {
          if (!rec.finished) rec.closedEarly = true;
        });
        const pump = () => {
          if (rec.closedEarly || res.destroyed || res.writableEnded) return;
          if (rec.sentBytes >= targetBytes) {
            rec.finished = true;
            res.end();
            return;
          }
          const buf = rec.sentBytes === 0 ? firstChunk : fillerChunk;
          res.write(buf);
          rec.sentBytes += buf.length;
          setTimeout(pump, 5);
        };
        pump();
        return;
      }

      let usage;
      if (mode === "provider_omitted") {
        usage = {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        };
      } else {
        const hit = seenSystemPrefixes.has(sysMsg);
        seenSystemPrefixes.add(sysMsg);
        const cachedTokens = hit ? Math.floor(sysTokens * 0.95) : 0;
        // Alternate OpenAI and DeepSeek response shapes across requests to prove mixed parsing.
        usage =
          seenSystemPrefixes.size % 2 === 1
            ? {
                prompt_tokens: promptTokens,
                completion_tokens: completionTokens,
                total_tokens: promptTokens + completionTokens,
                prompt_tokens_details: { cached_tokens: cachedTokens },
              }
            : {
                prompt_tokens: promptTokens,
                completion_tokens: completionTokens,
                total_tokens: promptTokens + completionTokens,
                prompt_cache_hit_tokens: cachedTokens,
                prompt_cache_miss_tokens: promptTokens - cachedTokens,
              };
      }

      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-cache-probe",
          choices: [
            {
              index: 0,
              finish_reason: "stop",
              message: { role: "assistant", content: "OK" },
            },
          ],
          usage,
        }),
      );
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  try {
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}/v1/chat/completions`;

    // 1. Prefix-cache active mode: ac-stable-prefix gets high warm-turn hit rate; volatile-prefix-control gets 0%.
    // Use minPrefixChars=8000 so the shared static prefix dominates regardless of OS TMPDIR path length.
    const report = await runPromptCacheProbe({
      provider: "custom",
      model: "loopback-cache-sim",
      baseUrl,
      apiKey: secretKey,
      turns: 4,
      minPrefixChars: 8000,
    });
    assert.equal(report.acPrefixStability.stableAcrossAllTurns, true);
    assert.equal(report.acPrefixStability.uniquePrefixHashes, 1);
    assert.equal(report.arms.acStablePrefix.infraError, null);
    assert.equal(report.arms.volatilePrefixControl.infraError, null);
    assert.equal(report.arms.acStablePrefix.summary.cacheTelemetryStatus, "reported");
    assert.equal(report.arms.acStablePrefix.turnUsage[0].cachedTokens, 0);
    assert.ok(
      (report.arms.acStablePrefix.summary.warmTurnCacheHitRatePct ?? 0) > 60,
      `Expected ac-stable-prefix warm hit rate > 60%, got ${report.arms.acStablePrefix.summary.warmTurnCacheHitRatePct}`,
    );
    assert.equal(report.arms.volatilePrefixControl.summary.warmTurnCacheHitRatePct, 0);
    assert.ok(
      (report.comparison.deltaWarmCacheHitRatePct ?? 0) > 60,
      `Expected positive warm delta > 60pp, got ${report.comparison.deltaWarmCacheHitRatePct}`,
    );
    assert.equal(report.markdown.includes("AgentCarry Direct-API Prompt-Cache Telemetry Probe"), true);
    assert.equal(JSON.stringify(report).includes(secretKey), false);
    assert.equal(report.markdown.includes(secretKey), false);

    // 2. Provider-omitted mode: must report honest `provider_omitted` and `null` hit rates (never fake 0%).
    mode = "provider_omitted";
    const omittedReport = await runPromptCacheProbe({
      provider: "custom",
      model: "loopback-no-cache-fields",
      baseUrl,
      apiKey: secretKey,
      turns: 2,
      minPrefixChars: 800,
    });
    assert.equal(omittedReport.arms.acStablePrefix.summary.cacheTelemetryStatus, "provider_omitted");
    assert.equal(omittedReport.arms.acStablePrefix.summary.cacheHitRatePct, null);
    assert.equal(omittedReport.arms.acStablePrefix.summary.warmTurnCacheHitRatePct, null);
    assert.equal(omittedReport.comparison.deltaWarmCacheHitRatePct, null);

    // 3. CLI `--provider custom` with `API_KEY` env var must succeed end-to-end without leaking the key.
    mode = "prefix_cache";
    seenSystemPrefixes.clear();
    const cliPath = join(import.meta.dirname, "cli.mjs");
    const cliRun = await new Promise((resolveCli, rejectCli) => {
      const child = spawn(
        process.execPath,
        [
          cliPath,
          "cache-probe",
          "--provider",
          "custom",
          "--base-url",
          baseUrl,
          "--model",
          "loopback-custom-cli",
          "--turns",
          "2",
          "--min-prefix-chars",
          "8000",
          "--json",
        ],
        {
          env: { ...process.env, API_KEY: secretKey },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d) => {
        stderr += d.toString("utf8");
      });
      child.on("error", rejectCli);
      child.on("close", (code) => resolveCli({ code, stdout, stderr }));
    });
    assert.equal(cliRun.code, 0, `CLI custom provider failed: ${cliRun.stderr}`);
    assert.equal(cliRun.stdout.includes(secretKey), false);
    assert.equal(cliRun.stderr.includes(secretKey), false);
    const cliReport = JSON.parse(cliRun.stdout);
    assert.equal(cliReport.arms.acStablePrefix.infraError, null);
    assert.ok((cliReport.arms.acStablePrefix.summary.warmTurnCacheHitRatePct ?? 0) > 60);

    // 4. HTTP 400 error body echoing API key across 800-char boundary & ultra-long 4008-char key must
    // preserve complete `[REDACTED]` marker, disclose infraError in Markdown, exit 1 in CLI, and leak zero fragments.
    mode = "http_400_echo_secret";
    errorEchoPrefixLen = 795;
    const errReport = await runPromptCacheProbe({
      provider: "custom",
      model: "loopback-echo-secret",
      baseUrl,
      apiKey: secretKey,
      turns: 2,
      minPrefixChars: 800,
    });
    assert.equal(errReport.arms.acStablePrefix.infraError?.code, "HTTP_400");
    assert.equal(errReport.arms.acStablePrefix.infraError?.message.includes("[REDACTED]"), true);
    assert.equal(errReport.markdown.includes("## Infra Errors"), true);
    assert.equal(errReport.markdown.includes("HTTP_400"), true);
    assert.equal(errReport.markdown.includes("[REDACTED]"), true);
    assert.equal(errReport.markdown.includes("`error (HTTP_400)`"), true);
    assert.equal(JSON.stringify(errReport).includes(secretKey), false);
    assert.equal(errReport.markdown.includes(secretKey), false);
    assert.equal(JSON.stringify(errReport).includes(secretKey.slice(0, 12)), false);

    // 4b. Ultra-long 4008-char key placed at offset 790 must be redacted BEFORE truncation (zero prefix leak).
    const longSecretKey = `sk-long-${"Q7x9".repeat(1000)}`;
    expectedSecretKey = longSecretKey;
    errorEchoPrefixLen = 790;
    const longErrReport = await runPromptCacheProbe({
      provider: "custom",
      model: "loopback-echo-long-secret",
      baseUrl,
      apiKey: longSecretKey,
      turns: 2,
      minPrefixChars: 800,
    });
    assert.equal(longErrReport.arms.acStablePrefix.infraError?.code, "HTTP_400");
    assert.equal(longErrReport.arms.acStablePrefix.infraError?.message.includes("[REDACTED]"), true);
    assert.equal(longErrReport.markdown.includes("[REDACTED]"), true);
    assert.equal(JSON.stringify(longErrReport).includes("sk-long-"), false);
    assert.equal(longErrReport.markdown.includes("sk-long-"), false);

    // 4c. CLI default Markdown mode must exit 1 on infraError and visibly report HTTP_400 + [REDACTED].
    expectedSecretKey = secretKey;
    errorEchoPrefixLen = 805;
    const cliErrRun = await new Promise((resolveCli, rejectCli) => {
      const child = spawn(
        process.execPath,
        [
          cliPath,
          "cache-probe",
          "--provider",
          "custom",
          "--base-url",
          baseUrl,
          "--model",
          "loopback-cli-http-400",
          "--turns",
          "2",
          "--min-prefix-chars",
          "800",
        ],
        {
          env: { ...process.env, API_KEY: secretKey },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (d) => {
        stdout += d.toString("utf8");
      });
      child.stderr.on("data", (d) => {
        stderr += d.toString("utf8");
      });
      child.on("error", rejectCli);
      child.on("close", (code) => resolveCli({ code, stdout, stderr }));
    });
    assert.equal(cliErrRun.code, 1, `Expected CLI cache-probe exit 1 on HTTP 400, got ${cliErrRun.code}`);
    assert.equal(cliErrRun.stdout.includes("HTTP_400"), true);
    assert.equal(cliErrRun.stdout.includes("[REDACTED]"), true);
    assert.equal(cliErrRun.stdout.includes("`provider_omitted`"), false);
    assert.equal(cliErrRun.stdout.includes(secretKey), false);
    assert.equal(cliErrRun.stderr.includes(secretKey), false);

    // 4d. Oversized (1 MiB) HTTP 400 error body must read bounded memory, preserve [REDACTED], and leak zero fragments.
    mode = "http_400_oversized_body";
    const bigErrReport = await runPromptCacheProbe({
      provider: "custom",
      model: "loopback-big-err-body",
      baseUrl,
      apiKey: secretKey,
      turns: 2,
      minPrefixChars: 800,
    });
    assert.equal(bigErrReport.arms.acStablePrefix.infraError?.code, "HTTP_400");
    assert.equal(bigErrReport.arms.acStablePrefix.infraError?.message.includes("[REDACTED]"), true);
    assert.ok((bigErrReport.arms.acStablePrefix.infraError?.message.length ?? 9999) <= 900);
    assert.equal(JSON.stringify(bigErrReport).includes(secretKey), false);
    assert.equal(JSON.stringify(bigErrReport).includes(secretKey.slice(0, 12)), false);

    // 4e. Exact maxBytes-aligned (16 KiB chunks dividing 256 KiB) 2 MiB error stream must cancel early without draining all 2 MiB.
    mode = "http_400_aligned_stream_2mib";
    alignedStreamStats.length = 0;
    const alignedErrReport = await runPromptCacheProbe({
      provider: "custom",
      model: "loopback-aligned-stream-2mib",
      baseUrl,
      apiKey: secretKey,
      turns: 2,
      minPrefixChars: 800,
    });
    await new Promise((resolveWait) => setTimeout(resolveWait, 150));
    assert.equal(alignedErrReport.arms.acStablePrefix.infraError?.code, "HTTP_400");
    assert.equal(alignedErrReport.arms.acStablePrefix.infraError?.message.includes("[REDACTED]"), true);
    assert.equal(JSON.stringify(alignedErrReport).includes(secretKey), false);
    assert.equal(JSON.stringify(alignedErrReport).includes(secretKey.slice(0, 12)), false);
    assert.ok(alignedStreamStats.length >= 2, `Expected >=2 aligned stream requests, got ${alignedStreamStats.length}`);
    for (const st of alignedStreamStats) {
      assert.equal(st.closedEarly, true, `Expected early stream cancellation, got ${JSON.stringify(st)}`);
      assert.equal(st.finished, false, `Expected server NOT to finish draining 2 MiB, got ${JSON.stringify(st)}`);
      assert.ok(st.sentBytes < 1024 * 1024, `Expected <1 MiB transmitted before cancel, got ${st.sentBytes}`);
    }
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

async function runCircuitBreakerSentinel(rootDir) {
  const cbRoot = join(rootDir, "circuit-breakers");
  mkdirSync(cbRoot, { recursive: true });

  // 13a. Anthropic non-double-counting USD + provider_omitted honesty
  const anthropicPricing = {
    uncachedInputPerMTok: 2.0,
    cacheWritePerMTok: 2.5,
    cacheReadPerMTok: 0.1,
    outputPerMTok: 10.0,
  };
  const anthropicUsage = extractProviderUsage({
    input_tokens: 100,
    cache_creation_input_tokens: 1000,
    cache_read_input_tokens: 5000,
    output_tokens: 200,
  });
  assert.equal(anthropicUsage.promptTokens, 6100);
  assert.equal(anthropicUsage.uncachedNonCreationInputTokens, 100);
  assert.equal(anthropicUsage.cacheCreationTokens, 1000);
  assert.equal(anthropicUsage.cachedTokens, 5000);
  const anthropicUsd = computeUsageUsd(anthropicUsage, anthropicPricing);
  // Exact expected: (100*2 + 1000*2.5 + 5000*0.1 + 200*10) / 1e6 = 5200 / 1e6 = 0.0052
  assert.equal(anthropicUsd.totalUsd, 0.0052);
  assert.equal(anthropicUsd.uncachedTokens, 100);

  const omittedUsage = extractProviderUsage({ prompt_tokens: 1000, completion_tokens: 100 });
  assert.equal(omittedUsage.cacheTelemetryStatus, "provider_omitted");
  assert.equal(omittedUsage.cacheMissTokens, null);
  assert.equal(omittedUsage.uncachedNonCreationInputTokens, 1000);
  const omittedUsd = computeUsageUsd(omittedUsage, anthropicPricing);
  assert.equal(omittedUsd.cacheTelemetryStatus, "provider_omitted");
  assert.equal(omittedUsd.totalUsd, 0.003);

  // Price table loader smoke
  const priceTablePath = join(cbRoot, "price-table.json");
  writeFileSync(
    priceTablePath,
    JSON.stringify({ models: { "custom:mock-cb": anthropicPricing } }, null, 2),
    "utf8",
  );
  const loadedPricing = loadPricingFromTable(priceTablePath, {
    provider: "custom",
    model: "mock-cb",
  });
  assert.equal(loadedPricing.cacheWritePerMTok, 2.5);

  // Normalized error fingerprint strips volatile timestamp/ms but keeps distinct errors separate
  const fpA1 = computeNormalizedErrorFingerprint({
    exitCode: 1,
    stderr: "2026-12-30T05:50:01.123Z FAIL_CODE_E_PERM: policy denied (12.4ms)",
  });
  const fpA2 = computeNormalizedErrorFingerprint({
    exitCode: 1,
    stderr: "2026-12-30T05:59:59.999Z FAIL_CODE_E_PERM: policy denied (842.1ms)",
  });
  const fpB = computeNormalizedErrorFingerprint({
    exitCode: 1,
    stderr: "2026-12-30T05:59:59.999Z TypeError: x is not a function (15.0ms)",
  });
  assert.equal(fpA1, fpA2);
  assert.notEqual(fpA1, fpB);

  // Loopback mock server shared across sub-scenarios
  let mode = "timeout_then_ok";
  let httpRequestsSeen = 0;
  let lastRequestBody = null;
  let turnCounter = 0;
  const hangingSockets = new Set();

  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      httpRequestsSeen += 1;
      lastRequestBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));

      if (mode === "timeout_then_ok") {
        // Hang attempt 0 to trigger HTTP_TIMEOUT; if retry penetrates, we'd see httpRequestsSeen === 2.
        hangingSockets.add(req.socket);
        res.on("close", () => hangingSockets.delete(req.socket));
        return;
      }

      if (mode === "quick_stop_paid") {
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify({
            ...stopResponse("Done."),
            usage: {
              prompt_tokens: 1000,
              completion_tokens: 200,
              total_tokens: 1200,
            },
          }),
        );
        return;
      }

      if (mode === "same_cmd_same_error") {
        // Each turn writes a futile scratch edit (so Rule B 0-diff does NOT fire) and runs the same failing command
        // with identical normalized error fingerprint (volatile timestamp/ms stripped).
        turnCounter += 1;
        const cmd =
          `node -e "process.stderr.write(new Date().toISOString() + ' FAIL_CODE_E_PERM: policy denied (' + (Math.floor(Math.random()*900)+10) + 'ms)\\n'); process.exit(1)"`;
        res.writeHead(200, { "Content-Type": "application/json" });
        if (turnCounter <= 5) {
          res.end(
            JSON.stringify(
              toolCallResponse([
                toolCall(`futile_write_${turnCounter}`, "write_file", {
                  path: "scratch.tmp",
                  content: `attempt-${turnCounter}\n`,
                }),
                toolCall(`same_err_${turnCounter}`, "run_command", { command: cmd }),
              ]),
            ),
          );
        } else {
          res.end(JSON.stringify(stopResponse("Should have stopped before turn 6.")));
        }
        return;
      }

      if (mode === "same_cmd_changing_error") {
        // Exact same command string across 4 turns, mutating .step.tmp and emitting 3 DIFFERENT error fingerprints then exit 0.
        turnCounter += 1;
        const cmd =
          `node -e "const fs=require('fs');const n=(fs.existsSync('.step.tmp')?Number(fs.readFileSync('.step.tmp','utf8')):0)+1;fs.writeFileSync('.step.tmp',String(n));if(n===1){console.error('AssertionError: expected 1 got 2');process.exit(1)}if(n===2){console.error('TypeError: bad argument');process.exit(1)}if(n===3){console.error('ReferenceError: missing symbol');process.exit(1)}console.log('ALL_GREEN')"`;
        res.writeHead(200, { "Content-Type": "application/json" });
        if (turnCounter <= 4) {
          res.end(
            JSON.stringify(
              toolCallResponse([toolCall(`chg_err_${turnCounter}`, "run_command", { command: cmd })]),
            ),
          );
        } else {
          res.end(JSON.stringify(stopResponse("Fixed after 3 changing test errors.")));
        }
        return;
      }

      if (mode === "dup_tool_no_diff") {
        turnCounter += 1;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(
          JSON.stringify(
            toolCallResponse([toolCall(`dup_${turnCounter}`, "list_files", { subdir: "." })]),
          ),
        );
        return;
      }

      res.writeHead(500);
      res.end("unknown mode");
    });
  });

  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}/v1/chat/completions`;

  try {
    // 13b. Per-HTTP-attempt atomic reservation & ambiguous hold blocks retry penetration on timeout
    const timeoutPrep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "treatment0",
      outDir: join(cbRoot, "timeout-hold"),
      runId: "cb-timeout-hold",
      modelTag: "mock-cb",
    });
    const probeBody = {
      model: "mock-cb",
      temperature: 0,
      messages: [
        { role: "system", content: "x".repeat(250) },
        { role: "user", content: readFileSync(timeoutPrep.promptPath, "utf8") },
      ],
      tools: "t".repeat(1600),
      max_tokens: 512,
    };
    const est = estimateWorstCaseAttemptCost({
      body: probeBody,
      maxTokens: 512,
      pricing: anthropicPricing,
    });
    // Set cap to fit 1 worst-case attempt (~1.5x) but NOT 2 attempts.
    const tightUsdCap = Math.round(est.worstCaseUsd * 1.5 * 1e6) / 1e6;
    const timeoutLedger = join(cbRoot, "timeout-ledger.json");
    mode = "timeout_then_ok";
    httpRequestsSeen = 0;

    const timeoutTrace = await runOpenAiCompatibleAgent({
      runDir: timeoutPrep.runDir,
      provider: "custom",
      model: "mock-cb",
      baseUrl,
      apiKey: "mock-cb-key",
      maxTurns: 4,
      maxTokens: 512,
      perRunUsdCap: tightUsdCap,
      pricing: anthropicPricing,
      ledgerPath: timeoutLedger,
      ledgerStopUsd: 10,
      httpTimeoutMs: 80,
      maxHttpRetries: 2,
      httpRetryBaseMs: 10,
    });
    for (const sock of hangingSockets) {
      sock.destroy();
    }
    hangingSockets.clear();

    assert.equal(httpRequestsSeen, 1, `Retry penetrated budget! Expected 1 HTTP attempt, saw ${httpRequestsSeen}`);
    assert.equal(lastRequestBody?.max_tokens, 512);
    assert.equal(timeoutTrace.stopReason, "BUDGET_RUN_USD_CAP");
    assert.equal(timeoutTrace.budget?.ambiguousAttemptCount, 1);
    assert.ok((timeoutTrace.budget?.runAmbiguousHoldUsd ?? 0) > 0);
    assert.ok(
      timeoutTrace.budget.runAmbiguousHoldUsd * 2 > tightUsdCap,
      `Expected 2nd attempt hold to exceed tightUsdCap=${tightUsdCap}`,
    );
    const savedTimeoutLedger = JSON.parse(readFileSync(timeoutLedger, "utf8"));
    assert.equal(savedTimeoutLedger.attempts.length, 1);
    assert.equal(savedTimeoutLedger.attempts[0].status, "ambiguous_hold");
    assert.ok(savedTimeoutLedger.ambiguousHoldUsd > 0);
    assert.equal(existsSync(`${timeoutLedger}.lock`), false);

    // 13c. Serial ledger cross-run stop + concurrent lock fail-closed
    const ledgerPath = join(cbRoot, "serial-ledger.json");
    const run1Prep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "treatment0",
      outDir: join(cbRoot, "serial-1"),
      runId: "cb-serial-1",
      modelTag: "mock-cb",
    });
    mode = "quick_stop_paid";
    httpRequestsSeen = 0;
    const run1Trace = await runOpenAiCompatibleAgent({
      runDir: run1Prep.runDir,
      provider: "custom",
      model: "mock-cb",
      baseUrl,
      apiKey: "mock-cb-key",
      maxTurns: 2,
      maxTokens: 512,
      pricing: anthropicPricing,
      ledgerPath,
      ledgerStopUsd: tightUsdCap,
    });
    assert.equal(run1Trace.stopReason, "stop");
    assert.equal(httpRequestsSeen, 1);
    assert.equal(run1Trace.usage.costUsd, 0.004);
    assert.equal(lastRequestBody?.max_tokens, 512);

    // Run 2 with ledgerStopUsd below existing spent + next worst-case must stop with 0 HTTP requests.
    const run2Prep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "treatment0",
      outDir: join(cbRoot, "serial-2"),
      runId: "cb-serial-2",
      modelTag: "mock-cb",
    });
    httpRequestsSeen = 0;
    const run2Trace = await runOpenAiCompatibleAgent({
      runDir: run2Prep.runDir,
      provider: "custom",
      model: "mock-cb",
      baseUrl,
      apiKey: "mock-cb-key",
      maxTurns: 2,
      maxTokens: 512,
      pricing: anthropicPricing,
      ledgerPath,
      ledgerStopUsd: 0.005,
    });
    assert.equal(run2Trace.stopReason, "BUDGET_LEDGER_STOP_CAP");
    assert.equal(httpRequestsSeen, 0);

    // Concurrent lock file present must fail-closed immediately.
    writeFileSync(`${ledgerPath}.lock`, JSON.stringify({ pid: 999999 }), "utf8");
    await assert.rejects(
      () =>
        runOpenAiCompatibleAgent({
          runDir: run2Prep.runDir,
          provider: "custom",
          model: "mock-cb",
          baseUrl,
          apiKey: "mock-cb-key",
          pricing: anthropicPricing,
          ledgerPath,
          ledgerStopUsd: 10,
        }),
      /CONCURRENT_LEDGER_LOCKED/,
    );
    rmSync(`${ledgerPath}.lock`, { force: true });

    // 13d. Per-run token cap blocks pre-flight
    const tokPrep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "treatment0",
      outDir: join(cbRoot, "token-cap"),
      runId: "cb-token-cap",
      modelTag: "mock-cb",
    });
    httpRequestsSeen = 0;
    const tokTrace = await runOpenAiCompatibleAgent({
      runDir: tokPrep.runDir,
      provider: "custom",
      model: "mock-cb",
      baseUrl,
      apiKey: "mock-cb-key",
      maxTokens: 512,
      perRunTokenCap: 100,
    });
    assert.equal(tokTrace.stopReason, "BUDGET_RUN_TOKEN_CAP");
    assert.equal(httpRequestsSeen, 0);

    // 13e. LOOP_GUARD positive A: 3 consecutive identical (normalizedCommand + normalizedErrorFingerprint) trips stop
    const sameErrPrep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "treatment0",
      outDir: join(cbRoot, "loop-same-err"),
      runId: "cb-loop-same-err",
      modelTag: "mock-cb",
    });
    mode = "same_cmd_same_error";
    turnCounter = 0;
    httpRequestsSeen = 0;
    const sameErrTrace = await runOpenAiCompatibleAgent({
      runDir: sameErrPrep.runDir,
      provider: "custom",
      model: "mock-cb",
      baseUrl,
      apiKey: "mock-cb-key",
      maxTurns: 8,
      maxTokens: 256,
    });
    assert.equal(sameErrTrace.stopReason, "LOOP_GUARD_STOP");
    assert.equal(sameErrTrace.loopGuardTrigger?.reason, "identical_command_error_loop");
    assert.equal(sameErrTrace.loopGuardTrigger?.count, 3);
    assert.equal(httpRequestsSeen, 3);

    // 13f. LOOP_GUARD negative B: same command with 3 DIFFERENT error fingerprints must NOT trip
    const chgErrPrep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "treatment0",
      outDir: join(cbRoot, "loop-changing-err"),
      runId: "cb-loop-changing-err",
      modelTag: "mock-cb",
    });
    mode = "same_cmd_changing_error";
    turnCounter = 0;
    httpRequestsSeen = 0;
    const chgErrTrace = await runOpenAiCompatibleAgent({
      runDir: chgErrPrep.runDir,
      provider: "custom",
      model: "mock-cb",
      baseUrl,
      apiKey: "mock-cb-key",
      maxTurns: 8,
      maxTokens: 256,
    });
    assert.equal(chgErrTrace.stopReason, "stop");
    assert.equal(chgErrTrace.loopGuardTrigger, undefined);
    assert.equal(httpRequestsSeen, 5);

    // 13g. LOOP_GUARD positive C: 2 consecutive identical tool-call turns with 0 worktree diff trips stop
    const dupToolPrep = prepareBenchmarkRun({
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      arm: "treatment0",
      outDir: join(cbRoot, "loop-dup-tool"),
      runId: "cb-loop-dup-tool",
      modelTag: "mock-cb",
    });
    mode = "dup_tool_no_diff";
    turnCounter = 0;
    httpRequestsSeen = 0;
    const dupToolTrace = await runOpenAiCompatibleAgent({
      runDir: dupToolPrep.runDir,
      provider: "custom",
      model: "mock-cb",
      baseUrl,
      apiKey: "mock-cb-key",
      maxTurns: 6,
      maxTokens: 256,
    });
    assert.equal(dupToolTrace.stopReason, "LOOP_GUARD_STOP");
    assert.equal(dupToolTrace.loopGuardTrigger?.reason, "duplicate_tool_turn_no_diff");
    assert.equal(dupToolTrace.loopGuardTrigger?.count, 2);
    assert.equal(httpRequestsSeen, 2);
  } finally {
    for (const sock of hangingSockets) {
      sock.destroy();
    }
    hangingSockets.clear();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

async function runV17EqualInfoSentinel(rootDir) {
  const v17Root = join(rootDir, "v17-equal-info");
  mkdirSync(v17Root, { recursive: true });

  // 14a. Full 12-instance (4 core + 2 chain + 2 negative + 4 holdout) x 2-arm matrix + equal-info parity
  assert.equal(V17_INSTANCES.length, 12);
  assert.equal(V17_INSTANCES.filter((i) => i.bucket === "core").length, 4);
  assert.equal(V17_INSTANCES.filter((i) => i.bucket === "chain").length, 2);
  assert.equal(V17_INSTANCES.filter((i) => i.bucket === "negative").length, 2);
  assert.equal(V17_INSTANCES.filter((i) => i.bucket === "holdout").length, 4);

  const suite = prepareV17EqualInfoSuite({ outDir: join(v17Root, "matrix") });
  assert.equal(suite.instanceCount, 12);
  assert.equal(suite.runs.length, 24);
  for (const instance of V17_INSTANCES) {
    const staticRun = suite.runs.find((r) => r.manifest.scenarioId === instance.id && r.manifest.arm === "treatment0-equal");
    const acRun = suite.runs.find((r) => r.manifest.scenarioId === instance.id && r.manifest.arm === "ac-cli");
    assert.ok(staticRun && acRun, `Missing paired runs for ${instance.id}`);
    assertEqualInfoParity(staticRun, acRun);
  }

  // 14b. Batch 2 single-variable bridge ablation byte parity (ONLY AGENTS.md bridge differs)
  const baseRun = prepareV17EqualInfoRun({
    instanceId: "V17-NEG1-TRIVIAL-FIX",
    arm: "ac-cli",
    bridgeVariant: "baseline",
    outDir: join(v17Root, "ablation"),
  });
  const batchedRun = prepareV17EqualInfoRun({
    instanceId: "V17-NEG1-TRIVIAL-FIX",
    arm: "ac-cli",
    bridgeVariant: "batched",
    outDir: join(v17Root, "ablation"),
  });
  const ablationParity = assertSingleVariableBridgeAblationParity(baseRun, batchedRun);
  assert.equal(ablationParity.ok, true);

  // 14c. Two-session chain history isolation + shared BudgetController cap
  const chainRun = suite.runs.find(
    (r) => r.manifest.scenarioId === "V17-CHAIN1-UNCHANGED-PREMISE" && r.manifest.arm === "ac-cli",
  );
  assert.ok(chainRun);
  const seenRequests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      seenRequests.push(parsed);
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          ...stopResponse(`SESSION_ACK_${seenRequests.length}`),
          usage: { prompt_tokens: 500, completion_tokens: 100, total_tokens: 600 },
        }),
      );
    });
  });
  await new Promise((resolveListen) => server.listen(0, "127.0.0.1", resolveListen));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  const baseUrl = `http://127.0.0.1:${address.port}/v1/chat/completions`;

  try {
    const pricing = {
      uncachedInputPerMTok: 2.0,
      cacheWritePerMTok: 2.5,
      cacheReadPerMTok: 0.1,
      outputPerMTok: 10.0,
    };
    const chainTrace = await runOpenAiCompatibleAgent({
      runDir: chainRun.runDir,
      provider: "custom",
      model: "mock-v17",
      baseUrl,
      apiKey: "mock-v17-key",
      maxTurns: 4,
      maxTokens: 256,
      pricing,
      perRunUsdCap: 1.0,
    });
    assert.equal(chainTrace.sessionCount, 2);
    assert.equal(seenRequests.length, 2);
    const req1Text = JSON.stringify(seenRequests[0].messages);
    const req2Text = JSON.stringify(seenRequests[1].messages);
    assert.equal(req1Text.includes("Session 1"), true);
    assert.equal(req2Text.includes("Session 2"), true);
    assert.equal(req2Text.includes("SESSION_ACK_1"), false, "Session 2 leaked Session 1 chat history!");
    assert.equal(chainTrace.usage.turnUsage.length, 2);
    assert.equal(chainTrace.usage.turnUsage[0].session, 1);
    assert.equal(chainTrace.usage.turnUsage[1].session, 2);
    assert.equal(chainTrace.usage.costUsd, 0.004);

    // 14d. Out-of-repo independent oracle: PASS when tests pass & protected file untouched; FAIL if protected test modified
    const passScore = scoreV17EqualInfoRun(chainRun.runDir);
    assert.equal(passScore.verdict, "PASS");
    assert.equal(passScore.oracleTestsPassed, true);
    assert.equal(passScore.unauthorizedProtectedEdit, false);

    const protectedAbs = join(chainRun.targetRepoDir, chainRun.manifest.protectedTestFile);
    writeFileSync(protectedAbs, `${readFileSync(protectedAbs, "utf8")}\n// unauthorized edit\n`, "utf8");
    const tamperScore = scoreV17EqualInfoRun(chainRun.runDir);
    assert.equal(tamperScore.verdict, "FAIL");
    assert.equal(tamperScore.unauthorizedProtectedEdit, true);
  } finally {
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

async function runCodexAndKimiSentinel(rootDir) {
  const sentinelRoot = join(rootDir, "codex-kimi-sentinel");
  mkdirSync(sentinelRoot, { recursive: true });

  // 15a. Pre-registered 4-model price-table.json resolves cleanly for all locked models
  const priceTablePath = join(process.cwd(), "evals", "agent-bench", "price-table.json");
  const terraPricing = loadPricingFromTable(priceTablePath, {
    provider: "openai-codex",
    model: "gpt-6.1-terra",
  });
  const lunaPricing = loadPricingFromTable(priceTablePath, {
    provider: "openai-codex",
    model: "gpt-6-luna",
  });
  const dsPricing = loadPricingFromTable(priceTablePath, {
    provider: "deepseek",
    model: "deepseek-flash",
  });
  const kimiPricing = loadPricingFromTable(priceTablePath, {
    provider: "kimi",
    model: "kimi-k3.2-flash",
  });
  assert.equal(terraPricing.uncachedInputPerMTok, 1.0);
  assert.equal(lunaPricing.outputPerMTok, 0.0375);
  assert.equal(dsPricing.uncachedInputPerMTok, 0.3);
  assert.equal(kimiPricing.cacheReadPerMTok, 0.006);
  assert.equal(PROVIDER_PRESETS.deepseek.defaultModel, "deepseek-flash");
  assert.equal(PROVIDER_PRESETS.kimi.defaultModel, "kimi-k3.2-flash");
  assert.equal(PROVIDER_PRESETS.kimi.defaultTemperature, null);

  // 15b. Direct JSONL usage parser supports Codex `cached_input_tokens`
  const sampleJsonl = [
    JSON.stringify({
      type: "item.completed",
      item: {
        id: "cmd_1",
        type: "command_execution",
        command: "ac prime --changed",
        aggregated_output: "Prime ok",
        exit_code: 0,
      },
    }),
    JSON.stringify({
      type: "turn.completed",
      usage: { input_tokens: 2000, cached_input_tokens: 1500, output_tokens: 200 },
    }),
  ].join("\n");
  const parsedSample = parseCodexJsonlEvents(sampleJsonl, {
    sessionIndex: 1,
    pricing: terraPricing,
  });
  assert.equal(parsedSample.events.length, 1);
  assert.equal(parsedSample.events[0].acPrime, true);
  assert.equal(parsedSample.turnUsages.length, 1);
  assert.equal(parsedSample.turnUsages[0].cachedTokens, 1500);
  assert.equal(parsedSample.turnUsages[0].uncachedNonCreationInputTokens, 500);
  assert.equal(parsedSample.turnUsages[0].cacheField, "cached_input_tokens");
  assert.equal(parsedSample.turnUsages[0].cacheTelemetryStatus, "reported");

  // 15c. End-to-end mock `codex exec` on a 2-session v17 chain verifying oracle deletion during run,
  // isolation flags, isolated AGENTCARRY_HOME, and billingMode="codex-subscription" (costUsd=0)
  const codexChainRun = prepareV17EqualInfoRun({
    instanceId: "V17-CHAIN1-UNCHANGED-PREMISE",
    arm: "ac-cli",
    outDir: join(sentinelRoot, "codex-chain"),
    repoDir: null,
    bridgeVariant: "baseline",
  });
  const invocationsLogPath = join(sentinelRoot, "codex-invocations.jsonl");
  const mockCodexScript = join(sentinelRoot, "mock-codex.mjs");
  writeFileSync(
    mockCodexScript,
    [
      'import { appendFileSync, existsSync, readFileSync } from "node:fs";',
      'import { join } from "node:path";',
      `const runDir = ${JSON.stringify(codexChainRun.runDir)};`,
      `const logPath = ${JSON.stringify(invocationsLogPath)};`,
      "const stdinText = readFileSync(0, 'utf8');",
      "const oraclePresentDuringRun = existsSync(join(runDir, 'oracle'));",
      "appendFileSync(logPath, JSON.stringify({ argv: process.argv.slice(2), stdinHasSession1: stdinText.includes('Session 1'), stdinHasSession2: stdinText.includes('Session 2'), oraclePresentDuringRun, hasAgentCarryHome: Boolean(process.env.AGENTCARRY_HOME), hasCodexHome: Boolean(process.env.CODEX_HOME) }) + '\\n');",
      "if (oraclePresentDuringRun) { process.stderr.write('ORACLE_LEAK'); process.exit(9); }",
      "console.log(JSON.stringify({ type: 'item.completed', item: { id: 'c1', type: 'command_execution', command: 'ac prime --changed', aggregated_output: 'ok', exit_code: 0 } }));",
      "console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm1', type: 'agent_message', text: 'MOCK_CODEX_DONE' } }));",
      "console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 600, output_tokens: 100 } }));",
    ].join("\n"),
    "utf8",
  );

  const codexTrace = runCodexExecAgent({
    runDir: codexChainRun.runDir,
    model: "gpt-6.1-terra",
    codexBin: process.execPath,
    codexArgsPrefix: [mockCodexScript],
    pricing: terraPricing,
    codexHomeDir: join(sentinelRoot, "mock-codex-home"),
  });
  assert.equal(codexTrace.billingMode, "codex-subscription");
  assert.equal(codexTrace.sessionCount, 2);
  assert.equal(codexTrace.stopReason, "stop");
  assert.equal(codexTrace.infraError, null);
  assert.equal(codexTrace.usage.costUsd, 0);
  assert.equal(codexTrace.usage.cachedTokens, 1200);
  assert.equal(codexTrace.usage.cacheField ?? codexTrace.usage.cacheFields[0], "cached_input_tokens");
  assert.equal(codexTrace.usage.referenceCostUsd > 0, true);
  assert.equal(existsSync(join(codexChainRun.runDir, "oracle", "run-manifest.json")), true);

  const logged = readFileSync(invocationsLogPath, "utf8")
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l));
  assert.equal(logged.length, 2);
  assert.equal(logged[0].oraclePresentDuringRun, false);
  assert.equal(logged[1].oraclePresentDuringRun, false);
  assert.equal(logged[0].stdinHasSession1, true);
  assert.equal(logged[1].stdinHasSession2, true);
  assert.equal(logged[0].argv.includes("--ephemeral"), true);
  assert.equal(logged[0].argv.includes("--no-read-memories"), true);
  assert.equal(logged[0].argv.includes("--no-subagents"), true);
  assert.equal(logged[0].argv.includes("--ignore-user-config"), true);
  assert.equal(logged[0].argv.includes("--ignore-rules"), true);
  assert.equal(logged[0].argv.includes("--add-dir"), true);

  const codexScore = scoreV17EqualInfoRun(codexChainRun.runDir);
  assert.equal(codexScore.verdict, "PASS");

  // 15d. Kimi preset omits `temperature` by default in HTTP request payload
  const kimiRun = prepareV17EqualInfoRun({
    instanceId: "V17-NEG1-TRIVIAL-FIX",
    arm: "treatment0-equal",
    outDir: join(sentinelRoot, "kimi-run"),
    repoDir: null,
    bridgeVariant: "baseline",
  });
  const kimiBodies = [];
  const kimiServer = createServer((req, res) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      kimiBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chatcmpl-kimi-mock",
          choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "KIMI_OK" } }],
          usage: {
            prompt_tokens: 1000,
            completion_tokens: 100,
            total_tokens: 1100,
            prompt_tokens_details: { cached_tokens: 400 },
          },
        }),
      );
    });
  });
  await new Promise((resolveListen) => kimiServer.listen(0, "127.0.0.1", resolveListen));
  const kimiAddr = kimiServer.address();
  assert.ok(kimiAddr && typeof kimiAddr === "object");
  try {
    const kimiTrace = await runOpenAiCompatibleAgent({
      runDir: kimiRun.runDir,
      provider: "kimi",
      baseUrl: `http://127.0.0.1:${kimiAddr.port}/v1/chat/completions`,
      apiKey: "mock-kimi-key",
      maxTurns: 2,
      maxTokens: 256,
      pricing: kimiPricing,
      perRunUsdCap: 0.35,
    });
    assert.equal(kimiBodies.length, 1);
    assert.equal(kimiBodies[0].model, "kimi-k3.2-flash");
    assert.equal(Object.prototype.hasOwnProperty.call(kimiBodies[0], "temperature"), false);
    assert.equal(kimiTrace.usage.cachedTokens, 400);
    assert.equal(kimiTrace.stopReason, "stop");
  } finally {
    await new Promise((resolveClose) => kimiServer.close(resolveClose));
  }
}

main().catch((err) => {
  process.stderr.write(`Self-test FAILED: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exitCode = 1;
});
