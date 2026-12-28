import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  estimateBilingualTokens,
  initProject,
  lintScopedMemories,
  openNodeSqliteAdapter,
  runMigrations,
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
    // Emoji / supplementary non-ASCII keeps conservative 1.8 tok/char.
    assert.equal(estimateBilingualTokens("😀😀"), Math.ceil(2 * 1.8));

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

      // Safe unknown flag name is surfaced alongside allowed options.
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

      // Secret-like unknown flag must NEVER be echoed back.
      const fakeSecret = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
      const secretFlag = captureCli([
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
        `--${fakeSecret}`,
        "val",
      ]);
      assert.equal(secretFlag.code, 2);
      assert.ok(!secretFlag.stderr.includes(fakeSecret));
      assert.match(secretFlag.stderr, /Allowed options:/);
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

      // Invalid bounds fail with exit 2.
      assert.equal(captureCli(["events", "--limit", "0", "--cwd", repoDir, "--home", homeDir]).code, 2);
      assert.equal(captureCli(["events", "--since-seq", "-1", "--cwd", repoDir, "--home", homeDir]).code, 2);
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

        db.run("UPDATE tasks SET title = ? WHERE task_id = 'T-SAN'", [`leaked ${fakeSecret}`]);
        db.run("UPDATE memory_entries SET body = ? WHERE entry_id = ?", [
          `leaked ${fakeSecret}`,
          mem.record.entryId,
        ]);
      } finally {
        db.close();
      }

      const ui = await startLocalUiServer({ homeDir, cwd: repoDir, port: 0 });
      try {
        const baseUrl = ui.url.replace(/\/$/, "");
        const res = await fetch(`${baseUrl}/api/projects/${encodeURIComponent(init.projectId)}`);
        assert.equal(res.status, 200);
        const text = await res.text();
        assert.ok(!text.includes(fakeSecret), "UI /api/projects/:id leaked raw secret");
        assert.ok(text.includes("[REDACTED_SECRET]"));
      } finally {
        await ui.close();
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
