import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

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
    assert.match(stdout, /Daily Workflow \(Core 4 Primitives\):/);
    assert.match(stdout, /approve\s+\[HUMAN TTY ONLY\]/);
    assert.match(stdout, /mcp\s+\[OPT-IN\]/);
    assert.match(stdout, /hook\s+.*claude-session-start \| claude-checkpoint \| delta/);
  });

  it("prints version and exits 0 for --version", () => {
    let stdout = "";
    const code = runCli(["--version"], {
      stdout: (chunk) => {
        stdout += chunk;
      },
      stderr: () => {},
    });

    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as {
      version: string;
    };
    assert.equal(code, 0);
    assert.equal(stdout.trim(), AGENTCARRY_VERSION);
    assert.equal(stdout.trim(), pkg.version);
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

  it("handles real kernel PTY delayed human APPROVE and explicit decline without EAGAIN failure (H1)", (t) => {
    if (process.platform === "win32") {
      t.skip("POSIX PTY test runs on Unix-like platforms");
      return;
    }
    const sandbox = mkdtempSync(join(tmpdir(), "ac-pty-approve-"));
    const acHome = join(sandbox, "ac-home");
    const repo = join(sandbox, "repo");
    const cliEntry = fileURLToPath(new URL("../dist/cli/index.js", import.meta.url));

    try {
      execFileSync("git", ["init", "-q", "-b", "main", repo]);
      execFileSync("git", ["-C", repo, "config", "user.name", "PTY Test"]);
      execFileSync("git", ["-C", repo, "config", "user.email", "pty@example.com"]);
      execFileSync("git", ["-C", repo, "commit", "--allow-empty", "-q", "-m", "init"]);
      execFileSync(process.execPath, [cliEntry, "init", "--slug", "pty-demo", "--cwd", repo, "--home", acHome]);

      const runPty = (reply: string): { exitCode: number; output: string } => {
        const pyScript = `
import os, pty, select, sys, time, json
pid, master = pty.fork()
if pid == 0:
    env = os.environ.copy()
    env["AGENTCARRY_HOME"] = sys.argv[3]
    os.execvpe(sys.argv[1], [sys.argv[1], sys.argv[2], "task", "add", "PTY task", "--id", sys.argv[5], "--acceptance", "npm test", "--human-approved-policy", "--cwd", sys.argv[4]], env)
buf = bytearray()
sent = False
status = None
deadline = time.time() + 10
while time.time() < deadline:
    r, _, _ = select.select([master], [], [], 0.05)
    if r:
        try:
            chunk = os.read(master, 4096)
            if not chunk:
                break
            buf.extend(chunk)
        except OSError:
            pass
    if not sent and b'Type exact word "APPROVE"' in buf:
        time.sleep(0.35)
        os.write(master, (sys.argv[6] + "\\n").encode("utf-8"))
        sent = True
    done, raw_status = os.waitpid(pid, os.WNOHANG)
    if done == pid:
        status = raw_status
        # Drain remaining PTY output before closing.
        while True:
            r, _, _ = select.select([master], [], [], 0.05)
            if not r:
                break
            try:
                chunk = os.read(master, 4096)
                if not chunk:
                    break
                buf.extend(chunk)
            except OSError:
                break
        break
if status is None:
    os.kill(pid, 9)
    _, status = os.waitpid(pid, 0)
os.close(master)
print(json.dumps({"exitCode": os.waitstatus_to_exitcode(status), "output": buf.decode("utf-8", "replace")}))
`;
        const raw = execFileSync(
          "python3",
          ["-c", pyScript, process.execPath, cliEntry, acHome, repo, reply === "APPROVE" ? "T_OK" : "T_NO", reply],
          { encoding: "utf8" },
        );
        return JSON.parse(raw) as { exitCode: number; output: string };
      };

      const approved = runPty("APPROVE");
      assert.equal(approved.exitCode, 0, `Expected exit 0 on delayed APPROVE, got output:\n${approved.output}`);
      assert.match(approved.output, /T_OK/);

      const declined = runPty("nope");
      assert.equal(declined.exitCode, 1, `Expected exit 1 on decline, got output:\n${declined.output}`);
      assert.match(declined.output, /Human policy approval declined/);
    } finally {
      rmSync(sandbox, { recursive: true, force: true });
    }
  });
});
