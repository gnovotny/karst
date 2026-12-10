import { MessageChannel as NodeMessageChannel } from "node:worker_threads";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@karst/os/browser-profile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@karst/os/browser-profile")>()),
  readValidatedBrowserRuntimeProfile: () => ({ imageVersion: "0".repeat(64) }),
}));

import type { AtomicEnvelopeCodec } from "../src/atomic-store.js";
import { BrowserPGliteInfrastructure } from "../src/browser-pglite-infrastructure.js";
import { BrowserPGliteWriterError, openBrowserPGliteRemote } from "../src/browser-pglite-remote.js";
import { BrowserPGliteStateStore } from "../src/browser-pglite-state-store.js";
import { browserPGliteStoreV1, serveDatabaseStoreV1 } from "../src/browser-store-port.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { browserStorageQuotaExceeded } from "../src/diagnostics.js";
import { ownPGliteTransportReply, pgliteWireFailure } from "../src/pglite-protocol.js";
import { pgliteOpenOptions } from "../src/pglite-transport.js";
import { acquireProjectMutationLease } from "../src/mutation-lease.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import { validateProjectRoot } from "../src/project-root.js";
import { FakeIndexedDB, stubWorker } from "./browser-store-fakes.js";
import {
  BROWSER_PGLITE_STORE_NAME,
  ownBorrowedPgliteBinding,
} from "../src/pglite-runtime-manifest.js";

afterEach(() => {
  vi.unstubAllGlobals();
});

const quota = (component: string) => ({
  code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
  fault: "user",
  repair: { id: "free-browser-storage", params: { component } },
});

async function refusal(operation: Promise<unknown>): Promise<unknown> {
  return operation.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => error,
  );
}

interface Row {
  readonly generation: number;
}
const codec: AtomicEnvelopeCodec<Row> = Object.freeze({
  format: 1,
  kind: "browser-pglite-quota-test",
  maxBytes: 1_000,
  own(value: unknown): Row {
    const generation = (value as { generation?: unknown } | null)?.generation;
    if (typeof generation !== "number") throw new TypeError("row is malformed");
    return Object.freeze({ generation });
  },
});

function registry(): {
  readonly store: BrowserPGliteStateStore<Row>;
  readonly indexedDB: FakeIndexedDB;
} {
  const indexedDB = new FakeIndexedDB();
  vi.stubGlobal("self", { indexedDB });
  return { store: new BrowserPGliteStateStore("/workspace", codec), indexedDB };
}

describe("browser PGlite registry refusals", () => {
  it("refuses a first record the browser rejects for quota and keeps none", async () => {
    const { store, indexedDB } = registry();
    indexedDB.commitFailure = new DOMException("quota", "QuotaExceededError");
    const error = await refusal(store.createNew({ generation: 1 }));
    expect(isProjectDiagnosticError(error)).toBe(true);
    expect(error).toMatchObject(quota("browser-pglite-registry"));
    expect(await store.read()).toBeNull();
    expect(await store.createNew({ generation: 1 })).toMatchObject({ kind: "created" });
    expect(await store.createNew({ generation: 2 })).toEqual({ kind: "exists" });
  });

  it("refuses a replacement the browser rejects for quota and keeps the previous record", async () => {
    const { store, indexedDB } = registry();
    await store.createNew({ generation: 1 });
    indexedDB.commitFailure = new DOMException("quota", "QuotaExceededError");
    const error = await refusal(store.replace({ generation: 1 }, { generation: 2 }));
    expect(error).toMatchObject(quota("browser-pglite-registry"));
    expect(await store.read()).toEqual({ generation: 1 });
  });

  it("refuses a registry read whose opening the browser rejects for quota", async () => {
    const { store, indexedDB } = registry();
    await store.createNew({ generation: 1 });
    const open = indexedDB.open.bind(indexedDB);
    indexedDB.open = () => {
      throw new DOMException("quota", "QuotaExceededError");
    };
    expect(await refusal(store.read())).toMatchObject(quota("browser-pglite-registry"));
    indexedDB.open = () => {
      throw new DOMException("disk", "UnknownError");
    };
    const failed = await refusal(store.read());
    expect(isProjectDiagnosticError(failed)).toBe(true);
    expect(failed).toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
      repair: { id: "report-system-fault", params: { component: "browser-pglite-registry" } },
    });
    indexedDB.open = open;
    expect(await store.read()).toEqual({ generation: 1 });
  });

  it("codes any other registry write failure instead of rethrowing it raw", async () => {
    const { store, indexedDB } = registry();
    await store.createNew({ generation: 1 });
    indexedDB.commitFailure = new DOMException("disk", "UnknownError");
    const failed = await refusal(store.replace({ generation: 1 }, { generation: 2 }));
    expect(isProjectDiagnosticError(failed)).toBe(true);
    expect(failed).toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
      repair: { id: "report-system-fault", params: { component: "browser-pglite-registry" } },
    });
    expect((failed as { repair: { params: { evidence: string } } }).repair.params.evidence).toMatch(
      /UnknownError/u,
    );
    const moved = await refusal(store.replace({ generation: 7 }, { generation: 8 }));
    expect(moved).toMatchObject({ code: "KST_RUNTIME_OPERATION_FAILED" });
    expect(await store.read()).toEqual({ generation: 1 });
  });
});

