// The service process owns this guest-created dedicated Worker, the one thread that holds a project's
// SQLite store: `opfs-sahpool` keeps every access handle for its whole life, so no second context can
// open the files. The core (`@karst/os/sqlite-connection`) runs here unchanged, over the oo1 adapter
// below, because its SQL functions must answer synchronously beside the connection. A browser project
// therefore holds every duty of a native one, and other processes reach it by messages.
//
// Built by `provider-bundles.ts`, with sqlite-wasm loaded from the image rather than bundled.
import {
  observingQuota,
  reportSqliteError,
  SQLITE_API_CONFIG,
  sqliteStatementCache,
} from "@karst/os/browser-sqlite-driver";
import {
  createWorkQueue,
  DatabasePortRefusal,
  structuredField,
  type DatabaseTransactionOptions,
  type SerializedDatabaseSession,
  type SerializedDatabaseSource,
} from "@karst/os/database-source";
import {
  prepareSqliteConnection,
  SqliteDatabaseFileRefusal,
  sourceOverConnection,
  type SqliteConnection,
  type SqliteStatement,
  type SqliteStatementParameter,
} from "@karst/os/sqlite-connection";
import {
  encodeSqliteWorkerFailure,
  SQLITE_STORE_DATABASE_PATH,
  SQLITE_STORE_NAME,
  type SqliteWorkerMessage,
  type SqliteWorkerRequest,
  type SqliteWorkerStart,
} from "@karst/os/sqlite-worker-protocol";

// Relative to this Worker's image URL, so the image Service Worker serves the selected version.
const SQLITE_ENTRY = new URL(
  "../node_modules/@sqlite.org/sqlite-wasm/dist/index.mjs",
  import.meta.url,
).href;
/** History's capacity; this store holds a database and its WAL. A full pool answers `CANTOPEN`. */
const POOL_CAPACITY = 8;
/**
 * A just-terminated writer may still hold the lock or the files. Chrome ends a Worker inside a long
 * statement or `Atomics.wait` only 2 s after its terminate, and 4 s after it when its parent, the service
 * process's Worker, sits in `Atomics.wait` too (at most 4,022 ms measured;
 * docs/specs/browser-runtime.md#browser-durable-stores). So 26 attempts, at least 5 s.
 */
const HELD_STORE_ATTEMPTS = 26;
const HELD_STORE_RETRY_MS = 200;
/** One connection, so nothing else can hold the write lock: a `BUSY` will not clear by waiting. */
const BUSY_RETRY_LIMIT_MS = 0;
/**
 * WAL frames at which the Worker checkpoints, once the work that wrote them was answered: 4 MiB of
 * sqlite-wasm's 8 KiB pages.
 */
const WAL_CHECKPOINT_FRAMES = 500;

interface Oo1Statement {
  readonly pointer: unknown;
  bind(position: number | string, value: unknown): unknown;
  step(): boolean;
  /** Fills the target from the current row. An integer past 2^53 arrives as a bigint. */
  get<T extends object>(target: T): T;
  /** Throws what the last step left, which is the commit's result if it stopped before done. */
  reset(alsoClearBinds: boolean): unknown;
  finalize(): unknown;
}

interface Oo1Database {
  readonly pointer: unknown;
  isOpen(): boolean;
  prepare(sql: string): Oo1Statement;
  exec(sql: string): unknown;
  createFunction(name: string, xFunc: () => unknown, options: { arity: number }): unknown;
  close(): void;
}

interface SahPool {
  readonly vfsName: string;
  readonly OpfsSAHPoolDb: new (options: { filename: string; flags: string }) => Oo1Database;
  getFileNames(): string[];
  /** Closes every access handle and keeps the files. Refuses while a file is open. */
  pauseVfs(): unknown;
  reserveMinimumCapacity(minimum: number): Promise<number>;
}

interface Sqlite3 {
  readonly config: { readonly error?: unknown };
  readonly capi: {
    sqlite3_get_autocommit(database: unknown): number;
    sqlite3_bind_double(statement: unknown, position: number, value: number): number;
    sqlite3_bind_parameter_index(statement: unknown, name: string): number;
  };
  installOpfsSAHPoolVfs(options: {
    name: string;
    initialCapacity: number;
    verbosity: number;
    preserveOnInitFailure: boolean;
    forceReinitIfPreviouslyFailed: boolean;
  }): Promise<SahPool>;
}

