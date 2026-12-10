import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PGlite } from "@electric-sql/pglite";
import type { EntityStatement } from "@karst/nf-core";
import type { ReleaseImageId } from "@karst/atlas";
import { encodeOperationResponse, encodeTransportValue } from "@karst/server-operation";
import {
  createExecutionCoordinator,
  mintInvocationId,
  type InvocationId,
  type JournalPort,
  type ServerCallableContract,
} from "@karst/server-operation/host";
import { projectShape } from "@karst/db/shape";
import { STORAGE_DDL } from "../src/storage/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  createApplicationTransactionRunner,
  type ApplicationTransaction,
} from "../src/application-transaction.js";
import {
  createApplicationDatabaseBindingCache,
  type ApplicationDatabaseImageBinding,
} from "../src/application-database-binding.js";
import {
  createApplicationWriteStage,
  readTrustedApplicationWriteReject,
} from "../src/application-write-stage.js";
import {
  createPgDatabasePort,
  createPGliteDatabasePort,
  createSerializedDatabasePort,
  createWorkQueue,
  readDatabaseVehicleFailure,
  type DatabasePort,
  type PGliteDatabaseSource,
  type PgPoolSource,
} from "../src/database-port.js";
import { immediateHttpEntryTransaction } from "../src/http-entry.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";
import {
  admitWorkerDatabasePacketArgs,
  createModuleInsertPreparation,
  moduleDatabaseCapabilityCall,
  type AuthorizedModulePacket,
  type ModuleDatabaseQuery,
} from "../src/module-database.js";
import {
  PROJECT_CHANGE_JOURNAL_ID,
  PROJECT_CHANGE_JOURNAL_INCARNATION,
  type ApplicationPhysicalDatabaseBinder,
} from "../src/physical-database.js";
import { installBrowserSqlitePhysicalEngine } from "../src/sqlite-browser-database.js";
import { openSqliteDatabaseSource } from "../src/sqlite-database.js";
import { prepareCollectionDatabase } from "./fixtures/collection-engine-contract.js";
import { CHANGE_JOURNAL_TEST_DDL } from "./fixtures/physical-change-journal.js";
import {
  openPostgresTestDatabase,
  type PostgresTestDatabase,
} from "./fixtures/postgres-test-database.js";
import { SQL_TEST_ENGINES, type TestEngineDatabase } from "./fixtures/test-engine.js";

const BLOB_ENTITIES: readonly EntityStatement[] = Object.freeze([
  Object.freeze({
    stmt: "entity" as const,
    name: "Task",
    fields: Object.freeze({
      title: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
      payload: Object.freeze({
        type: Object.freeze({ kind: "blob" as const }),
        optional: true as const,
      }),
    }),
  }),
]);

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

interface RunnerFixture {
  readonly calls: string[];
  readonly port: ReturnType<typeof createPgDatabasePort>;
  readonly binding: ApplicationDatabaseImageBinding;
  readonly binder: ApplicationPhysicalDatabaseBinder;
  readonly runner: ReturnType<typeof createApplicationTransactionRunner>;
  bindCount(): number;
}

let fixtureImageOrdinal = 0;

function runnerFixture(
  options: {
    readonly entities?: readonly EntityStatement[];
    readonly moduleDatabase?: boolean;
    readonly statement?: (
      sql: string,
      params: readonly unknown[],
    ) => Promise<{ readonly rows: readonly unknown[]; readonly rowCount?: number | null }>;
  } = {},
): RunnerFixture {
  const calls: string[] = [];
  let journalHead = 0;
  const pool: PgPoolSource = {
    async connect() {
      return {
        async query(query) {
          const sql = typeof query === "string" ? query : query.text;
          const params = typeof query === "string" ? [] : (query.values ?? []);
          calls.push(sql);
          if (sql.includes('update "karst"."change_stream_heads"')) {
            journalHead += 1;
            return {
              rows: [[PROJECT_CHANGE_JOURNAL_INCARNATION, journalHead]],
              rowCount: 1,
            };
          }
          if (sql.includes('from "karst"."change_stream_heads"') && sql.includes('"floor"')) {
            return {
              rows: [[PROJECT_CHANGE_JOURNAL_INCARNATION, journalHead, 0]],
              rowCount: 1,
            };
          }
          if (sql.includes('insert into "karst"."change_facts"')) {
            return { rows: [], rowCount: 0 };
          }
          return options.statement === undefined
            ? { rows: [], rowCount: 0 }
            : options.statement(sql, params);
        },
        release() {},
      };
    },
  };
  const entities = options.entities ?? [];
  const authority = Object.freeze(
    Object.fromEntries(entities.map((entity) => [entity.name.toLowerCase(), entity.name])),
  );
  const port = createPgDatabasePort(pool);
  fixtureImageOrdinal += 1;
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId: `b3:${fixtureImageOrdinal.toString(16).padStart(64, "0")}` as ReleaseImageId,
    entities,
    serverTableEntities: options.moduleDatabase === true ? authority : undefined,
  });
  return {
    calls,
    port,
    binding,
    binder: binding.binder,
    runner: createApplicationTransactionRunner(port, binding.binder),
    bindCount: () => calls.filter((sql) => sql === "SET LOCAL search_path = public").length,
  };
}

