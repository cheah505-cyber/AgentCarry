/**
 * High-confidence pre-write secret scanner (AC-007 / absorbs ShiftGate [SG-04] baseline).
 * Never echoes raw matched secret values into errors or audit payloads.
 * Only exact registered example constants or pure single-character dummy fills are exempted
 * (never arbitrary substring exemptions like includes("example"), closing Codex H2).
 */

export interface SecretPatternRule {
  readonly ruleId: string;
  readonly label: string;
  readonly regex: RegExp;
}

export interface SecretFinding {
  readonly ruleId: string;
  readonly label: string;
  readonly field: string;
  /** Length only (never raw secret bytes). */
  readonly matchLength: number;
}

export const SECRET_PATTERNS: readonly SecretPatternRule[] = [
  {
    ruleId: "PRIVATE_KEY_HEADER",
    label: "PEM private key header",
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY-----/g,
  },
  {
    ruleId: "AWS_ACCESS_KEY_ID",
    label: "AWS access key ID",
    regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  {
    ruleId: "GITHUB_TOKEN",
    label: "GitHub personal/OAuth/fine-grained token",
    regex: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{22,})\b/g,
  },
  {
    ruleId: "API_SECRET_KEY",
    label: "API secret key (sk-*)",
    regex: /\bsk-(?:proj-|ant-api\d{2}-|live-|test-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  {
    ruleId: "SLACK_TOKEN",
    label: "Slack token",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  },
  {
    ruleId: "GOOGLE_API_KEY",
    label: "Google API key",
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    ruleId: "NPM_TOKEN",
    label: "npm automation/access token",
    regex: /\bnpm_[A-Za-z0-9]{36}\b/g,
  },
  {
    ruleId: "JWT_TOKEN",
    label: "JSON Web Token",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  },
];

/**
 * Exact full-match AWS/documentation example constants only.
 * Arbitrary substring exemptions (e.g. `ghp_<real>example`) are strictly forbidden.
 */
const KNOWN_SAFE_EXAMPLE_TOKENS = new Set<string>([
  "AKIAIOSFODNN7EXAMPLE",
  "ASIAIOSFODNN7EXAMPLE",
]);

function isObviouslyPlaceholderToken(rawMatch: string, ruleId: string): boolean {
  if (ruleId === "PRIVATE_KEY_HEADER") {
    return false;
  }
  if (KNOWN_SAFE_EXAMPLE_TOKENS.has(rawMatch)) {
    return true;
  }

  // Only allow pure single-character dummy fills after well-known prefix (e.g. sk-xxxxxxxxxxxxxxxxxxxx).
  const body = rawMatch
    .replace(
      /^(?:AKIA|ASIA|gh[pousr]_|github_pat_|sk-(?:proj-|ant-api\d{2}-|live-|test-)?|xox[baprs]-|AIza|npm_)/,
      "",
    )
    .replace(/[-_]/g, "");
  if (body.length >= 8 && /^(.)\1+$/.test(body)) {
    return true;
  }
  return false;
}

export function scanTextForSecrets(text: string, field = "body"): SecretFinding[] {
  if (!text) {
    return [];
  }
  const findings: SecretFinding[] = [];
  const seenRules = new Set<string>();

  for (const rule of SECRET_PATTERNS) {
    const matcher = new RegExp(rule.regex.source, rule.regex.flags);
    let match: RegExpExecArray | null;
    while ((match = matcher.exec(text)) !== null) {
      const matched = match[0];
      if (isObviouslyPlaceholderToken(matched, rule.ruleId)) {
        continue;
      }
      if (!seenRules.has(rule.ruleId)) {
        seenRules.add(rule.ruleId);
        findings.push({
          ruleId: rule.ruleId,
          label: rule.label,
          field,
          matchLength: matched.length,
        });
      }
      break;
    }
  }
  return findings;
}

export function scanFieldsForSecrets(fields: Readonly<Record<string, string>>): SecretFinding[] {
  const findings: SecretFinding[] = [];
  for (const [field, value] of Object.entries(fields)) {
    if (typeof value === "string" && value.length > 0) {
      findings.push(...scanTextForSecrets(value, field));
    }
  }
  return findings;
}

/**
 * Strips ANSI CSI/OSC escape sequences, C0/C1 control characters, Unicode line
 * separators, and bidirectional override/isolate controls so untrusted text
 * cannot forge terminal lines or control output.
 */
export function sanitizeTerminalInline(text: string): string {
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, " ")
    .replace(/\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g, " ")
    .replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\u202a-\u202e\u2066-\u2069\u200e\u200f\u061c]+/g, " ")
    .trim();
}

/**
 * Shared fail-closed error sanitizer used by both CLI and MCP surfaces:
 * scans for high-confidence secrets first (replacing with a fixed fallback),
 * then strips ANSI CSI/OSC and C0/C1/Bidi controls.
 */
export function sanitizeSafeErrorMessage(
  text: string,
  redactedFallback = "Sensitive detail redacted",
): string {
  if (scanFieldsForSecrets({ error: text }).length > 0) {
    return redactedFallback;
  }
  return sanitizeTerminalInline(text);
}