type WorkerPort = {
  postMessage(message: SqliteWorkerMessage): void;
  onmessage: ((event: { readonly data: SqliteWorkerRequest }) => void) | null;
  start(): void;
  close(): void;
};

type SyncAccessHandlePrototype = Record<string, (...args: never[]) => unknown>;

let port: WorkerPort;
let source: (SerializedDatabaseSource & { close(): void }) | undefined;
let opened: SqliteConnection | undefined;
let checkpointQueued = false;
let pool: SahPool | undefined;
let releaseLifetime: (() => void) | undefined;
let ready = false;
let closing = false;
let held: HeldTransaction | undefined;
// The first failed OPFS operation of the store. The engine's state is then unknown, so this Worker
// reports it at once, answers nothing more and never closes, since a close would checkpoint: the
// files as they stand are the safest known state, and the service process terminates this Worker and
// reopens from them.
let storageFailure: Error | undefined;
let failureReported = false;
let heldRetries = HELD_STORE_ATTEMPTS - 1;

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Waits out one held-store refusal, or says the attempts are spent. */
async function retryHeldStore(): Promise<boolean> {
  if (heldRetries === 0) return false;
  heldRetries -= 1;
  await delay(HELD_STORE_RETRY_MS);
  return true;
}

/**
 * What `karst_backend_pid()` answers, in a backend pid's form: a storage proof reads digits. Never the
 * Worker's identity, which is the frame server's token, and authored SQL can read this.
 */
const newBackendId = (): string => String(crypto.getRandomValues(new Uint32Array(1))[0]);

function reportFailure(message: SqliteWorkerMessage): void {
  if (failureReported) return;
  failureReported = true;
  port.postMessage(message);
}

function recordStorageFailure(error: unknown): void {
  if (storageFailure !== undefined) return;
  storageFailure = error instanceof Error ? error : new Error(String(error));
  reportFailure(
    ready
      ? { kind: "storage-failed", error: encodeSqliteWorkerFailure(storageFailure) }
      : startupError(storageFailure),
  );
}

/**
 * Records every failed OPFS operation where the browser reports it. The VFS's report does not reach
 * all of them: `xFileSize` calls `getSize` outside any catch, so that exception unwinds through wasm,
 * and a header write's short count is ignored. Install opens its handles before this matters: a
 * refused `createSyncAccessHandle` rejects the install, and is not observed so that it can retry.
 */
function observeStorage(): void {
  const handle = (globalThis as unknown as { FileSystemSyncAccessHandle: { prototype: object } })
    .FileSystemSyncAccessHandle.prototype as SyncAccessHandlePrototype;
  for (const name of ["read", "write", "truncate", "getSize", "flush"]) {
    const original = handle[name]!;
    handle[name] = function observed(this: unknown, ...args: never[]) {
      try {
        const result = original.apply(this, args);
        if (name === "write" && result !== (args[0] as ArrayBufferView).byteLength) {
          throw new Error("SQLite OPFS write was incomplete");
        }
        return result;
      } catch (error) {
        recordStorageFailure(error);
        throw error;
      }
    };
  }
}

/**
 * `resultCode` is SQLite's when oo1 checked a call, and `SQLITE_ERROR` when oo1 refused for itself. So
 * this reads only calls that reach SQLite (prepare, step, reset, exec), on an open handle.
 */
function withErrcode(error: unknown): unknown {
  const resultCode = structuredField(error, "resultCode");
  if (typeof resultCode === "number") Object.assign(error as object, { errcode: resultCode });
  return error;
}

/** No errcode: it reads as the driver's own, which may follow a step that wrote. */
function driverFailure(error: unknown): Error {
  return new Error(error instanceof Error ? error.message : String(error), { cause: error });
}

/**
 * `Stmt.bind` binds an integral `number` as INT64, which wraps past 2^63 and answers `integer` for
 * `2**53`, so a `number` goes to `sqlite3_bind_double` as it does on `node:sqlite`.
 */
