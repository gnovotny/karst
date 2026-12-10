/**
 * The SQLite core every host runs: statement admission, the transaction and snapshot source, the
 * file claim and the boot DDL, over a {@link SqliteConnection} driver. It imports no Node module, so
 * a plain browser Worker can load it.
 */
import { sha256Hex } from "@karst/crypto";

import {
  createWorkQueue,
  DatabasePortRefusal,
  normalizeDatabaseVehicleFailure,
  type DatabaseResultExpectation,
  type DatabaseRowMode,
  type DatabaseTransactionOptions,
  type NormalizedDatabaseParameter,
  type SerializedDatabaseSession,
  type SerializedDatabaseSource,
} from "./database-source.js";

/** What a preview transaction's `readOnly` runs. It refuses temporary DDL too, so that comes first. */
const QUERY_ONLY_ON = "PRAGMA query_only=ON";

export type SqliteBindValue = null | number | bigint | string | Uint8Array;
/**
 * Positional values, or one object naming `$1..$n`. A `number` binds as REAL whatever its value, and a
 * `bigint` as INTEGER: `sqliteValue` picks between them, so a driver that binds an integral number as
 * an integer changes what a past-2^53 value stores.
 */
export type SqliteStatementParameter = SqliteBindValue | Readonly<Record<string, SqliteBindValue>>;

/**
 * The core prepares for every statement it runs and never says when it is done with one, and it uses
 * some for the connection's whole life. So the driver owns statement lifetime: however often `prepare`
 * is called, live statements stay bounded, and between uses none pins a read transaction or a binding.
 */
export interface SqliteStatement {
  get(...params: readonly SqliteStatementParameter[]): unknown;
  all(...params: readonly SqliteStatementParameter[]): readonly unknown[];
  run(...params: readonly SqliteStatementParameter[]): unknown;
  /** This statement's rows become arrays instead of objects. */
  setReturnArrays(enabled: boolean): void;
}

/**
 * One open SQLite connection. Every call is synchronous except {@link yield}. A failure from SQLite
 * carries its extended result code as a numeric own `errcode`, and a failure with none is read as
 * the driver's own, which may follow a step that wrote.
 */
export interface SqliteConnection {
  /** Set at open, read back, and refused if the file answers another. */
  readonly journalMode: "wal" | "memory";
  /** What `karst_backend_pid()` answers: the holder of this connection. */
  readonly backendId: string;
  readonly isOpen: boolean;
  /** May throw once the connection closed. */
  readonly isTransaction: boolean;
  prepare(sql: string): SqliteStatement;
  exec(sql: string): void;
  /** Registers a SQL function, which must answer synchronously. */
  function(name: string, implementation: () => string | null): void;
  close(): void;
  /** Lets one turn of the host's event loop run. */
  yield(): Promise<void>;
}

/** A synchronous driver resolves through microtasks only, so awaited statements alone starve timers. */
const YIELD_INTERVAL_MS = 4;
const BUSY_RETRY_MAX_DELAY_MS = 50;
const JOURNAL_SIZE_LIMIT_BYTES = 4 * 1024 * 1024;
const BOOT_DDL_KEY = "boot-ddl";
/** The source alone owns these. `validatedStatement`'s lexer reads Postgres tokens, so it can miss them. */
const TRANSACTION_CONTROL_WORDS = new Set([
  "begin",
  "commit",
  "end",
  "rollback",
  "savepoint",
  "release",
]);
const CONNECTION_STATE_WORDS = new Set(["pragma", "attach", "detach"]);

/** Rows of host state a table would otherwise be needed for, by `key`. */
export const KARST_CONTROL_TABLE_DDL =
  "CREATE TABLE IF NOT EXISTS karst_control (key TEXT PRIMARY KEY NOT NULL, value) WITHOUT ROWID";

/** `PRAGMA application_id` of a host's database file, "KRSQ". */
export const SQLITE_DATABASE_APPLICATION_ID = 0x4b525351;
/** `PRAGMA user_version` of the format this host reads. Another format refuses; nothing migrates. */
export const SQLITE_DATABASE_FORMAT = 3;
/** The `karst_control` row naming the project instance that claimed the file. */
const PROJECT_INSTANCE_KEY = "project-instance";
const SQLITE_NOT_A_DATABASE = 26;

export type SqliteDatabaseFileRefusalReason = "foreign" | "other-project" | "format" | "absent";

