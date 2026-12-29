import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import assert from "node:assert/strict";

import { core, runCli } from "../dist/index.js";
import type { CliIo } from "../dist/cli/shared.js";

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();
}

function initTempGitRepo(root: string): void {
  runGit(root, ["init", "-b", "main"]);
  runGit(root, ["config", "user.name", "Test User"]);
  runGit(root, ["config", "user.email", "test@example.com"]);
  writeFileSync(join(root, "app.ts"), "export const v = 1;\n", "utf8");
  runGit(root, ["add", "app.ts"]);
  runGit(root, ["commit", "-m", "initial"]);
}

function makeMemoryIo(): { readonly io: CliIo; readonly out: () => string; readonly err: () => string } {
  let stdout = "";
  let stderr = "";
  return {
    io: {
      stdout: (s) => {
        stdout += s;
      },
      stderr: (s) => {
        stderr += s;
      },
      isInteractiveTty: true,
      confirmHumanApproval: () => true,
    },
    out: () => stdout,
    err: () => stderr,
  };
}

describe("PERF-SCALE-01 (R4): Batch A1–A3 snapshot integrity, capacity, doctor & prime dedup", () => {
  it("parseLsFilesVerboseStageZ handles SHA-1/SHA-256, special paths, flagged cap, unmerged gitlink rejection, and malformed input", () => {
    const sha1 = "a".repeat(40);
    const sha256 = "b".repeat(64);
    const gitlinkSha = "c".repeat(40);

    // 1. Clean mix of SHA-1, SHA-256, special path chars, and stage-0 gitlink
    const validRecords = Buffer.concat([
      Buffer.from(`H 100644 ${sha1} 0\tsrc/with space\tand\nnewline.ts\0`, "utf8"),
      Buffer.from(`H 100755 ${sha256} 0\tscripts/run-中文.sh\0`, "utf8"),
      Buffer.from(`M 100644 ${sha1} 2\tconflict/ours.ts\0`, "utf8"),
      Buffer.from(`M 100644 ${sha1} 3\tconflict/ours.ts\0`, "utf8"),
      Buffer.from(`H 160000 ${gitlinkSha} 0\tdeps/sub-a\0`, "utf8"),
    ]);
    const parsed = core.parseLsFilesVerboseStageZ(validRecords);
    assert.equal(parsed.flaggedPathCount, 0);
    assert.deepEqual(parsed.flaggedPathsSample, []);
    assert.deepEqual(parsed.gitlinks, [{ path: "deps/sub-a", gitlinkSha }]);

    // 2. Hidden flags count accurately while capping sample at 16
    const flaggedBufs: Buffer[] = [];
    for (let i = 0; i < 30; i += 1) {
      const tag = i % 2 === 0 ? "S" : "h";
      flaggedBufs.push(Buffer.from(`${tag} 100644 ${sha1} 0\tdir/file-${i}.ts\0`, "utf8"));
    }
    const flaggedParsed = core.parseLsFilesVerboseStageZ(Buffer.concat(flaggedBufs));
    assert.equal(flaggedParsed.flaggedPathCount, 30);
    assert.equal(flaggedParsed.flaggedPathsSample.length, 16);
    assert.equal(flaggedParsed.flaggedPathsSample[0], "S:dir/file-0.ts");
    assert.equal(flaggedParsed.flaggedPathsSample[1], "h:dir/file-1.ts");

    // 3. Unmerged gitlink (stage !== 0) is rejected fail-closed
    const unmergedGitlink = Buffer.from(`M 160000 ${gitlinkSha} 2\tdeps/sub-conflict\0`, "utf8");
    assert.throws(
      () => core.parseLsFilesVerboseStageZ(unmergedGitlink),
      (err: unknown) =>
        err instanceof core.VerificationGateError &&
        err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
        err.details?.snapshotFailureReason === "UNMERGED_GITLINK",
    );

    // 4. Truncated / malformed records fail closed
    for (const bad of [
      Buffer.from(`H 100644 ${sha1} 0\tmissing-nul.ts`, "utf8"),
      Buffer.from(`X 100644 ${sha1} 0\tbad-tag.ts\0`, "utf8"),
      Buffer.from(`H 100644 ${"a".repeat(41)} 0\tbad-oid-len.ts\0`, "utf8"),
      Buffer.from(`H 100999 ${sha1} 0\tbad-mode.ts\0`, "utf8"),
      Buffer.from(`H 100644 ${sha1} 4\tbad-stage.ts\0`, "utf8"),
      Buffer.from(`H 160000 ${gitlinkSha} 0\tbad\\slash\0`, "utf8"),
    ]) {
      assert.throws(
        () => core.parseLsFilesVerboseStageZ(bad),
        (err: unknown) =>
          err instanceof core.VerificationGateError &&
          err.code === "VERIFICATION_SNAPSHOT_REJECTED",
      );
    }
  });

  it("hashRegularFileUnderRoot matches full-read SHA-256 across multi-chunk files and enforces maxBytes", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-stream-hash-"));
    try {
      const payload = Buffer.alloc(200 * 1024);
      for (let i = 0; i < payload.length; i += 1) {
        payload[i] = (i * 31) & 0xff;
      }
      writeFileSync(join(tmp, "blob.bin"), payload);
      writeFileSync(join(tmp, "empty.txt"), "");

      const scratch = Buffer.allocUnsafe(64 * 1024);
      const expectedSha = createHash("sha256").update(payload).digest("hex");
      const hashed = core.hashRegularFileUnderRoot(tmp, "blob.bin", 256 * 1024, {
        allowEmpty: true,
        scratch,
      });
      assert.equal(hashed.contentSha256, expectedSha);
      assert.equal(hashed.size, payload.length);

      const readLegacy = core.readSmallRegularBytesUnderRoot(tmp, "blob.bin", 256 * 1024, {
        allowEmpty: true,
      });
      assert.equal(hashed.contentSha256, readLegacy.contentSha256);

      const emptyHashed = core.hashRegularFileUnderRoot(tmp, "empty.txt", 1024, {
        allowEmpty: true,
        scratch,
      });
      assert.equal(emptyHashed.size, 0);
      assert.equal(emptyHashed.contentSha256, createHash("sha256").update("").digest("hex"));

      assert.throws(
        () => core.hashRegularFileUnderRoot(tmp, "blob.bin", 64 * 1024, { scratch }),
        (err: unknown) => err instanceof core.UnsafeFileError && err.code === "FILE_TOO_LARGE",
      );
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("allows clean-tree lockfiles > 1 MiB (e.g. 2 MiB pnpm-lock.yaml and node_modules/.package-lock.json)", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-big-lock-"));
    try {
      initTempGitRepo(tmp);
      const bigLock = "a".repeat(2 * 1024 * 1024);
      writeFileSync(join(tmp, "pnpm-lock.yaml"), bigLock, "utf8");
      mkdirSync(join(tmp, "node_modules"), { recursive: true });
      writeFileSync(join(tmp, "node_modules", ".package-lock.json"), bigLock, "utf8");
      writeFileSync(join(tmp, ".gitignore"), "node_modules/\n", "utf8");
      runGit(tmp, ["add", "pnpm-lock.yaml", ".gitignore"]);
      runGit(tmp, ["commit", "-m", "add 2 MiB lockfile"]);

      const snap = core.computeWorktreeContentSnapshot(tmp, "refs/heads/main");
      const expectedSha = createHash("sha256").update(bigLock, "utf8").digest("hex");
      assert.equal(snap.ecosystemLockDigests["pnpm-lock.yaml"], expectedSha);
      assert.equal(snap.nodeModulesLockDigest, expectedSha);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("detects initialized submodule edits through merged ls-files -v --stage -z", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-submod-merged-"));
    try {
      const subSrc = join(tmp, "sub-src");
      const mainRepo = join(tmp, "main-repo");
      mkdirSync(subSrc, { recursive: true });
      mkdirSync(mainRepo, { recursive: true });
      initTempGitRepo(subSrc);
      initTempGitRepo(mainRepo);

      execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "add", subSrc, "deps/sub"], {
        cwd: mainRepo,
        stdio: ["ignore", "pipe", "pipe"],
      });
      runGit(mainRepo, ["commit", "-m", "add submodule"]);

      const snap1 = core.computeWorktreeContentSnapshot(mainRepo, "refs/heads/main");
      assert.equal(snap1.submoduleEntries.length, 1);
      assert.equal(snap1.submoduleEntries[0]?.path, "deps/sub");
      assert.equal(snap1.submoduleEntries[0]?.state, "initialized");

      appendFileSync(join(mainRepo, "deps/sub/app.ts"), "// mutated inside submodule\n", "utf8");
      const snap2 = core.computeWorktreeContentSnapshot(mainRepo, "refs/heads/main");
      assert.notEqual(snap2.contentTreeDigest, snap1.contentTreeDigest);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("narrows tryRunGitUtf8 to exit-1 for detached submodule HEAD and fails closed on non-1 symbolic-ref errors", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-submod-exit1-"));
    try {
      const subSrc = join(tmp, "sub-src");
      const mainRepo = join(tmp, "main-repo");
      mkdirSync(subSrc, { recursive: true });
      mkdirSync(mainRepo, { recursive: true });
      initTempGitRepo(subSrc);
      initTempGitRepo(mainRepo);

      execFileSync("git", ["-c", "protocol.file.allow=always", "submodule", "add", subSrc, "deps/sub"], {
        cwd: mainRepo,
        stdio: ["ignore", "pipe", "pipe"],
      });
      runGit(mainRepo, ["commit", "-m", "add submodule"]);

      // Branch HEAD vs detached HEAD (`git symbolic-ref --quiet HEAD` exits 1 -> detached:<sha>).
      const subDir = join(mainRepo, "deps/sub");
      const subHead = runGit(subDir, ["rev-parse", "HEAD"]);
      const branchSnap = core.computeWorktreeContentSnapshot(mainRepo, "refs/heads/main");
      runGit(subDir, ["checkout", "--detach", "HEAD"]);
      const detachedSnap = core.computeWorktreeContentSnapshot(mainRepo, "refs/heads/main");
      assert.equal(detachedSnap.submoduleEntries.length, 1);
      assert.equal(detachedSnap.submoduleEntries[0]?.state, "initialized");
      assert.equal(detachedSnap.submoduleEntries[0]?.headSha, subHead);
      assert.notEqual(
        detachedSnap.submoduleEntries[0]?.contentTreeDigest,
        branchSnap.submoduleEntries[0]?.contentTreeDigest,
      );

      // Non-1 exit from `git symbolic-ref --quiet HEAD` (e.g. status 128) must fail closed instead of falling back to detached.
      if (process.platform !== "win32") {
        const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
        const shimDir = join(tmp, "git-shim");
        mkdirSync(shimDir, { recursive: true });
        const shimPath = join(shimDir, "git");
        writeFileSync(
          shimPath,
          `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "symbolic-ref" ]; then
    echo "fatal: simulated git symbolic-ref failure" >&2
    exit 128
  fi
done
exec "${realGit}" "$@"
`,
          "utf8",
        );
        chmodSync(shimPath, 0o755);
        const origPath = process.env.PATH ?? "";
        process.env.PATH = `${shimDir}:${origPath}`;
        try {
          assert.throws(
            () => core.computeWorktreeContentSnapshot(mainRepo, "refs/heads/main"),
            (err: unknown) =>
              err instanceof core.VerificationGateError &&
              err.code === "VERIFICATION_SNAPSHOT_REJECTED",
          );
        } finally {
          process.env.PATH = origPath;
        }
      }
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it(
    "rejects POSIX backslash/non-UTF-8 filenames instead of collapsing to DELETED and differentiates non-UTF-8 symlink targets",
    { skip: process.platform === "win32" },
    () => {
      const tmp = mkdtempSync(join(tmpdir(), "ac-posix-path-"));
      try {
        const repo1 = join(tmp, "repo-backslash");
        mkdirSync(repo1, { recursive: true });
        initTempGitRepo(repo1);
        writeFileSync(join(repo1, "evil\\name.txt"), "secret\n", "utf8");
        assert.throws(
          () => core.computeWorktreeContentSnapshot(repo1, "refs/heads/main"),
          (err: unknown) =>
            err instanceof core.VerificationGateError &&
            err.code === "VERIFICATION_SNAPSHOT_REJECTED",
        );

        const repo2 = join(tmp, "repo-symlink");
        mkdirSync(repo2, { recursive: true });
        initTempGitRepo(repo2);
        const linkPath = join(repo2, "raw-link");
        symlinkSync(Buffer.from([0x74, 0x2d, 0x80]), linkPath);
        const digestA = core.computeWorktreeContentSnapshot(repo2, "refs/heads/main").contentTreeDigest;
        rmSync(linkPath);
        symlinkSync(Buffer.from([0x74, 0x2d, 0xff]), linkPath);
        const digestB = core.computeWorktreeContentSnapshot(repo2, "refs/heads/main").contentTreeDigest;
        assert.notEqual(digestA, digestB);
      } finally {
        rmSync(tmp, { recursive: true, force: true });
      }
    },
  );

  it("records task.complete_rejected audit when snapshot fails, catches provenance snapshot errors, and sanitizes CLI stderr", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-audit-sanitize-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      core.initProject({ cwd: repo, homeDir: acHome });
      runGit(repo, ["add", ".agentcarry/project.toml"]);
      runGit(repo, ["commit", "-m", "commit manifest"]);
      const humanActor = { actorId: "human:test", actorType: "human" as const, sourceOrigin: "test" };
      core.addScopedTask({
        cwd: repo,
        homeDir: acHome,
        taskId: "T-SNAP-1",
        title: "Verify snapshot rejection audit",
        acceptanceCommand: "node --version",
        actor: humanActor,
      });
      core.claimScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-SNAP-1", actor: humanActor });
      core.verifyScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-SNAP-1", actor: humanActor });

      // Introduce an oversized >4 MiB untracked file so snapshot rejects with VERIFICATION_SNAPSHOT_REJECTED.
      writeFileSync(join(repo, "oversized.bin"), Buffer.alloc(5 * 1024 * 1024, 0x42));

      assert.throws(
        () => core.completeScopedTask({ cwd: repo, homeDir: acHome, taskId: "T-SNAP-1", actor: humanActor }),
        (err: unknown) =>
          err instanceof core.VerificationGateError &&
          err.code === "VERIFICATION_SNAPSHOT_REJECTED" &&
          err.details?.auditRecorded === true,
      );

      // Provenance trailer catches snapshot rejection cleanly instead of throwing uncaught.
      const prov = core.generateProvenanceTrailer({ cwd: repo, homeDir: acHome, taskId: "T-SNAP-1" });
      assert.equal(prov.verified, false);
      assert.equal(prov.verifyValue, "unverified");
      assert.ok(!prov.reason?.includes("oversized.bin"));

      // CLI stderr sanitization on provenance & doctor commands
      const io1 = makeMemoryIo();
      const rc1 = runCli(
        ["provenance", "log", "--limit", "\x1b]0;owned\x07bad", "--cwd", repo, "--home", acHome],
        io1.io,
      );
      assert.equal(rc1, 2);
      assert.ok(!io1.err().includes("\x1b"));
      assert.ok(!io1.err().includes("owned"));

      const io2 = makeMemoryIo();
      const rc2 = runCli(
        ["provenance", "\x1b[31mbadsub\x1b[0m"],
        io2.io,
      );
      assert.equal(rc2, 2);
      assert.ok(!io2.err().includes("\x1b"));

      const io3 = makeMemoryIo();
      const rc3 = runCli(
        ["doctor", "--unknown-flag=\x1b]52;c;owned\x07"],
        io3.io,
      );
      assert.equal(rc3, 2);
      assert.ok(!io3.err().includes("\x1b"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("doctor --workspace marks failed git status probes as error with dirtyCount=null and branch=UNKNOWN", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-doc-ws-"));
    const ws = join(tmp, "ws");
    const brokenRepo = join(ws, "broken-repo");
    mkdirSync(join(brokenRepo, ".git"), { recursive: true });
    // Corrupt .git directory (no HEAD/objects) causes git status & rev-parse to fail.
    try {
      const report = core.runDoctor({
        cwd: tmp,
        workspaceDir: ws,
        skipDefaultGlobalConfigs: true,
      });
      assert.equal(report.ok, false);
      assert.ok(report.errorCount >= 1);
      assert.equal(report.workspaceRepos.length, 1);
      assert.equal(report.workspaceRepos[0]?.dirtyCount, null);
      assert.equal(report.workspaceRepos[0]?.branch, "UNKNOWN");
      assert.ok(report.findings.some((f) => f.ruleId === "WS-01" && f.severity === "error"));

      // Non-strict CLI must exit 1 when workspace git probe fails.
      const cliIo = makeMemoryIo();
      const rc = runCli(
        ["doctor", "--cwd", tmp, "--workspace", ws, "--skip-global-configs"],
        cliIo.io,
      );
      assert.equal(rc, 1);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("handles 15,000+ branch reflog entries (>1 MiB), renders unknown on probe failure, and preserves prime staticPrefixSha256", () => {
    const tmp = mkdtempSync(join(tmpdir(), "ac-prime-reflog-"));
    const acHome = join(tmp, "ac-home");
    const repo = join(tmp, "repo");
    mkdirSync(acHome, { recursive: true });
    mkdirSync(repo, { recursive: true });
    try {
      initTempGitRepo(repo);
      core.initProject({ cwd: repo, homeDir: acHome });

      // 1. Append 15,000 valid reflog entries (>1.5 MiB) -> H3b must succeed with lineage available
      const headSha = runGit(repo, ["rev-parse", "HEAD"]);
      const reflogFile = join(repo, ".git", "logs", "refs", "heads", "main");
      const lines: string[] = [];
      for (let i = 0; i < 15_000; i += 1) {
        lines.push(
          `${headSha} ${headSha} Test User <test@example.com> ${1700000000 + i} +0000\tcommit: synthetic entry ${i}\n`,
        );
      }
      appendFileSync(reflogFile, lines.join(""), "utf8");

      const probe = core.probeWorktreeRecoveryFingerprint(repo, "refs/heads/main", {
        timeoutMs: 5000,
        reflogBudgetMs: 3000,
      });
      assert.equal(probe.branchLineageStatus, "available");
      assert.ok(probe.branchReflogBirth !== null);
      assert.ok((probe.branchReflogCount ?? 0) >= 15_000);

      // 2. Verify prime --changed and --path produce identical staticPrefixSha256 and match changed paths
      appendFileSync(join(repo, "app.ts"), "// edited\n", "utf8");
      const primeChanged = core.primeScope({ cwd: repo, homeDir: acHome, changedPaths: true });
      const primeExplicit = core.primeScope({ cwd: repo, homeDir: acHome, paths: ["app.ts"] });
      assert.equal(primeChanged.staticPrefixSha256, primeExplicit.staticPrefixSha256);

      // 3. Verify currentlyProvable reports dirty=unknown and head=unknown when probes fail
      const bound = core.resolveBoundScope({ cwd: repo, homeDir: acHome });
      const fakeScope: core.ScopeRecord = {
        scopeId: bound.scopeId,
        projectId: bound.projectId,
        workspaceId: "local-default",
        cloneInstanceId: "c1",
        worktreeInstanceId: "w1",
        cloneRootPath: repo,
        worktreePath: repo,
        gitRef: "refs/heads/main",
        revision: 1,
        schemaVersion: 10,
        contentHash: "0".repeat(64),
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      };
      const snap = core.evaluateRecoverySnapshot({
        scope: fakeScope,
        tasks: [],
        activeHandoff: null,
        checkpoint: null,
        latestScopeCapsule: null,
        liveProbe: {
          gitRef: "refs/heads/main",
          refOk: true,
          gitHeadSha: core.UNBORN_HEAD,
          headOk: false,
          statusOk: false,
          branchReflogBirth: null,
          branchReflogCount: null,
          branchLineageStatus: "unavailable",
          dirtyCount: 0,
          dirtyPathsSample: [],
          stagedDiffDigest: "",
          worktreeFingerprint: "0".repeat(64),
          isCheckpointHeadAncestor: null,
          partial: true,
          degradedReason: "probe_timeout",
        },
      });
      assert.match(snap.currentlyProvable, /dirty=unknown/);
      assert.match(snap.currentlyProvable, /head=unknown/);
      assert.ok(!snap.currentlyProvable.includes("dirty=0"));
      assert.ok(!snap.currentlyProvable.includes("head=UNBORN"));
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});
