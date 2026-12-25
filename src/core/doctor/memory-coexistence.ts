import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { UnsafeFileError, readSmallRegularBytesUnderRoot } from "../scope/path-safety.js";
import type { DoctorFinding } from "./doctor.js";

/**
 * Pure read-only concurrent memory coexistence diagnostics (DOC-07 / MEM-COEXIST-01).
 * - Strictly read-only; never mutates repo or host files.
 * - Repo-local scan covers only structured JSON/JSONC MCP config declarations
 *   (`.mcp.json`, `.cursor/mcp.json`, `.gemini/settings.json`).
 * - Host Claude Code MEMORY.md inspection is strictly opt-in via an explicit
 *   single safe project directory segment (`--claude-memory=<dir>`), authorized
 *   once at canonical host home and read via root-pinned `readSmallRegularBytesUnderRoot`
 *   (no re-authorization via target realpath; disabled whenever `skipDefaultGlobalConfigs` is true).
 * - Never echoes memory prose, env values, raw args, URLs/tokens, host paths,
 *   or raw parse/IO errors into findings.
 */

export const MEMORY_BOUNDARY_RULE_MARKER = "Memory Boundary";
export const DOC07_MEMORY_BOUNDARY_MARKER = MEMORY_BOUNDARY_RULE_MARKER;

export const AGENTS_MEMORY_BOUNDARY_RULE =
  "6. **Memory Boundary**: Follow repo docs and approved AgentCarry rules for project conventions, and bound AgentCarry state for tasks/verify/handoffs (re-run `ac prime`). Send rule proposals/handoffs only to `ac` / `carry_memory_propose` / `carry_handoff_save`, never external memory; personal preferences may stay there.";

export const MAX_MCP_CONFIG_PROBE_BYTES = 128 * 1024;
export const MAX_CLAUDE_MEMORY_PROBE_BYTES = 64 * 1024;
export const MAX_CLAUDE_MEMORY_INSPECTED_LINES = 200;
export const MAX_POINTER_FILE_BYTES = 1024;
export const MAX_POINTER_NON_EMPTY_LINES = 6;
export const MAX_JSONC_DEPTH = 32;
export const MAX_JSONC_NODES = 4096;
export const MAX_MCP_SERVER_ENTRIES = 128;

const STRICT_UTF8_DECODER = new TextDecoder("utf-8", { fatal: true });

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
  "conin$",
  "conout$",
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
      'Invalid "--claude-memory" directory name: must be a single safe directory segment without path separators, ".", "..", Windows-forbidden characters, control characters, or reserved device names. Use "--claude-memory=<dir>" when the directory name starts with "-".',
    );
    this.name = "InvalidClaudeMemoryDirError";
  }
}

/**
 * Validates that a caller-provided Claude project directory name is a single safe
 * path segment across Linux, macOS, and Windows (no separators, traversal, drive/UNC
 * markers, Windows-forbidden chars, control chars, or NFKC reserved device names).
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
  if (/[<>:"/\\|?*]/.test(rawDir) || /[\u0000-\u001f\u007f]/.test(rawDir)) {
    throw new InvalidClaudeMemoryDirError();
  }
  if (rawDir.endsWith(".") || rawDir.endsWith(" ")) {
    throw new InvalidClaudeMemoryDirError();
  }
  const normalizedStem = (rawDir.split(".")[0] ?? rawDir).normalize("NFKC").toLowerCase();
  if (WINDOWS_RESERVED_BASENAMES.has(normalizedStem)) {
    throw new InvalidClaudeMemoryDirError();
  }
  return rawDir;
}

/**
 * Strips Markdown fenced code blocks and HTML comments before checking whether
 * a rule file contains an active Memory Boundary clause (prevents comment or
 * example-fence false positives).
 */
export function stripInactiveMarkdownRegions(markdown: string): string {
  const lines = markdown.replace(/\r\n/g, "\n").replace(/\r/g, "\n").split("\n");
  const activeLines: string[] = [];
  let inFence = false;
  let fenceChar = "";
  for (const line of lines) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]![0]!;
      if (!inFence) {
        inFence = true;
        fenceChar = marker;
      } else if (marker === fenceChar) {
        inFence = false;
        fenceChar = "";
      }
      continue;
    }
    if (!inFence) {
      activeLines.push(line);
    }
  }
  let text = activeLines.join("\n");
  let prev = "";
  while (text !== prev) {
    prev = text;
    text = text.replace(/<!--[\s\S]*?-->/g, "");
  }
  const unclosedCommentIdx = text.indexOf("<!--");
  if (unclosedCommentIdx !== -1) {
    text = text.slice(0, unclosedCommentIdx);
  }
  return text;
}