/** KST_SQLITE_FILE_REFUSED: the file is not this host's to open. Nothing in it was changed. */
export class SqliteDatabaseFileRefusal extends Error {
  readonly code = "KST_SQLITE_FILE_REFUSED";
  readonly fault = "system";
  readonly repair: {
    readonly id: "replace-sqlite-database-file";
    readonly params: { readonly path: string; readonly reason: SqliteDatabaseFileRefusalReason };
  };

  constructor(path: string, reason: SqliteDatabaseFileRefusalReason) {
    super(
      reason === "foreign"
        ? `KST_SQLITE_FILE_REFUSED: ${path} is not a Karst database; restore this project's file or reset the project, which deletes it`
        : reason === "other-project"
          ? `KST_SQLITE_FILE_REFUSED: ${path} belongs to another Karst project; restore this project's file or reset the project, which deletes it`
          : reason === "format"
            ? `KST_SQLITE_FILE_REFUSED: ${path} holds a Karst database format this host does not read; reset the project, which deletes it`
            : `KST_SQLITE_FILE_REFUSED: ${path} is gone and this project has served from it; restore the file or reset the project`,
    );
    this.name = "SqliteDatabaseFileRefusal";
    this.repair = { id: "replace-sqlite-database-file", params: { path, reason } };
  }
}

export function isSqliteBusy(error: unknown): boolean {
  return normalizeDatabaseVehicleFailure("sqlite", error).kind === "busy";
}

function mayHaveWritten(error: unknown): boolean {
  return (
    !(error instanceof DatabasePortRefusal) &&
    normalizeDatabaseVehicleFailure("sqlite", error).errcode === undefined
  );
}

export function sqliteBusyRetryDelay(attempt: number): number {
  return Math.min(2 ** attempt, BUSY_RETRY_MAX_DELAY_MS);
}

function skipQuoted(sql: string, start: number, close: string): number {
  let index = start + 1;
  while (index < sql.length) {
    if (sql[index] !== close) index += 1;
    else if (sql[index + 1] === close) index += 2;
    else return index + 1;
  }
  return index;
}

/**
 * Admits one statement by SQLite's own tokens and reads its placeholders. `prepare` silently drops
 * everything after the first statement and after a NUL. `node:sqlite` binds a missing named parameter
 * as NULL without complaint and has no parameter count. A text uses `?` or `$1..$n`.
 */
function statementBinding(
  sql: string,
  params: readonly NormalizedDatabaseParameter[],
): readonly SqliteStatementParameter[] {
  if (sql.includes("\0")) throw new DatabasePortRefusal("statement-malformed");
  let anonymous = 0;
  const numbered = new Set<string>();
  let started = false;
  let terminated = false;
  let index = 0;
  while (index < sql.length) {
    const character = sql[index]!;
    if (/[ \t\n\f\r]/.test(character)) {
      index += 1;
    } else if (character === "-" && sql[index + 1] === "-") {
      const end = sql.indexOf("\n", index);
      index = end === -1 ? sql.length : end;
    } else if (character === "/" && sql[index + 1] === "*") {
      const end = sql.indexOf("*/", index + 2);
      index = end === -1 ? sql.length : end + 2;
    } else if (terminated) {
      throw new DatabasePortRefusal("statement-malformed");
    } else if (character === ";") {
      terminated = true;
      index += 1;
    } else {
      const first = !started;
      started = true;
      if (character === "'" || character === '"' || character === "`") {
        index = skipQuoted(sql, index, character);
      } else if (character === "[") {
        const end = sql.indexOf("]", index);
        index = end === -1 ? sql.length : end + 1;
      } else if (/[a-z_]/i.test(character)) {
        // An identifier may contain `$`.
        const start = index;
        index += 1;
        while (index < sql.length && /[a-z0-9_$]/i.test(sql[index]!)) index += 1;
        const word = sql.slice(start, index).toLowerCase();
        if (first && TRANSACTION_CONTROL_WORDS.has(word)) {
          throw new DatabasePortRefusal("transaction-control");
        }
        if (first && CONNECTION_STATE_WORDS.has(word)) {
          throw new DatabasePortRefusal("statement-malformed");
        }
      } else if (character === "?" || character === "$" || character === ":" || character === "@") {
        let end = index + 1;
        while (end < sql.length && /[a-z0-9_]/i.test(sql[end]!)) end += 1;
        const name = sql.slice(index, end);
        if (name === "?") anonymous += 1;
        else if (/^\$[1-9][0-9]*$/.test(name)) numbered.add(name);
        else if (name.length > 1) throw new DatabasePortRefusal("statement-malformed");
        index = end;
      } else {
        index += 1;
      }
    }
  }
  if (!started) throw new DatabasePortRefusal("statement-malformed");
  const values = params.map(sqliteValue);
  if (numbered.size === 0) {
    if (anonymous !== params.length) throw new DatabasePortRefusal("statement-malformed");
    return values;
  }
  if (
    anonymous !== 0 ||
    numbered.size !== params.length ||
    values.some((_, position) => !numbered.has(`$${position + 1}`))
  ) {
    throw new DatabasePortRefusal("statement-malformed");
  }
  return [Object.fromEntries(values.map((value, position) => [`$${position + 1}`, value]))];
}

