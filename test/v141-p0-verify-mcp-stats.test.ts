import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterEach, describe, it } from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { handleClaudeSessionStartHook, renderClaudeCodeHookConfig } from "../dist/adapters/index.js";
import { runCli } from "../dist/cli/index.js";
import {
  AgentCarryStore,
  CORE_MIGRATIONS,
  addScopedMemory,
  addScopedTask,
  buildVerifyFailureDisplaySnippet,
  claimScopedTask,
  discoverStaticRoutePointers,
  estimatePrimeBaseOverheadTokens,
  getScopedStats,
  initProject,
  openNodeSqliteAdapter,
  primeScope,
  promoteScopedMemory,
  resolveBoundScope,
  runMigrations,
  saveScopedHandoff,
  type ActorContext,
} from "../dist/core/index.js";
import {
  OUTPUT_REDACTED_FALLBACK,
  projectSafeVerificationOutput,
  scanTextForSecrets,
} from "../dist/security/index.js";

const CLI_DIST_PATH = resolve(process.cwd(), "dist/cli/index.js");

const humanActor: ActorContext = {
  actorType: "human",
  actorId: "human:v141",
  sourceOrigin: "test:v141",
};

const agentActor: ActorContext = {
  actorType: "cli_unverified",
  actorId: "agent:v141",
  sourceOrigin: "test:v141",
};

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", [...args], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function makeFixture(slug = "v141-demo", tokenBudget?: number) {
  const root = createTempDir("ac-v141-");
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(join(repo, "src"), { recursive: true });
  runGit(repo, ["init", "-q", "-b", "main"]);
  runGit(repo, ["config", "user.email", "test@example.local"]);
  runGit(repo, ["config", "user.name", "Test"]);
  writeFileSync(join(repo, "README.md"), "# V141 Fixture\n");
  writeFileSync(join(repo, "src", "app.js"), "export const value = 42;\n");
  runGit(repo, ["add", "."]);
  runGit(repo, ["commit", "-qm", "initial"]);
  initProject({
    cwd: repo,
    homeDir: home,
    slug,
    ...(tokenBudget !== undefined ? { tokenBudget } : {}),
  });
  runGit(repo, ["add", ".agentcarry/project.toml"]);
  runGit(repo, ["commit", "-qm", "chore: agentcarry manifest"]);
  const scope = resolveBoundScope({ cwd: repo, homeDir: home });
  return { root, repo, home, scope };
}

function captureCli(
  argv: readonly string[],
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  let stdout = "";
  let stderr = "";
  const code = runCli(argv, {
    stdout: (chunk: string) => {
      stdout += chunk;
    },
    stderr: (chunk: string) => {
      stderr += chunk;
    },
  });
  return { code, stdout, stderr };
}

function cli(
  fixture: { readonly repo: string; readonly home: string },
  args: readonly string[],
): { readonly code: number; readonly stdout: string; readonly stderr: string } {
  return captureCli([...args, "--cwd", fixture.repo, "--home", fixture.home]);
}

function addAndClaimTask(
  fixture: { readonly repo: string; readonly home: string },
  taskId: string,
  acceptanceCommand: string,
): void {
  addScopedTask({
    cwd: fixture.repo,
    homeDir: fixture.home,
    taskId,
    title: `Task ${taskId}`,
    acceptanceCommand,
    actor: humanActor,
  });
  claimScopedTask({
    cwd: fixture.repo,
    homeDir: fixture.home,
    taskId,
    actor: agentActor,
  });
}

