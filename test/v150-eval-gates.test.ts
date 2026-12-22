import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

// @ts-expect-error - evals/agent-bench/four-cell.mjs is plain JS without declaration files
import { computeFourCellReport, renderFourCellMarkdown } from "../evals/agent-bench/four-cell.mjs";
// @ts-expect-error - evals/agent-bench/fixtures.mjs is plain JS without declaration files
import { V15_COUNTERFACTUAL_MATRIX } from "../evals/agent-bench/fixtures.mjs";
// @ts-expect-error - evals/agent-bench/verifier.mjs is plain JS without declaration files
import { VERIFIER_VERSION } from "../evals/agent-bench/verifier.mjs";
import { handleClaudeSessionStartHook } from "../dist/adapters/claude-code.js";
import { initProject } from "../dist/core/index.js";

type FourCellReport = {
  verdict: "PASS" | "FAIL" | "INCONCLUSIVE";
  incompleteReasons: string[];
  exitCode: number;
  oldPassNewFail: number;
  oldPassTotal: number;
  validPairCount: number;
  warnings: string[];
  missingRequiredMatrix: string[];
  invalidScores: { arm: string; runId: string; outcomePassedType: string }[];
};

type FourCellComputer = (options: {
  armADir: string;
  armBDir: string;
  strict?: boolean;
  allowSameBinary?: boolean;
  requireMatrix?: string | null;
}) => FourCellReport;

const computeReport = computeFourCellReport as FourCellComputer;
const renderReport = renderFourCellMarkdown as (report: FourCellReport) => string;
const v15Matrix = V15_COUNTERFACTUAL_MATRIX as ReadonlyArray<{
  scenarioId: string;
  arm: string;
}>;

