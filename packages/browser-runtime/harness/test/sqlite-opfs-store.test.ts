// The production SQLite Worker on OPFS in Chrome. The first part drives its protocol: open, claim,
// statements, errcodes, waits, refusals, failed installs and the fatal rule. The second is the engine
// contract with its statements in that Worker: the host runs here in Node, over a `DatabasePort` whose
// every statement crosses to the Worker, as the service process's transport does. The browser host
// describes have browsers of their own, since one project's registry is the whole origin's. One opens a
// sqlite project, loses a host child, refuses a write, keeps a row acknowledged the moment before a
// reload, and answers each store its registry cannot open. The other changes a project's shape through
// authoring, each new server generation booted early (the first on the spare Worker) and adopted, undoes
// that, rebuilds a table, closes and reopens it after a reload. The last part, beside that journey, cuts
// the Worker inside real OPFS calls and closes and reloads its page. The first, second and last parts
// share one browser.
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

import {
  createWorkQueue,
  normalizeDatabaseVehicleFailure,
  type DatabaseResultExpectation,
  type DatabaseRowMode,
  type DriverResult,
  type NormalizedDatabaseParameter,
  type SerializedDatabaseSession,
  type SerializedDatabaseSource,
} from "@karst/os/database-source";
import {
  decodeSqliteWorkerFailure,
  type SqliteWorkerFailure,
  type SqliteWorkerMessage,
} from "@karst/os/sqlite-worker-protocol";
import {
  SQLITE_DATABASE_APPLICATION_ID,
  SQLITE_DATABASE_FORMAT,
} from "@karst/os/sqlite-connection";
import type { Frame, Page, Worker } from "playwright";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { projectShape } from "../../../db/src/shape/index.js";
import {
  encodeAtomicEnvelope,
  type AtomicEnvelopeCodec,
} from "../../../project-service/src/atomic-store.js";
import { createSerializedDatabasePort } from "../../../app-host/src/database-port.js";
import { createShapePhysicalDatabaseBinder } from "../../../app-host/src/physical-database.js";
import { sqlitePhysicalEngine } from "../../../app-host/src/physical-database-sqlite.js";
import { installSqlitePhysicalEngine } from "../../../app-host/src/physical-engine.js";
import { createShapeDatabaseTransactionBinding } from "../../../app-host/src/shape-database.js";
import { SQLITE_BOOT_DDL } from "../../../app-host/src/sqlite-boot-ddl.js";
import {
  checkAuthoredTransaction,
  checkCollectionContract,
  checkEngineParity,
  checkHandlerTransactions,
  checkLargeIn,
  checkRetainedReferenceDelete,
  openCollectionContract,
  type CollectionContractHarness,
} from "../../../app-host/test/fixtures/collection-engine-contract.js";
import { checkPreviewTransaction } from "../../../app-host/test/fixtures/preview-transaction-contract.js";
import { runShapePhysicalDatabaseContract } from "../../../app-host/test/fixtures/shape-physical-database-contract.js";
import {
  createShapePreviewReadSet,
  SHAPE_PREVIEW_MAIN_READS,
} from "../../../app-host/test/fixtures/shape-preview-read-set.js";
import {
  useSqliteTestDatabaseOpener,
  type TestEngineDatabase,
} from "../../../app-host/test/fixtures/test-engine.js";
import { ensureImage } from "../../src/image.js";
import { bundleAgentDriver } from "../scripts/agent-driver-bundle.mjs";
import { harnessStarterConfiguration, openHarness, type Harness } from "../src/harness.js";
import {
  collectionSources,
  HOME_PAGE_PATH,
  largeRowSources,
  submitLargeRow,
} from "./collection-journey-fixture.js";
import { expected113 } from "./expected-headers.js";
import { packedImageFiles } from "./image-pack-fixture.js";
import {
  observeWork,
  runtimeProcessWorker,
  runtimeWorkers,
  workCounts,
} from "./journey-runtimes.js";
import type { RuntimeInspection } from "./runtime-inspection.js";
import { shownIn } from "./starter-page.js";

const STEP = "sqlite-opfs-store.js";
const PROJECT = "test-project";
const hex = () => randomUUID().replaceAll("-", "");
/** What each count grew by since `before`; unchanged counts are left out. */
const countDelta = (
  after: Record<string, number>,
  before: Record<string, number>,
): Record<string, number> =>
  Object.fromEntries(
    Object.entries(after)
      .map(([name, count]) => [name, count - (before[name] ?? 0)] as const)
      .filter(([, grown]) => grown !== 0),
  );
const newStore = () => `.karst-sqlite-${hex()}`;

let harness: Harness;
const step = <T>(input: Record<string, unknown>) => harness.run<T>(STEP, input);

beforeAll(async () => {
  harness = await openHarness({ expected: expected113, image: true });
}, 600_000);
afterAll(async () => {
  await harness?.close();
});

interface QueryOptions {
  readonly transaction?: string;
  readonly rowMode?: DatabaseRowMode;
  readonly expectation?: DatabaseResultExpectation;
}

type StepRunner = <T>(input: Record<string, unknown>) => Promise<T>;

/** One started Worker. Its failures reject as the service process's remote decodes them. */
class StoreWorker {
  constructor(
    readonly handle: number,
    readonly first: SqliteWorkerMessage,
    readonly identity: string,
    readonly run: StepRunner = step,
  ) {}

  async request<T = unknown>(message: Record<string, unknown>): Promise<T> {
    const reply = await this.run<
      | { readonly ok: true; readonly value?: T }
      | { readonly ok: false; readonly error: SqliteWorkerFailure; readonly fatal?: true }
    >({ action: "request", handle: this.handle, message });
    if (reply.ok) return reply.value as T;
    throw Object.assign(decodeSqliteWorkerFailure(reply.error), {
      wire: reply.error,
      fatal: reply.fatal === true,
    });
  }

  query(
    sql: string,
    params: readonly NormalizedDatabaseParameter[] = [],
    options: QueryOptions = {},
  ): Promise<DriverResult & { readonly rows: readonly any[] }> {
    return this.request({
      kind: "query",
      sql,
      params,
      rowMode: options.rowMode ?? "object",
      expectation: options.expectation ?? "rows",
      ...(options.transaction === undefined ? {} : { transaction: options.transaction }),
    });
  }

  begin(
    transaction: string,
    fields: { mode?: "write" | "snapshot" | "preview"; foreignKeys?: "checked-at-commit" } = {},
  ): Promise<unknown> {
    return this.request({ kind: "begin", transaction, mode: "write", ...fields });
  }

  commit(transaction: string): Promise<unknown> {
    return this.request({ kind: "commit", transaction });
  }

  rollback(transaction: string): Promise<unknown> {
    return this.request({ kind: "rollback", transaction });
  }

  events(): Promise<readonly SqliteWorkerMessage[]> {
    return this.run({ action: "events", handle: this.handle });
  }

  refusals(): Promise<readonly string[]> {
    return this.run({ action: "refusals", handle: this.handle });
  }

  arm(fault: Fault): Promise<unknown> {
    return this.run({ action: "arm", handle: this.handle, fault });
  }

  terminate(): Promise<unknown> {
    return this.run({ action: "terminate", handle: this.handle });
  }

  async close(): Promise<void> {
    await this.request({ kind: "close" });
    await this.terminate();
  }
}

/** A fault names any call of an `operation`, or one `stage` of a VFS path. */
interface Fault {
  readonly operation?: string;
  readonly stage?: string;
  readonly name?: string;
  readonly short?: boolean;
}

/** Which interposer starts around the Worker, `sqlite-fault-worker.js` or `sqlite-checkpoint-worker.js`. */
interface StartOptions {
  readonly faults?: true | { readonly rejectHandle: string; readonly rejectAfter?: string };
  readonly checkpoint?: true | Cut;
  readonly releaseHolderOnRefusal?: number;
  readonly run?: StepRunner;
}

const started: StoreWorker[] = [];

async function startWorker(
  message: Record<string, unknown>,
  { run = step, ...options }: StartOptions = {},
): Promise<StoreWorker> {
  const identity = hex();
  const { handle, first } = await run<{ handle: number; first: SqliteWorkerMessage }>({
    action: "start",
    ...options,
    start: { kind: "start", workerIdentity: identity, ...message },
  });
  const worker = new StoreWorker(handle, first, identity, run);
  // A Worker on another page goes with that page.
  if (run === step) started.push(worker);
  return worker;
}

const openFields = (storeName: string, fields: Record<string, unknown> = {}) => ({
  mode: "open",
  storeName,
  projectInstanceId: PROJECT,
  retained: false,
  ...fields,
});

async function openStore(
  storeName = newStore(),
  fields: Record<string, unknown> = {},
  options: StartOptions = {},
): Promise<StoreWorker> {
  const worker = await startWorker(openFields(storeName, fields), options);
  expect(worker.first).toEqual({ kind: "ready", workerIdentity: worker.identity });
  return worker;
}

async function refusal(worker: StoreWorker): Promise<SqliteWorkerMessage> {
  await worker.terminate();
  return worker.first;
}

const rejection = (attempt: Promise<unknown>): Promise<any> =>
  attempt.then(
    () => {
      throw new Error("expected a rejection");
    },
    (error: unknown) => error,
  );

/** Ends every started Worker; a no-op for one a case already ended. */
const terminateStarted = () => Promise.all(started.splice(0).map((worker) => worker.terminate()));

