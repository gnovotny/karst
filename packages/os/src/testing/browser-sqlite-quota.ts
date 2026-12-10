import { closeSync, existsSync, openSync, readSync, rmSync, writeFileSync } from "node:fs";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { pathToFileURL } from "node:url";

import {
  browserAcceptedHistoryDatabaseFromPool,
  importBrowserInitialHistory,
  reportBrowserSqliteVfsError,
  type BrowserAcceptedHistoryDatabase,
} from "../browser-sqlite.js";
import type { AcceptedHistoryConnection, SqliteRow, SqliteValue } from "../index.js";

type Pool = Parameters<typeof browserAcceptedHistoryDatabaseFromPool>[0];

/** The storage exception an injected fault raises, as the browser's OPFS would. */
export type InjectedStorageFailure = "QuotaExceededError" | "NotReadableError";

export interface NodeBackedBrowserHistoryDatabase {
  readonly database: BrowserAcceptedHistoryDatabase;
  readonly vfsName: string;
  /**
   * The next SQLite call whose SQL matches fails as sqlite-wasm's `opfs-sahpool` VFS fails an
   * OPFS write: the VFS reports the exception to its error logger and SQLite throws an I/O
   * error. A failed COMMIT first rolls the transaction back, as SQLite does after that error.
   * Several failures are reported in order within that one call, as when the VFS's journal
   * cleanup fails after the refused write.
   */
  failNext(
    matches: (sql: string) => boolean,
    failure?: InjectedStorageFailure | readonly InjectedStorageFailure[],
  ): void;
  /** The browser opening's seed import (`importBrowserInitialHistory`) into this pool. */
  importInitialHistory(
    path: string,
    bytes: Uint8Array,
    verify?: (connection: AcceptedHistoryConnection) => void,
  ): void;
}

/**
 * The browser accepted-history adapter over a SAH pool stand-in backed by `node:sqlite` files at
 * their real paths, with a storage-failure injection point. The pinned sqlite-wasm cannot run in
 * this test runner, so the stand-in reproduces the two observable effects of its VFS failure. It
 * opens through SQLite's `unix-none` VFS, which takes no file locks, as the pool takes none from the
 * OS: under `unix` locks an exclusive-mode read-only connection cannot lock its file (IOERR_LOCK).
 * In their place it refuses a second connection to a path while one is open, as the pool's own
 * locks refuse an exclusive connection's peer (SQLITE_BUSY).
 */
export function nodeBackedBrowserHistoryDatabase(
  vfsName = "host-accepted-history-test",
): NodeBackedBrowserHistoryDatabase {
  const files = new Set<string>();
  const open = new Set<string>();
  let fault:
    | {
        readonly matches: (sql: string) => boolean;
        readonly failures: readonly InjectedStorageFailure[];
      }
    | undefined;
  const injected = (sql: string, onFailure?: () => void): void => {
    if (fault === undefined || !fault.matches(sql)) return;
    const { failures } = fault;
    fault = undefined;
    for (const failure of failures) {
      reportBrowserSqliteVfsError(vfsName, new DOMException(`injected ${failure}`, failure));
    }
    onFailure?.();
    throw Object.assign(new Error("SQLITE_IOERR: sqlite3 result code 10: disk I/O error"), {
      name: "SQLite3Error",
      resultCode: 10,
    });
  };
  class NodeSahPoolDb {
    readonly #database: DatabaseSync;
    readonly #path: string;

    constructor(options: { filename: string; flags: string }) {
      if (open.has(options.filename))
        throw Object.assign(new Error("SQLITE_BUSY: sqlite3 result code 5: database is locked"), {
          name: "SQLite3Error",
          resultCode: 5,
        });
      const location = pathToFileURL(options.filename);
      location.searchParams.set("vfs", "unix-none");
      this.#database = new DatabaseSync(location, { readOnly: options.flags === "r" });
      this.#path = options.filename;
      open.add(this.#path);
      files.add(options.filename);
    }

    exec(sql: string): void {
      const normalized = sql.trim().replace(/;$/u, "").toUpperCase();
      injected(sql, normalized === "COMMIT" ? () => this.#database.exec("ROLLBACK") : undefined);
      this.#database.exec(sql);
    }

    prepare(sql: string) {
      const database = this.#database;
      let parameters: SqliteValue[] = [];
      let rows: SqliteRow[] | undefined;
      let index = -1;
      return {
        columnCount: database.prepare(sql).columns().length,
        bind(values: SqliteValue[]): void {
          parameters = values;
        },
        reset(alsoClearBinds: boolean): void {
          rows = undefined;
          index = -1;
          if (alsoClearBinds) parameters = [];
        },
        step(): boolean {
          if (rows === undefined) {
            injected(sql);
            rows = database.prepare(sql).all(...(parameters as SQLInputValue[])) as SqliteRow[];
          }
          index += 1;
          return index < rows.length;
        },
        get(): SqliteRow {
          return { ...rows![index]! };
        },
        finalize(): void {},
      };
    }

    changes(): number | bigint {
      return (this.#database.prepare("SELECT changes() AS value").get() as { value: number }).value;
    }

    selectValue(sql: string): SqliteValue | undefined {
      const row = this.#database.prepare(sql).get() as Record<string, SqliteValue> | undefined;
      return row === undefined ? undefined : Object.values(row)[0];
    }

    close(): void {
      this.#database.close();
      open.delete(this.#path);
    }
  }
  const pool: Pool = {
    vfsName,
    OpfsSAHPoolDb: NodeSahPoolDb,
    getFileNames: () =>
      [...files].flatMap((path) =>
        [path, `${path}-journal`, `${path}-wal`].filter((candidate) => existsSync(candidate)),
      ),
    // As the pinned importDb: the bytes whole, then header bytes 18/19 set to 1.
    importDb: (path, bytes) => {
      const stored = Uint8Array.from(bytes);
      stored.set([1, 1], 18);
      writeFileSync(path, stored);
      files.add(path);
      return bytes.byteLength;
    },
    pauseVfs: () => undefined,
    reserveMinimumCapacity: async (minimum: number) => minimum,
    unlink: (path) => {
      rmSync(path, { force: true });
      return files.delete(path);
    },
  };
  const database = browserAcceptedHistoryDatabaseFromPool(pool, (path, length) => {
    const head = new Uint8Array(length);
    const descriptor = openSync(path, "r");
    try {
      return readSync(descriptor, head, 0, length, 0) === length ? head : undefined;
    } finally {
      closeSync(descriptor);
    }
  });
  return Object.freeze({
    database,
    vfsName,
    importInitialHistory: (
      path: string,
      bytes: Uint8Array,
      verify?: (connection: AcceptedHistoryConnection) => void,
    ) => importBrowserInitialHistory(pool, database, path, bytes, verify),
    failNext(
      matches: (sql: string) => boolean,
      failure: InjectedStorageFailure | readonly InjectedStorageFailure[] = "QuotaExceededError",
    ): void {
      fault = { matches, failures: typeof failure === "string" ? [failure] : failure };
    },
  });
}