function sha256Text(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function writeFixtureScript(
  fixture: { readonly repo: string },
  fileName: string,
  source: string,
): string {
  writeFileSync(join(fixture.repo, fileName), source, "utf8");
  return `node ${fileName}`;
}

function parseCliJson(stdout: string): Record<string, unknown> {
  return JSON.parse(stdout) as Record<string, unknown>;
}

interface CliVerifyEvidence {
  readonly outputSnippet: string;
  readonly stdoutSha256: string;
  readonly stderrSha256: string;
}

function readVerifyEvidence(payload: Record<string, unknown>): CliVerifyEvidence {
  const raw = payload.evidence;
  assert.ok(raw !== null && typeof raw === "object", "evidence must be an object");
  const evidence = raw as Record<string, unknown>;
  assert.equal(typeof evidence.outputSnippet, "string");
  assert.equal(typeof evidence.stdoutSha256, "string");
  assert.equal(typeof evidence.stderrSha256, "string");
  return {
    outputSnippet: evidence.outputSnippet as string,
    stdoutSha256: evidence.stdoutSha256 as string,
    stderrSha256: evidence.stderrSha256 as string,
  };
}

function hasUnpairedSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = i + 1 < text.length ? text.charCodeAt(i + 1) : -1;
      if (next < 0xdc00 || next > 0xdfff) {
        return true;
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true;
    }
  }
  return false;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("v1.4.1 P0 quality and token-efficiency closure", () => {
  it("WP-1 projects secrets safely in persisted evidence, audit events, CLI human output, and default JSON", () => {
    const fixture = makeFixture();
    const secrets = [
      { name: "ghp", token: "gh" + "p_" + "AbCdEfGhIjKlMnOpQrStUvWxYz9876" },
      { name: "sk", token: "sk" + "-" + "proj-" + "QwErTyUiOpAsDfGhJkLzXcVbNm9876" },
      { name: "aws", token: "AK" + "IA" + "ABCDEFGHIJKLMNOP" },
    ];
    const cases: Array<{
      readonly id: string;
      readonly token: string;
      readonly command: string;
      readonly rawStdout: string;
      readonly rawStderr: string;
    }> = [
      {
        id: "T_SEC_STDERR",
        token: secrets[0]!.token,
        command: writeFixtureScript(
          fixture,
          "sec-stderr.mjs",
          `process.stdout.write("stdout-ok");process.stderr.write(${JSON.stringify(`${secrets[0]!.token} failure`)});process.exitCode = 1;\n`,
        ),
        rawStdout: "stdout-ok",
        rawStderr: `${secrets[0]!.token} failure`,
      },
      {
        id: "T_SEC_HEAD",
        token: secrets[1]!.token,
        command: writeFixtureScript(
          fixture,
          "sec-head.mjs",
          `process.stdout.write(${JSON.stringify(`${secrets[1]!.token} head${"A".repeat(3000)}`)});process.exitCode = 1;\n`,
        ),
        rawStdout: `${secrets[1]!.token} head${"A".repeat(3000)}`,
        rawStderr: "",
      },
      {
        id: "T_SEC_TAIL",
        token: secrets[2]!.token,
        command: writeFixtureScript(
          fixture,
          "sec-tail.mjs",
          `process.stdout.write(${JSON.stringify(`${"A".repeat(3000)} ${secrets[2]!.token}`)});process.exitCode = 1;\n`,
        ),
        rawStdout: `${"A".repeat(3000)} ${secrets[2]!.token}`,
        rawStderr: "",
      },
      {
        id: "T_SEC_BOUNDARY",
        token: secrets[0]!.token,
        command: writeFixtureScript(
          fixture,
          "sec-boundary.mjs",
          `process.stdout.write(${JSON.stringify(`${"A".repeat(3000)} ${secrets[0]!.token} ${"B".repeat(1000)}`)});process.exitCode = 1;\n`,
        ),
        rawStdout: `${"A".repeat(3000)} ${secrets[0]!.token} ${"B".repeat(1000)}`,
        rawStderr: "",
      },
    ];

    for (const testCase of cases) {
      addAndClaimTask(fixture, testCase.id, testCase.command);

      const human = cli(fixture, ["verify", testCase.id]);
      assert.equal(human.code, 1, human.stderr);
      assert.match(human.stdout, /Verification FAILED/);
      assert.match(human.stdout, /Output \(sanitized\):/);
      assert.equal(human.stdout.includes(testCase.token), false, "human output must not include plaintext secret");
      assert.equal(
        human.stdout.includes(testCase.token.slice(4, 16)),
        false,
        "human output must not include secret body fragment",
      );
      if (testCase.id === "T_SEC_STDERR") {
        assert.match(human.stdout, /\[REDACTED_SECRET\]/);
      }

      const jsonRes = cli(fixture, ["verify", testCase.id, "--json"]);
      assert.equal(jsonRes.code, 1, jsonRes.stderr);
      const payload = parseCliJson(jsonRes.stdout);
      assert.equal(payload.outputOmitted, true);
      assert.equal("scope" in payload, true, "default verify --json must preserve scope metadata");
      assert.equal("stdout" in payload, false);
      assert.equal("stderr" in payload, false);
      const evidence = readVerifyEvidence(payload);
      assert.ok(Buffer.byteLength(evidence.outputSnippet, "utf8") <= 1024);
      assert.equal(evidence.outputSnippet.includes(testCase.token), false);
      assert.equal(evidence.outputSnippet.includes(testCase.token.slice(4, 16)), false);
      assert.equal(scanTextForSecrets(evidence.outputSnippet).length, 0);
      assert.equal(evidence.stdoutSha256, sha256Text(testCase.rawStdout));
      assert.equal(evidence.stderrSha256, sha256Text(testCase.rawStderr));
      assert.equal(jsonRes.stdout.includes(testCase.token), false);
      assert.equal(jsonRes.stdout.includes(testCase.token.slice(4, 16)), false);
      if (testCase.id === "T_SEC_BOUNDARY") {
        assert.equal(
          evidence.outputSnippet.includes(testCase.token.slice(-10)),
          false,
          "pre-truncation security scan must prevent tail-window partial secret leakage",
        );
      }
      if (testCase.id === "T_SEC_STDERR") {
        const showOutput = cli(fixture, ["verify", testCase.id, "--json", "--show-output"]);
        assert.equal(showOutput.code, 1, showOutput.stderr);
        const full = parseCliJson(showOutput.stdout);
        assert.equal(full.outputOmitted, false);
        assert.equal(full.stdout, testCase.rawStdout);
        assert.equal(full.stderr, testCase.rawStderr);
      }
    }

    const db = openNodeSqliteAdapter(fixture.scope.dbPath, { readOnly: true });
    try {
      const taskRows = db.all<{ task_id: string; verification_evidence_json: string }>(
        "SELECT task_id, verification_evidence_json FROM tasks",
      );
      for (const row of taskRows) {
        const matchedCase = cases.find((c) => c.id === row.task_id);
        assert.ok(matchedCase);
        const evidence = JSON.parse(row.verification_evidence_json) as { outputSnippet: string };
        assert.equal(row.verification_evidence_json.includes(matchedCase.token), false);
        assert.equal(row.verification_evidence_json.includes(matchedCase.token.slice(4, 16)), false);
        assert.equal(evidence.outputSnippet.includes(matchedCase.token), false);
      }
      const auditRows = db.all<Record<string, unknown>>("SELECT * FROM audit_events");
      for (const row of auditRows) {
        const serialized = JSON.stringify(row);
        for (const secret of secrets) {
          assert.equal(serialized.includes(secret.token), false, "audit_events must never contain plaintext secret");
          assert.equal(
            serialized.includes(secret.token.slice(4, 16)),
            false,
            "audit_events must never contain secret body fragment",
          );
        }
      }
    } finally {
      db.close();
    }

    addAndClaimTask(
      fixture,
      "T_VERIFY_OK",
      writeFixtureScript(fixture, "verify-ok.mjs", 'process.stdout.write("SUCCESS_MARKER_OUT");\n'),
    );
    const okHuman = cli(fixture, ["verify", "T_VERIFY_OK"]);
    assert.equal(okHuman.code, 0, okHuman.stderr);
    assert.match(okHuman.stdout, /Verification PASSED/);
    assert.equal(okHuman.stdout.includes("Output (sanitized)"), false);
    assert.equal(okHuman.stdout.includes("SUCCESS_MARKER_OUT"), false);
    const okJson = cli(fixture, ["verify", "T_VERIFY_OK", "--json"]);
    assert.equal(okJson.code, 0, okJson.stderr);
    const okPayload = parseCliJson(okJson.stdout);
    assert.equal(okPayload.outputOmitted, true);
    assert.equal("scope" in okPayload, true);
    assert.equal("stdout" in okPayload, false);
    assert.equal("stderr" in okPayload, false);
  });

  it("WP-1 redacts full PEM private key blocks and fails closed on ANSI/Bidi-split tokens", () => {
    const fixture = makeFixture();
    const pemHeader = ["-----BEGIN", "RSA", "PRIVATE", "KEY-----"].join(" ");
    const pemBody1 = "MIIEpAIBAAKCAQEA0Z3VS5JJcds3xfn/ygWyF8PbnGy0AHB7M";
    const pemBody2 = "SECONDLINEBASE64PRIVATEKEYMATERIAL1234567890ABCDEF";
    const pemFooter = ["-----END", "RSA", "PRIVATE", "KEY-----"].join(" ");
    writeFileSync(
      join(fixture.repo, "emit-pem.mjs"),
      `process.stderr.write(${JSON.stringify(`${pemHeader}\n${pemBody1}\n${pemBody2}\n${pemFooter}\npem error`)});\nprocess.exitCode = 1;\n`,
      "utf8",
    );
    addAndClaimTask(fixture, "T_PEM_BLOCK", "node emit-pem.mjs");

    const pemHuman = cli(fixture, ["verify", "T_PEM_BLOCK"]);
    assert.equal(pemHuman.code, 1, pemHuman.stderr);
    assert.match(pemHuman.stdout, /\[REDACTED_SECRET\]/);
    assert.equal(pemHuman.stdout.includes(pemBody1), false, "PEM body line 1 must never appear in human output");
    assert.equal(pemHuman.stdout.includes(pemBody2), false, "PEM body line 2 must never appear in human output");
    assert.equal(pemHuman.stdout.includes("END RSA PRIVATE KEY"), false, "PEM footer must never appear in human output");

    const pemJson = cli(fixture, ["verify", "T_PEM_BLOCK", "--json"]);
    assert.equal(pemJson.code, 1, pemJson.stderr);
    assert.equal(pemJson.stdout.includes(pemBody1), false);
    assert.equal(pemJson.stdout.includes(pemBody2), false);
    assert.equal(pemJson.stdout.includes("END RSA PRIVATE KEY"), false);

    // ANSI CSI/OSC/DCS, Bidi, invisible format chars & TAB split tokens must fail closed (GLM H-1 + M-1').
    const splitSeparators = [
      "\u001b[0m",
      "\u001b]8;;https://example.invalid\u0007",
      "\u001bP+q5440\u001b\\",
      "\u202e",
      "\u200b",
      "\u200c",
      "\u200d",
      "\u2060",
      "\ufeff",
      "\u00ad",
      "\t",
    ];
    for (const sep of splitSeparators) {
      const splitToken = `${"gh" + "p_"}AbcdEf${sep}GhIjKlMnOpQrStUvWxYz9876`;
      const projected = projectSafeVerificationOutput(`prefix ${splitToken} suffix`);
      assert.equal(projected.secretRedacted, true, `separator ${JSON.stringify(sep)} must redact`);
      assert.equal(projected.text, OUTPUT_REDACTED_FALLBACK, `separator ${JSON.stringify(sep)} must fail closed`);
      assert.equal(projected.text.includes("AbcdEf"), false);
    }

    // GLM M-2': unterminated DCS / APC escape sequence must NOT swallow subsequent failure lines.
    const unterminatedDcs = projectSafeVerificationOutput(
      "line1\n\u001bP+q5440 unterminated\nFAIL: expected 42 got 41\n  at test/x.ts:9:3",
    );
    assert.equal(unterminatedDcs.secretRedacted, false);
    assert.match(unterminatedDcs.text, /line1/);
    assert.match(unterminatedDcs.text, /FAIL: expected 42 got 41/);
    assert.match(unterminatedDcs.text, /at test\/x\.ts:9:3/);

    const unterminatedApc = projectSafeVerificationOutput(
      "AssertionError: root\n\u001b_user-data-no-term\nFAIL: tail line preserved",
    );
    assert.equal(unterminatedApc.secretRedacted, false);
    assert.match(unterminatedApc.text, /AssertionError: root/);
    assert.match(unterminatedApc.text, /FAIL: tail line preserved/);

    const strayPemEnd = projectSafeVerificationOutput(`some context\n${pemFooter}\ntail`);
    assert.equal(strayPemEnd.secretRedacted, true);
    assert.equal(strayPemEnd.text, OUTPUT_REDACTED_FALLBACK);

    // Verify zero PEM body persistence in tasks and audit_events.
    const db = openNodeSqliteAdapter(fixture.scope.dbPath, { readOnly: true });
    try {
      const taskRow = db.get<{ verification_evidence_json: string }>(
        "SELECT verification_evidence_json FROM tasks WHERE task_id = 'T_PEM_BLOCK'",
      );
      assert.ok(taskRow);
      assert.equal(taskRow.verification_evidence_json.includes(pemBody1), false);
      assert.equal(taskRow.verification_evidence_json.includes(pemBody2), false);
      assert.equal(taskRow.verification_evidence_json.includes("END RSA PRIVATE KEY"), false);
      const auditRows = db.all<Record<string, unknown>>("SELECT * FROM audit_events");
      assert.ok(auditRows.length > 0);
      for (const row of auditRows) {
        const serialized = JSON.stringify(row);
        assert.equal(serialized.includes(pemBody1), false);
        assert.equal(serialized.includes(pemBody2), false);
        assert.equal(serialized.includes("END RSA PRIVATE KEY"), false);
      }
    } finally {
      db.close();
    }
  });

  it("WP-1 preserves both head and tail root errors, prevents stderr from starving stdout, and avoids cut markers", () => {
    const fixture = makeFixture();
    // Codex B-01: first-line root AssertionError followed by 500 noisy OK lines.
    addAndClaimTask(
      fixture,
      "T_HEAD_ROOT_ERR",
      writeFixtureScript(
        fixture,
        "head-root-err.mjs",
        'console.log("AssertionError: unexpected total");\nfor (let i = 0; i < 500; i += 1) console.log("OK trailing line " + i);\nprocess.exitCode = 1;\n',
      ),
    );
    const headHuman = cli(fixture, ["verify", "T_HEAD_ROOT_ERR"]);
    assert.equal(headHuman.code, 1, headHuman.stderr);
    assert.match(headHuman.stdout, /Output \(sanitized\):/);
    assert.match(headHuman.stdout, /AssertionError: unexpected total/);
    assert.match(headHuman.stdout, /OK trailing line 499/);
    const headJson = cli(fixture, ["verify", "T_HEAD_ROOT_ERR", "--json"]);
    assert.equal(headJson.code, 1, headJson.stderr);
    const headEvidence = readVerifyEvidence(parseCliJson(headJson.stdout));
    assert.match(headEvidence.outputSnippet, /AssertionError: unexpected total/);
    assert.match(headEvidence.outputSnippet, /OK trailing line 499/);
    assert.ok(Buffer.byteLength(headEvidence.outputSnippet, "utf8") <= 1024);

    // Tail failure + stderr priority.
    addAndClaimTask(
      fixture,
      "T_LONG_OUT",
      writeFixtureScript(
        fixture,
        "long-out.mjs",
        'for (let i = 0; i < 500; i += 1) console.log("OK line " + i);\nconsole.error("CRITICAL_FAILURE_DETAIL");\nprocess.exitCode = 1;\n',
      ),
    );
    const human = cli(fixture, ["verify", "T_LONG_OUT"]);
    assert.equal(human.code, 1, human.stderr);
    assert.match(human.stdout, /Output \(sanitized\):/);
    assert.match(human.stdout, /CRITICAL_FAILURE_DETAIL/);
    assert.match(human.stdout, /\[stderr\]/);
    assert.match(human.stdout, /\[stdout\]/);

    const jsonRes = cli(fixture, ["verify", "T_LONG_OUT", "--json"]);
    assert.equal(jsonRes.code, 1, jsonRes.stderr);
    const payload = parseCliJson(jsonRes.stdout);
    const evidence = readVerifyEvidence(payload);
    assert.match(evidence.outputSnippet, /CRITICAL_FAILURE_DETAIL/);
    assert.ok(Buffer.byteLength(evidence.outputSnippet, "utf8") <= 1024);

    // GLM H-2: 65 lines of noisy stderr warnings must NEVER starve stdout test failure summary.
    const noisyStderr = Array.from({ length: 65 }, (_, i) => `DeprecationWarning #${i}`).join("\n");
    const nodeTestStdout = [
      ...Array.from({ length: 100 }, (_, i) => `ok ${i + 1} - passing case`),
      "not ok 101 - FAIL: expected 42 got 41",
    ].join("\n");
    const dualBalanced = buildVerifyFailureDisplaySnippet(nodeTestStdout, noisyStderr);
    assert.match(dualBalanced, /^\[stderr\]/);
    assert.match(dualBalanced, /\[stdout\]/);
    assert.match(dualBalanced, /not ok 101 - FAIL: expected 42 got 41/);
    assert.ok(dualBalanced.split("\n").length <= 60);
    assert.ok(Buffer.byteLength(dualBalanced, "utf8") <= 4096);

    // Same-stdout 500 leading OK lines + tail error (Codex R-M03).
    addAndClaimTask(
      fixture,
      "T_TAIL_SAME_STDOUT",
      writeFixtureScript(
        fixture,
        "tail-same-stdout.mjs",
        'for (let i = 0; i < 500; i += 1) console.log("OK leading line " + i);\nconsole.log("TAIL_ASSERTION_ROOT");\nprocess.exitCode = 1;\n',
      ),
    );
    const tailOnlyHuman = cli(fixture, ["verify", "T_TAIL_SAME_STDOUT"]);
    assert.equal(tailOnlyHuman.code, 1, tailOnlyHuman.stderr);
    assert.match(tailOnlyHuman.stdout, /OK leading line 0/);
    assert.match(tailOnlyHuman.stdout, /TAIL_ASSERTION_ROOT/);
    const tailOnlyJson = cli(fixture, ["verify", "T_TAIL_SAME_STDOUT", "--json"]);
    assert.equal(tailOnlyJson.code, 1, tailOnlyJson.stderr);
    const tailOnlyEv = readVerifyEvidence(parseCliJson(tailOnlyJson.stdout));
    assert.match(tailOnlyEv.outputSnippet, /OK leading line 0/);
    assert.match(tailOnlyEv.outputSnippet, /TAIL_ASSERTION_ROOT/);
    assert.ok(Buffer.byteLength(tailOnlyEv.outputSnippet, "utf8") <= 1024);

    // Codex N-B01: 1-15B short streams must NEVER be dropped by MIN_SECTION_BODY_BYTES.
    const shortBoth1 = buildVerifyFailureDisplaySnippet("OK", "FAIL");
    assert.equal(shortBoth1, "[stderr]\nFAIL\n[stdout]\nOK");
    const shortBoth2 = buildVerifyFailureDisplaySnippet("FAIL", "OK");
    assert.equal(shortBoth2, "[stderr]\nOK\n[stdout]\nFAIL");
    for (let errLen = 4061; errLen <= 4076; errLen += 1) {
      const dispShortOut = buildVerifyFailureDisplaySnippet("FAIL", "E".repeat(errLen));
      assert.ok(dispShortOut.split("\n").length <= 60);
      assert.ok(Buffer.byteLength(dispShortOut, "utf8") <= 4096);
      assert.match(dispShortOut, /^\[stderr\]/);
      assert.match(dispShortOut, /\[stdout\]\nFAIL$/);
    }

    // Codex M-01 + R-M03: tiny remaining byte quotas (4061..4076B) with long stdout preserve BOTH streams with zero cut markers.
    const longStdout = Array.from({ length: 120 }, (_, i) => `OUT_${i}_${"x".repeat(80)}`).join("\n");
    for (const errLen of [4061, 4062, 4063, 4064, 4076]) {
      const sizedErr = "E".repeat(errLen);
      const disp = buildVerifyFailureDisplaySnippet(longStdout, sizedErr);
      assert.ok(disp.split("\n").length <= 60);
      assert.ok(Buffer.byteLength(disp, "utf8") <= 4096);
      assert.equal(hasUnpairedSurrogate(disp), false);
      assert.match(disp, /^\[stderr\]/);
      assert.match(disp, /\[stdout\]/);
      assert.match(disp, /OUT_119_/);
      assert.equal(/(^|\n)\.{1,2}\(truncated\)/.test(disp), false, `cut marker at errLen=${errLen}`);
      assert.equal(/\[stdout\]\n?$/.test(disp), false, `empty [stdout] label at errLen=${errLen}`);
    }

    // 4096B emoji boundary on display path (GLM §4 #7).
    const emojiDisplay = buildVerifyFailureDisplaySnippet("中文😀".repeat(700), "");
    assert.ok(Buffer.byteLength(emojiDisplay, "utf8") <= 4096);
    assert.equal(hasUnpairedSurrogate(emojiDisplay), false);
    assert.equal(buildVerifyFailureDisplaySnippet("", ""), "");

    addAndClaimTask(
      fixture,
      "T_UTF8_CONTROLS",
      writeFixtureScript(
        fixture,
        "utf8-controls.mjs",
        'process.stdout.write("中文😀".repeat(600) + "\\u001b[31mRED\\u001b[0m\\u202eevil");\nprocess.exitCode = 1;\n',
      ),
    );
    const utf8Json = cli(fixture, ["verify", "T_UTF8_CONTROLS", "--json"]);
    assert.equal(utf8Json.code, 1, utf8Json.stderr);
    const snippet = readVerifyEvidence(parseCliJson(utf8Json.stdout)).outputSnippet;
    assert.ok(Buffer.byteLength(snippet, "utf8") <= 1024);
    assert.equal(hasUnpairedSurrogate(snippet), false);
    assert.equal(snippet.includes("\u001b"), false);
    assert.equal(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069]/.test(snippet), false);
    assert.match(snippet, /evil/);
    const utf8Human = cli(fixture, ["verify", "T_UTF8_CONTROLS"]);
    assert.equal(utf8Human.code, 1, utf8Human.stderr);
    assert.equal(utf8Human.stdout.includes("\u001b"), false);
    assert.equal(utf8Human.stdout.includes("\u202e"), false);

    // Codex M-02: timeout / signal termination surfaces signal in human summary on POSIX.
    if (process.platform !== "win32") {
      addAndClaimTask(
        fixture,
        "T_TIMEOUT_SIG",
        writeFixtureScript(fixture, "timeout-sig.mjs", "setTimeout(() => {}, 5000);\n"),
      );
      const timeoutHuman = cli(fixture, ["verify", "T_TIMEOUT_SIG", "--timeout-ms", "150"]);
      assert.equal(timeoutHuman.code, 1, timeoutHuman.stderr);
      assert.match(timeoutHuman.stdout, /signal=SIG(?:KILL|TERM)/);
    }
  });

  it("WP-2 deduplicates carry_prime MCP payload while preserving fullText and changed=false behavior", async () => {
    const fixture = makeFixture();
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T_MCP_PRIME",
      title: "MCP prime dedup task",
      actor: humanActor,
    });
    saveScopedHandoff({
      cwd: fixture.repo,
      homeDir: fixture.home,
      doneSummary: "Completed dedup setup",
      nextFirstAction: "Verify MCP payload shape",
      actor: agentActor,
    });

    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [CLI_DIST_PATH, "mcp", "--cwd", fixture.repo, "--home", fixture.home],
      stderr: "pipe",
    });
    const client = new Client({ name: "v141-mcp-test", version: "0.0.1" }, { capabilities: {} });
    await client.connect(transport);
    try {
      const primeResult = await client.callTool({ name: "carry_prime", arguments: {} });
      assert.equal(primeResult.isError, false);
      const content = primeResult.content as Array<{ type: string; text?: string }>;
      const rawText = content[0]!.text!;
      const json = parseCliJson(rawText);
      assert.equal(json.changed, true);
      assert.equal("staticPrefix" in json, false);
      assert.equal("dynamicSuffix" in json, false);
      for (const requiredKey of [
        "currentFingerprint",
        "projectId",
        "slug",
        "scopeId",
        "gitRef",
        "tokenBudget",
        "staticPrefixSha256",
        "staticPrefixTokens",
        "dynamicSuffixTokens",
        "totalTokens",
        "fullText",
        "activeHandoffDropped",
        "includedItems",
        "prunedItems",
        "pruningNoticeStyle",
        "deliveredScopedL2",
        "securityBoundary",
      ]) {
        assert.ok(requiredKey in json, `carry_prime must include ${requiredKey}`);
      }

      const compiled = primeScope({ cwd: fixture.repo, homeDir: fixture.home });
      assert.equal(json.staticPrefixSha256, compiled.staticPrefixSha256);
      assert.equal(json.totalTokens, compiled.totalTokens);
      assert.equal(json.fullText, compiled.fullText);

      const responseBytes = Buffer.byteLength(rawText, "utf8");
      const duplicatedBytes = Buffer.byteLength(
        JSON.stringify(
          { ...json, staticPrefix: compiled.staticPrefix, dynamicSuffix: compiled.dynamicSuffix },
          null,
          2,
        ),
        "utf8",
      );
      assert.ok(
        responseBytes < duplicatedBytes &&
          duplicatedBytes - responseBytes >=
            Buffer.byteLength(compiled.staticPrefix, "utf8") +
              Buffer.byteLength(compiled.dynamicSuffix, "utf8"),
        "deduplicated payload must be significantly smaller than the duplicated payload",
      );

      const unchangedResult = await client.callTool({
        name: "carry_prime",
        arguments: { last_fingerprint: String(json.currentFingerprint) },
      });
      assert.equal(unchangedResult.isError, false);
      const unchangedContent = unchangedResult.content as Array<{ type: string; text?: string }>;
      const unchangedJson = parseCliJson(unchangedContent[0]!.text!);
      assert.equal(unchangedJson.changed, false);
      assert.equal(unchangedJson.fullText, undefined);
      assert.equal("staticPrefix" in unchangedJson, false);
      assert.equal("dynamicSuffix" in unchangedJson, false);
      assert.equal(typeof unchangedJson.scopeId, "string");
      assert.equal(typeof unchangedJson.gitRef, "string");
      assert.ok(Array.isArray(unchangedJson.deliveredScopedL2));
      assert.equal(typeof unchangedJson.securityBoundary, "string");

      // GLM M-3 & Codex T-07: verify MCP carry_prime with path-scoped L2 rule hit.
      const l2Prop = addScopedMemory({
        cwd: fixture.repo,
        homeDir: fixture.home,
        tier: "L2_WARM",
        category: "convention",
        title: "MCP scoped L2 rule",
        body: "Keep src/app.js deterministic.",
        originWhy: "MCP L2 delivery coverage (file:src/app.js:1)",
        triggerCond: "Editing src/app.js",
        pathGlobs: ["src/**"],
        proposeOnly: true,
        actor: agentActor,
      });
      promoteScopedMemory({
        cwd: fixture.repo,
        homeDir: fixture.home,
        entryId: l2Prop.record.entryId,
        expectedRevision: l2Prop.record.revision,
        expectedContentHash: l2Prop.record.contentHash,
        actor: humanActor,
      });
      const scopedResult = await client.callTool({
        name: "carry_prime",
        arguments: { paths: ["src/app.js"] },
      });
      assert.equal(scopedResult.isError, false);
      const scopedContent = scopedResult.content as Array<{ type: string; text?: string }>;
      const scopedJson = parseCliJson(scopedContent[0]!.text!);
      assert.equal(scopedJson.changed, true);
      assert.equal("staticPrefix" in scopedJson, false);
      assert.equal("dynamicSuffix" in scopedJson, false);
      assert.ok(Array.isArray(scopedJson.deliveredScopedL2));
      assert.equal((scopedJson.deliveredScopedL2 as unknown[]).length, 1);
      const scopedCompiled = primeScope({
        cwd: fixture.repo,
        homeDir: fixture.home,
        paths: ["src/app.js"],
      });
      assert.equal(scopedJson.fullText, scopedCompiled.fullText);
      assert.equal(scopedJson.staticPrefixSha256, scopedCompiled.staticPrefixSha256);
    } finally {
      await client.close();
    }
  });

  it("WP-3 updates Claude SessionStart matcher, handles clear/fork statelessly, and updates CLI memory help", () => {
    const parsed = JSON.parse(renderClaudeCodeHookConfig()) as {
      hooks: { SessionStart: Array<{ matcher: string }> };
    };
    assert.equal(parsed.hooks.SessionStart[0]!.matcher, "startup|resume|compact|clear|fork");
    assert.match(renderClaudeCodeHookConfig(), /\|clear\|fork/);

    const fixture = makeFixture();
    const expectedPrime = primeScope({ cwd: fixture.repo, homeDir: fixture.home, changedPaths: true });
    for (const source of ["clear", "fork"] as const) {
      const res = handleClaudeSessionStartHook(
        { cwd: fixture.repo, source },
        { homeDir: fixture.home },
      );
      assert.equal(res.bound, true);
      assert.equal(res.source, source);
      assert.equal(res.staticPrefixSha256, expectedPrime.staticPrefixSha256);
      assert.equal(res.protocolOutput.hookSpecificOutput?.additionalContext, expectedPrime.fullText);
    }

    const help = captureCli(["--help"]);
    assert.equal(help.code, 0, help.stderr);
    assert.match(
      help.stdout,
      /memory\s+Manage L1\/L2 memory entries .*\(add \| list \| show \| history \| search \| promote \| quarantine \| revise \| confirm \| retire \| lint\)/,
    );
  });

  it("WP-4 builds read-only prime budget stats from the same snapshot and stays zero-write", () => {
    const fixture = makeFixture();
    const l1Proposal = addScopedMemory({
      cwd: fixture.repo,
      homeDir: fixture.home,
      tier: "L1_HOT",
      category: "decision",
      title: "Stats L1 decision",
      body: "Always verify with deterministic tests.",
      originWhy: "Prime budget stats fixture (file:src/app.js:1)",
      triggerCond: "When changing verification logic",
      proposeOnly: true,
      actor: agentActor,
    });
    const l1Active = promoteScopedMemory({
      cwd: fixture.repo,
      homeDir: fixture.home,
      entryId: l1Proposal.record.entryId,
      expectedRevision: l1Proposal.record.revision,
      expectedContentHash: l1Proposal.record.contentHash,
      actor: humanActor,
    }).record;
    const l2Proposal = addScopedMemory({
      cwd: fixture.repo,
      homeDir: fixture.home,
      tier: "L2_WARM",
      category: "convention",
      title: "Stats L2 rule",
      body: "Guard src paths.",
      originWhy: "Prime budget stats fixture (file:src/app.js:1)",
      triggerCond: "When editing src/app.js",
      pathGlobs: ["src/**"],
      proposeOnly: true,
      actor: agentActor,
    });
    promoteScopedMemory({
      cwd: fixture.repo,
      homeDir: fixture.home,
      entryId: l2Proposal.record.entryId,
      expectedRevision: l2Proposal.record.revision,
      expectedContentHash: l2Proposal.record.contentHash,
      actor: humanActor,
    });
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T_STATS_BUDGET",
      title: "Stats budget task",
      actor: humanActor,
    });
    saveScopedHandoff({
      cwd: fixture.repo,
      homeDir: fixture.home,
      doneSummary: "Prepared stats fixture",
      nextFirstAction: "Inspect prime budget stats",
      actor: agentActor,
    });

    const stats = getScopedStats({ cwd: fixture.repo, homeDir: fixture.home });
    const prime = primeScope({ cwd: fixture.repo, homeDir: fixture.home });
    const pb = stats.primeBudget;
    if (pb.status !== "ok") {
      assert.fail(`expected ok primeBudget, got ${pb.status}`);
    }
    assert.equal(pb.tokenBudget, prime.tokenBudget);
    assert.equal(pb.estimatedTotalTokens, prime.totalTokens);
    assert.equal(pb.estimatedStaticPrefixTokens, prime.staticPrefixTokens);
    assert.equal(pb.estimatedDynamicSuffixTokens, prime.dynamicSuffixTokens);
    assert.equal(pb.staticPrefixSha256, prime.staticPrefixSha256);
    assert.equal(pb.activeHandoffDropped, prime.activeHandoffDropped);
    assert.equal(pb.prunedItemCount, prime.prunedItems.length);
    assert.equal(pb.pruningNoticeStyle, prime.pruningNoticeStyle);
    assert.equal(
      pb.budgetUsagePct,
      Math.round((prime.totalTokens / prime.tokenBudget) * 1000) / 10,
    );
    assert.equal(pb.l1ActiveSlots, 1);
    assert.equal(pb.l1EstimatedTokens, l1Active.tokenCount);
    assert.equal(pb.l1MaxSlots, 12);
    assert.equal(pb.l1MaxTokens, 800);
    assert.equal(pb.l2ScopedActiveSlots, 1);
    assert.equal(pb.l2MaxSlots, 64);
    assert.equal(pb.l2PerPrimeBudget, 600);
    assert.equal(pb.scopedL2Evaluated, false);

    const statsJson = cli(fixture, ["stats", "--json"]);
    assert.equal(statsJson.code, 0, statsJson.stderr);
    const parsedStats = parseCliJson(statsJson.stdout);
    assert.deepEqual(parsedStats.primeBudget, stats.primeBudget);

    const statsText = cli(fixture, ["stats"]);
    assert.equal(statsText.code, 0, statsText.stderr);
    assert.match(statsText.stdout, /Prime Budget: estimated=\d+\/2400/);
    assert.match(statsText.stdout, /L1=1\/12/);
    assert.match(statsText.stdout, /L2_stored=1\/64 \(prime_cap=600, paths_not_evaluated\)/);
    assert.ok(statsText.stdout.indexOf("Prime Budget:") < statsText.stdout.indexOf("Audit Events:"));

    const allScopesStats = getScopedStats({ cwd: fixture.repo, homeDir: fixture.home, allScopes: true });
    assert.deepEqual(allScopesStats.primeBudget, {
      status: "not_applicable",
      reason: "ALL_SCOPES_AGGREGATION",
    });
    const allScopesText = cli(fixture, ["stats", "--all-scopes"]);
    assert.equal(allScopesText.code, 0, allScopesText.stderr);
    assert.match(allScopesText.stdout, /Prime Budget: n\/a \(--all-scopes\)/);

    // Codex M-04 & R-M02: verify read-only invariants across DB bytes, audit seq, entity revisions, migrations & non-SQLite dir files.
    const readLogicalState = () => {
      const ro = openNodeSqliteAdapter(fixture.scope.dbPath, { readOnly: true });
      try {
        return {
          maxAuditSeq: ro.get<{ m: number | null }>("SELECT MAX(rowid) AS m FROM audit_events")?.m ?? null,
          auditCount: ro.get<{ c: number }>("SELECT COUNT(*) AS c FROM audit_events")?.c ?? 0,
          projectRev: ro.get<{ r: number }>("SELECT revision AS r FROM projects WHERE project_id = ?", [fixture.scope.projectId])?.r,
          taskRevs: ro.all<{ task_id: string; revision: number }>("SELECT task_id, revision FROM tasks ORDER BY task_id"),
          memRevs: ro.all<{ entry_id: string; revision: number }>("SELECT entry_id, revision FROM memory_entries ORDER BY entry_id"),
          migrations: ro.all<{ version: number }>("SELECT version FROM schema_migrations ORDER BY version"),
        };
      } finally {
        ro.close();
      }
    };
    const dbDir = dirname(fixture.scope.dbPath);
    const listAppFiles = () =>
      readdirSync(dbDir)
        .filter((f) => !f.endsWith("-wal") && !f.endsWith("-shm"))
        .sort();
    const logicalBefore = readLogicalState();
    const appFilesBefore = listAppFiles();
    const dbBefore = readFileSync(fixture.scope.dbPath);
    if (process.platform !== "win32") {
      chmodSync(fixture.scope.dbPath, 0o444);
      try {
        const roStats = getScopedStats({ cwd: fixture.repo, homeDir: fixture.home });
        assert.equal(roStats.primeBudget.status, "ok");
        const roCli = cli(fixture, ["stats", "--json"]);
        assert.equal(roCli.code, 0, roCli.stderr);
      } finally {
        chmodSync(fixture.scope.dbPath, 0o600);
      }
    }
    assert.ok(dbBefore.equals(readFileSync(fixture.scope.dbPath)), "ac stats must perform zero SQLite writes");
    assert.deepEqual(readLogicalState(), logicalBefore, "ac stats must not mutate audit seq, revisions, or migrations");
    assert.deepEqual(listAppFiles(), appFilesBefore, "ac stats must not create app-level sidecar files");
  });

  it("WP-4 reports pruning, dropped handoff, and over-budget gracefully without crashing", () => {
    const fixture = makeFixture();
    saveScopedHandoff({
      cwd: fixture.repo,
      homeDir: fixture.home,
      doneSummary: "A long active handoff summary that should be pruned under a tight token budget.",
      nextFirstAction: "Continue the next task after reviewing the tight budget behavior.",
      actor: agentActor,
    });
    addScopedTask({
      cwd: fixture.repo,
      homeDir: fixture.home,
      taskId: "T_LOW_BUDGET",
      title: "Low budget task with enough text to require pruning under a tight budget",
      actor: humanActor,
    });

    const roDb = openNodeSqliteAdapter(fixture.scope.dbPath, { readOnly: true });
    let project;
    let scope;
    try {
      const store = new AgentCarryStore(roDb);
      project = store.getProject(fixture.scope.projectId);
      scope = store.getScope(fixture.scope.projectId, fixture.scope.scopeId);
    } finally {
      roDb.close();
    }
    assert.ok(project);
    assert.ok(scope);
    const baseTokens = estimatePrimeBaseOverheadTokens({
      project,
      scope,
      staticRoutes: discoverStaticRoutePointers(fixture.repo),
    });

    const manifestPath = join(fixture.repo, ".agentcarry", "project.toml");
    const originalManifest = readFileSync(manifestPath, "utf8");
    const setManifestBudget = (budget: number): void => {
      writeFileSync(
        manifestPath,
        originalManifest.replace(/^token_budget = \d+$/m, `token_budget = ${budget}`),
        "utf8",
      );
    };

    // Updating manifest token_budget aligns ac stats with ac prime / carry_prime (without touching SQLite).
    setManifestBudget(baseTokens + 20);

    const lowStats = getScopedStats({ cwd: fixture.repo, homeDir: fixture.home });
    const lowPb = lowStats.primeBudget;
    if (lowPb.status !== "ok") {
      assert.fail(`expected ok low-budget primeBudget, got ${lowPb.status}`);
    }
    assert.equal(lowPb.tokenBudget, baseTokens + 20);
    assert.equal(lowPb.activeHandoffDropped, true);
    assert.ok(lowPb.prunedItemCount > 0);
    const lowText = cli(fixture, ["stats"]);
    assert.equal(lowText.code, 0, lowText.stderr);
    assert.match(lowText.stdout, /WARNING: ACTIVE HANDOFF DROPPED/);

    setManifestBudget(1);

    const overStats = getScopedStats({ cwd: fixture.repo, homeDir: fixture.home });
    assert.equal(overStats.primeBudget.status, "over_budget");
    if (overStats.primeBudget.status === "over_budget") {
      assert.equal(overStats.primeBudget.tokenBudget, 1);
      assert.equal(overStats.primeBudget.requiredTokens, baseTokens);
      assert.equal(overStats.primeBudget.scopedL2Evaluated, false);
      assert.equal(overStats.primeBudget.activeHandoffDropped, true);
      assert.equal(overStats.primeBudget.l1MaxSlots, 12);
      assert.equal(overStats.primeBudget.l2MaxSlots, 64);
    }
    const overJson = cli(fixture, ["stats", "--json"]);
    assert.equal(overJson.code, 0, overJson.stderr);
    const overParsed = parseCliJson(overJson.stdout);
    const overPb = overParsed.primeBudget;
    assert.ok(overPb !== null && typeof overPb === "object" && "status" in overPb);
    assert.equal(overPb.status, "over_budget");
    const overText = cli(fixture, ["stats"]);
    assert.equal(overText.code, 0, overText.stderr);
    assert.match(
      overText.stdout,
      new RegExp(`Prime Budget: OVER BUDGET \\(required=${baseTokens} > budget=1,`),
    );
    assert.match(
      overText.stdout,
      /WARNING: PRIME COULD NOT BE COMPILED; ACTIVE HANDOFF NOT DELIVERED/,
    );

    // Codex T-05: over_budget WITHOUT active handoff reports activeHandoffDropped=false & distinct warning.
    const noHandoffFixture = makeFixture("v141-over-no-hoff", 1);
    const overNoHoff = getScopedStats({ cwd: noHandoffFixture.repo, homeDir: noHandoffFixture.home });
    assert.equal(overNoHoff.primeBudget.status, "over_budget");
    if (overNoHoff.primeBudget.status === "over_budget") {
      assert.equal(overNoHoff.primeBudget.activeHandoffDropped, false);
    }
    const overNoHoffText = cli(noHandoffFixture, ["stats"]);
    assert.equal(overNoHoffText.code, 0, overNoHoffText.stderr);
    assert.match(overNoHoffText.stdout, /\[WARNING: PRIME COULD NOT BE COMPILED\]/);
    assert.equal(overNoHoffText.stdout.includes("ACTIVE HANDOFF NOT DELIVERED"), false);
  });

  it("WP-4 handles pre-v4/pre-v6 legacy DBs deterministically and degrades cleanly on missing handoffs table", () => {
    for (const maxVer of [5, 3]) {
      const root = createTempDir(`ac-v141-legacy-v${maxVer}-`);
      const repo = join(root, "repo");
      const home = join(root, "home");
      mkdirSync(repo, { recursive: true });
      runGit(repo, ["init", "-q", "-b", "main"]);
      runGit(repo, ["config", "user.email", "test@example.local"]);
      runGit(repo, ["config", "user.name", "Test"]);
      writeFileSync(join(repo, "README.md"), "# Legacy\n");
      runGit(repo, ["add", "."]);
      runGit(repo, ["commit", "-qm", "init"]);
      initProject({ cwd: repo, homeDir: home, slug: `legacy-v${maxVer}` });
      const bound = resolveBoundScope({ cwd: repo, homeDir: home });
      rmSync(bound.dbPath, { force: true });
      rmSync(`${bound.dbPath}-wal`, { force: true });
      rmSync(`${bound.dbPath}-shm`, { force: true });

      const legacyDb = openNodeSqliteAdapter(bound.dbPath);
      try {
        runMigrations(
          legacyDb,
          CORE_MIGRATIONS.filter((migration) => migration.version <= maxVer),
        );
        const now = new Date().toISOString();
        legacyDb.run(
          `INSERT INTO projects (project_id, workspace_id, slug, canonical_root_path, state, token_budget, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, 'ACTIVE', 2400, 1, ?, 'h', ?, ?)`,
          [bound.projectId, bound.slug, bound.worktreePath, maxVer, now, now],
        );
        legacyDb.run(
          `INSERT INTO scopes (scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id, clone_root_path, worktree_path, git_ref, revision, schema_version, content_hash, created_at, updated_at)
           VALUES (?, 'local-default', ?, ?, ?, ?, ?, ?, 1, ?, 'h', ?, ?)`,
          [
            bound.scopeId,
            bound.projectId,
            bound.cloneInstanceId,
            bound.worktreeInstanceId,
            bound.cloneRootPath,
            bound.worktreePath,
            bound.gitRef,
            maxVer,
            now,
            now,
          ],
        );
        if (maxVer === 5) {
          legacyDb.run(
            `INSERT INTO memory_entries (entry_id, workspace_id, project_id, scope_id, tier, category, title, body, origin_why, evidence_anchors_json, trigger_cond, trust_level, source_origin, state, token_count, revision, schema_version, content_hash, created_at, updated_at)
             VALUES ('mem_v5_l1', 'local-default', ?, ?, 'L1_HOT', 'decision', 'Legacy v5 L1', 'Keep v5 readable.', 'file:README.md:1', '[{"kind":"file","raw":"file:README.md:1","ref":"README.md:1"}]', 'Always', 'L4_HUMAN_VERIFIED', 'test:v5', 'active', 42, 1, 5, 'h_v5', ?, ?)`,
            [bound.projectId, bound.scopeId, now, now],
          );
        }
      } finally {
        legacyDb.close();
      }

      const readOnly = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      let versionsBefore: number[] = [];
      let hadMemoryTable = false;
      try {
        versionsBefore = readOnly
          .all<{ version: number }>("SELECT version FROM schema_migrations ORDER BY version")
          .map((row) => Number(row.version));
        hadMemoryTable = Boolean(
          readOnly.get<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'",
          ),
        );
      } finally {
        readOnly.close();
      }

      // Codex H-03 & GLM M-2: exact status="ok" & counts aligned with primeScope().
      const stats = getScopedStats({ cwd: repo, homeDir: home });
      const expectedPrime = primeScope({ cwd: repo, homeDir: home });
      assert.equal(stats.tasks.total, 0);
      assert.equal(stats.primeBudget.status, "ok");
      if (stats.primeBudget.status === "ok") {
        assert.equal(stats.primeBudget.l1ActiveSlots, maxVer === 5 ? 1 : 0);
        assert.equal(stats.primeBudget.l2ScopedActiveSlots, 0);
        assert.equal(stats.primeBudget.staticPrefixSha256, expectedPrime.staticPrefixSha256);
        assert.equal(stats.primeBudget.estimatedTotalTokens, expectedPrime.totalTokens);
      }
      const cliJson = captureCli(["stats", "--json", "--cwd", repo, "--home", home]);
      assert.equal(cliJson.code, 0, cliJson.stderr);
      const parsed = parseCliJson(cliJson.stdout);
      assert.deepEqual(parsed.primeBudget, stats.primeBudget);
      const cliText = captureCli(["stats", "--cwd", repo, "--home", home]);
      assert.equal(cliText.code, 0, cliText.stderr);
      assert.match(cliText.stdout, /Prime Budget: estimated=/);

      const verifyDb = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
      try {
        const versionsAfter = verifyDb
          .all<{ version: number }>("SELECT version FROM schema_migrations ORDER BY version")
          .map((row) => Number(row.version));
        assert.deepEqual(versionsAfter, versionsBefore);
        const hasMemoryTableAfter = Boolean(
          verifyDb.get<{ name: string }>(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'",
          ),
        );
        assert.equal(hasMemoryTableAfter, hadMemoryTable);
      } finally {
        verifyDb.close();
      }
    }

    // Codex H-01 & R-M03: incomplete DBs missing handoffs / tasks / audit_events degrade cleanly in both scopes.
    for (const droppedTable of ["handoffs", "tasks", "audit_events"] as const) {
      const incomplete = makeFixture(`v141-missing-${droppedTable}`);
      const dropDb = openNodeSqliteAdapter(incomplete.scope.dbPath);
      try {
        dropDb.exec(`DROP TABLE ${droppedTable};`);
      } finally {
        dropDb.close();
      }
      const curStats = getScopedStats({ cwd: incomplete.repo, homeDir: incomplete.home });
      if (droppedTable === "tasks") {
        assert.deepEqual(curStats.primeBudget, {
          status: "not_available",
          reason: "LEGACY_SCHEMA_INCOMPATIBLE",
        });
      } else {
        assert.equal(curStats.primeBudget.status, "ok");
      }
      const allStats = getScopedStats({ cwd: incomplete.repo, homeDir: incomplete.home, allScopes: true });
      assert.deepEqual(allStats.primeBudget, {
        status: "not_applicable",
        reason: "ALL_SCOPES_AGGREGATION",
      });
    }
  });
});
