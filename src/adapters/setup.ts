import { accessSync, constants, existsSync, lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  NotAGitRepositoryError,
  ScopeNotInitializedError,
  initProject,
  publishFileExclusiveUnderRoot,
  readSmallRegularFileUnderRoot,
  resolveBoundScope,
  resolveCanonicalPath,
  resolveGitContext,
} from "../core/index.js";
import { renderClaudeCodeHookConfig } from "./claude-code.js";
import { MEMORY_BOUNDARY_RULE_MARKER, renderAgentsRulesBridge } from "./codex-cli.js";
import {
  renderCursorMcpConfig,
  renderCursorRulesMdc,
  renderGeminiCliConfig,
} from "./ecosystem-hosts.js";

export type SetupHostId =
  | "claude-code"
  | "codex-cli"
  | "cursor"
  | "antigravity"
  | "opencode"
  | "omp"
  | "pi"
  | "hermes"
  | "openclaw"
  | "gemini-cli";

export const SUPPORTED_SETUP_HOSTS: readonly SetupHostId[] = [
  "claude-code",
  "codex-cli",
  "cursor",
  "antigravity",
  "opencode",
  "omp",
  "pi",
  "hermes",
  "openclaw",
  "gemini-cli",
];

export type SetupActionStatus =
  | "ready_to_apply"
  | "already_configured"
  | "manual_merge_required"
  | "manual_only"
  | "blocked";

export type SetupActionKind =
  | "init_repo"
  | "install_shared_skill"
  | "write_claude_hook"
  | "write_cursor_mcp"
  | "write_cursor_rules"
  | "write_gemini_mcp"
  | "write_agents_bridge"
  | "manual_host_config";

export interface DetectedHostStatus {
  readonly hostId: SetupHostId;
  readonly displayName: string;
  readonly verified: boolean;
  readonly detected: boolean;
  readonly signals: readonly string[];
}

export interface SetupRepositoryStatus {
  readonly cwd: string;
  readonly isGitRepo: boolean;
  readonly repoRoot?: string;
  readonly gitRef?: string;
  readonly initialized: boolean;
  readonly scopeBound: boolean;
  readonly projectId?: string;
  readonly scopeId?: string;
}

export interface SetupSharedSkillStatus {
  readonly targetPath: string;
  readonly state:
    | "missing"
    | "installed"
    | "linked"
    | "custom_or_outdated"
    | "unsafe_symlink"
    | "source_missing";
}

export interface SetupPlanAction {
  readonly id: string;
  readonly kind: SetupActionKind;
  readonly hostId?: SetupHostId;
  readonly scope: "repo" | "user_skill" | "manual";
  readonly targetPath: string;
  readonly status: SetupActionStatus;
  readonly summary: string;
  readonly manualCommand?: string;
  /** Internal payload for safe exclusive writes; omitted from JSON serialization. */
  readonly contentToWrite?: string;
  readonly authorizedRoot?: string;
  readonly relativeTarget?: string;
}

export interface SetupInspectResult {
  readonly repository: SetupRepositoryStatus;
  readonly detectedHosts: readonly DetectedHostStatus[];
  readonly selectedHosts: readonly SetupHostId[];
  readonly sharedSkill: SetupSharedSkillStatus;
  readonly actions: readonly SetupPlanAction[];
}

export interface SetupApplyActionOutcome {
  readonly id: string;
  readonly kind: SetupActionKind;
  readonly targetPath: string;
  readonly outcome: "applied" | "skipped_already_configured" | "manual_required" | "failed";
  readonly detail: string;
  readonly manualCommand?: string;
}

export interface SetupApplyResult {
  readonly inspect: SetupInspectResult;
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly manualCount: number;
  readonly failedCount: number;
  readonly outcomes: readonly SetupApplyActionOutcome[];
}

export interface SetupOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly agentCarryHomeDir?: string;
  readonly pathEnv?: string;
  readonly pathextEnv?: string;
  readonly platform?: NodeJS.Platform;
  readonly command?: string;
  readonly hosts?: readonly SetupHostId[];
  readonly includeInit?: boolean;
  readonly includeSkill?: boolean;
  readonly bundledSkillPath?: string;
}

