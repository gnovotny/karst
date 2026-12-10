import { sha256Hex } from "@karst/crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

import {
  observingQuota,
  reportBrowserSqliteVfsError,
  reportSqliteError,
  SQLITE_API_CONFIG,
  sqliteStatementCache,
} from "./browser-sqlite-driver.js";
import { BrowserStorageQuotaError, holdEventLoopWhilePending } from "./index.js";
import type {
  AcceptedHistoryConnection,
  AcceptedHistoryDatabase,
  AcceptedHistoryOpenMode,
  AcceptedHistoryStatement,
  SqliteRow,
  SqliteValue,
} from "./index.js";
import type { BrowserRuntimeProfile } from "./browser-profile.js";

const POOL_NAME = "host-accepted-history";
/**
 * The writer lock is `karst/accepted-history/<32 hex>`, beside the pool directory
 * `.host-accepted-history-<32 hex>`: under `karst/`, so the thin runtime's teardown waits
 * for its release like every other Karst lock.
 */
const LOCK_PREFIX = "karst/accepted-history/";
/**
 * How long a history open waits for a held writer lock before it refuses: a terminated Worker's Web
 * Locks stay held 2-4 s after it ends, as when a service restarts after its authoring thread died.
 */
const WRITER_LOCK_WAIT_MS = 6_000;

type WasmStatement = {
  readonly columnCount: number;
  bind(parameters: SqliteValue[]): void;
  step(): boolean;
  get(target: Record<string, SqliteValue>): SqliteRow;
  /** Throws when `sqlite3_reset` reports an error; `true` also clears bindings. */
  reset(alsoClearBinds: boolean): void;
  finalize(): void;
};

type WasmDatabase = {
  exec(sql: string): void;
  prepare(sql: string): WasmStatement;
  changes(): number | bigint;
  selectValue(sql: string): SqliteValue | undefined;
  close(): void;
};

type SAHPool = {
  readonly vfsName: string;
  OpfsSAHPoolDb: new (options: { filename: string; flags: string }) => WasmDatabase;
  getFileNames(): string[];
  importDb(filename: string, bytes: Uint8Array): number;
  /** Disassociates one unused file from the pool; false when it is absent. */
  unlink(filename: string): boolean;
  /** Releases SyncAccessHandles without deleting durable files. */
  pauseVfs(): void;
  reserveMinimumCapacity(minimum: number): Promise<number>;
};

type BrowserLockManager = {
  request(
    name: string,
    options: { mode: "exclusive"; ifAvailable: true } | { mode: "exclusive"; signal: AbortSignal },
    callback: (lock: object | null) => Promise<void>,
  ): Promise<void>;
};

type BrowserAcceptedHistoryBusyReason =
  | "writer-already-open"
  | "lock-unavailable"
  | "writer-lock-not-held";

/** Refuses a second SQLite write transaction in the same SAH pool, or a write without its lock. */
export class BrowserAcceptedHistoryBusyError extends Error {
  readonly code = "KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT" as const;
  readonly fault = "system" as const;
  readonly repair: Readonly<{
    id: "report-system-fault";
    params: Readonly<{ component: "accepted-history"; reason: BrowserAcceptedHistoryBusyReason }>;
  }>;

  constructor(reason: BrowserAcceptedHistoryBusyReason = "writer-already-open") {
    super(`KST_BROWSER_RUNTIME_HISTORY_WRITER_CONFLICT: browser accepted-history ${reason}`);
    this.name = "BrowserAcceptedHistoryBusyError";
    this.repair = Object.freeze({
      id: "report-system-fault",
      params: Object.freeze({ component: "accepted-history", reason }),
    });
  }
}

export { BrowserStorageQuotaError, reportBrowserSqliteVfsError };

/** SQLite C ABI values (sqlite3.h). */
const SQLITE_OK = 0;
const SQLITE_IOERR_SHORT_READ = 10 | (2 << 8);
const SQLITE_OPEN_READONLY = 0x1;

type WasmPointer = number | bigint;
type WasmFunction = (...args: (WasmPointer | number)[]) => number;
type WasmStruct = { readonly pointer: WasmPointer } & Record<`$${string}`, WasmPointer>;

