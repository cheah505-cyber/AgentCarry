import type { StoreCore } from "./audit-repo.js";
import { ScopeMismatchError } from "./errors.js";
import { SCHEMA_VERSION } from "./migrations.js";
import {
  actorFingerprint,
  mapProjectRow,
  mapScopeRow,
  normalizeIdempotencyKey,
  sha256Hex,
} from "./store-helpers.js";
import type {
  MutationResult,
  ProjectRecord,
  RegisterProjectInput,
  RegisterScopeInput,
  ScopeRecord,
} from "./types.js";

export class ProjectRepository {
  readonly #core: StoreCore;

  constructor(core: StoreCore) {
    this.#core = core;
  }

  registerProject(input: RegisterProjectInput): MutationResult<ProjectRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const tokenBudget = input.tokenBudget ?? 2400;
    const fingerprint = sha256Hex({
      op: "registerProject",
      projectId: input.projectId,
      workspaceId,
      slug: input.slug,
      canonicalRootPath: input.canonicalRootPath,
      tokenBudget,
      actor: actorFingerprint(input.actor),
    });

    return this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<ProjectRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      const existingRow = this.#core.db.get(
        "SELECT * FROM projects WHERE project_id = ?",
        [input.projectId],
      );
      if (existingRow) {
        const existing = mapProjectRow(existingRow);
        if (
          existing.workspaceId !== workspaceId ||
          existing.slug !== input.slug ||
          existing.tokenBudget !== tokenBudget
        ) {
          throw new ScopeMismatchError(
            `Project ${input.projectId} already registered with conflicting metadata (workspace=${existing.workspaceId}, slug=${existing.slug}, tokenBudget=${existing.tokenBudget})`,
          );
        }
        if (idempotencyKey) {
          const now = new Date().toISOString();
          const eventId = this.#core.appendEvent({
            workspaceId,
            projectId: existing.projectId,
            scopeId: null,
            entityType: "project",
            entityId: existing.projectId,
            entityRevision: existing.revision,
            eventType: "project.registration_reused",
            actor: input.actor,
            idempotencyKey,
            requestFingerprint: fingerprint,
            before: existing,
            after: existing,
            payload: { slug: existing.slug, canonicalRootPath: input.canonicalRootPath },
            now,
          });
          return { record: existing, eventId, replayed: true };
        }
        const latestEvent = this.#core.db.get<{ event_id: string }>(
          "SELECT event_id FROM audit_events WHERE entity_type = 'project' AND entity_id = ? ORDER BY seq DESC LIMIT 1",
          [existing.projectId],
        );
        return {
          record: existing,
          eventId: latestEvent?.event_id ?? "existing",
          replayed: true,
        };
      }

      const now = new Date().toISOString();
      const contentHash = sha256Hex({
        projectId: input.projectId,
        workspaceId,
        slug: input.slug,
        canonicalRootPath: input.canonicalRootPath,
        state: "ACTIVE",
        tokenBudget,
        revision: 1,
      });

      this.#core.db.run(
        `INSERT INTO projects (
          project_id, workspace_id, slug, canonical_root_path, state, token_budget,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, 'ACTIVE', ?, 1, ?, ?, ?, ?)`,
        [
          input.projectId,
          workspaceId,
          input.slug,
          input.canonicalRootPath,
          tokenBudget,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      const record = this.#core.requireProject(input.projectId);
      const eventId = this.#core.appendEvent({
        workspaceId,
        projectId: record.projectId,
        scopeId: null,
        entityType: "project",
        entityId: record.projectId,
        entityRevision: record.revision,
        eventType: "project.registered",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: record,
        payload: { slug: record.slug, canonicalRootPath: record.canonicalRootPath },
        now,
      });

      return { record, eventId, replayed: false };
    });
  }

  registerScope(input: RegisterScopeInput): MutationResult<ScopeRecord> {
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const fingerprint = sha256Hex({
      op: "registerScope",
      scopeId: input.scopeId,
      workspaceId,
      projectId: input.projectId,
      cloneInstanceId: input.cloneInstanceId,
      worktreeInstanceId: input.worktreeInstanceId,
      cloneRootPath: input.cloneRootPath,
      worktreePath: input.worktreePath,
      gitRef: input.gitRef,
      actor: actorFingerprint(input.actor),
    });

    return this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<ScopeRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return replay;
      }

      const project = this.#core.requireProject(input.projectId);
      if (project.workspaceId !== workspaceId) {
        throw new ScopeMismatchError(
          `Scope workspace "${workspaceId}" does not match project ${project.projectId} workspace "${project.workspaceId}"`,
        );
      }

      const existingRow = this.#core.db.get(
        `SELECT * FROM scopes
         WHERE project_id = ?
           AND clone_instance_id = ?
           AND worktree_instance_id = ?
           AND worktree_path = ?
           AND git_ref = ?`,
        [
          input.projectId,
          input.cloneInstanceId,
          input.worktreeInstanceId,
          input.worktreePath,
          input.gitRef,
        ],
      );
      if (existingRow) {
        const existing = mapScopeRow(existingRow);
        if (
          existing.scopeId !== input.scopeId ||
          existing.cloneRootPath !== input.cloneRootPath ||
          existing.workspaceId !== workspaceId
        ) {
          throw new ScopeMismatchError(
            `Existing scope ${existing.scopeId} binding conflicts with requested scope ${input.scopeId}`,
          );
        }
        if (idempotencyKey) {
          const now = new Date().toISOString();
          const eventId = this.#core.appendEvent({
            workspaceId,
            projectId: existing.projectId,
            scopeId: existing.scopeId,
            entityType: "scope",
            entityId: existing.scopeId,
            entityRevision: existing.revision,
            eventType: "scope.registration_reused",
            actor: input.actor,
            idempotencyKey,
            requestFingerprint: fingerprint,
            before: existing,
            after: existing,
            payload: { worktreePath: existing.worktreePath, gitRef: existing.gitRef },
            now,
          });
          return { record: existing, eventId, replayed: true };
        }
        const latestEvent = this.#core.db.get<{ event_id: string }>(
          "SELECT event_id FROM audit_events WHERE entity_type = 'scope' AND entity_id = ? ORDER BY seq DESC LIMIT 1",
          [existing.scopeId],
        );
        return {
          record: existing,
          eventId: latestEvent?.event_id ?? "existing",
          replayed: true,
        };
      }

      const now = new Date().toISOString();
      const contentHash = sha256Hex({
        scopeId: input.scopeId,
        workspaceId,
        projectId: input.projectId,
        cloneInstanceId: input.cloneInstanceId,
        worktreeInstanceId: input.worktreeInstanceId,
        cloneRootPath: input.cloneRootPath,
        worktreePath: input.worktreePath,
        gitRef: input.gitRef,
        revision: 1,
      });

      this.#core.db.run(
        `INSERT INTO scopes (
          scope_id, workspace_id, project_id, clone_instance_id, worktree_instance_id,
          clone_root_path, worktree_path, git_ref,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        [
          input.scopeId,
          workspaceId,
          input.projectId,
          input.cloneInstanceId,
          input.worktreeInstanceId,
          input.cloneRootPath,
          input.worktreePath,
          input.gitRef,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      const record = this.#core.requireScope(input.projectId, input.scopeId);
      const eventId = this.#core.appendEvent({
        workspaceId,
        projectId: record.projectId,
        scopeId: record.scopeId,
        entityType: "scope",
        entityId: record.scopeId,
        entityRevision: record.revision,
        eventType: "scope.registered",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: record,
        payload: {
          cloneInstanceId: record.cloneInstanceId,
          worktreeInstanceId: record.worktreeInstanceId,
          worktreePath: record.worktreePath,
          gitRef: record.gitRef,
        },
        now,
      });

      return { record, eventId, replayed: false };
    });
  }

  getProject(projectId: string): ProjectRecord | undefined {
    const row = this.#core.db.get("SELECT * FROM projects WHERE project_id = ?", [projectId]);
    return row ? mapProjectRow(row) : undefined;
  }

  getScope(projectId: string, scopeId: string): ScopeRecord | undefined {
    const row = this.#core.db.get(
      "SELECT * FROM scopes WHERE project_id = ? AND scope_id = ?",
      [projectId, scopeId],
    );
    return row ? mapScopeRow(row) : undefined;
  }

  listScopes(projectId: string): ScopeRecord[] {
    return this.#core.db
      .all("SELECT * FROM scopes WHERE project_id = ? ORDER BY scope_id ASC", [projectId])
      .map(mapScopeRow);
  }
}