const QUOTA_FAILURE = { ok: false, error: { message: "quota", name: "QuotaExceededError" } };

const STORE = `opfs-ahp://.karst-pglite-${"0".repeat(32)}`;
const LOCK = `karst/pglite/${"0".repeat(32)}`;

describe("browser PGlite remote refusals", () => {
  const open = () =>
    openBrowserPGliteRemote({
      storeName: STORE,
      workerIdentity: "a".repeat(32),
      timeoutMs: 5_000,
    });

  it("refuses a query the Worker reports as a quota failure with KST_BROWSER_STORAGE_QUOTA_EXCEEDED", async () => {
    stubWorker((message) => (message.kind === "query" ? QUOTA_FAILURE : { ok: true }));
    const remote = await open();
    try {
      const error = await refusal(remote.database.query("INSERT INTO t VALUES (1)"));
      expect(isProjectDiagnosticError(error)).toBe(true);
      expect(error).toMatchObject(quota("browser-pglite"));
    } finally {
      remote.terminate();
    }
  });

  it("does not acknowledge a transaction whose commit the browser refuses for quota", async () => {
    stubWorker((message) => {
      if (message.kind === "begin")
        return { ok: true, value: { transaction: message.transaction } };
      if (message.kind === "commit") return QUOTA_FAILURE;
      return { ok: true, value: { rows: [] } };
    });
    const remote = await open();
    try {
      const error = await refusal(
        remote.database.transaction(async (session) => {
          await session.query("INSERT INTO t VALUES (1)");
          return "acknowledged";
        }),
      );
      expect(error).toMatchObject(quota("browser-pglite"));
    } finally {
      remote.terminate();
    }
  });

  it("keeps other Worker failures uncoded with their SQLSTATE", async () => {
    stubWorker((message) =>
      message.kind === "query"
        ? { ok: false, error: { message: "duplicate key", code: "23505", constraint: "t_pkey" } }
        : { ok: true },
    );
    const remote = await open();
    try {
      const error = await refusal(remote.database.query("INSERT INTO t VALUES (1)"));
      expect(isProjectDiagnosticError(error)).toBe(false);
      expect(error).toMatchObject({
        message: "duplicate key",
        code: "23505",
        constraint: "t_pkey",
      });
    } finally {
      remote.terminate();
    }
  });
});

/** Test control shared with the in-process PGlite Worker below. */
interface WorkerHooks {
  PGlite: typeof PGlite;
  OpfsAhpFS: new (directory: string) => { init(pg: unknown, options: unknown): Promise<unknown> };
  readonly instances: PGlite[];
  /** The `startParams` the Worker passed to each `new PGlite`. */
  readonly startParams: (readonly string[] | undefined)[];
  /** The OPFS directory each opened store names, and each lock the Worker requests. */
  readonly directories: string[];
  readonly locks: string[];
  /** The store directory in OPFS before the open, or absent. */
  store: { readonly data: readonly string[]; readonly state?: string } | undefined;
  /** Every VFS sync the Worker's PGlite starts, in order. */
  readonly flushes: string[];
  /** What the next access-handle flush throws; the VFS swallows it, as PGlite 0.5.13's does. */
  flushFailure: DOMException | undefined;
  /** The VFS closes its handle before flushing it, as when it shrinks its pool. */
  closeBeforeFlush: boolean;
  /** What a query's access-handle write throws; that query then never settles. */
  writeFailure: DOMException | undefined;
  /** What opening an access handle at store open rejects with. */
  openFailure: DOMException | undefined;
  /** After a refused handle, the VFS's open never settles (its pool-file promises). */
  openHangs: boolean;
  /** What the VFS's open throws, e.g. a torn state journal's SyntaxError. */
  openError: Error | undefined;
  /** A message the VFS logs at store open before continuing. */
  openWarning: string | undefined;
  closeCalls: number;
}

