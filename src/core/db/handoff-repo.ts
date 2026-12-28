import { randomUUID } from "node:crypto";

import {
  SecurityGateError,
  scanFieldsForSecrets,
  type SecretFinding,
} from "../../security/index.js";
import { validateEntityId } from "../verify/policy.js";
import type { StoreCore } from "./audit-repo.js";
import { StoreError } from "./errors.js";
import { SCHEMA_VERSION } from "./migrations.js";
import {
  actorFingerprint,
  computeHandoffContentHash,
  estimateBilingualTokens,
  estimateLegacyBilingualTokensV15,
  mapHandoffRow,
  normalizeIdempotencyKey,
  sanitizeActorForBlockedAudit,
  sanitizeBlockedEntityId,
  sha256Hex,
} from "./store-helpers.js";
import {
  MAX_HANDOFF_BYTES,
  MAX_HANDOFF_TOKENS,
  type HandoffRecord,
  type MutationResult,
  type SaveHandoffInput,
} from "./types.js";

export class HandoffRepository {
  readonly #core: StoreCore;

  constructor(core: StoreCore) {
    this.#core = core;
  }

  saveHandoff(
    input: SaveHandoffInput & { readonly lessons?: readonly string[] },
  ): MutationResult<HandoffRecord> {
    if (input.handoffId !== undefined) {
      validateEntityId(input.handoffId, "handoffId");
    }
    if (input.expectedHandoffId !== undefined && input.expectedHandoffId !== "none") {
      validateEntityId(input.expectedHandoffId, "expectedHandoffId");
    }
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const openQuestions = input.openQuestions ?? "";
    const blockers = input.blockers ?? "";
    const taskId = input.taskId ?? null;
    const normalizedLessons = (input.lessons ?? []).map((lesson) => lesson.trim());

    if (input.tokenCount !== undefined) {
      if (!Number.isSafeInteger(input.tokenCount) || input.tokenCount < 0) {
        throw new StoreError(
          "INVALID_TOKEN_COUNT",
          `Handoff tokenCount must be a non-negative safe integer, got ${String(input.tokenCount)}`,
        );
      }
    }

    const fullNormalizedText = [
      input.doneSummary,
      input.nextFirstAction,
      openQuestions,
      blockers,
    ].join("\n");
    const totalBytes = Buffer.byteLength(fullNormalizedText, "utf8");
    if (totalBytes > MAX_HANDOFF_BYTES) {
      throw new StoreError(
        "HANDOFF_BYTE_LIMIT",
        `Handoff payload exceeds ${MAX_HANDOFF_BYTES} bytes (got ${totalBytes})`,
      );
    }

    const computedTokens = estimateBilingualTokens(fullNormalizedText);
    const enforcedTokenCount = Math.max(computedTokens, input.tokenCount ?? 0);
    if (enforcedTokenCount > MAX_HANDOFF_TOKENS) {
      const doneTokens = estimateBilingualTokens(input.doneSummary);
      const nextTokens = estimateBilingualTokens(input.nextFirstAction);
      const blockersTokens = blockers ? estimateBilingualTokens(blockers) : 0;
      const questionsTokens = openQuestions ? estimateBilingualTokens(openQuestions) : 0;
      const breakdown = [
        `done=${doneTokens}`,
        `next=${nextTokens}`,
        ...(blockersTokens > 0 ? [`blockers=${blockersTokens}`] : []),
        ...(questionsTokens > 0 ? [`questions=${questionsTokens}`] : []),
      ].join(", ");
      throw new StoreError(
        "HANDOFF_TOKEN_LIMIT",
        `Handoff exceeds ${MAX_HANDOFF_TOKENS} tokens (estimated=${computedTokens}, declared=${input.tokenCount ?? 0}; breakdown: ${breakdown}; estimator: ASCII=0.25, CJK=1.2, other non-ASCII=1.8 tok/char)`,
      );
    }

    const baseFingerprintFields = {
      op: "saveHandoff",
      handoffId: input.handoffId ?? null,
      workspaceId,
      projectId: input.projectId,
      scopeId: input.scopeId,
      taskId,
      doneSummary: input.doneSummary,
      nextFirstAction: input.nextFirstAction,
      openQuestions,
      blockers,
      actor: actorFingerprint(input.actor),
      ...(normalizedLessons.length > 0 ? { lessons: normalizedLessons } : {}),
      ...(input.expectedHandoffId !== undefined
        ? { expectedHandoffId: input.expectedHandoffId }
        : {}),
    };
    // Bind request fingerprint strictly to explicit caller inputs rather than derived token counts
    // so estimator calibrations never break idempotent retries across versions (DEC-03 / DEC-07).
    const fingerprint = sha256Hex({
      ...baseFingerprintFields,
      declaredTokenCount: input.tokenCount ?? null,
    });
    const legacyV15TokenCount = Math.max(
      estimateLegacyBilingualTokensV15(fullNormalizedText),
      input.tokenCount ?? 0,
    );
    const compatibleFingerprints = [
      sha256Hex({ ...baseFingerprintFields, tokenCount: legacyV15TokenCount }),
      ...(legacyV15TokenCount !== enforcedTokenCount
        ? [sha256Hex({ ...baseFingerprintFields, tokenCount: enforcedTokenCount })]
        : []),
    ];

    type HandoffTxOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<HandoffRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: HandoffTxOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<HandoffRecord>(
        idempotencyKey,
        fingerprint,
        compatibleFingerprints,
      );
      if (replay) {
        return { kind: "result", value: replay };
      }

      this.#core.requireScope(input.projectId, input.scopeId);
      if (taskId) {
        this.#core.requireTaskInScope(input.projectId, input.scopeId, taskId);
      }

      const handoffSecrets = scanFieldsForSecrets({
        ...(input.handoffId ? { handoffId: input.handoffId } : {}),
        ...(input.expectedHandoffId !== undefined
          ? { expectedHandoffId: input.expectedHandoffId }
          : {}),
        ...(taskId ? { taskId } : {}),
        doneSummary: input.doneSummary,
        nextFirstAction: input.nextFirstAction,
        openQuestions,
        blockers,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (handoffSecrets.length > 0) {
        const blockedNow = new Date().toISOString();
        this.#core.appendEvent({
          workspaceId,
          projectId: input.projectId,
          scopeId: input.scopeId,
          entityType: "handoff",
          entityId: sanitizeBlockedEntityId(input.handoffId, "blocked_hoff"),
          entityRevision: 1,
          eventType: "handoff.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: handoffSecrets,
          },
          now: blockedNow,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Handoff write blocked: high-confidence secret pattern detected (${handoffSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: handoffSecrets },
          ),
        };
      }

      const now = new Date().toISOString();
      const activeRows = this.#core.db
        .all(
          "SELECT * FROM handoffs WHERE project_id = ? AND scope_id = ? AND state = 'active' ORDER BY created_at ASC, handoff_id ASC",
          [input.projectId, input.scopeId],
        )
        .map(mapHandoffRow);

      if (input.expectedHandoffId !== undefined) {
        const currentActiveId = activeRows.at(-1)?.handoffId ?? null;
        const expected = input.expectedHandoffId === "none" ? null : input.expectedHandoffId;
        if (currentActiveId !== expected) {
          return {
            kind: "throw",
            error: new StoreError(
              "HANDOFF_CONFLICT",
              `[HANDOFF_CONFLICT] Active handoff mismatch (found ${currentActiveId ?? "none"}).`,
            ),
          };
        }
      }

      for (const prev of activeRows) {
        const nextRev = prev.revision + 1;
        const archivedHash = computeHandoffContentHash({
          handoffId: prev.handoffId,
          workspaceId: prev.workspaceId,
          projectId: prev.projectId,
          scopeId: prev.scopeId,
          taskId: prev.taskId,
          fromActorId: prev.fromActorId,
          doneSummary: prev.doneSummary,
          nextFirstAction: prev.nextFirstAction,
          openQuestions: prev.openQuestions,
          blockers: prev.blockers,
          tokenCount: prev.tokenCount,
          state: "archived",
          revision: nextRev,
        });

        this.#core.db.run(
          `UPDATE handoffs
           SET state = 'archived',
               revision = ?,
               content_hash = ?,
               updated_at = ?
           WHERE handoff_id = ? AND project_id = ? AND scope_id = ? AND revision = ?`,
          [nextRev, archivedHash, now, prev.handoffId, prev.projectId, prev.scopeId, prev.revision],
        );

        const archivedRecord = this.#core.requireHandoffInScope(
          prev.projectId,
          prev.scopeId,
          prev.handoffId,
        );
        this.#core.appendEvent({
          workspaceId: archivedRecord.workspaceId,
          projectId: archivedRecord.projectId,
          scopeId: archivedRecord.scopeId,
          entityType: "handoff",
          entityId: archivedRecord.handoffId,
          entityRevision: archivedRecord.revision,
          eventType: "handoff.archived",
          actor: input.actor,
          idempotencyKey: null,
          requestFingerprint: null,
          before: prev,
          after: archivedRecord,
          payload: { reason: "superseded_by_new_handoff" },
          now,
        });
      }

      const handoffId = input.handoffId ?? `hoff_${randomUUID()}`;
      const contentHash = computeHandoffContentHash({
        handoffId,
        workspaceId,
        projectId: input.projectId,
        scopeId: input.scopeId,
        taskId,
        fromActorId: input.actor.actorId,
        doneSummary: input.doneSummary,
        nextFirstAction: input.nextFirstAction,
        openQuestions,
        blockers,
        tokenCount: enforcedTokenCount,
        state: "active",
        revision: 1,
      });

      this.#core.db.run(
        `INSERT INTO handoffs (
          handoff_id, workspace_id, project_id, scope_id, task_id, from_actor_id,
          done_summary, next_first_action, open_questions, blockers, token_count,
          state, revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 1, ?, ?, ?, ?)`,
        [
          handoffId,
          workspaceId,
          input.projectId,
          input.scopeId,
          taskId,
          input.actor.actorId,
          input.doneSummary,
          input.nextFirstAction,
          openQuestions,
          blockers,
          enforcedTokenCount,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      const record = this.#core.requireHandoffInScope(input.projectId, input.scopeId, handoffId);
      const eventId = this.#core.appendEvent({
        workspaceId,
        projectId: record.projectId,
        scopeId: record.scopeId,
        entityType: "handoff",
        entityId: record.handoffId,
        entityRevision: record.revision,
        eventType: "handoff.saved",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: record,
        payload: { taskId: record.taskId, tokenCount: record.tokenCount },
        now,
      });

      return { kind: "result", value: { record, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  recordBlockedHandoffSecret(
    input: Pick<SaveHandoffInput, "workspaceId" | "projectId" | "scopeId" | "handoffId" | "actor">,
    findings: readonly SecretFinding[],
  ): void {
    const workspaceId = input.workspaceId ?? "local-default";
    this.#core.db.transaction(() => {
      this.#core.requireScope(input.projectId, input.scopeId);
      this.#core.appendEvent({
        workspaceId,
        projectId: input.projectId,
        scopeId: input.scopeId,
        entityType: "handoff",
        entityId: sanitizeBlockedEntityId(input.handoffId, "blocked_hoff"),
        entityRevision: 1,
        eventType: "handoff.write_blocked_secret",
        actor: sanitizeActorForBlockedAudit(input.actor),
        idempotencyKey: null,
        requestFingerprint: null,
        before: null,
        after: null,
        payload: {
          blocked: true,
          verdict: "deny",
          reasonCode: "SECRET_DETECTED",
          findings,
        },
        now: new Date().toISOString(),
      });
    });
  }

  listHandoffs(projectId: string, scopeId: string, includeAll = false): HandoffRecord[] {
    const rows = includeAll
      ? this.#core.db.all(
          "SELECT * FROM handoffs WHERE project_id = ? AND scope_id = ? ORDER BY created_at ASC, handoff_id ASC",
          [projectId, scopeId],
        )
      : this.#core.db.all(
          "SELECT * FROM handoffs WHERE project_id = ? AND scope_id = ? AND state = 'active' ORDER BY created_at ASC, handoff_id ASC",
          [projectId, scopeId],
        );
    return rows.map(mapHandoffRow);
  }

  getActiveHandoff(projectId: string, scopeId: string): HandoffRecord | undefined {
    const row = this.#core.db.get(
      "SELECT * FROM handoffs WHERE project_id = ? AND scope_id = ? AND state = 'active' ORDER BY created_at DESC LIMIT 1",
      [projectId, scopeId],
    );
    return row ? mapHandoffRow(row) : undefined;
  }
}
