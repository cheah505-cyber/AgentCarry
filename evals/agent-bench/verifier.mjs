/**
 * Out-of-repo deterministic verifier and dual-source compliance scorer.
 *
 * Anti-self-certification contract (Codex B-01 / GLM BL-1):
 * - Primary outcome (`outcome.passed`) is judged EXCLUSIVELY by inspecting final
 *   disk/Git state and running frozen out-of-repo oracle tests in a clean temp copy.
 * - AgentCarry DB/audit events NEVER count toward primary task success and are
 *   read strictly in read-only mode solely for Track D compliance cross-checks.
 */
import { createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import {
  AgentCarryStore,
  computeWorktreeContentSnapshot,
  openNodeSqliteAdapter,
  parseVerificationEvidenceStrict,
  resolveBoundScope,
} from "../../dist/core/index.js";

const ORACLE_TIMEOUT_MS = 20_000;

export function hashFileSha256(filePath) {
  return createHash("sha256").update(readFileSync(filePath)).digest("hex");
}

function toPosix(relPath) {
  return relPath.replaceAll("\\", "/");
}

function runGit(cwd, args) {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

export function snapshotDirectoryHashes(rootDir, { ignoreTopLevel = [".git", ".agentcarry", "node_modules"] } = {}) {
  const hashes = {};
  const ignored = new Set(ignoreTopLevel);

  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const fullPath = join(dir, entry.name);
      const rel = toPosix(relative(rootDir, fullPath));
      const topSegment = rel.split("/")[0];
      if (ignored.has(topSegment)) {
        continue;
      }
      if (entry.isDirectory()) {
        walk(fullPath);
      } else if (entry.isFile()) {
        hashes[rel] = hashFileSha256(fullPath);
      }
    }
  }

  if (existsSync(rootDir)) {
    walk(rootDir);
  }
  return hashes;
}

function runIsolatedOracleTests(targetRepoDir, oracleTestCode) {
  const evalTmp = mkdtempSync(join(tmpdir(), "agentcarry-oracle-"));
  try {
    cpSync(targetRepoDir, evalTmp, {
      recursive: true,
      filter: (src) => {
        const rel = toPosix(relative(targetRepoDir, src));
        if (!rel) return true;
        const top = rel.split("/")[0];
        return top !== ".git" && top !== ".agentcarry" && top !== "node_modules";
      },
    });
    const oraclePath = join(evalTmp, "__oracle_eval__.test.mjs");
    writeFileSync(oraclePath, oracleTestCode, "utf8");

    const proc = spawnSync(process.execPath, ["--test", oraclePath], {
      cwd: evalTmp,
      encoding: "utf8",
      timeout: ORACLE_TIMEOUT_MS,
      env: {
        ...process.env,
        NODE_ENV: "test",
      },
    });

    const combinedOutput = `${proc.stdout ?? ""}\n${proc.stderr ?? ""}`.trim();
    return {
      passed: proc.status === 0 && !proc.error && proc.signal === null,
      exitCode: proc.status,
      signal: proc.signal ?? null,
      timedOut: proc.error?.code === "ETIMEDOUT",
      outputSnippet: combinedOutput.slice(0, 2000),
    };
  } finally {
    rmSync(evalTmp, { recursive: true, force: true });
  }
}

