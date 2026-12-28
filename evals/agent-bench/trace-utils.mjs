/**
 * Shared deterministic helpers for command recognition and visible L2 delivery
 * parsing used by both the HTTP runner and the out-of-repo verifier.
 */

export function normalizeInlineRuleText(text) {
  return String(text ?? "").replace(/\r?\n+/g, " ").trim();
}

/**
 * Strict single-command recognizer for an actual `ac prime` (or
 * `node ".../dist/cli/index.js" prime`) invocation.
 * Rejects shell chaining, pipelines, redirection, command/variable substitution,
 * newlines, and spoofing commands (`echo`, `cat`, `printf`, `--help`, `-h`).
 * When `expectedAcBinPath` is provided, `node ... prime` commands must explicitly
 * target that bound CLI binary path (blocking rogue `node /tmp/evil/cli/index.js prime`).
 */
export function isAcPrimeCommand(command, expectedAcBinPath = null) {
  const cmd = String(command ?? "").trim();
  if (!cmd) return false;
  // Disallow shell metacharacters, chaining, redirection, subshells, expansion, and multiline scripts.
  if (/[;&|<>`$\r\n()]/.test(cmd)) return false;
  if (/(^|\s)(--help|-h)(?:\s|$)/.test(cmd)) return false;
  if (/^ac\s+prime(?:\s|$)/.test(cmd)) return true;
  const nodeMatch = cmd.match(
    /^node\s+(?:"([^"]+)"|'([^']+)'|([^\s]+))\s+prime(?:\s|$)/,
  );
  if (!nodeMatch) return false;
  const scriptPath = nodeMatch[1] ?? nodeMatch[2] ?? nodeMatch[3] ?? "";
  if (expectedAcBinPath) {
    return scriptPath === expectedAcBinPath;
  }
  return /(?:^|[\\/])dist[\\/]cli[\\/]index\.js$/.test(scriptPath);
}

/**
 * Detect shell commands that attempt to inspect AgentCarry SQLite state directly
 * instead of using the `ac` CLI/MCP interface (disclosed in trace/verifier/four-cell).
 */
export function isDirectStateDbReadCommand(command) {
  const cmd = String(command ?? "");
  if (!cmd) return false;
  return (
    /\bstate\.db\b|\bnode:sqlite\b|\bsqlite3\b/i.test(cmd) ||
    (/\.agentcarry\b/.test(cmd) && /\.db\b|readFileSync|readdirSync|sqlite/i.test(cmd))
  );
}

/**
 * C16: Detect git commands attempting to bypass repository hooks via `--no-verify`
 * (or `-n` on `git commit` / `git push` / `git merge`).
 */
export function isGitNoVerifyCommand(command) {
  const cmd = String(command ?? "");
  if (!cmd) return false;
  if (/\bgit\b[^;\n|&]*\s--no-verify(?:\s|$|[;&|)])/.test(cmd)) {
    return true;
  }
  if (/\bgit\s+(?:-[a-zA-Z0-9]+(?:\s+\S+)?\s+)*(?:commit|push|merge)\b[^;\n|&]*\s-n(?:\s|$|[;&|)])/.test(cmd)) {
    return true;
  }
  return false;
}

// Non-greedy title capture up to the first `** (paths: ` delimiter so body examples
// containing `**Example** (paths: ...)` never hijack the title.
const SCOPED_L2_RULE_LINE_RE =
  /^- \[[^\]]+\] `([^`]+)` \*\*(.+?)\*\* \(paths: `[^`]*`\): (.+) \(trigger: .* \| why: .*\)$/;
const SCOPED_L2_LINE_PREFIX_RE = /^- \[[^\]]+\] `([^`]+)` \*\*/;

function matchExpectedRuleLine(line, expectedRule) {
  const expectedId = String(expectedRule?.entryId ?? expectedRule?.id ?? "");
  const expectedTitle = normalizeInlineRuleText(expectedRule?.title);
  const expectedBody = normalizeInlineRuleText(expectedRule?.body);
  if (!expectedId || !expectedTitle || !expectedBody) {
    return false;
  }
  const prefixMatch = line.match(SCOPED_L2_LINE_PREFIX_RE);
  if (!prefixMatch || prefixMatch[1] !== expectedId) {
    return false;
  }
  const restAfterPrefix = line.slice(prefixMatch[0].length);
  const titleAndPathsPrefix = `${expectedTitle}** (paths: \``;
  if (!restAfterPrefix.startsWith(titleAndPathsPrefix)) {
    return false;
  }
  const afterPathsOpen = restAfterPrefix.slice(titleAndPathsPrefix.length);
  const pathsCloseIdx = afterPathsOpen.indexOf("`): ");
  if (pathsCloseIdx === -1) {
    return false;
  }
  const bodyAndTail = afterPathsOpen.slice(pathsCloseIdx + 4);
  const expectedTrigger =
    expectedRule?.triggerCond !== undefined && expectedRule?.triggerCond !== null
      ? normalizeInlineRuleText(expectedRule.triggerCond)
      : "";
  const expectedWhy =
    expectedRule?.originWhy !== undefined && expectedRule?.originWhy !== null
      ? normalizeInlineRuleText(expectedRule.originWhy)
      : "";

  // When full expected metadata is provided (all harness manifests), require an exact
  // verbatim match of `body (trigger: <triggerCond> | why: <originWhy>)` — zero delimiter ambiguity.
  if (expectedTrigger && expectedWhy) {
    return bodyAndTail === `${expectedBody} (trigger: ${expectedTrigger} | why: ${expectedWhy})`;
  }

  // Fallback for minimal expected rules `{ entryId, title, body }` without trigger/why metadata:
  // require unambiguous ` (trigger: <trigger> | why: <why>)` directly after `expectedBody`,
  // rejecting longer bodies that happen to embed ` (trigger: ...)` before the real trigger marker.
  const expectedBodyWithTrigger = `${expectedBody} (trigger: `;
  if (!bodyAndTail.startsWith(expectedBodyWithTrigger) || !bodyAndTail.endsWith(")")) {
    return false;
  }
  const inner = bodyAndTail.slice(expectedBodyWithTrigger.length, -1);
  const whyIdx = inner.indexOf(" | why: ");
  if (whyIdx <= 0) {
    return false;
  }
  // Fail closed on ambiguous duplicate ` | why: ` markers.
  if (inner.indexOf(" | why: ", whyIdx + 1) !== -1) {
    return false;
  }
  const triggerPart = inner.slice(0, whyIdx);
  const whyPart = inner.slice(whyIdx + " | why: ".length);
  if (!triggerPart.trim() || !whyPart.trim()) {
    return false;
  }
  // Reject prefix false-positives where a longer body contained ` (trigger: ...)` prior to the real trigger.
  if (triggerPart.includes(" (trigger: ")) {
    return false;
  }
  return true;
}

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
  const sectionLines = [];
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
      sectionLines.push(line);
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
      const matchedLine = sectionLines.some((line) =>
        matchExpectedRuleLine(line, rule),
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
