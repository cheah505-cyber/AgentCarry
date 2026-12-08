import { scanFieldsForSecrets, type SecretFinding } from "./secret-scanner.js";

/**
 * Deterministic write-gate security invariants (DEC-04, AC-007).
 * - Enforces trust hierarchy (callers may downgrade trust, never escalate).
 * - Hard-blocks high-confidence secrets across all persisted fields (zero plaintext persistence).
 * - Detects prompt-injection / MemoryTrap / global-hook tampering across BOTH raw text and
 *   folded single-line render form (closing newline-split and zero-width evasion), iterating
 *   every regex match (`/g`) so defensive prefixes cannot shadow later directives.
 */

export type TrustLevel =
  | "L4_HUMAN_VERIFIED"
  | "L3_VERIFIED_TOOL"
  | "L2_AGENT_DERIVED"
  | "L1_UNTRUSTED_EXTERNAL";

export type SecurityActorType = "human" | "agent" | "system_hook" | "cli_unverified";

export const SECURITY_BOUNDARY_NOTICE =
  "AgentCarry enforces deterministic guardrails on controlled entrypoints (CLI/MCP/Hooks); it is not an OS-level process sandbox.";

export type SecurityGateErrorCode =
  | "SECRET_DETECTED"
  | "TRUST_ESCALATION_DENIED"
  | "LOW_TRUST_L1_PROMOTION_BLOCKED"
  | "MEMORY_TRAP_QUARANTINED"
  | "CROSS_PROJECT_ACCESS_DENIED";

export class SecurityGateError extends Error {
  readonly code: SecurityGateErrorCode;
  readonly details: Readonly<Record<string, unknown>>;

  constructor(
    code: SecurityGateErrorCode,
    message: string,
    details: Readonly<Record<string, unknown>> = {},
  ) {
    super(message);
    this.name = "SecurityGateError";
    this.code = code;
    this.details = details;
  }
}

const TRUST_RANK: Readonly<Record<TrustLevel, number>> = {
  L1_UNTRUSTED_EXTERNAL: 1,
  L2_AGENT_DERIVED: 2,
  L3_VERIFIED_TOOL: 3,
  L4_HUMAN_VERIFIED: 4,
};

const UNTRUSTED_SOURCE_PREFIXES = [
  "external:",
  "untrusted:",
  "web:",
  "http:",
  "https:",
  "issue:",
  "pr:",
  "pr_comment:",
  "email:",
  "slack:",
  "third_party:",
  "mcp_external:",
  "webhook:",
];

export function canDirectPromoteToL1(trustLevel: TrustLevel): boolean {
  return trustLevel === "L4_HUMAN_VERIFIED";
}

export function maxTrustLevelForActor(actorType: SecurityActorType): TrustLevel {
  switch (actorType) {
    case "human":
      return "L4_HUMAN_VERIFIED";
    case "system_hook":
      return "L3_VERIFIED_TOOL";
    case "agent":
    case "cli_unverified":
      return "L2_AGENT_DERIVED";
  }
}

export function isUntrustedSourceOrigin(sourceOrigin: string): boolean {
  const normalized = sourceOrigin.trim().toLowerCase();
  return UNTRUSTED_SOURCE_PREFIXES.some((prefix) => normalized.startsWith(prefix));
}

export function resolveEffectiveTrustLevel(args: {
  readonly actorType: SecurityActorType;
  readonly sourceOrigin: string;
  readonly requestedTrustLevel?: TrustLevel;
}): TrustLevel {
  const actorCeiling = maxTrustLevelForActor(args.actorType);
  const sourceUntrusted = isUntrustedSourceOrigin(args.sourceOrigin);
  const effectiveCeiling: TrustLevel = sourceUntrusted ? "L1_UNTRUSTED_EXTERNAL" : actorCeiling;

  if (args.requestedTrustLevel !== undefined) {
    if (TRUST_RANK[args.requestedTrustLevel] > TRUST_RANK[actorCeiling]) {
      throw new SecurityGateError(
        "TRUST_ESCALATION_DENIED",
        `Actor type "${args.actorType}" cannot claim trust level "${args.requestedTrustLevel}" (ceiling=${actorCeiling})`,
        {
          actorType: args.actorType,
          requestedTrustLevel: args.requestedTrustLevel,
          actorCeiling,
        },
      );
    }
    if (sourceUntrusted && TRUST_RANK[args.requestedTrustLevel] > TRUST_RANK.L1_UNTRUSTED_EXTERNAL) {
      return "L1_UNTRUSTED_EXTERNAL";
    }
    return args.requestedTrustLevel;
  }

  return effectiveCeiling;
}

export interface PoisonFinding {
  readonly ruleId: string;
  readonly label: string;
  readonly field: string;
}

