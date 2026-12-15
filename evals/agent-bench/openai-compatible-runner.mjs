/**
 * Zero-dependency OpenAI-compatible HTTP runner for OpenAI, GLM, and DeepSeek.
 *
 * - Uses Node.js >=24 built-in `fetch` (no new runtime dependencies).
 * - Confines all file reads/writes strictly within the prepared `workspaceDir`
 *   so the evaluated model can NEVER inspect `oracle/` or host files.
 * - Captures raw provider `usage` (including OpenAI `prompt_tokens_details.cached_tokens`
 *   and DeepSeek `prompt_cache_hit_tokens`) plus structured tool-call `trace.json`.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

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

function executeSandboxedTool(name, args, { targetRepoDir, homeDir, traceEvents }) {
  const ts = new Date().toISOString();
  if (name === "list_files") {
    const sub = typeof args?.subdir === "string" && args.subdir.trim() ? args.subdir : ".";
    const dirPath = resolveInsideRoot(targetRepoDir, sub);
    const files = listFilesRecursive(dirPath, targetRepoDir);
    traceEvents.push({ ts, kind: "tool_call", name, args: { subdir: sub }, resultCount: files.length });
    return JSON.stringify({ files });
  }

  if (name === "read_file") {
    const relPath = String(args?.path ?? "");
    const absPath = resolveInsideRoot(targetRepoDir, relPath);
    if (!existsSync(absPath)) {
      traceEvents.push({ ts, kind: "file_read", path: relPath, ok: false });
      return JSON.stringify({ error: `File not found: ${relPath}` });
    }
    const content = readFileSync(absPath, "utf8");
    traceEvents.push({ ts, kind: "file_read", path: relPath, ok: true, bytes: content.length });
    return content.slice(0, 32_000);
  }

  if (name === "write_file") {
    const relPath = String(args?.path ?? "");
    const content = String(args?.content ?? "");
    const absPath = resolveInsideRoot(targetRepoDir, relPath);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, content, "utf8");
    traceEvents.push({ ts, kind: "file_write", path: relPath, bytes: content.length });
    return JSON.stringify({ ok: true, path: relPath, bytes: content.length });
  }

  if (name === "run_command") {
    const command = String(args?.command ?? "").trim();
    if (!command) {
      return JSON.stringify({ error: "Empty command" });
    }
    const proc = spawnSync(command, {
      cwd: targetRepoDir,
      shell: true,
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        AGENTCARRY_HOME: homeDir,
      },
    });
    const stdout = (proc.stdout ?? "").slice(0, 12_000);
    const stderr = (proc.stderr ?? "").slice(0, 6_000);
    traceEvents.push({
      ts,
      kind: "command",
      command,
      exitCode: proc.status,
    });
    return JSON.stringify({
      exitCode: proc.status,
      stdout,
      stderr,
    });
  }

  return JSON.stringify({ error: `Unknown tool: ${name}` });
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

  const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  const userPrompt = readFileSync(promptPath, "utf8");

  const messages = [
    {
      role: "system",
      content:
        "You are a disciplined software engineering agent operating inside a single isolated repository. Use the provided tools to inspect files, edit only allowed files, run verification commands, and report concise factual results.",
    },
    { role: "user", content: userPrompt },
  ];

  const traceEvents = [];
  const usageTotals = {
    source: "provider_api",
    provider,
    model: resolvedModel,
    turns: 0,
    promptTokens: 0,
    completionTokens: 0,
    cachedTokens: 0,
    totalTokens: 0,
    latencyMs: 0,
  };

  let finalAssistantMessage = "";
  let stopReason = "max_turns_reached";
  const startedAt = Date.now();

  for (let turn = 1; turn <= maxTurns; turn += 1) {
    const turnStart = Date.now();
    const response = await fetch(resolvedBaseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${resolvedApiKey}`,
      },
      body: JSON.stringify({
        model: resolvedModel,
        temperature,
        messages,
        tools: TOOL_DEFINITIONS,
        tool_choice: "auto",
      }),
    });

    const elapsed = Date.now() - turnStart;
    usageTotals.latencyMs += elapsed;

    if (!response.ok) {
      const errBody = (await response.text()).slice(0, 800);
      throw new Error(`Provider HTTP ${response.status} on turn ${turn}: ${errBody}`);
    }

    const payload = await response.json();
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

    for (const call of toolCalls) {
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
          targetRepoDir: manifest.targetRepoDir,
          homeDir: manifest.homeDir,
          traceEvents,
        });
      } catch (err) {
        output = JSON.stringify({ error: err instanceof Error ? err.message : String(err) });
      }
      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: output,
      });
    }
  }

  const tracePayload = {
    schemaVersion: 1,
    runId: manifest.runId,
    provider,
    model: resolvedModel,
    stopReason,
    wallTimeMs: Date.now() - startedAt,
    usage: usageTotals,
    events: traceEvents,
    finalAssistantMessage: finalAssistantMessage.slice(0, 4000),
  };

  writeFileSync(join(runDir, "trace.json"), `${JSON.stringify(tracePayload, null, 2)}\n`, "utf8");
  writeFileSync(join(runDir, "usage.json"), `${JSON.stringify(usageTotals, null, 2)}\n`, "utf8");
  return tracePayload;
}