/** @internal The low-level API `vfsFileHeadReader` reads through. */
export type SqliteWasmFileApi = {
  readonly capi: {
    sqlite3_vfs_find(name: string): WasmPointer;
    sqlite3_vfs: new (pointer: WasmPointer) => WasmStruct;
    sqlite3_io_methods: new (pointer?: WasmPointer) => WasmStruct;
    sqlite3_file: new (pointer: WasmPointer) => WasmStruct & { dispose(): void };
  };
  readonly wasm: {
    functionEntry(pointer: WasmPointer): WasmFunction | undefined;
    alloc(size: number): WasmPointer;
    dealloc(pointer: WasmPointer): void;
    allocCString(text: string): WasmPointer;
    heap8u(): Uint8Array;
  };
};

/**
 * Reads a file head through the pool VFS's own `xOpen`/`xRead`/`xClose`, the calls SQLite makes.
 * The pinned pool exposes whole-file `exportFile` only, and its SyncAccessHandles are exclusive,
 * so the VFS is the one partial reader. The read-only open neither creates nor deletes a file;
 * `xRead` reports a file shorter than `length` as SQLITE_IOERR_SHORT_READ.
 * @internal Exported for the unit test; production reaches it through initialization.
 */
export function vfsFileHeadReader(
  sqlite: SqliteWasmFileApi,
  vfsName: string,
): BrowserFileHeadReader {
  const { capi, wasm } = sqlite;
  const functionAt = (struct: WasmStruct, member: `$${string}`): WasmFunction => {
    const pointer = struct[member];
    const found = pointer ? wasm.functionEntry(pointer) : undefined;
    if (typeof found !== "function") throw new TypeError(`SQLite struct lacks ${member}`);
    return found;
  };
  return (path, length) => {
    const pVfs = capi.sqlite3_vfs_find(vfsName);
    if (!pVfs) throw new TypeError(`SQLite VFS ${vfsName} is not registered`);
    const vfs = new capi.sqlite3_vfs(pVfs);
    const open = functionAt(vfs, "$xOpen");
    const fileSize = Number(vfs.$szOsFile);
    const allocations: WasmPointer[] = [];
    const allocate = (size: number): WasmPointer => {
      const pointer = wasm.alloc(size);
      allocations.push(pointer);
      wasm.heap8u().fill(0, Number(pointer), Number(pointer) + size);
      return pointer;
    };
    try {
      const pFile = allocate(fileSize);
      const pOutFlags = allocate(4);
      const pDest = allocate(length);
      const zName = wasm.allocCString(path);
      allocations.push(zName);
      const opened = open(pVfs, zName, pFile, SQLITE_OPEN_READONLY, pOutFlags);
      if (opened !== SQLITE_OK)
        throw new Error(`SQLite VFS cannot open ${path} (result code ${opened})`);
      const file = new capi.sqlite3_file(pFile);
      const pMethods = file.$pMethods;
      file.dispose();
      const methods = new capi.sqlite3_io_methods(pMethods);
      const close = functionAt(methods, "$xClose");
      try {
        const read = functionAt(methods, "$xRead");
        const rc = read(pFile, pDest, length, BigInt(0));
        if (rc === SQLITE_IOERR_SHORT_READ) return undefined;
        if (rc !== SQLITE_OK) throw new Error(`SQLite VFS cannot read ${path} (result code ${rc})`);
        return wasm.heap8u().slice(Number(pDest), Number(pDest) + length);
      } finally {
        const closed = close(pFile);
        if (closed !== SQLITE_OK)
          // oxlint-disable-next-line eslint/no-unsafe-finally -- a failed close must fail the read
          throw new Error(`SQLite VFS cannot close ${path} (result code ${closed})`);
      }
    } finally {
      for (const pointer of allocations) wasm.dealloc(pointer);
    }
  };
}

export interface BrowserAcceptedHistoryDatabase extends AcceptedHistoryDatabase {
  readonly kind: "opfs-sahpool";
  /** Any logical file, including a journal left without its main database. */
  hasFiles(): boolean;
  hasFile(path: string): boolean;
  /**
   * The first `length` bytes of a logical file, or `undefined` when the file is shorter. Reads
   * only those bytes; the pool's `exportFile` would copy the whole file.
   */
  readFileHead(path: string, length: number): Uint8Array | undefined;
}

/** Reads the first `length` bytes of one pool file; `undefined` when the file is shorter. */
export type BrowserFileHeadReader = (path: string, length: number) => Uint8Array | undefined;

export interface LockedBrowserAcceptedHistoryDatabase extends BrowserAcceptedHistoryDatabase {
  /** Pauses the VFS, then releases the browser lock; refuses release with live SQLite handles. */
  releaseWriter(): Promise<void>;
}

