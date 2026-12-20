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
import {
  captureMemoryAnchorSnapshot,
  type MemoryAnchorSnapshot,
} from "../memory/anchor-snapshot.js";
import { normalizePathGlobs } from "../memory/path-glob.js";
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
  DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS,
  DEFAULT_PRIME_BASE_OVERHEAD_TOKENS,
  MAX_MEMORY_BYTES,
  MAX_SINGLE_L1_MEMORY_TOKENS,
  MAX_SINGLE_SCOPED_L2_MEMORY_TOKENS,
  type ActorContext,
  type ConfirmMemoryEntryInput,
  type CreateMemoryEntryInput,
  type ListMemoryEntriesFilter,
  type SearchMemoryEntriesFilter,
  type MemoryCategory,
  type MemoryEntryRecord,
  type MemoryMutationResult,
  type MemoryState,
  type MemoryTier,
  type MutationResult,
  type ProjectRecord,
  type PromoteMemoryEntryInput,
  type QuarantineMemoryEntryInput,
  type RetireMemoryEntryInput,
  type ReviseMemoryEntryInput,
  type ReviseMemoryEntryResult,
} from "./types.js";

function normalizeReplayedMemoryRecord(record: MemoryEntryRecord): MemoryEntryRecord {
  if (Array.isArray(record.pathGlobs)) {
    return record;
  }
  return { ...record, pathGlobs: [] };
}

function buildAnchorSnapshotForEvent(
  worktreePath: string | undefined,
  anchors: readonly ParsedEvidenceAnchor[],
): MemoryAnchorSnapshot | undefined {
  if (!worktreePath) {
    return undefined;
  }
  try {
    return captureMemoryAnchorSnapshot({ worktreePath, anchors });
  } catch {
    return undefined;
  }
}

