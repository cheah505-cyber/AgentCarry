import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

import { openNodeSqliteAdapter } from "../db/node-sqlite-adapter.js";
import {
  AgentCarryStore,
  EntityNotFoundError,
  StoreError,
  type TaskRecord,
} from "../db/state-store.js";
import {
  buildSanitizedGitEnv,
  deriveScopeId,
  readLocalInstanceIdentity,
  resolveGitContext,
} from "../scope/git-scope.js";
import {
  ScopeNotInitializedError,
  resolveBoundScope,
  resolveProjectDbPath,
  type BoundScopeResolution,
} from "../scope/init.js";
import {
  assertNoNestedManifestAmbiguity,
  computeManifestClosurePolicyDigest,
  readExistingManifest,
} from "../scope/manifest.js";
import { getAnchoredTaskPolicyClosureDigest } from "../verify/workflow.js";
import {
  findUnexpectedDirtyProtectedPaths,
  normalizePosixRelPath,
  validateAcceptanceCommand,
  validateEntityId,
  validateVerificationTimestamp,
  type VerificationEvidence,
} from "../verify/policy.js";
import {
  computeCommandVersionDigest,
  computeWorktreeContentSnapshot,
  findUnexpectedCommittedProtectedPaths,
} from "../verify/verifier.js";

export const PROVENANCE_TASK_TRAILER_KEY = "AgentCarry-Task";
export const PROVENANCE_VERIFY_TRAILER_KEY = "AgentCarry-Verify";
export const PROVENANCE_DISCLAIMER =
  "Commit trailers are read-only weak-binding provenance hints against historical SQLite audit records; they do not prove the committed Git tree was unmodified at commit time and never write back to SQLite.";
export const RECOMMENDED_COMMIT_WORKFLOW =
  "git add <files> && ac verify <taskId> && ac task done <taskId> && ac provenance trailer --task <taskId> && git commit";

const VERIFY_DIGEST_16_RE = /^[0-9a-f]{16}$/;
const GIT_LOG_TIMEOUT_MS = 5000;
const GIT_LOG_MAX_BUFFER = 4 * 1024 * 1024;

export interface ProvenanceTrailerOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly boundScope?: BoundScopeResolution;
  readonly taskId?: string;
}

export interface ProvenanceTrailerResult {
  readonly projectId: string;
  readonly scopeId: string;
  readonly taskId: string;
  readonly taskStatus: TaskRecord["status"];
  readonly verified: boolean;
  readonly verifyValue: string;
  readonly trailers: readonly string[];
  readonly trailerBlock: string;
  readonly reason?: string;
  readonly recommendedWorkflow: string;
  readonly disclaimer: string;
}

export type ProvenanceEntryStatus =
  | "evidence_matched"
  | "evidence_matched_other_scope"
  | "unverified"
  | "verify_mismatch"
  | "task_not_found"
  | "no_trailer";

export interface ProvenanceTrailerGroupResult {
  readonly taskId: string | null;
  readonly verifyValue: string | null;
  readonly status: ProvenanceEntryStatus;
  readonly taskScopeId: string | null;
  readonly inCurrentScope: boolean | null;
  readonly detail: string;
}

export interface ProvenanceCommitEntry {
  readonly commitSha: string;
  readonly authoredAt: string;
  readonly subject: string;
  readonly status: ProvenanceEntryStatus;
  readonly groups: readonly ProvenanceTrailerGroupResult[];
}

export interface ProvenanceLogOptions {
  readonly cwd?: string;
  readonly homeDir?: string;
  readonly limit?: number;
  readonly taskId?: string;
}

export interface ProvenanceLogResult {
  readonly projectId: string;
  readonly worktreePath: string;
  readonly currentScopeId: string | null;
  readonly limit: number;
  readonly filterTaskId: string | null;
  readonly commits: readonly ProvenanceCommitEntry[];
  readonly disclaimer: string;
}

