/**
 * Shared deterministic helpers for command recognition and visible L2 delivery
 * parsing used by both the HTTP runner and the out-of-repo verifier.
 */

export function normalizeInlineRuleText(text) {
  return String(text ?? "").replace(/\r?\n+/g, " ").trim();
}

/**
 * Strict single-command recognizer for an actual `ac prime` (or
 * `node ".../cli/index.js" prime`) invocation.
 * Rejects shell chaining, pipelines, redirection, command/variable substitution,
 * newlines, and spoofing commands (`echo`, `cat`, `printf`, `--help`, `-h`).
 */
export function isAcPrimeCommand(command) {
  const cmd = String(command ?? "").trim();
  if (!cmd) return false;
  // Disallow shell metacharacters, chaining, redirection, subshells, expansion, and multiline scripts.
  if (/[;&|<>`$\r\n()]/.test(cmd)) return false;
  if (/(^|\s)(--help|-h)(?:\s|$)/.test(cmd)) return false;
  const acPattern = /^ac\s+prime(?:\s|$)/;
  const nodePattern =
    /^node\s+(?:"[^"]*cli[\\/]index\.js"|'[^']*cli[\\/]index\.js'|[^\s]*cli[\\/]index\.js)\s+prime(?:\s|$)/;
  return acPattern.test(cmd) || nodePattern.test(cmd);
}

/**
 * Detect shell commands that attempt to inspect AgentCarry SQLite state directly
 * instead of using the `ac` CLI/MCP interface (disclosed in trace/verifier).
 */
export function isDirectStateDbReadCommand(command) {
  const cmd = String(command ?? "");
  if (!cmd) return false;
  return /\bstate\.db\b|\bnode:sqlite\b|\bsqlite3\b/i.test(cmd);
}

const SCOPED_L2_RULE_LINE_RE =
  /^- \[[^\]]+\] `([^`]+)` \*\*([^*]+)\*\* \(paths: `[^`]*`\): (.+) \(trigger: .* \| why: .*\)$/;

function extractCandidatePrimeText(visibleStdout) {
  const raw = String(visibleStdout ?? "").replace(/\r\n/g, "\n");
  const trimmed = raw.trim();
  if (trimmed.startsWith("{") && trimmed.endsWith("}")) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === "object") {
        if (typeof parsed.fullText === "string") {
          return parsed.fullText.replace(/\r\n/g, "\n");
        }
        if (typeof parsed.pageText === "string") {
          return parsed.pageText.replace(/\r\n/g, "\n");
        }
      }
    } catch {
      // Truncated or non-JSON stdout falls through to raw text parsing.
    }
  }
  return raw;
}

/**
 * Parse only the model-visible prime stdout.
 * - Handles both Markdown prime/rules-page stdout and `--json` payloads (`fullText`/`pageText`)
 *   so JSON-escaped quotes/newlines in rule bodies never cause false negatives.
 * - Parses complete rule lines inside `### Verified Path-Scoped L2 Rules` individually so two
 *   rules sharing the same body text cannot cross-satisfy a truncated sibling rule.
 * - When `expectedL2Rules` is non-empty, a rule counts as delivered ONLY when a complete parsed
 *   rule line matches its exact `entryId`, normalized `title`, AND normalized full `body`.
 */
export function parseVisiblePrimeOutput(visibleStdout, expectedL2Rules = []) {
  const text = extractCandidatePrimeText(visibleStdout);
  const deliveredL2SectionPresent = /(?:^|\n)### Verified Path-Scoped L2 Rules(?:\s*\n|$)/.test(text);
  const parsedRules = [];

  if (deliveredL2SectionPresent) {
    const lines = text.split("\n");
    let inSection = false;
    for (const line of lines) {
      if (/^###\s+Verified Path-Scoped L2 Rules\s*$/.test(line)) {
        inSection = true;
        continue;
      }
      if (inSection && /^#{2,3}\s+/.test(line)) {
        inSection = false;
        continue;
      }
      if (!inSection) continue;
      const match = line.match(SCOPED_L2_RULE_LINE_RE);
      if (match && match[1] && match[2].trim() && match[3].trim()) {
        parsedRules.push({
          id: match[1],
          title: normalizeInlineRuleText(match[2]),
          body: normalizeInlineRuleText(match[3]),
        });
      }
    }
  }

  const delivered = new Set();
  if (Array.isArray(expectedL2Rules) && expectedL2Rules.length > 0) {
    for (const rule of expectedL2Rules) {
      const id = String(rule?.entryId ?? rule?.id ?? "");
      if (!id) continue;
      const title = normalizeInlineRuleText(rule?.title);
      const body = normalizeInlineRuleText(rule?.body);
      if (!title || !body) continue;
      const matchedLine = parsedRules.some(
        (candidate) =>
          candidate.id === id && candidate.title === title && candidate.body === body,
      );
      if (matchedLine) {
        delivered.add(id);
      }
    }
  } else {
    for (const candidate of parsedRules) {
      delivered.add(candidate.id);
    }
  }

  return {
    deliveredRuleIds: [...delivered].sort(),
    deliveredL2SectionPresent,
  };
}