interface HostProbeSpec {
  readonly hostId: SetupHostId;
  readonly displayName: string;
  readonly verified: boolean;
  readonly binaries: readonly string[];
  readonly homeMarkers: readonly string[];
  readonly repoMarkers: readonly string[];
}

const HOST_PROBES: readonly HostProbeSpec[] = [
  {
    hostId: "claude-code",
    displayName: "Claude Code",
    verified: true,
    binaries: ["claude"],
    homeMarkers: [".claude"],
    repoMarkers: [".claude"],
  },
  {
    hostId: "codex-cli",
    displayName: "Codex CLI",
    verified: true,
    binaries: ["codex"],
    homeMarkers: [".codex"],
    repoMarkers: [],
  },
  {
    hostId: "cursor",
    displayName: "Cursor",
    verified: true,
    binaries: ["cursor", "cursor-agent"],
    homeMarkers: [".cursor"],
    repoMarkers: [".cursor"],
  },
  {
    hostId: "antigravity",
    displayName: "Google Antigravity",
    verified: true,
    binaries: ["agy", "antigravity"],
    homeMarkers: [join(".gemini", "antigravity")],
    repoMarkers: [],
  },
  {
    hostId: "opencode",
    displayName: "OpenCode",
    verified: true,
    binaries: ["opencode"],
    homeMarkers: [join(".config", "opencode")],
    repoMarkers: [],
  },
  {
    hostId: "omp",
    displayName: "OMP (oh-my-pi)",
    verified: true,
    binaries: ["omp"],
    homeMarkers: [".omp"],
    repoMarkers: [],
  },
  {
    hostId: "pi",
    displayName: "Pi Coding Agent",
    verified: true,
    binaries: ["pi"],
    homeMarkers: [".pi"],
    repoMarkers: [],
  },
  {
    hostId: "hermes",
    displayName: "Hermes Agent",
    verified: true,
    binaries: ["hermes"],
    homeMarkers: [".hermes"],
    repoMarkers: [],
  },
  {
    hostId: "openclaw",
    displayName: "OpenClaw",
    verified: true,
    binaries: ["openclaw"],
    homeMarkers: [".openclaw"],
    repoMarkers: [],
  },
  {
    hostId: "gemini-cli",
    displayName: "Gemini CLI",
    verified: false,
    binaries: ["gemini"],
    homeMarkers: [join(".gemini", "settings.json")],
    repoMarkers: [".gemini"],
  },
];

const DEFAULT_BUNDLED_SKILL_PATH = fileURLToPath(
  new URL("../../skills/agentcarry/SKILL.md", import.meta.url),
);

const MAX_CONFIG_PROBE_BYTES = 128 * 1024;

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

function findExecutableOnPath(
  binaryName: string,
  pathEnv: string,
  platform: NodeJS.Platform,
  pathextEnv: string,
): string | null {
  if (!pathEnv.trim()) {
    return null;
  }
  const sep = platform === "win32" ? ";" : delimiter;
  const dirs = pathEnv
    .split(sep)
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
  const exts =
    platform === "win32"
      ? pathextEnv
          .split(";")
          .map((ext) => ext.trim())
          .filter((ext) => ext.length > 0)
      : [""];

  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = join(dir, `${binaryName}${ext}`);
      try {
        if (platform === "win32") {
          accessSync(candidate, constants.F_OK);
        } else {
          accessSync(candidate, constants.X_OK);
        }
        const stat = lstatSync(candidate);
        if (!stat.isDirectory()) {
          return candidate;
        }
      } catch {
        // Keep scanning remaining PATH directories.
      }
    }
  }
  return null;
}

