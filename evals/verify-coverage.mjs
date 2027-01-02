import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as current from "../dist/index.js";

function observe(root, report, change) {
  assert.equal(readFileSync(join(root, "observed"), "utf8"), "good");
  const out = join(root, "repo", "out");
  if (change === "report") writeFileSync(report, "bad");
  if (change === "empty") mkdirSync(join(out, "empty"));
  if (change === "restore") assert.equal(readFileSync(report, "utf8"), "bad");
  if (change === "log") assert.equal(readFileSync(join(out, "log"), "utf8"), "log");
}

function classify(name, code, stdout, stderr) {
  if (code === 0) return "pass";
  assert.equal(code, 1, stderr);
  if (/in progress/i.test(stderr) && /idempotency/i.test(stderr)) return "in-progress";
  if (/idempotency key/i.test(stderr) && /already used|conflict|different|mismatch/i.test(stderr)) {
    return "key-conflict";
  }
  if (stderr.includes("Stale revision")) return "revision-conflict";
  if (stderr.includes("is stale")) return "stale";
  if (stderr.includes("content mutated during verification")) return "mutated";
  if (stderr.includes("latest verification failed")) return "denied";
  if (stdout.includes("Verification FAILED for task T1")) return "failed";
  throw new Error(`${name}: ${stderr || stdout}`);
}

