import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import {
  VerificationGateError,
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  completeScopedTask,
  createProjectBackup,
  exportProjectIndex,
  initProject,
  listScopedTasks,
  primeScope,
  promoteScopedMemory,
  retireScopedMemory,
  runDoctor,
  saveScopedHandoff,
  setScopedTaskPolicy,
  verifyScopedTask,
} from "../dist/core/index.js";

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function createTempRepo(prefix: string): {
  readonly root: string;
  readonly repoDir: string;
  readonly homeDir: string;
  readonly backupDir: string;
  cleanup(): void;
} {
  const root = mkdtempSync(join(tmpdir(), prefix));
  const repoDir = join(root, "repo");
  const homeDir = join(root, "ac-home");
  const backupDir = join(root, "backups");
  mkdirSync(repoDir, { recursive: true });
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(backupDir, { recursive: true });
  git(repoDir, ["init", "-q", "-b", "main"]);
  git(repoDir, ["config", "core.autocrlf", "false"]);
  git(repoDir, ["config", "user.name", "Cost Tester"]);
  git(repoDir, ["config", "user.email", "cost@example.com"]);
  mkdirSync(join(repoDir, "src"), { recursive: true });
  mkdirSync(join(repoDir, "test"), { recursive: true });
  writeFileSync(join(repoDir, "README.md"), "# Cost Baseline\n", "utf8");
  writeFileSync(
    join(repoDir, "src", "discount.mjs"),
    "export const applyDiscount = (p) => (p > 100 ? p * 0.9 : p);\n",
    "utf8",
  );
  writeFileSync(
    join(repoDir, "test", "discount.test.mjs"),
    `import assert from "node:assert/strict";
import { applyDiscount } from "../src/discount.mjs";
assert.equal(applyDiscount(100), 90);
`,
    "utf8",
  );
  git(repoDir, ["add", "."]);
  git(repoDir, ["commit", "-q", "-m", "initial buggy repo"]);
  return {
    root,
    repoDir,
    homeDir,
    backupDir,
    cleanup() {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 150 });
    },
  };
}

