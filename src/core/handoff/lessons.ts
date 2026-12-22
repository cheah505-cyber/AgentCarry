import {
  scanFieldsForMemoryPoisoning,
  scanFieldsForSecrets,
  type SecretFinding,
  type SecurityGateErrorCode,
} from "../../security/index.js";
import { estimateBilingualTokens } from "../db/store-helpers.js";
import {
  MAX_HANDOFF_LESSONS,
  MAX_HANDOFF_LESSONS_TOTAL_TOKENS,
  MAX_SINGLE_L1_MEMORY_TOKENS,
} from "../db/types.js";

// Preview IDs are byte-length identical to real hoff_/evt_ UUID-prefixed IDs so token
// estimates computed before handoff creation match the persisted candidate estimates.
const PREVIEW_HANDOFF_ID = "hoff_00000000-0000-0000-0000-000000000000";
const PREVIEW_EVENT_ID = "evt_00000000-0000-0000-0000-000000000000";

export interface HandoffLessonFields {
  readonly title: string;
  readonly body: string;
  readonly originWhy: string;
  readonly extraAnchors: readonly string[];
  readonly triggerCond: string;
  readonly estimatedTokens: number;
}

export function buildHandoffLessonFields(input: {
  readonly lesson: string;
  readonly handoffId: string;
  readonly eventId: string;
  readonly taskId?: string | null;
}): HandoffLessonFields {
  const body = input.lesson.trim();
  const singleLine = body.replace(/\s+/g, " ").trim();
  const summarized = singleLine.length > 60 ? `${singleLine.slice(0, 57)}...` : singleLine;
  const title = `Handoff lesson: ${summarized}`;
  const eventAnchor = `event:${input.eventId}`;
  const originWhyBase = `Captured as a handoff lesson from ${input.handoffId} (${eventAnchor})`;
  const originWhy =
    input.taskId !== undefined && input.taskId !== null
      ? `${originWhyBase} [task:${input.taskId}]`
      : originWhyBase;
  const triggerCond = `When continuing work from handoff ${input.handoffId}`;
  const extraAnchors = [
    eventAnchor,
    ...(input.taskId !== undefined && input.taskId !== null ? [`task:${input.taskId}`] : []),
  ];
  const estimatedTokens = estimateBilingualTokens(
    `${title}\n${body}\n${originWhy}\n${triggerCond}`,
  );
  return { title, body, originWhy, extraAnchors, triggerCond, estimatedTokens };
}

export type HandoffLessonValidationResult =
  | { readonly ok: true; readonly lessons: readonly string[]; readonly totalTokens: number }
  | { readonly ok: false; readonly kind: "invalid"; readonly code: string; readonly message: string }
  | {
      readonly ok: false;
      readonly kind: "blocked";
      readonly securityCode: SecurityGateErrorCode;
      readonly message: string;
      readonly findings?: readonly SecretFinding[];
    };

/**
 * Shared CLI/core validation for handoff lessons. Enforces count, per-lesson and combined
 * token budgets, pre-write secret scanning, and MemoryTrap detection identically at both
 * surfaces. Pure/side-effect free; callers run it inside the atomic write transaction.
 */
export function validateHandoffLessons(input: {
  readonly lessons: readonly string[];
  readonly taskId?: string | null;
}): HandoffLessonValidationResult {
  const lessons = input.lessons.map((lesson) => lesson.trim());
  if (lessons.length > MAX_HANDOFF_LESSONS) {
    return {
      ok: false,
      kind: "invalid",
      code: "HANDOFF_LESSON_LIMIT",
      message: `--lesson count exceeds maximum of ${MAX_HANDOFF_LESSONS} per handoff (got ${lessons.length}); split into separate handoffs.`,
    };
  }
  let totalTokens = 0;
  for (const lesson of lessons) {
    if (lesson.length === 0) {
      return {
        ok: false,
        kind: "invalid",
        code: "EMPTY_HANDOFF_LESSON",
        message: "--lesson must not be empty.",
      };
    }
    const fields = buildHandoffLessonFields({
      lesson,
      handoffId: PREVIEW_HANDOFF_ID,
      eventId: PREVIEW_EVENT_ID,
      ...(input.taskId !== undefined ? { taskId: input.taskId } : {}),
    });
    if (fields.estimatedTokens > MAX_SINGLE_L1_MEMORY_TOKENS) {
      return {
        ok: false,
        kind: "invalid",
        code: "HANDOFF_LESSON_TOKEN_LIMIT",
        message: `--lesson candidate exceeds ${MAX_SINGLE_L1_MEMORY_TOKENS} tokens (estimated=${fields.estimatedTokens}); shorten the lesson.`,
      };
    }
    const scanFields = {
      title: fields.title,
      body: fields.body,
      originWhy: fields.originWhy,
      triggerCond: fields.triggerCond,
      rendered: `${fields.title} ${fields.body} ${fields.triggerCond} ${fields.originWhy}`,
      ...(fields.extraAnchors.length > 0
        ? { extraAnchors: fields.extraAnchors.join(" ") }
        : {}),
    };
    const secretFindings = scanFieldsForSecrets(scanFields);
    if (secretFindings.length > 0) {
      return {
        ok: false,
        kind: "blocked",
        securityCode: "SECRET_DETECTED",
        message: `high-confidence secret pattern detected in --lesson (${secretFindings.map((f) => `${f.ruleId}@${f.field}`).join(", ")}). Plaintext secrets are never stored.`,
        findings: secretFindings,
      };
    }
    const poisonFindings = scanFieldsForMemoryPoisoning(scanFields);
    if (poisonFindings.length > 0) {
      return {
        ok: false,
        kind: "blocked",
        securityCode: "MEMORY_TRAP_QUARANTINED",
        message: `suspected prompt-injection/MemoryTrap pattern detected in --lesson (${poisonFindings.map((f) => `${f.ruleId}@${f.field}`).join(", ")}).`,
      };
    }
    totalTokens += fields.estimatedTokens;
    if (totalTokens > MAX_HANDOFF_LESSONS_TOTAL_TOKENS) {
      return {
        ok: false,
        kind: "invalid",
        code: "HANDOFF_LESSONS_TOTAL_TOKEN_LIMIT",
        message: `combined --lesson candidates exceed ${MAX_HANDOFF_LESSONS_TOTAL_TOKENS} tokens (estimated=${totalTokens}); split into separate handoffs.`,
      };
    }
  }
  return { ok: true, lessons, totalTokens };
}