function parseEvidenceStrict(task: TaskRecord): VerificationEvidence | null {
  if (!task.verificationEvidenceJson) {
    return null;
  }
  try {
    const ev = JSON.parse(task.verificationEvidenceJson) as Partial<VerificationEvidence>;
    if (
      ev.schemaVersion !== 1 ||
      ev.taskId !== task.taskId ||
      ev.projectId !== task.projectId ||
      ev.scopeId !== task.scopeId ||
      typeof ev.contentTreeDigest !== "string" ||
      ev.contentTreeDigest.length < 16 ||
      typeof ev.passed !== "boolean" ||
      typeof ev.exitCode !== "number" ||
      typeof ev.mutatedDuringVerify !== "boolean" ||
      typeof ev.acceptanceCommand !== "string" ||
      typeof ev.commandVersionDigest !== "string" ||
      typeof ev.gitHeadSha !== "string" ||
      typeof ev.gitRef !== "string" ||
      typeof ev.verifiedAt !== "string" ||
      !Array.isArray(ev.allowDirtyProtectedPaths) ||
      !Array.isArray(ev.unexpectedDirtyProtectedPaths)
    ) {
      return null;
    }
    return ev as VerificationEvidence;
  } catch {
    return null;
  }
}

/**
 * Generates standard RFC 822 / `git commit --trailer` provenance trailers for a task
 * in the bound scope. Strictly read-only: never mutates SQLite or Git state.
 */