const WORKER_SOURCE = fileURLToPath(
  new URL("../../browser-runtime/src/pglite-worker.js", import.meta.url),
);

const notFound = () => new DOMException("absent", "NotFoundError");

/**
 * Runs the real pglite-worker.js in this process against a real in-memory PGlite. The OPFS VFS is
 * a stand-in whose access handles are the Worker global's `FileSystem*Handle` classes, so the
 * Worker observes them exactly as in a browser. Only the two PGlite imports are redirected.
 * `open-only` replaces PGlite with an engine that runs the VFS open and close without booting
 * Postgres, for cases the Worker decides before any SQL runs.
 */
async function inProcessPGliteWorker(engine: "pglite" | "open-only" = "pglite"): Promise<{
  readonly hooks: WorkerHooks;
  readonly terminated: () => number;
  readonly dispose: () => Promise<void>;
}> {
  const root = await mkdtemp(join(tmpdir(), "karst-browser-pglite-worker-"));
  class FileSystemSyncAccessHandle {
    write(): number {
      if (hooks.writeFailure !== undefined) throw hooks.writeFailure;
      return 0;
    }
    flush(): void {
      if (hooks.flushFailure !== undefined) throw hooks.flushFailure;
    }
    close(): void {}
  }
  class FileSystemFileHandle {
    async createSyncAccessHandle(): Promise<FileSystemSyncAccessHandle> {
      if (hooks.openFailure !== undefined) throw hooks.openFailure;
      return new FileSystemSyncAccessHandle();
    }
  }
  class OpfsAhpFS {
    #handle: FileSystemSyncAccessHandle | undefined;
    /** PGlite 0.5.13's tree after `init`: these cases open a completed database (root PG_VERSION). */
    readonly state = { root: { children: { PG_VERSION: {} } } };
    constructor(directory: string) {
      hooks.directories.push(directory);
    }
    async init(_pg: unknown, options: unknown): Promise<unknown> {
      if (hooks.openError !== undefined) throw hooks.openError;
      const opening = new FileSystemFileHandle().createSyncAccessHandle();
      if (hooks.openHangs) {
        opening.catch(() => undefined);
        return await new Promise(() => {});
      }
      this.#handle = await opening;
      if (hooks.openWarning !== undefined)
        console.error(hooks.openWarning, {}, new Error("handle"));
      return { emscriptenOpts: options };
    }
    flush(): void {
      if (hooks.closeBeforeFlush) this.#handle?.close();
      try {
        this.#handle?.flush();
      } catch {
        /* PGlite 0.5.13 swallows every access-handle flush error */
      }
    }
  }
  const hooks: WorkerHooks = {
    PGlite,
    OpfsAhpFS,
    instances: [],
    startParams: [],
    directories: [],
    locks: [],
    store: undefined,
    flushes: [],
    flushFailure: undefined,
    closeBeforeFlush: false,
    writeFailure: undefined,
    openFailure: undefined,
    openHangs: false,
    openError: undefined,
    openWarning: undefined,
    closeCalls: 0,
  };
  class FlushControlledPGlite extends PGlite {
    constructor(options: { readonly fs: OpfsAhpFS; readonly startParams?: string[] }) {
      super({ startParams: options.startParams });
      hooks.instances.push(this);
      hooks.startParams.push(options.startParams);
      const query = this.query.bind(this);
      (this as { query: unknown }).query = async (...args: Parameters<PGlite["query"]>) => {
        if (hooks.writeFailure === undefined) return await query(...args);
        try {
          new FileSystemSyncAccessHandle().write();
        } catch {
          /* the VFS turns it into an errno */
        }
        return await new Promise(() => {});
      };
      const opened = options.fs.init(this, {});
      (this as { waitReady: Promise<void> }).waitReady = Promise.all([this.waitReady, opened]).then(
        () => {
          const fs = this.fs as unknown as { syncToFs: (...args: unknown[]) => Promise<void> };
          const original = fs.syncToFs.bind(fs);
          fs.syncToFs = async (...args) => {
            hooks.flushes.push("flush");
            options.fs.flush();
            return await original(...args);
          };
        },
      );
    }
    override async close(): Promise<void> {
      hooks.closeCalls += 1;
      await super.close();
    }
  }
  class OpenOnlyPGlite {
    static readonly defaultStartParams = PGlite.defaultStartParams;
    closed = false;
    readonly waitReady: Promise<unknown>;
    constructor(options: { readonly fs: OpfsAhpFS; readonly startParams?: string[] }) {
      hooks.instances.push(this as unknown as PGlite);
      hooks.startParams.push(options.startParams);
      this.waitReady = options.fs.init(this, {});
    }
    async close(): Promise<void> {
      hooks.closeCalls += 1;
      this.closed = true;
    }
  }
  hooks.PGlite = (engine === "pglite"
    ? FlushControlledPGlite
    : OpenOnlyPGlite) as unknown as typeof PGlite;
  (globalThis as { __karstPGliteWorkerTest?: WorkerHooks }).__karstPGliteWorkerTest = hooks;
  const entry = join(root, "pglite-entry.mjs");
  await writeFile(entry, "export const PGlite = globalThis.__karstPGliteWorkerTest.PGlite;\n");
  const opfsEntry = join(root, "pglite-opfs-entry.mjs");
  await writeFile(
    opfsEntry,
    "export const OpfsAhpFS = globalThis.__karstPGliteWorkerTest.OpfsAhpFS;\n",
  );
  const source = await readFile(WORKER_SOURCE, "utf8");
  const redirected = source
    .replace(
      /^const PGLITE_ENTRY = [^;]*;$/mu,
      `const PGLITE_ENTRY = ${JSON.stringify(pathToFileURL(entry).href)};`,
    )
    .replace(
      /^const PGLITE_OPFS_ENTRY = [^;]*;$/mu,
      `const PGLITE_OPFS_ENTRY = ${JSON.stringify(pathToFileURL(opfsEntry).href)};`,
    );
  expect(redirected).toMatch(/pglite-entry\.mjs/u);
  expect(redirected).toMatch(/pglite-opfs-entry\.mjs/u);
  const workerPath = join(root, "pglite-worker.mjs");
  await writeFile(workerPath, redirected);

  let terminated = 0;
  const workerGlobal: Record<string, unknown> = {
    location: { href: "https://karstbox.example/" },
    MessageChannel: NodeMessageChannel,
    FileSystemSyncAccessHandle,
    FileSystemFileHandle,
  };
  type OnMessage = (event: { readonly data: unknown; readonly ports: readonly unknown[] }) => void;
  class InProcessWorker {
    readonly #loaded: Promise<OnMessage>;
    constructor() {
      this.#loaded = import(pathToFileURL(workerPath).href).then(
        () => workerGlobal.onmessage as OnMessage,
      );
    }
    addEventListener(): void {}
    postMessage(data: unknown, transfer: readonly unknown[]): void {
      void this.#loaded.then((onmessage) => onmessage({ data, ports: transfer }));
    }
    terminate(): void {
      terminated += 1;
    }
  }
  workerGlobal.Worker = InProcessWorker;
  vi.stubGlobal("self", workerGlobal);
  const opfsRoot = {
    async getDirectoryHandle(name: string) {
      const store = hooks.store;
      if (store === undefined || name !== `.karst-pglite-${"0".repeat(32)}`) throw notFound();
      return {
        async getDirectoryHandle(child: string) {
          if (child !== "data") throw notFound();
          return {
            async *keys() {
              yield* store.data;
            },
          };
        },
        async getFileHandle(child: string) {
          if (child !== "state.txt" || store.state === undefined) throw notFound();
          return { getFile: async () => ({ text: async () => store.state }) };
        },
      };
    },
  };
  vi.stubGlobal("navigator", {
    locks: {
      request: (name: string, _options: unknown, run: (lock: object) => unknown) => {
        hooks.locks.push(name);
        return run({});
      },
    },
    storage: { getDirectory: async () => opfsRoot },
  });
  return {
    hooks,
    terminated: () => terminated,
    async dispose() {
      hooks.flushFailure = undefined;
      // An open the test left hanging never becomes ready, so its close() would wait forever.
      for (const instance of hooks.instances) {
        if (!instance.closed) {
          await Promise.race([
            instance.close().catch(() => undefined),
            new Promise((resolve) => setTimeout(resolve, 500)),
          ]);
        }
      }
      await rm(root, { recursive: true, force: true });
    },
  };
}

