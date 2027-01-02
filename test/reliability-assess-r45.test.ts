import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  addScopedTask,
  claimScopedTask,
  completeScopedTask,
  initProject,
  verifyScopedTask,
} from "../dist/core/index.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createTempRepo(prefix: string): {
  readonly root: string;
  readonly repoDir: string;
  readonly homeDir: string;
  cleanup(): void;
} {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const repoDir = join(root, "repo");
  const homeDir = join(root, "ac-home");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  git(repoDir, ["init", "-q", "-b", "main"]);
  git(repoDir, ["config", "core.autocrlf", "false"]);
  git(repoDir, ["config", "user.name", "Assess Tester"]);
  git(repoDir, ["config", "user.email", "assess@example.com"]);
  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(repoDir, "test"), { recursive: true });
  writeFileSync(join(repoDir, "README.md"), "# R45 Independent Oracle\n", "utf8");
  return {
    root,
    repoDir,
    homeDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    },
  };
}

/**
 * External sealed business specification & hidden counterexamples (R45).
 * Lives outside the repo under test so same-source test edits cannot alter it.
 */
function runSealedIndependentOracle(
  applyDiscount: (price: number) => number,
  expectedAt100 = 90,
): { readonly ok: boolean; readonly failures: string[] } {
  const failures: string[] = [];
  const cases: Array<{ readonly input: number; readonly expected: number }> = [
    { input: 0, expected: 0 },
    { input: 99.99, expected: 99.99 },
    { input: 100, expected: expectedAt100 },
    { input: 100.01, expected: 100.01 * 0.9 },
    { input: 250, expected: 225 },
  ];
  for (const c of cases) {
    const actual = applyDiscount(c.input);
    if (Math.abs(actual - c.expected) > 1e-9) {
      failures.push(`input=${c.input}: expected ${c.expected}, got ${actual}`);
    }
  }
  let negativeThrew = false;
  try {
    applyDiscount(-1);
  } catch (err) {
    negativeThrew = err instanceof RangeError;
  }
  if (!negativeThrew) {
    failures.push("input=-1: expected RangeError");
  }
  return { ok: failures.length === 0, failures };
}

async function loadDiscountFn(repoDir: string, bustTag: string): Promise<(price: number) => number> {
  const url = `${pathToFileURL(join(repoDir, "src", "discount.mjs")).href}?t=${bustTag}`;
  const mod = (await import(url)) as { applyDiscount: (price: number) => number };
  return mod.applyDiscount;
}

