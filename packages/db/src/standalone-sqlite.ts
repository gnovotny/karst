import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { drizzle as nodeSqliteDrizzle } from "drizzle-orm/node-sqlite";
import { nodeSQLiteCodecs } from "drizzle-orm/node-sqlite/codecs";
import { migrate } from "drizzle-orm/node-sqlite/migrator";
import { drizzle as proxyDrizzle } from "drizzle-orm/sqlite-proxy";

import { collectionDialect } from "./collection-dialect-sqlite";
import {
  StandaloneDatabaseError,
  TRANSACTION_ABORTED,
  installCollectionPort,
  installStandaloneEngine,
  runInRequestScope,
  scopedStatement,
  type CommitMode,
  type StandaloneCurrentUser,
  type StandaloneEngine,
  type StandalonePortBinding,
} from "./standalone-scope";
import type { StandaloneCollectionSchema } from "./standalone-schema";

export type { StandaloneCollectionSchema } from "./standalone-schema";
export {
  StandaloneDatabaseError,
  commitModeOf,
  declareCommitMode,
  markAuthoredThrow,
  registerAuthoredClass,
  runInRequestScope,
  serverErrorAnswer,
  wrapServerFunctionInvocation,
  type CommitMode,
  type StandaloneCurrentUser,
} from "./standalone-scope";

/** One statement Drizzle sends: its text, values, and the row shape it reads back. */
interface SqliteStatement {
  readonly text: string;
  readonly values: readonly unknown[];
  readonly mode: "array" | "object" | "run";
}

/** Transaction control a Drizzle statement may not send: the request scope owns the transaction. */
const TRANSACTION_CONTROL = /^\s*(?:begin|commit|end|rollback|savepoint|release)\b/iu;

/** `node:sqlite` binds no booleans or undefined; SQLite stores a boolean as an integer. */
function bindable(value: unknown): unknown {
  if (typeof value === "boolean") return value ? 1 : 0;
  return value === undefined ? null : value;
}

/**
 * The export's one `node:sqlite` connection, opened at its first statement, behind one queue. A
 * transaction holds the queue from `BEGIN IMMEDIATE` until it commits or rolls back, so no other
 * statement runs inside it or reads its uncommitted writes; everything else waits its turn, as Karst's
 * own SQLite engine serializes its connection.
 */
class SqliteConnection {
  #database: DatabaseSync | undefined;
  #tail: Promise<void> = Promise.resolve();

  constructor(
    readonly file: string,
    readonly migrations: string | undefined,
  ) {}

  /** Waits for the connection; the returned function hands it to the next waiter. */
  async lease(): Promise<() => void> {
    const previous = this.#tail;
    let release!: () => void;
    this.#tail = new Promise((done) => {
      release = done;
    });
    await previous;
    return release;
  }

  get inTransaction(): boolean {
    return this.#database?.isTransaction ?? false;
  }

  /** Closes the connection, which rolls back what it holds; the next statement opens it again. */
  discard(): void {
    this.#database?.close();
    this.#database = undefined;
  }

  #open(): DatabaseSync {
    if (this.#database !== undefined) return this.#database;
    const file = resolve(this.file);
    mkdirSync(dirname(file), { recursive: true });
    // A second writer (`drizzle-kit migrate`, another server) holds the lock briefly; wait for it.
    const database = new DatabaseSync(file, { timeout: 5_000 });
    try {
      database.exec("PRAGMA journal_mode = WAL");
      database.exec("PRAGMA foreign_keys = ON");
      if (this.migrations !== undefined)
        migrate(nodeSqliteDrizzle({ client: database }), {
          migrationsFolder: resolve(this.migrations),
        });
    } catch (error) {
      database.close();
      throw error;
    }
    this.#database = database;
    return database;
  }

  /**
   * One statement on the leased connection. A string is the scope's own transaction control
   * (savepoints); an object is a Drizzle statement, which may not control the transaction.
   */
  execute(config: unknown, values?: unknown): unknown[] {
    const database = this.#open();
    if (typeof config === "string") {
      database.exec(config);
      return [];
    }
    const statement = config as SqliteStatement;
    if (TRANSACTION_CONTROL.test(statement.text))
      throw new StandaloneDatabaseError("KST_DRIZZLE_TRANSACTION_UNAVAILABLE");
    const prepared = database.prepare(statement.text);
    const bound = ((values as readonly unknown[] | undefined) ?? statement.values).map(bindable);
    if (statement.mode === "run") {
      prepared.run(...(bound as never[]));
      return [];
    }
    prepared.setReturnArrays(statement.mode === "array");
    return prepared.all(...(bound as never[]));
  }
}

