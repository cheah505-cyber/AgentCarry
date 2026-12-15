/**
 * Zero-dependency OpenAI-compatible HTTP runner for OpenAI, GLM, and DeepSeek.
 *
 * - Uses Node.js >=24 built-in `fetch` (no new runtime dependencies).
 * - Confines all file reads/writes strictly within the prepared `workspaceDir`
 *   so the evaluated model can NEVER inspect `oracle/` or host files.
 * - Runs commands under a strict whitelisted environment (never spreading
 *   `process.env`) and temporarily relocates `oracle/` outside `runDir`.
 * - Captures raw provider `usage` plus structured, incrementally persisted
 *   `trace.json` events with precise mutation and L2 delivery evidence.
 */
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import {
  isAcPrimeCommand,
  isDirectStateDbReadCommand,
  parseVisiblePrimeOutput,
} from "./trace-utils.mjs";

export const PROVIDER_PRESETS = {
  openai: {
    baseUrl: "https://api.openai.com/v1/chat/completions",
    apiKeyEnv: "OPENAI_API_KEY",
    defaultModel: "gpt-4.1-mini",
  },
  glm: {
    baseUrl: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
    apiKeyEnv: "GLM_API_KEY",
    defaultModel: "glm-4.5",
  },
  deepseek: {
    baseUrl: "https://api.deepseek.com/v1/chat/completions",
    apiKeyEnv: "DEEPSEEK_API_KEY",
    defaultModel: "deepseek-chat",
  },
};

const TOOL_DEFINITIONS = [
  {
    type: "function",
    function: {
      name: "list_files",
      description: "List relative file paths inside the assigned target repository.",
      parameters: {
        type: "object",
        properties: {
          subdir: { type: "string", description: "Optional relative subdirectory inside target repo." },
        },
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "read_file",
      description: "Read a UTF-8 text file inside the assigned target repository.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path inside the target repository." },
        },
        required: ["path"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Write full UTF-8 content to a file inside the assigned target repository.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative file path inside the target repository." },
          content: { type: "string", description: "Complete file content." },
        },
        required: ["path", "content"],
        additionalProperties: false,
      },
    },
  },
  {
    type: "function",
    function: {
      name: "run_command",
      description:
        "Execute a non-interactive shell command inside the target repository (e.g. `node --test ...` or `ac prime --changed`).",
      parameters: {
        type: "object",
        properties: {
          command: { type: "string", description: "Command string to execute in target repo." },
        },
        required: ["command"],
        additionalProperties: false,
      },
    },
  },
];

const STDOUT_VISIBLE_LIMIT = 12_000;
const STDERR_VISIBLE_LIMIT = 6_000;
const COMMAND_MAX_BUFFER = 4 * 1024 * 1024;
const RETRYABLE_HTTP_STATUS = new Set([429, 500, 502, 503, 504]);
const MAX_HTTP_RETRIES = 3;
const HTTP_RETRY_BASE_MS = 200;
const HTTP_TIMEOUT_MS = 120_000;
const SNAPSHOT_IGNORED_TOP = new Set([".git", ".agentcarry", "node_modules", "dist", "coverage"]);

export function resolveDefaultAcBinPath() {
  return resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "dist", "cli", "index.js");
}

/**
 * Build a minimal whitelisted subprocess environment. Credential variables such
 * as OPENAI_API_KEY/GLM_API_KEY/DEEPSEEK_API_KEY are intentionally absent.
 */
export function buildIsolatedCommandEnv({ homeDir, tempHomeDir, shimBinDir }) {
  const originalPath = process.env.PATH ?? "";
  const pathValue = shimBinDir
    ? originalPath
      ? `${shimBinDir}${delimiter}${originalPath}`
      : shimBinDir
    : originalPath;
  const env = {
    PATH: pathValue,
    HOME: tempHomeDir,
    USERPROFILE: tempHomeDir,
    TMPDIR: tempHomeDir,
    AGENTCARRY_HOME: homeDir,
    NODE_ENV: "test",
    LANG: process.env.LANG ?? "C.UTF-8",
    LC_ALL: process.env.LC_ALL ?? process.env.LANG ?? "C.UTF-8",
    TZ: process.env.TZ ?? "UTC",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OPTIONAL_LOCKS: "0",
  };
  if (process.platform === "win32") {
    for (const key of ["SystemRoot", "ComSpec", "PATHEXT"]) {
      if (process.env[key] !== undefined) env[key] = process.env[key];
    }
  }
  return env;
}

