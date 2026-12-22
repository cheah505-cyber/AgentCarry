import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  CORE_MIGRATIONS,
  IdempotencyConflictError,
  RevisionConflictError,
  StoreError,
  VerificationGateError,
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  completeScopedTask,
  extractControlledAuditDetails,
  getScopedStats,
  initProject,
  listScopedTasks,
  openNodeSqliteAdapter,
  primeScope,
  promoteScopedMemory,
  quarantineScopedMemory,
  resolveBoundScope,
  runMigrations,
  saveScopedHandoff,
  setScopedTaskPolicy,
  showScopedTask,
  validateAcceptanceCommand,
  verifyScopedTask,
  type ActorContext,
} from "../dist/core/index.js";
import { FORBIDDEN_MCP_ARG_KEYS } from "../dist/mcp/index.js";
import { SecurityGateError } from "../dist/security/index.js";

const humanActor: ActorContext = {
  actorType: "human",
  actorId: "human:test",
  sourceOrigin: "test:v140",
};

const unverifiedActor: ActorContext = {
  actorType: "cli_unverified",
  actorId: "agent:test",
  sourceOrigin: "test:v140",
};

function makeFixture(slug = "v140-demo") {
  const root = mkdtempSync(join(tmpdir(), "ac-v140-"));
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(join(repo, "src", "billing"), { recursive: true });
  mkdirSync(join(repo, "test"), { recursive: true });
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.local");
  git("config", "user.name", "Test");
  writeFileSync(join(repo, "README.md"), "# V140 Fixture\n");
  writeFileSync(join(repo, "src", "billing", "tax.js"), "export const tax = (n) => n * 0.1;\n");
  writeFileSync(
    join(repo, "test", "tax.test.mjs"),
    'import assert from "node:assert/strict"; import { tax } from "../src/billing/tax.js"; assert.equal(tax(10), 1);\n',
  );
  git("add", ".");
  git("commit", "-qm", "initial");

  initProject({ cwd: repo, homeDir: home, slug });
  git("add", ".agentcarry/project.toml");
  git("commit", "-qm", "chore: agentcarry manifest");

  const scope = resolveBoundScope({ cwd: repo, homeDir: home });
  const cli = (args: readonly string[], extraIo?: Partial<CliIo>) => {
    let stdout = "";
    let stderr = "";
    const code = runCli([...args, "--cwd", repo, "--home", home], {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      ...extraIo,
    });
    return { code, stdout, stderr };
  };
  return { root, repo, home, scope, git, cli };
}