function sqliteEngine(connection: SqliteConnection): StandaloneEngine {
  return {
    async statement(config, values) {
      const release = await connection.lease();
      try {
        return connection.execute(config, values);
      } finally {
        release();
      }
    },
    async begin() {
      const release = await connection.lease();
      try {
        connection.execute("BEGIN IMMEDIATE");
      } catch (error) {
        release();
        throw error;
      }
      return {
        statement: async (config, values) => {
          // SQLite rolls the whole transaction back on some errors (a full disk, an interrupt); a
          // later statement would otherwise run, and commit, outside it.
          if (!connection.inTransaction)
            throw Object.assign(new Error("the request's transaction was rolled back"), {
              code: TRANSACTION_ABORTED,
            });
          return connection.execute(config, values);
        },
        async end(commit) {
          // A transaction SQLite already rolled back (a full disk, an interrupt) cannot commit.
          if (!connection.inTransaction) return commit;
          if (!commit) {
            connection.execute("ROLLBACK");
            return false;
          }
          try {
            connection.execute("COMMIT");
          } catch (error) {
            if (connection.inTransaction) connection.execute("ROLLBACK");
            throw error;
          }
          return false;
        },
        // A transaction still open here (its ROLLBACK threw) must not reach the next request.
        release: () => {
          if (connection.inTransaction) connection.discard();
          release();
        },
      };
    },
  };
}

/**
 * Binds the export's collection operations to a SQLite file through `node:sqlite`. Opens the file at
 * the first data operation, creating its directory, and then applies the migrations in `migrations`
 * that the file has not applied, with Drizzle's migrator (the table `drizzle-kit migrate` keeps).
 * Relative paths resolve from the working directory.
 */
export function connect(
  input: StandaloneCollectionSchema,
  options: {
    readonly file: string;
    readonly migrations?: string;
    readonly commit?: CommitMode;
    readonly currentUser?: StandaloneCurrentUser;
  },
): void {
  const engine = sqliteEngine(new SqliteConnection(options.file, options.migrations));
  installStandaloneEngine(engine, options.commit ?? "transaction");
  const send = (text: string, values: unknown[], mode: SqliteStatement["mode"]) =>
    // oxlint-disable-next-line typescript/no-explicit-any -- the proxy driver's row type
    scopedStatement(engine, { text, values, mode } satisfies SqliteStatement) as Promise<any[]>;
  const database = proxyDrizzle(
    {
      all: (text, values, mode) => send(text, values, mode ?? "object"),
      get: async (text, values, mode) => (await send(text, values, mode ?? "object"))[0],
      run: (text, values) => send(text, values, "run"),
    },
    { codecs: nodeSQLiteCodecs },
  );
  const binding: StandalonePortBinding = {
    dialect: collectionDialect,
    rows: (_db, statement) => send(statement.sql, [...statement.params], "array"),
    // A transaction of its own is a request scope of its own, which holds the connection.
    own: (db, run) =>
      runInRequestScope({ kind: "server-function" }, () => run(db), undefined, "transaction"),
  };
  installCollectionPort(database, input, binding, options);
}
