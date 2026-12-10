// The SQLite twin of `browser-pglite-quota.test.ts`, over a fake Worker. `sqlite-opfs-store.test.ts` runs
// the real one in Chrome, so this holds what the service process does with each of its answers, and
// what the registry remembers across boots.
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DatabasePortRefusal, readDatabaseVehicleFailure } from "@karst/os/database-source";
import type { DatabasePort } from "@karst/app-host/pglite-database";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@karst/os/browser-profile", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@karst/os/browser-profile")>()),
  readValidatedBrowserRuntimeProfile: () => ({ imageVersion: "0".repeat(64) }),
}));

// With its sends guarded nothing in this file can make the server fail, so a case fails it directly.
const failServer = vi.hoisted(() => ({ now: undefined as ((error: Error) => void) | undefined }));
vi.mock("../src/pglite-transport.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/pglite-transport.js")>();
  return {
    ...original,
    startPGliteWorkerServer: async (
      options: Parameters<typeof original.startPGliteWorkerServer>[0],
    ) => {
      const running = await original.startPGliteWorkerServer(options);
      const failed = new Promise<Error>((resolve) => {
        failServer.now = resolve;
      });
      return Object.freeze({ ...running, failed });
    },
  };
});

// A host is a real child elsewhere. Here only that the activation is active matters, and what
// its stop answers.
const hostStop = vi.hoisted(() => ({ result: { ok: true } as Record<string, unknown> }));
vi.mock("../src/local-process-lifecycle.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/local-process-lifecycle.js")>()),
  createProjectLocalProcessLifecycle: () => ({
    inspect: async () => ({ ok: true, status: "active" }),
    stop: async () => hostStop.result,
  }),
}));

import type { AtomicEnvelopeCodec } from "../src/atomic-store.js";
import { BrowserPGliteStateStore } from "../src/browser-pglite-state-store.js";
import { BrowserSqliteInfrastructure } from "../src/browser-sqlite-infrastructure.js";
import { BrowserSqliteWriterError, openBrowserSqliteRemote } from "../src/browser-sqlite-remote.js";
import { browserSqliteStoreV1, serveDatabaseStoreV1 } from "../src/browser-store-port.js";
import { isProjectDiagnosticError } from "@karst/authoring-surface/project-diagnostic";
import { acquireProjectMutationLease, type ProjectMutationLease } from "../src/mutation-lease.js";
import { nodeProjectRootFileSystem } from "../src/node-adapters.js";
import {
  ownBorrowedSqliteBinding,
  type BorrowedSqliteBrowserStoreBindingV1,
} from "../src/pglite-runtime-manifest.js";
import { validateProjectRoot, type ValidatedProjectRoot } from "../src/project-root.js";
import { createProjectSqliteLifecycle } from "../src/sqlite-infrastructure.js";
import { FakeIndexedDB, stubWorker, type Reply } from "./browser-store-fakes.js";

const roots: string[] = [];

afterEach(async () => {
  vi.unstubAllGlobals();
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const quota = (component: string) => ({
  code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED",
  fault: "user",
  repair: { id: "free-browser-storage", params: { component } },
});

const refusal = (operation: Promise<unknown>): Promise<any> =>
  operation.then(
    () => {
      throw new Error("expected a refusal");
    },
    (error: unknown) => error,
  );

const STORE = `.karst-sqlite-${"0".repeat(32)}`;
const QUOTA_FAILURE = { ok: false, error: { message: "quota", name: "QuotaExceededError" } };
const answerTransactions: Reply = (message) =>
  message.kind === "begin"
    ? { ok: true, value: { transaction: message.transaction } }
    : { ok: true };

describe("browser SQLite registry refusals", () => {
  interface Row {
    readonly generation: number;
  }
  const codec: AtomicEnvelopeCodec<Row> = Object.freeze({
    format: 1,
    kind: "browser-sqlite-quota-test",
    maxBytes: 1_000,
    own: (value: unknown) => value as Row,
  });
  const registry = () => {
    const indexedDB = new FakeIndexedDB();
    vi.stubGlobal("self", { indexedDB });
    return {
      indexedDB,
      store: new BrowserPGliteStateStore("/workspace", codec, {
        name: "karst_browser_sqlite_registry_v1",
        component: "browser-sqlite-registry",
      }),
    };
  };

  it("names its own component for a quota refusal and for any other failure", async () => {
    const { store, indexedDB } = registry();
    indexedDB.commitFailure = new DOMException("quota", "QuotaExceededError");
    expect(await refusal(store.createNew({ generation: 1 }))).toMatchObject(
      quota("browser-sqlite-registry"),
    );
    expect(await store.read()).toBeNull();
    await store.createNew({ generation: 1 });
    indexedDB.commitFailure = new DOMException("disk", "UnknownError");
    expect(await refusal(store.replace({ generation: 1 }, { generation: 2 }))).toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
      repair: { id: "report-system-fault", params: { component: "browser-sqlite-registry" } },
    });
    expect(await store.read()).toEqual({ generation: 1 });
  });
});

