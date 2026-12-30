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
import {
  BudgetController,
  computeUsageUsd,
  DEFAULT_MAX_TOKENS,
  LoopGuardTracker,
  roundUsd,
} from "./circuit-breakers.mjs";

export {
  BudgetController,
  computeUsageUsd,
  DEFAULT_MAX_TOKENS,
  LoopGuardTracker,
} from "./circuit-breakers.mjs";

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
    defaultModel: "deepseek-flash",
  },
  kimi: {
    baseUrl: "https://api.moonshot.cn/v1/chat/completions",
    apiKeyEnv: "MOONSHOT_API_KEY",
    apiKeyFallbackEnvs: ["KIMI_API_KEY"],
    defaultModel: "kimi-k3.2-flash",
    // Kimi K3.2 Flash runs with reasoning permanently enabled; omit temperature by default.
    defaultTemperature: null,
  },
};

function resolvePresetApiKey(preset) {
  if (!preset) {
    return process.env.API_KEY ?? process.env.CUSTOM_API_KEY;
  }
  if (process.env[preset.apiKeyEnv]) {
    return process.env[preset.apiKeyEnv];
  }
  for (const fallbackEnv of preset.apiKeyFallbackEnvs ?? []) {
    if (process.env[fallbackEnv]) {
      return process.env[fallbackEnv];
    }
  }
  return undefined;
}

function formatPresetApiKeyHint(preset) {
  if (!preset) {
    return "API_KEY (or CUSTOM_API_KEY)";
  }
  const fallbacks = preset.apiKeyFallbackEnvs ?? [];
  return fallbacks.length > 0
    ? `${preset.apiKeyEnv} (or ${fallbacks.join(" / ")})`
    : preset.apiKeyEnv;
}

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

