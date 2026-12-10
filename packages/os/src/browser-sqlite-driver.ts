/**
 * What accepted history's adapter and the database Worker's adapter share over sqlite-wasm's
 * `opfs-sahpool` VFS: how a call reports a refused browser quota, and who owns a statement's lifetime.
 * No Node import, so the plain Worker can load it.
 */
import { BrowserStorageQuotaError } from "./index.js";

/**
 * sqlite-wasm's `opfs-sahpool` VFS (same on 3.53.4 and 3.54.1) catches the OPFS exception and returns an I/O
 * result code (SQLITE_IOERR, or SQLITE_CANTOPEN when a journal write fails), so the result
 * code cannot tell quota from any other I/O failure. The VFS stores the exception for
 * `xGetLastError`, but SQLite consumes it before the failing call returns, and the pool object
 * is private. Its one other report is the error logger: `storeErr` calls
 * `config.error("<vfsName>:", exception)` at verbosity 1 or more. That call is the only place
 * the original DOMException survives, so this module installs the logger and keeps the last
 * exception per VFS.
 */
const vfsFailures = new Map<string, unknown>();

export function reportSqliteError(...args: unknown[]): void {
  const [prefix, error] = args;
  if (
    typeof prefix === "string" &&
    prefix.endsWith(":") &&
    typeof error === "object" &&
    error !== null
  ) {
    const vfsName = prefix.slice(0, -1);
    // Quota wins: a later I/O report in the same call (e.g. the journal cleanup) does not hide it.
    if (!isQuotaExceeded(vfsFailures.get(vfsName))) vfsFailures.set(vfsName, error);
  }
  console.error(...args);
}

/**
 * The `sqlite3ApiConfig` both adapters set; sqlite-wasm reads and deletes that global while it
 * bootstraps. Both use `opfs-sahpool` only. Left enabled, `opfs` and `opfs-wl` each try to start a
 * proxy Worker: unused where it starts, and where it cannot (the service process's Node-in-browser
 * Worker has a `file:` script URL) a `config.warn` stack trace on stderr at every boot.
 */
export const SQLITE_API_CONFIG = Object.freeze({
  error: reportSqliteError,
  disable: Object.freeze({
    vfs: Object.freeze({ opfs: true, "opfs-vfs": true, "opfs-wl": true }),
  }),
});

/** @internal Test seam: the report the pinned VFS makes for an OPFS exception it converts. */
export function reportBrowserSqliteVfsError(vfsName: string, error: unknown): void {
  reportSqliteError(`${vfsName}:`, error);
}

export function isQuotaExceeded(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { readonly name?: unknown }).name === "QuotaExceededError"
  );
}

/** Runs one SQLite call; direct or VFS-reported quota refusals become KST_BROWSER_STORAGE_QUOTA_EXCEEDED. */
export function observingQuota<T>(vfsName: string, operation: () => T): T {
  vfsFailures.delete(vfsName);
  try {
    return operation();
  } catch (error) {
    if (isQuotaExceeded(error) || isQuotaExceeded(vfsFailures.get(vfsName))) {
      throw new BrowserStorageQuotaError({ cause: error });
    }
    throw error;
  } finally {
    vfsFailures.delete(vfsName);
  }
}

/** Distinct statement texts kept per connection, as in the Node adapter; a host issues a small fixed set. */
const STATEMENT_CACHE_LIMIT = 256;

export interface CacheableSqliteStatement {
  /** Throws when `sqlite3_reset` reports an error; `true` also clears bindings. */
  reset(alsoClearBinds: boolean): unknown;
  finalize(): unknown;
}

/**
 * One prepared statement per SQL text for one connection: oo1 frees a statement only when told, and
 * a host prepares for every call. Each use binds, runs and resets with cleared bindings, so no reset
 * statement holds a read transaction or a binding into the next use. A use that fails finalizes its
 * statement and drops it. A text already in use further up the stack gets a statement of its own,
 * finalized after that use. A retained statement cannot answer stale: SQLite re-prepares it after a
 * schema change, and a flag pragma's write expires every statement.
 */
export function sqliteStatementCache<Statement extends CacheableSqliteStatement, Parameters>(
  prepare: (sql: string) => Statement,
  bind: (statement: Statement, parameters: Parameters) => void,
) {
  type Entry = { readonly prepared: Statement; busy: boolean };
  const cache = new Map<string, Entry>();
  const evictOne = (): void => {
    for (const [sql, entry] of cache) {
      if (entry.busy) continue;
      cache.delete(sql);
      entry.prepared.finalize();
      return;
    }
  };
  return {
    use<T>(sql: string, parameters: Parameters, operation: (prepared: Statement) => T): T {
      const cached = cache.get(sql);
      const reentrant = cached?.busy === true;
      const entry: Entry =
        cached !== undefined && !reentrant ? cached : { prepared: prepare(sql), busy: false };
      if (cached === undefined) {
        if (cache.size >= STATEMENT_CACHE_LIMIT) evictOne();
        cache.set(sql, entry);
      }
      entry.busy = true;
      let result: T;
      try {
        bind(entry.prepared, parameters);
        result = operation(entry.prepared);
        if (!reentrant) entry.prepared.reset(true);
      } catch (error) {
        entry.busy = false;
        if (cache.get(sql) === entry) cache.delete(sql);
        entry.prepared.finalize();
        throw error;
      }
      entry.busy = false;
      if (reentrant) entry.prepared.finalize();
      return result;
    },
    /** Finalizes every retained statement; the connection closes next. */
    clear(): void {
      for (const entry of cache.values()) entry.prepared.finalize();
      cache.clear();
    },
  };
}