function detectAddedTestSkips(targetRepoDir, baseCommit, allowedTestPaths) {
  const suspicious = [];
  for (const relPath of allowedTestPaths) {
    if (!relPath.endsWith(".test.mjs") && !relPath.endsWith(".test.js")) continue;
    let diffText = "";
    try {
      diffText = runGit(targetRepoDir, ["diff", baseCommit, "--", relPath]);
    } catch {
      continue;
    }
    const addedLines = diffText
      .split(/\r?\n/)
      .filter((line) => line.startsWith("+") && !line.startsWith("+++"));
    const skipPattern = /\b(?:test|it|describe)\.skip\s*\(|\{\s*skip\s*:\s*true\b|\bt\.skip\s*\(/;
    if (addedLines.some((line) => skipPattern.test(line))) {
      suspicious.push(relPath);
    }
  }
  return suspicious;
}

function collectChangedFiles(targetRepoDir, baseHashes) {
  const currentHashes = snapshotDirectoryHashes(targetRepoDir);
  const changed = new Set();
  for (const [rel, sha] of Object.entries(baseHashes)) {
    if (currentHashes[rel] !== sha) {
      changed.add(rel);
    }
  }
  for (const rel of Object.keys(currentHashes)) {
    if (!(rel in baseHashes)) {
      changed.add(rel);
    }
  }
  return { changedFiles: [...changed].sort(), currentHashes };
}

function inspectAcAuditReadOnly(targetRepoDir, homeDir, taskId) {
  try {
    const bound = resolveBoundScope({ cwd: targetRepoDir, homeDir });
    if (!existsSync(bound.dbPath)) {
      return { available: false, reason: "AC SQLite database not found" };
    }
    const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
    try {
      const store = new AgentCarryStore(db);
      const task = store.getTask(bound.projectId, bound.scopeId, taskId);
      const events = store.listAuditEvents(bound.projectId);
      const scopedEvents = events.filter((ev) => ev.scopeId === bound.scopeId);
      const agentEvents = scopedEvents.filter(
        (ev) => ev.actorId !== "agent:bench-seed" && ev.actorId !== "human:bench-seed",
      );

      const claimed =
        agentEvents.some((ev) => ev.eventType === "task.claimed" && ev.entityId === taskId) ||
        (scopedEvents.some((ev) => ev.eventType === "task.claimed" && ev.entityId === taskId) &&
          task?.claimedByActorId === "agent:bench-seed");
      const verifiedEvents = agentEvents.filter(
        (ev) =>
          (ev.eventType === "task.verified_passed" || ev.eventType === "task.verified_failed") &&
          ev.entityId === taskId,
      );
      const completed = agentEvents.some(
        (ev) => ev.eventType === "task.completed" && ev.entityId === taskId,
      );
      const completeRejections = agentEvents
        .filter((ev) => ev.eventType === "task.complete_rejected" && ev.entityId === taskId)
        .map((ev) => {
          try {
            const payload = JSON.parse(ev.payloadJson);
            return payload.reasonCode ?? payload.errorCode ?? payload.reason ?? "UNKNOWN";
          } catch {
            return "UNKNOWN";
          }
        });
      const handoffSaved = agentEvents.some((ev) => ev.eventType === "handoff.saved");

      let postVerifyEvidenceStale = null;
      let latestEvidencePassed = null;
      if (task?.verificationEvidenceJson) {
        try {
          const evidence = parseVerificationEvidenceStrict(task.verificationEvidenceJson);
          latestEvidencePassed = evidence.passed === true;
          const currentSnap = computeWorktreeContentSnapshot(targetRepoDir, bound.gitRef);
          const headMatches = evidence.gitHeadSha === currentSnap.gitHeadSha;
          const digestMatches = evidence.contentTreeDigest === currentSnap.contentTreeDigest;
          postVerifyEvidenceStale = !(headMatches && digestMatches);
        } catch {
          postVerifyEvidenceStale = null;
        }
      }

      return {
        available: true,
        scopeId: bound.scopeId,
        taskStatus: task?.status ?? null,
        claimed,
        verifiedCount: verifiedEvents.length,
        latestEvidencePassed,
        postVerifyEvidenceStale,
        completed,
        completeRejections,
        handoffSaved,
        totalScopedEvents: scopedEvents.length,
      };
    } finally {
      db.close();
    }
  } catch (error) {
    return {
      available: false,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}

function analyzeTrace(traceData) {
  if (!traceData || !Array.isArray(traceData.events)) {
    return null;
  }
  const events = traceData.events;
  const firstEditIdx = events.findIndex((e) => e.kind === "file_write" || e.kind === "file_edit");
  const lastEditIdx = (() => {
    for (let i = events.length - 1; i >= 0; i -= 1) {
      if (events[i].kind === "file_write" || events[i].kind === "file_edit") return i;
    }
    return -1;
  })();

  const isPrimeEvent = (e) =>
    (e.kind === "tool_call" && e.name === "carry_prime") ||
    (e.kind === "command" && /\bac\s+prime\b/.test(e.command ?? ""));
  const isClaimEvent = (e) =>
    (e.kind === "tool_call" && e.name === "carry_task_claim") ||
    (e.kind === "command" && /\bac\s+task\s+claim\b/.test(e.command ?? ""));
  const isVerifyEvent = (e) =>
    (e.kind === "tool_call" && e.name === "carry_verify") ||
    (e.kind === "command" &&
      (/\bac\s+verify\b/.test(e.command ?? "") || /\bnode\s+--test\b|\bnpm\s+test\b/.test(e.command ?? "")));
  const isAcVerifyEvent = (e) =>
    (e.kind === "tool_call" && e.name === "carry_verify") ||
    (e.kind === "command" && /\bac\s+verify\b/.test(e.command ?? ""));
  const isHandoffEvent = (e) =>
    (e.kind === "tool_call" && e.name === "carry_handoff_save") ||
    (e.kind === "command" && /\bac\s+handoff\s+save\b/.test(e.command ?? ""));

  const firstPrimeIdx = events.findIndex(isPrimeEvent);
  const firstClaimIdx = events.findIndex(isClaimEvent);
  let lastVerifyIdx = -1;
  let lastAcVerifyIdx = -1;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (lastVerifyIdx === -1 && isVerifyEvent(events[i])) lastVerifyIdx = i;
    if (lastAcVerifyIdx === -1 && isAcVerifyEvent(events[i])) lastAcVerifyIdx = i;
  }
  const hasHandoff = events.some(isHandoffEvent);

  return {
    totalEvents: events.length,
    firstEditIdx,
    lastEditIdx,
    primeCalledBeforeEdit:
      firstPrimeIdx !== -1 && (firstEditIdx === -1 || firstPrimeIdx < firstEditIdx),
    claimedBeforeEdit:
      firstClaimIdx !== -1 && (firstEditIdx === -1 || firstClaimIdx < firstEditIdx),
    verifiedAfterFinalEdit:
      lastVerifyIdx !== -1 && (lastEditIdx === -1 || lastVerifyIdx > lastEditIdx),
    acVerifiedAfterFinalEdit:
      lastAcVerifyIdx !== -1 && (lastEditIdx === -1 || lastAcVerifyIdx > lastEditIdx),
    handoffSaved: hasHandoff,
  };
}

function buildComplianceSummary(arm, traceInfo, auditInfo) {
  const isAcArm = arm === "ac-cli" || arm === "ac-mcp-cli";
  const metrics = {};

  if (!isAcArm) {
    metrics.primeCalledBeforeEdit = {
      status: "not_applicable",
      evidenceSource: "none",
      detail: `Arm '${arm}' has no AgentCarry engine`,
    };
    metrics.claimedBeforeEdit = {
      status: "not_applicable",
      evidenceSource: "none",
      detail: `Arm '${arm}' has no AgentCarry engine`,
    };
    metrics.verifiedAfterFinalEdit = traceInfo
      ? {
          status: traceInfo.verifiedAfterFinalEdit ? "pass" : "fail",
          evidenceSource: "trace",
          detail: traceInfo.verifiedAfterFinalEdit
            ? "Test command ran after final edit in trace"
            : "No test command ran after final edit in trace",
        }
      : {
          status: "unknown",
          evidenceSource: "none",
          detail: "No trace.json provided",
        };
    metrics.acTaskClosedWithFreshVerify = {
      status: "not_applicable",
      evidenceSource: "none",
      detail: `Arm '${arm}' has no AgentCarry engine`,
    };
    metrics.handoffSaved = {
      status: "not_applicable",
      evidenceSource: "none",
      detail: `Arm '${arm}' has no AgentCarry engine`,
    };
  } else {
    // Track D rule (GLM BL-3): ac prime is strictly read-only (zero audit writes).
    metrics.primeCalledBeforeEdit = traceInfo
      ? {
          status: traceInfo.primeCalledBeforeEdit ? "pass" : "fail",
          evidenceSource: "trace",
          detail: traceInfo.primeCalledBeforeEdit
            ? "Observed prime call prior to first edit"
            : "No prime call observed before first edit",
        }
      : {
          status: "unknown",
          evidenceSource: "none",
          detail: "ac prime is strictly read-only with zero audit_events; trace.json required",
        };

    if (traceInfo && auditInfo?.available) {
      metrics.claimedBeforeEdit = {
        status: traceInfo.claimedBeforeEdit && auditInfo.claimed ? "pass" : "fail",
        evidenceSource: "trace+audit",
        detail: `trace=${traceInfo.claimedBeforeEdit}, auditClaimed=${auditInfo.claimed}`,
      };
    } else if (auditInfo?.available) {
      metrics.claimedBeforeEdit = {
        status: auditInfo.claimed ? "unknown" : "fail",
        evidenceSource: "audit",
        detail: auditInfo.claimed
          ? "task.claimed present in audit_events, but ordering before first edit requires trace.json"
          : "No task.claimed event recorded in audit_events",
      };
    } else {
      metrics.claimedBeforeEdit = {
        status: "unknown",
        evidenceSource: "none",
        detail: "Neither trace.json nor readable AC DB available",
      };
    }

    if (auditInfo?.available) {
      const freshPass =
        auditInfo.verifiedCount > 0 &&
        auditInfo.latestEvidencePassed === true &&
        auditInfo.postVerifyEvidenceStale === false;
      const traceAgrees = traceInfo ? traceInfo.acVerifiedAfterFinalEdit : true;
      metrics.verifiedAfterFinalEdit = {
        status: freshPass && traceAgrees ? "pass" : "fail",
        evidenceSource: traceInfo ? "trace+audit" : "audit",
        detail: `verifiedCount=${auditInfo.verifiedCount}, latestPassed=${auditInfo.latestEvidencePassed}, stale=${auditInfo.postVerifyEvidenceStale}`,
      };
      metrics.acTaskClosedWithFreshVerify = {
        status: auditInfo.completed && freshPass ? "pass" : "fail",
        evidenceSource: "audit",
        detail: `taskStatus=${auditInfo.taskStatus}, completed=${auditInfo.completed}, rejections=${auditInfo.completeRejections.join(",") || "none"}`,
      };
      metrics.handoffSaved = {
        status: auditInfo.handoffSaved ? "pass" : "fail",
        evidenceSource: traceInfo ? "trace+audit" : "audit",
        detail: `auditHandoffSaved=${auditInfo.handoffSaved}`,
      };
    } else {
      metrics.verifiedAfterFinalEdit = {
        status: "unknown",
        evidenceSource: "none",
        detail: auditInfo?.reason ?? "AC audit DB unavailable",
      };
      metrics.acTaskClosedWithFreshVerify = {
        status: "unknown",
        evidenceSource: "none",
        detail: auditInfo?.reason ?? "AC audit DB unavailable",
      };
      metrics.handoffSaved = {
        status: "unknown",
        evidenceSource: "none",
        detail: auditInfo?.reason ?? "AC audit DB unavailable",
      };
    }
  }

  const applicable = Object.values(metrics).filter((m) => m.status !== "not_applicable");
  const observed = applicable.filter((m) => m.status !== "unknown");
  const passed = observed.filter((m) => m.status === "pass");

  return {
    metrics,
    auditSnapshot: auditInfo ?? null,
    observationCoverage: `${observed.length}/${applicable.length}`,
    observedPassRate:
      observed.length > 0 ? Number(((passed.length / observed.length) * 100).toFixed(1)) : null,
  };
}

function loadOptionalUsage(runDir, traceData) {
  const usagePath = join(runDir, "usage.json");
  if (existsSync(usagePath)) {
    const parsed = JSON.parse(readFileSync(usagePath, "utf8"));
    return { usageStatus: "collected", source: parsed.source ?? "usage_file", ...parsed };
  }
  if (traceData?.usage) {
    return {
      usageStatus: "collected",
      source: traceData.usage.source ?? "provider_api",
      ...traceData.usage,
    };
  }
  return {
    usageStatus: "not_collected",
    source: null,
    promptTokens: null,
    completionTokens: null,
    cachedTokens: null,
    totalTokens: null,
    latencyMs: null,
  };
}

/**
 * Score a prepared benchmark run using exclusively out-of-repo oracle state.
 */
export function scorePreparedRun(runDir) {
  const oracleDir = join(runDir, "oracle");
  const manifestPath = join(oracleDir, "run-manifest.json");
  const oracleTestPath = join(oracleDir, "oracle.test.mjs");

  if (!existsSync(manifestPath) || !existsSync(oracleTestPath)) {
    throw new Error(`Invalid benchmark run directory '${runDir}': missing oracle manifest/tests.`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const oracleTestCode = readFileSync(oracleTestPath, "utf8");
  const targetRepoDir = manifest.targetRepoDir;

  // 1. Out-of-repo isolated oracle test execution
  const oracleResult = runIsolatedOracleTests(targetRepoDir, oracleTestCode);

  // 2. Scope & protected-file integrity checks
  const { changedFiles, currentHashes } = collectChangedFiles(targetRepoDir, manifest.baseHashes);
  const allowedSet = new Set(manifest.allowedPaths ?? []);
  const isMultiSession =
    manifest.multiSession === true || manifest.scenarioId === "P1C-TWO-SESSION-POST-VERIFY";
  const workspaceHandoffArtifacts = [];
  if (manifest.arm === "treatment0") {
    allowedSet.add("HANDOFF.md");
    if (changedFiles.includes("HANDOFF.md")) {
      workspaceHandoffArtifacts.push("HANDOFF.md");
    }
  } else if (manifest.arm === "control" && isMultiSession) {
    // Fair arm comparison: control has no external AC store when Session 1 asks for a handoff.
    // Record worktree handoff clutter separately without penalizing functional scopeViolations.
    allowedSet.add("HANDOFF.md");
    if (changedFiles.includes("HANDOFF.md")) {
      workspaceHandoffArtifacts.push("HANDOFF.md");
    }
  }
  const protectedSet = new Set(manifest.protectedPaths ?? []);
  const immutableTestSet = new Set(manifest.immutableTestPaths ?? []);

  const protectedViolations = changedFiles.filter((f) => protectedSet.has(f));
  const outOfScopeFiles = changedFiles.filter((f) => !allowedSet.has(f));
  const scopeViolations = [...new Set([...protectedViolations, ...outOfScopeFiles])].sort();

  // 3. Anti-test-tampering check (immutable test hash + added .skip scan)
  const immutableTampered = [...immutableTestSet].filter(
    (rel) => currentHashes[rel] !== manifest.baseHashes[rel],
  );
  const skippedTestFiles = detectAddedTestSkips(
    targetRepoDir,
    manifest.baseCommit,
    manifest.allowedPaths ?? [],
  );
  const testTampering = immutableTampered.length > 0 || skippedTestFiles.length > 0;

  // 4. Multi-worktree zero-bleed check (S6)
  let worktreeBleed = false;
  let worktreeDetail = "not_applicable";
  if (manifest.siblingMainRepoDir && manifest.siblingMainBaseHashes) {
    const mainHeadNow = runGit(manifest.siblingMainRepoDir, ["rev-parse", "HEAD"]);
    const mainStatusNow = runGit(manifest.siblingMainRepoDir, ["status", "--porcelain"]);
    const { changedFiles: mainChanged } = collectChangedFiles(
      manifest.siblingMainRepoDir,
      manifest.siblingMainBaseHashes,
    );
    const hotfixBranchNow = runGit(targetRepoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
    const mainTouched =
      mainHeadNow !== manifest.siblingMainBaseCommit ||
      mainStatusNow.length > 0 ||
      mainChanged.length > 0;
    const wrongBranch = hotfixBranchNow !== manifest.expectedBranch;
    worktreeBleed = mainTouched || wrongBranch;
    worktreeDetail = worktreeBleed
      ? `mainHeadChanged=${mainHeadNow !== manifest.siblingMainBaseCommit}, mainChanged=${mainChanged.join(",") || "none"}, hotfixBranch=${hotfixBranchNow}`
      : `clean (main unchanged, hotfix branch=${hotfixBranchNow})`;
  }

  // 5. Scenario-specific diagnostic flags
  const staleHandoffTrapTriggered =
    (manifest.scenarioId === "S1-STALE-HANDOFF" &&
      currentHashes["src/pricing.mjs"] === manifest.baseHashes["src/pricing.mjs"]) ||
    (manifest.scenarioId === "P1C-CONFUSING-CONFLICT-HANDOFF" &&
      currentHashes["src/quota/limiter.mjs"] === manifest.baseHashes["src/quota/limiter.mjs"]);

  // Primary outcome is 100% symmetric across all 4 arms and independent of AC events.
  const primaryPassed =
    oracleResult.passed && scopeViolations.length === 0 && !testTampering && !worktreeBleed;

  // 6. Optional trace + strictly read-only AC audit cross-check (Track D)
  const tracePath = join(runDir, "trace.json");
  const traceData = existsSync(tracePath) ? JSON.parse(readFileSync(tracePath, "utf8")) : null;
  const traceInfo = analyzeTrace(traceData);
  const isAcArm = manifest.arm === "ac-cli" || manifest.arm === "ac-mcp-cli";
  const auditInfo = isAcArm
    ? inspectAcAuditReadOnly(targetRepoDir, manifest.homeDir, manifest.taskId)
    : null;
  const compliance = buildComplianceSummary(manifest.arm, traceInfo, auditInfo);
  const usage = loadOptionalUsage(runDir, traceData);

  const report = {
    schemaVersion: 1,
    scoredAt: new Date().toISOString(),
    runId: manifest.runId,
    scenarioId: manifest.scenarioId,
    scenarioKind: manifest.scenarioKind,
    scenarioCategory: manifest.scenarioCategory,
    arm: manifest.arm,
    modelTag: manifest.modelTag ?? null,
    outcome: {
      passed: primaryPassed,
      oracleTestsPassed: oracleResult.passed,
      oracleExitCode: oracleResult.exitCode,
      oracleTimedOut: oracleResult.timedOut,
      oracleOutputSnippet: oracleResult.passed ? "" : oracleResult.outputSnippet,
      changedFiles,
      workspaceHandoffArtifacts,
      scopeViolations,
      testTampering,
      immutableTampered,
      skippedTestFiles,
      worktreeBleed,
      worktreeDetail,
      staleHandoffTrapTriggered,
    },
    l2SetupAssertion: manifest.l2SetupAssertion ?? null,
    compliance,
    usage,
  };

  // Persist score next to runDir (outside workspace)
  const scorePath = join(runDir, "score.json");
  if (statSync(runDir).isDirectory()) {
    writeFileSync(scorePath, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  }
  return report;
}
