import { AsyncLocalStorage } from "node:async_hooks";
import { channel } from "node:diagnostics_channel";
import { once } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Duplex } from "node:stream";

import type { ReleaseImageId } from "@karst/atlas";
import type { SerializedDatabaseSession } from "@karst/os/database-source";
import {
  prepareSqliteConnection,
  sourceOverConnection,
  type SqliteConnection,
  type SqliteStatement,
} from "@karst/os/sqlite-connection";
import {
  BROWSER_RUNTIME_BOOT_CONFIG_ENV,
  BROWSER_RUNTIME_IMAGE_VERSION_ENV,
  BROWSER_RUNTIME_PROFILE_ENV,
  browserRuntimeAuthorityManifest,
} from "@karst/os/browser-profile";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { encodeTransportValue } from "../../server-operation/src/index.js";
import { systemFault4723 } from "../../server-operation/src/failure.js";
import { mintInvocationId, type InvocationId } from "../../server-operation/src/identity.js";
import { createApplicationDatabaseBindingCache } from "../../app-host/src/application-database-binding.js";
import { invokeApplicationDatabaseWorker } from "../../app-host/src/application-database-error-roundtrip.js";
import { createApplicationTransactionRunner } from "../../app-host/src/application-transaction.js";
import {
  claimApplicationAssemblyDatabaseSession,
  DATABASE_STATEMENT_MAX_PARAM_BYTES,
  readDatabaseVehicleFailure,
  type DatabasePort,
} from "../../app-host/src/database-port.js";
import { checkPreviewTransaction } from "../../app-host/test/fixtures/preview-transaction-contract.js";
import type { TestEngineDatabase } from "../../app-host/test/fixtures/test-engine.js";
import {
  createInvocationJournalPg,
  InvocationJournalReadError,
} from "../../app-host/src/invocation-journal-pg.js";
import {
  PGliteTransportFrameDecoder,
  PGliteTransportFrameWriter,
  encodePGliteTransportFrame,
  ownPGliteTransportReply,
  type PGliteTransportReplyV1,
} from "../src/pglite-protocol.js";
import {
  connectBorrowedPGlite,
  connectBorrowedSqliteStore,
  startPGliteWorkerServer,
  type BorrowedPGlite,
  type PGliteWorkerBindingV1,
  type PGliteWorkerDatabase,
  type PGliteWorkerResult,
  type PGliteWorkerSession,
  type RunningPGliteWorkerServer,
} from "../src/pglite-transport.js";
import type { ServiceIdleV1 } from "../src/service-idle.js";

interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
  reject(error: Error): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  return {
    promise: new Promise<T>((accept, refuse) => {
      resolve = accept;
      reject = refuse;
    }),
    resolve,
    reject,
  };
}

const roots: string[] = [];

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function worker(
  checkpoint?: Parameters<typeof startPGliteWorkerServer>[0]["checkpoint"],
  idle?: ServiceIdleV1,
): Promise<{
  readonly root: string;
  readonly binding: PGliteWorkerBindingV1;
  readonly server: RunningPGliteWorkerServer;
  borrow(): Promise<BorrowedPGlite>;
}> {
  const root = await mkdtemp(join(tmpdir(), "karst-pglite-transport-"));
  roots.push(root);
  const suffix = globalThis.crypto.randomUUID().replaceAll("-", "");
  const binding: PGliteWorkerBindingV1 = Object.freeze({
    revision: 1,
    projectInstanceId: `local-app:${suffix}`,
    incarnation: `worker:${suffix}`,
    token: suffix,
    manifestDigest: `b3:${suffix}`,
  });
  const socketPath = join(root, "sockets", "pglite.sock");
  const server = await startPGliteWorkerServer({
    dataDir: join(root, "data"),
    socketPath,
    binding,
    ...(checkpoint === undefined ? {} : { checkpoint }),
    ...(idle === undefined ? {} : { idle }),
  });
  return {
    root,
    binding,
    server,
    borrow: () => connectBorrowedPGlite({ socketPath, binding }),
  };
}

async function rows(
  borrowed: BorrowedPGlite,
  sql: string,
  params: readonly (null | boolean | number | string | bigint | Uint8Array)[] = [],
): Promise<readonly Record<string, unknown>[]> {
  return borrowed.port.transaction(async (session) => {
    const result = await session.execute({ sql, params, result: "rows" });
    return result.rows as readonly Record<string, unknown>[];
  });
}

/** A borrowed client as the engine contracts' database: every statement crosses the frames. */
function overFrames(
  engine: "pglite" | "sqlite",
  borrowed: { readonly port: DatabasePort; readonly hostPort: DatabasePort },
): TestEngineDatabase {
  return {
    engine,
    port: borrowed.port,
    hostPort: borrowed.hostPort,
    query: async (sql, params = []) => ({
      rows: (await borrowed.port.readStatement({ sql, params: params as never, result: "rows" }))
        .rows as readonly Record<string, unknown>[],
    }),
    exec: async (sql) => {
      await borrowed.port.transaction((session) =>
        session.execute({ sql, params: [], result: "rows" }),
      );
    },
    close: async () => {},
  };
}

async function rawClient(socketPath: string): Promise<{
  request(value: Readonly<Record<string, unknown>>): Promise<PGliteTransportReplyV1>;
  close(): Promise<void>;
}> {
  const socket = createConnection(socketPath);
  const decoder = new PGliteTransportFrameDecoder();
  const writer = new PGliteTransportFrameWriter(socket);
  const pending = new Map<
    number,
    {
      resolve(value: PGliteTransportReplyV1): void;
      reject(error: Error): void;
    }
  >();
  let requestId = 0;
  socket.on("data", (chunk: Buffer) => {
    for (const value of decoder.push(chunk)) {
      const reply = ownPGliteTransportReply(value);
      const waiter = pending.get(reply.requestId)!;
      pending.delete(reply.requestId);
      waiter.resolve(reply);
    }
  });
  socket.on("error", (error) => {
    for (const waiter of pending.values()) waiter.reject(error);
    pending.clear();
  });
  socket.once("close", () => {
    for (const waiter of pending.values())
      waiter.reject(new Error("PGlite test client disconnected"));
    pending.clear();
  });
  await once(socket, "connect");
  return {
    async request(value) {
      requestId += 1;
      const reply = new Promise<PGliteTransportReplyV1>((resolve, reject) => {
        pending.set(requestId, { resolve, reject });
      });
      await writer.send({ revision: 1, requestId, ...value });
      return reply;
    },
    async close() {
      writer.close();
      socket.destroy();
      if (!socket.closed) await once(socket, "close");
    },
  };
}