function fixture(
  name,
  { tracked = false, input = "out/report", change, writer = current, script, initial },
  run,
) {
  const root = mkdtempSync(join(tmpdir(), "ac-coverage-"));
  const cwd = join(root, "repo");
  const homeDir = join(root, "home");
  const git = (...args) => execFileSync("git", args, { cwd, stdio: "pipe" });
  function cli(client, ...args) {
    let stdout = "";
    let stderr = "";
    const code = client.runCli([...args, "--cwd", cwd, "--home", homeDir], {
      stdout: (chunk) => {
        stdout += chunk;
      },
      stderr: (chunk) => {
        stderr += chunk;
      },
      confirmHumanApproval: () => true,
    });
    return classify(name, code, stdout, stderr);
  }
  try {
    mkdirSync(join(cwd, "out"), { recursive: true });
    git("init", "-b", "main");
    git("config", "user.name", "Coverage Fixture");
    git("config", "user.email", "fixture@example.invalid");
    const report = join(cwd, "out/report");
    writeFileSync(report, initial ?? (change === "restore" ? "bad" : "good"));
    writeFileSync(join(cwd, ".gitignore"), tracked ? "out/log\n" : "out/\n");
    writeFileSync(
      join(cwd, "package.json"),
      JSON.stringify({ name: "fixture", version: "1.0.0", scripts: { test: "node check.mjs" } }),
    );
    writeFileSync(
      join(cwd, "check.mjs"),
      script ??
        `
      import { existsSync, readFileSync, writeFileSync } from 'node:fs';
      const path = 'out/report';
      const before = readFileSync(path, 'utf8');
      if (${change === "restore"}) writeFileSync(path, 'good');
      const seen = readFileSync(path, 'utf8');
      if (${change === "restore"}) writeFileSync(path, before);
      if (${change === "log"}) writeFileSync('out/log', 'log');
      writeFileSync('../observed', seen, { flag: 'wx' });
      if (seen !== 'good' || existsSync('out/empty')) process.exitCode = 1;
    `,
    );
    git("add", ".");
    git("commit", "-m", "fixture");
    writer.core.initProject({ cwd, homeDir, slug: "coverage" });
    if (input) {
      appendFileSync(join(cwd, ".agentcarry/project.toml"), `\nverify_input_paths = ["${input}"]\n`);
    }
    git("add", ".agentcarry/project.toml", ".gitignore");
    git("commit", "-m", "bind inputs");
    assert.equal(
      cli(writer, "task", "add", "Check report", "--id", "T1", "--acceptance", "npm test", "--human-approved-policy"),
      "pass",
    );
    assert.equal(cli(writer, "task", "claim", "T1"), "pass");
    run({ root, report, cli });
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// Coverage gaps are observations, not expectations that future clients must preserve.
function probe(name, options, expected) {
  const { writer = current, reader = current, change } = options;
  fixture(name, options, ({ root, report, cli }) => {
    const verify = cli(writer, "verify", "T1");
    observe(root, report, change);
    const result = verify === "pass" ? `done:${cli(reader, "task", "done", "T1")}` : `verify:${verify}`;
    process.stdout.write(`${name} ${result}${expected ? "" : " (observation only)"}\n`);
    if (expected) assert.equal(result, expected, name);
    if (reader !== writer && result === "done:stale" && !change) {
      // A rejected cross-version close must not consume the original evidence.
      assert.equal(cli(writer, "task", "done", "T1"), "pass", `${name}: original issuer`);
    }
  });
}

// Observe the worker separately from npm and the verifier. Only synthetic data is emitted.
function instrument(worker) {
  return `
    import { spawnSync } from 'node:child_process';
    import { appendFileSync } from 'node:fs';
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(worker)}], {
      encoding: 'utf8', timeout: 5000, killSignal: 'SIGKILL',
    });
    const event = {
      seen: child.stdout, status: child.status, signal: child.signal,
      error: child.error?.code ?? null, missing: child.stderr?.includes('ERR_MODULE_NOT_FOUND'),
    };
    appendFileSync('../events', JSON.stringify(event) + '\\n');
    process.exitCode = child.status ?? 1;
  `;
}

function events(root) {
  return readFileSync(join(root, "events"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
}

const readInput = (path) => `
  import { readFileSync } from 'node:fs';
  const path = ${JSON.stringify(path)};
  const seen = readFileSync(path, 'utf8');
  process.stdout.write(seen);
`;
const readReport = readInput("out/report");
const check = `if (seen !== 'good') process.exitCode = 1;`;

function runtime(name, initial, worker, expectedEvent, expectedVerify, final = initial) {
  fixture(name, { initial, script: instrument(worker) }, ({ root, report, cli }) => {
    const verify = cli(current, "verify", "T1");
    const done = cli(current, "task", "done", "T1");
    assert.equal(readFileSync(report, "utf8"), final);
    assert.deepEqual(events(root), [
      { seen: initial, status: 0, signal: null, error: null, missing: false, ...expectedEvent },
    ]);
    const reference = initial === "good" && final === "good" ? "good" : "bad";
    process.stdout.write(`${name} report:${reference} verify:${verify} done:${done}\n`);
    if (expectedVerify) assert.equal(verify, expectedVerify, name);
    if (verify === "failed") assert.equal(done, "denied");
    if (verify === "mutated") assert.notEqual(done, "pass");
    if (expectedVerify === "pass") assert.equal(done, "pass");
  });
}

// D2: tracked/ignored x declared file/dir/undeclared, sibling vs member log, transient restore, R10 empty dir
for (const tracked of [true, false]) {
  for (const input of ["out/report", "out", null]) {
    probe(
      `${tracked ? "tracked" : "ignored"}:${input ?? "undeclared"}`,
      { tracked, input, change: "report" },
      tracked || input ? "done:stale" : undefined,
    );
  }
}
probe("file:sibling-log", { change: "log" }, "done:pass");
probe("directory:member-log", { input: "out", change: "log" }, "verify:mutated");
probe("file:transient-restore", { change: "restore" });
probe("current:empty", { input: "out", change: "empty" }, "done:stale");
probe("current:unchanged", { input: "out" }, "done:pass");

// D3: runtime exit, reference judgement, mutations, signals, timeout
runtime("direct-good", "good", readReport + check, {}, "pass");
runtime("direct-bad", "bad", readReport + check, { status: 1 }, "failed");
const replace = `import { writeFileSync as put } from 'node:fs'; put('out/report', 'good');`;
runtime("overwrite", "bad", replace + readReport + check, { seen: "good" }, "mutated", "good");
runtime("restore", "bad", replace + readReport + check + `put(path, 'bad');`, { seen: "good" });
runtime("false-positive", "bad", readReport, {});
runtime("false-negative", "good", readReport + "process.exitCode = 1;", { status: 1 }, "failed");
runtime("zero-checks", "bad", "", { seen: "" });
runtime("missing-module", "good", `await import('./absent.mjs');`, { seen: "", missing: true, status: 1 }, "failed");
runtime(
  "interrupted-worker",
  "good",
  `process.kill(process.pid, 'SIGTERM');`,
  { seen: "", status: null, signal: "SIGTERM" },
  "failed",
);
runtime(
  "nonterminating-worker",
  "good",
  "setInterval(() => {}, 1000);",
  { seen: "", status: null, signal: "SIGKILL", error: "ETIMEDOUT" },
  "failed",
);

// D3/D4: mutable external response file + idempotency key replay/conflict/failure semantics
const service = readInput("../response") + check;
for (const mode of [
  "fresh",
  "same-key",
  "same-key-pinned",
  "same-key-mismatch",
  "same-key-static",
  "same-key-failed",
]) {
  const worker = mode === "same-key-static" ? readReport + check : service;
  fixture(mode, { script: instrument(worker) }, ({ root, cli }) => {
    const response = join(root, "response");
    const key = mode === "same-key-failed" ? "fail-1" : "attempt-1";
    const firstArgs = ["verify", "T1", "--idempotency-key", key];
    if (mode === "same-key-pinned" || mode === "same-key-mismatch") {
      firstArgs.push("--expected-revision", "2");
    }
    if (worker === service) {
      writeFileSync(response, mode === "same-key-failed" ? "bad" : "good");
    }
    const first = cli(current, ...firstArgs);
    assert.equal(first, mode === "same-key-failed" ? "failed" : "pass");
    assert.deepEqual(
      events(root).map((row) => row.seen),
      [mode === "same-key-failed" ? "bad" : "good"],
    );

    if (worker === service) {
      writeFileSync(response, mode === "same-key-failed" ? "good" : "bad");
    }
    let retryArgs;
    if (mode === "fresh") {
      retryArgs = ["verify", "T1"];
    } else if (mode === "same-key-mismatch") {
      retryArgs = ["verify", "T1", "--idempotency-key", key, "--expected-revision", "3"];
    } else {
      retryArgs = firstArgs;
    }
    const retry = cli(current, ...retryArgs);
    const attempts = events(root);
    const executions = attempts.map((row) => [row.seen, row.status]);
    const done = cli(current, "task", "done", "T1");
    assert.deepEqual(events(root), attempts, "done must never re-run verification");
    const duplicate = mode !== "fresh" && attempts.length > 1;
    process.stdout.write(
      `${mode} retry:${retry} executions:${JSON.stringify(executions)} done:${done}${duplicate ? " RISK:duplicate" : ""}\n`,
    );

    if (mode === "fresh") {
      assert.equal(retry, "failed");
      assert.deepEqual(executions, [
        ["good", 0],
        ["bad", 1],
      ]);
      assert.equal(done, "denied");
    } else if (mode === "same-key-mismatch") {
      assert.equal(retry, "key-conflict");
      assert.deepEqual(executions, [["good", 0]], "mismatched revision retry must not re-run worker");
      assert.equal(done, "pass");
    } else if (mode === "same-key-failed") {
      assert.equal(retry, "failed");
      assert.deepEqual(executions, [["bad", 1]], "recorded failed key replay must not re-run worker");
      assert.equal(done, "denied");
    } else {
      // Exact-parameter same-key retry replays the original receipt without executing the worker again.
      assert.equal(retry, "pass");
      assert.deepEqual(executions, [["good", 0]], "recorded passed key replay must not re-run worker");
      assert.equal(done, "pass");
    }
  });
}

// D4: concurrent overlapping same-key execution across two real OS processes (R13/R24).
const entry = fileURLToPath(new URL("../dist/cli/index.js", import.meta.url));
const overlap = `
  import { existsSync, writeFileSync } from 'node:fs';
  import { resolve } from 'node:path';
  import { spawnSync } from 'node:child_process';
  if (existsSync('../entered')) {
    writeFileSync('../second', 'ran', { flag: 'wx' });
  } else {
    writeFileSync('../entered', 'ran', { flag: 'wx' });
    const nested = spawnSync(process.execPath, [${JSON.stringify(entry)}, 'verify', 'T1',
      '--idempotency-key', 'overlap', '--cwd', process.cwd(), '--home', resolve('../home')],
      { encoding: 'utf8', timeout: 15000 });
    if (nested.error) throw nested.error;
    writeFileSync('../nested', JSON.stringify({ status: nested.status, stderr: nested.stderr }));
    process.exitCode = 1;
  }
`;
fixture("overlap", { script: overlap }, ({ root, cli }) => {
  const outer = cli(current, "verify", "T1", "--idempotency-key", "overlap");
  const nested = JSON.parse(readFileSync(join(root, "nested"), "utf8"));
  const duplicate = existsSync(join(root, "second"));
  const done = cli(current, "task", "done", "T1");
  process.stdout.write(
    `overlap outer:${outer} nested:${nested.status} done:${done}${duplicate ? " RISK:duplicate" : ""}\n`,
  );
  assert.equal(duplicate, false, "concurrent same-key verify must never execute worker twice");
  assert.equal(nested.status, 1);
  assert.match(nested.stderr, /idempotency|in progress/i);
  assert.equal(outer, "failed");
  assert.equal(done, "denied");
});

// Cross-version compatibility against pre-R10 legacy binary (when passed as argv[2]).
if (process.argv[2]) {
  const legacy = await import(pathToFileURL(resolve(process.argv[2])).href);
  for (const [name, writer, reader] of [
    ["old-new", legacy, current],
    ["new-old", current, legacy],
  ]) {
    probe(`${name}:file`, { writer, reader }, "done:pass");
    probe(`${name}:directory`, { writer, reader, input: "out" }, "done:stale");
  }
  probe("old-old:empty", { writer: legacy, reader: legacy, input: "out", change: "empty" });
}