function statementCache(vfsName: string, database: WasmDatabase) {
  const { use, clear } = sqliteStatementCache(
    (sql: string) => database.prepare(sql),
    (prepared: WasmStatement, parameters: SqliteValue[]) => {
      if (parameters.length > 0) prepared.bind(parameters);
    },
  );
  const observed = <T>(
    sql: string,
    parameters: SqliteValue[],
    operation: (prepared: WasmStatement) => T,
  ): T => observingQuota(vfsName, () => use(sql, parameters, operation));
  return {
    prepare: (sql: string): AcceptedHistoryStatement =>
      Object.freeze({
        run: (...parameters: SqliteValue[]) =>
          observed(sql, parameters, (prepared) => {
            prepared.step();
            return Object.freeze({
              changes: database.changes(),
              lastInsertRowid: use("SELECT last_insert_rowid()", [], (rowid) =>
                rowid.step() ? Object.values(rowid.get({}))[0] : undefined,
              ) as number | bigint,
            });
          }),
        get: (...parameters: SqliteValue[]) =>
          observed(sql, parameters, (prepared) =>
            prepared.step() ? (prepared.get({}) as SqliteRow) : undefined,
          ),
        all: (...parameters: SqliteValue[]) =>
          observed(sql, parameters, (prepared) => {
            const rows: SqliteRow[] = [];
            while (prepared.step()) rows.push(prepared.get({}) as SqliteRow);
            return rows;
          }),
      }),
    /** How many columns a statement's rows have: none for a write without `RETURNING`. */
    columns: (sql: string): number => use(sql, [], (prepared) => prepared.columnCount),
    clear,
  };
}

/**
 * A live pool is bound to one service process; the supervisor destroys the SDK client on service process death.
 * @internal Exported for the quota unit test; production reaches it through initialization.
 */
export function browserAcceptedHistoryDatabaseFromPool(
  pool: SAHPool,
  readFileHead: BrowserFileHeadReader,
): BrowserAcceptedHistoryDatabase {
  const transactions = new Map<string, WasmDatabase>();
  return Object.freeze({
    kind: "opfs-sahpool" as const,
    hasFiles: () => pool.getFileNames().length !== 0,
    hasFile: (path: string) => pool.getFileNames().includes(path),
    readFileHead,
    open(path: string, mode: AcceptedHistoryOpenMode): AcceptedHistoryConnection {
      const database = new pool.OpfsSAHPoolDb({
        filename: path,
        flags:
          mode === "readOnly" || mode === "readOnlyImmutable" ? "r" : mode === "create" ? "c" : "w",
      });
      // The pool has no shared memory, so SQLite keeps the WAL index in the connection's heap, which
      // only exclusive locking allows. Set before the first read: without it a WAL-mode file fails
      // to open (SQLITE_CANTOPEN) and `journal_mode=WAL` answers the old mode.
      try {
        const locking = database.selectValue("PRAGMA locking_mode=EXCLUSIVE");
        if (locking !== "exclusive")
          throw new Error(
            `browser accepted-history connection locking_mode is ${String(locking)}, not exclusive`,
          );
      } catch (error) {
        database.close();
        throw error;
      }
      const statements = statementCache(pool.vfsName, database);
      let closed = false;
      const release = (): void => {
        if (transactions.get(path) === database) transactions.delete(path);
      };
      return Object.freeze({
        exec(sql: string): void {
          if (closed) throw new Error("browser accepted-history connection is closed");
          const normalized = sql.trim().replace(/;$/u, "").toUpperCase();
          if (normalized === "BEGIN IMMEDIATE") {
            const owner = transactions.get(path);
            if (owner !== undefined && owner !== database)
              throw new BrowserAcceptedHistoryBusyError();
            observingQuota(pool.vfsName, () => database.exec(sql));
            transactions.set(path, database);
            return;
          }
          observingQuota(pool.vfsName, () => database.exec(sql));
          if (normalized === "COMMIT" || normalized === "ROLLBACK") release();
        },
        prepare: (sql: string) => {
          if (closed) throw new Error("browser accepted-history connection is closed");
          return statements.prepare(sql);
        },
        close(): void {
          if (closed) return;
          closed = true;
          try {
            try {
              statements.clear();
            } finally {
              database.close();
            }
          } finally {
            release();
          }
        },
      });
    },
  });
}