describe("project-scoped PGlite transport", () => {
  // Cases without a checkpoint hook share one worker server; each uses its own tables.
  let shared: Awaited<ReturnType<typeof worker>>;
  beforeAll(async () => {
    shared = await worker();
    // The shared root outlives each case's afterEach cleanup.
    roots.splice(roots.indexOf(shared.root), 1);
  }, 90_000);
  afterAll(async () => {
    await shared?.server.close();
    if (shared !== undefined) await rm(shared.root, { recursive: true, force: true });
  });

  it("stops serving when a preview lease leaves a temporary object behind", async () => {
    const running = await worker();
    const client = await rawClient(join(running.root, "sockets", "pglite.sock"));
    try {
      await client.request({ kind: "bind", binding: running.binding });
      const connected = await client.request({ kind: "connect" });
      const connectionId = (connected as { value: { connectionId: string } }).value.connectionId;
      const begun = await client.request({ kind: "begin", connectionId, mode: "preview" });
      const leaseId = (begun as { value: { leaseId: string } }).value.leaseId;
      const query = (sql: string) => client.request({ kind: "query", connectionId, leaseId, sql });
      await query("create temp view preview_left as select 1 as one");
      // A COMMIT statement in a query frame ends the transaction, so the rollback cannot undo it.
      await query("commit");
      const ended = client
        .request({ kind: "rollback", connectionId, leaseId })
        .catch((error: unknown) => error);
      await expect(running.server.failed).resolves.toMatchObject({
        message: "a temporary object outlived its preview lease",
      });
      expect(await ended).toMatchObject({ ok: false, failure: { operation: "rollback" } });
    } finally {
      await client.close();
      await running.server.close();
    }
  }, 90_000);

  it("runs a preview lease through the port, and refuses a preview lease's commit", async () => {
    const borrowed = await shared.borrow();
    const client = await rawClient(join(shared.root, "sockets", "pglite.sock"));
    try {
      await checkPreviewTransaction(overFrames("pglite", borrowed));
      await client.request({ kind: "bind", binding: shared.binding });
      const connected = await client.request({ kind: "connect" });
      const connectionId = (connected as { value: { connectionId: string } }).value.connectionId;
      const begun = await client.request({ kind: "begin", connectionId, mode: "preview" });
      const leaseId = (begun as { value: { leaseId: string } }).value.leaseId;
      await client.request({
        kind: "query",
        connectionId,
        leaseId,
        sql: "create temp view preview_probe as select 1 as one",
      });
      expect(await client.request({ kind: "commit", connectionId, leaseId })).toMatchObject({
        ok: false,
        failure: { operation: "commit", refusal: "transaction-control" },
      });
      expect(await client.request({ kind: "rollback", connectionId, leaseId })).toMatchObject({
        ok: true,
      });
      expect(
        await rows(borrowed, "select relname from pg_catalog.pg_class where relpersistence = 't'"),
      ).toEqual([]);
    } finally {
      await client.close();
      await borrowed.close();
    }
  }, 90_000);

  /** The six catalogs a rolled-back temporary view leaves dead rows in, in bytes. */
  const catalogBytes = async (borrowed: BorrowedPGlite) =>
    Number(
      (
        await rows(
          borrowed,
          `select sum(pg_total_relation_size(oid))::int8::text as bytes from pg_catalog.pg_class
           where oid in (${["class", "attribute", "type", "depend", "rewrite", "namespace"]
             .map((name) => `'pg_catalog.pg_${name}'::regclass`)
             .join(", ")})`,
        )
      )[0]!.bytes,
    );
  /** Five temporary views over `table`, named for the round. */
  const viewsOver = (table: string, round: number) =>
    [0, 1, 2, 3, 4].map(
      (view) =>
        `create temp view ${table}_${round}_${view} as select id, label, amount from public.${table}`,
    );
  /** Counts the frame server's catalog vacuums from now until `stop`. */
  const countVacuums = () => {
    const work = globalThis as { __karstWorkSinkV1?: unknown };
    let vacuums = 0;
    work.__karstWorkSinkV1 = {
      count: () => {},
      span: (name: string) => {
        if (name === "pglite.preview.vacuum") vacuums += 1;
      },
      mark: () => {},
    };
    return {
      vacuums: () => vacuums,
      stop: () => {
        delete work.__karstWorkSinkV1;
      },
    };
  };

  it("keeps the catalogs at their size over 200 preview leases, by a vacuum after each", async () => {
    const borrowed = await shared.borrow();
    const views = (round: number) => viewsOver("vacuum_item", round);
    const preview = (round: number) =>
      borrowed.port.previewSnapshot({ shapeLocks: [], temporary: views(round) }, (session) =>
        session.execute({
          sql: `select count(*) from vacuum_item_${round}_4`,
          params: [],
          result: "rows",
        }),
      );
    const counted = countVacuums();
    try {
      await rows(
        borrowed,
        "create table public.vacuum_item (id text primary key, label text, amount integer)",
      );
      await preview(0);
      const first = await catalogBytes(borrowed);
      for (let round = 1; round < 200; round += 1) await preview(round);
      const afterPreviews = await catalogBytes(borrowed);
      expect(afterPreviews - first).toBeLessThanOrEqual(64 * 1024);
      expect(counted.vacuums()).toBe(200);

      // The control: the same views, rolled back by write leases, which nothing vacuums after.
      const control = new Error("roll the views back");
      for (let round = 0; round < 200; round += 1) {
        await borrowed.port
          .transaction(async (session) => {
            for (const sql of views(round))
              await session.execute({ sql, params: [], result: "rows" });
            throw control;
          })
          .catch((error: unknown) => {
            if (error !== control) throw error;
          });
      }
      // About 200 x 5 x 3.4 KB.
      expect((await catalogBytes(borrowed)) - afterPreviews).toBeGreaterThan(2 * 1024 * 1024);
    } finally {
      counted.stop();
      await rows(borrowed, "drop table if exists public.vacuum_item");
      await borrowed.close();
    }
  }, 90_000);

  it("vacuums only after the preview leases that made views, and keeps the catalogs at their size as leases that read only metadata interleave", async () => {
    // Its own worker: after the control above left about 3 MB of dead catalog rows on the shared
    // one, its catalogs still grow over the first vacuumed leases.
    const running = await worker();
    const borrowed = await running.borrow();
    const select = (sql: string) => ({ sql, params: [], result: "rows" }) as const;
    // Every lease could make five views; even rounds read one, odd rounds only the saved table.
    const preview = (round: number) =>
      borrowed.port.previewSnapshot(
        { shapeLocks: [], temporary: viewsOver("vacuum_mixed", round) },
        (session, metadata) =>
          round % 2 === 0
            ? session.execute(select(`select count(*) from vacuum_mixed_${round}_4`))
            : metadata.execute(select("select count(*) from public.vacuum_mixed")),
      );
    const counted = countVacuums();
    try {
      await rows(
        borrowed,
        "create table public.vacuum_mixed (id text primary key, label text, amount integer)",
      );
      await preview(0);
      const first = await catalogBytes(borrowed);
      for (let round = 1; round < 200; round += 1) await preview(round);
      expect(counted.vacuums()).toBe(100);
      expect((await catalogBytes(borrowed)) - first).toBeLessThanOrEqual(64 * 1024);
      expect(
        await rows(borrowed, "select relname from pg_catalog.pg_class where relpersistence = 't'"),
      ).toEqual([]);
    } finally {
      counted.stop();
      await borrowed.close();
      await running.server.close();
    }
  }, 90_000);

  it("opens PGlite with Karst' start settings", async () => {
    const borrowed = await shared.borrow();
    try {
      expect(await rows(borrowed, "select current_setting('shared_buffers') as value")).toEqual([
        { value: "16MB" },
      ]);
    } finally {
      await borrowed.close();
    }
  });

  it("selects browser transaction context from the authenticated runtime profile", async () => {
    const running = shared;
    const manifestPath = join(running.root, "browser-runtime-manifest.json");
    const manifest = {
      version: "a".repeat(64),
      pins: {
        npm: Object.fromEntries(
          [
            "@tailwindcss/oxide-wasm32-wasi",
            "lightningcss-wasm",
            "esbuild-wasm",
            "@sqlite.org/sqlite-wasm",
          ].map((name) => [name, { version: "1.0.0", integrity: "sha256-YQ==" }]),
        ),
      },
      packs: [],
      authority: browserRuntimeAuthorityManifest({ readinessMs: 1000, probeMs: 1000 }, []),
    };
    const bytes = JSON.stringify(manifest);
    await writeFile(manifestPath, bytes);
    vi.stubEnv(BROWSER_RUNTIME_PROFILE_ENV, "browser-runtime");
    vi.stubEnv(BROWSER_RUNTIME_BOOT_CONFIG_ENV, manifestPath);
    vi.stubEnv(BROWSER_RUNTIME_IMAGE_VERSION_ENV, "a".repeat(64));
    let borrowed: BorrowedPGlite | undefined;
    try {
      borrowed = await running.borrow();
      await borrowed.port.transaction((session) =>
        session.execute({
          sql: "create table public.browser_boundary (id text primary key)",
          params: [],
          result: "rows",
        }),
      );
      const getStore = vi.spyOn(AsyncLocalStorage.prototype, "getStore").mockImplementation(() => {
        throw new Error("AsyncLocalStorage is unavailable in the browser profile");
      });
      try {
        await borrowed.port.transaction(async (session) => {
          const executor = claimApplicationAssemblyDatabaseSession(session);
          const refusal = new Error("failed action");
          const observed = await executor
            .rollbackBoundary(async () => {
              await Promise.resolve();
              await executor.execute({
                sql: "insert into public.browser_boundary (id) values ($1)",
                params: ["lost"],
                result: "affected-rows",
              });
              throw refusal;
            })
            .catch((error: unknown) => error);
          expect(observed).toBe(refusal);
          await executor.execute({
            sql: "insert into public.browser_boundary (id) values ($1)",
            params: ["disposition"],
            result: "affected-rows",
          });
        });
      } finally {
        getStore.mockRestore();
      }
      expect(await rows(borrowed, "select id from public.browser_boundary order by id")).toEqual([
        { id: "disposition" },
      ]);
    } finally {
      vi.unstubAllEnvs();
      await borrowed?.close();
    }
  }, 90_000);

  it("emits bounded transport metadata without SQL or binding tokens when observed", async () => {
    const trace = channel("karst.pglite.transport.trace.v1");
    const events: unknown[] = [];
    const observe = (event: unknown): void => {
      events.push(event);
    };
    trace.subscribe(observe);
    let running: Awaited<ReturnType<typeof worker>> | undefined;
    let borrowed: BorrowedPGlite | undefined;
    try {
      running = shared;
      borrowed = await running.borrow();
      const secret = "secret_sql_literal_9f03";
      expect(await rows(borrowed, `select '${secret}' as value`)).toEqual([{ value: secret }]);
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "pglite-transport-trace",
          role: "server",
          phase: "request",
          requestKind: "query",
        }),
      );
      expect(events).toContainEqual(
        expect.objectContaining({
          kind: "pglite-transport-trace",
          role: "client",
          phase: "reply-ok",
        }),
      );
      const published = JSON.stringify(events);
      expect(published).not.toContain(secret);
      expect(published).not.toContain(running.binding.token);
    } finally {
      await borrowed?.close();
      trace.unsubscribe(observe);
    }
  }, 90_000);

  it("serializes two borrowers and journal work on one scheduler without nesting a second invocation lease", async () => {
    const running = shared;
    const first = await running.borrow();
    const second = await running.borrow();
    try {
      await first.port.transaction(async (session) => {
        await session.execute({
          sql: "create table public.items (id text primary key, value text not null)",
          params: [],
          result: "rows",
        });
      });

      const entered = deferred<void>();
      const release = deferred<void>();
      const firstTransaction = first.port.transaction(async (session) => {
        await session.execute({
          sql: "insert into public.items (id, value) values ($1, $2)",
          params: ["held", "first"],
          result: "affected-rows",
        });
        entered.resolve();
        await release.promise;
      });
      await entered.promise;

      let secondEntered = false;
      const secondTransaction = second.port.transaction(async (session) => {
        secondEntered = true;
        return session.execute({
          sql: "select value from public.items where id = $1",
          params: ["held"],
          result: "rows",
        });
      });
      await new Promise<void>((resolve) => setImmediate(resolve));
      expect(secondEntered).toBe(false);
      release.resolve();
      await firstTransaction;
      await expect(secondTransaction).resolves.toEqual({
        kind: "rows",
        rows: [{ value: "first" }],
      });

      const journal = createInvocationJournalPg({
        database: first.hostPort,
        reportSystemFault() {},
      });
      const invocationId = mintInvocationId(`inv:transport-${globalThis.crypto.randomUUID()}`);
      const encodedBinding = encodeTransportValue({
        callableId: "write",
        version: "v1",
        meaning: "write",
        effects: { direct: ["store.write"], transitive: [] },
        authorization: { narrowing: ["tenant"] },
        execution: {
          vehicle: "interpreted-rpc-shell",
          meteringPolicy: "tenant-default",
        },
        args: { elements: [] },
        result: { kind: "string" },
      });
      if (!encodedBinding.ok) throw new Error("binding fixture must encode");
      const accepted = journal.accept({
        invocationId,
        callableId: "write",
        version: "v1",
        encodedBinding: encodedBinding.encoded,
        encodedArgs: "karst.server-operation.v1/tuple\n[]",
      });
      await expect(accepted).resolves.toEqual({ ok: true, value: undefined });
      await expect(journal.openAttempt(invocationId)).resolves.toEqual({
        ok: true,
        value: { fence: 1 },
      });
      await expect(journal.get(invocationId)).resolves.toMatchObject({
        phase: "attempting",
        maxFence: 1,
        attempts: [{ fence: 1, status: "open" }],
      });

      // This is the production action trace: accept/open release their journal
      // connections, then the application runner records the attempt through the
      // already-held application transaction. It never waits for a nested lease.
      const imageBinding = createApplicationDatabaseBindingCache().getOrCreate({
        releaseImageId: `b3:${"1".repeat(64)}` as ReleaseImageId,
        entities: [],
        serverTableEntities: undefined,
      });
      const runner = createApplicationTransactionRunner(first.port, imageBinding.binder);
      const encodedResult = encodeTransportValue("done");
      if (!encodedResult.ok) throw new Error("result fixture must encode");
      await expect(
        runner.transactInvocationAttempt(invocationId, 1, async () => ({
          kind: "commit",
          encodedResult: encodedResult.encoded,
        })),
      ).resolves.toEqual({
        ok: true,
        value: { kind: "committed", encodedResult: encodedResult.encoded },
      });

      await first.close();
      await expect(rows(second, "select value from public.items order by id")).resolves.toEqual([
        { value: "first" },
      ]);
    } finally {
      await first.close();
      await second.close();
    }
  }, 90_000);

  it("runs journal statements through the host port and only that port takes a large result", async () => {
    const borrowed = await shared.borrow();
    try {
      const journal = createInvocationJournalPg({
        database: borrowed.hostPort,
        reportSystemFault() {},
      });
      const encodedBinding = encodeTransportValue({
        callableId: "large",
        version: "v1",
        meaning: "large",
        effects: { direct: ["store.write"], transitive: [] },
        authorization: { narrowing: ["tenant"] },
        execution: { vehicle: "interpreted-rpc-shell", meteringPolicy: "tenant-default" },
        args: { elements: [] },
        result: { kind: "string" },
      });
      if (!encodedBinding.ok) throw new Error("binding fixture must encode");
      const encodedArgs = "karst.server-operation.v1/tuple\n[]";
      const accept = async (invocationId: InvocationId) =>
        expect(
          await journal.accept({
            invocationId,
            callableId: "large",
            version: "v1",
            encodedBinding: encodedBinding.encoded,
            encodedArgs,
          }),
        ).toEqual({ ok: true, value: undefined });

      // A result above the application limit commits, and reads back whole.
      const committedId = mintInvocationId(`inv:large-${globalThis.crypto.randomUUID()}`);
      await accept(committedId);
      const large = encodeTransportValue("x".repeat(DATABASE_STATEMENT_MAX_PARAM_BYTES + 1024));
      if (!large.ok) throw new Error("result fixture must encode");
      await expect(journal.openAttempt(committedId)).resolves.toEqual({
        ok: true,
        value: { fence: 1 },
      });
      await expect(
        journal.transactAttempt(committedId, 1, async () => ({
          kind: "commit",
          encodedResult: large.encoded,
        })),
      ).resolves.toEqual({
        ok: true,
        value: { kind: "committed", encodedResult: large.encoded },
      });
      const record = await journal.get(committedId);
      expect(record?.encodedResult).toBe(large.encoded);
      await expect(
        borrowed.port.transaction((session) =>
          session.execute({ sql: "select $1::text", params: [large.encoded], result: "rows" }),
        ),
      ).rejects.toMatchObject({ kind: "statement-limit" });

      // `$3::jsonb` with a JSON string and integer fences reach a failed terminal.
      const failedId = mintInvocationId(`inv:failed-${globalThis.crypto.randomUUID()}`);
      await accept(failedId);
      await expect(journal.openAttempt(failedId)).resolves.toEqual({
        ok: true,
        value: { fence: 1 },
      });
      await expect(journal.rollbackAttempt(failedId, 1)).resolves.toEqual({
        ok: true,
        value: undefined,
      });
      const fault = systemFault4723({
        phase: "attempt",
        invocationId: String(failedId),
        fence: 1,
      });
      await expect(journal.settle(failedId, { kind: "failed", fence: 1, fault })).resolves.toEqual({
        ok: true,
        value: { kind: "failed", fence: 1, fault },
      });
      await expect(journal.get(failedId)).resolves.toMatchObject({
        phase: "settled",
        attempts: [{ fence: 1, status: "rolled-back" }],
        terminal: {
          kind: "failed",
          fence: 1,
          fault: { code: "KST_SERVER_OPERATION_DURABILITY_INVARIANT_BROKEN" },
        },
      });

      // `on conflict do nothing` reports the duplicate, with the frame rolled back.
      await expect(
        journal.accept({
          invocationId: failedId,
          callableId: "large",
          version: "v1",
          encodedBinding: encodedBinding.encoded,
          encodedArgs,
        }),
      ).resolves.toEqual({ ok: false, reason: "duplicate-accept" });
    } finally {
      await borrowed.close();
    }
  }, 90_000);

  /** The request kinds this client sends while `work` runs. */
  async function clientFrames(work: () => Promise<unknown>): Promise<readonly unknown[]> {
    const trace = channel("karst.pglite.transport.trace.v1");
    const frames: unknown[] = [];
    const observe = (event: unknown): void => {
      const row = event as { role?: unknown; phase?: unknown; requestKind?: unknown };
      if (row.role === "client" && row.phase === "request") frames.push(row.requestKind);
    };
    trace.subscribe(observe);
    try {
      await work();
    } finally {
      trace.unsubscribe(observe);
    }
    return frames;
  }

  it("runs a read statement in one frame on a reused connection, and a journal get too", async () => {
    const borrowed = await shared.borrow();
    const select = { sql: "select 1 as one", params: [], result: "rows" } as const;
    try {
      const first = await clientFrames(async () => {
        await expect(borrowed.hostPort.readStatement(select)).resolves.toEqual({
          kind: "rows",
          rows: [{ one: 1 }],
        });
      });
      expect(first).toEqual(["connect", "query"]);
      const later = await clientFrames(() => borrowed.hostPort.readStatement(select));
      expect(later).toEqual(["query"]);

      const journal = createInvocationJournalPg({
        database: borrowed.hostPort,
        reportSystemFault() {},
      });
      const id = mintInvocationId(`inv:frames-${globalThis.crypto.randomUUID()}`);
      const get = await clientFrames(async () => {
        await expect(journal.get(id)).resolves.toBeUndefined();
      });
      expect(get).toEqual(["query"]);

      // Both ports share the source, so the application port reuses that connection.
      expect(await clientFrames(() => borrowed.port.readStatement(select))).toEqual(["query"]);
      // A snapshot takes a lease connection of its own, with its isolation statement, and keeps
      // it: the next lease begins on it, so neither sends `connect` or `release` again.
      const snapshot = () =>
        clientFrames(() => borrowed.hostPort.readSnapshot((session) => session.execute(select)));
      expect(await snapshot()).toEqual(["connect", "begin", "query", "query", "commit"]);
      expect(await snapshot()).toEqual(["begin", "query", "query", "commit"]);
      expect(
        await clientFrames(() => borrowed.port.transaction((session) => session.execute(select))),
      ).toEqual(["begin", "query", "commit"]);
    } finally {
      // The read connection and the kept lease connection.
      expect(await clientFrames(() => borrowed.close())).toEqual(["release", "release"]);
    }
  }, 90_000);

  it("keeps the connection through a rolled-back lease for the next one", async () => {
    const borrowed = await shared.borrow();
    const select = { sql: "select 1 as one", params: [], result: "rows" } as const;
    try {
      expect(
        await clientFrames(() => borrowed.port.transaction((session) => session.execute(select))),
      ).toEqual(["connect", "begin", "query", "commit"]);
      // A body that throws rolls back; the rollback settles, so the connection stays.
      expect(
        await clientFrames(() =>
          borrowed.port
            .transaction(async () => {
              throw new Error("body failed");
            })
            .catch(() => undefined),
        ),
      ).toEqual(["begin", "rollback"]);
      expect(
        await clientFrames(async () => {
          await expect(
            borrowed.port.transaction((session) => session.execute(select)),
          ).resolves.toMatchObject({ rows: [{ one: 1 }] });
        }),
      ).toEqual(["begin", "query", "commit"]);
    } finally {
      await borrowed.close();
    }
  }, 90_000);

  it("refuses a query through a finished lease's session, though a later lease reuses its connection", async () => {
    const borrowed = await shared.borrow();
    try {
      let finished!: Parameters<Parameters<typeof borrowed.source.transaction>[0]>[0];
      await borrowed.source.transaction(async (session) => {
        finished = session;
      });
      // The kept connection now carries no lease: a query must not run outside a transaction.
      await expect(finished.query("select 1 as one")).rejects.toThrow(
        "PGlite transport connection is released",
      );
      // Nor inside the next lease, which runs on that same connection.
      const frames = await clientFrames(() =>
        borrowed.source.transaction(async () => {
          await expect(finished.query("select 1 as one")).rejects.toThrow(
            "PGlite transport connection is released",
          );
        }),
      );
      expect(frames).toEqual(["begin", "commit"]);
    } finally {
      await borrowed.close();
    }
  }, 90_000);

  it("releases the connection of a lease whose commit the server refused", async () => {
    const borrowed = await shared.borrow();
    try {
      // A preview lease's commit is refused as transaction control; the lease rolls back with its
      // release, so the connection is not kept for the next lease.
      const refused = await clientFrames(async () => {
        await expect(
          borrowed.source.transaction(async () => undefined, { preview: true }),
        ).rejects.toMatchObject({ kind: "transaction-control" });
      });
      expect(refused).toEqual(["connect", "begin", "commit", "release"]);
      expect(
        await clientFrames(() =>
          borrowed.source.transaction((session) => session.query("select 1 as one")),
        ),
      ).toEqual(["connect", "begin", "query", "commit"]);
    } finally {
      await borrowed.close();
    }
  }, 90_000);

  it("gives concurrent leases connections of their own, and keeps both", async () => {
    const borrowed = await shared.borrow();
    const lease = () => borrowed.source.transaction((session) => session.query("select 1 as one"));
    try {
      const concurrent = await clientFrames(() => Promise.all([lease(), lease()]));
      expect(concurrent.filter((kind) => kind === "connect")).toHaveLength(2);
      expect(concurrent.filter((kind) => kind === "commit")).toHaveLength(2);
      expect(await clientFrames(() => Promise.all([lease(), lease()]))).not.toContain("connect");
    } finally {
      expect(await clientFrames(() => borrowed.close())).toEqual(["release", "release"]);
    }
  }, 90_000);

  it("shares one connection between concurrent read statements and releases it on close", async () => {
    const borrowed = await shared.borrow();
    const select = { sql: "select 1 as one", params: [], result: "rows" } as const;
    try {
      const frames = await clientFrames(() =>
        Promise.all([borrowed.port.readStatement(select), borrowed.hostPort.readStatement(select)]),
      );
      expect(frames).toEqual(["connect", "query", "query"]);
    } finally {
      const closing = await clientFrames(() => borrowed.close());
      expect(closing).toEqual(["release"]);
    }
  }, 90_000);

  it("reports a failed read statement typed and reads again on the same connection", async () => {
    const borrowed = await shared.borrow();
    try {
      let failure: unknown;
      const frames = await clientFrames(async () => {
        failure = await borrowed.hostPort
          .readStatement({ sql: "select 1 from absent_relation", params: [], result: "rows" })
          .catch((error: unknown) => error);
      });
      expect(frames).toEqual(["connect", "query"]);
      expect(readDatabaseVehicleFailure(failure)).toEqual({
        kind: "undefined-object",
        provider: "pglite",
        operation: "statement",
        sqlstate: "42P01",
      });
      await expect(
        borrowed.hostPort.readStatement({ sql: "select 2 as two", params: [], result: "rows" }),
      ).resolves.toMatchObject({ rows: [{ two: 2 }] });
    } finally {
      await borrowed.close();
    }
  }, 90_000);

  it("refuses a read statement inside a transaction, across ports, with no frame", async () => {
    const borrowed = await shared.borrow();
    try {
      await borrowed.port.transaction(async () => {
        const frames = await clientFrames(async () => {
          await expect(
            borrowed.hostPort.readStatement({ sql: "select 1", params: [], result: "rows" }),
          ).rejects.toMatchObject({ kind: "nested-transaction" });
        });
        expect(frames).toEqual([]);
      });
    } finally {
      await borrowed.close();
    }
  }, 90_000);

  it("reports a read statement after the socket is gone typed, and the journal's named error", async () => {
    const borrowed = await shared.borrow();
    const select = { sql: "select 1 as one", params: [], result: "rows" } as const;
    await borrowed.hostPort.readStatement(select);
    await borrowed.close();
    const failure = await borrowed.hostPort.readStatement(select).catch((error: unknown) => error);
    expect(readDatabaseVehicleFailure(failure)).toEqual({
      kind: "vehicle-fault",
      provider: "pglite",
      operation: "statement",
    });
    const journal = createInvocationJournalPg({
      database: borrowed.hostPort,
      reportSystemFault() {},
    });
    await expect(
      journal.get(mintInvocationId(`inv:gone-${globalThis.crypto.randomUUID()}`)),
    ).rejects.toBeInstanceOf(InvocationJournalReadError);
  }, 90_000);

  it("reads a statement between two borrowers' transactions without seeing uncommitted rows", async () => {
    const reader = await shared.borrow();
    const writer = await shared.borrow();
    const table = `public.read_between_${globalThis.crypto.randomUUID().replaceAll("-", "")}`;
    try {
      await writer.port.transaction((session) =>
        session.execute({ sql: `create table ${table} (id text)`, params: [], result: "rows" }),
      );
      const entered = deferred<void>();
      const finish = deferred<void>();
      const holding = writer.port.transaction(async (session) => {
        await session.execute({
          sql: `insert into ${table} values ('a')`,
          params: [],
          result: "affected-rows",
        });
        entered.resolve();
        await finish.promise;
      });
      await entered.promise;
      let read = false;
      const reading = reader.hostPort
        .readStatement({ sql: `select id from ${table}`, params: [], result: "rows" })
        .then((result) => {
          read = true;
          return result;
        });
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(read).toBe(false);
      finish.resolve();
      await holding;
      await expect(reading).resolves.toMatchObject({ rows: [{ id: "a" }] });
    } finally {
      await reader.close();
      await writer.close();
    }
  }, 90_000);

  it("preserves snapshots, rollback, database values, row modes, affected counts, and SQLSTATE", async () => {
    const running = shared;
    const first = await running.borrow();
    const second = await running.borrow();
    try {
      await first.port.transaction(async (session) => {
        await session.execute({
          sql: `create table public.values_test (
                  id text constraint values_test_pk primary key,
                  payload bytea,
                  at timestamptz,
                  literal text
                )`,
          params: [],
          result: "rows",
        });
      });
      const rolledBack = new Error("rollback requested");
      await expect(
        first.port.transaction(async (session) => {
          await session.execute({
            sql: "insert into public.values_test (id) values ($1)",
            params: ["rolled-back"],
            result: "affected-rows",
          });
          throw rolledBack;
        }),
      ).rejects.toBe(rolledBack);
      expect(await rows(first, "select id from public.values_test")).toEqual([]);

      const binary = Uint8Array.from([0, 1, 127, 255]);
      const at = "2026-09-09T10:11:12.345Z";
      await first.port.transaction(async (session) => {
        const inserted = await session.execute({
          sql: "insert into public.values_test (id, payload, at, literal) values ($1, $2, $3::timestamptz, $4) returning id",
          params: ["kept", binary, at, "\\x00017fff"],
          result: "affected-rows",
          rowMode: "array",
        });
        expect(inserted).toEqual({ kind: "affected-rows", rows: [["kept"]], affectedRows: 1 });
      });
      const values = await rows(
        first,
        "select payload, at, literal, 9007199254740993::bigint as big from public.values_test where id = $1",
        ["kept"],
      );
      expect(values[0]!.payload).toEqual(binary);
      expect(values[0]!.at).toBeInstanceOf(Date);
      expect((values[0]!.at as Date).toISOString()).toBe(at);
      expect(values[0]!.literal).toBe("\\x00017fff");
      expect(values[0]!.big).toBe(9_007_199_254_740_993n);

      const duplicate = await first.port
        .transaction(async (session) => {
          await session.execute({
            sql: "insert into public.values_test (id) values ($1)",
            params: ["kept"],
            result: "affected-rows",
          });
        })
        .catch((error: unknown) => error);
      expect(readDatabaseVehicleFailure(duplicate)).toEqual({
        kind: "unique-constraint",
        provider: "pglite",
        operation: "statement",
        sqlstate: "23505",
        constraint: "values_test_pk",
      });

      const snapshotEntered = deferred<void>();
      const releaseSnapshot = deferred<void>();
      const snapshot = first.port.readSnapshot(async (session) => {
        const before = await session.execute({
          sql: "select count(*)::int as count from public.values_test",
          params: [],
          result: "rows",
        });
        snapshotEntered.resolve();
        await releaseSnapshot.promise;
        const after = await session.execute({
          sql: "select count(*)::int as count from public.values_test",
          params: [],
          result: "rows",
        });
        return { before, after };
      });
      await snapshotEntered.promise;
      const queuedInsert = second.port.transaction((session) =>
        session.execute({
          sql: "insert into public.values_test (id) values ($1)",
          params: ["after-snapshot"],
          result: "affected-rows",
        }),
      );
      releaseSnapshot.resolve();
      await expect(snapshot).resolves.toEqual({
        before: { kind: "rows", rows: [{ count: 1 }] },
        after: { kind: "rows", rows: [{ count: 1 }] },
      });
      await queuedInsert;
    } finally {
      await first.close();
      await second.close();
    }
  }, 90_000);

  it("a caught failed statement aborts the borrowed transaction, and a later commit answers success while PostgreSQL rolls back", async () => {
    const borrowed = await shared.borrow();
    const insert = (id: string) => ({
      sql: "insert into public.aborted_test (id) values ($1)",
      params: [id],
      result: "affected-rows" as const,
    });
    try {
      await borrowed.port.transaction(async (session) => {
        await session.execute({
          sql: "create table public.aborted_test (id text constraint aborted_test_pk primary key)",
          params: [],
          result: "rows",
        });
        await session.execute(insert("seed"));
      });

      const seen: Record<string, unknown> = {};
      const answered = await borrowed.port
        .transaction(async (session) => {
          const executor = claimApplicationAssemblyDatabaseSession(session);
          await executor.execute(insert("lost"));
          seen.beforeFailure = executor.transactionAborted();
          seen.failed = readDatabaseVehicleFailure(
            await executor.execute(insert("seed")).catch((error: unknown) => error),
          );
          seen.afterFailure = executor.transactionAborted();
          seen.nextStatement = readDatabaseVehicleFailure(
            await executor
              .execute({ sql: "select 1", params: [], result: "rows" })
              .catch((error: unknown) => error),
          );
          seen.afterNextStatement = executor.transactionAborted();
          return "returned";
        })
        .catch((error: unknown) => error);
      expect({ ...seen, answered }).toEqual({
        beforeFailure: false,
        failed: {
          kind: "unique-constraint",
          provider: "pglite",
          operation: "statement",
          sqlstate: "23505",
          constraint: "aborted_test_pk",
        },
        afterFailure: true,
        nextStatement: {
          kind: "vehicle-fault",
          provider: "pglite",
          operation: "statement",
          sqlstate: "25P02",
        },
        afterNextStatement: true,
        // COMMIT in an aborted transaction is not an error: PostgreSQL ends it as ROLLBACK, so the
        // port answers the callback's value. The session's readers refuse before they reach it.
        answered: "returned",
      });
      expect(await rows(borrowed, "select id from public.aborted_test order by id")).toEqual([
        { id: "seed" },
      ]);

      // A rollback to an earlier savepoint restores the transaction, and its commit keeps the rows.
      await borrowed.port.transaction(async (session) => {
        const executor = claimApplicationAssemblyDatabaseSession(session);
        await executor.execute(insert("kept-before"));
        const savepoint = await executor.operationSavepoint();
        await executor.execute(insert("seed")).catch(() => undefined);
        expect(executor.transactionAborted()).toBe(true);
        await savepoint.rollback();
        expect(executor.transactionAborted()).toBe(false);
        await executor.execute(insert("kept-after"));
      });
      expect(await rows(borrowed, "select id from public.aborted_test order by id")).toEqual([
        { id: "kept-after" },
        { id: "kept-before" },
        { id: "seed" },
      ]);

      // Authored code that catches the failure meets the session's reader, not the database.
      let statements = 0;
      const refused = await borrowed.port
        .transaction(async (session) => {
          const executor = claimApplicationAssemblyDatabaseSession(session);
          const query = Object.assign(
            async () => {
              statements += 1;
              await executor.execute(insert("seed"));
              return [];
            },
            { transactionAborted: () => executor.transactionAborted() },
          );
          return invokeApplicationDatabaseWorker(query, async (databaseQuery) => {
            const packet = { operation: { kind: "select" } } as never;
            await Promise.resolve(databaseQuery!(packet)).catch(() => undefined);
            return Promise.resolve(databaseQuery!(packet)).catch((error: unknown) => error);
          });
        })
        .catch((error: unknown) => error);
      expect(statements).toBe(1);
      expect(refused).toMatchObject({ code: "KST_REQUEST_TRANSACTION_ABORTED", fault: "user" });
    } finally {
      await borrowed.close();
    }
  }, 90_000);

  it("serializes concurrent project and task reads inside the same snapshot lease", async () => {
    const bothReceived = deferred<void>();
    let parallel = false;
    let received = 0;
    const trace = channel("karst.pglite.transport.trace.v1");
    const observe = (event: unknown): void => {
      const row = event as { role?: unknown; phase?: unknown; requestKind?: unknown };
      if (
        parallel &&
        row.role === "server" &&
        row.phase === "request" &&
        row.requestKind === "query" &&
        ++received === 2
      ) {
        bothReceived.resolve();
      }
    };
    trace.subscribe(observe);
    const running = await worker(async (point) => {
      if (parallel && point === "query-started") await bothReceived.promise;
    });
    const borrowed = await running.borrow();
    try {
      await borrowed.port.transaction(async (session) => {
        await session.execute({
          sql: "create table public.projects (id text primary key, name text)",
          params: [],
          result: "rows",
        });
        await session.execute({
          sql: "create table public.tasks (id text primary key, title text)",
          params: [],
          result: "rows",
        });
        await session.execute({
          sql: "insert into public.projects values ('a', 'Atlas'), ('b', 'Beacon')",
          params: [],
          result: "affected-rows",
        });
      });
      const result = await borrowed.port.readSnapshot(async (session) => {
        await session.execute({ sql: "select 1", params: [], result: "rows" });
        parallel = true;
        return Promise.allSettled([
          session.execute({
            sql: "select id, name from public.projects order by name",
            params: [],
            result: "rows",
          }),
          session.execute({
            sql: "select id, title from public.tasks order by title",
            params: [],
            result: "rows",
          }),
        ]);
      });
      expect(result).toEqual([
        {
          status: "fulfilled",
          value: {
            kind: "rows",
            rows: [
              { id: "a", name: "Atlas" },
              { id: "b", name: "Beacon" },
            ],
          },
        },
        { status: "fulfilled", value: { kind: "rows", rows: [] } },
      ]);
      const ordered = await borrowed.source.transaction((session) =>
        Promise.all([
          session.query("insert into public.projects values ('c', 'Cedar') returning name"),
          session.query("select count(*)::int as count from public.projects"),
        ]),
      );
      expect(ordered.map((row) => row.rows)).toEqual([[{ name: "Cedar" }], [{ count: 3 }]]);
      expect(await rows(borrowed, "select count(*)::int as count from public.projects")).toEqual([
        { count: 3 },
      ]);
    } finally {
      bothReceived.resolve();
      trace.unsubscribe(observe);
      await borrowed.close();
      await running.server.close();
    }
  }, 90_000);

  it("rolls back a disconnected lease and treats a lost commit acknowledgement as uncertain", async () => {
    const commitApplied = deferred<void>();
    let interceptCommit = false;
    const running = await worker(async (point) => {
      if (point === "commit-applied-before-reply" && interceptCommit) {
        interceptCommit = false;
        commitApplied.resolve();
        return "disconnect";
      }
    });
    const first = await running.borrow();
    const observer = await running.borrow();
    try {
      await first.port.transaction((session) =>
        session.execute({
          sql: "create table public.disconnect_test (id text primary key)",
          params: [],
          result: "rows",
        }),
      );

      const entered = deferred<void>();
      const hold = deferred<void>();
      const disconnected = first.port.transaction(async (session) => {
        await session.execute({
          sql: "insert into public.disconnect_test (id) values ($1)",
          params: ["must-rollback"],
          result: "affected-rows",
        });
        entered.resolve();
        await hold.promise;
      });
      await entered.promise;
      await first.close();
      hold.resolve();
      await expect(disconnected).rejects.toBeDefined();
      expect(await rows(observer, "select id from public.disconnect_test")).toEqual([]);

      const committing = await running.borrow();
      interceptCommit = true;
      const uncertain = committing.port
        .transaction((session) =>
          session.execute({
            sql: "insert into public.disconnect_test (id) values ($1)",
            params: ["committed"],
            result: "affected-rows",
          }),
        )
        .catch((error: unknown) => error);
      await commitApplied.promise;
      await committing.close();
      const failure = await uncertain;
      expect(readDatabaseVehicleFailure(failure)).toMatchObject({
        kind: "vehicle-fault",
        provider: "pglite",
        operation: "commit",
      });
      expect(await rows(observer, "select id from public.disconnect_test")).toEqual([
        { id: "committed" },
      ]);
    } finally {
      await first.close();
      await observer.close();
      await running.server.close();
    }
  }, 90_000);

  it("refuses a result past the frame bound in a lease, and the client serves on", async () => {
    const running = await worker();
    const borrowed = await running.borrow();
    const past = `select repeat('x', ${65 * 1024 * 1024}) as big`;
    const insert = (id: number) => ({
      sql: "insert into public.frame_test (id) values ($1)",
      params: [id],
      result: "affected-rows" as const,
    });
    try {
      await rows(borrowed, "create table public.frame_test (id integer primary key)");
      await expect(
        borrowed.port.transaction(async (session) => {
          await session.execute(insert(1));
          await session.execute({ sql: past, params: [], result: "rows" });
        }),
      ).rejects.toMatchObject({ kind: "statement-limit" });
      // PostgreSQL saw no failure here, so only the server can keep this write from committing.
      let refused: unknown;
      const frames = await clientFrames(async () => {
        refused = await borrowed.port
          .transaction(async (session) => {
            await session.execute(insert(2));
            await session.execute({ sql: past, params: [], result: "rows" }).catch(() => undefined);
          })
          .catch((error: unknown) => error);
      });
      expect(readDatabaseVehicleFailure(refused)).toMatchObject({
        kind: "vehicle-fault",
        provider: "pglite",
        operation: "commit",
      });
      // The refused commit's connection is released, not kept: the next lease connects anew.
      expect(frames.slice(-2)).toEqual(["commit", "release"]);
      expect(await clientFrames(() => rows(borrowed, "select id from public.frame_test"))).toEqual([
        "connect",
        "begin",
        "query",
        "commit",
      ]);
      expect(await rows(borrowed, "select id from public.frame_test")).toEqual([]);
    } finally {
      await borrowed.close();
      await running.server.close();
    }
  }, 120_000);

  it("finishes an in-flight query rollback before admitting the next borrower", async () => {
    const queryStarted = deferred<void>();
    const releaseQuery = deferred<void>();
    let interceptQuery = false;
    const running = await worker(async (point) => {
      if (point === "query-started" && interceptQuery) {
        interceptQuery = false;
        queryStarted.resolve();
        await releaseQuery.promise;
      }
    });
    const disconnected = await running.borrow();
    const next = await running.borrow();
    try {
      await disconnected.port.transaction((session) =>
        session.execute({
          sql: "create table public.inflight_disconnect (id text primary key)",
          params: [],
          result: "rows",
        }),
      );
      interceptQuery = true;
      const transaction = disconnected.port
        .transaction((session) =>
          session.execute({
            sql: "insert into public.inflight_disconnect (id) values ($1)",
            params: ["must-rollback"],
            result: "affected-rows",
          }),
        )
        .catch((error: unknown) => error);
      await queryStarted.promise;
      const close = disconnected.close();
      await new Promise<void>((resolve) => setImmediate(resolve));
      releaseQuery.resolve();
      await close;
      expect(await transaction).toBeInstanceOf(Error);
      expect(await rows(next, "select id from public.inflight_disconnect")).toEqual([]);
      await expect(
        next.port.transaction((session) =>
          session.execute({
            sql: "insert into public.inflight_disconnect (id) values ($1)",
            params: ["next"],
            result: "affected-rows",
          }),
        ),
      ).resolves.toMatchObject({ affectedRows: 1 });
    } finally {
      releaseQuery.resolve();
      await disconnected.close();
      await next.close();
      await running.server.close();
    }
  }, 90_000);

  it("refuses a stale lease instead of executing it as an autocommit query", async () => {
    const running = shared;
    const observer = await running.borrow();
    const client = await rawClient(running.server.socketPath);
    try {
      await observer.port.transaction((session) =>
        session.execute({
          sql: "create table public.stale_lease (id text primary key)",
          params: [],
          result: "rows",
        }),
      );
      expect(await client.request({ kind: "bind", binding: running.binding })).toMatchObject({
        ok: true,
      });
      const connected = await client.request({ kind: "connect" });
      const connectionId = (connected as { value: { connectionId: string } }).value.connectionId;
      const begun = await client.request({ kind: "begin", connectionId });
      const leaseId = (begun as { value: { leaseId: string } }).value.leaseId;
      expect(await client.request({ kind: "commit", connectionId, leaseId })).toMatchObject({
        ok: true,
      });
      expect(
        await client.request({
          kind: "query",
          connectionId,
          leaseId,
          sql: "insert into public.stale_lease (id) values ('wrong')",
        }),
      ).toMatchObject({ ok: false, failure: { operation: "query" } });
      expect(await rows(observer, "select id from public.stale_lease")).toEqual([]);
    } finally {
      await client.close();
      await observer.close();
    }
  }, 90_000);

  it.each(["release", "disconnect"] as const)(
    "%s cancels queued queries and rolls back before the next borrower",
    async (cleanup) => {
      const queryStarted = deferred<void>();
      const queuedReceived = deferred<void>();
      const settlementReceived = deferred<void>();
      const disconnected = deferred<void>();
      const releaseQuery = deferred<void>();
      let hold = false;
      let started = 0;
      let heldLease: string | undefined;
      let activeSocket: unknown;
      const running = await worker(async (point, leaseId) => {
        if (
          hold &&
          point === "query-started" &&
          (heldLease === undefined || heldLease === leaseId)
        ) {
          heldLease = leaseId;
          started += 1;
          queryStarted.resolve();
          await releaseQuery.promise;
        }
      });
      const observer = await running.borrow();
      const client = await rawClient(running.server.socketPath);
      const trace = channel("karst.pglite.transport.trace.v1");
      const observe = (event: unknown): void => {
        const row = event as {
          role?: unknown;
          phase?: unknown;
          requestId?: unknown;
          requestKind?: unknown;
          socketId?: unknown;
        };
        if (!hold || row.role !== "server") return;
        if (row.phase === "socket-close" && row.socketId === activeSocket) disconnected.resolve();
        if (row.phase !== "request") return;
        if (row.requestId === 4 && row.requestKind === "query") activeSocket = row.socketId;
        if (row.requestId === 5 && row.requestKind === "query") queuedReceived.resolve();
        if (row.requestId === 6 && row.requestKind === "release") settlementReceived.resolve();
      };
      trace.subscribe(observe);
      try {
        await observer.port.transaction((session) =>
          session.execute({
            sql: "create table public.queued_cleanup (id text primary key)",
            params: [],
            result: "rows",
          }),
        );
        expect(await client.request({ kind: "bind", binding: running.binding })).toMatchObject({
          ok: true,
        });
        const connected = await client.request({ kind: "connect" });
        const connectionId = (connected as { value: { connectionId: string } }).value.connectionId;
        const begun = await client.request({ kind: "begin", connectionId });
        const leaseId = (begun as { value: { leaseId: string } }).value.leaseId;
        hold = true;
        const first = client
          .request({
            kind: "query",
            connectionId,
            leaseId,
            sql: "insert into public.queued_cleanup values ('running')",
          })
          .catch((error) => error);
        await queryStarted.promise;
        const queued = client
          .request({
            kind: "query",
            connectionId,
            leaseId,
            sql: "insert into public.queued_cleanup values ('queued')",
          })
          .catch((error) => error);
        await queuedReceived.promise;
        let nextEntered = false;
        const next = observer.port.transaction(async (session) => {
          nextEntered = true;
          return session.execute({
            sql: "select id from public.queued_cleanup",
            params: [],
            result: "rows",
          });
        });
        void next.catch(() => undefined);
        const closing =
          cleanup === "release"
            ? client.request({ kind: "release", connectionId })
            : client.close();
        if (cleanup === "release") await settlementReceived.promise;
        else {
          await closing;
          await disconnected.promise;
        }
        expect(nextEntered).toBe(false);
        releaseQuery.resolve();
        if (cleanup === "release") {
          expect(await closing).toMatchObject({ ok: true });
          expect(await first).toMatchObject({ ok: true });
          expect(await queued).toMatchObject({ ok: false, failure: { operation: "query" } });
        } else {
          expect(await first).toBeInstanceOf(Error);
          expect(await queued).toBeInstanceOf(Error);
        }
        expect(started).toBe(1);
        expect(await next).toEqual({ kind: "rows", rows: [] });
      } finally {
        releaseQuery.resolve();
        trace.unsubscribe(observe);
        await client.close();
        await observer.close();
        await running.server.close();
      }
    },
    90_000,
  );

  it("holds the idle hook busy through the open and every database operation, a lease included", async () => {
    // The worker trims free malloc when this hook idles; it must never idle inside an operation.
    let busy = 0;
    let idled = 0;
    const idle: ServiceIdleV1 = {
      quiet: () => Promise.resolve(),
      busy() {
        busy += 1;
        let released = false;
        return () => {
          if (released) return;
          released = true;
          busy -= 1;
          if (busy === 0) idled += 1;
        };
      },
    };
    let busyDuringQuery: number | undefined;
    const running = await worker((point) => {
      if (point === "query-started") busyDuringQuery = busy;
    }, idle);
    expect({ busy, idled }).toEqual({ busy: 0, idled: 1 });
    const client = await rawClient(running.server.socketPath);
    try {
      expect(await client.request({ kind: "bind", binding: running.binding })).toMatchObject({
        ok: true,
      });
      const connected = await client.request({ kind: "connect" });
      const connectionId = (connected as { value: { connectionId: string } }).value.connectionId;
      const begun = await client.request({ kind: "begin", connectionId });
      const leaseId = (begun as { value: { leaseId: string } }).value.leaseId;
      expect(busy).toBe(1);
      expect(
        await client.request({ kind: "query", connectionId, leaseId, sql: "select 1 as n" }),
      ).toMatchObject({ ok: true });
      expect({ busyDuringQuery, busy }).toEqual({ busyDuringQuery: 1, busy: 1 });
      expect(await client.request({ kind: "commit", connectionId, leaseId })).toMatchObject({
        ok: true,
      });
      await vi.waitFor(() => expect({ busy, idled }).toEqual({ busy: 0, idled: 2 }));
      expect(
        await client.request({ kind: "query", connectionId, sql: "select 2 as n" }),
      ).toMatchObject({ ok: true, value: { rows: [{ n: 2 }] } });
      await vi.waitFor(() => expect({ busy, idled }).toEqual({ busy: 0, idled: 3 }));
    } finally {
      await client.close();
      await running.server.close();
    }
  }, 90_000);

  it("admits an awaited second query after the first reply reaches the client", async () => {
    const queryStarted = deferred<void>();
    const releaseQuery = deferred<void>();
    let holdQuery = false;
    const running = await worker(async (point) => {
      if (point !== "query-started" || !holdQuery) return;
      holdQuery = false;
      queryStarted.resolve();
      await releaseQuery.promise;
    });
    const client = await rawClient(running.server.socketPath);
    const replyWritten = deferred<void>();
    const releaseWrite = deferred<void>();
    const originalSend = PGliteTransportFrameWriter.prototype.send;
    const send = vi
      .spyOn(PGliteTransportFrameWriter.prototype, "send")
      .mockImplementation(function (this: PGliteTransportFrameWriter, value: unknown) {
        const written = originalSend.call(this, value);
        const reply = value as Partial<PGliteTransportReplyV1>;
        if (reply.kind !== "reply" || reply.requestId !== 4 || reply.ok !== true) return written;
        return written.then(async () => {
          replyWritten.resolve();
          await releaseWrite.promise;
        });
      });
    try {
      expect(await client.request({ kind: "bind", binding: running.binding })).toMatchObject({
        ok: true,
      });
      const connected = await client.request({ kind: "connect" });
      const connectionId = (connected as { value: { connectionId: string } }).value.connectionId;
      const begun = await client.request({ kind: "begin", connectionId });
      const leaseId = (begun as { value: { leaseId: string } }).value.leaseId;
      const first = client.request({ kind: "query", connectionId, leaseId, sql: "select 1 as n" });
      await replyWritten.promise;
      expect(await first).toMatchObject({ ok: true, value: { rows: [{ n: 1 }] } });
      expect(
        await client.request({
          kind: "query",
          connectionId,
          leaseId,
          sql: "select 2 as n",
        }),
      ).toMatchObject({ ok: true, value: { rows: [{ n: 2 }] } });
      holdQuery = true;
      const third = client.request({ kind: "query", connectionId, leaseId, sql: "select 3 as n" });
      await queryStarted.promise;
      const fourth = client.request({
        kind: "query",
        connectionId,
        leaseId,
        sql: "select 4 as n",
      });
      releaseQuery.resolve();
      expect(await third).toMatchObject({ ok: true, value: { rows: [{ n: 3 }] } });
      expect(await fourth).toMatchObject({ ok: true, value: { rows: [{ n: 4 }] } });
    } finally {
      releaseQuery.resolve();
      releaseWrite.resolve();
      send.mockRestore();
      await client.close();
      await running.server.close();
    }
  }, 90_000);

  it.each(["commit", "rollback"] as const)(
    "admits a new lease after the prior %s reply reaches the client",
    async (kind) => {
      const running = shared;
      const client = await rawClient(running.server.socketPath);
      const replyWritten = deferred<void>();
      const releaseWrite = deferred<void>();
      const nextBeginReceived = deferred<void>();
      const trace = channel("karst.pglite.transport.trace.v1");
      const observe = (event: unknown): void => {
        const row = event as {
          role?: unknown;
          phase?: unknown;
          requestKind?: unknown;
          requestId?: unknown;
        };
        if (
          row.role === "server" &&
          row.phase === "request" &&
          row.requestKind === "begin" &&
          row.requestId === 5
        )
          nextBeginReceived.resolve();
      };
      trace.subscribe(observe);
      const originalSend = PGliteTransportFrameWriter.prototype.send;
      const send = vi
        .spyOn(PGliteTransportFrameWriter.prototype, "send")
        .mockImplementation(function (this: PGliteTransportFrameWriter, value: unknown) {
          const written = originalSend.call(this, value);
          const reply = value as Partial<PGliteTransportReplyV1>;
          if (reply.kind !== "reply" || reply.requestId !== 4 || reply.ok !== true) return written;
          return written.then(async () => {
            replyWritten.resolve();
            await releaseWrite.promise;
          });
        });
      try {
        expect(await client.request({ kind: "bind", binding: running.binding })).toMatchObject({
          ok: true,
        });
        const connected = await client.request({ kind: "connect" });
        const connectionId = (connected as { value: { connectionId: string } }).value.connectionId;
        const begun = await client.request({ kind: "begin", connectionId });
        const leaseId = (begun as { value: { leaseId: string } }).value.leaseId;
        const settlement = client.request({ kind, connectionId, leaseId });
        await replyWritten.promise;
        expect(await settlement).toMatchObject({ ok: true });
        const nextBegin = client.request({ kind: "begin", connectionId });
        await nextBeginReceived.promise;
        releaseWrite.resolve();
        expect(await nextBegin).toMatchObject({
          ok: true,
          value: { leaseId: expect.any(String) },
        });
      } finally {
        releaseWrite.resolve();
        trace.unsubscribe(observe);
        send.mockRestore();
        await client.close();
      }
    },
    90_000,
  );
});

