import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";


import {
  prepareSqliteConnection,
  sourceOverConnection,
  type SqliteConnection,
  type SqliteStatement,
} from "@karst/os/sqlite-connection";

import {
  createPgDatabasePort,
  createPGliteDatabasePort,
  createSerializedDatabasePort,
  type DatabasePort,
  type PGliteDatabaseSource,
  type SerializedDatabaseSession,
} from "../../src/database-port.js";
import { INVOCATION_JOURNAL_DDL } from "../../src/invocation-journal-ddl.js";
import { sqlitePhysicalEngine } from "../../src/physical-database-sqlite.js";
import { installSqlitePhysicalEngine } from "../../src/physical-engine.js";
import { SQLITE_BOOT_DDL } from "../../src/sqlite-boot-ddl.js";
import { openSqliteDatabaseSource } from "../../src/sqlite-database.js";
import { STORAGE_DDL } from "../../src/storage/ddl.js";
import { openPostgresTestDatabase } from "./postgres-test-database.js";
import { openFreshPGlite } from "./fresh-pglite.js";

export const TEST_ENGINES = ["pglite", "pg", "sqlite"] as const;
export type TestEngine = (typeof TEST_ENGINES)[number];
/**
 * The engines with distinct SQL, for a test whose subject is neither the PGlite adapter nor DDL and
 * catalog behavior. PGlite shares PostgreSQL's physical engine, and `database-port-contract` covers
 * its adapter. PGlite runs PostgreSQL 18 and the shared container 16, so a DDL or catalog test keeps
 * both.
 */
export const SQL_TEST_ENGINES = ["pg", "sqlite"] as const;

export interface TestEngineDatabaseOptions {
  /** Create the journal and storage tables, as each engine's boot does, not an empty database. */
  readonly hostTables?: boolean;
  /** Where a test fails what a Worker transport would. PGlite and SQLite only. */
  readonly seam?: TestEngineSeam;
}

/** A session is a claimed capability, so a fault goes in beneath the port, at the source. */
export interface TestEngineSeam {
  /** Runs before each statement and savepoint control, in or out of a transaction. */
  beforeStatement(sql: string): void;
  /** Wraps each transaction. `leaving` runs inside it once its callback returned: a throw rolls it back. */
  frame<T>(open: (leaving: () => void) => Promise<T>): Promise<T>;
}

const POSTGRES_HOST_TABLES_DDL = `create schema if not exists karst;\n${INVOCATION_JOURNAL_DDL}\n${STORAGE_DDL}`;

/** One database a test runs on any engine: its ports, and direct access beside the ports. */
export interface TestEngineDatabase {
  readonly engine: TestEngine;
  /** The database file, for a second connection. SQLite only. */
  readonly sqlitePath?: string;
  readonly port: DatabasePort;
  /** The same database under the `hostWritten` option. */
  readonly hostPort: DatabasePort;
  query(
    sql: string,
    params?: readonly unknown[],
  ): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
}

