import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  IdempotencyConflictError,
  StoreError,
  estimateBilingualTokens,
  initProject,
  lintScopedMemories,
  listScopedAuditEvents,
  openNodeSqliteAdapter,
  runMigrations,
  sha256Hex,
} from "../dist/core/index.js";
import { startLocalUiServer } from "../dist/ui/server.js";

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.email", "hygiene@example.com"]);
  runGit(repoDir, ["config", "user.name", "Hygiene Test"]);
  writeFileSync(join(repoDir, "README.md"), "# hygiene\n");
  runGit(repoDir, ["add", "README.md"]);
  runGit(repoDir, ["commit", "-q", "-m", "init"]);
}

function captureCli(args: readonly string[], extra: Partial<CliIo> = {}): {
  code: number;
  stdout: string;
  stderr: string;
} {
  let stdout = "";
  let stderr = "";
  const code = runCli(args, {
    stdout: (text) => {
      stdout += text;
    },
    stderr: (text) => {
      stderr += text;
    },
    ...extra,
  });
  return { code, stdout, stderr };
}

describe("V161-HYGIENE-01 Wave A: A+B estimator/handoff UX, C08, C20, C24, and C19", () => {
  it("A+B: calibrates common CJK/punctuation to 1.2 tok/char, reports field breakdown on >500 overflow, and exposes safe unknown flag hints without echoing secrets", () => {
    assert.equal(estimateBilingualTokens("abcd"), 1);
    assert.equal(estimateBilingualTokens("中文测试，。"), Math.ceil(6 * 1.2));
    // Emoji / supplementary non-ASCII and Emoji-property CJK punctuation (U+3030, U+303D) keep 1.8 tok/char.
    assert.equal(estimateBilingualTokens("😀😀"), Math.ceil(2 * 1.8));
    assert.equal(estimateBilingualTokens("\u3030"), 2);
    assert.equal(estimateBilingualTokens("\u303d"), 2);

    const root = createTempDir("ac-hygiene-ab-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      assert.equal(captureCli(["init", "--cwd", repoDir, "--home", homeDir]).code, 0);

      // 350 CJK chars (420 tokens) now fits cleanly within <=500 tokens (previously 630 > 500).
      const okCn = captureCli([
        "handoff",
        "save",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--done",
        "已完成核心逻辑改造".repeat(25),
        "--next",
        "继续补充回归用例".repeat(15),
        "--json",
      ]);
      assert.equal(okCn.code, 0, okCn.stderr);
      const saved = JSON.parse(okCn.stdout) as { record: { tokenCount: number } };
      assert.ok(saved.record.tokenCount <= 500 && saved.record.tokenCount >= 350);

      // Overflow error includes field-by-field breakdown and estimator guidance without echoing text.
      const overflow = captureCli([
        "handoff",
        "save",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--done",
        "甲".repeat(250),
        "--next",
        "乙".repeat(120),
        "--blockers",
        "丙".repeat(60),
        "--questions",
        "丁".repeat(60),
      ]);
      assert.equal(overflow.code, 1);
      assert.match(overflow.stderr, /exceeds 500 tokens/);
      assert.match(overflow.stderr, /breakdown: done=300, next=144, blockers=72, questions=72/);
      assert.match(overflow.stderr, /CJK=1\.2/);
      assert.ok(!overflow.stderr.includes("甲甲甲"));

      // Safe unknown flag name (known confused alias or edit distance <= 2) is surfaced alongside allowed options.
      const typoFlag = captureCli([
        "handoff",
        "save",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--done",
        "ok",
        "--next",
        "ok",
        "--open-questions",
        "q1",
      ]);
      assert.equal(typoFlag.code, 2);
      assert.match(typoFlag.stderr, /unknown option "--open-questions"/);
      assert.match(typoFlag.stderr, /Allowed options:.*--questions/);

      const nearTypoFlag = captureCli([
        "handoff",
        "save",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
        "--don",
        "ok",
        "--next",
        "ok",
      ]);
      assert.equal(nearTypoFlag.code, 2);
      assert.match(nearTypoFlag.stderr, /unknown option "--don"/);

      // Secret-like or non-typo unknown flags (hex/token/known prefix/uppercase short) must NEVER be echoed back.
      const fakeSecret = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
      const hexFlag = "deadbeefdeadbeefdeadbeefdeadbeef";
      const tokenFlag = "token-abc123def456ghi789";
      const skFlag = ["sk", "-", "abc123def456ghi789jkl012"].join("");
      for (const bad of [`--${fakeSecret}`, `--${hexFlag}`, `--${tokenFlag}`, `--${skFlag}`, "-Z"]) {
        const res = captureCli([
          "handoff",
          "save",
          "--cwd",
          repoDir,
          "--home",
          homeDir,
          "--done",
          "ok",
          "--next",
          "ok",
          bad,
          "val",
        ]);
        assert.equal(res.code, 2);
        assert.ok(!res.stderr.includes(bad), `Unexpected echo of unsafe flag ${bad}: ${res.stderr}`);
        assert.match(res.stderr, /\(unknown option\)/);
        assert.match(res.stderr, /Allowed options:/);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("R1: preserves cross-version Chinese handoff idempotent replay without weakening conflict detection", () => {
    const root = createTempDir("ac-hygiene-r1-idemp-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const init = initProject({ cwd: repoDir, homeDir });
      const db = openNodeSqliteAdapter(init.dbPath);
      try {
        runMigrations(db);
        const store = new AgentCarryStore(db);
        const actor = {
          actorId: "agent:test",
          actorType: "agent" as const,
          sourceOrigin: "cli:local",
          trustLevel: "L2_TOOL_PROPOSED" as const,
        };
        const doneSummary = "中文交接测试内容";
        const nextFirstAction = "继续执行下一步";
        const key = "idemp-cn-cross-ver-1";

        // Save a baseline handoff record, then append a synthetic v1.5.0 idempotent audit_event
        // (using the legacy 1.8 tok/char fingerprint) to simulate an upgraded DB without mutating
        // append-only audit rows.
        const first = store.saveHandoff({
          projectId: init.projectId,
          scopeId: init.scopeId,
          doneSummary,
          nextFirstAction,
          actor,
        });
        assert.equal(first.replayed, false);

        const fullText = [doneSummary, nextFirstAction, "", ""].join("\n");
        let legacyEst = 0;
        for (const ch of fullText) {
          legacyEst += (ch.codePointAt(0) ?? 0) <= 0x7f ? 0.25 : 1.8;
        }
        const legacyV15TokenCount = Math.ceil(legacyEst);
        const legacyFingerprint = sha256Hex({
          op: "saveHandoff",
          handoffId: null,
          workspaceId: "local-default",
          projectId: init.projectId,
          scopeId: init.scopeId,
          taskId: null,
          doneSummary,
          nextFirstAction,
          openQuestions: "",
          blockers: "",
          tokenCount: legacyV15TokenCount,
          actor: {
            actorType: actor.actorType,
            actorId: actor.actorId,
            sourceOrigin: actor.sourceOrigin,
          },
        });
        db.run(
          `INSERT INTO audit_events (
            event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
            entity_revision, event_type, actor_type, actor_id, source_origin,
            idempotency_key, request_fingerprint, schema_version,
            before_json, after_json, payload_json, content_hash, created_at
          ) VALUES (?, 'local-default', ?, ?, 'handoff', ?, 1, 'handoff.saved', ?, ?, ?, ?, ?, 10, NULL, ?, '{}', ?, ?)`,
          [
            "evt_legacy_v15_handoff",
            init.projectId,
            init.scopeId,
            first.record.handoffId,
            actor.actorType,
            actor.actorId,
            actor.sourceOrigin,
            key,
            legacyFingerprint,
            JSON.stringify(first.record),
            sha256Hex({ legacy: first.record.handoffId }),
            new Date().toISOString(),
          ],
        );

        // Exact retry under calibrated estimator MUST replay cleanly.
        const replay = store.saveHandoff({
          projectId: init.projectId,
          scopeId: init.scopeId,
          doneSummary,
          nextFirstAction,
          idempotencyKey: key,
          actor,
        });
        assert.equal(replay.replayed, true);
        assert.equal(replay.record.handoffId, first.record.handoffId);

        // Mutating content, actor, explicit tokenCount, or expectedHandoffId MUST still conflict.
        assert.throws(
          () =>
            store.saveHandoff({
              projectId: init.projectId,
              scopeId: init.scopeId,
              doneSummary: `${doneSummary}改`,
              nextFirstAction,
              idempotencyKey: key,
              actor,
            }),
          IdempotencyConflictError,
        );
        assert.throws(
          () =>
            store.saveHandoff({
              projectId: init.projectId,
              scopeId: init.scopeId,
              doneSummary,
              nextFirstAction,
              tokenCount: 99,
              idempotencyKey: key,
              actor,
            }),
          IdempotencyConflictError,
        );
        assert.throws(
          () =>
            store.saveHandoff({
              projectId: init.projectId,
              scopeId: init.scopeId,
              doneSummary,
              nextFirstAction,
              expectedHandoffId: "none",
              idempotencyKey: key,
              actor,
            }),
          IdempotencyConflictError,
        );
        assert.throws(
          () =>
            store.saveHandoff({
              projectId: init.projectId,
              scopeId: init.scopeId,
              doneSummary,
              nextFirstAction,
              idempotencyKey: key,
              actor: { ...actor, actorId: "agent:other" },
            }),
          IdempotencyConflictError,
        );
      } finally {
        db.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("C08: prints explicit mutation reason and --show-output tip on exit=0 text verification failure", () => {
    const root = createTempDir("ac-hygiene-c08-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      assert.equal(captureCli(["init", "--cwd", repoDir, "--home", homeDir]).code, 0);
      runGit(repoDir, ["add", ".agentcarry/project.toml"]);
      runGit(repoDir, ["commit", "-q", "-m", "commit manifest"]);

      const addRes = captureCli(
        [
          "task",
          "add",
          "Mutating verify test",
          "--id",
          "T-MUT",
          "--acceptance",
          "node -e \"require('node:fs').writeFileSync('dirty.txt', 'mutated'); console.log('mutated ok')\"",
          "--human-approved-policy",
          "--cwd",
          repoDir,
          "--home",
          homeDir,
        ],
        { isInteractiveTty: true, confirmHumanApproval: () => true },
      );
      assert.equal(addRes.code, 0, addRes.stderr);
      assert.equal(captureCli(["task", "claim", "T-MUT", "--cwd", repoDir, "--home", homeDir]).code, 0);

      const verifyRes = captureCli(["verify", "T-MUT", "--cwd", repoDir, "--home", homeDir]);
      assert.equal(verifyRes.code, 1);
      assert.match(verifyRes.stderr, /Repository content mutated during verification/);
      assert.match(verifyRes.stderr, /Reason:\s+working tree mutated during verification/);
      assert.match(verifyRes.stderr, /Output \(sanitized\):/);
      assert.match(verifyRes.stderr, /mutated ok/);
      assert.match(verifyRes.stderr, /--json --show-output/);

      // Clean up dirty.txt and verify protected-path dirty diagnostics also reach CLI stderr.
      unlinkSync(join(repoDir, "dirty.txt"));
      const protAddRes = captureCli(
        [
          "task",
          "add",
          "Dirty protected verify test",
          "--id",
          "T-PROT",
          "--acceptance",
          "node -e \"require('node:fs').appendFileSync('.agentcarry/project.toml', '\\n# touched\\n'); console.log('touched manifest')\"",
          "--human-approved-policy",
          "--cwd",
          repoDir,
          "--home",
          homeDir,
        ],
        { isInteractiveTty: true, confirmHumanApproval: () => true },
      );
      assert.equal(protAddRes.code, 0, protAddRes.stderr);
      assert.equal(captureCli(["task", "claim", "T-PROT", "--cwd", repoDir, "--home", homeDir]).code, 0);
      const protVerifyRes = captureCli(["verify", "T-PROT", "--cwd", repoDir, "--home", homeDir]);
      assert.equal(protVerifyRes.code, 1);
      assert.match(protVerifyRes.stderr, /Dirty Protected Paths:\s+\.agentcarry\/project\.toml/);
      assert.match(protVerifyRes.stderr, /--json --show-output/);
      runGit(repoDir, ["checkout", "--", ".agentcarry/project.toml"]);

      const failAddRes = captureCli(
        [
          "task",
          "add",
          "Failing verify test",
          "--id",
          "T-FAIL",
          "--acceptance",
          "node -e \"console.error('boom line'); process.exit(1)\"",
          "--human-approved-policy",
          "--cwd",
          repoDir,
          "--home",
          homeDir,
        ],
        { isInteractiveTty: true, confirmHumanApproval: () => true },
      );
      assert.equal(failAddRes.code, 0, failAddRes.stderr);
      assert.equal(captureCli(["task", "claim", "T-FAIL", "--cwd", repoDir, "--home", homeDir]).code, 0);

      const failVerifyRes = captureCli(["verify", "T-FAIL", "--cwd", repoDir, "--home", homeDir]);
      assert.equal(failVerifyRes.code, 1);
      assert.match(failVerifyRes.stdout, /Verification FAILED for task T-FAIL \(exit=1/);
      assert.match(failVerifyRes.stdout, /boom line/);
      assert.match(failVerifyRes.stdout, /--json --show-output/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("C20: supports bounded ac events pagination (--limit, --since-seq, --task) with cursor metadata", () => {
    const root = createTempDir("ac-hygiene-c20-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      assert.equal(captureCli(["init", "--cwd", repoDir, "--home", homeDir]).code, 0);
      assert.equal(captureCli(["task", "add", "Task one", "--id", "T1", "--cwd", repoDir, "--home", homeDir]).code, 0);
      assert.equal(captureCli(["task", "claim", "T1", "--cwd", repoDir, "--home", homeDir]).code, 0);
      assert.equal(captureCli(["task", "add", "Task two", "--id", "T2", "--cwd", repoDir, "--home", homeDir]).code, 0);

      const page1Res = captureCli(["events", "--limit", "2", "--json", "--cwd", repoDir, "--home", homeDir]);
      assert.equal(page1Res.code, 0, page1Res.stderr);
      const page1 = JSON.parse(page1Res.stdout) as {
        events: Array<{ seq: number }>;
        hasMore: boolean;
        nextSinceSeq: number | null;
      };
      assert.equal(page1.events.length, 2);
      assert.equal(page1.hasMore, true);
      assert.equal(page1.nextSinceSeq, page1.events[1]!.seq);

      const page2Res = captureCli([
        "events",
        "--since-seq",
        String(page1.nextSinceSeq),
        "--limit",
        "2",
        "--json",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
      ]);
      assert.equal(page2Res.code, 0, page2Res.stderr);
      const page2 = JSON.parse(page2Res.stdout) as { events: Array<{ seq: number }> };
      assert.ok(page2.events.length >= 1);
      assert.ok(page2.events.every((e) => e.seq > page1.nextSinceSeq!));

      const taskOnlyRes = captureCli(["events", "--task", "T1", "--json", "--cwd", repoDir, "--home", homeDir]);
      assert.equal(taskOnlyRes.code, 0, taskOnlyRes.stderr);
      const taskOnly = JSON.parse(taskOnlyRes.stdout) as {
        events: Array<{ entityType: string; entityId: string }>;
      };
      assert.ok(taskOnly.events.length >= 2);
      assert.ok(taskOnly.events.every((e) => e.entityType === "task" && e.entityId === "T1"));

      // R8: text continuation hint preserves --task filter so following it stays scoped to T1.
      const textPage1 = captureCli(["events", "--task", "T1", "--limit", "1", "--cwd", repoDir, "--home", homeDir]);
      assert.equal(textPage1.code, 0, textPage1.stderr);
      const hintMatch = /continue with: ac events --since-seq (\d+) --limit 1 --task T1/.exec(textPage1.stdout);
      assert.ok(hintMatch, `Expected --task T1 in continuation hint, got:\n${textPage1.stdout}`);
      const textPage2 = captureCli([
        "events",
        "--since-seq",
        hintMatch[1]!,
        "--limit",
        "1",
        "--task",
        "T1",
        "--json",
        "--cwd",
        repoDir,
        "--home",
        homeDir,
      ]);
      assert.equal(textPage2.code, 0, textPage2.stderr);
      const page2Parsed = JSON.parse(textPage2.stdout) as {
        events: Array<{ entityId: string }>;
      };
      assert.equal(page2Parsed.events.length, 1);
      assert.equal(page2Parsed.events[0]!.entityId, "T1");

      // Invalid bounds fail with exit 2 in CLI and throw StoreError in SDK (R7).
      assert.equal(captureCli(["events", "--limit", "0", "--cwd", repoDir, "--home", homeDir]).code, 2);
      assert.equal(captureCli(["events", "--since-seq", "-1", "--cwd", repoDir, "--home", homeDir]).code, 2);
      for (const badLimit of [0, -1, 1.5, 10_000, 10_001, Number.POSITIVE_INFINITY]) {
        assert.throws(
          () => listScopedAuditEvents({ cwd: repoDir, homeDir, limit: badLimit }),
          (err: unknown) => err instanceof StoreError && err.code === "INVALID_AUDIT_QUERY",
        );
      }
      for (const badSeq of [-1, 1.5, Number.NaN]) {
        assert.throws(
          () => listScopedAuditEvents({ cwd: repoDir, homeDir, sinceSeq: badSeq }),
          (err: unknown) => err instanceof StoreError && err.code === "INVALID_AUDIT_QUERY",
        );
      }

      // R7: 10,001 events queried at max SDK limit (9999) reports hasMore=true and leaves 2 events on page 2.
      const bound = listScopedAuditEvents({ cwd: repoDir, homeDir }).scope;
      const db = openNodeSqliteAdapter(bound.dbPath);
      try {
        runMigrations(db);
        const nowIso = new Date().toISOString();
        db.transaction(() => {
          for (let i = 0; i < 10_001; i += 1) {
            db.run(
              `INSERT INTO audit_events (
                event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
                entity_revision, event_type, actor_type, actor_id, source_origin,
                idempotency_key, request_fingerprint, schema_version,
                before_json, after_json, payload_json, content_hash, created_at
              ) VALUES (?, 'local-default', ?, ?, 'task', 'T-BULK', 1, 'task.updated', 'agent', 'cli:bulk', 'cli:test', NULL, NULL, 10, NULL, NULL, '{}', ?, ?)`,
              [`evt_bulk_${i}`, bound.projectId, bound.scopeId, `hash_${i}`, nowIso],
            );
          }
        });
      } finally {
        db.close();
      }
      const bulkPage1 = listScopedAuditEvents({ cwd: repoDir, homeDir, taskId: "T-BULK", limit: 9999 });
      assert.equal(bulkPage1.events.length, 9999);
      assert.equal(bulkPage1.hasMore, true);
      assert.ok(bulkPage1.nextSinceSeq !== null);
      const bulkPage2 = listScopedAuditEvents({
        cwd: repoDir,
        homeDir,
        taskId: "T-BULK",
        limit: 9999,
        sinceSeq: bulkPage1.nextSinceSeq!,
      });
      assert.equal(bulkPage2.events.length, 2);
      assert.equal(bulkPage2.hasMore, false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("C24: sanitizes terminal/Bidi controls in show/list CLI outputs and redacts secrets across UI /api/projects/:id entities", async () => {
    const root = createTempDir("ac-hygiene-c24-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      const init = initProject({ cwd: repoDir, homeDir });
      const ansiBidi = "\u001b[31mRED\u001b[0m\u202eSPOOF";

      assert.equal(
        captureCli([
          "handoff",
          "save",
          "--cwd",
          repoDir,
          "--home",
          homeDir,
          "--done",
          `done ${ansiBidi}`,
          "--next",
          `next ${ansiBidi}`,
        ]).code,
        0,
      );
      const hoffShow = captureCli(["handoff", "show", "--cwd", repoDir, "--home", homeDir]);
      assert.equal(hoffShow.code, 0);
      assert.ok(!hoffShow.stdout.includes("\u001b["));
      assert.ok(!hoffShow.stdout.includes("\u202e"));

      assert.equal(
        captureCli(["task", "add", `task ${ansiBidi}`, "--id", "T-SAN", "--cwd", repoDir, "--home", homeDir]).code,
        0,
      );
      const taskShow = captureCli(["task", "show", "T-SAN", "--cwd", repoDir, "--home", homeDir]);
      assert.equal(taskShow.code, 0);
      assert.ok(!taskShow.stdout.includes("\u001b["));
      assert.ok(!taskShow.stdout.includes("\u202e"));
      assert.match(taskShow.stdout, /unverified working context/);

      // Inject secret directly into SQLite task & memory rows to verify defensive UI read redaction.
      const fakeSecret = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
      const db = openNodeSqliteAdapter(init.dbPath);
      try {
        runMigrations(db);
        const store = new AgentCarryStore(db);
        const actor = {
          actorId: "cli:test",
          actorType: "agent" as const,
          sourceOrigin: "cli:local",
          trustLevel: "L2_TOOL_PROPOSED" as const,
        };
        const mem = store.createMemoryEntry({
          projectId: init.projectId,
          scopeId: init.scopeId,
          worktreePath: repoDir,
          tier: "L1_HOT",
          category: "convention",
          title: `mem ${ansiBidi}`,
          body: `body ${ansiBidi}`,
          originWhy: "Prevent terminal control injection in read-only CLI surfaces (file:README.md:1)",
          triggerCond: "Editing README.md or CLI display helpers",
          proposeOnly: true,
          actor,
        });
        const memList = captureCli(["memory", "list", "--cwd", repoDir, "--home", homeDir]);
        assert.equal(memList.code, 0);
        assert.ok(!memList.stdout.includes("\u001b["));
        assert.ok(!memList.stdout.includes("\u202e"));

        const memShow = captureCli(["memory", "show", mem.record.entryId, "--cwd", repoDir, "--home", homeDir]);
        assert.equal(memShow.code, 0);
        assert.ok(!memShow.stdout.includes("\u001b["));
        assert.ok(!memShow.stdout.includes("\u202e"));

        // R6: ac memory list error paths never echo untrusted ANSI/Bidi/secret args.
        for (const badArgs of [
          ["memory", "list", `--bad${ansiBidi}`, "--cwd", repoDir, "--home", homeDir],
          ["memory", "list", "--tier", `${ansiBidi}-${fakeSecret}`, "--cwd", repoDir, "--home", homeDir],
          ["memory", "list", "--state", `${ansiBidi}-${fakeSecret}`, "--cwd", repoDir, "--home", homeDir],
          ["memory", "list", "--category", `${ansiBidi}-${fakeSecret}`, "--cwd", repoDir, "--home", homeDir],
        ]) {
          const badRes = captureCli(badArgs);
          assert.equal(badRes.code, 2);
          assert.ok(!badRes.stderr.includes("\u001b["), badRes.stderr);
          assert.ok(!badRes.stderr.includes("\u202e"), badRes.stderr);
          assert.ok(!badRes.stderr.includes(fakeSecret), badRes.stderr);
        }

        // Also seed a capsule + pending approval, then inject synthetic secrets across all 4 UI entities
        // (tasks, memory_entries, capsules, audit_events) while asserting promotion/approval fields stay intact.
        store.hibernateProject({
          projectId: init.projectId,
          scopeId: init.scopeId,
          gitRef: "refs/heads/main",
          gitHeadSha: runGit(repoDir, ["rev-parse", "HEAD"]).trim(),
          gitDirtyCount: 0,
          summaryText: "capsule summary for ui redaction test",
          reason: "pause for ui redaction test",
          resumeCondition: "resume immediately",
          actor,
        });
        store.wakeProject({ projectId: init.projectId, scopeId: init.scopeId, actor });
        const pendingApproval = store.createApprovalRequest({
          projectId: init.projectId,
          scopeId: init.scopeId,
          action: "task.add.acceptance_command",
          summary: "Pending UI integrity check",
          details: [],
          payload: {
            taskId: "T-UI-APR",
            title: "Pending UI integrity check",
            priority: "P2",
            acceptanceCommand: "node -e 'console.log(1)'",
          },
          actor: { actorId: "cli:local", actorType: "cli_unverified", sourceOrigin: "cli:test" },
        });

        db.run("UPDATE tasks SET title = ? WHERE task_id = 'T-SAN'", [`leaked ${fakeSecret}`]);
        db.run("UPDATE memory_entries SET body = ? WHERE entry_id = ?", [
          `leaked ${fakeSecret}`,
          mem.record.entryId,
        ]);
        db.run("UPDATE capsules SET summary_text = ? WHERE project_id = ?", [
          `leaked ${fakeSecret}`,
          init.projectId,
        ]);
        db.run(
          `INSERT INTO audit_events (
            event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
            entity_revision, event_type, actor_type, actor_id, source_origin,
            idempotency_key, request_fingerprint, schema_version,
            before_json, after_json, payload_json, content_hash, created_at
          ) VALUES ('evt_ui_leak', 'local-default', ?, ?, 'task', 'T-SAN', 1, 'task.updated', 'agent', 'cli:test', 'cli:test', NULL, NULL, 10, NULL, NULL, ?, 'hash_ui_leak', ?)`,
          [
            init.projectId,
            init.scopeId,
            JSON.stringify({ note: `leaked ${fakeSecret}` }),
            new Date().toISOString(),
          ],
        );

        const expectedMemHash = mem.record.contentHash;
        const expectedApprovalHash = pendingApproval.record.actionHash;
        db.close();

        const ui = await startLocalUiServer({ homeDir, cwd: repoDir, port: 0 });
        try {
          const baseUrl = ui.url.replace(/\/$/, "");
          const res = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(init.projectId)}`);
          assert.equal(res.status, 200);
          const text = await res.text();
          assert.ok(!text.includes(fakeSecret), "UI /api/projects/:id leaked raw secret");
          assert.ok(text.includes("[REDACTED_SECRET]"));
          const body = JSON.parse(text) as {
            tasks: Array<{ taskId: string; title: string }>;
            memories: Array<{ entryId: string; body: string; contentHash: string }>;
            capsules: Array<{ summaryText: string }>;
            auditEvents: Array<{ eventId: string; payloadJson: string }>;
            pendingApprovals: Array<{ requestId: string; actionHash: string; details: string[] }>;
          };
          assert.ok(body.tasks.some((t) => t.taskId === "T-SAN" && t.title.includes("[REDACTED_SECRET]")));
          const uiMem = body.memories.find((m) => m.entryId === mem.record.entryId)!;
          assert.ok(uiMem.body.includes("[REDACTED_SECRET]"));
          assert.equal(uiMem.contentHash, expectedMemHash);
          assert.ok(body.capsules.some((c) => c.summaryText.includes("[REDACTED_SECRET]")));
          assert.ok(
            body.auditEvents.some(
              (e) => e.eventId === "evt_ui_leak" && e.payloadJson.includes("[REDACTED_SECRET]"),
            ),
          );
          const uiApr = body.pendingApprovals.find((a) => a.requestId === pendingApproval.record.requestId)!;
          assert.equal(uiApr.actionHash, expectedApprovalHash);
          assert.ok(uiApr.details.length > 0);
        } finally {
          await ui.close();
        }
        return;
      } finally {
        try {
          db.close();
        } catch {
          // already closed before starting UI server
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("C19: downgrades skip-worktree missing anchors to SPARSE_EXCLUDED info in ac memory lint while keeping real missing files as STALE_ANCHOR error", () => {
    const root = createTempDir("ac-hygiene-c19-");
    const repoDir = join(root, "repo");
    const homeDir = join(root, "home");
    try {
      initGitRepo(repoDir);
      mkdirSync(join(repoDir, "src"), { recursive: true });
      writeFileSync(join(repoDir, "src/sparse.ts"), "export const a = 1;\n");
      writeFileSync(join(repoDir, "src/deleted.ts"), "export const b = 2;\n");
      runGit(repoDir, ["add", "src/sparse.ts", "src/deleted.ts"]);
      runGit(repoDir, ["commit", "-q", "-m", "add anchor targets"]);

      const init = initProject({ cwd: repoDir, homeDir });
      const db = openNodeSqliteAdapter(init.dbPath);
      try {
        runMigrations(db);
        const store = new AgentCarryStore(db);
        const human = {
          actorId: "human:test",
          actorType: "human" as const,
          sourceOrigin: "human:local",
          trustLevel: "L4_HUMAN_APPROVED" as const,
        };
        for (const [title, anchor] of [
          ["Sparse rule", "file:src/sparse.ts:1"],
          ["Deleted rule", "file:src/deleted.ts:1"],
        ] as const) {
          const p = store.createMemoryEntry({
            projectId: init.projectId,
            scopeId: init.scopeId,
            worktreePath: repoDir,
            tier: "L1_HOT",
            category: "convention",
            title,
            body: `Keep ${title} invariant.`,
            originWhy: `Prevent anchor drift regression in ${title} module (${anchor})`,
            triggerCond: "Editing src/** anchor targets",
            proposeOnly: true,
            actor: human,
          });
          store.promoteMemoryEntry({
            projectId: init.projectId,
            entryId: p.record.entryId,
            expectedRevision: p.record.revision,
            expectedContentHash: p.record.contentHash,
            actor: human,
          });
        }
      } finally {
        db.close();
      }

      // Mark src/sparse.ts as skip-worktree and remove working copy; remove src/deleted.ts normally.
      runGit(repoDir, ["update-index", "--skip-worktree", "src/sparse.ts"]);
      unlinkSync(join(repoDir, "src/sparse.ts"));
      unlinkSync(join(repoDir, "src/deleted.ts"));

      const lint = lintScopedMemories({ cwd: repoDir, homeDir });
      const sparseFinding = lint.findings.find((f) => f.title === "Sparse rule" && f.code === "SPARSE_EXCLUDED");
      const sparseStale = lint.findings.find((f) => f.title === "Sparse rule" && f.code === "STALE_ANCHOR");
      const deletedFinding = lint.findings.find((f) => f.title === "Deleted rule" && f.code === "STALE_ANCHOR");
      assert.equal(sparseFinding?.code, "SPARSE_EXCLUDED");
      assert.equal(sparseFinding?.severity, "info");
      assert.equal(sparseStale, undefined);
      assert.equal(deletedFinding?.code, "STALE_ANCHOR");
      assert.equal(deletedFinding?.severity, "error");
      assert.equal(lint.summary.error, 1);
      assert.ok(lint.summary.info >= 1);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
