import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";

import {
  prepareSqliteConnection,
  sourceOverConnection,
  type SqliteConnection,
} from "@karst/os/sqlite-connection";

import {
  DATABASE_STATEMENT_MAX_PARAM_BYTES,
  DATABASE_STATEMENT_MAX_PARAMS,
  DATABASE_STATEMENT_MAX_SQL_BYTES,
  DatabasePortRefusal,
  claimApplicationAssemblyDatabaseSession,
  claimDatabaseSession,
  createPgDatabasePort,
  createPGliteDatabasePort,
  createSerializedDatabasePort,
  normalizeDatabaseVehicleFailure,
  readDatabaseVehicleFailure,
  type DatabasePort,
  type DatabaseSession,
} from "../src/database-port.js";
import { lazyHttpEntryTransaction } from "../src/http-entry.js";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** The source's one-statement read, for a fake that exercises only transactions. */
async function unusedSourceQuery(): Promise<never> {
  throw new Error("this fake runs transactions only");
}

function pgPool(
  query: (
    sql: string,
    params?: readonly unknown[],
    rowMode?: "array",
  ) => Promise<{
    readonly rows?: readonly unknown[];
    readonly rowCount?: number | null;
  }>,
) {
  const releases: unknown[] = [];
  const driverQueries: Array<
    | string
    | {
        readonly text: string;
        readonly values: readonly unknown[];
        readonly rowMode?: "array";
        readonly queryMode: "extended";
      }
  > = [];
  let connects = 0;
  return {
    pool: {
      async connect() {
        connects += 1;
        return {
          query(
            statement:
              | string
              | {
                  readonly text: string;
                  readonly values: readonly unknown[];
                  readonly rowMode?: "array";
                  readonly queryMode: "extended";
                },
            params?: readonly unknown[],
          ) {
            driverQueries.push(statement);
            return typeof statement === "string"
              ? query(statement, params)
              : query(statement.text, statement.values, statement.rowMode);
          },
          release(error?: unknown) {
            releases.push(error);
          },
        };
      },
    },
    driverQueries,
    releases,
    get connects() {
      return connects;
    },
  };
}

