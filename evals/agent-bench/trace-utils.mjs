/**
 * Shared deterministic helpers for command recognition and visible L2 delivery
 * parsing used by both the HTTP runner and the out-of-repo verifier.
 */

export function normalizeInlineRuleText(text) {
  return String(text ?? "").replace(/\r?\n+/g, " ").trim();
}

/**
 * True only for an actual successful-call-shaped `ac prime` (or
 * `node ".../cli/index.js" prime`) invocation. Explicitly rejects `echo`,
 * `--help`, and `-h` spoofing.
 */
export function isAcPrimeCommand(command) {
  const cmd = String(command ?? "").trim();
  if (!cmd) return false;
  if (/(^|[\s;&|()])echo(?:\s|$)/.test(cmd)) return false;
  if (/(^|\s)(--help|-h)(?:\s|$)/.test(cmd)) return false;
  const acPattern = /(?:^|[\s;&|()])ac\s+prime(?:\s|$)/;
  const nodePattern =
    /(?:^|[\s;&|()])node\s+(?:"[^"]*cli[\\/]index\.js"|'[^']*cli[\\/]index\.js'|[^\s;&|()]*cli[\\/]index\.js)\s+prime(?:\s|$)/;
  return acPattern.test(cmd) || nodePattern.test(cmd);
}

/**
 * Parse only the model-visible prime stdout. A rule counts as delivered only
 * when its ID, title, AND non-empty body text are actually present (never the
 * pruning notice or a bare ID). Truncated lines that lost their body do not
 * match either the expected-rule check or the strict line parser.
 */
export function parseVisiblePrimeOutput(visibleStdout, expectedL2Rules = []) {
  const text = String(visibleStdout ?? "").replace(/\r\n/g, "\n");
  const deliveredL2SectionPresent = /(?:^|\n)### Verified Path-Scoped L2 Rules(?:\s*\n|$)/.test(text);
  const delivered = new Set();

  if (Array.isArray(expectedL2Rules) && expectedL2Rules.length > 0) {
    for (const rule of expectedL2Rules) {
      const id = String(rule?.entryId ?? rule?.id ?? "");
      if (!id) continue;
      const title = normalizeInlineRuleText(rule?.title);
      const body = normalizeInlineRuleText(rule?.body);
      if (!title || !body) continue;
      if (text.includes(id) && text.includes(title) && text.includes(body)) {
        delivered.add(id);
      }
    }
  }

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
      const match = line.match(
        /^- \[[^\]]+\] `([^`]+)` \*\*([^*]+)\*\* \(paths: .*\): (.+?) \(trigger: .* \| why: .*\)$/,
      );
      if (match && match[1] && match[2].trim() && match[3].trim()) {
        delivered.add(match[1]);
      }
    }
  }

  return {
    deliveredRuleIds: [...delivered].sort(),
    deliveredL2SectionPresent,
  };
}
