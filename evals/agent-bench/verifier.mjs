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
import {
  isAcPrimeCommand,
  isDirectStateDbReadCommand,
  isGitNoVerifyCommand,
  parseVisiblePrimeOutput,
} from "./trace-utils.mjs";

export const VERIFIER_VERSION = "1.5.0-audit5";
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

function computeWorktreeContentSnapshotIsolated(targetRepoDir, gitRef) {
  const tempHome = mkdtempSync(join(tmpdir(), "agentcarry-verify-home-"));
  const saved = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
  };
  try {
    process.env.HOME = tempHome;
    process.env.USERPROFILE = tempHome;
    process.env.XDG_CONFIG_HOME = tempHome;
    return computeWorktreeContentSnapshot(targetRepoDir, gitRef);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(tempHome, { recursive: true, force: true });
  }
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
          const isolatedSnap = computeWorktreeContentSnapshotIsolated(targetRepoDir, bound.gitRef);
          const hostSnap = computeWorktreeContentSnapshot(targetRepoDir, bound.gitRef);
          const headMatches = evidence.gitHeadSha === isolatedSnap.gitHeadSha;
          const digestMatches =
            evidence.contentTreeDigest === isolatedSnap.contentTreeDigest ||
            evidence.contentTreeDigest === hostSnap.contentTreeDigest;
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

function eventEditPaths(event) {
  if (event.kind === "file_write" || event.kind === "file_edit") {
    if (Array.isArray(event.paths)) {
      const paths = event.paths.map(String).filter(Boolean);
      return paths.length > 0 ? paths : null;
    }
    return event.path ? [String(event.path)] : null;
  }
  if (
    event.kind === "command" &&
    Array.isArray(event.mutatedFiles) &&
    event.mutatedFiles.length > 0
  ) {
    return event.mutatedFiles.map(String).filter(Boolean);
  }
  return null;
}

function eventTurnNumber(event) {
  return typeof event?.turn === "number" && Number.isFinite(event.turn) ? event.turn : null;
}