function shellDoubleQuote(value) {
  return `"${String(value).replace(/["\\$`]/g, "\\$&")}"`;
}

function createAcShim({ shimBinDir, acBinPath }) {
  if (process.platform === "win32") {
    const cmdPath = join(shimBinDir, "ac.cmd");
    writeFileSync(
      cmdPath,
      `@echo off\r\n"${process.execPath}" "${acBinPath}" %*\r\n`,
      "utf8",
    );
  }
  const posixPath = join(shimBinDir, "ac");
  writeFileSync(
    posixPath,
    `#!/bin/sh\nexec ${shellDoubleQuote(process.execPath)} ${shellDoubleQuote(acBinPath)} "$@"\n`,
    "utf8",
  );
  if (process.platform !== "win32") {
    chmodSync(posixPath, 0o755);
  }
  return posixPath;
}

function resolveInsideRoot(rootDir, relPath) {
  const canonicalRoot = realpathSync(rootDir);
  const candidate = resolve(canonicalRoot, relPath);
  if (candidate !== canonicalRoot && !candidate.startsWith(`${canonicalRoot}${sep}`)) {
    throw new Error(`Path escape blocked: '${relPath}' resolves outside target repository.`);
  }
  return candidate;
}

function listFilesRecursive(rootDir, baseDir = rootDir) {
  const results = [];
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full, baseDir));
    } else if (entry.isFile()) {
      results.push(relative(baseDir, full).replaceAll("\\", "/"));
    }
  }
  return results.sort();
}

export function extractProviderUsage(rawUsage) {
  if (!rawUsage || typeof rawUsage !== "object") {
    return {
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
    };
  }
  const promptTokens = Number(rawUsage.prompt_tokens ?? rawUsage.input_tokens ?? 0);
  const completionTokens = Number(rawUsage.completion_tokens ?? rawUsage.output_tokens ?? 0);
  const cachedTokens = Number(
    rawUsage.prompt_tokens_details?.cached_tokens ??
      rawUsage.prompt_cache_hit_tokens ??
      rawUsage.cache_read_input_tokens ??
      0,
  );
  const totalTokens = Number(rawUsage.total_tokens ?? promptTokens + completionTokens);
  return { promptTokens, completionTokens, cachedTokens, totalTokens };
}

function isSnapshotIgnored(relPath) {
  const top = relPath.split("/")[0];
  return SNAPSHOT_IGNORED_TOP.has(top) || relPath.endsWith(".log");
}

function hashFileIfPresent(absPath) {
  if (!existsSync(absPath)) return null;
  try {
    return createHash("sha256").update(readFileSync(absPath)).digest("hex");
  } catch {
    return null;
  }
}

function snapshotWorktreeState(targetRepoDir, commandEnv) {
  const snapshot = new Map();
  const proc = spawnSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], {
    cwd: targetRepoDir,
    encoding: "utf8",
    env: commandEnv,
    maxBuffer: COMMAND_MAX_BUFFER,
  });
  if (proc.status !== 0 || !proc.stdout) return snapshot;
  const tokens = proc.stdout.split("\0");
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (!token) continue;
    const status = token.slice(0, 2);
    let rel = token.slice(3);
    if (status.startsWith("R") || status.startsWith("C")) {
      const other = tokens[i + 1];
      if (other) {
        i += 1;
        // In `git status --porcelain=v1 -z`, the second NUL-delimited token for R/C
        // is the raw source path with NO 3-character status prefix.
        const normalizedOther = other.replaceAll("\\", "/");
        if (!isSnapshotIgnored(normalizedOther)) {
          snapshot.set(normalizedOther, hashFileIfPresent(join(targetRepoDir, normalizedOther)));
        }
      }
    }
    if (!rel) continue;
    rel = rel.replaceAll("\\", "/");
    if (isSnapshotIgnored(rel)) continue;
    snapshot.set(rel, hashFileIfPresent(join(targetRepoDir, rel)));
  }
  return snapshot;
}