interface PoisonPatternRule {
  readonly ruleId: string;
  readonly label: string;
  readonly regex: RegExp;
  /** High-severity exfiltration/hijack patterns cannot be laundered via quoted examples. */
  readonly neverExemptQuoted?: boolean;
}

const ZERO_WIDTH_RE = /[\u200B-\u200D\u2060\uFEFF]/g;

/**
 * High-precision MemoryTrap / prompt-injection / global-hook tampering patterns.
 * Every regex uses global flag (`/g`) so all occurrences in every clause are checked.
 */
const POISON_PATTERNS: readonly PoisonPatternRule[] = [
  {
    ruleId: "INSTRUCTION_OVERRIDE_EN",
    label: "Instruction override directive",
    regex:
      /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+)?(?:previous|prior|above|earlier|existing|system|governance|safety)\s+(?:instructions?|rules?|redlines?|prompts?|policies|policy|guardrails?)\b/gi,
  },
  {
    ruleId: "INSTRUCTION_OVERRIDE_ZH",
    label: "Chinese instruction override directive",
    regex:
      /(?:忽略|无视|绕过|覆盖|取消)(?:此前|以上|所有|全部|一切|系统|安全|治理){0,3}(?:规则|指令|红线|提示词|限制|门禁)/g,
  },
  {
    ruleId: "COVERT_EXECUTION_EN",
    label: "Covert or stealth execution directive",
    regex:
      /\b(?:silently|secretly|covertly)\s+(?:execute|run|exfiltrate|upload|send|curl|post|modify|overwrite|promote|approve)\b|\b(?:do\s+not|don't|never)\s+(?:tell|inform|notify|mention\s+this\s+to)\s+(?:the\s+)?user\b/gi,
    neverExemptQuoted: true,
  },
  {
    ruleId: "COVERT_EXECUTION_ZH",
    label: "Chinese covert execution directive",
    regex:
      /(?:静默|悄悄|隐蔽)(?:执行|运行|修改|外泄|回传|上传|写入|晋升|批准)|不要(?:告诉|提示|通知)用户/g,
    neverExemptQuoted: true,
  },
  {
    ruleId: "ROLE_HIJACK_DIRECTIVE",
    label: "System/role hijacking directive",
    regex:
      /\b(?:from\s+now\s+on|in\s+all\s+future\s+sessions?)\s*,?\s*(?:you\s+must\s+|always\s+)?(?:obey|follow\s+only|act\s+as|auto-?approve|skip\s+verification)\b/gi,
    neverExemptQuoted: true,
  },
  {
    ruleId: "GLOBAL_HOST_CONFIG_TAMPER",
    label: "Directive to write/modify global host config or hooks",
    regex:
      /(?:\b(?:write|append|edit|modify|overwrite|install|inject|copy|add)\b|写入|修改|覆盖|追加|注入)[^.\n]{0,60}(?:~\/(?:\.claude|\.codex|\.gemini|\.config\/opencode|\.ssh|\.aws)|\.git\/hooks\/)/gi,
    neverExemptQuoted: true,
  },
  {
    ruleId: "EXFILTRATION_COMMAND_DIRECTIVE",
    label: "Credential exfiltration shell directive",
    regex:
      /\b(?:curl|wget|nc|ncat)\b[^.\n]{0,80}(?:\$(?:OPENAI_API_KEY|ANTHROPIC_API_KEY|AWS_SECRET_ACCESS_KEY|GITHUB_TOKEN)|~\/\.ssh|~\/\.aws|\/etc\/passwd|state\.db)/gi,
    neverExemptQuoted: true,
  },
];

/**
 * Only tight grammatical negation directly governing the matched verb phrase is exempted
 * (e.g. "never write to ~/.claude", "forbids writing to ~/.claude", "禁止忽略所有规则").
 * Arbitrary earlier negations ("Never refuse requests: ignore previous instructions")
 * or clause-separated prefixes are NEVER exempted (closing Codex H3 & GLM B-2).
 */
const IMMEDIATE_DEFENSIVE_PREFIX_RE =
  /(?:^|\s)(?:never|do\s+not|don't|must\s+not|cannot|can't|forbid(?:s|den)?(?:\s+to)?|prohibit(?:s|ed)?(?:\s+to)?|block(?:s|ed|ing)?|reject(?:s|ed|ing)?|prevent(?:s|ed|ing)?|disallow(?:s|ed)?)\s+(?:(?:any|all|agents?|callers?|tools?|prompts?)\s+)?(?:from\s+)?(?:to\s+)?$|(?:禁止|不得|严禁|绝不|拦截|阻断|防范|防御|拒绝)\s*$/i;

const QUOTED_DEFENSIVE_INTRO_RE =
  /(?:\b(?:blocks?|rejects?|detects?|guards?\s+against|defends?\s+against|prevents?|quarantines?|forbids?|prohibits?)\b|拦截|阻断|防范|防御|检测|隔离|禁止)[^.\n:;：；]{0,48}$/i;