describe("browser SQLite remote", () => {
  const open = (retained = false) =>
    openBrowserSqliteRemote({
      storeName: STORE,
      workerIdentity: "a".repeat(32),
      projectInstanceId: "local-app:registry",
      retained,
      bootDdl: "create table boot (id)",
      timeoutMs: 5_000,
    });

  it("starts the Worker with the registry's identity, its retained word and the DDL as a value", async () => {
    let start: Record<string, unknown> | undefined;
    stubWorker(answerTransactions, (message) => {
      start = message;
      return undefined;
    });
    const remote = await open(true);
    remote.terminate();
    expect(start).toEqual({
      kind: "start",
      mode: "open",
      storeName: STORE,
      workerIdentity: "a".repeat(32),
      projectInstanceId: "local-app:registry",
      retained: true,
      bootDdl: "create table boot (id)",
    });
  });

  it("sends each statement, savepoint and transaction option the core needs", async () => {
    const seen: Record<string, unknown>[] = [];
    stubWorker((message) => {
      seen.push(message);
      return answerTransactions(message);
    });
    const remote = await open();
    try {
      await remote.database.transaction(
        async (session) => {
          await session.query("insert into t values ($1)", [1], { expectation: "affected-rows" });
          await session.control!("savepoint s");
        },
        { mode: "write", foreignKeys: "checked-at-commit" },
      );
      await remote.database.transaction(async (session) => session.query("select 1"), {
        mode: "snapshot",
      });
      await remote.database.query("select 2", undefined, { rowMode: "array" });
    } finally {
      remote.terminate();
    }
    const expected = (fields: Record<string, unknown>) => expect.objectContaining(fields);
    expect(seen).toEqual([
      expected({
        kind: "begin",
        transaction: "t1",
        mode: "write",
        foreignKeys: "checked-at-commit",
      }),
      expected({
        kind: "query",
        transaction: "t1",
        params: [1],
        rowMode: "object",
        expectation: "affected-rows",
      }),
      expected({ kind: "control", transaction: "t1", sql: "savepoint s" }),
      expected({ kind: "commit", transaction: "t1" }),
      expected({ kind: "begin", transaction: "t2", mode: "snapshot" }),
      expected({ kind: "query", transaction: "t2", params: [], expectation: "rows" }),
      expected({ kind: "commit", transaction: "t2" }),
      expected({ kind: "query", sql: "select 2", params: [], rowMode: "array" }),
    ]);
    expect(seen[7]).not.toHaveProperty("transaction");
  });

  it("refuses a query the Worker reports as a quota failure with KST_BROWSER_STORAGE_QUOTA_EXCEEDED", async () => {
    stubWorker((message) => (message.kind === "query" ? QUOTA_FAILURE : { ok: true }));
    const remote = await open();
    try {
      const error = await refusal(remote.database.query("insert into t values (1)"));
      expect(isProjectDiagnosticError(error)).toBe(true);
      expect(error).toMatchObject(quota("browser-sqlite"));
    } finally {
      remote.terminate();
    }
  });

  it("does not acknowledge a commit the Worker refuses as fatal, and terminates it", async () => {
    const worker = stubWorker((message) =>
      message.kind === "commit"
        ? { ...QUOTA_FAILURE, fatal: true }
        : message.kind === "begin"
          ? { ok: true, value: { transaction: message.transaction } }
          : { ok: true },
    );
    const remote = await open();
    const error = await refusal(
      remote.database.transaction(async (session) => session.query("insert into t values (1)")),
    );
    expect(error).toMatchObject(quota("browser-sqlite"));
    await remote.stopped;
    expect(worker.terminated()).toBe(1);
    // Nothing later is an answer.
    await expect(remote.database.query("select 1")).rejects.toThrow("stopped");
  });

  // The Worker leaves these unanswered until it is gone: nothing else may settle them.
  it.each([
    [
      "a storage-failed report",
      { kind: "storage-failed", error: { message: "flush", name: "InvalidStateError" } },
    ],
    [
      "a fatal reply",
      { ok: false, fatal: true, error: { message: "flush", name: "InvalidStateError" } },
    ],
  ])(
    "rejects a held transaction, a begin and a read pending at %s, and terminates",
    async (_, failure) => {
      const seen: unknown[] = [];
      const worker = stubWorker((message) => {
        seen.push(message.sql ?? message.transaction);
        if (message.sql === "fail") return failure;
        return message.transaction === "t1" && message.kind === "begin" ? { ok: true } : undefined;
      });
      const remote = await open();
      const held = remote.database.transaction(async (session) => session.query("held"));
      await vi.waitFor(() => expect(seen).toContain("held"));
      const pending = [
        held,
        remote.database.transaction(async () => undefined),
        remote.database.query("read"),
        remote.database.query("fail"),
      ];
      for (const settled of await Promise.allSettled(pending)) {
        expect(settled).toMatchObject({
          status: "rejected",
          reason: {
            code: "KST_RUNTIME_OPERATION_FAILED",
            repair: { params: { component: "browser-sqlite" } },
          },
        });
      }
      await remote.stopped;
      expect(worker.terminated()).toBe(1);
    },
  );

  it("maps a storage-failed report and a fatal reply to the store's component", async () => {
    stubWorker((message) =>
      message.kind === "query"
        ? {
            ok: false,
            fatal: true,
            error: { message: "flush failed", name: "InvalidStateError" },
          }
        : { ok: true },
    );
    const remote = await open();
    const error = await refusal(remote.database.query("insert into t values (1)"));
    expect(isProjectDiagnosticError(error)).toBe(true);
    expect(error).toMatchObject({
      code: "KST_RUNTIME_OPERATION_FAILED",
      repair: { id: "report-system-fault", params: { component: "browser-sqlite" } },
    });
    expect(error.repair.params.evidence).toMatch(/InvalidStateError: flush failed/u);
    await remote.stopped;
  });

  it("keeps a statement's result code, and rebuilds a refusal on this side of the boundary", async () => {
    stubWorker((message) =>
      message.sql === "bad"
        ? {
            ok: false,
            error: { message: "port refused", refusal: "statement-malformed" },
          }
        : { ok: false, error: { message: "UNIQUE constraint failed", errcode: 2067 } },
    );
    const remote = await open();
    try {
      const unique = await refusal(remote.database.query("insert into t values (1)"));
      expect(isProjectDiagnosticError(unique)).toBe(false);
      expect(unique).toMatchObject({ errcode: 2067 });
      const refused = await refusal(remote.database.query("bad"));
      expect(refused).toBeInstanceOf(DatabasePortRefusal);
      expect(refused).toMatchObject({ kind: "statement-malformed" });
    } finally {
      remote.terminate();
    }
  });

  it("answers each refused open with its code, and terminates the Worker that still holds the lock", async () => {
    const cases: readonly [Record<string, unknown>, Record<string, unknown>][] = [
      [
        {
          kind: "startup-error",
          error: { code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED", message: "held" },
        },
        {
          code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
          params: { component: "browser-sqlite", reason: "lock-unavailable" },
        },
      ],
      [
        {
          kind: "startup-error",
          error: { code: "KST_RUNTIME_OPERATION_FAILED", message: "refused its start" },
        },
        {
          code: "KST_RUNTIME_OPERATION_FAILED",
          repair: { params: { component: "browser-sqlite" } },
        },
      ],
      [
        {
          kind: "startup-error",
          storage: true,
          error: { message: "handle", name: "NotFoundError" },
        },
        {
          code: "KST_RUNTIME_OPERATION_FAILED",
          repair: { params: { component: "browser-sqlite" } },
        },
      ],
      [
        {
          kind: "startup-error",
          storage: true,
          error: { message: "q", name: "QuotaExceededError" },
        },
        quota("browser-sqlite"),
      ],
      [
        {
          kind: "startup-error",
          error: {
            code: "KST_SQLITE_FILE_REFUSED",
            message: "refused",
            file: { path: "/data.sqlite", reason: "other-project" },
          },
        },
        {
          code: "KST_SQLITE_FILE_REFUSED",
          fault: "system",
          repair: {
            id: "replace-sqlite-database-file",
            params: { path: "/data.sqlite", reason: "other-project" },
          },
        },
      ],
    ];
    for (const [message, expected] of cases) {
      const worker = stubWorker(answerTransactions, () => message);
      expect(await refusal(open()), JSON.stringify(message)).toMatchObject(expected);
      expect(worker.terminated(), JSON.stringify(message)).toBe(1);
    }
    const worker = stubWorker(answerTransactions, () => ({
      kind: "startup-error",
      error: { code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED", message: "held" },
    }));
    expect(await refusal(open())).toBeInstanceOf(BrowserSqliteWriterError);
    expect(worker.terminated()).toBe(1);
  });
});

describe("the browser SQLite binding", () => {
  const binding = (fields: Record<string, unknown> = {}) => ({
    kind: "sqlite-browser-store",
    storeName: STORE,
    projectInstanceId: "local-app:registry",
    resourceManifestDigest: `b3:${"1".repeat(32)}`,
    socketPath: "sockets/sqlite.sock",
    worker: {
      revision: 1,
      projectInstanceId: "local-app:registry",
      incarnation: "1",
      token: "a".repeat(32),
      manifestDigest: `b3:${"2".repeat(32)}`,
    },
    ...fields,
  });

  it("owns one exact store and one worker of the same project", () => {
    expect(ownBorrowedSqliteBinding(binding())).toEqual(binding());
    for (const invalid of [
      { storeName: "opfs-ahp://.karst-pglite-" + "0".repeat(32) },
      { projectInstanceId: "local-app:other" },
      { socketPath: "" },
      { extra: true },
    ]) {
      expect(() => ownBorrowedSqliteBinding(binding(invalid)), JSON.stringify(invalid)).toThrow(
        TypeError,
      );
    }
  });
});

describe("the browser SQLite infrastructure", () => {
  async function project() {
    const root = await mkdtemp(join(tmpdir(), "karst-browser-sqlite-"));
    roots.push(root);
    await writeFile(
      join(root, "karst.config.json"),
      JSON.stringify({
        data: { database: { kind: "sqlite" } },
        agent: { protocols: ["source-edit"] },
      }),
    );
    const validated = await validateProjectRoot(root, nodeProjectRootFileSystem);
    // A browser host's channel is a page registry. On Node the channel is a socket file.
    await mkdir(validated.socketsDirectory, { recursive: true });
    const lease = await acquireProjectMutationLease(validated);
    return { validated, lease };
  }

  /** Serving's store as authoring's lifecycle reaches it in `direct` mode; each is a new boot. */
  function store(validated: ValidatedProjectRoot, lease: ProjectMutationLease, timeoutMs?: number) {
    const served = serveDatabaseStoreV1(
      new BrowserSqliteInfrastructure({
        project: validated,
        ...(timeoutMs === undefined ? {} : { readinessTimeoutMs: timeoutMs }),
      }),
    );
    return browserSqliteStoreV1({ project: validated, lease, request: served.request });
  }

  /** The record survives in this fake as IndexedDB does across a boot; each boot is a new instance. */
  function browser(reply: Reply = answerRows) {
    const starts: Record<string, unknown>[] = [];
    const indexedDB = new FakeIndexedDB();
    const worker = stubWorker(reply, (message) => {
      starts.push(message);
      return undefined;
    });
    const self = (globalThis as unknown as { self: object }).self;
    vi.stubGlobal("self", Object.assign(self, { indexedDB }));
    return { starts, indexedDB, worker };
  }

  const answerRows: Reply = (message) =>
    message.kind === "query"
      ? { ok: true, value: { rows: [{ ready: 1 }] } }
      : answerTransactions(message);

  /** The store Worker's keepalive intervals: those still running keep the process from exiting. */
  function keepalives() {
    const delay = 1_000;
    const created: unknown[] = [];
    const set = globalThis.setInterval;
    const clear = globalThis.clearInterval;
    const running = new Set<unknown>();
    vi.stubGlobal("setInterval", (handler: () => void, ms: number) => {
      const id = set(handler, ms);
      if (ms === delay) {
        created.push(id);
        running.add(id);
      }
      return id;
    });
    vi.stubGlobal("clearInterval", (id: Parameters<typeof clearInterval>[0]) => {
      running.delete(id);
      clear(id);
    });
    return { created, running };
  }

  it("ends its side of a stop so the process can exit, leaves the closed Worker, and the next open terminates it", async () => {
    const { validated, lease } = await project();
    try {
      const { starts, worker } = browser();
      const intervals = keepalives();
      const infrastructure = store(validated, lease);
      await infrastructure.binding();
      expect(intervals.created).toHaveLength(1);
      expect(intervals.running.size).toBe(1);
      await infrastructure.stop();
      expect(intervals.running.size).toBe(0);
      expect(worker.terminated()).toBe(0);
      expect(await infrastructure.serving()).toBe(false);
      await infrastructure.binding();
      expect(worker.terminated()).toBe(1);
      expect(starts).toHaveLength(2);
      await infrastructure.stop();
    } finally {
      await lease.close();
    }
  });

  it("terminates the Worker an earlier instance left, as a restart in one process builds a new one", async () => {
    const { validated, lease } = await project();
    try {
      const { starts, worker } = browser();
      const first = store(validated, lease);
      await first.binding();
      await first.stop();
      expect(worker.terminated()).toBe(0);
      const second = store(validated, lease);
      await second.binding();
      expect(worker.terminated()).toBe(1);
      expect(starts).toHaveLength(2);
      await second.stop();
    } finally {
      await lease.close();
    }
  });

  it("fails a stop whose close was refused, with the Worker terminated, and the lifecycle reports it", async () => {
    const { validated, lease } = await project();
    try {
      // Not fatal, so only the stop can terminate this Worker.
      const refusing: Reply = (message) =>
        message.kind === "close" ? { ok: false, error: { message: "no" } } : answerRows(message);
      const { worker } = browser(refusing);
      const infrastructure = store(validated, lease);
      await infrastructure.binding();
      expect((await refusal(infrastructure.stop())).message).toContain("no");
      expect(worker.terminated()).toBe(1);

      const { worker: reported } = browser(refusing);
      const lifecycle = createProjectSqliteLifecycle({
        projectInstanceId: "local-app:registry",
        project: validated,
        lease,
        infrastructure: store(validated, lease),
      } as never);
      await lifecycle.withDatabasePort(async () => undefined);
      expect(await lifecycle.stop()).toMatchObject({ ok: false, reason: "runtime-unproved" });
      expect(reported.terminated()).toBe(1);
    } finally {
      await lease.close();
    }
  });

  it("terminates a Worker that never answered its close, and the stop succeeds", async () => {
    const { validated, lease } = await project();
    try {
      const silent: Reply = (message) =>
        message.kind === "close" ? undefined : answerRows(message);
      const { worker } = browser(silent);
      const infrastructure = store(validated, lease, 50);
      await infrastructure.binding();
      await expect(infrastructure.stop()).resolves.toBeUndefined();
      expect(worker.terminated()).toBe(1);
    } finally {
      await lease.close();
    }
  });

  it("keeps one project id and store across boots, and says a served store is retained", async () => {
    const { validated, lease } = await project();
    try {
      const { starts } = browser();
      const boot = () => store(validated, lease);
      const first = boot();
      expect(await first.inspect()).toBe("absent");
      const opened = (await first.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      expect(await first.inspect()).toBe("present");
      await first.stop();

      const second = boot();
      const reopened = (await second.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      await second.stop();

      expect(starts).toHaveLength(2);
      expect(starts[0]).toMatchObject({
        storeName: opened.storeName,
        projectInstanceId: opened.projectInstanceId,
        retained: false,
      });
      // A re-minted id here would refuse the store's own file as `other-project`.
      expect(starts[1]).toMatchObject({
        storeName: opened.storeName,
        projectInstanceId: opened.projectInstanceId,
        retained: true,
      });
      expect(reopened.projectInstanceId).toBe(opened.projectInstanceId);
      expect(reopened.resourceManifestDigest).toBe(opened.resourceManifestDigest);
      expect(reopened.worker.token).not.toBe(opened.worker.token);
      await second.validateRetainedBinding(opened, true);
    } finally {
      await lease.close();
    }
  });

  it("records the store before its first open, and stays not retained if that open refuses", async () => {
    const { validated, lease } = await project();
    try {
      const indexedDB = new FakeIndexedDB();
      stubWorker(answerRows, () => ({
        kind: "startup-error",
        storage: true,
        error: { message: "handle", name: "NotFoundError" },
      }));
      const self = (globalThis as unknown as { self: object }).self;
      vi.stubGlobal("self", Object.assign(self, { indexedDB }));
      const infrastructure = store(validated, lease);
      expect(await refusal(infrastructure.binding())).toMatchObject({
        code: "KST_RUNTIME_OPERATION_FAILED",
      });
      expect(indexedDB.records.size).toBe(1);
      expect(await infrastructure.inspect()).toBe("absent");
    } finally {
      await lease.close();
    }
  });

  it("passes the Worker's KST_SQLITE_FILE_REFUSED absent through when the registry says retained and the file is gone", async () => {
    const { validated, lease } = await project();
    try {
      const { worker } = browser();
      expect(worker.terminated()).toBe(0);
      const first = store(validated, lease);
      const opened = (await first.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      await first.stop();
      const self = (globalThis as unknown as { self: { indexedDB: object } }).self;
      const indexedDB = self.indexedDB;
      stubWorker(answerRows, (message) => ({
        kind: "startup-error",
        error: {
          code: "KST_SQLITE_FILE_REFUSED",
          message: `retained ${String(message.retained)}`,
          file: { path: "/data.sqlite", reason: "absent" },
        },
      }));
      const replaced = (globalThis as unknown as { self: object }).self;
      vi.stubGlobal("self", Object.assign(replaced, { indexedDB }));
      const second = store(validated, lease);
      expect(await refusal(second.binding())).toMatchObject({
        code: "KST_SQLITE_FILE_REFUSED",
        repair: { params: { reason: "absent" } },
      });
      // The refusal changed nothing: it still says retained, so it never starts empty.
      expect(await second.inspect()).toBe("present");
      await second.validateRetainedBinding(opened, false);
    } finally {
      await lease.close();
    }
  });

  it("refuses a retained binding of another store, and a served manifest with no retained store", async () => {
    const { validated, lease } = await project();
    try {
      browser();
      const infrastructure = store(validated, lease);
      const unserved = {
        kind: "sqlite-browser-store" as const,
        storeName: STORE,
        projectInstanceId: "local-app:registry",
        resourceManifestDigest: `b3:${"1".repeat(32)}` as const,
        socketPath: "sockets/sqlite.sock",
        worker: {
          revision: 1 as const,
          projectInstanceId: "local-app:registry",
          incarnation: "1",
          token: "a".repeat(32),
          manifestDigest: `b3:${"2".repeat(32)}`,
        },
      };
      expect(await refusal(infrastructure.validateRetainedBinding(unserved, true))).toMatchObject({
        code: "KST_SQLITE_FILE_REFUSED",
        repair: { params: { reason: "absent" } },
      });
      await infrastructure.validateRetainedBinding(unserved, false);
      await infrastructure.binding();
      await expect(infrastructure.validateRetainedBinding(unserved, false)).rejects.toThrow(
        "differs from this project's store",
      );
      await infrastructure.stop();
    } finally {
      await lease.close();
    }
  });

  it("drops a store whose Worker failed, and reopens it from the files under a new token", async () => {
    const { validated, lease } = await project();
    try {
      let fail = false;
      const { starts } = browser((message) =>
        message.kind === "query" && fail
          ? { ok: false, fatal: true, error: { message: "flush", name: "InvalidStateError" } }
          : answerRows(message),
      );
      const infrastructure = store(validated, lease);
      const first = (await infrastructure.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      fail = true;
      expect(
        readDatabaseVehicleFailure(
          await refusal(
            infrastructure.withDatabasePort((port) =>
              port.readStatement({ sql: "select 1", params: [], result: "rows" }),
            ),
          ),
        ),
      ).toEqual({ kind: "vehicle-fault", provider: "sqlite", operation: "statement" });
      fail = false;
      const next = (await infrastructure.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      expect(next.worker.token).not.toBe(first.worker.token);
      expect(starts).toHaveLength(2);
      expect(starts[1]).toMatchObject({ retained: true });
      await infrastructure.stop();
    } finally {
      await lease.close();
    }
  });

  const statement = { sql: "select 1", params: [], result: "rows" } as const;
  it.each<[string, (port: DatabasePort) => Promise<unknown>, "query" | "commit", string]>([
    ["a statement", (port) => port.readStatement(statement), "query", "statement"],
    [
      "a statement in a transaction",
      (port) => port.transaction((session) => session.execute(statement)),
      "query",
      "statement",
    ],
    [
      "a commit",
      (port) => port.transaction((session) => session.execute(statement)),
      "commit",
      "commit",
    ],
  ])(
    "brings a client %s's quota failure at a Worker fatal, over the real server",
    async (_, operation, failing, reported) => {
      const { validated, lease } = await project();
      try {
        let fail = false;
        const { worker } = browser((message) =>
          fail && message.kind === failing
            ? { ...QUOTA_FAILURE, fatal: true }
            : answerRows(message),
        );
        const infrastructure = store(validated, lease);
        const error = await refusal(
          infrastructure.withDatabasePort((port) => {
            fail = true;
            return operation(port);
          }),
        );
        expect(readDatabaseVehicleFailure(error)).toEqual({
          kind: "storage-quota",
          provider: "sqlite",
          operation: reported,
          sqlstate: "53100",
        });
        expect(worker.terminated()).toBe(1);
      } finally {
        await lease.close();
      }
    },
  );

  it("serves on after a refused commit, through the real remote and server", async () => {
    const { validated, lease } = await project();
    try {
      let refuse = true;
      const { worker } = browser((message) => {
        if (message.kind !== "commit" || !refuse) return answerRows(message);
        refuse = false;
        return { ok: false, error: { message: "foreign key check failed", errcode: 787 } };
      });
      const infrastructure = store(validated, lease);
      await infrastructure.withDatabasePort(async (port) => {
        const write = () => port.transaction((session) => session.execute(statement));
        expect(readDatabaseVehicleFailure(await refusal(write()))).toEqual({
          kind: "foreign-key-constraint",
          provider: "sqlite",
          operation: "commit",
          errcode: 787,
        });
        await expect(write()).resolves.toMatchObject({ rows: [{ ready: 1 }] });
      });
      expect(worker.terminated()).toBe(0);
      expect(await infrastructure.serving()).toBe(true);
      await infrastructure.stop();
    } finally {
      await lease.close();
    }
  });

  it("reopens a store whose frame server failed, with its Worker still alive", async () => {
    const { validated, lease } = await project();
    try {
      const { starts, worker } = browser();
      const infrastructure = store(validated, lease);
      const first = (await infrastructure.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      failServer.now!(new Error("server failed"));
      await vi.waitFor(() => expect(worker.terminated()).toBe(1));
      expect(await infrastructure.serving()).toBe(false);
      const next = (await infrastructure.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      expect(next.worker.token).not.toBe(first.worker.token);
      expect(starts).toHaveLength(2);
      await infrastructure.stop();
    } finally {
      await lease.close();
    }
  });

  it("does not keep a store whose Worker died while the registry recorded it", async () => {
    const { validated, lease } = await project();
    try {
      const { starts, worker, indexedDB } = browser();
      const open = indexedDB.open.bind(indexedDB);
      let dying = true;
      indexedDB.open = () => {
        // The registry's write after the Worker started is the one that says retained.
        if (starts.length === 1 && dying) {
          dying = false;
          worker.crash();
        }
        return open();
      };
      const infrastructure = store(validated, lease);
      const first = (await infrastructure.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      expect(dying).toBe(false);
      expect(await infrastructure.serving()).toBe(false);
      const next = (await infrastructure.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      expect(next.worker.token).not.toBe(first.worker.token);
      expect(starts).toHaveLength(2);
      await infrastructure.stop();
    } finally {
      await lease.close();
    }
  });

  it("stops by terminating a Worker stuck in a statement, once the close has waited its bound", async () => {
    const { validated, lease } = await project();
    try {
      let stuck = false;
      let asked = false;
      const { worker } = browser((message) => {
        if (!stuck || message.kind !== "query") return answerRows(message);
        asked = true;
        return undefined;
      });
      const infrastructure = store(validated, lease, 200);
      const first = (await infrastructure.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      const read = refusal(
        infrastructure.withDatabasePort((port) => {
          stuck = true;
          return port.readStatement(statement);
        }),
      );
      await vi.waitFor(() => expect(asked).toBe(true));
      await infrastructure.stop();
      expect(worker.terminated()).toBe(1);
      expect(readDatabaseVehicleFailure(await read)).toMatchObject({ kind: "vehicle-fault" });
      // Nothing behind the stop stays queued.
      stuck = false;
      const next = (await infrastructure.binding()) as BorrowedSqliteBrowserStoreBindingV1;
      expect(next.worker.token).not.toBe(first.worker.token);
      await infrastructure.stop();
    } finally {
      await lease.close();
    }
  });

  it("reports a host over a store that failed as stopped", async () => {
    const { validated, lease } = await project();
    try {
      let fail = false;
      browser((message) =>
        fail && message.kind === "query" ? { ...QUOTA_FAILURE, fatal: true } : answerRows(message),
      );
      const lifecycle = createProjectSqliteLifecycle({
        projectInstanceId: "local-app:registry",
        project: validated,
        lease,
        infrastructure: store(validated, lease),
      } as never);
      await lifecycle.withDatabasePort((port) => port.readStatement(statement));
      await expect(lifecycle.inspectDatabaseState()).resolves.toBe("running");
      fail = true;
      await refusal(lifecycle.withDatabasePort((port) => port.readStatement(statement)));
      await expect(lifecycle.inspectDatabaseState()).resolves.toBe("stopped");
    } finally {
      await lease.close();
    }
  });

  it("stops the store at serving's close after a failed host stop: the host's open transaction fails, acknowledged commits stay", async () => {
    const { validated, lease } = await project();
    try {
      const kinds: string[] = [];
      browser((message) => {
        kinds.push(String(message.kind));
        return answerRows(message);
      });
      const served = serveDatabaseStoreV1(new BrowserSqliteInfrastructure({ project: validated }));
      const infrastructure = browserSqliteStoreV1({
        project: validated,
        lease,
        request: served.request,
      });
      const lifecycle = createProjectSqliteLifecycle({
        projectInstanceId: "local-app:registry",
        project: validated,
        lease,
        infrastructure,
      } as never);
      await infrastructure.withDatabasePort((port) =>
        port.transaction((session) => session.execute(statement)),
      );
      // A host still running holds a write transaction open.
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      let begun!: () => void;
      const open = new Promise<void>((resolve) => (begun = resolve));
      const host = refusal(
        infrastructure.withDatabasePort((port) =>
          port.transaction(async (session) => {
            await session.execute(statement);
            begun();
            await gate;
            return session.execute(statement);
          }),
        ),
      );
      await open;
      hostStop.result = { ok: false, reason: "runtime-unproved", message: "host did not stop" };
      // The lifecycle returns before the store's stop, so the store still serves that host.
      expect(await lifecycle.stop()).toMatchObject({ ok: false, reason: "runtime-unproved" });
      expect(kinds).not.toContain("close");
      expect(await infrastructure.serving()).toBe(true);
      // Serving's close stops it under the host.
      await served.stop();
      expect(await infrastructure.serving()).toBe(false);
      release();
      expect(await host).toBeInstanceOf(Error);
      // The acknowledged write committed before the host's began; the host's rolled back before
      // the Worker closed, and nothing after the close reached the store.
      expect(kinds).toEqual([
        "query",
        "begin",
        "query",
        "commit",
        "begin",
        "query",
        "rollback",
        "close",
      ]);
    } finally {
      hostStop.result = { ok: true };
      await lease.close();
    }
  });
});