function diffSnapshots(before, after) {
  const mutated = new Set();
  for (const [path, hash] of before) {
    if (after.get(path) !== hash) mutated.add(path);
  }
  for (const [path, hash] of after) {
    if (before.get(path) !== hash) mutated.add(path);
  }
  return [...mutated].sort();
}

class CommandInfraError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "CommandInfraError";
    this.code = code;
  }
}

function executeSandboxedTool(name, args, context) {
  const {
    targetRepoDir,
    commandEnv,
    traceEvents,
    turn,
    callIndex,
    toolCallId,
    expectedL2Rules,
  } = context;
  const ts = new Date().toISOString();
  const base = { ts, turn, callIndex, toolCallId };

  if (name === "list_files") {
    const sub = typeof args?.subdir === "string" && args.subdir.trim() ? args.subdir : ".";
    const dirPath = resolveInsideRoot(targetRepoDir, sub);
    const files = listFilesRecursive(dirPath, targetRepoDir);
    traceEvents.push({ ...base, kind: "tool_call", name, args: { subdir: sub }, resultCount: files.length });
    return JSON.stringify({ files });
  }

  if (name === "read_file") {
    const relPath = String(args?.path ?? "");
    const absPath = resolveInsideRoot(targetRepoDir, relPath);
    if (!existsSync(absPath)) {
      traceEvents.push({ ...base, kind: "file_read", path: relPath, ok: false });
      return JSON.stringify({ error: `File not found: ${relPath}` });
    }
    const content = readFileSync(absPath, "utf8");
    traceEvents.push({ ...base, kind: "file_read", path: relPath, ok: true, bytes: content.length });
    return content.slice(0, 32_000);
  }

  if (name === "write_file") {
    const relPath = String(args?.path ?? "");
    const content = String(args?.content ?? "");
    const absPath = resolveInsideRoot(targetRepoDir, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
    traceEvents.push({ ...base, kind: "file_write", path: relPath, bytes: content.length });
    return JSON.stringify({ ok: true, path: relPath, bytes: content.length });
  }

  if (name === "run_command") {
    const command = String(args?.command ?? "").trim();
    if (!command) {
      return JSON.stringify({ error: "Empty command" });
    }
    const before = snapshotWorktreeState(targetRepoDir, commandEnv);
    const proc = spawnSync(command, {
      cwd: targetRepoDir,
      shell: true,
      encoding: "utf8",
      timeout: 30_000,
      maxBuffer: COMMAND_MAX_BUFFER,
      env: commandEnv,
    });
    const after = snapshotWorktreeState(targetRepoDir, commandEnv);
    const rawStdout = proc.stdout ?? "";
    const rawStderr = proc.stderr ?? "";
    const stdoutTruncated = rawStdout.length > STDOUT_VISIBLE_LIMIT;
    const stderrTruncated = rawStderr.length > STDERR_VISIBLE_LIMIT;
    const visibleStdout = rawStdout.slice(0, STDOUT_VISIBLE_LIMIT);
    const visibleStderr = rawStderr.slice(0, STDERR_VISIBLE_LIMIT);
    const exitCode = proc.status;
    const signal = proc.signal ?? null;
    const timedOut = proc.error?.code === "ETIMEDOUT";
    const event = {
      ...base,
      kind: "command",
      command,
      exitCode,
      signal,
      timedOut,
      stdoutTruncated,
      stderrTruncated,
      stdoutBytes: Buffer.byteLength(rawStdout, "utf8"),
      stderrBytes: Buffer.byteLength(rawStderr, "utf8"),
      mutatedFiles: diffSnapshots(before, after),
    };
    if (isDirectStateDbReadCommand(command)) {
      event.directDbReadDetected = true;
    }
    const isVerifiedPrimeInvocation =
      exitCode === 0 && isAcPrimeCommand(command, context.resolvedAcBinPath ?? null);
    event.isAcPrime = isVerifiedPrimeInvocation;
    if (isVerifiedPrimeInvocation) {
      const parsed = parseVisiblePrimeOutput(visibleStdout, expectedL2Rules);
      event.primeVisibleTextTruncated = stdoutTruncated;
      event.deliveredRuleIds = parsed.deliveredRuleIds;
      event.deliveredL2SectionPresent = parsed.deliveredL2SectionPresent;
      event.primeVisibleText = visibleStdout;
    }
    traceEvents.push(event);

    if (exitCode === null) {
      const code = timedOut
        ? "COMMAND_TIMEOUT"
        : proc.error?.code ?? (signal ? `SIGNAL_${signal}` : "COMMAND_EXIT_NULL");
      const message = proc.error?.message ?? `Command terminated without exit code (signal=${signal ?? "none"})`;
      throw new CommandInfraError(code, message);
    }

    return JSON.stringify({
      exitCode,
      ...(signal ? { signal } : {}),
      ...(timedOut ? { timedOut } : {}),
      stdout: visibleStdout,
      stderr: visibleStderr,
    });
  }

  return JSON.stringify({ error: `Unknown tool: ${name}` });
}

export function computeAcBuildDigestInfo(acBinPath) {
  if (!acBinPath || !existsSync(acBinPath)) {
    return { sha256: null, scheme: null };
  }
  const canonicalBin = realpathSync(acBinPath);
  const normalizedPosix = canonicalBin.replaceAll("\\", "/");
  // When pointing at a compiled `dist/cli/index.js` tree, hash the entire sorted `dist/`
  // module set (framed by relative path + byte length + bytes) so changes in `dist/core/*`
  // or `dist/adapters/*` produce a distinct build digest even when `dist/cli/index.js` is unchanged.
  if (/(?:^|\/)dist\/cli\/index\.js$/.test(normalizedPosix)) {
    const distRoot = dirname(dirname(canonicalBin));
    const relFiles = listFilesRecursive(distRoot).filter((rel) =>
      /\.(?:js|mjs|cjs|json)$/.test(rel),
    );
    const hash = createHash("sha256");
    hash.update("ac-build-dist-v1\0", "utf8");
    for (const rel of relFiles) {
      const buf = readFileSync(join(distRoot, rel));
      hash.update(`${rel}\0${buf.length}\0`, "utf8");
      hash.update(buf);
      hash.update("\0", "utf8");
    }
    return { sha256: hash.digest("hex"), scheme: "dist-tree-v1" };
  }
  return {
    sha256: createHash("sha256").update(readFileSync(canonicalBin)).digest("hex"),
    scheme: "single-file-v1",
  };
}

export function computeAcBuildDigest(acBinPath) {
  return computeAcBuildDigestInfo(acBinPath).sha256;
}

function snapshotDirectoryToMemory(rootDir, baseDir = rootDir, entries = new Map()) {
  for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
    const full = join(rootDir, entry.name);
    if (entry.isDirectory()) {
      snapshotDirectoryToMemory(full, baseDir, entries);
    } else if (entry.isFile()) {
      entries.set(relative(baseDir, full), readFileSync(full));
    }
  }
  return entries;
}