/** A JavaScript number binds as REAL, so `42` would read back as `'42.0'` from a TEXT column. */
function sqliteValue(value: NormalizedDatabaseParameter): SqliteBindValue {
  if (typeof value === "boolean") return value ? 1n : 0n;
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  return value;
}

export function sourceOverConnection(
  db: SqliteConnection,
  busyRetryLimitMs: number,
): SerializedDatabaseSource & { close(): void } {
  const changeCounts = db.prepare("select changes() as changes, total_changes() as total");
  const readChangeCounts = () => changeCounts.get() as { changes: number; total: number };
  const schemaVersion = db.prepare("select schema_version from pragma_schema_version");
  const firstForeignKeyViolation = db.prepare(`select 1 from pragma_foreign_key_check limit 1`);
  const firstTemporaryObject = db.prepare("select 1 from temp.sqlite_master limit 1");
  const readMainSchema = db.prepare("select 1 from main.sqlite_master limit 1");
  // The connection may have closed, and `isTransaction` throws once it has.
  const inTransaction = (): boolean => db.isOpen && db.isTransaction;

  // What a storage mutation proves it holds the write lock with, through SQL functions rather than
  // a port method. NULL outside a `BEGIN IMMEDIATE`, so a snapshot or autocommit read proves nothing.
  let writeTransaction = 0;
  let holdingWriteLock = false;
  db.function("karst_backend_pid", () => db.backendId);
  db.function("karst_write_transaction", () =>
    holdingWriteLock ? String(writeTransaction) : null,
  );

  let lastYield = performance.now();
  const yieldIfDue = async (): Promise<void> => {
    if (performance.now() - lastYield < YIELD_INTERVAL_MS) return;
    await db.yield();
    lastYield = performance.now();
  };

  const runStatement = (
    sql: string,
    params: readonly NormalizedDatabaseParameter[],
    rowMode: DatabaseRowMode,
    expectation: DatabaseResultExpectation,
  ) => {
    const binding = statementBinding(sql, params);
    const statement = db.prepare(sql);
    if (rowMode === "array") statement.setReturnArrays(true);
    if (expectation === "rows") return { rows: statement.all(...binding) };
    // `changes()` is stale after a statement that wrote nothing, such as a SELECT, so only a moved
    // total makes it this statement's count. `all()` because `run()` returns no RETURNING rows.
    const before = readChangeCounts().total;
    const rows = statement.all(...binding);
    const after = readChangeCounts();
    return { rows, affectedRows: after.total === before ? 0 : after.changes };
  };

  const rollbackIfOpen = (): void => {
    if (inTransaction()) db.exec("ROLLBACK");
  };

  /** Rolls back and reports `error`, not any failure of the rollback. */
  const abandon = (error: unknown): never => {
    try {
      rollbackIfOpen();
    } catch {
      // `error` is the one reported.
    }
    throw error;
  };

  /** Statements of one transaction. They stop for good once it ended, and never autocommit. */
  const transactionSession = () => {
    let lost: { readonly error: unknown } | undefined;
    let ended = false;
    const guarded = async <T>(work: () => T): Promise<T> => {
      await yieldIfDue();
      // An abandoned snapshot ends while its statement waits above.
      if (ended) throw new DatabasePortRefusal("settled-session");
      if (lost !== undefined) throw lost.error;
      let result: T;
      try {
        result = work();
      } catch (error) {
        // SQLite rolled the whole transaction back (FULL, IOERR, a conflict clause) or the connection
        // closed. A failure with no errcode came from the driver, and may follow a step that wrote:
        // reading a RETURNING integer past 2^53 throws with the row already in the transaction.
        if (!inTransaction() || mayHaveWritten(error)) lost = { error };
        throw error;
      }
      if (!inTransaction()) {
        // A statement ended the transaction, so what follows would autocommit. The lexer refuses
        // such a statement; this holds if it ever misses one.
        const error = new DatabasePortRefusal("transaction-control");
        lost = { error };
        throw error;
      }
      return result;
    };
    const session: SerializedDatabaseSession = {
      run: (sql, params, rowMode, expectation) =>
        guarded(() => runStatement(sql, params, rowMode, expectation)),
      control: (sql) =>
        guarded(() => {
          db.exec(sql);
        }),
    };
    return Object.freeze({
      session,
      end: () => {
        ended = true;
      },
      throwIfLost: () => {
        if (lost !== undefined) abandon(lost.error);
      },
    });
  };

  /**
   * On the queue slot, with the event loop running: a blocking wait would stall the lock's holder.
   * The attempt after a close throws, and that ends the retry.
   */
  const beginImmediate = async (): Promise<void> => {
    await yieldIfDue();
    const deadline = performance.now() + busyRetryLimitMs;
    for (let attempt = 0; ; attempt += 1) {
      try {
        db.exec("BEGIN IMMEDIATE");
        return;
      } catch (error) {
        if (!isSqliteBusy(error) || performance.now() >= deadline) throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, sqliteBusyRetryDelay(attempt)));
    }
  };

  /** A statement that wrote, or that changed the schema, moves one of these. */
  const writeMark = (): string => {
    const { schema_version: version } = schemaVersion.get() as { schema_version: number };
    return `${version}:${readChangeCounts().total}`;
  };

  /** A violation is reported as SQLite reports one, so it reads as any other refused reference. */
  const refuseForeignKeyViolation = (): void => {
    if (firstForeignKeyViolation.get() === undefined) return;
    throw Object.assign(new Error("foreign key check failed"), { errcode: 787 });
  };

  /**
   * Foreign keys come back before anything else runs, or the connection does not stay open. This runs
   * after the commit, so a failure here closes the connection and leaves the committed result alone.
   */
  const restoreForeignKeys = (): void => {
    if (!db.isOpen) return;
    try {
      // A transaction ignores this, and only a failed rollback can leave one open here.
      db.exec("PRAGMA foreign_keys=ON");
      const { foreign_keys: enabled } = db.prepare("PRAGMA foreign_keys").get() as {
        foreign_keys: number;
      };
      if (enabled === 1) return;
    } catch {
      // Refused below: this connection cannot be shown to enforce foreign keys.
    }
    db.close();
  };

  /**
   * A preview transaction rolls back whatever its body did, and `query_only` goes off. A rollback
   * that fails, or a temporary object still there after it, closes the connection: a view left
   * behind would shadow the table it names for every later statement, the next save's DDL
   * included. The failure carries no errcode, so a browser store's Worker reads it as unexplained
   * and stops, and its successor opens a new connection.
   */
  const endPreview = (): void => {
    if (!db.isOpen) return;
    try {
      rollbackIfOpen();
      db.exec("PRAGMA query_only=OFF");
      if (firstTemporaryObject.get() !== undefined) {
        throw new Error("a temporary object outlived its preview transaction");
      }
    } catch (error) {
      try {
        db.close();
      } catch {
        // The failure below is the one reported.
      }
      throw new Error("the preview transaction did not end cleanly; the connection closed", {
        cause: error,
      });
    }
  };

  const writeTransactionBody = async <T>(
    callback: (session: SerializedDatabaseSession) => Promise<T>,
    beforeCommit: () => void,
  ): Promise<T> => {
    await beginImmediate();
    writeTransaction += 1;
    holdingWriteLock = true;
    const transaction = transactionSession();
    let result: T;
    try {
      try {
        result = await callback(transaction.session);
      } catch (error) {
        rollbackIfOpen();
        throw error;
      } finally {
        transaction.end();
      }
      transaction.throwIfLost();
      try {
        beforeCommit();
        db.exec("COMMIT");
      } catch (error) {
        // A failed COMMIT leaves the transaction open and this connection holding the write lock.
        abandon(error);
      }
    } finally {
      holdingWriteLock = false;
    }
    return result;
  };

  return {
    provider: "sqlite",
    serialized: createWorkQueue(),
    run: async (sql, params, rowMode, expectation) => {
      await yieldIfDue();
      const result = runStatement(sql, params, rowMode, expectation);
      // A statement left a transaction open, and the next would join it. See `guarded`.
      if (inTransaction()) abandon(new DatabasePortRefusal("transaction-control"));
      return result;
    },
    transaction: async <T>(
      callback: (session: SerializedDatabaseSession) => Promise<T>,
      options?: DatabaseTransactionOptions,
    ): Promise<T> => {
      if (options?.foreignKeys !== "checked-at-commit") {
        return writeTransactionBody(callback, () => {});
      }
      db.exec("PRAGMA foreign_keys=OFF");
      try {
        let before: string | undefined;
        return await writeTransactionBody(
          async (session) => {
            before = writeMark();
            return callback(session);
          },
          // The check scans every table with a foreign key. A transaction that changed nothing,
          // such as a cleanup that found nothing to drop, does not pay for it.
          () => {
            if (writeMark() !== before) refuseForeignKeyViolation();
          },
        );
      } finally {
        restoreForeignKeys();
      }
    },
    snapshot: async (body) => {
      await yieldIfDue();
      const transaction = transactionSession();
      db.exec("BEGIN");
      try {
        db.exec(QUERY_ONLY_ON);
        await body(transaction.session);
      } finally {
        transaction.end();
        try {
          rollbackIfOpen();
        } finally {
          // `query_only` outlives ROLLBACK and would refuse the next transaction's writes.
          if (db.isOpen) db.exec("PRAGMA query_only=OFF");
        }
      }
    },
    // A deferred `BEGIN`: it holds no write lock, and the first statement that reads the file fixes
    // one snapshot of its tables and their schema together. Temporary DDL writes only `temp` and
    // reads nothing of `main`, so the preview reads `main` at once: every later statement, the
    // caller's check included, sees that snapshot.
    preview: async (body) => {
      await yieldIfDue();
      const transaction = transactionSession();
      db.exec("BEGIN");
      try {
        readMainSchema.get();
        await body({
          ...transaction.session,
          readOnly: () => transaction.session.control(QUERY_ONLY_ON),
        });
      } finally {
        transaction.end();
        endPreview();
      }
    },
    close: () => {
      if (db.isOpen) db.close();
    },
  };
}