describe("the SQLite Worker", { timeout: 180_000 }, () => {
  // A concurrent case's Workers end in its describe's `afterAll`: its siblings are still running.
  afterEach(async ({ task }) => {
    if (task.concurrent !== true) await terminateStarted();
  });

  const table = async (worker: StoreWorker) => {
    const transaction = "ddl";
    await worker.begin(transaction);
    await worker.request({
      kind: "control",
      transaction,
      sql: `create table item (
        id integer primary key, name text unique, value, positive integer check (positive > 0),
        required text default 'x' not null, owner integer references item (id)
      )`,
    });
    await worker.commit(transaction);
  };

  it("opens, claims with its settings, and keeps a commit only its WAL holds past terminate", async () => {
    const storeName = newStore();
    const worker = await openStore(storeName, { bootDdl: "create table host_table (id integer)" });
    const pragma = async (name: string) =>
      Object.values((await worker.query(`select * from pragma_${name}`)).rows[0])[0];
    expect(await pragma("application_id")).toBe(SQLITE_DATABASE_APPLICATION_ID);
    expect(await pragma("user_version")).toBe(SQLITE_DATABASE_FORMAT);
    expect(await pragma("journal_mode")).toBe("wal");
    expect(await pragma("synchronous")).toBe(1);
    expect(await pragma("foreign_keys")).toBe(1);
    expect(
      (await worker.query(`select value from karst_control where key = 'project-instance'`)).rows,
    ).toEqual([{ value: PROJECT }]);
    expect((await worker.query("select * from host_table")).rows).toEqual([]);
    // A storage proof reads a pid's digits, and authored SQL reads this: never the frames' token.
    const [{ id: backend }] = (await worker.query("select karst_backend_pid() as id")).rows;
    expect(backend).toMatch(/^\d+$/u);
    expect(backend).not.toContain(worker.identity);
    // Only this Worker: the disabled VFSes start no proxy Workers.
    const workerUrls = harness.page.workers().map((row) => new URL(row.url()).pathname);
    expect(workerUrls.some((url) => url.endsWith("/providers/sqlite-worker.mjs"))).toBe(true);
    expect(workerUrls.filter((url) => !url.endsWith("/providers/sqlite-worker.mjs"))).toEqual([]);

    await table(worker);
    await worker.begin("t");
    await worker.query("insert into item (name) values ('committed')", [], { transaction: "t" });
    await worker.commit("t");
    await worker.terminate();
    // Below the checkpoint threshold only the WAL holds the commit, and the store has no journal.
    const files = await step<readonly { path: string; marker: boolean }[]>({
      action: "store-files",
      storeName,
      marker: "committed",
    });
    expect(files.filter(({ path }) => path !== "")).toEqual(
      expect.arrayContaining([
        { path: "/data.sqlite", marker: false },
        { path: "/data.sqlite-wal", marker: true },
      ]),
    );
    expect(files.filter(({ path }) => path !== "")).toHaveLength(2);

    const reopened = await openStore(storeName, { retained: true });
    expect((await reopened.query("select name from item")).rows).toEqual([{ name: "committed" }]);
    await reopened.close();
    // Close gave the store back: the next open needs no retry.
    expect(await step({ action: "lock-held", storeName })).toBe(false);
    await step({ action: "remove-store", storeName });
  });

  it("runs each statement shape", async () => {
    const worker = await openStore();
    await table(worker);
    const affected = { expectation: "affected-rows" } as const;
    expect(
      await worker.query("insert into item (name, value) values (?, ?)", ["a", null], affected),
    ).toEqual({ rows: [], affectedRows: 1 });
    expect(
      await worker.query(
        "insert into item (name, value) values ($1, $2) returning name, value",
        ["b", 7],
        affected,
      ),
    ).toEqual({ rows: [{ name: "b", value: 7 }], affectedRows: 1 });
    expect(
      await worker
        .query("select $1 as one, $1 as again, ? as next", [1], {})
        .catch((error) => error),
    ).toMatchObject({ kind: "statement-malformed" });
    expect((await worker.query("select $1 as one, $1 as again", ["x"])).rows).toEqual([
      { one: "x", again: "x" },
    ]);
    expect((await worker.query("select 1 as a, 'b' as b", [], { rowMode: "array" })).rows).toEqual([
      [1, "b"],
    ]);
    // A read moved no total, so `changes()` is not its count.
    expect(await worker.query("select name from item where name = 'a'", [], affected)).toEqual({
      rows: [{ name: "a" }],
      affectedRows: 0,
    });
    expect(await worker.query("update item set value = 9", [], affected)).toEqual({
      rows: [],
      affectedRows: 2,
    });

    const bytes = new Uint8Array([0, 1, 254, 255]);
    const [row] = (
      await worker.query(
        "select $1 as bytes, $2 as empty, typeof($2) as emptyType, $3 as flag, $4 as absent",
        [bytes, new Uint8Array(), true, null],
      )
    ).rows;
    expect(new Uint8Array(row.bytes)).toEqual(bytes);
    expect(new Uint8Array(row.empty).length).toBe(0);
    expect(row).toMatchObject({ emptyType: "blob", flag: 1, absent: null });

    // `bigint` binds, and a result past 2^53 is refused rather than handed over as a `bigint`.
    const big = 2n ** 60n;
    expect((await worker.query("select cast($1 as text) as text", [big])).rows).toEqual([
      { text: String(big) },
    ]);
    const past = await rejection(worker.query("select $1 as value", [big]));
    expect(past.wire.errcode).toBeUndefined();
    expect(past.wire.refusal).toBeUndefined();

    for (const [sql, kind] of [
      ["select 1; select 2", "statement-malformed"],
      ["select 1 as one; -- trailing\n select 2", "statement-malformed"],
      ["pragma foreign_keys=off", "statement-malformed"],
      ["attach ':memory:' as other", "statement-malformed"],
      ["begin", "transaction-control"],
      ["commit", "transaction-control"],
      ["select 1 as a\0, 2 as b", "statement-malformed"],
      ["-- nothing", "statement-malformed"],
    ] as const) {
      expect(await rejection(worker.query(sql)), sql).toMatchObject({ kind });
    }
    expect(await rejection(worker.query("select ?, ?", [1]))).toMatchObject({
      kind: "statement-malformed",
    });
    // Still one working connection after every refusal.
    expect((await worker.query("select count(*) as n from item")).rows).toEqual([{ n: 2 }]);
  });

  it("binds a number as REAL and a bigint as INTEGER, as node:sqlite does", async () => {
    const worker = await openStore();
    await table(worker);
    const native = new DatabaseSync(":memory:");
    native.exec("create table item (id integer primary key, real_column real)");
    await worker.query("create table reals (id integer primary key, real_column real)");
    for (const value of [1e21, 2 ** 63, 2 ** 53, -(2 ** 63), 1.5, Number.MAX_VALUE, 2 ** 60]) {
      const question = "select typeof($1) as kind, $1 as value";
      expect((await worker.query(question, [value])).rows, String(value)).toEqual([
        { ...native.prepare(question).get({ $1: value }) },
      ]);
      await worker.query("insert into reals (real_column) values ($1)", [value]);
      native.prepare("insert into item (real_column) values ($1)").run({ $1: value });
    }
    expect((await worker.query("select real_column from reals order by id")).rows).toEqual(
      native
        .prepare("select real_column from item order by id")
        .all()
        .map((row) => ({ ...row })),
    );
    native.close();
    // The core turns a safe integer into a bigint, so it stores as an integer.
    expect((await worker.query("select typeof($1) as kind, $1 as value", [42])).rows).toEqual([
      { kind: "integer", value: 42 },
    ]);
  });

  it("reports SQLite's extended codes on the wire, and keeps the transaction", async () => {
    const worker = await openStore();
    await table(worker);
    await worker.query("insert into item (id, name, positive) values (1, 'a', 1)");
    for (const [sql, errcode] of [
      ["insert into item (name) values ('a')", 2067],
      ["insert into item (id) values (1)", 1555],
      ["insert into item (positive) values (0)", 275],
      ["insert into item (required) values (null)", 1299],
      ["insert into item (owner) values (99)", 787],
      ["select * from no_such_table", 1],
    ] as const) {
      expect((await rejection(worker.query(sql))).wire, sql).toMatchObject({ errcode });
    }
    await worker.begin("t");
    const inside = { transaction: "t" };
    expect(
      (await rejection(worker.query("insert into item (name) values ('a')", [], inside))).wire,
    ).toMatchObject({ errcode: 2067 });
    await worker.query("insert into item (name) values ('kept')", [], inside);
    await worker.commit("t");
    expect((await worker.query("select count(*) as n from item")).rows).toEqual([{ n: 2 }]);
  });

  it("ends a transaction whose result the driver refused, with nothing committed", async () => {
    const worker = await openStore();
    await table(worker);
    await worker.begin("t");
    const inside = { transaction: "t" };
    const big = 2n ** 60n;
    const first = await rejection(
      worker.query("insert into item (value) values ($1) returning value", [big], inside),
    );
    expect(first.wire.errcode).toBeUndefined();
    const next = await rejection(
      worker.query("insert into item (name) values ('after')", [], inside),
    );
    expect(next.message).toBe(first.message);
    expect((await rejection(worker.commit("t"))).message).toBe(first.message);
    expect((await worker.query("select count(*) as n from item")).rows).toEqual([{ n: 0 }]);
  });

  it("holds the write lock, foreign keys and read-only snapshots through its core", async () => {
    const worker = await openStore();
    await table(worker);
    const lock = (transaction?: string) =>
      worker
        .query("select karst_write_transaction() as lock", [], {
          ...(transaction === undefined ? {} : { transaction }),
        })
        .then(({ rows }) => rows[0].lock);
    expect(await lock()).toBeNull();
    await worker.begin("w");
    expect(await lock("w")).toEqual(expect.any(String));
    await worker.query("insert into item (name) values ('gone')", [], { transaction: "w" });
    await worker.request({ kind: "control", transaction: "w", sql: "savepoint inner_point" });
    await worker.query("insert into item (name) values ('also gone')", [], { transaction: "w" });
    await worker.request({
      kind: "control",
      transaction: "w",
      sql: "rollback to savepoint inner_point",
    });
    await worker.rollback("w");
    expect((await worker.query("select count(*) as n from item")).rows).toEqual([{ n: 0 }]);

    await worker.begin("s", { mode: "snapshot" });
    expect(await lock("s")).toBeNull();
    expect(
      (
        await rejection(
          worker.query("insert into item (name) values ('x')", [], { transaction: "s" }),
        )
      ).wire,
    ).toMatchObject({ errcode: 8 });
    await worker.commit("s");
    // `query_only` did not outlive the snapshot.
    await worker.query("insert into item (id, name) values (1, 'written')");

    await worker.begin("f", { foreignKeys: "checked-at-commit" });
    await worker.query("insert into item (owner) values (99)", [], { transaction: "f" });
    expect((await rejection(worker.commit("f"))).wire).toMatchObject({ errcode: 787 });
    expect((await worker.query("select count(*) as n from item")).rows).toEqual([{ n: 1 }]);
    // Foreign keys came back.
    expect(
      (await rejection(worker.query("insert into item (owner) values (99)"))).wire,
    ).toMatchObject({ errcode: 787 });
  });

  it("makes a read outside a held transaction wait, then see its result", async () => {
    const worker = await openStore();
    await table(worker);
    await worker.begin("t");
    await worker.query("insert into item (name) values ('held')", [], { transaction: "t" });
    let settled = false;
    const read = worker.query("select name from item").finally(() => {
      settled = true;
    });
    const next = worker.begin("t2");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(settled).toBe(false);
    await worker.commit("t");
    expect((await read).rows).toEqual([{ name: "held" }]);
    await next;
    await worker.rollback("t2");
  });

  it("keeps live statements bounded and none of them busy between uses", async () => {
    const worker = await openStore();
    await table(worker);
    const live = async () =>
      (await worker.query("select count(*) as live, sum(busy) as busy from sqlite_stmt"))
        .rows[0] as { live: number; busy: number };
    const baseline = await live();
    expect(baseline.busy).toBe(1);
    for (let index = 0; index < 100; index += 1) await worker.query("select 1 as same");
    expect((await live()).live).toBeLessThanOrEqual(baseline.live + 1);
    for (let index = 0; index < 400; index += 1) {
      await worker.query(`select ${index} as distinct_text`);
    }
    const after = await live();
    expect(after.live).toBeLessThanOrEqual(256 + 1);
    // The statement reading this is the only one stepping: nothing pins a read transaction.
    expect(after.busy).toBe(1);
    await rejection(worker.query("insert into item (id, positive) values (1, 0)"));
    expect((await live()).busy).toBe(1);
  });

  it("rolls a held transaction back on close, and refuses what arrives after", async () => {
    const storeName = newStore();
    const worker = await openStore(storeName);
    await table(worker);
    await worker.begin("t");
    await worker.query("insert into item (name) values ('gone')", [], { transaction: "t" });
    const replies = await step<
      readonly { readonly ok: boolean; readonly error?: SqliteWorkerFailure }[]
    >({
      action: "requests-together",
      handle: worker.handle,
      messages: [
        { kind: "close" },
        {
          kind: "query",
          sql: "select 1 as one",
          params: [],
          rowMode: "object",
          expectation: "rows",
        },
      ],
    });
    expect(replies[0]).toEqual({ id: expect.any(Number), ok: true });
    // No errcode, so a host reads it as the node:sqlite driver's closed connection: a vehicle fault.
    expect(replies[1]).toMatchObject({
      ok: false,
      error: { message: "the SQLite Worker is closed" },
    });
    expect(replies[1]!.error).not.toHaveProperty("errcode");
    expect(
      normalizeDatabaseVehicleFailure("sqlite", decodeSqliteWorkerFailure(replies[1]!.error!)),
    ).toEqual({ kind: "vehicle-fault", provider: "sqlite", operation: "statement" });
    await worker.terminate();
    const reopened = await openStore(storeName, { retained: true });
    expect((await reopened.query("select name from item")).rows).toEqual([]);
  });

  it("refuses a begin a close overtakes, so the close still ends", async () => {
    const storeName = newStore();
    const worker = await openStore(storeName);
    await table(worker);
    // Past the yield interval, so `BEGIN` yields and the close may arrive before it holds anything.
    // Whichever comes first, the begin ends (refused or rolled back) and the close answers: a close
    // that found nothing held used to leave the begin holding the queue, and the step timed out.
    await new Promise((resolve) => setTimeout(resolve, 50));
    const replies = await step<
      readonly { readonly ok: boolean; readonly error?: SqliteWorkerFailure }[]
    >({
      action: "requests-together",
      handle: worker.handle,
      messages: [{ kind: "begin", transaction: "t", mode: "write" }, { kind: "close" }],
    });
    if (!replies[0]!.ok) {
      expect(replies[0]!.error?.message).toBe("the SQLite Worker is closed");
    }
    expect(replies[1]).toEqual({ id: expect.any(Number), ok: true });
    await worker.terminate();
  });

  it("refuses work already queued behind a failed OPFS operation, so none of it commits", async () => {
    const storeName = newStore();
    const worker = await openStore(storeName, {}, { faults: true });
    await table(worker);
    await worker.query("insert into item (name) values ('committed')");
    await worker.begin("t");
    // A page cache this small spills the first insert's pages to the WAL before its COMMIT.
    await worker.request({ kind: "control", transaction: "t", sql: "pragma cache_size=2" });
    await worker.arm({ operation: "write", name: "InvalidStateError" });
    const insert = (name: string) => ({
      kind: "query",
      transaction: "t",
      sql: `with recursive n(i) as (select 1 union all select i + 1 from n where i < 2000)
        insert into item (name) select '${name}' || i from n`,
      params: [],
      rowMode: "object",
      expectation: "affected-rows",
    });
    const replies = await step<readonly { readonly ok: boolean; readonly fatal?: boolean }[]>({
      action: "requests-together",
      handle: worker.handle,
      messages: [insert("first"), insert("second"), { kind: "commit", transaction: "t" }],
    });
    for (const answer of replies) expect(answer).toMatchObject({ ok: false, fatal: true });
    await worker.terminate();
    const reopened = await openStore(storeName, { retained: true });
    expect((await reopened.query("select name from item")).rows).toEqual([{ name: "committed" }]);
    expect((await reopened.query("select * from pragma_integrity_check")).rows).toEqual([
      { integrity_check: "ok" },
    ]);
    await reopened.close();
  });

  it("refuses a file that is not this project's, and changes nothing in it", async () => {
    const storeName = newStore();
    const first = await openStore(storeName);
    await table(first);
    await first.query("insert into item (name) values ('kept')");
    await first.close();

    const other = await startWorker(
      openFields(storeName, { projectInstanceId: "another-project" }),
    );
    expect(await refusal(other)).toMatchObject({
      kind: "startup-error",
      error: { code: "KST_SQLITE_FILE_REFUSED", file: { reason: "other-project" } },
    });
    const owner = await openStore(storeName, { retained: true });
    expect((await owner.query("select name from item")).rows).toEqual([{ name: "kept" }]);
  });

  it("refuses a store the registry retains but that holds no file", async () => {
    const worker = await startWorker(openFields(newStore(), { retained: true }));
    expect(await refusal(worker)).toMatchObject({
      kind: "startup-error",
      error: { code: "KST_SQLITE_FILE_REFUSED", file: { reason: "absent", path: "/data.sqlite" } },
    });
  });

  it("refuses foreign and other-format files", async () => {
    for (const [statement, reason] of [
      ["pragma application_id=7", "foreign"],
      ["pragma user_version=9", "format"],
    ] as const) {
      const storeName = newStore();
      const first = await openStore(storeName);
      await first.begin("t");
      await first.request({ kind: "control", transaction: "t", sql: statement });
      await first.commit("t");
      await first.close();
      const refused = await startWorker(openFields(storeName));
      expect(await refusal(refused), reason).toMatchObject({
        error: { code: "KST_SQLITE_FILE_REFUSED", file: { reason } },
      });
    }
  });

  it("refuses a start message built for another protocol", async () => {
    const worker = await startWorker({ mode: "open", storeName: "opfs-ahp://.karst-pglite-0" });
    expect(worker.first).toMatchObject({
      kind: "startup-error",
      error: { code: "KST_RUNTIME_OPERATION_FAILED" },
    });
  });

  // Each of these waits seconds on a holder (the open's retries, or Chrome ending a Worker stuck in
  // a statement) on a store of its own, so they wait together.
  describe.concurrent("waiting on a holder", () => {
    afterAll(terminateStarted);

    it("refuses a held store after its retries, and opens once the holder goes", async ({
      expect,
    }) => {
      const storeName = newStore();
      const holder = await openStore(storeName);
      const before = performance.now();
      const refused = await startWorker(openFields(storeName));
      expect(performance.now() - before).toBeGreaterThanOrEqual(25 * 200);
      expect(await refusal(refused)).toEqual({
        kind: "startup-error",
        error: { code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED", message: expect.any(String) },
      });
      const waiting = openStore(storeName);
      await holder.terminate();
      await (await waiting).close();
    });

    it("opens at once after terminating a Worker inside a long statement", async ({ expect }) => {
      const storeName = newStore();
      const stuck = await openStore(storeName);
      await table(stuck);
      await stuck.query("insert into item (name) values ('committed')");
      void stuck
        .query(
          "with recursive c(x) as (select 1 union all select x + 1 from c where x < 100000000000) select count(*) from c",
        )
        .catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await stuck.terminate();
      // Chrome holds the lock 2 s more; the Worker's own retries wait that out.
      expect(await step({ action: "lock-held", storeName })).toBe(true);
      const reopened = await openStore(storeName, { retained: true });
      expect((await reopened.query("select name from item")).rows).toEqual([{ name: "committed" }]);
      await reopened.close();
    });

    it("refuses a store whose handles another context holds under a free lock, and opens once it goes", async ({
      expect,
    }) => {
      const storeName = newStore();
      const first = await openStore(storeName);
      await table(first);
      await first.query("insert into item (name) values ('kept')");
      await first.close();
      const { holder } = await step<{ holder: number }>({
        action: "hold",
        storeName,
        path: "/data.sqlite",
      });
      // The lock is free, so what refuses below can only be the files.
      expect(await step({ action: "lock-held", storeName })).toBe(false);

      const refused = await startWorker(openFields(storeName, { retained: true }), {
        faults: true,
      });
      expect(await refused.refusals()).toEqual(Array(26).fill("NoModificationAllowedError"));
      expect(await refusal(refused)).toEqual({
        kind: "startup-error",
        error: {
          code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
          message: expect.stringContaining("OPFS store is held"),
        },
      });

      // The holder goes only after this Worker's first refusal, so only a retry can open the store.
      const retried = await openStore(
        storeName,
        { retained: true },
        { faults: true, releaseHolderOnRefusal: holder },
      );
      expect((await retried.refusals())[0]).toBe("NoModificationAllowedError");
      expect((await retried.query("select name from item")).rows).toEqual([{ name: "kept" }]);
    });
  });

  it("keeps the store through a failed install, and answers with the failure", async () => {
    const storeName = newStore();
    const first = await openStore(storeName);
    await table(first);
    await first.query("insert into item (name) values ('kept')");
    await first.close();
    const before = await step<readonly unknown[]>({ action: "store-files", storeName });

    const failed = await startWorker(openFields(storeName, { retained: true }), {
      faults: { rejectHandle: "InvalidStateError" },
    });
    // `remoteError` reads `storage` and the name as KST_RUNTIME_OPERATION_FAILED.
    expect(await refusal(failed)).toMatchObject({
      kind: "startup-error",
      storage: true,
      error: { name: "InvalidStateError" },
    });
    expect(await step({ action: "store-files", storeName })).toEqual(before);

    const reopened = await openStore(storeName, { retained: true });
    expect((await reopened.query("select name from item")).rows).toEqual([{ name: "kept" }]);
  });

  it("recovers on the next boot from a first install that failed with one pool slot", async () => {
    const storeName = newStore();
    const failed = await startWorker(openFields(storeName), {
      faults: { rejectHandle: "InvalidStateError" },
    });
    expect(await refusal(failed)).toMatchObject({
      kind: "startup-error",
      storage: true,
      error: { name: "InvalidStateError" },
    });
    // A pool of one holds the database and no WAL, so the write below needs the raised capacity.
    expect(await step({ action: "store-files", storeName })).toEqual([{ path: "", marker: false }]);

    const next = await openStore(storeName);
    await table(next);
    await next.begin("t");
    await next.query("insert into item (name) values ('kept')", [], { transaction: "t" });
    await next.commit("t");
    await next.close();
    expect(await step<readonly unknown[]>({ action: "store-files", storeName })).toHaveLength(8);
    const reopened = await openStore(storeName, { retained: true });
    expect((await reopened.query("select name from item")).rows).toEqual([{ name: "kept" }]);
  });

  const refused = { name: "InvalidStateError" };
  const quota = { name: "QuotaExceededError" };
  // Every frame of the commit is in the WAL before its commit frame, which is the commit point.
  describe.each([
    ["a refused WAL write", { stage: "wal:write", ...refused }, refused],
    ["a quota refused WAL write", { stage: "wal:write", ...quota }, quota],
    ["a short WAL write", { stage: "wal:write", short: true }, { name: "Error" }],
    ["a refused commit frame header", { stage: "wal:commit-header", ...refused }, refused],
    ["a refused commit frame page", { stage: "wal:commit-page", ...refused }, refused],
    ["a short commit frame page", { stage: "wal:commit-page", short: true }, { name: "Error" }],
  ] as const)("after %s", (_label, fault, wire) => {
    it("stops answering, leaves the commit gone, and the store open", async () => {
      const storeName = newStore();
      const worker = await openStore(storeName, {}, { faults: true });
      await table(worker);
      await worker.query("insert into item (name) values ('committed')");
      await worker.begin("t");
      await worker.query("insert into item (name) values ('unacknowledged')", [], {
        transaction: "t",
      });
      await worker.arm(fault);
      const commit = await rejection(worker.commit("t"));
      expect(commit).toMatchObject({ fatal: true, wire });
      expect(await worker.events()).toEqual([
        { kind: "storage-failed", error: expect.objectContaining(wire) },
      ]);
      expect(await rejection(worker.query("select 1 as one"))).toMatchObject({ fatal: true });
      expect(await rejection(worker.request({ kind: "close" }))).toMatchObject({ fatal: true });
      await worker.terminate();

      const reopened = await openStore(storeName, { retained: true });
      expect((await reopened.query("select name from item order by id")).rows).toEqual([
        { name: "committed" },
      ]);
      expect((await reopened.query("select * from pragma_integrity_check")).rows).toEqual([
        { integrity_check: "ok" },
      ]);
      await reopened.close();
    });
  });

  // A checkpoint runs after the commit was answered, so a failure in it keeps that commit. It reads
  // the WAL, where `xRead` catches, and sizes the database, where `xFileSize` calls `getSize` outside
  // any catch.
  describe.each([
    ["a refused size", { operation: "getSize", ...refused }],
    ["a refused WAL read", { stage: "wal:read", ...refused }],
    ["a refused WAL flush", { stage: "wal:flush", ...refused }],
    ["a refused database write", { stage: "database:write", ...refused }],
    ["a quota refused database write", { stage: "database:write", ...quota }],
    ["a refused database flush", { stage: "database:flush", ...refused }],
    ["a refused WAL truncate", { stage: "wal:truncate", ...refused }],
  ] as const)("after %s in a checkpoint", (_label, fault) => {
    it("stops answering and keeps the commit it followed", async () => {
      const storeName = newStore();
      const worker = await openStore(storeName, {}, { faults: true });
      // Nothing before the checkpoint writes the database or flushes and truncates the WAL.
      await worker.arm(fault);
      await seedProbe(worker, LARGE_PROBE_ROWS);
      await expect
        .poll(() => worker.events())
        .toEqual([
          { kind: "storage-failed", error: expect.objectContaining({ name: fault.name }) },
        ]);
      expect(await rejection(worker.query("select 1 as one"))).toMatchObject({ fatal: true });
      await worker.terminate();

      const reopened = await openStore(storeName, { retained: true });
      expect(await readProbe(reopened)).toEqual(SEEDED_LARGE);
      await reopened.close();
    });
  });

  describe.each([
    ["a wasm trap", { operation: "step", name: "RuntimeError" }, "RuntimeError"],
    ["a failure with no result code", { operation: "step", name: "Error" }, "Error"],
  ])("after %s on COMMIT", (_label, fault, name) => {
    it("stops answering and keeps the prior commit", async () => {
      const storeName = newStore();
      const worker = await openStore(storeName, {}, { faults: true });
      await table(worker);
      await worker.query("insert into item (name) values ('committed')");
      await worker.begin("t");
      await worker.query("insert into item (name) values ('unacknowledged')", [], {
        transaction: "t",
      });
      await worker.arm(fault);
      expect(await rejection(worker.commit("t"))).toMatchObject({ fatal: true, wire: { name } });
      expect(await worker.events()).toEqual([
        { kind: "storage-failed", error: expect.objectContaining({ name }) },
      ]);
      expect(await rejection(worker.query("select 1 as one"))).toMatchObject({ fatal: true });
      await worker.terminate();

      const reopened = await openStore(storeName, { retained: true });
      expect((await reopened.query("select name from item")).rows).toEqual([{ name: "committed" }]);
      await reopened.close();
    });
  });

  it("stops on a wasm trap in a statement", async () => {
    const worker = await openStore(newStore(), {}, { faults: true });
    await table(worker);
    await worker.arm({ operation: "step", name: "RuntimeError" });
    const failed = await rejection(worker.query("insert into item (name) values ('a')"));
    expect(failed).toMatchObject({ fatal: true, wire: { name: "RuntimeError" } });
    expect(await rejection(worker.query("select 1 as one"))).toMatchObject({ fatal: true });
  });
});

/** Where in one OPFS call a cut lands (`sqlite-checkpoint-worker.js`). */
interface Cut {
  readonly stage: string;
  readonly skip?: number;
  readonly position?: "before" | "partial" | "after";
}

/** About 80 WAL frames: below the checkpoint threshold. */
const PROBE_ROWS = 3_000;
/** About 810 WAL frames, so a checkpoint follows its commit. */
const LARGE_PROBE_ROWS = 30_000;
const SEEDED_LARGE = { total: LARGE_PROBE_ROWS, committed: LARGE_PROBE_ROWS, uncommitted: 0 };
const UNCOMMITTED = "uncommitted-";

const inside = (transaction: string, sql: string) => ({
  kind: "query",
  transaction,
  sql,
  params: [],
  rowMode: "object",
  expectation: "affected-rows",
});

/** Rows large enough that a small page cache spills the open transaction's pages to the WAL. */
async function seedProbe(worker: StoreWorker, rows = PROBE_ROWS): Promise<void> {
  await worker.begin("seed");
  await worker.request({
    kind: "control",
    transaction: "seed",
    sql: "create table probe (id integer primary key, note text not null)",
  });
  await worker.query(
    `with recursive n(i) as (select 1 union all select i + 1 from n where i < ${rows})
     insert into probe (id, note) select i, 'committed-' || printf('%0200d', i) from n`,
    [],
    { transaction: "seed", expectation: "affected-rows" },
  );
  await worker.commit("seed");
}

/** An open update of every row, then one more row, then its commit: what a cut lands inside. */
const OPEN_WRITE = [
  inside("t", `update probe set note = '${UNCOMMITTED}' || printf('%0200d', id)`),
  inside("t", `insert into probe (id, note) values (-1, '${UNCOMMITTED}')`),
  { kind: "commit", transaction: "t" },
];

/** One row, so its COMMIT writes each page once and the commit frame last. */
const SMALL_WRITE = OPEN_WRITE.slice(1);

async function beginOpenWrite(worker: StoreWorker): Promise<void> {
  await worker.begin("t");
  await worker.request({ kind: "control", transaction: "t", sql: "pragma cache_size=2" });
}

async function readProbe(worker: StoreWorker) {
  const [counts] = (
    await worker.query(
      `select count(*) as total, sum(note like 'committed-%') as committed,
       sum(note like '${UNCOMMITTED}%') as uncommitted from probe`,
    )
  ).rows;
  expect((await worker.query("select * from pragma_integrity_check")).rows).toEqual([
    { integrity_check: "ok" },
  ]);
  return counts;
}

const WHOLE_OR_GONE = {
  absent: { total: PROBE_ROWS, committed: PROBE_ROWS, uncommitted: 0 },
  applied: { total: PROBE_ROWS + 1, committed: 0, uncommitted: PROBE_ROWS + 1 },
  /** {@link SMALL_WRITE} applied. */
  added: { total: PROBE_ROWS + 1, committed: PROBE_ROWS, uncommitted: 1 },
};

interface StoreFile {
  readonly path: string;
  readonly marker: boolean;
}
const WAL = "/data.sqlite-wal";

/** Each logical file the store's slots hold, with whether its bytes hold `marker`. */
const storeFiles = (storeName: string, marker?: string) =>
  step<readonly StoreFile[]>({ action: "store-files", storeName, marker });

/**
 * The store after a crash: reopen, the transaction whole or gone, the next write landing, and no WAL
 * once it closes, since a close checkpoints and deletes it.
 */
async function expectRecovered(
  storeName: string,
  outcome: keyof typeof WHOLE_OR_GONE,
): Promise<void> {
  const reopened = await openStore(storeName, { retained: true });
  expect(await readProbe(reopened)).toEqual(WHOLE_OR_GONE[outcome]);
  await reopened.query("insert into probe (id, note) values (-2, 'committed-next')");
  await reopened.close();
  expect((await storeFiles(storeName)).map(({ path }) => path)).not.toContain(WAL);
  const again = await openStore(storeName, { retained: true });
  const { total } = await readProbe(again);
  expect(total).toBe(WHOLE_OR_GONE[outcome].total + 1);
  await again.close();
}

let workerStatements = 0;

/**
 * What the service process's remote presents, here across `page.evaluate`: a source whose every
 * statement executes in the Worker. Its queue keeps a port's work apart; the Worker has its own.
 */
function workerSource(worker: StoreWorker): SerializedDatabaseSource & { close(): Promise<void> } {
  let ordinal = 0;
  const counted = (
    sql: string,
    params: readonly NormalizedDatabaseParameter[],
    options: QueryOptions,
  ) => {
    workerStatements += 1;
    return worker.query(sql, params, options);
  };
  const session = (transaction: string): SerializedDatabaseSession => ({
    run: (sql, params, rowMode, expectation) =>
      counted(sql, params, { transaction, rowMode, expectation }),
    control: async (sql) => {
      await worker.request({ kind: "control", transaction, sql });
    },
  });
  const held = async <T>(
    fields: { mode: "write" | "snapshot"; foreignKeys?: "checked-at-commit" },
    callback: (session: SerializedDatabaseSession) => Promise<T>,
  ): Promise<T> => {
    const transaction = `t${++ordinal}`;
    await worker.begin(transaction, fields);
    let result: T;
    try {
      result = await callback(session(transaction));
    } catch (error) {
      await worker.rollback(transaction);
      throw error;
    }
    await worker.commit(transaction);
    return result;
  };
  return {
    provider: "sqlite",
    serialized: createWorkQueue(),
    run: (sql, params, rowMode, expectation) => counted(sql, params, { rowMode, expectation }),
    transaction: (callback, options) =>
      held(
        {
          mode: "write",
          ...(options?.foreignKeys === undefined ? {} : { foreignKeys: options.foreignKeys }),
        },
        callback,
      ),
    snapshot: (body) => held({ mode: "snapshot" }, body),
    // As the service process's frames do: read-only by a `control` statement, and always rolled back.
    preview: async (body) => {
      const transaction = `t${++ordinal}`;
      await worker.begin(transaction, { mode: "preview" });
      try {
        await body({
          ...session(transaction),
          readOnly: async () => {
            await worker.request({ kind: "control", transaction, sql: "PRAGMA query_only=ON" });
          },
        });
      } finally {
        await worker.rollback(transaction);
      }
    },
    close: () => worker.close(),
  };
}

async function openWorkerDatabase(options: {
  readonly hostTables?: boolean;
}): Promise<TestEngineDatabase> {
  installSqlitePhysicalEngine(sqlitePhysicalEngine);
  const storeName = newStore();
  const worker = await openStore(
    storeName,
    options.hostTables === true ? { bootDdl: SQLITE_BOOT_DDL } : {},
  );
  const source = workerSource(worker);
  const browser = { contextMode: "explicit-browser" } as const;
  return {
    engine: "sqlite",
    port: createSerializedDatabasePort(source, browser),
    hostPort: createSerializedDatabasePort(source, { hostWritten: true, ...browser }),
    query: async (sql, params = []) => {
      const { rows } = await worker.query(sql, params as NormalizedDatabaseParameter[]);
      return { rows: rows as readonly Record<string, unknown>[] };
    },
    exec: async (sql) => {
      await source.transaction((session) => session.control(sql));
    },
    close: async () => {
      await source.close();
      await step({ action: "remove-store", storeName });
    },
  };
}

describe("the engine contract through the Worker", { timeout: 300_000 }, () => {
  let contract: CollectionContractHarness | undefined;
  beforeAll(() => {
    useSqliteTestDatabaseOpener(openWorkerDatabase);
  });
  afterAll(() => {
    useSqliteTestDatabaseOpener(undefined);
  });
  afterEach(async () => {
    await contract?.close().catch(() => {});
    contract = undefined;
    started.length = 0;
  });

  it("answers ordinary collection work", async () => {
    const before = workerStatements;
    contract = await openCollectionContract("sqlite");
    await checkCollectionContract(contract);
    // The opener seam took: this work crossed to the Worker.
    expect(workerStatements).toBeGreaterThan(before);
  });

  it("answers what engines differ on the same", async () => {
    contract = await openCollectionContract("sqlite");
    await checkEngineParity(contract);
  });

  it("reads temporary views in a preview, refuses its writes, and rolls back on every path", async () => {
    const database = await openWorkerDatabase({});
    try {
      await checkPreviewTransaction(database);
    } finally {
      await database.close();
    }
  });

  it("refuses a delete a retained reference still needs", () =>
    checkRetainedReferenceDelete("sqlite"));

  // Activation, each preview and each saved read run in the Worker: the WASM SQLite's binding of a
  // number and the view literals' printing meet there. Main reads with access off and the Task read
  // rule; Ticket's renames and the row rules follow from main's saved shape.
  it("reads every server preview read equal to the read after the save, and leaves no temporary object", async () => {
    const database = await openWorkerDatabase({ hostTables: true });
    try {
      const readSet = createShapePreviewReadSet(database);
      expect(await readSet.main(["off", "task-rule"])).toMatchObject({
        reads: 2 * SHAPE_PREVIEW_MAIN_READS.length,
        views: 4,
      });
      expect(await readSet.renameOntoDropped()).toMatchObject({ reads: 4, views: 1 });
      expect(await readSet.caseOnlyRename()).toMatchObject({ reads: 2, views: 1 });
      // Each answered row rule kind, previewed as views and then saved.
      expect((await readSet.rowRules()).map((report) => report.views)).toEqual([
        1, 1, 1, 1, 1, 1, 1, 1, 1,
      ]);
      // Each step ended with a statement through the port; the Worker answers one directly too.
      expect((await database.query("select 1 as one")).rows).toEqual([{ one: 1 }]);
    } finally {
      await database.close();
    }
  }, 900_000);

  it("runs an authored transaction in a server function", async () => {
    contract = await openCollectionContract("sqlite");
    await checkAuthoredTransaction(contract);
  });

  it("runs an authored transaction in an HTTP handler of either mode", () =>
    checkHandlerTransactions("sqlite"));

  it.each([1_100, 5_000])("reads a large in of %i values", async (size) => {
    contract = await openCollectionContract("sqlite");
    await checkLargeIn(contract, size);
  });

  it("refuses native SQL in the host's Worker", async () => {
    contract = await openCollectionContract("sqlite");
    expect(await contract.call("nativeRead", false)).toMatchObject({
      code: "KST_DRIZZLE_ON_SQLITE_AT_RUNTIME",
    });
  });

  it("sorts by a reference target's title", async () => {
    contract = await openCollectionContract("sqlite");
    await contract.call("seedRows");
    const rows = await contract.call("labelledSort");
    expect(rows.map((row: { title: string }) => row.title)).toEqual(["C", "D", "A", "B"]);
  });

  it("refuses a dialect that differs from the engine", async () => {
    contract = await openCollectionContract("sqlite", { databaseEngine: "postgres" });
    expect(await contract.call("jsonRead", false)).toMatchObject({
      code: "KST_DATABASE_EXECUTION_FAILED",
      repair: { params: { reason: "collection-dialect-mismatch" } },
    });
  });

  it("refuses the authored drizzle export through a namespace, while collections work", async () => {
    contract = await openCollectionContract("sqlite", {
      source: `"use server";\nimport * as db from "karst/db";\nimport { collection } from "karst/db";
const Items = collection("items", { title: { type: "text", required: true } });
export async function viaNamespace() {
  return db.drizzle.select();
}
export async function collectionsStillWork() {
  await db.create({ collection: "items", data: { title: "kept" } });
  return (await db.find({ collection: "items", select: { title: true } })).map((row) => row.title);
}\n`,
    });
    expect(await contract.call("viaNamespace", false)).toMatchObject({
      code: "KST_DRIZZLE_ON_SQLITE_AT_RUNTIME",
    });
    expect(await contract.call("collectionsStillWork")).toEqual(["kept"]);
  });

  it("refuses the authored drizzle export on a project with no collection", async () => {
    contract = await openCollectionContract("sqlite", {
      source: `"use server";\nimport * as db from "karst/db";\nexport async function viaNamespace() { return db.drizzle.select(); }\n`,
    });
    expect(await contract.call("viaNamespace", false)).toMatchObject({
      code: "KST_DRIZZLE_ON_SQLITE_AT_RUNTIME",
    });
  });

  let shapeDatabase: Promise<TestEngineDatabase> | undefined;
  const shapeFixture = () =>
    (shapeDatabase ??= (async () => {
      const database = await openWorkerDatabase({ hostTables: true });
      await createShapeDatabaseTransactionBinding(database.port, projectShape([])).bootstrap();
      return database;
    })());
  afterAll(async () => {
    await (await shapeDatabase)?.close();
  });

  runShapePhysicalDatabaseContract("the SQLite physical shape binder", async () => {
    const database = await shapeFixture();
    return {
      port: database.port,
      binder: createShapePhysicalDatabaseBinder(projectShape([]), async () => {}),
      entity: `SqliteShape${hex()}`,
      transactionKind: "sqlite-seq",
      readRegistry: async (name) =>
        (
          await database.query(
            `select "entity", "contentId" from karst_shape_registry where "entity"=$1`,
            [name],
          )
        ).rows,
    };
  });
});

/** Its server function logs once its request's transaction holds a write, then never answers. */
const HELD_LOG = "karst-transaction-held";
const hostSources = largeRowSources.map((file) =>
  file.path === "src/todos.ts"
    ? {
        ...file,
        source: `${file.source}
export async function holdOpen(title: string): Promise<void> {
  "use server";
  await create({ collection: "todo", data: { title } });
  console.log(${JSON.stringify(HELD_LOG)});
  await new Promise(() => {});
}
`,
      }
    : file.path === HOME_PAGE_PATH
      ? {
          ...file,
          source: file.source
            .replace(
              `import { addLargeTodo, addTodo, listTodos }`,
              `import { addLargeTodo, addTodo, holdOpen, listTodos }`,
            )
            .replace(`<button id="add"`, `<button id="add" data-title={title()}`)
            .replace(
              `<p id="status">`,
              `<button id="hold" onClick={() => void holdOpen(title()).catch(() => undefined)}>Hold</button>\n    <p id="status">`,
            ),
        }
      : file,
);

/** Runs in the module executor, where a server function logs: shows this test the line above. */
const WATCH_HELD_LOG = `(() => {
  const log = console.log;
  console.log = function (...args) {
    if (args[0] === ${JSON.stringify(HELD_LOG)}) globalThis.karstHeld = true;
    return log.apply(this, args);
  };
})()`;

/** Set by the case that wants it: this store Worker's next OPFS write is refused for quota. */
const REFUSE_ARMED_WRITE = `(() => {
  const prototype = FileSystemSyncAccessHandle.prototype;
  const write = prototype.write;
  prototype.write = function (...args) {
    if (globalThis.karstRefuseWrite !== true) return write.apply(this, args);
    globalThis.karstRefuseWrite = false;
    throw new DOMException("injected quota refusal", "QuotaExceededError");
  };
})()`;

const STORE_WORKER = "/providers/sqlite-worker.mjs";
const REGISTRY = "karst_browser_sqlite_registry_v1";
interface RegistryRecord {
  readonly projectInstanceId: string;
  readonly storeName: string;
}
/** The infrastructure's own record format: the test rewrites what the service later reads. */
const REGISTRY_CODEC: AtomicEnvelopeCodec<RegistryRecord> = {
  format: 1,
  kind: "browser-project-sqlite-registry",
  maxBytes: 4_000,
  own: (value) => value as RegistryRecord,
};
interface Killable {
  readonly process: { exit(code: number): never };
}

/**
 * A browser of its own, since one project's registry is the whole origin's: the project a describe
 * builds up there is the only one its cases may meet. Its page is a sandbox that boots a sqlite
 * project through `phase-c-c4-edit.js`, and an application stopped after each case.
 */
/** `serverExecutor` pins `execution.defaultExecutor`'s server host; absent, the project takes the default. */
function useBrowserHost(serverExecutor?: "esm") {
  let own: Harness;
  let page: Page;
  let frame: Frame;
  let image: Awaited<ReturnType<typeof ensureImage>>;
  let workspaceFiles: Readonly<Record<string, string>>;
  let driver: string;
  let running = false;

  async function sandbox(): Promise<Frame> {
    const handle = await page.waitForSelector("iframe#sandbox");
    // Sized so the project's Helm panel leaves room for the application.
    await handle.evaluate((element) => {
      element.style.width = "1000px";
      element.style.height = "680px";
    });
    const found = await handle.contentFrame();
    if (!found) throw new Error("sandbox iframe is unavailable");
    await found.waitForSelector("html[data-discovery-ready=true]", { state: "attached" });
    return found;
  }

  beforeAll(async () => {
    image = await ensureImage();
    const packed = await packedImageFiles(image.dir, image.boot);
    for (const path of [
      "providers/sqlite-worker.mjs",
      "module-runtime/explicit-browser/worker/__karst/collection-dialect-sqlite.js",
    ])
      expect(packed.has(path), path).toBe(true);
    // The starter's routing names the route directory, so `src/routes/api/*.ts` are HTTP entries.
    const configuration = await harnessStarterConfiguration(image);
    workspaceFiles = {
      "karst.config.json": `${JSON.stringify(
        {
          ...configuration,
          data: { ...(configuration.data as object), database: { kind: "sqlite" } },
          ...(serverExecutor === undefined
            ? {}
            : {
                execution: {
                  ...(configuration.execution as object | undefined),
                  defaultExecutor: { client: "interpreter", server: serverExecutor },
                },
              }),
        },
        null,
        2,
      )}\n`,
    };
    driver = await bundleAgentDriver();
    own = await openHarness({ expected: expected113, image: true });
    page = own.page;
    frame = await sandbox();
  }, 600_000);
  afterEach(async () => {
    if (running) await edit({ action: "stop" }).catch(() => undefined);
    running = false;
  });
  afterAll(async () => {
    await own?.close();
  });

  const inFrame = <T>(name: string, input: unknown) =>
    frame.evaluate(
      ([module, args]) =>
        (
          window as unknown as {
            discovery: { run(name: string, input: unknown): Promise<T> };
          }
        ).discovery.run(module, args),
      [name, input] as const,
    );
  const edit = <T>(input: unknown) => inFrame<T>("phase-c-c4-edit.js", input);
  const preview = () => page.frameLocator("#sandbox").frameLocator("#karst-c4-preview");
  /** Starts the project's service, which the next `afterEach` stops. */
  const boot = async (withDriver: boolean): Promise<void> => {
    await edit({
      action: "start",
      imageVersion: image.boot.version,
      previewOrigin: own.origins.preview,
      workspaceFiles,
      ...(withDriver ? { driver } : {}),
    });
    running = true;
  };

  return {
    get page() {
      return page;
    },
    get previewOrigin() {
      return own.origins.preview;
    },
    inFrame,
    edit,
    boot,
    preview,
    /** Boots the project and waits for `heading` in its application (null: the starter's page). */
    async start(heading: string | null, withDriver = false): Promise<void> {
      await boot(withDriver);
      await shownIn(preview(), heading).waitFor({ state: "visible", timeout: 180_000 });
    },
    async stop(): Promise<void> {
      expect(await edit({ action: "stop" })).toEqual({ stopped: true });
      running = false;
    },
    /** `/workspace` is memory, so the next boot mints a new project id; the sandbox page is rebuilt. */
    async reload(): Promise<void> {
      await page.reload();
      frame = await sandbox();
    },
    /** The store's directories at the OPFS root, and the registry's databases: both outlive a reload. */
    stores: () =>
      frame.evaluate(async () => {
        const names: string[] = [];
        const root = (await navigator.storage.getDirectory()) as unknown as {
          keys(): AsyncIterable<string>;
        };
        for await (const name of root.keys()) names.push(name);
        return {
          opfs: names.filter((name) => name.startsWith(".karst-sqlite-")),
          pglite: names.filter((name) => name.startsWith(".karst-pglite-")),
          registries: (await indexedDB.databases())
            .map(({ name }) => name ?? "")
            .filter((name) => name.includes("browser_sqlite_registry")),
        };
      }),
  };
}

describe("a browser host on a sqlite project", { timeout: 900_000 }, () => {
  // Shared by these cases, each of which boots the project they built up: a Worker's cases leave
  // stores this origin must not hold.
  const browser = useBrowserHost();
  const { inFrame, edit, boot, preview, start, stop } = browser;
  const rows = () =>
    preview()
      .locator("#todos li")
      .allInnerTexts()
      .then((titles) => [...titles].sort());
  // A dispatched click: Helm may cover the application at any moment of a boot, and it is not under test.
  const press = (id: string) => preview().locator(id).dispatchEvent("click");
  /**
   * Types `title`, submits it and answers the status, all inside one document. A lost host child's
   * successor reloads the page without state (KST_CLIENT_REVISION_DELIVERY_REFUSED): with the typing and the click as separate
   * driver steps, the click could land in the new document and commit an empty title. The click
   * waits until the application's own state holds the title, so a document still hydrating is
   * typed into again. A reload rejects this evaluation.
   */
  const add = (title: string): Promise<string | null> =>
    preview()
      .locator("#add")
      .evaluate(async (button: HTMLElement, typed) => {
        const input = document.querySelector<HTMLInputElement>("#title")!;
        const status = document.querySelector("#status")!;
        const deadline = Date.now() + 90_000;
        const pause = async (): Promise<void> => {
          if (Date.now() > deadline) throw new Error(`no answer: ${status.textContent}`);
          await new Promise((resolve) => setTimeout(resolve, 20));
        };
        while (button.dataset.title !== typed) {
          input.value = typed;
          input.dispatchEvent(new Event("input", { bubbles: true }));
          await pause();
        }
        button.click();
        do await pause();
        while (status.textContent === "idle" || status.textContent === "submitting");
        return status.textContent;
      }, title);
  const stores = browser.stores;
  /** Helm's project status (`/__karst/project/status`), read from the application's document. */
  const projectStatus = () =>
    preview()
      .locator("html")
      .evaluate(async () => {
        const response = await fetch("/__karst/project/status", {
          headers: {
            "x-karst-project-client":
              document.documentElement.getAttribute("data-project-client") ?? "",
          },
          cache: "no-store",
        });
        return response.json() as Promise<unknown>;
      });

  const first = `row-${hex()}`;

  it("opens, commits a row, closes, and reopens the row after a reload", async () => {
    await start(null, true);
    // An untouched starter's first start creates no app database (D15's fresh check).
    expect(await stores()).toMatchObject({ opfs: [], pglite: [] });
    expect(await projectStatus()).toMatchObject({
      revision: 3,
      appDatabase: false,
      envKeys: 0,
      conversations: "none",
    });
    const written = await edit<{ outcome: string }>({ action: "write", files: hostSources });
    expect(written.outcome, JSON.stringify(written)).toBe("accepted");
    await preview()
      .getByText("Todos", { exact: true })
      .waitFor({ state: "visible", timeout: 180_000 });
    expect(await add(first)).toBe("committed");
    await preview()
      .locator("#todos li", { hasText: first })
      .waitFor({ state: "visible", timeout: 90_000 });

    const opened = await stores();
    expect(opened.opfs).toHaveLength(1);
    expect(opened.registries).toHaveLength(1);
    expect(opened.pglite).toEqual([]);
    expect(await projectStatus()).toMatchObject({
      revision: 3,
      appDatabase: true,
      envKeys: 0,
      conversations: "none",
    });

    await stop();
    // `/workspace` is memory, so the second boot mints a new project id. The store's comes from the
    // registry, or this boot refuses the store's own file as `other-project`.
    await browser.reload();
    await start("Todos");
    await preview()
      .locator("#todos li", { hasText: first })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await rows()).toEqual([first]);
    expect(await stores()).toEqual(opened);
    await stop();
  });

  /** The Worker whose process runs `script`. A busy Worker never answers and a dead one rejects. */
  const processWorker = async (script: string): Promise<Worker> => {
    const workers = runtimeWorkers(browser.page.workers());
    const roles = await Promise.all(
      workers.map((worker) =>
        Promise.race([
          worker
            .evaluate(
              () => (globalThis as { process?: { argv?: string[] } }).process?.argv?.[1] ?? "",
            )
            .catch(() => ""),
          new Promise<string>((resolve) => setTimeout(() => resolve(""), 3000)),
        ]),
      ),
    );
    const found = workers[roles.findIndex((role) => role.includes(script))];
    if (found === undefined) throw new Error(`no process runs ${script}: ${roles.join(", ")}`);
    return found;
  };

  it("drops a killed host child's open transaction, and the next write lands", async () => {
    await start("Todos");
    await preview()
      .locator("#todos li", { hasText: first })
      .waitFor({ state: "visible", timeout: 90_000 });
    const host = await processWorker("project-service-host-child");
    const executor = await processWorker("/module-executor/");
    await executor.evaluate(WATCH_HELD_LOG);

    const held = `held-${hex()}`;
    await preview().locator("#title").fill(held);
    await press("#hold");
    await expect
      .poll(
        () => executor.evaluate(() => (globalThis as { karstHeld?: boolean }).karstHeld === true),
        { timeout: 60_000, interval: 100 },
      )
      .toBe(true);

    // In a timer, so the evaluation answers before the Worker goes.
    await host
      .evaluate(() => {
        setTimeout(() => (globalThis as unknown as Killable).process.exit(1), 0);
      })
      .catch(() => undefined);
    await expect.poll(() => browser.page.workers().includes(host), { timeout: 30_000 }).toBe(false);

    // The write right after the kill may reach the dead child. The refusal says so with its code.
    // A reload rejects an attempt whose outcome stays unknown, so any attempt may have landed.
    const attempts: string[] = [];
    let next = "";
    await expect
      .poll(
        async () => {
          next = `next-${hex()}`;
          attempts.push(next);
          const answered = await add(next);
          if (answered !== "committed") expect(answered).toMatch(/^KST_[A-Z0-9_]+/u);
          return answered;
        },
        { timeout: 180_000, interval: 1000 },
      )
      .toBe("committed");
    // The page's list has its own recovery, so its answer waits for the file's: a commit acknowledged
    // and not stored must read as that, not as a stale list.
    const listed = await preview()
      .locator("#todos li", { hasText: next })
      .waitFor({ state: "visible", timeout: 90_000 })
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    await stop();
    const stored = await storedTitles();
    expect(stored).toContain(next);
    // Holds no `held`, as no attempt is that title, and no row this case did not ask for.
    expect(stored.filter((title) => !attempts.includes(title))).toEqual([first]);
    if (listed !== undefined) throw listed;
  });

  it("refuses a write the browser's quota refuses, and keeps the prior commit", async () => {
    const inject = (worker: Worker) => {
      if (worker.url().endsWith(STORE_WORKER)) {
        worker.evaluate(REFUSE_ARMED_WRITE).catch(() => undefined);
      }
    };
    browser.page.on("worker", inject);
    await start("Todos");
    await preview()
      .locator("#todos li", { hasText: first })
      .waitFor({ state: "visible", timeout: 90_000 });
    const before = await rows();
    const store = browser.page.workers().find((worker) => worker.url().endsWith(STORE_WORKER));
    await store!.evaluate(() => {
      (globalThis as { karstRefuseWrite?: boolean }).karstRefuseWrite = true;
    });
    // A server function's caller reads the store's own refusal, which names the engine.
    expect(await add(`refused-${hex()}`)).toMatch(
      /^KST_BROWSER_STORAGE_QUOTA_EXCEEDED.*browser-sqlite/u,
    );
    expect(await rows()).toEqual(before);
    await stop();
    browser.page.off("worker", inject);

    await start("Todos");
    await preview()
      .locator("#todos li", { hasText: first })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await rows()).toEqual(before);
    await stop();
  });

  /** A boot on what the registry names: the service stays up and the application does not start. */
  const refusedBoot = async (): Promise<unknown> => {
    await boot(false);
    let found: unknown;
    await expect
      .poll(
        async () => {
          const answer = await edit<RuntimeInspection>({ action: "inspect" });
          if (!answer.ok || answer.service !== "running") return false;
          found = answer.status.diagnostics.find(({ code }) => code === "KST_SQLITE_FILE_REFUSED")
            ?.repair?.params;
          return found !== undefined;
        },
        { timeout: 60_000, interval: 250 },
      )
      .toBe(true);
    await stop();
    return found;
  };
  const registryRecord = async () => {
    const { key, text } = await inFrame<{ key: string; text: string }>(STEP, {
      action: "registry-read",
      name: REGISTRY,
    });
    return { key, text, record: (JSON.parse(text) as { payload: RegistryRecord }).payload };
  };
  const writeRegistry = (key: string, text: string) =>
    inFrame(STEP, { action: "registry-write", name: REGISTRY, key, text });
  /** Reads the store's file through a Worker of its own, once no service holds it. */
  const readStore = async <T>(read: (owner: StoreWorker) => Promise<T>): Promise<T> => {
    const { record } = await registryRecord();
    const owner = await openStore(
      record.storeName,
      { projectInstanceId: record.projectInstanceId, retained: true },
      { run: (input) => inFrame(STEP, input) },
    );
    const answer = await read(owner);
    await owner.close();
    return answer;
  };
  /** The todo titles in the store's file. */
  const storedTitles = (): Promise<string[]> =>
    readStore(async (owner) => {
      const { rows: stored } = await owner.query("select title from todo");
      return (stored as readonly { title: string }[]).map(({ title }) => title);
    });

  it("keeps a 1 MB row acknowledged the moment before a reload", async () => {
    await start("Todos");
    const large = `large-${hex()}`;
    expect(await submitLargeRow(preview(), large)).toBe(`committed ${large}`);
    await browser.reload();

    // The file as the reload left it, before any service boots on it.
    const stored = await readStore(async (owner) => ({
      rows: (await owner.query(`select length(body) as bytes from todo where title = '${large}'`))
        .rows,
      integrity: (await owner.query("select * from pragma_integrity_check")).rows,
    }));
    expect(stored).toEqual({
      rows: [{ bytes: 1_048_576 }],
      integrity: [{ integrity_check: "ok" }],
    });

    await start("Todos");
    await preview()
      .locator("#todos li", { hasText: large })
      .waitFor({ state: "visible", timeout: 90_000 });
    await stop();
  });

  it("answers KST_SQLITE_FILE_REFUSED other-project for a registry with another id", async () => {
    const { key, text, record } = await registryRecord();
    await writeRegistry(
      key,
      new TextDecoder().decode(
        encodeAtomicEnvelope(
          { ...record, projectInstanceId: `local-app:${hex()}` },
          REGISTRY_CODEC,
        ),
      ),
    );
    expect(await refusedBoot()).toMatchObject({ reason: "other-project" });

    await writeRegistry(key, text);
    await start("Todos");
    await preview()
      .locator("#todos li", { hasText: first })
      .waitFor({ state: "visible", timeout: 90_000 });
    await stop();
  });

  it("answers KST_SQLITE_FILE_REFUSED foreign for a file some other program wrote", async () => {
    const { record } = await registryRecord();
    const owner = await openStore(
      record.storeName,
      { projectInstanceId: record.projectInstanceId, retained: true },
      { run: (input) => inFrame(STEP, input) },
    );
    await owner.begin("t");
    await owner.request({ kind: "control", transaction: "t", sql: "pragma application_id=7" });
    await owner.commit("t");
    await owner.close();
    expect(await refusedBoot()).toMatchObject({ reason: "foreign" });
  });

  // Last: it takes the file away from the project the cases above share.
  it("answers KST_SQLITE_FILE_REFUSED absent for a registry naming no file", async () => {
    const { record } = await registryRecord();
    await inFrame(STEP, { action: "remove-store", storeName: record.storeName });
    expect(await refusedBoot()).toEqual({ path: "/data.sqlite", reason: "absent" });
  });
});

