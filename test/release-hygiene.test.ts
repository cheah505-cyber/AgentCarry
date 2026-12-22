import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import { AGENTCARRY_VERSION } from "../dist/index.js";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");

function readRepoFile(relPath: string): string {
  return readFileSync(join(REPO_ROOT, relPath), "utf8");
}

describe("M0 release & CI security hygiene invariants", () => {
  const pkg = JSON.parse(readRepoFile("package.json")) as { version: string; name: string };
  const expectedTag = `v${pkg.version}`;
  const isStable = !pkg.version.includes("-");

  it("keeps compiled AGENTCARRY_VERSION in sync with package.json", () => {
    assert.equal(AGENTCARRY_VERSION, pkg.version);
  });

  it("keeps public docs aligned with package.json version without stale RC drift", () => {
    const publicDocs = [
      "SECURITY.md",
      "README.md",
      "README.zh-CN.md",
      "docs/CAPABILITIES.md",
      "docs/CAPABILITIES.zh-CN.md",
    ];

    for (const docPath of publicDocs) {
      const content = readRepoFile(docPath);
      assert.ok(
        content.includes(expectedTag),
        `${docPath} must reference current version ${expectedTag}`,
      );
      if (isStable) {
        assert.doesNotMatch(
          content,
          new RegExp(`v${pkg.version.replace(/\./g, "\\.")}-rc\\.\\d+`),
          `${docPath} must not contain stale release-candidate labels for stable ${expectedTag}`,
        );
      }
    }
  });

  it("enforces non-AI security hygiene, CodeQL, and provenance release workflows", () => {
    const ciWorkflow = readRepoFile(".github/workflows/ci.yml");
    assert.match(ciWorkflow, /npm audit --omit=dev/);
    assert.match(ciWorkflow, /npm pack --dry-run/);

    assert.ok(existsSync(join(REPO_ROOT, ".github/workflows/codeql.yml")));
    const codeqlWorkflow = readRepoFile(".github/workflows/codeql.yml");
    assert.match(codeqlWorkflow, /github\/codeql-action\/init@v3/);
    assert.match(codeqlWorkflow, /javascript-typescript/);
    assert.match(codeqlWorkflow, /security-events:\s*write/);

    assert.ok(existsSync(join(REPO_ROOT, ".github/workflows/release.yml")));
    const releaseWorkflow = readRepoFile(".github/workflows/release.yml");
    assert.match(releaseWorkflow, /id-token:\s*write/);
    assert.match(releaseWorkflow, /npm publish --provenance --access public/);
    assert.match(releaseWorkflow, /Verify tag matches package\.json version/);
    assert.match(releaseWorkflow, /npm run prepublishOnly/);
  });
});
