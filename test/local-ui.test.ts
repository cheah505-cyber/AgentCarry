import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  CORE_MIGRATIONS,
  addScopedMemory,
  addScopedTask,
  claimScopedTask,
  exportProjectIndex,
  initProject,
  openNodeSqliteAdapter,
  resolveBoundScope,
  runMigrations,
  verifyScopedTask,
  type ActorContext,
  type ScopedStatsSummary,
} from "../dist/core/index.js";
import { startLocalUiServer } from "../dist/ui/server.js";

const CLI_ACTOR: ActorContext = {
  actorType: "cli_unverified",
  actorId: "cli:tester",
  sourceOrigin: "cli:ac010",
};

function createTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initGitRepo(repoDir: string): void {
  mkdirSync(repoDir, { recursive: true });
  runGit(repoDir, ["init", "-q", "-b", "main"]);
  runGit(repoDir, ["config", "user.name", "AC010 Tester"]);
  runGit(repoDir, ["config", "user.email", "ac010@example.local"]);
  writeFileSync(join(repoDir, "README.md"), "# UI Demo\n", "utf8");
  runGit(repoDir, ["add", "."]);
  runGit(repoDir, ["commit", "-q", "-m", "chore: init"]);
}

function createCliBuffer(): { io: CliIo; out: () => string; err: () => string } {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: (chunk: string) => {
        stdout += chunk;
      },
      stderr: (chunk: string) => {
        stderr += chunk;
      },
    },
    out: () => stdout,
    err: () => stderr,
  };
}

function rawHttpRequest(args: {
  port: number;
  method: string;
  path: string;
  headers?: Record<string, string>;
  body?: string;
}): Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    const req = httpRequest(
      {
        hostname: "127.0.0.1",
        port: args.port,
        method: args.method,
        path: args.path,
        headers: args.headers,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          resolvePromise({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: data,
          });
        });
      },
    );
    req.on("error", rejectPromise);
    if (args.body) {
      req.write(args.body);
    }
    req.end();
  });
}