/**
 * Imports `bytes` as the pool's history at `path`, checks it read-only, then switches it to WAL
 * with one writer open, whose close leaves no `-wal`. The pinned importDb writes the bytes whole
 * (it refuses a short write) and then sets header bytes 18/19 (file format write/read version) to
 * 1, since its pool cannot assume exclusive locking. So the stored file equals the candidate
 * exactly when the candidate already has both bytes at 1; anything else is refused before writing,
 * instead of reading the whole file back. A failed check or switch removes the imported files (a
 * failed switch under exclusive locking can leave a zeroed `-journal`), so the next open finds an
 * empty pool and imports again. The caller holds the pool's writer lock.
 * @internal Exported for the node-backed test pool; production reaches it through initialization.
 */
export function importBrowserInitialHistory(
  pool: SAHPool,
  database: BrowserAcceptedHistoryDatabase,
  path: string,
  bytes: Uint8Array,
  verify?: (connection: AcceptedHistoryConnection) => void,
): void {
  if (bytes.byteLength < 20 || bytes[18] !== 1 || bytes[19] !== 1) {
    throw new TypeError("browser accepted-history import would change database bytes");
  }
  observingQuota(pool.vfsName, () => pool.importDb(path, bytes));
  try {
    if (verify !== undefined) {
      const connection = database.open(path, "readOnly");
      try {
        verify(connection);
      } finally {
        connection.close();
      }
    }
    const connection = database.open(path, "readWrite");
    try {
      if (connection.prepare("PRAGMA journal_mode=WAL").get()?.journal_mode !== "wal")
        throw new TypeError("browser accepted-history import did not switch to WAL");
    } finally {
      connection.close();
    }
  } catch (error) {
    for (const file of [path, `${path}-wal`, `${path}-journal`]) pool.unlink(file);
    throw error;
  }
}

interface BrowserAcceptedHistoryOptions {
  /** Called only for an empty logical pool, under its writer lock, before any SQLite open. */
  readonly initialHistory?: () => Promise<Uint8Array | undefined>;
  /**
   * Checks the imported history read-only, still under the writer lock. A throw removes the
   * imported file before the open refuses, so the next open finds an empty pool and checks again.
   */
  readonly verifyInitialHistory?: (connection: AcceptedHistoryConnection) => void;
}

/**
 * Import the browser build explicitly; the package's Node export cannot install OPFS. The open
 * (writer lock request, OPFS pool install) holds the event loop until it settles; the writer lock
 * it leaves held does not, as a held native lock does not.
 */
export function initializeBrowserAcceptedHistoryDatabase(
  profile: BrowserRuntimeProfile,
  historyRoot: string,
  options: BrowserAcceptedHistoryOptions = {},
): Promise<LockedBrowserAcceptedHistoryDatabase> {
  return holdEventLoopWhilePending(
    openBrowserAcceptedHistoryDatabase(profile, historyRoot, options),
  );
}

type SqliteModule = SqliteWasmFileApi & {
  installOpfsSAHPoolVfs(options: {
    name: string;
    initialCapacity: number;
    verbosity: number;
    /** Without it a failed install deletes the pool directory (`removeVfs`). */
    preserveOnInitFailure: boolean;
  }): Promise<SAHPool>;
};

/**
 * A fresh sqlite-wasm instance for one pool. An instance keeps each pool it installed, paused once
 * its store closed, so a store that opens again needs its own.
 */
async function loadSqlite(profile: BrowserRuntimeProfile): Promise<SqliteModule> {
  if (
    profile.authority.profile !== "browser-runtime" ||
    profile.substitutePins.sqlite.name !== "@sqlite.org/sqlite-wasm"
  ) {
    throw new TypeError("browser SQLite profile lacks the pinned SQLite substitute");
  }
  const packageRoot = join(
    dirname(profile.bootConfigPath),
    "node_modules",
    "@sqlite.org",
    "sqlite-wasm",
  );
  const metadata = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")) as {
    version?: unknown;
  };
  if (metadata.version !== profile.substitutePins.sqlite.version) {
    throw new TypeError(
      "browser SQLite substitute version differs from the selected image version",
    );
  }
  const wasmBinary = readFileSync(join(packageRoot, "dist", "sqlite3.wasm"));
  const module = (await import(pathToFileURL(join(packageRoot, "dist", "index.mjs")).href)) as {
    default: (options: {
      wasmBinary: Uint8Array;
    }) => Promise<SqliteModule & { readonly config: { readonly error?: unknown } }>;
  };
  if (browserSelf()?.navigator?.storage === undefined) {
    throw new TypeError("browser SQLite requires guest OPFS storage");
  }
  (globalThis.navigator as { storage?: unknown }).storage = browserSelf()!.navigator!.storage;
  (globalThis as { sqlite3ApiConfig?: unknown }).sqlite3ApiConfig = SQLITE_API_CONFIG;
  const sqlite = await module.default({ wasmBinary });
  if (sqlite.config.error !== reportSqliteError) {
    throw new TypeError("browser SQLite cannot observe storage quota refusals");
  }
  return sqlite;
}