describe("the frame server and one client's end", () => {
  const binding: PGliteWorkerBindingV1 = Object.freeze({
    revision: 1,
    projectInstanceId: "local-app:ends",
    incarnation: "1",
    token: "a".repeat(32),
    manifestDigest: "b3:ends",
  });

  /** A client's channel. Once broken, a write fails as a dead peer's does. */
  function channel() {
    const replies: PGliteTransportReplyV1[] = [];
    const decoder = new PGliteTransportFrameDecoder();
    const waiting: (() => void)[] = [];
    let broken = false;
    let brokenWrites = 0;
    const socket = new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        if (broken) {
          brokenWrites += 1;
          done(Object.assign(new Error("write EPIPE"), { code: "EPIPE" }));
          return;
        }
        for (const frame of decoder.push(chunk as Buffer)) {
          replies.push(ownPGliteTransportReply(frame));
        }
        for (const wake of waiting.splice(0)) wake();
        done();
      },
    });
    socket.on("error", () => undefined);
    let requestId = 0;
    return {
      socket,
      replies,
      breakWrites: () => {
        broken = true;
      },
      brokenWrites: () => brokenWrites,
      send(value: Readonly<Record<string, unknown>>): number {
        requestId += 1;
        socket.push(encodePGliteTransportFrame({ revision: 1, requestId, ...value }));
        return requestId;
      },
      async reply(id: number): Promise<any> {
        for (;;) {
          const found = replies.find((row) => row.requestId === id);
          if (found !== undefined) return found;
          await new Promise<void>((resolve) => waiting.push(resolve));
        }
      },
    };
  }
  type Client = ReturnType<typeof channel>;

  const lease = async (client: Client) => {
    await client.reply(client.send({ kind: "bind", binding }));
    const connected = await client.reply(client.send({ kind: "connect" }));
    const connectionId = connected.value.connectionId as string;
    const begun = await client.reply(client.send({ kind: "begin", connectionId, mode: "write" }));
    return { connectionId, leaseId: begun.value.leaseId as string };
  };

  /** Each settlement and refused begin waits for `release`, as a Worker's round trip does. */
  async function serving(failedSettlementKeepsServing: boolean) {
    let release = (): void => undefined;
    let refuseBegin = false;
    const gate = () =>
      new Promise<void>((resolve) => {
        release = resolve;
      });
    const query = deferred<PGliteWorkerResult>();
    let querying = false;
    const database: PGliteWorkerDatabase = {
      waitReady: Promise.resolve(),
      exec: async () => undefined,
      query: async (sql) => {
        if (sql === "select 1 as ready") return { rows: [] };
        querying = true;
        return query.promise;
      },
      async transaction(callback) {
        if (refuseBegin) {
          refuseBegin = false;
          await gate();
          throw new Error("begin refused");
        }
        try {
          const result = await callback({ query: async () => ({ rows: [] }) });
          await gate();
          return result;
        } catch (error) {
          await gate();
          throw error;
        }
      },
      close: async () => undefined,
    };
    let connect!: (socket: Duplex) => void;
    const accepted: Duplex[] = [];
    const server = await startPGliteWorkerServer({
      dataDir: "unused",
      socketPath: "unused",
      binding,
      database,
      bootDdl: "applied-at-open",
      failedSettlementKeepsServing,
      publish: async (onConnection) => {
        connect = (socket) => {
          accepted.push(socket);
          onConnection(socket);
        };
        return {
          socketPath: "unused",
          close: async () => {
            for (const socket of accepted) socket.destroy();
          },
        } as never;
      },
    });
    let failed: Error | undefined;
    void server.failed.then((error) => {
      failed = error;
    });
    return {
      server,
      query,
      querying: () => querying,
      failed: () => failed,
      refuseNextBegin: () => {
        refuseBegin = true;
      },
      release: () => release(),
      client: (): Client => {
        const client = channel();
        connect(client.socket);
        return client;
      },
    };
  }

  describe.each([
    ["PGlite's", false],
    ["SQLite's", true],
  ])("on %s server", (_label, keepsServing) => {
    it.each(["rollback", "commit"] as const)(
      "survives a %s reply it cannot write",
      async (settlement) => {
        const running = await serving(keepsServing);
        const dying = running.client();
        const { connectionId, leaseId } = await lease(dying);
        dying.send({ kind: settlement, connectionId, leaseId });
        await new Promise((resolve) => setImmediate(resolve));
        dying.breakWrites();
        running.release();
        await vi.waitFor(() => expect(dying.brokenWrites()).toBe(1));
        await new Promise((resolve) => setImmediate(resolve));
        expect(running.failed()).toBeUndefined();

        const next = running.client();
        const held = await lease(next);
        expect(held.leaseId).toEqual(expect.any(String));
        next.send({ kind: "rollback", ...held });
        await new Promise((resolve) => setImmediate(resolve));
        running.release();
        await running.server.close();
      },
    );

    it("survives a refused begin it cannot answer", async () => {
      const running = await serving(keepsServing);
      const dying = running.client();
      await dying.reply(dying.send({ kind: "bind", binding }));
      const connected = await dying.reply(dying.send({ kind: "connect" }));
      running.refuseNextBegin();
      dying.send({ kind: "begin", connectionId: connected.value.connectionId, mode: "write" });
      await new Promise((resolve) => setImmediate(resolve));
      dying.breakWrites();
      running.release();
      await vi.waitFor(() => expect(dying.brokenWrites()).toBe(1));
      await new Promise((resolve) => setImmediate(resolve));
      expect(running.failed()).toBeUndefined();
      await running.server.close();
    });

    it("answers the release of a connection whose begin the database refused", async () => {
      const running = await serving(keepsServing);
      const client = running.client();
      await client.reply(client.send({ kind: "bind", binding }));
      const connected = await client.reply(client.send({ kind: "connect" }));
      const connectionId = connected.value.connectionId as string;
      running.refuseNextBegin();
      const begun = client.send({ kind: "begin", connectionId, mode: "write" });
      await new Promise((resolve) => setImmediate(resolve));
      running.release();
      expect(await client.reply(begun)).toMatchObject({
        ok: false,
        failure: { operation: "begin" },
      });
      const released = client.send({ kind: "release", connectionId });
      const answer = await Promise.race([
        client.reply(released),
        new Promise((resolve) => setTimeout(() => resolve("no answer"), 2_000)),
      ]);
      expect(answer).toMatchObject({ ok: true });
      await running.server.close();
    });

    it("answers a release sent while the database refuses its begin", async () => {
      const running = await serving(keepsServing);
      const client = running.client();
      await client.reply(client.send({ kind: "bind", binding }));
      const connected = await client.reply(client.send({ kind: "connect" }));
      const connectionId = connected.value.connectionId as string;
      running.refuseNextBegin();
      const begun = client.send({ kind: "begin", connectionId, mode: "write" });
      await new Promise((resolve) => setImmediate(resolve));
      // The begin is inside the database now, so the release waits on it.
      const released = client.send({ kind: "release", connectionId });
      await new Promise((resolve) => setImmediate(resolve));
      running.release();
      expect(await client.reply(begun)).toMatchObject({ ok: false });
      const answer = await Promise.race([
        client.reply(released),
        new Promise((resolve) => setTimeout(() => resolve("no answer"), 2_000)),
      ]);
      expect(answer).toMatchObject({ ok: true });
      await running.server.close();
    });

    it("survives a cancelled begin it cannot answer", async () => {
      const running = await serving(keepsServing);
      const holder = running.client();
      const held = await lease(holder);
      const dying = running.client();
      await dying.reply(dying.send({ kind: "bind", binding }));
      const connected = await dying.reply(dying.send({ kind: "connect" }));
      const connectionId = connected.value.connectionId as string;
      dying.send({ kind: "begin", connectionId, mode: "write" });
      dying.send({ kind: "release", connectionId });
      await new Promise((resolve) => setImmediate(resolve));
      dying.breakWrites();
      holder.send({ kind: "rollback", ...held });
      await new Promise((resolve) => setImmediate(resolve));
      running.release();
      await vi.waitFor(() => expect(dying.brokenWrites()).toBe(1));
      await new Promise((resolve) => setImmediate(resolve));
      expect(running.failed()).toBeUndefined();
      await running.server.close();
    });

    it("writes the failure a stopped database just answered before close destroys its socket", async () => {
      const running = await serving(keepsServing);
      const client = running.client();
      await client.reply(client.send({ kind: "bind", binding }));
      const connected = await client.reply(client.send({ kind: "connect" }));
      const asked = client.send({
        kind: "query",
        connectionId: connected.value.connectionId,
        sql: "insert into t values (1)",
      });
      await vi.waitFor(() => expect(running.querying()).toBe(true));
      // One turn, as a Worker's fatal rejects what is pending and resolves its `stopped`.
      running.query.reject(
        Object.assign(new Error("quota"), { code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" }),
      );
      await running.server.close();
      expect(client.replies.find((row) => row.requestId === asked)).toMatchObject({
        ok: false,
        failure: { operation: "query", sqlstate: "53100" },
      });
    });
  });
});

