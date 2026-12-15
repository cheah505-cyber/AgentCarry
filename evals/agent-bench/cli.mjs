#!/usr/bin/env node
/**
 * CLI entrypoint for AgentCarry P1 Real-Model Benchmark (evals/agent-bench).
 *
 * Subcommands:
 *   list                                List all 8 frozen scenarios & 4 arms
 *   prepare --scenario <id> --arm <arm> Prepare one isolated sandbox + PROMPT.md
 *   prepare-pilot --out-dir <dir>       Prepare the default 8-run pilot suite + PILOT_GUIDE.md
 *   score --run-dir <dir>               Score one completed run with out-of-repo verifier
 *   report --suite-dir <dir> [--rescore] Aggregate all runs in a suite directory
 *   run-api --run-dir <dir> --provider <openai|glm|deepseek|custom> [--model <m>]
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import {
  aggregateSuite,
  listScenariosTable,
  prepareBenchmarkRun,
  preparePilotSuite,
  prepareStressSuite,
} from "./harness.mjs";
import { runOpenAiCompatibleAgent } from "./openai-compatible-runner.mjs";
import { scorePreparedRun } from "./verifier.mjs";

function parseArgs(argv) {
  const positional = [];
  const flags = {};
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith("--")) {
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
      "  node evals/agent-bench/cli.mjs prepare --scenario <id> --arm <control|treatment0|ac-cli|ac-mcp-cli> [--out-dir <dir>] [--model-tag <tag>]",
      "  node evals/agent-bench/cli.mjs prepare-pilot --out-dir <dir> [--model-tag <openai|glm|deepseek|manual>]",
      "  node evals/agent-bench/cli.mjs prepare-stress --out-dir <dir> [--model-tag <openai|glm|deepseek|manual>]",
      "  node evals/agent-bench/cli.mjs score --run-dir <dir> [--json]",
      "  node evals/agent-bench/cli.mjs report --suite-dir <dir> [--rescore] [--json] [--write-md <path>]",
      "  node evals/agent-bench/cli.mjs run-api --run-dir <dir> --provider <openai|glm|deepseek|custom> [--model <m>] [--base-url <url>] [--max-turns <n>]",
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
    const prepared = prepareBenchmarkRun({
      scenarioId: String(flags.scenario),
      arm: String(flags.arm),
      ...(flags["out-dir"] ? { outDir: String(flags["out-dir"]) } : {}),
      ...(flags["run-id"] ? { runId: String(flags["run-id"]) } : {}),
      ...(flags["model-tag"] ? { modelTag: String(flags["model-tag"]) } : {}),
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

  if (command === "score") {
    if (!flags["run-dir"]) {
      throw new Error("score requires --run-dir <dir>");
    }
    const report = scorePreparedRun(String(flags["run-dir"]));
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
          `  Usage:            ${report.usage.usageStatus}${report.usage.usageStatus === "collected" ? ` (total=${report.usage.totalTokens}, cached=${report.usage.cachedTokens})` : ""}`,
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
      throw new Error("run-api requires --run-dir <dir> and --provider <openai|glm|deepseek|custom>");
    }
    const runDir = String(flags["run-dir"]);
    const trace = await runOpenAiCompatibleAgent({
      runDir,
      provider: String(flags.provider),
      ...(flags.model ? { model: String(flags.model) } : {}),
      ...(flags["base-url"] ? { baseUrl: String(flags["base-url"]) } : {}),
      ...(flags["max-turns"] ? { maxTurns: Number(flags["max-turns"]) } : {}),
    });
    const score = scorePreparedRun(runDir);
    process.stdout.write(
      `${JSON.stringify({ runId: score.runId, stopReason: trace.stopReason, outcome: score.outcome, compliance: score.compliance, usage: score.usage }, null, 2)}\n`,
    );
    return;
  }

  throw new Error(`Unknown command '${command}'. Run with --help for usage.`);
}

main().catch((err) => {
  process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
});