function detectHosts(args: {
  readonly homeDir: string;
  readonly repoRoot?: string;
  readonly pathEnv: string;
  readonly pathextEnv: string;
  readonly platform: NodeJS.Platform;
}): DetectedHostStatus[] {
  return HOST_PROBES.map((spec) => {
    const signals: string[] = [];
    for (const bin of spec.binaries) {
      if (findExecutableOnPath(bin, args.pathEnv, args.platform, args.pathextEnv)) {
        signals.push(`bin:${bin}`);
      }
    }
    for (const marker of spec.homeMarkers) {
      if (existsSync(join(args.homeDir, marker))) {
        signals.push(`home:${marker.replace(/\\/g, "/")}`);
      }
    }
    if (args.repoRoot) {
      for (const marker of spec.repoMarkers) {
        if (existsSync(join(args.repoRoot, marker))) {
          signals.push(`repo:${marker.replace(/\\/g, "/")}`);
        }
      }
    }
    return {
      hostId: spec.hostId,
      displayName: spec.displayName,
      verified: spec.verified,
      detected: signals.length > 0,
      signals,
    };
  });
}

function inspectRepoFileState(
  repoRoot: string,
  relativeTarget: string,
  configuredMatcher: (content: string) => boolean,
): "missing" | "already_configured" | "manual_merge_required" | "unsafe_symlink" {
  const fullPath = join(repoRoot, relativeTarget);
  try {
    const lst = lstatSync(fullPath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return "unsafe_symlink";
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return "missing";
    }
    return "unsafe_symlink";
  }

  try {
    const content = readSmallRegularFileUnderRoot(repoRoot, relativeTarget, MAX_CONFIG_PROBE_BYTES, {
      allowEmpty: true,
    });
    return configuredMatcher(content) ? "already_configured" : "manual_merge_required";
  } catch {
    return "unsafe_symlink";
  }
}

function inspectSharedSkill(
  homeDir: string,
  bundledSkillPath: string,
): { readonly status: SetupSharedSkillStatus; readonly bundledContent?: string } {
  const canonicalHome = existsSync(homeDir) ? resolveCanonicalPath(homeDir) : resolve(homeDir);
  const relativeTarget = ".agents/skills/agentcarry/SKILL.md";
  const targetPath = join(canonicalHome, ".agents", "skills", "agentcarry", "SKILL.md");

  let bundledContent: string;
  try {
    bundledContent = readFileSync(bundledSkillPath, "utf8");
  } catch {
    return {
      status: {
        targetPath,
        state: "source_missing",
      },
    };
  }

  const skillDir = join(canonicalHome, ".agents", "skills", "agentcarry");
  let isExternallyLinked = false;
  try {
    if (lstatSync(skillDir).isSymbolicLink()) {
      isExternallyLinked = true;
    }
  } catch {
    // Missing directory is fine; checked below.
  }

  try {
    const lst = lstatSync(targetPath);
    if (lst.isSymbolicLink()) {
      isExternallyLinked = true;
    } else if (!lst.isFile()) {
      return {
        status: { targetPath, state: "unsafe_symlink" },
        bundledContent,
      };
    }
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return {
        status: { targetPath, state: isExternallyLinked ? "unsafe_symlink" : "missing" },
        bundledContent,
      };
    }
    return {
      status: { targetPath, state: "unsafe_symlink" },
      bundledContent,
    };
  }

  // Symlinked user skills (e.g. dotfiles / skill managers) are recognized read-only and never overwritten.
  if (isExternallyLinked) {
    try {
      const resolved = resolveCanonicalPath(targetPath);
      const stat = lstatSync(resolved);
      if (stat.isFile()) {
        return {
          status: { targetPath, state: "linked" },
          bundledContent,
        };
      }
    } catch {
      // Dangling or inaccessible symlink falls through to unsafe_symlink.
    }
    return {
      status: { targetPath, state: "unsafe_symlink" },
      bundledContent,
    };
  }

  try {
    const existing = readSmallRegularFileUnderRoot(
      canonicalHome,
      relativeTarget,
      MAX_CONFIG_PROBE_BYTES,
      { allowEmpty: true },
    );
    const matches = normalizeLineEndings(existing) === normalizeLineEndings(bundledContent);
    return {
      status: {
        targetPath,
        state: matches ? "installed" : "custom_or_outdated",
      },
      bundledContent,
    };
  } catch {
    return {
      status: { targetPath, state: "unsafe_symlink" },
      bundledContent,
    };
  }
}