function bindParameters(
  sqlite: Sqlite3,
  statement: Oo1Statement,
  params: readonly SqliteStatementParameter[],
): void {
  const bindOne = (position: number | string, value: unknown): void => {
    if (typeof value !== "number") {
      statement.bind(position, value);
      return;
    }
    const { capi } = sqlite;
    const rc = capi.sqlite3_bind_double(
      statement.pointer,
      typeof position === "number"
        ? position
        : capi.sqlite3_bind_parameter_index(statement.pointer, position),
      value,
    );
    if (rc !== 0) throw new Error(`SQLite refused a bound number (result code ${rc})`);
  };
  const [first] = params;
  try {
    if (
      params.length === 1 &&
      typeof first === "object" &&
      first !== null &&
      !(first instanceof Uint8Array)
    ) {
      for (const [name, value] of Object.entries(first)) bindOne(name, value);
    } else {
      params.forEach((value, index) => bindOne(index + 1, value));
    }
  } catch (error) {
    throw driverFailure(error);
  }
}

function connection(
  sqlite: Sqlite3,
  db: Oo1Database,
  vfsName: string,
  backendId: string,
): SqliteConnection {
  const observed = <T>(call: () => T): T =>
    observingQuota(vfsName, () => {
      // Nothing reaches SQLite after the first failed OPFS operation. A statement or `COMMIT` already
      // queued would otherwise land on whatever that failure left (a refused journal open keeps the
      // transaction open), so the transaction's earlier work could commit without it.
      if (storageFailure !== undefined) throw storageFailure;
      // As `node:sqlite` refuses it: no errcode. oo1's own refusal would read as `SQLITE_ERROR`.
      if (!db.isOpen()) throw new Error("the SQLite connection is closed");
      try {
        return call();
      } catch (error) {
        // A trap leaves the wasm heap as unknown as a failed OPFS operation leaves the engine.
        if (error instanceof WebAssembly.RuntimeError) recordStorageFailure(error);
        throw withErrcode(error);
      }
    });
  const statements = sqliteStatementCache(
    (sql: string) => db.prepare(sql),
    (statement: Oo1Statement, params: readonly SqliteStatementParameter[]) =>
      bindParameters(sqlite, statement, params),
  );
  return {
    journalMode: "wal",
    backendId,
    get isOpen() {
      return db.isOpen();
    },
    get isTransaction() {
      if (!db.isOpen()) throw new Error("the SQLite connection is closed");
      return sqlite.capi.sqlite3_get_autocommit(db.pointer) === 0;
    },
    prepare(sql) {
      let arrays = false;
      const readRow = (statement: Oo1Statement): unknown => {
        let row: object;
        try {
          row = statement.get(arrays ? [] : Object.create(null));
        } catch (error) {
          throw driverFailure(error);
        }
        // `node:sqlite` throws here. An application never sees a type only the browser produces.
        for (const value of Object.values(row)) {
          if (typeof value === "bigint") {
            throw new Error("SQLite integer result is past the safe integer range");
          }
        }
        return row;
      };
      const statement: SqliteStatement = {
        get: (...params) =>
          observed(() =>
            statements.use(sql, params, (bound) => (bound.step() ? readRow(bound) : undefined)),
          ),
        all: (...params) =>
          observed(() =>
            statements.use(sql, params, (bound) => {
              const rows: unknown[] = [];
              while (bound.step()) rows.push(readRow(bound));
              return rows;
            }),
          ),
        run: (...params) =>
          observed(() =>
            statements.use(sql, params, (bound) => {
              while (bound.step());
            }),
          ),
        setReturnArrays(enabled) {
          arrays = enabled;
        },
      };
      return statement;
    },
    exec(sql) {
      observed(() => {
        db.exec(sql);
      });
    },
    function(name, implementation) {
      observed(() => db.createFunction(name, () => implementation(), { arity: 0 }));
    },
    close() {
      observed(() => {
        statements.clear();
        db.close();
      });
    },
    yield: () => delay(0),
  };
}

interface HeldTransaction {
  readonly id: string;
  readonly session: SerializedDatabaseSession;
  /** Statements in arrival order, then the decision. */
  readonly queue: ReturnType<typeof createWorkQueue>;
  decide(decision: "commit" | "rollback"): void;
  decided: boolean;
  /** The request a commit or rollback answers. Absent for `close`'s rollback. */
  settlementId?: number;
  /** The last failure a statement of this transaction was answered with. */
  statementFailure?: unknown;
}

/** One statement of a held transaction, in arrival order. */
const heldStatement = <T>(
  owner: HeldTransaction,
  work: (session: SerializedDatabaseSession) => Promise<T>,
): Promise<T> =>
  owner.queue(async () => {
    try {
      return await work(owner.session);
    } catch (error) {
      owner.statementFailure = error;
      throw error;
    }
  });

