import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { runCli, type CliIo } from "../dist/cli/index.js";
import { collectChangedWorktreePaths } from "../dist/core/scope/git-scope.js";
import {
  AgentCarryStore,
  CORE_MIGRATIONS,
  DYNAMIC_BOUNDARY_MARKER,
  PathGlobValidationError,
  SCHEMA_VERSION,
  StoreError,
  TRUST_BOUNDARY_NOTICE,
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  compilePrimeContext,
  completeScopedTask,
  computeBestGlobMatchSpecificity,
  generateProvenanceTrailer,
  importRulesToMemory,
  initProject,
  inspectProvenanceLog,
  matchPathGlob,
  normalizePathGlobs,
  openNodeSqliteAdapter,
  primeScope,
  promoteScopedMemory,
  quarantineScopedMemory,
  runMigrations,
  suspendScopedTask,
  validateAcceptanceCommand,
  verifyScopedTask,
  type ActorContext,
} from "../dist/core/index.js";
import { createAgentCarryMcpServer } from "../dist/mcp/index.js";
import { SecurityGateError } from "../dist/security/index.js";

const HUMAN_ACTOR: ActorContext = {
  actorType: "human",
  actorId: "human:eco01",
  sourceOrigin: "cli:human-approved",
};

const AGENT_ACTOR: ActorContext = {
  actorType: "agent",
  actorId: "agent:eco01",
  sourceOrigin: "mcp:stdio",
};

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "ECO01 Tester"]);
  runGit(repoDir, ["config", "user.email", "eco01@example.local"]);
  writeFileSync(
    join(repoDir, "pass.test.mjs"),
    'import test from "node:test"; import assert from "node:assert/strict"; test("ok", () => assert.equal(1 + 1, 2));\n',
    "utf8",
  );
  writeFileSync(
    join(repoDir, "fail-check.mjs"),
    'import assert from "node:assert/strict"; assert.equal(1, 2);\n',
    "utf8",
  );
  mkdirSync(join(repoDir, "src", "security"), { recursive: true });
  mkdirSync(join(repoDir, "src", "cli"), { recursive: true });
  writeFileSync(join(repoDir, "src", "security", "auth.ts"), "export const auth = 1;\n", "utf8");
  writeFileSync(join(repoDir, "src", "cli", "main.ts"), "export const main = 1;\n", "utf8");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-q", "-m", "chore: bootstrap eco01 repo"]);
}

function captureCli(
  argv: readonly string[],
  confirmHumanApproval?: CliIo["confirmHumanApproval"],
): { readonly exitCode: number; readonly stdout: string; readonly stderr: string } {
  let stdout = "";
  let stderr = "";
  const exitCode = runCli(argv, {
    stdout: (t) => {
      stdout += t;
    },
    stderr: (t) => {
      stderr += t;
    },
    ...(confirmHumanApproval ? { confirmHumanApproval } : {}),
  });
  return { exitCode, stdout, stderr };
}