function inspectRepository(cwd: string, agentCarryHomeDir?: string): SetupRepositoryStatus {
  const resolvedCwd = resolve(cwd);
  let git;
  try {
    git = resolveGitContext(resolvedCwd);
  } catch (error) {
    if (error instanceof NotAGitRepositoryError) {
      return {
        cwd: resolvedCwd,
        isGitRepo: false,
        initialized: false,
        scopeBound: false,
      };
    }
    throw error;
  }

  const manifestPath = join(git.worktreePath, ".agentcarry", "project.toml");
  const hasManifest = existsSync(manifestPath);
  if (!hasManifest) {
    return {
      cwd: resolvedCwd,
      isGitRepo: true,
      repoRoot: git.worktreePath,
      gitRef: git.gitRef,
      initialized: false,
      scopeBound: false,
    };
  }

  try {
    const bound = resolveBoundScope({
      cwd: resolvedCwd,
      ...(agentCarryHomeDir ? { homeDir: agentCarryHomeDir } : {}),
    });
    return {
      cwd: resolvedCwd,
      isGitRepo: true,
      repoRoot: git.worktreePath,
      gitRef: git.gitRef,
      initialized: true,
      scopeBound: true,
      projectId: bound.projectId,
      scopeId: bound.scopeId,
    };
  } catch (error) {
    if (error instanceof ScopeNotInitializedError) {
      return {
        cwd: resolvedCwd,
        isGitRepo: true,
        repoRoot: git.worktreePath,
        gitRef: git.gitRef,
        initialized: true,
        scopeBound: false,
      };
    }
    throw error;
  }
}