export function createAcShim({ shimBinDir, acBinPath }) {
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

function toFiniteNonNegNumber(value) {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

export function extractProviderUsage(rawUsage) {
  if (!rawUsage || typeof rawUsage !== "object") {
    return {
      promptTokens: 0,
      completionTokens: 0,
      cachedTokens: 0,
      cacheCreationTokens: 0,
      uncachedNonCreationInputTokens: 0,
      cacheMissTokens: null,
      totalTokens: 0,
      cacheField: null,
      cacheTelemetryStatus: "provider_omitted",
    };
  }

  const openaiCached = toFiniteNonNegNumber(rawUsage.prompt_tokens_details?.cached_tokens);
  const responsesCached = toFiniteNonNegNumber(rawUsage.input_tokens_details?.cached_tokens);
  const codexCached = toFiniteNonNegNumber(rawUsage.cached_input_tokens);
  const deepseekCached = toFiniteNonNegNumber(rawUsage.prompt_cache_hit_tokens);
  const anthropicCached = toFiniteNonNegNumber(rawUsage.cache_read_input_tokens);
  const geminiSnakeCached = toFiniteNonNegNumber(rawUsage.cached_content_token_count);
  const geminiCamelCached = toFiniteNonNegNumber(rawUsage.cachedContentTokenCount);
  const cacheCreationTokens = toFiniteNonNegNumber(rawUsage.cache_creation_input_tokens) ?? 0;

  // Anthropic Messages API counts only uncached non-creation input in `input_tokens`;
  // total prompt input is `input_tokens + cache_read_input_tokens + cache_creation_input_tokens`.
  const isAnthropicShape =
    rawUsage.prompt_tokens === undefined &&
    rawUsage.promptTokenCount === undefined &&
    rawUsage.input_tokens !== undefined &&
    (anthropicCached !== null || rawUsage.cache_creation_input_tokens !== undefined);

  const rawInputTokens =
    toFiniteNonNegNumber(
      rawUsage.prompt_tokens ?? rawUsage.input_tokens ?? rawUsage.promptTokenCount,
    ) ?? 0;
  const promptTokens = isAnthropicShape
    ? rawInputTokens + (anthropicCached ?? 0) + cacheCreationTokens
    : rawInputTokens;
  const completionTokens =
    toFiniteNonNegNumber(
      rawUsage.completion_tokens ?? rawUsage.output_tokens ?? rawUsage.candidatesTokenCount,
    ) ?? 0;

  let cachedTokens = null;
  let cacheField = null;
  if (openaiCached !== null) {
    cachedTokens = openaiCached;
    cacheField = "prompt_tokens_details.cached_tokens";
  } else if (responsesCached !== null) {
    cachedTokens = responsesCached;
    cacheField = "input_tokens_details.cached_tokens";
  } else if (codexCached !== null) {
    cachedTokens = codexCached;
    cacheField = "cached_input_tokens";
  } else if (deepseekCached !== null) {
    cachedTokens = deepseekCached;
    cacheField = "prompt_cache_hit_tokens";
  } else if (anthropicCached !== null) {
    cachedTokens = anthropicCached;
    cacheField = "cache_read_input_tokens";
  } else if (geminiSnakeCached !== null) {
    cachedTokens = geminiSnakeCached;
    cacheField = "cached_content_token_count";
  } else if (geminiCamelCached !== null) {
    cachedTokens = geminiCamelCached;
    cacheField = "cachedContentTokenCount";
  }

  const explicitMiss = toFiniteNonNegNumber(rawUsage.prompt_cache_miss_tokens);
  const cacheTelemetryStatus = cacheField !== null ? "reported" : "provider_omitted";
  const resolvedCached = cachedTokens ?? 0;
  const cacheMissTokens =
    explicitMiss !== null
      ? explicitMiss
      : cacheTelemetryStatus === "reported"
        ? isAnthropicShape
          ? rawInputTokens + cacheCreationTokens
          : Math.max(0, promptTokens - resolvedCached)
        : null;
  const uncachedNonCreationInputTokens = isAnthropicShape
    ? rawInputTokens
    : Math.max(0, promptTokens - resolvedCached - cacheCreationTokens);
  const totalTokens =
    toFiniteNonNegNumber(rawUsage.total_tokens ?? rawUsage.totalTokenCount) ??
    promptTokens + completionTokens;

  return {
    promptTokens,
    completionTokens,
    cachedTokens: resolvedCached,
    cacheCreationTokens,
    uncachedNonCreationInputTokens,
    cacheMissTokens,
    totalTokens,
    cacheField,
    cacheTelemetryStatus,
  };
}

export function summarizePromptCacheTurns(turnUsageList) {
  const turns = Array.isArray(turnUsageList) ? turnUsageList : [];
  let reportedTurns = 0;
  let reportedPromptTokens = 0;
  let reportedCachedTokens = 0;
  let totalCacheCreationTokens = 0;
  let warmTurns = 0;
  let warmReportedTurns = 0;
  let warmPromptTokens = 0;
  let warmCachedTokens = 0;
  const fields = new Set();

  for (let i = 0; i < turns.length; i += 1) {
    const t = turns[i];
    if (!t || typeof t !== "object") continue;
    const isWarm = (typeof t.turn === "number" ? t.turn : i + 1) >= 2;
    if (isWarm) warmTurns += 1;
    totalCacheCreationTokens += Number(t.cacheCreationTokens ?? 0);
    if (t.cacheField) fields.add(String(t.cacheField));
    if (t.cacheTelemetryStatus === "reported") {
      reportedTurns += 1;
      const pt = Number(t.promptTokens ?? 0);
      const ct = Number(t.cachedTokens ?? 0);
      reportedPromptTokens += pt;
      reportedCachedTokens += ct;
      if (isWarm) {
        warmReportedTurns += 1;
        warmPromptTokens += pt;
        warmCachedTokens += ct;
      }
    }
  }

  const cacheTelemetryStatus =
    turns.length === 0 || reportedTurns === 0
      ? "provider_omitted"
      : reportedTurns === turns.length
        ? "reported"
        : "partial";
  const cacheHitRatePct =
    reportedTurns > 0 && reportedPromptTokens > 0
      ? Number(((reportedCachedTokens / reportedPromptTokens) * 100).toFixed(1))
      : null;
  const warmTurnCacheHitRatePct =
    warmReportedTurns > 0 && warmPromptTokens > 0
      ? Number(((warmCachedTokens / warmPromptTokens) * 100).toFixed(1))
      : null;

  return {
    cacheTelemetryStatus,
    cacheFields: [...fields].sort(),
    cacheReportedTurns: reportedTurns,
    cacheCreationTokens: totalCacheCreationTokens,
    cacheHitRatePct,
    warmTurns,
    warmReportedTurns,
    warmPromptTokens,
    warmCachedTokens,
    warmTurnCacheHitRatePct,
  };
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
    const MAX_LIST_FILES = 200;
    const truncated = files.length > MAX_LIST_FILES;
    const shownFiles = truncated ? files.slice(0, MAX_LIST_FILES) : files;
    traceEvents.push({
      ...base,
      kind: "tool_call",
      name,
      args: { subdir: sub },
      resultCount: files.length,
      shownCount: shownFiles.length,
      truncated,
    });
    return JSON.stringify(
      truncated
        ? {
            files: shownFiles,
            totalFiles: files.length,
            truncated: true,
            note: `Showing first ${MAX_LIST_FILES} of ${files.length} files. Pass subdir (e.g. "lib/shared", "docs", "tests") to inspect a specific directory.`,
          }
        : { files: shownFiles },
    );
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

export function snapshotDirectoryToMemory(rootDir, baseDir = rootDir, entries = new Map()) {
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

export function restoreDirectoryFromMemory(targetDir, entries) {
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  for (const [relPath, buf] of entries.entries()) {
    const full = join(targetDir, relPath);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, buf);
  }
}

export function atomicWriteFile(filePath, content) {
  const tmpPath = `${filePath}.${process.pid}.tmp`;
  writeFileSync(tmpPath, content, "utf8");
  renameSync(tmpPath, filePath);
}

async function sleep(ms) {
  await new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function redactSecretText(text, secret) {
  const raw = String(text ?? "");
  if (!secret || typeof secret !== "string") return raw;
  return raw.split(secret).join("[REDACTED]");
}

function truncateRedactedErrorSnippet(fullText, secret, maxLen = 800) {
  const raw = String(fullText ?? "");
  const redacted = redactSecretText(raw, secret);
  const marker = "[REDACTED]";
  const hadSecret = redacted !== raw;
  if (redacted.length <= maxLen) return redacted;
  let end = maxLen;
  // Never slice an emitted `[REDACTED]` marker in half across the maxLen boundary.
  const searchStart = Math.max(0, maxLen - marker.length + 1);
  const splitIdx = redacted.indexOf(marker, searchStart);
  if (splitIdx !== -1 && splitIdx < maxLen) {
    end = splitIdx + marker.length;
  }
  let snippet = redacted.slice(0, end);
  // If a secret occurred past the truncation boundary, keep the redaction signal explicit.
  if (hadSecret && !snippet.includes(marker)) {
    snippet = `${snippet} ...${marker}`;
  }
  return snippet;
}

const MAX_HTTP_ERROR_BODY_BASE_BYTES = 256 * 1024;

async function readBoundedResponseText(response, maxBytes) {
  if (!response.body || typeof response.body.getReader !== "function") {
    return (await response.text()).slice(0, maxBytes);
  }
  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  let reachedEof = false;
  try {
    while (totalBytes < maxBytes) {
      const { value, done } = await reader.read();
      if (done) {
        reachedEof = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      const remaining = maxBytes - totalBytes;
      if (value.byteLength <= remaining) {
        chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
        totalBytes += value.byteLength;
      } else {
        chunks.push(Buffer.from(value.buffer, value.byteOffset, remaining));
        totalBytes += remaining;
        break;
      }
    }
  } finally {
    // Cancel whenever we stopped before EOF — including exact maxBytes boundary hits — so
    // the underlying fetch stream does not drain an unbounded error body in the background.
    if (!reachedEof) {
      await reader.cancel().catch(() => {});
    }
    try {
      reader.releaseLock();
    } catch {
      // Ignore already-released reader locks.
    }
  }
  return Buffer.concat(chunks, totalBytes).toString("utf8");
}

async function requestChatCompletion({
  baseUrl,
  apiKey,
  body,
  budgetController = null,
  turn = 0,
  maxTokens = DEFAULT_MAX_TOKENS,
  httpTimeoutMs = HTTP_TIMEOUT_MS,
  maxHttpRetries = MAX_HTTP_RETRIES,
  httpRetryBaseMs = HTTP_RETRY_BASE_MS,
}) {
  let lastInfraError = null;
  for (let attempt = 0; attempt <= maxHttpRetries; attempt += 1) {
    let reservation = null;
    if (budgetController) {
      reservation = budgetController.reserveAttempt({
        turn,
        attempt,
        body,
        maxTokens,
      });
      if (!reservation.allowed) {
        return {
          ok: false,
          budgetExceeded: {
            code: reservation.code,
            message: reservation.message,
            estimate: reservation.estimate,
            attempt,
          },
        };
      }
    }

    const startedAt = Date.now();
    try {
      const response = await fetch(baseUrl, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(httpTimeoutMs),
      });
      const ttfbMs = Date.now() - startedAt;
      if (response.ok) {
        const payload = await response.json();
        const hasUsage = Boolean(payload?.usage && typeof payload.usage === "object");
        const turnUsage = extractProviderUsage(payload?.usage);
        let turnCost = null;
        if (budgetController && reservation) {
          if (hasUsage) {
            turnCost = budgetController.settleAttempt(reservation.record, turnUsage);
          } else {
            budgetController.retainAmbiguousHold(reservation.record, "HTTP_200_MISSING_USAGE");
          }
        }
        return { ok: true, payload, ttfbMs, turnUsage, turnCost };
      }
      // Cap error-body buffering while guaranteeing any key starting in the 800-char snippet is read in full.
      const keyBytes = typeof apiKey === "string" ? Buffer.byteLength(apiKey, "utf8") : 0;
      const maxErrBytes = Math.max(MAX_HTTP_ERROR_BODY_BASE_BYTES, keyBytes * 4 + 8192);
      const boundedErrText = await readBoundedResponseText(response, maxErrBytes);
      const errBody = truncateRedactedErrorSnippet(boundedErrText, apiKey, 800);
      const message = `Provider HTTP ${response.status}: ${errBody}`;
      if (budgetController && reservation) {
        budgetController.retainAmbiguousHold(reservation.record, `HTTP_${response.status}`);
      }
      if (RETRYABLE_HTTP_STATUS.has(response.status) && attempt < maxHttpRetries) {
        lastInfraError = { code: `HTTP_${response.status}`, message };
      } else {
        return { ok: false, infraError: { code: `HTTP_${response.status}`, message } };
      }
    } catch (error) {
      const isTimeout = error?.name === "TimeoutError" || error?.name === "AbortError";
      const code = isTimeout ? "HTTP_TIMEOUT" : "NETWORK_ERROR";
      const message = truncateRedactedErrorSnippet(
        error instanceof Error ? error.message : String(error),
        apiKey,
        800,
      );
      if (budgetController && reservation) {
        budgetController.retainAmbiguousHold(reservation.record, code);
      }
      if (attempt < maxHttpRetries) {
        lastInfraError = { code, message };
      } else {
        return { ok: false, infraError: { code, message } };
      }
    }
    if (attempt < maxHttpRetries) {
      await sleep(httpRetryBaseMs * 2 ** attempt);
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
  maxTokens = DEFAULT_MAX_TOKENS,
  temperature = undefined,
  acBinPath,
  seed,
  hostMode = "none",
  perRunTokenCap = null,
  perRunUsdCap = null,
  pricing = null,
  ledgerPath = null,
  ledgerStopUsd = null,
  loopGuard = undefined,
  httpTimeoutMs = HTTP_TIMEOUT_MS,
  maxHttpRetries = MAX_HTTP_RETRIES,
  httpRetryBaseMs = HTTP_RETRY_BASE_MS,
}) {
  const manifestPath = join(runDir, "oracle", "run-manifest.json");
  const promptPath = join(runDir, "PROMPT.md");
  if (!existsSync(manifestPath) || !existsSync(promptPath)) {
    throw new Error(`Run directory '${runDir}' is missing oracle/run-manifest.json or PROMPT.md`);
  }

  const preset = PROVIDER_PRESETS[provider] ?? null;
  const resolvedBaseUrl = baseUrl ?? preset?.baseUrl;
  const resolvedModel = model ?? preset?.defaultModel;
  const resolvedApiKey = apiKey ?? resolvePresetApiKey(preset);
  const resolvedTemperature =
    temperature !== undefined
      ? temperature
      : preset && Object.prototype.hasOwnProperty.call(preset, "defaultTemperature")
        ? preset.defaultTemperature
        : 0;

  if (!resolvedBaseUrl) {
    throw new Error(`Missing --base-url for provider '${provider}'`);
  }
  if (!resolvedModel) {
    throw new Error(`Missing --model for provider '${provider}'`);
  }
  if (!resolvedApiKey) {
    throw new Error(
      `Missing API key for provider '${provider}'. Set environment variable ${formatPresetApiKeyHint(preset)}.`,
    );
  }
  if (!["none", "hook", "bridge"].includes(hostMode)) {
    throw new Error(`Invalid hostMode '${hostMode}'. Expected none|hook|bridge.`);
  }

  if (
    maxTokens !== null &&
    maxTokens !== undefined &&
    (!Number.isInteger(maxTokens) || maxTokens < 1)
  ) {
    throw new Error(`Invalid maxTokens '${String(maxTokens)}'. Expected positive integer or null.`);
  }
  const resolvedMaxTokens = maxTokens === null ? null : maxTokens;

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const userPrompt = readFileSync(promptPath, "utf8");
  const expectedL2Rules = Array.isArray(manifest.expectedL2Rules) ? manifest.expectedL2Rules : [];
  const targetRepoDir = manifest.targetRepoDir;
  const homeDir = manifest.homeDir;

  const hasBudgetConstraints =
    pricing !== null ||
    perRunTokenCap !== null ||
    perRunUsdCap !== null ||
    ledgerPath !== null ||
    ledgerStopUsd !== null;
  const budgetController = hasBudgetConstraints
    ? new BudgetController({
        runId: manifest.runId,
        pricing,
        perRunTokenCap,
        perRunUsdCap,
        ledgerPath,
        ledgerStopUsd,
      })
    : null;
  const loopGuardTracker = new LoopGuardTracker(loopGuard);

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
    if (budgetController) {
      budgetController.releaseLock();
    }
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
    let budgetExceeded = null;
    let loopGuardTrigger = null;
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
      cacheCreationTokens: 0,
      uncachedNonCreationInputTokens: 0,
      totalTokens: 0,
      costUsd: pricing ? 0 : null,
      ttfbMs: 0,
      wallTimeMs: 0,
      cacheTelemetryStatus: "provider_omitted",
      cacheFields: [],
      cacheHitRatePct: null,
      warmTurns: 0,
      warmPromptTokens: 0,
      warmCachedTokens: 0,
      warmTurnCacheHitRatePct: null,
      turnUsage: [],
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

    const session1PromptPath = join(runDir, "PROMPT_SESSION1.md");
    const session2PromptPath = join(runDir, "PROMPT_SESSION2.md");
    const sessionPrompts =
      manifest.sessions === 2 && existsSync(session1PromptPath) && existsSync(session2PromptPath)
        ? [readFileSync(session1PromptPath, "utf8"), readFileSync(session2PromptPath, "utf8")]
        : [userPrompt];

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
        sessionCount: sessionPrompts.length,
        ...(seed !== undefined ? { seed } : {}),
        acBinPath: resolvedAcBinPath,
        acBinSha256,
        acBuildDigestScheme,
        acVersion,
        acStaticPrefixSha256,
        ...(restoreError ? { restoreError } : {}),
        ...(budgetExceeded ? { budgetExceeded } : {}),
        ...(loopGuardTrigger ? { loopGuardTrigger } : {}),
        ...(budgetController ? { budget: budgetController.getSummary() } : {}),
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

    let globalTurn = 0;
    for (let sessionIndex = 1; sessionIndex <= sessionPrompts.length; sessionIndex += 1) {
      const sessionLoopGuard = sessionIndex === 1 ? loopGuardTracker : new LoopGuardTracker(loopGuard);
      const messages = [{ role: "system", content: systemContent }];

      if (hostMode === "hook") {
        const hookProc = runShimAc(["prime", "--changed"]);
        const hookStdout = hookProc.stdout ?? "";
        const hookStderr = hookProc.stderr ?? "";
        const parsed = parseVisiblePrimeOutput(hookStdout, expectedL2Rules);
        traceEvents.push({
          ts: new Date().toISOString(),
          session: sessionIndex,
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
          messages.push({
            role: "user",
            content: `# AgentCarry Host Hook Context\n\n${hookStdout}`,
          });
        }
      }

      messages.push({ role: "user", content: sessionPrompts[sessionIndex - 1] });
      stopReason = "max_turns_reached";

      let abortedChain = false;
      for (let sessionTurn = 1; sessionTurn <= maxTurns; sessionTurn += 1) {
        globalTurn += 1;
        const turn = globalTurn;
        const requestBody = {
          model: resolvedModel,
          ...(resolvedTemperature !== null ? { temperature: resolvedTemperature } : {}),
          messages,
          tools: TOOL_DEFINITIONS,
          tool_choice: "auto",
          ...(resolvedMaxTokens !== null ? { max_tokens: resolvedMaxTokens } : {}),
          ...(seed !== undefined ? { seed } : {}),
        };
        const result = await requestChatCompletion({
          baseUrl: resolvedBaseUrl,
          apiKey: resolvedApiKey,
          body: requestBody,
          budgetController,
          turn,
          maxTokens: resolvedMaxTokens,
          httpTimeoutMs,
          maxHttpRetries,
          httpRetryBaseMs,
        });
        if (!result.ok) {
          if (result.budgetExceeded) {
            budgetExceeded = result.budgetExceeded;
            stopReason = result.budgetExceeded.code;
          } else {
            infraError = result.infraError;
            stopReason = "infra_error";
          }
          abortedChain = true;
          break;
        }
        usageTotals.ttfbMs += result.ttfbMs ?? 0;
        const payload = result.payload;
        usageTotals.turns += 1;
        const turnUsage = result.turnUsage ?? extractProviderUsage(payload.usage);
        const turnCost =
          result.turnCost ?? (pricing ? computeUsageUsd(turnUsage, pricing) : null);
        usageTotals.promptTokens += turnUsage.promptTokens;
        usageTotals.completionTokens += turnUsage.completionTokens;
        usageTotals.cachedTokens += turnUsage.cachedTokens;
        usageTotals.uncachedNonCreationInputTokens += turnUsage.uncachedNonCreationInputTokens;
        usageTotals.totalTokens += turnUsage.totalTokens;
        if (turnCost) {
          usageTotals.costUsd = roundUsd((usageTotals.costUsd ?? 0) + turnCost.totalUsd);
        }
        usageTotals.turnUsage.push({
          session: sessionIndex,
          turn,
          promptTokens: turnUsage.promptTokens,
          completionTokens: turnUsage.completionTokens,
          cachedTokens: turnUsage.cachedTokens,
          cacheCreationTokens: turnUsage.cacheCreationTokens,
          uncachedNonCreationInputTokens: turnUsage.uncachedNonCreationInputTokens,
          cacheMissTokens: turnUsage.cacheMissTokens,
          totalTokens: turnUsage.totalTokens,
          ...(turnCost ? { costUsd: turnCost.totalUsd } : {}),
          cacheField: turnUsage.cacheField,
          cacheTelemetryStatus: turnUsage.cacheTelemetryStatus,
          ttfbMs: result.ttfbMs ?? 0,
        });
        const cacheSummary = summarizePromptCacheTurns(usageTotals.turnUsage);
        usageTotals.cacheTelemetryStatus = cacheSummary.cacheTelemetryStatus;
        usageTotals.cacheFields = cacheSummary.cacheFields;
        usageTotals.cacheCreationTokens = cacheSummary.cacheCreationTokens;
        usageTotals.cacheHitRatePct = cacheSummary.cacheHitRatePct;
        usageTotals.warmTurns = cacheSummary.warmTurns;
        usageTotals.warmPromptTokens = cacheSummary.warmPromptTokens;
        usageTotals.warmCachedTokens = cacheSummary.warmCachedTokens;
        usageTotals.warmTurnCacheHitRatePct = cacheSummary.warmTurnCacheHitRatePct;

        const choice = payload.choices?.[0];
        const assistantMsg = choice?.message;
        if (!assistantMsg) {
          stopReason = "empty_choice";
          abortedChain = true;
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
        let abortedByLoopGuard = false;
        const turnToolCallRecords = [];
        let turnHadWorktreeMutation = false;

        for (let callIndex = 0; callIndex < toolCalls.length; callIndex += 1) {
          const call = toolCalls[callIndex];
          const fnName = call.function?.name ?? "";
          let parsedArgs = {};
          try {
            parsedArgs = call.function?.arguments ? JSON.parse(call.function.arguments) : {};
          } catch {
            parsedArgs = {};
          }
          turnToolCallRecords.push({ name: fnName, args: parsedArgs });
          const eventsBefore = traceEvents.length;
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

          for (let idx = eventsBefore; idx < traceEvents.length; idx += 1) {
            const ev = traceEvents[idx];
            ev.session = sessionIndex;
            if (
              ev.kind === "file_write" ||
              (ev.kind === "command" && Array.isArray(ev.mutatedFiles) && ev.mutatedFiles.length > 0)
            ) {
              turnHadWorktreeMutation = true;
            }
            if (ev.kind === "command") {
              let cmdStdout = "";
              let cmdStderr = "";
              try {
                const parsedOut = JSON.parse(output);
                cmdStdout = parsedOut?.stdout ?? "";
                cmdStderr = parsedOut?.stderr ?? "";
              } catch {
                // Ignore non-JSON tool output.
              }
              const cmdTrigger = sessionLoopGuard.observeCommandResult({
                command: ev.command,
                exitCode: ev.exitCode,
                signal: ev.signal,
                timedOut: ev.timedOut,
                stdout: cmdStdout,
                stderr: cmdStderr,
              });
              if (cmdTrigger) {
                loopGuardTrigger = cmdTrigger;
                stopReason = "LOOP_GUARD_STOP";
                traceEvents.push({
                  ts: new Date().toISOString(),
                  session: sessionIndex,
                  turn,
                  callIndex,
                  toolCallId: call.id ?? null,
                  kind: "loop_guard_stop",
                  ...cmdTrigger,
                });
                abortedByLoopGuard = true;
                break;
              }
            }
          }
          if (abortedByLoopGuard) break;
        }

        if (!abortedByInfra && !abortedByLoopGuard) {
          const turnTrigger = sessionLoopGuard.observeTurnToolCalls({
            turnToolCalls: turnToolCallRecords,
            hadWorktreeMutation: turnHadWorktreeMutation,
          });
          if (turnTrigger) {
            loopGuardTrigger = turnTrigger;
            stopReason = "LOOP_GUARD_STOP";
            traceEvents.push({
              ts: new Date().toISOString(),
              session: sessionIndex,
              turn,
              callIndex: -1,
              toolCallId: null,
              kind: "loop_guard_stop",
              ...turnTrigger,
            });
            abortedByLoopGuard = true;
          }
        }

        persistTrace();
        if (abortedByInfra || abortedByLoopGuard) {
          abortedChain = true;
          break;
        }
      }
      persistTrace();
      if (abortedChain) break;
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

function buildStableReferencePadding(minPrefixChars, basePrefix) {
  if (basePrefix.length >= minPrefixChars) return "";
  const lines = [
    "",
    "### Standing Architecture Reference (Static Prefix Padding for Cache-Threshold Sampling)",
  ];
  let idx = 1;
  while (basePrefix.length + lines.join("\n").length < minPrefixChars) {
    lines.push(
      `- REF-${String(idx).padStart(3, "0")}: Preserve transactional SQLite invariants, byte-stable static prefixes, path-scoped L2 delivery before edits, and snapshot-bound verification evidence.`,
    );
    idx += 1;
  }
  return lines.join("\n");
}

function buildVolatileHeaderForTurn(turn, runTag, nonce) {
  return [
    `<!-- volatile-session-header turn=${turn} run=${runTag} nonce=${nonce} -->`,
    `# Live Session Header (Turn ${turn} / Nonce ${nonce})`,
    "",
  ].join("\n");
}

export function renderPromptCacheProbeMarkdown(report) {
  const fmtPct = (v) => (v === null || v === undefined ? "n/a (omitted)" : `${v}%`);
  const deltaStr =
    report.comparison.deltaWarmCacheHitRatePct !== null
      ? `${report.comparison.deltaWarmCacheHitRatePct >= 0 ? "+" : ""}${report.comparison.deltaWarmCacheHitRatePct} pp`
      : "n/a";

  const lines = [
    "# AgentCarry Direct-API Prompt-Cache Telemetry Probe",
    "",
    `> Provider: \`${report.provider}\` | Model: \`${report.model}\` | Turns/Arm: ${report.turns} | Prefix Stability: ${report.acPrefixStability.uniquePrefixHashes === 1 ? `100% (1 unique hash across ${report.turns} turns)` : `${report.acPrefixStability.uniquePrefixHashes} hashes`} | Generated: ${report.measuredAt}`,
    "",
    "## Arm Comparison",
    "",
    "| Arm | Cache Telemetry | Fields | Total Prompt | Total Cached | Overall Hit Rate | Warm-Turn (T>=2) Hit Rate | Mean TTFB (ms) |",
    "| :--- | :---: | :--- | :---: | :---: | :---: | :---: | :---: |",
  ];
  for (const arm of [report.arms.acStablePrefix, report.arms.volatilePrefixControl]) {
    const meanTtfb =
      arm.turnUsage.length > 0
        ? Math.round(arm.turnUsage.reduce((s, t) => s + Number(t.ttfbMs ?? 0), 0) / arm.turnUsage.length)
        : 0;
    const statusCell = arm.infraError
      ? `\`error (${arm.infraError.code})\``
      : `\`${arm.summary.cacheTelemetryStatus}\``;
    lines.push(
      `| \`${arm.arm}\` | ${statusCell} | ${arm.summary.cacheFields.length > 0 ? arm.summary.cacheFields.map((f) => `\`${f}\``).join(", ") : "none"} | ${arm.totals.promptTokens} | ${arm.totals.cachedTokens} | ${fmtPct(arm.summary.cacheHitRatePct)} | ${fmtPct(arm.summary.warmTurnCacheHitRatePct)} | ${meanTtfb} |`,
    );
  }
  lines.push(
    "",
    `- **Warm-Turn (T>=2) Cache Hit Delta (\`ac-stable-prefix\` - \`volatile-prefix-control\`)**: **${deltaStr}**`,
    `- **AC Static Prefix SHA-256**: \`${report.acPrefixStability.staticPrefixSha256 ?? "unknown"}\``,
  );
  const erroredArms = [report.arms.acStablePrefix, report.arms.volatilePrefixControl].filter(
    (arm) => arm.infraError !== null && arm.infraError !== undefined,
  );
  if (erroredArms.length > 0) {
    lines.push("", "## Infra Errors", "");
    for (const arm of erroredArms) {
      const safeMsg = String(arm.infraError.message ?? "").replace(/\r?\n/g, " ");
      lines.push(`- \`${arm.arm}\`: \`${arm.infraError.code}\` — ${safeMsg}`);
    }
  }
  lines.push(
    "",
    "## Per-Turn Breakdown",
    "",
    "| Arm | Turn | Prompt | Cached | Creation | Completion | Hit Rate | Field | TTFB (ms) |",
    "| :--- | :---: | :---: | :---: | :---: | :---: | :---: | :--- | :---: |",
  );
  for (const arm of [report.arms.acStablePrefix, report.arms.volatilePrefixControl]) {
    for (const t of arm.turnUsage) {
      const rate =
        t.cacheTelemetryStatus === "reported" && t.promptTokens > 0
          ? `${Number(((t.cachedTokens / t.promptTokens) * 100).toFixed(1))}%`
          : "n/a";
      lines.push(
        `| \`${arm.arm}\` | ${t.turn} | ${t.promptTokens} | ${t.cachedTokens} | ${t.cacheCreationTokens} | ${t.completionTokens} | ${rate} | ${t.cacheField ? `\`${t.cacheField}\`` : "omitted"} | ${t.ttfbMs} |`,
      );
    }
  }
  lines.push("");
  return lines.join("\n");
}

/**
 * Direct-API multi-turn prompt-cache telemetry probe comparing real `ac prime` static-prefix
 * compilation (`ac-stable-prefix`) against an equal-length volatile-header baseline
 * (`volatile-prefix-control`) on any OpenAI-compatible provider or local loopback server.
 */
export async function runPromptCacheProbe({
  provider = "openai",
  model,
  baseUrl,
  apiKey,
  turns = 4,
  minPrefixChars = 4800,
  temperature = undefined,
  maxTokens = 16,
  acBinPath,
  seed,
}) {
  if (!Number.isSafeInteger(turns) || turns < 2 || turns > 10) {
    throw new Error(`Invalid --turns '${turns}': expected integer 2..10`);
  }
  if (!Number.isSafeInteger(minPrefixChars) || minPrefixChars < 0 || minPrefixChars > 20_000) {
    throw new Error(`Invalid --min-prefix-chars '${minPrefixChars}': expected integer 0..20000`);
  }

  const preset = PROVIDER_PRESETS[provider] ?? null;
  const resolvedBaseUrl = baseUrl ?? preset?.baseUrl;
  const resolvedModel = model ?? preset?.defaultModel;
  const resolvedApiKey = apiKey ?? resolvePresetApiKey(preset);
  const resolvedTemperature =
    temperature !== undefined
      ? temperature
      : preset && Object.prototype.hasOwnProperty.call(preset, "defaultTemperature")
        ? preset.defaultTemperature
        : 0;

  if (!resolvedBaseUrl) {
    throw new Error(`Missing --base-url for provider '${provider}'`);
  }
  if (!resolvedModel) {
    throw new Error(`Missing --model for provider '${provider}'`);
  }
  if (!resolvedApiKey) {
    throw new Error(
      `Missing API key for provider '${provider}'. Set environment variable ${formatPresetApiKeyHint(preset)}.`,
    );
  }
  const resolvedAcBinPath = resolve(acBinPath ?? resolveDefaultAcBinPath());
  const probeRoot = mkdtempSync(join(tmpdir(), "ac-cache-probe-"));
  const repoDir = join(probeRoot, "repo");
  const acHomeDir = join(probeRoot, "ac-home");
  const tempHomeDir = join(probeRoot, "home");

  try {
    mkdirSync(join(repoDir, "src"), { recursive: true });
    mkdirSync(acHomeDir, { recursive: true });
    mkdirSync(tempHomeDir, { recursive: true });
    const cmdEnv = buildIsolatedCommandEnv({
      homeDir: acHomeDir,
      tempHomeDir,
      shimBinDir: null,
    });
    const runGit = (args) => {
      const r = spawnSync("git", args, { cwd: repoDir, env: cmdEnv, encoding: "utf8" });
      if (r.status !== 0) {
        throw new Error(`git ${args.join(" ")} failed: ${r.stderr}`);
      }
    };
    const runAc = (args) => {
      const r = spawnSync(
        process.execPath,
        [resolvedAcBinPath, ...args, "--cwd", repoDir, "--home", acHomeDir],
        { cwd: repoDir, env: cmdEnv, encoding: "utf8", maxBuffer: COMMAND_MAX_BUFFER },
      );
      if (r.status !== 0) {
        throw new Error(`ac ${args.join(" ")} failed: ${r.stderr || r.stdout}`);
      }
      return r.stdout;
    };

    runGit(["init", "-q", "-b", "main"]);
    runGit(["config", "user.email", "cache-probe@example.com"]);
    runGit(["config", "user.name", "Cache Probe"]);
    writeFileSync(join(repoDir, "src", "billing.mjs"), "export const fee = 10;\n", "utf8");
    writeFileSync(join(repoDir, "README.md"), "# Cache Probe Fixture\n", "utf8");
    runGit(["add", "."]);
    runGit(["commit", "-q", "-m", "initial fixture"]);
    runAc(["init"]);
    runGit(["add", ".agentcarry/project.toml"]);
    runGit(["commit", "-q", "-m", "commit project manifest"]);

    // Compile real `ac prime --json` payloads across evolving handoffs to mirror real sessions.
    const primeSnapshots = [];
    let prevHandoffId = "none";
    for (let t = 1; t <= turns; t += 1) {
      const saveOut = runAc([
        "handoff",
        "save",
        "--done",
        `Completed probe step ${t - 1} in src/billing.mjs`,
        "--next",
        `Inspect billing step ${t} and verify rounding invariant`,
        "--expected-handoff-id",
        prevHandoffId,
        "--json",
      ]);
      const saved = JSON.parse(saveOut);
      prevHandoffId =
        saved.record?.handoffId ?? saved.handoff?.handoffId ?? saved.handoffId ?? prevHandoffId;
      const primeRaw = runAc(["prime", "--path", "src/billing.mjs", "--json"]);
      const prime = JSON.parse(primeRaw);
      primeSnapshots.push({
        turn: t,
        staticPrefix: String(prime.staticPrefix ?? ""),
        dynamicSuffix: String(prime.dynamicSuffix ?? ""),
        staticPrefixSha256: String(prime.staticPrefixSha256 ?? ""),
      });
    }

    const uniquePrefixHashes = new Set(primeSnapshots.map((s) => s.staticPrefixSha256));
    const runTag = createHash("sha256")
      .update(`${Date.now()}-${process.pid}-${Math.random()}`)
      .digest("hex")
      .slice(0, 12);

    const runArm = async (armName) => {
      const turnUsage = [];
      const totals = {
        promptTokens: 0,
        completionTokens: 0,
        cachedTokens: 0,
        totalTokens: 0,
      };
      let infraError = null;
      const sharedPadding = buildStableReferencePadding(
        minPrefixChars,
        primeSnapshots[0]?.staticPrefix ?? "",
      );

      for (const snap of primeSnapshots) {
        const baseStatic = `${snap.staticPrefix}${sharedPadding}`;
        const systemContent =
          armName === "ac-stable-prefix"
            ? baseStatic
            : `${buildVolatileHeaderForTurn(snap.turn, runTag, `${runTag}-t${snap.turn}`)}${baseStatic}`;
        const userContent = `${snap.dynamicSuffix}\n\nReply with exactly OK-${snap.turn}.`;
        const requestBody = {
          model: resolvedModel,
          ...(resolvedTemperature !== null ? { temperature: resolvedTemperature } : {}),
          max_tokens: maxTokens,
          messages: [
            { role: "system", content: systemContent },
            { role: "user", content: userContent },
          ],
          ...(seed !== undefined ? { seed } : {}),
        };
        const res = await requestChatCompletion({
          baseUrl: resolvedBaseUrl,
          apiKey: resolvedApiKey,
          body: requestBody,
        });
        if (!res.ok) {
          infraError = res.infraError;
          break;
        }
        const u = extractProviderUsage(res.payload?.usage);
        totals.promptTokens += u.promptTokens;
        totals.completionTokens += u.completionTokens;
        totals.cachedTokens += u.cachedTokens;
        totals.totalTokens += u.totalTokens;
        turnUsage.push({
          turn: snap.turn,
          promptTokens: u.promptTokens,
          completionTokens: u.completionTokens,
          cachedTokens: u.cachedTokens,
          cacheCreationTokens: u.cacheCreationTokens,
          cacheMissTokens: u.cacheMissTokens,
          totalTokens: u.totalTokens,
          cacheField: u.cacheField,
          cacheTelemetryStatus: u.cacheTelemetryStatus,
          ttfbMs: res.ttfbMs ?? 0,
        });
      }
      return {
        arm: armName,
        infraError,
        totals,
        summary: summarizePromptCacheTurns(turnUsage),
        turnUsage,
      };
    };

    const acStablePrefix = await runArm("ac-stable-prefix");
    const volatilePrefixControl = await runArm("volatile-prefix-control");

    const stableWarm = acStablePrefix.summary.warmTurnCacheHitRatePct;
    const volatileWarm = volatilePrefixControl.summary.warmTurnCacheHitRatePct;
    const deltaWarmCacheHitRatePct =
      stableWarm !== null && volatileWarm !== null
        ? Number((stableWarm - volatileWarm).toFixed(1))
        : null;

    const report = {
      schemaVersion: 1,
      benchmark: "ac-direct-api-prompt-cache-probe",
      provider,
      model: resolvedModel,
      turns,
      minPrefixChars,
      measuredAt: new Date().toISOString(),
      acPrefixStability: {
        uniquePrefixHashes: uniquePrefixHashes.size,
        staticPrefixSha256: primeSnapshots[0]?.staticPrefixSha256 ?? null,
        stableAcrossAllTurns: uniquePrefixHashes.size === 1,
      },
      arms: {
        acStablePrefix,
        volatilePrefixControl,
      },
      comparison: {
        acStableWarmHitRatePct: stableWarm,
        volatileControlWarmHitRatePct: volatileWarm,
        deltaWarmCacheHitRatePct,
      },
    };
    return {
      ...report,
      markdown: renderPromptCacheProbeMarkdown(report),
    };
  } finally {
    rmSync(probeRoot, { recursive: true, force: true });
  }
}