export function generateProvenanceTrailer(
  options: ProvenanceTrailerOptions = {},
): ProvenanceTrailerResult {
  if (options.taskId !== undefined) {
    validateEntityId(options.taskId, "taskId");
  }

  const bound =
    options.boundScope ??
    resolveBoundScope({
      ...(options.cwd !== undefined ? { cwd: options.cwd } : {}),
      ...(options.homeDir !== undefined ? { homeDir: options.homeDir } : {}),
    });

  const db = openNodeSqliteAdapter(bound.dbPath, { readOnly: true });
  try {
    const store = new AgentCarryStore(db);
    let task: TaskRecord | undefined;
    if (options.taskId !== undefined) {
      task = store.getTask(bound.projectId, bound.scopeId, options.taskId);
      if (!task) {
        throw new EntityNotFoundError("task", options.taskId);
      }
    } else {
      const inProgress = store
        .listTasks(bound.projectId, bound.scopeId)
        .filter((t) => t.status === "in_progress");
      if (inProgress.length === 0) {
        throw new StoreError(
          "NO_IN_PROGRESS_TASK",
          'No in_progress task found in current scope. Pass "--task <task_id>" explicitly.',
        );
      }
      if (inProgress.length > 1) {
        throw new StoreError(
          "AMBIGUOUS_IN_PROGRESS_TASK",
          `Multiple in_progress tasks found (${inProgress.map((t) => t.taskId).join(", ")}). Pass "--task <task_id>" explicitly.`,
        );
      }
      task = inProgress[0]!;
    }

    const buildResult = (verified: boolean, verifyValue: string, reason?: string): ProvenanceTrailerResult => {
      const trailers = [
        `${PROVENANCE_TASK_TRAILER_KEY}: ${task.taskId}`,
        `${PROVENANCE_VERIFY_TRAILER_KEY}: ${verifyValue}`,
      ];
      return {
        projectId: bound.projectId,
        scopeId: bound.scopeId,
        taskId: task.taskId,
        taskStatus: task.status,
        verified,
        verifyValue,
        trailers,
        trailerBlock: trailers.join("\n"),
        ...(reason !== undefined ? { reason } : {}),
        recommendedWorkflow: RECOMMENDED_COMMIT_WORKFLOW,
        disclaimer: PROVENANCE_DISCLAIMER,
      };
    };

    const ev = parseEvidenceStrict(task);
    if (!ev) {
      return buildResult(false, "unverified", `Task ${task.taskId} has no recorded verification evidence`);
    }
    if (ev.mutatedDuringVerify) {
      return buildResult(false, "unverified", "Repository content mutated during verification");
    }
    if (!ev.passed || ev.exitCode !== 0) {
      return buildResult(false, "unverified", `Latest verification failed (exitCode=${ev.exitCode})`);
    }
    if (ev.unexpectedDirtyProtectedPaths.length > 0) {
      return buildResult(
        false,
        "unverified",
        `Verification recorded unexpected dirty protected paths: ${ev.unexpectedDirtyProtectedPaths.join(", ")}`,
      );
    }

    const digest16 = ev.contentTreeDigest.slice(0, 16).toLowerCase();
    if (!VERIFY_DIGEST_16_RE.test(digest16)) {
      return buildResult(false, "unverified", "Stored verification digest is malformed");
    }

    // Done tasks carry their archived passing verification digest directly (recommended workflow:
    // git add -> ac verify -> ac task done -> ac provenance trailer --task ID -> git commit).
    if (task.status === "done") {
      return buildResult(true, digest16);
    }

    // Only in_progress tasks are eligible for live verification trailers; suspended/ready/cancelled
    // tasks must never receive a verified digest (RFC §3.2 / DEC-04).
    if (task.status !== "in_progress") {
      return buildResult(
        false,
        "unverified",
        `Task ${task.taskId} has status "${task.status}" (only in_progress or done tasks are eligible for verified trailers)`,
      );
    }

    // In-progress tasks must pass the exact same eligibility, live freshness, and protected-path
    // checks as `completeTask` so failed or stale evidence never produces a verified digest.
    if (!task.acceptanceCommand || ev.acceptanceCommand !== task.acceptanceCommand) {
      return buildResult(false, "unverified", "Stored verification command does not match task acceptance command");
    }
    try {
      validateAcceptanceCommand(ev.acceptanceCommand);
      validateVerificationTimestamp({
        verifiedAt: ev.verifiedAt,
        nowMs: Date.now(),
        notBeforeIso: task.claimedAt ?? task.createdAt,
      });
    } catch (error) {
      return buildResult(
        false,
        "unverified",
        error instanceof Error ? error.message : String(error),
      );
    }

    try {
      const anchoredClosureDigest = getAnchoredTaskPolicyClosureDigest(
        store,
        bound.projectId,
        bound.scopeId,
        task.taskId,
      );
      if (anchoredClosureDigest !== null) {
        const currentClosureDigest = computeManifestClosurePolicyDigest(
          readExistingManifest(bound.worktreePath)?.manifest,
        );
        if (currentClosureDigest !== anchoredClosureDigest) {
          return buildResult(
            false,
            "unverified",
            "Manifest verify_input_paths or verify_runtime_probes drifted since human policy approval",
          );
        }
      }
    } catch {
      return buildResult(
        false,
        "unverified",
        "Unable to verify manifest closure policy (manifest invalid or closure anchor corrupted)",
      );
    }

    let liveSnapshot: ReturnType<typeof computeWorktreeContentSnapshot>;
    try {
      liveSnapshot = computeWorktreeContentSnapshot(bound.worktreePath, bound.gitRef);
    } catch {
      return buildResult(
        false,
        "unverified",
        "Unable to verify live worktree snapshot (snapshot rejected or unavailable)",
      );
    }
    const effectiveDirtyAllowedProtectedPaths = [
      ...new Set(
        [...task.allowedProtectedPaths, ...ev.allowDirtyProtectedPaths]
          .map(normalizePosixRelPath)
          .filter(Boolean),
      ),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const effectiveCommittedAllowedProtectedPaths = [
      ...new Set(task.allowedProtectedPaths.map(normalizePosixRelPath).filter(Boolean)),
    ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const liveUnexpectedDirtyProtected = findUnexpectedDirtyProtectedPaths(
      liveSnapshot.dirtyPaths,
      effectiveDirtyAllowedProtectedPaths,
    );
    if (liveUnexpectedDirtyProtected.length > 0) {
      return buildResult(
        false,
        "unverified",
        `Protected paths are dirty: ${liveUnexpectedDirtyProtected.join(", ")}`,
      );
    }
    try {
      const liveUnexpectedCommitted = findUnexpectedCommittedProtectedPaths({
        worktreePath: bound.worktreePath,
        baselineGitHeadSha: task.baselineGitHeadSha,
        currentGitHeadSha: liveSnapshot.gitHeadSha,
        allowProtectedPaths: effectiveCommittedAllowedProtectedPaths,
      });
      if (liveUnexpectedCommitted.length > 0) {
        return buildResult(
          false,
          "unverified",
          `Unauthorized committed protected paths since baseline: ${liveUnexpectedCommitted.join(", ")}`,
        );
      }
    } catch (error) {
      return buildResult(
        false,
        "unverified",
        error instanceof Error ? error.message : String(error),
      );
    }
    const liveCmdDigest = computeCommandVersionDigest({
      acceptanceCommand: task.acceptanceCommand,
      manifestDigest: liveSnapshot.manifestDigest,
      packageJsonDigest: liveSnapshot.packageJsonDigest,
      nodeModulesLockDigest: liveSnapshot.nodeModulesLockDigest,
      ecosystemLockDigests: liveSnapshot.ecosystemLockDigests,
      runtimeDigests: liveSnapshot.runtimeDigests,
      allowDirtyProtectedPaths: effectiveDirtyAllowedProtectedPaths,
      ...(effectiveCommittedAllowedProtectedPaths.length > 0
        ? { allowCommittedProtectedPaths: effectiveCommittedAllowedProtectedPaths }
        : {}),
      ...(task.baselineGitHeadSha !== null
        ? { baselineGitHeadSha: task.baselineGitHeadSha }
        : {}),
    });
    const staleReasons: string[] = [];
    if (ev.commandVersionDigest !== liveCmdDigest) {
      staleReasons.push("acceptance command or project config changed");
    }
    if (ev.gitHeadSha !== liveSnapshot.gitHeadSha) {
      staleReasons.push(`Git HEAD changed (${ev.gitHeadSha} -> ${liveSnapshot.gitHeadSha})`);
    }
    if (ev.gitRef !== liveSnapshot.gitRef) {
      staleReasons.push(`Git ref changed (${ev.gitRef} -> ${liveSnapshot.gitRef})`);
    }
    if (ev.contentTreeDigest !== liveSnapshot.contentTreeDigest) {
      staleReasons.push("working tree or staging area changed after verification");
    }
    if (staleReasons.length > 0) {
      return buildResult(false, "unverified", `Verification evidence is stale (${staleReasons.join("; ")})`);
    }

    if (task.maxVerifyAttempts !== null) {
      const attemptRows = db.all<{ payload_json: string }>(
        `SELECT payload_json FROM audit_events
         WHERE project_id = ?
           AND entity_type = 'task'
           AND entity_id = ?
           AND event_type IN ('task.verified_passed', 'task.verified_failed')`,
        [bound.projectId, task.taskId],
      );
      let auditAttempts = 0;
      for (const row of attemptRows) {
        try {
          const payload = JSON.parse(row.payload_json) as {
            contentTreeDigest?: unknown;
            commandVersionDigest?: unknown;
          };
          if (
            payload.contentTreeDigest === ev.contentTreeDigest &&
            payload.commandVersionDigest === ev.commandVersionDigest
          ) {
            auditAttempts += 1;
          }
        } catch {
          // Ignore malformed legacy payload JSON.
        }
      }
      const evidenceAttempts =
        typeof ev.attempts === "number" && Number.isSafeInteger(ev.attempts) ? ev.attempts : 0;
      const effectiveAttempts = Math.max(evidenceAttempts, auditAttempts);
      if (effectiveAttempts < 1 || effectiveAttempts > task.maxVerifyAttempts) {
        return buildResult(
          false,
          "unverified",
          `Verification attempts (${effectiveAttempts}) exceeded maxVerifyAttempts (${task.maxVerifyAttempts}) on this content snapshot`,
        );
      }
    }

    return buildResult(true, digest16);
  } finally {
    db.close();
  }
}

interface ParsedRawTrailerGroup {
  readonly taskId: string | null;
  readonly verifyValue: string | null;
  readonly malformedReason?: string;
}

function parseTrailerBlock(rawTrailers: string): ParsedRawTrailerGroup[] {
  const trimmed = rawTrailers.replace(/\r/g, "").trim();
  if (trimmed.length === 0) {
    return [];
  }
  const tokens = rawTrailers
    .replace(/\r/g, "")
    .split("\0")
    .map((t) => t.trim())
    .filter((t) => t.length > 0);
  if (tokens.length === 0) {
    return [];
  }

  const groups: Array<{
    taskId: string | null;
    verifyValue: string | null;
    hasVerifyKey: boolean;
    malformedReason?: string;
  }> = [];

  for (const token of tokens) {
    const colonIdx = token.indexOf(":");
    if (colonIdx <= 0) {
      continue;
    }
    const key = token.slice(0, colonIdx).trim().toLowerCase();
    const val = token.slice(colonIdx + 1).trim();
    if (key === PROVENANCE_TASK_TRAILER_KEY.toLowerCase()) {
      groups.push({ taskId: val || null, verifyValue: null, hasVerifyKey: false });
    } else if (key === PROVENANCE_VERIFY_TRAILER_KEY.toLowerCase()) {
      const current = groups[groups.length - 1];
      if (!current) {
        groups.push({
          taskId: null,
          verifyValue: val || null,
          hasVerifyKey: true,
          malformedReason: "Orphan AgentCarry-Verify trailer without preceding AgentCarry-Task",
        });
      } else if (current.hasVerifyKey) {
        current.malformedReason = "Duplicate AgentCarry-Verify trailer in the same group";
      } else {
        current.hasVerifyKey = true;
        current.verifyValue = val || null;
        if (!val) {
          current.malformedReason = "Empty AgentCarry-Verify trailer value";
        }
      }
    }
  }
  return groups;
}

function isUnbornHead(worktreePath: string): boolean {
  // First verify git itself is usable on this worktree; propagate I/O, permission, or corruption errors.
  execFileSync("git", ["-c", "core.fsmonitor=false", "rev-parse", "--git-dir"], {
    cwd: worktreePath,
    env: buildSanitizedGitEnv(),
    timeout: GIT_LOG_TIMEOUT_MS,
    stdio: ["ignore", "pipe", "pipe"],
  });

  try {
    execFileSync("git", ["-c", "core.fsmonitor=false", "rev-parse", "--verify", "HEAD"], {
      cwd: worktreePath,
      env: buildSanitizedGitEnv(),
      timeout: GIT_LOG_TIMEOUT_MS,
      stdio: ["ignore", "pipe", "pipe"],
    });
    return false;
  } catch (error) {
    const stderr =
      (error as { stderr?: Buffer | string } | undefined)?.stderr?.toString("utf8") ?? "";
    if (!/needed a single revision|unknown revision|bad revision/i.test(stderr)) {
      throw error;
    }
    // Confirm HEAD is a symbolic ref (true unborn branch) rather than a corrupted repo error.
    try {
      execFileSync("git", ["-c", "core.fsmonitor=false", "symbolic-ref", "--quiet", "HEAD"], {
        cwd: worktreePath,
        env: buildSanitizedGitEnv(),
        timeout: GIT_LOG_TIMEOUT_MS,
        stdio: ["ignore", "pipe", "pipe"],
      });
      return true;
    } catch {
      throw error;
    }
  }
}

/**
 * Read-only Git commit provenance inspector (`ac provenance log`).
 * Resolves `project_id` from `.agentcarry/project.toml` without requiring the current
 * branch or detached HEAD to be bound, so merged/rebased histories on `main` work cleanly.
 */
export function inspectProvenanceLog(options: ProvenanceLogOptions = {}): ProvenanceLogResult {
  const limit = options.limit ?? 20;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new StoreError("INVALID_LIMIT", "limit must be an integer between 1 and 200");
  }
  if (options.taskId !== undefined) {
    validateEntityId(options.taskId, "taskId");
  }

  const cwd = options.cwd ?? process.cwd();
  const git = resolveGitContext(cwd);
  assertNoNestedManifestAmbiguity(git.canonicalCwd, git.worktreePath);

  const existing = readExistingManifest(git.worktreePath);
  if (!existing) {
    throw new ScopeNotInitializedError(
      `No .agentcarry/project.toml found in "${git.worktreePath}". Run "ac init" first.`,
    );
  }
  const projectId = existing.manifest.projectId;
  const dbPath = resolveProjectDbPath(projectId, options.homeDir);
  if (!existsSync(dbPath)) {
    throw new ScopeNotInitializedError(
      `Local state DB not initialized for project ${projectId}. Run "ac init" first.`,
    );
  }

  // Best-effort derived scope ID; verified against `scopes` table once DB is open so
  // uninitialized branches report `null` instead of a phantom scope ID.
  let derivedScopeId: string | null = null;
  const instance = readLocalInstanceIdentity(git);
  if (instance) {
    derivedScopeId = deriveScopeId({
      projectId,
      cloneInstanceId: instance.cloneInstanceId,
      worktreeInstanceId: instance.worktreeInstanceId,
      cloneRootPath: git.cloneRootPath,
      worktreePath: git.worktreePath,
      gitRef: git.gitRef,
    });
  }

  const db = openNodeSqliteAdapter(dbPath, { readOnly: true });
  try {
    let currentScopeId: string | null = null;
    if (derivedScopeId) {
      const registered = db.get<{ scope_id: string }>(
        "SELECT scope_id FROM scopes WHERE project_id = ? AND scope_id = ?",
        [projectId, derivedScopeId],
      );
      if (registered) {
        currentScopeId = derivedScopeId;
      }
    }

    if (isUnbornHead(git.worktreePath)) {
      return {
        projectId,
        worktreePath: git.worktreePath,
        currentScopeId,
        limit,
        filterTaskId: options.taskId ?? null,
        commits: [],
        disclaimer: PROVENANCE_DISCLAIMER,
      };
    }

    const rawLog = execFileSync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "log.showSignature=false",
        "log",
        "--no-mailmap",
        `--max-count=${limit}`,
        "--format=%x1e%H%x1f%aI%x1f%(trailers:key=AgentCarry-Task,key=AgentCarry-Verify,separator=%x00)%x1f%s",
      ],
      {
        cwd: git.worktreePath,
        encoding: "utf8",
        env: buildSanitizedGitEnv(),
        timeout: GIT_LOG_TIMEOUT_MS,
        maxBuffer: GIT_LOG_MAX_BUFFER,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    const taskDigestCache = new Map<
      string,
      { readonly exists: boolean; readonly scopeId: string | null; readonly validDigests: Set<string> }
    >();

    const lookupTaskHistory = (taskId: string) => {
      const cached = taskDigestCache.get(taskId);
      if (cached) {
        return cached;
      }
      const taskRow = db.get<{
        scope_id: string;
        verification_evidence_json: string | null;
      }>("SELECT scope_id, verification_evidence_json FROM tasks WHERE project_id = ? AND task_id = ?", [
        projectId,
        taskId,
      ]);

      const validDigests = new Set<string>();
      if (taskRow?.verification_evidence_json) {
        try {
          const ev = JSON.parse(taskRow.verification_evidence_json) as VerificationEvidence;
          if (ev.passed && ev.exitCode === 0 && !ev.mutatedDuringVerify && typeof ev.contentTreeDigest === "string") {
            const d16 = ev.contentTreeDigest.slice(0, 16).toLowerCase();
            if (VERIFY_DIGEST_16_RE.test(d16)) {
              validDigests.add(d16);
            }
          }
        } catch {
          // Ignore malformed JSON.
        }
      }

      const eventRows = db.all<{ payload_json: string }>(
        `SELECT payload_json FROM audit_events
         WHERE project_id = ?
           AND entity_type = 'task'
           AND entity_id = ?
           AND event_type IN ('task.verified_passed', 'task.completed')`,
        [projectId, taskId],
      );
      for (const row of eventRows) {
        try {
          const payload = JSON.parse(row.payload_json) as { contentTreeDigest?: unknown };
          if (typeof payload.contentTreeDigest === "string" && payload.contentTreeDigest.length >= 16) {
            const d16 = payload.contentTreeDigest.slice(0, 16).toLowerCase();
            if (VERIFY_DIGEST_16_RE.test(d16)) {
              validDigests.add(d16);
            }
          }
        } catch {
          // Ignore malformed payload.
        }
      }

      const result = {
        exists: Boolean(taskRow),
        scopeId: taskRow ? String(taskRow.scope_id) : null,
        validDigests,
      };
      taskDigestCache.set(taskId, result);
      return result;
    };

    const records = rawLog.split("\x1e").filter((r) => r.length > 0);
    const commits: ProvenanceCommitEntry[] = [];

    for (const rec of records) {
      const parts = rec.split("\x1f");
      if (parts.length < 4) {
        continue;
      }
      const commitSha = parts[0]!.trim();
      const authoredAt = parts[1]!.trim();
      const rawTrailers = parts[2]!;
      const subject = parts.slice(3).join("\x1f").trim();
      const rawGroups = parseTrailerBlock(rawTrailers);

      if (rawGroups.length === 0) {
        if (options.taskId === undefined) {
          commits.push({
            commitSha,
            authoredAt,
            subject,
            status: "no_trailer",
            groups: [],
          });
        }
        continue;
      }

      const evaluatedGroups: ProvenanceTrailerGroupResult[] = [];
      for (const grp of rawGroups) {
        if (grp.malformedReason) {
          evaluatedGroups.push({
            taskId: grp.taskId,
            verifyValue: grp.verifyValue,
            status: "verify_mismatch",
            taskScopeId: null,
            inCurrentScope: null,
            detail: grp.malformedReason,
          });
          continue;
        }
        if (!grp.taskId) {
          evaluatedGroups.push({
            taskId: null,
            verifyValue: grp.verifyValue,
            status: "verify_mismatch",
            taskScopeId: null,
            inCurrentScope: null,
            detail: "Empty AgentCarry-Task trailer value",
          });
          continue;
        }

        const hist = lookupTaskHistory(grp.taskId);
        const inCurrentScope =
          hist.scopeId !== null && currentScopeId !== null ? hist.scopeId === currentScopeId : null;

        if (!hist.exists) {
          evaluatedGroups.push({
            taskId: grp.taskId,
            verifyValue: grp.verifyValue,
            status: "task_not_found",
            taskScopeId: null,
            inCurrentScope: false,
            detail: `Task "${grp.taskId}" not found in project ${projectId}`,
          });
          continue;
        }

        const normalizedVerify = (grp.verifyValue ?? "").trim().toLowerCase();
        if (normalizedVerify === "unverified") {
          evaluatedGroups.push({
            taskId: grp.taskId,
            verifyValue: "unverified",
            status: "unverified",
            taskScopeId: hist.scopeId,
            inCurrentScope,
            detail: "Trailer explicitly marked unverified",
          });
          continue;
        }

        if (!VERIFY_DIGEST_16_RE.test(normalizedVerify)) {
          evaluatedGroups.push({
            taskId: grp.taskId,
            verifyValue: grp.verifyValue,
            status: "verify_mismatch",
            taskScopeId: hist.scopeId,
            inCurrentScope,
            detail: `Malformed AgentCarry-Verify value (expected 16-char hex digest or 'unverified')`,
          });
          continue;
        }

        if (hist.validDigests.has(normalizedVerify)) {
          const status: ProvenanceEntryStatus =
            inCurrentScope === false ? "evidence_matched_other_scope" : "evidence_matched";
          evaluatedGroups.push({
            taskId: grp.taskId,
            verifyValue: normalizedVerify,
            status,
            taskScopeId: hist.scopeId,
            inCurrentScope,
            detail:
              status === "evidence_matched_other_scope"
                ? `Matches passing verification digest in project ${projectId} (scope=${hist.scopeId})`
                : `Matches passing verification digest in current scope (${hist.scopeId})`,
          });
        } else {
          evaluatedGroups.push({
            taskId: grp.taskId,
            verifyValue: normalizedVerify,
            status: "verify_mismatch",
            taskScopeId: hist.scopeId,
            inCurrentScope,
            detail: `No passing verification record for task "${grp.taskId}" matches digest ${normalizedVerify}`,
          });
        }
      }

      if (options.taskId !== undefined) {
        const hasTarget = evaluatedGroups.some((g) => g.taskId === options.taskId);
        if (!hasTarget) {
          continue;
        }
      }

      // Worst-case rollup status for the commit
      let rollup: ProvenanceEntryStatus = "evidence_matched";
      if (evaluatedGroups.some((g) => g.status === "verify_mismatch")) {
        rollup = "verify_mismatch";
      } else if (evaluatedGroups.some((g) => g.status === "task_not_found")) {
        rollup = "task_not_found";
      } else if (evaluatedGroups.some((g) => g.status === "unverified")) {
        rollup = "unverified";
      } else if (evaluatedGroups.some((g) => g.status === "evidence_matched_other_scope")) {
        rollup = "evidence_matched_other_scope";
      }

      commits.push({
        commitSha,
        authoredAt,
        subject,
        status: rollup,
        groups: evaluatedGroups,
      });
    }

    return {
      projectId,
      worktreePath: git.worktreePath,
      currentScopeId,
      limit,
      filterTaskId: options.taskId ?? null,
      commits,
      disclaimer: PROVENANCE_DISCLAIMER,
    };
  } finally {
    db.close();
  }
}