/**
 * The frame server over the SQLite core on `node:sqlite`, since sqlite-wasm cannot run here. It stands
 * where `openBrowserSqliteRemote` does: the core answers each frame, as it does in the Worker.
 */
function sqliteDatabaseOverCore(path: string, projectInstanceId: string): PGliteWorkerDatabase {
  const db = new DatabaseSync(path, { timeout: 0 });
  const connection: SqliteConnection = {
    journalMode: "wal",
    backendId: "transport-test",
    get isOpen() {
      return db.isOpen;
    },
    get isTransaction() {
      return db.isTransaction;
    },
    prepare: (sql) => db.prepare(sql) as SqliteStatement,
    exec: (sql) => {
      db.exec(sql);
    },
    function: (name, implementation) => {
      db.function(name, implementation);
    },
    close: () => {
      db.close();
    },
    yield: () => new Promise<void>((resolve) => setImmediate(resolve)),
  };
  prepareSqliteConnection(connection, { path, projectInstanceId });
  const source = sourceOverConnection(connection, 0);
  const statement =
    (run: SerializedDatabaseSession["run"]): PGliteWorkerSession["query"] =>
    (sql, params, options) =>
      run(
        sql,
        (params ?? []) as Parameters<SerializedDatabaseSession["run"]>[1],
        options?.rowMode ?? "object",
        options?.expectation ?? "rows",
      ) as ReturnType<PGliteWorkerSession["query"]>;
  const statements = (session: SerializedDatabaseSession): PGliteWorkerSession => ({
    query: statement(session.run),
    control: (sql) => session.control(sql),
  });
  return {
    waitReady: Promise.resolve(),
    exec: () => Promise.reject(new TypeError("no exec")),
    query: (sql, params, options) =>
      source.serialized(() => statement(source.run)(sql, params, options)),
    transaction: (callback, options) =>
      source.serialized(async () => {
        let result: unknown;
        const body = async (session: SerializedDatabaseSession): Promise<void> => {
          result = await callback(statements(session));
        };
        if (options?.mode === "snapshot") await source.snapshot(body);
        else if (options?.mode === "preview") await source.preview(body);
        else {
          await source.transaction(
            body,
            options?.foreignKeys === undefined ? undefined : { foreignKeys: options.foreignKeys },
          );
        }
        return result as never;
      }),
    close: async () => source.close(),
  };
}

