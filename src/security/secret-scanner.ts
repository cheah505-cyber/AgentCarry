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
    label: "PEM/PGP private key header",
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP |ENCRYPTED )?PRIVATE KEY(?: BLOCK)?-----/g,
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
    regex:
      /\bsk-(?:proj-|svcacct-|or-v1-|ant-(?:api|admin|oat)\d{2}-|live-|test-)?[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  },
  {
    ruleId: "STRIPE_KEY",
    label: "Stripe secret/restricted/webhook key",
    regex: /\b(?:(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{20,}|whsec_[A-Za-z0-9]{24,})\b/g,
  },
  {
    ruleId: "GITLAB_TOKEN",
    label: "GitLab access/runner/deploy token",
    regex: /\bgl(?:pat|dt|rt|oas|cbt)-[A-Za-z0-9_-]{20,}(?![A-Za-z0-9_-])/g,
  },
  {
    ruleId: "PYPI_TOKEN",
    label: "PyPI API token",
    regex: /\bpypi-AgE[A-Za-z0-9_-]{40,}(?![A-Za-z0-9_-])/g,
  },
  {
    ruleId: "HUGGINGFACE_TOKEN",
    label: "Hugging Face access token",
    regex: /\bhf_[A-Za-z0-9]{30,}\b/g,
  },
  {
    ruleId: "GROQ_API_KEY",
    label: "Groq API key",
    regex: /\bgsk_[A-Za-z0-9]{40,}\b/g,
  },
  {
    ruleId: "XAI_API_KEY",
    label: "xAI API key",
    regex: /\bxai-[A-Za-z0-9]{40,}\b/g,
  },
  {
    ruleId: "SENDGRID_API_KEY",
    label: "SendGrid API key",
    regex: /\bSG\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/g,
  },
  {
    ruleId: "SLACK_TOKEN",
    label: "Slack token",
    regex: /\bxox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9-])/g,
  },
  {
    ruleId: "SLACK_WEBHOOK_URL",
    label: "Slack incoming webhook URL",
    regex:
      /\bhttps:\/\/hooks\.slack\.com\/services\/T[A-Z0-9]{8,}\/B[A-Z0-9]{8,}\/[A-Za-z0-9]{20,}\b/gi,
  },
  {
    ruleId: "DISCORD_WEBHOOK_URL",
    label: "Discord webhook URL",
    regex:
      /\bhttps:\/\/(?:ptb\.|canary\.)?discord(?:app)?\.com\/api\/(?:v\d+\/)?webhooks\/\d{17,20}\/[A-Za-z0-9_-]{50,}(?![A-Za-z0-9_-])/gi,
  },
  {
    ruleId: "TELEGRAM_BOT_TOKEN",
    label: "Telegram bot token",
    regex: /(?<![0-9])\d{8,10}:AA[A-Za-z0-9_-]{33}(?![A-Za-z0-9_-])/g,
  },
  {
    ruleId: "GOOGLE_API_KEY",
    label: "Google API key",
    regex: /\bAIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/g,
  },
  {
    ruleId: "NPM_TOKEN",
    label: "npm automation/access token",
    regex: /\bnpm_[A-Za-z0-9]{36}\b/g,
  },
  {
    ruleId: "URL_EMBEDDED_CREDENTIALS",
    label: "Database/broker URL with embedded credentials",
    regex:
      /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/[^:\s/@<>{}]{0,256}:[^@\s/<>{}]+@(?:(?![a-z][a-z0-9+.-]*:\/\/)(?:[^\s/?#"')]|["')](?=[^\s/?#])))+/gi,
  },
  {
    ruleId: "JWT_TOKEN",
    label: "JSON Web Token",
    regex: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g,
  },
];

const URL_EMBEDDED_CREDENTIALS_RULE = SECRET_PATTERNS.find(
  (r) => r.ruleId === "URL_EMBEDDED_CREDENTIALS",
)!;

const HAS_OBFUSCATION_OR_CONTROL_RE =
  /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\u061c\ufeff]/;

/**
 * Exact full-match AWS/documentation example constants only.
 * Arbitrary substring exemptions (e.g. `ghp_<real>example`) are strictly forbidden.
 */
const KNOWN_SAFE_EXAMPLE_TOKENS = new Set<string>([
  "AKIAIOSFODNN7EXAMPLE",
  "ASIAIOSFODNN7EXAMPLE",
]);

const VALID_DNS_LABEL_RE = /^[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

function isValidHostnameStrict(host: string): boolean {
  if (!host || host.length > 253) {
    return false;
  }
  const labels = host.split(".");
  return labels.every((label) => VALID_DNS_LABEL_RE.test(label));
}

function isValidPortStrict(portStr: string): boolean {
  if (!/^[1-9]\d{0,4}$/.test(portStr)) {
    return false;
  }
  const port = Number(portStr);
  return Number.isSafeInteger(port) && port >= 1 && port <= 65535;
}

function isReservedRfc2606Host(host: string): boolean {
  const lower = host.toLowerCase();
  if (!isValidHostnameStrict(lower)) {
    return false;
  }
  return (
    lower === "example.com" ||
    lower === "example.org" ||
    lower === "example.net" ||
    /^(?:[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+example\.(?:com|org|net)$/.test(lower) ||
    /^(?:[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:example|invalid|test)$/.test(lower)
  );
}

function isLoopbackHost(host: string): boolean {
  const lower = host.toLowerCase();
  return lower === "localhost" || lower === "127.0.0.1" || lower === "[::1]";
}

function extractDatabaseUrlHosts(rawMatch: string, atIdx: number): string[] | null {
  const hostList = rawMatch.slice(atIdx + 1);
  if (!hostList) {
    return null;
  }
  const hosts: string[] = [];
  for (const segment of hostList.split(",")) {
    // Any empty segment (e.g. "example.com,,prod"), percent-encoding, non-ASCII, zone-id,
    // semicolons/backticks/angles, invalid RFC 1035 DNS labels (e.g. "-bad.example.com",
    // "1bad.example.com"), or out-of-range ports (:0 / :99999) cannot be safely exempted -> fail closed.
    if (!segment || /[^A-Za-z0-9.:\[\]-]/.test(segment)) {
      return null;
    }
    if (segment.startsWith("[")) {
      const m = /^(\[[0-9a-fA-F:.]+\])(?::(\d+))?$/.exec(segment);
      if (!m) {
        return null;
      }
      if (m[2] !== undefined && !isValidPortStrict(m[2])) {
        return null;
      }
      hosts.push(m[1]!.toLowerCase());
      continue;
    }
    const m = /^([a-zA-Z0-9.-]+)(?::(\d+))?$/.exec(segment);
    if (!m) {
      return null;
    }
    const hostLower = m[1]!.toLowerCase();
    // IPv4 loopback (127.0.0.1) is recognized explicitly by isLoopbackHost; all DNS names must satisfy strict RFC 1035 §2.3.1.
    if (!isValidHostnameStrict(hostLower) && !isLoopbackHost(hostLower)) {
      return null;
    }
    if (m[2] !== undefined && !isValidPortStrict(m[2])) {
      return null;
    }
    hosts.push(hostLower);
  }
  return hosts.length > 0 ? hosts : null;
}

function isExemptDatabaseUrl(
  rawMatch: string,
  mode: "write_gate" | "display_redaction",
): boolean {
  const schemeIdx = rawMatch.indexOf("://");
  const atIdx = schemeIdx !== -1 ? rawMatch.indexOf("@", schemeIdx + 3) : -1;
  if (schemeIdx === -1 || atIdx <= schemeIdx + 3) {
    return false;
  }
  const userInfo = rawMatch.slice(schemeIdx + 3, atIdx);
  const pwIdx = userInfo.indexOf(":");
  const pw = pwIdx !== -1 ? userInfo.slice(pwIdx + 1) : "";
  if (pw.length === 0) {
    return true;
  }
  if ((pw.length >= 8 && /^(.)\1+$/.test(pw)) || /^\$[A-Z][A-Z0-9_]{2,}$/.test(pw)) {
    return true;
  }
  const hosts = extractDatabaseUrlHosts(rawMatch, atIdx);
  if (hosts === null) {
    return false;
  }
  if (mode === "display_redaction") {
    return hosts.every((host) => isReservedRfc2606Host(host));
  }
  return hosts.every((host) => isReservedRfc2606Host(host) || isLoopbackHost(host));
}

function isObviouslyPlaceholderToken(
  rawMatch: string,
  ruleId: string,
  urlMode: "write_gate" | "display_redaction" = "write_gate",
): boolean {
  if (
    ruleId === "PRIVATE_KEY_HEADER" ||
    ruleId === "SLACK_WEBHOOK_URL" ||
    ruleId === "DISCORD_WEBHOOK_URL" ||
    ruleId === "TELEGRAM_BOT_TOKEN"
  ) {
    return false;
  }
  if (ruleId === "URL_EMBEDDED_CREDENTIALS") {
    return isExemptDatabaseUrl(rawMatch, urlMode);
  }
  if (KNOWN_SAFE_EXAMPLE_TOKENS.has(rawMatch)) {
    return true;
  }

  // Only allow pure single-character dummy fills after well-known prefix (e.g. sk-xxxxxxxxxxxxxxxxxxxx).
  const body = rawMatch
    .replace(
      /^(?:AKIA|ASIA|gh[pousr]_|github_pat_|sk-(?:proj-|svcacct-|or-v1-|ant-(?:api|admin|oat)\d{2}-|live-|test-)?|(?:sk|rk)_(?:live|test)_|whsec_|gl(?:pat|dt|rt|oas|cbt)-|pypi-|hf_|gsk_|xai-|SG\.|xox[baprs]-|AIza|npm_)/,
      "",
    )
    .replace(/[-_.]/g, "");
  if (body.length >= 8 && /^(.)\1+$/.test(body)) {
    return true;
  }
  return false;
}

function scanSingleViewForSecrets(
  text: string,
  field: string,
  seenRules: Set<string>,
  findings: SecretFinding[],
  urlMode: "write_gate" | "display_redaction" = "write_gate",
): void {
  for (const rule of SECRET_PATTERNS) {
    if (seenRules.has(rule.ruleId)) {
      continue;
    }
    const matcher = new RegExp(rule.regex.source, rule.regex.flags);
    let match: RegExpExecArray | null;
    while ((match = matcher.exec(text)) !== null) {
      const matched = match[0];
      if (isObviouslyPlaceholderToken(matched, rule.ruleId, urlMode)) {
        continue;
      }
      seenRules.add(rule.ruleId);
      findings.push({
        ruleId: rule.ruleId,
        label: rule.label,
        field,
        matchLength: matched.length,
      });
      break;
    }
  }
}

function stripEscapeSequences(
  text: string,
  replacement: string,
  preserveNewlinesInOsc: boolean,
): string {
  const escOscRe = preserveNewlinesInOsc
    ? /\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)/g
    : /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
  const c1OscRe = preserveNewlinesInOsc
    ? /\u009d[^\u0007\u001b\u009c\n]*(?:\u0007|\u001b\\|\u009c)/g
    : /\u009d[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)/g;
  return text
    .replace(/\u001b\[[0-?]*[ -/]*[@-~]/g, replacement)
    .replace(/\u009b[0-?]*[ -/]*[@-~]/g, replacement)
    .replace(escOscRe, replacement)
    .replace(c1OscRe, replacement)
    .replace(/\u001b[PX^_][^\n]*?(?:\u001b\\|\u0007|$)/gm, replacement)
    .replace(/[\u0090\u0098\u009e\u009f][^\n]*?(?:\u001b\\|\u009c|\u0007|$)/gm, replacement)
    // ECMA-35 two/multi-byte ESC sequences (e.g. ESC ( B, ESC ) 0, ESC # 8, ESC =, ESC SP F);
    // MUST run after CSI/OSC/DCS/SOS/PM/APC so ESC [ / ESC ] / ESC P are handled in full first (GLM High-1).
    .replace(/\u001b[ -/]*[0-~]/g, replacement);
}

const COMBINED_ESC_OR_C1_SEQUENCE_RE =
  /\u001b\[[0-?]*[ -/]*[@-~]|\u009b[0-?]*[ -/]*[@-~]|\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)|\u009d[^\u0007\u001b\u009c\n]*(?:\u0007|\u001b\\|\u009c)|\u001b[PX^_][^\n]*?(?:\u001b\\|\u0007|$)|[\u0090\u0098\u009e\u009f][^\n]*?(?:\u001b\\|\u009c|\u0007|$)|\u001b[ -/]*[0-~]/gm;

const SECRET_PREFIX_START_RE =
  /^(?:-----BEGIN |(?:AKIA|ASIA)[0-9A-Z]|gh[pousr]_|github_pat_|sk-|(?:sk|rk)_|whsec_|gl(?:pat|dt|rt|oas|cbt)-|pypi-AgE|hf_|gsk_|xai-|SG\.|xox[baprs]-|AIza|npm_|eyJ|https?:\/\/|(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|rediss?|amqps?):\/\/|\d{8,10}:AA)/i;

interface MappedScanView {
  readonly text: string;
  /**
   * 0-based original character index for each char in `text`, or `-1` for synthetic inserted chars.
   */
  readonly sourceIndices: readonly number[];
}

function createIdentityMappedView(text: string): MappedScanView {
  const sourceIndices = new Array<number>(text.length);
  for (let i = 0; i < text.length; i += 1) {
    sourceIndices[i] = i;
  }
  return { text, sourceIndices };
}

function applyMappedReplace(
  view: MappedScanView,
  regex: RegExp,
  computeReplacement: (
    match: RegExpExecArray,
    fullText: string,
    src: readonly number[],
  ) => { readonly text: string; readonly sourceIndices: readonly number[] },
): MappedScanView {
  const src = view.sourceIndices;
  const matcher = new RegExp(regex.source, regex.flags);
  let lastIndex = 0;
  const outChunks: string[] = [];
  const outIndices: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(view.text)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    if (start > lastIndex) {
      outChunks.push(view.text.slice(lastIndex, start));
      for (let i = lastIndex; i < start; i += 1) {
        outIndices.push(src[i]!);
      }
    }
    const rep = computeReplacement(match, view.text, src);
    if (rep.text.length > 0) {
      outChunks.push(rep.text);
      for (let i = 0; i < rep.sourceIndices.length; i += 1) {
        outIndices.push(rep.sourceIndices[i]!);
      }
    }
    lastIndex = end;
    if (match[0].length === 0) {
      matcher.lastIndex += 1;
    }
  }
  if (lastIndex < view.text.length) {
    outChunks.push(view.text.slice(lastIndex));
    for (let i = lastIndex; i < view.text.length; i += 1) {
      outIndices.push(src[i]!);
    }
  }
  return { text: outChunks.join(""), sourceIndices: outIndices };
}

function mapReplaceConst(view: MappedScanView, regex: RegExp, replacement: string): MappedScanView {
  const repIndices = replacement.length === 0 ? [] : Array.from({ length: replacement.length }, () => -1);
  return applyMappedReplace(view, regex, () => ({ text: replacement, sourceIndices: repIndices }));
}

function stripEscapeSequencesMapped(
  view: MappedScanView,
  replacement: string,
  preserveNewlinesInOsc: boolean,
): MappedScanView {
  const escOscRe = preserveNewlinesInOsc
    ? /\u001b\][^\u0007\u001b\n]*(?:\u0007|\u001b\\)/g
    : /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
  const c1OscRe = preserveNewlinesInOsc
    ? /\u009d[^\u0007\u001b\u009c\n]*(?:\u0007|\u001b\\|\u009c)/g
    : /\u009d[^\u0007\u001b\u009c]*(?:\u0007|\u001b\\|\u009c)/g;
  let v = mapReplaceConst(view, /\u001b\[[0-?]*[ -/]*[@-~]/g, replacement);
  v = mapReplaceConst(v, /\u009b[0-?]*[ -/]*[@-~]/g, replacement);
  v = mapReplaceConst(v, escOscRe, replacement);
  v = mapReplaceConst(v, c1OscRe, replacement);
  v = mapReplaceConst(v, /\u001b[PX^_][^\n]*?(?:\u001b\\|\u0007|$)/gm, replacement);
  v = mapReplaceConst(v, /[\u0090\u0098\u009e\u009f][^\n]*?(?:\u001b\\|\u009c|\u0007|$)/gm, replacement);
  v = mapReplaceConst(v, /\u001b[ -/]*[0-~]/g, replacement);
  return v;
}

const ZERO_WIDTH_OR_FORMAT_RE = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\u061c\ufeff]+/g;
const NON_TAB_CONTROL_OR_FORMAT_RE =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\u061c\ufeff]+/g;

function normalizeLineEndingsMapped(raw: MappedScanView): MappedScanView {
  const crlf = mapReplaceConst(raw, /\r\n?/g, "\n");
  return mapReplaceConst(crlf, /[\u2028\u2029]/g, "\n");
}

function sanitizeMultilineControlCharsMapped(raw: MappedScanView): MappedScanView {
  let v = mapReplaceConst(raw, /\r\n?/g, "\n");
  v = stripEscapeSequencesMapped(v, " ", true);
  v = mapReplaceConst(v, /\t/g, " ");
  v = mapReplaceConst(
    v,
    /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\u061c\ufeff]+/g,
    " ",
  );
  return v;
}

function stripObfuscationPreserveSeparatorsMapped(raw: MappedScanView): MappedScanView {
  let v = mapReplaceConst(raw, /\r\n?/g, "\n");
  v = stripEscapeSequencesMapped(v, "", true);
  v = mapReplaceConst(v, /[\u2028\u2029]/g, "\n");
  v = mapReplaceConst(v, NON_TAB_CONTROL_OR_FORMAT_RE, "");
  return v;
}

function replaceAnsiWithSpaceStripZeroWidthMapped(raw: MappedScanView): MappedScanView {
  let v = mapReplaceConst(raw, /\r\n?/g, "\n");
  v = stripEscapeSequencesMapped(v, " ", true);
  v = mapReplaceConst(v, /[\u2028\u2029]/g, "\n");
  v = mapReplaceConst(v, NON_TAB_CONTROL_OR_FORMAT_RE, "");
  return v;
}

function stripControlsWithoutSpacesMapped(raw: MappedScanView): MappedScanView {
  let v = mapReplaceConst(raw, /\r\n?/g, "\n");
  v = stripEscapeSequencesMapped(v, "", true);
  v = mapReplaceConst(
    v,
    /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\u061c\ufeff]+/g,
    "",
  );
  return v;
}

