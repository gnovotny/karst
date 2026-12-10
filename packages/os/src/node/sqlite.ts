import { pathToFileURL } from "node:url";
import { createRequire } from "node:module";
import { join } from "node:path";
import type { DatabaseSync, SQLInputValue } from "node:sqlite";

import type {
  AcceptedHistoryConnection,
  AcceptedHistoryDatabase,
  AcceptedHistoryOpenMode,
  SqliteRow,
  SqliteValue,
} from "../index.js";

/** Distinct statement texts kept per connection; the store issues a small fixed set. */
const STATEMENT_CACHE_LIMIT = 256;

function wrap(database: DatabaseSync): AcceptedHistoryConnection {
  // Map at most 64 MiB for object reads; SQLite keeps writes transactional and falls back
  // to ordinary reads beyond the mapped prefix or when the platform disables mapping.
  try {
    database.exec("PRAGMA mmap_size=67108864");
  } catch (error) {
    database.close();
    throw error;
  }
  // Every use runs synchronously to completion (no iterator stays open), so one prepared statement
  // per text is reused; SQLite re-prepares it itself after a schema change.
  const statements = new Map<string, ReturnType<DatabaseSync["prepare"]>>();
  return Object.freeze({
    exec: (sql: string) => {
      database.exec(sql);
    },
    prepare(sql: string) {
      const statement =
        statements.get(sql) ??
        (() => {
          const prepared = database.prepare(sql);
          if (statements.size >= STATEMENT_CACHE_LIMIT)
            statements.delete(statements.keys().next().value!);
          statements.set(sql, prepared);
          return prepared;
        })();
      return Object.freeze({
        run: (...parameters: SqliteValue[]) => statement.run(...(parameters as SQLInputValue[])),
        get: (...parameters: SqliteValue[]) =>
          statement.get(...(parameters as SQLInputValue[])) as SqliteRow | undefined,
        all: (...parameters: SqliteValue[]) =>
          statement.all(...(parameters as SQLInputValue[])) as SqliteRow[],
      });
    },
    close: () => {
      statements.clear();
      database.close();
    },
  });
}

/** `node:sqlite`. The immutable read-only open ignores any WAL or journal; callers check quiescence. */
export const nodeAcceptedHistoryDatabase: AcceptedHistoryDatabase = Object.freeze({
  open(path: string, mode: AcceptedHistoryOpenMode): AcceptedHistoryConnection {
    const require = createRequire(join(process.cwd(), "__karst_node_sqlite__.js"));
    const { DatabaseSync } = require("node:sqlite") as typeof import("node:sqlite");
    if (mode === "readOnlyImmutable") {
      const location = pathToFileURL(path);
      location.searchParams.set("immutable", "1");
      return wrap(new DatabaseSync(location, { readOnly: true }));
    }
    return wrap(new DatabaseSync(path, { readOnly: mode === "readOnly" }));
  },
});
