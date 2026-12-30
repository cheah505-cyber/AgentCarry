/**
 * Codex CLI (`codex exec --json`) runner for subscription-backed OpenAI evals
 * (e.g. `gpt-6-luna` Batch 0 smoke and `gpt-6.1-terra` Batch 1/2 primary runs).
 *
 * Security & benchmark isolation invariants:
 * - Relocates `oracle/` into memory before spawning `codex exec` and restores it
 *   in `finally` + SIGINT/SIGTERM handlers so the agent cannot read oracle assertions.
 * - Pins `ac` via an ephemeral shim on `PATH` and isolates `AGENTCARRY_HOME` to
 *   the run's `homeDir`, granting write access only to `targetRepoDir` + `homeDir`
 *   (`--sandbox workspace-write --add-dir <homeDir>`).
 * - Passes `--ephemeral --no-read-memories --no-subagents --web-search disabled
 *   --ignore-user-config --ignore-rules` while keeping `CODEX_HOME` for OAuth auth.
 * - Parses JSONL events into the standard `trace.json` / `usage.json` schema with
 *   honest `billingMode: "codex-subscription"` (`costUsd: 0`, optional `referenceCostUsd`).
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { computeUsageUsd, roundUsd } from "./circuit-breakers.mjs";
import {
  atomicWriteFile,
  buildIsolatedCommandEnv,
  computeAcBuildDigestInfo,
  createAcShim,
  extractProviderUsage,
  resolveDefaultAcBinPath,
  restoreDirectoryFromMemory,
  snapshotDirectoryToMemory,
  summarizePromptCacheTurns,
} from "./openai-compatible-runner.mjs";
import {
  isAcPrimeCommand,
  isDirectStateDbReadCommand,
  parseVisiblePrimeOutput,
} from "./trace-utils.mjs";

const COMMAND_MAX_BUFFER = 16 * 1024 * 1024;
const STDOUT_SNIPPET_LIMIT = 4_000;

function unwrapShellCommand(command) {
  const trimmed = String(command ?? "").trim();
  const match = /^(?:\/usr\/bin\/|\/bin\/)?(?:bash|sh|zsh)\s+-(?:l?c|cl)\s+([\s\S]+)$/.exec(trimmed);
  if (!match) return trimmed;
  const inner = match[1].trim();
  if (
    (inner.startsWith("'") && inner.endsWith("'")) ||
    (inner.startsWith('"') && inner.endsWith('"'))
  ) {
    return inner.slice(1, -1);
  }
  return inner;
}

/**
 * Parse `codex exec --json` JSONL lines into standardized trace events and per-turn usage.
 */
