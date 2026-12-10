/**
 * The in-process SQLite database: one `node:sqlite` connection on the host thread, behind one queue
 * that `port` and `hostPort` share. A statement blocks the host thread; `docs/specs/data.md` states
 * what that costs. This module is the Node driver; `@karst/os/sqlite-connection` is the core over it.
 */
import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";

import { createWorkQueue, type SerializedDatabaseSource } from "@karst/os/database-source";
import {
  isSqliteBusy,
  prepareSqliteConnection,
  readClaimedProjectInstance,
  sourceOverConnection,
  SqliteDatabaseFileRefusal,
  sqliteBusyRetryDelay,
  type SqliteConnection,
  type SqliteStatement,
} from "@karst/os/sqlite-connection";

import {
  createSerializedDatabasePort,
  vehicleError,
  type DatabasePort,
  type DatabasePortOptions,
} from "./database-port.js";
import { installSqlitePhysicalEngine } from "./physical-engine.js";

export {
  SQLITE_DATABASE_APPLICATION_ID,
  SQLITE_DATABASE_FORMAT,
  SqliteDatabaseFileRefusal,
  type SqliteDatabaseFileRefusalReason,
} from "@karst/os/sqlite-connection";
export { emptySqliteDatabase, SQLITE_BOOT_DDL } from "./sqlite-boot-ddl.js";
export { storageStatementReadClient } from "./storage/index.js";

/**
 * How long a contended open or `BEGIN IMMEDIATE` retries. Another process holds the write lock for
 * one handler at most, so this outlasts the longest deadline, `UI_RENDER_WATCHDOG_MS` plus its grace.
 */
export const SQLITE_BUSY_RETRY_LIMIT_MS = 36_000;

export interface SqliteDatabaseSourceOptions {
  /** The database file. Its directory must exist. */
  readonly path: string;
  /** The project that owns the file: a new file records it, and any other project's id refuses. */
  readonly projectInstanceId: string;
  /**
   * Host DDL, applied at open in one `BEGIN IMMEDIATE` only when its digest differs from the
   * `boot-ddl` row of `karst_control`. Reading that row takes no write lock.
   */
  readonly bootDdl?: string;
  /** Defaults to {@link SQLITE_BUSY_RETRY_LIMIT_MS}. */
  readonly busyRetryLimitMs?: number;
  /** How the ports track a transaction's scope. See `DatabasePortOptions`. */
  readonly contextMode?: DatabasePortOptions["contextMode"];
  /**
   * With the file absent, create it only at the first `transaction`. Until then reads run on an
   * in-memory database stamped and given the boot DDL as the file would be, and `close` leaves no
   * file. A read that finds the file present, because another connection created it, opens it first.
   */
  readonly lazy?: boolean;
}

export interface SqliteDatabaseSource {
  /** For statements that may carry authored values: bytes are copied and bounded. */
  readonly port: DatabasePort;
  /** Runs host-written SQL only: bytes are neither copied nor bounded. */
  readonly hostPort: DatabasePort;
  /** Rolls back a held transaction and stops a `BEGIN` retry. Everything later fails coded. */
  close(): void;
}

type ClosableSource = SerializedDatabaseSource & { close(): void };

function nodeConnection(db: DatabaseSync, journalMode: SqliteConnection["journalMode"]) {
  const backendId = String(process.pid);
  return {
    journalMode,
    backendId,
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
  } satisfies SqliteConnection;
}

function openConnection(
  options: SqliteDatabaseSourceOptions,
  location: string,
  journalMode: SqliteConnection["journalMode"],
): SqliteConnection {
  // `timeout: 0`: a nonzero one blocks the event loop while another connection holds the lock,
  // and that connection may be waiting on this event loop.
  const db = new DatabaseSync(location, { timeout: 0 });
  try {
    const connection = nodeConnection(db, journalMode);
    prepareSqliteConnection(connection, options);
    return connection;
  } catch (error) {
    db.close();
    throw error;
  }
}

/**
 * The file's source, retrying the whole open while another process holds a lock. Once `stopped`
 * answers true the retry ends with a `connect` failure.
 */