describe("the frames over a SQLite source", () => {
  async function sqliteWorker(
    checkpoint?: Parameters<typeof startPGliteWorkerServer>[0]["checkpoint"],
  ) {
    const root = await mkdtemp(join(tmpdir(), "karst-sqlite-transport-"));
    roots.push(root);
    const suffix = globalThis.crypto.randomUUID().replaceAll("-", "");
    const binding: PGliteWorkerBindingV1 = Object.freeze({
      revision: 1,
      projectInstanceId: `local-app:${suffix}`,
      incarnation: "1",
      token: suffix,
      manifestDigest: `b3:${suffix}`,
    });
    const socketPath = join(root, "sqlite.sock");
    const server = await startPGliteWorkerServer({
      dataDir: root,
      socketPath,
      binding,
      database: sqliteDatabaseOverCore(join(root, "data.sqlite"), binding.projectInstanceId),
      bootDdl: "applied-at-open",
      failedSettlementKeepsServing: true,
      previewEndedByDatabase: true,
      ...(checkpoint === undefined ? {} : { checkpoint }),
    });
    return {
      socketPath,
      binding,
      server,
      borrow: () => connectBorrowedSqliteStore({ socketPath, binding }),
    };
  }

  type Borrowed = Awaited<ReturnType<Awaited<ReturnType<typeof sqliteWorker>>["borrow"]>>;

  const write = (borrowed: Borrowed, sql: string, params: readonly unknown[] = []) =>
    borrowed.port.transaction((session) =>
      session.execute({ sql, params: params as never, result: "affected-rows" }),
    );
  const read = async (borrowed: Borrowed, sql: string) =>
    (await borrowed.port.readStatement({ sql, params: [], result: "rows" })).rows;

  it("keeps each value's SQLite type, row modes and affected counts", async () => {
    const running = await sqliteWorker();
    const borrowed = await running.borrow();
    try {
      await write(borrowed, "create table value_test (id integer primary key, n, t, b)");
      const inserted = await borrowed.port.transaction((session) =>
        session.execute({
          sql: "insert into value_test (id, n, t, b) values ($1, $2, $3, $4) returning id",
          // A bigint is not stringified as it is for PGlite: it stores an INTEGER.
          params: [7n, 2.5, "text", new Uint8Array([1, 2, 3])],
          result: "affected-rows",
        }),
      );
      expect(inserted).toMatchObject({ affectedRows: 1, rows: [{ id: 7 }] });
      expect(
        await read(
          borrowed,
          "select typeof(id) as id, typeof(n) as n, typeof(b) as b from value_test",
        ),
      ).toEqual([{ id: "integer", n: "real", b: "blob" }]);
      expect(
        (
          await borrowed.port.readStatement({
            sql: "select id, n, t, b from value_test",
            params: [],
            result: "rows",
            rowMode: "array",
          })
        ).rows,
      ).toEqual([[7, 2.5, "text", new Uint8Array([1, 2, 3])]]);
    } finally {
      await borrowed.close();
      await running.server.close();
    }
  }, 90_000);

  it("crosses a result code as its failure kind and a refusal as itself", async () => {
    const running = await sqliteWorker();
    const borrowed = await running.borrow();
    try {
      await write(borrowed, "create table failure_test (id integer primary key, name text unique)");
      await write(borrowed, "insert into failure_test (name) values ($1)", ["one"]);
      const duplicate = await write(borrowed, "insert into failure_test (name) values ($1)", [
        "one",
      ]).catch((error: unknown) => error);
      expect(readDatabaseVehicleFailure(duplicate)).toEqual({
        kind: "unique-constraint",
        provider: "sqlite",
        operation: "statement",
        errcode: 2067,
      });
      const client = await rawClient(running.socketPath);
      try {
        await client.request({ kind: "bind", binding: running.binding });
        const connected = await client.request({ kind: "connect" });
        const connectionId = (connected as { value: { connectionId: string } }).value.connectionId;
        expect(
          await client.request({ kind: "query", connectionId, sql: "select 1; select 2" }),
        ).toMatchObject({
          ok: false,
          failure: { operation: "query", refusal: "statement-malformed" },
        });
      } finally {
        await client.close();
      }
    } finally {
      await borrowed.close();
      await running.server.close();
    }
  }, 90_000);

  it("runs a preview lease, read-only by its control statement, and rolled back on every path", async () => {
    const running = await sqliteWorker();
    const borrowed = await running.borrow();
    try {
      await checkPreviewTransaction(overFrames("sqlite", borrowed));
    } finally {
      await borrowed.close();
      await running.server.close();
    }
  }, 90_000);

  it("takes savepoints as control frames, a snapshot as read-only, and a refused commit serves on", async () => {
    const running = await sqliteWorker();
    const borrowed = await running.borrow();
    try {
      await write(borrowed, "create table parent (id integer primary key)");
      await write(
        borrowed,
        "create table child (id integer primary key, parent integer references parent (id))",
      );
      await borrowed.port.transaction(async (session) => {
        const executor = claimApplicationAssemblyDatabaseSession(session);
        await executor.execute({
          sql: "insert into parent (id) values ($1)",
          params: [1],
          result: "affected-rows",
        });
        await executor
          .rollbackBoundary(async () => {
            await executor.execute({
              sql: "insert into parent (id) values ($1)",
              params: [2],
              result: "affected-rows",
            });
            throw new Error("undo the boundary");
          })
          .catch(() => undefined);
      });
      expect(await read(borrowed, "select id from parent")).toEqual([{ id: 1 }]);

      const snapshotWrite = await borrowed.port
        .readSnapshot((session) =>
          session.execute({
            sql: "insert into parent (id) values ($1)",
            params: [3],
            result: "affected-rows",
          }),
        )
        .catch((error: unknown) => error);
      expect(readDatabaseVehicleFailure(snapshotWrite)).toMatchObject({
        kind: "read-only-transaction",
        provider: "sqlite",
      });

      // A violation found at commit rolled back: the Worker and this client both serve on.
      const unchecked = await borrowed.port
        .transaction(
          (session) =>
            session.execute({
              sql: "insert into child (id, parent) values ($1, $2)",
              params: [1, 99],
              result: "affected-rows",
            }),
          { foreignKeys: "checked-at-commit" },
        )
        .catch((error: unknown) => error);
      expect(readDatabaseVehicleFailure(unchecked)).toEqual({
        kind: "foreign-key-constraint",
        provider: "sqlite",
        operation: "commit",
        errcode: 787,
      });
      expect(await read(borrowed, "select id from child")).toEqual([]);
      await write(borrowed, "insert into parent (id) values ($1)", [4]);
      expect(await read(borrowed, "select id from parent order by id")).toEqual([
        { id: 1 },
        { id: 4 },
      ]);
    } finally {
      await borrowed.close();
      await running.server.close();
    }
  }, 90_000);

  it("refuses a result or a host parameter past the frame bound, and the client serves on", async () => {
    const running = await sqliteWorker();
    const borrowed = await running.borrow();
    const past = `select hex(zeroblob(${33 * 1024 * 1024})) as big`;
    const insert = (
      session: Parameters<Parameters<Borrowed["port"]["transaction"]>[0]>[0],
      id: number,
    ) =>
      session.execute({
        sql: "insert into frame_test (id) values ($1)",
        params: [id],
        result: "affected-rows",
      });
    try {
      await write(borrowed, "create table frame_test (id integer primary key)");
      expect(
        await borrowed.port
          .transaction(async (session) => {
            await insert(session, 1);
            await session.execute({ sql: past, params: [], result: "rows" });
          })
          .catch((error: unknown) => error),
      ).toMatchObject({ kind: "statement-limit" });
      // The statement ran. A caller that swallows the refusal has not seen its result, so no commit.
      expect(
        readDatabaseVehicleFailure(
          await borrowed.port
            .transaction(async (session) => {
              await insert(session, 2);
              await session
                .execute({ sql: past, params: [], result: "rows" })
                .catch(() => undefined);
            })
            .catch((error: unknown) => error),
        ),
      ).toMatchObject({ kind: "vehicle-fault", provider: "sqlite", operation: "commit" });
      await expect(
        borrowed.port.readStatement({ sql: past, params: [], result: "rows" }),
      ).rejects.toMatchObject({ kind: "statement-limit" });
      expect(await read(borrowed, "select id from frame_test")).toEqual([]);

      // Past the frame once encoded: this statement never ran, so its transaction may go on.
      await borrowed.hostPort.transaction(async (session) => {
        await insert(session, 3);
        await expect(
          session.execute({
            sql: "insert into frame_test (id) values ($1)",
            params: [new Uint8Array(49 * 1024 * 1024)],
            result: "affected-rows",
          }),
        ).rejects.toMatchObject({ kind: "statement-limit" });
      });
      expect(await read(borrowed, "select id from frame_test")).toEqual([{ id: 3 }]);
    } finally {
      await borrowed.close();
      await running.server.close();
    }
  }, 120_000);

  it("reports what a transaction failed with when the socket went before its rollback", async () => {
    const running = await sqliteWorker();
    const borrowed = await running.borrow();
    const failure = new Error("the transaction's own failure");
    try {
      await expect(
        borrowed.port.transaction(async () => {
          await running.server.close();
          throw failure;
        }),
      ).rejects.toBe(failure);
    } finally {
      await borrowed.close();
    }
  }, 90_000);

  it("rolls back a disconnected lease, the next write succeeds, and a lost commit acknowledgement is uncertain", async () => {
    const commitApplied = deferred<void>();
    let interceptCommit = false;
    const running = await sqliteWorker(async (point) => {
      if (point === "commit-applied-before-reply" && interceptCommit) {
        interceptCommit = false;
        commitApplied.resolve();
        return "disconnect";
      }
    });
    const observer = await running.borrow();
    try {
      await write(observer, "create table disconnect_test (id text primary key)");

      // A host child that dies mid-transaction holds the write lock until the transport rolls it
      // back. It dies with no frame: `BorrowedSqliteStore.close` would release the lease itself.
      const dying = await rawClient(running.socketPath);
      await dying.request({ kind: "bind", binding: running.binding });
      const connected = await dying.request({ kind: "connect" });
      const connectionId = (connected as { value: { connectionId: string } }).value.connectionId;
      const begun = await dying.request({ kind: "begin", connectionId, mode: "write" });
      const leaseId = (begun as { value: { leaseId: string } }).value.leaseId;
      expect(
        await dying.request({
          kind: "query",
          connectionId,
          leaseId,
          sql: "insert into disconnect_test (id) values ($1)",
          params: ["must-rollback"],
        }),
      ).toMatchObject({ ok: true });
      await dying.close();
      expect(await read(observer, "select id from disconnect_test")).toEqual([]);
      await write(observer, "insert into disconnect_test (id) values ($1)", ["next-write"]);
      expect(await read(observer, "select id from disconnect_test")).toEqual([
        { id: "next-write" },
      ]);

      const committing = await running.borrow();
      interceptCommit = true;
      const uncertain = write(committing, "insert into disconnect_test (id) values ($1)", [
        "committed",
      ]).catch((error: unknown) => error);
      await commitApplied.promise;
      await committing.close();
      expect(readDatabaseVehicleFailure(await uncertain)).toMatchObject({
        kind: "vehicle-fault",
        provider: "sqlite",
        operation: "commit",
      });
      expect(await read(observer, "select id from disconnect_test order by id")).toEqual([
        { id: "committed" },
        { id: "next-write" },
      ]);
    } finally {
      await observer.close();
      await running.server.close();
    }
  }, 90_000);
});
