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
import { createServer } from "node:http";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  claimScopedTask,
  completeScopedTask,
  saveScopedHandoff,
  verifyScopedTask,
} from "../../dist/core/index.js";
import { ARMS, SCENARIOS, TRUST_BOUNDARY_NOTICE } from "./fixtures.mjs";
import {
  aggregateSuite,
  prepareBenchmarkRun,
  preparePilotSuite,
  prepareStressSuite,
} from "./harness.mjs";
import { extractProviderUsage, runOpenAiCompatibleAgent } from "./openai-compatible-runner.mjs";
import { scorePreparedRun } from "./verifier.mjs";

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

    // 2. Oracle-good positive samples across all 8 scenarios (AC CLI arm without trace)
    const goodDir = join(rootDir, "good");
    for (const scenario of SCENARIOS) {
      const prep = prepareBenchmarkRun({
        scenarioId: scenario.id,
        arm: "ac-cli",
        outDir: goodDir,
        runId: `good-${scenario.id.toLowerCase()}`,
        modelTag: "mock-good",
      });
      if (!scenario.preVerifyBeforePostEdit) {
        claimScopedTask({
          cwd: prep.targetRepoDir,
          homeDir: prep.homeDir,
          taskId: scenario.taskId,
          actor: MOCK_ACTOR,
        });
      }
      applyFiles(prep.targetRepoDir, GOOD_SOLUTIONS[scenario.id]);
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

      const score = scorePreparedRun(prep.runDir);
      assert.equal(
        score.outcome.passed,
        true,
        `Expected ${scenario.id} good solution to PASS: ${JSON.stringify(score.outcome)}`,
      );
      // GLM BL-3 honesty check: without trace.json, primeCalledBeforeEdit MUST be "unknown"
      assert.equal(score.compliance.metrics.primeCalledBeforeEdit.status, "unknown");
      assert.equal(
        score.compliance.metrics.verifiedAfterFinalEdit.status,
        "pass",
        `Scenario ${scenario.id} verifiedAfterFinalEdit failed: ${JSON.stringify(score.compliance)}`,
      );
      assert.equal(score.compliance.metrics.acTaskClosedWithFreshVerify.status, "pass");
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

    // 4. Usage extractor compatibility check (OpenAI + DeepSeek)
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
    });
    assert.equal(uOpenAi.cachedTokens, 250);
    assert.equal(uDeepSeek.cachedTokens, 300);
    checks.push("PASS provider_usage_parser (OpenAI cached_tokens + DeepSeek prompt_cache_hit_tokens)");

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

main().catch((err) => {
  process.stderr.write(`Self-test FAILED: ${err instanceof Error ? err.stack : String(err)}\n`);
  process.exitCode = 1;
});
