/**
 * Four-cell regression gate comparing Arm A (baseline) and Arm B (candidate).
 *
 * - Strictly pairs completed runs by (scenarioId, experimentArm, variant, hostMode, modelTag, repeat).
 * - Uses actual `trace.hostMode` over planned `manifest.hostMode` and fails closed on duplicate pairing keys.
 * - Re-scores stale `score.json` files whose `verifierVersion` does not match the active verifier.
 * - Discloses infraError runs, `armBMissingWhereAPassed`, and unpaired runs explicitly.
 * - Hard-blocks (exit code 1) when oldPassNewFail > 0, validPairCount === 0, duplicateKeys > 0,
 *   identical binary across arms (unless `allowSameBinary`), or `armBMissingWhereAPassed > 0` under `--strict`.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { V15_COUNTERFACTUAL_MATRIX } from "./fixtures.mjs";
import { VERIFIER_VERSION, scorePreparedRun } from "./verifier.mjs";

function discoverRunDirs(rootDir, depth = 0) {
  if (depth > 4 || !existsSync(rootDir)) return [];
  if (existsSync(join(rootDir, "oracle", "run-manifest.json"))) {
    return [rootDir];
  }
  const found = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    if (
      entry.name === "workspace" ||
      entry.name === "home" ||
      entry.name === "oracle" ||
      entry.name === ".git"
    ) {
      continue;
    }
    found.push(...discoverRunDirs(join(rootDir, entry.name), depth + 1));
  }
  return found.sort();
}

function normalizeString(value, fallback) {
  if (value === undefined || value === null || value === "") return fallback;
  return String(value);
}

const KNOWN_BUILD_DIGEST_SCHEMES = new Set(["dist-tree-v1", "single-file-v1"]);
const HEX64_RE = /^[0-9a-f]{64}$/i;

function normalizeBuildSha(value) {
  if (typeof value !== "string") return value ?? null;
  return HEX64_RE.test(value) ? value.toLowerCase() : value;
}

const REQUIRED_MATRICES = {
  v15: V15_COUNTERFACTUAL_MATRIX,
};

function canonicalizeBinPath(binPath) {
  if (!binPath || typeof binPath !== "string") return null;
  try {
    return existsSync(binPath) ? realpathSync(binPath) : binPath;
  } catch {
    return binPath;
  }
}

function loadArmRuns(armLabel, rootDir) {
  const runDirs = discoverRunDirs(rootDir);
  const entries = [];
  for (const runDir of runDirs) {
    const manifestPath = join(runDir, "oracle", "run-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const scorePath = join(runDir, "score.json");
    let report;
    let rescored = false;
    if (existsSync(scorePath)) {
      const cached = JSON.parse(readFileSync(scorePath, "utf8"));
      if (cached?.verifierVersion === VERIFIER_VERSION) {
        report = cached;
      } else {
        report = scorePreparedRun(runDir);
        rescored = true;
      }
    } else {
      report = scorePreparedRun(runDir);
      rescored = true;
    }
    const tracePath = join(runDir, "trace.json");
    const traceData = existsSync(tracePath) ? JSON.parse(readFileSync(tracePath, "utf8")) : null;
    const infraError = report.infraError ?? traceData?.infraError ?? null;
    const scenarioId = normalizeString(report.scenarioId ?? manifest.scenarioId, "unknown");
    const experimentArm = normalizeString(report.arm ?? manifest.arm, "unknown");
    const variant = normalizeString(report.variant ?? manifest.variant, "default");
    const plannedHostMode =
      typeof manifest.hostMode === "string" && manifest.hostMode.length > 0
        ? manifest.hostMode
        : null;
    const actualHostMode = normalizeString(
      traceData?.hostMode ?? report.hostMode ?? plannedHostMode,
      "none",
    );
    const hostModeMismatch = Boolean(
      plannedHostMode &&
        plannedHostMode !== "none" &&
        traceData?.hostMode &&
        plannedHostMode !== traceData.hostMode,
    );
    const modelTag = report.modelTag ?? manifest.modelTag ?? null;
    const repeat = report.repeat ?? manifest.repeat ?? 1;
    const key = JSON.stringify([
      scenarioId,
      experimentArm,
      variant,
      actualHostMode,
      modelTag,
      repeat,
    ]);
    const acBinPath = canonicalizeBinPath(traceData?.acBinPath ?? report.acBinPath ?? null);
    const acBinSha256 = normalizeBuildSha(traceData?.acBinSha256 ?? report.acBinSha256 ?? null);
    const rawScheme = traceData?.acBuildDigestScheme ?? report.acBuildDigestScheme ?? null;
    const acBuildDigestScheme =
      typeof rawScheme === "string" && rawScheme.length > 0
        ? rawScheme
        : acBinSha256
          ? "unknown"
          : null;
    const directDbReadDetected = Boolean(report.traceAnalysis?.directDbReadDetected);
    const rawOutcomePassed = report.outcome?.passed;
    const outcomeSchemaValid = typeof rawOutcomePassed === "boolean";
    entries.push({
      arm: armLabel,
      experimentArm,
      runDir,
      runId: report.runId ?? manifest.runId ?? runDir,
      scenarioId,
      variant,
      hostMode: actualHostMode,
      plannedHostMode,
      hostModeMismatch,
      directDbReadDetected,
      modelTag,
      repeat,
      key,
      passed: outcomeSchemaValid ? rawOutcomePassed : null,
      outcomeSchemaValid,
      outcomePassedType: rawOutcomePassed === null ? "null" : typeof rawOutcomePassed,
      infraError,
      acVersion: traceData?.acVersion ?? report.acVersion ?? null,
      acBinPath,
      acBinSha256,
      acBuildDigestScheme,
      rescored,
      report,
    });
  }
  return entries;
}

export function computeFourCellReport({
  armADir,
  armBDir,
  strict = false,
  allowSameBinary = false,
  requireMatrix = null,
}) {
  let requiredMatrixEntries = null;
  if (requireMatrix !== null && requireMatrix !== undefined) {
    if (
      typeof requireMatrix !== "string" ||
      !Object.prototype.hasOwnProperty.call(REQUIRED_MATRICES, requireMatrix)
    ) {
      const supported = Object.keys(REQUIRED_MATRICES).join(", ");
      throw new Error(
        `Invalid requireMatrix '${String(requireMatrix)}': supported matrices are ${supported}`,
      );
    }
    requiredMatrixEntries = REQUIRED_MATRICES[requireMatrix];
  }

  const runsA = loadArmRuns("A", armADir);
  const runsB = loadArmRuns("B", armBDir);

  const excludedInfra = [];
  const unpaired = [];
  const duplicateKeys = [];
  const dataQualityWarnings = [];
  const invalidScores = [];
  let hasDataQualityViolation = false;
  const groupsA = new Map();
  const groupsB = new Map();
  const allByKeyA = new Map();
  const allByKeyB = new Map();

  for (const run of runsA) {
    const allList = allByKeyA.get(run.key) ?? [];
    allList.push(run);
    allByKeyA.set(run.key, allList);
    if (!run.outcomeSchemaValid) {
      invalidScores.push({
        arm: "A",
        runId: run.runId,
        scenarioId: run.scenarioId,
        experimentArm: run.experimentArm,
        outcomePassedType: run.outcomePassedType,
      });
    }
    if (run.hostModeMismatch) {
      hasDataQualityViolation = true;
      dataQualityWarnings.push(
        `Arm A run ${run.runId}: planned hostMode=${run.plannedHostMode} disagrees with trace hostMode=${run.hostMode}`,
      );
    }
    if (run.directDbReadDetected) {
      hasDataQualityViolation = true;
      dataQualityWarnings.push(
        `DIRECT_DB_READ_DETECTED: Arm A run ${run.runId} executed a command inspecting AgentCarry SQLite state directly.`,
      );
    }
    if (run.infraError) {
      excludedInfra.push({
        arm: "A",
        experimentArm: run.experimentArm,
        runId: run.runId,
        scenarioId: run.scenarioId,
        variant: run.variant,
        hostMode: run.hostMode,
        modelTag: run.modelTag,
        repeat: run.repeat,
        infraError: run.infraError,
      });
    } else {
      const list = groupsA.get(run.key) ?? [];
      list.push(run);
      groupsA.set(run.key, list);
    }
  }
  for (const run of runsB) {
    const allList = allByKeyB.get(run.key) ?? [];
    allList.push(run);
    allByKeyB.set(run.key, allList);
    if (!run.outcomeSchemaValid) {
      invalidScores.push({
        arm: "B",
        runId: run.runId,
        scenarioId: run.scenarioId,
        experimentArm: run.experimentArm,
        outcomePassedType: run.outcomePassedType,
      });
    }
    if (run.hostModeMismatch) {
      hasDataQualityViolation = true;
      dataQualityWarnings.push(
        `Arm B run ${run.runId}: planned hostMode=${run.plannedHostMode} disagrees with trace hostMode=${run.hostMode}`,
      );
    }
    if (run.directDbReadDetected) {
      hasDataQualityViolation = true;
      dataQualityWarnings.push(
        `DIRECT_DB_READ_DETECTED: Arm B run ${run.runId} executed a command inspecting AgentCarry SQLite state directly.`,
      );
    }
    if (run.infraError) {
      excludedInfra.push({
        arm: "B",
        experimentArm: run.experimentArm,
        runId: run.runId,
        scenarioId: run.scenarioId,
        variant: run.variant,
        hostMode: run.hostMode,
        modelTag: run.modelTag,
        repeat: run.repeat,
        infraError: run.infraError,
      });
    } else {
      const list = groupsB.get(run.key) ?? [];
      list.push(run);
      groupsB.set(run.key, list);
    }
  }

  for (const [armLabel, map] of [
    ["A", allByKeyA],
    ["B", allByKeyB],
  ]) {
    for (const [key, list] of map.entries()) {
      if (list.length > 1) {
        const sample = list[0];
        duplicateKeys.push({
          arm: armLabel,
          key,
          scenarioId: sample.scenarioId,
          experimentArm: sample.experimentArm,
          variant: sample.variant,
          hostMode: sample.hostMode,
          modelTag: sample.modelTag,
          repeat: sample.repeat,
          runIds: list.map((r) => r.runId),
        });
      }
    }
  }
  const duplicateKeySet = new Set(duplicateKeys.map((d) => d.key));

  const allKeys = [...new Set([...groupsA.keys(), ...groupsB.keys()])].sort();
  const pairs = [];
  let bothPass = 0;
  let oldPassNewFail = 0;
  let oldFailNewPass = 0;
  let bothFail = 0;
  let armBMissingWhereAPassed = 0;

  for (const key of allKeys) {
    if (duplicateKeySet.has(key)) {
      continue;
    }
    const listA = groupsA.get(key) ?? [];
    const listB = groupsB.get(key) ?? [];
    if (listA.length === 1 && listB.length === 1) {
      const a = listA[0];
      const b = listB[0];
      let cell;
      if (!a.outcomeSchemaValid || !b.outcomeSchemaValid) {
        cell = "invalidScore";
      } else {
        if (a.passed && b.passed) cell = "bothPass";
        else if (a.passed && !b.passed) cell = "oldPassNewFail";
        else if (!a.passed && b.passed) cell = "oldFailNewPass";
        else cell = "bothFail";
        if (cell === "bothPass") bothPass += 1;
        else if (cell === "oldPassNewFail") oldPassNewFail += 1;
        else if (cell === "oldFailNewPass") oldFailNewPass += 1;
        else bothFail += 1;
      }
      pairs.push({
        scenarioId: a.scenarioId,
        experimentArm: a.experimentArm,
        variant: a.variant,
        hostMode: a.hostMode,
        modelTag: a.modelTag,
        repeat: a.repeat,
        armARunId: a.runId,
        armBRunId: b.runId,
        armAPassed: a.passed,
        armBPassed: b.passed,
        cell,
        acVersionA: a.acVersion,
        acVersionB: b.acVersion,
        acBinPathA: a.acBinPath,
        acBinPathB: b.acBinPath,
        acBinSha256A: a.acBinSha256,
        acBinSha256B: b.acBinSha256,
        acBuildDigestSchemeA: a.acBuildDigestScheme,
        acBuildDigestSchemeB: b.acBuildDigestScheme,
      });
      continue;
    }
    for (const r of listA) {
      if (r.outcomeSchemaValid && r.passed) {
        armBMissingWhereAPassed += 1;
      }
      unpaired.push({
        arm: "A",
        experimentArm: r.experimentArm,
        runId: r.runId,
        scenarioId: r.scenarioId,
        variant: r.variant,
        hostMode: r.hostMode,
        modelTag: r.modelTag,
        repeat: r.repeat,
        passed: r.passed,
      });
    }
    for (const r of listB) {
      unpaired.push({
        arm: "B",
        experimentArm: r.experimentArm,
        runId: r.runId,
        scenarioId: r.scenarioId,
        variant: r.variant,
        hostMode: r.hostMode,
        modelTag: r.modelTag,
        repeat: r.repeat,
        passed: r.passed,
      });
    }
  }

  const oldPassTotal = bothPass + oldPassNewFail;
  const degradationUpperBound95 =
    oldPassTotal > 0 && oldPassNewFail === 0
      ? 1 - Math.pow(0.05, 1 / oldPassTotal)
      : null;

  const armAVersions = {};
  const armBVersions = {};
  for (const run of runsA) {
    const key = run.acVersion ?? "unknown";
    armAVersions[key] = (armAVersions[key] ?? 0) + 1;
  }
  for (const run of runsB) {
    const key = run.acVersion ?? "unknown";
    armBVersions[key] = (armBVersions[key] ?? 0) + 1;
  }
  const versionsA = Object.keys(armAVersions).filter((v) => v !== "unknown");
  const versionsB = Object.keys(armBVersions).filter((v) => v !== "unknown");
  const warnings = [...dataQualityWarnings];

  // Only compare `acBinSha256` across arms when BOTH arms declare the EXACT SAME known digest
  // scheme (e.g. both `dist-tree-v1`). Traces with missing/unknown scheme or mismatched schemes
  // cannot be proven comparable (two unknown hashes may come from entry-only vs dist-tree runners)
  // and must fail closed unless `--allow-same-binary` is explicitly set.
  const hasComparableKnownScheme = (p) =>
    typeof p.acBinSha256A === "string" &&
    HEX64_RE.test(p.acBinSha256A) &&
    typeof p.acBinSha256B === "string" &&
    HEX64_RE.test(p.acBinSha256B) &&
    p.acBuildDigestSchemeA === p.acBuildDigestSchemeB &&
    KNOWN_BUILD_DIGEST_SCHEMES.has(p.acBuildDigestSchemeA);
  const incompatibleDigestSchemePairs = pairs.filter(
    (p) => p.acBinSha256A && p.acBinSha256B && !hasComparableKnownScheme(p),
  );
  const sameBinaryPairs = pairs.filter((p) => {
    if (hasComparableKnownScheme(p)) {
      return p.acBinSha256A === p.acBinSha256B;
    }
    if (p.acBinSha256A && p.acBinSha256B) {
      return false;
    }
    return Boolean(p.acBinPathA && p.acBinPathB && p.acBinPathA === p.acBinPathB);
  });
  const incompatibleSchemeBlocked =
    incompatibleDigestSchemePairs.length > 0 && !allowSameBinary;
  const sameBinaryBlocked = sameBinaryPairs.length > 0 && !allowSameBinary;
  if (incompatibleDigestSchemePairs.length > 0) {
    const sample = incompatibleDigestSchemePairs[0];
    warnings.push(
      `INCOMPATIBLE_BUILD_DIGEST_SCHEME: Arm A (${sample.acBuildDigestSchemeA ?? "unknown"}) and Arm B (${sample.acBuildDigestSchemeB ?? "unknown"}) lack matching known build digest schemes and cannot be proven distinct; re-run both arms with the same runner version.`,
    );
  }
  const hasGlobalDistinctBuild =
    pairs.length > 0 &&
    pairs.every((p) => hasComparableKnownScheme(p) && p.acBinSha256A !== p.acBinSha256B);
  if (sameBinaryPairs.length > 0) {
    const sample = sameBinaryPairs[0];
    const basis = hasComparableKnownScheme(sample)
      ? `acBinSha256=${sample.acBinSha256A.slice(0, 12)} (${sample.acBuildDigestSchemeA})`
      : `acBinPath=${sample.acBinPathA}`;
    warnings.push(
      `SAME_BINARY_BOTH_ARMS: Arm A and Arm B executed the exact same binary (${basis}); pass --allow-same-binary only for intentional V0/V0 self-tests.`,
    );
  } else if (incompatibleDigestSchemePairs.length === 0) {
    const identicalVersionWithoutDistinctBuild = pairs.filter(
      (p) =>
        p.acVersionA &&
        p.acVersionB &&
        p.acVersionA === p.acVersionB &&
        !(hasComparableKnownScheme(p) && p.acBinSha256A !== p.acBinSha256B),
    );
    if (
      identicalVersionWithoutDistinctBuild.length > 0 ||
      (!hasGlobalDistinctBuild &&
        versionsA.length === 1 &&
        versionsB.length === 1 &&
        versionsA[0] === versionsB[0])
    ) {
      const sampleVersion =
        identicalVersionWithoutDistinctBuild[0]?.acVersionA ?? versionsA[0] ?? "unknown";
      warnings.push(
        `WARNING: Arm A and Arm B report the same acVersion (${sampleVersion}) without distinct acBinSha256 fingerprints; possible binary cross-wiring.`,
      );
    }
  }

  if (duplicateKeys.length > 0) {
    warnings.push(
      `DUPLICATE_PAIRING_KEY: ${duplicateKeys.length} duplicate pairing key(s) detected within an arm; assign distinct --repeat values before running the gate.`,
    );
  }
  if (armBMissingWhereAPassed > 0) {
    warnings.push(
      `WARNING: ${armBMissingWhereAPassed} candidate-arm run(s) missing or excluded by infraError where baseline passed.`,
    );
  }

  const validPairCount = pairs.filter((p) => p.cell !== "invalidScore").length;
  const rescoredCount = [...runsA, ...runsB].filter((r) => r.rescored).length;

  const armAShaValues = new Set(pairs.map((p) => p.acBinSha256A));
  const armBShaValues = new Set(pairs.map((p) => p.acBinSha256B));
  const mixedBuildWithinArm =
    pairs.length > 0 && (armAShaValues.size !== 1 || armBShaValues.size !== 1);
  const incompleteReasons = [];
  if (validPairCount === 0) incompleteReasons.push("NO_VALID_PAIRS");
  if (duplicateKeys.length > 0) incompleteReasons.push("DUPLICATE_PAIRING_KEY");
  if (sameBinaryBlocked) incompleteReasons.push("SAME_BINARY_BOTH_ARMS");
  if (incompatibleSchemeBlocked) incompleteReasons.push("INCOMPATIBLE_BUILD_DIGEST_SCHEME");
  if (strict && armBMissingWhereAPassed > 0) {
    incompleteReasons.push("CANDIDATE_MISSING_WHERE_BASELINE_PASSED");
  }
  if (strict && oldPassTotal === 0) incompleteReasons.push("NO_BASELINE_PASSING_RUNS");
  if (strict && !allowSameBinary && mixedBuildWithinArm) {
    incompleteReasons.push("MIXED_BUILD_WITHIN_ARM");
  }
  if (strict && invalidScores.length > 0) {
    incompleteReasons.push("INVALID_SCORE_SCHEMA");
  }
  if (strict && hasDataQualityViolation) {
    incompleteReasons.push("DATA_QUALITY_VIOLATION");
  }
  if (strict && !allowSameBinary && !hasGlobalDistinctBuild) {
    incompleteReasons.push("UNPROVEN_DISTINCT_BUILD_DIGESTS");
  }
  if (invalidScores.length > 0) {
    warnings.push(
      `INVALID_SCORE_SCHEMA: ${invalidScores.length} cached score report(s) have a non-boolean outcome.passed value.`,
    );
  }
  if (hasDataQualityViolation && !strict) {
    warnings.push(
      "DATA_QUALITY_VIOLATION: trace hostMode mismatch or direct SQLite inspection was detected; strict mode rejects this evidence.",
    );
  }

  const missingRequiredMatrix = [];
  if (requiredMatrixEntries) {
    const coveredKeys = new Set(
      pairs.filter((p) => p.cell !== "invalidScore").map((p) => `${p.scenarioId}::${p.experimentArm}`),
    );
    for (const item of requiredMatrixEntries) {
      const key = `${item.scenarioId}::${item.arm}`;
      if (!coveredKeys.has(key)) missingRequiredMatrix.push(key);
    }
    if (missingRequiredMatrix.length > 0) {
      incompleteReasons.push("INCOMPLETE_REQUIRED_MATRIX");
      warnings.push(
        `INCOMPLETE_REQUIRED_MATRIX: required matrix '${requireMatrix}' is missing ${missingRequiredMatrix.length} combination(s): ${missingRequiredMatrix.join(", ")}`,
      );
    }
  }

  let verdict;
  if (oldPassNewFail > 0) verdict = "FAIL";
  else if (incompleteReasons.length > 0) verdict = "INCONCLUSIVE";
  else verdict = "PASS";

  if (verdict === "FAIL") {
    warnings.push(
      `VERDICT_FAIL: oldPassNewFail=${oldPassNewFail} (baseline passed while the candidate regressed).`,
    );
  } else if (verdict === "INCONCLUSIVE") {
    warnings.push(`VERDICT_INCONCLUSIVE: ${incompleteReasons.join(", ")}.`);
  }

  const exitCode = verdict === "PASS" ? 0 : 1;

  return {
    schemaVersion: 1,
    verifierVersion: VERIFIER_VERSION,
    generatedAt: new Date().toISOString(),
    armADir,
    armBDir,
    strict,
    allowSameBinary,
    requireMatrix: requireMatrix ?? null,
    verdict,
    incompleteReasons,
    missingRequiredMatrix,
    bothPass,
    oldPassNewFail,
    oldFailNewPass,
    bothFail,
    validPairCount,
    oldPassTotal,
    armBMissingWhereAPassed,
    duplicateKeys,
    rescoredCount,
    counts: {
      bothPass,
      oldPassNewFail,
      oldFailNewPass,
      bothFail,
      validPairCount,
      oldPassTotal,
      excludedInfraCount: excludedInfra.length,
      unpairedCount: unpaired.length,
      armBMissingWhereAPassed,
      duplicateKeyCount: duplicateKeys.length,
    },
    degradationUpperBound95,
    smallSampleNote:
      oldPassTotal === 0
        ? "No old-passing paired runs; one-sided 95% degradation upper bound is not applicable."
        : `One-sided 95% upper bound assumes independent paired trials and is conservative for small samples (oldPassTotal=${oldPassTotal}).`,
    excludedInfra,
    unpairedCount: unpaired.length,
    unpaired,
    acVersions: { armA: armAVersions, armB: armBVersions },
    warnings,
    pairs,
    invalidScores,
    exitCode,
  };
}

export function renderFourCellMarkdown(report) {
  const c = report.counts;
  const verdict = report.verdict ?? (report.exitCode === 0 ? "PASS" : "FAIL");
  const incompleteReasons = Array.isArray(report.incompleteReasons)
    ? report.incompleteReasons
    : [];
  const lines = [
    "# Four-Cell Regression Gate Report",
    "",
    `- **Verdict**: \`${verdict}\``,
    `- **Incomplete reasons**: ${incompleteReasons.length > 0 ? incompleteReasons.map((reason) => `\`${reason}\``).join(", ") : "(none)"}`,
    "",
    ...(report.warnings.length > 0
      ? report.warnings.map((warning) => `> **${warning}**`).concat("")
      : []),
    `- **Arm A (baseline)**: \`${report.armADir}\``,
    `- **Arm B (candidate)**: \`${report.armBDir}\``,
    `- **Valid paired runs**: ${c.validPairCount}`,
    `- **Arm B missing where Arm A passed**: ${c.armBMissingWhereAPassed}`,
    `- **Duplicate pairing keys**: ${c.duplicateKeyCount}`,
    `- **Exit code contract**: ${report.exitCode}`,
    "",
    "## Four-Cell Matrix",
    "",
    "| bothPass (kept) | oldPassNewFail (REGRESSION) | oldFailNewPass (improved) | bothFail (existing failure) |",
    "| :---: | :---: | :---: | :---: |",
    `| ${c.bothPass} | ${c.oldPassNewFail} | ${c.oldFailNewPass} | ${c.bothFail} |`,
    "",
    "## Degradation Upper Bound",
    "",
    report.degradationUpperBound95 === null
      ? `- One-sided 95% degradation upper bound: n/a (oldPassNewFail=${c.oldPassNewFail}, oldPassTotal=${c.oldPassTotal})`
      : `- One-sided 95% degradation upper bound: ${report.degradationUpperBound95.toFixed(6)}`,
    `- ${report.smallSampleNote}`,
    "",
    "## Mandatory Disclosure: Infra Errors & Unpaired Runs",
    "",
    `- **Excluded infraError runs**: ${report.excludedInfra.length}`,
    ...(report.excludedInfra.length > 0
      ? report.excludedInfra.map(
          (item) =>
            `  - Arm ${item.arm} \`${item.runId}\` (${item.scenarioId}): ${item.infraError.code} — ${item.infraError.message}`,
        )
      : ["  - (none)"]),
    `- **Unpaired runs**: ${report.unpairedCount}`,
    ...(report.unpaired.length > 0
      ? report.unpaired.map(
          (item) =>
            `  - Arm ${item.arm} \`${item.runId}\` (${item.scenarioId}, variant=${item.variant}, hostMode=${item.hostMode}, modelTag=${item.modelTag}, repeat=${item.repeat})`,
        )
      : ["  - (none)"]),
    "",
    "## acVersion Buckets",
    "",
    "| Arm A acVersion | Runs | Arm B acVersion | Runs |",
    "| :--- | :---: | :--- | :---: |",
  ];
  const keysA = Object.keys(report.acVersions.armA);
  const keysB = Object.keys(report.acVersions.armB);
  const maxLen = Math.max(keysA.length, keysB.length, 1);
  for (let i = 0; i < maxLen; i += 1) {
    const ka = keysA[i] ?? "";
    const kb = keysB[i] ?? "";
    lines.push(
      `| ${ka || "—"} | ${ka ? report.acVersions.armA[ka] : 0} | ${kb || "—"} | ${kb ? report.acVersions.armB[kb] : 0} |`,
    );
  }
  const formatOutcomeCell = (passed) =>
    passed === true ? "PASS" : passed === false ? "FAIL" : "INVALID";
  lines.push(
    "",
    "## Pair Breakdown",
    "",
    "| Scenario | Arm | Variant | HostMode | ModelTag | Repeat | Arm A | Arm B | Cell |",
    "| :--- | :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |",
    ...report.pairs.map(
      (p) =>
        `| \`${p.scenarioId}\` | ${p.experimentArm} | ${p.variant} | ${p.hostMode} | ${p.modelTag ?? "null"} | ${p.repeat} | ${formatOutcomeCell(p.armAPassed)} | ${formatOutcomeCell(p.armBPassed)} | \`${p.cell}\` |`,
    ),
    "",
  );
  return lines.join("\n");
}