async function openFileSource(
  options: SqliteDatabaseSourceOptions,
  busyRetryLimitMs: number,
  stopped: () => boolean = () => false,
): Promise<ClosableSource> {
  const deadline = performance.now() + busyRetryLimitMs;
  for (let attempt = 0; ; attempt += 1) {
    if (stopped()) throw vehicleError("sqlite", new Error("the source closed"), "connect");
    try {
      return sourceOverConnection(openConnection(options, options.path, "wal"), busyRetryLimitMs);
    } catch (error) {
      if (error instanceof SqliteDatabaseFileRefusal) throw error;
      if (!isSqliteBusy(error) || performance.now() >= deadline) {
        throw vehicleError("sqlite", error, "connect");
      }
      await new Promise((resolve) => setTimeout(resolve, sqliteBusyRetryDelay(attempt)));
    }
  }
}

/**
 * The lazy source over an absent file: an in-memory database until the first `transaction`, which
 * opens the file and serves from it from then on. Every switch runs inside a call the ports make in
 * their shared queue's slot, so it falls between sessions; the in-memory database never holds a row.
 */
function lazyFileSource(options: SqliteDatabaseSourceOptions, busyRetryLimitMs: number) {
  let current: ClosableSource;
  try {
    current = sourceOverConnection(openConnection(options, ":memory:", "memory"), busyRetryLimitMs);
  } catch (error) {
    throw vehicleError("sqlite", error, "connect");
  }
  let onFile = false;
  let closed = false;
  const openFile = async (): Promise<void> => {
    if (onFile || closed) return;
    const file = await openFileSource(options, busyRetryLimitMs, () => closed);
    // Closed during the open: the closed in-memory database answers the caller coded.
    if (closed) {
      file.close();
      return;
    }
    current.close();
    current = file;
    onFile = true;
  };
  const openFileIfPresent = async (): Promise<void> => {
    if (!onFile && existsSync(options.path)) await openFile();
  };
  return {
    provider: "sqlite",
    serialized: createWorkQueue(),
    run: async (sql, params, rowMode, expectation) => {
      await openFileIfPresent();
      return current.run(sql, params, rowMode, expectation);
    },
    transaction: async (callback, transactionOptions) => {
      await openFile();
      return current.transaction(callback, transactionOptions);
    },
    snapshot: async (body) => {
      await openFileIfPresent();
      return current.snapshot(body);
    },
    preview: async (body) => {
      await openFileIfPresent();
      return current.preview(body);
    },
    close: () => {
      closed = true;
      current.close();
    },
  } satisfies ClosableSource;
}

/**
 * Opens the database, retrying the whole open while another process holds a lock (simultaneous
 * opens fail `PRAGMA journal_mode=WAL` with errcodes 5 and 261). A contended open past the limit,
 * and any other failure, rejects with a `connect` vehicle failure. A file it does not own rejects
 * with {@link SqliteDatabaseFileRefusal}. With `lazy` and no file, nothing is opened on disk until
 * the first write; see {@link SqliteDatabaseSourceOptions.lazy}.
 */
export async function openSqliteDatabaseSource(
  options: SqliteDatabaseSourceOptions,
): Promise<SqliteDatabaseSource> {
  const { sqlitePhysicalEngine } = await import("./physical-database-sqlite.js");
  installSqlitePhysicalEngine(sqlitePhysicalEngine);
  const busyRetryLimitMs = options.busyRetryLimitMs ?? SQLITE_BUSY_RETRY_LIMIT_MS;
  const source =
    options.lazy === true && !existsSync(options.path)
      ? lazyFileSource(options, busyRetryLimitMs)
      : await openFileSource(options, busyRetryLimitMs);
  const contextMode = options.contextMode === undefined ? {} : { contextMode: options.contextMode };
  return Object.freeze({
    port: createSerializedDatabasePort(source, contextMode),
    hostPort: createSerializedDatabasePort(source, { hostWritten: true, ...contextMode }),
    close: source.close,
  });
}

/**
 * The value of the database file's `project-instance` row, read without changing the file; see
 * `readClaimedProjectInstance`. With no `-wal` beside it the file holds every commit, so it opens
 * immutable and creates no `-wal` or `-shm`. A `-wal` (a copy taken while a writer had the file
 * open) is read through: the open may create a `-shm`. A file that cannot be read throws.
 */
export function readSqliteDatabaseProjectInstance(path: string): unknown {
  const location = existsSync(`${path}-wal`)
    ? path
    : new URL(`${pathToFileURL(path).href}?immutable=1`);
  const db = new DatabaseSync(location, { readOnly: true, timeout: 0 });
  try {
    return readClaimedProjectInstance(nodeConnection(db, "wal"), path);
  } finally {
    db.close();
  }
}