/**
 * Strips DCS/SOS/PM/APC/OSC string delimiters AND internal CSI/ECMA-35 escapes while
 * keeping the enclosed body so secrets hidden inside terminal string sequences (even with
 * internal CSI splits) cannot slip past the write gate (GLM High-1b / H4-01).
 */
function stripStringDelimitersKeepBodyMapped(raw: MappedScanView): MappedScanView {
  let v = mapReplaceConst(raw, /\r\n?/g, "\n");
  v = mapReplaceConst(
    v,
    /\u001b[PX^_][0-9;]*[ -/]*[@-~]|[\u0090\u0098\u009e\u009f][0-9;]*[ -/]*[@-~]/g,
    " ",
  );
  v = mapReplaceConst(v, /\u001b\]|\u009d/g, " ");
  v = mapReplaceConst(v, /\u001b\\|\u009c|\u0007/g, "");
  v = mapReplaceConst(v, /\u001b\[[0-?]*[ -/]*[@-~]/g, "");
  v = mapReplaceConst(v, /\u009b[0-?]*[ -/]*[@-~]/g, "");
  v = mapReplaceConst(v, /\u001b[ -/]*[0-~]/g, "");
  v = mapReplaceConst(v, NON_TAB_CONTROL_OR_FORMAT_RE, "");
  return v;
}

