import { createHash } from "node:crypto";

/**
 * Normalized (CRLF -> LF, trimmed) SHA-256 digests of prior official bundled
 * `skills/agentcarry/SKILL.md` releases recognized verbatim by `ac setup` (for lossless
 * in-place upgrades with backup) and read-only `ac doctor` info diagnostics.
 * Customized user Skill files never match and are always left untouched.
 */
export const LEGACY_BUNDLED_SKILL_SHA256S: ReadonlySet<string> = new Set([
  "85b3622821669ea9bd82f74d103f6f8bf1df5a4c546ea261ac5bc1388e954fee", // v1.6.4-v1.6.8 / f94c440fca4c
  "7455a89b8efbc3fbb8c4ec4b8eba706c42aa040830244457bf5e732ecdbd36bb", // v1.6.1-v1.6.3 / 6fb2fe85875d
  "bbb161b6ac7a2e78cef0c05835d0df6e7cee414a0056b67fe8f2231bfe8d9fd5", // v1.6.0 / 047ff9fb2cdb
  "e7cb57646b6a27c02568d3796bde84bbc65eec80d2ab349b77bbc2b7ea57e98c", // v1.6.0-m5 / de01bc936ff8
  "c7caf55a5838b6474f370b2e42a17fb8f72a61da7960e5e2d2dfa0b83aa51faf", // v1.3.0-v1.5.0 / 35e024c8bc40
  "e53e42ea74b4937b8c403bc60547d06dc7f40754af11016b78fc31aa89940d8e", // pre-release / 2a19fe8c0473
  "639cc7a6803d1dd8dcf1e71bb0e4af60525f6680fde362d1aa4507f59175588b", // v1.2 / e6b4e1799ed5
]);

export function normalizeSkillTextForDigest(text: string): string {
  return text.replace(/\r\n/g, "\n").trim();
}

export function sha256NormalizedSkillText(content: string): string {
  return createHash("sha256").update(normalizeSkillTextForDigest(content), "utf8").digest("hex");
}