it("records sanitized task.complete_rejected audit events across rejection paths and exposes read-only ac stats", () => {
  const f = makeFixture();
  try {
    // 1. Task without acceptanceCommand -> MISSING_ACCEPTANCE_COMMAND (and non-in_progress/rev guards)
    addScopedTask({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_NO_ACC",
      title: "Ops task without acceptance",
      actor: unverifiedActor,
    });
    // Calling done on ready task without acceptanceCommand throws INVALID_STATUS_TRANSITION with 0 rejection audit
    assert.throws(
      () => completeScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_NO_ACC", actor: unverifiedActor }),
      (err: unknown) => err instanceof StoreError && err.code === "INVALID_STATUS_TRANSITION",
    );
    claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_NO_ACC", actor: unverifiedActor });
    // Mismatched expectedRevision throws RevisionConflictError without empty-digest rejection audit
    assert.throws(
      () =>
        completeScopedTask({
          cwd: f.repo,
          homeDir: f.home,
          taskId: "T_NO_ACC",
          expectedRevision: 99,
          actor: unverifiedActor,
        }),
      (err: unknown) => err instanceof RevisionConflictError,
    );
    assert.throws(
      () =>
        completeScopedTask({
          cwd: f.repo,
          homeDir: f.home,
          taskId: "T_NO_ACC",
          actor: {
            actorType: "cli_unverified",
            actorId: "sk-proj-1234567890abcdef1234567890abcdef1234567890",
            sourceOrigin: "test:redaction",
          },
        }),
      (err: unknown) =>
        err instanceof VerificationGateError && err.code === "MISSING_ACCEPTANCE_COMMAND",
    );

    // 2. Task with acceptanceCommand -> VERIFICATION_REQUIRED, pass, edit -> STALE, flag index -> GIT_INDEX_FLAGGED_PATHS
    addScopedTask({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_VER",
      title: "Tax calculation task",
      acceptanceCommand: "node test/tax.test.mjs",
      actor: humanActor,
    });
    claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_VER", actor: unverifiedActor });

    assert.throws(
      () =>
        completeScopedTask({
          cwd: f.repo,
          homeDir: f.home,
          taskId: "T_VER",
          idempotencyKey: "complete-retry-key-1",
          actor: unverifiedActor,
        }),
      (err: unknown) => err instanceof VerificationGateError && err.code === "VERIFICATION_REQUIRED",
    );

    verifyScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_VER", actor: unverifiedActor });
    writeFileSync(join(f.repo, "src", "billing", "tax.js"), "export const tax = (n) => n * 0.1; // edited\n");

    assert.throws(
      () => completeScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_VER", actor: unverifiedActor }),
      (err: unknown) =>
        err instanceof VerificationGateError && err.code === "VERIFICATION_EVIDENCE_STALE",
    );

    // Snapshot-stage gate failure (GIT_INDEX_FLAGGED_PATHS) also records sanitized task.complete_rejected
    f.git("update-index", "--assume-unchanged", "README.md");
    try {
      assert.throws(
        () => completeScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_VER", actor: unverifiedActor }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "GIT_INDEX_FLAGGED_PATHS",
      );
    } finally {
      f.git("update-index", "--no-assume-unchanged", "README.md");
    }

    // Re-verify and complete cleanly using the SAME idempotency key from the earlier rejected attempt
    verifyScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_VER", actor: unverifiedActor });
    const doneRes = completeScopedTask({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_VER",
      idempotencyKey: "complete-retry-key-1",
      actor: unverifiedActor,
    });
    assert.equal(doneRes.record.status, "done");

    saveScopedHandoff({
      cwd: f.repo,
      homeDir: f.home,
      doneSummary: "Verified T_VER",
      nextFirstAction: "Continue next task",
      actor: unverifiedActor,
    });

    const db = openNodeSqliteAdapter(f.scope.dbPath, { readOnly: true });
    try {
      const store = new AgentCarryStore(db);
      const events = store.listScopeAuditEvents(f.scope.projectId, f.scope.scopeId);
      const rejections = events.filter((e) => e.eventType === "task.complete_rejected");
      assert.equal(rejections.length, 4);
      for (const ev of rejections) {
        assert.ok(!ev.actorId.includes("sk-proj-"), "actorId must never leak plaintext secret");
        assert.ok(!ev.payloadJson.includes("sk-proj-"), "payloadJson must never leak plaintext secret");
      }
      const codes = rejections.map((e) => (JSON.parse(e.payloadJson) as { reasonCode: string }).reasonCode);
      assert.deepEqual(codes, [
        "MISSING_ACCEPTANCE_COMMAND",
        "VERIFICATION_REQUIRED",
        "VERIFICATION_EVIDENCE_STALE",
        "GIT_INDEX_FLAGGED_PATHS",
      ]);
    } finally {
      db.close();
    }

    const statsJsonRes = f.cli(["stats", "--json"]);
    assert.equal(statsJsonRes.code, 0, statsJsonRes.stderr);
    const parsed = JSON.parse(statsJsonRes.stdout) as ReturnType<typeof getScopedStats>;
    assert.equal(parsed.verification.completeRejected, 4);
    assert.deepEqual(parsed.verification.completeRejectionReasons, {
      GIT_INDEX_FLAGGED_PATHS: 1,
      MISSING_ACCEPTANCE_COMMAND: 1,
      VERIFICATION_EVIDENCE_STALE: 1,
      VERIFICATION_REQUIRED: 1,
    });

    const statsTextRes = f.cli(["stats", "--days", "7"]);
    assert.equal(statsTextRes.code, 0, statsTextRes.stderr);
    assert.match(statsTextRes.stdout, /complete_rejected=4/);
    assert.match(statsTextRes.stdout, /GIT_INDEX_FLAGGED_PATHS=1/);

    if (process.platform !== "win32") {
      chmodSync(f.scope.dbPath, 0o444);
      try {
        const roStats = getScopedStats({ cwd: f.repo, homeDir: f.home, allScopes: true });
        assert.equal(roStats.verification.completeRejected, 4);
      } finally {
        chmodSync(f.scope.dbPath, 0o600);
      }
    }

    assert.equal(f.cli(["stats", "--days", "0"]).code, 2);
    assert.equal(f.cli(["stats", "--days", "9999"]).code, 2);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("rejects malformed verification_evidence_json (null, stringified boolean, missing arrays, secret exitCode) with sanitized audit events", () => {
  const f = makeFixture();
  try {
    addScopedTask({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_CORRUPT",
      title: "Corrupt evidence guard test",
      acceptanceCommand: "node test/tax.test.mjs",
      actor: humanActor,
    });
    claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_CORRUPT", actor: unverifiedActor });
    verifyScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_CORRUPT", actor: unverifiedActor });

    const db = openNodeSqliteAdapter(f.scope.dbPath);
    let validEvidence: Record<string, unknown>;
    try {
      const row = db.get<{ verification_evidence_json: string }>(
        "SELECT verification_evidence_json FROM tasks WHERE task_id = 'T_CORRUPT'",
      );
      validEvidence = JSON.parse(row!.verification_evidence_json) as Record<string, unknown>;
    } finally {
      db.close();
    }

    const malformedPayloads = [
      "null",
      JSON.stringify({ ...validEvidence, passed: "false", exitCode: 0 }),
      JSON.stringify({ ...validEvidence, signal: "SIGTERM" }),
      JSON.stringify({ ...validEvidence, unexpectedDirtyProtectedPaths: undefined }),
      JSON.stringify({ ...validEvidence, exitCode: { nested: 1 } }),
      JSON.stringify({
        ...validEvidence,
        passed: false,
        exitCode: "sk-proj-1234567890abcdef1234567890abcdef1234567890",
      }),
      JSON.stringify({ ...validEvidence, verifiedAt: 12345 }),
    ];

    for (const raw of malformedPayloads) {
      const rw = openNodeSqliteAdapter(f.scope.dbPath);
      try {
        rw.run("UPDATE tasks SET verification_evidence_json = ? WHERE task_id = 'T_CORRUPT'", [raw]);
      } finally {
        rw.close();
      }
      assert.throws(
        () => completeScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_CORRUPT", actor: unverifiedActor }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "INVALID_VERIFICATION_EVIDENCE",
      );
    }

    const stats = getScopedStats({ cwd: f.repo, homeDir: f.home });
    assert.equal(stats.tasks.done, 0);
    assert.equal(stats.verification.completeRejected, malformedPayloads.length);
    assert.deepEqual(
      { ...stats.verification.completeRejectionReasons },
      { INVALID_VERIFICATION_EVIDENCE: malformedPayloads.length },
    );
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("orders tied scoped L2 rules deterministically across clones (including same-title rules) and 64-slot pruning", () => {
  const f1 = makeFixture("clone-a");
  const f2 = makeFixture("clone-b");
  try {
    const baselinePrefixHash = primeScope({
      cwd: f1.repo,
      homeDir: f1.home,
      paths: ["src/billing/tax.js"],
    }).staticPrefixSha256;

    // 1. Same-title rules inserted in OPPOSITE order across two independent clones (different UUIDs & scopeIds)
    const ruleA = {
      title: "Shared Billing Rule",
      body: "AAA first semantic body",
      originWhy: "Rule A (file:src/billing/tax.js:1)",
      triggerCond: "When editing src/billing/**",
    };
    const ruleB = {
      title: "Shared Billing Rule",
      body: "ZZZ second semantic body",
      originWhy: "Rule B (file:src/billing/tax.js:1)",
      triggerCond: "When editing src/billing/**",
    };

    for (const [fx, order] of [
      [f1, [ruleA, ruleB]],
      [f2, [ruleB, ruleA]],
    ] as const) {
      for (const r of order) {
        const prop = addScopedMemory({
          cwd: fx.repo,
          homeDir: fx.home,
          tier: "L2_WARM",
          category: "convention",
          title: r.title,
          body: r.body,
          originWhy: r.originWhy,
          triggerCond: r.triggerCond,
          pathGlobs: ["src/billing/**"],
          proposeOnly: true,
          actor: unverifiedActor,
        });
        promoteScopedMemory({
          cwd: fx.repo,
          homeDir: fx.home,
          entryId: prop.record.entryId,
          expectedRevision: prop.record.revision,
          expectedContentHash: prop.record.contentHash,
          actor: humanActor,
        });
      }
    }

    const p1 = primeScope({ cwd: f1.repo, homeDir: f1.home, paths: ["src/billing/tax.js"] });
    const p2 = primeScope({ cwd: f2.repo, homeDir: f2.home, paths: ["src/billing/tax.js"] });
    const idxA1 = p1.dynamicSuffix.indexOf("AAA first semantic body");
    const idxB1 = p1.dynamicSuffix.indexOf("ZZZ second semantic body");
    const idxA2 = p2.dynamicSuffix.indexOf("AAA first semantic body");
    const idxB2 = p2.dynamicSuffix.indexOf("ZZZ second semantic body");
    assert.ok(idxA1 > 0 && idxB1 > idxA1, "Clone 1 must order AAA before ZZZ");
    assert.ok(idxA2 > 0 && idxB2 > idxA2, "Clone 2 must order AAA before ZZZ regardless of UUID/scopeId");

    // 2. Adversarial UUID inversion + 64-slot full scaling on f1
    const db = openNodeSqliteAdapter(f1.scope.dbPath);
    try {
      const store = new AgentCarryStore(db);
      for (const spec of [
        { entryId: "mem_ffff_high_uuid", title: "001_alpha_rule" },
        { entryId: "mem_0000_low_uuid", title: "999_omega_rule" },
      ]) {
        const res = store.createMemoryEntry({
          entryId: spec.entryId,
          projectId: f1.scope.projectId,
          scopeId: f1.scope.scopeId,
          tier: "L2_WARM",
          category: "convention",
          title: spec.title,
          body: "Validate tax rounding deterministically.",
          originWhy: "Deterministic L2 tie-break test (file:src/billing/tax.js:1)",
          triggerCond: "When editing src/billing/**",
          pathGlobs: ["src/billing/**"],
          proposeOnly: true,
          actor: unverifiedActor,
        });
        store.promoteMemoryEntry({
          projectId: f1.scope.projectId,
          entryId: res.record.entryId,
          expectedRevision: res.record.revision,
          expectedContentHash: res.record.contentHash,
          actor: humanActor,
        });
      }
    } finally {
      db.close();
    }

    for (let i = 4; i <= 63; i += 1) {
      const glob = i <= 40 ? "src/billing/**" : "src/auth/**";
      const prop = addScopedMemory({
        cwd: f1.repo,
        homeDir: f1.home,
        tier: "L2_WARM",
        category: "convention",
        title: `${String(i).padStart(3, "0")}_billing_invariant`,
        body: `Check invariant #${i} before committing changes to ${glob}.`,
        originWhy: `Scaling test #${i} (file:src/billing/tax.js:1)`,
        triggerCond: `When editing ${glob}`,
        pathGlobs: [glob],
        proposeOnly: true,
        actor: unverifiedActor,
      });
      promoteScopedMemory({
        cwd: f1.repo,
        homeDir: f1.home,
        entryId: prop.record.entryId,
        expectedRevision: prop.record.revision,
        expectedContentHash: prop.record.contentHash,
        actor: humanActor,
      });
    }

    const scaledPrime = primeScope({ cwd: f1.repo, homeDir: f1.home, paths: ["src/billing/tax.js"] });
    assert.equal(scaledPrime.staticPrefixSha256, baselinePrefixHash);
    assert.equal(scaledPrime.deliveredScopedL2[0]?.entryId, "mem_ffff_high_uuid");
    assert.ok(!scaledPrime.deliveredScopedL2.some((e) => e.entryId === "mem_0000_low_uuid"));
  } finally {
    rmSync(f1.root, { recursive: true, force: true });
    rmSync(f2.root, { recursive: true, force: true });
  }
});

it("enforces human-only ac task set-policy, pre-approval safety/TOCTOU/idempotency, and blacklists ac stats", () => {
  const f = makeFixture();
  try {
    // Lifecycle blacklist covers ac stats & agentcarry stats
    assert.throws(
      () => validateAcceptanceCommand("ac stats --help"),
      (err: unknown) => err instanceof VerificationGateError && err.code === "INVALID_ACCEPTANCE_COMMAND",
    );
    assert.throws(
      () => validateAcceptanceCommand("agentcarry stats"),
      (err: unknown) => err instanceof VerificationGateError && err.code === "INVALID_ACCEPTANCE_COMMAND",
    );
    // MCP forbidden keys explicitly include maxVerifyAttempts
    assert.ok(FORBIDDEN_MCP_ARG_KEYS.has("maxVerifyAttempts"));
    assert.ok(FORBIDDEN_MCP_ARG_KEYS.has("max_verify_attempts"));

    addScopedTask({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_OPS",
      title: "Task initially created without acceptance command",
      actor: unverifiedActor,
    });

    // 1. CLI without --human-approved-policy rejected (exit 2)
    assert.equal(
      f.cli(["task", "set-policy", "T_OPS", "--acceptance", "node test/tax.test.mjs"]).code,
      2,
    );

    // 2. Non-TTY approval never self-elevates: since M1 the request is parked as a pending ticket (exit 1).
    const noTty = f.cli([
      "task",
      "set-policy",
      "T_OPS",
      "--acceptance",
      "node test/tax.test.mjs",
      "--human-approved-policy",
    ]);
    assert.equal(noTty.code, 1);
    assert.match(noTty.stderr, /PENDING_HUMAN_APPROVAL \(code=[A-Z2-9]{6}, expires=5m\)/);
    assert.equal(showScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_OPS" }).task.acceptanceCommand, null);

    // 3. Programmatic unverified actor rejected in task-repo
    assert.throws(
      () =>
        setScopedTaskPolicy({
          cwd: f.repo,
          homeDir: f.home,
          taskId: "T_OPS",
          acceptanceCommand: "node test/tax.test.mjs",
          actor: unverifiedActor,
        }),
      (err: unknown) => err instanceof StoreError && err.code === "UNTRUSTED_ACCEPTANCE_POLICY",
    );

    // 4. Secret in CLI --acceptance blocked BEFORE approval callback & zero plaintext echo
    let approvalCalled = false;
    const secretCli = f.cli(
      [
        "task",
        "set-policy",
        "T_OPS",
        "--acceptance",
        "node test/tax.test.mjs --key sk-proj-1234567890abcdef1234567890abcdef1234567890",
        "--human-approved-policy",
      ],
      {
        confirmHumanApproval: () => {
          approvalCalled = true;
          return true;
        },
      },
    );
    assert.equal(secretCli.code, 1);
    assert.equal(approvalCalled, false, "Approval prompt must never fire when secret detected");
    assert.ok(!secretCli.stderr.includes("sk-proj-"));
    assert.ok(!secretCli.stdout.includes("sk-proj-"));

    // 5. ANSI ESC / Unicode Bidi in CLI --acceptance rejected BEFORE approval callback
    const bidiCli = f.cli(
      [
        "task",
        "set-policy",
        "T_OPS",
        "--acceptance",
        "node test/tax.test.mjs # \x1b[2K\u202efake",
        "--human-approved-policy",
      ],
      {
        confirmHumanApproval: () => {
          approvalCalled = true;
          return true;
        },
      },
    );
    assert.equal(bidiCli.code, 1);
    assert.equal(approvalCalled, false, "Approval prompt must never receive ESC/Bidi controls");

    // 6. Secret in invalid --max-attempts is redacted, and --strict-first-pass --max-attempts 01 matches ac task add
    const badMax = f.cli([
      "task",
      "set-policy",
      "T_OPS",
      "--acceptance",
      "node test/tax.test.mjs",
      "--max-attempts",
      "sk-proj-1234567890abcdef1234567890abcdef1234567890",
      "--human-approved-policy",
    ]);
    assert.equal(badMax.code, 2);
    assert.ok(!badMax.stderr.includes("sk-proj-"));
    assert.equal(
      f.cli([
        "task",
        "set-policy",
        "T_OPS",
        "--acceptance",
        "node test/tax.test.mjs",
        "--max-attempts",
        "1001",
        "--human-approved-policy",
      ]).code,
      2,
    );

    // 7. Approval-window TOCTOU: concurrent change during human prompt rejects overwrite
    const toctouRes = f.cli(
      [
        "task",
        "set-policy",
        "T_OPS",
        "--acceptance",
        "node test/tax.test.mjs",
        "--human-approved-policy",
      ],
      {
        confirmHumanApproval: () => {
          setScopedTaskPolicy({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T_OPS",
            acceptanceCommand: "node --test test/tax.test.mjs",
            actor: humanActor,
          });
          return true;
        },
      },
    );
    assert.equal(toctouRes.code, 1);
    assert.match(toctouRes.stderr, /Stale revision|Revision conflict/i);

    // 8. Repository secret gate blocks secret BEFORE command validation
    assert.throws(
      () =>
        setScopedTaskPolicy({
          cwd: f.repo,
          homeDir: f.home,
          taskId: "T_OPS",
          acceptanceCommand: "ac verify --token sk-proj-1234567890abcdef1234567890abcdef1234567890",
          actor: humanActor,
        }),
      (err: unknown) =>
        err instanceof SecurityGateError &&
        err.code === "SECRET_DETECTED" &&
        !err.message.includes("sk-proj-"),
    );

    // 9. Idempotent replay WITHOUT expectedRevision succeeds, while modified payload with same key conflicts
    const firstPol = setScopedTaskPolicy({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_OPS",
      acceptanceCommand: "node test/tax.test.mjs",
      maxVerifyAttempts: 1,
      idempotencyKey: "pol-idem-1",
      actor: humanActor,
    });
    assert.equal(firstPol.replayed, false);
    const replayPol = setScopedTaskPolicy({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_OPS",
      acceptanceCommand: "node test/tax.test.mjs",
      maxVerifyAttempts: 1,
      idempotencyKey: "pol-idem-1",
      actor: humanActor,
    });
    assert.equal(replayPol.replayed, true);
    assert.equal(replayPol.eventId, firstPol.eventId);
    assert.equal(replayPol.record.revision, firstPol.record.revision);
    assert.throws(
      () =>
        setScopedTaskPolicy({
          cwd: f.repo,
          homeDir: f.home,
          taskId: "T_OPS",
          acceptanceCommand: "node --test test/tax.test.mjs",
          maxVerifyAttempts: 1,
          idempotencyKey: "pol-idem-1",
          actor: humanActor,
        }),
      (err: unknown) => err instanceof IdempotencyConflictError,
    );

    // 10. --strict-first-pass --max-attempts 01 accepted via CLI + clears old proof + completes end-to-end
    claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_OPS", actor: unverifiedActor });
    verifyScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_OPS", actor: unverifiedActor });

    const approved = f.cli(
      [
        "task",
        "set-policy",
        "T_OPS",
        "--acceptance",
        "node --test test/tax.test.mjs",
        "--strict-first-pass",
        "--max-attempts",
        "01",
        "--human-approved-policy",
        "--json",
      ],
      {
        confirmHumanApproval: (req) => {
          assert.equal(req.action, "task.set_policy.acceptance_command");
          assert.ok(req.details.some((d) => d.startsWith("previous_acceptance=")));
          return true;
        },
      },
    );
    assert.equal(approved.code, 0, approved.stderr);

    // Old verification evidence was cleared -> done must fail until re-verified
    assert.throws(
      () => completeScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_OPS", actor: unverifiedActor }),
      (err: unknown) => err instanceof VerificationGateError && err.code === "VERIFICATION_REQUIRED",
    );
    verifyScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_OPS", actor: unverifiedActor });
    const doneRes = completeScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_OPS", actor: unverifiedActor });
    assert.equal(doneRes.record.status, "done");

    // 11. Terminal task rejected BEFORE human approval prompt
    const termCli = f.cli(
      [
        "task",
        "set-policy",
        "T_OPS",
        "--acceptance",
        "node test/tax.test.mjs",
        "--human-approved-policy",
      ],
      {
        confirmHumanApproval: () => {
          approvalCalled = true;
          return true;
        },
      },
    );
    assert.equal(termCli.code, 1);
    assert.equal(approvalCalled, false);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("keeps ac stats compatible with pre-v6/pre-v4 DBs, isolates branch scopes, conserves malformed reasons, and separates quarantines", () => {
  const f = makeFixture();
  try {
    // 1. Scope isolation across two branches
    f.git("checkout", "-q", "-b", "feature/other");
    initProject({ cwd: f.repo, homeDir: f.home, slug: "v140-demo" });
    addScopedMemory({
      cwd: f.repo,
      homeDir: f.home,
      tier: "L1_HOT",
      category: "convention",
      title: "Branch-local proposal",
      body: "Only proposed on feature/other.",
      originWhy: "Scope isolation test (file:README.md:1)",
      triggerCond: "When editing README.md on feature branches",
      proposeOnly: true,
      actor: unverifiedActor,
    });
    f.git("checkout", "-q", "main");

    const mainOnlyStats = getScopedStats({ cwd: f.repo, homeDir: f.home });
    const allScopeStats = getScopedStats({ cwd: f.repo, homeDir: f.home, allScopes: true });
    assert.equal(mainOnlyStats.memories.proposed, 0, "Default stats must not leak another branch's local proposal");
    assert.equal(allScopeStats.memories.proposed, 1, "--all-scopes must aggregate other branch proposals");

    // 2. Manual quarantine vs prompt-injection quarantine + promotion secret block + __proto__ / unknown / future event
    const cleanProp = addScopedMemory({
      cwd: f.repo,
      homeDir: f.home,
      tier: "L2_WARM",
      category: "convention",
      title: "Retirable clean rule",
      body: "No prompt injection here.",
      originWhy: "Manual quarantine test (file:README.md:1)",
      triggerCond: "When editing README.md on feature branches",
      proposeOnly: true,
      actor: unverifiedActor,
    });
    quarantineScopedMemory({
      cwd: f.repo,
      homeDir: f.home,
      entryId: cleanProp.record.entryId,
      expectedRevision: cleanProp.record.revision,
      expectedContentHash: cleanProp.record.contentHash,
      reason: "Retired outdated convention",
      actor: humanActor,
    });

    const rw = openNodeSqliteAdapter(f.scope.dbPath);
    try {
      const insertEvt = (id: string, type: string, payload: string, createdAt: string) => {
        rw.run(
          `INSERT INTO audit_events (
            event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
            entity_revision, event_type, actor_type, actor_id, source_origin,
            idempotency_key, request_fingerprint, schema_version, before_json,
            after_json, payload_json, content_hash, created_at
          ) VALUES (?, 'local-default', ?, ?, 'task', 'T_SYN', 1, ?, 'cli_unverified', 'test', 'test', NULL, NULL, 7, NULL, NULL, ?, ?, ?)`,
          [id, f.scope.projectId, f.scope.scopeId, type, payload, `hash_${id}`, createdAt],
        );
      };
      const nowIso = new Date().toISOString();
      insertEvt("evt_bad1", "task.complete_rejected", "{not-json", nowIso);
      insertEvt("evt_bad2", "task.complete_rejected", "null", nowIso);
      insertEvt("evt_bad3", "task.complete_rejected", JSON.stringify({ reasonCode: "__proto__" }), nowIso);
      insertEvt("evt_bad4", "task.complete_rejected", JSON.stringify({ reasonCode: "raw-arbitrary-text" }), nowIso);
      insertEvt("evt_bad5", "task.complete_rejected", JSON.stringify({ reasonCode: "VERIFICATION_FAILED" }), nowIso);
      insertEvt("evt_future", "task.complete_rejected", JSON.stringify({ reasonCode: "VERIFICATION_FAILED" }), "2099-01-01T00:00:00.000Z");
      insertEvt("evt_promo_secret", "memory.promotion_denied", JSON.stringify({ reasonCode: "SECRET_DETECTED" }), nowIso);
      // Non-L4 active L1 & whitespace-only path_globs_json must NOT inflate verified L1/L2 active counts
      rw.run(
        `INSERT INTO memory_entries (
          entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
          origin_why, trigger_cond, trust_level, state, source_origin, token_count, path_globs_json,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES ('mem_unverified_l1', 'local-default', ?, ?, 'L1_HOT', 'convention', 'Unverified', 'body', 'why', 'trig', 'L2_AGENT_DERIVED', 'active', 'test:raw', 10, '[]', 1, 7, 'h1', ?, ?)`,
        [f.scope.projectId, f.scope.scopeId, nowIso, nowIso],
      );
      rw.run(
        `INSERT INTO memory_entries (
          entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
          origin_why, trigger_cond, trust_level, state, source_origin, token_count, path_globs_json,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES ('mem_blank_glob_l2', 'local-default', ?, ?, 'L2_WARM', 'convention', 'BlankGlob', 'body', 'why', 'trig', 'L4_HUMAN_VERIFIED', 'active', 'test:raw', 10, '[ ]', 1, 7, 'h2', ?, ?)`,
        [f.scope.projectId, f.scope.scopeId, nowIso, nowIso],
      );
    } finally {
      rw.close();
    }

    const day1Stats = getScopedStats({ cwd: f.repo, homeDir: f.home, days: 1 });
    assert.equal(day1Stats.verification.completeRejected, 5, "Future 2099 event must be excluded by --days upper bound");
    const reasonSum = Object.values(day1Stats.verification.completeRejectionReasons).reduce((a, b) => a + b, 0);
    assert.equal(reasonSum, day1Stats.verification.completeRejected, "Reason counts must conserve total rejections");
    assert.deepEqual(
      { ...day1Stats.verification.completeRejectionReasons },
      { CORRUPT_PAYLOAD: 2, UNKNOWN: 2, VERIFICATION_FAILED: 1 },
    );
    assert.equal(day1Stats.security.secretBlocks, 1, "memory.promotion_denied(SECRET_DETECTED) must count as secret block");
    assert.equal(day1Stats.security.memoryQuarantines, 1);
    assert.equal(day1Stats.security.promptInjectionQuarantines, 0, "Manual quarantine must not count as prompt injection");
    assert.equal(day1Stats.memories.l1Active, 0);
    assert.equal(day1Stats.memories.l2ScopedActive, 0);

    // 3. Pre-v6 (v5) and Pre-v4 (v3) read-only legacy DB compatibility
    for (const maxVer of [5, 3]) {
      const legacyRoot = mkdtempSync(join(tmpdir(), `ac-legacy-v${maxVer}-`));
      const legacyRepo = join(legacyRoot, "repo");
      const legacyHome = join(legacyRoot, "home");
      try {
        mkdirSync(legacyRepo, { recursive: true });
        execFileSync("git", ["init", "-q", "-b", "main"], { cwd: legacyRepo });
        execFileSync("git", ["config", "user.email", "t@e.local"], { cwd: legacyRepo });
        execFileSync("git", ["config", "user.name", "T"], { cwd: legacyRepo });
        writeFileSync(join(legacyRepo, "README.md"), "# Legacy\n");
        execFileSync("git", ["add", "."], { cwd: legacyRepo });
        execFileSync("git", ["commit", "-qm", "init"], { cwd: legacyRepo });

        initProject({ cwd: legacyRepo, homeDir: legacyHome, slug: `legacy-v${maxVer}` });
        const b = resolveBoundScope({ cwd: legacyRepo, homeDir: legacyHome });
        // Rebuild state.db strictly up to maxVer (no path_globs_json in v5, no memory_entries in v3)
        rmSync(b.dbPath, { force: true });
        rmSync(`${b.dbPath}-wal`, { force: true });
        rmSync(`${b.dbPath}-shm`, { force: true });
        const legacyDb = openNodeSqliteAdapter(b.dbPath);
        try {
          runMigrations(
            legacyDb,
            CORE_MIGRATIONS.filter((m) => m.version <= maxVer),
          );
          const now = new Date().toISOString();
          legacyDb.run(
            `INSERT INTO projects (project_id, workspace_id, slug, canonical_root_path, state, token_budget, revision, schema_version, content_hash, created_at, updated_at)
             VALUES (?, 'local-default', ?, ?, 'ACTIVE', 2400, 1, ?, 'h', ?, ?)`,
            [b.projectId, b.slug, b.worktreePath, maxVer, now, now],
          );
          legacyDb.run(
            `INSERT INTO scopes (scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id, clone_root_path, worktree_path, git_ref, revision, schema_version, content_hash, created_at, updated_at)
             VALUES (?, 'local-default', ?, ?, ?, ?, ?, ?, 1, ?, 'h', ?, ?)`,
            [b.scopeId, b.projectId, b.cloneInstanceId, b.worktreeInstanceId, b.cloneRootPath, b.worktreePath, b.gitRef, maxVer, now, now],
          );
        } finally {
          legacyDb.close();
        }
        const legacyStats = getScopedStats({ cwd: legacyRepo, homeDir: legacyHome });
        assert.equal(legacyStats.memories.l2ScopedActive, 0);
        assert.equal(legacyStats.tasks.total, 0);
      } finally {
        rmSync(legacyRoot, { recursive: true, force: true });
      }
    }
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("closes Round-2 audit findings: cross-project symlink TOCTOU, fresh-key lock, legacy secret redaction, branch active stats, and audit failure visibility", () => {
  const fA = makeFixture("proj-a");
  const fB = makeFixture("proj-b");
  const linkRoot = mkdtempSync(join(tmpdir(), "ac-r2-link-"));
  try {
    // 1. B-01: Cross-project symlink switch during human approval MUST abort with zero writes to A or B
    addScopedTask({ cwd: fA.repo, homeDir: fA.home, taskId: "T_SAME", title: "Title A", actor: unverifiedActor });
    addScopedTask({ cwd: fB.repo, homeDir: fB.home, taskId: "T_SAME", title: "Title B", actor: unverifiedActor });

    if (process.platform !== "win32") {
      const linkPath = join(linkRoot, "active-repo");
      symlinkSync(fA.repo, linkPath);
      let stdout = "";
      let stderr = "";
      const code = runCli(
        [
          "task",
          "set-policy",
          "T_SAME",
          "--acceptance",
          "node test/tax.test.mjs",
          "--human-approved-policy",
          "--cwd",
          linkPath,
          "--home",
          fA.home,
        ],
        {
          stdout: (s) => { stdout += s; },
          stderr: (s) => { stderr += s; },
          confirmHumanApproval: () => {
            // Repoint symlink from A to B while human is approving A
            unlinkSync(linkPath);
            symlinkSync(fB.repo, linkPath);
            // Also ensure B's DB is visible under fA.home to simulate shared AGENTCARRY_HOME
            return true;
          },
        },
      );
      assert.equal(code, 1);
      assert.ok(!stdout.includes("Updated acceptance policy"));
      assert.match(stderr, /Bound target scope changed|Local state DB not initialized/);
      // Verify using shared home dir (exact cross-project case)
      const sharedHome = join(linkRoot, "shared-home");
      initProject({ cwd: fA.repo, homeDir: sharedHome, slug: "proj-a" });
      initProject({ cwd: fB.repo, homeDir: sharedHome, slug: "proj-b" });
      addScopedTask({ cwd: fA.repo, homeDir: sharedHome, taskId: "T_SH", title: "Shared A", actor: unverifiedActor });
      addScopedTask({ cwd: fB.repo, homeDir: sharedHome, taskId: "T_SH", title: "Shared B", actor: unverifiedActor });
      unlinkSync(linkPath);
      symlinkSync(fA.repo, linkPath);
      let shErr = "";
      const shCode = runCli(
        [
          "task",
          "set-policy",
          "T_SH",
          "--acceptance",
          "node test/tax.test.mjs",
          "--human-approved-policy",
          "--cwd",
          linkPath,
          "--home",
          sharedHome,
        ],
        {
          stdout: () => {},
          stderr: (s) => { shErr += s; },
          confirmHumanApproval: () => {
            unlinkSync(linkPath);
            symlinkSync(fB.repo, linkPath);
            return true;
          },
        },
      );
      assert.equal(shCode, 1);
      assert.match(shErr, /Bound target scope changed/);
      const dbA = openNodeSqliteAdapter(resolveBoundScope({ cwd: fA.repo, homeDir: sharedHome }).dbPath, { readOnly: true });
      const dbB = openNodeSqliteAdapter(resolveBoundScope({ cwd: fB.repo, homeDir: sharedHome }).dbPath, { readOnly: true });
      try {
        assert.equal(new AgentCarryStore(dbA).getTask(resolveBoundScope({ cwd: fA.repo, homeDir: sharedHome }).projectId, resolveBoundScope({ cwd: fA.repo, homeDir: sharedHome }).scopeId, "T_SH")?.acceptanceCommand, null);
        assert.equal(new AgentCarryStore(dbB).getTask(resolveBoundScope({ cwd: fB.repo, homeDir: sharedHome }).projectId, resolveBoundScope({ cwd: fB.repo, homeDir: sharedHome }).scopeId, "T_SH")?.acceptanceCommand, null);
      } finally {
        dbA.close();
        dbB.close();
      }
    }

    // 2. B-02 / R2-M2: Fresh unused idempotency key MUST still enforce approval revision lock
    addScopedTask({ cwd: fA.repo, homeDir: fA.home, taskId: "T_FRESH_KEY", title: "Fresh key TOCTOU", actor: unverifiedActor });
    const freshKeyToctou = fA.cli(
      [
        "task",
        "set-policy",
        "T_FRESH_KEY",
        "--acceptance",
        "node test/tax.test.mjs",
        "--idempotency-key",
        "brand-new-key-1",
        "--human-approved-policy",
      ],
      {
        confirmHumanApproval: () => {
          setScopedTaskPolicy({
            cwd: fA.repo,
            homeDir: fA.home,
            taskId: "T_FRESH_KEY",
            acceptanceCommand: "node --test test/tax.test.mjs",
            actor: humanActor,
          });
          return true;
        },
      },
    );
    assert.equal(freshKeyToctou.code, 1);
    assert.match(freshKeyToctou.stderr, /Stale revision/i);

    // 3. H-02: Legacy secret in previous_acceptance redacted in prompt + ESC/Bidi in nonexistent taskId stripped from stderr + task add pre-approval scan
    const rwA = openNodeSqliteAdapter(fA.scope.dbPath);
    try {
      rwA.run(
        "UPDATE tasks SET acceptance_command = ? WHERE task_id = 'T_SAME'",
        ["node test/tax.test.mjs --key sk-proj-1234567890abcdef1234567890abcdef1234567890"],
      );
    } finally {
      rwA.close();
    }
    let capturedDetails: readonly string[] = [];
    const redactRes = fA.cli(
      [
        "task",
        "set-policy",
        "T_SAME",
        "--acceptance",
        "node test/tax.test.mjs",
        "--human-approved-policy",
      ],
      {
        confirmHumanApproval: (req) => {
          capturedDetails = req.details;
          return false;
        },
      },
    );
    assert.equal(redactRes.code, 1);
    assert.ok(capturedDetails.every((d) => !d.includes("sk-proj-")), "Historical secret must be redacted in prompt");
    assert.ok(capturedDetails.includes("previous_acceptance=[REDACTED_SECRET]"));

    const badIdRes = fA.cli([
      "task",
      "set-policy",
      "NO_SUCH_\x1b[2K\u202eTASK",
      "--acceptance",
      "node test/tax.test.mjs",
      "--human-approved-policy",
    ]);
    assert.equal(badIdRes.code, 1);
    assert.ok(!/[\x1b\u202e]/.test(badIdRes.stderr), "stderr must not echo ESC or Bidi controls");

    let addPromptFired = false;
    const secretAddRes = fA.cli(
      [
        "task",
        "add",
        "Secret add check",
        "--acceptance",
        "node test/tax.test.mjs --key sk-proj-1234567890abcdef1234567890abcdef1234567890",
        "--human-approved-policy",
      ],
      {
        confirmHumanApproval: () => {
          addPromptFired = true;
          return true;
        },
      },
    );
    assert.equal(secretAddRes.code, 1);
    assert.equal(addPromptFired, false);
    assert.ok(!secretAddRes.stderr.includes("sk-proj-"));

    // 4. M-02 / R2-M1: Active L1/L2 rules promoted on feature branch MUST show in main's default ac stats (matching ac prime)
    fB.git("checkout", "-q", "-b", "feature/rules");
    initProject({ cwd: fB.repo, homeDir: fB.home, slug: "proj-b" });
    const l1Prop = addScopedMemory({
      cwd: fB.repo,
      homeDir: fB.home,
      tier: "L1_HOT",
      category: "decision",
      title: "Branch-created L1 decision",
      body: "Always use deterministic rounding.",
      originWhy: "Cross-branch active rule test (file:src/billing/tax.js:1)",
      triggerCond: "When editing billing logic",
      proposeOnly: true,
      actor: unverifiedActor,
    });
    promoteScopedMemory({
      cwd: fB.repo,
      homeDir: fB.home,
      entryId: l1Prop.record.entryId,
      expectedRevision: l1Prop.record.revision,
      expectedContentHash: l1Prop.record.contentHash,
      actor: humanActor,
    });
    const l2Prop = addScopedMemory({
      cwd: fB.repo,
      homeDir: fB.home,
      tier: "L2_WARM",
      category: "convention",
      title: "Branch-created L2 rule",
      body: "Guard tax path.",
      originWhy: "Cross-branch active L2 test (file:src/billing/tax.js:1)",
      triggerCond: "When editing src/billing/**",
      pathGlobs: ["src/billing/**"],
      proposeOnly: true,
      actor: unverifiedActor,
    });
    promoteScopedMemory({
      cwd: fB.repo,
      homeDir: fB.home,
      entryId: l2Prop.record.entryId,
      expectedRevision: l2Prop.record.revision,
      expectedContentHash: l2Prop.record.contentHash,
      actor: humanActor,
    });
    // Also add an unapproved local proposal on feature/rules -> must remain hidden on main
    addScopedMemory({
      cwd: fB.repo,
      homeDir: fB.home,
      tier: "L2_WARM",
      category: "convention",
      title: "Local branch proposal",
      body: "Still proposed on feature/rules.",
      originWhy: "Scope isolation test (file:README.md:1)",
      triggerCond: "When editing README.md",
      proposeOnly: true,
      actor: unverifiedActor,
    });
    fB.git("checkout", "-q", "main");

    const mainPrime = primeScope({ cwd: fB.repo, homeDir: fB.home, paths: ["src/billing/tax.js"] });
    const mainStats = getScopedStats({ cwd: fB.repo, homeDir: fB.home });
    const allStats = getScopedStats({ cwd: fB.repo, homeDir: fB.home, allScopes: true });
    assert.equal(mainPrime.deliveredScopedL2.length, 1);
    assert.equal(mainStats.memories.l1Active, 1, "Project-shared active L1 must appear on main default stats");
    assert.equal(mainStats.memories.l2ScopedActive, 1, "Project-shared active L2 must appear on main default stats");
    assert.equal(mainStats.memories.proposed, 0, "Other branch proposed entry must stay hidden on main");
    assert.equal(allStats.memories.proposed, 1, "--all-scopes includes other branch proposed entry");

    // 5. M-03 / R2-L1: Snapshot audit write failure exposed via sanitized details + runtime reasonCode validation
    addScopedTask({
      cwd: fB.repo,
      homeDir: fB.home,
      taskId: "T_AUDIT_FAIL",
      title: "Audit trigger failure test",
      acceptanceCommand: "node test/tax.test.mjs",
      actor: humanActor,
    });
    claimScopedTask({ cwd: fB.repo, homeDir: fB.home, taskId: "T_AUDIT_FAIL", actor: unverifiedActor });
    const rwB = openNodeSqliteAdapter(fB.scope.dbPath);
    try {
      const storeB = new AgentCarryStore(rwB);
      assert.throws(
        () =>
          storeB.recordTaskCompleteRejection({
            projectId: fB.scope.projectId,
            scopeId: fB.scope.scopeId,
            taskId: "T_AUDIT_FAIL",
            expectedRevision: 2,
            reasonCode: "NOT_A_REAL_CODE" as never,
            actor: unverifiedActor,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "INVALID_REJECTION_REASON",
      );
      rwB.exec(
        "CREATE TRIGGER block_reject_insert BEFORE INSERT ON audit_events WHEN NEW.event_type = 'task.complete_rejected' BEGIN SELECT RAISE(ABORT, 'simulated disk failure'); END;",
      );
    } finally {
      rwB.close();
    }
    fB.git("update-index", "--assume-unchanged", "README.md");
    try {
      assert.throws(
        () => completeScopedTask({ cwd: fB.repo, homeDir: fB.home, taskId: "T_AUDIT_FAIL", actor: unverifiedActor }),
        (err: unknown) =>
          err instanceof VerificationGateError &&
          err.code === "GIT_INDEX_FLAGGED_PATHS" &&
          err.details?.auditRecorded === false &&
          err.details?.auditFailureReason === "AUDIT_WRITE_FAILED",
      );
    } finally {
      fB.git("update-index", "--no-assume-unchanged", "README.md");
    }
  } finally {
    rmSync(fA.root, { recursive: true, force: true });
    rmSync(fB.root, { recursive: true, force: true });
    rmSync(linkRoot, { recursive: true, force: true });
  }
});

function makeCliIo(confirmHumanApproval?: NonNullable<CliIo["confirmHumanApproval"]>) {
  let stdout = "";
  let stderr = "";
  const io: CliIo = {
    stdout: (s) => {
      stdout += s;
    },
    stderr: (s) => {
      stderr += s;
    },
    ...(confirmHumanApproval ? { confirmHumanApproval } : {}),
  };
  return { io, out: () => stdout, err: () => stderr };
}

it("closes Round-3 audit findings: explicit future rev lock, task add cross-project TOCTOU, signal secret leak, arg redaction, CLI/MCP audit visibility, cross-branch quarantined/superseded stats, and unified retry validation", async () => {
  const fA = makeFixture("r3-proj-a");
  const fB = makeFixture("r3-proj-b");
  const sharedHome = fA.home;
  const linkRoot = mkdtempSync(join(tmpdir(), "ac-r3-link-"));
  const repoLink = join(linkRoot, "active-repo");
  const fakeSecret = "ghp_1234567890abcdefghijklmnopqrstuvwx99";
  const cliDistPath = resolve(process.cwd(), "dist/cli/index.js");

  try {
    // Register fB under sharedHome so both projects coexist under one AgentCarry home
    initProject({ cwd: fB.repo, homeDir: sharedHome, slug: "r3-proj-b" });

    // 1. B-01 (P0): Fresh key + omitted / explicit rev=1 / explicit future rev=2 under concurrent update during approval
    for (const [caseName, extraArgs] of [
      ["omitted", []],
      ["explicit-1", ["--expected-revision", "1"]],
      ["explicit-2", ["--expected-revision", "2"]],
    ] as const) {
      const taskId = `T_B01_${caseName}`;
      addScopedTask({
        cwd: fA.repo,
        homeDir: sharedHome,
        taskId,
        title: `B-01 ${caseName}`,
        actor: unverifiedActor,
      });
      const io = makeCliIo(() => {
        // Concurrent update bumps revision 1 -> 2 while human is reviewing rev=1
        setScopedTaskPolicy({
          cwd: fA.repo,
          homeDir: sharedHome,
          taskId,
          acceptanceCommand: "node test/tax.test.mjs",
          actor: humanActor,
        });
        return true;
      });
      const code = runCli(
        [
          "task",
          "set-policy",
          taskId,
          "--acceptance",
          "npm test",
          ...extraArgs,
          "--idempotency-key",
          `fresh-b01-${caseName}`,
          "--human-approved-policy",
          "--cwd",
          fA.repo,
          "--home",
          sharedHome,
        ],
        io.io,
      );
      assert.equal(code, 1, `B-01 case=${caseName} must not overwrite concurrent rev=2`);
      const after = showScopedTask({ cwd: fA.repo, homeDir: sharedHome, taskId }).task;
      assert.equal(after.revision, 2, `B-01 case=${caseName} must keep rev=2`);
      assert.equal(
        after.acceptanceCommand,
        "node test/tax.test.mjs",
        `B-01 case=${caseName} must preserve concurrent policy`,
      );
    }

    // 2. B-01 replay (P1): Existing key replay succeeds even when approvalRevision (2) != beforeJson.revision (1),
    //    while mutating command or maxAttempts with the same key conflicts.
    addScopedTask({
      cwd: fA.repo,
      homeDir: sharedHome,
      taskId: "T_B01_REPLAY",
      title: "B-01 idempotent replay",
      actor: unverifiedActor,
    });
    const firstIo = makeCliIo(() => true);
    assert.equal(
      runCli(
        [
          "task",
          "set-policy",
          "T_B01_REPLAY",
          "--acceptance",
          "node test/tax.test.mjs",
          "--max-attempts",
          "2",
          "--idempotency-key",
          "idem-b01-replay",
          "--human-approved-policy",
          "--cwd",
          fA.repo,
          "--home",
          sharedHome,
          "--json",
        ],
        firstIo.io,
      ),
      0,
      firstIo.err(),
    );
    const firstJson = JSON.parse(firstIo.out()) as { eventId: string; record: { revision: number }; replayed: boolean };
    assert.equal(firstJson.replayed, false);
    assert.equal(firstJson.record.revision, 2);

    const replayIo = makeCliIo(() => true);
    assert.equal(
      runCli(
        [
          "task",
          "set-policy",
          "T_B01_REPLAY",
          "--acceptance",
          "node test/tax.test.mjs",
          "--max-attempts",
          "2",
          "--idempotency-key",
          "idem-b01-replay",
          "--human-approved-policy",
          "--cwd",
          fA.repo,
          "--home",
          sharedHome,
          "--json",
        ],
        replayIo.io,
      ),
      0,
      replayIo.err(),
    );
    const replayJson = JSON.parse(replayIo.out()) as { eventId: string; record: { revision: number }; replayed: boolean };
    assert.equal(replayJson.replayed, true);
    assert.equal(replayJson.eventId, firstJson.eventId);
    assert.equal(replayJson.record.revision, 2);

    const conflictCmdIo = makeCliIo(() => true);
    assert.equal(
      runCli(
        [
          "task",
          "set-policy",
          "T_B01_REPLAY",
          "--acceptance",
          "npm test",
          "--max-attempts",
          "2",
          "--idempotency-key",
          "idem-b01-replay",
          "--human-approved-policy",
          "--cwd",
          fA.repo,
          "--home",
          sharedHome,
        ],
        conflictCmdIo.io,
      ),
      1,
    );
    const conflictCapIo = makeCliIo(() => true);
    assert.equal(
      runCli(
        [
          "task",
          "set-policy",
          "T_B01_REPLAY",
          "--acceptance",
          "node test/tax.test.mjs",
          "--max-attempts",
          "3",
          "--idempotency-key",
          "idem-b01-replay",
          "--human-approved-policy",
          "--cwd",
          fA.repo,
          "--home",
          sharedHome,
        ],
        conflictCapIo.io,
      ),
      1,
    );

    // 3. B-02 (P0): `ac task add --human-approved-policy` cross-project symlink switch during approval
    if (process.platform !== "win32") {
      const beforeCountA = listScopedTasks({ cwd: fA.repo, homeDir: sharedHome }).tasks.length;
      const beforeCountB = listScopedTasks({ cwd: fB.repo, homeDir: sharedHome }).tasks.length;
      symlinkSync(fA.repo, repoLink, "dir");
      let seenDetails: readonly string[] = [];
      const addSwitchIo = makeCliIo((req) => {
        seenDetails = req.details;
        unlinkSync(repoLink);
        symlinkSync(fB.repo, repoLink, "dir");
        return true;
      });
      const addSwitchCode = runCli(
        [
          "task",
          "add",
          "Cross-project switch task",
          "--id",
          "T_B02_SWITCH",
          "--acceptance",
          "npm test",
          "--human-approved-policy",
          "--cwd",
          repoLink,
          "--home",
          sharedHome,
        ],
        addSwitchIo.io,
      );
      assert.equal(addSwitchCode, 1, "task add must abort when symlink switches project during approval");
      assert.match(addSwitchIo.err(), /Bound target scope changed during human approval/);
      assert.equal(
        seenDetails.some((line) => line.startsWith("project=r3-proj-a")),
        true,
        "task add approval prompt must show bound project",
      );
      assert.equal(
        seenDetails.some((line) => line.startsWith("scope=")),
        true,
        "task add approval prompt must show bound scope",
      );
      assert.equal(
        listScopedTasks({ cwd: fA.repo, homeDir: sharedHome }).tasks.length,
        beforeCountA,
        "Project A must have 0 new tasks",
      );
      assert.equal(
        listScopedTasks({ cwd: fB.repo, homeDir: sharedHome }).tasks.length,
        beforeCountB,
        "Project B must have 0 new tasks",
      );
    }

    // 4. H-02 (P1) & M-02 (P2): Invalid --priority, unknown option, and --max-attempts 1001 fail BEFORE approval with zero secret/ctrl echo
    let promptCalls = 0;
    const countIo = () =>
      makeCliIo(() => {
        promptCalls += 1;
        return true;
      });

    const badPriorityIo = countIo();
    const badPriorityCode = runCli(
      [
        "task",
        "add",
        "Bad priority test",
        "--priority",
        `${fakeSecret}\u001b[31m\u202eP9`,
        "--acceptance",
        "npm test",
        "--human-approved-policy",
        "--cwd",
        fA.repo,
        "--home",
        sharedHome,
      ],
      badPriorityIo.io,
    );
    assert.equal(badPriorityCode, 2);
    assert.equal(promptCalls, 0);
    assert.doesNotMatch(badPriorityIo.err(), /ghp_/);
    assert.equal(/[\u001b\u202e]/.test(badPriorityIo.err()), false);

    const badOptIo = countIo();
    const badOptCode = runCli(
      [
        "task",
        "set-policy",
        "T_B01_REPLAY",
        `--${fakeSecret}\u001b[31m\u202e`,
        "--acceptance",
        "npm test",
        "--human-approved-policy",
        "--cwd",
        fA.repo,
        "--home",
        sharedHome,
      ],
      badOptIo.io,
    );
    assert.equal(badOptCode, 2);
    assert.equal(promptCalls, 0);
    assert.doesNotMatch(badOptIo.err(), /ghp_/);
    assert.equal(/[\u001b\u202e]/.test(badOptIo.err()), false);

    const badMaxIo = countIo();
    const badMaxCode = runCli(
      [
        "task",
        "add",
        "Excessive max attempts",
        "--acceptance",
        "npm test",
        "--max-attempts",
        "1001",
        "--human-approved-policy",
        "--cwd",
        fA.repo,
        "--home",
        sharedHome,
      ],
      badMaxIo.io,
    );
    assert.equal(badMaxCode, 2);
    assert.equal(promptCalls, 0, "M-02: task add --max-attempts 1001 must fail before human approval");

    // 5. H-01 (P1): Failed verification evidence with tainted `signal` (secret + Bidi) rejected without echoing in CLI, MCP, or audit
    addScopedTask({
      cwd: fA.repo,
      homeDir: sharedHome,
      taskId: "T_H01_SIG",
      title: "Tainted signal evidence",
      acceptanceCommand: "node test/tax.test.mjs",
      actor: humanActor,
    });
    claimScopedTask({ cwd: fA.repo, homeDir: sharedHome, taskId: "T_H01_SIG", actor: unverifiedActor });
    const verifiedH01 = verifyScopedTask({
      cwd: fA.repo,
      homeDir: sharedHome,
      taskId: "T_H01_SIG",
      actor: unverifiedActor,
    });
    const taintedEvidence = {
      ...verifiedH01.evidence,
      passed: false,
      exitCode: -1,
      signal: `SIG_${fakeSecret}\u202e`,
    };
    const dbH01 = openNodeSqliteAdapter(fA.scope.dbPath);
    try {
      dbH01.run(
        "UPDATE tasks SET verification_evidence_json = ? WHERE task_id = 'T_H01_SIG'",
        [JSON.stringify(taintedEvidence)],
      );
    } finally {
      dbH01.close();
    }
    const cliSigIo = makeCliIo(() => false);
    const cliSigCode = runCli(
      ["task", "done", "T_H01_SIG", "--cwd", fA.repo, "--home", sharedHome],
      cliSigIo.io,
    );
    assert.equal(cliSigCode, 1);
    assert.doesNotMatch(cliSigIo.err(), /ghp_/);
    assert.equal(/\u202e/.test(cliSigIo.err()), false);

    // 6. M-01 (P2) + H-01 via real CLI (`--json` & text) and real stdio MCP client
    addScopedTask({
      cwd: fA.repo,
      homeDir: sharedHome,
      taskId: "T_M01_AUDIT",
      title: "CLI and MCP audit failure visibility",
      acceptanceCommand: "node test/tax.test.mjs",
      actor: humanActor,
    });
    claimScopedTask({ cwd: fA.repo, homeDir: sharedHome, taskId: "T_M01_AUDIT", actor: unverifiedActor });

    const mcpTransport = new StdioClientTransport({
      command: process.execPath,
      args: [cliDistPath, "mcp", "--cwd", fA.repo, "--home", sharedHome],
      stderr: "pipe",
    });
    const mcpClient = new Client({ name: "r3-audit-test", version: "1.0.0" });
    await mcpClient.connect(mcpTransport);
    try {
      // H-01 via real MCP client
      const mcpSigRes = await mcpClient.callTool({
        name: "carry_task_done",
        arguments: { task_id: "T_H01_SIG" },
      });
      assert.equal(mcpSigRes.isError, true);
      const mcpSigText = (mcpSigRes.content as Array<{ text?: string }>)[0]?.text ?? "";
      assert.doesNotMatch(mcpSigText, /ghp_/);
      assert.equal(/\u202e/.test(mcpSigText), false);
      const mcpSigJson = JSON.parse(mcpSigText) as { error: { code: string } };
      assert.equal(mcpSigJson.error.code, "INVALID_VERIFICATION_EVIDENCE");

      // M-01 normal snapshot rejection (auditRecorded: true) via CLI --json and MCP
      fA.git("update-index", "--assume-unchanged", "README.md");
      try {
        const cliNormalJsonIo = makeCliIo(() => false);
        assert.equal(
          runCli(
            ["task", "done", "T_M01_AUDIT", "--cwd", fA.repo, "--home", sharedHome, "--json"],
            cliNormalJsonIo.io,
          ),
          1,
        );
        const cliNormalErr = JSON.parse(cliNormalJsonIo.err()) as {
          error: { code: string; auditRecorded: boolean; auditFailureReason?: string };
        };
        assert.equal(cliNormalErr.error.code, "GIT_INDEX_FLAGGED_PATHS");
        assert.equal(cliNormalErr.error.auditRecorded, true);
        assert.equal(cliNormalErr.error.auditFailureReason, undefined);

        const mcpNormalRes = await mcpClient.callTool({
          name: "carry_task_done",
          arguments: { task_id: "T_M01_AUDIT" },
        });
        assert.equal(mcpNormalRes.isError, true);
        const mcpNormalErr = JSON.parse(
          (mcpNormalRes.content as Array<{ text?: string }>)[0]?.text ?? "{}",
        ) as { error: { code: string; auditRecorded: boolean; auditFailureReason?: string; flaggedPaths?: unknown } };
        assert.equal(mcpNormalErr.error.code, "GIT_INDEX_FLAGGED_PATHS");
        assert.equal(mcpNormalErr.error.auditRecorded, true);
        assert.equal(mcpNormalErr.error.auditFailureReason, undefined);
        assert.equal(mcpNormalErr.error.flaggedPaths, undefined, "Raw details must not leak to MCP");

        // Now block audit insert via trigger -> both CLI --json, CLI text, and MCP must report auditRecorded=false + AUDIT_WRITE_FAILED
        const rwA = openNodeSqliteAdapter(fA.scope.dbPath);
        try {
          rwA.exec(
            "CREATE TRIGGER r3_block_reject_insert BEFORE INSERT ON audit_events WHEN NEW.event_type = 'task.complete_rejected' BEGIN SELECT RAISE(ABORT, 'simulated disk error'); END;",
          );
        } finally {
          rwA.close();
        }
        try {
          const cliFailJsonIo = makeCliIo(() => false);
          assert.equal(
            runCli(
              ["task", "done", "T_M01_AUDIT", "--cwd", fA.repo, "--home", sharedHome, "--json"],
              cliFailJsonIo.io,
            ),
            1,
          );
          const cliFailErr = JSON.parse(cliFailJsonIo.err()) as {
            error: { code: string; auditRecorded: boolean; auditFailureReason?: string };
          };
          assert.equal(cliFailErr.error.code, "GIT_INDEX_FLAGGED_PATHS");
          assert.equal(cliFailErr.error.auditRecorded, false);
          assert.equal(cliFailErr.error.auditFailureReason, "AUDIT_WRITE_FAILED");

          const cliFailTextIo = makeCliIo(() => false);
          assert.equal(
            runCli(["task", "done", "T_M01_AUDIT", "--cwd", fA.repo, "--home", sharedHome], cliFailTextIo.io),
            1,
          );
          assert.match(cliFailTextIo.err(), /auditRecorded=false, auditFailureReason=AUDIT_WRITE_FAILED/);

          const mcpFailRes = await mcpClient.callTool({
            name: "carry_task_done",
            arguments: { task_id: "T_M01_AUDIT" },
          });
          assert.equal(mcpFailRes.isError, true);
          const mcpFailErr = JSON.parse(
            (mcpFailRes.content as Array<{ text?: string }>)[0]?.text ?? "{}",
          ) as { error: { code: string; auditRecorded: boolean; auditFailureReason?: string } };
          assert.equal(mcpFailErr.error.code, "GIT_INDEX_FLAGGED_PATHS");
          assert.equal(mcpFailErr.error.auditRecorded, false);
          assert.equal(mcpFailErr.error.auditFailureReason, "AUDIT_WRITE_FAILED");
        } finally {
          const rwDrop = openNodeSqliteAdapter(fA.scope.dbPath);
          try {
            rwDrop.exec("DROP TRIGGER IF EXISTS r3_block_reject_insert;");
          } finally {
            rwDrop.close();
          }
        }
      } finally {
        fA.git("update-index", "--no-assume-unchanged", "README.md");
      }
    } finally {
      await mcpClient.close();
    }

    // 7. Cross-branch quarantined & superseded stats isolation (P2)
    fB.git("checkout", "-q", "-b", "feature/r3-mem-states");
    initProject({ cwd: fB.repo, homeDir: sharedHome });
    const qProp = addScopedMemory({
      cwd: fB.repo,
      homeDir: sharedHome,
      tier: "L2_WARM",
      category: "convention",
      title: "Branch quarantined candidate",
      body: "Candidate to quarantine on feature branch.",
      originWhy: "Cross-branch quarantine stats test (file:README.md:1)",
      triggerCond: "When editing README.md",
      proposeOnly: true,
      actor: unverifiedActor,
    });
    quarantineScopedMemory({
      cwd: fB.repo,
      homeDir: sharedHome,
      entryId: qProp.record.entryId,
      expectedRevision: qProp.record.revision,
      reason: "Test cross-branch quarantine isolation",
      actor: humanActor,
    });
    const supOld = addScopedMemory({
      cwd: fB.repo,
      homeDir: sharedHome,
      tier: "L2_WARM",
      category: "convention",
      title: "Branch superseded rule",
      body: "Old branch rule.",
      originWhy: "Cross-branch superseded stats test (file:README.md:1)",
      triggerCond: "When editing README.md",
      proposeOnly: true,
      actor: unverifiedActor,
    });
    const bScope = resolveBoundScope({ cwd: fB.repo, homeDir: sharedHome });
    const rwB = openNodeSqliteAdapter(bScope.dbPath);
    try {
      rwB.run(
        "UPDATE memory_entries SET state = 'superseded' WHERE entry_id = ?",
        [supOld.record.entryId],
      );
    } finally {
      rwB.close();
    }
    fB.git("checkout", "-q", "main");
    const bMainStats = getScopedStats({ cwd: fB.repo, homeDir: sharedHome });
    const bAllStats = getScopedStats({ cwd: fB.repo, homeDir: sharedHome, allScopes: true });
    assert.equal(bMainStats.memories.quarantined, 0, "Other-branch quarantined entry stays isolated on main");
    assert.equal(bMainStats.memories.superseded, 0, "Other-branch superseded entry stays isolated on main");
    assert.equal(bAllStats.memories.quarantined, 1, "--all-scopes aggregates other-branch quarantined entry");
    assert.equal(bAllStats.memories.superseded, 1, "--all-scopes aggregates other-branch superseded entry");
  } finally {
    rmSync(fA.root, { recursive: true, force: true });
    rmSync(fB.root, { recursive: true, force: true });
    rmSync(linkRoot, { recursive: true, force: true });
  }
});

it("closes Round-4 audit findings: centralized MCP arg sanitization, path-free GIT_INDEX_FLAGGED_PATHS messages, evidence-first composite priority, full audit column scan, and extractControlledAuditDetails whitelist", async () => {
  const f = makeFixture("r4-audit");
  const fakeSecret = "ghp_9876543210zyxwvutsrqponmlkjihgfedc11";
  const taintedPayload = `${fakeSecret}\u001b[31m\u202e`;
  const uniqueMarkerFile = "r4-unique-marker-7731.txt";
  const cliDistPath = resolve(process.cwd(), "dist/cli/index.js");

  try {
    // 1. P2: extractControlledAuditDetails whitelist unit checks
    assert.equal(
      extractControlledAuditDetails(
        new VerificationGateError("GIT_INDEX_FLAGGED_PATHS", "msg", {
          auditRecorded: "true" as unknown as boolean,
          auditFailureReason: "AUDIT_WRITE_FAILED",
          flaggedPaths: ["secret/path.txt"],
        }),
      ),
      undefined,
      "Non-boolean auditRecorded must return undefined",
    );
    assert.deepEqual(
      extractControlledAuditDetails(
        new VerificationGateError("GIT_INDEX_FLAGGED_PATHS", "msg", {
          auditRecorded: false,
          auditFailureReason: "ARBITRARY_UNTRUSTED_REASON",
          flaggedPaths: ["secret/path.txt"],
          extra: fakeSecret,
        }),
      ),
      { auditRecorded: false },
      "Unknown auditFailureReason and extra fields must be stripped",
    );
    assert.deepEqual(
      extractControlledAuditDetails(
        new VerificationGateError("GIT_INDEX_FLAGGED_PATHS", "msg", {
          auditRecorded: false,
          auditFailureReason: "AUDIT_WRITE_FAILED",
          flaggedPaths: ["secret/path.txt"],
        }),
      ),
      { auditRecorded: false, auditFailureReason: "AUDIT_WRITE_FAILED" },
    );

    // Prepare tracked unique marker file for R4-M01 and tasks for R4-M02
    writeFileSync(join(f.repo, uniqueMarkerFile), "marker\n");
    f.git("add", uniqueMarkerFile);
    f.git("commit", "-qm", "add unique marker file");

    addScopedTask({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_R4_FLAG",
      title: "R4 flagged path message test",
      acceptanceCommand: "node test/tax.test.mjs",
      actor: humanActor,
    });
    claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_R4_FLAG", actor: unverifiedActor });

    addScopedTask({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_R4_COMP",
      title: "R4 composite invalid signal + dirty protected path",
      acceptanceCommand: "node test/tax.test.mjs",
      actor: humanActor,
    });
    claimScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_R4_COMP", actor: unverifiedActor });
    const compVerified = verifyScopedTask({
      cwd: f.repo,
      homeDir: f.home,
      taskId: "T_R4_COMP",
      actor: unverifiedActor,
    });

    const mcpTransport = new StdioClientTransport({
      command: process.execPath,
      args: [cliDistPath, "mcp", "--cwd", f.repo, "--home", f.home],
      stderr: "pipe",
    });
    const mcpClient = new Client({ name: "r4-audit-test", version: "1.0.0" });
    await mcpClient.connect(mcpTransport);
    try {
      // 2. R4-H01 (P1): MCP direct parameter errors (invalid status, tier, category, unknown arg key)
      const mcpCases = [
        {
          name: "carry_task_list",
          arguments: { status: taintedPayload },
          expectedCode: "INVALID_MCP_ARGUMENT",
        },
        {
          name: "carry_task_list",
          arguments: { [taintedPayload]: "x" },
          expectedCode: "UNKNOWN_MCP_ARGUMENT",
        },
        {
          name: "carry_memory_propose",
          arguments: {
            tier: taintedPayload,
            category: "decision",
            title: "t",
            body: "b",
            origin_why: "file:README.md:1",
            trigger_cond: "always",
          },
          expectedCode: "INVALID_MCP_ARGUMENT",
        },
        {
          name: "carry_memory_propose",
          arguments: {
            tier: "L2_WARM",
            category: taintedPayload,
            title: "t",
            body: "b",
            origin_why: "file:README.md:1",
            trigger_cond: "always",
          },
          expectedCode: "INVALID_MCP_ARGUMENT",
        },
      ] as const;

      for (const tc of mcpCases) {
        const res = await mcpClient.callTool({ name: tc.name, arguments: tc.arguments });
        assert.equal(res.isError, true);
        const rawText = (res.content as Array<{ text?: string }>)[0]?.text ?? "";
        const parsed = JSON.parse(rawText) as { error: { code: string; message: string } };
        assert.equal(parsed.error.code, tc.expectedCode);
        for (const text of [rawText, parsed.error.message]) {
          assert.doesNotMatch(text, /ghp_/, `MCP ${tc.name} (${tc.expectedCode}) must not echo secrets`);
          assert.equal(/[\u001b\u202e]/.test(text), false, `MCP ${tc.name} must not echo ESC or Bidi`);
        }
        if (tc.name === "carry_memory_propose" && tc.arguments.category === taintedPayload) {
          assert.match(
            parsed.error.message,
            /overview, convention, friction, module_map, decision/,
            "MCP category error hint must match the exact schema/validator enum",
          );
        }
      }

      // 3. R4-M01 / R5-M01 (P1): GIT_INDEX_FLAGGED_PATHS never discloses raw flagged filename in CLI text, CLI --json, or MCP,
      //    and all three channels emit the gate error code + auditRecorded.
      f.git("update-index", "--assume-unchanged", uniqueMarkerFile);
      try {
        const cliTextIo = makeCliIo(() => false);
        assert.equal(
          runCli(["task", "done", "T_R4_FLAG", "--cwd", f.repo, "--home", f.home], cliTextIo.io),
          1,
        );
        assert.equal(cliTextIo.err().includes(uniqueMarkerFile), false, "CLI text must not disclose flagged filename");
        assert.match(cliTextIo.err(), /\[GIT_INDEX_FLAGGED_PATHS, auditRecorded=true\]/);

        const cliJsonIo = makeCliIo(() => false);
        assert.equal(
          runCli(["task", "done", "T_R4_FLAG", "--cwd", f.repo, "--home", f.home, "--json"], cliJsonIo.io),
          1,
        );
        assert.equal(cliJsonIo.err().includes(uniqueMarkerFile), false, "CLI --json must not disclose flagged filename");
        const cliJsonErr = JSON.parse(cliJsonIo.err()) as {
          error: { code: string; auditRecorded: boolean };
        };
        assert.equal(cliJsonErr.error.code, "GIT_INDEX_FLAGGED_PATHS");
        assert.equal(cliJsonErr.error.auditRecorded, true);

        const mcpFlagRes = await mcpClient.callTool({
          name: "carry_task_done",
          arguments: { task_id: "T_R4_FLAG" },
        });
        assert.equal(mcpFlagRes.isError, true);
        const mcpFlagRaw = (mcpFlagRes.content as Array<{ text?: string }>)[0]?.text ?? "";
        assert.equal(mcpFlagRaw.includes(uniqueMarkerFile), false, "MCP response must not disclose flagged filename");
        const mcpFlagErr = JSON.parse(mcpFlagRaw) as { error: { code: string; auditRecorded: boolean } };
        assert.equal(mcpFlagErr.error.code, "GIT_INDEX_FLAGGED_PATHS");
        assert.equal(mcpFlagErr.error.auditRecorded, true);
      } finally {
        f.git("update-index", "--no-assume-unchanged", uniqueMarkerFile);
      }
    } finally {
      await mcpClient.close();
    }

    // 4. R4-M02 (P2): Invalid signal + simultaneous dirty protected path -> always INVALID_VERIFICATION_EVIDENCE,
    //    exactly 1 rejection audit event, status unchanged, and zero secret/Bidi across ALL audit_events columns.
    const rw = openNodeSqliteAdapter(f.scope.dbPath);
    try {
      rw.run(
        "UPDATE tasks SET verification_evidence_json = ? WHERE task_id = 'T_R4_COMP'",
        [
          JSON.stringify({
            ...compVerified.evidence,
            passed: false,
            exitCode: -1,
            signal: `SIG_${taintedPayload}`,
          }),
        ],
      );
    } finally {
      rw.close();
    }
    // Dirty a protected test file simultaneously
    writeFileSync(join(f.repo, "test", "tax.test.mjs"), "// temporarily dirtied protected test\n");
    try {
      assert.throws(
        () =>
          completeScopedTask({
            cwd: f.repo,
            homeDir: f.home,
            taskId: "T_R4_COMP",
            actor: unverifiedActor,
          }),
        (err: unknown) =>
          err instanceof VerificationGateError && err.code === "INVALID_VERIFICATION_EVIDENCE",
      );
      const taskAfter = showScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_R4_COMP" }).task;
      assert.equal(taskAfter.status, "in_progress", "Task must remain in_progress on composite rejection");

      const ro = openNodeSqliteAdapter(f.scope.dbPath, { readOnly: true });
      const assertNoTaintInValue = (val: unknown, label: string): void => {
        if (typeof val === "string") {
          assert.doesNotMatch(val, /ghp_/, `Audit ${label} must not contain simulated secret`);
          assert.equal(/[\u001b\u202e]/.test(val), false, `Audit ${label} must not contain raw ESC or Bidi`);
          assert.equal(/\\u001b|\\u202e/i.test(val), false, `Audit ${label} must not contain escaped ESC or Bidi`);
          return;
        }
        if (Array.isArray(val)) {
          for (let i = 0; i < val.length; i += 1) {
            assertNoTaintInValue(val[i], `${label}[${i}]`);
          }
          return;
        }
        if (val && typeof val === "object") {
          for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
            assertNoTaintInValue(k, `${label}.key`);
            assertNoTaintInValue(v, `${label}.${k}`);
          }
        }
      };
      try {
        const events = ro.all<Record<string, unknown>>(
          "SELECT * FROM audit_events WHERE entity_id = 'T_R4_COMP' AND event_type = 'task.complete_rejected'",
        );
        assert.equal(events.length, 1, "Composite fault must emit exactly 1 task.complete_rejected event");
        const row = events[0]!;
        assert.ok(Object.keys(row).length >= 15, "SELECT * must inspect all audit_events columns");
        for (const [col, val] of Object.entries(row)) {
          assertNoTaintInValue(val, `column:${col}`);
          if (col.endsWith("_json") && typeof val === "string") {
            assertNoTaintInValue(JSON.parse(val), `parsed:${col}`);
          }
        }
        const payload = JSON.parse(String(row.payload_json)) as { reasonCode: string };
        assert.equal(payload.reasonCode, "INVALID_VERIFICATION_EVIDENCE");
      } finally {
        ro.close();
      }

      // 5. R5-M02 (P1): Empty TEXT "", whitespace " ", and SQL NULL with dirty protected path
      const matrixCases: ReadonlyArray<{ readonly label: string; readonly dbValue: string | null; readonly expectedCode: string }> = [
        { label: "empty-text", dbValue: "", expectedCode: "INVALID_VERIFICATION_EVIDENCE" },
        { label: "whitespace-text", dbValue: " ", expectedCode: "INVALID_VERIFICATION_EVIDENCE" },
        { label: "sql-null", dbValue: null, expectedCode: "PROTECTED_PATH_DIRTY" },
      ];
      let expectedEventCount = 1;
      for (const mc of matrixCases) {
        const rwCase = openNodeSqliteAdapter(f.scope.dbPath);
        try {
          rwCase.run(
            "UPDATE tasks SET verification_evidence_json = ? WHERE task_id = 'T_R4_COMP'",
            [mc.dbValue],
          );
        } finally {
          rwCase.close();
        }
        assert.throws(
          () =>
            completeScopedTask({
              cwd: f.repo,
              homeDir: f.home,
              taskId: "T_R4_COMP",
              actor: unverifiedActor,
            }),
          (err: unknown) =>
            err instanceof VerificationGateError && err.code === mc.expectedCode,
          `R5-M02 case=${mc.label} must throw ${mc.expectedCode}`,
        );
        expectedEventCount += 1;
        const afterCase = showScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "T_R4_COMP" }).task;
        assert.equal(afterCase.status, "in_progress", `R5-M02 case=${mc.label} must keep in_progress`);
        const roCase = openNodeSqliteAdapter(f.scope.dbPath, { readOnly: true });
        try {
          const allEv = roCase.all<Record<string, unknown>>(
            "SELECT * FROM audit_events WHERE entity_id = 'T_R4_COMP' AND event_type = 'task.complete_rejected' ORDER BY rowid ASC",
          );
          assert.equal(allEv.length, expectedEventCount, `R5-M02 case=${mc.label} must add exactly 1 audit event`);
          const latestPayload = JSON.parse(String(allEv[allEv.length - 1]!.payload_json)) as { reasonCode: string };
          assert.equal(latestPayload.reasonCode, mc.expectedCode);
        } finally {
          roCase.close();
        }
      }
    } finally {
      f.git("checkout", "--", "test/tax.test.mjs");
    }
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