/**
 * A settlement failure SQLite did not answer leaves the store's state unknown. Only a refusal, a result
 * code, or the core repeating what a statement already reported is explained: that last one is a driver's
 * refused result (a RETURNING integer past 2^53), which ended this transaction by a rollback that ran.
 */
function settlementExplained(owner: HeldTransaction, error: unknown): boolean {
  return (
    error instanceof DatabasePortRefusal ||
    typeof structuredField(error, "errcode") === "number" ||
    error === owner.statementFailure
  );
}

function reply(id: number, value?: unknown, error?: unknown): void {
  if (storageFailure !== undefined) {
    port.postMessage({
      id,
      ok: false,
      error: encodeSqliteWorkerFailure(storageFailure),
      fatal: true,
    });
  } else if (error === undefined) {
    port.postMessage(value === undefined ? { id, ok: true } : { id, ok: true, value });
  } else {
    port.postMessage({ id, ok: false, error: encodeSqliteWorkerFailure(error) });
  }
}

function throwIfStopped(): void {
  if (storageFailure !== undefined) throw storageFailure;
  if (closing || source === undefined) throw new Error("the SQLite Worker is closed");
}

/**
 * A TRUNCATE checkpoint once the WAL holds `WAL_CHECKPOINT_FRAMES`, queued behind the work that wrote:
 * its answer has gone, and `wal_autocheckpoint=0` keeps every COMMIT from checkpointing. With one
 * connection nothing reads beside it, so it copies every frame and empties the WAL. A failure is the
 * store's, as any failed OPFS operation is.
 */
function checkpointWhenDue(database: SerializedDatabaseSource): void {
  if (checkpointQueued) return;
  checkpointQueued = true;
  void database.serialized(async () => {
    checkpointQueued = false;
    if (storageFailure !== undefined || closing) return;
    try {
      const { log } = opened!.prepare("PRAGMA wal_checkpoint(NOOP)").get() as { log: number };
      if (log >= WAL_CHECKPOINT_FRAMES) opened!.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    } catch (error) {
      recordStorageFailure(error);
    }
  });
}

function heldTransaction(id: string): HeldTransaction {
  const transaction = held;
  if (transaction === undefined || transaction.id !== id || transaction.decided) {
    throw new Error("SQLite transaction identity differs");
  }
  return transaction;
}

/** Runs on the queue slot and holds it until the transaction's decision and its end. */
async function runTransaction(
  database: SerializedDatabaseSource,
  message: Extract<SqliteWorkerRequest, { kind: "begin" }>,
): Promise<void> {
  const rollback = new Error("SQLite transaction rolled back");
  let entered: HeldTransaction | undefined;
  const body = async (session: SerializedDatabaseSession): Promise<void> => {
    // A `close` that arrived during `BEGIN`'s yield found nothing held to roll back.
    throwIfStopped();
    const decision = await new Promise<"commit" | "rollback">((decide) => {
      entered = {
        id: message.transaction,
        session,
        queue: createWorkQueue(),
        decide,
        decided: false,
      };
      held = entered;
      reply(message.id, { transaction: message.transaction });
    });
    if (decision === "rollback") throw rollback;
  };
  const options: DatabaseTransactionOptions | undefined =
    message.foreignKeys === undefined ? undefined : { foreignKeys: message.foreignKeys };
  try {
    // A preview's `readOnly` arrives as its `control` statement; the core rolls it back and checks it.
    if (message.mode === "snapshot") await database.snapshot(body);
    else if (message.mode === "preview") await database.preview(body);
    else await database.transaction(body, options);
    if (entered!.settlementId !== undefined) reply(entered!.settlementId);
    if (message.mode === "write") checkpointWhenDue(database);
  } catch (error) {
    if (entered === undefined) reply(message.id, undefined, error);
    else if (entered.settlementId !== undefined) {
      if (error !== rollback && !settlementExplained(entered, error)) recordStorageFailure(error);
      reply(entered.settlementId, undefined, error === rollback ? undefined : error);
    }
  } finally {
    held = undefined;
  }
}

