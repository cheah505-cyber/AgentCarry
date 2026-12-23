import { randomUUID } from "node:crypto";

import { SecurityGateError, scanTextForSecrets } from "../../security/index.js";
import type { StoreCore } from "./audit-repo.js";
import { RevisionConflictError, ScopeMismatchError, StoreError } from "./errors.js";
import { SCHEMA_VERSION } from "./migrations.js";
import {
  actorFingerprint,
  estimateBilingualTokens,
  normalizeIdempotencyKey,
  sanitizeActorForBlockedAudit,
  sanitizeBlockedEntityId,
  sha256Hex,
} from "./store-helpers.js";
import {
  MAX_CAPSULE_SUMMARY_BYTES,
  MAX_CAPSULE_SUMMARY_TOKENS,
  type CapsuleRecord,
  type CapsuleState,
  type HibernateProjectInput,
  type MutationResult,
  type WakeProjectInput,
  type WakeProjectRecord,
} from "./types.js";

function parseStringArrayJson(raw: unknown): string[] {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return [];
  }
  const parsed: unknown = JSON.parse(raw);
  if (!Array.isArray(parsed)) {
    return [];
  }
  return parsed.filter((item): item is string => typeof item === "string");
}

function mapCapsuleRow(row: Record<string, unknown>): CapsuleRecord {
  return {
    capsuleId: String(row.capsule_id),
    workspaceId: String(row.workspace_id),
    projectId: String(row.project_id),
    scopeId: String(row.scope_id),
    state: String(row.state) as CapsuleState,
    reason: String(row.reason ?? ""),
    resumeCondition: String(row.resume_condition ?? ""),
    gitRef: String(row.git_ref),
    gitHeadSha: String(row.git_head_sha),
    gitDirtyCount: Number(row.git_dirty_count ?? 0),
    inProgressTaskIds: parseStringArrayJson(row.in_progress_task_ids_json),
    readyTaskIds: parseStringArrayJson(row.ready_task_ids_json),
    suspendedTaskIds: parseStringArrayJson(row.suspended_task_ids_json),
    activeHandoffId: row.active_handoff_id == null ? null : String(row.active_handoff_id),
    l1MemoryIds: parseStringArrayJson(row.l1_memory_ids_json),
    summaryText: String(row.summary_text),
    tokenCount: Number(row.token_count),
    revision: Number(row.revision),
    schemaVersion: Number(row.schema_version),
    contentHash: String(row.content_hash),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    wokenAt: row.woken_at == null ? null : String(row.woken_at),
  };
}

function normalizeIdList(values: readonly string[] | undefined): string[] {
  if (!values || values.length === 0) {
    return [];
  }
  return [...new Set(values.map((v) => v.trim()).filter((v) => v.length > 0))].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );
}

function findFirstSecretInCapsuleFields(
  fields: Record<string, string | readonly string[] | undefined | null>,
): { readonly field: string; readonly rules: readonly string[] } | null {
  for (const [field, value] of Object.entries(fields)) {
    if (!value) {
      continue;
    }
    const values = typeof value === "string" ? [value] : value;
    for (const item of values) {
      if (!item) {
        continue;
      }
      const matches = scanTextForSecrets(item);
      if (matches.length > 0) {
        return { field, rules: matches.map((m) => m.ruleId) };
      }
    }
  }
  return null;
}

export class CapsuleRepository {
  readonly #core: StoreCore;

  constructor(core: StoreCore) {
    this.#core = core;
  }

