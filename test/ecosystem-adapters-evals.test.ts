import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { describe, it } from "node:test";

import {
  DEFAULT_HOST_CAPABILITY_MATRIX,
  renderAntigravityMcpConfig,
  renderCursorMcpConfig,
  renderCursorRulesMdc,
  renderGeminiCliConfig,
} from "../dist/adapters/index.js";
import { runCli, type CliIo } from "../dist/cli/index.js";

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

describe("AC-012: Cursor / Antigravity / Gemini CLI adapters & reproducible evals benchmark", () => {
  it("registers cursor, antigravity, and gemini-cli honestly in capability matrix and renders valid read-only configs", () => {
    const hostIds = new Set(DEFAULT_HOST_CAPABILITY_MATRIX.map((h) => h.hostId));
    for (const id of ["cursor", "antigravity", "gemini-cli"]) {
      assert.equal(hostIds.has(id), true, `Missing hostId ${id}`);
      const entry = DEFAULT_HOST_CAPABILITY_MATRIX.find((h) => h.hostId === id)!;
      assert.equal(entry.protocolAdapterImplemented, true);
      assert.equal(entry.capabilities.stdioMcp, true);
      if (id === "gemini-cli") {
        // Honest reporting: unverified until live @google/gemini-cli binary signoff is performed.
        assert.equal(entry.verified, false);
      } else {
        // Live-verified on agy 1.5.26 and cursor-agent 2026.12.04-3564be9 (2026-12-09).
        assert.equal(entry.verified, true);
        assert.ok(entry.minVerifiedVersion && entry.minVerifiedVersion.length > 0);
      }
    }

    const cursorJson = JSON.parse(renderCursorMcpConfig({ cwd: "/repo/demo" })) as {
      mcpServers: { agentcarry: { command: string; args: string[] } };
    };
    assert.equal(cursorJson.mcpServers.agentcarry.command, "ac");
    assert.deepEqual(cursorJson.mcpServers.agentcarry.args, ["mcp", "--cwd", "/repo/demo"]);

    const cursorMdc = renderCursorRulesMdc();
    assert.ok(cursorMdc.includes("alwaysApply: true"));
    assert.ok(cursorMdc.includes("carry_prime"));

    const agyJson = JSON.parse(renderAntigravityMcpConfig({ serverName: "ac_local" })) as {
      mcpServers: { ac_local: { disabled: boolean } };
    };
    assert.equal(agyJson.mcpServers.ac_local.disabled, false);

    const geminiJson = JSON.parse(renderGeminiCliConfig({})) as {
      mcpServers: { agentcarry: { trust: boolean } };
    };
    assert.equal(geminiJson.mcpServers.agentcarry.trust, false);

    // CLI subcommands succeed and reject invalid serverName with exit code 2.
    for (const sub of ["cursor-config", "cursor-rules", "antigravity-config", "gemini-config"]) {
      const buf = createCliBuffer();
      assert.equal(runCli(["adapter", sub], buf.io), 0, buf.err());
      assert.ok(buf.out().length > 20);
    }
    const badBuf = createCliBuffer();
    assert.equal(runCli(["adapter", "cursor-config", "--server-name", "bad name!"], badBuf.io), 2);
  });

  it("runs evals/run-benchmarks.mjs cleanly with 100% cache prefix stability, positive token savings, and 6/6 anti-drift probes", () => {
    const raw = execFileSync("node", ["evals/run-benchmarks.mjs", "--json"], {
      cwd: process.cwd(),
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const report = JSON.parse(raw) as {
      ok: boolean;
      metrics: {
        cachePrefixStabilityPct: number;
        tokenSavingsPct: number;
        steadyTurnSavingsPct: number;
        antiDriftPassed: number;
        antiDriftTotal: number;
      };
    };
    assert.equal(report.ok, true);
    assert.equal(report.metrics.cachePrefixStabilityPct, 100);
    assert.ok(report.metrics.tokenSavingsPct > 0);
    assert.equal(report.metrics.steadyTurnSavingsPct, 100);
    assert.equal(report.metrics.antiDriftPassed, 6);
    assert.equal(report.metrics.antiDriftTotal, 6);
  });
});