async function execute(message: SqliteWorkerRequest): Promise<void> {
  const { id } = message;
  if (!Number.isSafeInteger(id) || id < 1) return;
  try {
    throwIfStopped();
    const database = source!;
    switch (message.kind) {
      case "query": {
        const { transaction, sql, params, rowMode, expectation } = message;
        if (transaction === undefined) {
          const result = await database.serialized(async () => {
            throwIfStopped();
            return database.run(sql, params, rowMode, expectation);
          });
          reply(id, result);
          // It may have written, in its own commit.
          checkpointWhenDue(database);
        } else {
          const owner = heldTransaction(transaction);
          reply(
            id,
            await heldStatement(owner, (session) => session.run(sql, params, rowMode, expectation)),
          );
        }
        return;
      }
      case "control": {
        const owner = heldTransaction(message.transaction);
        await heldStatement(owner, (session) => session.control(message.sql));
        reply(id);
        return;
      }
      case "begin":
        void database.serialized(async () => {
          try {
            throwIfStopped();
          } catch (error) {
            reply(id, undefined, error);
            return;
          }
          await runTransaction(database, message);
        });
        return;
      case "commit":
      case "rollback": {
        const owner = heldTransaction(message.transaction);
        owner.decided = true;
        owner.settlementId = id;
        void owner.queue(async () => owner.decide(message.kind));
        return;
      }
      case "close": {
        closing = true;
        if (held !== undefined && !held.decided) {
          held.decided = true;
          held.decide("rollback");
        }
        await database.serialized(async () => {
          database.close();
          // Every access handle goes before the lifetime lock.
          pool!.pauseVfs();
        });
        reply(id);
        releaseLifetime?.();
        return;
      }
      default:
        throw new Error("SQLite worker operation is invalid");
    }
  } catch (error) {
    reply(id, undefined, error);
  }
}

/**
 * A startup refusal for the service process. NoModificationAllowedError: another Worker still holds
 * one of the store's files, as KST_BROWSER_RUNTIME_DATABASE_LOCKED. A file this project may not open refuses as itself. Any other
 * failure is the store's (quota KST_BROWSER_STORAGE_QUOTA_EXCEEDED, otherwise KST_RUNTIME_OPERATION_FAILED).
 */
function startupError(error: unknown): SqliteWorkerMessage {
  const cause = storageFailure ?? error;
  if ((cause as { name?: unknown } | undefined)?.name === "NoModificationAllowedError") {
    return {
      kind: "startup-error",
      error: {
        code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
        message: `SQLite OPFS store is held: ${(cause as Error).message}`,
      },
    };
  }
  const failure = encodeSqliteWorkerFailure(cause);
  return cause instanceof SqliteDatabaseFileRefusal
    ? { kind: "startup-error", error: failure }
    : { kind: "startup-error", error: failure, storage: true };
}

async function initializeSqlite(): Promise<Sqlite3> {
  (globalThis as { sqlite3ApiConfig?: unknown }).sqlite3ApiConfig = SQLITE_API_CONFIG;
  const module = (await import(SQLITE_ENTRY)) as { default: () => Promise<Sqlite3> };
  const sqlite = await module.default();
  if (sqlite.config.error !== reportSqliteError) {
    throw new TypeError("the SQLite Worker cannot observe storage failures");
  }
  return sqlite;
}

async function installPool(sqlite: Sqlite3, vfsName: string): Promise<SahPool> {
  for (;;) {
    try {
      return await sqlite.installOpfsSAHPoolVfs({
        name: vfsName,
        initialCapacity: POOL_CAPACITY,
        // At 1 or more the VFS reports each OPFS exception it stores; 2 is its default.
        verbosity: 2,
        // Without it a failed install deletes the pool directory (`removeVfs`).
        preserveOnInitFailure: true,
        forceReinitIfPreviouslyFailed: true,
      });
    } catch (error) {
      const name = (error as { name?: unknown } | undefined)?.name;
      if (name !== "NoModificationAllowedError" || !(await retryHeldStore())) throw error;
    }
  }
}