describe("AC-010: lightweight local Web governance console (ac ui)", () => {
  it("defaults to read-only, isolates malformed URLs/symlinks/413/415, requires out-of-band approvalSecret, and re-exports PROJECT_INDEX.md on quarantine", async () => {
    const root = createTempDir("agentcarry-ac010-ui-");
    const homeDir = join(root, "home");
    const repoA = join(root, "repo-alpha");
    const repoB = join(root, "repo-beta");
    try {
      initGitRepo(repoA);
      initGitRepo(repoB);
      const initA = initProject({ cwd: repoA, homeDir, slug: "alpha-ui" });
      const initB = initProject({ cwd: repoB, homeDir, slug: "beta-ui" });

      // Place a malicious symlinked project DB in homeDir/projects/proj_sym to verify isolation.
      const symProjDir = join(homeDir, "projects", "proj_sym");
      mkdirSync(symProjDir, { recursive: true });
      const outsideTarget = join(root, "outside.db");
      writeFileSync(outsideTarget, "not-a-db", "utf8");
      symlinkSync(outsideTarget, join(symProjDir, "state.db"));

      // Seed 1 proposed L1 rule in repoA.
      const proposed = addScopedMemory({
        cwd: repoA,
        homeDir,
        tier: "L1_HOT",
        category: "convention",
        title: "Keep HTTP server bound strictly to loopback",
        body: "Local governance console must bind exclusively to 127.0.0.1 with out-of-band secret.",
        originWhy: "Security review requirement (file:README.md:1)",
        triggerCond: "When editing local HTTP endpoints",
        proposeOnly: true,
        actor: CLI_ACTOR,
      });
      assert.equal(proposed.record.state, "proposed");

      // A. Default read-only mode rejects all POST mutations.
      const roHandle = await startLocalUiServer({ port: 0, homeDir, cwd: repoA });
      try {
        assert.equal(roHandle.approvalsEnabled, false);
        assert.equal(roHandle.approvalSecret, null);
        const roPromote = await fetch(
          `${roHandle.url}api/projects/${encodeURIComponent(initA.projectId)}/memory/promote`,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              "X-AgentCarry-Token": roHandle.sessionToken,
            },
            body: JSON.stringify({
              entryId: proposed.record.entryId,
              expectedRevision: proposed.record.revision,
              expectedContentHash: proposed.record.contentHash,
              confirmPhrase: "APPROVE",
            }),
          },
        );
        assert.equal(roPromote.status, 403);
      } finally {
        await roHandle.close();
      }

      // B. Approvals enabled with out-of-band secret (never embedded in HTML).
      const handle = await startLocalUiServer({
        port: 0,
        homeDir,
        cwd: repoA,
        enableApprovals: true,
      });
      try {
        assert.equal(handle.host, "127.0.0.1");
        assert.equal(handle.approvalsEnabled, true);
        assert.ok(handle.approvalSecret && handle.approvalSecret.length >= 32);

        // 1. HTML dashboard with security headers NEVER leaks approvalSecret.
        const htmlRes = await fetch(handle.url);
        assert.equal(htmlRes.status, 200);
        assert.equal(htmlRes.headers.get("x-frame-options"), "DENY");
        assert.equal(htmlRes.headers.get("x-content-type-options"), "nosniff");
        assert.ok((htmlRes.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'"));
        const htmlBody = await htmlRes.text();
        assert.ok(htmlBody.includes("AgentCarry"));
        assert.equal(htmlBody.includes(handle.approvalSecret!), false);
        // M1: no browser-native dialogs; approvals use the inline secret bar + confirm modal + queue.
        assert.equal(htmlBody.includes("prompt("), false);
        assert.equal(htmlBody.includes("alert("), false);
        assert.ok(htmlBody.includes("Unlock Session"));
        assert.ok(htmlBody.includes("Pending Approvals Queue"));
        assert.ok(htmlBody.includes("Approve & Execute"));

        // 2. Multi-project overview lists both real projects and safely skips symlinked proj_sym.
        const listRes = await fetch(`${handle.url}api/projects`);
        assert.equal(listRes.status, 200);
        const listJson = (await listRes.json()) as {
          projects: Array<{ projectId: string; slug: string; proposedMemoryCount: number }>;
        };
        assert.equal(listJson.projects.length, 2);
        const alphaSummary = listJson.projects.find((p) => p.projectId === initA.projectId);
        const betaSummary = listJson.projects.find((p) => p.projectId === initB.projectId);
        assert.equal(alphaSummary?.slug, "alpha-ui");
        assert.equal(alphaSummary?.proposedMemoryCount, 1);
        assert.equal(betaSummary?.slug, "beta-ui");

        // 2b. Detail exposes the (empty) pending approval queue read-only.
        const detailJson = (await (
          await fetch(`${handle.url}api/projects/${encodeURIComponent(initA.projectId)}`)
        ).json()) as { pendingApprovals: unknown[] };
        assert.deepEqual(detailJson.pendingApprovals, []);

        // 3. Malformed URL encoding returns 400 cleanly without crashing or hanging.
        const badUrlRes = await rawHttpRequest({
          port: handle.port,
          method: "GET",
          path: "/api/projects/%E0%A4%A",
          headers: { Host: `127.0.0.1:${handle.port}` },
        });
        assert.equal(badUrlRes.status, 400);

        // 4. Doctor endpoint returns read-only snapshot.
        const docRes = await fetch(`${handle.url}api/doctor`);
        assert.equal(docRes.status, 200);
        const docJson = (await docRes.json()) as { initialized: boolean; ok: boolean };
        assert.equal(docJson.initialized, true);
        assert.equal(docJson.ok, true);

        // 5. DNS rebinding protection: invalid Host header is rejected with 403.
        const rebindRes = await rawHttpRequest({
          port: handle.port,
          method: "GET",
          path: "/api/projects",
          headers: { Host: "evil.attacker:1234" },
        });
        assert.equal(rebindRes.status, 403);

        const promoteUrl = `${handle.url}api/projects/${encodeURIComponent(initA.projectId)}/memory/promote`;
        const validHeaders = {
          "Content-Type": "application/json",
          Origin: `http://127.0.0.1:${handle.port}`,
          "X-AgentCarry-Token": handle.sessionToken,
          "X-AgentCarry-Approval-Secret": handle.approvalSecret!,
        };

        // 6. Missing out-of-band approvalSecret (even with valid sessionToken from HTML) -> 403.
        const noSecretRes = await fetch(promoteUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: `http://127.0.0.1:${handle.port}`,
            "X-AgentCarry-Token": handle.sessionToken,
          },
          body: JSON.stringify({
            entryId: proposed.record.entryId,
            expectedRevision: proposed.record.revision,
            expectedContentHash: proposed.record.contentHash,
            confirmPhrase: "APPROVE",
          }),
        });
        assert.equal(noSecretRes.status, 403);

        // 7. Non-JSON Content-Type -> 415.
        const wrongCtRes = await fetch(promoteUrl, {
          method: "POST",
          headers: {
            "Content-Type": "text/plain",
            Origin: `http://127.0.0.1:${handle.port}`,
            "X-AgentCarry-Token": handle.sessionToken,
            "X-AgentCarry-Approval-Secret": handle.approvalSecret!,
          },
          body: "{}",
        });
        assert.equal(wrongCtRes.status, 415);

        // 8. Oversized POST body (>64 KiB) -> real 413 Payload Too Large + Connection: close (zero ECONNRESET).
        const oversizedRes = await rawHttpRequest({
          port: handle.port,
          method: "POST",
          path: `/api/projects/${encodeURIComponent(initA.projectId)}/memory/promote`,
          headers: {
            Host: `127.0.0.1:${handle.port}`,
            ...validHeaders,
          },
          body: JSON.stringify({ padding: "x".repeat(70 * 1024) }),
        });
        assert.equal(oversizedRes.status, 413);
        assert.equal(String(oversizedRes.headers.connection ?? "").toLowerCase(), "close");

        // 9. Wrong expectedContentHash -> 409 snapshot lock conflict.
        const staleHashRes = await fetch(promoteUrl, {
          method: "POST",
          headers: validHeaders,
          body: JSON.stringify({
            entryId: proposed.record.entryId,
            expectedRevision: proposed.record.revision,
            expectedContentHash: "0".repeat(64),
            confirmPhrase: "APPROVE",
          }),
        });
        assert.equal(staleHashRes.status, 409);

        // 10. Valid out-of-band approval promotes proposal to active L4_HUMAN_VERIFIED.
        const okPromoteRes = await fetch(promoteUrl, {
          method: "POST",
          headers: validHeaders,
          body: JSON.stringify({
            entryId: proposed.record.entryId,
            expectedRevision: proposed.record.revision,
            expectedContentHash: proposed.record.contentHash,
            confirmPhrase: "APPROVE",
          }),
        });
        assert.equal(okPromoteRes.status, 200);
        const promotedJson = (await okPromoteRes.json()) as {
          record: { state: string; trustLevel: string; revision: number; contentHash: string };
        };
        assert.equal(promotedJson.record.state, "active");
        assert.equal(promotedJson.record.trustLevel, "L4_HUMAN_VERIFIED");

        // Export PROJECT_INDEX.md so the active L1 rule appears on disk.
        const expBefore = exportProjectIndex({ cwd: repoA, homeDir });
        assert.ok(readFileSync(expBefore.targetPath, "utf8").includes("Keep HTTP server bound strictly to loopback"));

        // 11. Quarantine rollback via Web UI succeeds AND automatically re-exports PROJECT_INDEX.md.
        const quarantineUrl = `${handle.url}api/projects/${encodeURIComponent(initA.projectId)}/memory/quarantine`;
        const okQuarRes = await fetch(quarantineUrl, {
          method: "POST",
          headers: validHeaders,
          body: JSON.stringify({
            entryId: proposed.record.entryId,
            expectedRevision: promotedJson.record.revision,
            expectedContentHash: promotedJson.record.contentHash,
            reason: "Testing rollback from Web UI",
            confirmPhrase: "APPROVE",
          }),
        });
        assert.equal(okQuarRes.status, 200);
        const quarJson = (await okQuarRes.json()) as {
          record: { state: string };
          reexportedWorktrees: string[];
        };
        assert.equal(quarJson.record.state, "quarantined");
        assert.equal(quarJson.reexportedWorktrees.length, 1);
        assert.equal(
          readFileSync(expBefore.targetPath, "utf8").includes("Keep HTTP server bound strictly to loopback"),
          false,
        );
      } finally {
        await handle.close();
      }

      // CLI help, invalid port, and empty-flag checks.
      const helpBuf = createCliBuffer();
      assert.equal(runCli(["ui", "--help"], helpBuf.io), 0);
      assert.ok(helpBuf.out().includes("--enable-approvals"));

      const badPortBuf = createCliBuffer();
      assert.equal(runCli(["ui", "--port", "99999"], badPortBuf.io), 2);

      const emptyHomeBuf = createCliBuffer();
      assert.equal(runCli(["ui", "--home", ""], emptyHomeBuf.io), 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("auto-falls back to next free port when default port is in use, while failing strictly on explicit --port conflict", async () => {
    const root = createTempDir("agentcarry-ac010-port-");
    const homeDir = join(root, "home");
    try {
      const first = await startLocalUiServer({ port: 0, homeDir });
      try {
        // Auto-fallback succeeds on next free port and records portFallbackFrom.
        const fallback = await startLocalUiServer({
          port: first.port,
          fallbackOnPortInUse: true,
          homeDir,
        });
        try {
          assert.notEqual(fallback.port, first.port);
          assert.equal(fallback.portFallbackFrom, first.port);
        } finally {
          await fallback.close();
        }

        // Explicit port without fallback fails deterministically with EADDRINUSE.
        await assert.rejects(
          () => startLocalUiServer({ port: first.port, fallbackOnPortInUse: false, homeDir }),
          (err: NodeJS.ErrnoException) => err.code === "EADDRINUSE",
        );
      } finally {
        await first.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("exposes strictly read-only project stats and primeBudget in /api/projects/:id and /api/projects/:id/stats", async () => {
    const root = createTempDir("agentcarry-ac010-stats-");
    const homeDir = join(root, "home");
    const repoA = join(root, "repo-stats");
    const repoMissing = join(root, "repo-will-delete");
    try {
      initGitRepo(repoA);
      initGitRepo(repoMissing);
      writeFileSync(
        join(repoA, "pass.test.mjs"),
        'import test from "node:test"; import assert from "node:assert/strict"; test("ok", () => assert.equal(1, 1));\n',
        "utf8",
      );
      runGit(repoA, ["add", "pass.test.mjs"]);
      runGit(repoA, ["commit", "-q", "-m", "test: add pass test"]);

      const initA = initProject({ cwd: repoA, homeDir, slug: "stats-ui" });
      runGit(repoA, ["add", ".agentcarry/project.toml"]);
      runGit(repoA, ["commit", "-q", "-m", "chore: manifest"]);

      const initMissing = initProject({ cwd: repoMissing, homeDir, slug: "deleted-wt" });
      // Simulate a registered project whose worktree directory was later removed from disk.
      rmSync(repoMissing, { recursive: true, force: true });

      const humanActor: ActorContext = {
        actorType: "human",
        actorId: "human:tester",
        sourceOrigin: "test:ui-stats",
      };
      addScopedTask({
        cwd: repoA,
        homeDir,
        taskId: "UI-STATS-1",
        title: "Verify stats in local UI",
        acceptanceCommand: "node --test pass.test.mjs",
        actor: humanActor,
      });
      claimScopedTask({ cwd: repoA, homeDir, taskId: "UI-STATS-1", actor: CLI_ACTOR });
      verifyScopedTask({ cwd: repoA, homeDir, taskId: "UI-STATS-1", actor: CLI_ACTOR });

      const handle = await startLocalUiServer({ port: 0, homeDir, cwd: repoA });
      const snapshotDbState = (dbPath: string) => {
        const db = openNodeSqliteAdapter(dbPath, { readOnly: true });
        try {
          const schemaVersion = db.get<{ v: number }>("SELECT MAX(version) AS v FROM schema_migrations")?.v ?? 0;
          const counts = {
            projects: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM projects")?.c ?? 0,
            scopes: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM scopes")?.c ?? 0,
            tasks: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM tasks")?.c ?? 0,
            memories: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM memory_entries")?.c ?? 0,
            handoffs: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM handoffs")?.c ?? 0,
            capsules: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM capsules")?.c ?? 0,
            auditEvents: db.get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_events")?.c ?? 0,
            maxAuditSeq: db.get<{ s: number | null }>("SELECT MAX(seq) AS s FROM audit_events")?.s ?? 0,
          };
          const taskHashes = db.all<{ task_id: string; revision: number; content_hash: string }>(
            "SELECT task_id, revision, content_hash FROM tasks ORDER BY task_id",
          );
          return { schemaVersion, counts, taskHashes };
        } finally {
          db.close();
        }
      };
      const dbBefore = snapshotDbState(initA.dbPath);
      try {
        // 1. HTML includes read-only stats & prime budget card logic with clear window labels.
        const htmlBody = await (await fetch(handle.url)).text();
        assert.ok(htmlBody.includes("Governance Stats & Prime Budget"));
        assert.ok(htmlBody.includes("Events: Last 7d"));
        assert.ok(htmlBody.includes("statsRequestSeq"));

        // 2. Detail endpoint bundles live read-only stats with primeBudget.status === "ok".
        const detailRes = await fetch(
          `${handle.url}api/projects/${encodeURIComponent(initA.projectId)}`,
        );
        assert.equal(detailRes.status, 200);
        const detail = (await detailRes.json()) as {
          stats: ScopedStatsSummary | null;
          auditEvents: unknown[];
        };
        assert.ok(detail.stats !== null);
        assert.equal(detail.stats.scopeMode, "current_scope");
        assert.equal(detail.stats.tasks.inProgress, 1);
        assert.equal(detail.stats.verification.passed, 1);
        assert.equal(detail.stats.verification.passRatePct, 100);
        assert.equal(detail.stats.primeBudget.status, "ok");
        assert.ok(detail.stats.primeBudget.estimatedTotalTokens > 0);
        const eventsBefore = detail.stats.totalAuditEvents;

        // 3. Dedicated stats endpoint supports allScopes=1 and days=14 without writing audit_events.
        const allRes = await fetch(
          `${handle.url}api/projects/${encodeURIComponent(initA.projectId)}/stats?allScopes=1&days=14`,
        );
        assert.equal(allRes.status, 200);
        const allStats = (await allRes.json()) as ScopedStatsSummary;
        assert.equal(allStats.scopeMode, "all_scopes");
        assert.equal(allStats.windowDays, 14);
        assert.equal(allStats.primeBudget.status, "not_applicable");
        assert.equal(allStats.totalAuditEvents, eventsBefore);

        // 4. Invalid days, conflicting allScopes+scopeId, or unknown scopeId returns clean 400 / 404.
        const badDaysRes = await fetch(
          `${handle.url}api/projects/${encodeURIComponent(initA.projectId)}/stats?days=0`,
        );
        assert.equal(badDaysRes.status, 400);
        const conflictRes = await fetch(
          `${handle.url}api/projects/${encodeURIComponent(initA.projectId)}/stats?allScopes=1&scopeId=${encodeURIComponent(initA.scopeId)}`,
        );
        assert.equal(conflictRes.status, 400);
        const badScopeRes = await fetch(
          `${handle.url}api/projects/${encodeURIComponent(initA.projectId)}/stats?scopeId=scope_nonexistent`,
        );
        assert.equal(badScopeRes.status, 404);

        // 5. Missing worktree degrades primeBudget cleanly to not_available (WORKTREE_PATH_MISSING).
        const missingRes = await fetch(
          `${handle.url}api/projects/${encodeURIComponent(initMissing.projectId)}/stats`,
        );
        assert.equal(missingRes.status, 200);
        const missingStats = (await missingRes.json()) as ScopedStatsSummary;
        assert.equal(missingStats.primeBudget.status, "not_available");
        assert.equal(missingStats.primeBudget.reason, "WORKTREE_PATH_MISSING");

        // 6. Strict zero-write invariant: schema version, table counts, task hashes, and audit seq unchanged.
        const dbAfter = snapshotDbState(initA.dbPath);
        assert.deepEqual(dbAfter, dbBefore);
      } finally {
        await handle.close();
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("selects active branch/subdir scope by default and reads legacy v7 DBs without mutating schema version", async () => {
    const root = createTempDir("agentcarry-ac010-scope-v7-");
    const homeDir = join(root, "home");
    const repoMulti = join(root, "repo-multi");
    const repoV7 = join(root, "repo-v7");
    try {
      initGitRepo(repoMulti);
      mkdirSync(join(repoMulti, "packages", "sub"), { recursive: true });
      const initMain = initProject({ cwd: repoMulti, homeDir, slug: "multi-branch-ui" });
      runGit(repoMulti, ["add", ".agentcarry/project.toml"]);
      runGit(repoMulti, ["commit", "-q", "-m", "chore: manifest"]);

      // Create multiple branches and initialize scopes; ensure active branch is tested both
      // with explicit `cwd` and when `cwd` is omitted (defaulting to process.cwd(), R2-M1).
      runGit(repoMulti, ["checkout", "-q", "-b", "branch-a"]);
      initProject({ cwd: repoMulti, homeDir, slug: "multi-branch-ui" });
      runGit(repoMulti, ["checkout", "-q", "-b", "feature/ui-scope"]);
      const initFeature = initProject({ cwd: repoMulti, homeDir, slug: "multi-branch-ui" });
      assert.notEqual(initFeature.scopeId, initMain.scopeId);

      // Prepare a real Schema v7 DB for repoV7.
      initGitRepo(repoV7);
      const initV7 = initProject({ cwd: repoV7, homeDir, slug: "legacy-v7-ui" });
      const boundV7 = resolveBoundScope({ cwd: repoV7, homeDir });
      rmSync(boundV7.dbPath, { force: true });
      const v7Db = openNodeSqliteAdapter(boundV7.dbPath);
      try {
        runMigrations(
          v7Db,
          CORE_MIGRATIONS.filter((m) => m.version <= 7),
        );
        const now = "2026-12-15T00:00:00.000Z";
        v7Db.run(
          `INSERT INTO projects (project_id, workspace_id, slug, canonical_root_path, state, token_budget, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, 'ACTIVE', 2400, 1, 7, 'h_proj_v7', ?, ?)`,
          [boundV7.projectId, boundV7.slug, boundV7.cloneRootPath, now, now],
        );
        v7Db.run(
          `INSERT INTO scopes (scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id, clone_root_path, worktree_path, git_ref, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, ?, ?, ?, ?, 1, 7, 'h_scope_v7', ?, ?)`,
          [
            boundV7.scopeId,
            boundV7.projectId,
            boundV7.cloneInstanceId,
            boundV7.worktreeInstanceId,
            boundV7.cloneRootPath,
            boundV7.worktreePath,
            boundV7.gitRef,
            now,
            now,
          ],
        );
        v7Db.run(
          `INSERT INTO tasks (task_id, workspace_id, project_id, scope_id, title, status, priority, acceptance_command, revision, schema_version, content_hash, created_at, updated_at)
           VALUES ('T-UI-V7', 'local-default', ?, ?, 'Legacy v7 UI task', 'ready', 'P1', 'node -e "process.exit(0)"', 1, 7, 'h_task_v7', ?, ?)`,
          [boundV7.projectId, boundV7.scopeId, now, now],
        );
      } finally {
        v7Db.close();
      }

      const handle = await startLocalUiServer({
        port: 0,
        homeDir,
        cwd: join(repoMulti, "packages", "sub"),
      });
      try {
        // 1. Multi-branch subdir selects exact active `feature/ui-scope` scope by default.
        const multiDetail = (await (
          await fetch(`${handle.url}api/projects/${encodeURIComponent(initFeature.projectId)}`)
        ).json()) as { stats: ScopedStatsSummary | null };
        assert.ok(multiDetail.stats !== null);
        assert.equal(multiDetail.stats.scope.scopeId, initFeature.scopeId);
        assert.equal(multiDetail.stats.scope.gitRef, "refs/heads/feature/ui-scope");

        // 2. Real Schema v7 DB works in both /api/projects/:id and /api/projects/:id/stats with zero migration.
        const v7DetailRes = await fetch(
          `${handle.url}api/projects/${encodeURIComponent(initV7.projectId)}`,
        );
        assert.equal(v7DetailRes.status, 200);
        const v7Detail = (await v7DetailRes.json()) as {
          tasks: Array<{ taskId: string; baselineGitHeadSha: string | null; allowedProtectedPaths: string[] }>;
          stats: ScopedStatsSummary | null;
        };
        assert.equal(v7Detail.tasks.length, 1);
        assert.equal(v7Detail.tasks[0]?.baselineGitHeadSha, null);
        assert.deepEqual(v7Detail.tasks[0]?.allowedProtectedPaths, []);
        assert.equal(v7Detail.stats?.primeBudget.status, "ok");

        const v7StatsRes = await fetch(
          `${handle.url}api/projects/${encodeURIComponent(initV7.projectId)}/stats`,
        );
        assert.equal(v7StatsRes.status, 200);

        const verifyV7 = openNodeSqliteAdapter(boundV7.dbPath, { readOnly: true });
        try {
          const maxVer = verifyV7.get<{ v: number }>("SELECT MAX(version) AS v FROM schema_migrations");
          const taskCount = verifyV7.get<{ c: number }>("SELECT COUNT(*) AS c FROM tasks")?.c ?? 0;
          const auditCount = verifyV7.get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_events")?.c ?? 0;
          assert.equal(maxVer?.v, 7);
          assert.equal(taskCount, 1);
          assert.equal(auditCount, 0);
        } finally {
          verifyV7.close();
        }
      } finally {
        await handle.close();
      }

      // 3. Omitting `cwd` (default `ac ui` launch from a subdirectory) still selects active branch scope (R2-M1).
      const prevCwd = process.cwd();
      process.chdir(join(repoMulti, "packages", "sub"));
      let implicitHandle: Awaited<ReturnType<typeof startLocalUiServer>> | null = null;
      try {
        implicitHandle = await startLocalUiServer({ port: 0, homeDir });
        const impDetail = (await (
          await fetch(`${implicitHandle.url}api/projects/${encodeURIComponent(initFeature.projectId)}`)
        ).json()) as { stats: ScopedStatsSummary | null };
        const impStats = (await (
          await fetch(`${implicitHandle.url}api/projects/${encodeURIComponent(initFeature.projectId)}/stats`)
        ).json()) as ScopedStatsSummary;
        assert.equal(impDetail.stats?.scope.scopeId, initFeature.scopeId);
        assert.equal(impDetail.stats?.scope.gitRef, "refs/heads/feature/ui-scope");
        assert.equal(impStats.scope.scopeId, initFeature.scopeId);
        assert.equal(impStats.scope.gitRef, "refs/heads/feature/ui-scope");
      } finally {
        if (implicitHandle) {
          await implicitHandle.close();
        }
        process.chdir(prevCwd);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
