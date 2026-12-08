import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  addScopedMemory,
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
  it("serves multi-project overview, enforces Host/CSRF/APPROVE/snapshot-hash guards, and completes promote + quarantine rollback", async () => {
    const root = createTempDir("agentcarry-ac010-ui-");
    const homeDir = join(root, "home");
    const repoA = join(root, "repo-alpha");
    const repoB = join(root, "repo-beta");
    try {
      initGitRepo(repoA);
      initGitRepo(repoB);
      const initA = initProject({ cwd: repoA, homeDir, slug: "alpha-ui" });
      const initB = initProject({ cwd: repoB, homeDir, slug: "beta-ui" });

      // Seed 1 proposed L1 rule in repoA.
      const proposed = addScopedMemory({
        cwd: repoA,
        homeDir,
        tier: "L1_HOT",
        category: "convention",
        title: "Keep HTTP server bound strictly to loopback",
        body: "Local governance console must bind exclusively to 127.0.0.1 with CSRF token.",
        originWhy: "Security review requirement (file:README.md:1)",
        triggerCond: "When editing local HTTP endpoints",
        proposeOnly: true,
        actor: CLI_ACTOR,
      });
      assert.equal(proposed.record.state, "proposed");

      const handle = await startLocalUiServer({ port: 0, homeDir, cwd: repoA });
      try {
        assert.equal(handle.host, "127.0.0.1");
        assert.ok(handle.port > 0);

        // 1. HTML dashboard with security headers.
        const htmlRes = await fetch(handle.url);
        assert.equal(htmlRes.status, 200);
        assert.equal(htmlRes.headers.get("x-frame-options"), "DENY");
        assert.equal(htmlRes.headers.get("x-content-type-options"), "nosniff");
        assert.ok((htmlRes.headers.get("content-security-policy") ?? "").includes("frame-ancestors 'none'"));
        const htmlBody = await htmlRes.text();
        assert.ok(htmlBody.includes("AgentCarry"));

        // 2. Multi-project overview lists both projects accurately.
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

        // 3. Doctor endpoint returns read-only snapshot.
        const docRes = await fetch(`${handle.url}api/doctor`);
        assert.equal(docRes.status, 200);
        const docJson = (await docRes.json()) as { initialized: boolean; ok: boolean };
        assert.equal(docJson.initialized, true);
        assert.equal(docJson.ok, true);

        // 4. DNS rebinding protection: invalid Host header is rejected with 403.
        const rebindRes = await rawHttpRequest({
          port: handle.port,
          method: "GET",
          path: "/api/projects",
          headers: { Host: "evil.attacker:1234" },
        });
        assert.equal(rebindRes.status, 403);

        // 5. CSRF token enforcement: missing or wrong token -> 403.
        const promoteUrl = `${handle.url}api/projects/${encodeURIComponent(initA.projectId)}/memory/promote`;
        const noTokenRes = await fetch(promoteUrl, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            entryId: proposed.record.entryId,
            expectedRevision: proposed.record.revision,
            expectedContentHash: proposed.record.contentHash,
            confirmPhrase: "APPROVE",
          }),
        });
        assert.equal(noTokenRes.status, 403);

        // 6. Cross-origin POST rejected even with valid token -> 403.
        const badOriginRes = await rawHttpRequest({
          port: handle.port,
          method: "POST",
          path: `/api/projects/${encodeURIComponent(initA.projectId)}/memory/promote`,
          headers: {
            Host: `127.0.0.1:${handle.port}`,
            Origin: "https://evil.example",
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
        assert.equal(badOriginRes.status, 403);

        // 7. Missing exact APPROVE phrase -> 403.
        const badConfirmRes = await fetch(promoteUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-AgentCarry-Token": handle.sessionToken,
          },
          body: JSON.stringify({
            entryId: proposed.record.entryId,
            expectedRevision: proposed.record.revision,
            expectedContentHash: proposed.record.contentHash,
            confirmPhrase: "yes",
          }),
        });
        assert.equal(badConfirmRes.status, 403);

        // 8. Wrong expectedContentHash -> 409 snapshot lock conflict.
        const staleHashRes = await fetch(promoteUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-AgentCarry-Token": handle.sessionToken,
          },
          body: JSON.stringify({
            entryId: proposed.record.entryId,
            expectedRevision: proposed.record.revision,
            expectedContentHash: "0".repeat(64),
            confirmPhrase: "APPROVE",
          }),
        });
        assert.equal(staleHashRes.status, 409);

        // 9. Valid snapshot-locked human approval promotes proposal to active L4_HUMAN_VERIFIED.
        const okPromoteRes = await fetch(promoteUrl, {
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
        assert.equal(okPromoteRes.status, 200);
        const promotedJson = (await okPromoteRes.json()) as {
          record: { state: string; trustLevel: string; revision: number; contentHash: string };
        };
        assert.equal(promotedJson.record.state, "active");
        assert.equal(promotedJson.record.trustLevel, "L4_HUMAN_VERIFIED");

        // 10. Quarantine rollback via Web UI succeeds and leaves audit trail.
        const quarantineUrl = `${handle.url}api/projects/${encodeURIComponent(initA.projectId)}/memory/quarantine`;
        const okQuarRes = await fetch(quarantineUrl, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-AgentCarry-Token": handle.sessionToken,
          },
          body: JSON.stringify({
            entryId: proposed.record.entryId,
            expectedRevision: promotedJson.record.revision,
            expectedContentHash: promotedJson.record.contentHash,
            reason: "Testing rollback from Web UI",
            confirmPhrase: "APPROVE",
          }),
        });
        assert.equal(okQuarRes.status, 200);
        const quarJson = (await okQuarRes.json()) as { record: { state: string } };
        assert.equal(quarJson.record.state, "quarantined");

        // Verify audit trail records human:web-ui events.
        const detailRes = await fetch(`${handle.url}api/projects/${encodeURIComponent(initA.projectId)}`);
        assert.equal(detailRes.status, 200);
        const detailJson = (await detailRes.json()) as {
          auditEvents: Array<{ actorId: string; eventType: string }>;
        };
        assert.ok(detailJson.auditEvents.some((e) => e.actorId === "human:web-ui" && e.eventType === "memory.promoted"));
        assert.ok(detailJson.auditEvents.some((e) => e.actorId === "human:web-ui" && e.eventType === "memory.quarantined"));
      } finally {
        await handle.close();
      }

      // CLI help & invalid port check.
      const helpBuf = createCliBuffer();
      assert.equal(runCli(["ui", "--help"], helpBuf.io), 0);
      assert.ok(helpBuf.out().includes("127.0.0.1"));

      const badPortBuf = createCliBuffer();
      assert.equal(runCli(["ui", "--port", "99999"], badPortBuf.io), 2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