function openSource(sqlite: Sqlite3, installed: SahPool, start: SqliteWorkerStart): void {
  // A pool drops a file whose header digest fails, so a retained store can arrive here without it.
  if (start.retained && !installed.getFileNames().includes(SQLITE_STORE_DATABASE_PATH)) {
    throw new SqliteDatabaseFileRefusal(SQLITE_STORE_DATABASE_PATH, "absent");
  }
  const db = observingQuota(installed.vfsName, () => {
    try {
      return new installed.OpfsSAHPoolDb({ filename: SQLITE_STORE_DATABASE_PATH, flags: "c" });
    } catch (error) {
      throw withErrcode(error);
    }
  });
  const open = connection(sqlite, db, installed.vfsName, newBackendId());
  try {
    // Before the first read: `opfs-sahpool` has no shared memory, so WAL keeps its index in this
    // connection's heap, which only exclusive locking allows. Without it `journal_mode=WAL` answers
    // the old mode, which `prepareSqliteConnection` refuses, and a file left in WAL cannot open.
    open.exec("PRAGMA locking_mode=EXCLUSIVE");
    open.exec("PRAGMA wal_autocheckpoint=0");
    prepareSqliteConnection(open, {
      path: SQLITE_STORE_DATABASE_PATH,
      projectInstanceId: start.projectInstanceId,
      ...(start.bootDdl === undefined ? {} : { bootDdl: start.bootDdl }),
    });
    source = sourceOverConnection(open, BUSY_RETRY_LIMIT_MS);
    opened = open;
  } catch (error) {
    if (storageFailure === undefined) open.close();
    throw error;
  }
}

async function holdStore(start: SqliteWorkerStart, id: string): Promise<void> {
  try {
    const sqlite = await initializeSqlite();
    observeStorage();
    pool = await installPool(sqlite, `karst-sqlite-${id}`);
    // `initialCapacity` applies only to an empty pool, and `preserveOnInitFailure` keeps a partial
    // one: a first boot that failed after one slot would otherwise refuse every later journal.
    await pool.reserveMinimumCapacity(POOL_CAPACITY);
    openSource(sqlite, pool, start);
    if (storageFailure !== undefined) throw storageFailure;
    ready = true;
    port.postMessage({ kind: "ready", workerIdentity: start.workerIdentity });
    await new Promise<void>((resolve) => {
      releaseLifetime = resolve;
    });
  } catch (error) {
    reportFailure(startupError(error));
    // A failed open may still hold some of the store's access handles. Keep the lock until the
    // service process terminates this Worker, so no successor meets them.
    await new Promise(() => {});
  }
}

function validStart(data: unknown): data is SqliteWorkerStart {
  const start = data as Partial<SqliteWorkerStart> | null | undefined;
  if (start?.kind !== "start" || typeof start.storeName !== "string") return false;
  if (!SQLITE_STORE_NAME.test(start.storeName)) return false;
  return (
    start.mode === "open" &&
    /^[0-9a-f]{32}$/.test(start.workerIdentity ?? "") &&
    typeof start.projectInstanceId === "string" &&
    start.projectInstanceId.length > 0 &&
    typeof start.retained === "boolean" &&
    (start.bootDdl === undefined || typeof start.bootDdl === "string")
  );
}

async function takeStore(start: SqliteWorkerStart): Promise<void> {
  const id = SQLITE_STORE_NAME.exec(start.storeName)![1]!;
  // Under `karst/`, so the browser runtime's teardown waits for its release.
  const lockName = `karst/sqlite/${id}`;
  for (;;) {
    let entered = false;
    await navigator.locks.request(
      lockName,
      { mode: "exclusive", ifAvailable: true },
      async (lock) => {
        if (lock === null) return;
        entered = true;
        await holdStore(start, id);
      },
    );
    if (entered) return;
    if (!(await retryHeldStore())) {
      port.postMessage({
        kind: "startup-error",
        error: {
          code: "KST_BROWSER_RUNTIME_DATABASE_LOCKED",
          message: "SQLite writer lock is held",
        },
      });
      return;
    }
  }
}

(
  globalThis as unknown as {
    onmessage: (event: { readonly data: unknown; readonly ports: readonly WorkerPort[] }) => void;
  }
).onmessage = ({ data, ports }) => {
  const supplied = ports[0];
  if (port !== undefined || supplied === undefined) return;
  if (!validStart(data)) {
    // A caller built for another store protocol gets a coded refusal at once, not a readiness timeout.
    const storeName = (data as { storeName?: unknown } | null | undefined)?.storeName;
    supplied.postMessage({
      kind: "startup-error",
      error: {
        code: "KST_RUNTIME_OPERATION_FAILED",
        message: `SQLite worker refused its start message (store ${JSON.stringify(storeName)})`,
      },
    });
    return;
  }
  port = supplied;
  port.onmessage = ({ data: message }) => {
    void execute(message);
  };
  port.start();
  void takeStore(data);
};