export function parseCodexJsonlEvents(
  rawStdout,
  { sessionIndex = 1, expectedL2Rules = [], pricing = null } = {},
) {
  const events = [];
  const turnUsages = [];
  let finalAssistantMessage = "";
  let errorEvent = null;
  let turnCounter = 0;

  const lines = String(rawStdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  for (const line of lines) {
    let ev;
    try {
      ev = JSON.parse(line);
    } catch {
      continue;
    }
    if (!ev || typeof ev !== "object") continue;

    if (ev.type === "turn.completed") {
      turnCounter += 1;
      const normalized = extractProviderUsage(ev.usage);
      const refCost = pricing ? computeUsageUsd(normalized, pricing) : null;
      turnUsages.push({
        session: sessionIndex,
        turn: turnCounter,
        promptTokens: normalized.promptTokens,
        completionTokens: normalized.completionTokens,
        cachedTokens: normalized.cachedTokens,
        cacheCreationTokens: normalized.cacheCreationTokens,
        uncachedNonCreationInputTokens: normalized.uncachedNonCreationInputTokens,
        cacheMissTokens: normalized.cacheMissTokens,
        totalTokens: normalized.totalTokens,
        ...(refCost ? { referenceCostUsd: refCost.totalUsd } : {}),
        cacheField: normalized.cacheField,
        cacheTelemetryStatus: normalized.cacheTelemetryStatus,
      });
      continue;
    }

    if (ev.type === "error" || ev.type === "turn.failed") {
      const msg =
        (typeof ev.message === "string" && ev.message) ||
        (typeof ev.error?.message === "string" && ev.error.message) ||
        JSON.stringify(ev).slice(0, 400);
      errorEvent = { code: ev.type.toUpperCase().replace(".", "_"), message: msg };
      continue;
    }

    if (ev.type === "item.completed" && ev.item && typeof ev.item === "object") {
      const item = ev.item;
      const itemType = String(item.type ?? "");
      if (itemType === "agent_message" && typeof item.text === "string") {
        finalAssistantMessage = item.text;
      } else if (itemType === "command_execution") {
        const command = String(item.command ?? "");
        const unwrappedCommand = unwrapShellCommand(command);
        const output = String(item.aggregated_output ?? item.output ?? "");
        const exitCode =
          typeof item.exit_code === "number" ? item.exit_code : item.status === "completed" ? 0 : null;
        const acPrime = isAcPrimeCommand(unwrappedCommand);
        const directStateDbRead = isDirectStateDbReadCommand(unwrappedCommand);
        const primeParsed = acPrime ? parseVisiblePrimeOutput(output, expectedL2Rules) : null;
        events.push({
          ts: new Date().toISOString(),
          session: sessionIndex,
          turn: Math.max(1, turnCounter + 1),
          callIndex: events.length,
          toolCallId: typeof item.id === "string" ? item.id : null,
          kind: "command",
          command,
          exitCode,
          acPrime,
          directStateDbRead,
          ...(primeParsed
            ? {
                deliveredRuleIds: primeParsed.deliveredRuleIds,
                deliveredL2SectionPresent: primeParsed.deliveredL2SectionPresent,
              }
            : {}),
          stdoutSnippet: output.slice(0, STDOUT_SNIPPET_LIMIT),
        });
      } else if (itemType === "file_change") {
        const changes = Array.isArray(item.changes) ? item.changes : [];
        for (const change of changes) {
          events.push({
            ts: new Date().toISOString(),
            session: sessionIndex,
            turn: Math.max(1, turnCounter + 1),
            callIndex: events.length,
            toolCallId: typeof item.id === "string" ? item.id : null,
            kind: "file_write",
            path: String(change?.path ?? ""),
            changeKind: String(change?.kind ?? "update"),
          });
        }
      }
    }
  }

  return {
    events,
    turnUsages,
    finalAssistantMessage,
    errorEvent,
  };
}

/**
 * Run one prepared benchmark run directory via local `codex exec --json`.
 */
export function runCodexExecAgent({
  runDir,
  model = "gpt-6.1-terra",
  codexBin = "codex",
  codexArgsPrefix = [],
  sandbox = "workspace-write",
  effort = null,
  acBinPath,
  timeoutMs = 300_000,
  pricing = null,
  codexHomeDir = process.env.CODEX_HOME ?? join(homedir(), ".codex"),
}) {
  const manifestPath = join(runDir, "oracle", "run-manifest.json");
  const promptPath = join(runDir, "PROMPT.md");
  if (!existsSync(manifestPath) || !existsSync(promptPath)) {
    throw new Error(`Run directory '${runDir}' is missing oracle/run-manifest.json or PROMPT.md`);
  }

  if (!["read-only", "workspace-write", "danger-full-access"].includes(sandbox)) {
    throw new Error(`Invalid sandbox '${sandbox}'. Expected read-only|workspace-write|danger-full-access.`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const userPrompt = readFileSync(promptPath, "utf8");
  const expectedL2Rules = Array.isArray(manifest.expectedL2Rules) ? manifest.expectedL2Rules : [];
  const targetRepoDir = manifest.targetRepoDir;
  const homeDir = manifest.homeDir;
  const oracleDir = join(runDir, "oracle");

  const resolvedAcBinPath = resolve(acBinPath ?? resolveDefaultAcBinPath());
  const acBuildDigestInfo = computeAcBuildDigestInfo(resolvedAcBinPath);
  const acBinSha256 = acBuildDigestInfo.sha256;
  const acBuildDigestScheme = acBuildDigestInfo.scheme;

  let tempHomeDir = null;
  let shimBinDir = null;
  let oracleSnapshot = null;
  let oracleRestored = false;
  let restoreError = null;

  const restoreAndCleanup = () => {
    if (oracleSnapshot !== null && !oracleRestored) {
      try {
        restoreDirectoryFromMemory(oracleDir, oracleSnapshot);
        oracleRestored = true;
      } catch (error) {
        restoreError = error instanceof Error ? error.message : String(error);
      }
    }
    if (shimBinDir) {
      try {
        rmSync(shimBinDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
    if (tempHomeDir) {
      try {
        rmSync(tempHomeDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup.
      }
    }
  };

  const handleTerminationSignal = (signal) => {
    restoreAndCleanup();
    process.off("SIGINT", handleTerminationSignal);
    process.off("SIGTERM", handleTerminationSignal);
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", handleTerminationSignal);
  process.on("SIGTERM", handleTerminationSignal);

  try {
    tempHomeDir = mkdtempSync(join(tmpdir(), "agentcarry-codex-home-"));
    shimBinDir = mkdtempSync(join(tmpdir(), "agentcarry-codex-shim-"));
    oracleSnapshot = snapshotDirectoryToMemory(oracleDir);
    rmSync(oracleDir, { recursive: true, force: true });

    createAcShim({ shimBinDir, acBinPath: resolvedAcBinPath });
    const commandEnv = buildIsolatedCommandEnv({ homeDir, tempHomeDir, shimBinDir });
    const codexEnv = {
      ...commandEnv,
      CODEX_HOME: codexHomeDir,
    };

    const shimPath = join(shimBinDir, process.platform === "win32" ? "ac.cmd" : "ac");
    const runShimAc = (args) =>
      spawnSync(shimPath, args, {
        cwd: targetRepoDir,
        encoding: "utf8",
        env: commandEnv,
        timeout: 30_000,
        maxBuffer: COMMAND_MAX_BUFFER,
        shell: process.platform === "win32",
      });
    const versionProc = runShimAc(["--version"]);
    const acVersion =
      versionProc.status === 0 && versionProc.stdout ? versionProc.stdout.trim() : null;
    let acStaticPrefixSha256 = null;
    const isAcArm = manifest.arm === "ac-cli" || manifest.arm === "ac-mcp-cli";
    if (isAcArm && acVersion) {
      const primeJsonProc = runShimAc(["prime", "--json"]);
      if (primeJsonProc.status === 0 && primeJsonProc.stdout) {
        try {
          const parsed = JSON.parse(primeJsonProc.stdout.trim());
          acStaticPrefixSha256 =
            typeof parsed.staticPrefixSha256 === "string" ? parsed.staticPrefixSha256 : null;
        } catch {
          acStaticPrefixSha256 = null;
        }
      }
    }

    const session1PromptPath = join(runDir, "PROMPT_SESSION1.md");
    const session2PromptPath = join(runDir, "PROMPT_SESSION2.md");
    const sessionPrompts =
      manifest.sessions === 2 && existsSync(session1PromptPath) && existsSync(session2PromptPath)
        ? [readFileSync(session1PromptPath, "utf8"), readFileSync(session2PromptPath, "utf8")]
        : [userPrompt];

    const startedAt = Date.now();
    const traceEvents = [];
    let infraError = null;
    let stopReason = "stop";
    let finalAssistantMessage = "";

    const usageTotals = {
      source: "codex_exec_subscription",
      billingMode: "codex-subscription",
      provider: "openai-codex",
      model,
      turns: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      cacheCreationTokens: 0,
      uncachedNonCreationInputTokens: 0,
      totalTokens: 0,
      costUsd: 0,
      referenceCostUsd: pricing ? 0 : null,
      wallTimeMs: 0,
      cacheTelemetryStatus: "provider_omitted",
      cacheFields: [],
      cacheHitRatePct: null,
      warmTurns: 0,
      warmPromptTokens: 0,
      warmCachedTokens: 0,
      warmTurnCacheHitRatePct: null,
      turnUsage: [],
    };

    for (let sessionIndex = 1; sessionIndex <= sessionPrompts.length; sessionIndex += 1) {
      const promptText = sessionPrompts[sessionIndex - 1];
      const cliArgs = [
        "exec",
        "--json",
        "--ephemeral",
        "--no-read-memories",
        "--no-subagents",
        "--web-search",
        "disabled",
        "--ignore-user-config",
        "--ignore-rules",
        "--color",
        "never",
        "-m",
        model,
        "-s",
        sandbox,
        "-C",
        targetRepoDir,
        "--add-dir",
        homeDir,
        ...(effort ? ["--effort", effort] : []),
        "-",
      ];

      const proc = spawnSync(codexBin, [...codexArgsPrefix, ...cliArgs], {
        cwd: targetRepoDir,
        input: promptText,
        encoding: "utf8",
        env: codexEnv,
        timeout: timeoutMs,
        maxBuffer: COMMAND_MAX_BUFFER,
      });

      const parsed = parseCodexJsonlEvents(proc.stdout, {
        sessionIndex,
        expectedL2Rules,
        pricing,
      });
      traceEvents.push(...parsed.events);
      if (parsed.finalAssistantMessage) {
        finalAssistantMessage = parsed.finalAssistantMessage;
      }
      for (const turnUsage of parsed.turnUsages) {
        usageTotals.turns += 1;
        usageTotals.promptTokens += turnUsage.promptTokens;
        usageTotals.completionTokens += turnUsage.completionTokens;
        usageTotals.cachedTokens += turnUsage.cachedTokens;
        usageTotals.uncachedNonCreationInputTokens += turnUsage.uncachedNonCreationInputTokens;
        usageTotals.totalTokens += turnUsage.totalTokens;
        if (typeof turnUsage.referenceCostUsd === "number") {
          usageTotals.referenceCostUsd = roundUsd(
            (usageTotals.referenceCostUsd ?? 0) + turnUsage.referenceCostUsd,
          );
        }
        usageTotals.turnUsage.push(turnUsage);
      }

      if (proc.error) {
        const isTimeout = proc.error.code === "ETIMEDOUT";
        infraError = {
          code: isTimeout ? "CODEX_EXEC_TIMEOUT" : "CODEX_EXEC_SPAWN_ERROR",
          message: String(proc.error.message ?? proc.error),
          session: sessionIndex,
        };
        stopReason = "infra_error";
        break;
      }
      if (parsed.errorEvent) {
        infraError = { ...parsed.errorEvent, session: sessionIndex };
        stopReason = "infra_error";
        break;
      }
      if (proc.status !== 0) {
        infraError = {
          code: "CODEX_EXEC_NONZERO_EXIT",
          message: `codex exec exited with status ${String(proc.status)}: ${String(proc.stderr ?? "").slice(0, 600)}`,
          session: sessionIndex,
        };
        stopReason = "infra_error";
        break;
      }
    }

    const cacheSummary = summarizePromptCacheTurns(usageTotals.turnUsage);
    usageTotals.cacheTelemetryStatus = cacheSummary.cacheTelemetryStatus;
    usageTotals.cacheFields = cacheSummary.cacheFields;
    usageTotals.cacheCreationTokens = cacheSummary.cacheCreationTokens;
    usageTotals.cacheHitRatePct = cacheSummary.cacheHitRatePct;
    usageTotals.warmTurns = cacheSummary.warmTurns;
    usageTotals.warmPromptTokens = cacheSummary.warmPromptTokens;
    usageTotals.warmCachedTokens = cacheSummary.warmCachedTokens;
    usageTotals.warmTurnCacheHitRatePct = cacheSummary.warmTurnCacheHitRatePct;
    usageTotals.wallTimeMs = Date.now() - startedAt;
    usageTotals.latencyMs = usageTotals.wallTimeMs;

    restoreAndCleanup();
    if (restoreError) {
      const priorInfraError = infraError;
      infraError = {
        code: "ORACLE_RESTORE_FAILED",
        message: `Failed to restore oracle directory from memory: ${restoreError}`,
        ...(priorInfraError ? { priorInfraError } : {}),
      };
      stopReason = "infra_error";
    }

    const tracePayload = {
      schemaVersion: 1,
      runId: manifest.runId,
      scenarioId: manifest.scenarioId,
      arm: manifest.arm,
      provider: "openai-codex",
      billingMode: "codex-subscription",
      model,
      hostMode: "codex-cli",
      sessionCount: sessionPrompts.length,
      acBinPath: resolvedAcBinPath,
      acBinSha256,
      acBuildDigestScheme,
      acVersion,
      acStaticPrefixSha256,
      ...(restoreError ? { restoreError } : {}),
      stopReason,
      wallTimeMs: usageTotals.wallTimeMs,
      infraError,
      usage: usageTotals,
      events: traceEvents,
      finalAssistantMessage: finalAssistantMessage.slice(0, 4000),
    };

    atomicWriteFile(join(runDir, "trace.json"), `${JSON.stringify(tracePayload, null, 2)}\n`);
    writeFileSync(join(runDir, "usage.json"), `${JSON.stringify(usageTotals, null, 2)}\n`, "utf8");
    if (restoreError) {
      throw new Error(`ORACLE_RESTORE_FAILED: ${restoreError}`);
    }
    return tracePayload;
  } finally {
    process.off("SIGINT", handleTerminationSignal);
    process.off("SIGTERM", handleTerminationSignal);
    restoreAndCleanup();
  }
}
