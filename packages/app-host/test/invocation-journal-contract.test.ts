/**
 * Run the portable JournalPort contract against its Postgres adapter, plus
 * transaction visibility, locking and recovery proofs. One isolated database is
 * shared by this file's cases; its schema is created here and the lease is
 * dropped after the suite.
 */

import { Pool, type PoolClient, type QueryConfig } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { encodeTransportValue } from "@karst/server-operation";
import {
  mintInvocationId,
  systemFault4723,
  type InvocationId,
  type JournalPort,
} from "@karst/server-operation/host";
import { runJournalContractSuite } from "@karst/server-operation/testing";

import {
  createPgDatabasePort,
  DATABASE_STATEMENT_MAX_PARAM_BYTES,
  readDatabaseVehicleFailure,
  type DatabasePort,
} from "../src/database-port.js";
import { createInvocationJournalPg, INVOCATION_JOURNAL_DDL } from "../src/invocation-journal-pg.js";

import {
  openPostgresTestDatabaseLease,
  type PostgresTestDatabaseLease,
} from "./fixtures/postgres-test-database.js";

/** Every id the portable suite mints starts with this prefix. */
const FIXTURE_PREFIX = "inv:contract-%";
const T6_RUN = globalThis.crypto.randomUUID().replaceAll("-", "");
const T6_PREFIX = `inv:t6:${T6_RUN}:`;

const T6_BINDING = {
  callableId: "op.t6-proof",
  version: "1",
  meaning: "T6 invocation-journal proof",
  effects: { direct: ["store.write"], transitive: [] },
  authorization: { narrowing: ["tenant"] },
  execution: {
    vehicle: "interpreted-rpc-shell",
    meteringPolicy: "tenant-default",
  },
  args: { elements: [] },
  result: { kind: "string" },
} as const;

function encoded(value: unknown): string {
  const result = encodeTransportValue(value);
  if (!result.ok) throw new Error("T6 fixture must encode");
  return result.encoded;
}

const T6_ENCODED_BINDING = encoded(T6_BINDING);
const T6_ENCODED_ARGS = "karst.server-operation.v1/tuple\n[]";
const T6_ENCODED_RESULT = encoded("t6-result");

function t6Id(name: string): InvocationId {
  return mintInvocationId(`${T6_PREFIX}${name}`);
}

function t6Envelope(invocationId: InvocationId) {
  return {
    invocationId,
    callableId: T6_BINDING.callableId,
    version: T6_BINDING.version,
    encodedBinding: T6_ENCODED_BINDING,
    encodedArgs: T6_ENCODED_ARGS,
  };
}