describe("v1.1 [ECO-01]: path-scoped L2 rules & commit provenance trailers", () => {
  it("enforces linear-time glob matching, rejects catch-all/invalid patterns without echoing secrets, and ranks specificity", () => {
    assert.deepEqual(normalizePathGlobs(["src/security/**", "src/cli/*.ts"]), [
      "src/cli/*.ts",
      "src/security/**",
    ]);

    // Rejects catch-all globs that would bypass DEC-06 L1 zero-sum budgets
    for (const bad of [
      "**",
      "*",
      "**/*",
      "*/*",
      "a**b/foo.ts",
      "../escape.ts",
      "/etc/passwd",
      "C:/windows/foo",
      "src\\win\\path.ts",
      "src//double.ts",
      "src/{a,b}.ts",
      "!src/a.ts",
      "src/[a-z].ts",
      "src/trailing/",
      "src/with space.ts",
    ]) {
      assert.throws(() => normalizePathGlobs([bad]), PathGlobValidationError);
    }

    // Error message must never echo raw glob string (prevents secret leak into error logs)
    const fakeSecretGlob = "sk-proj-1234567890abcdef1234567890abcdef/bad space";
    assert.throws(
      () => normalizePathGlobs([fakeSecretGlob]),
      (err: unknown) =>
        err instanceof PathGlobValidationError && !err.message.includes("sk-proj-1234567890"),
    );

    // Adversarial multi-star pattern runs in <20ms (strict O(P*T) DP, zero backtracking)
    const start = performance.now();
    const matched = matchPathGlob(
      "src/**/**/**/**/**/a*a*a*b",
      "src/x/y/z/w/v/u/t/s/r/q/p/o/n/m/aaaaaaaaaaaaaaaaaaaaaaaaac",
    );
    const elapsedMs = performance.now() - start;
    assert.equal(matched, false);
    assert.ok(elapsedMs < 50, `Expected linear glob match <50ms, got ${elapsedMs.toFixed(2)}ms`);

    // Specificity ranking: exact file (3 literal segments) > subdir glob (2) > root glob (1)
    assert.equal(
      computeBestGlobMatchSpecificity(["src/security/auth.ts"], ["src/security/auth.ts"]),
      3,
    );
    assert.equal(
      computeBestGlobMatchSpecificity(["src/security/**"], ["src/security/auth.ts"]),
      2,
    );
    assert.equal(computeBestGlobMatchSpecificity(["src/**"], ["src/security/auth.ts"]), 1);
  });

  it("upgrades v5 DB cleanly to v6 preserving v5 content_hash, protects scoped L2 via DB triggers, and tolerates read-only v5 DBs", () => {
    const root = createTempDir("agentcarry-eco01-v6-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const initRes = initProject({ cwd: repoDir, homeDir, slug: "eco-v6" });

      // Simulate an unmigrated v5 database on a separate DB path
      const v5DbPath = join(root, "legacy-v5.db");
      const v5Db = openNodeSqliteAdapter(v5DbPath);
      try {
        const res = runMigrations(
          v5Db,
          CORE_MIGRATIONS.filter((m) => m.version <= 5),
        );
        assert.deepEqual(res.appliedVersions, [1, 2, 3, 4, 5]);
        const v5Store = new AgentCarryStore(v5Db);
        v5Store.registerProject({
          projectId: "proj_v5",
          slug: "v5-proj",
          canonicalRootPath: repoDir,
          actor: HUMAN_ACTOR,
        });
        v5Store.registerScope({
          scopeId: "scope_v5",
          projectId: "proj_v5",
          cloneInstanceId: "clone_v5",
          worktreeInstanceId: "wt_v5",
          cloneRootPath: repoDir,
          worktreePath: repoDir,
          gitRef: "refs/heads/main",
          actor: HUMAN_ACTOR,
        });
        // Insert a v5 proposed L1 row (without path_globs_json column)
        const now = new Date().toISOString();
        v5Db.run(
          `INSERT INTO memory_entries (
            entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
            origin_why, evidence_anchors_json, trigger_cond, trust_level, source_origin,
            state, quarantine_reason, superseded_by_entry_id, token_count,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES (
            'mem_v5_prop', 'local-default', 'proj_v5', 'scope_v5', 'L1_HOT', 'convention',
            'Legacy L1 Rule', 'Keep static prefix stable.', 'From task (task:T-V5)',
            '[{"kind":"task","raw":"task:T-V5","value":"T-V5"}]', 'When editing src/core/prime/compiler.ts', 'L2_AGENT_DERIVED',
            'mcp:stdio', 'proposed', NULL, NULL, 12, 1, 5, 'v5_hash_keep', ?, ?
          )`,
          [now, now],
        );

        // Read-only query on unmigrated v5 DB must not crash
        const roDb = openNodeSqliteAdapter(v5DbPath, { readOnly: true });
        try {
          const roStore = new AgentCarryStore(roDb);
          assert.deepEqual(roStore.listActiveScopedL2Memories("proj_v5"), []);
          const existingV5 = roStore.getMemoryEntry("proj_v5", "mem_v5_prop");
          assert.ok(existingV5);
          assert.deepEqual(existingV5.pathGlobs, []);
        } finally {
          roDb.close();
        }

        // Upgrade to v6 and promote using the original v5 contentHash
        const v6Up = runMigrations(v5Db);
        assert.deepEqual(v6Up.appliedVersions, [6, 7, 8, 9, 10]);
        assert.equal(v6Up.currentVersion, SCHEMA_VERSION);
        const promotedV5 = v5Store.promoteMemoryEntry({
          projectId: "proj_v5",
          scopeId: "scope_v5",
          entryId: "mem_v5_prop",
          expectedRevision: 1,
          expectedContentHash: "v5_hash_keep",
          actor: HUMAN_ACTOR,
        });
        assert.equal(promotedV5.record.tier, "L1_HOT");
        assert.equal(promotedV5.record.state, "active");
        assert.equal(promotedV5.record.schemaVersion, SCHEMA_VERSION);
      } finally {
        v5Db.close();
      }

      // Verify v6 DB triggers block legacy v1.0.1 write protocol from corrupting scoped L2 rules
      const created = addScopedMemory({
        cwd: repoDir,
        homeDir,
        tier: "L2_WARM",
        category: "convention",
        title: "Auth boundary rule",
        body: "Always validate JWT issuer in src/security.",
        originWhy: "Security audit (file:src/security/auth.ts:1)",
        triggerCond: "When editing src/security",
        pathGlobs: ["src/security/**"],
        actor: HUMAN_ACTOR,
      });
      // Even human creation with pathGlobs must enter `proposed`
      assert.equal(created.record.state, "proposed");

      const promoted = promoteScopedMemory({
        cwd: repoDir,
        homeDir,
        entryId: created.record.entryId,
        expectedRevision: created.record.revision,
        expectedContentHash: created.record.contentHash,
        actor: HUMAN_ACTOR,
      });
      assert.equal(promoted.record.tier, "L2_WARM");
      assert.equal(promoted.record.state, "active");
      assert.equal(promoted.record.trustLevel, "L4_HUMAN_VERIFIED");

      const db = openNodeSqliteAdapter(initRes.dbPath);
      try {
        // Trigger 1: legacy client attempting to promote scoped L2 into L1_HOT is aborted by SQLite
        assert.throws(
          () => {
            db.run(
              "UPDATE memory_entries SET tier = 'L1_HOT' WHERE entry_id = ?",
              [promoted.record.entryId],
            );
          },
          /scoped memory rules must remain L2_WARM/,
        );

        // Trigger 2 (real v1.0.1 SQL shape): legacy quarantine UPDATE does NOT touch schema_version
        // or human_seal; must still be aborted by SQLite trigger while row & content_hash stay intact.
        const beforeRow = db.get<{ state: string; content_hash: string }>(
          "SELECT state, content_hash FROM memory_entries WHERE entry_id = ?",
          [promoted.record.entryId],
        );
        assert.throws(
          () => {
            db.run(
              "UPDATE memory_entries SET state = 'quarantined', quarantine_reason = 'legacy', revision = revision + 1 WHERE entry_id = ?",
              [promoted.record.entryId],
            );
          },
          /legacy client cannot quarantine L4 scoped L2 rule/,
        );
        const afterRow = db.get<{ state: string; content_hash: string }>(
          "SELECT state, content_hash FROM memory_entries WHERE entry_id = ?",
          [promoted.record.entryId],
        );
        assert.deepEqual(afterRow, beforeRow);

        // Future schema version gate (GLM M1): writing client must refuse DB newer than SCHEMA_VERSION.
        db.run(
          "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'v99_future', ?)",
          [SCHEMA_VERSION + 1, new Date().toISOString()],
        );
        assert.throws(() => runMigrations(db), /DB_SCHEMA_NEWER_THAN_CLIENT/);
        db.run("DELETE FROM schema_migrations WHERE version = ?", [SCHEMA_VERSION + 1]);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("enforces L2 write-gate, L4 quarantine protection, cross-tier replacement isolation, and prime/MCP single-snapshot delivery", async () => {
    const root = createTempDir("agentcarry-eco01-prime-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "eco-prime" });

      // L1_HOT and L3_COLD reject non-empty pathGlobs
      assert.throws(
        () =>
          addScopedMemory({
            cwd: repoDir,
            homeDir,
            tier: "L1_HOT",
            category: "convention",
            title: "Bad L1 glob",
            body: "Should fail.",
            originWhy: "Test (file:src/security/auth.ts:1)",
            triggerCond: "Always",
            pathGlobs: ["src/security/**"],
            actor: HUMAN_ACTOR,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "INVALID_PATH_GLOB_TIER",
      );

      // Non-L4 agent writing scoped L2 without proposeOnly is quarantined
      const blockedDirect = addScopedMemory({
        cwd: repoDir,
        homeDir,
        tier: "L2_WARM",
        category: "convention",
        title: "Unproposed scoped L2",
        body: "Should be quarantined.",
        originWhy: "Agent note (file:src/security/auth.ts:1)",
        triggerCond: "Editing auth",
        pathGlobs: ["src/security/**"],
        proposeOnly: false,
        actor: AGENT_ACTOR,
      });
      assert.equal(blockedDirect.quarantined, true);
      assert.equal(blockedDirect.record.state, "quarantined");

      // Create & activate an L1 rule + two scoped L2 rules with different specificity
      const l1 = addScopedMemory({
        cwd: repoDir,
        homeDir,
        tier: "L1_HOT",
        category: "convention",
        title: "Global L1 rule",
        body: "Never log secrets.",
        originWhy: "Policy (file:src/security/auth.ts:1)",
        triggerCond: "When editing src/security/auth.ts or logging code",
        actor: HUMAN_ACTOR,
      });

      const l2Broad = addScopedMemory({
        cwd: repoDir,
        homeDir,
        tier: "L2_WARM",
        category: "convention",
        title: "Broad src rule",
        body: "Use strict TypeScript in src.",
        originWhy: "Prevent subtle runtime bugs from loose types (file:src/security/auth.ts:1)",
        triggerCond: "When editing TypeScript files under src/",
        pathGlobs: ["src/**"],
        proposeOnly: true,
        actor: AGENT_ACTOR,
      });
      const l2Exact = addScopedMemory({
        cwd: repoDir,
        homeDir,
        tier: "L2_WARM",
        category: "friction",
        title: "Exact auth rule",
        body: "Verify constant-time compare in auth.ts.",
        originWhy: "Prevent timing side-channel leaks during token verification (file:src/security/auth.ts:1)",
        triggerCond: "When editing src/security/auth.ts",
        pathGlobs: ["src/security/auth.ts"],
        proposeOnly: true,
        actor: AGENT_ACTOR,
      });

      const pBroad = promoteScopedMemory({
        cwd: repoDir,
        homeDir,
        entryId: l2Broad.record.entryId,
        expectedRevision: l2Broad.record.revision,
        expectedContentHash: l2Broad.record.contentHash,
        actor: HUMAN_ACTOR,
      });
      const pExact = promoteScopedMemory({
        cwd: repoDir,
        homeDir,
        entryId: l2Exact.record.entryId,
        expectedRevision: l2Exact.record.revision,
        expectedContentHash: l2Exact.record.contentHash,
        actor: HUMAN_ACTOR,
      });

      // Low-trust agent CANNOT quarantine human-verified L4 scoped L2 rule
      assert.throws(
        () =>
          quarantineScopedMemory({
            cwd: repoDir,
            homeDir,
            entryId: pExact.record.entryId,
            reason: "Agent trying to disable rule",
            actor: AGENT_ACTOR,
          }),
        (err: unknown) =>
          err instanceof SecurityGateError && err.code === "LOW_TRUST_L4_QUARANTINE_BLOCKED",
      );

      // Cross-tier replacement is forbidden (scoped L2 cannot replace L1)
      const l2Third = addScopedMemory({
        cwd: repoDir,
        homeDir,
        tier: "L2_WARM",
        category: "convention",
        title: "CLI rule",
        body: "Validate CLI flags.",
        originWhy: "Prevent malformed flag parsing regressions in CLI (file:src/cli/main.ts:1)",
        triggerCond: "When editing CLI handlers under src/cli/",
        pathGlobs: ["src/cli/**"],
        proposeOnly: true,
        actor: AGENT_ACTOR,
      });
      assert.throws(
        () =>
          promoteScopedMemory({
            cwd: repoDir,
            homeDir,
            entryId: l2Third.record.entryId,
            replaceEntryIds: [l1.record.entryId],
            actor: HUMAN_ACTOR,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "INVALID_REPLACEMENT_TARGET",
      );

      // Static prefix SHA-256 is 100% unchanged regardless of paths; L2 renders AFTER dynamic marker & BEFORE trust notice
      const basePrime = primeScope({ cwd: repoDir, homeDir });
      const authPrime = primeScope({ cwd: repoDir, homeDir, paths: ["src/security/auth.ts"] });
      const cliPrime = primeScope({ cwd: repoDir, homeDir, paths: ["src/cli/main.ts"] });

      assert.equal(basePrime.staticPrefixSha256, authPrime.staticPrefixSha256);
      assert.equal(basePrime.staticPrefixSha256, cliPrime.staticPrefixSha256);
      assert.ok(!basePrime.fullText.includes("Verified Path-Scoped L2 Rules"));
      assert.ok(authPrime.fullText.includes("Verified Path-Scoped L2 Rules"));
      assert.ok(authPrime.fullText.includes("Exact auth rule"));
      // Exact rule (specificity 3) appears BEFORE broad rule (specificity 1)
      assert.ok(
        authPrime.fullText.indexOf("Exact auth rule") <
          authPrime.fullText.indexOf("Broad src rule"),
      );
      // L2 section is AFTER DYNAMIC_BOUNDARY_MARKER and BEFORE TRUST_BOUNDARY_NOTICE
      const dynIdx = authPrime.fullText.indexOf(DYNAMIC_BOUNDARY_MARKER);
      const l2Idx = authPrime.fullText.indexOf("### Verified Path-Scoped L2 Rules");
      const trustIdx = authPrime.fullText.indexOf(TRUST_BOUNDARY_NOTICE);
      assert.ok(dynIdx > 0 && l2Idx > dynIdx && trustIdx > l2Idx);

      // `git mv` rename matches BOTH old and new paths via `ac prime --changed`
      runGit(repoDir, ["mv", "src/security/auth.ts", "src/cli/auth-moved.ts"]);
      const changedPrime = primeScope({ cwd: repoDir, homeDir, changedPaths: true });
      assert.equal(changedPrime.staticPrefixSha256, basePrime.staticPrefixSha256);
      assert.ok(changedPrime.fullText.includes("Exact auth rule"));

      // MCP carry_prime single-snapshot delivery fingerprint: tight budget pruning vs default budget
      const handle = createAgentCarryMcpServer({ cwd: repoDir, homeDir });
      const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "eco01-test-client", version: "1.0.0" });
      await Promise.all([handle.server.connect(serverTransport), client.connect(clientTransport)]);
      try {
        // Call with tight budget (enough for static prefix + dynamic header, too tight for scoped L2 rules)
        const tightBudget = basePrime.totalTokens + 15;
        const tightRes = await client.callTool({
          name: "carry_prime",
          arguments: { paths: ["src/security/auth.ts"], token_budget: tightBudget },
        });
        const tightJson = JSON.parse((tightRes.content as Array<{ text: string }>)[0]!.text);
        assert.equal(tightJson.changed, true);

        // Now recover default budget passing previous tight fingerprint -> MUST return changed=true (not masked!)
        const fullRes = await client.callTool({
          name: "carry_prime",
          arguments: {
            paths: ["src/security/auth.ts"],
            last_fingerprint: tightJson.currentFingerprint,
          },
        });
        const fullJson = JSON.parse((fullRes.content as Array<{ text: string }>)[0]!.text);
        assert.equal(fullJson.changed, true);
        assert.equal(fullJson.deliveredScopedL2.length, 2);

        // Same delivered L2 set with same fingerprint -> changed=false
        const steadyRes = await client.callTool({
          name: "carry_prime",
          arguments: {
            paths: ["src/security/auth.ts"],
            last_fingerprint: fullJson.currentFingerprint,
          },
        });
        const steadyJson = JSON.parse((steadyRes.content as Array<{ text: string }>)[0]!.text);
        assert.equal(steadyJson.changed, false);
        assert.equal(steadyJson.fullText, undefined);
      } finally {
        await client.close();
        await handle.server.close();
      }
      assert.ok(pBroad.record.entryId);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("imports .claude/rules/*.md fail-closed as L2_WARM proposals, rejects missing/bad paths and symlinks, and dedups by globs", () => {
    const root = createTempDir("agentcarry-eco01-import-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    const outsideSecret = join(root, "outside.md");
    try {
      initGitRepo(repoDir);
      initProject({ cwd: repoDir, homeDir, slug: "eco-import" });
      writeFileSync(outsideSecret, "---\npaths: [\"src/**\"]\n---\n# Outside\nDo not read.\n", "utf8");

      const rulesDir = join(repoDir, ".claude", "rules");
      mkdirSync(rulesDir, { recursive: true });
      writeFileSync(
        join(rulesDir, "security.md"),
        [
          "---",
          "description: Security Module Rules",
          "paths:",
          "  - src/security/**",
          "---",
          "Always sanitize inputs before persistence.",
          "",
        ].join("\n"),
        "utf8",
      );
      writeFileSync(
        join(rulesDir, "missing-paths.md"),
        "# Unscoped Rule\nThis file has no frontmatter paths and must be rejected.\n",
        "utf8",
      );
      symlinkSync(outsideSecret, join(rulesDir, "symlink-escape.md"));

      const firstImport = importRulesToMemory({ cwd: repoDir, homeDir, actor: AGENT_ACTOR });
      assert.equal(firstImport.proposed.length, 1);
      assert.equal(firstImport.proposed[0]!.tier, "L2_WARM");
      assert.equal(firstImport.proposed[0]!.state, "proposed");
      assert.deepEqual(firstImport.proposed[0]!.pathGlobs, ["src/security/**"]);
      assert.ok(!firstImport.proposed[0]!.body.includes("---"));
      assert.ok(
        firstImport.rejected.some((r) => r.title.includes("missing-paths.md")),
        "missing paths must be rejected, never degraded to unscoped L1",
      );
      assert.ok(
        firstImport.rejected.some((r) => r.title.includes("symlink-escape.md")),
        "symlink inside .claude/rules must be rejected",
      );

      // Modifying `paths:` in security.md creates a new proposal (not skipped as duplicate)
      writeFileSync(
        join(rulesDir, "security.md"),
        [
          "---",
          "description: Security Module Rules",
          "paths: [\"src/security/**\", \"src/cli/**\"]",
          "---",
          "Always sanitize inputs before persistence.",
          "",
        ].join("\n"),
        "utf8",
      );
      const secondImport = importRulesToMemory({ cwd: repoDir, homeDir, actor: AGENT_ACTOR });
      assert.equal(secondImport.proposed.length, 1);
      assert.deepEqual(secondImport.proposed[0]!.pathGlobs, ["src/cli/**", "src/security/**"]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("enforces SG-03 blacklist for provenance, generates verified/unverified trailers accurately, and cross-checks merged/squash/forged commits", () => {
    const root = createTempDir("agentcarry-eco01-prov-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      // SG-03 blacklist rejects provenance and governance subcommands as acceptance commands
      assert.throws(() => validateAcceptanceCommand("ac provenance log"), /lifecycle/i);
      assert.throws(() => validateAcceptanceCommand("ac doctor"), /lifecycle/i);

      initProject({ cwd: repoDir, homeDir, slug: "eco-prov" });
      runGit(repoDir, ["add", ".agentcarry/project.toml"]);
      runGit(repoDir, ["commit", "-q", "-m", "chore: add manifest"]);

      // Work on a feature branch to test cross-scope lookup after merging to main
      runGit(repoDir, ["checkout", "-q", "-b", "feat/prov"]);
      initProject({ cwd: repoDir, homeDir });

      // T-FAIL: failed verification must produce `unverified` (exit 2), NEVER a 16-char digest
      addScopedTask({
        cwd: repoDir,
        homeDir,
        taskId: "T-FAIL",
        title: "Failing task",
        acceptanceCommand: "node fail-check.mjs",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: repoDir, homeDir, taskId: "T-FAIL", actor: AGENT_ACTOR });
      verifyScopedTask({ cwd: repoDir, homeDir, taskId: "T-FAIL", actor: AGENT_ACTOR });
      const failTrailer = captureCli([
        "provenance",
        "trailer",
        "--task",
        "T-FAIL",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
      ]);
      assert.equal(failTrailer.exitCode, 2);
      assert.ok(failTrailer.stdout.includes("AgentCarry-Verify: unverified"));

      // T-PASS: recommended workflow: edit -> git add -> ac verify -> ac task done -> ac provenance trailer -> git commit
      addScopedTask({
        cwd: repoDir,
        homeDir,
        taskId: "T-PASS",
        title: "Passing task",
        acceptanceCommand: "node --test pass.test.mjs",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: repoDir, homeDir, taskId: "T-PASS", actor: AGENT_ACTOR });
      writeFileSync(join(repoDir, "src", "cli", "main.ts"), "export const main = 2;\n", "utf8");
      runGit(repoDir, ["add", "src/cli/main.ts"]);
      verifyScopedTask({ cwd: repoDir, homeDir, taskId: "T-PASS", actor: AGENT_ACTOR });
      completeScopedTask({ cwd: repoDir, homeDir, taskId: "T-PASS", actor: AGENT_ACTOR });

      const passTrailer = generateProvenanceTrailer({ cwd: repoDir, homeDir, taskId: "T-PASS" });
      assert.equal(passTrailer.verified, true);
      assert.match(passTrailer.verifyValue, /^[0-9a-f]{16}$/);

      runGit(repoDir, [
        "commit",
        "-q",
        "-m",
        `feat: complete T-PASS\n\n${passTrailer.trailerBlock}`,
      ]);

      // Commit with forged body paragraph (not trailing) -> must be `no_trailer`
      writeFileSync(join(repoDir, "src", "cli", "main.ts"), "export const main = 3;\n", "utf8");
      runGit(repoDir, ["add", "src/cli/main.ts"]);
      runGit(repoDir, [
        "commit",
        "-q",
        "-m",
        `docs: forged body\n\nAgentCarry-Task: T-PASS\nAgentCarry-Verify: ${passTrailer.verifyValue}\n\nTrailing prose paragraph.`,
      ]);

      // Squash-like commit with 2 groups: 1 valid (case-insensitive key/hex) + 1 wrong digest -> rollup verify_mismatch
      writeFileSync(join(repoDir, "src", "cli", "main.ts"), "export const main = 4;\n", "utf8");
      runGit(repoDir, ["add", "src/cli/main.ts"]);
      runGit(repoDir, [
        "commit",
        "-q",
        "-m",
        `feat: squash two\n\nagentcarry-task: T-PASS\nAGENTCARRY-VERIFY: ${passTrailer.verifyValue.toUpperCase()}\nAgentCarry-Task: T-PASS\nAgentCarry-Verify: deadbeefdeadbeef`,
      ]);

      // Switch back to `main` and merge --ff-only; `provenance log` on `main` must still resolve T-PASS cross-scope!
      runGit(repoDir, ["checkout", "-q", "main"]);
      runGit(repoDir, ["merge", "-q", "--ff-only", "feat/prov"]);

      const logRes = inspectProvenanceLog({ cwd: repoDir, homeDir, limit: 10 });
      const squashCommit = logRes.commits.find((c) => c.subject === "feat: squash two");
      const forgedCommit = logRes.commits.find((c) => c.subject === "docs: forged body");
      const passCommit = logRes.commits.find((c) => c.subject === "feat: complete T-PASS");

      assert.ok(passCommit);
      assert.equal(passCommit.status, "evidence_matched_other_scope");
      assert.equal(passCommit.groups[0]!.inCurrentScope, false);

      assert.ok(forgedCommit);
      assert.equal(forgedCommit.status, "no_trailer");

      assert.ok(squashCommit);
      assert.equal(squashCommit.status, "verify_mismatch");
      assert.equal(squashCommit.groups.length, 2);
      assert.equal(squashCommit.groups[0]!.status, "evidence_matched_other_scope");
      assert.equal(squashCommit.groups[1]!.status, "verify_mismatch");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("closes audit regressions: UTF-8/whitespace globs, SG-03 bare/quoted/redacted, strict .claude/rules, and scoped L2 hard caps", () => {
    const root = createTempDir("agentcarry-eco01-audit-a-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      // 1. UTF-8 globs allowed; leading/trailing whitespace & control chars rejected without echo
      assert.deepEqual(normalizePathGlobs(["docs/中文/**"]), ["docs/中文/**"]);
      assert.equal(matchPathGlob("docs/中文/**", "docs/中文/设计.md"), true);
      for (const bad of [" src/**", "src/**\t", "src/**\n"]) {
        assert.throws(
          () => normalizePathGlobs([bad]),
          (err: unknown) =>
            err instanceof PathGlobValidationError && !err.message.includes("src/**"),
        );
      }

      // 2. SG-03 bare `ac`, `ac help`, quoted subcommands rejected without echoing secrets
      for (const cmd of ["ac", "agentcarry", "ac help", 'ac "doctor"', "ac 'prime' --token=ghp_123456789012345678901234567890123456"]) {
        assert.throws(
          () => validateAcceptanceCommand(cmd),
          (err: unknown) =>
            err instanceof Error &&
            !err.message.includes("ghp_1234567890") &&
            !err.message.includes("doctor") &&
            !err.message.includes("--token"),
        );
      }

      // 3. Strict .claude/rules frontmatter + normalized alias dry-run/write parity
      initGitRepo(repoDir);
      const initRes = initProject({ cwd: repoDir, homeDir, slug: "eco01-audit-a" });
      mkdirSync(join(repoDir, ".claude", "rules"), { recursive: true });
      writeFileSync(
        join(repoDir, ".claude", "rules", "nested.md"),
        "---\nmeta:\n  paths:\n    - src/**\n---\n# Nested\nDo not accept nested paths.\n",
        "utf8",
      );
      writeFileSync(
        join(repoDir, ".claude", "rules", "bool.md"),
        "---\npaths: false\n---\n# Bool\nDo not accept boolean paths.\n",
        "utf8",
      );
      writeFileSync(
        join(repoDir, ".claude", "rules", "empty-item.md"),
        "---\npaths:\n  - src/**\n  -\n---\n# Empty\nDo not accept empty item.\n",
        "utf8",
      );
      writeFileSync(
        join(repoDir, ".claude", "rules", "missing-fm.md"),
        "# Missing frontmatter\nShould never become L1.\n",
        "utf8",
      );

      const scan = importRulesToMemory({
        cwd: repoDir,
        homeDir,
        dryRun: true,
        actor: AGENT_ACTOR,
      });
      assert.equal(scan.preview.length, 0);
      assert.ok(scan.rejected.length >= 4);

      // Path alias `.claude/./rules/missing-fm.md` must be rejected in BOTH dryRun and write mode
      const aliasDry = importRulesToMemory({
        cwd: repoDir,
        homeDir,
        filePath: ".claude/./rules/missing-fm.md",
        dryRun: true,
        actor: AGENT_ACTOR,
      });
      assert.equal(aliasDry.preview.length, 0);
      assert.equal(aliasDry.rejected.length, 1);

      const aliasWrite = importRulesToMemory({
        cwd: repoDir,
        homeDir,
        filePath: ".claude/./rules/missing-fm.md",
        dryRun: false,
        actor: AGENT_ACTOR,
      });
      assert.equal(aliasWrite.proposed.length, 0);
      assert.equal(aliasWrite.rejected.length, 1);

      // 4. Scoped L2 hard caps (64/200) cannot be raised; zero-sum replacement works at custom lower cap
      const db = openNodeSqliteAdapter(initRes.dbPath);
      try {
        const store = new AgentCarryStore(db);
        const ids: string[] = [];
        for (let i = 1; i <= 3; i += 1) {
          const created = store.createMemoryEntry({
            workspaceId: "local-default",
            projectId: initRes.projectId,
            scopeId: initRes.scopeId,
            tier: "L2_WARM",
            category: "convention",
            title: `Scoped cap rule ${i}`,
            body: `Validate rule ${i} for module ${i}.`,
            originWhy: `Scoped governance rule ${i} (adr:DEC-06)`,
            triggerCond: `When editing src/mod${i}/**`,
            pathGlobs: [`src/mod${i}/**`],
            proposeOnly: true,
            actor: HUMAN_ACTOR,
          });
          ids.push(created.record.entryId);
        }

        // Reject upward cap overrides
        assert.throws(
          () =>
            store.promoteMemoryEntry({
              projectId: initRes.projectId,
              entryId: ids[0]!,
              expectedRevision: 1,
              maxScopedL2Slots: 65,
              actor: HUMAN_ACTOR,
            }),
          (err: unknown) => err instanceof StoreError && err.code === "INVALID_L2_LIMITS",
        );
        assert.throws(
          () =>
            store.promoteMemoryEntry({
              projectId: initRes.projectId,
              entryId: ids[0]!,
              expectedRevision: 1,
              maxSingleScopedL2Tokens: 201,
              actor: HUMAN_ACTOR,
            }),
          (err: unknown) => err instanceof StoreError && err.code === "INVALID_L2_LIMITS",
        );

        // Fill cap=2, 3rd requires replacement, then replace succeeds
        store.promoteMemoryEntry({
          projectId: initRes.projectId,
          entryId: ids[0]!,
          expectedRevision: 1,
          maxScopedL2Slots: 2,
          actor: HUMAN_ACTOR,
        });
        store.promoteMemoryEntry({
          projectId: initRes.projectId,
          entryId: ids[1]!,
          expectedRevision: 1,
          maxScopedL2Slots: 2,
          actor: HUMAN_ACTOR,
        });
        assert.throws(
          () =>
            store.promoteMemoryEntry({
              projectId: initRes.projectId,
              entryId: ids[2]!,
              expectedRevision: 1,
              maxScopedL2Slots: 2,
              actor: HUMAN_ACTOR,
            }),
          (err: unknown) => err instanceof StoreError && err.code === "L2_ZERO_SUM_REPLACEMENT_REQUIRED",
        );
        const replaced = store.promoteMemoryEntry({
          projectId: initRes.projectId,
          entryId: ids[2]!,
          expectedRevision: 1,
          maxScopedL2Slots: 2,
          replaceEntryIds: [ids[0]!],
          actor: HUMAN_ACTOR,
        });
        assert.equal(replaced.record.state, "active");
        assert.deepEqual(replaced.supersededEntryIds, [ids[0]!]);
        assert.equal(store.getMemoryEntry(initRes.projectId, ids[0]!)?.state, "superseded");
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("closes audit regressions: suspended/corrupt trailer, --value-only, unbound branch scope, duplicate empty Verify, and --changed diagnostics", async () => {
    const root = createTempDir("agentcarry-eco01-audit-b-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      writeFileSync(join(repoDir, "pass.test.mjs"), 'import { test } from "node:test"; test("ok", () => {});\n', "utf8");
      runGit(repoDir, ["add", "."]);
      runGit(repoDir, ["commit", "-q", "-m", "chore: add test"]);
      const initRes = initProject({ cwd: repoDir, homeDir, slug: "eco01-audit-b" });
      runGit(repoDir, ["add", ".agentcarry"]);
      runGit(repoDir, ["commit", "-q", "-m", "chore: init agentcarry"]);

      // 1. Suspended task must NOT receive verified=true
      addScopedTask({
        cwd: repoDir,
        homeDir,
        taskId: "T-SUSP",
        title: "Suspended task",
        acceptanceCommand: "node --test pass.test.mjs",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: repoDir, homeDir, taskId: "T-SUSP", actor: AGENT_ACTOR });
      verifyScopedTask({ cwd: repoDir, homeDir, taskId: "T-SUSP", actor: AGENT_ACTOR });
      suspendScopedTask({ cwd: repoDir, homeDir, taskId: "T-SUSP", actor: AGENT_ACTOR });

      const suspTrailer = generateProvenanceTrailer({ cwd: repoDir, homeDir, taskId: "T-SUSP" });
      assert.equal(suspTrailer.verified, false);
      assert.equal(suspTrailer.verifyValue, "unverified");

      // CLI --value-only exit code 2 when unverified
      const unvRun = await captureCli([
        "provenance",
        "trailer",
        "--task",
        "T-SUSP",
        "--value-only",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
      ]);
      assert.equal(unvRun.exitCode, 2);
      assert.equal(unvRun.stdout.trim(), "unverified");

      // 2. Done task --value-only exit code 0 + 16 hex
      addScopedTask({
        cwd: repoDir,
        homeDir,
        taskId: "T-OK",
        title: "Verified done task",
        acceptanceCommand: "node --test pass.test.mjs",
        actor: HUMAN_ACTOR,
      });
      claimScopedTask({ cwd: repoDir, homeDir, taskId: "T-OK", actor: AGENT_ACTOR });
      verifyScopedTask({ cwd: repoDir, homeDir, taskId: "T-OK", actor: AGENT_ACTOR });
      completeScopedTask({ cwd: repoDir, homeDir, taskId: "T-OK", actor: AGENT_ACTOR });

      const okRun = await captureCli([
        "provenance",
        "trailer",
        "--task",
        "T-OK",
        "--value-only",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
      ]);
      assert.equal(okRun.exitCode, 0);
      const hexDigest = okRun.stdout.trim();
      assert.match(hexDigest, /^[0-9a-f]{16}$/);

      // 3. Duplicate Verify where first Verify is empty -> must be verify_mismatch
      writeFileSync(join(repoDir, "src", "cli", "main.ts"), "export const main = 10;\n", "utf8");
      runGit(repoDir, ["add", "src/cli/main.ts"]);
      runGit(repoDir, [
        "commit",
        "-q",
        "-m",
        `feat: dup empty verify\n\nAgentCarry-Task: T-OK\nAgentCarry-Verify:\nAgentCarry-Verify: ${hexDigest}`,
      ]);

      // Valid commit on main
      writeFileSync(join(repoDir, "src", "cli", "main.ts"), "export const main = 11;\n", "utf8");
      runGit(repoDir, ["add", "src/cli/main.ts"]);
      runGit(repoDir, [
        "commit",
        "-q",
        "-m",
        `feat: valid on main\n\nAgentCarry-Task: T-OK\nAgentCarry-Verify: ${hexDigest}`,
      ]);

      // 4. Uninitialized branch must report currentScopeId=null and evidence_matched (not other_scope)
      runGit(repoDir, ["checkout", "-q", "-b", "unbound-branch"]);
      const unboundLog = inspectProvenanceLog({ cwd: repoDir, homeDir, limit: 10 });
      assert.equal(unboundLog.currentScopeId, null);
      const validCommit = unboundLog.commits.find((c) => c.subject === "feat: valid on main");
      const dupCommit = unboundLog.commits.find((c) => c.subject === "feat: dup empty verify");
      assert.equal(validCommit?.status, "evidence_matched");
      assert.equal(validCommit?.groups[0]?.inCurrentScope, null);
      assert.equal(dupCommit?.status, "verify_mismatch");

      // Text log includes weak-binding disclaimer
      const logRun = await captureCli([
        "provenance",
        "log",
        "--limit",
        "5",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
      ]);
      assert.equal(logRun.exitCode, 0);
      assert.match(logRun.stdout, /Note:.*do not prove the committed Git tree/i);

      // 5. Overlong Git path (>260 chars) is skipped gracefully in collectChangedWorktreePaths
      runGit(repoDir, ["checkout", "-q", "main"]);
      if (process.platform !== "win32") {
        const deepDir = join(repoDir, "a".repeat(80), "b".repeat(80), "c".repeat(80));
        mkdirSync(deepDir, { recursive: true });
        writeFileSync(join(deepDir, "d".repeat(30) + ".ts"), "export const x = 1;\n", "utf8");
        const changed = collectChangedWorktreePaths(repoDir, 64);
        assert.equal(changed.skippedCount, 1);
      }

      // Visible degradation notice in compiled prime text
      const db = openNodeSqliteAdapter(initRes.dbPath, { readOnly: true });
      try {
        const store = new AgentCarryStore(db);
        const project = store.getProject(initRes.projectId)!;
        const scope = store.getScope(initRes.projectId, initRes.scopeId)!;
        const degradedPrime = compilePrimeContext({
          project,
          scope,
          tasks: [],
          changedPathsDegradedReason: "git status timed out",
        });
        assert.match(degradedPrime.fullText, /path-scoped rules skipped: git status timed out/);
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