const browserSelf = () =>
  (globalThis as { self?: { navigator?: { storage?: unknown; locks?: BrowserLockManager } } }).self;

/**
 * Takes the exclusive Web Lock `name` once nobody holds it, waiting up to `waitMs`, or throws
 * `busy(reason)`. The lock is held until the returned release runs.
 */
async function holdWriterLock(
  name: string,
  busy: (reason: "lock-unavailable" | "writer-already-open") => Error,
  waitMs = 0,
): Promise<() => Promise<void>> {
  const locks = browserSelf()?.navigator?.locks;
  if (locks === undefined) throw busy("lock-unavailable");
  let releaseLock: (() => void) | undefined;
  const held = new Promise<void>((resolve) => {
    releaseLock = resolve;
  });
  let acquired!: () => void;
  let rejected!: (error: unknown) => void;
  const acquisition = new Promise<void>((resolve, reject) => {
    acquired = resolve;
    rejected = reject;
  });
  const request = locks.request(
    name,
    waitMs > 0
      ? { mode: "exclusive", signal: AbortSignal.timeout(waitMs) }
      : { mode: "exclusive", ifAvailable: true },
    async (lock) => {
      if (lock === null) {
        rejected(busy("writer-already-open"));
        return;
      }
      acquired();
      await held;
    },
  );
  void request.catch((error: unknown) => {
    // A wait that ended without the lock: Chrome rejects with the signal's reason (TimeoutError).
    const reason = (error as { name?: unknown } | null)?.name;
    rejected(
      reason === "TimeoutError" || reason === "AbortError" ? busy("writer-already-open") : error,
    );
  });
  await acquisition;
  return async () => {
    releaseLock?.();
    await holdEventLoopWhilePending(request);
  };
}

async function openBrowserAcceptedHistoryDatabase(
  profile: BrowserRuntimeProfile,
  historyRoot: string,
  options: BrowserAcceptedHistoryOptions,
): Promise<LockedBrowserAcceptedHistoryDatabase> {
  const suffix = sha256Hex(historyRoot).slice(0, 32);
  const poolName = `${POOL_NAME}-${suffix}`;
  const releaseLock = await holdWriterLock(
    `${LOCK_PREFIX}${suffix}`,
    (reason) => new BrowserAcceptedHistoryBusyError(reason),
    WRITER_LOCK_WAIT_MS,
  );
  let released = false;
  const release = async (pool?: SAHPool): Promise<void> => {
    if (released) return;
    // A failed pause leaves live SyncAccessHandles; retain the lock until SDK teardown.
    pool?.pauseVfs();
    released = true;
    await releaseLock();
  };
  let pool: SAHPool | undefined;
  try {
    const sqlite = await loadSqlite(profile);
    // At verbosity 1 or more the VFS reports each OPFS exception it stores; 2 is its default.
    pool = await sqlite.installOpfsSAHPoolVfs({
      name: poolName,
      initialCapacity: 8,
      verbosity: 2,
      preserveOnInitFailure: true,
    });
    // `initialCapacity` applies only to an empty pool, and `preserveOnInitFailure` keeps a partial one.
    await pool.reserveMinimumCapacity(8);
    const installed = pool;
    const database = browserAcceptedHistoryDatabaseFromPool(
      installed,
      vfsFileHeadReader(sqlite, installed.vfsName),
    );
    const databasePath = join(historyRoot, "history.sqlite");
    if (!database.hasFiles() && options.initialHistory !== undefined) {
      const bytes = await options.initialHistory();
      if (bytes !== undefined) {
        importBrowserInitialHistory(
          installed,
          database,
          databasePath,
          bytes,
          options.verifyInitialHistory,
        );
      }
    }
    return Object.freeze({
      ...database,
      open(path: string, mode: AcceptedHistoryOpenMode): AcceptedHistoryConnection {
        if (released || path !== databasePath)
          throw new BrowserAcceptedHistoryBusyError("writer-lock-not-held");
        return database.open(path, mode);
      },
      releaseWriter: () => release(installed),
    });
  } catch (error) {
    await release(pool);
    throw error;
  }
}