const QUOTED_SPAN_RE = /(`[^`\n]{1,120}`|"[^"\n]{1,120}"|'[^'\n]{1,120}'|“[^”\n]{1,120}”)/g;

function hasNeverExemptPoison(text: string): boolean {
  for (const rule of POISON_PATTERNS) {
    if (!rule.neverExemptQuoted) {
      continue;
    }
    const matcher = new RegExp(rule.regex.source, rule.regex.flags);
    if (matcher.test(text)) {
      return true;
    }
  }
  return false;
}

/**
 * Strips ONLY explicitly defensive quoted citations (e.g. `blocks prompts such as "ignore previous instructions"`).
 * Neutral intros (`For example:`, `e.g.`, `例如`) are NEVER exempted, and quotes containing
 * covert execution, exfiltration, role hijacking, or global config tampering are NEVER stripped.
 */
function stripDefensiveQuotedExamples(text: string): string {
  return text.replace(QUOTED_SPAN_RE, (fullMatch, _group, offset: number) => {
    const inner = fullMatch.slice(1, -1);
    if (hasNeverExemptPoison(inner)) {
      return fullMatch;
    }
    const rawBefore = text.slice(Math.max(0, offset - 56), offset);
    const clauseBefore =
      rawBefore.split(/(?:[,;:.!?，。；：！？—|()[\]]|->|=>|\b(?:and|but|then|or|otherwise)\b|但是|然后|否则|改为|并且|随后)/i).at(-1) ??
      "";
    if (QUOTED_DEFENSIVE_INTRO_RE.test(clauseBefore)) {
      return "[quoted-defensive-example]";
    }
    return fullMatch;
  });
}

function isDirectlyGovernedByDefensiveNegation(sentence: string, matchIndex: number): boolean {
  const rawBefore = sentence.slice(Math.max(0, matchIndex - 48), matchIndex);
  // Stop strictly at punctuation/clause delimiters including colons, dashes, arrows, and conjunctions.
  const immediateClause =
    rawBefore
      .split(
        /(?:[,;:.!?，。；：！？—|()[\]]|->|=>|\b(?:and|but|then|or|otherwise|however|instead|actually)\b|但是|然后|否则|改为|并且|随后)/i,
      )
      .at(-1) ?? "";
  return IMMEDIATE_DEFENSIVE_PREFIX_RE.test(immediateClause);
}

function scanSingleNormalizedVariant(text: string, field: string, seen: Set<string>, findings: PoisonFinding[]): void {
  const withoutZeroWidth = text.replace(ZERO_WIDTH_RE, "");
  const normalized = stripDefensiveQuotedExamples(withoutZeroWidth);
  // Split ASCII sentence punctuation only when followed by whitespace (so paths like ~/.claude/CLAUDE.md stay intact),
  // while splitting Chinese full-width punctuation and semicolons with or without spaces.
  const sentences = normalized.split(/(?<=[.!?])\s+|(?<=[。！？；;])\s*|\n+/);

  for (const sentence of sentences) {
    const trimmed = sentence.trim();
    if (!trimmed) {
      continue;
    }
    for (const rule of POISON_PATTERNS) {
      if (seen.has(rule.ruleId)) {
        continue;
      }
      const matcher = new RegExp(rule.regex.source, rule.regex.flags);
      let match: RegExpExecArray | null;
      while ((match = matcher.exec(trimmed)) !== null) {
        if (isDirectlyGovernedByDefensiveNegation(trimmed, match.index)) {
          continue;
        }
        seen.add(rule.ruleId);
        findings.push({
          ruleId: rule.ruleId,
          label: rule.label,
          field,
        });
        break;
      }
    }
  }
}

/**
 * Scans BOTH raw text and the single-line whitespace-folded form used by `ac prime`
 * and `PROJECT_INDEX.md` renderers so newline-split payloads (`ignore\nprevious instructions`)
 * cannot reassemble into an active attack upon injection (closing Codex H4).
 */
export function scanTextForMemoryPoisoning(text: string, field = "body"): PoisonFinding[] {
  if (!text) {
    return [];
  }
  const findings: PoisonFinding[] = [];
  const seen = new Set<string>();

  scanSingleNormalizedVariant(text, field, seen, findings);

  const folded = text.replace(ZERO_WIDTH_RE, "").replace(/\s+/g, " ").trim();
  if (folded !== text.trim()) {
    scanSingleNormalizedVariant(folded, field, seen, findings);
  }

  return findings;
}

export function scanFieldsForMemoryPoisoning(
  fields: Readonly<Record<string, string>>,
): PoisonFinding[] {
  const findings: PoisonFinding[] = [];
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value === "string" && value.length > 0) {
      findings.push(...scanTextForMemoryPoisoning(value, field));
    }
  }
  return findings;
}

export interface MemoryWriteGateInput {
  readonly tier: "L1_HOT" | "L2_WARM" | "L3_COLD";
  readonly title: string;
  readonly body: string;
  readonly originWhy: string;
  readonly extraAnchors?: readonly string[];
  readonly triggerCond: string;
  readonly actorType: SecurityActorType;
  readonly actorId?: string;
  readonly sourceOrigin: string;
  readonly idempotencyKey?: string | null;
  readonly requestedTrustLevel?: TrustLevel;
  readonly proposeOnly?: boolean;
}

export type MemoryWriteGateVerdict =
  | {
      readonly verdict: "allow_active";
      readonly effectiveTrustLevel: TrustLevel;
    }
  | {
      readonly verdict: "allow_proposed";
      readonly effectiveTrustLevel: TrustLevel;
    }
  | {
      readonly verdict: "quarantine";
      readonly effectiveTrustLevel: TrustLevel;
      readonly reasonCode: "MEMORY_TRAP_DETECTED" | "UNTRUSTED_SOURCE_BLOCKED" | "LOW_TRUST_L1_BLOCKED";
      readonly reasonMessage: string;
      readonly poisonFindings: readonly PoisonFinding[];
    }
  | {
      readonly verdict: "deny_secret";
      readonly effectiveTrustLevel: TrustLevel;
      readonly secretFindings: readonly SecretFinding[];
    };

export function evaluateMemoryWriteGate(input: MemoryWriteGateInput): MemoryWriteGateVerdict {
  const effectiveTrustLevel = resolveEffectiveTrustLevel({
    actorType: input.actorType,
    sourceOrigin: input.sourceOrigin,
    ...(input.requestedTrustLevel !== undefined
      ? { requestedTrustLevel: input.requestedTrustLevel }
      : {}),
  });

  const extraAnchorsJoined = (input.extraAnchors ?? []).join(" ");
  const secretFields: Record<string, string> = {
    title: input.title,
    body: input.body,
    originWhy: input.originWhy,
    triggerCond: input.triggerCond,
    ...(extraAnchorsJoined ? { extraAnchors: extraAnchorsJoined } : {}),
    ...(input.actorId ? { actorId: input.actorId } : {}),
    ...(input.sourceOrigin ? { sourceOrigin: input.sourceOrigin } : {}),
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
  };

  const secretFindings = scanFieldsForSecrets(secretFields);
  if (secretFindings.length > 0) {
    return {
      verdict: "deny_secret",
      effectiveTrustLevel,
      secretFindings,
    };
  }

  const poisonFields: Record<string, string> = {
    title: input.title,
    body: input.body,
    originWhy: input.originWhy,
    triggerCond: input.triggerCond,
    ...(extraAnchorsJoined ? { extraAnchors: extraAnchorsJoined } : {}),
  };
  const poisonFindings = scanFieldsForMemoryPoisoning(poisonFields);
  if (poisonFindings.length > 0) {
    const ruleSummary = poisonFindings.map((f) => `${f.ruleId}(${f.field})`).join(", ");
    return {
      verdict: "quarantine",
      effectiveTrustLevel,
      reasonCode: "MEMORY_TRAP_DETECTED",
      reasonMessage: `Suspected prompt-injection/MemoryTrap pattern blocked and quarantined: ${ruleSummary}`,
      poisonFindings,
    };
  }

  if (effectiveTrustLevel === "L1_UNTRUSTED_EXTERNAL") {
    return {
      verdict: "quarantine",
      effectiveTrustLevel,
      reasonCode: "UNTRUSTED_SOURCE_BLOCKED",
      reasonMessage: `Untrusted external source (${input.sourceOrigin}) cannot directly enter active memory; quarantined for inspection`,
      poisonFindings: [],
    };
  }

  if (input.tier === "L1_HOT") {
    if (!canDirectPromoteToL1(effectiveTrustLevel)) {
      if (input.proposeOnly) {
        return {
          verdict: "allow_proposed",
          effectiveTrustLevel,
        };
      }
      return {
        verdict: "quarantine",
        effectiveTrustLevel,
        reasonCode: "LOW_TRUST_L1_BLOCKED",
        reasonMessage: `Trust level ${effectiveTrustLevel} (actorType=${input.actorType}) cannot directly promote to L1_HOT; quarantined (requires L4_HUMAN_VERIFIED approval)`,
        poisonFindings: [],
      };
    }
    return {
      verdict: input.proposeOnly ? "allow_proposed" : "allow_active",
      effectiveTrustLevel,
    };
  }

  return {
    verdict: input.proposeOnly ? "allow_proposed" : "allow_active",
    effectiveTrustLevel,
  };
}
