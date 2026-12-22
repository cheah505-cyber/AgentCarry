import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Worker } from "node:worker_threads";

import { core } from "../dist/index.js";

const {
  AgentCarryStore,
  CORE_MIGRATIONS,
  IdempotencyConflictError,
  RevisionConflictError,
  ScopeMismatchError,
  StoreError,
  TaskClaimConflictError,
  openNodeSqliteAdapter,
  runMigrations,
} = core;

const HUMAN_ACTOR = {
  actorType: "human" as const,
  actorId: "human:will",
  sourceOrigin: "cli",
};

const AGENT_CLAUDE = {
  actorType: "agent" as const,
  actorId: "claude-code:sess-1",
  sourceOrigin: "mcp",
};

const AGENT_CODEX = {
  actorType: "agent" as const,
  actorId: "codex-cli:sess-2",
  sourceOrigin: "cli",
};

function withTempDb<T>(fn: (dbPath: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), "agentcarry-ac003-"));
  const dbPath = join(dir, "state.db");
  try {
    return fn(dbPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function withTempDbAsync<T>(fn: (dbPath: string) => Promise<T>): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "agentcarry-ac003-"));
  const dbPath = join(dir, "state.db");
  try {
    return await fn(dbPath);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function seedProjectAndScopes(store: InstanceType<typeof AgentCarryStore>) {
  store.registerProject({
    projectId: "proj-1",
    slug: "agentcarry",
    canonicalRootPath: "/repo/agentcarry",
    actor: HUMAN_ACTOR,
    idempotencyKey: "seed-proj-1",
  });
  store.registerScope({
    scopeId: "scope-main",
    projectId: "proj-1",
    cloneInstanceId: "clone_main_1",
    worktreeInstanceId: "wt_main_1",
    cloneRootPath: "/repo/agentcarry",
    worktreePath: "/repo/agentcarry",
    gitRef: "refs/heads/main",
    actor: HUMAN_ACTOR,
    idempotencyKey: "seed-scope-main",
  });
  store.registerScope({
    scopeId: "scope-hotfix",
    projectId: "proj-1",
    cloneInstanceId: "clone_main_1",
    worktreeInstanceId: "wt_hotfix_2",
    cloneRootPath: "/repo/agentcarry",
    worktreePath: "/repo/agentcarry-hotfix",
    gitRef: "refs/heads/hotfix",
    actor: HUMAN_ACTOR,
    idempotencyKey: "seed-scope-hotfix",
  });
}

describe("AC-003 DbAdapter, idempotent migrations, and State-First store", () => {
  it("does not permit an active claim to be bypassed by generic updates", () => {
    const db = openNodeSqliteAdapter(":memory:");
    try {
      runMigrations(db);
      const store = new AgentCarryStore(db);
      seedProjectAndScopes(store);
      store.createTask({ taskId: "guard", projectId: "proj-1", scopeId: "scope-main", title: "Guard", actor: HUMAN_ACTOR });
      const claimed = store.claimTask({ taskId: "guard", projectId: "proj-1", scopeId: "scope-main", expectedRevision: 1, actor: AGENT_CLAUDE }).record;
      for (const status of ["ready", "archived"] as const) {
        assert.throws(
          () => store.updateTask({ taskId: "guard", projectId: "proj-1", scopeId: "scope-main", expectedRevision: claimed.revision, status: status as unknown as "ready", actor: HUMAN_ACTOR }),
          (error: unknown) => error instanceof StoreError && error.code === "INVALID_STATUS_TRANSITION",
        );
      }
      const updated = store.updateTask({ taskId: "guard", projectId: "proj-1", scopeId: "scope-main", expectedRevision: claimed.revision, title: "Updated", actor: HUMAN_ACTOR }).record;
      assert.equal(updated.claimedByActorId, claimed.claimedByActorId);
      assert.equal(updated.claimedAt, claimed.claimedAt);
      assert.equal(updated.verificationEvidenceJson, claimed.verificationEvidenceJson);
    } finally {
      db.close();
    }
  });
  it("runs migrations idempotently and enables WAL + recursive_triggers on file-backed SQLite", () => {
    withTempDb((dbPath) => {
      const db = openNodeSqliteAdapter(dbPath);
      try {
        const first = runMigrations(db);
        const second = runMigrations(db);
        const third = runMigrations(db);

        assert.deepEqual(first.appliedVersions, [1, 2, 3, 4, 5, 6, 7, 8, 9]);
        assert.equal(first.currentVersion, 9);
        assert.deepEqual(second.appliedVersions, []);
        assert.equal(second.currentVersion, 9);
        assert.deepEqual(third.appliedVersions, []);

        const journal = db.get<{ journal_mode: string }>("PRAGMA journal_mode;");
        assert.equal(journal?.journal_mode.toLowerCase(), "wal");

        const recTrig = db.get<{ recursive_triggers: number }>("PRAGMA recursive_triggers;");
        assert.equal(Number(recTrig?.recursive_triggers), 1);
      } finally {
        db.close();
      }
    });
  });

  it("enforces strict idempotency: rejects empty key, actor/scope/payload changes, and returns original snapshot on replay", () => {
    const db = openNodeSqliteAdapter(":memory:");
    try {
      runMigrations(db);
      const store = new AgentCarryStore(db);
      seedProjectAndScopes(store);

      // Empty / whitespace idempotency key must be rejected.
      assert.throws(
        () =>
          store.createTask({
            taskId: "AC-EMPTY-KEY",
            projectId: "proj-1",
            scopeId: "scope-main",
            title: "Bad key",
            actor: HUMAN_ACTOR,
            idempotencyKey: "   ",
          }),
        (err: unknown) => err instanceof StoreError && err.code === "INVALID_IDEMPOTENCY_KEY",
      );

      const firstCreate = store.createTask({
        taskId: "AC-101",
        projectId: "proj-1",
        scopeId: "scope-main",
        title: "Implement scope resolver",
        priority: "P0",
        actor: HUMAN_ACTOR,
        idempotencyKey: "req-create-101",
      });

      // Advance entity to revision 2 before replaying the rev-1 request.
      const updated = store.updateTask({
        projectId: "proj-1",
        scopeId: "scope-main",
        taskId: "AC-101",
        expectedRevision: 1,
        title: "Updated title at rev 2",
        actor: AGENT_CLAUDE,
      });
      assert.equal(updated.record.revision, 2);

      // Replay must return the original rev-1 snapshot tied to firstCreate.eventId (H3).
      const dupCreate = store.createTask({
        taskId: "AC-101",
        projectId: "proj-1",
        scopeId: "scope-main",
        title: "Implement scope resolver",
        priority: "P0",
        actor: HUMAN_ACTOR,
        idempotencyKey: "req-create-101",
      });
      assert.equal(dupCreate.replayed, true);
      assert.equal(dupCreate.eventId, firstCreate.eventId);
      assert.equal(dupCreate.record.revision, 1);
      assert.equal(dupCreate.record.title, "Implement scope resolver");

      // Reusing same key with different actor must be rejected (H3).
      assert.throws(
        () =>
          store.createTask({
            taskId: "AC-101",
            projectId: "proj-1",
            scopeId: "scope-main",
            title: "Implement scope resolver",
            priority: "P0",
            actor: AGENT_CODEX,
            idempotencyKey: "req-create-101",
          }),
        IdempotencyConflictError,
      );

      // Reusing same key across another scope must be rejected and not leak records.
      assert.throws(
        () =>
          store.createTask({
            taskId: "AC-101",
            projectId: "proj-1",
            scopeId: "scope-hotfix",
            title: "Implement scope resolver",
            priority: "P0",
            actor: HUMAN_ACTOR,
            idempotencyKey: "req-create-101",
          }),
        IdempotencyConflictError,
      );

      // Reusing same key with tampered payload must be rejected.
      assert.throws(
        () =>
          store.createTask({
            taskId: "AC-101",
            projectId: "proj-1",
            scopeId: "scope-main",
            title: "Tampered title with reused key",
            priority: "P0",
            actor: HUMAN_ACTOR,
            idempotencyKey: "req-create-101",
          }),
        IdempotencyConflictError,
      );
    } finally {
      db.close();
    }
  });

  it("prevents duplicate claims across two WAL connections and concurrent worker threads", async () => {
    await withTempDbAsync(async (dbPath) => {
      const setupDb = openNodeSqliteAdapter(dbPath);
      try {
        runMigrations(setupDb);
        const setupStore = new AgentCarryStore(setupDb);
        seedProjectAndScopes(setupStore);
        setupStore.createTask({
          taskId: "AC-RACE-1",
          projectId: "proj-1",
          scopeId: "scope-main",
          title: "Contested task",
          actor: HUMAN_ACTOR,
        });
      } finally {
        setupDb.close();
      }

      const dbA = openNodeSqliteAdapter(dbPath);
      const dbB = openNodeSqliteAdapter(dbPath);
      try {
        const storeA = new AgentCarryStore(dbA);
        const storeB = new AgentCarryStore(dbB);

        const win = storeA.claimTask({
          projectId: "proj-1",
          scopeId: "scope-main",
          taskId: "AC-RACE-1",
          expectedRevision: 1,
          actor: AGENT_CLAUDE,
        });
        assert.equal(win.record.claimedByActorId, AGENT_CLAUDE.actorId);

        assert.throws(
          () =>
            storeB.claimTask({
              projectId: "proj-1",
              scopeId: "scope-main",
              taskId: "AC-RACE-1",
              expectedRevision: 1,
              actor: AGENT_CODEX,
            }),
          TaskClaimConflictError,
        );
      } finally {
        dbA.close();
        dbB.close();
      }

      const seed2 = openNodeSqliteAdapter(dbPath);
      try {
        const store = new AgentCarryStore(seed2);
        store.createTask({
          taskId: "AC-RACE-2",
          projectId: "proj-1",
          scopeId: "scope-main",
          title: "Parallel thread contested task",
          actor: HUMAN_ACTOR,
        });
      } finally {
        seed2.close();
      }

      const distIndexUrl = new URL("../dist/index.js", import.meta.url).href;
      const workerCode = `
        import { parentPort, workerData } from "node:worker_threads";
        const { core } = await import(workerData.distIndexUrl);
        const db = core.openNodeSqliteAdapter(workerData.dbPath, { busyTimeoutMs: 5000 });
        try {
          const store = new core.AgentCarryStore(db);
          const result = store.claimTask({
            projectId: "proj-1",
            scopeId: "scope-main",
            taskId: "AC-RACE-2",
            expectedRevision: 1,
            actor: { actorType: "agent", actorId: workerData.actorId, sourceOrigin: "cli" },
          });
          parentPort.postMessage({ ok: true, actorId: result.record.claimedByActorId });
        } catch (err) {
          parentPort.postMessage({ ok: false, code: err?.code ?? "UNKNOWN", message: String(err?.message ?? err) });
        } finally {
          db.close();
        }
      `;

      const runWorker = (actorId: string) =>
        new Promise<{ ok: boolean; actorId?: string; code?: string; message?: string }>(
          (resolve, reject) => {
            const worker = new Worker(workerCode, {
              eval: true,
              workerData: { dbPath, distIndexUrl, actorId },
            });
            worker.once("message", resolve);
            worker.once("error", reject);
          },
        );

      const [res1, res2] = await Promise.all([
        runWorker("worker-claude"),
        runWorker("worker-codex"),
      ]);

      const winners = [res1, res2].filter((r) => r.ok);
      const losers = [res1, res2].filter((r) => !r.ok);
      assert.equal(winners.length, 1);
      assert.equal(losers.length, 1);
      assert.equal(losers[0]?.code, "TASK_CLAIM_CONFLICT");

      const verifyDb = openNodeSqliteAdapter(dbPath);
      try {
        const verifyStore = new AgentCarryStore(verifyDb);
        const finalTask = verifyStore.getTask("proj-1", "scope-main", "AC-RACE-2");
        assert.equal(finalTask?.status, "in_progress");
        assert.equal(finalTask?.revision, 2);
        assert.equal(finalTask?.claimedByActorId, winners[0]?.actorId);

        const claimEvents = verifyStore
          .listScopeAuditEvents("proj-1", "scope-main", "AC-RACE-2")
          .filter((evt) => evt.eventType === "task.claimed");
        assert.equal(claimEvents.length, 1);
      } finally {
        verifyDb.close();
      }
    });
  });

  it("rolls back state + audit on adapter fault, supports nested SAVEPOINT rollback, and rejects async transaction callbacks", () => {
    const rawDb = openNodeSqliteAdapter(":memory:");
    try {
      runMigrations(rawDb);

      let failNextAuditInsert = false;
      const faultyDb: core.DbAdapter = {
        exec: (sql) => rawDb.exec(sql),
        get: (sql, params) => rawDb.get(sql, params),
        all: (sql, params) => rawDb.all(sql, params),
        run: (sql, params) => {
          const result = rawDb.run(sql, params);
          if (failNextAuditInsert && sql.includes("INSERT INTO audit_events")) {
            failNextAuditInsert = false;
            throw new Error("Simulated adapter failure after audit insert");
          }
          return result;
        },
        transaction: (fn) => rawDb.transaction(fn),
        close: () => rawDb.close(),
      };

      const store = new AgentCarryStore(faultyDb);
      seedProjectAndScopes(store);

      store.createTask({
        taskId: "AC-RB-1",
        projectId: "proj-1",
        scopeId: "scope-main",
        title: "Original title",
        actor: HUMAN_ACTOR,
      });

      const eventsBefore = store.listScopeAuditEvents("proj-1", "scope-main", "AC-RB-1").length;
      assert.equal(eventsBefore, 1);

      failNextAuditInsert = true;
      assert.throws(
        () =>
          store.updateTask({
            projectId: "proj-1",
            scopeId: "scope-main",
            taskId: "AC-RB-1",
            expectedRevision: 1,
            title: "Should be rolled back",
            actor: AGENT_CLAUDE,
          }),
        /Simulated adapter failure after audit insert/,
      );

      const taskAfter = store.getTask("proj-1", "scope-main", "AC-RB-1");
      assert.equal(taskAfter?.title, "Original title");
      assert.equal(taskAfter?.revision, 1);
      assert.equal(store.listScopeAuditEvents("proj-1", "scope-main", "AC-RB-1").length, eventsBefore);

      // Nested SAVEPOINT rollback only reverts the inner block.
      rawDb.exec("CREATE TABLE sp_probe (v INTEGER NOT NULL);");
      rawDb.transaction(() => {
        rawDb.run("INSERT INTO sp_probe (v) VALUES (1)");
        assert.throws(() => {
          rawDb.transaction(() => {
            rawDb.run("INSERT INTO sp_probe (v) VALUES (2)");
            throw new Error("inner fail");
          });
        }, /inner fail/);
        rawDb.run("INSERT INTO sp_probe (v) VALUES (3)");
      });
      const spRows = rawDb.all<{ v: number }>("SELECT v FROM sp_probe ORDER BY v ASC");
      assert.deepEqual(
        spRows.map((r) => r.v),
        [1, 3],
      );

      // Async / Promise callback must be rejected BEFORE execution with zero writes and no unhandledRejection (H5).
      assert.throws(() => {
        const unsafeTx = rawDb.transaction as unknown as (fn: () => unknown) => unknown;
        unsafeTx(async () => {
          rawDb.run("INSERT INTO sp_probe (v) VALUES (99)");
          await Promise.resolve();
          rawDb.run("INSERT INTO sp_probe (v) VALUES (100)");
          throw new Error("async boom");
        });
      }, TypeError);

      const rowsAfterAsync = rawDb.all<{ v: number }>("SELECT v FROM sp_probe ORDER BY v ASC");
      assert.deepEqual(
        rowsAfterAsync.map((r) => r.v),
        [1, 3],
      );

      // Verify in a real child Node process under --unhandled-rejections=strict that:
      // 1) direct async fn never enters;
      // 2) wrapped async closure rolls back sync part AND cannot write after await;
      // 3) custom thenable's `.then()` is NEVER executed;
      // 4) expired scoped `tx` handle throws after commit (H5).
      const distIndexUrl = new URL("../dist/index.js", import.meta.url).href;
      const probeScript = `
        import assert from "node:assert/strict";
        const { core } = await import(${JSON.stringify(distIndexUrl)});

        // Case 1: direct async fn never enters
        {
          const db = core.openNodeSqliteAdapter(":memory:");
          db.exec("CREATE TABLE p (v TEXT NOT NULL);");
          let entered = false;
          assert.throws(() => {
            db.transaction(async () => {
              entered = true;
              db.run("INSERT INTO p (v) VALUES ('direct-sync')");
              await Promise.resolve();
              db.run("INSERT INTO p (v) VALUES ('direct-after-await')");
              throw new Error("direct async reject");
            });
          }, TypeError);
          await new Promise((r) => setTimeout(r, 25));
          assert.equal(entered, false);
          assert.deepEqual(db.all("SELECT v FROM p"), []);
          db.close();
        }

        // Case 2: plain wrapper returning async Promise — sync rolls back, post-await write blocked, strict exit 0
        {
          const db = core.openNodeSqliteAdapter(":memory:");
          db.exec("CREATE TABLE p (v TEXT NOT NULL);");
          assert.throws(() => {
            db.transaction(() => {
              return (async () => {
                db.run("INSERT INTO p (v) VALUES ('wrapped-sync')");
                await Promise.resolve();
                db.run("INSERT INTO p (v) VALUES ('wrapped-after-await')");
                throw new Error("late wrapped reject");
              })();
            });
          }, TypeError);
          await new Promise((r) => setTimeout(r, 25));
          assert.deepEqual(db.all("SELECT v FROM p"), []);
          db.close();
        }

        // Case 3: custom thenable — adapter must NEVER invoke .then()
        {
          const db = core.openNodeSqliteAdapter(":memory:");
          db.exec("CREATE TABLE p (v TEXT NOT NULL);");
          let thenCalled = false;
          assert.throws(() => {
            db.transaction(() => ({
              then(resolve) {
                thenCalled = true;
                db.run("INSERT INTO p (v) VALUES ('thenable-body')");
                resolve();
              },
            }));
          }, TypeError);
          await new Promise((r) => setTimeout(r, 25));
          assert.equal(thenCalled, false);
          assert.deepEqual(db.all("SELECT v FROM p"), []);
          db.close();
        }

        // Case 4: scoped tx handle is revoked once transaction exits
        {
          const db = core.openNodeSqliteAdapter(":memory:");
          db.exec("CREATE TABLE p (v TEXT NOT NULL);");
          let leakedTx;
          db.transaction((tx) => {
            leakedTx = tx;
            tx.run("INSERT INTO p (v) VALUES ('committed')");
          });
          assert.throws(() => leakedTx.run("INSERT INTO p (v) VALUES ('after-exit')"), TypeError);
          assert.deepEqual(
            db.all("SELECT v FROM p").map((row) => row.v),
            ["committed"],
          );
          db.close();
        }
      `;
      execFileSync(
        process.execPath,
        ["--unhandled-rejections=strict", "--input-type=module", "-e", probeScript],
        {
          encoding: "utf8",
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      // Invalid busyTimeoutMs must throw RangeError (M1).
      assert.throws(
        () => openNodeSqliteAdapter(":memory:", { busyTimeoutMs: -1 }),
        RangeError,
      );
      assert.throws(
        () => openNodeSqliteAdapter(":memory:", { busyTimeoutMs: Number.NaN }),
        RangeError,
      );
    } finally {
      rawDb.close();
    }
  });

  it("rejects stale revision writes, forbids generic updateTask from setting done, and validates discoveredFromTaskId scope", () => {
    const db = openNodeSqliteAdapter(":memory:");
    try {
      runMigrations(db);
      const store = new AgentCarryStore(db);
      seedProjectAndScopes(store);

      store.createTask({
        taskId: "AC-REV-1",
        projectId: "proj-1",
        scopeId: "scope-main",
        title: "v1 title",
        actor: HUMAN_ACTOR,
      });

      // Agent cannot set acceptanceCommand during task creation (H1).
      assert.throws(
        () =>
          store.createTask({
            taskId: "AC-UNTRUSTED-ACCEPT",
            projectId: "proj-1",
            scopeId: "scope-main",
            title: "Sneaky command",
            acceptanceCommand: "true",
            actor: AGENT_CLAUDE,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "UNTRUSTED_ACCEPTANCE_POLICY",
      );

      // Conflicting project metadata or scope workspace mismatch must be rejected (H3 / M5).
      assert.throws(
        () =>
          store.registerProject({
            projectId: "proj-1",
            slug: "other-slug",
            canonicalRootPath: "/repo/agentcarry",
            actor: HUMAN_ACTOR,
          }),
        ScopeMismatchError,
      );
      assert.throws(
        () =>
          store.registerScope({
            scopeId: "scope-bad-ws",
            workspaceId: "other-workspace",
            projectId: "proj-1",
            cloneInstanceId: "clone_x",
            worktreeInstanceId: "wt_x",
            cloneRootPath: "/repo/x",
            worktreePath: "/repo/x",
            gitRef: "refs/heads/x",
            actor: HUMAN_ACTOR,
          }),
        ScopeMismatchError,
      );

      // Generic updateTask must never set status="done" without verification (H1).
      assert.throws(
        () =>
          store.updateTask({
            projectId: "proj-1",
            scopeId: "scope-main",
            taskId: "AC-REV-1",
            expectedRevision: 1,
            status: "done" as unknown as "ready",
            actor: AGENT_CLAUDE,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "INVALID_STATUS_TRANSITION",
      );

      // Terminal state guard: updateTask rejects status="archived" directly (use cancelTask),
      // and archived task cannot transition back to ready via updateTask (H1 / M-2).
      store.createTask({
        taskId: "AC-TERM-1",
        projectId: "proj-1",
        scopeId: "scope-main",
        title: "To archive",
        actor: HUMAN_ACTOR,
      });
      assert.throws(
        () =>
          store.updateTask({
            projectId: "proj-1",
            scopeId: "scope-main",
            taskId: "AC-TERM-1",
            expectedRevision: 1,
            status: "archived" as unknown as "ready",
            actor: HUMAN_ACTOR,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "INVALID_STATUS_TRANSITION",
      );
      store.cancelTask({
        projectId: "proj-1",
        scopeId: "scope-main",
        taskId: "AC-TERM-1",
        expectedRevision: 1,
        reason: "archive for terminal-state test",
        actor: HUMAN_ACTOR,
      });
      assert.throws(
        () =>
          store.updateTask({
            projectId: "proj-1",
            scopeId: "scope-main",
            taskId: "AC-TERM-1",
            expectedRevision: 2,
            status: "ready",
            actor: AGENT_CLAUDE,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "INVALID_STATUS_TRANSITION",
      );

      // discoveredFromTaskId from another scope must be rejected (M5).
      assert.throws(
        () =>
          store.createTask({
            taskId: "AC-CROSS-DISC",
            projectId: "proj-1",
            scopeId: "scope-hotfix",
            title: "Cross-scope discovery",
            discoveredFromTaskId: "AC-REV-1",
            actor: AGENT_CLAUDE,
          }),
        ScopeMismatchError,
      );

      const updated = store.updateTask({
        projectId: "proj-1",
        scopeId: "scope-main",
        taskId: "AC-REV-1",
        expectedRevision: 1,
        title: "v2 title",
        actor: AGENT_CLAUDE,
      });
      assert.equal(updated.record.revision, 2);

      assert.throws(
        () =>
          store.updateTask({
            projectId: "proj-1",
            scopeId: "scope-main",
            taskId: "AC-REV-1",
            expectedRevision: 1,
            title: "stale v1 overwrite",
            actor: AGENT_CODEX,
          }),
        (err: unknown) =>
          err instanceof RevisionConflictError &&
          err.expectedRevision === 1 &&
          err.actualRevision === 2,
      );

      assert.throws(
        () =>
          store.claimTask({
            projectId: "proj-1",
            scopeId: "scope-main",
            taskId: "AC-REV-1",
            expectedRevision: 1,
            actor: AGENT_CODEX,
          }),
        RevisionConflictError,
      );

      const current = store.getTask("proj-1", "scope-main", "AC-REV-1");
      assert.equal(current?.title, "v2 title");
      assert.equal(current?.revision, 2);
      assert.equal(store.listScopeAuditEvents("proj-1", "scope-main", "AC-REV-1").length, 2);
    } finally {
      db.close();
    }
  });

  it("enforces handoff server-side token estimation, archival hash + audit event, one-active index, and recursive audit triggers", () => {
    const db = openNodeSqliteAdapter(":memory:");
    try {
      runMigrations(db);
      const store = new AgentCarryStore(db);
      seedProjectAndScopes(store);

      // Caller cannot smuggle 5,000 chars by declaring tokenCount: 0 (H4).
      assert.throws(
        () =>
          store.saveHandoff({
            projectId: "proj-1",
            scopeId: "scope-main",
            doneSummary: "A".repeat(5000),
            nextFirstAction: "Keep going",
            tokenCount: 0,
            actor: AGENT_CLAUDE,
          }),
        (err: unknown) => err instanceof StoreError && err.code === "HANDOFF_TOKEN_LIMIT",
      );

      const first = store.saveHandoff({
        handoffId: "hoff-1",
        projectId: "proj-1",
        scopeId: "scope-main",
        doneSummary: "Step 1 done",
        nextFirstAction: "Run step 2",
        actor: AGENT_CLAUDE,
      });
      assert.ok(first.record.tokenCount > 0);

      // Saving a second handoff in the same scope archives the first with updated hash + audit event (H4 / GLM H-1).
      const second = store.saveHandoff({
        handoffId: "hoff-2",
        projectId: "proj-1",
        scopeId: "scope-main",
        doneSummary: "Step 2 done",
        nextFirstAction: "Run step 3",
        actor: AGENT_CODEX,
      });

      const archivedRow = db.get<{ state: string; revision: number; content_hash: string }>(
        "SELECT state, revision, content_hash FROM handoffs WHERE handoff_id = 'hoff-1'",
      );
      assert.equal(archivedRow?.state, "archived");
      assert.equal(archivedRow?.revision, 2);
      assert.notEqual(archivedRow?.content_hash, first.record.contentHash);

      const hoff1Events = store.listScopeAuditEvents("proj-1", "scope-main", "hoff-1");
      assert.deepEqual(
        hoff1Events.map((e) => e.eventType),
        ["handoff.saved", "handoff.archived"],
      );
      assert.equal(store.getActiveHandoff("proj-1", "scope-main")?.handoffId, second.record.handoffId);

      // Partial unique index prevents two active handoffs in the same scope.
      assert.throws(
        () =>
          db.run(
            `INSERT INTO handoffs (
              handoff_id, workspace_id, project_id, scope_id, task_id, from_actor_id,
              done_summary, next_first_action, open_questions, blockers, token_count,
              state, revision, schema_version, content_hash, created_at, updated_at
            ) VALUES ('hoff-dup', 'local-default', 'proj-1', 'scope-main', NULL, 'x', 'a', 'b', '', '', 5, 'active', 1, 1, 'h', '2026-01-01T00:00:00Z', '2026-01-01T00:00:00Z')`,
          ),
        /UNIQUE constraint failed/i,
      );

      // Scope-isolated audit events do not leak across scopes.
      assert.equal(store.listScopeAuditEvents("proj-1", "scope-hotfix", "hoff-1").length, 0);

      // Direct UPDATE/DELETE AND INSERT OR REPLACE on audit_events must all fail (H2).
      assert.throws(
        () => db.run("UPDATE audit_events SET event_type = 'tampered' WHERE seq = 1"),
        /audit_events is append-only/,
      );
      assert.throws(
        () => db.run("DELETE FROM audit_events WHERE seq = 1"),
        /audit_events is append-only/,
      );
      const firstEvent = store.listAuditEvents("proj-1")[0]!;
      assert.throws(
        () =>
          db.run(
            `INSERT OR REPLACE INTO audit_events (
              seq, event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
              entity_revision, event_type, actor_type, actor_id, source_origin,
              idempotency_key, request_fingerprint, schema_version,
              before_json, after_json, payload_json, content_hash, created_at
            ) VALUES (?, ?, 'local-default', 'proj-1', NULL, 'project', 'proj-1', 1, 'tampered.replace', 'agent', 'evil', 'cli', NULL, NULL, 1, NULL, NULL, '{}', 'bad', '2026-01-01T00:00:00Z')`,
            [firstEvent.seq, firstEvent.eventId],
          ),
        /audit_events is append-only/,
      );
      assert.throws(
        () =>
          db.run(
            `INSERT OR REPLACE INTO audit_events (
              event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
              entity_revision, event_type, actor_type, actor_id, source_origin,
              idempotency_key, request_fingerprint, schema_version,
              before_json, after_json, payload_json, content_hash, created_at
            ) VALUES ('evt_replace_key', 'local-default', 'proj-1', NULL, 'project', 'proj-1', 1, 'tampered.key', 'agent', 'evil', 'cli', 'seed-proj-1', NULL, 1, NULL, NULL, '{}', 'bad', '2026-01-01T00:00:00Z')`,
          ),
        /audit_events is append-only/,
      );
    } finally {
      db.close();
    }
  });

  it("closes handle cleanly when constructor PRAGMA setup fails on a locked DB (M1)", () => {
    withTempDb((dbPath) => {
      const holder = openNodeSqliteAdapter(dbPath, { wal: false, busyTimeoutMs: 0 });
      try {
        holder.exec("CREATE TABLE lock_probe (id INTEGER PRIMARY KEY);");
        holder.exec("BEGIN EXCLUSIVE;");
        assert.throws(
          () => openNodeSqliteAdapter(dbPath, { wal: true, busyTimeoutMs: 10 }),
          /database is locked/i,
        );
        holder.exec("COMMIT;");
      } finally {
        holder.close();
      }

      // After lock release, reopening succeeds cleanly.
      const reopened = openNodeSqliteAdapter(dbPath, { wal: true, busyTimeoutMs: 1000 });
      try {
        const journal = reopened.get<{ journal_mode: string }>("PRAGMA journal_mode;");
        assert.equal(journal?.journal_mode.toLowerCase(), "wal");
      } finally {
        reopened.close();
      }
    });
  });

  it("upgrades an existing legacy v1 database to v2 cleanly while preserving legacy rows and isolating new scopes", () => {
    withTempDb((dbPath) => {
      const db = openNodeSqliteAdapter(dbPath);
      try {
        // Apply ONLY legacy v1 migration and populate real v1 rows.
        const v1Only = runMigrations(db, CORE_MIGRATIONS.slice(0, 1));
        assert.deepEqual(v1Only.appliedVersions, [1]);
        assert.equal(v1Only.currentVersion, 1);

        const now = "2026-12-08T00:00:00.000Z";
        db.run(
          `INSERT INTO projects (
            project_id, workspace_id, slug, canonical_root_path, state, token_budget,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES ('proj-legacy', 'local-default', 'legacy', '/repo/legacy', 'ACTIVE', 2400, 1, 1, 'h1', ?, ?)`,
          [now, now],
        );
        db.run(
          `INSERT INTO scopes (
            scope_id, workspace_id, project_id, clone_root_path, worktree_path, git_ref,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES ('scope-legacy', 'local-default', 'proj-legacy', '/repo/legacy', '/repo/legacy', 'refs/heads/main', 1, 1, 'h2', ?, ?)`,
          [now, now],
        );
        db.run(
          `INSERT INTO tasks (
            task_id, workspace_id, project_id, scope_id, title, status, priority,
            revision, schema_version, content_hash, created_at, updated_at
          ) VALUES ('T-LEGACY-1', 'local-default', 'proj-legacy', 'scope-legacy', 'Legacy task', 'ready', 'P0', 1, 1, 'h3', ?, ?)`,
          [now, now],
        );
        db.run(
          `INSERT INTO audit_events (
            event_id, workspace_id, project_id, scope_id, entity_type, entity_id,
            entity_revision, event_type, actor_type, actor_id, source_origin,
            schema_version, before_json, after_json, payload_json, content_hash, created_at
          ) VALUES ('evt-legacy-1', 'local-default', 'proj-legacy', 'scope-legacy', 'task', 'T-LEGACY-1', 1, 'task.created', 'human', 'human:will', 'cli', 1, NULL, '{}', '{}', 'h4', ?)`,
          [now],
        );

        // Upgrade legacy v1 DB -> latest (v2 + v3 + v4 + v5 + v6 + v7 + v8 + v9).
        const upgraded = runMigrations(db);
        assert.deepEqual(upgraded.appliedVersions, [2, 3, 4, 5, 6, 7, 8, 9]);
        assert.equal(upgraded.currentVersion, 9);

        const store = new AgentCarryStore(db);
        assert.equal(store.getTask("proj-legacy", "scope-legacy", "T-LEGACY-1")?.title, "Legacy task");
        assert.equal(store.listAuditEvents("proj-legacy").length, 1);

        // Registering a fresh bound scope at the exact same worktree_path + git_ref succeeds cleanly.
        const newScope = store.registerScope({
          scopeId: "scope-new-bound",
          projectId: "proj-legacy",
          cloneInstanceId: "clone_fresh_1",
          worktreeInstanceId: "wt_fresh_1",
          cloneRootPath: "/repo/legacy",
          worktreePath: "/repo/legacy",
          gitRef: "refs/heads/main",
          actor: { actorType: "cli_unverified", actorId: "cli:local", sourceOrigin: "cli:init" },
        });
        assert.equal(newScope.replayed, false);
        assert.deepEqual(store.listTasks("proj-legacy", "scope-new-bound"), []);
        assert.equal(store.listTasks("proj-legacy", "scope-legacy").length, 1);
      } finally {
        db.close();
      }
    });
  });
});