describe("database port", () => {
  it("does not receive or derive accepted-history selector authority", async () => {
    const source = await readFile(new URL("../src/database-port.ts", import.meta.url), "utf8");
    expect(source).not.toMatch(
      /acceptedSelector|acceptedRevisionId|acceptedRecordId|ActivationInput|HeadRef/u,
    );
  });

  it("commits a pg transaction when its callback returns and normalizes its result", async () => {
    const calls: Array<{ sql: string; params: readonly unknown[] }> = [];
    const source = pgPool(async (sql, params = []) => {
      calls.push({ sql, params });
      return sql === "select value from public.items where id = $1"
        ? { rows: [{ value: "kept" }], rowCount: 1 }
        : { rows: [], rowCount: null };
    });
    const port = createPgDatabasePort(source.pool);

    const value = await port.transaction(async (session) =>
      session.execute({
        sql: "select value from public.items where id = $1",
        params: ["item-1"],
        result: "affected-rows",
      }),
    );

    expect(value).toEqual({
      kind: "affected-rows",
      rows: [{ value: "kept" }],
      affectedRows: 1,
    });
    expect(calls).toEqual([
      { sql: "begin", params: [] },
      { sql: "select value from public.items where id = $1", params: ["item-1"] },
      { sql: "commit", params: [] },
    ]);
    expect(source.driverQueries[1]).toEqual({
      text: "select value from public.items where id = $1",
      values: ["item-1"],
      queryMode: "extended",
    });
    expect(source.releases).toEqual([undefined]);
  });

  it("forces zero-parameter PostgreSQL statements through the single-statement protocol", async () => {
    const source = pgPool(async () => ({ rows: [{ value: 1 }], rowCount: 1 }));
    await createPgDatabasePort(source.pool).transaction((session) =>
      session.execute({
        sql: "select 1 as value",
        params: [],
        result: "rows",
      }),
    );

    expect(source.driverQueries[1]).toEqual({
      text: "select 1 as value",
      values: [],
      queryMode: "extended",
    });
  });

  it("rolls back a pg transaction when its callback throws", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    });
    const port = createPgDatabasePort(source.pool);
    const failure = new Error("domain refusal");

    await expect(
      port.transaction(() => {
        throw failure;
      }),
    ).rejects.toBe(failure);

    expect(calls).toEqual(["begin", "rollback"]);
    expect(source.releases).toEqual([undefined]);
  });

  it("reports rollback after a PostgreSQL commit failure reaches the owned rollback", async () => {
    const events: string[] = [];
    const source = pgPool(async (sql) => {
      events.push(sql);
      if (sql === "commit") throw Object.assign(new Error("commit failed"), { code: "08006" });
      return { rows: [], rowCount: 0 };
    });

    const failure = await createPgDatabasePort(source.pool)
      .transaction(async () => {
        events.push("callback");
      })
      .catch((error: unknown) => error);

    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "commit",
      sqlstate: "08006",
    });
    expect(events).toEqual(["begin", "callback", "commit", "rollback"]);
  });

  it("reports rollback failure after a PostgreSQL callback refusal", async () => {
    const events: string[] = [];
    const source = pgPool(async (sql) => {
      events.push(sql);
      if (sql === "rollback") {
        throw Object.assign(new Error("rollback failed"), { code: "08006" });
      }
      return { rows: [], rowCount: 0 };
    });

    const failure = await createPgDatabasePort(source.pool)
      .transaction(async () => {
        events.push("callback");
        throw new Error("refuse");
      })
      .catch((error: unknown) => error);

    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "rollback",
      sqlstate: "08006",
    });
    expect(events).toEqual(["begin", "callback", "rollback"]);
  });

  it("rolls back when the callback throws undefined instead of silently committing", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    });
    const outcome = createPgDatabasePort(source.pool)
      .transaction(() => {
        throw undefined;
      })
      .then(
        () => "committed" as const,
        (error: unknown) => ({ rejected: error }) as const,
      );

    await expect(outcome).resolves.toEqual({ rejected: undefined });
    expect(calls).toEqual(["begin", "rollback"]);
  });

  it("refuses a nested transaction without checking out another pg connection", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    });
    const port = createPgDatabasePort(source.pool);

    await expect(
      port.transaction(async () => port.transaction(async () => "unreachable")),
    ).rejects.toMatchObject({ kind: "nested-transaction" });

    expect(source.connects).toBe(1);
    expect(calls).toEqual(["begin", "rollback"]);
  });

  it("refuses use of a captured session after its callback settles", async () => {
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));
    const port = createPgDatabasePort(source.pool);
    let captured!: DatabaseSession;

    await port.transaction((session) => {
      captured = session;
      return "done";
    });

    await expect(
      captured.execute({ sql: "select $1", params: [1], result: "rows" }),
    ).rejects.toMatchObject({ kind: "settled-session" });
  });

  it("hands an untouched live session to one private executor", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: sql === "set local search_path = public" ? null : 0 };
    });
    const port = createPgDatabasePort(source.pool);
    let escapedExecutor!: ReturnType<typeof claimDatabaseSession>;
    let originalSession!: DatabaseSession;

    await port.transaction(async (session) => {
      originalSession = session;
      const executor = claimDatabaseSession(session);
      escapedExecutor = executor;
      expect(Object.isFrozen(executor)).toBe(true);
      expect("rollbackBoundary" in executor).toBe(false);
      expect(() => claimDatabaseSession(session)).toThrowError(
        expect.objectContaining({
          kind: "claimed-session",
        }),
      );
      expect(() => claimApplicationAssemblyDatabaseSession(session)).toThrowError(
        expect.objectContaining({ kind: "claimed-session" }),
      );
      await expect(
        session.execute({ sql: "select 1", params: [], result: "rows" }),
      ).rejects.toMatchObject({ kind: "claimed-session" });
      await expect(
        executor.execute({
          sql: "set local search_path = public",
          params: [],
          result: "rows",
        }),
      ).resolves.toEqual({ kind: "rows", rows: [] });
      await executor.execute({ sql: "select 1", params: [], result: "rows" });
    });

    expect(calls).toEqual(["begin", "set local search_path = public", "select 1", "commit"]);
    expect(() =>
      claimDatabaseSession({
        execute: escapedExecutor.execute,
      } as DatabaseSession),
    ).toThrowError(expect.objectContaining({ kind: "forged-session" }));
    await expect(
      originalSession.execute({ sql: "select 1", params: [], result: "rows" }),
    ).rejects.toMatchObject({ kind: "settled-session" });
    await expect(
      escapedExecutor.execute({ sql: "select 1", params: [], result: "rows" }),
    ).rejects.toMatchObject({ kind: "settled-session" });
  });

  it("releases a successful fixed rollback boundary without changing outer transaction ownership", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    });

    let escapedExecutor!: ReturnType<typeof claimApplicationAssemblyDatabaseSession>;
    const value = await createPgDatabasePort(source.pool).transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      escapedExecutor = executor;
      expect(() => claimDatabaseSession(session)).toThrowError(
        expect.objectContaining({
          kind: "claimed-session",
        }),
      );
      expect(() => claimApplicationAssemblyDatabaseSession(session)).toThrowError(
        expect.objectContaining({ kind: "claimed-session" }),
      );
      const inner = await executor.rollbackBoundary(async () => {
        await executor.execute({ sql: "insert domain", params: [], result: "affected-rows" });
        return "kept";
      });
      await executor.execute({ sql: "insert disposition", params: [], result: "affected-rows" });
      return inner;
    });

    expect(value).toBe("kept");
    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "insert domain",
      "release savepoint karst_database_rollback_boundary",
      "insert disposition",
      "commit",
    ]);
    await expect(escapedExecutor.rollbackBoundary(() => "late")).rejects.toMatchObject({
      kind: "settled-session",
    });
  });

  it("names each operation savepoint uniquely inside the rollback boundary", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    });
    await createPgDatabasePort(source.pool).transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      await executor.rollbackBoundary(async () => {
        const first = await executor.operationSavepoint();
        await executor.execute({ sql: "insert first", params: [], result: "affected-rows" });
        const second = await executor.operationSavepoint();
        await first.release();
        await second.rollback();
      });
    });
    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "savepoint karst_collection_operation_1",
      "insert first",
      "savepoint karst_collection_operation_2",
      "release savepoint karst_collection_operation_1",
      "rollback to savepoint karst_collection_operation_2",
      "release savepoint karst_collection_operation_2",
      "release savepoint karst_database_rollback_boundary",
      "commit",
    ]);
  });

  it("classifies an undefined object, a read-only refusal and the browser engines' storage quota", () => {
    const failure = (provider: "pg" | "pglite" | "sqlite", sqlstate: string) =>
      normalizeDatabaseVehicleFailure(
        provider,
        Object.assign(new Error("failed"), { code: sqlstate }),
      );
    for (const provider of ["pg", "pglite"] as const) {
      for (const sqlstate of ["42P01", "42703"]) {
        expect(failure(provider, sqlstate)).toEqual({
          kind: "undefined-object",
          provider,
          operation: "statement",
          sqlstate,
        });
      }
      expect(failure(provider, "25006")).toEqual({
        kind: "read-only-transaction",
        provider,
        operation: "statement",
        sqlstate: "25006",
      });
    }
    expect(failure("pglite", "53100")).toEqual({
      kind: "storage-quota",
      provider: "pglite",
      operation: "statement",
      sqlstate: "53100",
    });
    // A browser SQLite quota refusal crosses its Worker transport as 53100 in `code`, without errcode.
    expect(failure("sqlite", "53100")).toEqual({
      kind: "storage-quota",
      provider: "sqlite",
      operation: "statement",
      sqlstate: "53100",
    });
    // Node's driver code is no SQLSTATE, and an errcode keeps its own kind.
    expect(
      normalizeDatabaseVehicleFailure(
        "sqlite",
        Object.assign(new Error("failed"), { code: "ERR_SQLITE_ERROR" }),
      ),
    ).toEqual({ kind: "vehicle-fault", provider: "sqlite", operation: "statement" });
    expect(failure("pg", "53100")).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "statement",
      sqlstate: "53100",
    });
  });

  it("counts only a PostgreSQL ERROR as an abort, not a Node errno shaped like a SQLSTATE", async () => {
    const failures: Record<string, object> = {
      ERROR: Object.assign(new Error("invalid input"), { code: "22P02", severity: "ERROR" }),
      EPIPE: Object.assign(new Error("broken pipe"), { code: "EPIPE" }),
      FATAL: Object.assign(new Error("terminating"), { code: "57P01", severity: "FATAL" }),
    };
    const seen: Record<string, boolean> = {};
    for (const [name, failure] of Object.entries(failures)) {
      const source = pgPool(async (sql) => {
        if (sql === "select 1") throw failure;
        return { rows: [], rowCount: 0 };
      });
      await createPgDatabasePort(source.pool)
        .transaction(async (session) => {
          const executor = claimApplicationAssemblyDatabaseSession(session);
          await expect(
            executor.execute({ sql: "select 1", params: [], result: "rows" }),
          ).rejects.toBeDefined();
          seen[name] = executor.transactionAborted();
        })
        .catch(() => undefined);
    }
    expect(seen).toEqual({ ERROR: true, EPIPE: false, FATAL: false });
  });

  it("rolls a failed boundary back, rethrows its exact failure, and lets the outer owner commit", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    });
    const failure = new Error("domain refusal");

    await createPgDatabasePort(source.pool).transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      const observed = await executor
        .rollbackBoundary(async () => {
          await executor.execute({ sql: "insert lost", params: [], result: "affected-rows" });
          throw failure;
        })
        .catch((error: unknown) => error);
      expect(observed).toBe(failure);
      await executor.execute({ sql: "record rollback", params: [], result: "affected-rows" });
    });

    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "insert lost",
      "rollback to savepoint karst_database_rollback_boundary",
      "release savepoint karst_database_rollback_boundary",
      "record rollback",
      "commit",
    ]);
  });

  it("preserves throw undefined across boundary rollback before later disposition and outer commit", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    });

    await createPgDatabasePort(source.pool).transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      const outcome = await executor
        .rollbackBoundary(() => {
          throw undefined;
        })
        .then(
          () => "returned" as const,
          (error: unknown) => ({ rejected: error }) as const,
        );
      expect(outcome).toEqual({ rejected: undefined });
      await executor.execute({ sql: "record undefined", params: [], result: "affected-rows" });
    });

    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "rollback to savepoint karst_database_rollback_boundary",
      "release savepoint karst_database_rollback_boundary",
      "record undefined",
      "commit",
    ]);
  });

  it("refuses nested and concurrent rollback-boundary use while preserving the active boundary", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    });

    await createPgDatabasePort(source.pool).transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      const entered = deferred<void>();
      const release = deferred<void>();
      const active = executor.rollbackBoundary(async () => {
        entered.resolve();
        await expect(executor.rollbackBoundary(() => "nested")).rejects.toMatchObject({
          kind: "nested-rollback-boundary",
        });
        await release.promise;
      });
      await entered.promise;
      await expect(
        executor.execute({ sql: "outside scope", params: [], result: "rows" }),
      ).rejects.toMatchObject({ kind: "rollback-boundary-scope" });
      release.resolve();
      await active;
    });

    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "release savepoint karst_database_rollback_boundary",
      "commit",
    ]);
  });

  it("rolls back an unawaited boundary operation before the outer owner continues", async () => {
    const pending = deferred<{ rows: readonly unknown[]; rowCount: number }>();
    const started = deferred<void>();
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      if (sql === "pending domain") {
        started.resolve();
        return pending.promise;
      }
      return { rows: [], rowCount: 0 };
    });

    const transaction = createPgDatabasePort(source.pool).transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      await expect(
        executor.rollbackBoundary(() => {
          void executor.execute({ sql: "pending domain", params: [], result: "rows" });
        }),
      ).rejects.toMatchObject({ kind: "unawaited-operation" });
      await executor.execute({ sql: "record rollback", params: [], result: "affected-rows" });
    });
    await started.promise;
    pending.resolve({ rows: [], rowCount: 0 });
    await transaction;

    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "pending domain",
      "rollback to savepoint karst_database_rollback_boundary",
      "release savepoint karst_database_rollback_boundary",
      "record rollback",
      "commit",
    ]);
  });

  it("tracks an unawaited rollbackBoundary invocation and rolls the outer transaction back", async () => {
    const pending = deferred<{ rows: readonly unknown[]; rowCount: number }>();
    const started = deferred<void>();
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      if (sql === "pending boundary work") return pending.promise;
      return { rows: [], rowCount: 0 };
    });

    const transaction = createPgDatabasePort(source.pool).transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      void executor.rollbackBoundary(async () => {
        const operation = executor.execute({
          sql: "pending boundary work",
          params: [],
          result: "rows",
        });
        started.resolve();
        await operation;
      });
      await started.promise;
    });
    await started.promise;
    pending.resolve({ rows: [], rowCount: 0 });

    await expect(transaction).rejects.toMatchObject({ kind: "unawaited-operation" });
    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "pending boundary work",
      "release savepoint karst_database_rollback_boundary",
      "rollback",
    ]);
  });

  it("refuses delayed operations inherited from a settled boundary without blocking outer work", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [], rowCount: 0 };
    });
    const trigger = deferred<void>();

    await createPgDatabasePort(source.pool).transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      let delayed!: Promise<unknown>;
      await executor.rollbackBoundary(() => {
        delayed = trigger.promise
          .then(() =>
            executor.execute({
              sql: "late domain",
              params: [],
              result: "rows",
            }),
          )
          .catch((error: unknown) => error);
      });
      trigger.resolve();
      await expect(delayed).resolves.toMatchObject({ kind: "settled-rollback-boundary" });
      await executor.execute({ sql: "outer work", params: [], result: "affected-rows" });
    });

    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "release savepoint karst_database_rollback_boundary",
      "outer work",
      "commit",
    ]);
  });

  it.each([
    ["rollback to savepoint karst_database_rollback_boundary", "rollback-boundary-rollback"],
    ["release savepoint karst_database_rollback_boundary", "rollback-boundary-release"],
  ] as const)(
    "brands %s failure, hides provider prose, and destroys the pg session",
    async (failedSql, operation) => {
      const calls: string[] = [];
      const source = pgPool(async (sql) => {
        calls.push(sql);
        if (sql === failedSql) {
          throw Object.assign(new Error("secret boundary provider detail"), { code: "08006" });
        }
        return { rows: [], rowCount: 0 };
      });
      const callbackFailure = new Error("boundary callback failed");
      const failure = await createPgDatabasePort(source.pool)
        .transaction(async (session) => {
          const executor = claimApplicationAssemblyDatabaseSession(session);
          await executor.rollbackBoundary(() => {
            if (operation === "rollback-boundary-rollback") throw callbackFailure;
            return "done";
          });
        })
        .catch((error: unknown) => error);

      expect(readDatabaseVehicleFailure(failure)).toEqual({
        kind: "vehicle-fault",
        provider: "pg",
        operation,
        sqlstate: "08006",
      });
      expect((failure as Error).message).not.toContain("secret");
      expect(source.releases).toEqual([true]);
      expect(calls.at(-1)).toBe("rollback");
    },
  );

  it("brands rollback-boundary open failure without leaking provider prose", async () => {
    const source = pgPool(async (sql) => {
      if (sql === "savepoint karst_database_rollback_boundary") {
        throw Object.assign(new Error("secret savepoint provider detail"), { code: "42601" });
      }
      return { rows: [], rowCount: 0 };
    });
    const failure = await createPgDatabasePort(source.pool)
      .transaction(async (session) => {
        await claimApplicationAssemblyDatabaseSession(session).rollbackBoundary(
          () => "unreachable",
        );
      })
      .catch((error: unknown) => error);

    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "rollback-boundary-open",
      sqlstate: "42601",
    });
    expect((failure as Error).message).not.toContain("secret");
    expect(source.releases).toEqual([undefined]);
  });

  it("does not trust a callback-forged destroyPostgresSession marker", async () => {
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));
    const forged = Object.assign(new Error("callback failure"), {
      destroyPostgresSession: true,
    });

    const observed = await createPgDatabasePort(source.pool)
      .transaction(() => {
        throw forged;
      })
      .catch((error: unknown) => error);

    expect(observed).toBe(forged);
    expect(source.releases).toEqual([undefined]);
  });

  it("does not replay PG-A boundary-destruction provenance into PG-B", async () => {
    const sourceA = pgPool(async (sql) => {
      if (sql === "release savepoint karst_database_rollback_boundary") {
        throw Object.assign(new Error("private PG-A release failure"), { code: "08006" });
      }
      return { rows: [], rowCount: 0 };
    });
    const failureA = await createPgDatabasePort(sourceA.pool)
      .transaction(async (session) => {
        await claimApplicationAssemblyDatabaseSession(session).rollbackBoundary(() => "done");
      })
      .catch((error: unknown) => error);
    expect(sourceA.releases).toEqual([true]);

    const sourceB = pgPool(async () => ({ rows: [], rowCount: 0 }));
    const replayed = await createPgDatabasePort(sourceB.pool)
      .transaction(() => {
        throw failureA;
      })
      .catch((error: unknown) => error);

    expect(replayed).toBe(failureA);
    expect(sourceB.releases).toEqual([undefined]);
  });

  it("does not replay PGlite boundary failure into PG destruction authority", async () => {
    const pgliteFailure = await createPGliteDatabasePort({
      query: unusedSourceQuery,
      async transaction<T>(
        callback: (transaction: {
          query(sql: string): Promise<{
            readonly rows: readonly unknown[];
            readonly affectedRows: number;
          }>;
        }) => Promise<T>,
      ): Promise<T> {
        return callback({
          async query(sql) {
            if (sql === "release savepoint karst_database_rollback_boundary") {
              throw Object.assign(new Error("private PGlite release failure"), { code: "XX000" });
            }
            return { rows: [], affectedRows: 0 };
          },
        });
      },
    })
      .transaction(async (session) => {
        await claimApplicationAssemblyDatabaseSession(session).rollbackBoundary(() => "done");
      })
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(pgliteFailure)).toMatchObject({
      provider: "pglite",
      operation: "rollback-boundary-release",
    });

    const pg = pgPool(async () => ({ rows: [], rowCount: 0 }));
    const replayed = await createPgDatabasePort(pg.pool)
      .transaction(() => {
        throw pgliteFailure;
      })
      .catch((error: unknown) => error);

    expect(replayed).toBe(pgliteFailure);
    expect(pg.releases).toEqual([undefined]);
  });

  it("cannot swallow an internally branded uncertain boundary failure", async () => {
    const source = pgPool(async (sql) => {
      if (sql === "release savepoint karst_database_rollback_boundary") {
        throw Object.assign(new Error("private release failure"), { code: "08006" });
      }
      return { rows: [], rowCount: 0 };
    });
    let caught: unknown;

    const observed = await createPgDatabasePort(source.pool)
      .transaction(async (session) => {
        caught = await claimApplicationAssemblyDatabaseSession(session)
          .rollbackBoundary(() => "done")
          .catch((error: unknown) => error);
        return "must-not-commit";
      })
      .catch((error: unknown) => error);

    expect(observed).toBe(caught);
    expect(readDatabaseVehicleFailure(observed)).toMatchObject({
      operation: "rollback-boundary-release",
      sqlstate: "08006",
    });
    expect(source.releases).toEqual([true]);
  });

  it("refuses handoff after ordinary direct session use", async () => {
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));

    await createPgDatabasePort(source.pool).transaction(async (session) => {
      await session.execute({ sql: "select 1", params: [], result: "rows" });
      expect(() => claimDatabaseSession(session)).toThrowError(
        expect.objectContaining({
          kind: "touched-session",
        }),
      );
    });
  });

  it("tracks unawaited work started through a claimed executor", async () => {
    const pending = deferred<{ rows: readonly unknown[]; rowCount: number }>();
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return sql === "pending" ? pending.promise : { rows: [], rowCount: 0 };
    });
    const transaction = createPgDatabasePort(source.pool).transaction((session) => {
      const executor = claimDatabaseSession(session);
      void executor.execute({ sql: "pending", params: [], result: "rows" });
    });
    await Promise.resolve();
    pending.resolve({ rows: [], rowCount: 0 });

    await expect(transaction).rejects.toMatchObject({ kind: "unawaited-operation" });
    expect(calls).toEqual(["begin", "pending", "rollback"]);
  });

  it("rolls back rather than committing while a callback-started operation is still pending", async () => {
    const pending = deferred<{ rows: readonly unknown[]; rowCount: number }>();
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      if (sql === "select $1") return pending.promise;
      return { rows: [], rowCount: 0 };
    });
    const port = createPgDatabasePort(source.pool);

    const transaction = port.transaction((session) => {
      void session.execute({ sql: "select $1", params: [1], result: "rows" });
      return "escaped";
    });
    await Promise.resolve();
    pending.resolve({ rows: [{ value: 1 }], rowCount: 1 });

    await expect(transaction).rejects.toMatchObject({ kind: "unawaited-operation" });
    expect(calls).toEqual(["begin", "select $1", "rollback"]);
  });

  it("lets work chained on a leftover statement finish before the rollback", async () => {
    const pending = deferred<{ rows: readonly unknown[]; rowCount: number }>();
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return sql === "first" ? pending.promise : { rows: [], rowCount: 0 };
    });
    const select = (sql: string) => ({ sql, params: [], result: "rows" }) as const;
    let chained!: Promise<unknown>;

    const transaction = createPgDatabasePort(source.pool).transaction((session) => {
      chained = session.execute(select("first")).then(() => session.execute(select("second")));
    });
    await Promise.resolve();
    pending.resolve({ rows: [], rowCount: 0 });

    await expect(transaction).rejects.toMatchObject({ kind: "unawaited-operation" });
    await expect(chained).resolves.toMatchObject({ kind: "rows" });
    expect(calls).toEqual(["begin", "first", "second", "rollback"]);
  });

  it("refuses an aborted snapshot's next statement while its held statement runs", async () => {
    const held = deferred<{ rows: readonly unknown[]; rowCount: number }>();
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return sql === "held" ? held.promise : { rows: [], rowCount: 0 };
    });
    const select = (sql: string) => ({ sql, params: [], result: "rows" }) as const;
    const abort = new AbortController();
    let late: unknown;

    const snapshot = createPgDatabasePort(source.pool).readSnapshot(async (session) => {
      await session.execute(select("held"));
      late = await session.execute(select("next")).catch((error: unknown) => error);
    }, abort.signal);
    await expect.poll(() => calls).toContain("held");
    abort.abort();
    held.resolve({ rows: [], rowCount: 0 });

    await expect(snapshot).rejects.toMatchObject({ kind: "snapshot-cancelled" });
    await expect.poll(() => late).toMatchObject({ kind: "settled-session" });
    expect(calls).toEqual(["begin isolation level repeatable read read only", "held", "rollback"]);
  });

  it("opens a read-only repeatable-read snapshot on one pooled pg session", async () => {
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return { rows: [{ head: 7 }], rowCount: 1 };
    });
    const port = createPgDatabasePort(source.pool);
    let captured!: DatabaseSession;

    await port.readSnapshot(async (session) => {
      captured = session;
      expect(() => claimApplicationAssemblyDatabaseSession(session)).toThrowError(
        expect.objectContaining({ kind: "rollback-boundary-read-snapshot" }),
      );
      const executor = claimDatabaseSession(session);
      expect("rollbackBoundary" in executor).toBe(false);
      await executor.execute({
        sql: "select head from karst.change_head",
        params: [],
        result: "rows",
      });
      await executor.execute({ sql: "select * from public.items", params: [], result: "rows" });
    });

    expect(source.connects).toBe(1);
    expect(calls).toEqual([
      "begin isolation level repeatable read read only",
      "select head from karst.change_head",
      "select * from public.items",
      "commit",
    ]);
    expect(() => claimApplicationAssemblyDatabaseSession(captured)).toThrowError(
      expect.objectContaining({ kind: "settled-session" }),
    );
  });

  it("allows independent pg transactions to overlap through separate pooled sessions", async () => {
    const entered = deferred<void>();
    const release = deferred<void>();
    let callbacks = 0;
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));
    const port = createPgDatabasePort(source.pool);
    const run = () =>
      port.transaction(async () => {
        callbacks += 1;
        if (callbacks === 2) entered.resolve();
        await release.promise;
      });

    const first = run();
    const second = run();
    await entered.promise;
    expect(source.connects).toBe(2);
    release.resolve();
    await Promise.all([first, second]);
  });

  it("serializes PGlite transactions and delegates commit and rollback to callback settlement", async () => {
    const events: string[] = [];
    let active = false;
    const firstStatement = deferred<void>();
    const database = {
      query: unusedSourceQuery,
      async transaction<T>(
        callback: (tx: {
          query(
            sql: string,
            params?: readonly unknown[],
          ): Promise<{
            readonly rows: readonly unknown[];
            readonly affectedRows: number;
          }>;
        }) => Promise<T>,
      ): Promise<T> {
        expect(active).toBe(false);
        active = true;
        events.push("begin");
        try {
          const result = await callback({
            async query(sql) {
              events.push(sql);
              if (sql === "first") firstStatement.resolve();
              return { rows: [], affectedRows: 0 };
            },
          });
          events.push("commit");
          return result;
        } catch (error) {
          events.push("rollback");
          throw error;
        } finally {
          active = false;
        }
      },
    };
    const port = createPGliteDatabasePort(database);
    const hold = deferred<void>();
    const first = port.transaction(async (session) => {
      await session.execute({ sql: "first", params: [], result: "rows" });
      await hold.promise;
    });
    const second = port.transaction(async (session) => {
      await session.execute({ sql: "second", params: [], result: "rows" });
    });
    await firstStatement.promise;
    expect(events).toEqual(["begin", "first"]);
    hold.resolve();
    await Promise.all([first, second]);
    await expect(
      port.transaction(() => {
        throw new Error("stop");
      }),
    ).rejects.toThrow("stop");

    expect(events).toEqual([
      "begin",
      "first",
      "commit",
      "begin",
      "second",
      "commit",
      "begin",
      "rollback",
    ]);
  });

  it("releases an aborted pg snapshot at once when idle and after its in-flight statement otherwise", async () => {
    const statement = deferred<{ rows: unknown[]; rowCount: number }>();
    const calls: string[] = [];
    const source = pgPool(async (sql) => {
      calls.push(sql);
      return sql === "select held" ? statement.promise : { rows: [], rowCount: 0 };
    });
    const port = createPgDatabasePort(source.pool);

    const idleAbort = new AbortController();
    const idleEntered = deferred<void>();
    const idleRelease = deferred<void>();
    let idleLateError: unknown;
    const idle = port.readSnapshot(async (session) => {
      await session.execute({ sql: "select 1", params: [], result: "rows" });
      idleEntered.resolve();
      await idleRelease.promise;
      await session
        .execute({ sql: "select 2", params: [], result: "rows" })
        .catch((error: unknown) => {
          idleLateError = error;
        });
    }, idleAbort.signal);
    await idleEntered.promise;
    idleAbort.abort();
    await expect(idle).rejects.toMatchObject({ kind: "snapshot-cancelled" });
    expect(calls).toEqual([
      "begin isolation level repeatable read read only",
      "select 1",
      "rollback",
    ]);
    expect(source.releases).toEqual([undefined]);
    idleRelease.resolve();
    await expect.poll(() => idleLateError).toMatchObject({ kind: "settled-session" });
    expect(calls).toHaveLength(3);

    calls.length = 0;
    const busyAbort = new AbortController();
    const busy = port.readSnapshot(
      (session) => session.execute({ sql: "select held", params: [], result: "rows" }),
      busyAbort.signal,
    );
    await expect.poll(() => calls).toContain("select held");
    busyAbort.abort();
    const settled = busy.then(
      () => "resolved",
      (error: unknown) => error,
    );
    await new Promise((resolve) => setImmediate(resolve));
    // The driver cannot interrupt the statement: no rollback and no release before it ends.
    expect(calls).toEqual(["begin isolation level repeatable read read only", "select held"]);
    expect(source.releases).toHaveLength(1);
    statement.resolve({ rows: [], rowCount: 0 });
    expect(await settled).toMatchObject({ kind: "snapshot-cancelled" });
    expect(calls).toEqual([
      "begin isolation level repeatable read read only",
      "select held",
      "rollback",
    ]);
    expect(source.releases).toEqual([undefined, undefined]);
  });

  it("reports an indeterminate rollback when the PGlite provider rejects commit", async () => {
    const events: string[] = [];
    const database = {
      query: unusedSourceQuery,
      async transaction<T>(
        callback: (tx: {
          query(sql: string): Promise<{
            readonly rows: readonly unknown[];
            readonly affectedRows: number;
          }>;
        }) => Promise<T>,
      ): Promise<T> {
        await callback({
          async query() {
            return { rows: [], affectedRows: 0 };
          },
        });
        events.push("provider-commit-failed");
        throw new Error("commit failed");
      },
    };

    const failure = await createPGliteDatabasePort(database)
      .transaction(async () => {
        events.push("callback");
      })
      .catch((error: unknown) => error);

    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "pglite",
      operation: "commit",
    });
    expect(events).toEqual(["callback", "provider-commit-failed"]);
  });

  it("reports rollback failure when PGlite replaces the callback refusal", async () => {
    const events: string[] = [];
    const database = {
      query: unusedSourceQuery,
      async transaction<T>(
        callback: (tx: {
          query(sql: string): Promise<{
            readonly rows: readonly unknown[];
            readonly affectedRows: number;
          }>;
        }) => Promise<T>,
      ): Promise<T> {
        try {
          return await callback({
            async query() {
              return { rows: [], affectedRows: 0 };
            },
          });
        } catch {
          events.push("provider-rollback-failed");
          throw new Error("rollback failed");
        }
      },
    };

    const failure = await createPGliteDatabasePort(database)
      .transaction(async () => {
        events.push("callback");
        throw new Error("refuse");
      })
      .catch((error: unknown) => error);

    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "pglite",
      operation: "rollback",
    });
    expect(events).toEqual(["callback", "provider-rollback-failed"]);
  });

  it("sets up a PGlite read-only repeatable-read snapshot before caller statements", async () => {
    const statements: string[] = [];
    const database = {
      query: unusedSourceQuery,
      async transaction<T>(
        callback: (tx: {
          query(sql: string): Promise<{
            readonly rows: readonly unknown[];
            readonly affectedRows: number;
          }>;
        }) => Promise<T>,
      ): Promise<T> {
        return callback({
          async query(sql) {
            statements.push(sql);
            return { rows: [], affectedRows: 0 };
          },
        });
      },
    };
    const port = createPGliteDatabasePort(database);

    await port.readSnapshot((session) =>
      session.execute({ sql: "select * from public.items", params: [], result: "rows" }),
    );

    expect(statements).toEqual([
      "set transaction isolation level repeatable read read only",
      "select * from public.items",
    ]);
  });

  it("returns PGlite nested refusal as a rejected promise", async () => {
    const database = {
      query: unusedSourceQuery,
      async transaction<T>(callback: (tx: { query(): Promise<{ rows: never[] }> }) => Promise<T>) {
        return callback({
          async query() {
            return { rows: [] };
          },
        });
      },
    };
    const port = createPGliteDatabasePort(database);

    await port.transaction(async () => {
      const nested = port.transaction(() => "unreachable");
      expect(nested).toBeInstanceOf(Promise);
      await expect(nested).rejects.toMatchObject({ kind: "nested-transaction" });
    });
  });

  it("refuses stale and unawaited PGlite session operations", async () => {
    const pending = deferred<{ rows: never[]; affectedRows: number }>();
    let captured!: DatabaseSession;
    const events: string[] = [];
    const database = {
      query: unusedSourceQuery,
      async transaction<T>(
        callback: (tx: {
          query(sql: string): Promise<{
            rows: never[];
            affectedRows: number;
          }>;
        }) => Promise<T>,
      ) {
        events.push("begin");
        try {
          const result = await callback({
            query(sql) {
              events.push(sql);
              return sql === "pending"
                ? pending.promise
                : Promise.resolve({ rows: [], affectedRows: 0 });
            },
          });
          events.push("commit");
          return result;
        } catch (error) {
          events.push("rollback");
          throw error;
        }
      },
    };
    const port = createPGliteDatabasePort(database);
    const transaction = port.transaction((session) => {
      captured = session;
      void session.execute({ sql: "pending", params: [], result: "rows" });
    });
    await Promise.resolve();
    pending.resolve({ rows: [], affectedRows: 0 });

    await expect(transaction).rejects.toMatchObject({ kind: "unawaited-operation" });
    await expect(
      captured.execute({ sql: "select 1", params: [], result: "rows" }),
    ).rejects.toMatchObject({ kind: "settled-session" });
    expect(events).toEqual(["begin", "pending", "rollback"]);
  });

  it("normalizes SQLSTATE and exact constraint identity without consulting driver prose", () => {
    const pg = normalizeDatabaseVehicleFailure(
      "pg",
      Object.assign(new Error("localized and unstable provider wording"), {
        code: "23505",
        constraint: "tasks_title_unique",
      }),
    );
    const pglite = normalizeDatabaseVehicleFailure(
      "pglite",
      Object.assign(new Error("different wording"), {
        code: "23503",
        constraint: "tasks_board_id_boards_id_fk",
      }),
    );

    expect(pg).toEqual({
      kind: "unique-constraint",
      provider: "pg",
      operation: "statement",
      sqlstate: "23505",
      constraint: "tasks_title_unique",
    });
    expect(pglite).toEqual({
      kind: "foreign-key-constraint",
      provider: "pglite",
      operation: "statement",
      sqlstate: "23503",
      constraint: "tasks_board_id_boards_id_fk",
    });
    expect(
      normalizeDatabaseVehicleFailure("pglite", {
        code: "23001",
        constraint: "tasks_board_id_boards_id_fk",
      }),
    ).toEqual({
      kind: "foreign-key-constraint",
      provider: "pglite",
      operation: "statement",
      sqlstate: "23001",
      constraint: "tasks_board_id_boards_id_fk",
    });
  });

  it("reads only vehicle failures minted by the adapter", async () => {
    const source = pgPool(async (sql) => {
      if (sql === "delete child") {
        throw Object.assign(new Error("private provider prose"), {
          code: "23001",
          constraint: "child_parent_fk",
        });
      }
      return { rows: [], rowCount: 0 };
    });
    const branded = await createPgDatabasePort(source.pool)
      .transaction((session) =>
        session.execute({ sql: "delete child", params: [], result: "affected-rows" }),
      )
      .catch((error: unknown) => error);
    const failure = readDatabaseVehicleFailure(branded);
    const lookalike = { failure };
    const forged = { name: "DatabaseVehicleError", failure };

    expect(failure).toEqual({
      kind: "foreign-key-constraint",
      provider: "pg",
      operation: "statement",
      sqlstate: "23001",
      constraint: "child_parent_fk",
    });
    expect(readDatabaseVehicleFailure(lookalike)).toBeUndefined();
    expect(readDatabaseVehicleFailure(forged)).toBeUndefined();
  });

  it("uses provider positional-row modes while preserving default object rows", async () => {
    const pg = pgPool(async (_sql, _params, rowMode) =>
      rowMode === "array"
        ? { rows: [["array-value"]], rowCount: 1 }
        : { rows: [{ value: "object-value" }], rowCount: 1 },
    );
    const pgPort = createPgDatabasePort(pg.pool);
    const pgResults = await pgPort.transaction(async (session) => ({
      object: await session.execute({ sql: "select object", params: [], result: "rows" }),
      array: await session.execute({
        sql: "select array",
        params: [],
        result: "rows",
        rowMode: "array",
      }),
    }));

    expect(pgResults.object.rows).toEqual([{ value: "object-value" }]);
    expect(pgResults.array.rows).toEqual([["array-value"]]);
    expect(pg.driverQueries[1]).toEqual({
      text: "select object",
      values: [],
      queryMode: "extended",
    });
    expect(pg.driverQueries[2]).toEqual({
      text: "select array",
      values: [],
      rowMode: "array",
      queryMode: "extended",
    });

    const options: unknown[] = [];
    const pglite = createPGliteDatabasePort({
      query: unusedSourceQuery,
      async transaction<T>(
        callback: (tx: {
          query(
            sql: string,
            params?: readonly unknown[],
            options?: { readonly rowMode: "object" | "array" },
          ): Promise<{ readonly rows: readonly unknown[]; readonly affectedRows: number }>;
        }) => Promise<T>,
      ) {
        return callback({
          async query(_sql, _params, queryOptions) {
            options.push(queryOptions);
            return queryOptions?.rowMode === "array"
              ? { rows: [["array-value"]], affectedRows: 1 }
              : { rows: [{ value: "object-value" }], affectedRows: 1 };
          },
        });
      },
    });
    const pgliteResults = await pglite.transaction(async (session) => ({
      object: await session.execute({ sql: "select object", params: [], result: "rows" }),
      array: await session.execute({
        sql: "select array",
        params: [],
        result: "rows",
        rowMode: "array",
      }),
    }));

    expect(pgliteResults.object.rows).toEqual([{ value: "object-value" }]);
    expect(pgliteResults.array.rows).toEqual([["array-value"]]);
    expect(options).toEqual([{ rowMode: "object" }, { rowMode: "array" }]);
  });

  it.each([undefined, null, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    "refuses malformed pg affected-row count %s",
    async (rowCount) => {
      const source = pgPool(async (sql) =>
        sql === "malformed" ? { rows: [], rowCount } : { rows: [], rowCount: 0 },
      );
      await expect(
        createPgDatabasePort(source.pool).transaction((session) =>
          session.execute({ sql: "malformed", params: [], result: "affected-rows" }),
        ),
      ).rejects.toMatchObject({ kind: "affected-count-malformed" });
    },
  );

  it.each([undefined, null, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    "refuses malformed PGlite affected-row count %s",
    async (affectedRows) => {
      const database = {
        query: unusedSourceQuery,
        async transaction<T>(
          callback: (tx: {
            query(): Promise<{
              readonly rows: readonly unknown[];
              readonly affectedRows?: number | null;
            }>;
          }) => Promise<T>,
        ) {
          return callback({
            async query() {
              return { rows: [], affectedRows };
            },
          });
        },
      };
      await expect(
        createPGliteDatabasePort(database).transaction((session) =>
          session.execute({ sql: "malformed", params: [], result: "affected-rows" }),
        ),
      ).rejects.toMatchObject({ kind: "affected-count-malformed" });
    },
  );

  it("refuses a provider that returns object rows for positional mode", async () => {
    const source = pgPool(async () => ({ rows: [{ value: 1 }], rowCount: 1 }));
    await expect(
      createPgDatabasePort(source.pool).transaction((session) =>
        session.execute({
          sql: "select value",
          params: [],
          result: "rows",
          rowMode: "array",
        }),
      ),
    ).rejects.toMatchObject({ kind: "result-malformed" });
  });

  it.each([
    ["array", ["not", "an", "object", "record"]],
    ["primitive", 1],
    ["null", null],
    ["custom prototype", Object.assign(Object.create({ inherited: true }), { value: 1 })],
    ["accessor", Object.defineProperty({}, "value", { enumerable: true, get: () => 1 })],
    ["symbol key", { [Symbol("hidden")]: 1 }],
    ["non-enumerable key", Object.defineProperty({}, "value", { value: 1 })],
    ["proxy", new Proxy({ value: 1 }, {})],
  ])("refuses malformed object-mode provider row: %s", async (_label, row) => {
    const source = pgPool(async (sql) =>
      sql === "malformed" ? { rows: [row], rowCount: 1 } : { rows: [], rowCount: 0 },
    );

    await expect(
      createPgDatabasePort(source.pool).transaction((session) =>
        session.execute({ sql: "malformed", params: [], result: "rows" }),
      ),
    ).rejects.toMatchObject({ kind: "result-malformed" });
  });

  it("distinguishes a malformed provider result from malformed statement input", async () => {
    const source = pgPool(async (sql) =>
      sql === "malformed" ? { rowCount: 1 } : { rows: [], rowCount: 0 },
    );

    await expect(
      createPgDatabasePort(source.pool).transaction((session) =>
        session.execute({ sql: "malformed", params: [], result: "rows" }),
      ),
    ).rejects.toMatchObject({ kind: "result-malformed" });
    await expect(
      createPgDatabasePort(source.pool).transaction((session) =>
        session.execute({ sql: "select 1", params: [], result: "invalid" as never }),
      ),
    ).rejects.toMatchObject({ kind: "statement-malformed" });
  });

  it("refuses an explicit non-member positional-row mode", async () => {
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));
    await expect(
      createPgDatabasePort(source.pool).transaction((session) =>
        session.execute({
          sql: "select value",
          params: [],
          result: "rows",
          rowMode: undefined,
        }),
      ),
    ).rejects.toMatchObject({ kind: "statement-malformed" });
    expect(source.driverQueries).toEqual(["begin", "rollback"]);
  });

  it("treats hostile structured-error accessors and proxies as opaque", async () => {
    let traps = 0;
    const accessorError = Object.defineProperties(new Error("private"), {
      code: {
        get() {
          traps += 1;
          throw new Error("getter escaped");
        },
      },
      constraint: {
        get() {
          traps += 1;
          throw new Error("getter escaped");
        },
      },
    });
    const proxyError = new Proxy(new Error("private"), {
      get() {
        traps += 1;
        throw new Error("proxy escaped");
      },
      getPrototypeOf() {
        traps += 1;
        throw new Error("proxy escaped");
      },
      getOwnPropertyDescriptor() {
        traps += 1;
        throw new Error("proxy escaped");
      },
    });
    const forgedVehicleError = Object.defineProperty({}, "failure", {
      get() {
        traps += 1;
        throw new Error("forged wrapper escaped");
      },
    });

    expect(normalizeDatabaseVehicleFailure("pg", accessorError)).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "statement",
    });
    expect(normalizeDatabaseVehicleFailure("pglite", proxyError)).toEqual({
      kind: "vehicle-fault",
      provider: "pglite",
      operation: "statement",
    });
    expect(normalizeDatabaseVehicleFailure("pg", forgedVehicleError)).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "statement",
    });
    const source = pgPool(async (sql) => {
      if (sql === "hostile") throw proxyError;
      return { rows: [], rowCount: 0 };
    });
    const failure = await createPgDatabasePort(source.pool)
      .transaction((session) => session.execute({ sql: "hostile", params: [], result: "rows" }))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(readDatabaseVehicleFailure(failure)).toMatchObject({ kind: "vehicle-fault" });
    expect(traps).toBe(0);
  });

  it("surfaces statement driver failures only through the finite vehicle failure union", async () => {
    const source = pgPool(async (sql) => {
      if (sql === "insert") {
        throw Object.assign(new Error("do not classify this prose"), {
          code: "23514",
          constraint: "items_state_check",
        });
      }
      return { rows: [], rowCount: 0 };
    });
    const port = createPgDatabasePort(source.pool);

    const failure = await port
      .transaction((session) =>
        session.execute({ sql: "insert", params: [], result: "affected-rows" }),
      )
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "check-constraint",
      provider: "pg",
      operation: "statement",
      sqlstate: "23514",
      constraint: "items_state_check",
    });
    expect(failure).not.toHaveProperty("cause");
    expect((failure as Error).message).not.toContain("do not classify this prose");
  });

  it("normalizes pg begin failure without exposing provider prose", async () => {
    const source = pgPool(async (sql) => {
      if (sql === "begin") {
        throw Object.assign(new Error("secret connection provider detail"), { code: "08006" });
      }
      return { rows: [], rowCount: 0 };
    });
    const failure = await createPgDatabasePort(source.pool)
      .transaction(() => "unreachable")
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "begin",
      sqlstate: "08006",
    });
    expect(failure).not.toHaveProperty("cause");
    expect((failure as Error).message).not.toContain("secret");
  });

  it("destroys a pg connection that reported a client error and removes its listener", async () => {
    const releases: unknown[] = [];
    const listeners = new Set<(error: Error) => void>();
    const clientError = new Error("connection terminated");
    const port = createPgDatabasePort({
      connect: async () => ({
        query: async () => ({ rows: [], rowCount: 0 }),
        release: (error?: unknown) => releases.push(error),
        on: (_event: "error", listener: (error: Error) => void) => listeners.add(listener),
        removeListener: (_event: "error", listener: (error: Error) => void) =>
          listeners.delete(listener),
      }),
    });

    await port.transaction(() => {
      expect(listeners.size).toBe(1);
    });
    expect(releases).toEqual([undefined]);
    expect(listeners.size).toBe(0);

    await port.transaction(() => {
      for (const listener of listeners) listener(clientError);
    });
    expect(releases).toEqual([undefined, clientError]);
    expect(listeners.size).toBe(0);
  });

  it("rejects the first statement of a lazy HTTP transaction whose begin fails", async () => {
    const pg = createPgDatabasePort(
      pgPool(async (sql) => {
        if (sql === "begin") throw Object.assign(new Error("no begin"), { code: "08006" });
        return { rows: [], rowCount: 0 };
      }).pool,
    );
    const pglite = createPGliteDatabasePort({
      query: unusedSourceQuery,
      transaction: async () => {
        throw Object.assign(new Error("no begin"), { code: "08006" });
      },
    });
    for (const [provider, port] of [
      ["pg", pg],
      ["pglite", pglite],
    ] as const) {
      const transaction = lazyHttpEntryTransaction<DatabaseSession>({
        begin: (body) => port.transaction(body),
        stage: () => {
          throw new Error("unreachable: the transaction never opened");
        },
        lifetime: () => new Error("unreachable: the transaction is live"),
      });
      const failure = await Promise.resolve(transaction.databaseQuery({} as never)).catch(
        (error: unknown) => error,
      );
      expect(transaction.begun()).toBe(true);
      expect(readDatabaseVehicleFailure(failure)).toEqual({
        kind: "vehicle-fault",
        provider,
        operation: "begin",
        sqlstate: "08006",
      });
      await expect(transaction.rollback(failure)).resolves.toBeUndefined();
    }
  });

  it("surfaces a rollback failure through the finite vehicle failure union", async () => {
    const source = pgPool(async (sql) => {
      if (sql === "rollback") {
        throw Object.assign(new Error("rollback provider detail"), { code: "08006" });
      }
      return { rows: [], rowCount: 0 };
    });
    const failure = await createPgDatabasePort(source.pool)
      .transaction(() => {
        throw new Error("domain refusal");
      })
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "rollback",
      sqlstate: "08006",
    });
    expect(source.releases[0]).toBeInstanceOf(Error);
  });

  it("refuses an over-limit statement before it reaches the selected session", async () => {
    let statementCalls = 0;
    const source = pgPool(async (sql) => {
      if (sql !== "begin" && sql !== "rollback") statementCalls += 1;
      return { rows: [], rowCount: 0 };
    });
    const port = createPgDatabasePort(source.pool);
    const params = Array.from({ length: DATABASE_STATEMENT_MAX_PARAMS + 1 }, () => null);

    const failure = await port
      .transaction((session) => session.execute({ sql: "select 1", params, result: "rows" }))
      .catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(DatabasePortRefusal);
    expect(failure).toMatchObject({ kind: "statement-limit" });
    expect(statementCalls).toBe(0);
  });

  it("bounds parameter bytes as well as parameter count", async () => {
    let statementCalls = 0;
    const source = pgPool(async (sql) => {
      if (sql !== "begin" && sql !== "rollback") statementCalls += 1;
      return { rows: [], rowCount: 0 };
    });
    const failure = await createPgDatabasePort(source.pool)
      .transaction((session) =>
        session.execute({
          sql: "select $1",
          params: ["x".repeat(DATABASE_STATEMENT_MAX_PARAM_BYTES + 1)],
          result: "rows",
        }),
      )
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ kind: "statement-limit" });
    expect(statementCalls).toBe(0);
  });

  it("binds a byte parameter as hex of its exact view, on its own copy", async () => {
    const seen: unknown[] = [];
    const source = pgPool(async (_sql, values) => {
      seen.push(...(values ?? []));
      return { rows: [], rowCount: 0 };
    });
    const backing = new Uint8Array([0, 0xde, 0xad, 0xbe, 0xef, 0]);
    await createPgDatabasePort(source.pool).transaction(async (session) => {
      const executed = session.execute({
        sql: "select $1",
        params: [backing.subarray(1, 5)],
        result: "rows",
      });
      backing.fill(0);
      await executed;
    });
    expect(seen).toEqual(["\\xdeadbeef"]);
  });

  it("a host-written port binds a byte parameter in binary over its exact view, with no copy", async () => {
    const seen: unknown[] = [];
    const source = pgPool(async (_sql, values) => {
      seen.push(...(values ?? []));
      return { rows: [], rowCount: 0 };
    });
    const backing = new Uint8Array([0, 0xde, 0xad, 0xbe, 0xef, 0]);
    await createPgDatabasePort(source.pool, {
      hostWritten: true,
    }).transaction((session) =>
      session.execute({ sql: "select $1", params: [backing.subarray(1, 5)], result: "rows" }),
    );
    expect(seen).toHaveLength(1);
    const bound = seen[0] as Buffer;
    expect(Buffer.isBuffer(bound)).toBe(true);
    expect(bound.buffer).toBe(backing.buffer);
    expect([bound.byteOffset, bound.byteLength]).toEqual([1, 4]);
  });

  it("a host-written port still refuses a byte parameter that is not an exact Uint8Array", async () => {
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));
    await expect(
      createPgDatabasePort(source.pool, {
        hostWritten: true,
      }).transaction((session) =>
        session.execute({ sql: "select $1", params: [Buffer.from([1])], result: "rows" }),
      ),
    ).rejects.toMatchObject({ kind: "statement-malformed" });
  });

  it("a port's parameter limit is its own, and an infinite one counts no bytes", async () => {
    const seen: string[] = [];
    const source = pgPool(async (sql) => {
      seen.push(sql);
      return { rows: [], rowCount: 0 };
    });
    const execute = (port: DatabasePort, params: readonly string[]) =>
      port.transaction((session) =>
        session.execute({ sql: "select $1", params: [...params], result: "rows" }),
      );

    const small = createPgDatabasePort(source.pool, { maxParameterBytes: 4 });
    await expect(execute(small, ["abcd"])).resolves.toMatchObject({ kind: "rows" });
    await expect(execute(small, ["abcde"])).rejects.toMatchObject({ kind: "statement-limit" });

    const unbounded = createPgDatabasePort(source.pool, {
      hostWritten: true,
    });
    const large = "x".repeat(DATABASE_STATEMENT_MAX_PARAM_BYTES + 1);
    const encode = vi.spyOn(TextEncoder.prototype, "encode");
    try {
      await expect(execute(unbounded, [large])).resolves.toMatchObject({ kind: "rows" });
      expect(encode.mock.calls).toEqual([["select $1"]]);
    } finally {
      encode.mockRestore();
    }

    // The statement's other limits hold on every port.
    await expect(
      unbounded.transaction((session) =>
        session.execute({
          sql: "select 1",
          params: Array.from({ length: DATABASE_STATEMENT_MAX_PARAMS + 1 }, () => null),
          result: "rows",
        }),
      ),
    ).rejects.toMatchObject({ kind: "statement-limit" });
    await expect(
      unbounded.transaction((session) =>
        session.execute({
          sql: `select '${"x".repeat(DATABASE_STATEMENT_MAX_SQL_BYTES)}'`,
          params: [],
          result: "rows",
        }),
      ),
    ).rejects.toMatchObject({ kind: "statement-limit" });
  });

  it("normalizes JSON and binary once before caller mutation can change driver values", async () => {
    const seen: Array<{ sql: string; params: readonly unknown[] }> = [];
    const source = pgPool(async (sql, params = []) => {
      seen.push({ sql, params });
      return { rows: [], rowCount: 0 };
    });
    const json = { label: "café", nested: [1, true, null] };
    const array = ["first", { n: 2 }] as Array<string | { n: number }>;
    const binary = new Uint8Array([0, 15, 255]);
    const params = [json, array, binary, "kept"];
    const statement = { sql: "select $1, $2, $3, $4", params, result: "rows" as const };

    await createPgDatabasePort(source.pool).transaction(async (session) => {
      const operation = session.execute(statement);
      statement.sql = "commit";
      json.label = "changed";
      json.nested[0] = 99;
      array[0] = "changed";
      (array[1] as { n: number }).n = 99;
      binary[0] = 255;
      params[3] = "changed";
      await operation;
    });

    expect(seen).toEqual([
      { sql: "begin", params: [] },
      {
        sql: "select $1, $2, $3, $4",
        params: [
          '{"label":"café","nested":[1,true,null]}',
          '["first",{"n":2}]',
          "\\x000fff",
          "kept",
        ],
      },
      { sql: "commit", params: [] },
    ]);
  });

  it("bounds the actual UTF-8, JSON, and binary representations sent to drivers", async () => {
    let statementCalls = 0;
    const source = pgPool(async (sql) => {
      if (sql !== "begin" && sql !== "rollback") statementCalls += 1;
      return { rows: [], rowCount: 0 };
    });
    const port = createPgDatabasePort(source.pool);
    const oversized: readonly unknown[] = [
      "é".repeat(Math.floor(DATABASE_STATEMENT_MAX_PARAM_BYTES / 2) + 1),
      { payload: "x".repeat(DATABASE_STATEMENT_MAX_PARAM_BYTES) },
      new Uint8Array(Math.floor(DATABASE_STATEMENT_MAX_PARAM_BYTES / 2) + 1),
    ];

    for (const parameter of oversized) {
      await expect(
        port.transaction((session) =>
          session.execute({ sql: "select $1", params: [parameter] as never, result: "rows" }),
        ),
      ).rejects.toMatchObject({ kind: "statement-limit" });
    }
    expect(statementCalls).toBe(0);
  });

  it("rejects custom parameter behavior without invoking hooks or traps", async () => {
    let effects = 0;
    const customPrototype = Object.assign(Object.create({ inherited: true }), { value: 1 });
    const toJSON = {
      toJSON() {
        effects += 1;
        return { admitted: true };
      },
    };
    const toPostgres = {
      toPostgres() {
        effects += 1;
        return "admitted";
      },
    };
    const accessor = Object.defineProperty({}, "value", {
      enumerable: true,
      get() {
        effects += 1;
        return 1;
      },
    });
    const proxy = new Proxy(
      { value: 1 },
      {
        get() {
          effects += 1;
          return 1;
        },
        ownKeys() {
          effects += 1;
          return ["value"];
        },
      },
    );
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));
    const port = createPgDatabasePort(source.pool);

    for (const parameter of [customPrototype, toJSON, toPostgres, accessor, proxy, cycle]) {
      await expect(
        port.transaction((session) =>
          session.execute({ sql: "select $1", params: [parameter] as never, result: "rows" }),
        ),
      ).rejects.toMatchObject({ kind: "statement-malformed" });
    }
    expect(effects).toBe(0);
  });

  it("freezes and binds the exposed session while refusing prototype forgery", async () => {
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));
    await createPgDatabasePort(source.pool).transaction(async (session) => {
      expect(Object.isFrozen(session)).toBe(true);
      expect(Reflect.set(session, "execute", () => Promise.resolve({}))).toBe(false);
      const execute = session.execute;
      await expect(
        execute({
          sql: "select 1",
          params: [],
          result: "affected-rows",
        }),
      ).resolves.toMatchObject({
        kind: "affected-rows",
        affectedRows: 0,
      });
      const forged = Object.create(Object.getPrototypeOf(session)) as DatabaseSession;
      await expect(
        forged.execute({ sql: "select 1", params: [], result: "rows" }),
      ).rejects.toMatchObject({ kind: "forged-session" });
    });
  });

  it.each([
    "BEGIN",
    "commit",
    " ROLLBACK",
    "\n-- leading\nSAVEPOINT mine",
    "/* leading /* nested */ comment */ RELEASE SAVEPOINT mine",
    "ABORT",
    "END",
    "START/**/TRANSACTION",
    "PREPARE /* hidden */ TRANSACTION 'gid'",
    "SET\nTRANSACTION ISOLATION LEVEL SERIALIZABLE",
    "SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY",
    "SET LOCAL SESSION CHARACTERISTICS AS TRANSACTION READ ONLY",
    "SET SESSION SESSION CHARACTERISTICS AS TRANSACTION READ ONLY",
    "select 1; /* hidden */ commit",
  ])("refuses callback transaction-control SQL: %s", async (sql) => {
    const calls: string[] = [];
    const source = pgPool(async (statement) => {
      calls.push(statement);
      return { rows: [], rowCount: 0 };
    });

    await expect(
      createPgDatabasePort(source.pool).transaction((session) =>
        session.execute({ sql, params: [], result: "rows" }),
      ),
    ).rejects.toMatchObject({ kind: "transaction-control" });
    expect(calls).toEqual(["begin", "rollback"]);
  });

  it("admits transaction-control words only when enclosed by a complete dollar-quoted body", async () => {
    const body = `create function public.guard() returns trigger language plpgsql as $guard$
begin
  return NEW;
end
$guard$`;
    const calls: string[] = [];
    const source = pgPool(async (statement) => {
      calls.push(statement);
      return { rows: [], rowCount: 0 };
    });

    await createPgDatabasePort(source.pool).transaction((session) =>
      session.execute({ sql: body, params: [], result: "rows" }),
    );

    expect(calls).toEqual(["begin", body, "commit"]);
  });
});

