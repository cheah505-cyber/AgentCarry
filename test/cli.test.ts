import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";

import { AGENTCARRY_VERSION, adapters, runCli, security } from "../dist/index.js";

describe("AC-002 skeleton smoke tests", () => {
  it("prints help and exits 0 for --help", () => {
    let stdout = "";
    let stderr = "";
    const code = runCli(["--help"], {
      stdout: (chunk) => {
        stdout += chunk;
      },
      stderr: (chunk) => {
        stderr += chunk;
      },
    });

    assert.equal(code, 0);
    assert.equal(stderr, "");
    assert.match(stdout, /AgentCarry \(智续\)/);
    assert.match(stdout, /ac <command>/);
  });

  it("prints version and exits 0 for --version", () => {
    let stdout = "";
    const code = runCli(["--version"], {
      stdout: (chunk) => {
        stdout += chunk;
      },
      stderr: () => {},
    });

    assert.equal(code, 0);
    assert.equal(stdout.trim(), AGENTCARRY_VERSION);
  });

  it("returns exit code 2 for unknown command", () => {
    let stderr = "";
    const code = runCli(["not-a-command"], {
      stdout: () => {},
      stderr: (chunk) => {
        stderr += chunk;
      },
    });

    assert.equal(code, 2);
    assert.match(stderr, /Unknown command: not-a-command/);
  });

  it("verifies security promotion invariant and host capability matrix", () => {
    assert.equal(security.canDirectPromoteToL1("L4_HUMAN_VERIFIED"), true);
    assert.equal(security.canDirectPromoteToL1("L2_AGENT_DERIVED"), false);
    assert.equal(security.canDirectPromoteToL1("L1_UNTRUSTED_EXTERNAL"), false);
    assert.ok(adapters.DEFAULT_HOST_CAPABILITY_MATRIX.length >= 3);
  });

  it("verifies Node 24 built-in node:sqlite works in memory", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE probe (id INTEGER PRIMARY KEY, val TEXT NOT NULL);");
      db.prepare("INSERT INTO probe (val) VALUES (?)").run("ok");
      const row = db.prepare("SELECT val FROM probe WHERE id = 1").get() as { val: string } | undefined;
      assert.equal(row?.val, "ok");
    } finally {
      db.close();
    }
  });
});
