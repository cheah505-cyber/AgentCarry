import { chmodSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { types as utilTypes } from "node:util";

import type { DbAdapter, RunResult, SqlParam } from "../index.js";

export interface OpenSqliteOptions {
  /** Finite non-negative safe integer lock wait in ms before SQLITE_BUSY. Default: 5000ms. */
  readonly busyTimeoutMs?: number;
  /** Disable WAL explicitly if needed (automatically skipped for :memory: and readOnly). */
  readonly wal?: boolean;
  /**
   * Opens SQLite in strict read-only mode without creating DB files or altering journal_mode.
   * Note: on an existing WAL-mode DB, SQLite's own read-only WAL protocol may still create
   * transient `-shm`/`-wal` sidecar files to safely observe concurrent writers.
   */
  readonly readOnly?: boolean;
}

function toSqliteParams(params?: readonly SqlParam[]): SQLInputValue[] {
  if (!params || params.length === 0) {
    return [];
  }
  return [...params];
}

function isThenable(value: unknown): boolean {
  return (
    value !== null &&
    (typeof value === "object" || typeof value === "function") &&
    "then" in value &&
    typeof (value as { then?: unknown }).then === "function"
  );
}

/**
 * Thin DbAdapter implementation over Node 24's built-in node:sqlite.
 * - Enables foreign_keys and recursive_triggers (prevents INSERT OR REPLACE from bypassing audit triggers)
 * - Rejects async functions BEFORE starting a transaction or invoking the callback
 * - Passes a revocable scoped `tx` handle and write-locks the adapter if a callback returns a Promise/thenable
 *   so neither post-await continuations nor custom thenables can write outside a rolled-back transaction
 * - Never invokes `.then()` on arbitrary thenables (attaches `.catch()` strictly on native Promises)
 */
export class NodeSqliteAdapter implements DbAdapter {
  readonly #db: DatabaseSync;
  #txDepth = 0;
  #closed = false;
  #writePoisoned = false;

  constructor(dbPath: string, options: OpenSqliteOptions = {}) {
    const busyTimeoutMs = options.busyTimeoutMs ?? 5000;
    if (!Number.isSafeInteger(busyTimeoutMs) || busyTimeoutMs < 0) {
      throw new RangeError(
        `busyTimeoutMs must be a non-negative safe integer, got ${String(busyTimeoutMs)}`,
      );
    }

    const isMemory = dbPath === ":memory:";
    const readOnly = options.readOnly ?? false;
    const existedBefore = isMemory ? true : existsSync(dbPath);

    if (!isMemory && !readOnly) {
      mkdirSync(dirname(dbPath), { recursive: true, mode: 0o700 });
    }

    const db = new DatabaseSync(dbPath, { readOnly });
    try {
      const enableWal = options.wal ?? (!isMemory && !readOnly);
      db.exec("PRAGMA foreign_keys = ON;");
      db.exec("PRAGMA recursive_triggers = ON;");
      db.exec(`PRAGMA busy_timeout = ${busyTimeoutMs};`);
      if (enableWal && !isMemory && !readOnly) {
        db.exec("PRAGMA journal_mode = WAL;");
        db.exec("PRAGMA synchronous = NORMAL;");
      }
      if (!isMemory && !readOnly && !existedBefore) {
        try {
          chmodSync(dbPath, 0o600);
        } catch {
          // Best-effort POSIX permission hardening; non-POSIX platforms may ignore chmod.
        }
      }
    } catch (error) {
      try {
        db.close();
      } catch {
        // Preserve original initialization failure.
      }
      throw error;
    }

    this.#db = db;
  }

  exec(sql: string): void {
    this.#assertWritable();
    this.#db.exec(sql);
  }

  get<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): T | undefined {
    this.#assertOpen();
    const stmt = this.#db.prepare(sql);
    const row = stmt.get(...toSqliteParams(params));
    return row as T | undefined;
  }

  all<T extends Record<string, unknown>>(
    sql: string,
    params?: readonly SqlParam[],
  ): T[] {
    this.#assertOpen();
    const stmt = this.#db.prepare(sql);
    const rows = stmt.all(...toSqliteParams(params));
    return rows as T[];
  }

  run(sql: string, params?: readonly SqlParam[]): RunResult {
    this.#assertWritable();
    const stmt = this.#db.prepare(sql);
    const result = stmt.run(...toSqliteParams(params));
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  }

  transaction<T>(fn: (tx: DbAdapter) => T extends PromiseLike<unknown> ? never : T): T {
    this.#assertWritable();
    if (utilTypes.isAsyncFunction(fn)) {
      throw new TypeError(
        "DbAdapter.transaction requires a synchronous callback; async functions are rejected before execution.",
      );
    }

    const isTopLevel = this.#txDepth === 0;
    const savepointName = `ac_sp_${this.#txDepth}`;

    if (isTopLevel) {
      this.#db.exec("BEGIN IMMEDIATE;");
    } else {
      this.#db.exec(`SAVEPOINT ${savepointName};`);
    }

    let txActive = true;
    const assertTxActive = (): void => {
      if (!txActive) {
        throw new TypeError("Transaction handle has expired and cannot be used after exit.");
      }
    };
    const scopedTx: DbAdapter = {
      exec: (sql) => {
        assertTxActive();
        this.exec(sql);
      },
      get: (sql, params) => {
        assertTxActive();
        return this.get(sql, params);
      },
      all: (sql, params) => {
        assertTxActive();
        return this.all(sql, params);
      },
      run: (sql, params) => {
        assertTxActive();
        return this.run(sql, params);
      },
      transaction: (nestedFn) => {
        assertTxActive();
        return this.transaction(nestedFn);
      },
      close: () => {
        throw new TypeError("Cannot close underlying database from inside a transaction handle.");
      },
    };

    this.#txDepth += 1;
    try {
      const result = fn(scopedTx);
      if (isThenable(result)) {
        // Poison writes on this adapter so any late post-await continuation capturing `db`
        // directly cannot write outside the rolled-back transaction.
        this.#writePoisoned = true;
        // Attach a no-op rejection handler ONLY on native Promises (never invoke `.then()`
        // on arbitrary custom thenables, which could execute user code!).
        if (utilTypes.isPromise(result)) {
          (result as Promise<unknown>).catch(() => {});
        }
        throw new TypeError(
          "DbAdapter.transaction requires a synchronous callback; Promise/thenable return values are not supported.",
        );
      }
      if (isTopLevel) {
        this.#db.exec("COMMIT;");
      } else {
        this.#db.exec(`RELEASE SAVEPOINT ${savepointName};`);
      }
      return result;
    } catch (error) {
      try {
        if (isTopLevel) {
          this.#db.exec("ROLLBACK;");
        } else {
          this.#db.exec(`ROLLBACK TO SAVEPOINT ${savepointName};`);
          this.#db.exec(`RELEASE SAVEPOINT ${savepointName};`);
        }
      } catch {
        // Preserve the original failure that triggered rollback.
      }
      throw error;
    } finally {
      txActive = false;
      this.#txDepth -= 1;
    }
  }

  close(): void {
    if (!this.#closed) {
      this.#db.close();
      this.#closed = true;
    }
  }

  #assertOpen(): void {
    if (this.#closed) {
      throw new Error("NodeSqliteAdapter is already closed.");
    }
  }

  #assertWritable(): void {
    this.#assertOpen();
    if (this.#writePoisoned) {
      throw new TypeError(
        "NodeSqliteAdapter write operations are locked after an illegal async/thenable transaction callback; reopen a fresh connection.",
      );
    }
  }
}

export function openNodeSqliteAdapter(
  dbPath: string,
  options?: OpenSqliteOptions,
): DbAdapter {
  return new NodeSqliteAdapter(dbPath, options);
}
