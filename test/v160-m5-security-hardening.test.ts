import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

import { runCli, type CliIo } from "../dist/cli/index.js";
import {
  buildSanitizedGitEnv,
  isPathInsideRoot,
  openNodeSqliteAdapter,
  resolveCanonicalPath,
} from "../dist/core/index.js";
import {
  projectSafeVerificationOutput,
  sanitizeSafeErrorMessage,
  scanTextForSecrets,
} from "../dist/security/index.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const MUTATION_TARGET_TAG = "[MUTATION_TARGET_ASSERTION]";

function resolveSafeOutOfRepoTempBase(): string {
  const canonicalRepo = resolveCanonicalPath(REPO_ROOT);
  const candidate = resolveCanonicalPath(tmpdir());
  if (isPathInsideRoot(candidate, canonicalRepo)) {
    throw new Error(
      `Refusing to place isolated mutation copies inside repository root "${canonicalRepo}" (tmpdir="${candidate}")`,
    );
  }
  return candidate;
}

function createTempDir(prefix: string): string {
  return mkdtempSync(join(resolveSafeOutOfRepoTempBase(), prefix));
}

function createIsolatedDistCopy(): string {
  const isoRoot = createTempDir("ac-m5-mut-");
  try {
    cpSync(join(REPO_ROOT, "dist"), join(isoRoot, "dist"), { recursive: true });
    cpSync(join(REPO_ROOT, "package.json"), join(isoRoot, "package.json"));
    symlinkSync(
      join(REPO_ROOT, "node_modules"),
      join(isoRoot, "node_modules"),
      process.platform === "win32" ? "junction" : "dir",
    );
    return isoRoot;
  } catch (error) {
    rmSync(isoRoot, { recursive: true, force: true });
    throw error;
  }
}

function runProbeScript(isoRoot: string, probeFileName: string, scriptBody: string) {
  const probePath = join(isoRoot, probeFileName);
  const probeHome = join(isoRoot, `.probe-home-${probeFileName.replace(/[^a-zA-Z0-9_-]/g, "_")}`);
  mkdirSync(probeHome, { recursive: true });
  writeFileSync(probePath, scriptBody, "utf8");
  return spawnSync(process.execPath, [probePath], {
    cwd: isoRoot,
    encoding: "utf8",
    timeout: process.platform === "win32" ? 60_000 : 30_000,
    env: {
      ...buildSanitizedGitEnv(),
      HOME: probeHome,
      USERPROFILE: probeHome,
      XDG_CONFIG_HOME: join(probeHome, ".config"),
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      NODE_NO_WARNINGS: "1",
    },
  });
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = haystack.indexOf(needle, pos);
    if (idx === -1) {
      return count;
    }
    count += 1;
    pos = idx + needle.length;
  }
}

function assertMutationKillsNegativeTest(args: {
  readonly isoRoot: string;
  readonly name: string;
  readonly targetRelPath: string;
  readonly find: string;
  readonly replace: string;
  readonly expectedTag?: string;
  readonly probeScript: string;
}): void {
  const expectedTag = args.expectedTag ?? `${MUTATION_TARGET_TAG.slice(0, -1)}:${args.name}]`;
  const targetPath = join(args.isoRoot, args.targetRelPath);
  const original = readFileSync(targetPath, "utf8");
  const occurrences = countOccurrences(original, args.find);
  assert.equal(
    occurrences,
    1,
    `[${args.name}] mutation anchor must appear exactly once in ${args.targetRelPath} (found ${occurrences}): ${args.find}`,
  );

  // 1. Baseline (unmutated) MUST PASS (exit 0) — proving the negative security test is green today.
  const baseline = runProbeScript(args.isoRoot, `probe-${args.name}-base.mjs`, args.probeScript);
  assert.equal(baseline.error, undefined, `[${args.name}] baseline spawn error`);
  assert.equal(baseline.signal, null, `[${args.name}] baseline terminated by signal`);
  assert.equal(
    baseline.status,
    0,
    `[${args.name}] baseline probe unexpectedly failed (status=${baseline.status}):\nSTDOUT:\n${baseline.stdout}\nSTDERR:\n${baseline.stderr}`,
  );

  // 2. Apply mutation strictly inside the isolated temp copy, then assert the exact target assertion turns RED.
  const mutated = original.replace(args.find, args.replace);
  assert.notEqual(mutated, original, `[${args.name}] mutation produced no diff`);
  writeFileSync(targetPath, mutated, "utf8");
  try {
    const afterMutation = runProbeScript(args.isoRoot, `probe-${args.name}-mut.mjs`, args.probeScript);
    assert.equal(afterMutation.error, undefined, `[${args.name}] mutated spawn error`);
    assert.equal(afterMutation.signal, null, `[${args.name}] mutated probe terminated by signal`);
    assert.notEqual(
      afterMutation.status,
      0,
      `[${args.name}] MUTATION SURVIVED! Removing guard "${args.find}" in ${args.targetRelPath} did NOT turn negative test red.`,
    );
    assert.match(
      afterMutation.stderr,
      /AssertionError/,
      `[${args.name}] mutated probe failed without AssertionError (possible syntax/runtime error):\n${afterMutation.stderr}`,
    );
    assert.ok(
      afterMutation.stderr.includes(expectedTag),
      `[${args.name}] mutated probe failed on an unrelated assertion instead of expected "${expectedTag}":\n${afterMutation.stderr}`,
    );
  } finally {
    // Restore isolated copy before next mutation.
    writeFileSync(targetPath, original, "utf8");
  }
}