function readControlValue(db: SqliteConnection, key: string): unknown {
  const control = db
    .prepare("select 1 from sqlite_master where type = 'table' and name = 'karst_control'")
    .get();
  if (control === undefined) return undefined;
  const row = db.prepare("select value from karst_control where key = ?").get(key);
  return (row as { value: unknown } | undefined)?.value;
}

/**
 * Applies `bootDdl` in one `BEGIN IMMEDIATE` only when its digest differs from the `boot-ddl` row of
 * `karst_control`. Reading that row takes no write lock. The DDL is a value because what it holds
 * belongs to the host.
 */
export function applyBootDdl(db: SqliteConnection, bootDdl: string): void {
  const marker = sha256Hex(new TextEncoder().encode(bootDdl));
  if (readControlValue(db, BOOT_DDL_KEY) === marker) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    // Another process may have applied it between the read and the lock.
    if (readControlValue(db, BOOT_DDL_KEY) !== marker) {
      db.exec(bootDdl);
      db.exec(KARST_CONTROL_TABLE_DDL);
      db.prepare("insert or replace into karst_control (key, value) values (?, ?)").run(
        BOOT_DDL_KEY,
        marker,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

/**
 * The `project-instance` row of a claimed file, or `undefined` when the file is empty and unclaimed.
 * A file another program wrote, or a format this host does not read, refuses. Reads only.
 */
function claimedOwner(db: SqliteConnection, path: string): unknown {
  let application: number;
  let format: number;
  try {
    application = (db.prepare("PRAGMA application_id").get() as { application_id: number })
      .application_id;
    format = (db.prepare("PRAGMA user_version").get() as { user_version: number }).user_version;
  } catch (error) {
    if (normalizeDatabaseVehicleFailure("sqlite", error).errcode === SQLITE_NOT_A_DATABASE) {
      throw new SqliteDatabaseFileRefusal(path, "foreign");
    }
    throw error;
  }
  if (application === SQLITE_DATABASE_APPLICATION_ID) {
    if (format !== SQLITE_DATABASE_FORMAT) throw new SqliteDatabaseFileRefusal(path, "format");
    // The claim wrote the identity and this row in one transaction.
    const owner = readControlValue(db, PROJECT_INSTANCE_KEY);
    if (owner === undefined) throw new SqliteDatabaseFileRefusal(path, "foreign");
    return owner;
  }
  if (
    application !== 0 ||
    format !== 0 ||
    db.prepare("select 1 from sqlite_master limit 1").get() !== undefined
  ) {
    throw new SqliteDatabaseFileRefusal(path, "foreign");
  }
  return undefined;
}

/**
 * True when the file is empty and unclaimed. A file another program or project wrote, or a format
 * this host does not read, refuses before the connection changes anything in it.
 */
export function isUnclaimedFile(
  db: SqliteConnection,
  path: string,
  projectInstanceId: string,
): boolean {
  const owner = claimedOwner(db, path);
  if (owner !== undefined && owner !== projectInstanceId) {
    throw new SqliteDatabaseFileRefusal(path, "other-project");
  }
  return owner === undefined;
}

/**
 * Runs `read` in one read snapshot: as separate commits its reads can span another process's claim,
 * and the old identity beside the new contents reads as foreign.
 */
function inReadSnapshot<T>(db: SqliteConnection, read: () => T): T {
  db.exec("BEGIN");
  try {
    return read();
  } finally {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
}

/**
 * The value of the file's `project-instance` row, read without changing the file. `undefined` when
 * the file names no project: the open claims it, or refuses it `foreign` or `format`.
 */
export function readClaimedProjectInstance(db: SqliteConnection, path: string): unknown {
  try {
    return inReadSnapshot(db, () => claimedOwner(db, path));
  } catch (error) {
    if (error instanceof SqliteDatabaseFileRefusal) return undefined;
    throw error;
  }
}

export function claimFile(db: SqliteConnection, path: string, projectInstanceId: string): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    // Another process may have claimed it between the read and the lock.
    if (isUnclaimedFile(db, path, projectInstanceId)) {
      db.exec(`PRAGMA application_id=${SQLITE_DATABASE_APPLICATION_ID}`);
      db.exec(`PRAGMA user_version=${SQLITE_DATABASE_FORMAT}`);
      db.exec(KARST_CONTROL_TABLE_DDL);
      db.prepare("insert into karst_control (key, value) values (?, ?)").run(
        PROJECT_INSTANCE_KEY,
        projectInstanceId,
      );
    }
    db.exec("COMMIT");
  } catch (error) {
    if (db.isTransaction) db.exec("ROLLBACK");
    throw error;
  }
}

export interface SqliteConnectionFileOptions {
  /** Names the file in a refusal. The driver opened it. */
  readonly path: string;
  /** The project that owns the file: a new file records it, and any other project's id refuses. */
  readonly projectInstanceId: string;
  /** Host DDL for {@link applyBootDdl}. */
  readonly bootDdl?: string;
}

/**
 * Brings a connection the driver just opened to the state a source runs on. A failure leaves closing
 * it to the driver. Refuses a file that is not this project's before changing anything in it.
 */
export function prepareSqliteConnection(
  db: SqliteConnection,
  options: SqliteConnectionFileOptions,
): void {
  const unclaimed = inReadSnapshot(db, () =>
    isUnclaimedFile(db, options.path, options.projectInstanceId),
  );
  // A file system that cannot share WAL's memory, or `:memory:`, answers another mode and no error.
  const mode = db.prepare(`PRAGMA journal_mode=${db.journalMode}`).get() as {
    journal_mode: string;
  };
  if (mode.journal_mode !== db.journalMode) {
    throw new Error(`the database cannot use journal mode ${db.journalMode}`);
  }
  // WAL under NORMAL syncs only at checkpoints: an OS crash may drop the latest commits, a process
  // crash none. `:memory:` syncs nothing.
  db.exec("PRAGMA synchronous=NORMAL");
  db.exec("PRAGMA foreign_keys=ON");
  db.exec(`PRAGMA journal_size_limit=${JOURNAL_SIZE_LIMIT_BYTES}`);
  if (unclaimed) claimFile(db, options.path, options.projectInstanceId);
  if (options.bootDdl !== undefined) applyBootDdl(db, options.bootDdl);
}