/**
 * Checks whether active (non-fenced, non-commented) Markdown prose contains
 * either the exact canonical Memory Boundary clause or an active Memory Boundary
 * rule binding project rules/handoffs away from external memory.
 */
export function hasActiveMemoryBoundaryRule(markdown: string): boolean {
  const active = stripInactiveMarkdownRegions(markdown);
  if (active.includes(AGENTS_MEMORY_BOUNDARY_RULE)) {
    return true;
  }
  for (const rawLine of active.split("\n")) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }
    if (
      line.includes(MEMORY_BOUNDARY_RULE_MARKER) &&
      /\b(ac|agentcarry|carry_memory_propose|carry_handoff_save)\b/i.test(line) &&
      /\b(external|host)\s+memory\b/i.test(line)
    ) {
      return true;
    }
  }
  return false;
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
  if (typeof rawInput !== "string" || Buffer.byteLength(rawInput, "utf8") > MAX_MCP_CONFIG_PROBE_BYTES) {
    return null;
  }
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
        // Line comment: // ends at LF or CR
        if (next === 0x2f) {
          pos += 2;
          while (pos < len) {
            const c = input.charCodeAt(pos);
            if (c === 0x0a || c === 0x0d) {
              break;
            }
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
// Whitelisted external memory MCP classification (strict shape, no env/arbitrary args)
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

function stripDockerImageTag(rawImage: string): string {
  const trimmed = rawImage.trim();
  if (!trimmed) {
    return "";
  }
  // Remove optional @sha256:... digest first
  const withoutDigest = trimmed.split("@")[0] ?? trimmed;
  const lastSlash = withoutDigest.lastIndexOf("/");
  const lastColon = withoutDigest.lastIndexOf(":");
  // Only strip :tag when ':' appears AFTER the final '/' (preserves registry:port/org/img)
  const withoutTag = lastColon > lastSlash ? withoutDigest.slice(0, lastColon) : withoutDigest;
  return withoutTag.toLowerCase();
}

function stripPackageVersionSuffix(rawPkg: string): string | null {
  const trimmed = rawPkg.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return null;
  }
  // Scoped npm package: @scope/name@1.2.3 -> @scope/name
  if (trimmed.startsWith("@")) {
    const slashIdx = trimmed.indexOf("/");
    if (slashIdx <= 1 || slashIdx === trimmed.length - 1) {
      return null;
    }
    const versionAt = trimmed.indexOf("@", slashIdx + 1);
    const cleaned = (versionAt > 0 ? trimmed.slice(0, versionAt) : trimmed).toLowerCase();
    return cleaned.includes("=") ? null : cleaned;
  }
  // Python / npm version specifiers: pkg==1.0, pkg>=1.0, pkg<=1.0, pkg~=1.0, pkg!=1.0, pkg@1.0
  const versionSplit = /^(?<name>[A-Za-z0-9._-]+)(?:(?:==|>=|<=|~=|!=|@).+)?$/.exec(trimmed);
  if (!versionSplit?.groups?.["name"]) {
    return null;
  }
  return versionSplit.groups["name"].toLowerCase();
}

const EXACT_PACKAGE_OR_BIN_MAP: ReadonlyMap<string, ExternalMemoryCategory> = new Map<
  string,
  ExternalMemoryCategory
>(
  Object.entries({
    mem0: "mem0",
    mem0ai: "mem0",
    "mem0-mcp": "mem0",
    "mem0_mcp": "mem0",
    "mcp-mem0": "mem0",
    "mem0-mcp-server": "mem0",
    openmemory: "mem0",
    "openmemory-mcp": "mem0",
    "openmemory-mcp-server": "mem0",
    "@mem0/mcp": "mem0",
    "@mem0/openmemory": "mem0",
    hindsight: "hindsight",
    "hindsight-mcp": "hindsight",
    hindsight_mcp: "hindsight",
    "mcp-hindsight": "hindsight",
    "hindsight-mcp-server": "hindsight",
    "@vectorize-io/hindsight": "hindsight",
    "@vectorize-io/hindsight-mcp": "hindsight",
    zep: "zep",
    "zep-mcp": "zep",
    "zep_mcp": "zep",
    "mcp-zep": "zep",
    "zep-mcp-server": "zep",
    graphiti: "zep",
    "graphiti-mcp": "zep",
    "graphiti-mcp-server": "zep",
    "@getzep/mcp": "zep",
    "@getzep/zep-mcp": "zep",
    supermemory: "supermemory",
    "supermemory-mcp": "supermemory",
    "mcp-supermemory": "supermemory",
    "supermemory-mcp-server": "supermemory",
    "@supermemory/mcp": "supermemory",
    "basic-memory": "basic-memory",
    basic_memory: "basic-memory",
    basicmemory: "basic-memory",
    letta: "letta",
    "letta-mcp": "letta",
    "letta-mcp-server": "letta",
    memgpt: "letta",
    "@letta-ai/mcp": "letta",
    "@modelcontextprotocol/server-memory": "generic-memory-mcp",
    "server-memory": "generic-memory-mcp",
    "mcp-memory-service": "generic-memory-mcp",
    mcp_memory_service: "generic-memory-mcp",
    "memory-mcp": "generic-memory-mcp",
    "mcp-memory": "generic-memory-mcp",
  }),
);

function classifyExactPackageOrBinary(raw: string): ExternalMemoryCategory | null {
  const norm = raw.trim().toLowerCase();
  if (!norm) {
    return null;
  }
  const exact = EXACT_PACKAGE_OR_BIN_MAP.get(norm);
  if (exact) {
    return exact;
  }
  // Python dotted module roots such as `mem0.mcp_server` or `hindsight_mcp.server`
  if (norm.includes(".") && !norm.includes("/") && !norm.startsWith("@")) {
    const rootMod = norm.split(".")[0] ?? "";
    const fromRoot = EXACT_PACKAGE_OR_BIN_MAP.get(rootMod);
    if (fromRoot) {
      return fromRoot;
    }
  }
  // Scoped official org packages only
  if (norm.startsWith("@mem0/")) {
    return "mem0";
  }
  if (norm.startsWith("@getzep/")) {
    return "zep";
  }
  if (norm.startsWith("@supermemory/")) {
    return "supermemory";
  }
  if (norm.startsWith("@letta-ai/")) {
    return "letta";
  }
  // Symmetric known MCP package prefixes (excludes arbitrary UI libraries like @example/supermemory-ui)
  if (
    norm.startsWith("mem0-mcp") ||
    norm.startsWith("openmemory-mcp")
  ) {
    return "mem0";
  }
  if (norm.startsWith("hindsight-mcp") || norm.startsWith("hindsight_mcp")) {
    return "hindsight";
  }
  if (norm.startsWith("zep-mcp") || norm.startsWith("graphiti-mcp")) {
    return "zep";
  }
  if (norm.startsWith("supermemory-mcp")) {
    return "supermemory";
  }
  return null;
}

function classifyDockerImage(rawImage: string): ExternalMemoryCategory | null {
  const cleaned = stripDockerImageTag(rawImage);
  if (!cleaned) {
    return null;
  }
  const imageName = cleaned.split("/").pop() ?? cleaned;
  return classifyExactPackageOrBinary(imageName);
}

function classifyServerKey(serverKey: string): ExternalMemoryCategory | null {
  const direct = classifyExactPackageOrBinary(serverKey);
  if (direct) {
    return direct;
  }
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

function extractRunnerTargets(runner: string, rawArgs: readonly JsoncValue[]): string[] {
  const args: string[] = [];
  for (const item of rawArgs) {
    if (typeof item !== "string") {
      return [];
    }
    args.push(item);
  }
  if (args.length === 0) {
    return [];
  }

  // 1) python / python3: ONLY accept `-m <module>` (never `-c` scripts or script business args)
  if (runner === "python" || runner === "python3") {
    let i = 0;
    const pyBoolFlags = new Set(["-u", "-B", "-E", "-s", "-S", "-O", "-OO", "-I"]);
    while (i < args.length) {
      const tok = args[i]!.trim();
      if (tok === "-m") {
        const mod = args[i + 1]?.trim();
        const pkg = mod ? stripPackageVersionSuffix(mod) : null;
        return pkg ? [pkg] : [];
      }
      if (pyBoolFlags.has(tok)) {
        i += 1;
        continue;
      }
      return [];
    }
    return [];
  }

  // 2) npx / pnpx / bunx / npm exec / pnpm dlx
  if (
    runner === "npx" ||
    runner === "pnpx" ||
    runner === "bunx" ||
    runner === "npm" ||
    runner === "pnpm"
  ) {
    let i = 0;
    if (runner === "npm") {
      if (args[0] === "exec" || args[0] === "x") {
        i = 1;
      } else {
        return [];
      }
    } else if (runner === "pnpm") {
      if (args[0] === "dlx" || args[0] === "exec") {
        i = 1;
      } else {
        return [];
      }
    }
    const boolFlags = new Set([
      "-y",
      "--yes",
      "-q",
      "--quiet",
      "--no-install",
      "--prefer-offline",
      "--ignore-existing",
    ]);
    while (i < args.length) {
      const tok = args[i]!.trim();
      if (!tok) {
        i += 1;
        continue;
      }
      if (tok === "--") {
        const next = args[i + 1]?.trim();
        const pkg = next ? stripPackageVersionSuffix(next) : null;
        return pkg ? [pkg] : [];
      }
      if (boolFlags.has(tok)) {
        i += 1;
        continue;
      }
      if (tok.startsWith("-")) {
        // Unknown or ambiguous flag (e.g. `-p` / `--package` alters executed command): skip conservatively
        return [];
      }
      const pkg = stripPackageVersionSuffix(tok);
      return pkg ? [pkg] : [];
    }
    return [];
  }

  // 3) uvx / uv (tool run | run) / pipx run
  if (runner === "uvx" || runner === "uv" || runner === "pipx") {
    let i = 0;
    if (runner === "uv") {
      if (args[0] === "tool" && args[1] === "run") {
        i = 2;
      } else if (args[0] === "run") {
        i = 1;
      } else {
        return [];
      }
    } else if (runner === "pipx") {
      if (args[0] === "run") {
        i = 1;
      } else {
        return [];
      }
    }
    const targets: string[] = [];
    const uvBoolFlags = new Set(["-q", "--quiet", "--no-cache", "--refresh", "--isolated", "--no-project"]);
    const uvValueSkipFlags = new Set(["-p", "--python", "--directory", "--project", "--index-url"]);
    const uvPkgFlags = new Set(["--from", "--with"]);
    while (i < args.length) {
      const tok = args[i]!.trim();
      if (!tok) {
        i += 1;
        continue;
      }
      if (tok === "--") {
        const next = args[i + 1]?.trim();
        const pkg = next ? stripPackageVersionSuffix(next) : null;
        if (pkg) {
          targets.push(pkg);
        }
        return targets;
      }
      if (uvBoolFlags.has(tok)) {
        i += 1;
        continue;
      }
      if (tok.startsWith("--from=") || tok.startsWith("--with=")) {
        const val = tok.slice(tok.indexOf("=") + 1);
        const pkg = stripPackageVersionSuffix(val);
        if (pkg) {
          targets.push(pkg);
        }
        i += 1;
        continue;
      }
      if (uvPkgFlags.has(tok)) {
        const val = args[i + 1];
        if (val === undefined) {
          return targets;
        }
        const pkg = stripPackageVersionSuffix(val);
        if (pkg) {
          targets.push(pkg);
        }
        i += 2;
        continue;
      }
      if (uvValueSkipFlags.has(tok)) {
        i += 2;
        continue;
      }
      if (tok.startsWith("--python=") || tok.startsWith("--directory=") || tok.startsWith("--project=")) {
        i += 1;
        continue;
      }
      if (tok.startsWith("-")) {
        // Unknown flag: stop scanning positional args conservatively, return already-collected --from/--with targets
        return targets;
      }
      const pkg = stripPackageVersionSuffix(tok);
      if (pkg) {
        targets.push(pkg);
      }
      return targets;
    }
    return targets;
  }

  // 4) docker run
  if (runner === "docker") {
    if (args[0] !== "run") {
      return [];
    }
    const dockerBoolFlags = new Set(["-i", "-t", "-it", "-ti", "--rm", "-d", "--detach", "--init"]);
    const dockerValueFlags = new Set([
      "-e",
      "--env",
      "--env-file",
      "-v",
      "--volume",
      "-p",
      "--publish",
      "--name",
      "--network",
      "-w",
      "--workdir",
      "-u",
      "--user",
      "--entrypoint",
      "--platform",
      "--restart",
      "--label",
      "-l",
      "--memory",
      "-m",
      "--cpus",
    ]);
    let i = 1;
    while (i < args.length) {
      const tok = args[i]!.trim();
      if (!tok) {
        i += 1;
        continue;
      }
      if (dockerBoolFlags.has(tok)) {
        i += 1;
        continue;
      }
      if (dockerValueFlags.has(tok)) {
        i += 2;
        continue;
      }
      if (tok.startsWith("--") && tok.includes("=")) {
        const flagName = tok.slice(0, tok.indexOf("="));
        if (dockerValueFlags.has(flagName)) {
          i += 1;
          continue;
        }
        return [];
      }
      if (tok.startsWith("-")) {
        return [];
      }
      return [tok];
    }
    return [];
  }

  // 5) node / deno run: only inspect first positional script basename
  if (runner === "node" || runner === "deno") {
    let i = 0;
    if (runner === "deno") {
      if (args[0] !== "run") {
        return [];
      }
      i = 1;
    }
    while (i < args.length) {
      const tok = args[i]!.trim();
      if (!tok) {
        i += 1;
        continue;
      }
      if (tok.startsWith("-")) {
        return [];
      }
      const base = stripExecutablePathAndExt(tok);
      return base ? [base] : [];
    }
    return [];
  }

  return [];
}

function parseStrictHttpUrl(rawUrl: string): URL | null {
  const trimmed = rawUrl.trim();
  // Require explicit `http://` or `https://` authority prefix (reject malformed `https:mem0.ai`)
  if (!/^https?:\/\//i.test(trimmed)) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== "http:" && parsed.protocol !== "https:") || !parsed.hostname) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function classifyUrlHost(parsedUrl: URL): ExternalMemoryCategory | null {
  const host = parsedUrl.hostname.toLowerCase();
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

  // Validate recognizable transport declaration shape BEFORE classifying by key or package
  const commandStr =
    typeof entry["command"] === "string" && entry["command"].trim().length > 0
      ? entry["command"].trim()
      : null;

  const rawUrlVal =
    typeof entry["url"] === "string"
      ? entry["url"]
      : typeof entry["serverUrl"] === "string"
        ? entry["serverUrl"]
        : typeof entry["httpUrl"] === "string"
          ? entry["httpUrl"]
          : null;
  const parsedUrl = rawUrlVal !== null ? parseStrictHttpUrl(rawUrlVal) : null;

  if (commandStr === null && parsedUrl === null) {
    return null;
  }

  const fromKey = classifyServerKey(serverKey);
  if (fromKey) {
    return fromKey;
  }

  if (commandStr !== null) {
    const cmdBase = stripExecutablePathAndExt(commandStr);
    const fromCmd = classifyExactPackageOrBinary(cmdBase);
    if (fromCmd) {
      return fromCmd;
    }
    if (Array.isArray(entry["args"])) {
      const targets = extractRunnerTargets(cmdBase, entry["args"]);
      for (const target of targets) {
        const matched =
          cmdBase === "docker"
            ? classifyDockerImage(target)
            : classifyExactPackageOrBinary(target);
        if (matched) {
          return matched;
        }
      }
    }
  }

  if (parsedUrl !== null) {
    const fromHost = classifyUrlHost(parsedUrl);
    if (fromHost) {
      return fromHost;
    }
  }

  return null;
}

// ---------------------------------------------------------------------------
// Strict whole-line Claude MEMORY.md pointer whitelist
// ---------------------------------------------------------------------------

export interface ClaudeMemoryAnalysis {
  readonly status: "empty" | "empty_within_window" | "pointer_only" | "substantive";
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
  return (
    /^(?:[-*]\s+)?project\s+rules(?:,\s*task\s+state(?:,\s*verification)?)?:\s*run\s+`?ac\s+prime(?:\s+--changed)?`?(?:;\s*the\s+repo\s+and\s+`?ac`?\s+win\s+over\s+anything\s+recalled\s+here)?\.?$/i.test(
      line,
    ) ||
    /^(?:[-*]\s+)?project\s+rules(?:,\s*tasks?(?:,?\s*(?:and\s+)?handoffs?)?)?\s+(?:live\s+in|are\s+managed\s+by)\s+agentcarry\s*\(\s*(?:run\s+)?`?ac\s+prime(?:\s+--changed)?`?\s*\)\.?$/i.test(
      line,
    ) ||
    /^(?:[-*]\s+)?本项目(?:规则|规范)(?:、任务)?(?:[与和]交接)?统一由\s*AgentCarry\s*管理(?:[（(](?:执行\s*)?`?ac\s+prime(?:\s+--changed)?`?[）)])?[。.]?$/.test(
      line,
    )
  );
}

function isAllowedPersonalBoundaryLine(line: string): boolean {
  if (line.length > 220) {
    return false;
  }
  const nounGroup =
    "(?:rules|tasks?|task\\s+state|verification|handoffs?|credentials?)(?:,\\s*(?:rules|tasks?|task\\s+state|verification|handoffs?|credentials?))*(?:,?\\s*(?:or|and)\\s+(?:rules|tasks?|task\\s+state|verification|handoffs?|credentials?))?";
  const keepRe = new RegExp(
    `^(?:[-*]\\s+)?keep\\s+this\\s+file\\s+to\\s+personal\\s+preferences?(?:;\\s*(?:do\\s+not|don't|never)\\s+(?:save|store|write|record)\\s+project\\s+${nounGroup}\\s+here)?\\.?$`,
    "i",
  );
  const forbidRe = new RegExp(
    `^(?:[-*]\\s+)?(?:do\\s+not|don't|never)\\s+(?:save|store|write|record)\\s+project\\s+${nounGroup}\\s+here\\.?$`,
    "i",
  );
  const zhRe =
    /^(?:[-*]\s+)?(?:仅|只)保留个人偏好(?:[；;，,]\s*(?:(?:勿|不要)在此(?:记录|保存|写入)项目(?:规范|规则|任务|状态|进度|凭据)(?:[、,，与和或]+(?:规范|规则|任务|状态|进度|凭据))*))?[。.]?$/;
  return keepRe.test(line) || forbidRe.test(line) || zhRe.test(line);
}

export function analyzeClaudeMemoryContent(rawText: string): ClaudeMemoryAnalysis {
  const withoutBom = rawText.startsWith("\uFEFF") ? rawText.slice(1) : rawText;
  const allLines = withoutBom.split(/\r?\n/);
  const inspectedLines = allLines.slice(0, MAX_CLAUDE_MEMORY_INSPECTED_LINES);
  const nonEmptyLines = inspectedLines.map((l) => l.trim()).filter((l) => l.length > 0);

  if (nonEmptyLines.length === 0) {
    return {
      status: allLines.length > MAX_CLAUDE_MEMORY_INSPECTED_LINES ? "empty_within_window" : "empty",
      inspectedNonEmptyLines: 0,
    };
  }

  const byteLen = Buffer.byteLength(withoutBom, "utf8");
  const hasCodeFence = /(?:^|\n)\s*(?:`{3,}|~{3,})/.test(withoutBom);
  if (
    !hasCodeFence &&
    byteLen <= MAX_POINTER_FILE_BYTES &&
    allLines.length <= MAX_CLAUDE_MEMORY_INSPECTED_LINES &&
    nonEmptyLines.length <= MAX_POINTER_NON_EMPTY_LINES
  ) {
    let headingCount = 0;
    let pointerCount = 0;
    let boundaryCount = 0;
    let allAllowed = true;
    for (const line of nonEmptyLines) {
      if (isAllowedPointerHeading(line)) {
        headingCount += 1;
        if (headingCount > 1) {
          allAllowed = false;
          break;
        }
        continue;
      }
      if (isAllowedAgentCarryPointerLine(line)) {
        pointerCount += 1;
        if (pointerCount > 2) {
          allAllowed = false;
          break;
        }
        continue;
      }
      if (isAllowedPersonalBoundaryLine(line)) {
        boundaryCount += 1;
        if (boundaryCount > 2) {
          allAllowed = false;
          break;
        }
        continue;
      }
      allAllowed = false;
      break;
    }
    if (allAllowed && pointerCount >= 1) {
      return { status: "pointer_only", inspectedNonEmptyLines: nonEmptyLines.length };
    }
  }

  return { status: "substantive", inspectedNonEmptyLines: nonEmptyLines.length };
}

// ---------------------------------------------------------------------------
// DOC-07 orchestrator
// ---------------------------------------------------------------------------

type SelectedClaudeMemoryProbeResult =
  | { readonly kind: "absent" }
  | { readonly kind: "oversize" }
  | { readonly kind: "content"; readonly text: string };

function readSelectedClaudeMemorySafe(
  hostHome: string,
  projectDirName: string,
): SelectedClaudeMemoryProbeResult {
  try {
    // Authorize canonical host home ONCE; pin every segment under it via readSmallRegularBytesUnderRoot
    // so `.claude`, `projects`, `<dir>`, `memory`, and `MEMORY.md` cannot escape via symlink or swap.
    const canonicalHostHome = realpathSync.native(hostHome);
    const result = readSmallRegularBytesUnderRoot(
      canonicalHostHome,
      `.claude/projects/${projectDirName}/memory/MEMORY.md`,
      MAX_CLAUDE_MEMORY_PROBE_BYTES,
      { allowEmpty: true },
    );
    const text = STRICT_UTF8_DECODER.decode(result.bytes);
    return { kind: "content", text };
  } catch (error) {
    if (error instanceof UnsafeFileError && error.code === "FILE_TOO_LARGE") {
      return { kind: "oversize" };
    }
    return { kind: "absent" };
  }
}

function hasMemoryBoundaryRuleInRepo(repoRoot: string): boolean {
  for (const rel of ["AGENTS.md", ".cursor/rules/agentcarry.mdc"]) {
    try {
      const res = readSmallRegularBytesUnderRoot(repoRoot, rel, MAX_MCP_CONFIG_PROBE_BYTES, {
        allowEmpty: true,
      });
      const text = STRICT_UTF8_DECODER.decode(res.bytes);
      if (hasActiveMemoryBoundaryRule(text)) {
        return true;
      }
    } catch {
      // Ignore missing, symlinked, invalid UTF-8, oversized, or unreadable files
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
      rawText = STRICT_UTF8_DECODER.decode(res.bytes);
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

  let claudeMemoryFindingDetail: string | null = null;
  if (validatedClaudeDir !== undefined && !options.skipDefaultGlobalConfigs) {
    const hostHome = options.memoryHostHome ?? homedir();
    const probe = readSelectedClaudeMemorySafe(hostHome, validatedClaudeDir);
    if (probe.kind === "oversize") {
      claudeMemoryFindingDetail = `claude_memory=selected(oversize=true, max_bytes=${MAX_CLAUDE_MEMORY_PROBE_BYTES})`;
    } else if (probe.kind === "content") {
      const analysis = analyzeClaudeMemoryContent(probe.text);
      if (analysis.status === "substantive") {
        claudeMemoryFindingDetail = `claude_memory=selected(inspected_non_empty_lines=${analysis.inspectedNonEmptyLines}, max_inspected=${MAX_CLAUDE_MEMORY_INSPECTED_LINES})`;
      }
    }
  }

  if (matchedRepoSources.length === 0 && claudeMemoryFindingDetail === null) {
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
  if (claudeMemoryFindingDetail !== null) {
    detailParts.push(claudeMemoryFindingDetail);
  }
  detailParts.push(`memory_boundary_rule=${boundaryRulePresent ? "present" : "missing"}`);

  const remediation = boundaryRulePresent
    ? 'Keep host/external memory scoped to personal preferences; AgentCarry and repo docs own project rules, tasks, verification, and handoffs. (DOC-07 scans .mcp.json, .cursor/mcp.json, .gemini/settings.json, and explicitly selected --claude-memory=<dir> only; global/user-scope MCP configs, .codex/config.toml, and symlinked host dirs are not scanned.)'
    : 'Add the Memory Boundary rule via "ac adapter agents-bridge" or "ac adapter cursor-rules" (and import @AGENTS.md from CLAUDE.md if present), and keep host/external memory scoped to personal preferences only. (DOC-07 scans .mcp.json, .cursor/mcp.json, .gemini/settings.json, and explicitly selected --claude-memory=<dir> only.)';

  const safePath =
    claudeMemoryFindingDetail === null && matchedRepoRelPaths.length === 1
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
