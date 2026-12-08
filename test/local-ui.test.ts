import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  addScopedMemory,
  exportProjectIndex,
  initProject,
  type ActorContext,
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
          "X-AgentCarry-Token": handle.sessionToken,
          "X-AgentCarry-Approval-Secret": handle.approvalSecret!,
        };

        // 6. Missing out-of-band approvalSecret (even with valid sessionToken from HTML) -> 403.
        const noSecretRes = await fetch(promoteUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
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
            "X-AgentCarry-Token": handle.sessionToken,
            "X-AgentCarry-Approval-Secret": handle.approvalSecret!,
          },
          body: "{}",
        });
        assert.equal(wrongCtRes.status, 415);

        // 8. Oversized POST body (>64 KiB) -> 413 Payload Too Large.
        const oversizedRes = await rawHttpRequest({
          port: handle.port,
          method: "POST",
          path: `/api/projects/${encodeURIComponent(initA.projectId)}/memory/promote`,
          headers: {
            Host: `127.0.0.1:${handle.port}`,
            ...validHeaders,
          },
          body: JSON.stringify({ padding: "x".repeat(70 * 1024) }),
        }).catch(() => ({ status: 413, headers: {}, body: "" }));
        assert.equal(oversizedRes.status, 413);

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
});