describe("readStatement: one read statement", () => {
  const select = { sql: "select $1::text as value", params: ["a"], result: "rows" } as const;

  it("runs on pg as one extended query with no begin or commit, and releases the client", async () => {
    const source = pgPool(async () => ({ rows: [{ value: "a" }], rowCount: 1 }));
    const result = await createPgDatabasePort(source.pool).readStatement(select);

    expect(result).toEqual({ kind: "rows", rows: [{ value: "a" }] });
    expect(Object.isFrozen(result.rows)).toBe(true);
    expect(source.driverQueries).toEqual([
      { text: select.sql, values: ["a"], queryMode: "extended" },
    ]);
    expect(source.connects).toBe(1);
    expect(source.releases).toEqual([undefined]);
  });

  it("keeps a pg client after a statement failure and destroys it after a lost connection", async () => {
    const failing = (error: Error) => pgPool(async () => Promise.reject(error));
    const refused = failing(
      Object.assign(new Error("password=hunter2"), { code: "42P01", severity: "ERROR" }),
    );
    const statementFailure = await createPgDatabasePort(refused.pool)
      .readStatement(select)
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(statementFailure)).toEqual({
      kind: "undefined-object",
      provider: "pg",
      operation: "statement",
      sqlstate: "42P01",
    });
    expect(String(statementFailure)).not.toContain("hunter2");
    expect(refused.releases).toEqual([undefined]);

    const lostError = new Error("Connection terminated unexpectedly");
    const lost = failing(lostError);
    const lostFailure = await createPgDatabasePort(lost.pool)
      .readStatement(select)
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(lostFailure)).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "statement",
    });
    expect(lost.releases).toEqual([lostError]);
  });

  it("destroys a pg client that reported an error, and types connect and release failures", async () => {
    const eventError = new Error("socket gone");
    const releases: unknown[] = [];
    const listeners = new Set<(error: Error) => void>();
    const emitting = createPgDatabasePort({
      connect: async () => ({
        query: async () => {
          for (const listener of listeners) listener(eventError);
          return { rows: [], rowCount: 0 };
        },
        release: (error?: Error | boolean) => void releases.push(error),
        on: (_event: "error", listener: (error: Error) => void) => listeners.add(listener),
        removeListener: (_event: "error", listener: (error: Error) => void) =>
          listeners.delete(listener),
      }),
    });
    await expect(emitting.readStatement(select)).resolves.toEqual({ kind: "rows", rows: [] });
    expect(releases).toEqual([eventError]);
    expect(listeners.size).toBe(0);

    const connect = await createPgDatabasePort({
      connect: async () => Promise.reject(Object.assign(new Error("down"), { code: "08006" })),
    })
      .readStatement(select)
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(connect)).toMatchObject({
      kind: "vehicle-fault",
      operation: "connect",
    });

    const release = await createPgDatabasePort({
      connect: async () => ({
        query: async () => ({ rows: [], rowCount: 0 }),
        release: () => {
          throw new Error("release failed");
        },
      }),
    })
      .readStatement(select)
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(release)).toMatchObject({
      kind: "vehicle-fault",
      operation: "release",
    });
  });

  it("refuses before the driver: control SQL, an affected-rows expectation, and the byte limit", async () => {
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));
    const port = createPgDatabasePort(source.pool);
    await expect(
      port.readStatement({ sql: "select 1; commit", params: [], result: "rows" }),
    ).rejects.toMatchObject({ kind: "transaction-control" });
    await expect(
      port.readStatement({
        sql: "delete from items",
        params: [],
        result: "affected-rows",
      } as never),
    ).rejects.toMatchObject({ kind: "statement-malformed" });
    await expect(
      port.readStatement({
        sql: "select $1::text",
        params: ["x".repeat(DATABASE_STATEMENT_MAX_PARAM_BYTES + 1)],
        result: "rows",
      }),
    ).rejects.toMatchObject({ kind: "statement-limit" });
    expect(source.connects).toBe(0);

    const unlimited = createPgDatabasePort(source.pool, {
      hostWritten: true,
    });
    await expect(
      unlimited.readStatement({
        sql: "select $1::text",
        params: ["x".repeat(DATABASE_STATEMENT_MAX_PARAM_BYTES + 1)],
        result: "rows",
      }),
    ).resolves.toEqual({ kind: "rows", rows: [] });
  });

  it("reads on PGlite through the source's query, with no transaction", async () => {
    const port = createPGliteDatabasePort({
      query: async () => ({ rows: [{ value: "a" }] }),
      transaction: async () => {
        throw new Error("a read opens no transaction");
      },
    });
    await expect(port.readStatement(select)).resolves.toEqual({
      kind: "rows",
      rows: [{ value: "a" }],
    });
  });

  it("refuses inside a transaction on pg without a second connection", async () => {
    const source = pgPool(async () => ({ rows: [], rowCount: 0 }));
    const pg = createPgDatabasePort(source.pool);
    await pg.transaction(async () => {
      await expect(pg.readStatement(select)).rejects.toMatchObject({
        kind: "nested-transaction",
      });
    });
    expect(source.connects).toBe(1);
  });
});