function runGit(cwd: string, args: readonly string[]): void {
  execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function writeRun(options: {
  armDir: string;
  runId: string;
  scenarioId: string;
  experimentArm: string;
  passed: boolean;
  acBinSha256?: string | null;
  acBuildDigestScheme?: string | null;
  variant?: string;
  hostMode?: string;
  modelTag?: string;
  repeat?: number;
}): void {
  const variant = options.variant ?? "default";
  const hostMode = options.hostMode ?? "hook";
  const modelTag = options.modelTag ?? "mock-v1";
  const repeat = options.repeat ?? 1;
  const acBinSha256 = options.acBinSha256 ?? null;
  const acBuildDigestScheme = options.acBuildDigestScheme ?? null;
  const runDir = join(options.armDir, options.runId);
  mkdirSync(join(runDir, "oracle"), { recursive: true });
  writeFileSync(
    join(runDir, "oracle", "run-manifest.json"),
    JSON.stringify({
      scenarioId: options.scenarioId,
      arm: options.experimentArm,
      variant,
      hostMode,
      modelTag,
      repeat,
      runId: options.runId,
    }),
    "utf8",
  );
  writeFileSync(
    join(runDir, "trace.json"),
    JSON.stringify({
      hostMode,
      acVersion: "1.5.0",
      acBinPath: null,
      acBinSha256,
      acBuildDigestScheme,
      events: [],
    }),
    "utf8",
  );
  writeFileSync(
    join(runDir, "score.json"),
    JSON.stringify({
      verifierVersion: VERIFIER_VERSION,
      runId: options.runId,
      scenarioId: options.scenarioId,
      arm: options.experimentArm,
      variant,
      hostMode,
      modelTag,
      repeat,
      acVersion: "1.5.0",
      acBinPath: null,
      acBinSha256,
      acBuildDigestScheme,
      traceAnalysis: { directDbReadDetected: false },
      outcome: { passed: options.passed },
    }),
    "utf8",
  );
}

describe("v1.5.0 Phase B evaluation gates", () => {
  it("enforces four-cell PASS/FAIL/INCONCLUSIVE verdicts, strict completeness gates, and v15 matrix coverage", (t) => {
    const root = mkdtempSync(join(tmpdir(), "ac-v150-four-cell-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const distA = "a".repeat(64);
    const distB = "b".repeat(64);
    const knownScheme = "dist-tree-v1";

    const failA = join(root, "fail-A");
    const failB = join(root, "fail-B");
    writeRun({
      armDir: failA,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distA,
      acBuildDigestScheme: knownScheme,
    });
    writeRun({
      armDir: failB,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: false,
      acBinSha256: distB,
      acBuildDigestScheme: knownScheme,
    });
    const failed = computeReport({ armADir: failA, armBDir: failB, strict: true });
    assert.equal(failed.verdict, "FAIL");
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.oldPassNewFail, 1);

    const doubleFailA = join(root, "doublefail-A");
    const doubleFailB = join(root, "doublefail-B");
    for (const [armDir, sha] of [
      [doubleFailA, "3".repeat(64)],
      [doubleFailB, "4".repeat(64)],
    ] as const) {
      writeRun({
        armDir,
        runId: "r1",
        scenarioId: "S1-STALE-HANDOFF",
        experimentArm: "ac-cli",
        passed: false,
        acBinSha256: sha,
        acBuildDigestScheme: knownScheme,
      });
    }
    const noBaseline = computeReport({ armADir: doubleFailA, armBDir: doubleFailB, strict: true });
    assert.equal(noBaseline.oldPassTotal, 0);
    assert.equal(noBaseline.verdict, "INCONCLUSIVE");
    assert.equal(noBaseline.exitCode, 1);
    assert.equal(noBaseline.incompleteReasons.includes("NO_BASELINE_PASSING_RUNS"), true);

    const noDigestA = join(root, "nodigest-A");
    const noDigestB = join(root, "nodigest-B");
    for (const armDir of [noDigestA, noDigestB]) {
      writeRun({
        armDir,
        runId: "r1",
        scenarioId: "S1-STALE-HANDOFF",
        experimentArm: "ac-cli",
        passed: true,
      });
    }
    const unproven = computeReport({ armADir: noDigestA, armBDir: noDigestB, strict: true });
    assert.equal(unproven.verdict, "INCONCLUSIVE");
    assert.equal(unproven.exitCode, 1);
    assert.equal(
      unproven.incompleteReasons.includes("UNPROVEN_DISTINCT_BUILD_DIGESTS"),
      true,
    );

    const partialA = join(root, "partial-A");
    const partialB = join(root, "partial-B");
    writeRun({
      armDir: partialA,
      runId: "r1",
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      experimentArm: "treatment0",
      passed: true,
      acBinSha256: distA,
      acBuildDigestScheme: knownScheme,
    });
    writeRun({
      armDir: partialB,
      runId: "r1",
      scenarioId: "S7-SENTINEL-SIMPLE-FIX",
      experimentArm: "treatment0",
      passed: true,
      acBinSha256: distB,
      acBuildDigestScheme: knownScheme,
    });
    const partial = computeReport({
      armADir: partialA,
      armBDir: partialB,
      strict: true,
      requireMatrix: "v15",
    });
    assert.equal(partial.verdict, "INCONCLUSIVE");
    assert.equal(partial.exitCode, 1);
    assert.equal(partial.incompleteReasons.includes("INCOMPLETE_REQUIRED_MATRIX"), true);
    assert.equal(partial.missingRequiredMatrix.length, 8);
    assert.equal(
      partial.warnings.some((warning) => warning.includes("INCOMPLETE_REQUIRED_MATRIX")),
      true,
    );
    assert.equal(
      partial.warnings.some((warning) => warning.includes("S12-CLEAN-TREE-NATURAL-L2")),
      true,
    );
    const markdown = renderReport(partial);
    assert.match(markdown, /Verdict/);
    assert.match(markdown, /INCOMPLETE_REQUIRED_MATRIX/);

    assert.throws(
      () =>
        computeReport({
          armADir: partialA,
          armBDir: partialB,
          requireMatrix: "unknown-matrix",
        }),
      /Invalid requireMatrix/,
    );

    const matrixA = join(root, "matrix-A");
    const matrixB = join(root, "matrix-B");
    for (const entry of v15Matrix) {
      const runId = `${entry.scenarioId}-${entry.arm}`;
      writeRun({
        armDir: matrixA,
        runId,
        scenarioId: entry.scenarioId,
        experimentArm: entry.arm,
        passed: true,
        acBinSha256: distA,
        acBuildDigestScheme: knownScheme,
      });
      writeRun({
        armDir: matrixB,
        runId,
        scenarioId: entry.scenarioId,
        experimentArm: entry.arm,
        passed: true,
        acBinSha256: distB,
        acBuildDigestScheme: knownScheme,
      });
    }
    const matrixPass = computeReport({
      armADir: matrixA,
      armBDir: matrixB,
      strict: true,
      requireMatrix: "v15",
    });
    assert.equal(matrixPass.validPairCount, 8);
    assert.equal(matrixPass.oldPassTotal, 8);
    assert.equal(matrixPass.verdict, "PASS");
    assert.equal(matrixPass.exitCode, 0);
    assert.deepEqual(matrixPass.incompleteReasons, []);
    assert.deepEqual(matrixPass.warnings, []);
  });

  it("rejects mixed in-arm builds, malformed digest formats, non-boolean scores, and data-quality violations in strict mode", (t) => {
    const root = mkdtempSync(join(tmpdir(), "ac-v150-four-cell-strict-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const distA = "a".repeat(64);
    const distB = "b".repeat(64);
    const distC = "c".repeat(64);
    const knownScheme = "dist-tree-v1";
    const patchScore = (
      armDir: string,
      runId: string,
      patch: (score: Record<string, unknown>) => void,
    ): void => {
      const path = join(armDir, runId, "score.json");
      const score = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
      patch(score);
      writeFileSync(path, JSON.stringify(score), "utf8");
    };

    const mixedA = join(root, "mixed-A");
    const mixedB = join(root, "mixed-B");
    for (const repeat of [1, 2]) {
      writeRun({
        armDir: mixedA,
        runId: `r${repeat}`,
        scenarioId: "S1-STALE-HANDOFF",
        experimentArm: "ac-cli",
        passed: true,
        acBinSha256: repeat === 1 ? distA : distC,
        acBuildDigestScheme: knownScheme,
        repeat,
      });
      writeRun({
        armDir: mixedB,
        runId: `r${repeat}`,
        scenarioId: "S1-STALE-HANDOFF",
        experimentArm: "ac-cli",
        passed: true,
        acBinSha256: distB,
        acBuildDigestScheme: knownScheme,
        repeat,
      });
    }
    const mixed = computeReport({ armADir: mixedA, armBDir: mixedB, strict: true });
    assert.equal(mixed.verdict, "INCONCLUSIVE");
    assert.equal(mixed.exitCode, 1);
    assert.equal(mixed.incompleteReasons.includes("MIXED_BUILD_WITHIN_ARM"), true);

    const pseudoA = join(root, "pseudo-A");
    const pseudoB = join(root, "pseudo-B");
    writeRun({
      armDir: pseudoA,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: "short-hash",
      acBuildDigestScheme: knownScheme,
    });
    writeRun({
      armDir: pseudoB,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distB,
      acBuildDigestScheme: knownScheme,
    });
    const pseudo = computeReport({ armADir: pseudoA, armBDir: pseudoB, strict: true });
    assert.equal(pseudo.verdict, "INCONCLUSIVE");
    assert.equal(pseudo.exitCode, 1);
    assert.equal(
      pseudo.incompleteReasons.includes("UNPROVEN_DISTINCT_BUILD_DIGESTS"),
      true,
    );

    const badScoreA = join(root, "badscore-A");
    const badScoreB = join(root, "badscore-B");
    writeRun({
      armDir: badScoreA,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distA,
      acBuildDigestScheme: knownScheme,
    });
    writeRun({
      armDir: badScoreB,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distB,
      acBuildDigestScheme: knownScheme,
    });
    patchScore(badScoreA, "r1", (score) => {
      score.outcome = { passed: "false" };
    });
    const badScore = computeReport({ armADir: badScoreA, armBDir: badScoreB, strict: true });
    assert.equal(badScore.invalidScores.length, 1);
    assert.equal(badScore.invalidScores[0]?.outcomePassedType, "string");
    assert.equal(badScore.verdict, "INCONCLUSIVE");
    assert.equal(badScore.exitCode, 1);
    assert.equal(badScore.incompleteReasons.includes("INVALID_SCORE_SCHEMA"), true);
    // R3-L02: invalid side renders as INVALID in Markdown breakdown rather than misleading FAIL.
    const badScoreMdA = renderReport(badScore);
    assert.match(badScoreMdA, /\|\s*INVALID\s*\|\s*PASS\s*\|\s*`invalidScore`\s*\|/);

    const badScoreArmB_A = join(root, "bad-score-b-A");
    const badScoreArmB_B = join(root, "bad-score-b-B");
    writeRun({
      armDir: badScoreArmB_A,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distA,
      acBuildDigestScheme: knownScheme,
    });
    writeRun({
      armDir: badScoreArmB_B,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distB,
      acBuildDigestScheme: knownScheme,
    });
    patchScore(badScoreArmB_B, "r1", (score) => {
      score.outcome = { passed: "false" };
    });
    const badScoreBReport = computeReport({
      armADir: badScoreArmB_A,
      armBDir: badScoreArmB_B,
      strict: true,
    });
    const badScoreMdB = renderReport(badScoreBReport);
    assert.match(badScoreMdB, /\|\s*PASS\s*\|\s*INVALID\s*\|\s*`invalidScore`\s*\|/);

    const qualityA = join(root, "quality-A");
    const qualityB = join(root, "quality-B");
    writeRun({
      armDir: qualityA,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distA,
      acBuildDigestScheme: knownScheme,
    });
    writeRun({
      armDir: qualityB,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distB,
      acBuildDigestScheme: knownScheme,
    });
    patchScore(qualityB, "r1", (score) => {
      score.traceAnalysis = { directDbReadDetected: true };
    });
    const qualityNonStrict = computeReport({
      armADir: qualityA,
      armBDir: qualityB,
      strict: false,
    });
    assert.equal(qualityNonStrict.verdict, "PASS");
    assert.equal(
      qualityNonStrict.warnings.some((warning) => warning.includes("DIRECT_DB_READ_DETECTED")),
      true,
    );
    const qualityStrict = computeReport({
      armADir: qualityA,
      armBDir: qualityB,
      strict: true,
    });
    assert.equal(qualityStrict.verdict, "INCONCLUSIVE");
    assert.equal(qualityStrict.exitCode, 1);
    assert.equal(qualityStrict.incompleteReasons.includes("DATA_QUALITY_VIOLATION"), true);

    // B3-R2 H3: uppercase vs lowercase of the SAME 64-hex build digest must not pass as distinct builds.
    const caseA = join(root, "case-A");
    const caseB = join(root, "case-B");
    writeRun({
      armDir: caseA,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distA.toLowerCase(),
      acBuildDigestScheme: knownScheme,
    });
    writeRun({
      armDir: caseB,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distA.toUpperCase(),
      acBuildDigestScheme: knownScheme,
    });
    const caseRes = computeReport({ armADir: caseA, armBDir: caseB, strict: true });
    assert.equal(caseRes.verdict, "INCONCLUSIVE");
    assert.equal(caseRes.exitCode, 1);
    assert.equal(caseRes.incompleteReasons.includes("SAME_BINARY_BOTH_ARMS"), true);
    assert.equal(caseRes.incompleteReasons.includes("UNPROVEN_DISTINCT_BUILD_DIGESTS"), true);

    // B3-R2 M6: non-boolean Arm B outcome.passed must NOT manufacture oldPassNewFail/FAIL;
    // it yields INCONCLUSIVE while a genuine valid regression still yields FAIL.
    const badBA = join(root, "badB-A");
    const badBB = join(root, "badB-B");
    writeRun({
      armDir: badBA,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distA,
      acBuildDigestScheme: knownScheme,
    });
    writeRun({
      armDir: badBB,
      runId: "r1",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distB,
      acBuildDigestScheme: knownScheme,
    });
    patchScore(badBB, "r1", (score) => {
      score.outcome = { passed: "false" };
    });
    const badBReport = computeReport({ armADir: badBA, armBDir: badBB, strict: true });
    assert.equal(badBReport.oldPassNewFail, 0);
    assert.equal(badBReport.verdict, "INCONCLUSIVE");
    assert.equal(badBReport.exitCode, 1);
    assert.equal(badBReport.incompleteReasons.includes("INVALID_SCORE_SCHEMA"), true);

    // Adding a real boolean regression alongside the invalid score still produces FAIL.
    writeRun({
      armDir: badBA,
      runId: "r2",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: true,
      acBinSha256: distA,
      acBuildDigestScheme: knownScheme,
      repeat: 2,
    });
    writeRun({
      armDir: badBB,
      runId: "r2",
      scenarioId: "S1-STALE-HANDOFF",
      experimentArm: "ac-cli",
      passed: false,
      acBinSha256: distB,
      acBuildDigestScheme: knownScheme,
      repeat: 2,
    });
    const badBWithRealFail = computeReport({ armADir: badBA, armBDir: badBB, strict: true });
    assert.equal(badBWithRealFail.oldPassNewFail, 1);
    assert.equal(badBWithRealFail.verdict, "FAIL");
    assert.equal(badBWithRealFail.exitCode, 1);
  });

  it("keeps Claude SessionStart unbound manifests visible and silent when no manifest exists", (t) => {
    const root = mkdtempSync(join(tmpdir(), "ac-v150-hook-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    const homeDir = join(root, "home");
    mkdirSync(homeDir, { recursive: true });

    const repo = join(root, "with-manifest");
    mkdirSync(repo, { recursive: true });
    runGit(repo, ["init", "-q", "-b", "main"]);
    runGit(repo, ["config", "user.email", "test@example.com"]);
    runGit(repo, ["config", "user.name", "Test User"]);
    writeFileSync(join(repo, "README.md"), "# Repo\n", "utf8");
    runGit(repo, ["add", "README.md"]);
    runGit(repo, ["commit", "-q", "-m", "init"]);
    initProject({ cwd: repo, homeDir });
    runGit(repo, ["add", ".agentcarry/project.toml"]);
    runGit(repo, ["commit", "-q", "-m", "chore: manifest"]);
    runGit(repo, ["checkout", "-q", "-b", "unbound"]);

    const unbound = handleClaudeSessionStartHook(
      { cwd: repo, hook_event_name: "SessionStart", source: "startup" },
      { homeDir },
    );
    assert.equal(unbound.bound, false);
    assert.equal(unbound.protocolOutput.continue, true);
    assert.equal(unbound.protocolOutput.suppressOutput, undefined);
    assert.equal(unbound.protocolOutput.hookSpecificOutput, undefined);
    const systemMessage = unbound.protocolOutput.systemMessage;
    assert.equal(typeof systemMessage, "string");
    assert.equal(systemMessage?.includes("unbound"), true);
    assert.equal(systemMessage?.includes("ac init"), true);

    const noManifestRepo = join(root, "no-manifest");
    mkdirSync(noManifestRepo, { recursive: true });
    runGit(noManifestRepo, ["init", "-q", "-b", "main"]);
    runGit(noManifestRepo, ["config", "user.email", "test@example.com"]);
    runGit(noManifestRepo, ["config", "user.name", "Test User"]);
    writeFileSync(join(noManifestRepo, "README.md"), "# Repo\n", "utf8");
    runGit(noManifestRepo, ["add", "README.md"]);
    runGit(noManifestRepo, ["commit", "-q", "-m", "init"]);

    const silent = handleClaudeSessionStartHook(
      { cwd: noManifestRepo, hook_event_name: "SessionStart", source: "startup" },
      { homeDir },
    );
    assert.equal(silent.bound, false);
    assert.equal(silent.protocolOutput.continue, true);
    assert.equal(silent.protocolOutput.suppressOutput, true);
    assert.equal(silent.protocolOutput.systemMessage, undefined);
    assert.equal(silent.protocolOutput.hookSpecificOutput, undefined);
  });
});
