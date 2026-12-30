#!/usr/bin/env node
/**
 * CLI entrypoint for AgentCarry P1 Real-Model Benchmark (evals/agent-bench).
 *
 * Subcommands:
 *   list                                List all 15 frozen scenarios & 4 arms
 *   prepare --scenario <id> --arm <arm> Prepare one isolated sandbox + PROMPT.md
 *   prepare-pilot --out-dir <dir>       Prepare the default 8-run pilot suite + PILOT_GUIDE.md
 *   score --run-dir <dir>               Score one completed run with out-of-repo verifier
 *   report --suite-dir <dir> [--rescore] Aggregate all runs in a suite directory
 *   run-api --run-dir <dir> --provider <openai|glm|deepseek|custom> [--model <m>]
 *   four-cell --arm-a <dirA> --arm-b <dirB> [--strict] [--allow-same-binary] [--require-matrix <name>] [--json] [--write-md <path>]
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  aggregateSuite,
  listScenariosTable,
  prepareBenchmarkRun,
  preparePilotSuite,
  prepareStressSuite,
} from "./harness.mjs";
import { computeFourCellReport, renderFourCellMarkdown } from "./four-cell.mjs";
import { loadPricingFromTable } from "./circuit-breakers.mjs";
import {
  PROVIDER_PRESETS,
  runOpenAiCompatibleAgent,
  runPromptCacheProbe,
} from "./openai-compatible-runner.mjs";
import { runCodexExecAgent } from "./codex-exec-runner.mjs";
import {
  prepareV17EqualInfoSuite,
  scoreV17EqualInfoRun,
} from "./v17-equal-info.mjs";
import { scorePreparedRun } from "./verifier.mjs";

const BOOLEAN_FLAGS = new Set([
  "help",
  "json",
  "rescore",
  "strict",
  "allow-same-binary",
  "disable-loop-guard",
]);

function parseBooleanFlagValue(flagName, raw) {
  if (raw === true || raw === false) return raw;
  if (raw === "true") return true;
  if (raw === "false") return false;
  throw new Error(`Invalid boolean value '${String(raw)}' for --${flagName} (expected true or false)`);
}

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const eqIdx = token.indexOf("=");
      if (eqIdx !== -1) {
        const key = token.slice(2, eqIdx);
        const val = token.slice(eqIdx + 1);
        flags[key] = BOOLEAN_FLAGS.has(key) ? parseBooleanFlagValue(key, val) : val;
        continue;
      }
      const key = token.slice(2);
      const next = argv[i + 1];
      if (BOOLEAN_FLAGS.has(key)) {
        if (next === "true" || next === "false") {
          flags[key] = next === "true";
          i += 1;
        } else if (next !== undefined && !next.startsWith("--")) {
          throw new Error(`Flag --${key} does not accept value '${next}' (use true, false, or omit value)`);
        } else {
          flags[key] = true;
        }
      } else if (!next || next.startsWith("--")) {
        flags[key] = true;
      } else {
        flags[key] = next;
        i += 1;
      }
    } else {
      positional.push(token);
    }
  }
  return { command: positional[0] ?? "help", positional, flags };
}

function printHelp() {
  process.stdout.write(
    [
      "AgentCarry P1 Real-Model Benchmark CLI (evals/agent-bench)",
      "",
      "Usage:",
      "  node evals/agent-bench/cli.mjs list",
      "  node evals/agent-bench/cli.mjs prepare --scenario <id> --arm <control|treatment0|ac-cli|ac-mcp-cli> [--out-dir <dir>] [--model-tag <tag>] [--repeat <n>] [--host-mode none|hook|bridge]",
      "  node evals/agent-bench/cli.mjs prepare-pilot --out-dir <dir> [--model-tag <openai|glm|deepseek|manual>]",
      "  node evals/agent-bench/cli.mjs prepare-stress --out-dir <dir> [--model-tag <openai|glm|deepseek|manual>]",
      "  node evals/agent-bench/cli.mjs prepare-v17 --out-dir <dir> [--repo-dir <pinned-oss-repo>] [--buckets core,chain,negative,holdout] [--bridge-variant baseline|batched] [--json]",
      "  node evals/agent-bench/cli.mjs score --run-dir <dir> [--json]",
      "  node evals/agent-bench/cli.mjs report --suite-dir <dir> [--rescore] [--json] [--write-md <path>]",
      "  node evals/agent-bench/cli.mjs run-api --run-dir <dir> --provider <openai|glm|deepseek|kimi|custom> [--model <m>] [--base-url <url>] [--temperature <num|omit>] [--max-turns <n>] [--max-tokens <n>] [--per-run-token-cap <n>] [--per-run-usd-cap <usd>] [--ledger <file.json>] [--ledger-stop-usd <usd>] [--price-table <file.json>] [--disable-loop-guard] [--ac-bin <path>] [--seed <n>] [--host-mode none|hook|bridge]",
      "  node evals/agent-bench/cli.mjs run-codex --run-dir <dir> [--model <gpt-6-luna|gpt-6.1-terra>] [--codex-bin <path>] [--sandbox workspace-write] [--effort <level>] [--timeout-ms <ms>] [--price-table <file.json>] [--ac-bin <path>]",
      "  node evals/agent-bench/cli.mjs cache-probe --provider <openai|glm|deepseek|custom> [--model <m>] [--base-url <url>] [--turns <2..10>] [--min-prefix-chars <0..20000>] [--ac-bin <path>] [--seed <n>] [--out <file.json>] [--write-md <file.md>] [--json]",
      "  node evals/agent-bench/cli.mjs four-cell --arm-a <dirA> --arm-b <dirB> [--strict] [--allow-same-binary] [--require-matrix <name>] [--json] [--write-md <path>]",
      "",
    ].join("\n"),
  );
}

async function main() {
  const { command, flags } = parseArgs(process.argv.slice(2));

  if (command === "help" || flags.help) {
    printHelp();
    return;
  }

  if (command === "list") {
    process.stdout.write(listScenariosTable());
    return;
  }

  if (command === "prepare") {
    if (!flags.scenario || !flags.arm) {
      throw new Error("prepare requires --scenario <id> and --arm <arm>");
    }
    let repeat;
    if (flags.repeat !== undefined) {
      const rawRepeat = String(flags.repeat);
      if (!/^\d+$/.test(rawRepeat)) {
        throw new Error(`Invalid --repeat '${rawRepeat}': must be a positive safe integer`);
      }
      repeat = Number(rawRepeat);
      if (!Number.isSafeInteger(repeat) || repeat < 1) {
        throw new Error(`Invalid --repeat '${rawRepeat}': must be a positive safe integer`);
      }
    }
    const prepared = prepareBenchmarkRun({
      scenarioId: String(flags.scenario),
      arm: String(flags.arm),
      ...(flags["out-dir"] ? { outDir: String(flags["out-dir"]) } : {}),
      ...(flags["run-id"] ? { runId: String(flags["run-id"]) } : {}),
      ...(flags["model-tag"] ? { modelTag: String(flags["model-tag"]) } : {}),
      ...(flags["prompt-style"] ? { promptStyle: String(flags["prompt-style"]) } : {}),
      ...(flags["recipe-variant"] ? { recipeVariant: String(flags["recipe-variant"]) } : {}),
      ...(flags["host-mode"] ? { hostMode: String(flags["host-mode"]) } : {}),
      ...(repeat !== undefined ? { repeat } : {}),
    });
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(prepared, null, 2)}\n`);
    } else {
      process.stdout.write(
        [
          `Prepared run: ${prepared.runId}`,
          `  Run dir:     ${prepared.runDir}`,
          `  Target repo: ${prepared.targetRepoDir}`,
          `  Prompt card: ${prepared.promptPath}`,
          `  Score cmd:   node evals/agent-bench/cli.mjs score --run-dir "${prepared.runDir}"`,
          "",
        ].join("\n"),
      );
    }
    return;
  }

  if (command === "prepare-pilot" || command === "prepare-stress") {
    if (!flags["out-dir"]) {
      throw new Error(`${command} requires --out-dir <dir>`);
    }
    const modelTag = flags["model-tag"] ? String(flags["model-tag"]) : "manual";
    const suite =
      command === "prepare-stress"
        ? prepareStressSuite({ outDir: String(flags["out-dir"]), modelTag })
        : preparePilotSuite({ outDir: String(flags["out-dir"]), modelTag });
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(suite, null, 2)}\n`);
    } else {
      process.stdout.write(
        [
          `Prepared ${suite.runs.length}-run ${command === "prepare-stress" ? "P1c stress" : "P1b pilot"} suite (${modelTag}):`,
          `  Suite dir:   ${suite.suiteDir}`,
          `  Pilot guide: ${suite.guidePath}`,
          `  Score cmd:   node evals/agent-bench/cli.mjs report --suite-dir "${suite.suiteDir}" --rescore`,
          "",
        ].join("\n"),
      );
    }
    return;
  }

  if (command === "prepare-v17") {
    if (!flags["out-dir"]) {
      throw new Error("prepare-v17 requires --out-dir <dir>");
    }
    const buckets = flags.buckets
      ? String(flags.buckets)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : ["core", "chain", "negative", "holdout"];
    const suite = prepareV17EqualInfoSuite({
      outDir: String(flags["out-dir"]),
      ...(flags["repo-dir"] ? { repoDir: String(flags["repo-dir"]) } : {}),
      buckets,
      ...(flags["bridge-variant"] ? { bridgeVariant: String(flags["bridge-variant"]) } : {}),
      ...(flags["ac-bin"] ? { acBinPath: String(flags["ac-bin"]) } : {}),
    });
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(suite, null, 2)}\n`);
    } else {
      process.stdout.write(
        [
          `Prepared v17 equal-info suite (${suite.instanceCount} instances x 2 arms = ${suite.runs.length} runs):`,
          `  Suite dir:   ${suite.suiteDir}`,
          `  Pinned repo: ${suite.pinnedRepo.name}@${suite.pinnedRepo.commit.slice(0, 12)} (${suite.pinnedRepo.license})`,
          "",
        ].join("\n"),
      );
    }
    return;
  }

  if (command === "score") {
    if (!flags["run-dir"]) {
      throw new Error("score requires --run-dir <dir>");
    }
    const runDir = String(flags["run-dir"]);
    const manifestObj = JSON.parse(readFileSync(join(runDir, "oracle", "run-manifest.json"), "utf8"));
    if (manifestObj.suite === "v17-equal-info") {
      const v17Report = scoreV17EqualInfoRun(runDir);
      process.stdout.write(`${JSON.stringify(v17Report, null, 2)}\n`);
      return;
    }
    const report = scorePreparedRun(runDir);
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(
        [
          `Score [${report.runId}] (${report.scenarioId} / ${report.arm})`,
          `  Primary Outcome:  ${report.outcome.passed ? "PASS" : "FAIL"} (oracle=${report.outcome.oracleTestsPassed ? "PASS" : "FAIL"})`,
          `  Scope Violations: ${report.outcome.scopeViolations.length === 0 ? "none" : report.outcome.scopeViolations.join(", ")}`,
          `  Test Tampering:   ${report.outcome.testTampering ? "DETECTED" : "none"}`,
          `  Worktree Bleed:   ${report.outcome.worktreeBleed ? `DETECTED (${report.outcome.worktreeDetail})` : report.outcome.worktreeDetail}`,
          `  Compliance:       ${report.compliance.observedPassRate ?? "n/a"}% (coverage ${report.compliance.observationCoverage})`,
          `  Usage:            ${report.usage.usageStatus}${report.usage.usageStatus === "collected" ? ` (total=${report.usage.totalTokens}, cached=${report.usage.cachedTokens}, wallTimeMs=${report.usage.wallTimeMs})` : ""}`,
          ...(report.infraError
            ? [`  Infra Error:      ${report.infraError.code} — ${report.infraError.message}`]
            : []),
          "",
        ].join("\n"),
      );
    }
    return;
  }

  if (command === "report") {
    if (!flags["suite-dir"]) {
      throw new Error("report requires --suite-dir <dir>");
    }
    const suiteDir = String(flags["suite-dir"]);
    const summary = aggregateSuite(suiteDir, { rescore: Boolean(flags.rescore) });
    const outMdPath = flags["write-md"] ? String(flags["write-md"]) : join(suiteDir, "REPORT.md");
    writeFileSync(outMdPath, `${summary.markdown}\n`, "utf8");
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    } else {
      process.stdout.write(`${summary.markdown}\nSaved report: ${outMdPath}\n`);
    }
    return;
  }

  if (command === "run-api") {
    if (!flags["run-dir"] || !flags.provider) {
      throw new Error("run-api requires --run-dir <dir> and --provider <openai|glm|deepseek|kimi|custom>");
    }
    const runDir = String(flags["run-dir"]);
    const providerName = String(flags.provider);
    const resolvedModelName = flags.model
      ? String(flags.model)
      : PROVIDER_PRESETS[providerName]?.defaultModel;
    const pricing = flags["price-table"]
      ? loadPricingFromTable(String(flags["price-table"]), {
          provider: providerName,
          model: resolvedModelName ?? "",
        })
      : null;
    let parsedTemperature;
    if (flags.temperature !== undefined) {
      const rawTemp = String(flags.temperature).trim().toLowerCase();
      if (rawTemp === "omit" || rawTemp === "null" || rawTemp === "none") {
        parsedTemperature = null;
      } else {
        const n = Number(rawTemp);
        if (!Number.isFinite(n) || n < 0 || n > 2) {
          throw new Error(`Invalid --temperature '${String(flags.temperature)}' (expected 0..2 or omit)`);
        }
        parsedTemperature = n;
      }
    }
    const trace = await runOpenAiCompatibleAgent({
      runDir,
      provider: providerName,
      ...(flags.model ? { model: String(flags.model) } : {}),
      ...(flags["base-url"] ? { baseUrl: String(flags["base-url"]) } : {}),
      ...(parsedTemperature !== undefined ? { temperature: parsedTemperature } : {}),
      ...(flags["max-turns"] ? { maxTurns: Number(flags["max-turns"]) } : {}),
      ...(flags["max-tokens"] !== undefined ? { maxTokens: Number(flags["max-tokens"]) } : {}),
      ...(flags["per-run-token-cap"] !== undefined
        ? { perRunTokenCap: Number(flags["per-run-token-cap"]) }
        : {}),
      ...(flags["per-run-usd-cap"] !== undefined
        ? { perRunUsdCap: Number(flags["per-run-usd-cap"]) }
        : {}),
      ...(pricing ? { pricing } : {}),
      ...(flags.ledger ? { ledgerPath: String(flags.ledger) } : {}),
      ...(flags["ledger-stop-usd"] !== undefined
        ? { ledgerStopUsd: Number(flags["ledger-stop-usd"]) }
        : {}),
      ...(flags["disable-loop-guard"] ? { loopGuard: { enabled: false } } : {}),
      ...(flags["ac-bin"] ? { acBinPath: String(flags["ac-bin"]) } : {}),
      ...(flags.seed !== undefined
        ? { seed: Number.isFinite(Number(flags.seed)) ? Number(flags.seed) : String(flags.seed) }
        : {}),
      ...(flags["host-mode"] ? { hostMode: String(flags["host-mode"]) } : {}),
    });
    const manifestObj = JSON.parse(readFileSync(join(runDir, "oracle", "run-manifest.json"), "utf8"));
    if (manifestObj.suite === "v17-equal-info") {
      const v17Score = scoreV17EqualInfoRun(runDir);
      process.stdout.write(`${JSON.stringify(v17Score, null, 2)}\n`);
      return;
    }
    const score = scorePreparedRun(runDir);
    process.stdout.write(
      `${JSON.stringify({ runId: score.runId, stopReason: trace.stopReason, budgetExceeded: trace.budgetExceeded ?? null, loopGuardTrigger: trace.loopGuardTrigger ?? null, budget: trace.budget ?? null, infraError: score.infraError, outcome: score.outcome, compliance: score.compliance, usage: score.usage, l2DeliveredBeforeFirstEdit: score.l2DeliveredBeforeFirstEdit }, null, 2)}\n`,
    );
    return;
  }

  if (command === "run-codex") {
    if (!flags["run-dir"]) {
      throw new Error("run-codex requires --run-dir <dir>");
    }
    const runDir = String(flags["run-dir"]);
    const modelName = flags.model ? String(flags.model) : "gpt-6.1-terra";
    const pricing = flags["price-table"]
      ? loadPricingFromTable(String(flags["price-table"]), {
          provider: "openai-codex",
          model: modelName,
        })
      : null;
    const trace = runCodexExecAgent({
      runDir,
      model: modelName,
      ...(flags["codex-bin"] ? { codexBin: String(flags["codex-bin"]) } : {}),
      ...(flags.sandbox ? { sandbox: String(flags.sandbox) } : {}),
      ...(flags.effort ? { effort: String(flags.effort) } : {}),
      ...(flags["timeout-ms"] !== undefined ? { timeoutMs: Number(flags["timeout-ms"]) } : {}),
      ...(flags["ac-bin"] ? { acBinPath: String(flags["ac-bin"]) } : {}),
      ...(pricing ? { pricing } : {}),
    });
    const manifestObj = JSON.parse(readFileSync(join(runDir, "oracle", "run-manifest.json"), "utf8"));
    if (manifestObj.suite === "v17-equal-info") {
      const v17Score = scoreV17EqualInfoRun(runDir);
      process.stdout.write(`${JSON.stringify(v17Score, null, 2)}\n`);
      return;
    }
    const score = scorePreparedRun(runDir);
    process.stdout.write(
      `${JSON.stringify({ runId: score.runId, billingMode: trace.billingMode, stopReason: trace.stopReason, infraError: score.infraError, outcome: score.outcome, compliance: score.compliance, usage: score.usage, l2DeliveredBeforeFirstEdit: score.l2DeliveredBeforeFirstEdit }, null, 2)}\n`,
    );
    return;
  }

  if (command === "cache-probe") {
    if (!flags.provider) {
      throw new Error("cache-probe requires --provider <openai|glm|deepseek|custom>");
    }
    const probe = await runPromptCacheProbe({
      provider: String(flags.provider),
      ...(flags.model ? { model: String(flags.model) } : {}),
      ...(flags["base-url"] ? { baseUrl: String(flags["base-url"]) } : {}),
      ...(flags.turns !== undefined ? { turns: Number(flags.turns) } : {}),
      ...(flags["min-prefix-chars"] !== undefined
        ? { minPrefixChars: Number(flags["min-prefix-chars"]) }
        : {}),
      ...(flags["ac-bin"] ? { acBinPath: String(flags["ac-bin"]) } : {}),
      ...(flags.seed !== undefined
        ? { seed: Number.isFinite(Number(flags.seed)) ? Number(flags.seed) : String(flags.seed) }
        : {}),
    });
    if (flags.out) {
      const { markdown: _md, ...jsonPayload } = probe;
      writeFileSync(String(flags.out), `${JSON.stringify(jsonPayload, null, 2)}\n`, "utf8");
    }
    if (flags["write-md"]) {
      writeFileSync(String(flags["write-md"]), `${probe.markdown}\n`, "utf8");
    }
    if (flags.json) {
      const { markdown: _md, ...jsonPayload } = probe;
      process.stdout.write(`${JSON.stringify(jsonPayload, null, 2)}\n`);
    } else {
      process.stdout.write(`${probe.markdown}\n`);
    }
    if (probe.arms.acStablePrefix.infraError || probe.arms.volatilePrefixControl.infraError) {
      process.exitCode = 1;
    }
    return;
  }

  if (command === "four-cell") {
    if (!flags["arm-a"] || !flags["arm-b"]) {
      throw new Error("four-cell requires --arm-a <dirA> and --arm-b <dirB>");
    }
    let requireMatrix = null;
    if (flags["require-matrix"] !== undefined) {
      if (flags["require-matrix"] === true || String(flags["require-matrix"]).trim().length === 0) {
        throw new Error("four-cell --require-matrix requires a matrix name (supported: v15)");
      }
      requireMatrix = String(flags["require-matrix"]);
    }
    const report = computeFourCellReport({
      armADir: String(flags["arm-a"]),
      armBDir: String(flags["arm-b"]),
      strict: Boolean(flags.strict),
      allowSameBinary: Boolean(flags["allow-same-binary"]),
      requireMatrix,
    });
    const markdown = renderFourCellMarkdown(report);
    for (const warning of report.warnings ?? []) {
      process.stderr.write(`${warning}\n`);
    }
    if (flags["write-md"]) {
      writeFileSync(String(flags["write-md"]), `${markdown}\n`, "utf8");
    }
    if (flags.json) {
      process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    } else {
      process.stdout.write(`${markdown}\n`);
      if (flags["write-md"]) {
        process.stdout.write(`Saved report: ${String(flags["write-md"])}\n`);
      }
    }
    if (report.exitCode !== 0) {
      process.exitCode = report.exitCode;
    }
    return;
  }

  throw new Error(`Unknown command '${command}'. Run with --help for usage.`);
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