/**
 * Strips ONLY escape introducers + parameter/intermediate bytes (never consuming any letter
 * final byte that might be the first character of a secret, e.g. `\u001b[31ghp_...`,
 * `\u009b31postgres://...`, `\u001bPghp_...`; closes R4-H1).
 */
function stripIntroducersKeepFinalAndBodyMapped(raw: MappedScanView): MappedScanView {
  let v = normalizeLineEndingsMapped(raw);
  v = mapReplaceConst(v, /(?:\u001b\[|\u009b)[0-?]*[ -/]*/g, " ");
  v = mapReplaceConst(v, /(?:\u001b[PX^_\]]|[\u0090\u0098\u009e\u009f\u009d])[0-?]*[ -/]*/g, " ");
  v = mapReplaceConst(v, /\u001b\\|\u009c|\u0007/g, " ");
  v = mapReplaceConst(v, /\u001b[ -/]*/g, " ");
  v = mapReplaceConst(v, NON_TAB_CONTROL_OR_FORMAT_RE, "");
  return v;
}

/**
 * Strips DCS/SOS/PM/APC/OSC string introducers WITHOUT consuming the first body byte (e.g. `p` in
 * `\x1bPp\x1b[0mostgres://...\x1b\\`), while simultaneously stripping internal CSI/ECMA-35 escapes
 * and zero-width chars (preserving any swallowed secret prefix starter byte).
 */