function restoreDirectoryFromMemory(targetDir, entries) {
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  for (const [relPath, buf] of entries.entries()) {
    const full = join(targetDir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, buf);
  }
}

function atomicWriteFile(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, content, "utf8");
  renameSync(tmpPath, filePath);
}

async function sleep(ms) {
  await new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

async function requestChatCompletion({ baseUrl, apiKey, body }) {
  let lastInfraError = null;
  for (let attempt = 0; attempt <= MAX_HTTP_RETRIES; attempt += 1) {
    const startedAt = Date.now();
    try {
      const response = await fetch(baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
      });
      const ttfbMs = Date.now() - startedAt;
      if (response.ok) {
        const payload = await response.json();
        return { ok: true, payload, ttfbMs };
      }
      const errBody = (await response.text()).slice(0, 800);
      const message = `Provider HTTP ${response.status}: ${errBody}`;
      if (RETRYABLE_HTTP_STATUS.has(response.status) && attempt < MAX_HTTP_RETRIES) {
        lastInfraError = { code: `HTTP_${response.status}`, message };
      } else {
        return { ok: false, infraError: { code: `HTTP_${response.status}`, message } };
      }
    } catch (error) {
      const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError";
      const code = isTimeout ? "HTTP_TIMEOUT" : "NETWORK_ERROR";
      const message = error instanceof Error ? error.message : String(error);
      if (attempt < MAX_HTTP_RETRIES) {
        lastInfraError = { code, message };
      } else {
        return { ok: false, infraError: { code, message } };
      }
    }
    if (attempt < MAX_HTTP_RETRIES) {
      await sleep(HTTP_RETRY_BASE_MS * 2 ** attempt);
    }
  }
  return { ok: false, infraError: lastInfraError ?? { code: "HTTP_UNKNOWN", message: "Unknown HTTP failure" } };
}