export function inspectSetup(options: SetupOptions = {}): SetupInspectResult {
  const cwd = resolve(options.cwd ?? process.cwd());
  const homeDir = resolve(options.homeDir ?? homedir());
  const platform = options.platform ?? process.platform;
  const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  const pathextEnv = options.pathextEnv ?? process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM";
  const command = options.command ?? "ac";
  const includeInit = options.includeInit ?? true;
  const includeSkill = options.includeSkill ?? true;
  const bundledSkillPath = options.bundledSkillPath ?? DEFAULT_BUNDLED_SKILL_PATH;

  const repository = inspectRepository(cwd, options.agentCarryHomeDir);
  const detectedHosts = detectHosts({
    homeDir,
    ...(repository.repoRoot ? { repoRoot: repository.repoRoot } : {}),
    pathEnv,
    pathextEnv,
    platform,
  });

  const selectedHosts: SetupHostId[] =
    options.hosts !== undefined
      ? [...new Set(options.hosts)]
      : detectedHosts.filter((h) => h.detected).map((h) => h.hostId);

  const skillProbe = inspectSharedSkill(homeDir, bundledSkillPath);
  const actions: SetupPlanAction[] = [];

  if (includeInit) {
    if (!repository.isGitRepo) {
      actions.push({
        id: "init-repo",
        kind: "init_repo",
        scope: "repo",
        targetPath: join(cwd, ".agentcarry", "project.toml"),
        status: "blocked",
        summary: "Current directory is not inside a Git repository; run inside a Git repo to initialize.",
      });
    } else if (repository.initialized && repository.scopeBound) {
      actions.push({
        id: "init-repo",
        kind: "init_repo",
        scope: "repo",
        targetPath: join(repository.repoRoot!, ".agentcarry", "project.toml"),
        status: "already_configured",
        summary: `Repository initialized and bound to scope ${repository.scopeId}.`,
      });
    } else {
      actions.push({
        id: "init-repo",
        kind: "init_repo",
        scope: "repo",
        targetPath: join(repository.repoRoot!, ".agentcarry", "project.toml"),
        status: "ready_to_apply",
        summary: repository.initialized
          ? "Bind current worktree/branch scope via `ac init`."
          : "Initialize `.agentcarry/project.toml` and bind current Git worktree/branch scope.",
        manualCommand: "ac init",
      });
    }
  }

  if (includeSkill) {
    const canonicalHome = existsSync(homeDir) ? resolveCanonicalPath(homeDir) : homeDir;
    const relSkill = ".agents/skills/agentcarry/SKILL.md";
    if (skillProbe.status.state === "installed" || skillProbe.status.state === "linked") {
      actions.push({
        id: "shared-skill",
        kind: "install_shared_skill",
        scope: "user_skill",
        targetPath: skillProbe.status.targetPath,
        status: "already_configured",
        summary:
          skillProbe.status.state === "linked"
            ? "Universal AgentCarry SKILL.md is linked externally (left untouched)."
            : "Universal AgentCarry SKILL.md is installed and up to date.",
      });
    } else if (skillProbe.status.state === "missing" && skillProbe.bundledContent) {
      actions.push({
        id: "shared-skill",
        kind: "install_shared_skill",
        scope: "user_skill",
        targetPath: skillProbe.status.targetPath,
        status: "ready_to_apply",
        summary: "Install universal AgentCarry SKILL.md for OpenCode / OMP / Antigravity / skill-aware agents.",
        contentToWrite: skillProbe.bundledContent,
        authorizedRoot: canonicalHome,
        relativeTarget: relSkill,
      });
    } else if (skillProbe.status.state === "custom_or_outdated") {
      actions.push({
        id: "shared-skill",
        kind: "install_shared_skill",
        scope: "user_skill",
        targetPath: skillProbe.status.targetPath,
        status: "manual_merge_required",
        summary: "Existing SKILL.md differs from bundled version; refusing to overwrite automatically.",
      });
    } else {
      actions.push({
        id: "shared-skill",
        kind: "install_shared_skill",
        scope: "user_skill",
        targetPath: skillProbe.status.targetPath,
        status: "blocked",
        summary:
          skillProbe.status.state === "unsafe_symlink"
            ? "Refusing to touch symlinked or non-regular SKILL.md target."
            : "Bundled SKILL.md source file was not found.",
      });
    }
  }

  const repoRoot = repository.repoRoot;
  let agentsBridgeAdded = false;

  const maybeAddAgentsBridge = (hostId: SetupHostId): void => {
    if (!repoRoot || agentsBridgeAdded) {
      return;
    }
    agentsBridgeAdded = true;
    const rel = "AGENTS.md";
    const state = inspectRepoFileState(
      repoRoot,
      rel,
      (content) =>
        /AgentCarry|ac prime/i.test(content) && content.includes(MEMORY_BOUNDARY_RULE_MARKER),
    );
    const targetPath = join(repoRoot, rel);
    if (state === "missing") {
      actions.push({
        id: "repo-agents-bridge",
        kind: "write_agents_bridge",
        hostId,
        scope: "repo",
        targetPath,
        status: "ready_to_apply",
        summary: "Create AGENTS.md continuity bridge for CLI/IDE agents.",
        manualCommand: "ac adapter agents-bridge",
        contentToWrite: renderAgentsRulesBridge(),
        authorizedRoot: repoRoot,
        relativeTarget: rel,
      });
    } else if (state === "already_configured") {
      actions.push({
        id: "repo-agents-bridge",
        kind: "write_agents_bridge",
        hostId,
        scope: "repo",
        targetPath,
        status: "already_configured",
        summary: "AGENTS.md already references AgentCarry.",
      });
    } else if (state === "manual_merge_required") {
      actions.push({
        id: "repo-agents-bridge",
        kind: "write_agents_bridge",
        hostId,
        scope: "repo",
        targetPath,
        status: "manual_merge_required",
        summary:
          "AGENTS.md already exists without full AgentCarry bridge (including Memory Boundary); merge snippet manually.",
        manualCommand: "ac adapter agents-bridge",
      });
    } else {
      actions.push({
        id: "repo-agents-bridge",
        kind: "write_agents_bridge",
        hostId,
        scope: "repo",
        targetPath,
        status: "blocked",
        summary: "AGENTS.md is a symlink or unreadable; refusing to write.",
      });
    }
  };

  for (const hostId of selectedHosts) {
    if (hostId === "claude-code" && repoRoot) {
      const rel = ".claude/settings.local.json";
      const targetPath = join(repoRoot, ".claude", "settings.local.json");
      const state = inspectRepoFileState(
        repoRoot,
        rel,
        (content) => /claude-session-start|agentcarry/i.test(content),
      );
      actions.push({
        id: "host-claude-hook",
        kind: "write_claude_hook",
        hostId,
        scope: "repo",
        targetPath,
        status:
          state === "missing"
            ? "ready_to_apply"
            : state === "already_configured"
              ? "already_configured"
              : state === "manual_merge_required"
                ? "manual_merge_required"
                : "blocked",
        summary:
          state === "missing"
            ? "Create project-local Claude Code SessionStart hook (.claude/settings.local.json)."
            : state === "already_configured"
              ? "Claude Code SessionStart hook is already configured."
              : state === "manual_merge_required"
                ? "Existing .claude/settings.local.json found; merge hook snippet manually."
                : "Refusing to write symlinked .claude/settings.local.json.",
        manualCommand: "ac adapter claude-config",
        ...(state === "missing"
          ? {
              contentToWrite: renderClaudeCodeHookConfig({
                command: `${command} hook claude-session-start`,
              }),
              authorizedRoot: repoRoot,
              relativeTarget: rel,
            }
          : {}),
      });
    }

    if (hostId === "cursor" && repoRoot) {
      const mcpRel = ".cursor/mcp.json";
      const mcpPath = join(repoRoot, ".cursor", "mcp.json");
      const mcpState = inspectRepoFileState(repoRoot, mcpRel, (content) =>
        /agentcarry/i.test(content),
      );
      actions.push({
        id: "host-cursor-mcp",
        kind: "write_cursor_mcp",
        hostId,
        scope: "repo",
        targetPath: mcpPath,
        status:
          mcpState === "missing"
            ? "ready_to_apply"
            : mcpState === "already_configured"
              ? "already_configured"
              : mcpState === "manual_merge_required"
                ? "manual_merge_required"
                : "blocked",
        summary:
          mcpState === "missing"
            ? "Create project-local Cursor MCP config (.cursor/mcp.json)."
            : mcpState === "already_configured"
              ? "Cursor MCP config already references AgentCarry."
              : mcpState === "manual_merge_required"
                ? "Existing .cursor/mcp.json found; merge snippet manually."
                : "Refusing to write symlinked .cursor/mcp.json.",
        manualCommand: "ac adapter cursor-config",
        ...(mcpState === "missing"
          ? {
              contentToWrite: renderCursorMcpConfig({ command }),
              authorizedRoot: repoRoot,
              relativeTarget: mcpRel,
            }
          : {}),
      });

      const rulesRel = ".cursor/rules/agentcarry.mdc";
      const rulesPath = join(repoRoot, ".cursor", "rules", "agentcarry.mdc");
      const rulesState = inspectRepoFileState(
        repoRoot,
        rulesRel,
        (content) =>
          /AgentCarry|carry_prime/i.test(content) && content.includes(MEMORY_BOUNDARY_RULE_MARKER),
      );
      actions.push({
        id: "host-cursor-rules",
        kind: "write_cursor_rules",
        hostId,
        scope: "repo",
        targetPath: rulesPath,
        status:
          rulesState === "missing"
            ? "ready_to_apply"
            : rulesState === "already_configured"
              ? "already_configured"
              : rulesState === "manual_merge_required"
                ? "manual_merge_required"
                : "blocked",
        summary:
          rulesState === "missing"
            ? "Create Cursor continuity rule (.cursor/rules/agentcarry.mdc)."
            : rulesState === "already_configured"
              ? "Cursor continuity rule is already present."
              : rulesState === "manual_merge_required"
                ? "Existing .cursor/rules/agentcarry.mdc differs; review manually."
                : "Refusing to write symlinked .cursor/rules/agentcarry.mdc.",
        manualCommand: "ac adapter cursor-rules",
        ...(rulesState === "missing"
          ? {
              contentToWrite: renderCursorRulesMdc(),
              authorizedRoot: repoRoot,
              relativeTarget: rulesRel,
            }
          : {}),
      });
    }

    if (hostId === "gemini-cli" && repoRoot) {
      const rel = ".gemini/settings.json";
      const targetPath = join(repoRoot, ".gemini", "settings.json");
      const state = inspectRepoFileState(repoRoot, rel, (content) => /agentcarry/i.test(content));
      actions.push({
        id: "host-gemini-mcp",
        kind: "write_gemini_mcp",
        hostId,
        scope: "repo",
        targetPath,
        status:
          state === "missing"
            ? "ready_to_apply"
            : state === "already_configured"
              ? "already_configured"
              : state === "manual_merge_required"
                ? "manual_merge_required"
                : "blocked",
        summary:
          state === "missing"
            ? "Create project-local Gemini CLI MCP config (.gemini/settings.json, trust: false)."
            : state === "already_configured"
              ? "Gemini CLI config already references AgentCarry."
              : state === "manual_merge_required"
                ? "Existing .gemini/settings.json found; merge snippet manually."
                : "Refusing to write symlinked .gemini/settings.json.",
        manualCommand: "ac adapter gemini-config",
        ...(state === "missing"
          ? {
              contentToWrite: renderGeminiCliConfig({ command }),
              authorizedRoot: repoRoot,
              relativeTarget: rel,
            }
          : {}),
      });
      maybeAddAgentsBridge(hostId);
    }

    if (hostId === "codex-cli") {
      maybeAddAgentsBridge(hostId);
      actions.push({
        id: "host-codex-global-mcp",
        kind: "manual_host_config",
        hostId,
        scope: "manual",
        targetPath: join(homeDir, ".codex", "config.toml"),
        status: "manual_only",
        summary:
          "Global Codex config is never auto-edited; paste snippet from `ac adapter codex-config`.",
        manualCommand: "ac adapter codex-config",
      });
    }

    if (hostId === "antigravity") {
      maybeAddAgentsBridge(hostId);
      actions.push({
        id: "host-antigravity-global-mcp",
        kind: "manual_host_config",
        hostId,
        scope: "manual",
        targetPath: join(homeDir, ".gemini", "antigravity", "mcp_config.json"),
        status: "manual_only",
        summary:
          "Global Antigravity MCP config is never auto-edited; paste snippet from `ac adapter antigravity-config`.",
        manualCommand: "ac adapter antigravity-config",
      });
    }

    if (hostId === "opencode" || hostId === "omp") {
      maybeAddAgentsBridge(hostId);
    }

    if (hostId === "pi") {
      maybeAddAgentsBridge(hostId);
      actions.push({
        id: "host-pi-global-mcp",
        kind: "manual_host_config",
        hostId,
        scope: "manual",
        targetPath: join(homeDir, ".pi", "agent", "settings.json"),
        status: "manual_only",
        summary:
          "Global Pi config is never auto-edited; register stdio `ac mcp` via `pi mcp` and keep AGENTS.md + universal SKILL.md active.",
        manualCommand: "ac adapter agents-bridge",
      });
    }

    if (hostId === "hermes") {
      maybeAddAgentsBridge(hostId);
      actions.push({
        id: "host-hermes-global-mcp",
        kind: "manual_host_config",
        hostId,
        scope: "manual",
        targetPath: join(homeDir, ".hermes", "config.yaml"),
        status: "manual_only",
        summary:
          "Global Hermes config is never auto-edited; register stdio `ac mcp` in ~/.hermes/config.yaml and link SKILL.md into ~/.hermes/skills/agentcarry/.",
        manualCommand: "ac adapter agents-bridge",
      });
    }

    if (hostId === "openclaw") {
      maybeAddAgentsBridge(hostId);
      actions.push({
        id: "host-openclaw-global-mcp",
        kind: "manual_host_config",
        hostId,
        scope: "manual",
        targetPath: join(homeDir, ".openclaw", "skills", "agentcarry", "SKILL.md"),
        status: "manual_only",
        summary:
          "Global OpenClaw config is never auto-edited; register stdio `ac mcp` via `openclaw mcp add` and link SKILL.md into ~/.openclaw/skills/agentcarry/.",
        manualCommand: "ac adapter agents-bridge",
      });
    }
  }

  return {
    repository,
    detectedHosts,
    selectedHosts,
    sharedSkill: skillProbe.status,
    actions,
  };
}