function stripStringIntroducersAndInnerCsiMapped(raw: MappedScanView): MappedScanView {
  let v = normalizeLineEndingsMapped(raw);
  v = mapReplaceConst(v, ZERO_WIDTH_OR_FORMAT_RE, "");
  v = mapReplaceConst(v, /(?:\u001b[PX^_\]]|[\u0090\u0098\u009e\u009f\u009d])[0-?]*[ -/]*/g, " ");
  v = mapReplaceConst(v, /\u001b\\|\u009c|\u0007/g, " ");
  v = applyMappedReplace(
    v,
    /\u001b\[[0-?]*[ -/]*[@-~]|\u009b[0-?]*[ -/]*[@-~]|\u001b[ -/]*[0-~]/g,
    (match, full, src) => {
      const mText = match[0];
      const end = match.index + mText.length;
      const restWindow = full.slice(end, end + 128);
      const restCleaned = stripEscapeSequences(restWindow, "", true);
      if (SECRET_PREFIX_START_RE.test(restWindow) || SECRET_PREFIX_START_RE.test(restCleaned)) {
        return { text: " ", sourceIndices: [-1] };
      }
      const lastChar = mText[mText.length - 1];
      if (
        lastChar !== undefined &&
        /[A-Za-z0-9-]/.test(lastChar) &&
        (SECRET_PREFIX_START_RE.test(lastChar + restWindow) ||
          SECRET_PREFIX_START_RE.test(lastChar + restCleaned))
      ) {
        return { text: ` ${lastChar}`, sourceIndices: [-1, src[end - 1]!] };
      }
      return { text: "", sourceIndices: [] };
    },
  );
  v = mapReplaceConst(v, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g, "");
  return v;
}