const storeFailure = (reason: RegExp) => ({
  code: "KST_RUNTIME_OPERATION_FAILED",
  repair: {
    id: "report-system-fault",
    params: { component: "browser-pglite", evidence: expect.stringMatching(reason) },
  },
});

describe("browser PGlite Worker on its OPFS store", () => {
  const open = () =>
    openBrowserPGliteRemote({
      storeName: STORE,
      workerIdentity: "b".repeat(32),
      timeoutMs: 20_000,
    });

  it("opens the store's OPFS directory under its derived lock with the native start settings and answers a commit only after the sync that follows COMMIT", async () => {
    const worker = await inProcessPGliteWorker();
    try {
      const remote = await open();
      expect(worker.hooks.directories).toEqual([`.karst-pglite-${"0".repeat(32)}`]);
      expect(worker.hooks.locks).toEqual([LOCK]);
      // The native worker's start settings, applied by the engine.
      expect(worker.hooks.startParams).toEqual([
        pgliteOpenOptions(PGlite.defaultStartParams).startParams,
      ]);
      expect((await remote.database.query("SHOW shared_buffers")).rows).toEqual([
        { shared_buffers: "16MB" },
      ]);
      await remote.database.exec("CREATE TABLE t (id integer PRIMARY KEY)");
      let flushesBeforeCommit = -1;
      await remote.database.transaction(async (session) => {
        await session.query("INSERT INTO t VALUES (1)");
        flushesBeforeCommit = worker.hooks.flushes.length;
      });
      // PGlite skips the sync for the COMMIT its transaction() sends; the Worker performs it.
      expect(worker.hooks.flushes.length).toBe(flushesBeforeCommit + 1);
      expect((await remote.database.query("SELECT id FROM t")).rows).toEqual([{ id: 1 }]);
      await remote.database.close();
      expect(worker.hooks.closeCalls).toBe(1);
    } finally {
      await worker.dispose();
    }
  }, 60_000);

  it("restores PostgreSQL's severity on a failed statement, and the transaction is aborted", async () => {
    const worker = await inProcessPGliteWorker();
    try {
      const remote = await open();
      await remote.database.exec("CREATE TABLE t (id integer CONSTRAINT t_pk PRIMARY KEY)");
      await remote.database.exec("INSERT INTO t VALUES (1)");
      await remote.database.transaction(async (session) => {
        const failed = await refusal(session.query("INSERT INTO t VALUES (1)"));
        expect(pgliteWireFailure("query", failed)).toEqual({
          operation: "query",
          sqlstate: "23505",
          severity: "ERROR",
          constraint: "t_pk",
        });
        const next = await refusal(session.query("SELECT 1"));
        expect(pgliteWireFailure("query", next)).toEqual({
          operation: "query",
          sqlstate: "25P02",
          severity: "ERROR",
        });
      });
      await remote.database.close();
    } finally {
      await worker.dispose();
    }
  }, 60_000);

  it("refuses a commit whose flush the browser rejects for quota, though the VFS swallows it", async () => {
    const worker = await inProcessPGliteWorker();
    try {
      const remote = await open();
      await remote.database.exec("CREATE TABLE t (id integer PRIMARY KEY)");
      const error = await refusal(
        remote.database.transaction(async (session) => {
          await session.query("INSERT INTO t VALUES (1)");
          worker.hooks.flushFailure = new DOMException("quota", "QuotaExceededError");
          return "acknowledged";
        }),
      );
      expect(isProjectDiagnosticError(error)).toBe(true);
      expect(error).toMatchObject(quota("browser-pglite"));
      await remote.stopped;
      expect(worker.terminated()).toBe(1);
      // close() would run a shutdown checkpoint on an engine whose storage failed.
      expect(worker.hooks.closeCalls).toBe(0);
      await expect(remote.database.query("SELECT id FROM t")).rejects.toThrow(/stopped/u);
    } finally {
      await worker.dispose();
    }
  }, 60_000);

  it("codes a non-quota flush failure of an open handle as KST_RUNTIME_OPERATION_FAILED, Chromium's InvalidStateError included", async () => {
    for (const name of ["UnknownError", "InvalidStateError"]) {
      const worker = await inProcessPGliteWorker();
      try {
        const remote = await open();
        await remote.database.exec("CREATE TABLE t (id integer PRIMARY KEY)");
        const error = await refusal(
          remote.database.transaction(async (session) => {
            await session.query("INSERT INTO t VALUES (1)");
            worker.hooks.flushFailure = new DOMException("flush failed", name);
          }),
        );
        expect(error).toMatchObject(storeFailure(new RegExp(name, "u")));
        await remote.stopped;
        expect(worker.hooks.closeCalls).toBe(0);
      } finally {
        await worker.dispose();
      }
    }
  }, 60_000);

  it("ignores the flush refusal of a handle the VFS closed itself", async () => {
    const worker = await inProcessPGliteWorker();
    try {
      const remote = await open();
      worker.hooks.closeBeforeFlush = true;
      worker.hooks.flushFailure = new DOMException("closed", "InvalidStateError");
      await remote.database.exec("CREATE TABLE t (id integer PRIMARY KEY)");
      await remote.database.transaction(async (session) => {
        await session.query("INSERT INTO t VALUES (1)");
      });
      expect((await remote.database.query("SELECT id FROM t")).rows).toEqual([{ id: 1 }]);
      await remote.database.close();
    } finally {
      await worker.dispose();
    }
  }, 60_000);

  it("reports a storage failure at once while the request it broke never settles", async () => {
    const worker = await inProcessPGliteWorker();
    try {
      const remote = await open();
      worker.hooks.writeFailure = new DOMException("quota", "QuotaExceededError");
      const error = await refusal(remote.database.query("INSERT INTO t VALUES (1)"));
      expect(error).toMatchObject(quota("browser-pglite"));
      await remote.stopped;
      expect(worker.terminated()).toBe(1);
      expect(worker.hooks.closeCalls).toBe(0);
    } finally {
      await worker.dispose();
    }
  }, 60_000);

  it("refuses an open whose store files another Worker still holds with KST_BROWSER_RUNTIME_DATABASE_LOCKED, without waiting for the VFS", async () => {
    const worker = await inProcessPGliteWorker("open-only");
    try {
      worker.hooks.openFailure = new DOMException("held", "NoModificationAllowedError");
      worker.hooks.openHangs = true;
      const error = await refusal(open());
      expect(error).toBeInstanceOf(BrowserPGliteWriterError);
      expect(error).toMatchObject({
        code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
        params: { component: "browser-pglite", reason: "lock-unavailable" },
      });
      expect(worker.terminated()).toBe(1);
    } finally {
      await worker.dispose();
    }
  }, 60_000);

  it("refuses any other failed open as KST_RUNTIME_OPERATION_FAILED: a refused handle, a torn journal, a logged store problem", async () => {
    const cases: Array<[(hooks: WorkerHooks) => void, RegExp]> = [
      [
        (hooks) => {
          hooks.openFailure = new DOMException("disk", "UnknownError");
          hooks.openHangs = true;
        },
        /UnknownError/u,
      ],
      [
        (hooks) => {
          hooks.openError = new SyntaxError("Unexpected end of JSON input");
        },
        /SyntaxError/u,
      ],
      [
        (hooks) => {
          hooks.openWarning = "Error opening file handle for node";
        },
        /Error opening file handle for node/u,
      ],
      [
        (hooks) => {
          hooks.openWarning = "Error applying OPFS AHP WAL entry";
        },
        /Error applying OPFS AHP WAL entry/u,
      ],
    ];
    for (const [arrange, evidence] of cases) {
      const worker = await inProcessPGliteWorker("open-only");
      try {
        arrange(worker.hooks);
        expect(await refusal(open())).toMatchObject(storeFailure(evidence));
        expect(worker.terminated()).toBe(1);
      } finally {
        await worker.dispose();
      }
    }
  }, 60_000);

  it("refuses a start message for another store protocol at once with KST_RUNTIME_OPERATION_FAILED, not a readiness timeout", async () => {
    const worker = await inProcessPGliteWorker("open-only");
    try {
      const started = Date.now();
      const error = await refusal(
        openBrowserPGliteRemote({
          storeName: `idb://karst_${"0".repeat(32)}`,
          workerIdentity: "b".repeat(32),
          timeoutMs: 20_000,
        }),
      );
      expect(error).toMatchObject({ code: "KST_RUNTIME_OPERATION_FAILED" });
      expect(String((error as Error).message)).toMatch(/refused its start message/u);
      expect(Date.now() - started).toBeLessThan(10_000);
      expect(worker.hooks.directories).toEqual([]);
    } finally {
      await worker.dispose();
    }
  }, 60_000);

  it("refuses a store whose backing files have no readable state, which the VFS would reinitialize empty", async () => {
    for (const [state, evidence] of [
      [undefined, /state\.txt is missing/u],
      ['{"root":', /state\.txt does not parse/u],
    ] as const) {
      const worker = await inProcessPGliteWorker("open-only");
      try {
        worker.hooks.store = {
          data: ["1a09dcb553e-000003e8"],
          ...(state === undefined ? {} : { state }),
        };
        expect(await refusal(open())).toMatchObject(storeFailure(evidence));
        expect(worker.hooks.instances).toHaveLength(0);
      } finally {
        await worker.dispose();
      }
    }
    for (const store of [
      { data: [] },
      { data: ["1a09dcb553e-000003e8"], state: '{"root":{},"pool":[]}\n{"opp":"x"}' },
    ]) {
      const worker = await inProcessPGliteWorker("open-only");
      try {
        worker.hooks.store = store;
        await (await open()).database.close();
      } finally {
        await worker.dispose();
      }
    }
  }, 60_000);

  it("matches the store-open messages the pinned PGlite OPFS VFS logs", async () => {
    const source = await readFile(WORKER_SOURCE, "utf8");
    const listed = /const STORE_OPEN_WARNINGS = (\[[^\]]*\]);/u.exec(source)?.[1];
    if (listed === undefined)
      throw new Error("STORE_OPEN_WARNINGS is missing from pglite-worker.js");
    const warnings = JSON.parse(listed.replace(/,\s*\]$/u, "]")) as string[];
    const vfs = await readFile(
      createRequire(import.meta.url)
        .resolve("@electric-sql/pglite/opfs-ahp")
        .replace(/\.cjs$/u, ".js"),
      "utf8",
    );
    expect(warnings).toHaveLength(3);
    for (const warning of warnings)
      expect(vfs).toMatch(new RegExp(`console\\.(?:warn|error)\\(${JSON.stringify(warning)}`, "u"));
  });
});

