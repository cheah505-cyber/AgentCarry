import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  LEGACY_BUNDLED_SKILL_SHA256S,
  NotAGitRepositoryError,
  ScopeNotInitializedError,
  assertValidAgentCarryHomeForInit,
  buildSanitizedGitEnv,
  initProject,
  inspectLocalOnlyGitState,
  isPathInsideRoot,
  primeScope,
  publishFileExclusiveUnderRoot,
  readExistingManifest,
  readSmallRegularFileUnderRoot,
  removeExistingFileUnderRoot,
  resolveAgentCarryHome,
  resolveBoundScope,
  resolveCanonicalPath,
  resolveGitContext,
  runDoctor,
  sha256NormalizedSkillText,
  validateCommonGitExcludeFile,
  type LocalOnlyIgnoreSource,
} from "../core/index.js";
import { sanitizeSafeErrorMessage, scanTextForSecrets } from "../security/index.js";
import { renderClaudeCodeHookConfig } from "./claude-code.js";
import {
  renderCursorMcpConfig,
  renderCursorRulesMdc,
  renderGeminiCliConfig,
} from "./ecosystem-hosts.js";
import {
  applyNativeHostMcpAdd,
  applyNativeHostMcpRemove,
  captureBinaryIdentity,
  getNativeMcpAddArgs,
  getNativeMcpRemoveArgs,
  isNativeGlobalMcpAutoWriteHost,
  isNativeGlobalMcpHost,
  matchesBinaryIdentity,
  probeNativeHostMcp,
  resolveHostConfigPathHint,
  type NativeBinaryIdentity,
  type NativeGlobalMcpHostId,
} from "./host-native-mcp.js";
import {
  createSetupBackupRun,
  finalizeSetupBackupManifest,
  inspectAgentsMdMerge,
  inspectAgentsMdUninstall,
  inspectClaudeHookJsonMerge,
  inspectClaudeHookJsonUninstall,
  inspectHostPointerBridgeMerge,
  inspectHostPointerBridgeUninstall,
  inspectMcpServersJsonMerge,
  inspectMcpServersJsonUninstall,
  readRegularFileSnapshotUnderRoot,
  recordSetupBackupFile,
  renderManagedAgentsBridgeBlock,
  replaceFileSafelyWithBackup,
  validateSetupCommand,
  type ExistingFileSnapshot,
  type SetupBackupRun,
} from "./setup-merge.js";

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
  | "gemini-cli"
  | "github-copilot"
  | "grok-build";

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
  "github-copilot",
  "grok-build",
];

export const SUPPORTED_SETUP_PROFILES = ["minimal", "repo"] as const;
export type SetupProfile = (typeof SUPPORTED_SETUP_PROFILES)[number];

export function validateSetupProfile(raw?: string): SetupProfile {
  if (raw === undefined) {
    return "repo";
  }
  if (raw === "minimal" || raw === "repo") {
    return raw;
  }
  throw new Error(
    `Invalid setup profile "${sanitizeSafeErrorMessage(raw)}". Supported profiles: ${SUPPORTED_SETUP_PROFILES.join(", ")}.`,
  );
}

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
  | "merge_claude_hook"
  | "write_cursor_mcp"
  | "merge_cursor_mcp"
  | "write_cursor_rules"
  | "write_gemini_mcp"
  | "merge_gemini_mcp"
  | "write_agents_bridge"
  | "merge_agents_bridge"
  | "merge_host_pointer_bridge"
  | "register_native_global_mcp"
  | "manual_host_config";

export interface DetectedHostStatus {
  readonly hostId: SetupHostId;
  readonly displayName: string;
  readonly verified: boolean;
  readonly detected: boolean;
  readonly signals: readonly string[];
  readonly binaryPath?: string;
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

export type SetupPathVisibility = "git-tracked" | "local-only";

export interface SetupPlanAction {
  readonly id: string;
  readonly kind: SetupActionKind;
  readonly hostId?: SetupHostId;
  readonly scope: "repo" | "user_skill" | "global_host" | "manual";
  readonly targetPath: string;
  readonly status: SetupActionStatus;
  readonly summary: string;
  readonly pathVisibility: SetupPathVisibility;
  readonly uninstallNote: string;
  readonly manualCommand?: string;
  /** Internal write payload; stripped from JSON serialization. */
  readonly contentToWrite?: string;
  readonly authorizedRoot?: string;
  readonly relativeTarget?: string;
  readonly expectedSnapshot?: ExistingFileSnapshot;
  readonly localOnlyInit?: boolean;
  readonly nativeBinaryPath?: string;
  readonly nativeBinaryIdentity?: NativeBinaryIdentity;
}

export interface SetupInspectResult {
  readonly profile: SetupProfile;
  readonly stateHomeDir?: string;
  readonly repository: SetupRepositoryStatus;
  readonly detectedHosts: readonly DetectedHostStatus[];
  readonly selectedHosts: readonly SetupHostId[];
  readonly sharedSkill: SetupSharedSkillStatus;
  readonly actions: readonly SetupPlanAction[];
  readonly notes?: readonly string[];
  /** Internal binding metadata so `applySetup`/`uninstallSetup` reject drifted parameters or mutated actions (H-01). */
  readonly planBinding?: {
    readonly intent: "apply" | "uninstall";
    readonly profile: SetupProfile;
    readonly cwd: string;
    readonly command: string;
    readonly homeDir: string;
    readonly agentCarryHomeDir?: string;
    readonly effectiveAgentCarryHome: string;
    readonly explicitHosts: readonly SetupHostId[] | null;
    readonly includeInit: boolean;
    readonly includeSkill: boolean;
    readonly includeGlobal: boolean;
    readonly actionSignature: string;
    readonly canonicalRepoRoot?: string;
    readonly gitRef?: string;
    readonly manifestExists: boolean;
    readonly manifestProjectId?: string;
    readonly projectId?: string;
    readonly localOnlyTrackedPaths?: readonly string[];
    readonly localOnlyIgnoredByGit?: boolean;
  };
}

export interface SetupApplyActionOutcome {
  readonly id: string;
  readonly kind: SetupActionKind;
  readonly targetPath: string;
  readonly outcome: "applied" | "skipped_already_configured" | "manual_required" | "failed";
  readonly detail: string;
  readonly pathVisibility?: SetupPathVisibility;
  readonly uninstallNote?: string;
  readonly manualCommand?: string;
}

export interface SetupSelfCheckSummary {
  readonly primeOk: boolean;
  readonly primeDetail: string;
  readonly doctorErrors: number;
  readonly doctorWarnings: number;
}

export interface SetupApplyResult {
  readonly inspect: SetupInspectResult;
  readonly appliedCount: number;
  readonly skippedCount: number;
  readonly manualCount: number;
  readonly failedCount: number;
  readonly outcomes: readonly SetupApplyActionOutcome[];
  readonly backupDir?: string;
  readonly selfCheck?: SetupSelfCheckSummary;
}

export interface SetupUninstallOutcome {
  readonly id: string;
  readonly targetPath: string;
  readonly outcome: "removed" | "skipped_not_present" | "manual_required" | "failed";
  readonly detail: string;
  readonly manualCommand?: string;
}

export interface SetupUninstallResult {
  readonly removedCount: number;
  readonly skippedCount: number;
  readonly manualCount: number;
  readonly failedCount: number;
  readonly outcomes: readonly SetupUninstallOutcome[];
  readonly backupDir?: string;
}

export interface SetupOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly agentCarryHomeDir?: string;
  readonly pathEnv?: string;
  readonly pathextEnv?: string;
  readonly platform?: NodeJS.Platform;
  readonly env?: NodeJS.ProcessEnv;
  readonly command?: string;
  /** Deployment profile: `repo` (default full repo configs) or `minimal` (local-only init, zero tracked repo edits). */
  readonly profile?: SetupProfile;
  /** Plan intent for `approvedPlan` binding (`apply` vs `uninstall`); defaults to `apply`. */
  readonly planIntent?: "apply" | "uninstall";
  readonly hosts?: readonly SetupHostId[];
  readonly includeInit?: boolean;
  readonly includeSkill?: boolean;
  /** When true, plans/applies global native host CLI MCP registration for audited supported hosts. */
  readonly includeGlobal?: boolean;
  /** When true, probes native host MCP CLIs during read-only inspection even if includeGlobal is false. */
  readonly probeGlobalHosts?: boolean;
  /**
   * Explicit human-approval gate required before `applySetup` or `uninstallSetup`
   * will execute any `global_host` mutations (DEC-04 SDK fail-closed guard).
   */
  readonly globalWriteApproved?: boolean;
  /**
   * Explicit authorization required before `applySetup` writes the user-level shared Skill
   * (`~/.agents/skills/agentcarry/SKILL.md`). Defaults to false (fail-closed for non-interactive/SDK callers).
   */
  readonly skillWriteApproved?: boolean;
  /**
   * Optional pre-inspected plan executed verbatim by `applySetup` so interactive
   * confirmation cannot suffer TOCTOU / plan drift between preview and apply.
   */
  readonly approvedPlan?: SetupInspectResult;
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
    homeMarkers: [
      join(".gemini", "config"),
      join(".gemini", "antigravity-cli"),
      join(".gemini", "antigravity"),
    ],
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
    verified: true,
    binaries: ["gemini"],
    homeMarkers: [join(".gemini", "settings.json")],
    repoMarkers: [".gemini"],
  },
  {
    hostId: "github-copilot",
    displayName: "GitHub Copilot CLI",
    verified: true,
    binaries: ["copilot"],
    homeMarkers: [".copilot"],
    repoMarkers: [],
  },
  {
    hostId: "grok-build",
    displayName: "Grok Build",
    verified: true,
    binaries: ["grok"],
    homeMarkers: [".grok"],
    repoMarkers: [],
  },
];

const DEFAULT_BUNDLED_SKILL_PATH = fileURLToPath(
  new URL("../../skills/agentcarry/SKILL.md", import.meta.url),
);

const MAX_CONFIG_PROBE_BYTES = 128 * 1024;