/**
 * Preserves numeric-prefixed secrets (such as Telegram bot tokens `\d{8,10}:AA...`) that start
 * directly inside CSI/DCS parameter bytes `[0-?]*` (e.g. `\x1b[31` + `123456789:AA...` or
 * `\u009b31` + `123456789:AA...`) where parameter stripping would otherwise consume the leading digits.
 */
function stripEscapesPreserveNumericSecretStartMapped(raw: MappedScanView): MappedScanView {
  let v = normalizeLineEndingsMapped(raw);
  v = mapReplaceConst(v, ZERO_WIDTH_OR_FORMAT_RE, "");
  // Strip inner complete numeric-only CSI (e.g. `\x1b[0m`) before scanning unclosed introducers
  // containing `:` (so `\x1b[311234\x1b[0m56789:AA...` collapses cleanly while `\x1b[31123456789:AA...`
  // is not prematurely matched by `[0-9;]*`).
  v = mapReplaceConst(v, /\u001b\[[0-9;]*[ -/]*[@-~]|\u009b[0-9;]*[ -/]*[@-~]/g, "");
  v = mapReplaceConst(v, /\u001b\\|\u009c|\u0007/g, " ");
  v = applyMappedReplace(
    v,
    /(?:\u001b\[|\u009b|\u001b[PX^_\]]|[\u0090\u0098\u009e\u009f\u009d])([0-?]*)/g,
    (match, full, src) => {
      const mText = match[0];
      const params = match[1] ?? "";
      const end = match.index + mText.length;
      const restWindow = full.slice(end, end + 64);
      const numericColonMatch = /(\d{8,}):$/.exec(params);
      if (numericColonMatch && /^AA[A-Za-z0-9_-]{30,}/.test(restWindow)) {
        const digits = numericColonMatch[1]!;
        const keptDigits = digits.length > 10 ? digits.slice(-10) : digits;
        const kept = `${keptDigits}:`;
        const keptStart = end - kept.length;
        const keptIndices: number[] = [-1];
        for (let i = keptStart; i < end; i += 1) {
          keptIndices.push(src[i]!);
        }
        return { text: ` ${kept}`, sourceIndices: keptIndices };
      }
      return { text: " ", sourceIndices: [-1] };
    },
  );
  v = mapReplaceConst(v, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g, "");
  return v;
}

/**
 * Resolves mixed boundary + intra-token/intra-prefix escapes (e.g. ANSI delimiter before token +
 * zero-width and C1 reset inside prefix or token, or malformed introducer swallowing the first
 * byte of a secret prefix): strips zero-width/format chars first, then checks the escape-cleaned
 * lookahead window for known secret prefixes (closes H3-01 / H4-01 / R4-H1).
 */
function stripEscapesKeepingPrefixBoundariesMapped(raw: MappedScanView): MappedScanView {
  let v = normalizeLineEndingsMapped(raw);
  v = mapReplaceConst(v, ZERO_WIDTH_OR_FORMAT_RE, "");
  v = applyMappedReplace(v, COMBINED_ESC_OR_C1_SEQUENCE_RE, (match, full, src) => {
    const mText = match[0];
    const end = match.index + mText.length;
    const restWindow = full.slice(end, end + 128);
    const restCleaned = stripEscapeSequences(restWindow, "", true);
    if (SECRET_PREFIX_START_RE.test(restWindow) || SECRET_PREFIX_START_RE.test(restCleaned)) {
      return { text: " ", sourceIndices: [-1] };
    }
    const lastChar = mText[mText.length - 1];
    if (
      lastChar !== undefined &&
      /[A-Za-z0-9-]/.test(lastChar) &&
      (SECRET_PREFIX_START_RE.test(lastChar + restWindow) ||
        SECRET_PREFIX_START_RE.test(lastChar + restCleaned))
    ) {
      return { text: ` ${lastChar}`, sourceIndices: [-1, src[end - 1]!] };
    }
    return { text: "", sourceIndices: [] };
  });
  v = mapReplaceConst(v, /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]+/g, "");
  return v;
}