// Its own browser rather than the describe above's: this journey boots a project of its own from
// blank and undoes to that opening revision, and the origin's registry holds one project. Its server
// is ES modules: each save's new server generation, booted early on the spare Worker, is the subject;
// an interpreted server swaps the schema in place instead (edit-journey's interpreted case). It runs
// beside the cut matrix below, which waits on the shared browser and needs little of the machine.
describe.concurrent("a browser host reshaping a sqlite project", { timeout: 900_000 }, () => {
  const browser = useBrowserHost("esm");
  const { edit, preview, start, stop, stores } = browser;

  /** `Comment.todoId` references `Todo`, so a rebuild of `todo` has a foreign key to keep whole. */
  const schema = (todoFields = ""): { path: string; source: string } => ({
    path: "src/schema.ts",
    source: `import { collection } from "karst/db";
export const Todo = collection("todo", { title: { type: "text", required: true }${todoFields} });
export const Comment = collection("comment", { body: { type: "text" }, todo: { type: "relationship", collection: "todo" } });
`,
  });
  /** Whole rows, so a read shows every declared field of the shape it runs on. */
  const rowsRoute = (post = ""): { path: string; source: string } => ({
    path: "src/routes/api/rows.ts",
    source: `import { ${post === "" ? "" : "create, "}find } from "karst/db";
export async function GET() {
  const todos = await find({ collection: "todo", sort: [{ title: "asc" }], limit: null });
  const comments = await find({ collection: "comment", limit: null });
  return { todos, comments };
}
${post}`,
  });

  // Its own `expect`: the global one loses the current test when a concurrent case ends.
  it("opens, reshapes, undoes, rebuilds, commits, closes, and reopens its rows after a reload", async ({
    expect,
  }) => {
    /** The rows route on the running application, or the answer that is not rows yet. */
    const rowsCall = async (method: "GET" | "POST", body?: unknown): Promise<any> => {
      const response = await edit<{ status: number; body: string }>({
        action: "request",
        previewOrigin: browser.previewOrigin,
        path: "/api/rows",
        method,
        headers: {
          accept: "application/json",
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return response.status === 200 ? JSON.parse(response.body) : response;
    };
    /** A delivery reaches the route after its save returns. */
    const served = async (expected: unknown): Promise<void> => {
      await expect
        .poll(() => rowsCall("GET"), { timeout: 180_000, interval: 250 })
        .toEqual(expected);
    };
    const latest = async () => {
      const { value } = await edit<{
        value: { latest: { acceptedRevisionId: string; acceptedRecordId: string } };
      }>({ action: "tool", tool: "read_history", toolArguments: { query: { kind: "status" } } });
      return {
        acceptedRevisionId: value.latest.acceptedRevisionId,
        acceptedRecordId: value.latest.acceptedRecordId,
      };
    };
    const undo = async (
      operationId: string,
      selector: Awaited<ReturnType<typeof latest>>,
    ): Promise<void> => {
      await expect
        .poll(
          () =>
            edit({
              action: "tool",
              tool: "restore_revision",
              toolArguments: { operationId, target: { kind: "revision", selector } },
            }),
          { timeout: 300_000, interval: 250 },
        )
        .toMatchObject({ outcome: "served", value: { outcome: "accepted" } });
    };
    const row = `row-${hex()}`;
    const secondRow = `second-${row}`;
    // Work sinks in each runtime process Worker from its start: content collection runs on the
    // memory store 5 s after the service's first delivery, and early preparation counts below.
    const observe = (worker: Worker): void => {
      if (runtimeWorkers([worker]).length > 0) void observeWork(worker).catch(() => undefined);
    };
    browser.page.on("worker", observe);
    await start(null, true);
    const written = await edit<{ outcome: string }>({
      action: "write",
      files: [
        ...collectionSources.filter((file) => file.path !== "src/schema.ts"),
        schema(),
        rowsRoute(`export async function POST(event: { request: Request }) {
const data = (await event.request.json()) as { body: string; todoId: string };
return create({ collection: "comment", data });
}
`),
      ],
    });
    expect(written.outcome, JSON.stringify(written)).toBe("accepted");
    const opening = await latest();
    await preview()
      .getByText("Todos", { exact: true })
      .waitFor({ state: "visible", timeout: 180_000 });
    // Helm starts closed in a fresh tab, leaving the narrow preview to the application.
    await preview()
      .locator('[data-helm-shell][data-state="closed"]')
      .waitFor({ state: "attached", timeout: 60_000 });
    await preview().locator("#title").fill(row);
    await preview().locator("#add").click();
    await preview()
      .locator("#status")
      .filter({ hasText: /^(?!idle$|submitting$).+/u })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await preview().locator("#status").textContent()).toBe("committed");
    await preview()
      .locator("#todos li", { hasText: row })
      .waitFor({ state: "visible", timeout: 90_000 });

    // A comment references the row, so each step below must keep a foreign key whole.
    await served({ todos: [{ id: expect.any(String), title: row }], comments: [] });
    const { id: firstId } = (await rowsCall("GET")).todos[0] as { id: string };
    const comment = await rowsCall("POST", { body: "kept", todoId: firstId });
    expect(comment).toMatchObject({ body: "kept", todoId: firstId });
    const comments = [comment];
    // Early preparation: the live host child gets each built save as `prepare-candidate` while the
    // service commits it.
    const host = await runtimeProcessWorker(browser.page.workers(), "host");
    await observeWork(host);
    const early = async (): Promise<Record<string, number>> =>
      await workCounts(host, "server-host.early.");
    // The executor keeps one spare server Worker (thread, runtime and Solid booted, nothing the
    // project supplies) once an activation has settled.
    const spare = async (): Promise<Record<string, number>> =>
      await workCounts(host, "server-host.spare.");
    await expect
      .poll(
        async () => {
          const counts = await spare();
          return (
            (counts["server-host.spare.ready"] ?? 0) -
            (counts["server-host.spare.taken.ready"] ?? 0) -
            (counts["server-host.spare.taken.booting"] ?? 0)
          );
        },
        { timeout: 30_000, interval: 250 },
      )
      .toBe(1);
    const beforeAdded = await early();
    const spareBeforeAdded = await spare();
    // Adding a field: the planner runs in the guest, and the engine's ALTER crosses the transport.
    // The new collection generation is the one booted early, on the ready spare: the activation
    // adopts it.
    const added = await edit<{ outcome: string }>({
      action: "write",
      files: [
        schema(`, note: { type: "text" }`),
        rowsRoute(`export async function POST(event: { request: Request }) {
const data = (await event.request.json()) as { title: string; note: string };
return create({ collection: "todo", data });
}
`),
      ],
    });
    expect(added.outcome, JSON.stringify(added)).toBe("accepted");
    await served({ todos: [{ id: firstId, title: row, note: null }], comments });
    const created = await rowsCall("POST", { title: secondRow, note: "kept" });
    expect(created).toMatchObject({ title: secondRow, note: "kept" });
    const secondId = created.id as string;
    const todos = (field?: string) => [
      { id: firstId, title: row, ...(field === undefined ? {} : { [field]: null }) },
      {
        id: secondId,
        title: secondRow,
        ...(field === undefined ? {} : { [field]: "kept" }),
      },
    ];
    await served({ todos: todos("note"), comments });
    expect(countDelta(await early(), beforeAdded)).toEqual({
      "server-host.early.slot.prepared": 1,
      "server-host.early.prepared": 1,
      "server-host.early.slot.adopted": 1,
      "server-host.early.adopted": 1,
    });
    // The settle boots the next spare; none died or failed.
    await expect
      .poll(async () => countDelta(await spare(), spareBeforeAdded), { timeout: 30_000 })
      .toEqual({
        "server-host.spare.taken.ready": 1,
        "server-host.spare.booted": 1,
        "server-host.spare.ready": 1,
      });
    const noted = await latest();

    // A rename: a person answers the question, and the value moves with the column.
    const afterAdded = await early();
    const heldWorkers: Worker[] = [];
    const onHeldWorker = (worker: Worker): void => {
      heldWorkers.push(worker);
    };
    browser.page.on("worker", onHeldWorker);
    const asked = await edit<{
      result: {
        status: string;
        confirmation: { operationId: string; renameQuestions: { id: string }[] };
      };
    }>({ action: "write", files: [schema(`, memo: { type: "text" }`), rowsRoute()] });
    browser.page.off("worker", onHeldWorker);
    expect(asked.result.status, JSON.stringify(asked)).toBe("confirmation-required");
    // The question is asked before the save builds its publication: nothing was prepared, and no
    // runtime Worker started for it.
    expect(await early()).toEqual(afterAdded);
    expect(runtimeWorkers(heldWorkers)).toEqual([]);
    const question = asked.result.confirmation;
    expect(question.renameQuestions.map(({ id }) => id)).toEqual(["rename/field/todo/note"]);
    expect(
      await edit({
        action: "confirm",
        operationId: question.operationId,
        renames: { "rename/field/todo/note": { action: "rename", to: "memo" } },
      }),
    ).toMatchObject({ kind: "accepted" });
    await served({ todos: todos("memo"), comments });
    // The confirmed retry is a new save: it prepares again, and its activation adopts that.
    expect(countDelta(await early(), afterAdded)).toEqual({
      "server-host.early.slot.prepared": 1,
      "server-host.early.prepared": 1,
      "server-host.early.slot.adopted": 1,
      "server-host.early.adopted": 1,
    });

    // Undo runs the rename backwards, then removes the field: its column and values stay retained.
    await undo("undo-rename", noted);
    await served({ todos: todos("note"), comments });
    await undo("undo-field", opening);
    await served({ todos: todos(), comments });

    // Cleanup rebuilds `todo` without the retained column, with foreign keys checked at commit.
    await vi.waitFor(
      async () => {
        const { plans } = await edit<{
          plans: { cleanupId: string; columns: { field: string }[] }[] | null;
        }>({ action: "cleanup-status" });
        const plan = plans?.find(({ columns }) => columns.some(({ field }) => field === "note"));
        if (plan === undefined) throw new Error(`no cleanup plan: ${JSON.stringify(plans)}`);
        const held = await edit<{ outcome: string; operationId: string }>({
          action: "tool",
          tool: "cleanup_database",
          toolArguments: { cleanupId: plan.cleanupId },
        });
        expect(held.outcome, JSON.stringify(held)).toBe("confirmation-required");
        const confirmed = await edit({ action: "confirm", operationId: held.operationId });
        expect(confirmed).toMatchObject({ result: { outcome: "completed" } });
      },
      { timeout: 120_000, interval: 500 },
    );
    expect((await edit<{ plans: unknown }>({ action: "cleanup-status" })).plans).toEqual([]);
    await served({ todos: todos(), comments });

    // A real upload, so a storage mutation proves its hash lock over the frames. The grant comes
    // from an authored server function, the path an application has in a browser host.
    const application = collectionSources.find(({ path }) => path === HOME_PAGE_PATH)!;
    const granting = await edit<{ outcome: string }>({
      action: "write",
      files: [
        {
          path: "src/upload.ts",
          source: `import { Storage } from "karst/storage";

export async function grantTextUpload(): Promise<string> {
  "use server";
  return await Storage.grantUpload({ accept: "text/plain", maxBytes: 1024 });
}
`,
        },
        {
          path: HOME_PAGE_PATH,
          source: application.source
            .replace(
              `import { addTodo, listTodos } from "../todos";`,
              `import { addTodo, listTodos } from "../todos";\nimport { grantTextUpload } from "../upload";`,
            )
            .replace(
              `const [status, setStatus] = createSignal("idle");`,
              `const [status, setStatus] = createSignal("idle");\n  const [grant, setGrant] = createSignal("");`,
            )
            .replace(
              `<p id="status">`,
              `<button id="grant" onClick={() => void grantTextUpload().then(setGrant, (error) => setGrant(String(error)))}>Grant</button>\n    <p id="grant-token">{grant()}</p>\n    <p id="status">`,
            ),
        },
      ],
    });
    expect(granting.outcome, JSON.stringify(granting)).toBe("accepted");
    await preview().locator("#grant").click({ timeout: 180_000 });
    await preview()
      .locator("#grant-token")
      .filter({ hasText: /.+/u })
      .waitFor({ state: "visible", timeout: 90_000 });
    const token = (await preview().locator("#grant-token").textContent())!;
    expect(token).not.toMatch(/KST_[A-Z0-9_]+/u);
    const uploaded = await preview()
      .locator("#status")
      .evaluate(async (_, grant) => {
        const response = await fetch("/storage", {
          method: "POST",
          headers: { "content-type": "text/plain", "x-karst-grant": grant },
          body: "uploaded bytes",
        });
        return `${response.status} ${await response.text()}`;
      }, token);
    expect(uploaded).toMatch(/^200 .*"ref":"sha256-[0-9a-f]{64}"/u);
    // No publication store on the memory filesystem: the service builds each delivery's
    // publication from history, and its gateway serves the preview's files from that build.
    browser.page.off("worker", observe);
    const service = await runtimeProcessWorker(browser.page.workers(), "service");
    const files = await workCounts(service, "project-service.published-file-served");
    expect(files["project-service.published-file-served"]).toBeGreaterThan(0);

    const opened = await stores();
    expect(opened.opfs).toHaveLength(1);
    expect(opened.registries).toHaveLength(1);
    expect(opened.pglite).toEqual([]);

    await stop();
    // `/workspace` is memory, so the second boot mints a new project id. The store's comes from the
    // registry, or this boot refuses the store's own file as `other-project`.
    await browser.reload();
    await start("Todos");
    await preview()
      .locator("#todos li", { hasText: secondRow })
      .waitFor({ state: "visible", timeout: 90_000 });
    expect(await preview().locator("#todos li").allInnerTexts()).toEqual([row, secondRow]);
    await served({ todos: todos(), comments });
    expect(await stores()).toEqual(opened);
    await stop();
  });
});

// A cut freezes its Worker inside a synchronous OPFS call, and Chrome ends a Worker stopped there
// only 2 s after `terminate()` or its page's reload: most of each case is that wait. Each case has a
// store and a lock of its own, so they run concurrently, and beside the reshaping journey above.
describe.concurrent("the SQLite Worker cut inside an OPFS call", { timeout: 180_000 }, () => {
  afterAll(terminateStarted);

  /**
   * What a transaction writes under WAL and `synchronous=NORMAL`: frames appended to the WAL, the
   * spilled pages' while it runs and the rest at COMMIT, the last of them the commit frame, and no
   * flush. The database file is written only by a checkpoint, so it never holds uncommitted bytes.
   * The reopen keeps frames up to the last commit frame whose checksum chain holds, so until the
   * commit frame's page is whole the transaction is absent. A frame the transaction wrote twice is
   * overwritten in place, and the frames after it get their checksums rewritten after the commit
   * frame: until that ends the open write is absent too. `small` writes one row, where the commit
   * frame is the last write, so after it the commit has happened, unacknowledged. `afterReopen`
   * reaches the WAL header, which only the first frame of an empty WAL writes, through a close and a
   * reopen.
   */
  const cuts: readonly (Cut & {
    readonly outcome?: keyof typeof WHOLE_OR_GONE;
    readonly afterReopen?: true;
    readonly small?: true;
  })[] = [
    { stage: "wal:header", position: "partial", afterReopen: true },
    { stage: "wal:write", position: "partial", skip: 5 },
    { stage: "wal:write", skip: 5 },
    { stage: "wal:commit-header", position: "before" },
    { stage: "wal:commit-header", position: "partial" },
    { stage: "wal:commit-header" },
    { stage: "wal:commit-page", position: "partial" },
    { stage: "wal:commit-page" },
    { stage: "wal:commit-page", position: "partial", small: true },
    { stage: "wal:commit-page", outcome: "added", small: true },
  ];

  it.each(
    cuts.map(
      (cut) =>
        [`${cut.stage} ${cut.position ?? "after"}${cut.small ? " (small)" : ""}`, cut] as const,
    ),
  )("%s", async (_label, { outcome = "absent", afterReopen, small, ...cut }) => {
    const storeName = newStore();
    let worker = await openStore(storeName, {}, { checkpoint: true });
    await seedProbe(worker);
    if (afterReopen) {
      await worker.close();
      worker = await openStore(storeName, { retained: true }, { checkpoint: true });
    }
    const messages = small ? SMALL_WRITE : OPEN_WRITE;
    if (small) await worker.begin("t");
    else await beginOpenWrite(worker);
    await step({ action: "arm-cut", handle: worker.handle, cut });
    const { cut: reached, answered } = await step<{
      cut?: { stage: string };
      answered: readonly { index: number }[];
    }>({ action: "run-until-cut", handle: worker.handle, messages });
    expect(reached).toMatchObject({ stage: cut.stage });
    // Whatever the cut left, no commit was acknowledged.
    expect(answered.map(({ index }) => index)).not.toContain(messages.length - 1);
    await worker.terminate();

    const files = await storeFiles(storeName, UNCOMMITTED);
    expect(files.map(({ path }) => path)).toContain(WAL);
    expect(files.find(({ path }) => path === "/data.sqlite")?.marker).toBe(false);
    await expectRecovered(storeName, outcome);
  });

  // Every open makes the WAL a cleanly closed store deleted, in a free slot.
  it.each([
    { stage: "wal:open-header", position: "partial" },
    { stage: "wal:open-digest" },
    { stage: "wal:open-flush" },
  ] satisfies readonly Cut[])("keeps the store when the open is cut at $stage", async (cut) => {
    const storeName = newStore();
    const first = await openStore(storeName);
    await seedProbe(first);
    await first.close();
    const opening = await startWorker(openFields(storeName, { retained: true }), {
      checkpoint: cut,
    });
    expect(opening.first).toMatchObject({ kind: "checkpoint-cut", stage: cut.stage });
    await opening.terminate();
    await step({ action: "until-released", storeName });
    await expectRecovered(storeName, "absent");
  });

  /**
   * A checkpoint syncs the WAL, copies its pages into the database, sets the database's size, syncs
   * it, and empties the WAL. Until the WAL is empty the reopen replays it, so a cut anywhere keeps
   * every commit; the database never held an uncommitted byte.
   */
  it.each([
    { stage: "wal:flush" },
    { stage: "database:write", position: "partial", skip: 100 },
    { stage: "database:truncate" },
    { stage: "database:flush" },
    { stage: "wal:truncate", position: "before" },
    { stage: "wal:truncate" },
  ] satisfies readonly Cut[])(
    "keeps the commit a checkpoint cut at $stage $position followed",
    async (cut) => {
      const storeName = newStore();
      const worker = await openStore(storeName, {}, { checkpoint: true });
      await step({ action: "arm-cut", handle: worker.handle, cut });
      await seedProbe(worker, LARGE_PROBE_ROWS);
      expect(await step({ action: "until-cut", handle: worker.handle })).toMatchObject({
        stage: cut.stage,
      });
      await worker.terminate();
      await step({ action: "until-released", storeName });
      const reopened = await openStore(storeName, { retained: true });
      expect(await readProbe(reopened)).toEqual(SEEDED_LARGE);
      await reopened.close();
    },
  );

  it.each([
    { stage: "database:flush" },
    { stage: "wal:delete-header", position: "partial" },
    { stage: "wal:delete-truncate" },
  ] satisfies readonly Cut[])("keeps every commit when a close is cut at $stage", async (cut) => {
    const storeName = newStore();
    const worker = await openStore(storeName, {}, { checkpoint: true });
    await seedProbe(worker);
    await step({ action: "arm-cut", handle: worker.handle, cut });
    const { cut: reached } = await step<{ cut?: { stage: string } }>({
      action: "run-until-cut",
      handle: worker.handle,
      messages: [{ kind: "close" }],
    });
    expect(reached).toMatchObject({ stage: cut.stage });
    await worker.terminate();
    await step({ action: "until-released", storeName });
    await expectRecovered(storeName, "absent");
  });

  it("empties the WAL at a checkpoint once it holds 500 frames", async () => {
    const storeName = newStore();
    const worker = await openStore(storeName);
    await seedProbe(worker, LARGE_PROBE_ROWS);
    // Queued behind the checkpoint, so it answers once that ran.
    await worker.query("select 1 as one");
    await worker.terminate();
    expect(await step({ action: "file-bytes", storeName, path: WAL })).toBe(0);
    expect(
      (await storeFiles(storeName, "committed-")).find(({ path }) => path === "/data.sqlite"),
    ).toMatchObject({ marker: true });
    const reopened = await openStore(storeName, { retained: true });
    expect(await readProbe(reopened)).toEqual(SEEDED_LARGE);
    await reopened.close();
  });

  /** A page of its own, the sandbox frame the shared harness opens, on the same origin's storage. */
  async function abandonedPage() {
    const page = await harness.page.context().newPage();
    await page.goto(`${harness.origins.app}/`);
    const handle = await page.waitForSelector("iframe#sandbox");
    const frame = await handle.contentFrame();
    if (frame === null) throw new Error("sandbox iframe is unavailable");
    await frame.waitForSelector("html[data-discovery-ready=true]", { state: "attached" });
    const run: StepRunner = (input) =>
      frame.evaluate(
        ([name, args]) =>
          (
            globalThis as unknown as { discovery: { run(n: string, a: unknown): Promise<never> } }
          ).discovery.run(name, args),
        [STEP, input] as const,
      );
    return { page, run };
  }

  /** A reloaded page stays open through the checks, so only the reload can have ended its Worker. */
  const leave = (kind: "close" | "reload", page: Page) =>
    kind === "close" ? page.close() : page.reload();

  describe.each(["close", "reload"] as const)("a real page %s", (kind) => {
    it("mid-write inside an OPFS call rolls the open transaction back", async ({ expect }) => {
      const { page, run } = await abandonedPage();
      const storeName = newStore();
      const worker = await startWorker(openFields(storeName), { checkpoint: true, run });
      await seedProbe(worker);
      await beginOpenWrite(worker);
      await run({
        action: "arm-cut",
        handle: worker.handle,
        cut: { stage: "wal:write", skip: 5 },
      });
      const { cut } = await run<{ cut?: { stage: string } }>({
        action: "run-until-cut",
        handle: worker.handle,
        messages: OPEN_WRITE,
      });
      expect(cut).toMatchObject({ stage: "wal:write" });
      await leave(kind, page);

      const files = await storeFiles(storeName, UNCOMMITTED);
      expect(files.find(({ path }) => path === WAL)?.marker).toBe(true);
      expect(files.find(({ path }) => path === "/data.sqlite")?.marker).toBe(false);
      await expectRecovered(storeName, "absent");
      await page.close();
    });

    // Each generation writes about 80 frames, so the WAL is checkpointed every few generations.
    it("during free-running commits keeps each acknowledged one and leaves one generation", async ({
      expect,
    }) => {
      const { page, run } = await abandonedPage();
      const storeName = newStore();
      const worker = await startWorker(openFields(storeName), { run });
      await seedProbe(worker);
      await run({ action: "write-loop", handle: worker.handle });
      let acknowledged = 0;
      await expect
        .poll(
          async () =>
            (acknowledged = await run<number>({
              action: "write-loop-acknowledged",
              handle: worker.handle,
            })),
          { timeout: 60_000, interval: 20 },
        )
        .toBeGreaterThanOrEqual(3);
      await leave(kind, page);

      const reopened = await openStore(storeName, { retained: true });
      const generations = (await reopened.query("select count(*) as n from probe where id < 0"))
        .rows[0].n as number;
      expect(generations).toBeGreaterThanOrEqual(acknowledged);
      // One whole generation: every row rewritten by the last commit that stands, and every one before it.
      expect(
        (
          await reopened.query(
            `select count(*) as total, sum(note like 'generation-${generations}-%') as newest,
             count(distinct case when id < 0 then id end) as added, min(id) as lowest from probe`,
          )
        ).rows[0],
      ).toEqual({
        total: PROBE_ROWS + generations,
        newest: PROBE_ROWS + generations,
        added: generations,
        lowest: -generations,
      });
      expect((await reopened.query("select * from pragma_integrity_check")).rows).toEqual([
        { integrity_check: "ok" },
      ]);
      await reopened.query("insert into probe (id, note) values (1000000, 'next')");
      await reopened.close();
      expect((await storeFiles(storeName)).map(({ path }) => path)).not.toContain(WAL);
      await page.close();
    });
  });
});
