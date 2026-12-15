/**
 * Four-cell regression gate comparing Arm A (baseline) and Arm B (candidate).
 *
 * - Strictly pairs completed runs by (scenarioId, variant, hostMode, modelTag, repeat).
 * - Discloses infraError runs and unpaired runs explicitly (never counted as model failures).
 * - Hard-blocks (exit code 1) when oldPassNewFail > 0 or valid paired runs === 0.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { scorePreparedRun } from "./verifier.mjs";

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

function loadArmRuns(armLabel, rootDir) {
  const runDirs = discoverRunDirs(rootDir);
  const entries = [];
  for (const runDir of runDirs) {
    const manifestPath = join(runDir, "oracle", "run-manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    const scorePath = join(runDir, "score.json");
    const report = existsSync(scorePath)
      ? JSON.parse(readFileSync(scorePath, "utf8"))
      : scorePreparedRun(runDir);
    const tracePath = join(runDir, "trace.json");
    const traceData = existsSync(tracePath) ? JSON.parse(readFileSync(tracePath, "utf8")) : null;
    const infraError = report.infraError ?? traceData?.infraError ?? null;
    const scenarioId = normalizeString(report.scenarioId ?? manifest.scenarioId, "unknown");
    const variant = normalizeString(report.variant ?? manifest.variant, "default");
    const hostMode = normalizeString(report.hostMode ?? manifest.hostMode ?? traceData?.hostMode, "none");
    const modelTag =
      report.modelTag ?? manifest.modelTag ?? null;
    const repeat = report.repeat ?? manifest.repeat ?? 1;
    const key = JSON.stringify([scenarioId, variant, hostMode, modelTag, repeat]);
    entries.push({
      arm: armLabel,
      runDir,
      runId: report.runId ?? manifest.runId ?? runDir,
      scenarioId,
      variant,
      hostMode,
      modelTag,
      repeat,
      key,
      passed: Boolean(report.outcome?.passed),
      infraError,
      acVersion: traceData?.acVersion ?? report.acVersion ?? null,
      report,
    });
  }
  return entries;
}

export function computeFourCellReport({ armADir, armBDir }) {
  const runsA = loadArmRuns("A", armADir);
  const runsB = loadArmRuns("B", armBDir);

  const excludedInfra = [];
  const unpaired = [];
  const groupsA = new Map();
  const groupsB = new Map();

  for (const run of runsA) {
    if (run.infraError) {
      excludedInfra.push({
        arm: "A",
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
    if (run.infraError) {
      excludedInfra.push({
        arm: "B",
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

  const allKeys = [...new Set([...groupsA.keys(), ...groupsB.keys()])].sort();
  const pairs = [];
  let bothPass = 0;
  let oldPassNewFail = 0;
  let oldFailNewPass = 0;
  let bothFail = 0;

  for (const key of allKeys) {
    const listA = groupsA.get(key) ?? [];
    const listB = groupsB.get(key) ?? [];
    const pairedCount = Math.min(listA.length, listB.length);
    for (let i = 0; i < pairedCount; i += 1) {
      const a = listA[i];
      const b = listB[i];
      let cell;
      if (a.passed && b.passed) cell = "bothPass";
      else if (a.passed && !b.passed) cell = "oldPassNewFail";
      else if (!a.passed && b.passed) cell = "oldFailNewPass";
      else cell = "bothFail";
      if (cell === "bothPass") bothPass += 1;
      else if (cell === "oldPassNewFail") oldPassNewFail += 1;
      else if (cell === "oldFailNewPass") oldFailNewPass += 1;
      else bothFail += 1;
      pairs.push({
        scenarioId: a.scenarioId,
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
      });
    }
    for (let i = pairedCount; i < listA.length; i += 1) {
      const r = listA[i];
      unpaired.push({
        arm: "A",
        runId: r.runId,
        scenarioId: r.scenarioId,
        variant: r.variant,
        hostMode: r.hostMode,
        modelTag: r.modelTag,
        repeat: r.repeat,
      });
    }
    for (let i = pairedCount; i < listB.length; i += 1) {
      const r = listB[i];
      unpaired.push({
        arm: "B",
        runId: r.runId,
        scenarioId: r.scenarioId,
        variant: r.variant,
        hostMode: r.hostMode,
        modelTag: r.modelTag,
        repeat: r.repeat,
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
  const warnings = [];
  const identicalVersionPairs = pairs.filter(
    (p) => p.acVersionA && p.acVersionB && p.acVersionA === p.acVersionB,
  );
  if (
    (versionsA.length === 1 && versionsB.length === 1 && versionsA[0] === versionsB[0]) ||
    identicalVersionPairs.length > 0
  ) {
    const sampleVersion =
      identicalVersionPairs[0]?.acVersionA ?? versionsA[0] ?? "unknown";
    warnings.push(
      `WARNING: Arm A and Arm B report the same acVersion (${sampleVersion}); possible binary cross-wiring.`,
    );
  }

  const validPairCount = pairs.length;
  const exitCode = oldPassNewFail > 0 || validPairCount === 0 ? 1 : 0;

  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    armADir,
    armBDir,
    bothPass,
    oldPassNewFail,
    oldFailNewPass,
    bothFail,
    validPairCount,
    oldPassTotal,
    counts: {
      bothPass,
      oldPassNewFail,
      oldFailNewPass,
      bothFail,
      validPairCount,
      oldPassTotal,
      excludedInfraCount: excludedInfra.length,
      unpairedCount: unpaired.length,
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
    exitCode,
  };
}

export function renderFourCellMarkdown(report) {
  const c = report.counts;
  const lines = [
    "# Four-Cell Regression Gate Report",
    "",
    ...(report.warnings.length > 0
      ? report.warnings.map((warning) => `> **${warning}**`).concat("")
      : []),
    `- **Arm A (baseline)**: \`${report.armADir}\``,
    `- **Arm B (candidate)**: \`${report.armBDir}\``,
    `- **Valid paired runs**: ${c.validPairCount}`,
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
  lines.push(
    "",
    "## Pair Breakdown",
    "",
    "| Scenario | Variant | HostMode | ModelTag | Repeat | Arm A | Arm B | Cell |",
    "| :--- | :--- | :--- | :--- | :---: | :---: | :---: | :--- |",
    ...report.pairs.map(
      (p) =>
        `| \`${p.scenarioId}\` | ${p.variant} | ${p.hostMode} | ${p.modelTag ?? "null"} | ${p.repeat} | ${p.armAPassed ? "PASS" : "FAIL"} | ${p.armBPassed ? "PASS" : "FAIL"} | \`${p.cell}\` |`,
    ),
    "",
  );
  return lines.join("\n");
}