function collectMappedSecretScanViews(text: string): readonly MappedScanView[] {
  const raw = createIdentityMappedView(text);
  if (!HAS_OBFUSCATION_OR_CONTROL_RE.test(text)) {
    return [raw];
  }
  return [
    raw,
    sanitizeMultilineControlCharsMapped(raw),
    stripObfuscationPreserveSeparatorsMapped(raw),
    replaceAnsiWithSpaceStripZeroWidthMapped(raw),
    stripControlsWithoutSpacesMapped(raw),
    stripStringDelimitersKeepBodyMapped(raw),
    stripIntroducersKeepFinalAndBodyMapped(raw),
    stripStringIntroducersAndInnerCsiMapped(raw),
    stripEscapesPreserveNumericSecretStartMapped(raw),
    stripEscapesKeepingPrefixBoundariesMapped(raw),
  ];
}

function collectSecretScanViews(text: string): readonly string[] {
  return [...new Set(collectMappedSecretScanViews(text).map((v) => v.text))];
}

export function scanTextForSecrets(text: string, field = "body"): SecretFinding[] {
  if (!text) {
    return [];
  }
  const findings: SecretFinding[] = [];
  const seenRules = new Set<string>();
  for (const view of collectSecretScanViews(text)) {
    scanSingleViewForSecrets(view, field, seenRules, findings, "write_gate");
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
 * Strips ANSI CSI/OSC/C1 escape sequences, C0/C1 control characters, Unicode line
 * separators, and bidirectional override/isolate controls so untrusted text
 * cannot forge terminal lines or control output.
 */
export function sanitizeTerminalInline(text: string): string {
  return stripEscapeSequences(text, " ", false)
    .replace(
      /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\u061c\ufeff]+/g,
      " ",
    )
    .trim();
}

/**
 * Multiline-safe terminal sanitizer: normalizes CRLF/CR to LF, strips ANSI/C1 CSI/OSC/DCS/APC/PM/SOS
 * escapes, C0/C1 controls, Unicode line separators, and Bidi override/isolate controls
 * while preserving `\n` so verification failure stacks remain readable.
 */
export function sanitizeMultilineControlChars(text: string): string {
  return stripEscapeSequences(text.replace(/\r\n?/g, "\n"), " ", true)
    .replace(/\t/g, " ")
    .replace(
      /[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2069\u061c\ufeff]+/g,
      " ",
    );
}

/**
 * History-output sanitizer: strips ANSI/C1 CSI/OSC/DCS/APC/PM/SOS escapes, C0/C1 control
 * characters, Unicode line/paragraph separators, and bidirectional override/isolate
 * controls while preserving legal multiline `\n` and `\t`.
 */
export function sanitizeHistoryControlChars(text: string): string {
  return stripEscapeSequences(text.replace(/\r\n?/g, "\n"), " ", true).replace(
    /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]+/g,
    "",
  );
}