describe("application transaction assembly", () => {
  const encodedResult = encodeTransportValue({ ok: true });
  if (!encodedResult.ok) throw new Error("test result must encode");

  it("claims and binds exactly once before committing one callback", async () => {
    const fixture = runnerFixture();

    const value = await fixture.runner.transaction((transaction) => {
      expect(Object.isFrozen(transaction)).toBe(true);
      expect(Object.isFrozen(transaction.project)).toBe(true);
      expect(Object.isFrozen(transaction.request)).toBe(true);
      expect(Object.isFrozen(transaction.invocation)).toBe(true);
      expect(Object.isFrozen(transaction.storage)).toBe(true);
      return "committed";
    });

    expect(value).toBe("committed");
    expect(fixture.bindCount()).toBe(1);
    expect(fixture.calls).toEqual(["begin", "SET LOCAL search_path = public", "commit"]);
  });

  it("exposes only named semantic facets and no session or executor escape", async () => {
    const fixture = runnerFixture();

    await fixture.runner.transaction((transaction) => {
      expect(Object.keys(transaction).sort()).toEqual([
        "invocation",
        "project",
        "request",
        "storage",
      ]);
      expect("repair" in transaction).toBe(false);
      expect("catalog" in transaction).toBe(false);
      expect(Object.keys(transaction.project).sort()).toEqual([
        "delete",
        "insert",
        "readable",
        "selectById",
        "selectByIdForUpdate",
        "update",
      ]);
      expect(Object.keys(transaction.request).sort()).toEqual(["append", "appendSuccess"]);
      expect(Object.keys(transaction.invocation)).toEqual(["transactAttempt"]);
      expect(Object.keys(transaction.storage).sort()).toEqual([
        "executeWriteBatch",
        "lookupObject",
        "lookupRefs",
      ]);
      expect("executeAuthorized" in transaction.project).toBe(false);
      expect("moduleAuthority" in fixture.runner).toBe(false);
      for (const forbidden of [
        "bind",
        "client",
        "commit",
        "execute",
        "executor",
        "query",
        "rollback",
        "session",
        "transaction",
      ]) {
        expect(forbidden in transaction).toBe(false);
      }
      // oxlint-disable-next-line eslint/no-constant-condition -- type-only assertions; the block must never run
      if (false) {
        // @ts-expect-error Application transaction facets are readonly.
        transaction.project = undefined as never;
        // @ts-expect-error Application transaction operations are readonly.
        transaction.request.appendSuccess = undefined as never;
        void transaction.request.append({
          requestId: "forged-request",
          tenantId: "tenant-one",
          route: "write",
          v: "v1",
          meters: { fuelUsed: 0, allocUnits: 0, wallMs: 0 },
          outcome: { rejected: "KST_UNIQUE_FIELD_CONFLICT" },
          argsHash: `b3:${"b".repeat(32)}`,
          // @ts-expect-error Request facets never accept a caller-supplied transaction identity.
          substrateTxn: { kind: "pg-lsn", value: "0000000000000001" },
        });
        // @ts-expect-error Storage transaction operations are readonly.
        transaction.storage.executeWriteBatch = undefined as never;
      }
    });
  });

  it("rolls the outer transaction back and preserves the exact callback failure", async () => {
    const fixture = runnerFixture();
    const failure = new Error("application failure");

    const observed = await fixture.runner
      .transaction(() => {
        throw failure;
      })
      .catch((error: unknown) => error);

    expect(observed).toBe(failure);
    expect(fixture.bindCount()).toBe(1);
    expect(fixture.calls).toEqual(["begin", "SET LOCAL search_path = public", "rollback"]);
  });

  it("privately rolls back failed invocation work, durably marks it, then commits", async () => {
    const fixture = runnerFixture({
      async statement(sql) {
        if (sql.includes('select "phase"')) {
          return {
            rows: [{ phase: "attempting", committedFence: null, maxFence: 1 }],
            rowCount: 1,
          };
        }
        if (sql.includes('select "status"')) {
          return { rows: [{ status: "open" }], rowCount: 1 };
        }
        if (sql.includes("set \"status\" = 'rolled-back'")) {
          return { rows: [{ fence: 1 }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    });
    const id = mintInvocationId("00000000-0000-4000-8000-000000000001");

    await fixture.runner.transaction(async (transaction) => {
      const outcome = await transaction.invocation.transactAttempt(id, 1, async () => {
        throw new Error("attempt refused");
      });
      expect(outcome).toEqual({ ok: false, reason: "adapter-failure" });
    });

    const order = fixture.calls.map((sql) => sql.trim().split("\n")[0]!.trim());
    expect(order).toEqual([
      "begin",
      "SET LOCAL search_path = public",
      'select "phase", "committedFence", "maxFence"',
      'select "status"',
      "savepoint karst_database_rollback_boundary",
      "rollback to savepoint karst_database_rollback_boundary",
      "release savepoint karst_database_rollback_boundary",
      'update "karst"."invocation_attempts"',
      "commit",
    ]);
  });

  it("refuses nested application transaction entry before a second bind", async () => {
    const fixture = runnerFixture();

    await fixture.runner.transaction(async () => {
      await expect(fixture.runner.transaction(() => "nested")).rejects.toMatchObject({
        kind: "nested-transaction",
      });
    });

    expect(fixture.bindCount()).toBe(1);
    expect(fixture.calls).toEqual(["begin", "SET LOCAL search_path = public", "commit"]);
  });

  it("refuses a transaction wrapper after its callback settles", async () => {
    const fixture = runnerFixture({ entities: BLOB_ENTITIES });
    let stale!: ApplicationTransaction;

    await fixture.runner.transaction((transaction) => {
      stale = transaction;
    });

    await expect(
      stale.storage.executeWriteBatch([
        {
          kind: "update",
          entity: "Task",
          rowId: "row-one",
          values: { title: "late" },
          physicalBlobFields: ["payload"],
        },
      ]),
    ).rejects.toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: {
        params: {
          component: "physical-database",
          phase: "session-scope",
          reason: "session-refusal",
        },
      },
    });
  });

  it("rolls back when a transaction operation escapes without being awaited", async () => {
    const queryStarted = deferred<void>();
    const queryResult = deferred<{
      readonly rows: readonly unknown[];
      readonly rowCount: number;
    }>();
    const fixture = runnerFixture({
      entities: BLOB_ENTITIES,
      async statement(sql) {
        if (/from "task".*for update/i.test(sql)) {
          queryStarted.resolve();
          return queryResult.promise;
        }
        return { rows: [], rowCount: 0 };
      },
    });

    const outcome = fixture.runner.transaction((transaction) => {
      const escaped = transaction.storage.executeWriteBatch([
        {
          kind: "update",
          entity: "Task",
          rowId: "row-one",
          values: { title: "late" },
          physicalBlobFields: ["payload"],
        },
      ]);
      void escaped.catch(() => undefined);
      return "premature";
    });
    await queryStarted.promise;
    queryResult.resolve({ rows: [], rowCount: 0 });

    await expect(outcome).rejects.toMatchObject({ kind: "unawaited-operation" });
    expect(fixture.calls.at(-1)).toBe("rollback");
  });

  it("issues a lossy wake only after a change-bearing commit", async () => {
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const fixture = runnerFixture({
      entities: [entity],
      async statement(sql) {
        if (sql.includes('insert into "task"')) {
          return {
            rows: [["00000000-0000-8000-8000-000000000021", "one"]],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    });
    const events: string[] = [];
    const runner = createApplicationTransactionRunner(
      fixture.port,
      fixture.binding.binder,
      (cursor) => events.push(`wake:${cursor.position}`),
    );

    await runner.transaction(async (transaction) => {
      await transaction.project.insert("Task", {
        id: "00000000-0000-8000-8000-000000000021",
        title: "one",
      });
    });
    expect(events).toEqual(["wake:1"]);

    await expect(
      runner.transaction(async (transaction) => {
        await transaction.project.insert("Task", {
          id: "00000000-0000-8000-8000-000000000022",
          title: "two",
        });
        throw new Error("rollback");
      }),
    ).rejects.toThrow("rollback");
    expect(events).toEqual(["wake:1"]);
  });

  describe("an immediate HTTP entry's transactions", () => {
    const entity: EntityStatement = {
      stmt: "entity",
      name: "Task",
      fields: { title: { type: { kind: "string" } } },
    };
    const lifetime = () =>
      Object.assign(new Error("KST_CAPABILITY_USED_AFTER_RETURN"), {
        code: "KST_CAPABILITY_USED_AFTER_RETURN",
      });
    const task = (ordinal: number) => ({
      id: `00000000-0000-8000-8000-00000000003${ordinal}`,
      title: `task-${ordinal}`,
    });
    const immediate = () => {
      const fixture = runnerFixture({
        entities: [entity],
        async statement(sql) {
          if (sql.includes('insert into "task"')) {
            return { rows: [["00000000-0000-8000-8000-000000000031", "one"]], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
      });
      const events: string[] = [];
      const runner = createApplicationTransactionRunner(
        fixture.port,
        fixture.binding.binder,
        (cursor) => events.push(`wake:${cursor.position}`),
      );
      const transaction = immediateHttpEntryTransaction<ApplicationTransaction>({
        begin: (run) => runner.transaction(run),
        // The packet stands for one insert: the test drives the staged query itself.
        stage: (application) =>
          Object.assign(
            async (packet: unknown) => {
              await application.project.insert("Task", packet as never);
              return [];
            },
            {
              operationSavepoint: async () => {
                events.push("savepoint");
                return {
                  release: async () => void events.push("release"),
                  rollback: async () => void events.push("savepoint-rollback"),
                };
              },
            },
          ) as never,
        lifetime,
      });
      const query = transaction.databaseQuery as unknown as (packet: unknown) => Promise<unknown>;
      const open = () => transaction.databaseQuery.operationSavepoint!();
      return { fixture, events, transaction, query, open };
    };
    const settled = (calls: readonly string[]) =>
      calls
        .filter((sql) => /^(begin|commit|rollback)\b/iu.test(sql.trim()))
        .map((sql) => sql.toLowerCase());

    it("commits and wakes per operation, and holds nothing between them", async () => {
      const { fixture, events, query, open, transaction } = immediate();
      const first = await open();
      await query(task(1));
      expect(events).toEqual([]);
      await first.release();
      expect(events).toEqual(["wake:1"]);
      const second = await open();
      await query(task(2));
      await second.release();
      expect(events).toEqual(["wake:1", "wake:2"]);
      expect(transaction.begun()).toBe(true);
      await transaction.commit();
      expect(settled(fixture.calls).filter((sql) => sql === "commit")).toHaveLength(2);
    });

    it("rolls one operation back with no wake, and earlier commits stay", async () => {
      const { events, fixture, query, open } = immediate();
      const first = await open();
      await query(task(1));
      await first.release();
      const second = await open();
      await query(task(2));
      await second.rollback();
      expect(events).toEqual(["wake:1"]);
      expect(settled(fixture.calls).at(-1)).toBe("rollback");
    });

    describe("with an authored transaction open", () => {
      it("holds one transaction across its operations and commits when it releases", async () => {
        const { events, fixture, query, open, transaction } = immediate();
        const group = await transaction.databaseQuery.transactionScope!();
        const first = await open();
        await query(task(1));
        await first.rollback();
        const second = await open();
        await query(task(2));
        await second.release();
        await query(task(3));
        expect(events).toEqual(["savepoint", "savepoint-rollback", "savepoint", "release"]);
        await group.release();
        expect(events.at(-1)).toBe("wake:1");
        expect(settled(fixture.calls).filter((sql) => sql === "commit")).toHaveLength(1);
        // The next operation holds its own transaction again.
        events.length = 0;
        const after = await open();
        await query(task(4));
        await after.release();
        expect(events).toEqual(["wake:2"]);
      });

      it("rolls back whole, and nests as a savepoint", async () => {
        const { events, fixture, query, transaction } = immediate();
        const group = await transaction.databaseQuery.transactionScope!();
        await query(task(1));
        const nested = await transaction.databaseQuery.transactionScope!();
        await query(task(2));
        await nested.rollback();
        await group.rollback();
        expect(events).toEqual(["savepoint", "savepoint-rollback"]);
        expect(settled(fixture.calls).at(-1)).toBe("rollback");
      });

      it("rolls back at commit and refuses, and at rollback, which is the deadline's path", async () => {
        const atCommit = immediate();
        await atCommit.transaction.databaseQuery.transactionScope!();
        await atCommit.query(task(1));
        await expect(atCommit.transaction.commit()).rejects.toMatchObject({
          code: "KST_CAPABILITY_USED_AFTER_RETURN",
        });
        expect(atCommit.events).toEqual([]);
        expect(settled(atCommit.fixture.calls).at(-1)).toBe("rollback");
        const atRollback = immediate();
        await atRollback.transaction.databaseQuery.transactionScope!();
        await atRollback.query(task(1));
        await atRollback.transaction.rollback(new Error("deadline"));
        expect(atRollback.events).toEqual([]);
        expect(settled(atRollback.fixture.calls).at(-1)).toBe("rollback");
        await expect(
          atRollback.transaction.databaseQuery.transactionScope!(),
        ).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
      });
    });

    it("gives a native statement outside an operation its own transaction", async () => {
      const { events, fixture, query } = immediate();
      await query(task(1));
      await query(task(2));
      expect(events).toEqual(["wake:1", "wake:2"]);
      expect(settled(fixture.calls).filter((sql) => sql === "commit")).toHaveLength(2);
    });

    it("rejects a failed commit at release", async () => {
      const fixture = runnerFixture({
        entities: [entity],
        async statement(sql) {
          if (/^commit/iu.test(sql.trim())) throw new Error("commit failed");
          if (sql.includes('insert into "task"')) {
            return { rows: [["00000000-0000-8000-8000-000000000031", "one"]], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
      });
      const transaction = immediateHttpEntryTransaction<ApplicationTransaction>({
        begin: (run) => fixture.runner.transaction(run),
        stage: (application) =>
          (async (packet: unknown) => {
            await application.project.insert("Task", packet as never);
            return [];
          }) as never,
        lifetime,
      });
      const operation = await transaction.databaseQuery.operationSavepoint!();
      await (transaction.databaseQuery as unknown as (packet: unknown) => Promise<unknown>)(
        task(1),
      );
      await expect(operation.release()).rejects.toBeDefined();
    });

    it("refuses an operation still open at commit, rolled back, and any later statement", async () => {
      const { events, fixture, query, open, transaction } = immediate();
      await open();
      await query(task(1));
      await expect(transaction.commit()).rejects.toMatchObject({
        code: "KST_CAPABILITY_USED_AFTER_RETURN",
      });
      expect(events).toEqual([]);
      expect(settled(fixture.calls).at(-1)).toBe("rollback");
      await expect(query(task(2))).rejects.toMatchObject({
        code: "KST_CAPABILITY_USED_AFTER_RETURN",
      });
      await expect(open()).rejects.toMatchObject({ code: "KST_CAPABILITY_USED_AFTER_RETURN" });
    });

    it("rolls an open operation back when the handler fails, and earlier commits stay", async () => {
      const { events, fixture, query, open, transaction } = immediate();
      const first = await open();
      await query(task(1));
      await first.release();
      await open();
      await query(task(2));
      await transaction.rollback(new Error("handler failed"));
      expect(events).toEqual(["wake:1"]);
      expect(settled(fixture.calls).at(-1)).toBe("rollback");
    });

    it("begins nothing for a handler that never uses the database", async () => {
      const { fixture, transaction } = immediate();
      expect(transaction.begun()).toBe(false);
      await transaction.commit();
      expect(settled(fixture.calls)).toEqual([]);
    });
  });

  it("creates distinct wrappers that retain one frozen binder authority", async () => {
    const fixture = runnerFixture({ moduleDatabase: true });
    const authority = fixture.binder.moduleAuthority;
    const observed: ApplicationTransaction[] = [];

    await fixture.runner.transaction((transaction) => {
      expect(typeof transaction.project.executeAuthorized).toBe("function");
      observed.push(transaction);
    });
    await fixture.runner.transaction((transaction) => {
      observed.push(transaction);
    });

    expect(observed[0]).not.toBe(observed[1]);
    expect(observed[0]?.project).not.toBe(observed[1]?.project);
    expect(fixture.runner.moduleAuthority).toBe(authority);
    expect(fixture.binder.moduleAuthority).toBe(authority);
    expect(fixture.bindCount()).toBe(2);
  });

  it("forces outer rollback for an invocation guard refusal but returns its coded result", async () => {
    const fixture = runnerFixture({
      async statement(sql) {
        if (sql.includes('select "phase"')) {
          return {
            rows: [{ phase: "attempting", committedFence: null, maxFence: 2 }],
            rowCount: 1,
          };
        }
        return { rows: [], rowCount: 0 };
      },
    });
    const id = mintInvocationId("00000000-0000-4000-8000-000000000002");

    const result = await fixture.runner.transaction((transaction) =>
      transaction.invocation.transactAttempt(id, 1, async () => ({ kind: "rollback" })),
    );

    expect(result).toEqual({ ok: false, reason: "stale-fence" });
    expect(fixture.calls.at(-1)).toBe("rollback");
  });

  it.each([
    { target: "lock", row: { wrong: true }, work: "commit" },
    {
      target: "lock",
      row: { phase: "unknown", committedFence: null, maxFence: 1 },
      work: "commit",
    },
    { target: "status", row: { wrong: true }, work: "commit" },
    { target: "status", row: { status: "unknown" }, work: "commit" },
    { target: "commit", row: { wrong: true }, work: "commit" },
    { target: "commit", row: { fence: 2 }, work: "commit" },
    { target: "record", row: { wrong: true }, work: "commit" },
    { target: "record", row: { invocationId: "wrong" }, work: "commit" },
    { target: "rollback", row: { wrong: true }, work: "rollback" },
    { target: "rollback", row: { fence: 2 }, work: "rollback" },
  ] as const)(
    "refuses malformed invocation $target returning row %#",
    async ({ target, row, work }) => {
      const id = mintInvocationId("00000000-0000-4000-8000-000000000003");
      const fixture = runnerFixture({
        async statement(sql) {
          if (sql.includes('select "phase"')) {
            return {
              rows: [
                target === "lock"
                  ? row
                  : { phase: "attempting", committedFence: null, maxFence: 1 },
              ],
              rowCount: 1,
            };
          }
          if (sql.includes('select "status"')) {
            return { rows: [target === "status" ? row : { status: "open" }], rowCount: 1 };
          }
          if (sql.includes("set \"status\" = 'committed'")) {
            return { rows: [target === "commit" ? row : { fence: 1 }], rowCount: 1 };
          }
          if (sql.includes('set "committedFence"')) {
            return {
              rows: [target === "record" ? row : { invocationId: String(id) }],
              rowCount: 1,
            };
          }
          if (sql.includes("set \"status\" = 'rolled-back'")) {
            return { rows: [target === "rollback" ? row : { fence: 1 }], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
      });

      const result = await fixture.runner.transactInvocationAttempt(id, 1, async () =>
        work === "commit"
          ? { kind: "commit", encodedResult: encodedResult.encoded }
          : { kind: "rollback" },
      );

      expect(result).toEqual({ ok: false, reason: "adapter-failure" });
      expect(fixture.calls.at(-1)).toBe("rollback");
    },
  );

  it("maps a failed invocation commit to adapter-failure without false success", async () => {
    const id = mintInvocationId("00000000-0000-4000-8000-000000000004");
    const fixture = runnerFixture({
      async statement(sql) {
        if (sql === "commit") throw new Error("injected commit failure");
        if (sql.includes('select "phase"')) {
          return {
            rows: [{ phase: "attempting", committedFence: null, maxFence: 1 }],
            rowCount: 1,
          };
        }
        if (sql.includes('select "status"')) {
          return { rows: [{ status: "open" }], rowCount: 1 };
        }
        if (sql.includes("set \"status\" = 'committed'")) {
          return { rows: [{ fence: 1 }], rowCount: 1 };
        }
        if (sql.includes('set "committedFence"')) {
          return { rows: [{ invocationId: String(id) }], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    });

    await expect(
      fixture.runner.transactInvocationAttempt(id, 1, async () => ({
        kind: "commit",
        encodedResult: encodedResult.encoded,
      })),
    ).resolves.toEqual({ ok: false, reason: "adapter-failure" });
    expect(fixture.calls).toContain("commit");
    expect(fixture.calls.at(-1)).toBe("rollback");
  });

  it("delegates project and request-success work in one ordered session", async () => {
    const entities: readonly EntityStatement[] = Object.freeze([
      Object.freeze({
        stmt: "entity" as const,
        name: "Task",
        fields: Object.freeze({
          title: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
        }),
      }),
    ]);
    const taskId = "00000000-0000-8000-8000-000000000001";
    const fixture = runnerFixture({
      entities,
      async statement(sql) {
        if (sql.includes('insert into "task"')) {
          return { rows: [[taskId, "one"]], rowCount: 1 };
        }
        if (sql.includes("pg_current_wal_insert_lsn")) {
          return { rows: [{ lsn: "0/1" }], rowCount: 1 };
        }
        if (sql.includes('insert into "karst"."request_records"')) {
          return { rows: [["request-one"]], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    });

    const result = await fixture.runner.transaction(async (transaction) => {
      const [inserted] = await transaction.storage.executeWriteBatch([
        {
          kind: "insert",
          entity: "Task",
          rowId: taskId,
          values: {
            title: "one",
          },
          physicalBlobFields: [],
        },
      ]);
      const substrateTxn = await transaction.request.appendSuccess({
        requestId: "request-one",
        tenantId: "tenant-one",
        route: "write",
        v: "v1",
        meters: { fuelUsed: 1, allocUnits: 2, wallMs: 3 },
        outcome: "ok",
        argsHash: `b3:${"b".repeat(32)}`,
      });
      return { inserted, substrateTxn };
    });

    expect(result).toEqual({
      inserted: {
        rows: [{ id: taskId, title: "one" }],
        affectedRows: 1,
      },
      substrateTxn: { kind: "pg-lsn", value: "0000000000000001" },
    });
    expect(fixture.calls.findIndex((sql) => sql.includes('insert into "task"'))).toBeLessThan(
      fixture.calls.findIndex((sql) => sql.includes("pg_current_wal_insert_lsn")),
    );
    expect(
      fixture.calls.findIndex((sql) => sql.includes("pg_current_wal_insert_lsn")),
    ).toBeLessThan(
      fixture.calls.findIndex((sql) => sql.includes('insert into "karst"."request_records"')),
    );
  });

  it("appends a rejection through the request facet without a project-write identity", async () => {
    let requestInsert: readonly unknown[] | undefined;
    const fixture = runnerFixture({
      async statement(sql, params) {
        if (sql.includes('insert into "karst"."request_records"')) {
          requestInsert = params;
          return { rows: [["request-rejected"]], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    });

    await fixture.runner.transaction((transaction) =>
      transaction.request.append({
        requestId: "request-rejected",
        tenantId: "tenant-one",
        route: "write",
        v: "v1",
        meters: { fuelUsed: 0, allocUnits: 0, wallMs: 1 },
        outcome: { rejected: "KST_UNIQUE_FIELD_CONFLICT" },
        argsHash: `b3:${"b".repeat(32)}`,
      }),
    );

    expect(requestInsert).toBeDefined();
    expect(fixture.calls.some((sql) => sql.includes("pg_current_wal_insert_lsn"))).toBe(false);
    expect(fixture.calls.at(-1)).toBe("commit");
  });

  it("refuses forged request identity carriers before record or identity DML", async () => {
    let requestInserts = 0;
    const fixture = runnerFixture({
      async statement(sql) {
        if (sql.includes('insert into "karst"."request_records"')) requestInserts += 1;
        return { rows: [], rowCount: 0 };
      },
    });
    const base = {
      requestId: "forged-request",
      tenantId: "tenant-one",
      route: "write",
      v: "v1",
      meters: { fuelUsed: 0, allocUnits: 0, wallMs: 1 },
      outcome: { rejected: "KST_UNIQUE_FIELD_CONFLICT" },
      argsHash: `b3:${"b".repeat(32)}`,
    };
    const substrateTxn = { kind: "pg-lsn", value: "0000000000000001" };
    const inherited = Object.assign(Object.create({ substrateTxn }), base) as object;
    const forgedRecords = [
      { ...base, substrateTxn },
      inherited,
      new Proxy(base, {}),
    ] as unknown as readonly Parameters<ApplicationTransaction["request"]["append"]>[0][];

    for (const forged of forgedRecords) {
      await expect(
        fixture.runner.transaction((transaction) => transaction.request.append(forged)),
      ).rejects.toMatchObject({ code: "KST_REQUEST_RECORD_WRITE_FAILED", fault: "system" });
      await expect(
        fixture.runner.transaction((transaction) => transaction.request.appendSuccess(forged)),
      ).rejects.toMatchObject({ code: "KST_REQUEST_RECORD_WRITE_FAILED", fault: "system" });
    }

    expect(requestInserts).toBe(0);
    expect(fixture.calls.filter((sql) => sql.includes("pg_current_wal_insert_lsn"))).toHaveLength(
      0,
    );
    expect(fixture.calls.filter((sql) => sql === "rollback")).toHaveLength(6);
  });
});

const WRITER_PARENT_ID = "00000000-0000-8000-8000-000000000011";
const WRITER_TASK_ID = "00000000-0000-8000-8000-000000000012";
const WRITER_OTHER_ID = "00000000-0000-8000-8000-000000000013";
const WRITER_ENTITIES: readonly EntityStatement[] = Object.freeze([
  Object.freeze({
    stmt: "entity" as const,
    name: "Parent",
    fields: Object.freeze({
      name: Object.freeze({ type: Object.freeze({ kind: "string" as const }) }),
    }),
  }),
  Object.freeze({
    stmt: "entity" as const,
    name: "Task",
    fields: Object.freeze({
      title: Object.freeze({
        type: Object.freeze({ kind: "string" as const }),
        unique: true as const,
      }),
      owner: Object.freeze({
        type: Object.freeze({ kind: "reference" as const, entity: "Parent" }),
        optional: true as const,
      }),
      due: Object.freeze({
        type: Object.freeze({ kind: "date" as const }),
        optional: true as const,
      }),
      payload: Object.freeze({
        type: Object.freeze({ kind: "blob" as const }),
        optional: true as const,
      }),
    }),
  }),
]);

const WRITER_DDL = `
  create schema karst;
  create table public.parent (
    id uuid constraint parent_pkey primary key,
    name text
  );
  create table public.task (
    id uuid constraint task_pkey primary key,
    title text,
    owner uuid,
    due timestamptz,
    payload text,
    constraint task_owner_reference_fk foreign key (owner)
      references public.parent(id) on delete restrict
  );
  create unique index task_title_unique on public.task(title);
  create index task_owner_reference_idx on public.task(owner);
  create table karst.request_records (
    "requestId" text constraint request_records_pkey primary key,
    "tenantId" text not null,
    route text not null,
    v text not null,
    pins jsonb,
    meters jsonb,
    "substrateTxn" jsonb,
    outcome text not null,
    "argsHash" text not null,
    pin jsonb,
    capture text,
    tape jsonb,
    args jsonb
  );
`;

const writerRecord = (requestId: string) => ({
  requestId,
  tenantId: "tenant-one",
  route: "write",
  v: "v1",
  meters: { fuelUsed: 1, allocUnits: 2, wallMs: 3 },
  outcome: "ok" as const,
  argsHash: `b3:${"b".repeat(32)}`,
});

async function realWriterFixture(
  beforeTransaction?: Promise<void>,
  moduleDatabase = false,
  dataDir?: string,
) {
  const pglite = dataDir === undefined ? undefined : new PGlite(dataDir);
  const database: PostgresTestDatabase =
    pglite === undefined
      ? await openPostgresTestDatabase()
      : (pglite as unknown as PostgresTestDatabase);
  await database.exec(WRITER_DDL);
  await database.exec(CHANGE_JOURNAL_TEST_DDL);
  await database.exec(STORAGE_DDL);
  if (moduleDatabase) await database.exec(INVOCATION_JOURNAL_DDL);
  const statements: string[] = [];
  let transactionCount = 0;
  type PGliteSession = Parameters<Parameters<PGliteDatabaseSource["transaction"]>[0]>[0];
  const source: PGliteDatabaseSource | undefined =
    pglite !== undefined
      ? {
          query(sql, params, options) {
            statements.push(sql);
            return pglite.query(sql, params, options);
          },
          async transaction<T>(callback: (transaction: PGliteSession) => Promise<T>): Promise<T> {
            await beforeTransaction;
            transactionCount += 1;
            return pglite.transaction(async (transaction) =>
              callback({
                query(sql, params, options) {
                  statements.push(sql);
                  return transaction.query(sql, params, options);
                },
              }),
            );
          },
        }
      : undefined;
  fixtureImageOrdinal += 1;
  const serverTableEntities = Object.freeze({
    "public.parent": "Parent",
    "public.task": "Task",
  });
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId: `b3:${fixtureImageOrdinal.toString(16).padStart(64, "0")}` as ReleaseImageId,
    entities: WRITER_ENTITIES,
    serverTableEntities: moduleDatabase ? serverTableEntities : undefined,
  });
  const port =
    pglite === undefined
      ? database.port({
          beforeTransaction,
          onTransaction: () => {
            transactionCount += 1;
          },
          observeQuery: (sql) => {
            if (sql !== "begin" && sql !== "commit" && sql !== "rollback") statements.push(sql);
          },
        })
      : createPGliteDatabasePort(source!);
  return {
    binding,
    database,
    port,
    statements,
    stage: createApplicationWriteStage(port, binding),
    transactionCount: () => transactionCount,
  };
}

async function authorizedWriterPacket(
  binding: ApplicationDatabaseImageBinding,
  query: ModuleDatabaseQuery,
): Promise<AuthorizedModulePacket> {
  const authority = binding.modulePackets;
  if (authority === undefined) throw new Error("module packet authority missing");
  let authorized: AuthorizedModulePacket | undefined;
  const call = moduleDatabaseCapabilityCall({
    version: "v-application-transaction-composition",
    route: {
      envelope: {
        name: "applicationTransactionComposition",
        effects: [
          ...(query.reach.reads.length === 0
            ? []
            : [{ kind: "reads" as const, subject: "db.*", tier: "envelope" as const }]),
          { kind: "writes", subject: "db.*", tier: "envelope" },
        ],
      },
    },
    serverTableEntities: authority.serverTableEntities,
    insertPreparation: createModuleInsertPreparation({
      mutationId: "application-transaction-composition",
      entities: WRITER_ENTITIES,
      serverTableEntities: authority.serverTableEntities,
    }),
    moduleAuthority: authority.moduleAuthority,
    query(packet) {
      authorized = packet;
      return [];
    },
  });
  await call(["db", "query"], admitWorkerDatabasePacketArgs(["db", "query"], [query], true));
  if (authorized === undefined) throw new Error("authorized packet missing");
  return authorized;
}

describe("application write stage", () => {
  it("exposes exact branded writer details without trusting structural lookalikes", () => {
    const fixture = runnerFixture({ entities: WRITER_ENTITIES });
    const stage = createApplicationWriteStage(fixture.port, fixture.binding);
    let failure: unknown;
    try {
      stage.prepare(
        [
          {
            entity: "Task",
            op: "delete",
            targetId: "",
            values: {},
          },
        ],
        writerRecord("trusted-writer-reject"),
      );
    } catch (error) {
      failure = error;
    }

    expect(readTrustedApplicationWriteReject(failure)).toMatchObject({
      code: "KST_EMPTY_ROW_ID",
      fault: "user",
      repair: { id: "supply-row-id", params: { op: "delete" } },
    });
    expect(
      readTrustedApplicationWriteReject(
        Object.assign(new Error("forged"), {
          code: "KST_EMPTY_ROW_ID",
          fault: "user",
          repair: { id: "supply-row-id", params: { op: "delete" } },
        }),
      ),
    ).toBeUndefined();
    expect(fixture.bindCount()).toBe(0);
  });

  it("keeps the snapshot binder on the exact-image binding without granting application writes", () => {
    const fixture = runnerFixture({ entities: WRITER_ENTITIES });
    expect(fixture.binding.snapshotBinder).not.toBe(fixture.binding.binder);
    expect(fixture.binding.snapshotBinder.bind).not.toBe(fixture.binding.binder.bind);
    expect("rollbackBoundary" in fixture.binding.snapshotBinder).toBe(false);
    expect("transaction" in fixture.binding.snapshotBinder).toBe(false);
  });

  it("refuses a forged cross-image projection/binder pairing before database access", () => {
    const fixture = runnerFixture({ entities: WRITER_ENTITIES });
    const other = runnerFixture({ entities: [WRITER_ENTITIES[0]!] });
    const forged = Object.freeze({
      projection: other.binding.projection,
      binder: fixture.binding.binder,
      snapshotBinder: fixture.binding.snapshotBinder,
    });

    expect(() => createApplicationWriteStage(fixture.port, forged)).toThrowError(
      expect.objectContaining({ code: "KST_REQUEST_RECORD_WRITE_FAILED", fault: "system" }),
    );
    expect(fixture.bindCount()).toBe(0);
    expect(fixture.calls).toEqual([]);
  });

  it("validates the complete batch before opening a transaction", async () => {
    const fixture = runnerFixture({ entities: WRITER_ENTITIES });
    const stage = createApplicationWriteStage(fixture.port, fixture.binding);

    await expect(
      stage.write(
        [
          {
            entity: "Task",
            op: "insert",
            targetId: WRITER_TASK_ID,
            values: {},
          },
        ],
        writerRecord("invalid"),
      ),
    ).rejects.toMatchObject({
      code: "KST_REQUIRED_FIELD_MISSING",
      fault: "user",
    });
    expect(fixture.bindCount()).toBe(0);
    expect(fixture.calls).toEqual([]);
  });

  it("applies one prepared write inside the caller's transaction without nesting", async () => {
    const fixture = await realWriterFixture();
    try {
      const values = { title: "captured" };
      const prepared = fixture.stage.prepare(
        [
          {
            entity: "Task",
            op: "insert",
            targetId: WRITER_TASK_ID,
            values,
          },
        ],
        writerRecord("supplied-transaction"),
      );
      values.title = "mutated-after-prepare";

      const runner = createApplicationTransactionRunner(fixture.port, fixture.binding.binder);
      const result = await runner.transaction((transaction) =>
        fixture.stage.writeIn(transaction, prepared),
      );

      expect(result).toMatchObject({ kind: "pg-lsn" });
      expect(fixture.transactionCount()).toBe(1);
      const app = fixture.statements.findIndex((sql) => /^insert into "task"/i.test(sql));
      const record = fixture.statements.findIndex((sql) => sql.includes('"request_records"'));
      expect(app).toBeGreaterThan(0);
      expect(app).toBeLessThan(record);
      const rows = await fixture.database.query<{ title: string }>(
        `select title from public.task where id = $1`,
        [WRITER_TASK_ID],
      );
      expect(rows.rows).toEqual([{ title: "captured" }]);
    } finally {
      await fixture.database.close();
    }
  });

  it("composes one real PostgreSQL packet, non-empty write set, request record, and attempt", async () => {
    const fixture = await realWriterFixture(undefined, true);
    try {
      const invocationId = mintInvocationId("inv:application-transaction-composition");
      const requestId = "application-transaction-composition";
      await fixture.database.query(
        `insert into karst.invocation_journal
           ("invocationId", "callableId", "version", "encodedBinding",
            "encodedArgs", "phase", "maxFence", "requester")
         values ($1, 'task.create', 'v1', 'binding', 'args', 'attempting', 1, 'person')`,
        [String(invocationId)],
      );
      await fixture.database.query(
        `insert into karst.invocation_attempts ("invocationId", "fence", "status")
         values ($1, 1, 'open')`,
        [String(invocationId)],
      );

      const packet = await authorizedWriterPacket(fixture.binding, {
        sql: `insert into "parent" ("id", "name")
              values ($1, $2) returning "id", "name"`,
        params: [WRITER_PARENT_ID, "packet-parent"],
        method: "execute",
        reach: { reads: [], writes: ["public.parent"] },
        operation: {
          kind: "insert",
          metadataKind: "insert",
          physical: "public.parent",
          rawValues: { id: WRITER_PARENT_ID, name: "packet-parent" },
          values: { id: WRITER_PARENT_ID, name: "packet-parent" },
        },
      });
      const prepared = fixture.stage.prepare(
        [
          {
            entity: "Task",
            op: "insert",
            targetId: WRITER_TASK_ID,
            values: { title: "write-set-task", owner: WRITER_PARENT_ID },
          },
        ],
        writerRecord(requestId),
      );
      const encoded = encodeTransportValue({ ok: true });
      if (!encoded.ok) throw new Error("composition result must encode");
      const runner = createApplicationTransactionRunner(fixture.port, fixture.binding.binder);

      const result = await runner.transactInvocationAttempt(
        invocationId,
        1,
        async (transaction) => {
          const executeAuthorized = transaction.project.executeAuthorized;
          if (executeAuthorized === undefined)
            throw new Error("transaction packet authority missing");
          await executeAuthorized(packet);
          await fixture.stage.writeIn(transaction, prepared);
          return { kind: "commit", encodedResult: encoded.encoded };
        },
      );

      expect(result).toEqual({
        ok: true,
        value: { kind: "committed", encodedResult: encoded.encoded },
      });
      expect(fixture.transactionCount()).toBe(1);
      expect(
        (
          await fixture.database.query<{ name: string }>(
            `select name from public.parent where id = $1`,
            [WRITER_PARENT_ID],
          )
        ).rows,
      ).toEqual([{ name: "packet-parent" }]);
      expect(
        (
          await fixture.database.query<{ title: string; owner: string }>(
            `select title, owner::text as owner from public.task where id = $1`,
            [WRITER_TASK_ID],
          )
        ).rows,
      ).toEqual([{ title: "write-set-task", owner: WRITER_PARENT_ID }]);
      const requestRows = (
        await fixture.database.query<{
          requestId: string;
          outcome: string;
          substrateTxn: { readonly kind: string; readonly value: string };
        }>(
          `select "requestId", outcome, "substrateTxn"
           from karst.request_records where "requestId" = $1`,
          [requestId],
        )
      ).rows;
      expect(requestRows).toMatchObject([
        {
          requestId,
          outcome: "ok",
          substrateTxn: { kind: "pg-lsn" },
        },
      ]);
      expect(requestRows[0]?.substrateTxn.value).toMatch(/^[0-9a-f]{16}$/i);
      expect(
        (
          await fixture.database.query<{ phase: string; committedFence: number }>(
            `select phase, "committedFence" from karst.invocation_journal
          where "invocationId" = $1`,
            [String(invocationId)],
          )
        ).rows,
      ).toEqual([{ phase: "committed", committedFence: 1 }]);
      expect(
        (
          await fixture.database.query<{ status: string }>(
            `select status from karst.invocation_attempts
          where "invocationId" = $1 and fence = 1`,
            [String(invocationId)],
          )
        ).rows,
      ).toEqual([{ status: "committed" }]);
      expect(
        (
          await fixture.database.query<{
            position: string;
            ordinal: number;
            kind: string;
            scope: string;
          }>(
            `select position::text as position, ordinal, kind, scope
           from karst.change_facts
          where "streamId" = $1
          order by position, ordinal`,
            [PROJECT_CHANGE_JOURNAL_ID],
          )
        ).rows,
      ).toEqual([
        { position: "1", ordinal: 0, kind: "row", scope: "parent" },
        { position: "1", ordinal: 1, kind: "row", scope: "task" },
      ]);
    } finally {
      await fixture.database.close();
    }
  });

  it("executes only an authorized raw packet and records one global fact", async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "karst-raw-pglite-"));
    const fixture = await realWriterFixture(undefined, true, dataDir);
    let closed = false;
    try {
      await fixture.database.query(`insert into public.task (id, title) values ($1, 'before')`, [
        WRITER_TASK_ID,
      ]);
      const packetQuery: ModuleDatabaseQuery = {
        sql: `update public.task set title = $1 where id = $2 returning title`,
        params: ["raw-success", WRITER_TASK_ID],
        method: "execute",
        reach: { reads: ["db.*"], writes: ["db.*"] },
        operation: { kind: "raw", metadataKind: "update" },
      };
      const packet = await authorizedWriterPacket(fixture.binding, packetQuery);
      let wakeCount = 0;
      const runner = createApplicationTransactionRunner(
        fixture.port,
        fixture.binding.binder,
        () => {
          wakeCount += 1;
        },
      );

      let ordinaryRows: readonly unknown[] | undefined;
      const ordinary = await authorizedWriterPacket(fixture.binding, {
        sql: `update public.task set title = $1 where id = $2 returning title`,
        params: ["ordinary-rolled-back", WRITER_TASK_ID],
        method: "execute",
        reach: { reads: [], writes: ["public.task"] },
        operation: {
          kind: "update",
          metadataKind: "update",
          physical: "public.task",
          values: { title: "ordinary-rolled-back" },
          targetId: WRITER_TASK_ID,
        },
      });
      await expect(
        runner.transaction(async (transaction) => {
          ordinaryRows = await transaction.project.executeAuthorized!(ordinary);
          throw new Error("roll back ordinary update");
        }),
      ).rejects.toThrow("roll back ordinary update");
      expect(ordinaryRows).toEqual([{ title: "ordinary-rolled-back" }]);
      const missingPackets = await Promise.all([
        authorizedWriterPacket(fixture.binding, {
          ...packetQuery,
          params: ["raw-missing", WRITER_OTHER_ID],
        }),
        authorizedWriterPacket(fixture.binding, {
          sql: `delete from public.task where id = $1 returning id`,
          params: [WRITER_OTHER_ID],
          method: "execute",
          reach: { reads: ["db.*"], writes: ["db.*"] },
          operation: { kind: "raw", metadataKind: "delete" },
        }),
      ]);
      for (const missing of missingPackets) {
        await expect(
          runner.transaction((transaction) => transaction.project.executeAuthorized!(missing)),
        ).resolves.toEqual([]);
      }
      await expect(
        fixture.database.query(
          `select count(*)::int as n from karst.change_stream_heads
          where "streamId" = $1`,
          [PROJECT_CHANGE_JOURNAL_ID],
        ),
      ).resolves.toMatchObject({ rows: [{ n: 0 }] });
      await expect(
        fixture.database.query(
          `select count(*)::int as n from karst.change_facts
          where "streamId" = $1`,
          [PROJECT_CHANGE_JOURNAL_ID],
        ),
      ).resolves.toMatchObject({ rows: [{ n: 0 }] });
      expect(wakeCount).toBe(0);

      await expect(
        runner.transaction((transaction) => transaction.project.executeAuthorized!(packet)),
      ).resolves.toEqual([{ title: "raw-success" }]);
      expect(wakeCount).toBe(1);
      await expect(
        fixture.database.query(`select title from public.task where id = $1`, [WRITER_TASK_ID]),
      ).resolves.toMatchObject({ rows: [{ title: "raw-success" }] });
      await expect(
        fixture.database.query(
          `select position::text as position, ordinal, kind, scope
           from karst.change_facts
          where "streamId" = $1`,
          [PROJECT_CHANGE_JOURNAL_ID],
        ),
      ).resolves.toMatchObject({
        rows: [{ position: "1", ordinal: 0, kind: "scope-unknown", scope: null }],
      });

      await expect(
        runner.transaction(async (transaction) => {
          await transaction.project.executeAuthorized!(packet);
          throw new Error("roll back raw");
        }),
      ).rejects.toThrow("roll back raw");
      await expect(
        fixture.database.query(
          `select count(*)::int as n from karst.change_facts where "streamId" = $1`,
          [PROJECT_CHANGE_JOURNAL_ID],
        ),
      ).resolves.toMatchObject({ rows: [{ n: 1 }] });
      expect(wakeCount).toBe(1);

      const forged = Object.freeze({ ...packetQuery }) as AuthorizedModulePacket;
      await expect(
        runner.transaction((transaction) => transaction.project.executeAuthorized!(forged)),
      ).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { phase: "execute", reason: "vehicle-failure" } },
      });

      const failing = await authorizedWriterPacket(fixture.binding, {
        sql: `update public.missing_raw_table set value = $1`,
        params: ["failure"],
        method: "execute",
        reach: { reads: ["db.*"], writes: ["db.*"] },
        operation: { kind: "raw", metadataKind: "update" },
      });
      const markerProbeInvocation = mintInvocationId("inv:raw-marker-savepoint");
      await fixture.database.query(
        `insert into karst.invocation_journal
           ("invocationId", "callableId", "version", "encodedBinding",
            "encodedArgs", "phase", "maxFence", "requester")
         values ($1, 'task.raw', 'v1', 'binding', 'args', 'attempting', 1, 'person')`,
        [String(markerProbeInvocation)],
      );
      await fixture.database.query(
        `insert into karst.invocation_attempts ("invocationId", "fence", "status")
         values ($1, 1, 'open')`,
        [String(markerProbeInvocation)],
      );
      let markerProbeOutcome: unknown;
      let markerProbeRows: readonly unknown[] | undefined;
      await expect(
        runner.transaction(async (transaction) => {
          markerProbeOutcome = await transaction.invocation.transactAttempt(
            markerProbeInvocation,
            1,
            async () => {
              await transaction.project.executeAuthorized!(failing);
              return { kind: "rollback" };
            },
          );
          markerProbeRows = await transaction.project.executeAuthorized!(ordinary);
          throw new Error("roll back marker savepoint probe");
        }),
      ).rejects.toThrow("roll back marker savepoint probe");
      expect(markerProbeOutcome).toEqual({ ok: false, reason: "adapter-failure" });
      expect(markerProbeRows).toEqual([{ title: "ordinary-rolled-back" }]);

      await expect(
        runner.transaction((transaction) => transaction.project.executeAuthorized!(failing)),
      ).rejects.toMatchObject({
        code: "KST_DATABASE_EXECUTION_FAILED",
        repair: { params: { phase: "translate", reason: "vehicle-failure" } },
      });
      await expect(
        fixture.database.query(
          `select count(*)::int as n from karst.change_facts where "streamId" = $1`,
          [PROJECT_CHANGE_JOURNAL_ID],
        ),
      ).resolves.toMatchObject({ rows: [{ n: 1 }] });
      ordinaryRows = undefined;
      await expect(
        runner.transaction(async (transaction) => {
          ordinaryRows = await transaction.project.executeAuthorized!(ordinary);
          throw new Error("roll back ordinary after raw failure");
        }),
      ).rejects.toThrow("roll back ordinary after raw failure");
      expect(ordinaryRows).toEqual([{ title: "ordinary-rolled-back" }]);

      await fixture.database.close();
      closed = true;
      const reopened = new PGlite(dataDir);
      try {
        await expect(
          reopened.query(`select title from public.task where id = $1`, [WRITER_TASK_ID]),
        ).resolves.toMatchObject({ rows: [{ title: "raw-success" }] });
        await expect(
          reopened.query(`select kind, scope from karst.change_facts where "streamId" = $1`, [
            PROJECT_CHANGE_JOURNAL_ID,
          ]),
        ).resolves.toMatchObject({ rows: [{ kind: "scope-unknown", scope: null }] });
      } finally {
        await reopened.close();
      }
    } finally {
      if (!closed) await fixture.database.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it("discards a redirect attempt's writes and commits its journal records without a change fact", async () => {
    // A thrown redirect: the production entry runs the attempt alone in its outer transaction.
    const dataDir = mkdtempSync(join(tmpdir(), "karst-discard-pglite-"));
    const fixture = await realWriterFixture(undefined, true, dataDir);
    try {
      await fixture.database.query(`insert into public.task (id, title) values ($1, 'before')`, [
        WRITER_TASK_ID,
      ]);
      const invocationId = mintInvocationId("inv:discard-and-commit");
      await fixture.database.query(
        `insert into karst.invocation_journal
           ("invocationId", "callableId", "version", "encodedBinding",
            "encodedArgs", "phase", "maxFence", "requester")
         values ($1, 'task.redirect', 'v1', 'binding', 'args', 'attempting', 1, 'person')`,
        [String(invocationId)],
      );
      await fixture.database.query(
        `insert into karst.invocation_attempts ("invocationId", "fence", "status")
         values ($1, 1, 'open')`,
        [String(invocationId)],
      );
      const encoded = encodeOperationResponse(undefined, {
        redirect: { status: 302, location: "/about" },
      });
      if (!encoded.ok) throw new Error("fixture must encode");
      const update = await authorizedWriterPacket(fixture.binding, {
        sql: `update public.task set title = $1 where id = $2 returning title`,
        params: ["discarded", WRITER_TASK_ID],
        method: "execute",
        reach: { reads: [], writes: ["public.task"] },
        operation: {
          kind: "update",
          metadataKind: "update",
          physical: "public.task",
          values: { title: "discarded" },
          targetId: WRITER_TASK_ID,
        },
      });
      let wakeCount = 0;
      const runner = createApplicationTransactionRunner(
        fixture.port,
        fixture.binding.binder,
        () => {
          wakeCount += 1;
        },
      );

      let attemptRows: readonly unknown[] | undefined;
      await expect(
        runner.transactInvocationAttempt(invocationId, 1, async (application) => {
          attemptRows = await application.project.executeAuthorized!(update);
          return { kind: "discard-and-commit", encodedResult: encoded.encoded };
        }),
      ).resolves.toEqual({
        ok: true,
        value: { kind: "committed", encodedResult: encoded.encoded },
      });
      // The write ran inside the attempt, then the boundary rolled it back.
      expect(attemptRows).toEqual([{ title: "discarded" }]);
      await expect(
        fixture.database.query(`select title from public.task where id = $1`, [WRITER_TASK_ID]),
      ).resolves.toMatchObject({ rows: [{ title: "before" }] });
      await expect(
        fixture.database.query(
          `select "phase", "committedFence", "encodedResult" from karst.invocation_journal
          where "invocationId" = $1`,
          [String(invocationId)],
        ),
      ).resolves.toMatchObject({
        rows: [{ phase: "committed", committedFence: 1, encodedResult: encoded.encoded }],
      });
      await expect(
        fixture.database.query(
          `select "status" from karst.invocation_attempts where "invocationId" = $1`,
          [String(invocationId)],
        ),
      ).resolves.toMatchObject({ rows: [{ status: "committed" }] });
      // The discarded table is dropped from the recorded set: no fact and no wake.
      await expect(
        fixture.database.query(
          `select count(*)::int as n from karst.change_facts where "streamId" = $1`,
          [PROJECT_CHANGE_JOURNAL_ID],
        ),
      ).resolves.toMatchObject({ rows: [{ n: 0 }] });
      expect(wakeCount).toBe(0);
    } finally {
      await fixture.database.close();
      rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it.each(["update", "delete"] as const)(
    "keeps a missing-target packet %s silent without journal initialization or wake",
    async (kind) => {
      const fixture = await realWriterFixture(undefined, true);
      const wakes: string[] = [];
      try {
        const packet = await authorizedWriterPacket(fixture.binding, {
          sql:
            kind === "update"
              ? `update "parent" set "name" = $1 where "id" = $2 returning "id", "name"`
              : `delete from "parent" where "id" = $1 returning "id"`,
          params: kind === "update" ? ["missing", WRITER_OTHER_ID] : [WRITER_OTHER_ID],
          method: "execute",
          reach: { reads: [], writes: ["public.parent"] },
          operation:
            kind === "update"
              ? {
                  kind: "update",
                  metadataKind: "update",
                  physical: "public.parent",
                  values: { name: "missing" },
                  targetId: WRITER_OTHER_ID,
                }
              : {
                  kind: "delete",
                  metadataKind: "delete",
                  physical: "public.parent",
                  targetId: WRITER_OTHER_ID,
                },
        });
        const runner = createApplicationTransactionRunner(
          fixture.port,
          fixture.binding.binder,
          (cursor) => wakes.push(cursor.position),
        );

        await runner.transaction(async (transaction) => {
          const executeAuthorized = transaction.project.executeAuthorized;
          if (executeAuthorized === undefined)
            throw new Error("transaction packet authority missing");
          await expect(executeAuthorized(packet)).resolves.toEqual([]);
        });

        expect(wakes).toEqual([]);
        await expect(
          fixture.database.query(`select 1 from karst.change_stream_heads where "streamId" = $1`, [
            PROJECT_CHANGE_JOURNAL_ID,
          ]),
        ).resolves.toMatchObject({ rows: [] });
        await expect(
          fixture.database.query(`select 1 from karst.change_facts where "streamId" = $1`, [
            PROJECT_CHANGE_JOURNAL_ID,
          ]),
        ).resolves.toMatchObject({ rows: [] });
      } finally {
        await fixture.database.close();
      }
    },
  );

  it("refuses forged prepared writes and transactions from another image", async () => {
    const first = runnerFixture({ entities: WRITER_ENTITIES });
    const second = runnerFixture({ entities: WRITER_ENTITIES });
    const stage = createApplicationWriteStage(first.port, first.binding);
    const prepared = stage.prepare([], writerRecord("provenance"));

    await expect(stage.writeIn({} as ApplicationTransaction, prepared)).rejects.toMatchObject({
      code: "KST_REQUEST_RECORD_WRITE_FAILED",
      fault: "system",
    });
    await expect(
      first.runner.transaction((transaction) =>
        stage.writeIn(transaction, Object.freeze({}) as typeof prepared),
      ),
    ).rejects.toMatchObject({ code: "KST_REQUEST_RECORD_WRITE_FAILED", fault: "system" });
    await expect(
      second.runner.transaction((transaction) => stage.writeIn(transaction, prepared)),
    ).rejects.toMatchObject({ code: "KST_REQUEST_RECORD_WRITE_FAILED", fault: "system" });

    expect(first.calls.filter((sql) => sql === "begin")).toHaveLength(1);
    expect(first.calls.at(-1)).toBe("rollback");
    expect(second.calls.filter((sql) => sql === "begin")).toHaveLength(1);
    expect(second.calls.at(-1)).toBe("rollback");
  });

  it.each([
    {
      name: "proxied operations",
      code: "KST_REQUEST_RECORD_WRITE_FAILED",
      input: () => ({
        ops: new Proxy([], {}),
        record: writerRecord("proxy"),
      }),
    },
    {
      name: "request accessor",
      code: "KST_REQUEST_RECORD_WRITE_FAILED",
      input: () => {
        const record = { ...writerRecord("accessor") } as Record<string, unknown>;
        Object.defineProperty(record, "args", { enumerable: true, get: () => "secret" });
        return { ops: [], record };
      },
    },
    {
      name: "request symbol",
      code: "KST_REQUEST_RECORD_WRITE_FAILED",
      input: () => ({
        ops: [],
        record: Object.assign(writerRecord("symbol"), { [Symbol("secret")]: true }),
      }),
    },
    {
      name: "wrong request primitive",
      code: "KST_REQUEST_RECORD_WRITE_FAILED",
      input: () => ({
        ops: [],
        record: { ...writerRecord("wrong-primitive"), requestId: 42 },
      }),
    },
  ])("bounds $name before opening a transaction", async ({ input, code }) => {
    const fixture = runnerFixture({ entities: WRITER_ENTITIES });
    const stage = createApplicationWriteStage(fixture.port, fixture.binding);
    const value = input();

    const failure = await stage
      .write(value.ops as never, value.record as never)
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({ code, fault: "system" });
    expect(String((failure as Error).message)).not.toContain("secret");
    expect(fixture.bindCount()).toBe(0);
    expect(fixture.calls).toEqual([]);
  });

  it("snapshots mutable write and request inputs before connect", async () => {
    const gate = deferred<void>();
    const fixture = await realWriterFixture(gate.promise);
    try {
      const record = {
        ...writerRecord("snapshot-inputs"),
        pins: { now: 10 },
        capture: "full" as const,
        args: { nested: ["original"] },
      };
      const values = { title: "original" };

      const pending = fixture.stage.write(
        [
          {
            entity: "Task",
            op: "insert",
            targetId: WRITER_TASK_ID,
            values,
          },
        ],
        record,
      );
      values.title = "mutated";
      record.pins.now = 99;
      record.args.nested[0] = "mutated";
      gate.resolve();
      await pending;

      const task = await fixture.database.query<{ title: string }>(
        `select title from public.task where id = $1`,
        [WRITER_TASK_ID],
      );
      const request = await fixture.database.query<{ pins: unknown; args: unknown }>(
        `select pins, args from karst.request_records where "requestId" = 'snapshot-inputs'`,
      );
      expect(task.rows).toEqual([{ title: "original" }]);
      expect(request.rows).toEqual([{ pins: { now: 10 }, args: { nested: ["original"] } }]);
    } finally {
      gate.resolve();
      await fixture.database.close();
    }
  });

  it("snapshots a blob hash before connect", async () => {
    const gate = deferred<void>();
    const fixture = await realWriterFixture(gate.promise);
    try {
      const original = `sha256-${"a".repeat(64)}`;
      const values = { title: "blob", payload: { ref: original } };
      const pending = fixture.stage
        .write(
          [
            {
              entity: "Task",
              op: "insert",
              targetId: WRITER_TASK_ID,
              values,
            },
          ],
          writerRecord("snapshot-blob"),
        )
        .catch((error: unknown) => error);
      values.payload.ref = `sha256-${"c".repeat(64)}`;
      gate.resolve();

      expect(await pending).toMatchObject({
        code: "KST_STORAGE_OBJECT_MISSING",
        repair: { params: { hash: original } },
      });
    } finally {
      gate.resolve();
      await fixture.database.close();
    }
  });

  it("runs canonical row batch and request record in that order", async () => {
    const fixture = await realWriterFixture();
    try {
      const result = await fixture.stage.write(
        [
          {
            entity: "task",
            op: "insert",
            targetId: WRITER_TASK_ID,
            values: { title: "one", due: new Date(1_725_000_000_123) },
          },
        ],
        writerRecord("ordered"),
      );

      expect(result).toMatchObject({ kind: "pg-lsn" });
      const app = fixture.statements.findIndex((sql) => /^insert into "task"/i.test(sql));
      const lsn = fixture.statements.findIndex((sql) => sql.includes("pg_current_wal_insert_lsn"));
      const record = fixture.statements.findIndex((sql) => sql.includes('"request_records"'));
      expect(app).toBeGreaterThan(0);
      expect(app).toBeLessThan(lsn);
      expect(lsn).toBeLessThan(record);
      const rows = await fixture.database.query<{ due: Date }>(
        `select due from public.task where id = $1`,
        [WRITER_TASK_ID],
      );
      expect(rows.rows).toEqual([{ due: new Date(1_725_000_000_123) }]);
    } finally {
      await fixture.database.close();
    }
  });

  it("lets the FK arbitrate a missing target without a referent preflight", async () => {
    const fixture = await realWriterFixture();
    try {
      const failure = await fixture.stage
        .write(
          [
            {
              entity: "Task",
              op: "insert",
              targetId: WRITER_TASK_ID,
              values: { title: "orphan", owner: WRITER_PARENT_ID },
            },
          ],
          writerRecord("missing-reference"),
        )
        .catch((error: unknown) => error);

      expect(failure).toMatchObject({
        code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
        repair: { params: { reason: "missing-target", targetId: WRITER_PARENT_ID } },
      });
      expect(fixture.statements.filter((sql) => /public\.parent|"parent"/i.test(sql))).toEqual([]);
      expect(fixture.statements.some((sql) => /key share/i.test(sql))).toBe(false);
    } finally {
      await fixture.database.close();
    }
  });

  it("preserves the physical unique-constraint diagnostic through the storage facet", async () => {
    const fixture = await realWriterFixture();
    try {
      await fixture.stage.write(
        [
          {
            entity: "Task",
            op: "insert",
            targetId: WRITER_TASK_ID,
            values: { title: "duplicate" },
          },
        ],
        writerRecord("unique-first"),
      );
      const failure = await fixture.stage
        .write(
          [
            {
              entity: "Task",
              op: "insert",
              targetId: WRITER_OTHER_ID,
              values: { title: "duplicate" },
            },
          ],
          writerRecord("unique-second"),
        )
        .catch((error: unknown) => error);

      expect(failure).toMatchObject({
        code: "KST_UNIQUE_FIELD_CONFLICT",
        fault: "user",
        repair: {
          id: "deduplicate-values-and-retry",
          params: { entity: "Task", field: "title" },
        },
      });
      const rows = await fixture.database.query<{ n: number }>(
        `select count(*)::int as n from public.task where title = 'duplicate'`,
      );
      expect(rows.rows[0]?.n).toBe(1);
    } finally {
      await fixture.database.close();
    }
  });

  it("lets the FK arbitrate restrict-delete without a reverse-reference scan", async () => {
    const fixture = await realWriterFixture();
    try {
      await fixture.stage.write(
        [
          { entity: "Parent", op: "insert", targetId: WRITER_PARENT_ID, values: { name: "kept" } },
          {
            entity: "Task",
            op: "insert",
            targetId: WRITER_TASK_ID,
            values: { title: "child", owner: WRITER_PARENT_ID },
          },
        ],
        writerRecord("reference-setup"),
      );
      fixture.statements.length = 0;

      const failure = await fixture.stage
        .write(
          [
            {
              entity: "Parent",
              op: "delete",
              targetId: WRITER_PARENT_ID,
              values: {},
            },
          ],
          writerRecord("restrict-delete"),
        )
        .catch((error: unknown) => error);

      expect(failure).toMatchObject({
        code: "KST_REFERENCE_CONSTRAINT_VIOLATED",
        repair: { params: { reason: "restrict-delete", targetId: WRITER_PARENT_ID } },
      });
      expect(fixture.statements.filter((sql) => /from "task"|public\.task/i.test(sql))).toEqual([]);
      expect(fixture.statements.some((sql) => /limit 1|key share/i.test(sql))).toBe(false);
    } finally {
      await fixture.database.close();
    }
  });

  it("preserves an empty update as an existence-checked no-op", async () => {
    const fixture = await realWriterFixture();
    try {
      await fixture.stage.write(
        [
          {
            entity: "Task",
            op: "insert",
            targetId: WRITER_TASK_ID,
            values: { title: "unchanged" },
          },
        ],
        writerRecord("empty-update-setup"),
      );
      await fixture.stage.write(
        [
          {
            entity: "Task",
            op: "update",
            targetId: WRITER_TASK_ID,
            values: {},
          },
        ],
        writerRecord("empty-update"),
      );

      const missing = await fixture.stage
        .write(
          [
            {
              entity: "Task",
              op: "update",
              targetId: WRITER_OTHER_ID,
              values: {},
            },
          ],
          writerRecord("empty-update-missing"),
        )
        .catch((error: unknown) => error);
      expect(missing).toMatchObject({
        code: "KST_WRITE_TARGET_STALE",
        fault: "user",
        repair: {
          id: "refresh-row-and-retry",
          params: { op: "update", entity: "Task", id: WRITER_OTHER_ID },
        },
      });
      const rows = await fixture.database.query<{ title: string }>(
        `select title from public.task where id = $1`,
        [WRITER_TASK_ID],
      );
      expect(rows.rows).toEqual([{ title: "unchanged" }]);
    } finally {
      await fixture.database.close();
    }
  });

  it("rolls row effects back when the request record cannot append", async () => {
    const fixture = await realWriterFixture();
    try {
      await fixture.database.query(
        `insert into karst.request_records
          ("requestId", "tenantId", route, v, meters, outcome, "argsHash")
         values ($1, 'tenant-one', 'write', 'v1', '{}', 'ok', 'existing')`,
        ["duplicate-request"],
      );
      await expect(
        fixture.stage.write(
          [
            {
              entity: "Task",
              op: "insert",
              targetId: WRITER_TASK_ID,
              values: { title: "rolled-back" },
            },
          ],
          writerRecord("duplicate-request"),
        ),
      ).rejects.toMatchObject({ code: "KST_DATABASE_EXECUTION_FAILED", fault: "system" });

      const app = await fixture.database.query<{ n: number }>(
        `select count(*)::int as n from public.task where id = $1`,
        [WRITER_TASK_ID],
      );
      expect(app.rows[0]?.n).toBe(0);
      await expect(
        fixture.database.query(`select 1 from karst.change_facts where "streamId" = $1`, [
          PROJECT_CHANGE_JOURNAL_ID,
        ]),
      ).resolves.toMatchObject({ rows: [] });
    } finally {
      await fixture.database.close();
    }
  });

  it("turns an uncoded transaction failure into the write-stage system code", async () => {
    const fixture = runnerFixture({
      entities: [WRITER_ENTITIES[0]!],
      async statement(sql) {
        if (sql === "commit") throw new Error("private commit detail");
        if (/insert into "parent"/i.test(sql)) {
          return { rows: [[WRITER_PARENT_ID, "one"]], rowCount: 1 };
        }
        if (sql.includes("pg_current_wal_insert_lsn")) {
          return { rows: [{ lsn: "0/1" }], rowCount: 1 };
        }
        if (sql.includes('insert into "karst"."request_records"')) {
          return { rows: [["commit-failure"]], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      },
    });
    const stage = createApplicationWriteStage(fixture.port, fixture.binding);

    const failure = await stage
      .write(
        [
          {
            entity: "Parent",
            op: "insert",
            targetId: WRITER_PARENT_ID,
            values: { name: "one" },
          },
        ],
        writerRecord("commit-failure"),
      )
      .catch((error: unknown) => error);

    expect(failure).toMatchObject({
      code: "KST_REQUEST_RECORD_WRITE_FAILED",
      fault: "system",
      message: "application write failed",
    });
    expect(String(failure)).not.toContain("private commit detail");
  });
});

describe("browser storage quota", () => {
  // A SQLite session binds on the engine a SQLite source installs when it opens.
  beforeAll(installBrowserSqlitePhysicalEngine);

  /**
   * A browser transport whose COMMIT fails with `sqlstate` after the callback ran. A refused OPFS
   * write crosses the PGlite wire, and the SQLite Worker's host transport, as its SQLSTATE only.
   */
  function commitRefusingRunner(sqlstate: string, engine: "pglite" | "sqlite" = "pglite") {
    const refuse = () =>
      Object.assign(new Error(`browser ${engine} commit failed`), { code: sqlstate });
    const sqliteSession = {
      run: async () => ({ rows: [], affectedRows: 0 }),
      control: async () => {},
    };
    const source: PGliteDatabaseSource = {
      query: async () => ({ rows: [], rowCount: 0 }),
      async transaction<T>(
        callback: Parameters<PGliteDatabaseSource["transaction"]>[0],
      ): Promise<T> {
        await callback({ query: async () => ({ rows: [], rowCount: 0 }) });
        throw refuse();
      },
    };
    fixtureImageOrdinal += 1;
    const binding = createApplicationDatabaseBindingCache().getOrCreate({
      releaseImageId: `b3:${fixtureImageOrdinal.toString(16).padStart(64, "0")}` as ReleaseImageId,
      entities: [],
      serverTableEntities: undefined,
    });
    const port =
      engine === "pglite"
        ? createPGliteDatabasePort(source)
        : createSerializedDatabasePort({
            provider: "sqlite",
            serialized: createWorkQueue(),
            run: sqliteSession.run,
            transaction: async (callback) => {
              await callback(sqliteSession);
              throw refuse();
            },
            snapshot: (body) => body(sqliteSession),
            preview: () => Promise.reject(new Error("this fake runs transactions only")),
          });
    return createApplicationTransactionRunner(port, binding.binder);
  }

  it.each([
    ["pglite", "browser-pglite"],
    ["sqlite", "browser-sqlite"],
  ] as const)(
    "refuses a %s commit the browser rejected for quota (SQLSTATE 53100) with KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
    async (engine, component) => {
      await expect(
        commitRefusingRunner("53100", engine).transaction(() => "acknowledged"),
      ).rejects.toMatchObject({
        code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
        fault: "user",
        repair: { id: "free-browser-storage", params: { component } },
      });
    },
  );

  it("does not code a pg 53100 commit failure as a quota refusal", async () => {
    fixtureImageOrdinal += 1;
    const binding = createApplicationDatabaseBindingCache().getOrCreate({
      releaseImageId: `b3:${fixtureImageOrdinal.toString(16).padStart(64, "0")}` as ReleaseImageId,
      entities: [],
      serverTableEntities: undefined,
    });
    const port = createPgDatabasePort({
      connect: async () => ({
        query: async (statement: string | { readonly text: string }) => {
          if (statement === "commit") {
            throw Object.assign(new Error("disk full"), { code: "53100" });
          }
          return { rows: [], rowCount: 0 };
        },
        release() {},
      }),
    });
    const error = await createApplicationTransactionRunner(port, binding.binder)
      .transaction(() => "acknowledged")
      .catch((failure: unknown) => failure);
    expect(readDatabaseVehicleFailure(error)).toEqual({
      kind: "vehicle-fault",
      provider: "pg",
      operation: "commit",
      sqlstate: "53100",
    });
  });

  it.each(["pglite", "sqlite"] as const)(
    "does not code another %s commit failure as a quota refusal",
    async (engine) => {
      const error = await commitRefusingRunner("XX000", engine)
        .transaction(() => "acknowledged")
        .then(
          () => undefined,
          (failure: unknown) => failure,
        );
      expect(error).toBeInstanceOf(Error);
      expect(error).not.toMatchObject({ code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" });
    },
  );
});

const ATTEMPT_ENTITIES: readonly EntityStatement[] = [
  { stmt: "entity", name: "Owner", fields: { name: { type: { kind: "string" } } } },
];
const ATTEMPT_BINDING = {
  callableId: "op.first-call",
  version: "1",
  meaning: "first database call",
  effects: { direct: ["store.write"], transitive: [] },
  authorization: { narrowing: ["tenant"] },
  execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "tenant-default" },
  args: { elements: [] },
  result: { kind: "boolean" },
} as const;
const ATTEMPT_ENCODED_ARGS = "karst.server-operation.v1/tuple\n[]";

function attemptEncoded(value: unknown): string {
  const result = encodeTransportValue(value);
  if (!result.ok) throw new Error("fixture must encode");
  return result.encoded;
}

const ATTEMPT_RESULT = attemptEncoded(true);

/** Whether `promise` settles within `ms`. */
const settlesWithin = (promise: Promise<unknown>, ms: number): Promise<boolean> =>
  Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ]);

describe.each(SQL_TEST_ENGINES)("an invocation attempt's transaction on %s", (engine) => {
  const binding = createApplicationDatabaseBindingCache().getOrCreate({
    releaseImageId: `b3:${"f".repeat(64)}` as ReleaseImageId,
    entities: ATTEMPT_ENTITIES,
    serverTableEntities: Object.freeze({ "public.owner": "Owner" }),
  });
  let database: TestEngineDatabase;
  /** Another connection where the engine has more than one: SQLite's second, pg's pool. */
  let other: { readonly port: DatabasePort; readonly hostPort: DatabasePort };
  let closeOther: () => void = () => {};
  beforeAll(async () => {
    database = await prepareCollectionDatabase(engine, projectShape(ATTEMPT_ENTITIES));
    if (engine === "sqlite") {
      const source = await openSqliteDatabaseSource({
        projectInstanceId: "test-project",
        path: database.sqlitePath!,
        busyRetryLimitMs: 5_000,
      });
      other = source;
      closeOther = () => source.close();
    } else {
      other = database;
    }
  }, 120_000);
  afterAll(async () => {
    closeOther();
    await database?.close();
  });

  let ordinal = 0;
  const ownerId = () => `00000000-0000-8000-8000-${(++ordinal).toString(16).padStart(12, "0")}`;
  const runner = (port = database.port) => createApplicationTransactionRunner(port, binding.binder);
  const journal = (port = database.hostPort): JournalPort =>
    createInvocationJournalPg({ database: port, reportSystemFault: () => {} });
  const ownerExists = async (id: string) =>
    (await runner().transaction((transaction) => transaction.project.selectById("Owner", id))) !==
    undefined;
  const acceptAndOpen = async (name: string): Promise<InvocationId> => {
    const invocationId = mintInvocationId(`inv:first-call:${engine}:${name}`);
    await journal().accept({
      invocationId,
      callableId: ATTEMPT_BINDING.callableId,
      version: ATTEMPT_BINDING.version,
      encodedBinding: attemptEncoded(ATTEMPT_BINDING),
      encodedArgs: ATTEMPT_ENCODED_ARGS,
    });
    const opened = await journal().openAttempt(invocationId);
    if (!opened.ok || opened.value.fence !== 1) throw new Error("fixture attempt did not open");
    return invocationId;
  };

  it("holds no transaction while the body waits before its first database call", async () => {
    const invocationId = await acceptAndOpen("no-lock");
    const entered = deferred<void>();
    const gate = deferred<void>();
    const mine = ownerId();
    const theirs = ownerId();
    const transacting = runner().transactInvocationAttempt(invocationId, 1, async (transaction) => {
      entered.resolve();
      await gate.promise; // a slow fetch
      await transaction.project.insert("Owner", { id: mine, name: "mine" });
      return { kind: "commit", encodedResult: ATTEMPT_RESULT };
    });
    await entered.promise;
    const write = runner(other.port).transaction((transaction) =>
      transaction.project.insert("Owner", { id: theirs, name: "theirs" }),
    );
    expect(await settlesWithin(write, 2_000)).toBe(true);
    gate.resolve();
    expect(await transacting).toEqual({
      ok: true,
      value: { kind: "committed", encodedResult: ATTEMPT_RESULT },
    });
    expect([await ownerExists(mine), await ownerExists(theirs)]).toEqual([true, true]);
  });

  it("refuses the body's write after a later fence, and nothing commits", async () => {
    const invocationId = await acceptAndOpen("later-fence");
    const entered = deferred<void>();
    const gate = deferred<void>();
    const row = ownerId();
    let written: unknown;
    const transacting = runner().transactInvocationAttempt(invocationId, 1, async (transaction) => {
      entered.resolve();
      await gate.promise;
      written = await transaction.project.insert("Owner", { id: row, name: "late" }).then(
        () => "written",
        (error: unknown) => error,
      );
      return { kind: "commit", encodedResult: ATTEMPT_RESULT };
    });
    await entered.promise;
    const recovery = journal(other.hostPort);
    expect(await recovery.rollbackAttempt(invocationId, 1)).toEqual({ ok: true, value: undefined });
    expect(await recovery.openAttempt(invocationId)).toEqual({ ok: true, value: { fence: 2 } });
    gate.resolve();
    expect(await transacting).toEqual({ ok: false, reason: "stale-fence" });
    expect(written).toMatchObject({
      code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN",
      fault: "system",
    });
    expect(await ownerExists(row)).toBe(false);
    expect(await journal().get(invocationId)).toMatchObject({
      maxFence: 2,
      attempts: [
        { fence: 1, status: "rolled-back" },
        { fence: 2, status: "open" },
      ],
    });
  });

  it("once the body has begun, recovery waits and finds it committed", async () => {
    const invocationId = await acceptAndOpen("began");
    const began = deferred<void>();
    const gate = deferred<void>();
    const row = ownerId();
    const transacting = runner().transactInvocationAttempt(invocationId, 1, async (transaction) => {
      await transaction.project.insert("Owner", { id: row, name: "began" });
      began.resolve();
      await gate.promise;
      return { kind: "commit", encodedResult: ATTEMPT_RESULT };
    });
    await began.promise;
    const recovery = journal(other.hostPort).rollbackAttempt(invocationId, 1);
    expect(await settlesWithin(recovery, 300)).toBe(false);
    gate.resolve();
    expect(await transacting).toEqual({
      ok: true,
      value: { kind: "committed", encodedResult: ATTEMPT_RESULT },
    });
    expect(await recovery).toEqual({ ok: false, reason: "attempt-not-open" });
    expect(await ownerExists(row)).toBe(true);
  });

  it("commits a body with no database use in a short transaction after it returns", async () => {
    const invocationId = await acceptAndOpen("no-database");
    const entered = deferred<void>();
    const gate = deferred<void>();
    const theirs = ownerId();
    const transacting = runner().transactInvocationAttempt(invocationId, 1, async () => {
      entered.resolve();
      await gate.promise;
      return { kind: "commit", encodedResult: ATTEMPT_RESULT };
    });
    await entered.promise;
    const write = runner(other.port).transaction((transaction) =>
      transaction.project.insert("Owner", { id: theirs, name: "theirs" }),
    );
    expect(await settlesWithin(write, 2_000)).toBe(true);
    gate.resolve();
    expect(await transacting).toEqual({
      ok: true,
      value: { kind: "committed", encodedResult: ATTEMPT_RESULT },
    });
    expect((await journal().get(invocationId))?.attempts).toEqual([
      { fence: 1, status: "committed" },
    ]);
  });

  it("releases and rolls back the body's operation savepoints inside the attempt", async () => {
    const invocationId = await acceptAndOpen("savepoints");
    const kept = ownerId();
    const undone = ownerId();
    const transacting = runner().transactInvocationAttempt(invocationId, 1, async (transaction) => {
      const first = await transaction.project.operationSavepoint!();
      await transaction.project.insert("Owner", { id: kept, name: "kept" });
      await first.release();
      const second = await transaction.project.operationSavepoint!();
      await transaction.project.insert("Owner", { id: undone, name: "undone" });
      await second.rollback();
      return { kind: "commit", encodedResult: ATTEMPT_RESULT };
    });
    expect(await transacting).toEqual({
      ok: true,
      value: { kind: "committed", encodedResult: ATTEMPT_RESULT },
    });
    expect([await ownerExists(kept), await ownerExists(undone)]).toEqual([true, false]);
  });

  it("refuses a nested attempt from the body", async () => {
    const invocationId = await acceptAndOpen("nested");
    let nested: unknown;
    const transacting = runner().transactInvocationAttempt(invocationId, 1, async (transaction) => {
      nested = await transaction.invocation.transactAttempt(invocationId, 1, async () => ({
        kind: "commit",
        encodedResult: ATTEMPT_RESULT,
      }));
      return { kind: "commit", encodedResult: ATTEMPT_RESULT };
    });
    expect(await transacting).toEqual({
      ok: true,
      value: { kind: "committed", encodedResult: ATTEMPT_RESULT },
    });
    expect(nested).toEqual({ ok: false, reason: "attempt-already-open" });
  });

  it("answers a retransmission on another coordinator in progress, then with the one run's outcome", async () => {
    const invocationId = mintInvocationId(`inv:first-call:${engine}:retransmit`);
    const row = ownerId();
    let runs = 0;
    const entered = deferred<void>();
    const gate = deferred<void>();
    const domainOp = async (_args: readonly unknown[], transaction: ApplicationTransaction) => {
      runs += 1;
      entered.resolve();
      await gate.promise; // a slow fetch
      await transaction.project.insert("Owner", { id: row, name: "once" });
      return true;
    };
    // Each coordinator's journal is composed as `applicationAttemptJournal` composes it.
    const hostJournal = (): JournalPort<ApplicationTransaction> => {
      const lifecycle = journal();
      const writer = runner();
      return {
        accept: (record) => lifecycle.accept(record),
        openAttempt: (id) => lifecycle.openAttempt(id),
        transactAttempt: (id, fence, work) => writer.transactInvocationAttempt(id, fence, work),
        rollbackAttempt: (id, fence) => lifecycle.rollbackAttempt(id, fence),
        settle: (id, outcome) => lifecycle.settle(id, outcome),
        get: (id) => lifecycle.get(id),
        recover: (id) => lifecycle.recover(id),
      };
    };
    const contract = ATTEMPT_BINDING as unknown as ServerCallableContract;
    const input = {
      invocationId,
      contract,
      encodedArgs: ATTEMPT_ENCODED_ARGS,
      frozenArgs: [],
      domainOp,
    };
    const firstHost = createExecutionCoordinator(hostJournal());
    const secondHost = createExecutionCoordinator(hostJournal(), {
      resolveBinding: () => ({ contract, domainOp }),
    });
    const accepted = await firstHost.accept(input);
    if (!accepted.ok) throw new Error("expected acceptance");
    const driving = firstHost.driveToTerminal(invocationId, accepted.record);
    await entered.promise;

    const rejoined = await secondHost.accept(input);
    if (!rejoined.ok) throw new Error("expected the duplicate to read the durable record");
    expect(await secondHost.driveToTerminal(invocationId, rejoined.record)).toEqual({
      ok: false,
      reason: "attempt-in-progress",
    });
    const observed = secondHost.observeTerminal(invocationId);
    gate.resolve();
    const driven = await driving;
    if (!driven.ok) throw new Error("expected the first run to settle");
    expect(driven.outcome).toMatchObject({ kind: "succeeded", result: true });
    expect(await observed).toEqual(driven.outcome);
    expect(runs).toBe(1);
    expect(await ownerExists(row)).toBe(true);
  });
});