export function applySetup(options: SetupOptions = {}): SetupApplyResult {
  const inspect = inspectSetup(options);
  const outcomes: SetupApplyActionOutcome[] = [];
  let appliedCount = 0;
  let skippedCount = 0;
  let manualCount = 0;
  let failedCount = 0;

  for (const action of inspect.actions) {
    if (action.status === "already_configured") {
      skippedCount += 1;
      outcomes.push({
        id: action.id,
        kind: action.kind,
        targetPath: action.targetPath,
        outcome: "skipped_already_configured",
        detail: action.summary,
      });
      continue;
    }

    if (action.status === "manual_merge_required" || action.status === "manual_only") {
      manualCount += 1;
      outcomes.push({
        id: action.id,
        kind: action.kind,
        targetPath: action.targetPath,
        outcome: "manual_required",
        detail: action.summary,
        ...(action.manualCommand ? { manualCommand: action.manualCommand } : {}),
      });
      continue;
    }

    if (action.status === "blocked") {
      failedCount += 1;
      outcomes.push({
        id: action.id,
        kind: action.kind,
        targetPath: action.targetPath,
        outcome: "failed",
        detail: action.summary,
      });
      continue;
    }

    // status === "ready_to_apply"
    if (action.kind === "init_repo") {
      try {
        const initRes = initProject({
          cwd: inspect.repository.cwd,
          ...(options.agentCarryHomeDir ? { homeDir: options.agentCarryHomeDir } : {}),
        });
        appliedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: initRes.manifestPath,
          outcome: "applied",
          detail: `Initialized project ${initRes.projectId} (scope=${initRes.scopeId}).`,
        });
      } catch (error) {
        failedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: action.targetPath,
          outcome: "failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
      continue;
    }

    if (
      action.contentToWrite !== undefined &&
      action.authorizedRoot &&
      isAbsolute(action.authorizedRoot) &&
      action.relativeTarget
    ) {
      try {
        const writtenPath = publishFileExclusiveUnderRoot({
          authorizedRootPath: action.authorizedRoot,
          relativeTarget: action.relativeTarget,
          content: action.contentToWrite,
        });
        appliedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: writtenPath,
          outcome: "applied",
          detail: action.summary,
        });
      } catch (error) {
        failedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: action.targetPath,
          outcome: "failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
      continue;
    }

    failedCount += 1;
    outcomes.push({
      id: action.id,
      kind: action.kind,
      targetPath: action.targetPath,
      outcome: "failed",
      detail: "Action lacked safe write payload.",
    });
  }

  return {
    inspect,
    appliedCount,
    skippedCount,
    manualCount,
    failedCount,
    outcomes,
  };
}

/** Strips internal write buffers before JSON output so `--json` stays compact and clean. */
export function sanitizeSetupInspectForJson(inspect: SetupInspectResult): Record<string, unknown> {
  return {
    repository: inspect.repository,
    detectedHosts: inspect.detectedHosts,
    selectedHosts: inspect.selectedHosts,
    sharedSkill: inspect.sharedSkill,
    actions: inspect.actions.map((action) => ({
      id: action.id,
      kind: action.kind,
      ...(action.hostId ? { hostId: action.hostId } : {}),
      scope: action.scope,
      targetPath: action.targetPath,
      status: action.status,
      summary: action.summary,
      ...(action.manualCommand ? { manualCommand: action.manualCommand } : {}),
    })),
  };
}