describe("browser PGlite store name", () => {
  const borrowed = (storeName: string) => ({
    kind: "pglite-project",
    resourceManifestDigest: `b3:${"a".repeat(32)}`,
    socketPath: "sockets/pglite.sock",
    binding: {
      revision: 1,
      projectInstanceId: "local-app:fixture",
      incarnation: "1",
      token: "b".repeat(32),
      manifestDigest: `b3:${"c".repeat(32)}`,
    },
    storeName,
  });

  it("signs exactly one OPFS root directory per project store", () => {
    expect(ownBorrowedPgliteBinding(borrowed(STORE)).storeName).toBe(STORE);
    for (const storeName of [
      `idb://karst_${"0".repeat(32)}`,
      `opfs-ahp://karst-pglite-${"0".repeat(32)}`,
      `opfs-ahp://.karst-pglite-${"0".repeat(31)}`,
      `opfs-ahp://.karst-pglite-${"0".repeat(32)}/data`,
      `opfs-ahp://.host-accepted-history-${"0".repeat(32)}`,
    ]) {
      expect(BROWSER_PGLITE_STORE_NAME.test(storeName)).toBe(false);
      expect(() => ownBorrowedPgliteBinding(borrowed(storeName))).toThrow(
        /borrowed PGlite binding is invalid/u,
      );
    }
  });
});