test("v1.6.0 M5: expanded secret-scanner catches new credential classes, API URLs, PGP blocks, trailing hyphens, and obfuscated errors without false positives", () => {
  const positiveSamples: readonly { readonly ruleId: string; readonly token: string }[] = [
    {
      ruleId: "PRIVATE_KEY_HEADER",
      token: "-----BEGIN PGP PRIVATE KEY BLOCK-----",
    },
    { ruleId: "API_SECRET_KEY", token: ["sk", "svcacct", "AbCdEfGhIjKlMnOpQrStUvWxYz1-"].join("-") },
    { ruleId: "API_SECRET_KEY", token: ["sk", "or", "v1", "1a2b3c4d5e6f7a8b9c0d1e2f3a4b5c"].join("-") },
    { ruleId: "API_SECRET_KEY", token: ["sk", "ant", "admin01", "AbCdEfGhIjKlMnOpQrStUvWx"].join("-") },
    { ruleId: "API_SECRET_KEY", token: ["sk", "ant", "oat01", "AbCdEfGhIjKlMnOpQrStUvWx"].join("-") },
    { ruleId: "STRIPE_KEY", token: ["sk", "live", "51AbCdEfGhIjKlMnOpQrStUvWx"].join("_") },
    { ruleId: "STRIPE_KEY", token: ["rk", "live", "51AbCdEfGhIjKlMnOpQrStUvWx"].join("_") },
    { ruleId: "STRIPE_KEY", token: ["whsec", "1a2b3c4d5e6f7g8h9i0j1k2l3m4n"].join("_") },
    { ruleId: "GITLAB_TOKEN", token: ["glpat", "AbCdEfGhIjKlMnOpQrS-"].join("-") },
    { ruleId: "GITLAB_TOKEN", token: ["glrt", "ZyXwVuTsRqPoNmLkJiHg34-"].join("-") },
    { ruleId: "PYPI_TOKEN", token: ["pypi", "AgEIcHlwaS5vcmcCJDEyMzQ1Njc4LTkwYWItY2RlZi0xMjM0-"].join("-") },
    { ruleId: "HUGGINGFACE_TOKEN", token: ["hf", "AbCdEfGhIjKlMnOpQrStUvWxYz123456"].join("_") },
    { ruleId: "GROQ_API_KEY", token: ["gsk", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd"].join("_") },
    { ruleId: "XAI_API_KEY", token: ["xai", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd"].join("-") },
    {
      ruleId: "SENDGRID_API_KEY",
      token: ["SG", "AbCdEfGhIjKlMnOpQrStUv", "0123456789abcdefGHIJKLMNOPQRSTUVWXyz123456-"].join("."),
    },
    {
      ruleId: "SLACK_WEBHOOK_URL",
      token: `https://hooks.slack.com/services/${"T012345678"}/${"B012345678"}/${"AbCdEfGhIjKlMnOpQrStUvWx"}`,
    },
    {
      ruleId: "DISCORD_WEBHOOK_URL",
      token: `https://discord.com/api/webhooks/123456789012345678/${"AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefghijklmNOP-"}`,
    },
    {
      ruleId: "DISCORD_WEBHOOK_URL",
      token: `https://discord.com/api/v10/webhooks/123456789012345678/${"AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcdefghijklmNOPQ"}`,
    },
    {
      ruleId: "TELEGRAM_BOT_TOKEN",
      token: `123456789:${"AA"}${"AbCdEfGhIjKlMnOpQrStUvWxYz012345-"}`,
    },
    {
      ruleId: "TELEGRAM_BOT_TOKEN",
      token: `https://api.telegram.org/bot123456789:${"AA"}${"AbCdEfGhIjKlMnOpQrStUvWxYz0123456"}/getMe`,
    },
    {
      ruleId: "TELEGRAM_BOT_TOKEN",
      token: `https://api.telegram.org/file/bot987654321:${"AA"}${"AbCdEfGhIjKlMnOpQrStUvWxYz0123456"}/photos/1.jpg`,
    },
    {
      ruleId: "GOOGLE_API_KEY",
      token: `AIza${"0123456789abcdefGHIJKLMNOPQRSTUVWX-"}`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app_user:${"R3alP4ss$w0rd!"}@prod.db.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `POSTGRES://app_user:${"A1b2C3d4E5f6G7h8".repeat(10)}@prod.db.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://admin:${"S3cr3tP4ssw0rd"}@localhost.prod.internal:5432/db`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://admin:${"S3cr3tP4ssw0rd"}@localhost-prod.internal:5432/db`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://admin:${"S3cr3tP4ssw0rd"}@example.com.evil.org:5432/db`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://admin:${"S3cr3tP4ssw0rd"}@127.0.0.1.nip.io:5432/db`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `redis://:${"K9xM2pQ8vR4n"}@cache.prod.internal:6379/0`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `redis://:${"abc"}@cache.prod.internal:6379/0`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://user:${"Abc123!"}@prod.db.internal:5432/db`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://user:${"A1b2C3d4".repeat(40)}@prod.db.internal:5432/db`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@example.com,prod.db.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@localhost,prod.db.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@example.com,prod%2edb.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@example.com,prod.\u4e2d\u6587.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@example.com,,prod.db.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://${"u".repeat(65)}:${"pw123456"}@prod.internal:5432/x`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://u:${"pw123456"}@[fe80::1%eth0]:5432/x`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@example.com;-alt,db.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@-bad.example.com:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@1bad.example.com:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@example.com:99999/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@example.com:0/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@example.com\`db.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://app:${"S3cr3tP4ssw0rd"}@example.com>db.internal:5432/ledger`,
    },
    {
      ruleId: "URL_EMBEDDED_CREDENTIALS",
      token: `postgres://admin:${"S3cr3tP4ssw0rd"}@[2001:db8::1]:5432/db`,
    },
  ];

  for (const sample of positiveSamples) {
    const findings = scanTextForSecrets(`leaked=${sample.token} `, "payload");
    assert.ok(
      findings.some((f) => f.ruleId === sample.ruleId),
      `Expected ${sample.ruleId} detection for synthetic sample (len=${sample.token.length})`,
    );
    const projected = projectSafeVerificationOutput(`stderr line: ${sample.token}\n`);
    assert.equal(projected.secretRedacted, true, `Expected output redaction for ${sample.ruleId}`);
    assert.equal(
      projected.text.includes(sample.token),
      false,
      `Raw secret leaked for ${sample.ruleId}`,
    );
  }

  // Loopback tunnel URL (both normal and short password): allowed on write gate (local dev), redacted in verify output projection (Decision 2A精化 + B2-01)
  const loopbackUrl = `postgres://prod_tunnel:${"S3cr3tTunnelPass99"}@localhost:15432/prod`;
  assert.equal(scanTextForSecrets(loopbackUrl, "handoff").length, 0);
  const loopbackProjected = projectSafeVerificationOutput(`ECONNREFUSED ${loopbackUrl}\n`);
  assert.equal(loopbackProjected.secretRedacted, true);
  assert.equal(loopbackProjected.text.includes("S3cr3tTunnelPass99"), false);
  assert.match(loopbackProjected.text, /ECONNREFUSED \[REDACTED_SECRET\]/);

  const shortLoopbackUrl = `redis://:${"abc"}@localhost:6379/0`;
  assert.equal(scanTextForSecrets(shortLoopbackUrl, "handoff").length, 0);
  const shortLoopbackProjected = projectSafeVerificationOutput(`ECONNREFUSED ${shortLoopbackUrl}\n`);
  assert.equal(shortLoopbackProjected.secretRedacted, true);
  assert.equal(shortLoopbackProjected.text.includes(":abc@"), false);

  // H-05 + H2-05 + H3-01 + GLM High-1/1b: Zero-width, tab+zero-width, C1 CSI, ECMA-35 ESC sequences,
  // DCS string wrapping, mixed boundary+intra-token escapes, and post-min-length splits are caught across all 3 surfaces
  const rawGhp = ["ghp", "1234567890abcdefghijklmnopqrstuvwxyz1234"].join("_");
  const obfuscatedVariants = [
    `${rawGhp.slice(0, 8)}\u200b${rawGhp.slice(8)}`,
    `X\t${rawGhp.slice(0, 8)}\u200b${rawGhp.slice(8)}`,
    `X\u009b31m${rawGhp.slice(0, 8)}\u200b${rawGhp.slice(8)}\u009b0m`,
    `${rawGhp.slice(0, 8)}\u009b31m${rawGhp.slice(8)}\u009b0m`,
    `prefix \u001b[31m${rawGhp.slice(0, 8)}\u200b${rawGhp.slice(8)}\u001b[0m`,
    `${rawGhp.slice(0, 8)}\u001b(B${rawGhp.slice(8)}`,
    `${rawGhp.slice(0, 8)}\u001b)0${rawGhp.slice(8)}`,
    `${rawGhp.slice(0, 8)}\u001b#8${rawGhp.slice(8)}`,
    `${rawGhp.slice(0, 8)}\u001b=${rawGhp.slice(8)}`,
    `${rawGhp.slice(0, 8)}\u001b F${rawGhp.slice(8)}`,
    `\u001bPq${rawGhp}\u001b\\`,
    `\u001bPq${rawGhp.slice(0, 10)}\u001b[31m${rawGhp.slice(10)}\u001b\\`,
    `\u001bP${rawGhp}\u001b\\`,
    `\u001bX${rawGhp}`,
    `\u001b_${rawGhp}`,
    `\u001b[31${rawGhp}`,
    `\u009b31${rawGhp}`,
    `foo\u001b[31mg\u001b[0mhp_${rawGhp.slice(4)}`,
    `foo\u001b[31m${rawGhp.slice(0, 8)}\u200b${rawGhp.slice(8, 20)}\u009b0m${rawGhp.slice(20)}`,
    `${rawGhp.slice(0, 24)}\u200b${rawGhp.slice(24)}`,
    `${rawGhp.slice(0, 24)}\u001b[0m${rawGhp.slice(24)}`,
  ];
  for (const variant of obfuscatedVariants) {
    assert.ok(scanTextForSecrets(variant, "flag").length > 0, `Expected scan detection for variant`);
    assert.equal(
      sanitizeSafeErrorMessage(`Invalid value: ${variant}`),
      "Sensitive detail redacted",
      "Expected error sanitizer fallback for obfuscated variant",
    );
    const proj = projectSafeVerificationOutput(`stderr: ${variant}\n`);
    assert.equal(proj.secretRedacted, true, "Expected verify output redaction for obfuscated variant");
    assert.equal(proj.text.includes(rawGhp.slice(24)), false, "Raw token suffix must not leak");
    assert.equal(proj.text.includes(rawGhp.slice(8, 20)), false, "Raw token middle must not leak");
  }

  // R5: Adjacent URLs without spaces (JSON array / semicolon-delimited) must NOT swallow the second URL's scheme or leak either password
  const adjP1 = ["Adj", "PassOne99"].join("");
  const adjP2 = ["Adj", "PassTwo88"].join("");
  for (const adjSample of [
    `["postgres://u:${adjP1}@db1","redis://u:${adjP2}@db2"]`,
    `postgres://u:${adjP1}@db1;redis://u:${adjP2}@db2`,
    `postgres://u:${adjP1}@localhost;redis://u:${adjP2}@db2`,
  ]) {
    assert.ok(scanTextForSecrets(adjSample, "body").length > 0, "Adjacent URLs must trigger scan");
    assert.equal(sanitizeSafeErrorMessage(`err: ${adjSample}`), "Sensitive detail redacted");
    const adjProj = projectSafeVerificationOutput(`stderr: ${adjSample}\n`);
    assert.equal(adjProj.secretRedacted, true);
    assert.equal(adjProj.text.includes(adjP1), false, "First adjacent URL password must not leak");
    assert.equal(adjProj.text.includes(adjP2), false, "Second adjacent URL password must not leak");
  }

  // R4-H1 + R5: Malformed CSI/DCS introducers before DB URL, numeric-prefixed Telegram token, DCS(p)+CSI, and sk_ prefix split
  const malformedDbUrl = `postgres://app:${["S3cr3t", "Pass99"].join("")}@prod.db.internal:5432/ledger`;
  for (const prefix of ["\u001b[31", "\u009b31", "\u001bP"]) {
    const sample = `${prefix}${malformedDbUrl}`;
    assert.ok(scanTextForSecrets(sample, "body").length > 0, "Malformed introducer DB URL must trigger scan");
    const proj = projectSafeVerificationOutput(`err: ${sample}\n`);
    assert.equal(proj.secretRedacted, true);
    assert.equal(proj.text.includes("S3cr3tPass99"), false, "Password must never leak on malformed introducer");
  }
  const dcsMixedDbPw = ["Probe21", "BcDef12"].join("");
  const dcsMixedDbUrl = `\u001bPp\u001b[0mostgres://app:${dcsMixedDbPw}@db.internal:5432/ledger\u001b\\`;
  assert.ok(scanTextForSecrets(dcsMixedDbUrl, "body").length > 0, "DCS(p)+CSI DB URL must trigger write gate");
  assert.equal(sanitizeSafeErrorMessage(`err: ${dcsMixedDbUrl}`), "Sensitive detail redacted");
  const dcsMixedProj = projectSafeVerificationOutput(`err: ${dcsMixedDbUrl}\n`);
  assert.equal(dcsMixedProj.secretRedacted, true);
  assert.equal(dcsMixedProj.text.includes(dcsMixedDbPw), false);

  const numericTgSuffix = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456";
  const numericTg = `123456789:AA${numericTgSuffix}`;
  for (const numSample of [
    `\u001b[31${numericTg}`,
    `\u009b31${numericTg}`,
    `\u001b[38;5;196${numericTg}`,
    `\u001b[311234\u001b[0m56789:AA${numericTgSuffix}`,
  ]) {
    assert.ok(scanTextForSecrets(numSample, "body").length > 0, "Malformed CSI + numeric Telegram token must trigger scan");
    assert.equal(sanitizeSafeErrorMessage(`err: ${numSample}`), "Sensitive detail redacted");
    const numProj = projectSafeVerificationOutput(`err: ${numSample}\n`);
    assert.equal(numProj.secretRedacted, true);
    assert.equal(numProj.text.includes(numericTgSuffix), false, "Numeric token suffix must not leak");
  }

  const splitStripeSuffix = "AbCdEfGhIjKlMnOpQrStUvWx";
  const splitStripe = `foo\u001b[0ms\u001b[0mk_live_${splitStripeSuffix}`;
  assert.ok(scanTextForSecrets(splitStripe, "body").length > 0, "Split sk_ prefix must trigger scan");
  assert.equal(sanitizeSafeErrorMessage(`err: ${splitStripe}`), "Sensitive detail redacted");
  const splitStripeProj = projectSafeVerificationOutput(`err: ${splitStripe}\n`);
  assert.equal(splitStripeProj.secretRedacted, true);
  assert.equal(splitStripeProj.text.includes(splitStripeSuffix), false);

  // R4-H2 / H4-01 / R5: Dual same-rule tokens (both distinct-value AND equal-value cross-position cancellation) must NOT leak split suffix
  const dualT1 = `X\u001b[0@sk-${"AbCdEfGhIjKlMnOpQrStUvWxyZ12"}`;
  const dualT2Suffix = "uVwXyZ012345678";
  const dualT2 = `sk-${"aBcDeFgHiJkLmNoPqRsT"}\u001b[0msk-${dualT2Suffix}`;
  const dualProj = projectSafeVerificationOutput(`err: ${dualT1} ${dualT2}\n`);
  assert.equal(dualProj.secretRedacted, true);
  assert.equal(dualProj.text.includes(dualT2Suffix), false, "Split suffix must not leak when paired with another token");

  const eqA = "aBcDeFgHiJkLmNoPqRsT";
  const eqB = "Probe26BcDef12";
  for (const eqSample of [
    `X\u001b[0@sk-${eqA}sk-${eqB} sk-${eqA}\u001b[0msk-${eqB}`,
    `X\u200bsk-${eqA}${eqB} sk-${eqA}\u200b${eqB}`,
  ]) {
    const eqProj = projectSafeVerificationOutput(`err: ${eqSample}\n`);
    assert.equal(eqProj.secretRedacted, true);
    assert.equal(eqProj.text.includes(eqB), false, "Equal-value cross-position cancellation must not leak split suffix");
  }
  const obfGhp = obfuscatedVariants[0]!;

  const capProfile = { stdout: "", stderr: "" };
  const ioProfile: CliIo = {
    stdout: (s) => (capProfile.stdout += s),
    stderr: (s) => (capProfile.stderr += s),
    isInteractiveTty: false,
  };
  assert.equal(runCli(["setup", "--profile", obfGhp], ioProfile), 2);
  assert.equal(capProfile.stderr.includes(rawGhp.slice(8)), false);

  const capHost = { stdout: "", stderr: "" };
  const ioHost: CliIo = {
    stdout: (s) => (capHost.stdout += s),
    stderr: (s) => (capHost.stderr += s),
    isInteractiveTty: false,
  };
  assert.equal(runCli(["setup", "--host", obfGhp], ioHost), 2);
  assert.equal(capHost.stderr.includes(rawGhp.slice(8)), false);

  // Safe non-secrets & RFC 2606 domains & single-char dummy fills must NOT false-positive
  const safeSamples = [
    "commit bde4da0a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e",
    "uuid 3992a8bb-5282-4d1f-a25e-b97e11869147",
    "docs/pypi-dependency-management-reproducibility-guide.md",
    "AKIAIOSFODNN7EXAMPLE",
    ["hf", "a".repeat(34)].join("_"),
    ["glpat", "x".repeat(24)].join("-"),
    ["sk", "live", "0".repeat(24)].join("_"),
    "postgres://dev:devpassword123@localhost:5432/app",
    "postgres://dev:devpassword123@127.0.0.1:5432/app",
    "postgres://dev:devpassword123@[::1]:5432/app",
    "postgres://user:devpassword123@example.com:5432/app",
    "amqp://user:devpassword123@mq.example.com:5672/vhost",
    "postgres://user:devpassword123@db.example.org:5432/app",
    "postgres://user:devpassword123@api.invalid:5432/app",
    "postgres://user:devpassword123@svc.test:5432/app",
    "postgres://user:${DB_PASSWORD}@prod.db.internal:5432/app",
    "postgres://user:$DB_PASSWORD@prod.db.internal:5432/app",
    "postgres://user:aaaaaaaaaaaa@prod.db.internal:5432/app",
    "https://discord.com/api/webhooks/docs-guide",
    "normal text SG.short.token and 12:34:56 timestamp",
  ];

  for (const safe of safeSamples) {
    const findings = scanTextForSecrets(safe, "safe");
    assert.equal(
      findings.length,
      0,
      `Unexpected false positive on safe input "${safe}": ${findings.map((f) => f.ruleId).join(", ")}`,
    );
  }
});

test("v1.6.0 M5 hardening (B-01): Telegram Bot API URL emitted by failing ac verify is redacted from text, default JSON, tasks, and audit_events", () => {
  const tmp = createTempDir("ac-m5-b01-tg-");
  try {
    const repo = join(tmp, "repo");
    const home = join(tmp, "home");
    mkdirSync(repo, { recursive: true });
    execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo, env: buildSanitizedGitEnv() });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: repo, env: buildSanitizedGitEnv() });
    execFileSync("git", ["config", "user.email", "test@example.com"], {
      cwd: repo,
      env: buildSanitizedGitEnv(),
    });
    const tgToken = `123456789:${"AA"}${"AbCdEfGhIjKlMnOpQrStUvWxYz0123456"}`;
    const tgUrl = `https://api.telegram.org/bot${tgToken}/getMe`;
    const shortRedisPw = "s3c!";
    const shortRedisUrl = `redis://:${shortRedisPw}@cache.prod.internal:6379/0`;
    const shortLoopbackUrl = `redis://:${shortRedisPw}@localhost:6379/0`;
    const multiHostPw = "M0lt1H0stP4ss!";
    const multiHostUrl = `postgres://app:${multiHostPw}@example.com,prod.db.internal:5432/ledger`;
    const pctMultiHostPw = "PctM0lt1P4ss!";
    const pctMultiHostUrl = `postgres://app:${pctMultiHostPw}@example.com,prod%2edb.internal:5432/ledger`;
    const longDbPw = `L0ng_${"A1b2C3d4".repeat(36)}_End`;
    const longDbUrl = `postgres://app:${longDbPw}@prod.db.internal:5432/ledger`;
    const rawObfGhp = ["ghp", "9876543210zyxwvutsrqponmlkjihgfedcba4321"].join("_");
    const tabZwspGhp = `X\t${rawObfGhp.slice(0, 8)}\u200b${rawObfGhp.slice(8)}`;
    const c1CsiGhp = `X\u009b31m${rawObfGhp.slice(0, 8)}\u200b${rawObfGhp.slice(8)}\u009b0m`;
    const escMixedGhp = `foo\u001b[31m${rawObfGhp.slice(0, 8)}\u200b${rawObfGhp.slice(8, 20)}\u009b0m${rawObfGhp.slice(20)}`;
    const postMinSplitGhp = `${rawObfGhp.slice(0, 24)}\u200b${rawObfGhp.slice(24)}`;
    const escCharsetGhp = `${rawObfGhp.slice(0, 8)}\u001b(B${rawObfGhp.slice(8)}`;
    const semiHostPw = "S3miH0stP4ss!";
    const semiHostUrl = `postgres://app:${semiHostPw}@example.com;-alt,db.internal:5432/ledger`;
    const badLabelPw = "B4dLab3lP4ss!";
    const badLabelUrl = `postgres://app:${badLabelPw}@-bad.example.com:5432/ledger`;
    const malformedCsiDbPw = "M4lfCsiP4ss!";
    const malformedCsiDbUrl = `\u001b[31postgres://app:${malformedCsiDbPw}@prod.db.internal:5432/ledger`;
    const dualTokSuffix = "qRsTuVwXyZ01234";
    const dualTokPayload = `X\u001b[0@sk-${"AbCdEfGhIjKlMnOpQrStUvWxyZ12"} sk-${"aBcDeFgHiJkLmNoPqRsT"}\u001b[0msk-${dualTokSuffix}`;
    const eqCancelB = "Probe26BcDef12";
    const eqCancelPayload = `X\u001b[0@sk-${"aBcDeFgHiJkLmNoPqRsT"}sk-${eqCancelB} sk-${"aBcDeFgHiJkLmNoPqRsT"}\u001b[0msk-${eqCancelB}`;
    const numCsiTgSuffix = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456";
    const numCsiTgPayload = `\u001b[31123456789:AA${numCsiTgSuffix}`;
    const dcsCsiDbPw = ["Probe21", "BcDef12"].join("");
    const dcsCsiDbPayload = `\u001bPp\u001b[0mostgres://app:${dcsCsiDbPw}@db.internal:5432/ledger\u001b\\`;
    const digitLabelPw = ["Probe00", "BcDef12"].join("");
    const digitLabelUrl = `postgres://app:${digitLabelPw}@1bad.example.com:5432/ledger`;
    const adjJsonP1 = ["AdjJson", "Pass11"].join("");
    const adjJsonP2 = ["AdjJson", "Pass22"].join("");
    const adjJsonPayload = `["postgres://u:${adjJsonP1}@db1","redis://u:${adjJsonP2}@db2"]`;

    const cases: readonly { readonly id: string; readonly script: string; readonly forbiddenSubstrings: readonly string[] }[] = [
      {
        id: "T-TG",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN Request failed: ${tgUrl}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [tgToken],
      },
      {
        id: "T-DB-SHORT",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN Redis error: ${shortRedisUrl} / ${shortLoopbackUrl}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [shortRedisPw],
      },
      {
        id: "T-DB-MULTI",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN PG error: ${multiHostUrl}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [multiHostPw],
      },
      {
        id: "T-DB-PCT-MULTI",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN PG pct error: ${pctMultiHostUrl}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [pctMultiHostPw],
      },
      {
        id: "T-DB-SEMI",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN PG semi error: ${semiHostUrl}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [semiHostPw],
      },
      {
        id: "T-DB-BADLABEL",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN PG badlabel error: ${badLabelUrl}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [badLabelPw],
      },
      {
        id: "T-DB-LONG",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN PG long error: ${longDbUrl}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [longDbPw],
      },
      {
        id: "T-OBF-TAB",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN Obf error: ${tabZwspGhp}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [rawObfGhp.slice(24)],
      },
      {
        id: "T-OBF-C1",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN C1 error: ${c1CsiGhp}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [rawObfGhp.slice(24)],
      },
      {
        id: "T-OBF-MIXED",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN Mixed error: ${escMixedGhp}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [rawObfGhp.slice(24)],
      },
      {
        id: "T-OBF-SUFFIX",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN Suffix error: ${postMinSplitGhp}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [rawObfGhp.slice(24)],
      },
      {
        id: "T-OBF-ESC-CHARSET",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN EscCharset error: ${escCharsetGhp}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [rawObfGhp.slice(24)],
      },
      {
        id: "T-OBF-MALFORMED-CSI-DB",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN MalformedCsiDb error: ${malformedCsiDbUrl}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [malformedCsiDbPw],
      },
      {
        id: "T-OBF-DUAL-SK",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN DualSk error: ${dualTokPayload}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [dualTokSuffix],
      },
      {
        id: "T-OBF-EQ-CANCEL",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN EqCancel error: ${eqCancelPayload}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [eqCancelB],
      },
      {
        id: "T-OBF-NUM-CSI-TG",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN NumCsiTg error: ${numCsiTgPayload}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [numCsiTgSuffix],
      },
      {
        id: "T-OBF-DCS-CSI-DB",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN DcsCsiDb error: ${dcsCsiDbPayload}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [dcsCsiDbPw],
      },
      {
        id: "T-DB-DIGIT-LABEL",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN DigitLabel error: ${digitLabelUrl}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [digitLabelPw],
      },
      {
        id: "T-DB-ADJ-JSON",
        script: `process.stderr.write(${JSON.stringify(`PROBE_RAN AdjJson error: ${adjJsonPayload}\n`)}); process.exit(1);\n`,
        forbiddenSubstrings: [adjJsonP1, adjJsonP2],
      },
    ];
    for (const c of cases) {
      writeFileSync(join(repo, `fail-${c.id}.mjs`), c.script, "utf8");
      execFileSync("git", ["add", `fail-${c.id}.mjs`], { cwd: repo, env: buildSanitizedGitEnv() });
    }
    execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo, env: buildSanitizedGitEnv() });

    const cap = () => {
      let out = "";
      let err = "";
      return {
        io: {
          stdout: (s: string) => (out += s),
          stderr: (s: string) => (err += s),
          isInteractiveTty: false,
          confirmHumanApproval: () => true,
        } satisfies CliIo,
        out: () => out,
        err: () => err,
      };
    };

    const initOut = cap();
    assert.equal(runCli(["init", "--local-only", "--cwd", repo, "--home", home, "--json"], initOut.io), 0);
    const dbPath = (JSON.parse(initOut.out()) as { dbPath: string }).dbPath;

    for (const c of cases) {
      assert.equal(
        runCli(
          [
            "task",
            "add",
            `Redaction test ${c.id}`,
            "--id",
            c.id,
            "--acceptance",
            `node fail-${c.id}.mjs`,
            "--human-approved-policy",
            "--cwd",
            repo,
            "--home",
            home,
          ],
          cap().io,
        ),
        0,
      );
      assert.equal(runCli(["task", "claim", c.id, "--cwd", repo, "--home", home], cap().io), 0);

      // 1. Default text verify
      const vText = cap();
      assert.equal(runCli(["verify", c.id, "--cwd", repo, "--home", home], vText.io), 1);
      // 2. Default JSON verify (without --show-output)
      const vJson = cap();
      assert.equal(runCli(["verify", c.id, "--cwd", repo, "--home", home, "--json"], vJson.io), 1);
      const parsedJson = JSON.parse(vJson.out()) as { evidence: { exitCode: number } };
      assert.equal(parsedJson.evidence.exitCode, 1, `Expected real failure exitCode=1 for ${c.id}`);

      for (const secretSub of c.forbiddenSubstrings) {
        assert.equal((vText.out() + vText.err()).includes(secretSub), false, `text leaked ${c.id}`);
        assert.equal((vJson.out() + vJson.err()).includes(secretSub), false, `json leaked ${c.id}`);
      }
    }

    // 3. R4-H1 / R5 write-gate E2E: malformed CSI/DCS introducers, numeric-prefixed tokens, DCS(p)+CSI,
    // strict RFC 1035 digit-leading label, and adjacent URLs in `ac handoff save` MUST be blocked with SECRET_DETECTED and persist 0 rows
    for (const badBody of [
      malformedCsiDbUrl,
      `\u001bP${rawObfGhp}\u001b\\`,
      numCsiTgPayload,
      `\u009b31123456789:AA${numCsiTgSuffix}`,
      dcsCsiDbPayload,
      digitLabelUrl,
      adjJsonPayload,
    ]) {
      const hSave = cap();
      const rc = runCli(
        ["handoff", "save", "--done", badBody, "--next", "next", "--cwd", repo, "--home", home],
        hSave.io,
      );
      assert.equal(rc, 1, "Obfuscated/invalid-host secret must be rejected by ac handoff save");
      assert.match(
        hSave.err(),
        /high-confidence secret pattern detected|SECRET_DETECTED/i,
        `Expected secret-gate rejection message, got: ${hSave.err()}`,
      );
    }

    // 4. Persisted SQLite tables (`tasks`, `handoffs`, and `audit_events`) MUST contain zero raw credentials and zero persisted handoffs
    const db = openNodeSqliteAdapter(dbPath, { readOnly: true });
    try {
      const handoffCount = db.all<Record<string, unknown>>("SELECT * FROM handoffs").length;
      assert.equal(handoffCount, 0, "Blocked handoff saves must persist 0 rows in handoffs table");
      const taskRows = JSON.stringify(db.all<Record<string, unknown>>("SELECT * FROM tasks"));
      const handoffRows = JSON.stringify(db.all<Record<string, unknown>>("SELECT * FROM handoffs"));
      const eventRows = JSON.stringify(db.all<Record<string, unknown>>("SELECT * FROM audit_events"));
      for (const c of cases) {
        for (const secretSub of c.forbiddenSubstrings) {
          assert.equal(taskRows.includes(secretSub), false, `tasks leaked ${c.id}`);
          assert.equal(handoffRows.includes(secretSub), false, `handoffs leaked ${c.id}`);
          assert.equal(eventRows.includes(secretSub), false, `audit_events leaked ${c.id}`);
        }
      }
    } finally {
      db.close();
    }
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test("v1.6.0 M5: reverse mutation negative tests kill 100% of scope, approval, restore-force, and post-verify-stale guard removals in isolated dist copy", () => {
  const isoRoot = createIsolatedDistCopy();
  try {
    const distUrl = (rel: string) => pathToFileURL(join(isoRoot, rel)).href;

    // 1A. Scope isolation guard in MCP server (FORBIDDEN_MCP_ARG_KEYS)
    assertMutationKillsNegativeTest({
      isoRoot,
      name: "scope-mcp-forbidden-args",
      targetRelPath: "dist/mcp/server.js",
      find: "if (FORBIDDEN_MCP_ARG_KEYS.has(key)) {",
      replace: "if (false) {",
      probeScript: `
        import assert from "node:assert/strict";
        import { execFileSync } from "node:child_process";
        import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
        import { tmpdir } from "node:os";
        import { join } from "node:path";
        import { Client } from "@modelcontextprotocol/sdk/client/index.js";
        import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
        import { initProject } from ${JSON.stringify(distUrl("dist/core/index.js"))};
        import { createAgentCarryMcpServer } from ${JSON.stringify(distUrl("dist/mcp/index.js"))};

        const tmp = mkdtempSync(join(tmpdir(), "ac-mut-mcp-"));
        try {
          const repo = join(tmp, "repo");
          const home = join(tmp, "home");
          mkdirSync(repo, { recursive: true });
          execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
          execFileSync("git", ["config", "user.name", "Mut"], { cwd: repo });
          execFileSync("git", ["config", "user.email", "mut@example.com"], { cwd: repo });
          writeFileSync(join(repo, "a.txt"), "ok\\n");
          execFileSync("git", ["add", "a.txt"], { cwd: repo });
          execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
          initProject({ cwd: repo, homeDir: home });
          const handle = createAgentCarryMcpServer({ cwd: repo, homeDir: home });
          const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
          const client = new Client({ name: "mut-probe", version: "1.0.0" }, { capabilities: {} });
          await handle.server.connect(serverTransport);
          await client.connect(clientTransport);
          try {
            const res = await client.callTool({ name: "carry_prime", arguments: { project_id: "ac_proj_other" } });
            assert.equal(res.isError, true, "[MUTATION_TARGET_ASSERTION:scope-mcp-forbidden-args:isError] project_id must be rejected");
            assert.match(JSON.stringify(res.content), /FORBIDDEN_MCP_ARGUMENT/, "[MUTATION_TARGET_ASSERTION:scope-mcp-forbidden-args] expected FORBIDDEN_MCP_ARGUMENT");
          } finally {
            await client.close();
            await handle.server.close();
          }
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      `,
    });

    // 1B. Scope isolation guard in resolveBoundScope (unbound branch must fail closed)
    assertMutationKillsNegativeTest({
      isoRoot,
      name: "scope-bound-ref-check",
      targetRelPath: "dist/core/scope/init.js",
      find: "if (!scopeRow) {",
      replace: "if (false) {",
      probeScript: `
        import assert from "node:assert/strict";
        import { execFileSync } from "node:child_process";
        import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
        import { tmpdir } from "node:os";
        import { join } from "node:path";
        import { initProject, resolveBoundScope, ScopeNotInitializedError } from ${JSON.stringify(distUrl("dist/core/index.js"))};

        const tmp = mkdtempSync(join(tmpdir(), "ac-mut-scope-"));
        try {
          const repo = join(tmp, "repo");
          const home = join(tmp, "home");
          mkdirSync(repo, { recursive: true });
          execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
          execFileSync("git", ["config", "user.name", "Mut"], { cwd: repo });
          execFileSync("git", ["config", "user.email", "mut@example.com"], { cwd: repo });
          writeFileSync(join(repo, "a.txt"), "ok\\n");
          execFileSync("git", ["add", "a.txt"], { cwd: repo });
          execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
          initProject({ cwd: repo, homeDir: home });
          execFileSync("git", ["checkout", "-q", "-b", "unbound-branch"], { cwd: repo });
          assert.throws(
            () => resolveBoundScope({ cwd: repo, homeDir: home }),
            ScopeNotInitializedError,
            "[MUTATION_TARGET_ASSERTION:scope-bound-ref-check] unbound branch must throw ScopeNotInitializedError",
          );
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      `,
    });

    // 2A. Primary human approval gate in applySetup (--global without globalWriteApproved)
    // Proves primary top-level guard error-code contract (GLOBAL_WRITE_NOT_APPROVED);
    // per-action globalWriteApproved check in setup.ts provides second-layer defense-in-depth (M4-02).
    assertMutationKillsNegativeTest({
      isoRoot,
      name: "approval-setup-global-gate",
      targetRelPath: "dist/adapters/setup.js",
      find: "if (hasGlobalScope && options.globalWriteApproved !== true) {",
      replace: "if (false) {",
      probeScript: `
        import assert from "node:assert/strict";
        import { execFileSync } from "node:child_process";
        import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
        import { tmpdir } from "node:os";
        import { join } from "node:path";
        import { applySetup } from ${JSON.stringify(distUrl("dist/adapters/index.js"))};

        const tmp = mkdtempSync(join(tmpdir(), "ac-mut-setup-"));
        try {
          const repo = join(tmp, "repo");
          const home = join(tmp, "home");
          const acHome = join(tmp, "ac-home");
          mkdirSync(repo, { recursive: true });
          mkdirSync(home, { recursive: true });
          execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
          execFileSync("git", ["config", "user.name", "Mut"], { cwd: repo });
          execFileSync("git", ["config", "user.email", "mut@example.com"], { cwd: repo });
          writeFileSync(join(repo, "a.txt"), "ok\\n");
          execFileSync("git", ["add", "a.txt"], { cwd: repo });
          execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
          assert.throws(
            () => applySetup({ cwd: repo, homeDir: home, agentCarryHomeDir: acHome, includeInit: false, includeSkill: false, includeGlobal: true, pathEnv: "" }),
            /GLOBAL_WRITE_NOT_APPROVED/,
            "[MUTATION_TARGET_ASSERTION:approval-setup-global-gate] expected GLOBAL_WRITE_NOT_APPROVED",
          );
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      `,
    });

    // 2B. Human approval ticket actor gate in approval-repo (non-human agent cannot resolve/mutate ticket in DB; M3-02)
    // Uses decision:"reject" through public store.resolveApprovalRequest(input) so removing actorType !== "human"
    // directly mutates approval_requests.state from "pending" -> "rejected" (proving DB security invariant).
    assertMutationKillsNegativeTest({
      isoRoot,
      name: "approval-ticket-human-actor-gate",
      targetRelPath: "dist/core/db/approval-repo.js",
      find: 'if (input.actor.actorType !== "human") {',
      replace: "if (false) {",
      probeScript: `
        import assert from "node:assert/strict";
        import { execFileSync } from "node:child_process";
        import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
        import { tmpdir } from "node:os";
        import { join } from "node:path";
        import { AgentCarryStore, initProject, openNodeSqliteAdapter } from ${JSON.stringify(distUrl("dist/core/index.js"))};

        const tmp = mkdtempSync(join(tmpdir(), "ac-mut-appr-"));
        try {
          const repo = join(tmp, "repo");
          const home = join(tmp, "home");
          mkdirSync(repo, { recursive: true });
          execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
          execFileSync("git", ["config", "user.name", "Mut"], { cwd: repo });
          execFileSync("git", ["config", "user.email", "mut@example.com"], { cwd: repo });
          writeFileSync(join(repo, "a.txt"), "ok\\n");
          execFileSync("git", ["add", "a.txt"], { cwd: repo });
          execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
          const init = initProject({ cwd: repo, homeDir: home });
          const db = openNodeSqliteAdapter(init.dbPath);
          try {
            const store = new AgentCarryStore(db);
            const created = store.createApprovalRequest({
              projectId: init.projectId,
              scopeId: init.scopeId,
              action: "task.add.acceptance_command",
              summary: "Approve check",
              details: ["cmd: node check.mjs"],
              payload: { title: "Demo", acceptanceCommand: "node check.mjs" },
              actor: { actorType: "agent", actorId: "agent:test", sourceOrigin: "test:mut" },
            });
            let caughtCode = null;
            try {
              store.resolveApprovalRequest({
                projectId: init.projectId,
                idOrShortCode: created.record.shortCode,
                decision: "reject",
                expectedRevision: created.record.revision,
                actionHash: created.record.actionHash,
                resolvedVia: "cli_tty",
                actor: { actorType: "agent", actorId: "agent:rogue", sourceOrigin: "test:mut" },
              });
            } catch (err) {
              caughtCode = err && typeof err === "object" && "code" in err ? err.code : String(err);
            }
            const latest = store.getApprovalRequest(init.projectId, created.record.shortCode);
            // Assert DB security invariant FIRST (ticket must stay pending), then primary guard error contract.
            assert.equal(latest?.state, "pending", "[MUTATION_TARGET_ASSERTION:approval-ticket-human-actor-gate] approval row must remain pending");
            assert.equal(caughtCode, "UNTRUSTED_APPROVAL_RESOLUTION", "[MUTATION_TARGET_ASSERTION:approval-ticket-human-actor-gate:code] expected UNTRUSTED_APPROVAL_RESOLUTION");
          } finally {
            db.close();
          }
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      `,
    });

    // 2C. Human approval gate on forced restore (3B: SDK force:true without forceApproved:true must fail closed)
    assertMutationKillsNegativeTest({
      isoRoot,
      name: "approval-restore-force-gate",
      targetRelPath: "dist/core/backup/restore.js",
      find: "if (force && !forceApproved) {",
      replace: "if (false) {",
      probeScript: `
        import assert from "node:assert/strict";
        import { execFileSync } from "node:child_process";
        import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
        import { tmpdir } from "node:os";
        import { join } from "node:path";
        import { createProjectBackup, initProject, restoreProjectBackup, saveScopedHandoff, showScopedHandoff } from ${JSON.stringify(distUrl("dist/core/index.js"))};

        const tmp = mkdtempSync(join(tmpdir(), "ac-mut-restore-"));
        try {
          const repo = join(tmp, "repo");
          const home = join(tmp, "home");
          mkdirSync(repo, { recursive: true });
          execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
          execFileSync("git", ["config", "user.name", "Mut"], { cwd: repo });
          execFileSync("git", ["config", "user.email", "mut@example.com"], { cwd: repo });
          writeFileSync(join(repo, "a.txt"), "ok\\n");
          execFileSync("git", ["add", "a.txt"], { cwd: repo });
          execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
          initProject({ cwd: repo, homeDir: home });
          const backup = await createProjectBackup({ cwd: repo, homeDir: home });
          saveScopedHandoff({ cwd: repo, homeDir: home, doneSummary: "live-state-after-backup", nextFirstAction: "keep" });
          let caughtCode = null;
          try {
            await restoreProjectBackup({ backupPath: backup.backupPath, force: true, cwd: repo, homeDir: home });
          } catch (err) {
            caughtCode = err && typeof err === "object" && "code" in err ? err.code : String(err);
          }
          const latest = showScopedHandoff({ cwd: repo, homeDir: home });
          assert.equal(latest.handoff?.doneSummary, "live-state-after-backup", "[MUTATION_TARGET_ASSERTION:approval-restore-force-gate] live DB must not be overwritten without forceApproved");
          assert.equal(caughtCode, "RESTORE_FORCE_NOT_APPROVED", "[MUTATION_TARGET_ASSERTION:approval-restore-force-gate:code] expected RESTORE_FORCE_NOT_APPROVED");
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      `,
    });

    // 3. Post-verify stale invalidation gate in task-repo (VERIFICATION_EVIDENCE_STALE)
    assertMutationKillsNegativeTest({
      isoRoot,
      name: "post-verify-stale-gate",
      targetRelPath: "dist/core/db/task-repo.js",
      find: "if (staleReasons.length > 0) {",
      replace: "if (false) {",
      probeScript: `
        import assert from "node:assert/strict";
        import { execFileSync } from "node:child_process";
        import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
        import { tmpdir } from "node:os";
        import { join } from "node:path";
        import { runCli } from ${JSON.stringify(distUrl("dist/cli/index.js"))};

        const tmp = mkdtempSync(join(tmpdir(), "ac-mut-stale-"));
        try {
          const repo = join(tmp, "repo");
          const home = join(tmp, "home");
          mkdirSync(repo, { recursive: true });
          execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
          execFileSync("git", ["config", "user.name", "Mut"], { cwd: repo });
          execFileSync("git", ["config", "user.email", "mut@example.com"], { cwd: repo });
          writeFileSync(join(repo, "app.txt"), "hello\\n");
          writeFileSync(join(repo, "check.mjs"), 'import { readFileSync } from "node:fs"; if (readFileSync("app.txt","utf8").trim()!=="hello") process.exit(1);\\n');
          execFileSync("git", ["add", "app.txt", "check.mjs"], { cwd: repo });
          execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });

          const cap = () => {
            let err = "";
            return {
              io: { stdout: () => {}, stderr: (s) => { err += s; }, confirmHumanApproval: () => true },
              err: () => err,
            };
          };
          assert.equal(runCli(["init", "--local-only", "--cwd", repo, "--home", home], cap().io), 0);
          assert.equal(
            runCli(["task", "add", "T", "--id", "T1", "--acceptance", "node check.mjs", "--human-approved-policy", "--cwd", repo, "--home", home], cap().io),
            0,
          );
          assert.equal(runCli(["task", "claim", "T1", "--cwd", repo, "--home", home], cap().io), 0);
          assert.equal(runCli(["verify", "T1", "--cwd", repo, "--home", home], cap().io), 0);
          // Mutate app.txt AFTER verify passed
          writeFileSync(join(repo, "app.txt"), "mutated-after-verify\\n");
          const done = cap();
          assert.equal(runCli(["task", "done", "T1", "--cwd", repo, "--home", home], done.io), 1, "[MUTATION_TARGET_ASSERTION:post-verify-stale-gate] stale done must fail");
          assert.match(done.err(), /is stale/i, "[MUTATION_TARGET_ASSERTION:post-verify-stale-gate:msg] stale error text required");
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      `,
    });
  } finally {
    rmSync(isoRoot, { recursive: true, force: true });
  }
});

test("v1.6.0 M5: deterministic staged targetDbIdentity drift injection fails closed with RESTORE_TARGET_DRIFT across locked, pre-swap, post-check, post-move, and null-target-appear races", () => {
  if (process.platform === "win32") {
    return;
  }
  const isoRoot = createIsolatedDistCopy();
  try {
    const restoreJsPath = join(isoRoot, "dist/core/backup/restore.js");
    const originalRestoreJs = readFileSync(restoreJsPath, "utf8");
    const distUrl = (rel: string) => pathToFileURL(join(isoRoot, rel)).href;

    const driftHeader =
      'import { copyFileSync as __driftCopyFileSync, writeFileSync as __driftWriteFileSync } from "node:fs";\n';
    const swapSnippet = `
      (() => {
        const altPath = targetDbPath + ".drift-swap-tmp";
        __driftCopyFileSync(targetDbPath, altPath);
        renameSync(altPath, targetDbPath);
      })();
    `;

    // 1..4: Swap targetDbPath to a fresh-inode copy at each stage and prove RESTORE_TARGET_DRIFT + live DB/new inode preserved
    const swapStages: readonly { readonly name: string; readonly anchor: string; readonly injectBefore: boolean }[] = [
      {
        name: "before-locked-check",
        anchor: '        assertExpectedTargetUnchanged("locked");',
        injectBefore: true,
      },
      {
        name: "after-prebackup-before-preswap",
        anchor:
          '        assertExpectedTargetUnchanged("pre-swap");\n        // Verify no commit/mutation landed on state.db',
        injectBefore: true,
      },
      {
        name: "after-preswap-before-lstat",
        anchor: "            const currentTargetStat = lstatOptional(targetDbPath);",
        injectBefore: true,
      },
      {
        name: "after-lstat-before-rename-postmove",
        anchor: "                    renameSync(targetDbPath, oldTempPath);",
        injectBefore: true,
      },
    ];

    for (const stage of swapStages) {
      assert.equal(
        countOccurrences(originalRestoreJs, stage.anchor),
        1,
        `[${stage.name}] anchor must appear exactly once in restore.js`,
      );
      const patched =
        driftHeader +
        originalRestoreJs.replace(
          stage.anchor,
          stage.injectBefore ? `${swapSnippet}\n${stage.anchor}` : `${stage.anchor}\n${swapSnippet}`,
        );
      writeFileSync(restoreJsPath, patched, "utf8");
      try {
        const res = runProbeScript(
          isoRoot,
          `probe-drift-${stage.name}.mjs`,
          `
            import assert from "node:assert/strict";
            import { execFileSync } from "node:child_process";
            import { lstatSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
            import { tmpdir } from "node:os";
            import { join } from "node:path";
            import {
              BackupError,
              createProjectBackup,
              initProject,
              restoreProjectBackup,
              saveScopedHandoff,
              showScopedHandoff,
            } from ${JSON.stringify(distUrl("dist/core/index.js"))};

            const tmp = mkdtempSync(join(tmpdir(), "ac-drift-stage-"));
            try {
              const repo = join(tmp, "repo");
              const home = join(tmp, "home");
              mkdirSync(repo, { recursive: true });
              execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
              execFileSync("git", ["config", "user.name", "Drift"], { cwd: repo });
              execFileSync("git", ["config", "user.email", "drift@example.com"], { cwd: repo });
              writeFileSync(join(repo, "a.txt"), "ok\\n");
              execFileSync("git", ["add", "a.txt"], { cwd: repo });
              execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
              const init = initProject({ cwd: repo, homeDir: home });
              const backup = await createProjectBackup({ cwd: repo, homeDir: home });
              saveScopedHandoff({
                cwd: repo,
                homeDir: home,
                doneSummary: "newer-handoff-must-survive-${stage.name}",
                nextFirstAction: "keep",
              });
              const authorizedStat = lstatSync(init.dbPath);
              let caught = null;
              try {
                await restoreProjectBackup({
                  backupPath: backup.backupPath,
                  force: true,
                  forceApproved: true,
                  cwd: repo,
                  homeDir: home,
                  expectedTarget: {
                    projectId: init.projectId,
                    canonicalHomeDir: realpathSync(home),
                    canonicalTargetDbPath: realpathSync(init.dbPath),
                    targetDbIdentity: { dev: authorizedStat.dev, ino: authorizedStat.ino },
                  },
                });
              } catch (err) {
                caught = err;
              }
              assert.ok(caught instanceof BackupError, "Expected BackupError, got: " + String(caught));
              assert.equal(caught.code, "RESTORE_TARGET_DRIFT", "Expected RESTORE_TARGET_DRIFT, got: " + caught.code + " / " + caught.message);
              const afterStat = lstatSync(init.dbPath);
              assert.notEqual(afterStat.ino, authorizedStat.ino, "Swapped replacement inode must remain intact at targetDbPath");
              assert.equal(
                showScopedHandoff({ cwd: repo, homeDir: home }).handoff?.doneSummary,
                "newer-handoff-must-survive-${stage.name}",
                "Newer handoff must remain intact after RESTORE_TARGET_DRIFT",
              );
            } finally {
              rmSync(tmp, { recursive: true, force: true });
            }
          `,
        );
        assert.equal(res.error, undefined, `[${stage.name}] probe spawn error`);
        assert.equal(
          res.status,
          0,
          `[${stage.name}] staged drift probe failed (status=${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
        );
      } finally {
        writeFileSync(restoreJsPath, originalRestoreJs, "utf8");
      }
    }

    // 5: Authorized targetDbIdentity === null (absent at confirmation), then a file appears right before linkSync publish
    const nullAnchor =
      '                }\n                try {\n                    publishedIdentity = publishColdRestoreExclusive(stagingPath, targetDbPath, stagedIdentity);';
    assert.equal(countOccurrences(originalRestoreJs, nullAnchor), 1, "null-target publish anchor must be unique");
    const patchedNull =
      driftHeader +
      originalRestoreJs.replace(
        nullAnchor,
        '                }\n                __driftWriteFileSync(targetDbPath, "concurrent-appeared-db", "utf8");\n                try {\n                    publishedIdentity = publishColdRestoreExclusive(stagingPath, targetDbPath, stagedIdentity);',
      );
    writeFileSync(restoreJsPath, patchedNull, "utf8");
    try {
      const res = runProbeScript(
        isoRoot,
        "probe-drift-null-appear.mjs",
        `
          import assert from "node:assert/strict";
          import { execFileSync } from "node:child_process";
          import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
          import { tmpdir } from "node:os";
          import { join } from "node:path";
          import {
            BackupError,
            createProjectBackup,
            initProject,
            restoreProjectBackup,
          } from ${JSON.stringify(distUrl("dist/core/index.js"))};

          const tmp = mkdtempSync(join(tmpdir(), "ac-drift-null-"));
          try {
            const repo = join(tmp, "repo");
            const home = join(tmp, "home");
            mkdirSync(repo, { recursive: true });
            execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
            execFileSync("git", ["config", "user.name", "Drift"], { cwd: repo });
            execFileSync("git", ["config", "user.email", "drift@example.com"], { cwd: repo });
            writeFileSync(join(repo, "a.txt"), "ok\\n");
            execFileSync("git", ["add", "a.txt"], { cwd: repo });
            execFileSync("git", ["commit", "-q", "-m", "init"], { cwd: repo });
            const init = initProject({ cwd: repo, homeDir: home });
            const backup = await createProjectBackup({ cwd: repo, homeDir: home });
            // Remove state.db so targetDbIdentity is legitimately null at confirmation time
            rmSync(init.dbPath, { force: true });
            rmSync(init.dbPath + "-wal", { force: true });
            rmSync(init.dbPath + "-shm", { force: true });
            let caught = null;
            try {
              await restoreProjectBackup({
                backupPath: backup.backupPath,
                force: true,
                forceApproved: true,
                cwd: repo,
                homeDir: home,
                expectedTarget: {
                  projectId: init.projectId,
                  canonicalHomeDir: realpathSync(home),
                  canonicalTargetDbPath: join(realpathSync(home), "projects", init.projectId, "state.db"),
                  targetDbIdentity: null,
                },
              });
            } catch (err) {
              caught = err;
            }
            assert.ok(caught instanceof BackupError, "Expected BackupError, got: " + String(caught));
            assert.equal(caught.code, "RESTORE_TARGET_DRIFT", "Expected RESTORE_TARGET_DRIFT, got: " + caught.code);
            assert.equal(readFileSync(init.dbPath, "utf8"), "concurrent-appeared-db", "Concurrently appeared DB must not be overwritten");
          } finally {
            rmSync(tmp, { recursive: true, force: true });
          }
        `,
      );
      assert.equal(res.error, undefined, "[null-appear] probe spawn error");
      assert.equal(
        res.status,
        0,
        `[null-appear] probe failed (status=${res.status}):\nSTDOUT:\n${res.stdout}\nSTDERR:\n${res.stderr}`,
      );
    } finally {
      writeFileSync(restoreJsPath, originalRestoreJs, "utf8");
    }
  } finally {
    rmSync(isoRoot, { recursive: true, force: true });
  }
});

test("v1.6.0 M5: SECURITY.md documents one-page threat model, honest L0-L3 matrix, WAL sidecars, ac restore --force TTY gate, --local-only, and Windows ConPTY boundary", () => {
  const doc = readFileSync(join(REPO_ROOT, "SECURITY.md"), "utf8");
  assert.match(doc, /One-Page Threat Model/i);
  assert.match(doc, /L0–L3 Tiered Release|L0-L3/);
  assert.match(doc, /\*\*L0\b/);
  assert.match(doc, /\*\*L1\b/);
  assert.match(doc, /\*\*L2\b/);
  assert.match(doc, /\*\*L3\b/);
  assert.match(doc, /transient `-shm`\/`-wal` sidecar/i);
  assert.doesNotMatch(doc, /never writes SQLite or sidecar files/i);
  assert.match(doc, /ac restore --force/);
  assert.match(doc, /--local-only/);
  assert.match(doc, /--profile minimal/);
  assert.match(doc, /Windows ConPTY/i);
  assert.doesNotMatch(doc, /ac restore.*deferred to post-v1\.5/i);
});