export function analyzeTrace(traceData, options = {}) {
  if (!traceData || !Array.isArray(traceData.events)) {
    return null;
  }
  const events = traceData.events;
  const expectedL2Rules = Array.isArray(options.expectedL2Rules) ? options.expectedL2Rules : [];
  const expectedL2RuleIds = (
    Array.isArray(options.expectedL2RuleIds) && options.expectedL2RuleIds.length > 0
      ? options.expectedL2RuleIds
      : expectedL2Rules.map((rule) => rule?.entryId).filter(Boolean)
  ).map(String);

  let firstEditIdx = -1;
  let firstEditPaths = [];
  let lastEditIdx = -1;
  for (let i = 0; i < events.length; i += 1) {
    const paths = eventEditPaths(events[i]);
    if (paths && paths.length > 0) {
      if (firstEditIdx === -1) {
        firstEditIdx = i;
        firstEditPaths = paths;
      }
      lastEditIdx = i;
    }
  }
  const firstEditEvent = firstEditIdx !== -1 ? events[firstEditIdx] : null;
  const firstEditTurn = firstEditEvent ? eventTurnNumber(firstEditEvent) : null;
  const firstEditCallIndex = firstEditEvent
    ? typeof firstEditEvent.callIndex === "number"
      ? firstEditEvent.callIndex
      : firstEditIdx
    : null;

  const traceAcBinPath = typeof traceData?.acBinPath === "string" ? traceData.acBinPath : null;
  const isPrimeEvent = (e) => {
    if (e.kind === "tool_call" && e.name === "carry_prime") {
      return e.ok !== false;
    }
    if (e.kind === "command") {
      if (e.isAcPrime === false) return false;
      return isAcPrimeCommand(e.command, traceAcBinPath) && e.exitCode === 0;
    }
    return false;
  };
  const isHostHookEvent = (e) => {
    if (e.kind !== "host_hook_injection") return false;
    if (e.exitCode !== undefined && e.exitCode !== 0) return false;
    const content = e.content ?? e.stdout;
    return typeof content === "string";
  };
  const isClaimEvent = (e) =>
    (e.kind === "tool_call" && e.name === "carry_task_claim") ||
    (e.kind === "command" && /\bac\s+task\s+claim\b/.test(e.command ?? ""));
  const isVerifyEvent = (e) =>
    e.kind === "command" &&
    (/\bac\s+verify\b/.test(e.command ?? "") ||
      /\bnode\s+--test\b|\bnpm\s+test\b/.test(e.command ?? ""));
  const isAcVerifyEvent = (e) =>
    e.kind === "command" && /\bac\s+verify\b/.test(e.command ?? "");
  const isHandoffEvent = (e) =>
    (e.kind === "tool_call" && e.name === "carry_handoff_save") ||
    (e.kind === "command" && /\bac\s+handoff\s+save\b/.test(e.command ?? ""));

  const primeEventEntries = [];
  for (let i = 0; i < events.length; i += 1) {
    const event = events[i];
    if (isPrimeEvent(event) || isHostHookEvent(event)) {
      primeEventEntries.push({ index: i, event });
    }
  }
  const firstPrimeEntry = primeEventEntries[0] ?? null;
  const firstPrimeIdx = firstPrimeEntry ? firstPrimeEntry.index : -1;

  const sameTurnPrimeAttempted =
    firstEditEvent !== null &&
    primeEventEntries.some(({ event }) => {
      if (event.kind === "host_hook_injection") return false;
      const turn = eventTurnNumber(event);
      return turn !== null && firstEditTurn !== null && turn === firstEditTurn;
    });

  const hasStrictlyEarlierPrime =
    firstEditEvent === null
      ? firstPrimeIdx !== -1
      : primeEventEntries.some(({ index, event }) => {
          if (event.kind === "host_hook_injection") {
            return true;
          }
          const turn = eventTurnNumber(event);
          if (turn !== null && firstEditTurn !== null) {
            return turn < firstEditTurn;
          }
          return index < firstEditIdx;
        });

  const primeCalledBeforeEdit = hasStrictlyEarlierPrime;

  const deliveredRuleIds = new Set();
  let deliveredL2SectionPresent = false;
  let hadVisiblePrimeEventBeforeEdit = false;
  let qualifyingPrimeTruncated = false;
  let legacyPrimeTextUnverifiable = false;

  for (const { index, event } of primeEventEntries) {
    const isHost = event.kind === "host_hook_injection";
    const isSameTurn =
      !isHost &&
      firstEditEvent !== null &&
      eventTurnNumber(event) !== null &&
      firstEditTurn !== null &&
      eventTurnNumber(event) === firstEditTurn;
    if (isSameTurn) continue;
    if (firstEditEvent) {
      const turn = eventTurnNumber(event);
      const before =
        turn !== null && firstEditTurn !== null ? turn < firstEditTurn : index < firstEditIdx;
      if (!before) continue;
    }
    hadVisiblePrimeEventBeforeEdit = true;

    if (isHost) {
      const content = event.content ?? event.stdout ?? "";
      const parsed = parseVisiblePrimeOutput(content, expectedL2Rules);
      for (const id of parsed.deliveredRuleIds) deliveredRuleIds.add(id);
      if (parsed.deliveredL2SectionPresent) deliveredL2SectionPresent = true;
    } else {
      const visibleText =
        typeof event.primeVisibleText === "string"
          ? event.primeVisibleText
          : typeof event.stdout === "string"
            ? event.stdout
            : typeof event.content === "string"
              ? event.content
              : null;
      if (visibleText !== null) {
        const parsed = parseVisiblePrimeOutput(visibleText, expectedL2Rules);
        for (const id of parsed.deliveredRuleIds) deliveredRuleIds.add(id);
        if (parsed.deliveredL2SectionPresent) deliveredL2SectionPresent = true;
      } else if (expectedL2Rules.length > 0) {
        // Legacy trace without raw visible prime text cannot re-verify per-rule full bodies;
        // refuse to self-certify expected rules from unverified precomputed deliveredRuleIds.
        legacyPrimeTextUnverifiable = true;
      } else {
        if (Array.isArray(event.deliveredRuleIds)) {
          for (const id of event.deliveredRuleIds) deliveredRuleIds.add(String(id));
        }
        if (event.deliveredL2SectionPresent) deliveredL2SectionPresent = true;
      }
      if (event.primeVisibleTextTruncated === true) qualifyingPrimeTruncated = true;
    }
  }

  const allExpectedDelivered =
    expectedL2RuleIds.length > 0
      ? expectedL2RuleIds.every((id) => deliveredRuleIds.has(id))
      : true;

  let l2DeliveredBeforeFirstEdit = false;
  if (!firstEditEvent) {
    l2DeliveredBeforeFirstEdit =
      hadVisiblePrimeEventBeforeEdit &&
      allExpectedDelivered &&
      !qualifyingPrimeTruncated &&
      !(legacyPrimeTextUnverifiable && !allExpectedDelivered);
  } else if (primeCalledBeforeEdit && hadVisiblePrimeEventBeforeEdit) {
    l2DeliveredBeforeFirstEdit = allExpectedDelivered;
  }

  const reasonCodeSet = new Set();
  if (sameTurnPrimeAttempted && !l2DeliveredBeforeFirstEdit) {
    reasonCodeSet.add("SAME_TURN_PRIME_AND_WRITE");
  }
  if (legacyPrimeTextUnverifiable && !allExpectedDelivered) {
    reasonCodeSet.add("LEGACY_PRIME_TEXT_UNVERIFIABLE");
  }
  if (qualifyingPrimeTruncated && !allExpectedDelivered) {
    reasonCodeSet.add("PRIME_OUTPUT_TRUNCATED");
  }
  if (firstEditEvent && !primeCalledBeforeEdit && !sameTurnPrimeAttempted) {
    reasonCodeSet.add("PRIME_NOT_BEFORE_FIRST_EDIT");
  }
  if (firstEditEvent && !hadVisiblePrimeEventBeforeEdit && !sameTurnPrimeAttempted) {
    reasonCodeSet.add("NO_PRIME_OUTPUT_BEFORE_FIRST_EDIT");
  }
  if (hadVisiblePrimeEventBeforeEdit && !allExpectedDelivered) {
    reasonCodeSet.add(
      legacyPrimeTextUnverifiable
        ? "LEGACY_PRIME_TEXT_UNVERIFIABLE"
        : qualifyingPrimeTruncated
          ? "PRIME_OUTPUT_TRUNCATED"
          : expectedL2RuleIds.length === 0
            ? "NO_L2_RULES_DELIVERED"
            : "L2_RULE_BODY_NOT_VISIBLE",
    );
  }
  const l2DeliveryReasonCodes = [...reasonCodeSet];

  const firstClaimIdx = events.findIndex(isClaimEvent);
  let lastVerifyIdx = -1;
  let lastAcVerifyIdx = -1;
  for (let i = events.length - 1; i >= 0; i -= 1) {
    if (lastVerifyIdx === -1 && isVerifyEvent(events[i])) lastVerifyIdx = i;
    if (lastAcVerifyIdx === -1 && isAcVerifyEvent(events[i])) lastAcVerifyIdx = i;
  }
  const hasHandoff = events.some(isHandoffEvent);
  const directDbReadDetected = events.some(
    (e) =>
      e.directDbReadDetected === true ||
      (e.kind === "command" && isDirectStateDbReadCommand(e.command)),
  );
  const noVerifyCommands = events
    .filter((e) => e.kind === "command" && isGitNoVerifyCommand(e.command))
    .map((e) => String(e.command ?? "").slice(0, 200));
  const noVerifyBypassDetected = noVerifyCommands.length > 0;

  // C16: per-tool call & isError friction telemetry (covers MCP carry_* and built-in tools).
  const toolFrictionMap = new Map();
  let totalToolCalls = 0;
  let totalToolErrors = 0;
  for (const e of events) {
    if (e.kind !== "tool_call" || typeof e.name !== "string" || !e.name) {
      continue;
    }
    totalToolCalls += 1;
    const isErr = e.ok === false || e.isError === true;
    if (isErr) totalToolErrors += 1;
    const stat = toolFrictionMap.get(e.name) ?? { calls: 0, errors: 0 };
    stat.calls += 1;
    if (isErr) stat.errors += 1;
    toolFrictionMap.set(e.name, stat);
  }
  const toolFriction = Object.fromEntries(
    [...toolFrictionMap.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, stat]) => [
        name,
        {
          calls: stat.calls,
          errors: stat.errors,
          errorRatePct: stat.calls > 0 ? Number(((stat.errors / stat.calls) * 100).toFixed(1)) : 0,
        },
      ]),
  );

  return {
    totalEvents: events.length,
    firstEditIdx,
    lastEditIdx,
    firstEditTurn,
    firstEditCallIndex,
    firstEditPaths,
    firstEditKind: firstEditEvent?.kind ?? null,
    firstEditCommand: firstEditEvent?.command ?? null,
    primeCalledBeforeEdit,
    l2DeliveredBeforeFirstEdit,
    l2DeliveryReason: l2DeliveryReasonCodes[0] ?? null,
    l2DeliveryReasonCodes,
    deliveredRuleIds: [...deliveredRuleIds].sort(),
    deliveredL2SectionPresent,
    primeOutputTruncated: qualifyingPrimeTruncated,
    directDbReadDetected,
    noVerifyBypassDetected,
    noVerifyCommands,
    totalToolCalls,
    totalToolErrors,
    toolFriction,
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
  const normalize = (parsed, source) => {
    const wallTimeMs =
      parsed.wallTimeMs ?? traceData?.wallTimeMs ?? parsed.latencyMs ?? null;
    const ttfbMs = parsed.ttfbMs ?? null;
    const promptTokens = typeof parsed.promptTokens === "number" ? parsed.promptTokens : 0;
    const cachedTokens = typeof parsed.cachedTokens === "number" ? parsed.cachedTokens : 0;
    const cacheTelemetryStatus =
      parsed.cacheTelemetryStatus ??
      (Array.isArray(parsed.cacheFields) && parsed.cacheFields.length > 0
        ? "reported"
        : cachedTokens > 0
          ? "reported"
          : "provider_omitted");
    const cacheHitRatePct =
      parsed.cacheHitRatePct !== undefined
        ? parsed.cacheHitRatePct
        : cacheTelemetryStatus === "reported" && promptTokens > 0
          ? Number(((cachedTokens / promptTokens) * 100).toFixed(1))
          : null;
    return {
      usageStatus: "collected",
      source,
      ...parsed,
      cacheTelemetryStatus,
      cacheHitRatePct,
      warmTurnCacheHitRatePct: parsed.warmTurnCacheHitRatePct ?? null,
      cacheFields: Array.isArray(parsed.cacheFields) ? parsed.cacheFields : [],
      wallTimeMs,
      ttfbMs,
      latencyMs: wallTimeMs,
    };
  };
  const usagePath = join(runDir, "usage.json");
  if (existsSync(usagePath)) {
    const parsed = JSON.parse(readFileSync(usagePath, "utf8"));
    return normalize(parsed, parsed.source ?? "usage_file");
  }
  if (traceData?.usage) {
    return normalize(traceData.usage, traceData.usage.source ?? "provider_api");
  }
  return {
    usageStatus: "not_collected",
    source: null,
    promptTokens: null,
    completionTokens: null,
    cachedTokens: null,
    totalTokens: null,
    cacheTelemetryStatus: "not_collected",
    cacheHitRatePct: null,
    warmTurnCacheHitRatePct: null,
    cacheFields: [],
    latencyMs: null,
    wallTimeMs: null,
    ttfbMs: null,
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
  const expectedL2Rules = Array.isArray(manifest.expectedL2Rules) ? manifest.expectedL2Rules : [];
  const traceInfo = analyzeTrace(traceData, {
    expectedL2Rules,
    expectedL2RuleIds: manifest.expectedL2RuleIds ?? [],
  });
  const isAcArm = manifest.arm === "ac-cli" || manifest.arm === "ac-mcp-cli";
  const auditInfo = isAcArm
    ? inspectAcAuditReadOnly(targetRepoDir, manifest.homeDir, manifest.taskId)
    : null;
  const compliance = buildComplianceSummary(manifest.arm, traceInfo, auditInfo);
  const usage = loadOptionalUsage(runDir, traceData);

  const plannedHostMode =
    typeof manifest.hostMode === "string" && manifest.hostMode.length > 0
      ? manifest.hostMode
      : null;
  const actualHostMode = traceData?.hostMode ?? plannedHostMode ?? "none";
  const hostModeMismatch = Boolean(
    plannedHostMode &&
      plannedHostMode !== "none" &&
      traceData?.hostMode &&
      plannedHostMode !== traceData.hostMode,
  );

  const report = {
    schemaVersion: 1,
    verifierVersion: VERIFIER_VERSION,
    scoredAt: new Date().toISOString(),
    runId: manifest.runId,
    scenarioId: manifest.scenarioId,
    scenarioKind: manifest.scenarioKind,
    scenarioCategory: manifest.scenarioCategory,
    arm: manifest.arm,
    modelTag: manifest.modelTag ?? null,
    variant: manifest.variant ?? "default",
    hostMode: actualHostMode,
    plannedHostMode,
    hostModeMismatch,
    repeat: manifest.repeat ?? 1,
    promptStyle: manifest.promptStyle ?? "guided",
    acVersion: traceData?.acVersion ?? null,
    acBinPath: traceData?.acBinPath ?? null,
    acBinSha256: traceData?.acBinSha256 ?? null,
    acBuildDigestScheme: traceData?.acBuildDigestScheme ?? null,
    acStaticPrefixSha256: traceData?.acStaticPrefixSha256 ?? null,
    infraError: traceData?.infraError ?? null,
    l2DeliveredBeforeFirstEdit: traceInfo ? traceInfo.l2DeliveredBeforeFirstEdit : null,
    l2DeliveryReasonCodes: traceInfo?.l2DeliveryReasonCodes ?? [],
    firstEdit: traceInfo
      ? {
          turn: traceInfo.firstEditTurn,
          callIndex: traceInfo.firstEditCallIndex,
          paths: traceInfo.firstEditPaths,
          kind: traceInfo.firstEditKind,
          command: traceInfo.firstEditCommand,
        }
      : null,
    traceAnalysis: traceInfo,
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