describe("browser PGlite wire", () => {
  it("carries a quota refusal as SQLSTATE 53100 with no severity", () => {
    const refusalValue = browserStorageQuotaExceeded("browser-pglite", new Error("quota"));
    expect(pgliteWireFailure("query", refusalValue)).toEqual({
      operation: "query",
      sqlstate: "53100",
    });
    expect(
      pgliteWireFailure(
        "query",
        Object.assign(new Error("dup"), { code: "23505", constraint: "t_pkey" }),
      ),
    ).toEqual({ operation: "query", sqlstate: "23505", constraint: "t_pkey" });
  });

  it("carries only a PostgreSQL error severity, and refuses any other on decode", () => {
    const failure = (severity: unknown) =>
      pgliteWireFailure("query", Object.assign(new Error("failed"), { code: "22P02", severity }));
    for (const severity of ["ERROR", "FATAL", "PANIC"] as const) {
      const encoded = failure(severity);
      expect(encoded).toEqual({ operation: "query", sqlstate: "22P02", severity });
      expect(
        ownPGliteTransportReply({
          revision: 1,
          kind: "reply",
          requestId: 1,
          ok: false,
          failure: encoded,
        }),
      ).toEqual({ revision: 1, kind: "reply", requestId: 1, ok: false, failure: encoded });
    }
    for (const severity of ["error", "WARNING", "", 1, null]) {
      expect(failure(severity)).toEqual({ operation: "query", sqlstate: "22P02" });
      expect(() =>
        ownPGliteTransportReply({
          revision: 1,
          kind: "reply",
          requestId: 1,
          ok: false,
          failure: { operation: "query", severity },
        }),
      ).toThrow(/severity is invalid/u);
    }
  });
});

