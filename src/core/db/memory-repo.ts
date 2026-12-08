import { randomUUID } from "node:crypto";

import {
  SecurityGateError,
  evaluateMemoryWriteGate,
  parseEvidenceAnchors,
  resolveEffectiveTrustLevel,
  scanFieldsForMemoryPoisoning,
  scanFieldsForSecrets,
  validateL1Provenance,
  type ParsedEvidenceAnchor,
} from "../../security/index.js";
import { validateEntityId } from "../verify/policy.js";
import type { StoreCore } from "./audit-repo.js";
import { RevisionConflictError, ScopeMismatchError, StoreError } from "./errors.js";
import { SCHEMA_VERSION } from "./migrations.js";
import {
  actorFingerprint,
  computeMemoryEntryContentHash,
  estimateBilingualTokens,
  estimateProjectedL1RenderedTokens,
  extractSupersededIdsFromPayload,
  mapMemoryEntryRow,
  normalizeIdempotencyKey,
  sanitizeActorForBlockedAudit,
  sanitizeBlockedEntityId,
  sha256Hex,
  stableJson,
  validateL1Limits,
} from "./store-helpers.js";
import {
  DEFAULT_MAX_L1_MEMORY_SLOTS,
  DEFAULT_MAX_L1_MEMORY_TOKENS,
  DEFAULT_PRIME_BASE_OVERHEAD_TOKENS,
  MAX_MEMORY_BYTES,
  MAX_SINGLE_L1_MEMORY_TOKENS,
  type ActorContext,
  type CreateMemoryEntryInput,
  type ListMemoryEntriesFilter,
  type MemoryCategory,
  type MemoryEntryRecord,
  type MemoryMutationResult,
  type MemoryState,
  type MutationResult,
  type ProjectRecord,
  type PromoteMemoryEntryInput,
  type QuarantineMemoryEntryInput,
} from "./types.js";

export class MemoryRepository {
  readonly #core: StoreCore;

  constructor(core: StoreCore) {
    this.#core = core;
  }