function deferred(): {
  readonly promise: Promise<void>;
  resolve(): void;
} {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * One checked-out client whose statement results pass through `afterStatement`, as
 * the port's pool source. The port's own client-error listener is forwarded.
 */
function pausingClient(client: PoolClient, afterStatement: (text: string) => Promise<void>) {
  return {
    async query(
      statement: string | { readonly text: string; readonly values: unknown[] },
      params?: unknown[],
    ) {
      const result =
        typeof statement === "string"
          ? await client.query(statement, params)
          : await client.query(statement as QueryConfig);
      await afterStatement(typeof statement === "string" ? statement : statement.text);
      return result;
    },
    release(destroy?: boolean | Error) {
      client.release(destroy);
    },
    on(event: "error", listener: (error: Error) => void) {
      return client.on(event, listener);
    },
    removeListener(event: "error", listener: (error: Error) => void) {
      return client.removeListener(event, listener);
    },
  };
}

/** A host port over one source, with the no-limit parameters production passes. */
function hostDatabase(source: Parameters<typeof createPgDatabasePort>[0]): DatabasePort {
  return createPgDatabasePort(source, { hostWritten: true });
}

async function backendPid(client: PoolClient): Promise<number> {
  const result = await client.query(`select pg_backend_pid()::int as "pid"`);
  return Number(result.rows[0]?.["pid"]);
}

async function waitForBlockedBy(
  observer: Pool,
  waiterPid: number,
  holderPid: number,
): Promise<boolean> {
  const deadline = Date.now() + 3_000;
  do {
    const result = await observer.query(
      `select $2::int = any(pg_blocking_pids($1::int)) as "blocked"`,
      [waiterPid, holderPid],
    );
    if (result.rows[0]?.["blocked"] === true) return true;
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  } while (Date.now() < deadline);
  return false;
}

let database: PostgresTestDatabaseLease;
let pool: Pool;
let observer: Pool;

/** Divergences the closed reason set cannot carry — collected, not swallowed. */
const systemFaults: unknown[] = [];

const journal = (): JournalPort =>
  createInvocationJournalPg({
    database: hostDatabase(pool),
    reportSystemFault: (fault) => systemFaults.push(fault),
  });

const acceptAndOpen = async (port: JournalPort, invocationId: InvocationId): Promise<number> => {
  expect(await port.accept(t6Envelope(invocationId))).toEqual({
    ok: true,
    value: undefined,
  });
  const opened = await port.openAttempt(invocationId);
  expect(opened).toEqual({ ok: true, value: { fence: 1 } });
  if (!opened.ok) throw new Error("T6 fixture attempt did not open");
  return opened.value.fence;
};

const deleteFixtures = async (): Promise<void> => {
  // Attempts BEFORE journal: the FK has no cascade.
  await pool.query(`delete from karst.invocation_attempts where "invocationId" like $1`, [
    FIXTURE_PREFIX,
  ]);
  await pool.query(`delete from karst.invocation_journal where "invocationId" like $1`, [
    FIXTURE_PREFIX,
  ]);
  await pool.query(`delete from karst.invocation_attempts where "invocationId" like $1`, [
    `${T6_PREFIX}%`,
  ]);
  await pool.query(`delete from karst.invocation_journal where "invocationId" like $1`, [
    `${T6_PREFIX}%`,
  ]);
};

beforeAll(async () => {
  database = await openPostgresTestDatabaseLease();
  const config = database.config;
  pool = new Pool({ ...config, max: 8 });
  observer = new Pool({ ...config, max: 4 });
  // Fail once during setup if the shared test database is unavailable.
  await pool.query("select 1 as ok");
  await pool.query("create schema karst");
  await pool.query(INVOCATION_JOURNAL_DDL);
  await deleteFixtures();
}, 30_000);

afterAll(async () => {
  if (pool === undefined) return;
  try {
    await deleteFixtures();
  } finally {
    await pool.end();
    await observer.end();
    await database.close();
  }
}, 30_000);

runJournalContractSuite(journal, {
  /**
   * The mandatory, never-skipped proof seam. Plain SQL
   * over the suite's own pool: Postgres state lives in the database, so —
   * unlike Memory's `WeakMap` — this needs NO production module, and is kept
   * out of production builds structurally (`tsconfig.build.json` compiles
   * only `src`; the package `exports` map has no `test` subpath).
   *
   * The `"committedFence" is not null` clause makes it a no-op on an
   * uncommitted record, so a mis-wired suite returns `false` rather than
   * silently "succeeding".
   */
  corruptCommittedPayload: async (_journal, id: InvocationId) => {
    const res = await pool.query(
      `update karst.invocation_journal
          set "encodedResult" = null
        where "invocationId" = $1
          and "committedFence" is not null
        returning "invocationId"`,
      [String(id)],
    );
    return res.rows.length === 1;
  },
});

describe("backlog #160 live proofs", () => {
  it("pins the journal transaction isolation to READ COMMITTED", async () => {
    const client = await pool.connect();
    try {
      await client.query("begin");
      const result = await client.query(
        `select current_setting('transaction_isolation') as "isolation"`,
      );
      expect(result.rows).toEqual([{ isolation: "read committed" }]);
    } finally {
      await client.query("rollback");
      client.release();
    }
  });

  it("port-level failed-settle fencing refuses a stale failure and leaves the live higher fence unharmed", async () => {
    const invocationId = t6Id("failed-settle-fence");
    const port = journal();
    const staleFence = await acceptAndOpen(port, invocationId);
    expect(await port.rollbackAttempt(invocationId, staleFence)).toEqual({
      ok: true,
      value: undefined,
    });
    const reopened = await port.openAttempt(invocationId);
    expect(reopened).toEqual({ ok: true, value: { fence: 2 } });
    if (!reopened.ok) throw new Error("T6 fixture did not open fence 2");
    const liveFence = reopened.value.fence;

    expect(
      await port.settle(invocationId, {
        kind: "failed",
        fence: staleFence,
        fault: systemFault4723({
          phase: "settle",
          invocationId: String(invocationId),
          fence: staleFence,
        }),
      }),
    ).toEqual({ ok: false, reason: "stale-fence" });

    expect(await port.get(invocationId)).toMatchObject({
      phase: "attempting",
      maxFence: liveFence,
      attempts: [
        { fence: staleFence, status: "rolled-back" },
        { fence: liveFence, status: "open" },
      ],
    });
    expect((await port.get(invocationId))?.terminal).toBeUndefined();

    expect(
      await port.transactAttempt(invocationId, liveFence, async () => ({
        kind: "commit",
        encodedResult: T6_ENCODED_RESULT,
      })),
    ).toEqual({
      ok: true,
      value: {
        kind: "committed",
        encodedResult: T6_ENCODED_RESULT,
      },
    });
    expect(
      await port.settle(invocationId, {
        kind: "succeeded",
        encodedResult: T6_ENCODED_RESULT,
      }),
    ).toEqual({
      ok: true,
      value: {
        kind: "succeeded",
        encodedResult: T6_ENCODED_RESULT,
      },
    });
    expect((await port.get(invocationId))?.terminal).toEqual({
      kind: "succeeded",
      encodedResult: T6_ENCODED_RESULT,
    });
  }, 30_000);

  it("journal writes disappear when the real connection dies before their one COMMIT", async () => {
    const invocationId = t6Id("crash-cut");
    const setup = journal();
    const fence = await acceptAndOpen(setup, invocationId);
    const raw = await pool.connect();
    // A checked-out node-postgres client emits `error` when another backend
    // terminates it. The adapter still observes the query/COMMIT rejection;
    // this listener prevents the expected transport event becoming an
    // unrelated unhandled-process error in Vitest.
    raw.on("error", () => {});
    const pid = await backendPid(raw);
    const journalStaged = deferred();
    const returnStagedUpdate = deferred();
    const crashClient = pausingClient(raw, async (text) => {
      if (text.includes('set "committedFence" = $2')) {
        // The journal commit record has executed. Pause before the body returns
        // to the ONE COMMIT, then terminate the real backend from another pool.
        journalStaged.resolve();
        await returnStagedUpdate.promise;
      }
    });
    let handedOut = false;
    let readCheckedOut = false;
    const crashPort = createInvocationJournalPg({
      database: hostDatabase({
        connect: async () => {
          // The unlocked fence read before `work` takes its own checkout.
          if (!readCheckedOut) {
            readCheckedOut = true;
            return pool.connect();
          }
          if (handedOut) throw new Error("crash client reused");
          handedOut = true;
          return crashClient;
        },
      }),
      reportSystemFault: (fault) => systemFaults.push(fault),
    });

    const transacting = crashPort.transactAttempt(invocationId, fence, async () => ({
      kind: "commit",
      encodedResult: T6_ENCODED_RESULT,
    }));

    const reachedCut = await Promise.race([
      journalStaged.promise.then(() => true),
      transacting.then(() => false),
    ]);
    expect(reachedCut).toBe(true);

    // A separate observer cannot see the staged write before the cut.
    let backendTerminated = false;
    try {
      expect(
        (
          await observer.query(
            `select "phase", "committedFence"
               from karst.invocation_journal
              where "invocationId" = $1`,
            [String(invocationId)],
          )
        ).rows,
        "journal write became visible before the one COMMIT",
      ).toEqual([{ phase: "attempting", committedFence: null }]);

      const killed = await observer.query(`select pg_terminate_backend($1::int) as "terminated"`, [
        pid,
      ]);
      backendTerminated = killed.rows[0]?.["terminated"] === true;
      expect(killed.rows).toEqual([{ terminated: true }]);
    } finally {
      if (!backendTerminated) {
        await observer.query(`select pg_terminate_backend($1::int)`, [pid]).catch(() => undefined);
      }
      returnStagedUpdate.resolve();
    }
    expect(await transacting).toEqual({
      ok: false,
      reason: "adapter-failure",
    });

    // Sound crash oracle: committed visibility through an independent connection.
    expect(
      (
        await observer.query(
          `select "phase", "committedFence"
             from karst.invocation_journal
            where "invocationId" = $1`,
          [String(invocationId)],
        )
      ).rows,
    ).toEqual([{ phase: "attempting", committedFence: null }]);
    expect(
      (
        await observer.query(
          `select "fence", "status"
             from karst.invocation_attempts
            where "invocationId" = $1`,
          [String(invocationId)],
        )
      ).rows,
    ).toEqual([{ fence, status: "open" }]);

    const recovered = await setup.recover(invocationId);
    expect(recovered).toMatchObject({
      phase: "attempting",
      maxFence: fence,
      attempts: [{ fence, status: "open" }],
    });
    expect(recovered?.committedFence).toBeUndefined();
    expect(await setup.openAttempt(invocationId)).toEqual({
      ok: false,
      reason: "attempt-already-open",
    });
    expect(await setup.rollbackAttempt(invocationId, fence)).toEqual({
      ok: true,
      value: undefined,
    });
    expect(await setup.openAttempt(invocationId)).toEqual({
      ok: true,
      value: { fence: fence + 1 },
    });
  }, 30_000);

  it("two racing terminal drivers serialize to one success and one already-settled result", async () => {
    const invocationId = t6Id("terminal-race");
    const setup = journal();
    const fence = await acceptAndOpen(setup, invocationId);
    expect(
      await setup.transactAttempt(invocationId, fence, async () => ({
        kind: "commit",
        encodedResult: T6_ENCODED_RESULT,
      })),
    ).toMatchObject({ ok: true, value: { kind: "committed" } });

    const firstRaw = await pool.connect();
    const secondRaw = await pool.connect();
    const firstPid = await backendPid(firstRaw);
    const secondPid = await backendPid(secondRaw);
    const firstSelected = deferred();
    const returnFirstSelection = deferred();
    const first = pausingClient(firstRaw, async (text) => {
      if (text.includes('select "phase", "committedFence"') && text.includes('"terminalKind"')) {
        firstSelected.resolve();
        await returnFirstSelection.promise;
      }
    });
    const clients = [first, secondRaw];
    const racing = createInvocationJournalPg({
      database: hostDatabase({
        connect: async () => {
          const next = clients.shift();
          if (next === undefined) throw new Error("unexpected third settle");
          return next;
        },
      }),
      reportSystemFault: (fault) => systemFaults.push(fault),
    });
    const outcome = {
      kind: "succeeded",
      encodedResult: T6_ENCODED_RESULT,
    } as const;

    const firstSettlement = racing.settle(invocationId, outcome);
    await firstSelected.promise;
    const secondSettlement = racing.settle(invocationId, outcome);
    const secondBlocked = await Promise.race([
      waitForBlockedBy(observer, secondPid, firstPid),
      secondSettlement.then(() => false),
    ]);
    returnFirstSelection.resolve();

    expect(secondBlocked).toBe(true);
    const results = await Promise.all([firstSettlement, secondSettlement]);
    expect(results).toContainEqual({ ok: true, value: outcome });
    expect(results).toContainEqual({
      ok: false,
      reason: "already-settled",
    });
    expect(results).not.toContainEqual({
      ok: false,
      reason: "adapter-failure",
    });
    expect(
      (
        await observer.query(
          `select "phase", "terminalKind", "terminalFault"
             from karst.invocation_journal
            where "invocationId" = $1`,
          [String(invocationId)],
        )
      ).rows,
    ).toEqual([
      {
        phase: "settled",
        terminalKind: "succeeded",
        terminalFault: null,
      },
    ]);
  }, 30_000);
});

describe("the journal's one-statement read on real Postgres", () => {
  /** The pool's clients, with their driver statements and release arguments recorded. */
  const recorded = () => {
    const statements: string[] = [];
    const releases: unknown[] = [];
    const source: Parameters<typeof createPgDatabasePort>[0] = {
      async connect() {
        const client = await pool.connect();
        return {
          query(statement: string | { readonly text: string }, params?: unknown[]) {
            statements.push(typeof statement === "string" ? statement : statement.text);
            return typeof statement === "string"
              ? client.query(statement, params)
              : client.query(statement as QueryConfig);
          },
          release(error?: Error | boolean) {
            releases.push(error);
            client.release(error);
          },
          on: (event: "error", listener: (error: Error) => void) => client.on(event, listener),
          removeListener: (event: "error", listener: (error: Error) => void) =>
            client.removeListener(event, listener),
        };
      },
    };
    return { statements, releases, port: createPgDatabasePort(source) };
  };

  it("sends one statement with no begin or commit, and reads the committed record", async () => {
    const invocationId = mintInvocationId(`${T6_PREFIX}read-${globalThis.crypto.randomUUID()}`);
    await acceptAndOpen(journal(), invocationId);
    const { statements, releases, port } = recorded();
    const reader = createInvocationJournalPg({ database: port, reportSystemFault: () => {} });
    await expect(reader.get(invocationId)).resolves.toMatchObject({
      phase: "attempting",
      attempts: [{ fence: 1, status: "open" }],
    });
    await expect(reader.recover(invocationId)).resolves.toMatchObject({ phase: "attempting" });
    expect(statements).toHaveLength(2);
    expect(statements.join("\n")).not.toMatch(/\b(begin|commit|rollback)\b/i);
    expect(releases).toEqual([undefined, undefined]);
  });

  it("keeps the client after a statement failure, and destroys it when its backend dies", async () => {
    const { releases, port } = recorded();
    const failure = (sql: string) =>
      port
        .readStatement({ sql, params: [], result: "rows" })
        .then(() => undefined)
        .catch((error: unknown) => readDatabaseVehicleFailure(error));

    expect(await failure("select 1 from karst.absent_relation")).toMatchObject({
      kind: "undefined-object",
      operation: "statement",
    });
    expect(await failure("select 1; select 2")).toMatchObject({
      kind: "vehicle-fault",
      operation: "statement",
    });
    expect(releases).toEqual([undefined, undefined]);

    expect(await failure("select pg_terminate_backend(pg_backend_pid())")).toMatchObject({
      kind: "vehicle-fault",
      operation: "statement",
    });
    expect(releases).toHaveLength(3);
    expect(releases[2]).toBeInstanceOf(Error);
    await expect(
      port.readStatement({ sql: "select 1 as one", params: [], result: "rows" }),
    ).resolves.toMatchObject({ rows: [{ one: 1 }] });
  });
});

describe("the journal's parameter limit", () => {
  it("admits a query result above 8 MiB on a host port; an application port refuses it", async () => {
    const invocationId = t6Id("large-result");
    const port = journal();
    const fence = await acceptAndOpen(port, invocationId);
    const large = encoded("x".repeat(DATABASE_STATEMENT_MAX_PARAM_BYTES + 1024));

    expect(
      await port.transactAttempt(invocationId, fence, async () => ({
        kind: "commit",
        encodedResult: large,
      })),
    ).toEqual({ ok: true, value: { kind: "committed", encodedResult: large } });
    expect((await port.get(invocationId))?.encodedResult).toBe(large);

    const application = createPgDatabasePort(pool);
    await expect(
      application.transaction((session) =>
        session.execute({ sql: "select $1::text", params: [large], result: "rows" }),
      ),
    ).rejects.toMatchObject({ kind: "statement-limit" });
  }, 30_000);

  it("rolls back a refused attempt's fence bump on real Postgres", async () => {
    const invocationId = t6Id("open-conflict");
    const port = journal();
    const fence = await acceptAndOpen(port, invocationId);
    // A second open attempt, inserted behind the guard's back, hits the partial unique index.
    await pool.query(
      `update karst.invocation_attempts set "status" = 'rolled-back'
        where "invocationId" = $1 and "fence" = $2`,
      [String(invocationId), fence],
    );
    await pool.query(
      `insert into karst.invocation_attempts ("invocationId", "fence", "status")
       values ($1, $2, 'open')`,
      [String(invocationId), fence + 5],
    );
    const racing = createInvocationJournalPg({
      database: hostDatabase({
        connect: async () => {
          const client = await pool.connect();
          return {
            query: async (
              statement: string | { readonly text: string; readonly values: unknown[] },
              params?: unknown[],
            ) => {
              // The guard's own read reports no open attempt, so the insert is what refuses.
              if (typeof statement !== "string" && statement.text.includes("limit 1")) {
                return { rows: [] };
              }
              return typeof statement === "string"
                ? client.query(statement, params)
                : client.query(statement as QueryConfig);
            },
            release: (destroy?: boolean | Error) => client.release(destroy),
          };
        },
      }),
      reportSystemFault: (fault) => systemFaults.push(fault),
    });
    await expect(racing.openAttempt(invocationId)).resolves.toEqual({
      ok: false,
      reason: "attempt-already-open",
    });
    expect(
      (
        await observer.query(
          `select "maxFence" from karst.invocation_journal where "invocationId" = $1`,
          [String(invocationId)],
        )
      ).rows,
    ).toEqual([{ maxFence: fence }]);
  }, 30_000);
});