const PEM_PRIVATE_KEY_BLOCK_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g;
const STRAY_PEM_PRIVATE_KEY_END_RE = /-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/;

export const REDACTED_SECRET_PLACEHOLDER = "[REDACTED_SECRET]";
export const OUTPUT_REDACTED_FALLBACK = "[Output redacted: high-confidence secret detected]";

function containsDisplayRedactedUrlCredential(text: string): boolean {
  const matcher = new RegExp(
    URL_EMBEDDED_CREDENTIALS_RULE.regex.source,
    URL_EMBEDDED_CREDENTIALS_RULE.regex.flags,
  );
  let match: RegExpExecArray | null;
  while ((match = matcher.exec(text)) !== null) {
    if (!isExemptDatabaseUrl(match[0], "display_redaction")) {
      return true;
    }
  }
  return false;
}

function buildRawDisplayCoveredMask(text: string): Uint8Array {
  const covered = new Uint8Array(text.length);
  const pemMatcher = new RegExp(PEM_PRIVATE_KEY_BLOCK_RE.source, PEM_PRIVATE_KEY_BLOCK_RE.flags);
  let pemMatch: RegExpExecArray | null;
  while ((pemMatch = pemMatcher.exec(text)) !== null) {
    covered.fill(1, pemMatch.index, pemMatch.index + pemMatch[0].length);
  }
  for (const rule of SECRET_PATTERNS) {
    const matcher = new RegExp(rule.regex.source, rule.regex.flags);
    let match: RegExpExecArray | null;
    while ((match = matcher.exec(text)) !== null) {
      const matched = match[0];
      if (isObviouslyPlaceholderToken(matched, rule.ruleId, "display_redaction")) {
        continue;
      }
      covered.fill(1, match.index, match.index + matched.length);
    }
  }
  return covered;
}

function isMappedSpanCoveredInRaw(
  view: MappedScanView,
  start: number,
  end: number,
  rawCovered: Uint8Array,
): boolean {
  let sawRawChar = false;
  for (let i = start; i < end; i += 1) {
    const rawIdx = view.sourceIndices[i];
    if (rawIdx === undefined) {
      return false;
    }
    if (rawIdx >= 0) {
      sawRawChar = true;
      if (rawCovered[rawIdx] !== 1) {
        return false;
      }
    }
  }
  return sawRawChar;
}