function parsePayloadStringArray(payloadJson: string, key: string): string[] {
  try {
    const parsed = JSON.parse(payloadJson) as Record<string, unknown>;
    const value = parsed[key];
    if (Array.isArray(value) && value.every((item) => typeof item === "string")) {
      return [...value];
    }
  } catch {
    // Ignore malformed payloads.
  }
  return [];
}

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
    const pathGlobs = normalizePathGlobs(input.pathGlobs);
    if (pathGlobs.length > 0 && input.tier !== "L2_WARM") {
      throw new StoreError(
        "INVALID_PATH_GLOB_TIER",
        `pathGlobs is only permitted for tier L2_WARM (received tier=${input.tier})`,
      );
    }
    const pathGlobsJson = stableJson(pathGlobs);
    const pathGlobsJoined = pathGlobs.join("\n");

    if (!title) {
      throw new StoreError("INVALID_MEMORY_ENTRY", "Memory entry title must not be empty");
    }
    if (!body) {
      throw new StoreError("INVALID_MEMORY_ENTRY", "Memory entry body must not be empty");
    }
    const extraAnchorsJoined = (input.extraAnchors ?? []).join("\n");
    const sizePayload =
      pathGlobsJoined.length > 0
        ? `${title}\n${body}\n${rawOriginWhy}\n${extraAnchorsJoined}\n${pathGlobsJoined}\n${rawTriggerCond}`
        : `${title}\n${body}\n${rawOriginWhy}\n${extraAnchorsJoined}\n${rawTriggerCond}`;
    const totalBytes = Buffer.byteLength(sizePayload, "utf8");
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
      ...(pathGlobs.length > 0 ? { pathGlobs } : {}),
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
        const normalizedRecord = normalizeReplayedMemoryRecord(replay.record);
        return {
          kind: "result",
          value: {
            record: normalizedRecord,
            eventId: replay.eventId,
            replayed: true,
            quarantined: normalizedRecord.state === "quarantined",
            blockedPromotion: normalizedRecord.state === "quarantined",
            supersededEntryIds: extractSupersededIdsFromPayload(replay.payloadJson),
            quarantineReason: normalizedRecord.quarantineReason,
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
          ...(pathGlobs.length > 0 ? { pathGlobs } : {}),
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
          `${title}\n${body}\n${rawOriginWhy}\n${rawTriggerCond}${pathGlobsJoined ? `\n${pathGlobsJoined}` : ""}`,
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
          ...(pathGlobs.length > 0 ? { pathGlobsJson } : {}),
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
            origin_why, evidence_anchors_json, path_globs_json, trigger_cond, trust_level, source_origin,
            state, quarantine_reason, superseded_by_entry_id, token_count,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quarantined', ?, NULL, ?, 1, ?, ?, ?, ?)`,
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
            pathGlobsJson,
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
          `${title}\n${body}\n${finalOriginWhy}\n${finalTriggerCond}${pathGlobsJoined ? `\n${pathGlobsJoined}` : ""}`,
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
          ...(pathGlobs.length > 0 ? { pathGlobsJson } : {}),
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
            origin_why, evidence_anchors_json, path_globs_json, trigger_cond, trust_level, source_origin,
            state, quarantine_reason, superseded_by_entry_id, token_count,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'quarantined', ?, NULL, ?, 1, ?, ?, ?, ?)`,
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
            pathGlobsJson,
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
        const msg =
          pathGlobs.length > 0
            ? 'Scoped L2_WARM entries always enter "proposed" first; use "ac memory promote <entryId> --replace <oldEntryId> --human-approved-policy" to perform zero-sum replacement.'
            : "replaceEntryIds is only permitted when activating an L1_HOT memory entry";
        throw new StoreError("INVALID_REPLACEMENT_CONTEXT", msg);
      }

      const anchorsJson = stableJson(anchors);
      const anchorSnapshot = buildAnchorSnapshotForEvent(input.worktreePath, anchors);
      const finalTokenCount =
        pathGlobsJoined.length > 0
          ? estimateBilingualTokens(
              `${title}\n${body}\n${finalOriginWhy}\n${finalTriggerCond}\n${pathGlobsJoined}`,
            )
          : tokenCount;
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
        ...(pathGlobs.length > 0 ? { pathGlobsJson } : {}),
        triggerCond: finalTriggerCond,
        trustLevel: gateVerdict.effectiveTrustLevel,
        sourceOrigin: input.actor.sourceOrigin,
        state: targetState,
        quarantineReason: null,
        supersededByEntryId: null,
        tokenCount: finalTokenCount,
        revision: 1,
      });

      this.#core.db.run(
        `INSERT INTO memory_entries (
          entry_id, workspace_id, project_id, scope_id, tier, category, title, body,
          origin_why, evidence_anchors_json, path_globs_json, trigger_cond, trust_level, source_origin,
          state, quarantine_reason, superseded_by_entry_id, token_count,
          revision, schema_version, content_hash, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, 1, ?, ?, ?, ?)`,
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
          pathGlobsJson,
          finalTriggerCond,
          gateVerdict.effectiveTrustLevel,
          input.actor.sourceOrigin,
          targetState,
          finalTokenCount,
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
          ...(anchorSnapshot !== undefined ? { anchorSnapshot } : {}),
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
    const maxScopedL2Slots = input.maxScopedL2Slots ?? DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS;
    const maxSingleScopedL2Tokens =
      input.maxSingleScopedL2Tokens ?? MAX_SINGLE_SCOPED_L2_MEMORY_TOKENS;
    validateL1Limits(maxL1Slots, maxL1Tokens, maxSingleL1Tokens, input.reservedPrimeBaseTokens);
    if (
      !Number.isSafeInteger(maxScopedL2Slots) ||
      maxScopedL2Slots <= 0 ||
      maxScopedL2Slots > DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS ||
      !Number.isSafeInteger(maxSingleScopedL2Tokens) ||
      maxSingleScopedL2Tokens <= 0 ||
      maxSingleScopedL2Tokens > MAX_SINGLE_SCOPED_L2_MEMORY_TOKENS
    ) {
      throw new StoreError(
        "INVALID_L2_LIMITS",
        `Scoped L2 limits must be positive safe integers within hard caps (slots <= ${DEFAULT_MAX_SCOPED_L2_MEMORY_SLOTS}, tokens <= ${MAX_SINGLE_SCOPED_L2_MEMORY_TOKENS})`,
      );
    }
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
        const normalizedRecord = normalizeReplayedMemoryRecord(replay.record);
        return {
          kind: "result",
          value: {
            record: normalizedRecord,
            eventId: replay.eventId,
            replayed: true,
            quarantined: normalizedRecord.state === "quarantined",
            blockedPromotion: false,
            supersededEntryIds: extractSupersededIdsFromPayload(replay.payloadJson),
            quarantineReason: normalizedRecord.quarantineReason,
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
      const existingPathGlobs = normalizePathGlobs(existing.pathGlobs);
      const existingPathGlobsJoined = existingPathGlobs.join("\n");
      const earlySecrets = scanFieldsForSecrets({
        entryId: existing.entryId,
        title: existing.title,
        body: existing.body,
        originWhy: candidateOriginWhy,
        ...(extraAnchorsJoined ? { extraAnchors: extraAnchorsJoined } : {}),
        ...(existingPathGlobsJoined ? { pathGlobs: existingPathGlobsJoined } : {}),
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
      const isScopedL2 = existingPathGlobs.length > 0;
      const targetTier: MemoryTier = isScopedL2 ? "L2_WARM" : "L1_HOT";

      if (!isScopedL2 && existing.tier === "L1_HOT" && existing.state === "active") {
        throw new StoreError(
          "ALREADY_ACTIVE_L1",
          `Memory entry "${existing.entryId}" is already active in L1_HOT`,
        );
      }
      if (
        isScopedL2 &&
        existing.tier === "L2_WARM" &&
        existing.state === "active" &&
        existing.trustLevel === "L4_HUMAN_VERIFIED"
      ) {
        throw new StoreError(
          "ALREADY_ACTIVE_L2",
          `Path-scoped memory entry "${existing.entryId}" is already active and L4-verified in L2_WARM`,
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

      const promotedSizePayload =
        existingPathGlobsJoined.length > 0
          ? `${existing.title}\n${existing.body}\n${candidateOriginWhy}\n${extraAnchorsJoined}\n${existingPathGlobsJoined}\n${candidateTriggerCond}`
          : `${existing.title}\n${existing.body}\n${candidateOriginWhy}\n${extraAnchorsJoined}\n${candidateTriggerCond}`;
      const promotedBytes = Buffer.byteLength(promotedSizePayload, "utf8");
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

      const finalRenderedPromote = `${existing.title} ${existing.body} ${validated.triggerCond} ${validated.originWhy}${existingPathGlobsJoined ? ` ${existingPathGlobsJoined}` : ""}`;
      const postSecrets = scanFieldsForSecrets({
        originWhy: validated.originWhy,
        triggerCond: validated.triggerCond,
        ...(existingPathGlobsJoined ? { pathGlobs: existingPathGlobsJoined } : {}),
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
        ...(existingPathGlobsJoined ? { pathGlobs: existingPathGlobsJoined } : {}),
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

      const anchorSnapshot = buildAnchorSnapshotForEvent(input.worktreePath, validated.anchors);
      const tokenCount = estimateBilingualTokens(
        `${existing.title}\n${existing.body}\n${validated.originWhy}\n${validated.triggerCond}${existingPathGlobsJoined ? `\n${existingPathGlobsJoined}` : ""}`,
      );
      if (isScopedL2) {
        if (tokenCount > maxSingleScopedL2Tokens) {
          throw new StoreError(
            "L2_MEMORY_ENTRY_TOO_LARGE",
            `Single scoped L2_WARM memory entry exceeds ${maxSingleScopedL2Tokens} tokens (estimated=${tokenCount})`,
          );
        }
      } else if (tokenCount > maxSingleL1Tokens) {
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

      let toSupersede: MemoryEntryRecord[];
      if (isScopedL2) {
        const activeScopedL2 = this.listActiveScopedL2Memories(input.projectId).filter(
          (m) => m.entryId !== existing.entryId,
        );
        toSupersede = this.#resolveAndCheckScopedL2ActivationBudget({
          project,
          activeScopedL2,
          replaceEntryIds,
          maxScopedL2Slots,
        });
      } else {
        const activeL1 = this.listActiveL1Memories(input.projectId).filter(
          (m) => m.entryId !== existing.entryId,
        );
        toSupersede = this.#resolveAndCheckL1ActivationBudget({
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
      }

      const nextRevision = existing.revision + 1;
      const anchorsJson = stableJson(validated.anchors);
      const existingPathGlobsJson = stableJson(existingPathGlobs);
      const contentHash = computeMemoryEntryContentHash({
        entryId: existing.entryId,
        workspaceId: existing.workspaceId,
        projectId: existing.projectId,
        scopeId: existing.scopeId,
        tier: targetTier,
        category: existing.category,
        title: existing.title,
        body: existing.body,
        originWhy: validated.originWhy,
        evidenceAnchorsJson: anchorsJson,
        ...(isScopedL2 ? { pathGlobsJson: existingPathGlobsJson } : {}),
        triggerCond: validated.triggerCond,
        trustLevel: "L4_HUMAN_VERIFIED",
        sourceOrigin: input.actor.sourceOrigin,
        state: "active",
        quarantineReason: null,
        supersededByEntryId: null,
        tokenCount,
        revision: nextRevision,
      });

      const nextHumanSeal = isScopedL2 ? `v6-seal-rev-${nextRevision}-active` : null;
      const promoteUpdate = this.#core.db.run(
        `UPDATE memory_entries
         SET tier = ?,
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
             schema_version = ?,
             human_seal = ?,
             content_hash = ?,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ? AND revision = ?`,
        [
          targetTier,
          validated.originWhy,
          anchorsJson,
          validated.triggerCond,
          input.actor.sourceOrigin,
          tokenCount,
          nextRevision,
          SCHEMA_VERSION,
          nextHumanSeal,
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
          ...(anchorSnapshot !== undefined ? { anchorSnapshot } : {}),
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
        return {
          kind: "result",
          value: {
            ...replay,
            record: normalizeReplayedMemoryRecord(replay.record),
          },
        };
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

      if (existing.trustLevel === "L4_HUMAN_VERIFIED") {
        const effectiveTrust = resolveEffectiveTrustLevel({
          actorType: input.actor.actorType,
          sourceOrigin: input.actor.sourceOrigin,
        });
        if (effectiveTrust !== "L4_HUMAN_VERIFIED") {
          const reasonCode =
            existing.tier === "L1_HOT"
              ? "LOW_TRUST_L1_PROMOTION_BLOCKED"
              : "LOW_TRUST_L4_QUARANTINE_BLOCKED";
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
              reasonCode,
              effectiveTrustLevel: effectiveTrust,
            },
            now,
          });
          return {
            kind: "throw",
            error: new SecurityGateError(
              reasonCode,
              `Only L4_HUMAN_VERIFIED actors may quarantine human-verified ${existing.tier} rule "${existing.entryId}" (got ${effectiveTrust})`,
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
      if (existing.state === "archived" || existing.state === "superseded") {
        throw new StoreError(
          "INVALID_MEMORY_STATE",
          `Cannot quarantine memory entry "${existing.entryId}" from terminal state "${existing.state}"`,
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
      const normalizedExistingGlobs =
        existing.pathGlobs.length > 0 ? normalizePathGlobs(existing.pathGlobs) : [];
      const existingGlobsJson =
        normalizedExistingGlobs.length > 0 ? stableJson(normalizedExistingGlobs) : undefined;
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
        ...(existingGlobsJson !== undefined ? { pathGlobsJson: existingGlobsJson } : {}),
        triggerCond: existing.triggerCond,
        trustLevel: existing.trustLevel,
        sourceOrigin: existing.sourceOrigin,
        state: "quarantined",
        quarantineReason: reason,
        supersededByEntryId: existing.supersededByEntryId,
        tokenCount: existing.tokenCount,
        revision: nextRevision,
      });

      const nextQuarantineSeal =
        normalizedExistingGlobs.length > 0 ? `v6-seal-rev-${nextRevision}-quarantined` : null;
      const quarantineUpdate = this.#core.db.run(
        `UPDATE memory_entries
         SET state = 'quarantined',
             quarantine_reason = ?,
             revision = ?,
             schema_version = ?,
             human_seal = ?,
             content_hash = ?,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ? AND revision = ?`,
        [
          reason,
          nextRevision,
          SCHEMA_VERSION,
          nextQuarantineSeal,
          contentHash,
          now,
          existing.entryId,
          existing.projectId,
          existing.revision,
        ],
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

  confirmMemoryEntry(input: ConfirmMemoryEntryInput): MutationResult<MemoryEntryRecord> {
    validateEntityId(input.entryId, "entryId");
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const scopeId = input.scopeId ?? null;
    const note = (input.note ?? "").replace(/\r?\n+/g, " ").trim();
    const fingerprint = sha256Hex({
      op: "confirmMemoryEntry",
      projectId: input.projectId,
      scopeId,
      entryId: input.entryId,
      expectedRevision: input.expectedRevision,
      expectedContentHash: input.expectedContentHash ?? null,
      note,
      actor: actorFingerprint(input.actor),
    });

    type TxOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<MemoryEntryRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TxOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<MemoryEntryRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return {
          kind: "result",
          value: { ...replay, record: normalizeReplayedMemoryRecord(replay.record) },
        };
      }

      const project = this.#core.requireProject(input.projectId);
      if (scopeId !== null) {
        this.#core.requireScope(input.projectId, scopeId);
      }
      const existing = this.#core.requireMemoryInProject(input.projectId, input.entryId);
      const now = new Date().toISOString();

      const earlySecrets = scanFieldsForSecrets({
        entryId: existing.entryId,
        title: existing.title,
        body: existing.body,
        originWhy: existing.originWhy,
        triggerCond: existing.triggerCond,
        ...(note ? { note } : {}),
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
            findings: earlySecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Cannot confirm "${existing.entryId}": high-confidence secret detected`,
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
          eventType: "memory.review_denied",
          actor: sanitizeActorForBlockedAudit(input.actor),
          idempotencyKey: null,
          requestFingerprint: null,
          before: existing,
          after: existing,
          payload: {
            blocked: true,
            verdict: "deny",
            reasonCode: "LOW_TRUST_REVIEW_BLOCKED",
            effectiveTrustLevel: effectiveTrust,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "LOW_TRUST_REVIEW_BLOCKED",
            `Only L4_HUMAN_VERIFIED actors may confirm memory entry "${existing.entryId}" (got ${effectiveTrust})`,
            { entryId: existing.entryId, effectiveTrustLevel: effectiveTrust },
          ),
        };
      }
      if (existing.revision !== input.expectedRevision) {
        throw new RevisionConflictError(existing.entryId, input.expectedRevision, existing.revision);
      }
      if (input.expectedContentHash !== undefined && existing.contentHash !== input.expectedContentHash) {
        throw new StoreError(
          "CONTENT_HASH_MISMATCH",
          `Memory entry "${existing.entryId}" content changed since human review (expected=${input.expectedContentHash.slice(0, 12)}, actual=${existing.contentHash.slice(0, 12)})`,
        );
      }
      if (existing.state !== "active") {
        throw new StoreError(
          "INVALID_MEMORY_STATE",
          `Cannot confirm memory entry "${existing.entryId}" in state "${existing.state}"; only active entries can be confirmed`,
        );
      }

      const nextRevision = existing.revision + 1;
      const anchorsJson = stableJson(existing.evidenceAnchors);
      const normalizedGlobs =
        existing.pathGlobs.length > 0 ? normalizePathGlobs(existing.pathGlobs) : [];
      const globsJson = normalizedGlobs.length > 0 ? stableJson(normalizedGlobs) : undefined;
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
        ...(globsJson !== undefined ? { pathGlobsJson: globsJson } : {}),
        triggerCond: existing.triggerCond,
        trustLevel: existing.trustLevel,
        sourceOrigin: existing.sourceOrigin,
        state: existing.state,
        quarantineReason: existing.quarantineReason,
        supersededByEntryId: existing.supersededByEntryId,
        tokenCount: existing.tokenCount,
        revision: nextRevision,
      });
      const nextSeal =
        normalizedGlobs.length > 0 ? `v6-seal-rev-${nextRevision}-${existing.state}` : null;
      const reviewUpdate = this.#core.db.run(
        `UPDATE memory_entries
         SET revision = ?,
             schema_version = ?,
             human_seal = ?,
             content_hash = ?,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ? AND revision = ?`,
        [
          nextRevision,
          SCHEMA_VERSION,
          nextSeal,
          contentHash,
          now,
          existing.entryId,
          existing.projectId,
          existing.revision,
        ],
      );
      if (reviewUpdate.changes !== 1) {
        const latest = this.#core.requireMemoryInProject(input.projectId, existing.entryId);
        throw new RevisionConflictError(latest.entryId, existing.revision, latest.revision);
      }

      const record = this.#core.requireMemoryInProject(input.projectId, existing.entryId);
      const anchorSnapshot = buildAnchorSnapshotForEvent(input.worktreePath, existing.evidenceAnchors);
      const eventId = this.#core.appendEvent({
        workspaceId: record.workspaceId,
        projectId: record.projectId,
        scopeId: scopeId ?? record.scopeId,
        entityType: "memory",
        entityId: record.entryId,
        entityRevision: record.revision,
        eventType: "memory.reviewed",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: existing,
        after: record,
        payload: {
          verdict: "allow",
          previousRevision: existing.revision,
          reviewedAnchors: existing.evidenceAnchors.map((anchor) => anchor.raw),
          ...(note ? { note } : {}),
          ...(anchorSnapshot !== undefined ? { anchorSnapshot } : {}),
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

  retireMemoryEntry(input: RetireMemoryEntryInput): MutationResult<MemoryEntryRecord> {
    validateEntityId(input.entryId, "entryId");
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const scopeId = input.scopeId ?? null;
    const reason = input.reason.replace(/\r?\n+/g, " ").trim();
    if (!reason) {
      throw new StoreError("INVALID_RETIRE_REASON", "Retire reason must not be empty");
    }
    const fingerprint = sha256Hex({
      op: "retireMemoryEntry",
      projectId: input.projectId,
      scopeId,
      entryId: input.entryId,
      expectedRevision: input.expectedRevision ?? null,
      expectedContentHash: input.expectedContentHash ?? null,
      reason,
      actor: actorFingerprint(input.actor),
    });

    type TxOutcome =
      | { readonly kind: "result"; readonly value: MutationResult<MemoryEntryRecord> }
      | { readonly kind: "throw"; readonly error: Error };

    const outcome: TxOutcome = this.#core.db.transaction(() => {
      const replay = this.#core.findIdempotentEvent<MemoryEntryRecord>(idempotencyKey, fingerprint);
      if (replay) {
        return {
          kind: "result",
          value: { ...replay, record: normalizeReplayedMemoryRecord(replay.record) },
        };
      }

      const project = this.#core.requireProject(input.projectId);
      if (scopeId !== null) {
        this.#core.requireScope(input.projectId, scopeId);
      }
      const existing = this.#core.requireMemoryInProject(input.projectId, input.entryId);
      const now = new Date().toISOString();

      const retireSecrets = scanFieldsForSecrets({
        entryId: existing.entryId,
        reason,
        actorId: input.actor.actorId,
        sourceOrigin: input.actor.sourceOrigin,
        ...(idempotencyKey ? { idempotencyKey } : {}),
      });
      if (retireSecrets.length > 0) {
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
            findings: retireSecrets,
          },
          now,
        });
        return {
          kind: "throw",
          error: new SecurityGateError(
            "SECRET_DETECTED",
            `Retire blocked: high-confidence secret detected (${retireSecrets.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
            { findings: retireSecrets },
          ),
        };
      }

      if (existing.trustLevel === "L4_HUMAN_VERIFIED") {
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
            eventType: "memory.retire_denied",
            actor: sanitizeActorForBlockedAudit(input.actor),
            idempotencyKey: null,
            requestFingerprint: null,
            before: existing,
            after: existing,
            payload: {
              blocked: true,
              verdict: "deny",
              reasonCode: "LOW_TRUST_L4_RETIRE_BLOCKED",
              effectiveTrustLevel: effectiveTrust,
            },
            now,
          });
          return {
            kind: "throw",
            error: new SecurityGateError(
              "LOW_TRUST_L4_RETIRE_BLOCKED",
              `Only L4_HUMAN_VERIFIED actors may retire human-verified ${existing.tier} rule "${existing.entryId}" (got ${effectiveTrust})`,
              { entryId: existing.entryId, effectiveTrustLevel: effectiveTrust },
            ),
          };
        }
      }
      if (existing.state === "archived") {
        throw new StoreError(
          "ALREADY_ARCHIVED",
          `Memory entry "${existing.entryId}" is already archived`,
        );
      }
      if (existing.state === "superseded") {
        throw new StoreError(
          "INVALID_MEMORY_STATE",
          `Cannot retire memory entry "${existing.entryId}" from terminal state "superseded"`,
        );
      }
      if (input.expectedRevision !== undefined && existing.revision !== input.expectedRevision) {
        throw new RevisionConflictError(existing.entryId, input.expectedRevision, existing.revision);
      }
      if (input.expectedContentHash !== undefined && existing.contentHash !== input.expectedContentHash) {
        throw new StoreError(
          "CONTENT_HASH_MISMATCH",
          `Memory entry "${existing.entryId}" content changed since human review (expected=${input.expectedContentHash.slice(0, 12)}, actual=${existing.contentHash.slice(0, 12)})`,
        );
      }

      const nextRevision = existing.revision + 1;
      const anchorsJson = stableJson(existing.evidenceAnchors);
      const normalizedGlobs =
        existing.pathGlobs.length > 0 ? normalizePathGlobs(existing.pathGlobs) : [];
      const globsJson = normalizedGlobs.length > 0 ? stableJson(normalizedGlobs) : undefined;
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
        ...(globsJson !== undefined ? { pathGlobsJson: globsJson } : {}),
        triggerCond: existing.triggerCond,
        trustLevel: existing.trustLevel,
        sourceOrigin: existing.sourceOrigin,
        state: "archived",
        quarantineReason: existing.quarantineReason,
        supersededByEntryId: existing.supersededByEntryId,
        tokenCount: existing.tokenCount,
        revision: nextRevision,
      });
      const nextSeal =
        normalizedGlobs.length > 0 ? `v6-seal-rev-${nextRevision}-archived` : null;
      const retireUpdate = this.#core.db.run(
        `UPDATE memory_entries
         SET state = 'archived',
             revision = ?,
             schema_version = ?,
             human_seal = ?,
             content_hash = ?,
             updated_at = ?
         WHERE entry_id = ? AND project_id = ? AND revision = ?`,
        [
          nextRevision,
          SCHEMA_VERSION,
          nextSeal,
          contentHash,
          now,
          existing.entryId,
          existing.projectId,
          existing.revision,
        ],
      );
      if (retireUpdate.changes !== 1) {
        const latest = this.#core.requireMemoryInProject(input.projectId, existing.entryId);
        throw new RevisionConflictError(latest.entryId, existing.revision, latest.revision);
      }

      const record = this.#core.requireMemoryInProject(input.projectId, existing.entryId);
      const anchorSnapshot = buildAnchorSnapshotForEvent(input.worktreePath, existing.evidenceAnchors);
      const eventId = this.#core.appendEvent({
        workspaceId: record.workspaceId,
        projectId: record.projectId,
        scopeId: scopeId ?? record.scopeId,
        entityType: "memory",
        entityId: record.entryId,
        entityRevision: record.revision,
        eventType: "memory.retired",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: existing,
        after: record,
        payload: {
          verdict: "allow",
          reason,
          previousState: existing.state,
          previousTier: existing.tier,
          previousRevision: existing.revision,
          ...(anchorSnapshot !== undefined ? { anchorSnapshot } : {}),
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

  reviseMemoryEntry(input: ReviseMemoryEntryInput): ReviseMemoryEntryResult {
    validateEntityId(input.entryId, "entryId");
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    const scopeId = input.scopeId ?? null;
    const fingerprint = sha256Hex({
      op: "reviseMemoryEntry",
      projectId: input.projectId,
      scopeId,
      entryId: input.entryId,
      expectedRevision: input.expectedRevision,
      expectedContentHash: input.expectedContentHash ?? null,
      title: input.title ?? null,
      body: input.body ?? null,
      originWhy: input.originWhy ?? null,
      extraAnchors: input.extraAnchors ?? null,
      triggerCond: input.triggerCond ?? null,
      category: input.category ?? null,
      pathGlobs: input.pathGlobs ?? null,
      activateReplacement: input.activateReplacement,
      actor: actorFingerprint(input.actor),
    });

    const outcome = this.#core.db.transaction((): ReviseMemoryEntryResult => {
      const replay = this.#core.findIdempotentEventWithPayload<MemoryEntryRecord>(
        idempotencyKey,
        fingerprint,
      );
      if (replay) {
        const normalizedRecord = normalizeReplayedMemoryRecord(replay.record);
        let revisedFromEntryId = input.entryId;
        let supersededOldEntry = false;
        try {
          const payload = JSON.parse(replay.payloadJson) as {
            revisedFromEntryId?: unknown;
            supersededOldEntry?: unknown;
          };
          if (typeof payload.revisedFromEntryId === "string") {
            revisedFromEntryId = payload.revisedFromEntryId;
          }
          supersededOldEntry = payload.supersededOldEntry === true;
        } catch {
          // Keep defaults for malformed payload.
        }
        return {
          record: normalizedRecord,
          eventId: replay.eventId,
          replayed: true,
          quarantined: normalizedRecord.state === "quarantined",
          blockedPromotion: false,
          supersededEntryIds: parsePayloadStringArray(replay.payloadJson, "supersededEntryIds"),
          quarantineReason: normalizedRecord.quarantineReason,
          revisedFromEntryId,
          supersededOldEntry,
        };
      }

      const project = this.#core.requireProject(input.projectId);
      if (scopeId !== null) {
        this.#core.requireScope(input.projectId, scopeId);
      }
      const existing = this.#core.requireMemoryInProject(input.projectId, input.entryId);
      const now = new Date().toISOString();

      if (existing.revision !== input.expectedRevision) {
        throw new RevisionConflictError(existing.entryId, input.expectedRevision, existing.revision);
      }
      if (input.expectedContentHash !== undefined && existing.contentHash !== input.expectedContentHash) {
        throw new StoreError(
          "CONTENT_HASH_MISMATCH",
          `Memory entry "${existing.entryId}" content changed since review (expected=${input.expectedContentHash.slice(0, 12)}, actual=${existing.contentHash.slice(0, 12)})`,
        );
      }
      if (existing.state !== "active" && existing.state !== "proposed") {
        throw new StoreError(
          "INVALID_MEMORY_STATE",
          `Cannot revise memory entry "${existing.entryId}" from state "${existing.state}"`,
        );
      }

      const newTitle =
        input.title !== undefined ? input.title.replace(/\r?\n+/g, " ").trim() : existing.title;
      const newBody = input.body !== undefined ? input.body.replace(/\r\n/g, "\n").trim() : existing.body;
      const effectiveOriginWhy =
        input.originWhy !== undefined
          ? input.originWhy.replace(/\r?\n+/g, " ").trim()
          : existing.originWhy;
      const effectiveTriggerCond =
        input.triggerCond !== undefined
          ? input.triggerCond.replace(/\r?\n+/g, " ").trim()
          : existing.triggerCond;
      if (!newTitle) {
        throw new StoreError("INVALID_MEMORY_ENTRY", "Memory entry title must not be empty");
      }
      if (!newBody) {
        throw new StoreError("INVALID_MEMORY_ENTRY", "Memory entry body must not be empty");
      }
      const newPathGlobs = normalizePathGlobs(
        input.pathGlobs !== undefined ? input.pathGlobs : existing.pathGlobs,
      );
      if (existing.pathGlobs.length > 0 && newPathGlobs.length === 0) {
        throw new StoreError(
          "INVALID_REVISION_SCOPE",
          "Path-scoped L2 revision cannot clear pathGlobs; retire the entry and add a new rule instead",
        );
      }
      if (existing.pathGlobs.length === 0 && newPathGlobs.length > 0) {
        throw new StoreError(
          "INVALID_REVISION_SCOPE",
          "Cannot convert a non-scoped memory entry into a path-scoped L2 rule during revision",
        );
      }

      let effectiveExtraAnchors: readonly string[] | undefined;
      if (input.extraAnchors !== undefined) {
        effectiveExtraAnchors = input.extraAnchors;
      } else if (input.originWhy === undefined) {
        effectiveExtraAnchors = existing.evidenceAnchors.map((anchor) => anchor.raw);
      }

      const existingAnchorRaws = existing.evidenceAnchors.map((anchor) => anchor.raw).sort();
      const providedAnchorRaws =
        input.extraAnchors !== undefined ? [...input.extraAnchors].sort() : existingAnchorRaws;
      const changed =
        newTitle !== existing.title ||
        newBody !== existing.body ||
        effectiveOriginWhy !== existing.originWhy ||
        effectiveTriggerCond !== existing.triggerCond ||
        (input.category !== undefined && input.category !== existing.category) ||
        stableJson(newPathGlobs) !== stableJson([...existing.pathGlobs]) ||
        stableJson(providedAnchorRaws) !== stableJson(existingAnchorRaws);
      if (!changed) {
        throw new StoreError(
          "NO_REVISION_CHANGES",
          `ac memory revise "${existing.entryId}" requires at least one changed field`,
        );
      }

      if (input.activateReplacement) {
        const effectiveTrust = resolveEffectiveTrustLevel({
          actorType: input.actor.actorType,
          sourceOrigin: input.actor.sourceOrigin,
        });
        if (effectiveTrust !== "L4_HUMAN_VERIFIED") {
          throw new SecurityGateError(
            "LOW_TRUST_REVISION_REPLACEMENT_BLOCKED",
            `Only L4_HUMAN_VERIFIED actors may atomically replace memory entry "${existing.entryId}" during revision (got ${effectiveTrust})`,
            { entryId: existing.entryId, effectiveTrustLevel: effectiveTrust },
          );
        }
      }

      const createKey = idempotencyKey ? `${idempotencyKey}:create` : undefined;
      const promoteKey = idempotencyKey ? `${idempotencyKey}:promote` : undefined;
      const replaceViaCreate =
        input.activateReplacement &&
        existing.state === "active" &&
        existing.tier === "L1_HOT" &&
        newPathGlobs.length === 0;
      const replaceViaPromote =
        input.activateReplacement && existing.state === "active" && existing.pathGlobs.length > 0;

      const createResult = this.createMemoryEntry({
        ...(existing.scopeId !== null ? { scopeId: existing.scopeId } : scopeId !== null ? { scopeId } : {}),
        projectId: input.projectId,
        tier: existing.tier,
        category: input.category ?? existing.category,
        title: newTitle,
        body: newBody,
        originWhy: effectiveOriginWhy,
        ...(effectiveExtraAnchors !== undefined ? { extraAnchors: effectiveExtraAnchors } : {}),
        ...(newPathGlobs.length > 0 ? { pathGlobs: newPathGlobs } : {}),
        triggerCond: effectiveTriggerCond,
        proposeOnly: !input.activateReplacement,
        ...(replaceViaCreate ? { replaceEntryIds: [existing.entryId] } : {}),
        ...(input.maxL1Slots !== undefined ? { maxL1Slots: input.maxL1Slots } : {}),
        ...(input.maxL1Tokens !== undefined ? { maxL1Tokens: input.maxL1Tokens } : {}),
        ...(input.maxSingleL1Tokens !== undefined
          ? { maxSingleL1Tokens: input.maxSingleL1Tokens }
          : {}),
        ...(input.reservedPrimeBaseTokens !== undefined
          ? { reservedPrimeBaseTokens: input.reservedPrimeBaseTokens }
          : {}),
        ...(input.worktreePath !== undefined ? { worktreePath: input.worktreePath } : {}),
        actor: input.actor,
        ...(createKey !== undefined ? { idempotencyKey: createKey } : {}),
      });
      if (createResult.quarantined) {
        throw new SecurityGateError(
          "MEMORY_TRAP_QUARANTINED",
          `Revision candidate for "${existing.entryId}" was rejected by the memory write gate: ${createResult.quarantineReason ?? "security gate"}`,
          { entryId: existing.entryId },
        );
      }

      let finalRecord = createResult.record;
      if (input.activateReplacement && finalRecord.state !== "active") {
        const promoted = this.promoteMemoryEntry({
          ...(existing.scopeId !== null ? { scopeId: existing.scopeId } : scopeId !== null ? { scopeId } : {}),
          projectId: input.projectId,
          entryId: finalRecord.entryId,
          expectedRevision: finalRecord.revision,
          expectedContentHash: finalRecord.contentHash,
          extraAnchors: finalRecord.evidenceAnchors.map((anchor) => anchor.raw),
          ...(replaceViaPromote ? { replaceEntryIds: [existing.entryId] } : {}),
          ...(input.maxL1Slots !== undefined ? { maxL1Slots: input.maxL1Slots } : {}),
          ...(input.maxL1Tokens !== undefined ? { maxL1Tokens: input.maxL1Tokens } : {}),
          ...(input.maxSingleL1Tokens !== undefined
            ? { maxSingleL1Tokens: input.maxSingleL1Tokens }
            : {}),
          ...(input.maxScopedL2Slots !== undefined
            ? { maxScopedL2Slots: input.maxScopedL2Slots }
            : {}),
          ...(input.maxSingleScopedL2Tokens !== undefined
            ? { maxSingleScopedL2Tokens: input.maxSingleScopedL2Tokens }
            : {}),
          ...(input.reservedPrimeBaseTokens !== undefined
            ? { reservedPrimeBaseTokens: input.reservedPrimeBaseTokens }
            : {}),
          ...(input.worktreePath !== undefined ? { worktreePath: input.worktreePath } : {}),
          actor: input.actor,
          ...(promoteKey !== undefined ? { idempotencyKey: promoteKey } : {}),
        });
        finalRecord = promoted.record;
      }

      let supersededOldEntry = false;
      if (input.activateReplacement) {
        if (!replaceViaCreate && !replaceViaPromote) {
          this.#supersedeMemoryInTx(existing, finalRecord.entryId, input.actor, now);
          supersededOldEntry = true;
        } else {
          supersededOldEntry = true;
        }
      } else if (existing.state === "proposed") {
        this.#supersedeMemoryInTx(existing, finalRecord.entryId, input.actor, now);
        supersededOldEntry = true;
      }

      const record = this.#core.requireMemoryInProject(input.projectId, finalRecord.entryId);
      const eventId = this.#core.appendEvent({
        workspaceId: record.workspaceId,
        projectId: record.projectId,
        scopeId: scopeId ?? record.scopeId,
        entityType: "memory",
        entityId: record.entryId,
        entityRevision: record.revision,
        eventType: "memory.revised",
        actor: input.actor,
        idempotencyKey,
        requestFingerprint: idempotencyKey ? fingerprint : null,
        before: existing,
        after: record,
        payload: {
          verdict: "allow",
          revisedFromEntryId: existing.entryId,
          activateReplacement: input.activateReplacement,
          supersededOldEntry,
          supersededEntryIds: supersededOldEntry ? [existing.entryId] : [],
          proposedOnly: !input.activateReplacement,
        },
        now,
      });

      return {
        record,
        eventId,
        replayed: false,
        quarantined: false,
        blockedPromotion: false,
        supersededEntryIds: supersededOldEntry ? [existing.entryId] : [],
        quarantineReason: null,
        revisedFromEntryId: existing.entryId,
        supersededOldEntry,
      };
    });

    return outcome;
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

  searchMemoryEntries(projectId: string, filter: SearchMemoryEntriesFilter): MemoryEntryRecord[] {
    if (
      typeof filter.query !== "string" ||
      filter.query.includes("\0") ||
      !filter.query.trim() ||
      [...filter.query].length > 256
    ) {
      throw new StoreError(
        "INVALID_MEMORY_ENTRY",
        "Search query must contain 1..256 non-NUL Unicode characters",
      );
    }
    const limit = filter.limit ?? 20;
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new StoreError("INVALID_MEMORY_ENTRY", "Search limit must be an integer in 1..100");
    }
    if (!this.#core.db.get("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'memory_entries'")) {
      return [];
    }
    const pattern = `%${filter.query.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_")}%`;
    const clauses = [
      "project_id = ?",
      "(title LIKE ? ESCAPE '\\' OR body LIKE ? ESCAPE '\\' OR origin_why LIKE ? ESCAPE '\\' OR trigger_cond LIKE ? ESCAPE '\\')",
    ];
    const params: (string | number)[] = [projectId, pattern, pattern, pattern, pattern];
    if (filter.state !== undefined) {
      clauses.push("state = ?");
      params.push(filter.state);
    } else {
      clauses.push("state IN ('active', 'superseded')");
    }
    if (filter.tier !== undefined) {
      clauses.push("tier = ?");
      params.push(filter.tier);
    }
    if (filter.category !== undefined) {
      clauses.push("category = ?");
      params.push(filter.category);
    }
    params.push(limit);
    return this.#core.db.all(
      `SELECT * FROM memory_entries WHERE ${clauses.join(" AND ")}
       ORDER BY CASE state WHEN 'active' THEN 0 WHEN 'superseded' THEN 1 ELSE 2 END, tier, category, entry_id LIMIT ?`,
      params,
    ).map(mapMemoryEntryRow);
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
      .map(mapMemoryEntryRow)
      .filter((entry) => entry.pathGlobs.length === 0);
  }

  /**
   * Returns strictly project-scoped, active, L4-human-verified L2_WARM memories
   * that carry non-empty pathGlobs. Safe on read-only v5 databases without `path_globs_json`.
   */
  listActiveScopedL2Memories(projectId: string): MemoryEntryRecord[] {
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
           AND tier = 'L2_WARM'
           AND state = 'active'
           AND trust_level = 'L4_HUMAN_VERIFIED'
         ORDER BY category ASC, entry_id ASC`,
        [projectId],
      )
      .map(mapMemoryEntryRow)
      .filter((entry) => entry.pathGlobs.length > 0);
  }

  #resolveAndCheckScopedL2ActivationBudget(args: {
    readonly project: ProjectRecord;
    readonly activeScopedL2: readonly MemoryEntryRecord[];
    readonly replaceEntryIds: readonly string[];
    readonly maxScopedL2Slots: number;
  }): MemoryEntryRecord[] {
    const { project, activeScopedL2, replaceEntryIds, maxScopedL2Slots } = args;
    const activeById = new Map(activeScopedL2.map((m) => [m.entryId, m]));
    const toSupersede: MemoryEntryRecord[] = [];
    for (const repId of replaceEntryIds) {
      const target = activeById.get(repId);
      if (!target) {
        throw new StoreError(
          "INVALID_REPLACEMENT_TARGET",
          `Cannot replace "${repId}": not an active L4-verified path-scoped L2_WARM entry in project ${project.projectId}`,
        );
      }
      toSupersede.push(target);
    }

    const replaceSet = new Set(replaceEntryIds);
    const kept = activeScopedL2.filter((m) => !replaceSet.has(m.entryId));
    const projectedSlots = kept.length + 1;
    if (projectedSlots > maxScopedL2Slots) {
      if (replaceSet.size === 0) {
        throw new StoreError(
          "L2_ZERO_SUM_REPLACEMENT_REQUIRED",
          `Scoped L2_WARM budget reached (current=${activeScopedL2.length}/${maxScopedL2Slots} slots). Provide replaceEntryIds to perform transactional zero-sum replacement.`,
        );
      }
      throw new StoreError(
        "L2_ZERO_SUM_BUDGET_INSUFFICIENT",
        `Replacing [${replaceEntryIds.join(", ")}] still exceeds scoped L2_WARM slot limit (${projectedSlots}/${maxScopedL2Slots}).`,
      );
    }
    return toSupersede;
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
    const normalizedOldGlobs =
      oldEntry.pathGlobs.length > 0 ? normalizePathGlobs(oldEntry.pathGlobs) : [];
    const oldGlobsJson =
      normalizedOldGlobs.length > 0 ? stableJson(normalizedOldGlobs) : undefined;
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
      ...(oldGlobsJson !== undefined ? { pathGlobsJson: oldGlobsJson } : {}),
      triggerCond: oldEntry.triggerCond,
      trustLevel: oldEntry.trustLevel,
      sourceOrigin: oldEntry.sourceOrigin,
      state: "superseded",
      quarantineReason: oldEntry.quarantineReason,
      supersededByEntryId,
      tokenCount: oldEntry.tokenCount,
      revision: nextRev,
    });

    const nextSupersedeSeal =
      normalizedOldGlobs.length > 0 ? `v6-seal-rev-${nextRev}-superseded` : null;
    const supersedeUpdate = this.#core.db.run(
      `UPDATE memory_entries
       SET state = 'superseded',
           superseded_by_entry_id = ?,
           revision = ?,
           schema_version = ?,
           human_seal = ?,
           content_hash = ?,
           updated_at = ?
       WHERE entry_id = ? AND project_id = ? AND revision = ?`,
      [
        supersededByEntryId,
        nextRev,
        SCHEMA_VERSION,
        nextSupersedeSeal,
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
