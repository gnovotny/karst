import { AsyncLocalStorage } from "node:async_hooks";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectShape } from "@karst/db/shape";
import { describe, expect, it, vi } from "vitest";
import {
  claimApplicationAssemblyDatabaseSession,
  createPgDatabasePort,
  createPGliteDatabasePort,
  readDatabaseVehicleFailure,
} from "../src/database-port.js";
import {
  createApplicationPhysicalDatabaseBinder,
  createPhysicalDatabaseBinder,
} from "../src/physical-database.js";
import { createShapeDatabaseTransactionBinding } from "../src/shape-database.js";
import { SQLITE_BOOT_DDL } from "../src/sqlite-boot-ddl.js";
import { openSqliteDatabaseSource } from "../src/sqlite-database.js";
import { openFreshPGlite } from "./fixtures/fresh-pglite.js";

const statement = (sql: string) => ({ sql, params: [], result: "affected-rows" as const });

describe("browser database port context", () => {
  it("keeps a rollback boundary on its session across awaits without AsyncLocalStorage", async () => {
    const calls: string[] = [];
    const pool = {
      async connect() {
        return {
          async query(input: string | { readonly text: string }) {
            calls.push(typeof input === "string" ? input : input.text);
            return { rows: [], rowCount: 0 };
          },
          release() {},
        };
      },
    };
    const getStore = vi.spyOn(AsyncLocalStorage.prototype, "getStore").mockImplementation(() => {
      throw new Error("AsyncLocalStorage is unavailable in the browser profile");
    });
    try {
      const port = createPgDatabasePort(pool, { contextMode: "explicit-browser" });
      await port.transaction(async (session) => {
        const executor = claimApplicationAssemblyDatabaseSession(session);
        const failure = new Error("roll back the attempt");
        const observed = await executor
          .rollbackBoundary(async () => {
            await Promise.resolve();
            await executor.execute(statement("insert lost"));
            throw failure;
          })
          .catch((error: unknown) => error);
        expect(observed).toBe(failure);
        await executor.execute(statement("insert disposition"));
      });
    } finally {
      getStore.mockRestore();
    }
    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "insert lost",
      "rollback to savepoint karst_database_rollback_boundary",
      "release savepoint karst_database_rollback_boundary",
      "insert disposition",
      "commit",
    ]);
  });

  it("uses a real savepoint so a failed post-await write stays rolled back", async () => {
    const database = await openFreshPGlite();
    try {
      await database.exec("create table item (id text primary key)");
      const port = createPGliteDatabasePort(database, { contextMode: "explicit-browser" });
      await port.transaction(async (session) => {
        const executor = claimApplicationAssemblyDatabaseSession(session);
        const failure = new Error("attempt failed");
        const observed = await executor
          .rollbackBoundary(async () => {
            await Promise.resolve();
            await executor.execute({
              sql: "insert into item (id) values ($1)",
              params: ["lost"],
              result: "affected-rows",
            });
            throw failure;
          })
          .catch((error: unknown) => error);
        expect(observed).toBe(failure);
        await executor.execute({
          sql: "insert into item (id) values ($1)",
          params: ["disposition"],
          result: "affected-rows",
        });
      });
      expect((await database.query("select id from item order by id")).rows).toEqual([
        { id: "disposition" },
      ]);
    } finally {
      await database.close();
    }
  });

  it("has no nested refusal, so a read inside a PGlite transaction waits for that transaction", async () => {
    const database = await openFreshPGlite();
    try {
      const port = createPGliteDatabasePort(database, { contextMode: "explicit-browser" });
      let settled = false;
      let read: Promise<unknown> | undefined;
      await port.transaction(async () => {
        read = port
          .readStatement({ sql: "select 1 as one", params: [], result: "rows" })
          .finally(() => {
            settled = true;
          });
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(settled).toBe(false);
      });
      await expect(read).resolves.toMatchObject({ rows: [{ one: 1 }] });
    } finally {
      await database.close();
    }
  });

  it("keeps concurrent transactions on distinct clients and rejects a settled owner", async () => {
    const calls: Array<readonly [number, string]> = [];
    let nextClient = 0;
    const pool = {
      async connect() {
        const client = ++nextClient;
        return {
          async query(input: string | { readonly text: string }) {
            calls.push([client, typeof input === "string" ? input : input.text]);
            return { rows: [], rowCount: 0 };
          },
          release() {},
        };
      },
    };
    const port = createPgDatabasePort(pool, { contextMode: "explicit-browser" });
    let releaseA!: () => void;
    const waitA = new Promise<void>((resolve) => {
      releaseA = resolve;
    });
    let enteredA!: () => void;
    const readyA = new Promise<void>((resolve) => {
      enteredA = resolve;
    });
    let escaped!: ReturnType<typeof claimApplicationAssemblyDatabaseSession>;
    const A = port.transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      escaped = executor;
      await executor.rollbackBoundary(async () => {
        enteredA();
        await waitA;
        await executor.execute(statement("insert A"));
      });
    });
    await readyA;
    await port.transaction(async (session) => {
      const executor = claimApplicationAssemblyDatabaseSession(session);
      await executor.execute(statement("insert B"));
    });
    releaseA();
    await A;
    await expect(escaped.execute(statement("insert late"))).rejects.toMatchObject({
      kind: "settled-session",
    });
    expect(calls.filter(([client]) => client === 1).map(([, sql]) => sql)).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "insert A",
      "release savepoint karst_database_rollback_boundary",
      "commit",
    ]);
    expect(calls.filter(([client]) => client === 2).map(([, sql]) => sql)).toEqual([
      "begin",
      "insert B",
      "commit",
    ]);
  });

  it("a binder's rollback boundary is not its own pending work", async () => {
    const calls: string[] = [];
    const pool = {
      async connect() {
        return {
          async query(input: string | { readonly text: string }) {
            calls.push(typeof input === "string" ? input : input.text);
            return { rows: [], rowCount: 0 };
          },
          release() {},
        };
      },
    };
    const binder = createApplicationPhysicalDatabaseBinder(projectShape([]));
    const value = await createPgDatabasePort(pool, { contextMode: "explicit-browser" }).transaction(
      async (session) => (await binder.bind(session)).rollbackBoundary(() => "kept"),
    );
    expect(value).toBe("kept");
    expect(calls).toEqual([
      "begin",
      "SET LOCAL search_path = public",
      "savepoint karst_database_rollback_boundary",
      "release savepoint karst_database_rollback_boundary",
      "commit",
    ]);
  });

  it("rolls the outer transaction back when rollback-to-savepoint fails", async () => {
    const calls: string[] = [];
    const releases: unknown[] = [];
    const pool = {
      async connect() {
        return {
          async query(input: string | { readonly text: string }) {
            const sql = typeof input === "string" ? input : input.text;
            calls.push(sql);
            if (sql === "rollback to savepoint karst_database_rollback_boundary") {
              throw Object.assign(new Error("rollback control failed"), { code: "08006" });
            }
            return { rows: [], rowCount: 0 };
          },
          release(error?: unknown) {
            releases.push(error);
          },
        };
      },
    };
    const port = createPgDatabasePort(pool, { contextMode: "explicit-browser" });
    const failure = await port
      .transaction(async (session) => {
        const executor = claimApplicationAssemblyDatabaseSession(session);
        await executor
          .rollbackBoundary(async () => {
            await Promise.resolve();
            await executor.execute(statement("insert uncertain"));
            throw new Error("attempt refused");
          })
          .catch(() => undefined);
        await executor.execute(statement("insert forbidden disposition"));
      })
      .catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toMatchObject({
      provider: "pg",
      operation: "rollback-boundary-rollback",
      sqlstate: "08006",
    });
    expect(calls).toEqual([
      "begin",
      "savepoint karst_database_rollback_boundary",
      "insert uncertain",
      "rollback to savepoint karst_database_rollback_boundary",
      "rollback",
    ]);
    expect(releases).toEqual([true]);
  });

  describe("on SQLite", () => {
    const PROJECTION = projectShape([
      { stmt: "entity", name: "Task", fields: { title: { type: { kind: "string" } } } },
    ]);
    const open = async () => {
      const root = await mkdtemp(join(tmpdir(), "karst-browser-port-"));
      const source = await openSqliteDatabaseSource({
        path: join(root, "database.sqlite"),
        projectInstanceId: "test-project",
        bootDdl: SQLITE_BOOT_DDL,
        contextMode: "explicit-browser",
      });
      await createShapeDatabaseTransactionBinding(source.hostPort, PROJECTION).bootstrap();
      return {
        source,
        close: async () => {
          source.close();
          await rm(root, { recursive: true, force: true });
        },
      };
    };

    it("a binder write left unawaited finishes, then the transaction rolls back", async () => {
      const { source, close } = await open();
      try {
        const binder = createPhysicalDatabaseBinder(PROJECTION);
        const id = "00000000-0000-4000-8000-000000000001";
        let write!: Promise<unknown>;
        const refusal = await source.hostPort
          .transaction(async (session) => {
            const physical = await binder.bind(session);
            await physical.deleteEntity("Task", id);
            write = physical.insertEntity("Task", { id, title: "late" });
          })
          .catch((error: unknown) => error);
        expect(refusal).toMatchObject({ kind: "unawaited-operation" });
        await expect(write).resolves.toMatchObject({ affectedRows: 1 });
        await expect(
          source.port.readStatement({
            sql: "select count(*) as n from task",
            params: [],
            result: "rows",
          }),
        ).resolves.toMatchObject({ rows: [{ n: 0 }] });
      } finally {
        await close();
      }
    });

    it("has no nested refusal, so a read inside a transaction waits for that transaction", async () => {
      const { source, close } = await open();
      try {
        let settled = false;
        let read: Promise<unknown> | undefined;
        await source.port.transaction(async () => {
          read = source.port
            .readStatement({ sql: "select 1 as one", params: [], result: "rows" })
            .finally(() => {
              settled = true;
            });
          await new Promise((resolve) => setTimeout(resolve, 20));
          expect(settled).toBe(false);
        });
        await expect(read).resolves.toMatchObject({ rows: [{ one: 1 }] });
      } finally {
        await close();
      }
    });
  });
});
