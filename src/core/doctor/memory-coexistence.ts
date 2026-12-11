import { lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { readSmallRegularBytesUnderRoot } from "../scope/path-safety.js";
import type { DoctorFinding } from "./doctor.js";

/**
 * Pure read-only concurrent memory coexistence diagnostics (DOC-07 / MEM-COEXIST-01).
 * - Strictly read-only; never mutates repo or host files.
 * - Repo-local scan covers only structured JSON/JSONC MCP config declarations
 *   (`.mcp.json`, `.cursor/mcp.json`, `.gemini/settings.json`).
 * - Host Claude Code MEMORY.md inspection is strictly opt-in via an explicit
 *   single safe project directory segment (`--claude-memory <dir>`), disabled
 *   whenever `skipDefaultGlobalConfigs` is true.
 * - Never echoes memory prose, env values, raw args, URLs/tokens, host paths,
 *   or raw parse/IO errors into findings.
 */

export const DOC07_MEMORY_BOUNDARY_MARKER = "Memory Boundary";

export const MAX_MCP_CONFIG_PROBE_BYTES = 128 * 1024;
export const MAX_CLAUDE_MEMORY_PROBE_BYTES = 64 * 1024;
export const MAX_CLAUDE_MEMORY_INSPECTED_LINES = 200;
export const MAX_POINTER_FILE_BYTES = 1024;
export const MAX_POINTER_NON_EMPTY_LINES = 6;
export const MAX_JSONC_DEPTH = 32;
export const MAX_JSONC_NODES = 4096;
export const MAX_MCP_SERVER_ENTRIES = 128;

export type ExternalMemoryCategory =
  | "mem0"
  | "hindsight"
  | "zep"
  | "supermemory"
  | "basic-memory"
  | "letta"
  | "generic-memory-mcp";

interface RepoMcpCandidate {
  readonly relPath: string;
  readonly sourceLabel: string;
}

const REPO_MCP_CONFIG_CANDIDATES: readonly RepoMcpCandidate[] = [
  { relPath: ".mcp.json", sourceLabel: "repo:.mcp.json" },
  { relPath: ".cursor/mcp.json", sourceLabel: "repo:.cursor/mcp.json" },
  { relPath: ".gemini/settings.json", sourceLabel: "repo:.gemini/settings.json" },
];

const WINDOWS_RESERVED_BASENAMES = new Set<string>([
  "con",
  "prn",
  "aux",
  "nul",
  "com1",
  "com2",
  "com3",
  "com4",
  "com5",
  "com6",
  "com7",
  "com8",
  "com9",
  "lpt1",
  "lpt2",
  "lpt3",
  "lpt4",
  "lpt5",
  "lpt6",
  "lpt7",
  "lpt8",
  "lpt9",
]);

export class InvalidClaudeMemoryDirError extends Error {
  constructor() {
    super(
      'Invalid "--claude-memory" directory name: must be a single safe directory segment without path separators, ".", "..", colons, control characters, or reserved device names.',
    );
    this.name = "InvalidClaudeMemoryDirError";
  }
}

/**
 * Validates that a caller-provided Claude project directory name is a single safe
 * path segment (no separators, traversal, drive/UNC markers, control chars, or
 * Windows reserved device names).
 */
export function validateClaudeMemoryProjectDir(rawDir: string): string {
  if (
    typeof rawDir !== "string" ||
    rawDir.length === 0 ||
    rawDir.length > 255 ||
    rawDir !== rawDir.trim()
  ) {
    throw new InvalidClaudeMemoryDirError();
  }
  if (rawDir === "." || rawDir === "..") {
    throw new InvalidClaudeMemoryDirError();
  }
  if (/[\\/:]/.test(rawDir) || /[\u0000-\u001f\u007f]/.test(rawDir)) {
    throw new InvalidClaudeMemoryDirError();
  }
  if (rawDir.endsWith(".") || rawDir.endsWith(" ")) {
    throw new InvalidClaudeMemoryDirError();
  }
  const stem = (rawDir.split(".")[0] ?? rawDir).toLowerCase();
  if (WINDOWS_RESERVED_BASENAMES.has(stem)) {
    throw new InvalidClaudeMemoryDirError();
  }
  return rawDir;
}

// ---------------------------------------------------------------------------
// Strict, zero-dependency, bounded JSON/JSONC recursive-descent parser
// ---------------------------------------------------------------------------

interface JsoncObject {
  [key: string]: JsoncValue;
}

type JsoncValue = null | boolean | number | string | JsoncValue[] | JsoncObject;

class JsoncParseAbort extends Error {
  constructor() {
    super("JSONC_ABORT");
  }
}

export function parseStrictJsoncObject(rawInput: string): Record<string, JsoncValue> | null {
  const input = rawInput.startsWith("\uFEFF") ? rawInput.slice(1) : rawInput;
  const len = input.length;
  let pos = 0;
  let nodeCount = 0;

  const bumpNode = (): void => {
    nodeCount += 1;
    if (nodeCount > MAX_JSONC_NODES) {
      throw new JsoncParseAbort();
    }
  };

  const skipWsAndComments = (): void => {
    while (pos < len) {
      const ch = input.charCodeAt(pos);
      if (ch === 0x20 || ch === 0x09 || ch === 0x0d || ch === 0x0a) {
        pos += 1;
        continue;
      }
      if (ch === 0x2f && pos + 1 < len) {
        const next = input.charCodeAt(pos + 1);
        // Line comment: //
        if (next === 0x2f) {
          pos += 2;
          while (pos < len && input.charCodeAt(pos) !== 0x0a) {
            pos += 1;
          }
          continue;
        }
        // Block comment: /* ... */
        if (next === 0x2a) {
          pos += 2;
          let closed = false;
          while (pos + 1 < len) {
            if (input.charCodeAt(pos) === 0x2a && input.charCodeAt(pos + 1) === 0x2f) {
              pos += 2;
              closed = true;
              break;
            }
            pos += 1;
          }
          if (!closed) {
            throw new JsoncParseAbort();
          }
          continue;
        }
      }
      break;
    }
  };

  const parseString = (): string => {
    if (input.charCodeAt(pos) !== 0x22) {
      throw new JsoncParseAbort();
    }
    pos += 1;
    let out = "";
    while (pos < len) {
      const ch = input.charCodeAt(pos);
      if (ch === 0x22) {
        pos += 1;
        return out;
      }
      if (ch < 0x20) {
        throw new JsoncParseAbort();
      }
      if (ch === 0x5c) {
        pos += 1;
        if (pos >= len) {
          throw new JsoncParseAbort();
        }
        const esc = input.charCodeAt(pos);
        pos += 1;
        switch (esc) {
          case 0x22:
            out += '"';
            break;
          case 0x5c:
            out += "\\";
            break;
          case 0x2f:
            out += "/";
            break;
          case 0x62:
            out += "\b";
            break;
          case 0x66:
            out += "\f";
            break;
          case 0x6e:
            out += "\n";
            break;
          case 0x72:
            out += "\r";
            break;
          case 0x74:
            out += "\t";
            break;
          case 0x75: {
            if (pos + 4 > len) {
              throw new JsoncParseAbort();
            }
            const hex = input.slice(pos, pos + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
              throw new JsoncParseAbort();
            }
            out += String.fromCharCode(parseInt(hex, 16));
            pos += 4;
            break;
          }
          default:
            throw new JsoncParseAbort();
        }
        continue;
      }
      out += input[pos]!;
      pos += 1;
    }
    throw new JsoncParseAbort();
  };

  const parseNumber = (): number => {
    const start = pos;
    if (input.charCodeAt(pos) === 0x2d) {
      pos += 1;
    }
    if (pos >= len) {
      throw new JsoncParseAbort();
    }
    const firstDigit = input.charCodeAt(pos);
    if (firstDigit === 0x30) {
      pos += 1;
    } else if (firstDigit >= 0x31 && firstDigit <= 0x39) {
      pos += 1;
      while (pos < len && input.charCodeAt(pos) >= 0x30 && input.charCodeAt(pos) <= 0x39) {
        pos += 1;
      }
    } else {
      throw new JsoncParseAbort();
    }
    if (pos < len && input.charCodeAt(pos) === 0x2e) {
      pos += 1;
      let fracDigits = 0;
      while (pos < len && input.charCodeAt(pos) >= 0x30 && input.charCodeAt(pos) <= 0x39) {
        pos += 1;
        fracDigits += 1;
      }
      if (fracDigits === 0) {
        throw new JsoncParseAbort();
      }
    }
    if (pos < len && (input.charCodeAt(pos) === 0x65 || input.charCodeAt(pos) === 0x45)) {
      pos += 1;
      if (pos < len && (input.charCodeAt(pos) === 0x2b || input.charCodeAt(pos) === 0x2d)) {
        pos += 1;
      }
      let expDigits = 0;
      while (pos < len && input.charCodeAt(pos) >= 0x30 && input.charCodeAt(pos) <= 0x39) {
        pos += 1;
        expDigits += 1;
      }
      if (expDigits === 0) {
        throw new JsoncParseAbort();
      }
    }
    const num = Number(input.slice(start, pos));
    if (!Number.isFinite(num)) {
      throw new JsoncParseAbort();
    }
    return num;
  };

  const parseObject = (depth: number): Record<string, JsoncValue> => {
    if (depth > MAX_JSONC_DEPTH) {
      throw new JsoncParseAbort();
    }
    bumpNode();
    pos += 1; // skip '{'
    const obj = Object.create(null) as Record<string, JsoncValue>;
    skipWsAndComments();
    if (pos < len && input.charCodeAt(pos) === 0x7d) {
      pos += 1;
      return obj;
    }
    while (pos < len) {
      skipWsAndComments();
      const key = parseString();
      if (Object.prototype.hasOwnProperty.call(obj, key)) {
        // Reject duplicate keys across the entire document.
        throw new JsoncParseAbort();
      }
      skipWsAndComments();
      if (pos >= len || input.charCodeAt(pos) !== 0x3a) {
        throw new JsoncParseAbort();
      }
      pos += 1; // skip ':'
      const value = parseValue(depth + 1);
      obj[key] = value;
      skipWsAndComments();
      if (pos >= len) {
        throw new JsoncParseAbort();
      }
      const sep = input.charCodeAt(pos);
      if (sep === 0x7d) {
        pos += 1;
        return obj;
      }
      if (sep === 0x2c) {
        pos += 1;
        skipWsAndComments();
        if (pos < len && input.charCodeAt(pos) === 0x7d) {
          // Legal JSONC trailing comma before '}'
          pos += 1;
          return obj;
        }
        continue;
      }
      throw new JsoncParseAbort();
    }
    throw new JsoncParseAbort();
  };

  const parseArray = (depth: number): JsoncValue[] => {
    if (depth > MAX_JSONC_DEPTH) {
      throw new JsoncParseAbort();
    }
    bumpNode();
    pos += 1; // skip '['
    const arr: JsoncValue[] = [];
    skipWsAndComments();
    if (pos < len && input.charCodeAt(pos) === 0x5d) {
      pos += 1;
      return arr;
    }
    while (pos < len) {
      const value = parseValue(depth + 1);
      arr.push(value);
      skipWsAndComments();
      if (pos >= len) {
        throw new JsoncParseAbort();
      }
      const sep = input.charCodeAt(pos);
      if (sep === 0x5d) {
        pos += 1;
        return arr;
      }
      if (sep === 0x2c) {
        pos += 1;
        skipWsAndComments();
        if (pos < len && input.charCodeAt(pos) === 0x5d) {
          // Legal JSONC trailing comma before ']'
          pos += 1;
          return arr;
        }
        continue;
      }
      throw new JsoncParseAbort();
    }
    throw new JsoncParseAbort();
  };

  const parseValue = (depth: number): JsoncValue => {
    skipWsAndComments();
    if (pos >= len) {
      throw new JsoncParseAbort();
    }
    const ch = input.charCodeAt(pos);
    if (ch === 0x7b) {
      return parseObject(depth);
    }
    if (ch === 0x5b) {
      return parseArray(depth);
    }
    if (ch === 0x22) {
      bumpNode();
      return parseString();
    }
    if (ch === 0x2d || (ch >= 0x30 && ch <= 0x39)) {
      bumpNode();
      return parseNumber();
    }
    if (input.startsWith("true", pos)) {
      bumpNode();
      pos += 4;
      return true;
    }
    if (input.startsWith("false", pos)) {
      bumpNode();
      pos += 5;
      return false;
    }
    if (input.startsWith("null", pos)) {
      bumpNode();
      pos += 4;
      return null;
    }
    throw new JsoncParseAbort();
  };

  try {
    skipWsAndComments();
    if (pos >= len || input.charCodeAt(pos) !== 0x7b) {
      return null;
    }
    const root = parseObject(0);
    skipWsAndComments();
    if (pos !== len) {
      return null;
    }
    return root;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Whitelisted external memory MCP classification (no env/headers/arbitrary args)
// ---------------------------------------------------------------------------

function isPlainRecord(value: JsoncValue | undefined): value is Record<string, JsoncValue> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function stripExecutablePathAndExt(rawCommand: string): string {
  const trimmed = rawCommand.trim();
  if (!trimmed) {
    return "";
  }
  const base = trimmed.split(/[/\\]/).pop() ?? trimmed;
  return base.toLowerCase().replace(/\.(exe|cmd|bat|mjs|cjs|js|py|sh)$/i, "");
}

function stripPackageVersionSuffix(rawPkg: string): string {
  const trimmed = rawPkg.trim();
  if (!trimmed) {
    return "";
  }
  // Scoped npm package: @scope/name@1.2.3 -> @scope/name
  if (trimmed.startsWith("@")) {
    const slashIdx = trimmed.indexOf("/");
    if (slashIdx > 0) {
      const versionAt = trimmed.indexOf("@", slashIdx + 1);
      return (versionAt > 0 ? trimmed.slice(0, versionAt) : trimmed).toLowerCase();
    }
  }
  // Docker image: repo/name:tag -> repo/name
  const withoutColon = trimmed.split(":")[0] ?? trimmed;
  // Python / npm version specifiers: pkg==1.0, pkg>=1.0, pkg@1.0
  const withoutSpec = withoutColon.split(/(?:==|>=|<=|~=|!=|@)/)[0] ?? withoutColon;
  return withoutSpec.toLowerCase();
}

function classifyIdentifier(raw: string): ExternalMemoryCategory | null {
  const norm = raw.trim().toLowerCase();
  if (!norm) {
    return null;
  }

  // Exact scoped/full package names & known executable/server identifiers
  if (
    norm === "mem0" ||
    norm === "mem0ai" ||
    norm === "mem0-mcp" ||
    norm === "mcp-mem0" ||
    norm === "openmemory" ||
    norm.startsWith("@mem0/") ||
    norm.startsWith("mem0-") ||
    norm.endsWith("-mem0") ||
    norm.includes("/mem0-mcp") ||
    norm.includes("/openmemory")
  ) {
    return "mem0";
  }

  if (
    norm === "hindsight" ||
    norm === "hindsight-mcp" ||
    norm === "mcp-hindsight" ||
    norm === "@vectorize-io/hindsight" ||
    norm.startsWith("hindsight-") ||
    norm.endsWith("-hindsight") ||
    norm.includes("/hindsight")
  ) {
    return "hindsight";
  }

  if (
    norm === "zep" ||
    norm === "zep-mcp" ||
    norm === "mcp-zep" ||
    norm === "graphiti" ||
    norm === "graphiti-mcp" ||
    norm.startsWith("@getzep/") ||
    norm.includes("/graphiti")
  ) {
    return "zep";
  }

  if (
    norm === "supermemory" ||
    norm === "supermemory-mcp" ||
    norm === "mcp-supermemory" ||
    norm.startsWith("@supermemory/") ||
    norm.includes("/supermemory")
  ) {
    return "supermemory";
  }

  if (
    norm === "basic-memory" ||
    norm === "basic_memory" ||
    norm === "basicmemory" ||
    norm.includes("/basic-memory")
  ) {
    return "basic-memory";
  }

  if (
    norm === "letta" ||
    norm === "letta-mcp" ||
    norm === "memgpt" ||
    norm.startsWith("@letta-ai/") ||
    norm.includes("/letta")
  ) {
    return "letta";
  }

  if (
    norm === "@modelcontextprotocol/server-memory" ||
    norm === "server-memory" ||
    norm === "mcp-memory-service" ||
    norm === "memory-mcp" ||
    norm === "mcp-memory" ||
    norm === "mcp_memory_service" ||
    norm.includes("/server-memory") ||
    norm.includes("/mcp-memory-service")
  ) {
    return "generic-memory-mcp";
  }

  return null;
}

function classifyServerKey(serverKey: string): ExternalMemoryCategory | null {
  const direct = classifyIdentifier(serverKey);
  if (direct) {
    return direct;
  }
  // Token-level check for compound server keys like "my-mem0-server" or "local_hindsight"
  const tokens = serverKey
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
  for (const token of tokens) {
    if (token === "mem0" || token === "mem0ai" || token === "openmemory") {
      return "mem0";
    }
    if (token === "hindsight") {
      return "hindsight";
    }
    if (token === "zep" || token === "graphiti") {
      return "zep";
    }
    if (token === "supermemory") {
      return "supermemory";
    }
    if (token === "letta" || token === "memgpt") {
      return "letta";
    }
  }
  return null;
}

const KNOWN_PACKAGE_RUNNERS = new Set<string>([
  "npx",
  "npm",
  "pnpm",
  "pnpx",
  "bunx",
  "uvx",
  "pipx",
  "uv",
  "python",
  "python3",
  "node",
  "deno",
  "docker",
]);

function extractRunnerPackageTarget(runner: string, rawArgs: readonly JsoncValue[]): string | null {
  const args: string[] = [];
  for (const item of rawArgs) {
    if (typeof item !== "string") {
      return null;
    }
    args.push(item);
  }
  if (args.length === 0) {
    return null;
  }

  let i = 0;

  // Handle subcommand wrappers like `npm exec`, `pnpm dlx`, `uv tool run`, `uv run`, `docker run`
  if (runner === "npm" && (args[0] === "exec" || args[0] === "x")) {
    i = 1;
  } else if (runner === "pnpm" && (args[0] === "dlx" || args[0] === "exec")) {
    i = 1;
  } else if (runner === "uv") {
    if (args[0] === "tool" && args[1] === "run") {
      i = 2;
    } else if (args[0] === "run") {
      i = 1;
    } else {
      return null;
    }
  } else if (runner === "pipx" && args[0] === "run") {
    i = 1;
  } else if (runner === "docker" && args[0] === "run") {
    i = 1;
  } else if (runner === "deno" && args[0] === "run") {
    i = 1;
  }

  // Flags that consume a following argument (without being the package target itself)
  const flagsTakingValue = new Set<string>([
    "-p",
    "--package",
    "--from",
    "--with",
    "--python",
    "-c",
    "--config",
    "-e",
    "--env",
    "-v",
    "--volume",
    "--name",
    "--network",
    "-w",
    "--workdir",
    "-u",
    "--user",
    "--entrypoint",
    "--platform",
  ]);

  while (i < args.length) {
    const token = args[i]!.trim();
    if (!token) {
      i += 1;
      continue;
    }
    if (token === "--") {
      i += 1;
      break;
    }
    // python -m <module>
    if ((runner === "python" || runner === "python3") && token === "-m") {
      const mod = args[i + 1]?.trim();
      return mod && !mod.includes("=") ? stripPackageVersionSuffix(mod) : null;
    }
    // npx -p <pkg> or uvx --from <pkg>
    if (
      (runner === "npx" || runner === "pnpx" || runner === "bunx" || runner === "uvx" || runner === "uv") &&
      (token === "-p" || token === "--package" || token === "--from")
    ) {
      const pkg = args[i + 1]?.trim();
      return pkg && !pkg.includes("=") ? stripPackageVersionSuffix(pkg) : null;
    }
    if (token.startsWith("-")) {
      if (!token.includes("=") && flagsTakingValue.has(token)) {
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    // First positional target only — never scan subsequent arbitrary business args
    if (token.includes("=") || /\s/.test(token)) {
      return null;
    }
    if (runner === "node") {
      return stripExecutablePathAndExt(token);
    }
    return stripPackageVersionSuffix(token);
  }

  if (i < args.length) {
    const postSep = args[i]!.trim();
    if (!postSep || postSep.includes("=") || /\s/.test(postSep)) {
      return null;
    }
    return stripPackageVersionSuffix(postSep);
  }
  return null;
}

function classifyUrlHost(rawUrl: string): ExternalMemoryCategory | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
    const host = parsed.hostname.toLowerCase();
    if (host === "mem0.ai" || host.endsWith(".mem0.ai")) {
      return "mem0";
    }
    if (host === "supermemory.ai" || host.endsWith(".supermemory.ai")) {
      return "supermemory";
    }
    if (host === "getzep.com" || host.endsWith(".getzep.com")) {
      return "zep";
    }
    if (host === "hindsight.vectorize.io" || host.endsWith(".hindsight.ai")) {
      return "hindsight";
    }
    if (host === "letta.com" || host.endsWith(".letta.com")) {
      return "letta";
    }
    return null;
  } catch {
    return null;
  }
}

export function classifyExternalMemoryServer(
  serverKey: string,
  entry: JsoncValue | undefined,
): ExternalMemoryCategory | null {
  if (!isPlainRecord(entry)) {
    return null;
  }
  // Skip explicitly disabled server declarations
  if (entry["disabled"] === true || entry["enabled"] === false) {
    return null;
  }

  const fromKey = classifyServerKey(serverKey);
  if (fromKey) {
    return fromKey;
  }

  const commandVal = entry["command"];
  if (typeof commandVal === "string") {
    const cmdBase = stripExecutablePathAndExt(commandVal);
    const fromCmd = classifyIdentifier(cmdBase);
    if (fromCmd) {
      return fromCmd;
    }
    if (KNOWN_PACKAGE_RUNNERS.has(cmdBase) && Array.isArray(entry["args"])) {
      const target = extractRunnerPackageTarget(cmdBase, entry["args"]);
      if (target) {
        const fromPkg = classifyIdentifier(target);
        if (fromPkg) {
          return fromPkg;
        }
      }
    }
  }

  const urlVal = typeof entry["url"] === "string"
    ? entry["url"]
    : typeof entry["serverUrl"] === "string"
      ? entry["serverUrl"]
      : null;
  if (urlVal) {
    const fromHost = classifyUrlHost(urlVal);
    if (fromHost) {
      return fromHost;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Strict whole-file Claude MEMORY.md pointer whitelist
// ---------------------------------------------------------------------------

export interface ClaudeMemoryAnalysis {
  readonly status: "empty" | "pointer_only" | "substantive";
  readonly inspectedNonEmptyLines: number;
}

function isAllowedPointerHeading(line: string): boolean {
  return (
    /^#{1,3}\s+(?:project\s+)?memory(?:\s+(?:pointer|boundary|notes?))?\s*$/i.test(line) ||
    /^#{1,3}\s*(?:项目)?记忆(?:指针|边界|说明)?\s*$/.test(line)
  );
}

function isAllowedAgentCarryPointerLine(line: string): boolean {
  if (line.length > 220) {
    return false;
  }
  const stripped = line.replace(/^[-*]\s+/, "").trim();
  const mentionsAc = /\bac\s+prime\b|agentcarry/i.test(stripped);
  if (!mentionsAc) {
    return false;
  }
  const isGuidance =
    /\b(project\s+rules|task\s+state|verification|handoff|win\s+over|live\s+in|managed\s+by|source\s+of\s+truth|run\s+`?ac\s+prime`?)\b/i.test(
      stripped,
    ) || /(?:项目规范|项目规则|任务状态|验收|交接|统一由|权威|以\s*AgentCarry\s*为准)/.test(stripped);
  return isGuidance;
}

function isAllowedPersonalBoundaryLine(line: string): boolean {
  if (line.length > 220) {
    return false;
  }
  const stripped = line.replace(/^[-*]\s+/, "").trim();
  return (
    /\b(keep\s+this\s+file\s+to\s+personal\s+preferences?|personal\s+preferences?\s+only)\b/i.test(
      stripped,
    ) ||
    /\b(do\s+not|don't|never)\s+(save|store|write|record)\s+project\b/i.test(stripped) ||
    /(?:仅保留个人偏好|只留个人偏好|勿在此(?:记录|保存|写入)项目|不要在此(?:记录|保存|写入)项目)/.test(
      stripped,
    )
  );
}

export function analyzeClaudeMemoryContent(rawText: string): ClaudeMemoryAnalysis {
  const withoutBom = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  const allLines = withoutBom.split(/\r?\n/);
  const inspectedLines = allLines.slice(0, MAX_CLAUDE_MEMORY_INSPECTED_LINES);
  const nonEmptyLines = inspectedLines.map((l) => l.trim()).filter((l) => l.length > 0);

  if (nonEmptyLines.length === 0) {
    return { status: "empty", inspectedNonEmptyLines: 0 };
  }

  const byteLen = Buffer.byteLength(withoutBom, "utf8");
  const hasCodeFence = /(?:^|\n)\s*(?:`{3,}|~{3,})/.test(withoutBom);
  if (
    !hasCodeFence &&
    byteLen <= MAX_POINTER_FILE_BYTES &&
    allLines.length <= MAX_CLAUDE_MEMORY_INSPECTED_LINES &&
    nonEmptyLines.length <= MAX_POINTER_NON_EMPTY_LINES
  ) {
    let hasPointerLine = false;
    let allAllowed = true;
    for (const line of nonEmptyLines) {
      if (isAllowedAgentCarryPointerLine(line)) {
        hasPointerLine = true;
        continue;
      }
      if (isAllowedPointerHeading(line) || isAllowedPersonalBoundaryLine(line)) {
        continue;
      }
      allAllowed = false;
      break;
    }
    if (allAllowed && hasPointerLine) {
      return { status: "pointer_only", inspectedNonEmptyLines: nonEmptyLines.length };
    }
  }

  return { status: "substantive", inspectedNonEmptyLines: nonEmptyLines.length };
}

// ---------------------------------------------------------------------------
// DOC-07 orchestrator
// ---------------------------------------------------------------------------

function readSelectedClaudeMemorySafe(hostHome: string, projectDirName: string): string | null {
  try {
    const claudeDir = join(hostHome, ".claude");
    const claudeStat = lstatSync(claudeDir);
    if (claudeStat.isSymbolicLink() || !claudeStat.isDirectory()) {
      return null;
    }
    const projectsDir = join(claudeDir, "projects");
    const projectsStat = lstatSync(projectsDir);
    if (projectsStat.isSymbolicLink() || !projectsStat.isDirectory()) {
      return null;
    }
    const canonicalProjectsRoot = realpathSync.native(projectsDir);
    const result = readSmallRegularBytesUnderRoot(
      canonicalProjectsRoot,
      `${projectDirName}/memory/MEMORY.md`,
      MAX_CLAUDE_MEMORY_PROBE_BYTES,
      { allowEmpty: true },
    );
    return result.bytes.toString("utf8");
  } catch {
    return null;
  }
}

function hasMemoryBoundaryRuleInRepo(repoRoot: string): boolean {
  for (const rel of ["AGENTS.md", ".cursor/rules/agentcarry.mdc"]) {
    try {
      const res = readSmallRegularBytesUnderRoot(repoRoot, rel, MAX_MCP_CONFIG_PROBE_BYTES, {
        allowEmpty: true,
      });
      if (res.bytes.toString("utf8").includes(DOC07_MEMORY_BOUNDARY_MARKER)) {
        return true;
      }
    } catch {
      // Ignore missing, symlinked, oversized, or unreadable files
    }
  }
  return false;
}

export interface InspectConcurrentMemoryOptions {
  readonly repoRoot: string;
  readonly claudeMemoryProjectDir?: string;
  readonly skipDefaultGlobalConfigs?: boolean;
  /** Internal/test-only host home override; never exposed as a CLI option. */
  readonly memoryHostHome?: string;
}

export function inspectConcurrentMemorySources(
  options: InspectConcurrentMemoryOptions,
): DoctorFinding | null {
  // Always validate caller-supplied --claude-memory eagerly even when skipped,
  // so invalid flags fail deterministically instead of being silently ignored.
  const validatedClaudeDir =
    options.claudeMemoryProjectDir !== undefined
      ? validateClaudeMemoryProjectDir(options.claudeMemoryProjectDir)
      : undefined;

  const matchedRepoSources: string[] = [];
  const matchedRepoRelPaths: string[] = [];
  const matchedCategories = new Set<ExternalMemoryCategory>();

  for (const candidate of REPO_MCP_CONFIG_CANDIDATES) {
    let rawText: string;
    try {
      const res = readSmallRegularBytesUnderRoot(
        options.repoRoot,
        candidate.relPath,
        MAX_MCP_CONFIG_PROBE_BYTES,
        { allowEmpty: true },
      );
      rawText = res.bytes.toString("utf8");
    } catch {
      continue;
    }

    const doc = parseStrictJsoncObject(rawText);
    if (!doc) {
      continue;
    }
    const mcpServers = doc["mcpServers"];
    if (!isPlainRecord(mcpServers)) {
      continue;
    }
    const entries = Object.entries(mcpServers);
    if (entries.length > MAX_MCP_SERVER_ENTRIES) {
      continue;
    }

    let fileMatched = false;
    for (const [serverKey, entry] of entries) {
      const category = classifyExternalMemoryServer(serverKey, entry);
      if (category) {
        matchedCategories.add(category);
        fileMatched = true;
      }
    }
    if (fileMatched) {
      matchedRepoSources.push(candidate.sourceLabel);
      matchedRepoRelPaths.push(candidate.relPath);
    }
  }

  let claudeMemorySubstantiveLines: number | null = null;
  if (validatedClaudeDir !== undefined && !options.skipDefaultGlobalConfigs) {
    const hostHome = options.memoryHostHome ?? homedir();
    const rawMemory = readSelectedClaudeMemorySafe(hostHome, validatedClaudeDir);
    if (rawMemory !== null) {
      const analysis = analyzeClaudeMemoryContent(rawMemory);
      if (analysis.status === "substantive") {
        claudeMemorySubstantiveLines = analysis.inspectedNonEmptyLines;
      }
    }
  }

  if (matchedRepoSources.length === 0 && claudeMemorySubstantiveLines === null) {
    return null;
  }

  const boundaryRulePresent = hasMemoryBoundaryRuleInRepo(options.repoRoot);
  const detailParts: string[] = [];
  if (matchedRepoSources.length > 0) {
    const sortedCategories = [...matchedCategories].sort();
    detailParts.push(
      `repo_mcp_declarations=[${matchedRepoSources.join(", ")}] categories=[${sortedCategories.join(", ")}]`,
    );
  }
  if (claudeMemorySubstantiveLines !== null) {
    detailParts.push(
      `claude_memory=selected(non_pointer_lines=${claudeMemorySubstantiveLines}, max_inspected=${MAX_CLAUDE_MEMORY_INSPECTED_LINES})`,
    );
  }
  detailParts.push(`memory_boundary_rule=${boundaryRulePresent ? "present" : "missing"}`);

  const remediation = boundaryRulePresent
    ? 'Keep host/external memory scoped to personal preferences; AgentCarry and repo docs own project rules, tasks, verification, and handoffs. (DOC-07 scans repo JSON/JSONC MCP declarations and explicitly selected --claude-memory only; global/user-scope MCP configs and .codex/config.toml are not scanned.)'
    : 'Add the Memory Boundary rule via "ac adapter agents-bridge" or "ac adapter cursor-rules" (and import @AGENTS.md from CLAUDE.md if present), and keep host/external memory scoped to personal preferences only. (DOC-07 scans repo JSON/JSONC MCP declarations and explicitly selected --claude-memory only.)';

  // Only populate `path` with a single whitelisted relative repo path when no host file is involved.
  const safePath =
    claudeMemorySubstantiveLines === null && matchedRepoRelPaths.length === 1
      ? matchedRepoRelPaths[0]
      : undefined;

  return {
    ruleId: "DOC-07",
    severity: "info",
    title: "Concurrent memory configuration detected (coexistence guidance)",
    detail: detailParts.join("; "),
    ...(safePath !== undefined ? { path: safePath } : {}),
    remediation,
  };
}