describe("previewSnapshot: one preview transaction", () => {
  const read = (sql: string) => ({ sql, params: [], result: "rows" }) as const;
  const preview = {
    shapeLocks: ["Task", "Note", "Task"],
    check: (session: DatabaseSession) => session.execute(read("select 1 as checked")),
    temporary: ["create temp view task as select 1 as id"],
  };
  const pgPreviewPool = (leftover: boolean, failRollback = false) =>
    pgPool(async (sql) => {
      if (sql === "rollback" && failRollback) throw new Error("rollback lost");
      return sql.includes("pg_my_temp_schema")
        ? { rows: [{ leftover }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    });
  const pgCalls = (source: ReturnType<typeof pgPool>) =>
    source.driverQueries.map((query) =>
      typeof query === "string" ? query : { text: query.text, values: query.values },
    );

  it("on pg: session shape locks, a repeatable-read BEGIN, the check, the DDL, read-only, the reads, then rollback and unlock", async () => {
    const source = pgPreviewPool(false);
    const value = await createPgDatabasePort(source.pool).previewSnapshot(
      preview,
      async (session) => (await session.execute(read("select * from task"))).kind,
    );
    expect(value).toBe("rows");
    expect(pgCalls(source)).toEqual([
      {
        text: expect.stringContaining("pg_advisory_lock_shared(hashtextextended(name, 0))"),
        values: ['["Note","Task"]'],
      },
      "begin isolation level repeatable read",
      { text: "select 1 as checked", values: [] },
      { text: "create temp view task as select 1 as id", values: [] },
      { text: "set transaction read only", values: [] },
      { text: "select * from task", values: [] },
      "rollback",
      expect.stringContaining("pg_advisory_unlock_all()"),
    ]);
    expect(source.releases).toEqual([undefined]);
  });

  it("on pg: takes no lock statement for no entities, and rolls back a refused check before any DDL", async () => {
    const source = pgPreviewPool(false);
    await expect(
      createPgDatabasePort(source.pool).previewSnapshot(
        {
          shapeLocks: [],
          check: () => {
            throw new Error("saved shape moved");
          },
          temporary: preview.temporary,
        },
        () => "unreached",
      ),
    ).rejects.toThrow("saved shape moved");
    expect(pgCalls(source)).toEqual([
      "begin isolation level repeatable read",
      "rollback",
      expect.stringContaining("pg_advisory_unlock_all()"),
    ]);
    expect(source.releases).toEqual([undefined]);
  });

  it("on pg: rolls back and unlocks a cancelled preview after its in-flight statement", async () => {
    const held = deferred<{ rows: readonly unknown[]; rowCount: number }>();
    const source = pgPool(async (sql) => {
      if (sql === "select held") return held.promise;
      return sql.includes("pg_my_temp_schema")
        ? { rows: [{ leftover: false }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    });
    const abort = new AbortController();
    const cancelled = createPgDatabasePort(source.pool).previewSnapshot(
      { shapeLocks: ["Task"], temporary: [] },
      (session) => session.execute(read("select held")),
      abort.signal,
    );
    await expect.poll(() => source.driverQueries.length).toBe(4);
    abort.abort();
    held.resolve({ rows: [], rowCount: 0 });
    await expect(cancelled).rejects.toMatchObject({ kind: "snapshot-cancelled" });
    expect(pgCalls(source).slice(3)).toEqual([
      { text: "select held", values: [] },
      "rollback",
      expect.stringContaining("pg_advisory_unlock_all()"),
    ]);
    expect(source.releases).toEqual([undefined]);
  });

  it("on pg: a cancel between the DDL and read-only rolls back before read-only and the statement that waited", async () => {
    const abort = new AbortController();
    const source = pgPool(async (sql) => {
      if (sql.startsWith("create temp view")) abort.abort();
      return sql.includes("pg_my_temp_schema")
        ? { rows: [{ leftover: false }], rowCount: 1 }
        : { rows: [], rowCount: 0 };
    });
    let reached = false;
    await expect(
      createPgDatabasePort(source.pool).previewSnapshot(
        { shapeLocks: [], temporary: preview.temporary },
        async (session) => {
          await session.execute({ sql: "select * from task", params: [], result: "rows" });
          reached = true;
        },
        abort.signal,
      ),
    ).rejects.toMatchObject({ kind: "snapshot-cancelled" });
    expect(reached).toBe(false);
    expect(pgCalls(source)).toEqual([
      "begin isolation level repeatable read",
      { text: "create temp view task as select 1 as id", values: [] },
      "rollback",
      expect.stringContaining("pg_advisory_unlock_all()"),
    ]);
    expect(source.releases).toEqual([undefined]);
  });

  it("on pg: runs metadata reads as they come and the DDL at the callback session's first statement, none without one", async () => {
    const source = pgPreviewPool(false);
    const port = createPgDatabasePort(source.pool);
    await port.previewSnapshot(preview, async (session, metadata) => {
      await metadata.execute(read("select head"));
      await session.execute(read("select * from task"));
      await metadata.execute(read("select head again"));
    });
    await port.previewSnapshot(preview, (_session, metadata) =>
      metadata.execute(read("select head")),
    );
    const statement = (text: string) => ({ text, values: [] });
    const checked = [
      { text: expect.stringContaining("pg_advisory_lock_shared"), values: ['["Note","Task"]'] },
      "begin isolation level repeatable read",
      statement("select 1 as checked"),
    ];
    const ended = ["rollback", expect.stringContaining("pg_advisory_unlock_all()")];
    expect(pgCalls(source)).toEqual([
      ...checked,
      statement("select head"),
      statement("create temp view task as select 1 as id"),
      statement("set transaction read only"),
      statement("select * from task"),
      statement("select head again"),
      ...ended,
      ...checked,
      statement("select head"),
      ...ended,
    ]);
  });

  it("on pg: destroys the connection when a temporary object outlives the rollback, or the rollback fails", async () => {
    for (const [source, calls] of [
      [pgPreviewPool(true), ["rollback", expect.stringContaining("pg_advisory_unlock_all()")]],
      [pgPreviewPool(false, true), ["rollback"]],
    ] as const) {
      const failure = await createPgDatabasePort(source.pool)
        .previewSnapshot(preview, () => "read")
        .catch((error: unknown) => error);
      expect(readDatabaseVehicleFailure(failure)).toEqual({
        kind: "vehicle-fault",
        provider: "pg",
        operation: "rollback",
      });
      expect(pgCalls(source).slice(-calls.length)).toEqual(calls);
      // Released as broken: the pool closes it, and its session locks go with it.
      expect(source.releases).toEqual([expect.any(Error)]);
    }
  });

  it("on PGlite: a repeatable-read transaction marked preview, the check, the DDL, read-only, the reads, then rollback", async () => {
    const events: unknown[] = [];
    const port = createPGliteDatabasePort({
      query: unusedSourceQuery,
      async transaction<T>(
        callback: (tx: {
          query(sql: string): Promise<{ rows: readonly unknown[]; affectedRows: number }>;
        }) => Promise<T>,
        options?: { readonly preview: true },
      ): Promise<T> {
        events.push(options);
        try {
          return await callback({
            async query(sql) {
              events.push(sql);
              return { rows: [], affectedRows: 0 };
            },
          });
        } catch (error) {
          events.push("rollback");
          throw error;
        }
      },
    });
    await expect(
      port.previewSnapshot(preview, async (session) => {
        await session.execute(read("select * from task"));
        return "read";
      }),
    ).resolves.toBe("read");
    expect(events).toEqual([
      { preview: true },
      "set transaction isolation level repeatable read",
      "select 1 as checked",
      "create temp view task as select 1 as id",
      "set transaction read only",
      "select * from task",
      "rollback",
    ]);
  });

  /** `node:sqlite` beneath the core, logging what runs; an armed `onRollback` replaces a ROLLBACK. */
  async function loggedSqlite() {
    let onRollback: ((db: DatabaseSync) => void) | undefined;
    let beforeStatement: ((sql: string) => void) | undefined;
    const root = await mkdtemp(join(tmpdir(), "karst-preview-"));
    const path = join(root, "database.sqlite");
    const db = new DatabaseSync(path, { timeout: 0 });
    const log: string[] = [];
    const connection: SqliteConnection = {
      journalMode: "wal",
      backendId: "test",
      get isOpen() {
        return db.isOpen;
      },
      get isTransaction() {
        return db.isTransaction;
      },
      prepare: (sql) => {
        const statement = db.prepare(sql);
        const logged =
          <A extends unknown[], R>(run: (...args: A) => R) =>
          (...args: A) => {
            if (!sql.startsWith("select changes()")) log.push(sql);
            beforeStatement?.(sql);
            return run(...args);
          };
        return {
          get: logged((...params) => statement.get(...(params as SQLInputValue[]))),
          all: logged((...params) => statement.all(...(params as SQLInputValue[]))),
          run: logged((...params) => statement.run(...(params as SQLInputValue[]))),
          setReturnArrays: (enabled) => statement.setReturnArrays(enabled),
        };
      },
      exec: (sql) => {
        log.push(sql);
        if (sql === "ROLLBACK" && onRollback !== undefined) onRollback(db);
        else db.exec(sql);
      },
      function: (name, implementation) => db.function(name, implementation),
      close: () => db.close(),
      yield: () => new Promise<void>((resolve) => setImmediate(resolve)),
    };
    prepareSqliteConnection(connection, { path, projectInstanceId: "test-project" });
    db.exec("create table item (id text primary key) strict; insert into item values ('saved')");
    const source = sourceOverConnection(connection, 0);
    return {
      db,
      log,
      arm: (replacement: (db: DatabaseSync) => void) => {
        onRollback = replacement;
      },
      /** Runs just before each prepared statement steps, on the test's side of the connection. */
      before: (hook: (sql: string) => void) => {
        beforeStatement = hook;
      },
      path,
      port: createSerializedDatabasePort(source),
      close: async () => {
        source.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  }

  it("on SQLite: a deferred BEGIN, the check, the DDL, query_only, the reads, then rollback, query_only off and the temporary check", async () => {
    const sqlite = await loggedSqlite();
    try {
      sqlite.log.length = 0;
      const rows = await sqlite.port.previewSnapshot(
        {
          shapeLocks: ["Item"],
          check: (session) => session.execute(read("select count(*) as n from main.item")),
          temporary: ["create temp view item as select id, 'shown' as label from main.item"],
        },
        async (session) => (await session.execute(read("select id, label from item"))).rows,
      );
      expect(rows).toEqual([{ id: "saved", label: "shown" }]);
      expect(sqlite.log).toEqual([
        "BEGIN",
        "select 1 from main.sqlite_master limit 1",
        "select count(*) as n from main.item",
        "create temp view item as select id, 'shown' as label from main.item",
        "PRAGMA query_only=ON",
        "select id, label from item",
        "ROLLBACK",
        "PRAGMA query_only=OFF",
        "select 1 from temp.sqlite_master limit 1",
      ]);
    } finally {
      await sqlite.close();
    }
  });

  it("on SQLite: fixes its snapshot at BEGIN, so a commit after it is not read, with no check", async () => {
    const sqlite = await loggedSqlite();
    const other = new DatabaseSync(sqlite.path, { timeout: 0 });
    try {
      const view = "create temp view item as select id from main.item";
      sqlite.before((sql) => {
        if (sql === view) other.exec("insert into item values ('after-begin')");
      });
      await expect(
        sqlite.port.previewSnapshot(
          { shapeLocks: [], temporary: [view] },
          async (session) => (await session.execute(read("select id from item"))).rows,
        ),
      ).resolves.toEqual([{ id: "saved" }]);
      expect(other.prepare("select id from item order by id").all()).toEqual([
        { id: "after-begin" },
        { id: "saved" },
      ]);
    } finally {
      other.close();
      await sqlite.close();
    }
  });

  it("on SQLite: runs metadata reads as they come and the DDL at the callback session's first statement, none without one", async () => {
    const sqlite = await loggedSqlite();
    try {
      const view = "create temp view item as select id, 'shown' as label from main.item";
      const preview = { shapeLocks: [], temporary: [view] };
      sqlite.log.length = 0;
      await expect(
        sqlite.port.previewSnapshot(preview, async (session, metadata) => [
          (await metadata.execute(read("select * from item"))).rows,
          (await session.execute(read("select id, label from item"))).rows,
          (await metadata.execute(read("select * from item"))).rows,
        ]),
      ).resolves.toEqual([
        [{ id: "saved" }],
        [{ id: "saved", label: "shown" }],
        [{ id: "saved", label: "shown" }],
      ]);
      await sqlite.port.previewSnapshot(preview, (_session, metadata) =>
        metadata.execute(read("select * from item")),
      );
      const ended = [
        "ROLLBACK",
        "PRAGMA query_only=OFF",
        "select 1 from temp.sqlite_master limit 1",
      ];
      expect(sqlite.log).toEqual([
        "BEGIN",
        "select 1 from main.sqlite_master limit 1",
        "select * from item",
        view,
        "PRAGMA query_only=ON",
        "select id, label from item",
        "select * from item",
        ...ended,
        "BEGIN",
        "select 1 from main.sqlite_master limit 1",
        "select * from item",
        ...ended,
      ]);
    } finally {
      await sqlite.close();
    }
  });

  it("on SQLite: a cancel between the DDL and read-only rolls back before query_only and the statement that waited", async () => {
    const sqlite = await loggedSqlite();
    try {
      const abort = new AbortController();
      const view = "create temp view item as select 'shadow' as id";
      sqlite.before((sql) => {
        if (sql === view) abort.abort();
      });
      let reached = false;
      await expect(
        sqlite.port.previewSnapshot(
          { shapeLocks: [], temporary: [view] },
          async (session) => {
            await session.execute({ sql: "select id from item", params: [], result: "rows" });
            reached = true;
          },
          abort.signal,
        ),
      ).rejects.toMatchObject({ kind: "snapshot-cancelled" });
      expect(reached).toBe(false);
      expect(sqlite.log).not.toContain("PRAGMA query_only=ON");
      expect(sqlite.log.slice(-3)).toEqual([
        "ROLLBACK",
        "PRAGMA query_only=OFF",
        "select 1 from temp.sqlite_master limit 1",
      ]);
      expect(sqlite.db.prepare("select name from temp.sqlite_master").all()).toEqual([]);
    } finally {
      await sqlite.close();
    }
  });

  it("on SQLite: closes the connection when a temporary object outlives the rollback, or the rollback fails", async () => {
    for (const onRollback of [
      (db: DatabaseSync) => db.exec("COMMIT"),
      () => {
        throw Object.assign(new Error("disk I/O error"), { errcode: 10 });
      },
    ]) {
      const sqlite = await loggedSqlite();
      sqlite.arm(onRollback);
      try {
        const failure = await sqlite.port
          .previewSnapshot(
            { shapeLocks: [], temporary: ["create temp view item as select 'shadow' as id"] },
            (session) => session.execute(read("select id from item")),
          )
          .catch((error: unknown) => error);
        expect(readDatabaseVehicleFailure(failure)).toEqual({
          kind: "vehicle-fault",
          provider: "sqlite",
          operation: "rollback",
        });
        expect(sqlite.db.isOpen).toBe(false);
        await expect(sqlite.port.readStatement(read("select id from item"))).rejects.toThrow();
      } finally {
        await sqlite.close();
      }
    }
  });
});