function normalizeLineEndings(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

function uninstallNoteForAction(
  action: SetupPlanActionDraft,
  sharedSkillState?: SetupSharedSkillStatus["state"],
): string {
  switch (action.kind) {
    case "init_repo":
      if (action.status === "blocked") {
        return "Not applied (blocked); no AgentCarry files or Git exclude rules were modified.";
      }
      if (action.localOnlyInit === true) {
        return "Preserved by 'ac setup --uninstall' (keeps project identity and local SQLite state; to detach, remove only AgentCarry's .agentcarry/project.toml and—if not shared by other linked worktrees—the managed AgentCarry block in .git/info/exclude).";
      }
      return "Preserved by 'ac setup --uninstall' (keeps project identity and local SQLite state; remove .agentcarry/project.toml manually only to detach).";
    case "write_agents_bridge":
    case "merge_agents_bridge":
    case "merge_host_pointer_bridge":
    case "write_claude_hook":
    case "merge_claude_hook":
    case "write_cursor_mcp":
    case "merge_cursor_mcp":
    case "write_cursor_rules":
    case "write_gemini_mcp":
    case "merge_gemini_mcp":
      return "Reversible via 'ac setup --uninstall' (surgical removal only; pre-change backup saved under ~/.agentcarry/backups/setup/).";
    case "install_shared_skill":
      if (
        action.status === "manual_merge_required" ||
        action.status === "blocked" ||
        (action.status === "already_configured" && sharedSkillState === "linked")
      ) {
        return "Existing/external Skill file not modified by ac setup; do not delete unless intentional.";
      }
      return "User-home file outside current repo; remove ~/.agents/skills/agentcarry/SKILL.md manually to uninstall.";
    case "register_native_global_mcp":
      return "Reversible via 'ac setup --uninstall --global' (interactive TTY required; pre-change backup saved).";
    case "manual_host_config":
      return "Manual host configuration (never auto-edited by ac setup).";
  }
}

function probeGitPathVisibility(
  repoRoot: string | undefined,
  relPaths: readonly string[],
  commonGitDir?: string,
): Map<string, SetupPathVisibility> {
  const result = new Map<string, SetupPathVisibility>();
  if (!repoRoot || relPaths.length === 0) {
    return result;
  }
  const remaining = new Set(relPaths);
  const common = {
    cwd: repoRoot,
    shell: false,
    timeout: 3000,
    env: { ...buildSanitizedGitEnv(), LC_ALL: "C", LANG: "C" },
  } as const;

  let lsOk = false;
  try {
    const ls = spawnSync(
      "git",
      ["-c", "core.fsmonitor=false", "ls-files", "-z", "--", ...relPaths],
      { ...common, encoding: "utf8" },
    );
    if (!ls.error && ls.status === 0 && typeof ls.stdout === "string") {
      lsOk = true;
      for (const hit of ls.stdout.split("\0")) {
        if (hit && remaining.has(hit)) {
          result.set(hit, "git-tracked");
          remaining.delete(hit);
        }
      }
    }
  } catch {
    lsOk = false;
  }

  // Only consult check-ignore when ls-files succeeded AND info/exclude passes non-blocking
  // pre-validation (prevents FIFO hangs; closes M2-02/M-02).
  let excludeSafe = true;
  if (lsOk && remaining.size > 0 && commonGitDir !== undefined) {
    try {
      validateCommonGitExcludeFile(commonGitDir);
    } catch {
      excludeSafe = false;
    }
  }

  if (lsOk && excludeSafe && remaining.size > 0) {
    try {
      const ignored = spawnSync(
        "git",
        ["-c", "core.fsmonitor=false", "check-ignore", "-z", "--stdin"],
        { ...common, encoding: "utf8", input: `${[...remaining].join("\0")}\0` },
      );
      if (
        !ignored.error &&
        (ignored.status === 0 || ignored.status === 1) &&
        typeof ignored.stdout === "string"
      ) {
        for (const hit of ignored.stdout.split("\0")) {
          if (hit && remaining.has(hit)) {
            result.set(hit, "local-only");
            remaining.delete(hit);
          }
        }
      }
    } catch {
      // Conservative fallback below marks unmatched paths as git-tracked.
    }
  }

  for (const rel of remaining) {
    result.set(rel, "git-tracked");
  }
  return result;
}

type SetupPlanActionDraft = Omit<SetupPlanAction, "pathVisibility" | "uninstallNote">;

function annotateSetupActions(
  actions: readonly SetupPlanActionDraft[],
  repoRoot?: string,
  sharedSkillState?: SetupSharedSkillStatus["state"],
  commonGitDir?: string,
): SetupPlanAction[] {
  const resolvedRepoRoot = repoRoot ? resolve(repoRoot) : undefined;
  const visibilityByIndex = new Map<number, SetupPathVisibility>();
  const relByIndex = new Map<number, string>();
  const candidateRelPaths = new Set<string>();

  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i]!;
    if (action.status === "blocked") {
      visibilityByIndex.set(i, action.scope === "repo" ? "git-tracked" : "local-only");
      continue;
    }
    if (action.kind === "init_repo" && action.localOnlyInit === true) {
      visibilityByIndex.set(i, "local-only");
      continue;
    }
    const isInRepo =
      resolvedRepoRoot !== undefined &&
      isPathInsideRoot(resolve(action.targetPath), resolvedRepoRoot);
    if (!resolvedRepoRoot || !isInRepo) {
      visibilityByIndex.set(i, action.scope === "repo" ? "git-tracked" : "local-only");
      continue;
    }

    const relRaw = relative(resolvedRepoRoot, resolve(action.targetPath));
    const rel = process.platform === "win32" ? relRaw.replaceAll("\\", "/") : relRaw;
    if (!rel || rel.startsWith("..") || isAbsolute(rel)) {
      visibilityByIndex.set(i, action.scope === "repo" ? "git-tracked" : "local-only");
      continue;
    }
    relByIndex.set(i, rel);
    candidateRelPaths.add(rel);
  }

  const detected = probeGitPathVisibility(resolvedRepoRoot, [...candidateRelPaths], commonGitDir);
  for (const [index, rel] of relByIndex) {
    visibilityByIndex.set(index, detected.get(rel) ?? "git-tracked");
  }

  return actions.map((action, index) => ({
    ...action,
    pathVisibility:
      visibilityByIndex.get(index) ??
      (action.scope === "repo" ? "git-tracked" : "local-only"),
    uninstallNote: uninstallNoteForAction(action, sharedSkillState),
  }));
}

export function findExecutableOnPath(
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
    let firstBinaryPath: string | undefined;
    for (const bin of spec.binaries) {
      const found = findExecutableOnPath(bin, args.pathEnv, args.platform, args.pathextEnv);
      if (found) {
        if (!firstBinaryPath) {
          firstBinaryPath = found;
        }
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
      ...(firstBinaryPath ? { binaryPath: firstBinaryPath } : {}),
    };
  });
}

function isNonSymlinkRepoDirectory(repoRoot: string, relativeTarget: string): boolean {
  try {
    const st = lstatSync(join(repoRoot, relativeTarget));
    return !st.isSymbolicLink() && st.isDirectory();
  } catch {
    return false;
  }
}

interface HostPointerBridgeTarget {
  readonly id: string;
  readonly rel: string;
  readonly hostId?: SetupHostId;
  readonly allowDirectorySkip?: boolean;
}

const HOST_POINTER_BRIDGE_TARGETS: readonly HostPointerBridgeTarget[] = [
  { id: "repo-claude-md-bridge", rel: "CLAUDE.md", hostId: "claude-code" },
  { id: "repo-gemini-md-bridge", rel: "GEMINI.md", hostId: "gemini-cli" },
  {
    id: "repo-copilot-md-bridge",
    rel: ".github/copilot-instructions.md",
    hostId: "github-copilot",
  },
  { id: "repo-windsurfrules-bridge", rel: ".windsurfrules" },
  { id: "repo-clinerules-bridge", rel: ".clinerules", allowDirectorySkip: true },
];

function probeRepoFilePresence(
  repoRoot: string,
  relativeTarget: string,
): "missing" | "regular" | "unsafe_symlink" {
  const fullPath = join(repoRoot, relativeTarget);
  try {
    const lst = lstatSync(fullPath);
    if (lst.isSymbolicLink() || !lst.isFile()) {
      return "unsafe_symlink";
    }
    // Also verify parent segments have no symlink escapes by doing a bounded read check.
    readRegularFileSnapshotUnderRoot(repoRoot, relativeTarget);
    return "regular";
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    if (code === "ENOENT") {
      return "missing";
    }
    return "unsafe_symlink";
  }
}

export { LEGACY_BUNDLED_SKILL_SHA256S };

function sha256NormalizedText(content: string): string {
  return sha256NormalizedSkillText(content);
}

function inspectSharedSkill(
  homeDir: string,
  bundledSkillPath: string,
): {
  readonly status: SetupSharedSkillStatus;
  readonly bundledContent?: string;
  readonly legacySnapshot?: ExistingFileSnapshot;
} {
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
    const snap = readRegularFileSnapshotUnderRoot(canonicalHome, relativeTarget);
    const normalizedExisting = normalizeLineEndings(snap.content);
    const matches = normalizedExisting === normalizeLineEndings(bundledContent);
    if (matches) {
      return {
        status: {
          targetPath,
          state: "installed",
        },
        bundledContent,
      };
    }
    const isKnownLegacyOfficial = LEGACY_BUNDLED_SKILL_SHA256S.has(
      sha256NormalizedText(snap.content),
    );
    return {
      status: {
        targetPath,
        state: "custom_or_outdated",
      },
      bundledContent,
      ...(isKnownLegacyOfficial ? { legacySnapshot: snap } : {}),
    };
  } catch {
    return {
      status: { targetPath, state: "unsafe_symlink" },
      bundledContent,
    };
  }
}

interface InspectedRepositoryWithGit {
  readonly status: SetupRepositoryStatus;
  readonly commonGitDir?: string;
  readonly cloneRootPath?: string;
}

const MINIMAL_FORBIDDEN_REPO_ACTION_KINDS = new Set<SetupActionKind>([
  "write_agents_bridge",
  "merge_agents_bridge",
  "merge_host_pointer_bridge",
  "write_claude_hook",
  "merge_claude_hook",
  "write_cursor_mcp",
  "merge_cursor_mcp",
  "write_cursor_rules",
  "write_gemini_mcp",
  "merge_gemini_mcp",
]);