  createMemoryEntry(input: CreateMemoryEntryInput): MemoryMutationResult {
    if (input.entryId !== undefined) {
      validateEntityId(input.entryId, "entryId");
    }
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const workspaceId = input.workspaceId ?? "local-default";
    const scopeId = input.scopeId ?? null;
    const title = input.title.replace(/\r?\n+/g, " ").trim();
    const body = input.body.replace(/\r\n/g, "\n").trim();
    const rawOriginWhy = input.originWhy.replace(/\r?\n+/g, " ").trim();
    const rawTriggerCond = input.triggerCond.replace(/\r?\n+/g, " ").trim();

    if (!title) {
      throw new StoreError("INVALID_MEMORY_ENTRY", "Memory entry title must not be empty");
    }
    if (!body) {
      throw new StoreError("INVALID_MEMORY_ENTRY", "Memory entry body must not be empty");
    }
    const extraAnchorsJoined = (input.extraAnchors ?? []).join("\n");
    const totalBytes = Buffer.byteLength(
      `${title}\n${body}\n${rawOriginWhy}\n${extraAnchorsJoined}\n${rawTriggerCond}`,
      "utf8",
    );
    if (totalBytes > MAX_MEMORY_BYTES) {
      throw new StoreError(
        "MEMORY_ENTRY_TOO_LARGE",
        `Memory entry exceeds maximum byte size (${totalBytes} > ${MAX_MEMORY_BYTES} bytes)`,
      );
    }

    const maxL1Slots = input.maxL1Slots ?? DEFAULT_MAX_L1_MEMORY_SLOTS;
    const maxL1Tokens = input.maxL1Tokens ?? DEFAULT_MAX_L1_MEMORY_TOKENS;
    const maxSingleL1Tokens = input.maxSingleL1Tokens ?? MAX_SINGLE_L1_MEMORY_TOKENS;
    validateL1Limits(maxL1Slots, maxL1Tokens, maxSingleL1Tokens, input.reservedPrimeBaseTokens);

    const replaceEntryIds = [...new Set(input.replaceEntryIds ?? [])].sort();
    for (const repId of replaceEntryIds) {
      validateEntityId(repId, "replaceEntryId");
    }

    const fingerprint = sha256Hex({
      op: "createMemoryEntry",
      entryId: input.entryId ?? null,
      workspaceId,
      projectId: input.projectId,
      scopeId,
      tier: input.tier,
      category: input.category,
      title,
      body,
      originWhy: rawOriginWhy,
      extraAnchors: input.extraAnchors ?? [],
      triggerCond: rawTriggerCond,
      requestedTrustLevel: input.requestedTrustLevel ?? null,
      proposeOnly: input.proposeOnly ?? false,
      replaceEntryIds,
      actor: actorFingerprint(input.actor),
    });

    type TxOutcome =
      | { readonly kind: "result"; readonly value: MemoryMutationResult }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TxOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEventWithPayload<MemoryEntryRecord>(
        idempotencyKey,
        fingerprint,
      );
      if (replay) {
        return {
          kind: "result",
          value: {
            record: replay.record,
            eventId: replay.eventId,
            replayed: true,
            quarantined: replay.record.state === "quarantined",
            blockedPromotion: replay.record.state === "quarantined",
            supersededEntryIds: extractSupersededIdsFromPayload(replay.payloadJson),
            quarantineReason: replay.record.quarantineReason,
          },
        };
      }

      const project = this.#core.requireProject(input.projectId);
      if (project.workspaceId !== workspaceId) {
        throw new ScopeMismatchError(
          `Memory workspace "${workspaceId}" does not match project ${project.projectId} workspace "${project.workspaceId}"`,
        );
      }
      if (scopeId !== null) {
        this.#core.requireScope(input.projectId, scopeId);
      }

      const candidateEntryId = input.entryId ?? `mem_${randomUUID()}`;
      const now = new Date().toISOString();

      let gateVerdict: ReturnType<typeof evaluateMemoryWriteGate>;
      try {
        gateVerdict = evaluateMemoryWriteGate({
          entryId: candidateEntryId,
          tier: input.tier,
          title,
          body,
          originWhy: rawOriginWhy,
          ...(input.extraAnchors !== undefined ? { extraAnchors: input.extraAnchors } : {}),
          triggerCond: rawTriggerCond,
          actorType: input.actor.actorType,
          actorId: input.actor.actorId,
          sourceOrigin: input.actor.sourceOrigin,
          idempotencyKey,
          ...(input.requestedTrustLevel !== undefined
            ? { requestedTrustLevel: input.requestedTrustLevel }
            : {}),
          ...(input.proposeOnly !== undefined ? { proposeOnly: input.proposeOnly } : {}),
        });
      } catch (err) {
        if (err instanceof SecurityGateError) {
          this.#core.appendEvent({
            workspaceId,
            projectId: input.projectId,
            scopeId,
            entityType: "memory",
            entityId: sanitizeBlockedEntityId(candidateEntryId, "blocked_mem"),
            entityRevision: 1,
            eventType: "memory.write_denied",
            actor: sanitizeActorForBlockedAudit(input.actor),
            idempotencyKey: null,
            requestFingerprint: null,
            before: null,
            after: null,
            payload: {
              blocked: true,
              verdict: "deny",
              reasonCode: err.code,
              details: err.details,
            },
            now,
          });
          return { kind: "throw", error: err };
        }
        throw err;
      }

      if (gateVerdict.verdict === "deny_secret") {
        this.#core.appendEvent({
          workspaceId,
          projectId: input.projectId,
          scopeId,
          entityType: "memory",
          entityId: sanitizeBlockedEntityId(candidateEntryId, "blocked_mem"),
          entityRevision: 1,
          eventType: "memory.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            effectiveTrustLevel: gateVerdict.effectiveTrustLevel,
            findings: gateVerdict.secretFindings,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Memory write blocked: high-confidence secret pattern detected (${gateVerdict.secretFindings.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never persisted.`,
            { findings: gateVerdict.secretFindings },
          ),
        };
      }

      if (gateVerdict.verdict === "quarantine") {
        let bestEffortAnchors: ParsedEvidenceAnchor[] = [];
        try {
          bestEffortAnchors = parseEvidenceAnchors(rawOriginWhy, input.extraAnchors);
        } catch {
          bestEffortAnchors = [];
        }
        const anchorsJson = stableJson(bestEffortAnchors);
        const tokenCount = estimateBilingualTokens(
          `${title}\n${body}\n${rawOriginWhy}\n${rawTriggerCond}`,
        );
        const contentHash = computeMemoryEntryContentHash({
          entryId: candidateEntryId,
          workspaceId,
          projectId: input.projectId,
          scopeId,
          tier: input.tier,
          category: input.category,
          title,
          body,
          originWhy: rawOriginWhy,
          evidenceAnchorsJson: anchorsJson,
          triggerCond: rawTriggerCond,
          trustLevel: gateVerdict.effectiveTrustLevel,
          sourceOrigin: input.actor.sourceOrigin,
          state: "quarantined",
          quarantineReason: gateVerdict.reasonMessage,
          supersededByEntryId: null,
          tokenCount,
          revision: 1,
        });

        this.#core.db.run(
          `INSERT INTO memory_entries (
            entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
            origin_why, evidence_anchors_json, trigger_cond, trust_level, source_origin,
            state, quarantine_reason, superseded_by_entry_id, token_count,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quarantined', ?, NULL, ?, 1, ?, ?, ?, ?)`,
          [
            candidateEntryId,
            workspaceId,
            input.projectId,
            scopeId,
            input.tier,
            input.category,
            title,
            body,
            rawOriginWhy,
            anchorsJson,
            rawTriggerCond,
            gateVerdict.effectiveTrustLevel,
            input.actor.sourceOrigin,
            gateVerdict.reasonMessage,
            tokenCount,
            SCHEMA_VERSION,
            contentHash,
            now,
            now,
          ],
        );

        const record = this.#core.requireMemoryInProject(input.projectId, candidateEntryId);
        const eventId = this.#core.appendEvent({
          workspaceId,
          projectId: record.projectId,
          scopeId: record.scopeId,
          entityType: "memory",
          entityId: record.entryId,
          entityRevision: record.revision,
          eventType: "memory.quarantined",
          actor: input.actor,
          idempotencyKey,
          requestFingerprint: idempotencyKey ? fingerprint : null,
          before: null,
          after: record,
          payload: {
            verdict: "quarantine",
            reasonCode: gateVerdict.reasonCode,
            quarantineReason: gateVerdict.reasonMessage,
            poisonFindings: gateVerdict.poisonFindings,
            blockedPromotion: true,
          },
          now,
        });

        return {
          kind: "result",
          value: {
            record,
            eventId,
            replayed: false,
            quarantined: true,
            blockedPromotion: true,
            supersededEntryIds: [],
            quarantineReason: gateVerdict.reasonMessage,
          },
        };
      }

      // Allowed path (active or proposed).
      let finalOriginWhy = rawOriginWhy;
      let finalTriggerCond = rawTriggerCond;
      let anchors: readonly ParsedEvidenceAnchor[] = [];

      if (input.tier === "L1_HOT") {
        const validated = validateL1Provenance({
          originWhy: rawOriginWhy,
          triggerCond: rawTriggerCond,
          ...(input.extraAnchors !== undefined ? { extraAnchors: input.extraAnchors } : {}),
        });
        finalOriginWhy = validated.originWhy;
        finalTriggerCond = validated.triggerCond;
        anchors = validated.anchors;
      } else {
        if (!finalOriginWhy) {
          throw new StoreError(
            "MISSING_ORIGIN_WHY",
            "Memory entry requires a non-empty origin_why describing why it was recorded",
          );
        }
        if (!finalTriggerCond) {
          throw new StoreError(
            "MISSING_TRIGGER_COND",
            "Memory entry requires a non-empty trigger_cond",
          );
        }
        anchors = parseEvidenceAnchors(finalOriginWhy, input.extraAnchors);
      }

      // Post-normalization defense-in-depth re-scan of final persisted & render forms (Codex H1/H4).
      const finalRenderedLine = `${title} ${body} ${finalTriggerCond} ${finalOriginWhy}`;
      const finalSecrets = scanFieldsForSecrets({
        originWhy: finalOriginWhy,
        triggerCond: finalTriggerCond,
        rendered: finalRenderedLine,
      });
      if (finalSecrets.length > 0) {
        this.#core.appendEvent({
          workspaceId,
          projectId: input.projectId,
          scopeId,
          entityType: "memory",
          entityId: sanitizeBlockedEntityId(candidateEntryId, "blocked_mem"),
          entityRevision: 1,
          eventType: "memory.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: finalSecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Memory write blocked after normalization: high-confidence secret detected (${finalSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")})`,
            { findings: finalSecrets },
          ),
        };
      }
      const finalPoison = scanFieldsForMemoryPoisoning({
        originWhy: finalOriginWhy,
        triggerCond: finalTriggerCond,
        rendered: finalRenderedLine,
      });
      if (finalPoison.length > 0) {
        const reasonMessage = `Suspected prompt-injection/MemoryTrap pattern detected in normalized render form: ${finalPoison.map((f) => `${f.ruleId}(${f.field})`).join(", ")}`;
        const anchorsJson = stableJson(anchors);
        const tokenCount = estimateBilingualTokens(
          `${title}\n${body}\n${finalOriginWhy}\n${finalTriggerCond}`,
        );
        const contentHash = computeMemoryEntryContentHash({
          entryId: candidateEntryId,
          workspaceId,
          projectId: input.projectId,
          scopeId,
          tier: input.tier,
          category: input.category,
          title,
          body,
          originWhy: finalOriginWhy,
          evidenceAnchorsJson: anchorsJson,
          triggerCond: finalTriggerCond,
          trustLevel: gateVerdict.effectiveTrustLevel,
          sourceOrigin: input.actor.sourceOrigin,
          state: "quarantined",
          quarantineReason: reasonMessage,
          supersededByEntryId: null,
          tokenCount,
          revision: 1,
        });
        this.#core.db.run(
          `INSERT INTO memory_entries (
            entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
            origin_why, evidence_anchors_json, trigger_cond, trust_level, source_origin,
            state, quarantine_reason, superseded_by_entry_id, token_count,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quarantined', ?, NULL, ?, 1, ?, ?, ?, ?)`,
          [
            candidateEntryId,
            workspaceId,
            input.projectId,
            scopeId,
            input.tier,
            input.category,
            title,
            body,
            finalOriginWhy,
            anchorsJson,
            finalTriggerCond,
            gateVerdict.effectiveTrustLevel,
            input.actor.sourceOrigin,
            reasonMessage,
            tokenCount,
            SCHEMA_VERSION,
            contentHash,
            now,
            now,
          ],
        );
        const record = this.#core.requireMemoryInProject(input.projectId, candidateEntryId);
        const eventId = this.#core.appendEvent({
          workspaceId,
          projectId: record.projectId,
          scopeId: record.scopeId,
          entityType: "memory",
          entityId: record.entryId,
          entityRevision: record.revision,
          eventType: "memory.quarantined",
          actor: input.actor,
          idempotencyKey,
          requestFingerprint: idempotencyKey ? fingerprint : null,
          before: null,
          after: record,
          payload: {
            verdict: "quarantine",
            reasonCode: "MEMORY_TRAP_DETECTED",
            quarantineReason: reasonMessage,
            poisonFindings: finalPoison,
            blockedPromotion: true,
          },
          now,
        });
        return {
          kind: "result",
          value: {
            record,
            eventId,
            replayed: false,
            quarantined: true,
            blockedPromotion: true,
            supersededEntryIds: [],
            quarantineReason: reasonMessage,
          },
        };
      }

      const tokenCount = estimateBilingualTokens(
        `${title}\n${body}\n${finalOriginWhy}\n${finalTriggerCond}`,
      );
      if (input.tier === "L1_HOT" && tokenCount > maxSingleL1Tokens) {
        throw new StoreError(
          "L1_MEMORY_ENTRY_TOO_LARGE",
          `Single L1_HOT memory entry exceeds ${maxSingleL1Tokens} tokens (estimated=${tokenCount})`,
        );
      }

      const targetState: MemoryState =
        gateVerdict.verdict === "allow_proposed" ? "proposed" : "active";

      let toSupersede: MemoryEntryRecord[] = [];
      if (targetState === "active" && input.tier === "L1_HOT") {
        toSupersede = this.#resolveAndCheckL1ActivationBudget({
          project,
          activeL1: this.listActiveL1Memories(input.projectId),
          replaceEntryIds,
          candidate: {
            entryId: candidateEntryId,
            category: input.category,
            title,
            body,
            triggerCond: finalTriggerCond,
            originWhy: finalOriginWhy,
            tokenCount,
          },
          maxL1Slots,
          maxL1Tokens,
          ...(input.reservedPrimeBaseTokens !== undefined
            ? { reservedPrimeBaseTokens: input.reservedPrimeBaseTokens }
            : {}),
          actionLabel: "new",
        });
      } else if (replaceEntryIds.length > 0) {
        throw new StoreError(
          "INVALID_REPLACEMENT_CONTEXT",
          "replaceEntryIds is only permitted when activating an L1_HOT memory entry",
        );
      }

      const anchorsJson = stableJson(anchors);
      const contentHash = computeMemoryEntryContentHash({
        entryId: candidateEntryId,
        workspaceId,
        projectId: input.projectId,
        scopeId,
        tier: input.tier,
        category: input.category,
        title,
        body,
        originWhy: finalOriginWhy,
        evidenceAnchorsJson: anchorsJson,
        triggerCond: finalTriggerCond,
        trustLevel: gateVerdict.effectiveTrustLevel,
        sourceOrigin: input.actor.sourceOrigin,
        state: targetState,
        quarantineReason: null,
        supersededByEntryId: null,
        tokenCount,
        revision: 1,
      });

      this.#core.db.run(
        `INSERT INTO memory_entries (
          entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
          origin_why, evidence_anchors_json, trigger_cond, trust_level, source_origin,
          state, quarantine_reason, superseded_by_entry_id, token_count,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 1, ?, ?, ?, ?)`,
        [
          candidateEntryId,
          workspaceId,
          input.projectId,
          scopeId,
          input.tier,
          input.category,
          title,
          body,
          finalOriginWhy,
          anchorsJson,
          finalTriggerCond,
          gateVerdict.effectiveTrustLevel,
          input.actor.sourceOrigin,
          targetState,
          tokenCount,
          SCHEMA_VERSION,
          contentHash,
          now,
          now,
        ],
      );

      for (const oldEntry of toSupersede) {
        this.#supersedeMemoryInTx(oldEntry, candidateEntryId, input.actor, now);
      }

      const record = this.#core.requireMemoryInProject(input.projectId, candidateEntryId);
      const eventId = this.#core.appendEvent({
        workspaceId,
        projectId: record.projectId,
        scopeId: record.scopeId,
        entityType: "memory",
        entityId: record.entryId,
        entityRevision: record.revision,
        eventType: targetState === "proposed" ? "memory.proposed" : "memory.created",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: null,
        after: record,
        payload: {
          verdict: "allow",
          tier: record.tier,
          state: record.state,
          trustLevel: record.trustLevel,
          supersededEntryIds: toSupersede.map((m) => m.entryId),
          tokenCount: record.tokenCount,
        },
        now,
      });

      return {
        kind: "result",
        value: {
          record,
          eventId,
          replayed: false,
          quarantined: false,
          blockedPromotion: false,
          supersededEntryIds: toSupersede.map((m) => m.entryId),
          quarantineReason: null,
        },
      };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  promoteMemoryEntry(input: PromoteMemoryEntryInput): MemoryMutationResult {
    validateEntityId(input.entryId, "entryId");
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const scopeId = input.scopeId ?? null;
    const maxL1Slots = input.maxL1Slots ?? DEFAULT_MAX_L1_MEMORY_SLOTS;
    const maxL1Tokens = input.maxL1Tokens ?? DEFAULT_MAX_L1_MEMORY_TOKENS;
    const maxSingleL1Tokens = input.maxSingleL1Tokens ?? MAX_SINGLE_L1_MEMORY_TOKENS;
    validateL1Limits(maxL1Slots, maxL1Tokens, maxSingleL1Tokens, input.reservedPrimeBaseTokens);
    const replaceEntryIds = [...new Set(input.replaceEntryIds ?? [])].sort();
    for (const repId of replaceEntryIds) {
      validateEntityId(repId, "replaceEntryId");
    }

    const fingerprint = sha256Hex({
      op: "promoteMemoryEntry",
      projectId: input.projectId,
      scopeId,
      entryId: input.entryId,
      expectedRevision: input.expectedRevision,
      expectedContentHash: input.expectedContentHash ?? null,
      originWhy: input.originWhy ?? null,
      extraAnchors: input.extraAnchors ?? [],
      triggerCond: input.triggerCond ?? null,
      replaceEntryIds,
      allowFromQuarantine: input.allowFromQuarantine ?? false,
      actor: actorFingerprint(input.actor),
    });

    type TxOutcome =
      | { readonly kind: "result"; readonly value: MemoryMutationResult }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TxOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEventWithPayload<MemoryEntryRecord>(
        idempotencyKey,
        fingerprint,
      );
      if (replay) {
        return {
          kind: "result",
          value: {
            record: replay.record,
            eventId: replay.eventId,
            replayed: true,
            quarantined: replay.record.state === "quarantined",
            blockedPromotion: false,
            supersededEntryIds: extractSupersededIdsFromPayload(replay.payloadJson),
            quarantineReason: replay.record.quarantineReason,
          },
        };
      }

      const project = this.#core.requireProject(input.projectId);
      if (scopeId !== null) {
        this.#core.requireScope(input.projectId, scopeId);
      }
      const existing = this.#core.requireMemoryInProject(input.projectId, input.entryId);
      const now = new Date().toISOString();

      // Always scan actor/metadata/candidate inputs BEFORE any audit-writing denial branch (closing R1).
      const candidateOriginWhy = input.originWhy ?? existing.originWhy;
      const candidateTriggerCond = input.triggerCond ?? existing.triggerCond;
      const extraAnchorsJoined = (input.extraAnchors ?? []).join("\n");
      const earlySecrets = scanFieldsForSecrets({
        entryId: existing.entryId,
        title: existing.title,
        body: existing.body,
        originWhy: candidateOriginWhy,
        ...(extraAnchorsJoined ? { extraAnchors: extraAnchorsJoined } : {}),
        triggerCond: candidateTriggerCond,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (earlySecrets.length > 0) {
        this.#core.appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: sanitizeBlockedEntityId(existing.entryId, "blocked_mem"),
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: earlySecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Cannot promote "${existing.entryId}": high-confidence secret detected`,
            { findings: earlySecrets },
          ),
        };
      }

      const effectiveTrust = resolveEffectiveTrustLevel({
        actorType: input.actor.actorType,
        sourceOrigin: input.actor.sourceOrigin,
      });
      if (effectiveTrust !== "L4_HUMAN_VERIFIED") {
        this.#core.appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: sanitizeBlockedEntityId(existing.entryId, "blocked_mem"),
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "LOW_TRUST_L1_PROMOTION_BLOCKED",
            effectiveTrustLevel: effectiveTrust,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "LOW_TRUST_L1_PROMOTION_BLOCKED",
            `Only L4_HUMAN_VERIFIED actors may promote memory entry "${existing.entryId}" to L1_HOT (got ${effectiveTrust})`,
            { entryId: existing.entryId, effectiveTrustLevel: effectiveTrust },
          ),
        };
      }

      if (existing.revision !== input.expectedRevision) {
        throw new RevisionConflictError(
          existing.entryId,
          input.expectedRevision,
          existing.revision,
        );
      }
      if (
        input.expectedContentHash !== undefined &&
        existing.contentHash !== input.expectedContentHash
      ) {
        throw new StoreError(
          "CONTENT_HASH_MISMATCH",
          `Memory entry "${existing.entryId}" content changed since human review (expected=${input.expectedContentHash.slice(0, 12)}, actual=${existing.contentHash.slice(0, 12)})`,
        );
      }
      if (existing.tier === "L1_HOT" && existing.state === "active") {
        throw new StoreError(
          "ALREADY_ACTIVE_L1",
          `Memory entry "${existing.entryId}" is already active in L1_HOT`,
        );
      }
      if (existing.state === "superseded" || existing.state === "archived") {
        throw new StoreError(
          "INVALID_MEMORY_STATE",
          `Cannot promote memory entry "${existing.entryId}" from terminal state "${existing.state}"`,
        );
      }
      if (existing.state === "quarantined" && !input.allowFromQuarantine) {
        this.#core.appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: sanitizeBlockedEntityId(existing.entryId, "blocked_mem"),
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "QUARANTINED_PROMOTION_BLOCKED",
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "MEMORY_TRAP_QUARANTINED",
            `Memory entry "${existing.entryId}" is quarantined (${existing.quarantineReason ?? "unspecified"}); pass allowFromQuarantine=true only after human review`,
            { entryId: existing.entryId, quarantineReason: existing.quarantineReason },
          ),
        };
      }

      const promotedBytes = Buffer.byteLength(
        `${existing.title}\n${existing.body}\n${candidateOriginWhy}\n${extraAnchorsJoined}\n${candidateTriggerCond}`,
        "utf8",
      );
      if (promotedBytes > MAX_MEMORY_BYTES) {
        throw new StoreError(
          "MEMORY_ENTRY_TOO_LARGE",
          `Promoted memory entry exceeds maximum byte size (${promotedBytes} > ${MAX_MEMORY_BYTES} bytes)`,
        );
      }

      const validated = validateL1Provenance({
        originWhy: candidateOriginWhy,
        triggerCond: candidateTriggerCond,
        ...(input.extraAnchors !== undefined ? { extraAnchors: input.extraAnchors } : {}),
      });

      const finalRenderedPromote = `${existing.title} ${existing.body} ${validated.triggerCond} ${validated.originWhy}`;
      const postSecrets = scanFieldsForSecrets({
        originWhy: validated.originWhy,
        triggerCond: validated.triggerCond,
        rendered: finalRenderedPromote,
      });
      if (postSecrets.length > 0) {
        this.#core.appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: sanitizeBlockedEntityId(existing.entryId, "blocked_mem"),
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: postSecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Cannot promote "${existing.entryId}": high-confidence secret detected after normalization`,
            { findings: postSecrets },
          ),
        };
      }

      const poisonFindings = scanFieldsForMemoryPoisoning({
        title: existing.title,
        body: existing.body,
        originWhy: candidateOriginWhy,
        finalOriginWhy: validated.originWhy,
        triggerCond: validated.triggerCond,
        ...(extraAnchorsJoined ? { extraAnchors: extraAnchorsJoined } : {}),
        rendered: finalRenderedPromote,
      });
      if (poisonFindings.length > 0) {
        this.#core.appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: existing.entryId,
          entityRevision: existing.revision,
          eventType: "memory.promotion_denied",
          actor: input.actor,
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "MEMORY_TRAP_DETECTED",
            poisonFindings,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "MEMORY_TRAP_QUARANTINED",
            `Cannot promote "${existing.entryId}": suspected prompt-injection/MemoryTrap pattern remains in entry`,
            { poisonFindings },
          ),
        };
      }

      const tokenCount = estimateBilingualTokens(
        `${existing.title}\n${existing.body}\n${validated.originWhy}\n${validated.triggerCond}`,
      );
      if (tokenCount > maxSingleL1Tokens) {
        throw new StoreError(
          "L1_MEMORY_ENTRY_TOO_LARGE",
          `Single L1_HOT memory entry exceeds ${maxSingleL1Tokens} tokens (estimated=${tokenCount})`,
        );
      }

      for (const repId of replaceEntryIds) {
        if (repId === existing.entryId) {
          throw new StoreError(
            "INVALID_REPLACEMENT_TARGET",
            `Memory entry "${repId}" cannot replace itself`,
          );
        }
      }

      const activeL1 = this.listActiveL1Memories(input.projectId).filter(
        (m) => m.entryId !== existing.entryId,
      );
      const toSupersede = this.#resolveAndCheckL1ActivationBudget({
        project,
        activeL1,
        replaceEntryIds,
        candidate: {
          entryId: existing.entryId,
          category: existing.category,
          title: existing.title,
          body: existing.body,
          triggerCond: validated.triggerCond,
          originWhy: validated.originWhy,
          tokenCount,
        },
        maxL1Slots,
        maxL1Tokens,
        ...(input.reservedPrimeBaseTokens !== undefined
          ? { reservedPrimeBaseTokens: input.reservedPrimeBaseTokens }
          : {}),
        actionLabel: "promoted",
      });

      const nextRevision = existing.revision + 1;
      const anchorsJson = stableJson(validated.anchors);
      const contentHash = computeMemoryEntryContentHash({
        entryId: existing.entryId,
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        scopeId: existing.scopeId,
        tier: "L1_HOT",
        category: existing.category,
        title: existing.title,
        body: existing.body,
        originWhy: validated.originWhy,
        evidenceAnchorsJson: anchorsJson,
        triggerCond: validated.triggerCond,
        trustLevel: "L4_HUMAN_VERIFIED",
        sourceOrigin: input.actor.sourceOrigin,
        state: "active",
        quarantineReason: null,
        supersededByEntryId: null,
        tokenCount,
        revision: nextRevision,
      });

      const promoteUpdate = this.#core.db.run(
        `UPDATE memory_entries
         SET tier = 'L1_HOT',
             origin_why = ?,
             evidence_anchors_json = ?,
             trigger_cond = ?,
             trust_level = 'L4_HUMAN_VERIFIED',
             source_origin = ?,
             state = 'active',
             quarantine_reason = NULL,
             superseded_by_entry_id = NULL,
             token_count = ?,
             revision = ?,
             content_hash = ?,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ? AND revision = ?`,
        [
          validated.originWhy,
          anchorsJson,
          validated.triggerCond,
          input.actor.sourceOrigin,
          tokenCount,
          nextRevision,
          contentHash,
          now,
          existing.entryId,
          existing.projectId,
          existing.revision,
        ],
      );
      if (promoteUpdate.changes !== 1) {
        const latest = this.#core.requireMemoryInProject(input.projectId, existing.entryId);
        throw new RevisionConflictError(latest.entryId, existing.revision, latest.revision);
      }

      for (const oldEntry of toSupersede) {
        this.#supersedeMemoryInTx(oldEntry, existing.entryId, input.actor, now);
      }

      const record = this.#core.requireMemoryInProject(input.projectId, existing.entryId);
      const eventId = this.#core.appendEvent({
        workspaceId: record.workspaceId,
        projectId: record.projectId,
        scopeId: scopeId ?? record.scopeId,
        entityType: "memory",
        entityId: record.entryId,
        entityRevision: record.revision,
        eventType: "memory.promoted",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: existing,
        after: record,
        payload: {
          verdict: "allow",
          fromState: existing.state,
          fromTier: existing.tier,
          supersededEntryIds: toSupersede.map((m) => m.entryId),
        },
        now,
      });

      return {
        kind: "result",
        value: {
          record,
          eventId,
          replayed: false,
          quarantined: false,
          blockedPromotion: false,
          supersededEntryIds: toSupersede.map((m) => m.entryId),
          quarantineReason: null,
        },
      };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  quarantineMemoryEntry(input: QuarantineMemoryEntryInput): MutationResult<MemoryEntryRecord> {
    validateEntityId(input.entryId, "entryId");
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const scopeId = input.scopeId ?? null;
    const reason = input.reason.replace(/\r?\n+/g, " ").trim();
    if (!reason) {
      throw new StoreError("INVALID_QUARANTINE_REASON", "Quarantine reason must not be empty");
    }

    const fingerprint = sha256Hex({
      op: "quarantineMemoryEntry",
      projectId: input.projectId,
      scopeId,
      entryId: input.entryId,
      expectedRevision: input.expectedRevision ?? null,
      expectedContentHash: input.expectedContentHash ?? null,
      reason,
      actor: actorFingerprint(input.actor),
    });

    type QuarantineTxOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<MemoryEntryRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: QuarantineTxOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<MemoryEntryRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return { kind: "result", value: replay };
      }

      const project = this.#core.requireProject(input.projectId);
      if (scopeId !== null) {
        this.#core.requireScope(input.projectId, scopeId);
      }
      const existing = this.#core.requireMemoryInProject(input.projectId, input.entryId);
      const now = new Date().toISOString();

      const quarantineSecrets = scanFieldsForSecrets({
        entryId: existing.entryId,
        reason,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (quarantineSecrets.length > 0) {
        this.#core.appendEvent({
          workspaceId: project.workspaceId,
          projectId: input.projectId,
          scopeId: scopeId ?? existing.scopeId,
          entityType: "memory",
          entityId: sanitizeBlockedEntityId(existing.entryId, "blocked_mem"),
          entityRevision: existing.revision,
          eventType: "memory.write_blocked_secret",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: null,
          after: null,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "SECRET_DETECTED",
            findings: quarantineSecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Quarantine blocked: high-confidence secret detected (${quarantineSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: quarantineSecrets },
          ),
        };
      }

      if (existing.tier === "L1_HOT" && existing.trustLevel === "L4_HUMAN_VERIFIED") {
        const effectiveTrust = resolveEffectiveTrustLevel({
          actorType: input.actor.actorType,
          sourceOrigin: input.actor.sourceOrigin,
        });
        if (effectiveTrust !== "L4_HUMAN_VERIFIED") {
          this.#core.appendEvent({
            workspaceId: project.workspaceId,
            projectId: input.projectId,
            scopeId: scopeId ?? existing.scopeId,
            entityType: "memory",
            entityId: sanitizeBlockedEntityId(existing.entryId, "blocked_mem"),
            entityRevision: existing.revision,
            eventType: "memory.quarantine_denied",
            actor: sanitizeActorForBlockedAudit(input.actor),
            idempotencyKey: null,
            requestFingerprint: null,
            before: existing,
            after: existing,
            payload: {
              blocked: true,
              verdict: "deny",
              reasonCode: "LOW_TRUST_L1_PROMOTION_BLOCKED",
              effectiveTrustLevel: effectiveTrust,
            },
            now,
          });
          return {
            kind: "throw",
            error: new SecurityGateError(
              "LOW_TRUST_L1_PROMOTION_BLOCKED",
              `Only L4_HUMAN_VERIFIED actors may quarantine human-verified L1_HOT rule "${existing.entryId}" (got ${effectiveTrust})`,
              { entryId: existing.entryId, effectiveTrustLevel: effectiveTrust },
            ),
          };
        }
      }

      if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
        throw new RevisionConflictError(
          existing.entryId,
          input.expectedRevision,
          existing.revision,
        );
      }
      if (
        input.expectedContentHash !== undefined &&
        existing.contentHash !== input.expectedContentHash
      ) {
        throw new StoreError(
          "CONTENT_HASH_MISMATCH",
          `Memory entry "${existing.entryId}" content changed since human review (expected=${input.expectedContentHash.slice(0, 12)}, actual=${existing.contentHash.slice(0, 12)})`,
        );
      }
      if (existing.state === "quarantined") {
        throw new StoreError(
          "ALREADY_QUARANTINED",
          `Memory entry "${existing.entryId}" is already quarantined`,
        );
      }

      const nextRevision = existing.revision + 1;
      const anchorsJson = stableJson(existing.evidenceAnchors);
      const contentHash = computeMemoryEntryContentHash({
        entryId: existing.entryId,
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        scopeId: existing.scopeId,
        tier: existing.tier,
        category: existing.category,
        title: existing.title,
        body: existing.body,
        originWhy: existing.originWhy,
        evidenceAnchorsJson: anchorsJson,
        triggerCond: existing.triggerCond,
        trustLevel: existing.trustLevel,
        sourceOrigin: existing.sourceOrigin,
        state: "quarantined",
        quarantineReason: reason,
        supersededByEntryId: existing.supersededByEntryId,
        tokenCount: existing.tokenCount,
        revision: nextRevision,
      });

      const quarantineUpdate = this.#core.db.run(
        `UPDATE memory_entries
         SET state = 'quarantined',
             quarantine_reason = ?,
             revision = ?,
             content_hash = ?,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ? AND revision = ?`,
        [reason, nextRevision, contentHash, now, existing.entryId, existing.projectId, existing.revision],
      );
      if (quarantineUpdate.changes !== 1) {
        const latest = this.#core.requireMemoryInProject(input.projectId, existing.entryId);
        throw new RevisionConflictError(latest.entryId, existing.revision, latest.revision);
      }

      const record = this.#core.requireMemoryInProject(input.projectId, existing.entryId);
      const eventId = this.#core.appendEvent({
        workspaceId: record.workspaceId,
        projectId: record.projectId,
        scopeId: scopeId ?? record.scopeId,
        entityType: "memory",
        entityId: record.entryId,
        entityRevision: record.revision,
        eventType: "memory.quarantined",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: existing,
        after: record,
        payload: {
          verdict: "quarantine",
          previousState: existing.state,
          quarantineReason: reason,
        },
        now,
      });

      return { kind: "result", value: { record, eventId, replayed: false } };
    });

    if (outcome.kind === "throw") {
      throw outcome.error;
    }
    return outcome.value;
  }

  getMemoryEntry(projectId: string, entryId: string): MemoryEntryRecord | undefined {
    const row = this.#core.db.get(
      "SELECT * FROM memory_entries WHERE project_id = ? AND entry_id = ?",
      [projectId, entryId],
    );
    return row ? mapMemoryEntryRow(row) : undefined;
  }

  listMemoryEntries(projectId: string, filter: ListMemoryEntriesFilter = {}): MemoryEntryRecord[] {
    const hasTable = this.#core.db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'",
    );
    if (!hasTable) {
      return [];
    }
    const clauses = ["project_id = ?"];
    const params: string[] = [projectId];
    if (filter.tier) {
      clauses.push("tier = ?");
      params.push(filter.tier);
    }
    if (filter.state) {
      clauses.push("state = ?");
      params.push(filter.state);
    }
    if (filter.category) {
      clauses.push("category = ?");
      params.push(filter.category);
    }
    return this.#core.db
      .all(
        `SELECT * FROM memory_entries WHERE ${clauses.join(" AND ")} ORDER BY category ASC, entry_id ASC`,
        params,
      )
      .map(mapMemoryEntryRow);
  }

  /**
   * Returns strictly project-scoped, active, L4-human-verified L1_HOT memories
   * in deterministic order for Prompt Cache-stable compilation and one-way export.
   * Gracefully returns [] on read-only pre-v4 databases that have not yet run Migration v4.
   */
  listActiveL1Memories(projectId: string): MemoryEntryRecord[] {
    const hasTable = this.#core.db.get<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'",
    );
    if (!hasTable) {
      return [];
    }
    return this.#core.db
      .all(
        `SELECT * FROM memory_entries
         WHERE project_id = ?
           AND tier = 'L1_HOT'
           AND state = 'active'
           AND trust_level = 'L4_HUMAN_VERIFIED'
         ORDER BY category ASC, entry_id ASC`,
        [projectId],
      )
      .map(mapMemoryEntryRow);
  }

  #resolveAndCheckL1ActivationBudget(args: {
    readonly project: ProjectRecord;
    readonly activeL1: readonly MemoryEntryRecord[];
    readonly replaceEntryIds: readonly string[];
    readonly candidate: {
      readonly entryId: string;
      readonly category: MemoryCategory;
      readonly title: string;
      readonly body: string;
      readonly triggerCond: string;
      readonly originWhy: string;
      readonly tokenCount: number;
    };
    readonly maxL1Slots: number;
    readonly maxL1Tokens: number;
    readonly reservedPrimeBaseTokens?: number;
    readonly actionLabel: "new" | "promoted";
  }): MemoryEntryRecord[] {
    const { project, activeL1, replaceEntryIds, candidate, maxL1Slots, maxL1Tokens } = args;
    const activeById = new Map(activeL1.map((m) => [m.entryId, m]));
    const toSupersede: MemoryEntryRecord[] = [];
    for (const repId of replaceEntryIds) {
      const target = activeById.get(repId);
      if (!target) {
        throw new StoreError(
          "INVALID_REPLACEMENT_TARGET",
          `Cannot replace "${repId}": not an active L1_HOT memory entry in project ${project.projectId}`,
        );
      }
      toSupersede.push(target);
    }

    const replaceSet = new Set(replaceEntryIds);
    const kept = activeL1.filter((m) => !replaceSet.has(m.entryId));
    const keptTokens = kept.reduce((sum, m) => sum + m.tokenCount, 0);
    const projectedSlots = kept.length + 1;
    const projectedTokens = keptTokens + candidate.tokenCount;

    if (projectedSlots > maxL1Slots || projectedTokens > maxL1Tokens) {
      if (replaceSet.size === 0) {
        throw new StoreError(
          "L1_ZERO_SUM_REPLACEMENT_REQUIRED",
          `L1_HOT budget reached (current=${activeL1.length}/${maxL1Slots} slots, ${keptTokens}/${maxL1Tokens} tokens; ${args.actionLabel}=${candidate.tokenCount} tokens). Provide replaceEntryIds to perform transactional zero-sum replacement.`,
        );
      }
      throw new StoreError(
        "L1_ZERO_SUM_BUDGET_INSUFFICIENT",
        `Replacing [${replaceEntryIds.join(", ")}] still exceeds L1_HOT limits (projected=${projectedSlots}/${maxL1Slots} slots, ${projectedTokens}/${maxL1Tokens} tokens).`,
      );
    }

    // Couple L1 activation with `project.tokenBudget` so small-budget projects cannot
    // activate L1 rules whose non-droppable static prefix would self-lock `ac prime`.
    const reservedBase = args.reservedPrimeBaseTokens ?? DEFAULT_PRIME_BASE_OVERHEAD_TOKENS;
    const projectedRenderedL1Tokens = estimateProjectedL1RenderedTokens([...kept, candidate]);
    const projectedPrimeMinimalTokens = reservedBase + projectedRenderedL1Tokens;
    if (projectedPrimeMinimalTokens > project.tokenBudget) {
      throw new StoreError(
        "L1_PROJECT_BUDGET_EXCEEDED",
        `Activating L1_HOT entry "${candidate.entryId}" would exceed project token_budget (${projectedPrimeMinimalTokens} > ${project.tokenBudget}; baseStaticReserve=${reservedBase}, projectedL1Rendered=${projectedRenderedL1Tokens}) and lock out "ac prime". Provide replaceEntryIds or raise project token_budget.`,
      );
    }

    return toSupersede;
  }

  #supersedeMemoryInTx(
    oldEntry: MemoryEntryRecord,
    supersededByEntryId: string,
    actor: ActorContext,
    now: string,
  ): void {
    const nextRev = oldEntry.revision + 1;
    const anchorsJson = stableJson(oldEntry.evidenceAnchors);
    const contentHash = computeMemoryEntryContentHash({
      entryId: oldEntry.entryId,
      workspaceId: oldEntry.workspaceId,
      projectId: oldEntry.projectId,
      scopeId: oldEntry.scopeId,
      tier: oldEntry.tier,
      category: oldEntry.category,
      title: oldEntry.title,
      body: oldEntry.body,
      originWhy: oldEntry.originWhy,
      evidenceAnchorsJson: anchorsJson,
      triggerCond: oldEntry.triggerCond,
      trustLevel: oldEntry.trustLevel,
      sourceOrigin: oldEntry.sourceOrigin,
      state: "superseded",
      quarantineReason: oldEntry.quarantineReason,
      supersededByEntryId,
      tokenCount: oldEntry.tokenCount,
      revision: nextRev,
    });

    const supersedeUpdate = this.#core.db.run(
      `UPDATE memory_entries
       SET state = 'superseded',
           superseded_by_entry_id = ?,
           revision = ?,
           content_hash = ?,
           updated_at = ?
       WHERE entry_id = ? AND project_id = ? AND revision = ?`,
      [
        supersededByEntryId,
        nextRev,
        contentHash,
        now,
        oldEntry.entryId,
        oldEntry.projectId,
        oldEntry.revision,
      ],
    );
    if (supersedeUpdate.changes !== 1) {
      const latest = this.#core.requireMemoryInProject(oldEntry.projectId, oldEntry.entryId);
      throw new RevisionConflictError(latest.entryId, oldEntry.revision, latest.revision);
    }

    const updated = this.#core.requireMemoryInProject(oldEntry.projectId, oldEntry.entryId);
    this.#core.appendEvent({
      workspaceId: updated.workspaceId,
      projectId: updated.projectId,
      scopeId: updated.scopeId,
      entityType: "memory",
      entityId: updated.entryId,
      entityRevision: updated.revision,
      eventType: "memory.superseded",
      actor,
      idempotencyKey: null,
      requestFingerprint: null,
      before: oldEntry,
      after: updated,
      payload: { supersededByEntryId },
      now,
    });
  }
}