describe("the browser PGlite infrastructure", () => {
  async function project() {
    const root = await mkdtemp(join(tmpdir(), "karst-browser-pglite-"));
    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({
        data: { database: { kind: "pglite" } },
        agent: { protocols: ["source-edit"] },
      }),
    );
    const validated = await validateProjectRoot(root, nodeProjectRootFileSystem);
    await mkdir(validated.socketsDirectory, { recursive: true });
    const lease = await acquireProjectMutationLease(validated);
    return {
      // Serving's store as authoring's lifecycle reaches it in `direct` mode.
      infrastructure: () =>
        browserPGliteStoreV1({
          project: validated,
          lease,
          request: serveDatabaseStoreV1(new BrowserPGliteInfrastructure({ project: validated }))
            .request,
        }),
      close: async () => {
        await lease.close();
        await rm(root, { recursive: true, force: true });
      },
    };
  }

  /** `answer` sees each start's mode and may answer it in place of readiness or `available`. */
  function browser(answer: (mode: string) => Record<string, unknown> | undefined) {
    const starts: string[] = [];
    const worker = stubWorker(
      (message) => (message.kind === "query" ? { ok: true, value: { rows: [] } } : { ok: true }),
      (message) => {
        starts.push(String(message.mode));
        return answer(String(message.mode));
      },
    );
    const self = (globalThis as unknown as { self: object }).self;
    vi.stubGlobal("self", Object.assign(self, { indexedDB: new FakeIndexedDB() }));
    return { starts, worker };
  }

  const held = {
    kind: "startup-error",
    error: { code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED", message: "held" },
  };

  it("holds a stop until a client's operation over the store's socket ended", async () => {
    const opened = await project();
    try {
      browser(() => undefined);
      const infrastructure = opened.infrastructure();
      await infrastructure.ensure();
      const order: string[] = [];
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let entered!: () => void;
      const inside = new Promise<void>((resolve) => (entered = resolve));
      const operation = infrastructure.withDatabasePort(async () => {
        entered();
        await gate;
        order.push("operation");
      });
      await inside;
      const stopped = infrastructure.stop().then(() => order.push("stop"));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(order).toEqual([]);
      release();
      await Promise.all([operation, stopped]);
      expect(order).toEqual(["operation", "stop"]);
    } finally {
      await opened.close();
    }
  });

  it("waits out a store held past a terminate at the open and at the lock probe, and refuses one that stays held", async () => {
    const opened = await project();
    let refusals = 0;
    try {
      const { starts, worker } = browser(() => {
        if (refusals === 0) return undefined;
        refusals -= 1;
        return held;
      });
      const infrastructure = opened.infrastructure();
      // Six refusals is past the five attempts that a Worker's 2 s lock window outlasted.
      refusals = 6;
      await infrastructure.ensure();
      expect(starts).toEqual(Array(7).fill("open"));

      const crash = async () => {
        const before = worker.terminated();
        worker.crash();
        await vi.waitFor(() => expect(worker.terminated()).toBeGreaterThan(before));
      };
      await crash();
      starts.length = 0;
      refusals = 6;
      await infrastructure.ensure();
      expect(starts).toEqual([...Array(7).fill("probe"), "open"]);

      await crash();
      starts.length = 0;
      refusals = Number.POSITIVE_INFINITY;
      expect(await refusal(infrastructure.ensure())).toBeInstanceOf(BrowserPGliteWriterError);
      expect(starts).toEqual(Array(26).fill("probe"));
    } finally {
      await opened.close();
    }
  }, 60_000);

  it("does not retry any other refusal, at the open or at the lock probe", async () => {
    const opened = await project();
    const other = {
      kind: "startup-error",
      storage: true,
      error: { message: "disk", name: "UnknownError" },
    };
    let refuse: string | undefined = "open";
    try {
      const { starts, worker } = browser((mode) => (mode === refuse ? other : undefined));
      const infrastructure = opened.infrastructure();
      expect(await refusal(infrastructure.ensure())).toMatchObject({
        code: "KST_RUNTIME_OPERATION_FAILED",
      });
      expect(starts).toEqual(["open"]);

      refuse = undefined;
      await infrastructure.ensure();
      const before = worker.terminated();
      worker.crash();
      await vi.waitFor(() => expect(worker.terminated()).toBeGreaterThan(before));
      starts.length = 0;
      refuse = "probe";
      expect(await refusal(infrastructure.ensure())).toMatchObject({
        code: "KST_RUNTIME_OPERATION_FAILED",
      });
      expect(starts).toEqual(["probe"]);
    } finally {
      await opened.close();
    }
  }, 60_000);
});