function normalizeExplicitHosts(hosts?: readonly SetupHostId[]): readonly SetupHostId[] | null {
  if (hosts === undefined) {
    return null;
  }
  return [...new Set(hosts)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function sameStringArray(
  a: readonly string[] | null | undefined,
  b: readonly string[] | null | undefined,
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

function sha256Utf8Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function sameExpectedSnapshot(
  a: ExistingFileSnapshot | undefined,
  b: ExistingFileSnapshot | undefined,
): boolean {
  if (a === undefined && b === undefined) {
    return true;
  }
  if (a === undefined || b === undefined) {
    return false;
  }
  return (
    a.dev === b.dev &&
    a.ino === b.ino &&
    a.fileMode === b.fileMode &&
    a.contentSha256 === b.contentSha256
  );
}

function computeSetupActionSignature(actions: readonly SetupPlanAction[]): string {
  const canonical = actions.map((a) => ({
    id: a.id,
    kind: a.kind,
    hostId: a.hostId ?? null,
    scope: a.scope,
    targetPath: a.targetPath,
    status: a.status,
    localOnlyInit: a.localOnlyInit === true,
    authorizedRoot: a.authorizedRoot ?? null,
    relativeTarget: a.relativeTarget ?? null,
    contentToWriteSha256:
      a.contentToWrite !== undefined ? sha256Utf8Hex(a.contentToWrite) : null,
    expectedSnapshot: a.expectedSnapshot
      ? {
          dev: a.expectedSnapshot.dev,
          ino: a.expectedSnapshot.ino,
          fileMode: a.expectedSnapshot.fileMode,
          contentSha256: a.expectedSnapshot.contentSha256,
        }
      : null,
    nativeBinaryPath: a.nativeBinaryPath ?? null,
    nativeBinaryIdentity: a.nativeBinaryIdentity
      ? {
          canonicalPath: a.nativeBinaryIdentity.canonicalPath,
          dev: a.nativeBinaryIdentity.dev,
          ino: a.nativeBinaryIdentity.ino,
          size: a.nativeBinaryIdentity.size,
          mtimeNs: a.nativeBinaryIdentity.mtimeNs,
          ctimeNs: a.nativeBinaryIdentity.ctimeNs,
          contentSampleSha256: a.nativeBinaryIdentity.contentSampleSha256,
        }
      : null,
    manualCommand: a.manualCommand ?? null,
  }));
  return sha256Utf8Hex(JSON.stringify(canonical));
}

function inspectRepositoryWithGit(
  cwd: string,
  agentCarryHomeDir?: string,
): InspectedRepositoryWithGit {
  const resolvedCwd = resolve(cwd);
  let git;
  try {
    git = resolveGitContext(resolvedCwd);
  } catch (error) {
    if (error instanceof NotAGitRepositoryError) {
      return {
        status: {
          cwd: resolvedCwd,
          isGitRepo: false,
          initialized: false,
          scopeBound: false,
        },
      };
    }
    throw error;
  }

  const manifestPath = join(git.worktreePath, ".agentcarry", "project.toml");
  const hasManifest = existsSync(manifestPath);
  if (!hasManifest) {
    return {
      status: {
        cwd: resolvedCwd,
        isGitRepo: true,
        repoRoot: git.worktreePath,
        gitRef: git.gitRef,
        initialized: false,
        scopeBound: false,
      },
      commonGitDir: git.commonGitDir,
      cloneRootPath: git.cloneRootPath,
    };
  }

  try {
    const bound = resolveBoundScope({
      cwd: resolvedCwd,
      ...(agentCarryHomeDir ? { homeDir: agentCarryHomeDir } : {}),
    });
    return {
      status: {
        cwd: resolvedCwd,
        isGitRepo: true,
        repoRoot: git.worktreePath,
        gitRef: git.gitRef,
        initialized: true,
        scopeBound: true,
        projectId: bound.projectId,
        scopeId: bound.scopeId,
      },
      commonGitDir: git.commonGitDir,
      cloneRootPath: git.cloneRootPath,
    };
  } catch (error) {
    if (error instanceof ScopeNotInitializedError) {
      return {
        status: {
          cwd: resolvedCwd,
          isGitRepo: true,
          repoRoot: git.worktreePath,
          gitRef: git.gitRef,
          initialized: true,
          scopeBound: false,
        },
        commonGitDir: git.commonGitDir,
        cloneRootPath: git.cloneRootPath,
      };
    }
    throw error;
  }
}

function inspectRepository(cwd: string, agentCarryHomeDir?: string): SetupRepositoryStatus {
  return inspectRepositoryWithGit(cwd, agentCarryHomeDir).status;
}

function assertValidSetupCommand(rawCommand?: string): string {
  const command = rawCommand ?? "ac";
  const reason = validateSetupCommand(command);
  if (reason !== null) {
    throw new Error(`INVALID_SETUP_COMMAND: ${reason}`);
  }
  return command;
}

function assertNoSecretInSetupPath(rawPath: string | undefined, label: string): void {
  if (rawPath !== undefined && scanTextForSecrets(rawPath).length > 0) {
    throw new Error(`INVALID_SETUP_PATH: ${label} contains a high-confidence secret pattern.`);
  }
}

function snapshotApprovedPlan(plan: SetupInspectResult): SetupInspectResult {
  const binding = plan.planBinding;
  const rawNotes = plan.notes;
  const rawStateHomeDir = plan.stateHomeDir;
  const actionsSnapshot: SetupPlanAction[] = Array.from(plan.actions, (a) => {
    const hostId = a.hostId;
    const localOnlyInit = a.localOnlyInit;
    const manualCommand = a.manualCommand;
    const contentToWrite = a.contentToWrite;
    const rawSnap = a.expectedSnapshot;
    const authorizedRoot = a.authorizedRoot;
    const relativeTarget = a.relativeTarget;
    const nativeBinaryPath = a.nativeBinaryPath;
    const rawBinId = a.nativeBinaryIdentity;
    return {
      id: a.id,
      kind: a.kind,
      ...(hostId !== undefined ? { hostId } : {}),
      scope: a.scope,
      targetPath: a.targetPath,
      status: a.status,
      summary: a.summary,
      pathVisibility: a.pathVisibility,
      uninstallNote: a.uninstallNote,
      ...(localOnlyInit !== undefined ? { localOnlyInit } : {}),
      ...(manualCommand !== undefined ? { manualCommand } : {}),
      ...(contentToWrite !== undefined ? { contentToWrite } : {}),
      ...(rawSnap !== undefined
        ? {
            expectedSnapshot: {
              content: rawSnap.content,
              bytes: Buffer.from(rawSnap.bytes),
              dev: rawSnap.dev,
              ino: rawSnap.ino,
              fileMode: rawSnap.fileMode,
              contentSha256: rawSnap.contentSha256,
            },
          }
        : {}),
      ...(authorizedRoot !== undefined ? { authorizedRoot } : {}),
      ...(relativeTarget !== undefined ? { relativeTarget } : {}),
      ...(nativeBinaryPath !== undefined ? { nativeBinaryPath } : {}),
      ...(rawBinId !== undefined
        ? {
            nativeBinaryIdentity: {
              canonicalPath: rawBinId.canonicalPath,
              dev: rawBinId.dev,
              ino: rawBinId.ino,
              size: rawBinId.size,
              mtimeNs: rawBinId.mtimeNs,
              ctimeNs: rawBinId.ctimeNs,
              contentSampleSha256: rawBinId.contentSampleSha256,
            },
          }
        : {}),
    };
  });
  let bindingSnapshot: SetupInspectResult["planBinding"];
  if (binding !== undefined) {
    const agentCarryHomeDir = binding.agentCarryHomeDir;
    const rawExplicitHosts = binding.explicitHosts;
    const canonicalRepoRoot = binding.canonicalRepoRoot;
    const gitRef = binding.gitRef;
    const manifestProjectId = binding.manifestProjectId;
    const projectId = binding.projectId;
    const rawLocalOnlyTrackedPaths = binding.localOnlyTrackedPaths;
    const localOnlyIgnoredByGit = binding.localOnlyIgnoredByGit;
    bindingSnapshot = {
      intent: binding.intent,
      profile: binding.profile,
      cwd: binding.cwd,
      command: binding.command,
      homeDir: binding.homeDir,
      ...(agentCarryHomeDir !== undefined ? { agentCarryHomeDir } : {}),
      effectiveAgentCarryHome: binding.effectiveAgentCarryHome,
      explicitHosts: rawExplicitHosts !== null ? [...rawExplicitHosts] : null,
      includeInit: binding.includeInit,
      includeSkill: binding.includeSkill,
      includeGlobal: binding.includeGlobal,
      actionSignature: binding.actionSignature,
      ...(canonicalRepoRoot !== undefined ? { canonicalRepoRoot } : {}),
      ...(gitRef !== undefined ? { gitRef } : {}),
      manifestExists: binding.manifestExists,
      ...(manifestProjectId !== undefined ? { manifestProjectId } : {}),
      ...(projectId !== undefined ? { projectId } : {}),
      ...(rawLocalOnlyTrackedPaths !== undefined
        ? { localOnlyTrackedPaths: [...rawLocalOnlyTrackedPaths] }
        : {}),
      ...(localOnlyIgnoredByGit !== undefined ? { localOnlyIgnoredByGit } : {}),
    };
  }
  return {
    profile: plan.profile,
    ...(rawStateHomeDir !== undefined ? { stateHomeDir: rawStateHomeDir } : {}),
    repository: { ...plan.repository },
    detectedHosts: Array.from(plan.detectedHosts, (h) => {
      const { signals, ...restHost } = h;
      return { ...restHost, signals: [...signals] };
    }),
    selectedHosts: [...plan.selectedHosts],
    sharedSkill: { ...plan.sharedSkill },
    actions: actionsSnapshot,
    ...(rawNotes !== undefined ? { notes: [...rawNotes] } : {}),
    ...(bindingSnapshot !== undefined ? { planBinding: bindingSnapshot } : {}),
  };
}

function snapshotSetupOptions(options: SetupOptions): SetupOptions {
  const cwd = options.cwd;
  const homeDir = options.homeDir;
  const agentCarryHomeDir = options.agentCarryHomeDir;
  const pathEnv = options.pathEnv;
  const pathextEnv = options.pathextEnv;
  const platform = options.platform;
  const rawEnv = options.env;
  const env = rawEnv !== undefined ? { ...rawEnv } : undefined;
  const command = options.command;
  const profile = options.profile;
  const planIntent = options.planIntent;
  const rawHosts = options.hosts;
  const hosts = rawHosts !== undefined ? Array.from(rawHosts) : undefined;
  const includeInit = options.includeInit;
  const includeSkill = options.includeSkill;
  const includeGlobal = options.includeGlobal;
  const probeGlobalHosts = options.probeGlobalHosts;
  const globalWriteApproved = options.globalWriteApproved;
  const skillWriteApproved = options.skillWriteApproved;
  const rawApprovedPlan = options.approvedPlan;
  const approvedPlan =
    rawApprovedPlan !== undefined ? snapshotApprovedPlan(rawApprovedPlan) : undefined;
  const bundledSkillPath = options.bundledSkillPath;

  return {
    ...(cwd !== undefined ? { cwd } : {}),
    ...(homeDir !== undefined ? { homeDir } : {}),
    ...(agentCarryHomeDir !== undefined ? { agentCarryHomeDir } : {}),
    ...(pathEnv !== undefined ? { pathEnv } : {}),
    ...(pathextEnv !== undefined ? { pathextEnv } : {}),
    ...(platform !== undefined ? { platform } : {}),
    ...(env !== undefined ? { env } : {}),
    ...(command !== undefined ? { command } : {}),
    ...(profile !== undefined ? { profile } : {}),
    ...(planIntent !== undefined ? { planIntent } : {}),
    ...(hosts !== undefined ? { hosts } : {}),
    ...(includeInit !== undefined ? { includeInit } : {}),
    ...(includeSkill !== undefined ? { includeSkill } : {}),
    ...(includeGlobal !== undefined ? { includeGlobal } : {}),
    ...(probeGlobalHosts !== undefined ? { probeGlobalHosts } : {}),
    ...(globalWriteApproved !== undefined ? { globalWriteApproved } : {}),
    ...(skillWriteApproved !== undefined ? { skillWriteApproved } : {}),
    ...(approvedPlan !== undefined ? { approvedPlan } : {}),
    ...(bundledSkillPath !== undefined ? { bundledSkillPath } : {}),
  };
}

export function inspectSetup(rawOptions: SetupOptions = {}): SetupInspectResult {
  const options = snapshotSetupOptions(rawOptions);
  assertNoSecretInSetupPath(options.cwd, "--cwd");
  assertNoSecretInSetupPath(options.homeDir, "homeDir");
  assertNoSecretInSetupPath(options.agentCarryHomeDir, "--home");
  const cwd = resolve(options.cwd ?? process.cwd());
  const homeDir = resolve(options.homeDir ?? homedir());
  const platform = options.platform ?? process.platform;
  const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  const pathextEnv = options.pathextEnv ?? process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM";
  const command = assertValidSetupCommand(options.command);
  const profile = validateSetupProfile(options.profile);
  const planIntent = options.planIntent ?? "apply";
  const includeInit = options.includeInit ?? true;
  const includeSkill = options.includeSkill ?? true;
  const includeGlobal = options.includeGlobal ?? false;
  const probeGlobalHosts = options.probeGlobalHosts ?? includeGlobal;
  const bundledSkillPath = options.bundledSkillPath ?? DEFAULT_BUNDLED_SKILL_PATH;

  const repoInspection = inspectRepositoryWithGit(cwd, options.agentCarryHomeDir);
  const repository = repoInspection.status;
  const detectedHosts = detectHosts({
    homeDir,
    ...(repository.repoRoot ? { repoRoot: repository.repoRoot } : {}),
    pathEnv,
    pathextEnv,
    platform,
  });

  const detectedById = new Map<SetupHostId, DetectedHostStatus>(
    detectedHosts.map((h) => [h.hostId, h]),
  );

  const normalizedExplicitHosts = normalizeExplicitHosts(options.hosts);
  const selectedHosts: SetupHostId[] =
    options.hosts !== undefined
      ? [...new Set(options.hosts)]
      : detectedHosts.filter((h) => h.detected).map((h) => h.hostId);

  const skillProbe = inspectSharedSkill(homeDir, bundledSkillPath);
  const actions: SetupPlanActionDraft[] = [];
  const notes: string[] = [];

  if (profile === "minimal" && normalizedExplicitHosts !== null && normalizedExplicitHosts.length > 0 && !includeGlobal) {
    notes.push(
      `Selected host(s) (${normalizedExplicitHosts.join(", ")}) skip repo-local host configs in --profile minimal; re-run with --profile repo (or add --global in an interactive TTY) to configure hosts.`,
    );
  }

  let minimalLocalOnlyStateForBinding: {
    readonly trackedPaths: readonly string[];
    readonly ignoredByGit: boolean;
  } | null = null;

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
    } else if (profile === "minimal") {
      let localOnlyState: {
        readonly trackedPaths: readonly string[];
        readonly ignoredByGit: boolean;
        readonly ignoreSource: LocalOnlyIgnoreSource;
      } | null = null;
      let probeError: string | null = null;
      try {
        assertValidAgentCarryHomeForInit({
          ...(options.agentCarryHomeDir !== undefined
            ? { overrideHomeDir: options.agentCarryHomeDir }
            : {}),
          worktreePath: repository.repoRoot!,
          ...(repoInspection.cloneRootPath !== undefined
            ? { cloneRootPath: repoInspection.cloneRootPath }
            : {}),
          ...(repoInspection.commonGitDir !== undefined
            ? { commonGitDir: repoInspection.commonGitDir }
            : {}),
          ...(repository.projectId !== undefined ? { projectId: repository.projectId } : {}),
          localOnly: true,
        });
        localOnlyState = inspectLocalOnlyGitState(
          repository.repoRoot!,
          repoInspection.commonGitDir,
        );
        minimalLocalOnlyStateForBinding = {
          trackedPaths: localOnlyState.trackedPaths,
          ignoredByGit: localOnlyState.ignoredByGit,
        };
      } catch (error) {
        probeError = error instanceof Error ? error.message : String(error);
      }

      if (probeError !== null || localOnlyState === null) {
        actions.push({
          id: "init-repo",
          kind: "init_repo",
          scope: "repo",
          targetPath: join(repository.repoRoot!, ".agentcarry", "project.toml"),
          status: "blocked",
          summary: `Unable to initialize --profile minimal (--local-only): ${probeError ?? "unknown error"}`,
        });
      } else if (localOnlyState.trackedPaths.length > 0) {
        actions.push({
          id: "init-repo",
          kind: "init_repo",
          scope: "repo",
          targetPath: join(repository.repoRoot!, ".agentcarry", "project.toml"),
          status: "blocked",
          summary: `Cannot apply --profile minimal (--local-only): tracked/staged path(s) already exist in Git index (${localOnlyState.trackedPaths.join(", ")}). Untrack them explicitly or use --profile repo.`,
        });
      } else if (repository.initialized && repository.scopeBound && localOnlyState.ignoredByGit) {
        const ignoreLabel =
          localOnlyState.ignoreSource === "existing_ignore"
            ? "existing Git ignore rules"
            : ".git/info/exclude";
        actions.push({
          id: "init-repo",
          kind: "init_repo",
          scope: "repo",
          targetPath: join(repository.repoRoot!, ".agentcarry", "project.toml"),
          status: "already_configured",
          summary: `Repository initialized (local-only via ${ignoreLabel}) and bound to scope ${repository.scopeId}.`,
          localOnlyInit: true,
        });
      } else {
        const ignorePlan =
          localOnlyState.ignoredByGit && localOnlyState.ignoreSource === "existing_ignore"
            ? "local-only via existing Git ignore rules"
            : "local-only via .git/info/exclude";
        actions.push({
          id: "init-repo",
          kind: "init_repo",
          scope: "repo",
          targetPath: join(repository.repoRoot!, ".agentcarry", "project.toml"),
          status: "ready_to_apply",
          summary: repository.initialized
            ? `Ensure /.agentcarry/ is ignored (${ignorePlan}) and bind current worktree/branch scope.`
            : `Initialize .agentcarry/project.toml (${ignorePlan}) and bind current Git worktree/branch scope.`,
          manualCommand: "ac init --local-only",
          localOnlyInit: true,
        });
      }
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
      if (skillProbe.legacySnapshot && skillProbe.bundledContent) {
        actions.push({
          id: "shared-skill",
          kind: "install_shared_skill",
          scope: "user_skill",
          targetPath: skillProbe.status.targetPath,
          status: "ready_to_apply",
          summary:
            "Upgrade prior official AgentCarry SKILL.md in place (pre-change backup saved).",
          contentToWrite: skillProbe.bundledContent,
          authorizedRoot: canonicalHome,
          relativeTarget: relSkill,
          expectedSnapshot: skillProbe.legacySnapshot,
        });
      } else {
        actions.push({
          id: "shared-skill",
          kind: "install_shared_skill",
          scope: "user_skill",
          targetPath: skillProbe.status.targetPath,
          status: "manual_merge_required",
          summary:
            "Existing SKILL.md differs from bundled version; refusing to overwrite automatically.",
        });
      }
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

  // Always plan AGENTS.md continuity bridge for any Git repo in `repo` profile when at least
  // one host is selected (`minimal` profile skips all tracked repo-level bridges/configs).
  if (profile === "repo" && repoRoot && selectedHosts.length > 0) {
    const rel = "AGENTS.md";
    const targetPath = join(repoRoot, rel);
    const presence = probeRepoFilePresence(repoRoot, rel);
    if (presence === "missing") {
      actions.push({
        id: "repo-agents-bridge",
        kind: "write_agents_bridge",
        scope: "repo",
        targetPath,
        status: "ready_to_apply",
        summary: "Create AGENTS.md with managed AgentCarry continuity bridge.",
        manualCommand: "ac adapter agents-bridge",
        contentToWrite: renderManagedAgentsBridgeBlock(),
        authorizedRoot: repoRoot,
        relativeTarget: rel,
      });
    } else if (presence === "unsafe_symlink") {
      actions.push({
        id: "repo-agents-bridge",
        kind: "write_agents_bridge",
        scope: "repo",
        targetPath,
        status: "blocked",
        summary: "AGENTS.md is a symlink, exceeds the read limit, or is unreadable; refusing to write.",
      });
    } else {
      const snap = readRegularFileSnapshotUnderRoot(repoRoot, rel);
      const merge = inspectAgentsMdMerge(snap.content);
      if (merge.status === "already_configured") {
        actions.push({
          id: "repo-agents-bridge",
          kind: "write_agents_bridge",
          scope: "repo",
          targetPath,
          status: "already_configured",
          summary: "AGENTS.md already references AgentCarry.",
        });
      } else if (merge.status === "ready_to_merge") {
        actions.push({
          id: "repo-agents-bridge",
          kind: "merge_agents_bridge",
          scope: "repo",
          targetPath,
          status: "ready_to_apply",
          summary: merge.summary,
          manualCommand: "ac adapter agents-bridge",
          contentToWrite: merge.mergedContent,
          authorizedRoot: repoRoot,
          relativeTarget: rel,
          expectedSnapshot: snap,
        });
      } else {
        actions.push({
          id: "repo-agents-bridge",
          kind: "write_agents_bridge",
          scope: "repo",
          targetPath,
          status: "manual_merge_required",
          summary: merge.reason,
          manualCommand: "ac adapter agents-bridge",
        });
      }
    }

    // For pre-existing secondary host instruction files (CLAUDE.md, GEMINI.md,
    // .github/copilot-instructions.md, .windsurfrules, .clinerules), append a compact
    // managed pointer to AGENTS.md + `ac prime --changed` without ever creating absent files.
    const explicitHostFilter =
      options.hosts !== undefined ? new Set<SetupHostId>(options.hosts) : null;
    for (const target of HOST_POINTER_BRIDGE_TARGETS) {
      if (
        explicitHostFilter !== null &&
        (target.hostId === undefined || !explicitHostFilter.has(target.hostId))
      ) {
        continue;
      }
      if (target.allowDirectorySkip && isNonSymlinkRepoDirectory(repoRoot, target.rel)) {
        continue;
      }
      const targetPath = join(repoRoot, target.rel);
      const targetPresence = probeRepoFilePresence(repoRoot, target.rel);
      if (targetPresence === "missing") {
        continue;
      }
      if (targetPresence === "unsafe_symlink") {
        actions.push({
          id: target.id,
          kind: "merge_host_pointer_bridge",
          ...(target.hostId !== undefined ? { hostId: target.hostId } : {}),
          scope: "repo",
          targetPath,
          status: "blocked",
          summary: `${target.rel} is a symlink, exceeds the read limit, or is unreadable; refusing to write.`,
        });
        continue;
      }
      const snap = readRegularFileSnapshotUnderRoot(repoRoot, target.rel);
      const merge = inspectHostPointerBridgeMerge(snap.content, target.rel);
      if (merge.status === "already_configured") {
        actions.push({
          id: target.id,
          kind: "merge_host_pointer_bridge",
          ...(target.hostId !== undefined ? { hostId: target.hostId } : {}),
          scope: "repo",
          targetPath,
          status: "already_configured",
          summary: `${target.rel} already bridges AGENTS.md or ac prime.`,
        });
      } else if (merge.status === "ready_to_merge") {
        actions.push({
          id: target.id,
          kind: "merge_host_pointer_bridge",
          ...(target.hostId !== undefined ? { hostId: target.hostId } : {}),
          scope: "repo",
          targetPath,
          status: "ready_to_apply",
          summary: merge.summary,
          manualCommand: "ac adapter agents-bridge",
          contentToWrite: merge.mergedContent,
          authorizedRoot: repoRoot,
          relativeTarget: target.rel,
          expectedSnapshot: snap,
        });
      } else {
        actions.push({
          id: target.id,
          kind: "merge_host_pointer_bridge",
          ...(target.hostId !== undefined ? { hostId: target.hostId } : {}),
          scope: "repo",
          targetPath,
          status: "manual_merge_required",
          summary: merge.reason,
          manualCommand: "ac adapter agents-bridge",
        });
      }
    }
  }

  for (const hostId of selectedHosts) {
    if (profile === "repo" && hostId === "claude-code" && repoRoot) {
      const rel = ".claude/settings.local.json";
      const targetPath = join(repoRoot, ".claude", "settings.local.json");
      const presence = probeRepoFilePresence(repoRoot, rel);
      if (presence === "missing") {
        actions.push({
          id: "host-claude-hook",
          kind: "write_claude_hook",
          hostId,
          scope: "repo",
          targetPath,
          status: "ready_to_apply",
          summary: "Create project-local Claude Code SessionStart + checkpoint hooks (.claude/settings.local.json).",
          manualCommand: "ac adapter claude-config",
          contentToWrite: renderClaudeCodeHookConfig({
            command: `${command} hook claude-session-start`,
          }),
          authorizedRoot: repoRoot,
          relativeTarget: rel,
        });
      } else if (presence === "unsafe_symlink") {
        actions.push({
          id: "host-claude-hook",
          kind: "write_claude_hook",
          hostId,
          scope: "repo",
          targetPath,
          status: "blocked",
          summary:
            "Refusing to write .claude/settings.local.json (symlink, exceeds the read limit, or is unreadable).",
        });
      } else {
        const snap = readRegularFileSnapshotUnderRoot(repoRoot, rel);
        const merge = inspectClaudeHookJsonMerge(snap.content, command);
        if (merge.status === "already_configured") {
          actions.push({
            id: "host-claude-hook",
            kind: "write_claude_hook",
            hostId,
            scope: "repo",
            targetPath,
            status: "already_configured",
            summary: "Claude Code SessionStart + checkpoint hooks are already configured.",
          });
        } else if (merge.status === "ready_to_merge") {
          actions.push({
            id: "host-claude-hook",
            kind: "merge_claude_hook",
            hostId,
            scope: "repo",
            targetPath,
            status: "ready_to_apply",
            summary: merge.summary,
            manualCommand: "ac adapter claude-config",
            contentToWrite: merge.mergedContent,
            authorizedRoot: repoRoot,
            relativeTarget: rel,
            expectedSnapshot: snap,
          });
        } else {
          actions.push({
            id: "host-claude-hook",
            kind: "write_claude_hook",
            hostId,
            scope: "repo",
            targetPath,
            status: "manual_merge_required",
            summary: merge.reason,
            manualCommand: "ac adapter claude-config",
          });
        }
      }
    }

    if (profile === "repo" && hostId === "cursor" && repoRoot) {
      const mcpRel = ".cursor/mcp.json";
      const mcpPath = join(repoRoot, ".cursor", "mcp.json");
      const mcpPresence = probeRepoFilePresence(repoRoot, mcpRel);
      if (mcpPresence === "missing") {
        actions.push({
          id: "host-cursor-mcp",
          kind: "write_cursor_mcp",
          hostId,
          scope: "repo",
          targetPath: mcpPath,
          status: "ready_to_apply",
          summary: "Create project-local Cursor MCP config (.cursor/mcp.json).",
          manualCommand: "ac adapter cursor-config",
          contentToWrite: renderCursorMcpConfig({ command }),
          authorizedRoot: repoRoot,
          relativeTarget: mcpRel,
        });
      } else if (mcpPresence === "unsafe_symlink") {
        actions.push({
          id: "host-cursor-mcp",
          kind: "write_cursor_mcp",
          hostId,
          scope: "repo",
          targetPath: mcpPath,
          status: "blocked",
          summary:
            "Refusing to write .cursor/mcp.json (symlink, exceeds the read limit, or is unreadable).",
        });
      } else {
        const snap = readRegularFileSnapshotUnderRoot(repoRoot, mcpRel);
        const merge = inspectMcpServersJsonMerge({
          existingContent: snap.content,
          command,
          fileLabel: ".cursor/mcp.json",
        });
        if (merge.status === "already_configured") {
          actions.push({
            id: "host-cursor-mcp",
            kind: "write_cursor_mcp",
            hostId,
            scope: "repo",
            targetPath: mcpPath,
            status: "already_configured",
            summary: "Cursor MCP config already references AgentCarry.",
          });
        } else if (merge.status === "ready_to_merge") {
          actions.push({
            id: "host-cursor-mcp",
            kind: "merge_cursor_mcp",
            hostId,
            scope: "repo",
            targetPath: mcpPath,
            status: "ready_to_apply",
            summary: merge.summary,
            manualCommand: "ac adapter cursor-config",
            contentToWrite: merge.mergedContent,
            authorizedRoot: repoRoot,
            relativeTarget: mcpRel,
            expectedSnapshot: snap,
          });
        } else {
          actions.push({
            id: "host-cursor-mcp",
            kind: "write_cursor_mcp",
            hostId,
            scope: "repo",
            targetPath: mcpPath,
            status: "manual_merge_required",
            summary: merge.reason,
            manualCommand: "ac adapter cursor-config",
          });
        }
      }

      const rulesRel = ".cursor/rules/agentcarry.mdc";
      const rulesPath = join(repoRoot, ".cursor", "rules", "agentcarry.mdc");
      const rulesPresence = probeRepoFilePresence(repoRoot, rulesRel);
      if (rulesPresence === "missing") {
        actions.push({
          id: "host-cursor-rules",
          kind: "write_cursor_rules",
          hostId,
          scope: "repo",
          targetPath: rulesPath,
          status: "ready_to_apply",
          summary: "Create Cursor continuity rule (.cursor/rules/agentcarry.mdc).",
          manualCommand: "ac adapter cursor-rules",
          contentToWrite: renderCursorRulesMdc(),
          authorizedRoot: repoRoot,
          relativeTarget: rulesRel,
        });
      } else if (rulesPresence === "unsafe_symlink") {
        actions.push({
          id: "host-cursor-rules",
          kind: "write_cursor_rules",
          hostId,
          scope: "repo",
          targetPath: rulesPath,
          status: "blocked",
          summary:
            "Refusing to write .cursor/rules/agentcarry.mdc (symlink, exceeds the read limit, or is unreadable).",
        });
      } else {
        const snap = readRegularFileSnapshotUnderRoot(repoRoot, rulesRel);
        const alreadyOk =
          /AgentCarry|carry_prime/i.test(snap.content) &&
          inspectAgentsMdMerge(snap.content).status === "already_configured";
        const expectedNorm = normalizeLineEndings(renderCursorRulesMdc());
        const configured = alreadyOk || normalizeLineEndings(snap.content) === expectedNorm;
        actions.push({
          id: "host-cursor-rules",
          kind: "write_cursor_rules",
          hostId,
          scope: "repo",
          targetPath: rulesPath,
          status: configured ? "already_configured" : "manual_merge_required",
          summary: configured
            ? "Cursor continuity rule is already present."
            : "Existing .cursor/rules/agentcarry.mdc differs; review manually.",
          manualCommand: "ac adapter cursor-rules",
        });
      }
    }

    if (profile === "repo" && hostId === "gemini-cli" && repoRoot) {
      const rel = ".gemini/settings.json";
      const targetPath = join(repoRoot, ".gemini", "settings.json");
      const presence = probeRepoFilePresence(repoRoot, rel);
      const hostInfo = detectedById.get(hostId);
      const explicitlySelected = options.hosts !== undefined && options.hosts.includes("gemini-cli");
      const hasGeminiBinary = Boolean(hostInfo?.binaryPath);
      const hasRepoGeminiMarker = Boolean(hostInfo?.signals.some((s) => s.startsWith("repo:")));
      if (presence === "missing") {
        if (!explicitlySelected && !hasGeminiBinary && !hasRepoGeminiMarker) {
          actions.push({
            id: "host-gemini-mcp",
            kind: "write_gemini_mcp",
            hostId,
            scope: "manual",
            targetPath,
            status: "manual_only",
            summary:
              "Gemini CLI binary not detected (only ~/.gemini/settings.json found); pass `--host gemini-cli` to create .gemini/settings.json.",
            manualCommand: "ac setup --apply --host gemini-cli",
          });
        } else {
          actions.push({
            id: "host-gemini-mcp",
            kind: "write_gemini_mcp",
            hostId,
            scope: "repo",
            targetPath,
            status: "ready_to_apply",
            summary: "Create project-local Gemini CLI MCP config (.gemini/settings.json, trust: false).",
            manualCommand: "ac adapter gemini-config",
            contentToWrite: renderGeminiCliConfig({ command }),
            authorizedRoot: repoRoot,
            relativeTarget: rel,
          });
        }
      } else if (presence === "unsafe_symlink") {
        actions.push({
          id: "host-gemini-mcp",
          kind: "write_gemini_mcp",
          hostId,
          scope: "repo",
          targetPath,
          status: "blocked",
          summary:
            "Refusing to write .gemini/settings.json (symlink, exceeds the read limit, or is unreadable).",
        });
      } else {
        const snap = readRegularFileSnapshotUnderRoot(repoRoot, rel);
        const merge = inspectMcpServersJsonMerge({
          existingContent: snap.content,
          command,
          fileLabel: ".gemini/settings.json",
          includeGeminiTrustFalse: true,
        });
        if (merge.status === "already_configured") {
          actions.push({
            id: "host-gemini-mcp",
            kind: "write_gemini_mcp",
            hostId,
            scope: "repo",
            targetPath,
            status: "already_configured",
            summary: "Gemini CLI config already references AgentCarry.",
          });
        } else if (merge.status === "ready_to_merge") {
          actions.push({
            id: "host-gemini-mcp",
            kind: "merge_gemini_mcp",
            hostId,
            scope: "repo",
            targetPath,
            status: "ready_to_apply",
            summary: merge.summary,
            manualCommand: "ac adapter gemini-config",
            contentToWrite: merge.mergedContent,
            authorizedRoot: repoRoot,
            relativeTarget: rel,
            expectedSnapshot: snap,
          });
        } else {
          actions.push({
            id: "host-gemini-mcp",
            kind: "write_gemini_mcp",
            hostId,
            scope: "repo",
            targetPath,
            status: "manual_merge_required",
            summary: merge.reason,
            manualCommand: "ac adapter gemini-config",
          });
        }
      }
    }

    if (isNativeGlobalMcpHost(hostId) && (profile === "repo" || includeGlobal || probeGlobalHosts)) {
      const hasRepoAdapter = hostId === "claude-code" || hostId === "gemini-cli";
      const hostInfo = detectedById.get(hostId);
      const addSpec = getNativeMcpAddArgs(hostId, command);
      const configPathHint = resolveHostConfigPathHint(hostId, homeDir, options.env);
      const actionId = `host-${hostId}-global-mcp`;

      if (!probeGlobalHosts && hasRepoAdapter) {
        // Dual-mode hosts already plan repo-local configs without --global; avoid extra manual noise.
      } else if (probeGlobalHosts && hostInfo?.binaryPath) {
        const preProbeIdentity = captureBinaryIdentity(hostInfo.binaryPath);
        const probe = probeNativeHostMcp({
          hostId,
          binaryPath: hostInfo.binaryPath,
          homeDir,
          command,
          ...(options.env ? { env: options.env } : {}),
        });
        const stableIdentity: NativeBinaryIdentity | null =
          preProbeIdentity && matchesBinaryIdentity(hostInfo.binaryPath, preProbeIdentity)
            ? preProbeIdentity
            : null;

        const autoWriteAllowed = isNativeGlobalMcpAutoWriteHost(hostId);
        if (probe.state === "already_configured") {
          if (!autoWriteAllowed) {
            const removeSpec = getNativeMcpRemoveArgs(hostId);
            actions.push({
              id: actionId,
              kind: "manual_host_config",
              hostId,
              scope: "manual",
              targetPath: probe.configPathHint,
              status: "manual_only",
              summary: `${hostId} already registers the "agentcarry" MCP server, but automatic global management is disabled pending verified host config persistence${removeSpec ? `; remove manually via \`${removeSpec.display}\`.` : "."}`,
              ...(removeSpec ? { manualCommand: removeSpec.display } : {}),
            });
          } else {
            actions.push({
              id: actionId,
              kind: "register_native_global_mcp",
              hostId,
              scope: "global_host",
              targetPath: probe.configPathHint,
              status: "already_configured",
              summary: probe.detail,
              nativeBinaryPath: hostInfo.binaryPath,
              ...(stableIdentity ? { nativeBinaryIdentity: stableIdentity } : {}),
            });
          }
        } else if (probe.state === "missing" && includeGlobal && !autoWriteAllowed) {
          actions.push({
            id: actionId,
            kind: "manual_host_config",
            hostId,
            scope: "manual",
            targetPath: probe.configPathHint,
            status: "manual_only",
            summary: `Global ${hostId} MCP is probe-only (automatic writes disabled pending verified host config persistence); run \`${probe.addCommandDisplay}\` manually.`,
            manualCommand: probe.addCommandDisplay,
          });
        } else if (probe.state === "missing" && includeGlobal && stableIdentity) {
          actions.push({
            id: actionId,
            kind: "register_native_global_mcp",
            hostId,
            scope: "global_host",
            targetPath: probe.configPathHint,
            status: "ready_to_apply",
            summary: probe.detail,
            manualCommand: probe.addCommandDisplay,
            nativeBinaryPath: hostInfo.binaryPath,
            nativeBinaryIdentity: stableIdentity,
          });
        } else if (probe.state === "missing" && includeGlobal && !stableIdentity) {
          actions.push({
            id: actionId,
            kind: "manual_host_config",
            hostId,
            scope: "manual",
            targetPath: probe.configPathHint,
            status: "manual_only",
            summary: `Unable to establish stable executable identity for ${hostId} during preview; run \`${probe.addCommandDisplay}\` manually.`,
            manualCommand: probe.addCommandDisplay,
          });
        } else if (probe.state === "conflict") {
          actions.push({
            id: actionId,
            kind: "register_native_global_mcp",
            hostId,
            scope: "global_host",
            targetPath: probe.configPathHint,
            status: "manual_merge_required",
            summary: probe.detail,
          });
        } else {
          actions.push({
            id: actionId,
            kind: "manual_host_config",
            hostId,
            scope: "manual",
            targetPath: probe.configPathHint,
            status: "manual_only",
            summary:
              probe.state === "missing"
                ? `Global ${hostId} MCP not registered yet; pass --apply --global (interactive TTY) or run \`${probe.addCommandDisplay}\`.`
                : probe.detail,
            ...(probe.state === "missing" ? { manualCommand: probe.addCommandDisplay } : {}),
          });
        }
      } else {
        actions.push({
          id: actionId,
          kind: "manual_host_config",
          hostId,
          scope: "manual",
          targetPath: configPathHint,
          status: "manual_only",
          summary: isNativeGlobalMcpAutoWriteHost(hostId)
            ? `Global ${hostId} MCP is not edited without --global; run interactive \`ac setup\` / \`ac setup --apply --global\` or \`${addSpec.display}\`.`
            : `Global ${hostId} MCP is probe-only (automatic writes disabled pending verified host config persistence); run \`${addSpec.display}\` manually.`,
          manualCommand: addSpec.display,
        });
      }
    }

    if (profile === "repo" && hostId === "omp") {
      actions.push({
        id: "host-omp-global-mcp",
        kind: "manual_host_config",
        hostId,
        scope: "manual",
        targetPath: join(homeDir, ".omp", "agent", "mcp.json"),
        status: "manual_only",
        summary:
          "OMP works via AGENTS.md + universal SKILL.md (no native `omp mcp` subcommand); optionally add `agentcarry` stdio entry in ~/.omp/agent/mcp.json.",
        manualCommand: "ac adapter agents-bridge",
      });
    }

    if (profile === "repo" && hostId === "hermes") {
      actions.push({
        id: "host-hermes-global-mcp",
        kind: "manual_host_config",
        hostId,
        scope: "manual",
        targetPath: join(homeDir, ".hermes", "config.yaml"),
        status: "manual_only",
        summary:
          "Global Hermes YAML config is never auto-edited; register stdio `ac mcp` in ~/.hermes/config.yaml and keep AGENTS.md + universal SKILL.md active.",
        manualCommand: "ac adapter agents-bridge",
      });
    }

    if (profile === "repo" && hostId === "openclaw") {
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

  const trackedManifestForBinding = repository.repoRoot
    ? (() => {
        try {
          return readExistingManifest(repository.repoRoot);
        } catch {
          return null;
        }
      })()
    : null;
  const effectiveAgentCarryHome = resolveCanonicalPath(
    resolveAgentCarryHome(options.agentCarryHomeDir),
  );

  const annotatedActions = annotateSetupActions(
    actions,
    repoRoot,
    skillProbe.status.state,
    repoInspection.commonGitDir,
  );
  const actionSignature = computeSetupActionSignature(annotatedActions);

  return {
    profile,
    stateHomeDir: effectiveAgentCarryHome,
    repository,
    detectedHosts,
    selectedHosts,
    sharedSkill: skillProbe.status,
    actions: annotatedActions,
    ...(notes.length > 0 ? { notes } : {}),
    planBinding: {
      intent: planIntent,
      profile,
      cwd,
      command,
      homeDir,
      ...(options.agentCarryHomeDir !== undefined
        ? { agentCarryHomeDir: resolve(options.agentCarryHomeDir) }
        : {}),
      effectiveAgentCarryHome,
      explicitHosts: normalizedExplicitHosts,
      includeInit,
      includeSkill,
      includeGlobal,
      actionSignature,
      ...(repository.repoRoot !== undefined ? { canonicalRepoRoot: repository.repoRoot } : {}),
      ...(repository.gitRef !== undefined ? { gitRef: repository.gitRef } : {}),
      manifestExists: trackedManifestForBinding !== null,
      ...(trackedManifestForBinding?.manifest.projectId !== undefined
        ? { manifestProjectId: trackedManifestForBinding.manifest.projectId }
        : {}),
      ...(repository.projectId !== undefined ? { projectId: repository.projectId } : {}),
      ...(minimalLocalOnlyStateForBinding !== null
        ? {
            localOnlyTrackedPaths: minimalLocalOnlyStateForBinding.trackedPaths,
            localOnlyIgnoredByGit: minimalLocalOnlyStateForBinding.ignoredByGit,
          }
        : {}),
    },
  };
}

function runReadOnlySelfCheck(cwd: string, agentCarryHomeDir?: string): SetupSelfCheckSummary | undefined {
  let primeOk = false;
  let primeDetail = "not initialized";
  try {
    const compiled = primeScope({
      cwd,
      ...(agentCarryHomeDir ? { homeDir: agentCarryHomeDir } : {}),
    });
    primeOk = true;
    primeDetail = `ok (scope=${compiled.scopeId}, tokens=${compiled.totalTokens}/${compiled.tokenBudget})`;
  } catch (error) {
    primeOk = false;
    primeDetail = sanitizeSafeErrorMessage(error instanceof Error ? error.message : String(error));
  }

  try {
    const doc = runDoctor({
      cwd,
      ...(agentCarryHomeDir ? { homeDir: agentCarryHomeDir } : {}),
      skipDefaultGlobalConfigs: true,
    });
    return {
      primeOk,
      primeDetail,
      doctorErrors: doc.errorCount,
      doctorWarnings: doc.warnCount,
    };
  } catch {
    return {
      primeOk,
      primeDetail,
      doctorErrors: 1,
      doctorWarnings: 0,
    };
  }
}

export function applySetup(rawOptions: SetupOptions = {}): SetupApplyResult {
  // Snapshot all caller options + approvedPlan once at entry so dynamic getters or
  // mutable arrays cannot flip hosts/actions between verification and execution (H3-03/H3-04).
  const options = snapshotSetupOptions(rawOptions);
  assertNoSecretInSetupPath(options.cwd, "--cwd");
  assertNoSecretInSetupPath(options.homeDir, "homeDir");
  assertNoSecretInSetupPath(options.agentCarryHomeDir, "--home");
  const cwd = resolve(options.cwd ?? process.cwd());
  const command = assertValidSetupCommand(options.command);
  const profile = validateSetupProfile(options.profile);
  const homeDir = resolve(options.homeDir ?? homedir());
  const includeInit = options.includeInit ?? true;
  const includeSkill = options.includeSkill ?? true;
  const includeGlobal = options.includeGlobal ?? false;
  const normalizedExplicitHosts = normalizeExplicitHosts(options.hosts);
  if (options.approvedPlan !== undefined) {
    const binding = options.approvedPlan.planBinding;
    const expectedAcHome =
      options.agentCarryHomeDir !== undefined ? resolve(options.agentCarryHomeDir) : undefined;
    const liveEffectiveAcHome = resolveCanonicalPath(
      resolveAgentCarryHome(options.agentCarryHomeDir),
    );
    const liveActionSignature = computeSetupActionSignature(options.approvedPlan.actions);
    if (
      !binding ||
      binding.intent !== "apply" ||
      options.approvedPlan.profile !== profile ||
      binding.profile !== profile ||
      binding.cwd !== cwd ||
      binding.command !== command ||
      binding.homeDir !== homeDir ||
      binding.agentCarryHomeDir !== expectedAcHome ||
      binding.effectiveAgentCarryHome !== liveEffectiveAcHome ||
      !sameStringArray(binding.explicitHosts, normalizedExplicitHosts) ||
      binding.includeInit !== includeInit ||
      binding.includeSkill !== includeSkill ||
      binding.includeGlobal !== includeGlobal ||
      binding.actionSignature !== liveActionSignature
    ) {
      throw new Error(
        "APPROVED_PLAN_MISMATCH: Setup execution parameters or action set differ from or lack binding on the approved preview plan.",
      );
    }
    const liveRepoInspection = inspectRepositoryWithGit(cwd, options.agentCarryHomeDir);
    const liveRepo = liveRepoInspection.status;
    const liveManifest = liveRepo.repoRoot
      ? (() => {
          try {
            return readExistingManifest(liveRepo.repoRoot);
          } catch {
            return null;
          }
        })()
      : null;
    if (
      liveRepo.repoRoot !== binding.canonicalRepoRoot ||
      liveRepo.gitRef !== binding.gitRef ||
      liveRepo.projectId !== binding.projectId ||
      (liveManifest !== null) !== binding.manifestExists ||
      liveManifest?.manifest.projectId !== binding.manifestProjectId
    ) {
      throw new Error(
        "APPROVED_PLAN_MISMATCH: Repository root, git ref, or manifest identity changed since the approved preview plan.",
      );
    }
    if (profile === "minimal" && includeInit && liveRepo.repoRoot) {
      let liveLocalOnlyState;
      try {
        liveLocalOnlyState = inspectLocalOnlyGitState(
          liveRepo.repoRoot,
          liveRepoInspection.commonGitDir,
        );
      } catch {
        throw new Error(
          "APPROVED_PLAN_MISMATCH: Unable to re-verify Git local-only state for the approved minimal preview plan.",
        );
      }
      if (
        !sameStringArray(liveLocalOnlyState.trackedPaths, binding.localOnlyTrackedPaths) ||
        liveLocalOnlyState.ignoredByGit !== binding.localOnlyIgnoredByGit
      ) {
        throw new Error(
          "APPROVED_PLAN_MISMATCH: Git tracked/ignore state for .agentcarry/ changed since the approved minimal preview plan.",
        );
      }
    }
  }
  const inspect = options.approvedPlan ?? inspectSetup(options);
  if (profile === "minimal") {
    const forbiddenRepoAction = inspect.actions.find((a) =>
      MINIMAL_FORBIDDEN_REPO_ACTION_KINDS.has(a.kind),
    );
    if (forbiddenRepoAction) {
      throw new Error(
        `APPROVED_PLAN_MISMATCH: Profile "minimal" refuses repo-local configuration action "${forbiddenRepoAction.id}" (${forbiddenRepoAction.kind}).`,
      );
    }
  }
  // When executing an approvedPlan, ALWAYS re-derive trusted local/skill file-write payloads
  // from live disk state and verify exact parity (never leaving the map null or falling back
  // to caller-supplied mutable action payloads; closes H2-02/H-02 and H3-04).
  let trustedLiveLocalActionById: Map<string, SetupPlanAction> | null = null;
  if (options.approvedPlan !== undefined) {
    const { approvedPlan: _dropApprovedPlan, ...liveInspectBaseOptions } = options;
    const liveLocalPlan = inspectSetup({
      ...liveInspectBaseOptions,
      planIntent: "apply",
      includeGlobal: false,
      probeGlobalHosts: false,
    });
    trustedLiveLocalActionById = new Map(liveLocalPlan.actions.map((a) => [a.id, a]));
    for (const action of inspect.actions) {
      if (
        action.status !== "ready_to_apply" ||
        action.kind === "init_repo" ||
        action.kind === "register_native_global_mcp" ||
        action.kind === "manual_host_config"
      ) {
        continue;
      }
      const liveAction = trustedLiveLocalActionById.get(action.id);
      if (
        !liveAction ||
        liveAction.status !== "ready_to_apply" ||
        liveAction.kind !== action.kind ||
        liveAction.scope !== action.scope ||
        liveAction.targetPath !== action.targetPath ||
        liveAction.authorizedRoot !== action.authorizedRoot ||
        liveAction.relativeTarget !== action.relativeTarget ||
        liveAction.contentToWrite !== action.contentToWrite ||
        !sameExpectedSnapshot(liveAction.expectedSnapshot, action.expectedSnapshot)
      ) {
        throw new Error(
          `APPROVED_PLAN_MISMATCH: Action "${action.id}" write payload or target snapshot no longer matches live repository/home state.`,
        );
      }
    }
  }
  const hasGlobalScope =
    Boolean(options.includeGlobal) ||
    inspect.actions.some((a) => a.scope === "global_host" && a.status === "ready_to_apply");
  if (hasGlobalScope && options.globalWriteApproved !== true) {
    throw new Error(
      "GLOBAL_WRITE_NOT_APPROVED: Refusing to modify global host configs without explicit human approval (globalWriteApproved: true).",
    );
  }

  const outcomes: SetupApplyActionOutcome[] = [];
  let appliedCount = 0;
  let skippedCount = 0;
  let manualCount = 0;
  let failedCount = 0;
  let repoInitFailed = false;

  let backupRun: SetupBackupRun | null = null;
  const ensureBackupRun = (): SetupBackupRun => {
    if (!backupRun) {
      backupRun = createSetupBackupRun(options.agentCarryHomeDir);
    }
    return backupRun;
  };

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
      if (action.kind === "init_repo") {
        repoInitFailed = true;
      }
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

    const canonicalHomeSkillPath = resolve(
      resolveCanonicalPath(homeDir),
      ".agents",
      "skills",
      "agentcarry",
      "SKILL.md",
    );
    const resolvedActionDest =
      action.authorizedRoot && action.relativeTarget
        ? resolve(resolveCanonicalPath(action.authorizedRoot), action.relativeTarget)
        : resolve(action.targetPath);
    const isSharedSkillWrite =
      action.scope === "user_skill" ||
      action.kind === "install_shared_skill" ||
      action.id === "shared-skill" ||
      resolvedActionDest === canonicalHomeSkillPath ||
      resolve(action.targetPath) === canonicalHomeSkillPath;
    if (
      isSharedSkillWrite &&
      action.status === "ready_to_apply" &&
      options.skillWriteApproved !== true
    ) {
      manualCount += 1;
      outcomes.push({
        id: action.id,
        kind: action.kind,
        targetPath: action.targetPath,
        outcome: "manual_required",
        detail:
          "Skipped user-level shared Skill in non-interactive/unapproved mode ([local-only] path outside repo); run interactively or pass --with-skill to install.",
        manualCommand:
          inspect.profile === "minimal"
            ? "ac setup --apply --profile minimal --with-skill"
            : "ac setup --apply --with-skill",
      });
      continue;
    }

    if (repoInitFailed && action.kind !== "init_repo") {
      failedCount += 1;
      outcomes.push({
        id: action.id,
        kind: action.kind,
        targetPath: action.targetPath,
        outcome: "failed",
        detail: "Skipped action because repository initialization failed or was blocked.",
        ...(action.manualCommand ? { manualCommand: action.manualCommand } : {}),
      });
      continue;
    }

    if (action.kind === "init_repo") {
      try {
        const useLocalOnly = action.localOnlyInit === true || inspect.profile === "minimal";
        const initRes = initProject({
          cwd: inspect.planBinding?.canonicalRepoRoot ?? inspect.repository.cwd,
          ...(options.agentCarryHomeDir ? { homeDir: options.agentCarryHomeDir } : {}),
          ...(useLocalOnly ? { localOnly: true } : {}),
        });
        appliedCount += 1;
        const localDetail =
          initRes.localOnlyIgnoreSource === "existing_ignore"
            ? "local-only via existing Git ignore rules"
            : `local-only via .git/info/exclude ${initRes.gitExcludeUpdated ? "updated" : "already ignored"}`;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: initRes.manifestPath,
          outcome: "applied",
          detail: useLocalOnly
            ? `Initialized project ${initRes.projectId} (scope=${initRes.scopeId}, ${localDetail}).`
            : `Initialized project ${initRes.projectId} (scope=${initRes.scopeId}).`,
        });
      } catch (error) {
        repoInitFailed = true;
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
      action.kind === "register_native_global_mcp" &&
      action.hostId &&
      isNativeGlobalMcpHost(action.hostId) &&
      action.nativeBinaryPath
    ) {
      if (repoInitFailed) {
        failedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: action.targetPath,
          outcome: "failed",
          detail:
            "Skipped global host MCP registration because repository initialization failed or was blocked.",
          ...(action.manualCommand ? { manualCommand: action.manualCommand } : {}),
        });
        continue;
      }
      if (!isNativeGlobalMcpAutoWriteHost(action.hostId)) {
        failedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: action.targetPath,
          outcome: "failed",
          detail: `Automatic global MCP management is disabled for ${action.hostId} pending verified host config persistence.`,
          ...(action.manualCommand ? { manualCommand: action.manualCommand } : {}),
        });
        continue;
      }
      if (options.globalWriteApproved !== true) {
        failedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: action.targetPath,
          outcome: "failed",
          detail: "GLOBAL_WRITE_NOT_APPROVED: global host MCP registration requires explicit approval.",
        });
        continue;
      }
      if (
        !action.nativeBinaryIdentity ||
        !matchesBinaryIdentity(action.nativeBinaryPath, action.nativeBinaryIdentity)
      ) {
        failedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: action.targetPath,
          outcome: "failed",
          detail: `Aborted ${action.hostId} global MCP registration: host binary lacks stable identity or changed since preview approval.`,
        });
        continue;
      }
      let execRes;
      try {
        if (action.targetPath !== resolveHostConfigPathHint(action.hostId, homeDir, options.env)) {
          throw new Error(`Aborted ${action.hostId} registration: configuration path changed since preview approval.`);
        }
        execRes = applyNativeHostMcpAdd({
          hostId: action.hostId,
          binaryPath: action.nativeBinaryPath,
          expectedBinaryIdentity: action.nativeBinaryIdentity,
          homeDir,
          command,
          backupRun: ensureBackupRun(),
          actionId: action.id,
          globalWriteApproved: true,
          ...(options.env ? { env: options.env } : {}),
        });
      } catch (error) {
        failedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: action.targetPath,
          outcome: "failed",
          detail: error instanceof Error ? error.message : String(error),
          ...(action.manualCommand ? { manualCommand: action.manualCommand } : {}),
        });
        continue;
      }
      if (execRes.ok) {
        appliedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: action.targetPath,
          outcome: "applied",
          detail: execRes.detail,
        });
      } else {
        failedCount += 1;
        outcomes.push({
          id: action.id,
          kind: action.kind,
          targetPath: action.targetPath,
          outcome: "failed",
          detail: execRes.detail,
          ...(execRes.manualCommand ? { manualCommand: execRes.manualCommand } : {}),
        });
      }
      continue;
    }

    const effectiveFileAction =
      trustedLiveLocalActionById !== null
        ? trustedLiveLocalActionById.get(action.id)
        : action;
    if (effectiveFileAction === undefined) {
      throw new Error(
        `APPROVED_PLAN_MISMATCH: Action "${action.id}" is missing from live-verified local setup actions.`,
      );
    }
    if (
      effectiveFileAction.expectedSnapshot &&
      effectiveFileAction.contentToWrite !== undefined &&
      effectiveFileAction.authorizedRoot &&
      isAbsolute(effectiveFileAction.authorizedRoot) &&
      effectiveFileAction.relativeTarget
    ) {
      try {
        const { writtenPath } = replaceFileSafelyWithBackup({
          authorizedRootPath: effectiveFileAction.authorizedRoot,
          relativeTarget: effectiveFileAction.relativeTarget,
          nextContent: effectiveFileAction.contentToWrite,
          expectedSnapshot: effectiveFileAction.expectedSnapshot,
          backupRun: ensureBackupRun(),
          actionId: effectiveFileAction.id,
        });
        appliedCount += 1;
        outcomes.push({
          id: effectiveFileAction.id,
          kind: effectiveFileAction.kind,
          targetPath: writtenPath,
          outcome: "applied",
          detail: effectiveFileAction.summary,
        });
      } catch (error) {
        failedCount += 1;
        outcomes.push({
          id: effectiveFileAction.id,
          kind: effectiveFileAction.kind,
          targetPath: effectiveFileAction.targetPath,
          outcome: "failed",
          detail: error instanceof Error ? error.message : String(error),
        });
      }
      continue;
    }

    if (
      effectiveFileAction.contentToWrite !== undefined &&
      effectiveFileAction.authorizedRoot &&
      isAbsolute(effectiveFileAction.authorizedRoot) &&
      effectiveFileAction.relativeTarget
    ) {
      try {
        const writtenPath = publishFileExclusiveUnderRoot({
          authorizedRootPath: effectiveFileAction.authorizedRoot,
          relativeTarget: effectiveFileAction.relativeTarget,
          content: effectiveFileAction.contentToWrite,
        });
        appliedCount += 1;
        outcomes.push({
          id: effectiveFileAction.id,
          kind: effectiveFileAction.kind,
          targetPath: writtenPath,
          outcome: "applied",
          detail: effectiveFileAction.summary,
        });
      } catch (error) {
        failedCount += 1;
        outcomes.push({
          id: effectiveFileAction.id,
          kind: effectiveFileAction.kind,
          targetPath: effectiveFileAction.targetPath,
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

  let backupDir: string | undefined;
  if (backupRun && (backupRun as SetupBackupRun).entries.length > 0) {
    backupDir = (backupRun as SetupBackupRun).backupDir;
    try {
      finalizeSetupBackupManifest(backupRun);
    } catch (error) {
      failedCount += 1;
      outcomes.push({
        id: "setup-backup-manifest",
        kind: "manual_host_config",
        targetPath: backupDir,
        outcome: "failed",
        detail: `Failed to finalize setup backup manifest: ${error instanceof Error ? error.message : String(error)}`,
        pathVisibility: "local-only",
        uninstallNote: "Local setup backup artifact outside repo; inspect manually.",
      });
    }
  }

  const selfCheck = inspect.repository.isGitRepo
    ? runReadOnlySelfCheck(inspect.repository.cwd, options.agentCarryHomeDir)
    : undefined;

  const actionById = new Map(inspect.actions.map((action) => [action.id, action]));
  const outcomesWithMetadata = outcomes.map((outcome) => {
    const action = actionById.get(outcome.id);
    return action
      ? {
          ...outcome,
          pathVisibility: action.pathVisibility,
          uninstallNote: action.uninstallNote,
        }
      : outcome;
  });

  return {
    inspect,
    appliedCount,
    skippedCount,
    manualCount,
    failedCount,
    outcomes: outcomesWithMetadata,
    ...(backupDir ? { backupDir } : {}),
    ...(selfCheck ? { selfCheck } : {}),
  };
}

/**
 * Safely removes AgentCarry-managed repo bridges/nodes (and optionally global native MCP
 * registrations when `includeGlobal: true` AND `globalWriteApproved: true`) by surgical
 * marker/node removal — NEVER restoring stale full-file backups over subsequent user edits,
 * and NEVER deleting `.agentcarry/` or SQLite state.
 */
export function uninstallSetup(rawOptions: SetupOptions = {}): SetupUninstallResult {
  // Snapshot all caller options + approvedPlan once at entry so dynamic getters cannot
  // widen uninstall scope after plan binding verification (closes H3-03).
  const options = snapshotSetupOptions(rawOptions);
  assertNoSecretInSetupPath(options.cwd, "--cwd");
  assertNoSecretInSetupPath(options.homeDir, "homeDir");
  assertNoSecretInSetupPath(options.agentCarryHomeDir, "--home");
  const cwd = resolve(options.cwd ?? process.cwd());
  const homeDir = resolve(options.homeDir ?? homedir());
  const platform = options.platform ?? process.platform;
  const pathEnv = options.pathEnv ?? process.env.PATH ?? "";
  const pathextEnv = options.pathextEnv ?? process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM";
  const command = assertValidSetupCommand(options.command);
  const validatedProfile =
    options.profile !== undefined ? validateSetupProfile(options.profile) : undefined;
  if (validatedProfile === "minimal") {
    throw new Error(
      "APPROVED_PLAN_MISMATCH: Cannot combine profile \"minimal\" with setup uninstall.",
    );
  }
  const includeGlobal = options.includeGlobal ?? false;
  const normalizedExplicitHosts = normalizeExplicitHosts(options.hosts);
  if (options.approvedPlan !== undefined) {
    const binding = options.approvedPlan.planBinding;
    const expectedAcHome =
      options.agentCarryHomeDir !== undefined ? resolve(options.agentCarryHomeDir) : undefined;
    const liveEffectiveAcHome = resolveCanonicalPath(
      resolveAgentCarryHome(options.agentCarryHomeDir),
    );
    const liveActionSignature = computeSetupActionSignature(options.approvedPlan.actions);
    if (
      !binding ||
      binding.intent !== "uninstall" ||
      binding.profile === "minimal" ||
      options.approvedPlan.profile === "minimal" ||
      binding.profile !== options.approvedPlan.profile ||
      (validatedProfile !== undefined && binding.profile !== validatedProfile) ||
      binding.cwd !== cwd ||
      binding.command !== command ||
      binding.homeDir !== homeDir ||
      binding.agentCarryHomeDir !== expectedAcHome ||
      binding.effectiveAgentCarryHome !== liveEffectiveAcHome ||
      !sameStringArray(binding.explicitHosts, normalizedExplicitHosts) ||
      binding.includeGlobal !== includeGlobal ||
      binding.actionSignature !== liveActionSignature
    ) {
      throw new Error(
        "APPROVED_PLAN_MISMATCH: Setup uninstall parameters differ from or lack binding on the approved preview plan.",
      );
    }
    const liveRepo = inspectRepository(cwd, options.agentCarryHomeDir);
    const liveManifest = liveRepo.repoRoot
      ? (() => {
          try {
            return readExistingManifest(liveRepo.repoRoot);
          } catch {
            return null;
          }
        })()
      : null;
    if (
      liveRepo.repoRoot !== binding.canonicalRepoRoot ||
      liveRepo.gitRef !== binding.gitRef ||
      (liveManifest !== null) !== binding.manifestExists ||
      liveManifest?.manifest.projectId !== binding.manifestProjectId
    ) {
      throw new Error(
        "APPROVED_PLAN_MISMATCH: Repository root, git ref, or manifest identity changed since the approved uninstall preview plan.",
      );
    }
  }

  if (includeGlobal && options.globalWriteApproved !== true) {
    throw new Error(
      "GLOBAL_WRITE_NOT_APPROVED: Refusing to modify global host configs during uninstall without explicit human approval (globalWriteApproved: true).",
    );
  }

  const repository = inspectRepository(cwd, options.agentCarryHomeDir);
  const outcomes: SetupUninstallOutcome[] = [];
  let removedCount = 0;
  let skippedCount = 0;
  let manualCount = 0;
  let failedCount = 0;

  let backupRun: SetupBackupRun | null = null;
  const ensureBackupRun = (): SetupBackupRun => {
    if (!backupRun) {
      backupRun = createSetupBackupRun(options.agentCarryHomeDir);
    }
    return backupRun;
  };

  const repoRoot = repository.repoRoot;
  if (repoRoot) {
    const selectedHostFilter = options.hosts !== undefined ? new Set<SetupHostId>(options.hosts) : null;
    const allRepoTargets: readonly {
      readonly id: string;
      readonly hostId?: SetupHostId;
      readonly rel: string;
      readonly allowDirectorySkip?: boolean;
      readonly inspectFn: (content: string) => ReturnType<typeof inspectAgentsMdUninstall>;
    }[] = [
      { id: "repo-agents-bridge", rel: "AGENTS.md", inspectFn: inspectAgentsMdUninstall },
      ...HOST_POINTER_BRIDGE_TARGETS.map((target) => ({
        id: target.id,
        ...(target.hostId !== undefined ? { hostId: target.hostId } : {}),
        rel: target.rel,
        ...(target.allowDirectorySkip ? { allowDirectorySkip: true } : {}),
        inspectFn: (content: string) => inspectHostPointerBridgeUninstall(content, target.rel),
      })),
      {
        id: "host-claude-hook",
        hostId: "claude-code",
        rel: ".claude/settings.local.json",
        inspectFn: (content) => inspectClaudeHookJsonUninstall(content, command),
      },
      {
        id: "host-cursor-mcp",
        hostId: "cursor",
        rel: ".cursor/mcp.json",
        inspectFn: (content) =>
          inspectMcpServersJsonUninstall({
            existingContent: content,
            command,
            fileLabel: ".cursor/mcp.json",
          }),
      },
      {
        id: "host-cursor-rules",
        hostId: "cursor",
        rel: ".cursor/rules/agentcarry.mdc",
        inspectFn: (content) => {
          const expectedNorm = normalizeLineEndings(renderCursorRulesMdc());
          if (normalizeLineEndings(content) === expectedNorm) {
            return {
              status: "ready_to_uninstall",
              nextContent: "",
              removeFile: true,
              summary: "Remove managed Cursor continuity rule (.cursor/rules/agentcarry.mdc).",
            };
          }
          return {
            status: "manual_required",
            reason:
              "Existing .cursor/rules/agentcarry.mdc was customized; refusing automatic removal.",
          };
        },
      },
      {
        id: "host-gemini-mcp",
        hostId: "gemini-cli",
        rel: ".gemini/settings.json",
        inspectFn: (content) =>
          inspectMcpServersJsonUninstall({
            existingContent: content,
            command,
            fileLabel: ".gemini/settings.json",
            allowGeminiTrustFalse: true,
          }),
      },
    ];
    // Respect `--host <id>` scoping on repo uninstall: only touch selected hosts (shared AGENTS.md
    // is removed only during full repo uninstall without --host filter; closes R2-H8).
    const repoTargets = selectedHostFilter
      ? allRepoTargets.filter((t) => t.hostId !== undefined && selectedHostFilter.has(t.hostId))
      : allRepoTargets;

    for (const target of repoTargets) {
      const fullPath = join(repoRoot, target.rel);
      if (target.allowDirectorySkip && isNonSymlinkRepoDirectory(repoRoot, target.rel)) {
        skippedCount += 1;
        outcomes.push({
          id: target.id,
          targetPath: fullPath,
          outcome: "skipped_not_present",
          detail: `${target.rel} is a rules directory (not a single file).`,
        });
        continue;
      }
      const presence = probeRepoFilePresence(repoRoot, target.rel);
      if (presence === "missing") {
        skippedCount += 1;
        outcomes.push({
          id: target.id,
          targetPath: fullPath,
          outcome: "skipped_not_present",
          detail: `${target.rel} does not exist.`,
        });
        continue;
      }
      if (presence === "unsafe_symlink") {
        failedCount += 1;
        outcomes.push({
          id: target.id,
          targetPath: fullPath,
          outcome: "failed",
          detail: `Refusing to touch ${target.rel} (symlink, exceeds the read limit, or is unreadable).`,
        });
        continue;
      }

      let snap: ExistingFileSnapshot;
      let plan: ReturnType<typeof inspectAgentsMdUninstall>;
      try {
        snap = readRegularFileSnapshotUnderRoot(repoRoot, target.rel);
        plan = target.inspectFn(snap.content);
      } catch (error) {
        failedCount += 1;
        outcomes.push({
          id: target.id,
          targetPath: fullPath,
          outcome: "failed",
          detail: sanitizeSafeErrorMessage(error instanceof Error ? error.message : String(error)),
        });
        continue;
      }
      if (plan.status === "not_present") {
        skippedCount += 1;
        outcomes.push({
          id: target.id,
          targetPath: fullPath,
          outcome: "skipped_not_present",
          detail: `No managed AgentCarry block found in ${target.rel}.`,
        });
        continue;
      }
      if (plan.status === "manual_required") {
        manualCount += 1;
        outcomes.push({
          id: target.id,
          targetPath: fullPath,
          outcome: "manual_required",
          detail: plan.reason,
        });
        continue;
      }

      try {
        if (plan.removeFile) {
          recordSetupBackupFile({
            run: ensureBackupRun(),
            actionId: target.id,
            targetPath: fullPath,
            bytes: snap.bytes,
            fileMode: snap.fileMode,
          });
          removeExistingFileUnderRoot({
            authorizedRootPath: repoRoot,
            relativeTarget: target.rel,
            expectedDev: snap.dev,
            expectedIno: snap.ino,
            expectedContentSha256: snap.contentSha256,
          });
        } else {
          replaceFileSafelyWithBackup({
            authorizedRootPath: repoRoot,
            relativeTarget: target.rel,
            nextContent: plan.nextContent,
            expectedSnapshot: snap,
            backupRun: ensureBackupRun(),
            actionId: target.id,
          });
        }
        removedCount += 1;
        outcomes.push({
          id: target.id,
          targetPath: fullPath,
          outcome: "removed",
          detail: plan.summary,
        });
      } catch (error) {
        failedCount += 1;
        outcomes.push({
          id: target.id,
          targetPath: fullPath,
          outcome: "failed",
          detail: sanitizeSafeErrorMessage(error instanceof Error ? error.message : String(error)),
        });
      }
    }
  }

  if (includeGlobal) {
    const detectedHosts = detectHosts({
      homeDir,
      ...(repoRoot ? { repoRoot } : {}),
      pathEnv,
      pathextEnv,
      platform,
    });
    const selectedSet =
      options.hosts !== undefined
        ? new Set<SetupHostId>(options.hosts)
        : new Set<SetupHostId>(detectedHosts.filter((h) => h.detected).map((h) => h.hostId));
    const plannedGlobalHosts = new Map<string, SetupPlanAction>();
    if (options.approvedPlan !== undefined) {
      for (const action of options.approvedPlan.actions) {
        if (
          action.hostId &&
          isNativeGlobalMcpHost(action.hostId) &&
          (action.scope === "global_host" || action.id === `host-${action.hostId}-global-mcp`)
        ) {
          plannedGlobalHosts.set(action.hostId, action);
        }
      }
    }

    for (const host of detectedHosts) {
      if (!selectedSet.has(host.hostId) || !isNativeGlobalMcpHost(host.hostId)) {
        continue;
      }
      const hostId: NativeGlobalMcpHostId = host.hostId;
      const configPathHint = resolveHostConfigPathHint(hostId, homeDir, options.env);
      const actionId = `host-${hostId}-global-mcp`;
      if (!isNativeGlobalMcpAutoWriteHost(hostId)) {
        const removeSpec = getNativeMcpRemoveArgs(hostId);
        manualCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: configPathHint,
          outcome: "manual_required",
          detail: `Automatic global MCP removal is disabled for ${hostId} pending verified host config persistence${removeSpec ? `; remove manually via \`${removeSpec.display}\`.` : "."}`,
          ...(removeSpec ? { manualCommand: removeSpec.display } : {}),
        });
        continue;
      }
      if (!host.binaryPath) {
        skippedCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: configPathHint,
          outcome: "skipped_not_present",
          detail: `${hostId} binary not found on PATH.`,
        });
        continue;
      }
      let approvedBinaryIdentity: NativeBinaryIdentity | undefined;
      if (options.approvedPlan !== undefined) {
        const plannedAction = plannedGlobalHosts.get(hostId);
        if (!plannedAction) {
          failedCount += 1;
          outcomes.push({
            id: actionId,
            targetPath: configPathHint,
            outcome: "failed",
            detail: `Refusing ${hostId} global MCP removal: host was not an approved uninstall target in the preview plan.`,
          });
          continue;
        }
        if (plannedAction.status !== "already_configured") {
          if (plannedAction.status === "manual_only") {
            manualCount += 1;
            outcomes.push({
              id: actionId,
              targetPath: configPathHint,
              outcome: "manual_required",
              detail: `${hostId} was manual-only in the approved preview plan; inspect manually instead of removing automatically.`,
              ...(plannedAction.manualCommand ? { manualCommand: plannedAction.manualCommand } : {}),
            });
            continue;
          }
          const driftProbe = probeNativeHostMcp({
            hostId,
            binaryPath: host.binaryPath,
            homeDir,
            command,
            ...(options.env ? { env: options.env } : {}),
          });
          if (driftProbe.state === "missing") {
            skippedCount += 1;
            outcomes.push({
              id: actionId,
              targetPath: driftProbe.configPathHint,
              outcome: "skipped_not_present",
              detail: `${hostId} does not register "agentcarry" MCP.`,
            });
            continue;
          }
          failedCount += 1;
          outcomes.push({
            id: actionId,
            targetPath: driftProbe.configPathHint,
            outcome: "failed",
            detail: `Refusing ${hostId} global MCP removal: host was not configured in the approved preview plan (current state: ${driftProbe.state}).`,
          });
          continue;
        }
        if (
          !plannedAction.nativeBinaryIdentity ||
          !matchesBinaryIdentity(host.binaryPath, plannedAction.nativeBinaryIdentity)
        ) {
          failedCount += 1;
          outcomes.push({
            id: actionId,
            targetPath: configPathHint,
            outcome: "failed",
            detail: `Refusing ${hostId} global MCP removal: host binary identity changed since preview approval.`,
          });
          continue;
        }
        if (
          resolveHostConfigPathHint(hostId, homeDir, options.env) !== plannedAction.targetPath
        ) {
          failedCount += 1;
          outcomes.push({
            id: actionId,
            targetPath: configPathHint,
            outcome: "failed",
            detail: `Refusing ${hostId} global MCP removal: configuration path changed since preview approval.`,
          });
          continue;
        }
        approvedBinaryIdentity = plannedAction.nativeBinaryIdentity;
      }

      const probe = probeNativeHostMcp({
        hostId,
        binaryPath: host.binaryPath,
        homeDir,
        command,
        ...(options.env ? { env: options.env } : {}),
      });
      if (
        approvedBinaryIdentity !== undefined &&
        !matchesBinaryIdentity(host.binaryPath, approvedBinaryIdentity)
      ) {
        failedCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: configPathHint,
          outcome: "failed",
          detail: `Refusing ${hostId} global MCP removal: host binary identity changed during pre-uninstall probe.`,
        });
        continue;
      }
      if (probe.state === "missing") {
        skippedCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: probe.configPathHint,
          outcome: "skipped_not_present",
          detail: `${hostId} does not register "agentcarry" MCP.`,
        });
        continue;
      }
      if (probe.state === "conflict") {
        manualCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: probe.configPathHint,
          outcome: "manual_required",
          detail: `${hostId} has a customized "agentcarry" MCP entry; inspect manually before removing.`,
        });
        continue;
      }
      // Fail closed on unavailable or any non-already_configured probe state (B-04).
      if (probe.state !== "already_configured") {
        manualCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: probe.configPathHint,
          outcome: "manual_required",
          detail: `${hostId} MCP probe did not confirm an exact AgentCarry entry (${probe.detail}); inspect manually.`,
        });
        continue;
      }

      let execRes;
      try {
        execRes = applyNativeHostMcpRemove({
          hostId,
          binaryPath: host.binaryPath,
          ...(approvedBinaryIdentity ? { expectedBinaryIdentity: approvedBinaryIdentity } : {}),
          homeDir,
          command,
          backupRun: ensureBackupRun(),
          actionId,
          globalWriteApproved: true,
          ...(options.env ? { env: options.env } : {}),
        });
      } catch (error) {
        failedCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: probe.configPathHint,
          outcome: "failed",
          detail: sanitizeSafeErrorMessage(error instanceof Error ? error.message : String(error)),
        });
        continue;
      }
      if (execRes.ok) {
        removedCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: probe.configPathHint,
          outcome: "removed",
          detail: execRes.detail,
        });
      } else if (execRes.failureKind === "execution_failed") {
        failedCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: probe.configPathHint,
          outcome: "failed",
          detail: sanitizeSafeErrorMessage(execRes.detail),
          ...(execRes.manualCommand ? { manualCommand: execRes.manualCommand } : {}),
        });
      } else {
        manualCount += 1;
        outcomes.push({
          id: actionId,
          targetPath: probe.configPathHint,
          outcome: "manual_required",
          detail: sanitizeSafeErrorMessage(execRes.detail),
          ...(execRes.manualCommand ? { manualCommand: execRes.manualCommand } : {}),
        });
      }
    }
  }

  let backupDir: string | undefined;
  if (backupRun && (backupRun as SetupBackupRun).entries.length > 0) {
    backupDir = (backupRun as SetupBackupRun).backupDir;
    try {
      finalizeSetupBackupManifest(backupRun);
    } catch (error) {
      failedCount += 1;
      outcomes.push({
        id: "setup-backup-manifest",
        targetPath: backupDir,
        outcome: "failed",
        detail: sanitizeSafeErrorMessage(
          `Failed to finalize setup backup manifest: ${error instanceof Error ? error.message : String(error)}`,
        ),
      });
    }
  }

  return {
    removedCount,
    skippedCount,
    manualCount,
    failedCount,
    outcomes,
    ...(backupDir ? { backupDir } : {}),
  };
}

/** Strips internal write buffers/snapshots and redacts secret patterns before JSON output (R2-H7). */
export function sanitizeSetupInspectForJson(inspect: SetupInspectResult): Record<string, unknown> {
  return {
    profile: inspect.profile,
    ...(inspect.stateHomeDir
      ? { stateHomeDir: sanitizeSafeErrorMessage(inspect.stateHomeDir) }
      : {}),
    repository: {
      cwd: sanitizeSafeErrorMessage(inspect.repository.cwd),
      isGitRepo: inspect.repository.isGitRepo,
      ...(inspect.repository.repoRoot
        ? { repoRoot: sanitizeSafeErrorMessage(inspect.repository.repoRoot) }
        : {}),
      ...(inspect.repository.gitRef
        ? { gitRef: sanitizeSafeErrorMessage(inspect.repository.gitRef) }
        : {}),
      initialized: inspect.repository.initialized,
      scopeBound: inspect.repository.scopeBound,
      ...(inspect.repository.projectId
        ? { projectId: sanitizeSafeErrorMessage(inspect.repository.projectId) }
        : {}),
      ...(inspect.repository.scopeId
        ? { scopeId: sanitizeSafeErrorMessage(inspect.repository.scopeId) }
        : {}),
    },
    detectedHosts: inspect.detectedHosts.map((h) => ({
      hostId: h.hostId,
      displayName: h.displayName,
      verified: h.verified,
      detected: h.detected,
      signals: h.signals,
    })),
    selectedHosts: inspect.selectedHosts,
    sharedSkill: {
      ...inspect.sharedSkill,
      targetPath: sanitizeSafeErrorMessage(inspect.sharedSkill.targetPath),
    },
    actions: inspect.actions.map((action) => ({
      id: action.id,
      kind: action.kind,
      ...(action.hostId ? { hostId: action.hostId } : {}),
      scope: action.scope,
      targetPath: sanitizeSafeErrorMessage(action.targetPath),
      pathVisibility: action.pathVisibility,
      uninstallNote: sanitizeSafeErrorMessage(action.uninstallNote),
      status: action.status,
      summary: sanitizeSafeErrorMessage(action.summary),
      ...(action.manualCommand
        ? { manualCommand: sanitizeSafeErrorMessage(action.manualCommand) }
        : {}),
    })),
    ...(inspect.notes && inspect.notes.length > 0
      ? { notes: inspect.notes.map((n) => sanitizeSafeErrorMessage(n)) }
      : {}),
  };
}