function hasUncoveredSecretInDerivedView(view: MappedScanView, rawCovered: Uint8Array): boolean {
  for (const rule of SECRET_PATTERNS) {
    const matcher = new RegExp(rule.regex.source, rule.regex.flags);
    let match: RegExpExecArray | null;
    while ((match = matcher.exec(view.text)) !== null) {
      const matched = match[0];
      if (isObviouslyPlaceholderToken(matched, rule.ruleId, "display_redaction")) {
        continue;
      }
      if (!isMappedSpanCoveredInRaw(view, match.index, match.index + matched.length, rawCovered)) {
        return true;
      }
    }
  }
  const strayFooterRe = new RegExp(STRAY_PEM_PRIVATE_KEY_END_RE.source, "g");
  let footerMatch: RegExpExecArray | null;
  while ((footerMatch = strayFooterRe.exec(view.text)) !== null) {
    if (
      !isMappedSpanCoveredInRaw(
        view,
        footerMatch.index,
        footerMatch.index + footerMatch[0].length,
        rawCovered,
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Projects untrusted verification output for persistence/display:
 * 1) When obfuscation/escape/control characters are present, checks exact ORIGINAL-POSITION
 *    coverage across ALL multi-view deobfuscation views on the FULL original input BEFORE inline
 *    replacement; if any derived view matches a secret (or stray PEM footer) containing any
 *    original character not covered by raw inline redaction at that exact position, fails closed
 *    to a fixed placeholder so split/obfuscated suffixes can never survive or be canceled by
 *    another equal-value token elsewhere in the text.
 * 2) Redacts full PEM/PGP private key blocks (header + base64 body + footer), all
 *    high-confidence secret patterns, and credentialed DB URLs (including short/long
 *    passwords, full-authority multi-host lists with strict RFC 1035/2606 validation, and loopback tunnels).
 * 3) Strips terminal escape/control/Bidi characters while preserving `\n`.
 * 4) Runs a fail-closed second pass across ALL shared multi-view deobfuscation views.
 */
export function projectSafeVerificationOutput(
  text: string,
  redactedPlaceholder = REDACTED_SECRET_PLACEHOLDER,
): { readonly text: string; readonly secretRedacted: boolean } {
  if (text.length === 0) {
    return { text: "", secretRedacted: false };
  }
  if (HAS_OBFUSCATION_OR_CONTROL_RE.test(text)) {
    const rawCovered = buildRawDisplayCoveredMask(text);
    const views = collectMappedSecretScanViews(text);
    for (let i = 1; i < views.length; i += 1) {
      if (hasUncoveredSecretInDerivedView(views[i]!, rawCovered)) {
        return { text: OUTPUT_REDACTED_FALLBACK, secretRedacted: true };
      }
    }
  }

  let secretRedacted = false;
  let redacted = text.replace(PEM_PRIVATE_KEY_BLOCK_RE, () => {
    secretRedacted = true;
    return redactedPlaceholder;
  });
  for (const rule of SECRET_PATTERNS) {
    const matcher = new RegExp(rule.regex.source, rule.regex.flags);
    redacted = redacted.replace(matcher, (matched: string) => {
      if (isObviouslyPlaceholderToken(matched, rule.ruleId, "display_redaction")) {
        return matched;
      }
      secretRedacted = true;
      return redactedPlaceholder;
    });
  }

  const cleaned = sanitizeMultilineControlChars(redacted);
  for (const view of collectSecretScanViews(redacted)) {
    const viewFindings: SecretFinding[] = [];
    scanSingleViewForSecrets(view, "output", new Set<string>(), viewFindings, "display_redaction");
    if (
      viewFindings.length > 0 ||
      containsDisplayRedactedUrlCredential(view) ||
      STRAY_PEM_PRIVATE_KEY_END_RE.test(view)
    ) {
      return { text: OUTPUT_REDACTED_FALLBACK, secretRedacted: true };
    }
  }
  return { text: cleaned, secretRedacted };
}

/**
 * Shared fail-closed error sanitizer used by both CLI and MCP surfaces:
 * scans all shared multi-view deobfuscation views for high-confidence secrets and
 * stray PEM/PGP private-key footers first (replacing with a fixed fallback),
 * then strips ANSI/C1 CSI/OSC and C0/C1/zero-width/Bidi controls.
 */
export function sanitizeSafeErrorMessage(
  text: string,
  redactedFallback = "Sensitive detail redacted",
): string {
  const views = collectSecretScanViews(text);
  for (const view of views) {
    const viewFindings: SecretFinding[] = [];
    scanSingleViewForSecrets(view, "error", new Set<string>(), viewFindings, "write_gate");
    if (viewFindings.length > 0 || STRAY_PEM_PRIVATE_KEY_END_RE.test(view)) {
      return redactedFallback;
    }
  }
  return sanitizeTerminalInline(text);
}
