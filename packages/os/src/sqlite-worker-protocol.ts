/**
 * The MessagePort protocol of the browser's SQLite Worker (`providers/sqlite-worker.mjs`), the one
 * thread that owns a project's database store. Values cross by structured clone, so bigint and bytes
 * need no codec. `instanceof` does not cross: the Worker is its own bundle, so a failure crosses as
 * the fields the other side's normalizer reads.
 */
import { BrowserStorageQuotaError } from "./index.js";
import { isQuotaExceeded } from "./browser-sqlite-driver.js";
import {
  DatabasePortRefusal,
  structuredField,
  type DatabasePortRefusalKind,
  type DatabaseResultExpectation,
  type DatabaseRowMode,
  type NormalizedDatabaseParameter,
} from "./database-source.js";
import {
  SqliteDatabaseFileRefusal,
  type SqliteDatabaseFileRefusalReason,
} from "./sqlite-connection.js";

/** The OPFS directory of a store, and the name that derives its pool and its lock. */
export const SQLITE_STORE_NAME = /^\.karst-sqlite-([0-9a-f]{32})$/;
/** The database's one logical file in its pool. */
export const SQLITE_STORE_DATABASE_PATH = "/data.sqlite";

/** The Worker's first message, carrying the port every later message uses. */
export type SqliteWorkerStart = Readonly<{
  kind: "start";
  mode: "open";
  storeName: string;
  /** 32 hex. `ready` echoes it. */
  workerIdentity: string;
  /** Never the id in `.karst/state/project-instance.json`: that one is re-minted each boot. */
  projectInstanceId: string;
  /** The registry says this project served from the store: no file refuses KST_SQLITE_FILE_REFUSED `absent`. */
  retained: boolean;
  /** Host DDL. A value, because the physical engine's graph cannot load in this Worker. */
  bootDdl?: string;
}>;

/**
 * `transaction` names a held transaction; a `query` without it waits for its turn behind every
 * transaction, as a read inside one does on the browser's port.
 */
export type SqliteWorkerRequest =
  | Readonly<{
      id: number;
      kind: "query";
      transaction?: string;
      sql: string;
      params: readonly NormalizedDatabaseParameter[];
      rowMode: DatabaseRowMode;
      expectation: DatabaseResultExpectation;
    }>
  /**
   * A savepoint statement of a held transaction, which `query` refuses as `transaction-control`, or a
   * preview's `PRAGMA query_only=ON`, which it refuses as malformed.
   */
  | Readonly<{ id: number; kind: "control"; transaction: string; sql: string }>
  /**
   * Answers once the transaction holds the connection. A `preview` turns read-only by its
   * `control` statement `PRAGMA query_only=ON`, and always rolls back.
   */
  | Readonly<{
      id: number;
      kind: "begin";
      transaction: string;
      mode: "write" | "snapshot" | "preview";
      foreignKeys?: "checked-at-commit";
    }>
  /** On a snapshot or a preview both end it. Answers after `COMMIT` returned, which is after the flush. */
  | Readonly<{ id: number; kind: "commit" | "rollback"; transaction: string }>
  /**
   * Rolls back a held transaction, closes, and releases every handle and then the lock. The port stays
   * open, so a request already on its way is refused rather than left unanswered.
   */
  | Readonly<{ id: number; kind: "close" }>;

/** What a `query` answers. `affectedRows` only for the expectation `affected-rows`. */
export interface SqliteWorkerQueryResult {
  readonly rows: readonly unknown[];
  readonly affectedRows?: number;
}

export interface SqliteWorkerFailure {
  readonly message: string;
  /** An OPFS exception's name. `QuotaExceededError` is KST_BROWSER_STORAGE_QUOTA_EXCEEDED. */
  readonly name?: string;
  /** SQLite's extended result code. None means the driver's own, which may follow a write. */
  readonly errcode?: number;
  readonly refusal?: DatabasePortRefusalKind;
  /** KST_BROWSER_RUNTIME_DATABASE_LOCKED: the store is held. KST_RUNTIME_OPERATION_FAILED: the Worker refused its start message. KST_SQLITE_FILE_REFUSED: see `file`. */
  readonly code?:
    | "KST_BROWSER_RUNTIME_DATABASE_LOCKED"
    | "KST_RUNTIME_OPERATION_FAILED"
    | "KST_SQLITE_FILE_REFUSED";
  readonly file?: Readonly<{ path: string; reason: SqliteDatabaseFileRefusalReason }>;
}

export type SqliteWorkerMessage =
  | Readonly<{ kind: "ready"; workerIdentity: string }>
  /** `storage`: the store failed, not the caller: KST_RUNTIME_OPERATION_FAILED, or KST_BROWSER_STORAGE_QUOTA_EXCEEDED by the failure's name. */
  | Readonly<{ kind: "startup-error"; error: SqliteWorkerFailure; storage?: true }>
  /** An OPFS operation failed. The Worker holds the store and answers only `fatal` until terminated. */
  | Readonly<{ kind: "storage-failed"; error: SqliteWorkerFailure }>
  | Readonly<{ id: number; ok: true; value?: unknown }>
  | Readonly<{ id: number; ok: false; error: SqliteWorkerFailure; fatal?: true }>;

export function encodeSqliteWorkerFailure(error: unknown): SqliteWorkerFailure {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof DatabasePortRefusal) return { message, refusal: error.kind };
  if (error instanceof SqliteDatabaseFileRefusal) {
    return { message, code: error.code, file: error.repair.params };
  }
  if (error instanceof BrowserStorageQuotaError || isQuotaExceeded(error)) {
    return { message, name: "QuotaExceededError" };
  }
  const name = structuredOrInheritedName(error);
  const errcode = structuredField(error, "errcode");
  return {
    message,
    ...(name === undefined ? {} : { name }),
    ...(typeof errcode === "number" ? { errcode } : {}),
  };
}

function structuredOrInheritedName(error: unknown): string | undefined {
  const name = (error as { readonly name?: unknown } | null | undefined)?.name;
  return typeof name === "string" && /^[A-Za-z]{1,64}$/.test(name) ? name : undefined;
}

/**
 * The failure as this side's source reports it: a refusal the port recognizes, or an error with a
 * numeric own `errcode` its normalizer reads. A host maps `code` and `name` to its own diagnostics.
 */
export function decodeSqliteWorkerFailure(failure: SqliteWorkerFailure): Error {
  if (failure.refusal !== undefined) return new DatabasePortRefusal(failure.refusal);
  if (failure.file !== undefined) {
    return new SqliteDatabaseFileRefusal(failure.file.path, failure.file.reason);
  }
  const error = new Error(failure.message);
  if (failure.name !== undefined) error.name = failure.name;
  return failure.errcode === undefined ? error : Object.assign(error, { errcode: failure.errcode });
}