async function openPGliteDatabase(options: TestEngineDatabaseOptions): Promise<TestEngineDatabase> {
  const root = await mkdtemp(join(tmpdir(), "karst-test-engine-"));
  const database = await openFreshPGlite(join(root, "pglite"));
  if (options.hostTables === true) await database.exec(POSTGRES_HOST_TABLES_DDL);
  const { seam } = options;
  const source: PGliteDatabaseSource =
    seam === undefined
      ? {
          query: (sql, params, options) => database.query(sql, params, options),
          transaction: (callback) =>
            database.transaction((tx) =>
              callback({ query: (sql, params, options) => tx.query(sql, params, options) }),
            ),
        }
      : {
          query: async (sql, params, options) => {
            seam.beforeStatement(sql);
            return database.query(sql, params, options);
          },
          transaction: (callback) =>
            seam.frame((leaving) =>
              database.transaction(async (tx) => {
                const value = await callback({
                  query: async (sql, params, options) => {
                    seam.beforeStatement(sql);
                    return tx.query(sql, params, options);
                  },
                });
                leaving();
                return value;
              }),
            ),
        };
  return {
    engine: "pglite",
    port: createPGliteDatabasePort(source),
    hostPort: createPGliteDatabasePort(source, { hostWritten: true }),
    query: (sql, params) =>
      database.query<Record<string, unknown>>(sql, params === undefined ? undefined : [...params]),
    exec: async (sql) => {
      await database.exec(sql);
    },
    close: async () => {
      await database.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

async function openPgDatabase(options: TestEngineDatabaseOptions): Promise<TestEngineDatabase> {
  const database = await openPostgresTestDatabase();
  if (options.hostTables === true) await database.exec(POSTGRES_HOST_TABLES_DDL);
  return {
    engine: "pg",
    port: database.port(),
    hostPort: createPgDatabasePort(database.pool, { hostWritten: true }),
    query: (sql, params) => database.query(sql, params),
    exec: (sql) => database.exec(sql),
    close: () => database.close(),
  };
}

/** `openSqliteDatabaseSource`'s ports over one connection, with `seam` beneath them. */
function sqlitePortsWithSeam(path: string, bootDdl: string | undefined, seam: TestEngineSeam) {
  const db = new DatabaseSync(path, { timeout: 0 });
  const connection: SqliteConnection = {
    journalMode: "wal",
    backendId: String(process.pid),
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
  };
  prepareSqliteConnection(connection, {
    path,
    projectInstanceId: "test-project",
    ...(bootDdl === undefined ? {} : { bootDdl }),
  });
  const source = sourceOverConnection(connection, 0);
  const seamed = (session: SerializedDatabaseSession): SerializedDatabaseSession => ({
    run: async (sql, params, rowMode, expectation) => {
      seam.beforeStatement(sql);
      return session.run(sql, params, rowMode, expectation);
    },
    control: async (sql) => {
      seam.beforeStatement(sql);
      await session.control(sql);
    },
  });
  const seamedSource = {
    ...source,
    run: seamed({ run: source.run, control: async () => {} }).run,
    transaction: <T>(
      callback: (session: SerializedDatabaseSession) => Promise<T>,
      transactionOptions?: Parameters<typeof source.transaction>[1],
    ) =>
      seam.frame((leaving) =>
        source.transaction(async (session) => {
          const value = await callback(seamed(session));
          leaving();
          return value;
        }, transactionOptions),
      ),
  };
  return {
    port: createSerializedDatabasePort(seamedSource),
    hostPort: createSerializedDatabasePort(seamedSource, { hostWritten: true }),
    close: source.close,
  };
}

async function openSqliteDatabase(options: TestEngineDatabaseOptions): Promise<TestEngineDatabase> {
  const root = await mkdtemp(join(tmpdir(), "karst-test-engine-"));
  const path = join(root, "database.sqlite");
  const bootDdl = options.hostTables === true ? SQLITE_BOOT_DDL : undefined;
  // Opening a source installs the SQLite engine; a seamed port opens none, so it installs it here.
  if (options.seam !== undefined) installSqlitePhysicalEngine(sqlitePhysicalEngine);
  const source =
    options.seam === undefined
      ? await openSqliteDatabaseSource({
          projectInstanceId: "test-project",
          path,
          ...(bootDdl === undefined ? {} : { bootDdl }),
        })
      : sqlitePortsWithSeam(path, bootDdl, options.seam);
  const direct = new DatabaseSync(path, { timeout: 0 });
  return {
    engine: "sqlite",
    sqlitePath: path,
    port: source.port,
    hostPort: source.hostPort,
    query: async (sql, params = []) => {
      const named = Object.fromEntries(params.map((value, index) => [`$${index + 1}`, value]));
      const rows = direct.prepare(sql).all(named as Record<string, SQLInputValue>);
      return { rows: rows.map((row) => ({ ...row })) };
    },
    exec: async (sql) => {
      direct.exec(sql);
    },
    close: async () => {
      source.close();
      direct.close();
      await rm(root, { recursive: true, force: true });
    },
  };
}

const OPENERS: Readonly<
  Record<TestEngine, (options: TestEngineDatabaseOptions) => Promise<TestEngineDatabase>>
> = {
  pglite: openPGliteDatabase,
  pg: openPgDatabase,
  sqlite: openSqliteDatabase,
};

type SqliteOpener = (options: TestEngineDatabaseOptions) => Promise<TestEngineDatabase>;
let sqliteOpener: SqliteOpener | undefined;

/** The browser store test runs the same contract with every statement in the real Worker. */
export function useSqliteTestDatabaseOpener(opener: SqliteOpener | undefined): void {
  sqliteOpener = opener;
}

export function openTestEngineDatabase(
  engine: TestEngine,
  options: TestEngineDatabaseOptions = {},
): Promise<TestEngineDatabase> {
  if (engine === "sqlite" && sqliteOpener !== undefined) return sqliteOpener(options);
  return OPENERS[engine](options);
}