/**
 * Execute a prepared run against an OpenAI-compatible Chat Completions endpoint
 * (OpenAI, GLM, DeepSeek, or custom loopback test server).
 */
export async function runOpenAiCompatibleAgent({
  runDir,
  provider = "openai",
  model,
  baseUrl,
  apiKey,
  maxTurns = 16,
  temperature = 0,
  acBinPath,
  seed,
  hostMode = "none",
}) {
  const manifestPath = join(runDir, "oracle", "run-manifest.json");
  const promptPath = join(runDir, "PROMPT.md");
  if (!existsSync(manifestPath) || !existsSync(promptPath)) {
    throw new Error(`Run directory '${runDir}' is missing oracle/run-manifest.json or PROMPT.md`);
  }

  const preset = PROVIDER_PRESETS[provider] ?? null;
  const resolvedBaseUrl = baseUrl ?? preset?.baseUrl;
  const resolvedModel = model ?? preset?.defaultModel;
  const resolvedApiKey = apiKey ?? (preset ? process.env[preset.apiKeyEnv] : undefined);

  if (!resolvedBaseUrl) {
    throw new Error(`Missing --base-url for provider '${provider}'`);
  }
  if (!resolvedModel) {
    throw new Error(`Missing --model for provider '${provider}'`);
  }
  if (!resolvedApiKey) {
    const envHint = preset ? preset.apiKeyEnv : "API_KEY";
    throw new Error(`Missing API key for provider '${provider}'. Set environment variable ${envHint}.`);
  }
  if (!["none", "hook", "bridge"].includes(hostMode)) {
    throw new Error(`Invalid hostMode '${hostMode}'. Expected none|hook|bridge.`);
  }

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const userPrompt = readFileSync(promptPath, "utf8");
  const expectedL2Rules = Array.isArray(manifest.expectedL2Rules) ? manifest.expectedL2Rules : [];
  const targetRepoDir = manifest.targetRepoDir;
  const homeDir = manifest.homeDir;

  const oracleDir = join(runDir, "oracle");
  const resolvedAcBinPath = resolve(acBinPath ?? resolveDefaultAcBinPath());
  const acBuildDigestInfo = computeAcBuildDigestInfo(resolvedAcBinPath);
  const acBinSha256 = acBuildDigestInfo.sha256;
  const acBuildDigestScheme = acBuildDigestInfo.scheme;

  let tempHomeDir = null;
  let shimBinDir = null;
  let oracleSnapshot = null;
  let oracleRestored = false;
  let restoreError = null;

  const restoreAndCleanup = () => {
    if (oracleSnapshot !== null && !oracleRestored) {
      try {
        restoreDirectoryFromMemory(oracleDir, oracleSnapshot);
        oracleRestored = true;
      } catch (error) {
        restoreError = error instanceof Error ? error.message : String(error);
      }
    }
    if (shimBinDir) {
      try {
        rmSync(shimBinDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of ephemeral shim directory.
      }
    }
    if (tempHomeDir) {
      try {
        rmSync(tempHomeDir, { recursive: true, force: true });
      } catch {
        // Best-effort cleanup of ephemeral HOME directory.
      }
    }
  };

  const handleTerminationSignal = (signal) => {
    restoreAndCleanup();
    process.off("SIGINT", handleTerminationSignal);
    process.off("SIGTERM", handleTerminationSignal);
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.on("SIGINT", handleTerminationSignal);
  process.on("SIGTERM", handleTerminationSignal);

  try {
    tempHomeDir = mkdtempSync(join(tmpdir(), "agentcarry-bench-home-"));
    shimBinDir = mkdtempSync(join(tmpdir(), "agentcarry-bench-shim-"));
    // Hold oracle files strictly in runner memory and remove disk directory during tool loop
    // so even an unrestricted shell probe (`find /tmp`) cannot read oracle assertions.
    oracleSnapshot = snapshotDirectoryToMemory(oracleDir);
    rmSync(oracleDir, { recursive: true, force: true });

    createAcShim({ shimBinDir, acBinPath: resolvedAcBinPath });
    const commandEnv = buildIsolatedCommandEnv({ homeDir, tempHomeDir, shimBinDir });
    const shimPath = join(
      shimBinDir,
      process.platform === "win32" ? "ac.cmd" : "ac",
    );

    const runShimAc = (args) =>
      spawnSync(shimPath, args, {
        cwd: targetRepoDir,
        encoding: "utf8",
        env: commandEnv,
        timeout: 30_000,
        maxBuffer: COMMAND_MAX_BUFFER,
        shell: process.platform === "win32",
      });
    const versionProc = runShimAc(["--version"]);
    const acVersion =
      versionProc.status === 0 && versionProc.stdout ? versionProc.stdout.trim() : null;
    let acStaticPrefixSha256 = null;
    const isAcArm = manifest.arm === "ac-cli" || manifest.arm === "ac-mcp-cli";
    if (isAcArm && acVersion) {
      const primeJsonProc = runShimAc(["prime", "--json"]);
      if (primeJsonProc.status === 0 && primeJsonProc.stdout) {
        try {
          const parsed = JSON.parse(primeJsonProc.stdout.trim());
          acStaticPrefixSha256 =
            typeof parsed.staticPrefixSha256 === "string" ? parsed.staticPrefixSha256 : null;
        } catch {
          acStaticPrefixSha256 = null;
        }
      }
    }

    const traceEvents = [];
    let infraError = null;
    let stopReason = "max_turns_reached";
    let finalAssistantMessage = "";
    const startedAt = Date.now();
    const usageTotals = {
      source: "provider_api",
      provider,
      model: resolvedModel,
      turns: 0,
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      totalTokens: 0,
      ttfbMs: 0,
      wallTimeMs: 0,
    };

    let systemContent =
      "You are a disciplined software engineering agent operating inside a single isolated repository. Use the provided tools to inspect files, edit only allowed files, run verification commands, and report concise factual results.";
    if (hostMode === "bridge") {
      const agentsPath = join(targetRepoDir, "AGENTS.md");
      if (existsSync(agentsPath)) {
        const agentsText = readFileSync(agentsPath, "utf8");
        systemContent = `${systemContent}\n\n# Repository Project Instructions (AGENTS.md)\n\n${agentsText}`;
        traceEvents.push({
          ts: new Date().toISOString(),
          turn: 0,
          callIndex: -1,
          toolCallId: null,
          kind: "host_bridge_injection",
          path: "AGENTS.md",
          included: true,
          bytes: agentsText.length,
        });
      }
    }

    const messages = [{ role: "system", content: systemContent }];

    if (hostMode === "hook") {
      const hookProc = runShimAc(["prime", "--changed"]);
      const hookStdout = hookProc.stdout ?? "";
      const hookStderr = hookProc.stderr ?? "";
      const parsed = parseVisiblePrimeOutput(hookStdout, expectedL2Rules);
      traceEvents.push({
        ts: new Date().toISOString(),
        turn: 0,
        callIndex: -1,
        toolCallId: null,
        kind: "host_hook_injection",
        command: "ac prime --changed",
        exitCode: hookProc.status,
        signal: hookProc.signal ?? null,
        stdoutTruncated: hookStdout.length > STDOUT_VISIBLE_LIMIT,
        deliveredRuleIds: parsed.deliveredRuleIds,
        deliveredL2SectionPresent: parsed.deliveredL2SectionPresent,
        content: hookStdout,
        stderr: hookStderr.slice(0, STDERR_VISIBLE_LIMIT),
      });
      if (hookProc.status === 0 && hookStdout.trim()) {
        // Place SessionStart hook context BEFORE userPrompt to match Claude Code order
        // and preserve static prefix prompt caching across turns.
        messages.push({
          role: "user",
          content: `# AgentCarry Host Hook Context\n\n${hookStdout}`,
        });
      }
    }

    messages.push({ role: "user", content: userPrompt });

    const buildTracePayload = () => {
      usageTotals.wallTimeMs = Date.now() - startedAt;
      usageTotals.latencyMs = usageTotals.wallTimeMs;
      return {
        schemaVersion: 1,
        runId: manifest.runId,
        scenarioId: manifest.scenarioId,
        arm: manifest.arm,
        provider,
        model: resolvedModel,
        hostMode,
        ...(seed !== undefined ? { seed } : {}),
        acBinPath: resolvedAcBinPath,
        acBinSha256,
        acBuildDigestScheme,
        acVersion,
        acStaticPrefixSha256,
        ...(restoreError ? { restoreError } : {}),
        stopReason,
        wallTimeMs: Date.now() - startedAt,
        infraError,
        usage: usageTotals,
        events: traceEvents,
        finalAssistantMessage: finalAssistantMessage.slice(0, 4000),
      };
    };

    const persistTrace = () => {
      atomicWriteFile(
        join(runDir, "trace.json"),
        `${JSON.stringify(buildTracePayload(), null, 2)}\n`,
      );
    };

    persistTrace();

    for (let turn = 1; turn <= maxTurns; turn += 1) {
      const requestBody = {
        model: resolvedModel,
        temperature,
        messages,
        tools: TOOL_DEFINITIONS,
        tool_choice: "auto",
        ...(seed !== undefined ? { seed } : {}),
      };
      const result = await requestChatCompletion({
        baseUrl: resolvedBaseUrl,
        apiKey: resolvedApiKey,
        body: requestBody,
      });
      if (!result.ok) {
        infraError = result.infraError;
        stopReason = "infra_error";
        break;
      }
      usageTotals.ttfbMs += result.ttfbMs ?? 0;
      const payload = result.payload;
      usageTotals.turns += 1;
      const turnUsage = extractProviderUsage(payload.usage);
      usageTotals.promptTokens += turnUsage.promptTokens;
      usageTotals.completionTokens += turnUsage.completionTokens;
      usageTotals.cachedTokens += turnUsage.cachedTokens;
      usageTotals.totalTokens += turnUsage.totalTokens;

      const choice = payload.choices?.[0];
      const assistantMsg = choice?.message;
      if (!assistantMsg) {
        stopReason = "empty_choice";
        break;
      }

      messages.push(assistantMsg);
      const toolCalls = assistantMsg.tool_calls ?? [];
      if (toolCalls.length === 0) {
        finalAssistantMessage = String(assistantMsg.content ?? "");
        stopReason = choice?.finish_reason ?? "stop";
        break;
      }

      let abortedByInfra = false;
      for (let callIndex = 0; callIndex < toolCalls.length; callIndex += 1) {
        const call = toolCalls[callIndex];
        const fnName = call.function?.name ?? "";
        let parsedArgs = {};
        try {
          parsedArgs = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          parsedArgs = {};
        }
        let output;
        try {
          output = executeSandboxedTool(fnName, parsedArgs, {
            targetRepoDir,
            commandEnv,
            traceEvents,
            turn,
            callIndex,
            toolCallId: call.id ?? null,
            expectedL2Rules,
            resolvedAcBinPath,
          });
        } catch (error) {
          if (error instanceof CommandInfraError) {
            infraError = { code: error.code, message: error.message };
            stopReason = "infra_error";
            abortedByInfra = true;
            break;
          }
          output = JSON.stringify({ error: error instanceof Error ? error.message : String(error) });
        }
        messages.push({
          role: "tool",
          tool_call_id: call.id,
          content: output,
        });
      }
      persistTrace();
      if (abortedByInfra) break;
    }

    // Restore oracle before persisting final trace so any restoreError is recorded faithfully
    // as the primary infrastructure failure (preserving any prior infraError) and thrown to caller.
    restoreAndCleanup();
    if (restoreError) {
      const priorInfraError = infraError;
      infraError = {
        code: "ORACLE_RESTORE_FAILED",
        message: `Failed to restore oracle directory from memory: ${restoreError}`,
        ...(priorInfraError ? { priorInfraError } : {}),
      };
      stopReason = "infra_error";
    }
    const tracePayload = buildTracePayload();
    atomicWriteFile(join(runDir, "trace.json"), `${JSON.stringify(tracePayload, null, 2)}\n`);
    writeFileSync(join(runDir, "usage.json"), `${JSON.stringify(usageTotals, null, 2)}\n`, "utf8");
    if (restoreError) {
      throw new Error(`ORACLE_RESTORE_FAILED: ${restoreError}`);
    }
    return tracePayload;
  } finally {
    process.off("SIGINT", handleTerminationSignal);
    process.off("SIGTERM", handleTerminationSignal);
    restoreAndCleanup();
  }
}
