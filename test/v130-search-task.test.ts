import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "node:test";
import { runCli } from "../dist/cli/index.js";
import {
  AgentCarryStore, CORE_MIGRATIONS, StoreError, addScopedTask, cancelScopedTask, claimScopedTask,
  completeScopedTask, distillScopedMemory, generateProvenanceTrailer, initProject, inspectProvenanceLog,
  listScopedTasks, openNodeSqliteAdapter, primeScope, resolveBoundScope, runMigrations, suspendScopedTask,
  updateScopedTask, verifyScopedTask, type ActorContext,
} from "../dist/core/index.js";

const actor: ActorContext = { actorType: "human", actorId: "human:test", sourceOrigin: "test:v130" };

function fixture() {
  const root = mkdtempSync(join(tmpdir(), "ac-v130-"));
  const repo = join(root, "repo");
  const home = join(root, "home");
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: repo, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.local");
  git("config", "user.name", "Test");
  writeFileSync(join(repo, "README.md"), "# Test\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  initProject({ cwd: repo, homeDir: home, slug: "v130" });
  const scope = resolveBoundScope({ cwd: repo, homeDir: home });
  const cli = (...args: string[]) => {
    let stdout = "", stderr = "";
    const code = runCli([...args, "--cwd", repo, "--home", home], {
      stdout: (s) => { stdout += s; }, stderr: (s) => { stderr += s; },
    });
    return { code, stdout, stderr };
  };
  return { root, repo, home, scope, cli };
}

it("searches literal text read-only, isolates projects and excludes unsafe states by default", () => {
  const f = fixture();
  try {
    const db = openNodeSqliteAdapter(f.scope.dbPath);
    const store = new AgentCarryStore(db);
    const add = (entryId: string, title: string, body: string) => store.createMemoryEntry({
      entryId, projectId: f.scope.projectId, scopeId: f.scope.scopeId, tier: "L2_WARM", category: "convention",
      title, body, originWhy: "test reason", triggerCond: "during test", actor,
    });
    add("m_chinese", "任务", "needle newline\nother");
    add("m_percent", "percent %", "needle");
    add("m_under", "under_score", "needle");
    add("m_slash", "back\\slash", "needle");
    add("m_other", "unrelated", "needle");
    add("m_proposed", "proposed needle", "body");
    add("m_quarantine", "quarantine needle", "body");
    add("m_superseded", "superseded needle", "body");
    store.registerProject({ projectId: "other-project", slug: "other", canonicalRootPath: f.root, actor });
    store.createMemoryEntry({
      entryId: "m_foreign", projectId: "other-project", tier: "L2_WARM", category: "convention",
      title: "foreign needle", body: "body", originWhy: "reason", triggerCond: "during test", actor,
    });
    db.run("UPDATE memory_entries SET state = ? WHERE entry_id = ?", ["proposed", "m_proposed"]);
    db.run("UPDATE memory_entries SET state = ? WHERE entry_id = ?", ["quarantined", "m_quarantine"]);
    db.run("UPDATE memory_entries SET state = ? WHERE entry_id = ?", ["superseded", "m_superseded"]);
    const get = (query: string) => store.searchMemoryEntries(f.scope.projectId, { query }).map((m) => m.entryId);
    assert.deepEqual(get("任务"), ["m_chinese"]);
    assert.deepEqual(get("%"), ["m_percent"]);
    assert.deepEqual(get("_"), ["m_under"]);
    assert.deepEqual(get("\\"), ["m_slash"]);
    assert.ok(get("needle").includes("m_superseded"));
    assert.ok(!get("needle").includes("m_proposed") && !get("needle").includes("m_quarantine"));
    assert.deepEqual(store.searchMemoryEntries("other-project", { query: "needle" }).map((m) => m.entryId), ["m_foreign"]);
    assert.ok(!get("needle").includes("m_foreign"));
    assert.equal(store.searchMemoryEntries(f.scope.projectId, { query: "needle", tier: "L1_HOT" }).length, 0);
    assert.equal(store.searchMemoryEntries(f.scope.projectId, { query: "needle", category: "decision" }).length, 0);
    assert.equal(store.searchMemoryEntries(f.scope.projectId, { query: "needle", limit: 1 }).length, 1);
    assert.throws(() => store.searchMemoryEntries(f.scope.projectId, { query: " " }));
    assert.throws(() => store.searchMemoryEntries(f.scope.projectId, { query: "x".repeat(257) }));
    assert.throws(() => store.searchMemoryEntries(f.scope.projectId, { query: "x", limit: 101 }));
    db.run("UPDATE memory_entries SET title = ?, body = ? WHERE entry_id = ?", ["任务\u001btitle", "body\nline\u0007end", "m_chinese"]);
    db.close();
    const readonly = openNodeSqliteAdapter(f.scope.dbPath, { readOnly: true });
    assert.equal(new AgentCarryStore(readonly).searchMemoryEntries(f.scope.projectId, { query: "%" }).length, 1);
    readonly.close();
    const primeBefore = primeScope({ cwd: f.repo, homeDir: f.home }).fullText;
    const json = f.cli("memory", "search", "needle", "--state", "quarantined", "--json");
    assert.equal(json.code, 0, json.stderr);
    assert.equal(JSON.parse(json.stdout).entries[0].entryId, "m_quarantine");
    const text = f.cli("memory", "search", "needle", "--state", "quarantined");
    assert.match(text.stdout, /\[quarantined\]/);
    assert.match(f.cli("memory", "search", "needle", "--state", "superseded").stdout, /\[superseded\]/);
    const filtered = f.cli("memory", "search", "needle", "--tier", "L2_WARM", "--category", "convention", "--limit", "1", "--json");
    assert.equal(filtered.code, 0, filtered.stderr);
    assert.equal(JSON.parse(filtered.stdout).count, 1);
    assert.equal(JSON.parse(filtered.stdout).limit, 1);
    const clean = f.cli("memory", "search", "任务");
    assert.equal(clean.stdout.trim().split("\n").length, 1);
    assert.doesNotMatch(clean.stdout, /[\u001b\u0007]/);
    assert.equal(f.cli("memory", "search", " ").code, 2);
    assert.equal(f.cli("memory", "search", "needle", "--limit", "101").code, 2);
    assert.equal(f.cli("memory", "search", "needle", "--tier", "invalid").code, 2);
    assert.equal(f.cli("memory", "search", "needle", "--state", "invalid").code, 2);
    assert.equal(f.cli("memory", "search", "needle", "--category", "invalid").code, 2);
    assert.equal(primeScope({ cwd: f.repo, homeDir: f.home }).fullText, primeBefore);
    const legacyPath = join(f.root, "legacy.db");
    const legacy = openNodeSqliteAdapter(legacyPath);
    runMigrations(legacy, CORE_MIGRATIONS.filter((m) => m.version <= 3));
    legacy.close();
    const legacyRead = openNodeSqliteAdapter(legacyPath, { readOnly: true });
    assert.deepEqual(new AgentCarryStore(legacyRead).searchMemoryEntries("project", { query: "x" }), []);
    legacyRead.close();
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("updates task metadata and cancels only permitted states with atomic audit and CLI filtering", () => {
  const f = fixture();
  try {
    const db = openNodeSqliteAdapter(f.scope.dbPath);
    const store = new AgentCarryStore(db);
    const common = { projectId: f.scope.projectId, scopeId: f.scope.scopeId, actor };
    const first = store.createTask({ ...common, taskId: "t_ready", title: "Ready" }).record;
    const updated = store.updateTask({ ...common, taskId: first.taskId, expectedRevision: 1, adrRef: "README.md", title: "Changed" }).record;
    assert.equal(updated.adrRef, "README.md");
    assert.notEqual(updated.contentHash, first.contentHash);
    assert.throws(() => store.updateTask({ ...common, taskId: first.taskId, expectedRevision: 1, title: "stale" }));
    const cancel = { ...common, taskId: first.taskId, expectedRevision: 2, reason: "obsolete", idempotencyKey: "cancel-one" };
    const cancelled = store.cancelTask(cancel);
    assert.equal(cancelled.record.status, "archived");
    assert.equal(cancelled.record.revision, 3);
    assert.notEqual(cancelled.record.contentHash, updated.contentHash);
    assert.equal(store.cancelTask(cancel).replayed, true);
    assert.equal(store.listScopeAuditEvents(f.scope.projectId, f.scope.scopeId, first.taskId).at(-1)?.eventType, "task.cancelled");
    assert.throws(() => store.cancelTask({ ...cancel, expectedRevision: 3, idempotencyKey: "other" }));
    store.createTask({ ...common, taskId: "t_progress", title: "Active" });
    store.claimTask({ ...common, taskId: "t_progress", expectedRevision: 1 });
    assert.throws(() => store.cancelTask({ ...common, taskId: "t_progress", expectedRevision: 2, reason: "stop" }), /suspend/);
    store.updateTask({ ...common, taskId: "t_progress", expectedRevision: 2, status: "suspended" });
    assert.equal(store.cancelTask({ ...common, taskId: "t_progress", expectedRevision: 3, reason: "stop" }).record.status, "archived");
    const secret = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
    store.createTask({ ...common, taskId: "t_secret", title: "Safe" });
    assert.throws(() => store.cancelTask({ ...common, taskId: "t_secret", expectedRevision: 1, reason: secret }), /secret/i);
    assert.equal(store.getTask(f.scope.projectId, f.scope.scopeId, "t_secret")?.status, "ready");
    assert.equal(store.listScopeAuditEvents(f.scope.projectId, f.scope.scopeId, "t_secret").at(-1)?.eventType, "task.write_blocked_secret");
    assert.throws(() => store.updateTask({ ...common, taskId: "t_secret", expectedRevision: 1, adrRef: secret }), /secret/i);
    assert.equal(store.listScopeAuditEvents(f.scope.projectId, f.scope.scopeId, "t_secret").at(-1)?.eventType, "task.write_blocked_secret");
    assert.throws(() => store.updateTask({ ...common, taskId: "t_secret", expectedRevision: 1, title: secret }), /secret/i);
    assert.ok(!JSON.stringify(store.listScopeAuditEvents(f.scope.projectId, f.scope.scopeId, "t_secret")).includes(secret));
    for (const contaminated of [
      { ...common, actor: { ...actor, actorId: secret } },
      { ...common, actor: { ...actor, sourceOrigin: secret } },
      { ...common, idempotencyKey: secret },
    ]) {
      assert.throws(() => store.cancelTask({ ...contaminated, taskId: "t_secret", expectedRevision: 1, reason: "safe" }), /secret/i);
      assert.equal(store.getTask(f.scope.projectId, f.scope.scopeId, "t_secret")?.status, "ready");
    }
    assert.ok(!JSON.stringify(store.listScopeAuditEvents(f.scope.projectId, f.scope.scopeId, "t_secret")).includes(secret));
    db.close();
    assert.equal(f.cli("task", "update", "t_secret", "--title", "New").code, 2);
    assert.equal(f.cli("task", "update", "t_secret", "--expected-revision", "1").code, 2);
    assert.equal(f.cli("task", "update", "t_secret", "--expected-revision", "1", "--adr-ref", "../escape").code, 1);
    assert.equal(f.cli("task", "update", "t_secret", "--expected-revision", "1", "--adr-ref", join(f.root, "outside")).code, 1);
    assert.equal(f.cli("task", "update", "t_secret", "--expected-revision", "1", "--status", "ready").code, 2);
    assert.equal(f.cli("task", "cancel", "t_secret", "--reason", " ").code, 2);
    assert.equal(f.cli("task", "cancel", "t_secret", "--reason", "x".repeat(501)).code, 2);
    assert.equal(f.cli("task", "update", "t_secret", "--expected-revision", "1", "--adr-ref", "README.md").code, 0);
    assert.equal(f.cli("task", "update", "t_secret", "--expected-revision", "1", "--title", "Stale").code, 1);
    assert.equal(f.cli("task", "update", "t_secret", "--expected-revision", "2", "--clear-adr-ref").code, 0);
    assert.equal(f.cli("task", "cancel", "t_secret", "--reason", "not needed", "--expected-revision", "3").code, 0);
    assert.equal(f.cli("task", "list", "--all", "--status", "archived").code, 2);
    assert.doesNotMatch(f.cli("task", "list").stdout, /t_secret/);
    assert.match(f.cli("task", "list", "--all").stdout, /t_secret/);
    assert.match(f.cli("task", "list", "--status", "archived").stdout, /t_secret/);
    assert.doesNotMatch(f.cli("task", "list", "--status", "done").stdout, /t_secret/);
    assert.equal(f.cli("task", "list", "--status", "invalid").code, 2);
    assert.equal(listScopedTasks({ cwd: f.repo, homeDir: f.home }).tasks.length, 3);
    assert.doesNotMatch(primeScope({ cwd: f.repo, homeDir: f.home }).fullText, /t_secret/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("retains verified history after cancellation without generating a verified trailer or distillation input", () => {
  const f = fixture();
  try {
    const git = (...args: string[]) => execFileSync("git", args, { cwd: f.repo, stdio: "ignore" });
    writeFileSync(join(f.repo, "check.mjs"), "console.log('ok');\n");
    git("add", ".");
    git("commit", "-qm", "fixture setup");
    const options = { cwd: f.repo, homeDir: f.home, taskId: "t_history", actor };
    addScopedTask({ ...options, title: "Historical task", acceptanceCommand: "node check.mjs" });
    claimScopedTask(options);
    verifyScopedTask(options);
    const activeDb = openNodeSqliteAdapter(f.scope.dbPath);
    const activeStore = new AgentCarryStore(activeDb);
    const activeBefore = activeStore.getTask(f.scope.projectId, f.scope.scopeId, "t_history")!;
    const activeEdited = activeStore.updateTask({
      projectId: f.scope.projectId, scopeId: f.scope.scopeId, taskId: "t_history", expectedRevision: activeBefore.revision,
      title: "Active edited", priority: "P2", adrRef: "README.md", actor,
    }).record;
    assert.equal(activeEdited.claimedByActorId, activeBefore.claimedByActorId);
    assert.equal(activeEdited.claimedAt, activeBefore.claimedAt);
    assert.equal(activeEdited.verificationEvidenceJson, activeBefore.verificationEvidenceJson);
    assert.equal(activeEdited.acceptanceCommand, activeBefore.acceptanceCommand);
    assert.equal(activeEdited.maxVerifyAttempts, activeBefore.maxVerifyAttempts);
    activeDb.close();
    const trailer = generateProvenanceTrailer(options);
    assert.equal(trailer.verified, true);
    git("commit", "--allow-empty", "-qm", `history\n\n${trailer.trailerBlock}`);
    const before = inspectProvenanceLog({ cwd: f.repo, homeDir: f.home, taskId: "t_history" });
    assert.equal(before.commits[0]?.status, "evidence_matched");
    const suspended = suspendScopedTask(options);
    const evidence = suspended.record.verificationEvidenceJson;
    assert.ok(evidence);
    const db = openNodeSqliteAdapter(f.scope.dbPath);
    const store = new AgentCarryStore(db);
    const edited = store.updateTask({
      projectId: f.scope.projectId, scopeId: f.scope.scopeId, taskId: "t_history",
      expectedRevision: suspended.record.revision, title: "Historical edited", priority: "P0", adrRef: "README.md", actor,
    }).record;
    assert.equal(edited.claimedByActorId, suspended.record.claimedByActorId);
    assert.equal(edited.claimedAt, suspended.record.claimedAt);
    assert.equal(edited.verificationEvidenceJson, evidence);
    assert.equal(edited.acceptanceCommand, suspended.record.acceptanceCommand);
    assert.equal(edited.maxVerifyAttempts, suspended.record.maxVerifyAttempts);
    db.close();
    const cancel = f.cli("task", "cancel", "t_history", "--reason", "cancelled", "--idempotency-key", "history-key", "--json");
    assert.equal(cancel.code, 0, cancel.stderr);
    const record = JSON.parse(cancel.stdout).record;
    assert.equal(record.verificationEvidenceJson, evidence);
    const replay = f.cli("task", "cancel", "t_history", "--reason", "cancelled", "--idempotency-key", "history-key", "--json");
    assert.equal(replay.code, 0, replay.stderr);
    assert.equal(JSON.parse(replay.stdout).replayed, true);
    assert.equal(generateProvenanceTrailer(options).verifyValue, "unverified");
    assert.equal(inspectProvenanceLog({ cwd: f.repo, homeDir: f.home, taskId: "t_history" }).commits[0]?.status, "evidence_matched");
    assert.equal(distillScopedMemory({ cwd: f.repo, homeDir: f.home, actor, dryRun: true }).scannedVerifiedTasks, 0);
    assert.doesNotMatch(primeScope({ cwd: f.repo, homeDir: f.home }).fullText, /t_history/);
    const done = { ...options, taskId: "t_done" };
    addScopedTask({ ...done, title: "Done task", acceptanceCommand: "node check.mjs" });
    claimScopedTask(done);
    verifyScopedTask(done);
    const completed = completeScopedTask(done).record;
    const doneDb = openNodeSqliteAdapter(f.scope.dbPath);
    const doneStore = new AgentCarryStore(doneDb);
    assert.throws(() => doneStore.cancelTask({
      projectId: f.scope.projectId, scopeId: f.scope.scopeId, taskId: "t_done",
      expectedRevision: completed.revision, reason: "too late", actor,
    }), (err: unknown) => err instanceof StoreError && err.code === "INVALID_STATUS_TRANSITION" && /terminal state/.test(err.message) && !/suspend/.test(err.message));
    assert.throws(() => doneStore.updateTask({
      projectId: f.scope.projectId, scopeId: f.scope.scopeId, taskId: "t_done",
      expectedRevision: completed.revision, title: "No", actor,
    }), /terminal state/);
    doneDb.close();
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

it("closes v1.3.0 dual-blind audit regressions across search, ADR secret gate, replay, and list UX", () => {
  const f = fixture();
  try {
    const db = openNodeSqliteAdapter(f.scope.dbPath);
    const store = new AgentCarryStore(db);
    // Search: origin_why + trigger_cond matching, Bidi stripping, dash query, NUL rejection, codepoint limit.
    store.createMemoryEntry({
      entryId: "mem_why",
      projectId: f.scope.projectId,
      tier: "L3_COLD",
      category: "decision",
      title: `Bidi\u202eTitle`,
      body: "Plain body with -dash-needle",
      originWhy: "adr:DEC-SEARCH-WHY unique reason",
      triggerCond: "Editing src/special-trigger/** path",
      actor,
    });
    assert.equal(store.searchMemoryEntries(f.scope.projectId, { query: "DEC-SEARCH-WHY" }).length, 1);
    assert.equal(store.searchMemoryEntries(f.scope.projectId, { query: "special-trigger" }).length, 1);
    assert.throws(
      () => store.searchMemoryEntries(f.scope.projectId, { query: "\0anything" }),
      (err: unknown) => err instanceof StoreError && err.code === "INVALID_MEMORY_ENTRY",
    );
    assert.throws(
      () => store.searchMemoryEntries(f.scope.projectId, { query: "needle\0tail" }),
      (err: unknown) => err instanceof StoreError && err.code === "INVALID_MEMORY_ENTRY",
    );
    // 129 emoji = 258 UTF-16 code units but 129 Unicode code points (<= 256 allowed); 257 rejected.
    assert.equal(store.searchMemoryEntries(f.scope.projectId, { query: "😀".repeat(129) }).length, 0);
    assert.throws(
      () => store.searchMemoryEntries(f.scope.projectId, { query: "😀".repeat(257) }),
      (err: unknown) => err instanceof StoreError && err.code === "INVALID_MEMORY_ENTRY",
    );
    db.close();

    const bidiCli = f.cli("memory", "search", "DEC-SEARCH-WHY");
    assert.equal(bidiCli.code, 0, bidiCli.stderr);
    assert.ok(!bidiCli.stdout.includes("\u202e"));
    let dashOut = "";
    let dashErr = "";
    const dashCode = runCli(
      ["memory", "search", "--cwd", f.repo, "--home", f.home, "--", "-dash-needle"],
      { stdout: (s) => { dashOut += s; }, stderr: (s) => { dashErr += s; } },
    );
    assert.equal(dashCode, 0, dashErr);
    assert.match(dashOut, /mem_why/);
    assert.match(f.cli("memory", "search", "nonexistent-needle-xyz").stdout, /No memory entries matched\./);

    // ADR secret gate: secret in nonexistent or traversal --adr-ref must be blocked & audited without echoing plaintext (H1).
    addScopedTask({ cwd: f.repo, homeDir: f.home, taskId: "t_adr", title: "ADR task", actor });
    const fakeSecret = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
    const badUpdate = f.cli(
      "task", "update", "t_adr", "--expected-revision", "1",
      "--adr-ref", `docs/missing-${fakeSecret}.md`,
    );
    assert.equal(badUpdate.code, 1);
    assert.ok(!badUpdate.stderr.includes(fakeSecret));
    assert.match(badUpdate.stderr, /secret pattern detected/i);
    const badAdd = f.cli("task", "add", "Bad ADR add", "--adr-ref", `../${fakeSecret}.md`);
    assert.equal(badAdd.code, 1);
    assert.ok(!badAdd.stderr.includes(fakeSecret));
    assert.match(badAdd.stderr, /secret pattern detected/i);

    // Verify task.write_blocked_secret was recorded without leaking plaintext.
    const auditDb = openNodeSqliteAdapter(f.scope.dbPath);
    const auditStore = new AgentCarryStore(auditDb);
    const blockedEvents = auditStore
      .listScopeAuditEvents(f.scope.projectId, f.scope.scopeId)
      .filter((e) => e.eventType === "task.write_blocked_secret");
    assert.ok(blockedEvents.length >= 2);
    assert.ok(!JSON.stringify(blockedEvents).includes(fakeSecret));

    // Repository adrRef normalization & shape guard (M-1) + non-string cancel reason guard (L3).
    const trimmed = auditStore.updateTask({
      projectId: f.scope.projectId, scopeId: f.scope.scopeId, taskId: "t_adr",
      expectedRevision: 1, adrRef: "   ", actor,
    }).record;
    assert.equal(trimmed.adrRef, null);
    assert.throws(
      () => auditStore.updateTask({
        projectId: f.scope.projectId, scopeId: f.scope.scopeId, taskId: "t_adr",
        expectedRevision: 2, adrRef: "../outside.md", actor,
      }),
      (err: unknown) => err instanceof StoreError && err.code === "INVALID_TASK",
    );
    assert.throws(
      () => auditStore.cancelTask({
        projectId: f.scope.projectId, scopeId: f.scope.scopeId, taskId: "t_adr",
        expectedRevision: 2, reason: null as unknown as string, actor,
      }),
      (err: unknown) => err instanceof StoreError && err.code === "INVALID_TASK",
    );
    auditDb.close();

    // Idempotent ADR update replay still succeeds after the ADR file is deleted (M2).
    const adrPath = join(f.repo, "docs-adr-replay.md");
    writeFileSync(adrPath, "# ADR Replay\n");
    const firstUpd = updateScopedTask({
      cwd: f.repo, homeDir: f.home, taskId: "t_adr", expectedRevision: 2,
      adrRef: "docs-adr-replay.md", actor, idempotencyKey: "adr-replay-key",
    });
    assert.equal(firstUpd.replayed, false);
    unlinkSync(adrPath);
    const secondUpd = updateScopedTask({
      cwd: f.repo, homeDir: f.home, taskId: "t_adr", expectedRevision: 2,
      adrRef: "docs-adr-replay.md", actor, idempotencyKey: "adr-replay-key",
    });
    assert.equal(secondUpd.replayed, true);
    assert.equal(secondUpd.record.adrRef, "docs-adr-replay.md");

    // Cancel task + list hidden-history empty hint (M-6 / L1) + idempotency conflict with different reason.
    cancelScopedTask({
      cwd: f.repo, homeDir: f.home, taskId: "t_adr", reason: "done with fixture",
      actor, idempotencyKey: "cancel-audit-key",
    });
    assert.throws(
      () => cancelScopedTask({
        cwd: f.repo, homeDir: f.home, taskId: "t_adr", reason: "different reason",
        actor, idempotencyKey: "cancel-audit-key",
      }),
      /Idempotency|conflict/i,
    );
    const hiddenHint = f.cli("task", "list");
    assert.equal(hiddenHint.code, 0);
    assert.match(hiddenHint.stdout, /1 done\/archived hidden; use --all to view/);
    const explicitEmpty = f.cli("task", "list", "--status", "ready");
    assert.equal(explicitEmpty.code, 0);
    assert.match(explicitEmpty.stdout, /No ready tasks in scope/);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});