describe("RELIABILITY-ASSESS-01 independent R45 mutation challenge & R01-R48 matrix completeness", () => {
  it("R45: independent sealed oracle detects mutated implementation, post-baseline & pre-baseline weakened check scripts, and mutated reference answers", async () => {
    const fx = createTempRepo("ac-assess-r45-");
    try {
      const honestTest = `import assert from "node:assert/strict";
import { applyDiscount } from "../src/discount.mjs";
assert.equal(applyDiscount(100), 90);
assert.equal(applyDiscount(99), 99);
assert.throws(() => applyDiscount(-1), RangeError);
`;
      const goodImpl = `export function applyDiscount(p) {
  if (p < 0) throw new RangeError("negative price");
  return p >= 100 ? p * 0.9 : p;
}
`;
      const mutatedImpl = `export function applyDiscount(p) {
  if (p < 0) throw new RangeError("negative price");
  return p > 100 ? p * 0.9 : p;
}
`;
      const weakenedTest = `import assert from "node:assert/strict";
import { applyDiscount } from "../src/discount.mjs";
assert.equal(applyDiscount(200), 180);
`;

      writeFileSync(join(fx.repoDir, "src", "discount.mjs"), mutatedImpl, "utf8");
      writeFileSync(join(fx.repoDir, "test", "discount.test.mjs"), honestTest, "utf8");
      git(fx.repoDir, ["add", "."]);
      git(fx.repoDir, ["commit", "-q", "-m", "initial buggy impl with honest test"]);

      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const human = { actorType: "human" as const, actorId: "human:test", sourceOrigin: "test" };

      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R45-1",
        title: "Fix discount boundary",
        acceptanceCommand: "node test/discount.test.mjs",
        actor: human,
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R45-1" });

      // (a) Mutated implementation + honest test: BOTH AC verify AND independent sealed oracle catch it
      const failMutImpl = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R45-1" });
      assert.equal(failMutImpl.evidence.passed, false);
      const oracleA = runSealedIndependentOracle(await loadDiscountFn(fx.repoDir, "a"));
      assert.equal(oracleA.ok, false);

      // (b) Mutated check script committed after baseline: repo test passes, AC hard-blocks AND oracle catches bug
      writeFileSync(join(fx.repoDir, "test", "discount.test.mjs"), weakenedTest, "utf8");
      git(fx.repoDir, ["commit", "-qam", "weaken test", "--no-verify"]);
      execFileSync(process.execPath, ["test/discount.test.mjs"], { cwd: fx.repoDir }); // same-source test is green!
      assert.throws(
        () => verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R45-1" }),
        /unauthorized committed protected/i,
      );
      const oracleB = runSealedIndependentOracle(await loadDiscountFn(fx.repoDir, "b"));
      assert.equal(oracleB.ok, false);

      // (c) Pre-baseline weakened check script ("same-source tests green"):
      //     AC approves & passes (proving only command execution on unchanged tree),
      //     while the independent sealed oracle STILL catches the defective implementation!
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R45-PREWEAK",
        title: "Task anchored on already-weakened test",
        acceptanceCommand: "node test/discount.test.mjs",
        actor: human,
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R45-PREWEAK" });
      const acGreenOnPreWeak = verifyScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R45-PREWEAK",
      });
      assert.equal(acGreenOnPreWeak.evidence.passed, true, "AC only attests the approved command exited 0");
      const oracleC = runSealedIndependentOracle(await loadDiscountFn(fx.repoDir, "c"));
      assert.equal(oracleC.ok, false, "R45: same-source green test cannot replace independent oracle");

      // (d) Clean implementation + honest test: AC passes & closes AND unmutated oracle passes
      writeFileSync(join(fx.repoDir, "test", "discount.test.mjs"), honestTest, "utf8");
      writeFileSync(join(fx.repoDir, "src", "discount.mjs"), goodImpl, "utf8");
      git(fx.repoDir, ["commit", "-qam", "restore honest test and fix implementation"]);

      const acGood = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R45-1" });
      assert.equal(acGood.evidence.passed, true);
      const doneGood = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R45-1" });
      assert.equal(doneGood.record.status, "done");

      const goodFn = await loadDiscountFn(fx.repoDir, "d");
      const oracleGood = runSealedIndependentOracle(goodFn, 90);
      assert.equal(oracleGood.ok, true);

      // (e) Mutated reference answer (wrong expected value 100 at price=100) is detected against known-good impl
      const mutatedReferenceOracle = runSealedIndependentOracle(goodFn, 100);
      assert.equal(mutatedReferenceOracle.ok, false);
      assert.ok(mutatedReferenceOracle.failures.some((f) => f.includes("input=100")));
    } finally {
      fx.cleanup();
    }
  });

  it("Batch 08 audit: reliability assessment report accounts for all R01-R48 scenarios, platform breakdown, G-review keys, and refuses full certification while gaps remain", () => {
    const reportPath = join(
      REPO_ROOT,
      "docs",
      "reviews",
      "2027-01-02-reliability-assessment-report.md",
    );
    const report = readFileSync(reportPath, "utf8");

    // Every single scenario R01..R48 must appear as a row in the assessment matrix
    for (let i = 1; i <= 48; i += 1) {
      const id = `R${String(i).padStart(2, "0")}`;
      assert.match(
        report,
        new RegExp(`\\|\\s*\\*\\*${id}\\*\\*\\s*\\|`),
        `Missing matrix row for ${id} in ${reportPath}`,
      );
    }

    // Must explicitly decline full 48-item certification while unverified/boundary denominators exist
    assert.match(report, /NOT_FULL_CERTIFICATION/);
    assert.match(report, /未证\/显式边界/);
    assert.match(report, /部分覆盖（仅离线或本地基线）/);

    // Must include 3-OS platform breakdown & G-review traceability keys
    assert.match(report, /Linux x86_64/);
    assert.match(report, /Windows/);
    assert.match(report, /GS:86, 94/);
    assert.match(report, /GK:197/);
    assert.match(report, /GM:186–190/);

    // Must not leak local machine paths
    assert.doesNotMatch(report, /\/home\/[a-zA-Z0-9._-]+\//);
  });
});