const ACCOUNT_POOL_NAME = "karst-accounts";
/** The account pool's writer lock, beside the pool directory `.karst-accounts-<32 hex>`. */
const ACCOUNT_LOCK_PREFIX = "karst/accounts/";
const ACCOUNT_DATABASE = "/accounts.sqlite";

/** The browser profile's account database, in the `node:sqlite` shape `@karst/auth` reads. */
export interface BrowserAccountDatabase {
  readonly file: string;
  readonly database: {
    prepare(sql: string): AcceptedHistoryStatement;
    exec(sql: string): void;
    readonly isOpen: boolean;
    /** Closes the connection, then pauses the pool and releases its lock. */
    close(): void;
  };
  /**
   * The same connection as better-auth's Kysely SQLite dialect reads a better-sqlite3 handle:
   * `aggregate` marks the kind, a statement says whether it returns rows, and parameters come as one
   * array.
   */
  readonly libraryDatabase: {
    aggregate(): never;
    prepare(sql: string): {
      readonly reader: boolean;
      all(parameters: readonly SqliteValue[]): SqliteRow[];
      run(parameters: readonly SqliteValue[]): unknown;
      iterate(parameters: readonly SqliteValue[]): Iterator<SqliteRow>;
    };
    close(): void;
  };
}

/**
 * The project's account database: `/accounts.sqlite` in the pool `.karst-accounts-<32 hex>`, keyed by
 * `stateDirectory`, under the Web Lock `karst/accounts/<32 hex>` until it closes. Reset deletes the
 * pool with the project. A held lock rejects `writer-already-open`.
 */
export function initializeBrowserAccountDatabase(
  profile: BrowserRuntimeProfile,
  stateDirectory: string,
): Promise<BrowserAccountDatabase> {
  return holdEventLoopWhilePending(openBrowserAccountDatabase(profile, stateDirectory));
}

async function openBrowserAccountDatabase(
  profile: BrowserRuntimeProfile,
  stateDirectory: string,
): Promise<BrowserAccountDatabase> {
  const suffix = sha256Hex(stateDirectory).slice(0, 32);
  const lock = `${ACCOUNT_LOCK_PREFIX}${suffix}`;
  const releaseLock = await holdWriterLock(
    lock,
    (reason) => new Error(`browser account store ${reason}: Web Lock ${lock}`),
  );
  let pool: SAHPool | undefined;
  try {
    const sqlite = await loadSqlite(profile);
    pool = await sqlite.installOpfsSAHPoolVfs({
      name: `${ACCOUNT_POOL_NAME}-${suffix}`,
      initialCapacity: 4,
      verbosity: 2,
      preserveOnInitFailure: true,
    });
    await pool.reserveMinimumCapacity(4);
    const installed = pool;
    const connection = new installed.OpfsSAHPoolDb({ filename: ACCOUNT_DATABASE, flags: "c" });
    const statements = statementCache(installed.vfsName, connection);
    let open = true;
    const close = (): void => {
      if (!open) return;
      open = false;
      try {
        statements.clear();
        connection.close();
      } finally {
        installed.pauseVfs();
        void releaseLock();
      }
    };
    const library = (sql: string) => {
      const statement = statements.prepare(sql);
      return Object.freeze({
        reader: statements.columns(sql) > 0,
        all: (parameters: readonly SqliteValue[]) => statement.all(...parameters),
        run: (parameters: readonly SqliteValue[]) => statement.run(...parameters),
        iterate: (parameters: readonly SqliteValue[]) =>
          statement.all(...parameters)[Symbol.iterator](),
      });
    };
    return Object.freeze({
      file: `${installed.vfsName}:${ACCOUNT_DATABASE}`,
      database: Object.freeze({
        prepare: (sql: string) => statements.prepare(sql),
        exec: (sql: string) => observingQuota(installed.vfsName, () => connection.exec(sql)),
        get isOpen() {
          return open;
        },
        close,
      }),
      libraryDatabase: Object.freeze({
        aggregate(): never {
          throw new TypeError("the browser account database defines no aggregates");
        },
        prepare: library,
        close,
      }),
    });
  } catch (error) {
    pool?.pauseVfs();
    await releaseLock();
    throw error;
  }
}