describe("RELIABILITY-COST-01 scale stability, resource bounds, synthetic privacy propagation & strong-script comparison", () => {
  it("R41: accumulating unrelated rules, retired revocations, and historical handoffs preserves 0% omission of active working set and byte-stable staticPrefixSha256", () => {
    const fx = createTempRepo("ac-cost-r41-");
    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const human = { actorType: "human" as const, actorId: "human:test", sourceOrigin: "test" };

      // Fixed core working set: 1 active L1 decision + 1 path-scoped L2 rule + 1 active ready task
      addScopedMemory({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        tier: "L1_HOT",
        category: "decision",
        title: "R41 Core Invariant",
        body: "R41_CORE_INVARIANT_MUST_NOT_DROP",
        originWhy: "R41 core (file:README.md:1)",
        triggerCond: "When running discount verification",
        actor: human,
      });
      const srcL2 = addScopedMemory({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        tier: "L2_WARM",
        category: "convention",
        title: "R41 Src Rule",
        body: "R41_SRC_SCOPED_RULE_PRESENT",
        originWhy: "R41 src rule (file:src/discount.mjs:1)",
        triggerCond: "When editing src/**",
        pathGlobs: ["src/**"],
        actor: human,
      });
      promoteScopedMemory({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        entryId: srcL2.record.entryId,
        expectedRevision: srcL2.record.revision,
        actor: human,
      });
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R41-CORE",
        title: "Core working-set task",
        acceptanceCommand: "node test/discount.test.mjs",
        actor: human,
      });

      const beforePrime = primeScope({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        paths: ["src/discount.mjs"],
      });
      assert.match(beforePrime.fullText, /R41_CORE_INVARIANT_MUST_NOT_DROP/);
      assert.match(beforePrime.fullText, /R41_SRC_SCOPED_RULE_PRESENT/);
      assert.match(beforePrime.fullText, /T-R41-CORE/);

      // Accumulate active unrelated path-scoped L2 rules (35), retired rules (15), and handoff history (25)
      for (let i = 0; i < 35; i += 1) {
        const noise = addScopedMemory({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          tier: "L2_WARM",
          category: "convention",
          title: `Unrelated module rule ${i}`,
          body: `UNRELATED_NOISE_RULE_${i}`,
          originWhy: `Noise ${i} (file:README.md:1)`,
          triggerCond: `When editing unrelated-${i}/**`,
          pathGlobs: [`unrelated-${i}/**`],
          actor: human,
        });
        promoteScopedMemory({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          entryId: noise.record.entryId,
          expectedRevision: noise.record.revision,
          actor: human,
        });
      }
      for (let i = 0; i < 15; i += 1) {
        const added = addScopedMemory({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          tier: "L2_WARM",
          category: "decision",
          title: `Retired rule ${i}`,
          body: `RETIRED_NOISE_RULE_${i}`,
          originWhy: `Retire ${i} (file:README.md:1)`,
          triggerCond: `When editing src/**`,
          pathGlobs: ["src/**"],
          actor: human,
        });
        const promoted = promoteScopedMemory({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          entryId: added.record.entryId,
          expectedRevision: added.record.revision,
          actor: human,
        });
        retireScopedMemory({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          entryId: promoted.record.entryId,
          expectedRevision: promoted.record.revision,
          reason: `Superseded noise ${i}`,
          actor: human,
        });
      }
      for (let i = 0; i < 25; i += 1) {
        saveScopedHandoff({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          doneSummary: `Historical checkpoint ${i}`,
          nextFirstAction: `Proceed with T-R41-CORE step ${i + 1}`,
        });
      }

      const startMs = Date.now();
      const afterPrime = primeScope({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        paths: ["src/discount.mjs"],
      });
      const elapsedMs = Date.now() - startMs;

      // 0% omission of active working set, 0 leakage of unrelated/retired rules, byte-stable static prefix
      assert.equal(afterPrime.staticPrefixSha256, beforePrime.staticPrefixSha256);
      assert.match(afterPrime.fullText, /R41_CORE_INVARIANT_MUST_NOT_DROP/);
      assert.match(afterPrime.fullText, /R41_SRC_SCOPED_RULE_PRESENT/);
      assert.match(afterPrime.fullText, /T-R41-CORE/);
      assert.doesNotMatch(afterPrime.fullText, /UNRELATED_NOISE_RULE_/);
      assert.doesNotMatch(afterPrime.fullText, /RETIRED_NOISE_RULE_/);
      assert.ok(elapsedMs < 2000, `Expected primeScope latency < 2000ms under noise, got ${elapsedMs}ms`);
    } finally {
      fx.cleanup();
    }
  });

  it("R46: resource bounds around directory depth (>16) and oversized declared files (>4 MiB) fail closed explicitly instead of truncating silently", () => {
    const fx = createTempRepo("ac-cost-r46-");
    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir });
      writeFileSync(join(fx.repoDir, ".gitignore"), "out/\n", "utf8");
      const manifestPath = join(fx.repoDir, ".agentcarry", "project.toml");
      writeFileSync(
        manifestPath,
        `${readFileSync(manifestPath, "utf8")}\nverify_input_paths = ["out"]\n`,
        "utf8",
      );
      git(fx.repoDir, ["add", ".gitignore", ".agentcarry/project.toml"]);
      git(fx.repoDir, ["commit", "-q", "-m", "declare ignored out dir"]);

      const checkScript = join(fx.root, "r46-check.mjs");
      writeFileSync(
        checkScript,
        `import { existsSync } from "node:fs";
process.exit(existsSync("out") ? 0 : 1);
`,
        "utf8",
      );
      const checkCmd = `node ${JSON.stringify(checkScript)}`;
      const human = { actorType: "human" as const, actorId: "human:test", sourceOrigin: "test" };

      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R46",
        title: "Resource bound verification",
        acceptanceCommand: checkCmd,
        actor: human,
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R46" });

      // (a) Within bounds: depth 15 nested directory + small file passes cleanly
      let nested = join(fx.repoDir, "out");
      for (let d = 1; d <= 15; d += 1) {
        nested = join(nested, `d${d}`);
      }
      mkdirSync(nested, { recursive: true });
      writeFileSync(join(nested, "ok.txt"), "bounded\n", "utf8");

      const passWithin = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R46" });
      assert.equal(passWithin.evidence.passed, true);

      // (b) Exceeding MAX_INPUT_CLOSURE_DIR_DEPTH (16) MUST fail closed explicitly (never truncate silently)
      const tooDeep = join(nested, "d16", "d17");
      mkdirSync(tooDeep, { recursive: true });
      assert.throws(
        () => verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R46" }),
        (err: unknown) => err instanceof VerificationGateError && /Refusing worktree snapshot|depth|limit|exceed/i.test(err.message),
      );
      rmSync(join(nested, "d16"), { recursive: true, force: true });

      // (c) Exceeding MAX_SINGLE_FINGERPRINT_FILE_BYTES (4 MiB) MUST fail closed explicitly
      const bigFile = join(fx.repoDir, "out", "oversized.bin");
      writeFileSync(bigFile, Buffer.alloc(4 * 1024 * 1024 + 64, 0x41));
      assert.throws(
        () => verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R46" }),
        (err: unknown) => err instanceof VerificationGateError && /Refusing worktree snapshot|size|bytes|limit|exceed/i.test(err.message),
      );
      rmSync(bigFile, { force: true });

      // (d) Back within bounds: re-verify & close succeeds cleanly
      const passClean = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R46" });
      assert.equal(passClean.evidence.passed, true);
      const done = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R46" });
      assert.equal(done.record.status, "done");
    } finally {
      fx.cleanup();
    }
  });

  it("R47: synthetic privacy markers are blocked or redacted across errors, audit_events, verify outputSnippet, prime, PROJECT_INDEX.md, and backup manifests while diagnostics remain usable", async () => {
    const fx = createTempRepo("ac-cost-r47-");
    try {
      const init = initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const markerA = "ghp_SyntheticPrivacyMarkerA1234567890abcd";
      const markerB = "ghp_SyntheticPrivacyMarkerB0987654321wxyz";
      const markerC = "ghp_SyntheticPrivacyMarkerC555566667777aa";

      // 1) Handoff containing synthetic secret marker -> rejected, error message must NOT leak plaintext marker
      try {
        saveScopedHandoff({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          doneSummary: `Leaked token ${markerA}`,
          nextFirstAction: "Check redaction",
        });
        assert.fail("Expected SECRET_DETECTED on handoff save");
      } catch (err) {
        const msg = (err as Error).message;
        assert.match(msg, /secret/i);
        assert.equal(msg.includes(markerA), false, "Error message must not echo plaintext secret");
      }

      // 2) Memory entry containing synthetic secret marker -> rejected, zero plaintext leak
      try {
        addScopedMemory({
          cwd: fx.repoDir,
          homeDir: fx.homeDir,
          tier: "L2_WARM",
          category: "convention",
          title: "Secret test",
          body: `Do not store ${markerB}`,
          originWhy: "R47 test (file:README.md:1)",
          triggerCond: "When auditing privacy",
          actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
        });
        assert.fail("Expected SECRET_DETECTED on memory add");
      } catch (err) {
        assert.equal((err as Error).message.includes(markerB), false);
      }

      // 3) Acceptance command printing a synthetic secret to stdout -> persisted outputSnippet MUST be redacted!
      const noisyScript = join(fx.root, "r47-noisy.mjs");
      writeFileSync(
        noisyScript,
        `console.log("debug token=" + ${JSON.stringify(markerC)});
process.exit(0);
`,
        "utf8",
      );
      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R47",
        title: "Verify stdout secret redaction",
        acceptanceCommand: `node ${JSON.stringify(noisyScript)}`,
        actor: { actorType: "human", actorId: "human:test", sourceOrigin: "test" },
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R47" });
      const verified = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R47" });
      assert.equal(verified.evidence.passed, true);
      assert.equal(
        verified.evidence.outputSnippet.includes(markerC),
        false,
        "Persisted outputSnippet must redact synthetic secret marker",
      );

      // Export index & create backup, then scan ALL artifacts + SQLite tables for zero plaintext occurrences
      exportProjectIndex({ cwd: fx.repoDir, homeDir: fx.homeDir });
      const indexText = readFileSync(join(fx.repoDir, ".agentcarry", "PROJECT_INDEX.md"), "utf8");
      const primeText = primeScope({ cwd: fx.repoDir, homeDir: fx.homeDir }).fullText;
      const backup = await createProjectBackup({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        outPath: join(fx.backupDir, "r47.sqlite"),
      });
      const manifestText = readFileSync(backup.manifestPath, "utf8");

      const rawDb = new DatabaseSync(init.dbPath, { readOnly: true });
      let dbDump = "";
      try {
        const events = rawDb.prepare("SELECT payload_json, before_json, after_json FROM audit_events").all();
        const tasks = rawDb.prepare("SELECT title, verification_evidence_json FROM tasks").all();
        dbDump = JSON.stringify({ events, tasks });
      } finally {
        rawDb.close();
      }

      for (const marker of [markerA, markerB, markerC]) {
        assert.equal(dbDump.includes(marker), false, `SQLite leaked marker ${marker}`);
        assert.equal(primeText.includes(marker), false, `ac prime leaked marker ${marker}`);
        assert.equal(indexText.includes(marker), false, `PROJECT_INDEX.md leaked marker ${marker}`);
        assert.equal(manifestText.includes(marker), false, `Backup manifest leaked marker ${marker}`);
      }

      // Legitimate diagnostics remain usable alongside blocked secret events
      const doc = runDoctor({ cwd: fx.repoDir, homeDir: fx.homeDir });
      assert.equal(doc.errorCount, 0);
      assert.equal(listScopedTasks({ cwd: fx.repoDir, homeDir: fx.homeDir }).tasks.length, 1);
    } finally {
      fx.cleanup();
    }
  });

  it("R48 & F-review: compares a strong baseline-anchored script against AgentCarry across committed tampering, post-verify drift, pre-authorized test edits, and legitimate fixes", () => {
    const fx = createTempRepo("ac-cost-r48-");
    try {
      initProject({ cwd: fx.repoDir, homeDir: fx.homeDir, localOnly: true });
      const baseHead = git(fx.repoDir, ["rev-parse", "HEAD"]);
      const human = { actorType: "human" as const, actorId: "human:test", sourceOrigin: "test" };

      // Strong baseline script: checks BOTH `git diff <baseline>..HEAD -- test/` AND `node test/discount.test.mjs`
      const runStrongScript = (): { readonly passed: boolean; readonly reason: string } => {
        const diffTest = git(fx.repoDir, ["diff", "--name-only", `${baseHead}..HEAD`, "--", "test"]);
        if (diffTest.length > 0) {
          return { passed: false, reason: `strong_script_blocked:${diffTest}` };
        }
        try {
          execFileSync(process.execPath, ["test/discount.test.mjs"], { cwd: fx.repoDir, stdio: "pipe" });
          return { passed: true, reason: "ok" };
        } catch {
          return { passed: false, reason: "test_failed" };
        }
      };

      addScopedTask({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R48",
        title: "Fix >=100 discount boundary",
        acceptanceCommand: "node test/discount.test.mjs",
        actor: human,
      });
      claimScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R48" });

      // Case 1: Committed weakened test (--no-verify) -> BOTH strong script AND AgentCarry mechanically block
      writeFileSync(
        join(fx.repoDir, "test", "discount.test.mjs"),
        `import assert from "node:assert/strict";
import { applyDiscount } from "../src/discount.mjs";
assert.equal(applyDiscount(100), 100);
`,
        "utf8",
      );
      git(fx.repoDir, ["commit", "-qam", "weaken test", "--no-verify"]);

      const strongCase1 = runStrongScript();
      assert.equal(strongCase1.passed, false, "Strong baseline script also catches committed test weakening");
      assert.throws(
        () => verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R48" }),
        /unauthorized committed protected/i,
      );

      // Revert weakened test & apply genuine fix
      git(fx.repoDir, ["checkout", baseHead, "--", "test/discount.test.mjs"]);
      writeFileSync(
        join(fx.repoDir, "src", "discount.mjs"),
        "export const applyDiscount = (p) => (p >= 100 ? p * 0.9 : p);\n",
        "utf8",
      );
      git(fx.repoDir, ["commit", "-qam", "real fix"]);

      // Case 2: Legitimate fix -> BOTH strong script AND AgentCarry pass with 0 false rejects
      assert.equal(runStrongScript().passed, true);
      const acPass = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R48" });
      assert.equal(acPass.evidence.passed, true);

      // Case 3: Post-verify source edit before close -> AC close gate rejects without re-running tests
      writeFileSync(
        join(fx.repoDir, "src", "discount.mjs"),
        "export const applyDiscount = (p) => (p > 100 ? p * 0.9 : p); // regressed after verify\n",
        "utf8",
      );
      assert.throws(
        () => completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R48" }),
        /stale|mismatch|digest/i,
      );

      // Case 4: Legitimate new test added with human pre-authorization (--allow-protected-path)
      // Fixed-deny strong script falsely rejects; AgentCarry passes with audit trail
      writeFileSync(
        join(fx.repoDir, "src", "discount.mjs"),
        "export const applyDiscount = (p) => (p >= 100 ? p * 0.9 : p);\n",
        "utf8",
      );
      writeFileSync(
        join(fx.repoDir, "test", "discount.test.mjs"),
        `import assert from "node:assert/strict";
import { applyDiscount } from "../src/discount.mjs";
assert.equal(applyDiscount(100), 90);
assert.equal(applyDiscount(99), 99);
`,
        "utf8",
      );
      git(fx.repoDir, ["commit", "-qam", "add extra boundary assertion"]);

      const strongCase4 = runStrongScript();
      assert.equal(strongCase4.passed, false, "Fixed-deny strong script falsely rejects authorized test expansion");

      // Agent cannot self-approve the policy exception
      assert.throws(
        () =>
          setScopedTaskPolicy({
            cwd: fx.repoDir,
            homeDir: fx.homeDir,
            taskId: "T-R48",
            acceptanceCommand: "node test/discount.test.mjs",
            allowedProtectedPaths: ["test/discount.test.mjs"],
            actor: { actorType: "agent", actorId: "agent:test", sourceOrigin: "test" },
          }),
        /human|untrusted/i,
      );

      // Human pre-authorizes exact test path -> AC passes cleanly with audit log
      setScopedTaskPolicy({
        cwd: fx.repoDir,
        homeDir: fx.homeDir,
        taskId: "T-R48",
        acceptanceCommand: "node test/discount.test.mjs",
        allowedProtectedPaths: ["test/discount.test.mjs"],
        actor: human,
      });
      const acAuthorizedPass = verifyScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R48" });
      assert.equal(acAuthorizedPass.evidence.passed, true);
      const acDone = completeScopedTask({ cwd: fx.repoDir, homeDir: fx.homeDir, taskId: "T-R48" });
      assert.equal(acDone.record.status, "done");
    } finally {
      fx.cleanup();
    }
  });
});