  #hasCapsulesTable(): boolean {
    const row = this.#core.db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'capsules'",
    );
    return Boolean(row);
  }

  hibernateProject(input: HibernateProjectInput): MutationResult<CapsuleRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const reason = (input.reason ?? "").trim();
    const resumeCondition = (input.resumeCondition ?? "").trim();
    const summaryText = input.summaryText.trim();
    if (input.capsuleId !== undefined) {
      const trimmedId = input.capsuleId.trim();
      if (!/^[a-zA-Z0-9._:-]{1,128}$/.test(trimmedId)) {
        throw new StoreError(
          "INVALID_CAPSULE",
          `Invalid capsuleId "${input.capsuleId}": must match /^[a-zA-Z0-9._:-]{1,128}$/`,
        );
      }
    }
    if (!summaryText) {
      throw new StoreError("INVALID_CAPSULE", "Capsule summaryText must be non-empty");
    }
    if (!Number.isInteger(input.gitDirtyCount) || input.gitDirtyCount < 0) {
      throw new StoreError("INVALID_CAPSULE", "Capsule gitDirtyCount must be a non-negative integer");
    }

    const inProgressTaskIds = normalizeIdList(input.inProgressTaskIds);
    const readyTaskIds = normalizeIdList(input.readyTaskIds);
    const suspendedTaskIds = normalizeIdList(input.suspendedTaskIds);
    const l1MemoryIds = normalizeIdList(input.l1MemoryIds);
    const activeHandoffId = input.activeHandoffId?.trim() || null;

    const secretHit = findFirstSecretInCapsuleFields({
      capsuleId: input.capsuleId,
      reason,
      resumeCondition,
      summaryText,
      gitRef: input.gitRef,
      gitHeadSha: input.gitHeadSha,
      activeHandoffId,
      inProgressTaskIds,
      readyTaskIds,
      suspendedTaskIds,
      l1MemoryIds,
      actorId: input.actor.actorId,
      sourceOrigin: input.actor.sourceOrigin,
      idempotencyKey,
    });
    if (secretHit) {
      try {
        const project = this.#core.db.get<{ workspace_id: string }>(
          "SELECT workspace_id FROM projects WHERE project_id = ?",
          [input.projectId],
        );
        if (project) {
          this.#core.db.transaction(() => {
            this.#core.appendEvent({
              workspaceId: String(project.workspace_id),
              projectId: input.projectId,
              scopeId: input.scopeId,
              entityType: "capsule",
              entityId: sanitizeBlockedEntityId(input.capsuleId, "capsule"),
              entityRevision: 1,
              eventType: "capsule.write_blocked_secret",
              actor: sanitizeActorForBlockedAudit(input.actor),
              idempotencyKey: null,
              requestFingerprint: null,
              before: null,
              after: null,
              payload: { field: secretHit.field, rules: secretHit.rules },
              now: new Date().toISOString(),
            });
          });
        }
      } catch {
        // Never allow audit logging failure to mask the security rejection.
      }
      throw new SecurityGateError(
        "SECRET_DETECTED",
        `Refusing to persist capsule field "${secretHit.field}": detected high-confidence secret (${secretHit.rules[0]})`,
        { field: secretHit.field, rules: [...secretHit.rules] },
      );
    }

    const summaryBytes = Buffer.byteLength(summaryText, "utf8");
    if (summaryBytes > MAX_CAPSULE_SUMMARY_BYTES) {
      throw new StoreError(
        "CAPSULE_TOO_LARGE",
        `Capsule summary exceeds ${MAX_CAPSULE_SUMMARY_BYTES} bytes (${summaryBytes} bytes)`,
      );
    }
    const tokenCount = estimateBilingualTokens(summaryText);
    if (tokenCount > MAX_CAPSULE_SUMMARY_TOKENS) {
      throw new StoreError(
        "CAPSULE_TOKEN_LIMIT_EXCEEDED",
        `Capsule summary exceeds ${MAX_CAPSULE_SUMMARY_TOKENS} tokens (estimated ${tokenCount} tokens)`,
      );
    }

    // Idempotency fingerprint binds strictly to explicit caller parameters so post-commit
    // retries with the same key replay cleanly even if live tasks/git state later move.
    const fingerprint = sha256Hex({
      op: "hibernateProject",
      projectId: input.projectId,
      scopeId: input.scopeId,
      capsuleId: input.capsuleId?.trim() || null,
      reason,
      resumeCondition,
      expectedProjectRevision: input.expectedProjectRevision ?? null,
      actor: actorFingerprint(input.actor),
    });

    return this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<CapsuleRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      const project = this.#core.requireProject(input.projectId);
      const scope = this.#core.requireScope(input.projectId, input.scopeId);
      const workspaceId = input.workspaceId ?? project.workspaceId;
      if (workspaceId !== project.workspaceId || scope.workspaceId !== project.workspaceId) {
        throw new ScopeMismatchError(
          `Workspace mismatch while hibernating project ${project.projectId}`,
        );
      }
      if (project.state === "ARCHIVED") {
        throw new StoreError(
          "INVALID_PROJECT_STATE",
          `Cannot hibernate archived project ${project.projectId}`,
        );
      }
      if (
        input.expectedProjectRevision !== undefined &&
        project.revision !== input.expectedProjectRevision
      ) {
        throw new RevisionConflictError(
          project.projectId,
          input.expectedProjectRevision,
          project.revision,
        );
      }

      const now = new Date().toISOString();

      // Supersede any existing active capsule instead of silently overwriting it.
      const priorActiveRow = this.#core.db.get(
        "SELECT * FROM capsules WHERE project_id = ? AND state = 'active' LIMIT 1",
        [project.projectId],
      );
      if (priorActiveRow) {
        const prior = mapCapsuleRow(priorActiveRow);
        const nextPriorRev = prior.revision + 1;
        const priorHash = sha256Hex({
          capsuleId: prior.capsuleId,
          projectId: prior.projectId,
          scopeId: prior.scopeId,
          state: "superseded",
          reason: prior.reason,
          resumeCondition: prior.resumeCondition,
          gitRef: prior.gitRef,
          gitHeadSha: prior.gitHeadSha,
          gitDirtyCount: prior.gitDirtyCount,
          inProgressTaskIds: prior.inProgressTaskIds,
          readyTaskIds: prior.readyTaskIds,
          suspendedTaskIds: prior.suspendedTaskIds,
          activeHandoffId: prior.activeHandoffId,
          l1MemoryIds: prior.l1MemoryIds,
          summaryText: prior.summaryText,
          tokenCount: prior.tokenCount,
          revision: nextPriorRev,
        });
        const supRes = this.#core.db.run(
          `UPDATE capsules
           SET state = 'superseded', revision = ?, content_hash = ?, updated_at = ?
           WHERE capsule_id = ? AND revision = ?`,
          [nextPriorRev, priorHash, now, prior.capsuleId, prior.revision],
        );
        if (supRes.changes !== 1) {
          throw new RevisionConflictError(prior.capsuleId, prior.revision, nextPriorRev);
        }
        const superseded = this.#requireCapsule(project.projectId, prior.capsuleId);
        this.#core.appendEvent({
          workspaceId: project.workspaceId,
          projectId: project.projectId,
          scopeId: prior.scopeId,
          entityType: "capsule",
          entityId: prior.capsuleId,
          entityRevision: superseded.revision,
          eventType: "capsule.superseded",
          actor: input.actor,
          idempotencyKey: null,
          requestFingerprint: null,
          before: prior,
          after: superseded,
          payload: { replacedByScopeId: scope.scopeId },
          now,
        });
      }

      const capsuleId = input.capsuleId?.trim() || `cap_${randomUUID()}`;
      const capsuleHash = sha256Hex({
        capsuleId,
        projectId: project.projectId,
        scopeId: scope.scopeId,
        state: "active",
        reason,
        resumeCondition,
        gitRef: input.gitRef,
        gitHeadSha: input.gitHeadSha,
        gitDirtyCount: input.gitDirtyCount,
        inProgressTaskIds,
        readyTaskIds,
        suspendedTaskIds,
        activeHandoffId,
        l1MemoryIds,
        summaryText,
        tokenCount,
        revision: 1,
      });

      this.#core.db.run(
        `INSERT INTO capsules (
          capsule_id, workspace_id, project_id, scope_id, state,
          reason, resume_condition, git_ref, git_head_sha, git_dirty_count,
          in_progress_task_ids_json, ready_task_ids_json, suspended_task_ids_json,
          active_handoff_id, l1_memory_ids_json, summary_text, token_count,
          revision, schema_version, content_hash, created_at, updated_at, woken_at
        ) VALUES (?, ?, ?, ?, 'active', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, NULL)`,
        [
          capsuleId,
          project.workspaceId,
          project.projectId,
          scope.scopeId,
          reason,
          resumeCondition,
          input.gitRef,
          input.gitHeadSha,
          input.gitDirtyCount,
          JSON.stringify(inProgressTaskIds),
          JSON.stringify(readyTaskIds),
          JSON.stringify(suspendedTaskIds),
          activeHandoffId,
          JSON.stringify(l1MemoryIds),
          summaryText,
          tokenCount,
          SCHEMA_VERSION,
          capsuleHash,
          now,
          now,
        ],
      );

      // Transition project state to HIBERNATED and bump revision.
      const nextProjectRev = project.revision + 1;
      const nextProjectHash = sha256Hex({
        projectId: project.projectId,
        workspaceId: project.workspaceId,
        slug: project.slug,
        canonicalRootPath: project.canonicalRootPath,
        state: "HIBERNATED",
        tokenBudget: project.tokenBudget,
        revision: nextProjectRev,
      });
      const projHibRes = this.#core.db.run(
        `UPDATE projects
         SET state = 'HIBERNATED', revision = ?, content_hash = ?, updated_at = ?
         WHERE project_id = ? AND revision = ?`,
        [nextProjectRev, nextProjectHash, now, project.projectId, project.revision],
      );
      if (projHibRes.changes !== 1) {
        throw new RevisionConflictError(project.projectId, project.revision, nextProjectRev);
      }
      const updatedProject = this.#core.requireProject(project.projectId);
      this.#core.appendEvent({
        workspaceId: project.workspaceId,
        projectId: project.projectId,
        scopeId: scope.scopeId,
        entityType: "project",
        entityId: project.projectId,
        entityRevision: updatedProject.revision,
        eventType: "project.hibernated",
        actor: input.actor,
        idempotencyKey: null,
        requestFingerprint: null,
        before: project,
        after: updatedProject,
        payload: { capsuleId, reason, resumeCondition },
        now,
      });

      const capsule = this.#requireCapsule(project.projectId, capsuleId);
      const eventId = this.#core.appendEvent({
        workspaceId: project.workspaceId,
        projectId: project.projectId,
        scopeId: scope.scopeId,
        entityType: "capsule",
        entityId: capsule.capsuleId,
        entityRevision: capsule.revision,
        eventType: "capsule.created",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: capsule,
        payload: {
          gitRef: capsule.gitRef,
          gitHeadSha: capsule.gitHeadSha,
          gitDirtyCount: capsule.gitDirtyCount,
          tokenCount: capsule.tokenCount,
        },
        now,
      });

      return { record: capsule, eventId, replayed: false };
    });
  }

  wakeProject(input: WakeProjectInput): MutationResult<WakeProjectRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const note = (input.note ?? "").trim();

    const secretHit = findFirstSecretInCapsuleFields({
      note,
      actorId: input.actor.actorId,
      sourceOrigin: input.actor.sourceOrigin,
      idempotencyKey,
    });
    if (secretHit) {
      throw new SecurityGateError(
        "SECRET_DETECTED",
        `Refusing to persist wake field "${secretHit.field}": detected high-confidence secret (${secretHit.rules[0]})`,
        { field: secretHit.field, rules: [...secretHit.rules] },
      );
    }

    const fingerprint = sha256Hex({
      op: "wakeProject",
      projectId: input.projectId,
      scopeId: input.scopeId,
      note,
      expectedProjectRevision: input.expectedProjectRevision ?? null,
      actor: actorFingerprint(input.actor),
    });

    return this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<WakeProjectRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      const project = this.#core.requireProject(input.projectId);
      const scope = this.#core.requireScope(input.projectId, input.scopeId);
      if (project.state === "ARCHIVED") {
        throw new StoreError(
          "INVALID_PROJECT_STATE",
          `Cannot wake archived project ${project.projectId}`,
        );
      }
      if (
        input.expectedProjectRevision !== undefined &&
        project.revision !== input.expectedProjectRevision
      ) {
        throw new RevisionConflictError(
          project.projectId,
          input.expectedProjectRevision,
          project.revision,
        );
      }

      const activeCapsuleRow = this.#core.db.get(
        "SELECT * FROM capsules WHERE project_id = ? AND state = 'active' LIMIT 1",
        [project.projectId],
      );

      if (project.state === "ACTIVE" && !activeCapsuleRow) {
        const latest = this.getLatestCapsule(project.projectId) ?? null;
        const resultRecord: WakeProjectRecord = {
          project,
          capsule: latest,
          alreadyActive: true,
        };
        if (idempotencyKey) {
          const now = new Date().toISOString();
          const eventId = this.#core.appendEvent({
            workspaceId: project.workspaceId,
            projectId: project.projectId,
            scopeId: scope.scopeId,
            entityType: "project",
            entityId: project.projectId,
            entityRevision: project.revision,
            eventType: "project.wake_noop",
            actor: input.actor,
            idempotencyKey,
            requestFingerprint: fingerprint,
            before: project,
            after: resultRecord,
            payload: { alreadyActive: true, note },
            now,
          });
          return { record: resultRecord, eventId, replayed: true };
        }
        const latestEvent = this.#core.db.get<{ event_id: string }>(
          "SELECT event_id FROM audit_events WHERE project_id = ? AND entity_type = 'project' ORDER BY seq DESC LIMIT 1",
          [project.projectId],
        );
        return {
          record: resultRecord,
          eventId: latestEvent?.event_id ?? "already_active",
          replayed: true,
        };
      }

      const now = new Date().toISOString();
      let wokenCapsule: CapsuleRecord | null = null;
      if (activeCapsuleRow) {
        const activeCapsule = mapCapsuleRow(activeCapsuleRow);
        const nextCapRev = activeCapsule.revision + 1;
        const capHash = sha256Hex({
          capsuleId: activeCapsule.capsuleId,
          projectId: activeCapsule.projectId,
          scopeId: activeCapsule.scopeId,
          state: "woken",
          reason: activeCapsule.reason,
          resumeCondition: activeCapsule.resumeCondition,
          gitRef: activeCapsule.gitRef,
          gitHeadSha: activeCapsule.gitHeadSha,
          gitDirtyCount: activeCapsule.gitDirtyCount,
          inProgressTaskIds: activeCapsule.inProgressTaskIds,
          readyTaskIds: activeCapsule.readyTaskIds,
          suspendedTaskIds: activeCapsule.suspendedTaskIds,
          activeHandoffId: activeCapsule.activeHandoffId,
          l1MemoryIds: activeCapsule.l1MemoryIds,
          summaryText: activeCapsule.summaryText,
          tokenCount: activeCapsule.tokenCount,
          revision: nextCapRev,
          wokenAt: now,
        });
        const wakeCapRes = this.#core.db.run(
          `UPDATE capsules
           SET state = 'woken', revision = ?, content_hash = ?, updated_at = ?, woken_at = ?
           WHERE capsule_id = ? AND revision = ?`,
          [nextCapRev, capHash, now, now, activeCapsule.capsuleId, activeCapsule.revision],
        );
        if (wakeCapRes.changes !== 1) {
          throw new RevisionConflictError(activeCapsule.capsuleId, activeCapsule.revision, nextCapRev);
        }
        wokenCapsule = this.#requireCapsule(project.projectId, activeCapsule.capsuleId);
        this.#core.appendEvent({
          workspaceId: project.workspaceId,
          projectId: project.projectId,
          scopeId: scope.scopeId,
          entityType: "capsule",
          entityId: wokenCapsule.capsuleId,
          entityRevision: wokenCapsule.revision,
          eventType: "capsule.woken",
          actor: input.actor,
          idempotencyKey: null,
          requestFingerprint: null,
          before: activeCapsule,
          after: wokenCapsule,
          payload: { wokenInScopeId: scope.scopeId, note },
          now,
        });
      }

      const nextProjectRev = project.revision + 1;
      const nextProjectHash = sha256Hex({
        projectId: project.projectId,
        workspaceId: project.workspaceId,
        slug: project.slug,
        canonicalRootPath: project.canonicalRootPath,
        state: "ACTIVE",
        tokenBudget: project.tokenBudget,
        revision: nextProjectRev,
      });
      const wakeProjRes = this.#core.db.run(
        `UPDATE projects
         SET state = 'ACTIVE', revision = ?, content_hash = ?, updated_at = ?
         WHERE project_id = ? AND revision = ?`,
        [nextProjectRev, nextProjectHash, now, project.projectId, project.revision],
      );
      if (wakeProjRes.changes !== 1) {
        throw new RevisionConflictError(project.projectId, project.revision, nextProjectRev);
      }
      const updatedProject = this.#core.requireProject(project.projectId);
      const resultRecord: WakeProjectRecord = {
        project: updatedProject,
        capsule: wokenCapsule,
        alreadyActive: false,
      };
      const eventId = this.#core.appendEvent({
        workspaceId: project.workspaceId,
        projectId: project.projectId,
        scopeId: scope.scopeId,
        entityType: "project",
        entityId: project.projectId,
        entityRevision: updatedProject.revision,
        eventType: "project.woken",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: project,
        after: resultRecord,
        payload: { capsuleId: wokenCapsule?.capsuleId ?? null, note },
        now,
      });

      return { record: resultRecord, eventId, replayed: false };
    });
  }

  getActiveCapsule(projectId: string): CapsuleRecord | undefined {
    if (!this.#hasCapsulesTable()) {
      return undefined;
    }
    const row = this.#core.db.get(
      "SELECT * FROM capsules WHERE project_id = ? AND state = 'active' LIMIT 1",
      [projectId],
    );
    return row ? mapCapsuleRow(row) : undefined;
  }

  getLatestCapsule(projectId: string): CapsuleRecord | undefined {
    if (!this.#hasCapsulesTable()) {
      return undefined;
    }
    const row = this.#core.db.get(
      "SELECT * FROM capsules WHERE project_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      [projectId],
    );
    return row ? mapCapsuleRow(row) : undefined;
  }

  /** Latest capsule bound to one scope (drift witness for checkpoint-less recovery views). */
  getLatestScopeCapsule(projectId: string, scopeId: string): CapsuleRecord | undefined {
    if (!this.#hasCapsulesTable()) {
      return undefined;
    }
    const row = this.#core.db.get(
      "SELECT * FROM capsules WHERE project_id = ? AND scope_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1",
      [projectId, scopeId],
    );
    return row ? mapCapsuleRow(row) : undefined;
  }

  listCapsules(projectId: string): CapsuleRecord[] {
    if (!this.#hasCapsulesTable()) {
      return [];
    }
    const rows = this.#core.db.all(
      "SELECT * FROM capsules WHERE project_id = ? ORDER BY created_at DESC, rowid DESC",
      [projectId],
    );
    return rows.map((row) => mapCapsuleRow(row));
  }

  #requireCapsule(projectId: string, capsuleId: string): CapsuleRecord {
    const row = this.#core.db.get(
      "SELECT * FROM capsules WHERE project_id = ? AND capsule_id = ?",
      [projectId, capsuleId],
    );
    if (!row) {
      throw new StoreError("CAPSULE_NOT_FOUND", `Capsule ${capsuleId} not found in project ${projectId}`);
    }
    return mapCapsuleRow(row);
  }
}
