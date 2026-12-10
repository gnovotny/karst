import { drizzle as nodePostgresDrizzle } from "drizzle-orm/node-postgres";
import type { PgAsyncDatabase } from "drizzle-orm/pg-core";
import pg from "pg";

import { collectionDialect } from "./collection-dialect-pg";
import type { CollectionOperationPort } from "./collection-runtime";
import {
  StandaloneDatabaseError,
  createCollectionPort,
  insideRequestScope,
  installCollectionPort,
  installStandaloneEngine,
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

/** All asynchronous Drizzle Postgres drivers implement this database interface. */
export type StandaloneDatabase = PgAsyncDatabase<any, any>;

/** Constraint names are emitted by the standalone schema, independently of the SQL caller. */
export function translateStandaloneDatabaseError(error: unknown): unknown {
  let cause = error;
  const seen = new Set<unknown>();
  while (cause !== null && typeof cause === "object" && !seen.has(cause)) {
    seen.add(cause);
    if (cause instanceof StandaloneDatabaseError) return cause;
    const record = cause as { code?: unknown; constraint?: unknown; cause?: unknown };
    if (
      record.code === "23514" &&
      typeof record.constraint === "string" &&
      record.constraint.startsWith("karst_blob_unavailable_")
    ) {
      return new StandaloneDatabaseError("KST_STANDALONE_BLOB_WRITE", {
        constraint: record.constraint,
      });
    }
    cause = record.cause;
  }
  return error;
}

// Drizzle wraps driver failures in DrizzleQueryError. Translate at its prepared-query boundary
// so collection operations, ordinary builders and raw execute expose the same coded refusal.
const translatedSessions = new WeakSet<object>();
function translateQueries(database: StandaloneDatabase): void {
  const session = database._.session;
  if (translatedSessions.has(session)) return;
  translatedSessions.add(session);
  const prepare = session.prepareQuery.bind(session);
  session.prepareQuery = ((...args: Parameters<typeof prepare>) => {
    const prepared = prepare(...args);
    const execute = prepared.execute.bind(prepared);
    prepared.execute = (...values: Parameters<typeof execute>) =>
      execute(...values).catch((error: unknown) => {
        throw translateStandaloneDatabaseError(error);
      });
    return prepared;
  }) as typeof session.prepareQuery;
}

const PG_BINDING: StandalonePortBinding = {
  dialect: collectionDialect,
  // Positional driver rows stay undecoded for the collection reader.
  rows: async (db: StandaloneDatabase, statement) =>
    (await db._.session
      .prepareQuery({ sql: statement.sql, params: [...statement.params] }, "arrays", false)
      .execute()) as unknown[],
  own: (db: StandaloneDatabase, run) => db.transaction((tx) => run(tx)),
  prepare: translateQueries,
};

/** Logical writes use the same preparation and validation as the admitted Karst port. */
export function createStandaloneCollectionPort(
  database: StandaloneDatabase,
  input: StandaloneCollectionSchema,
): CollectionOperationPort {
  return createCollectionPort(database, input, PG_BINDING);
}

/** Installs an explicitly provided driver; production connect below always uses PostgreSQL. */
export function installStandaloneCollectionDatabase(
  database: StandaloneDatabase,
  input: StandaloneCollectionSchema,
  options: { readonly currentUser?: StandaloneCurrentUser } = {},
): void {
  installCollectionPort(database, input, PG_BINDING, options);
}

/** `pg`'s pool as the scopes' engine: a transaction checks out one client. */
function pgEngine(pool: pg.Pool): StandaloneEngine {
  return {
    statement: (config, values) => pool.query(config as pg.QueryConfig, values as unknown[]),
    async begin() {
      const client = await pool.connect();
      try {
        await client.query("begin");
      } catch (error) {
        client.release(error as Error);
        throw error;
      }
      return {
        statement: (config, values) => client.query(config as pg.QueryConfig, values as unknown[]),
        async end(commit) {
          const result = await client.query(commit ? "commit" : "rollback");
          // PostgreSQL answers COMMIT of an aborted transaction with ROLLBACK and no error: a
          // statement failed outside any savepoint and every write of the request was discarded.
          return commit && result.command === "ROLLBACK";
        },
        release: (failure) => client.release(failure),
      };
    },
  };
}

/**
 * The pool drizzle sees: outside a request scope it forwards to the pool, inside one it sends
 * every statement through the scope's transaction. Drizzle starts its own transaction by checking
 * out a client (`connect`), which a scope refuses: the request already owns its transaction.
 * The class name must contain `Pool` for drizzle to take that path.
 */
class RequestScopedPool {
  constructor(
    readonly pool: pg.Pool,
    readonly engine: StandaloneEngine,
  ) {}
  query(config: unknown, values?: unknown): Promise<pg.QueryResult> {
    return scopedStatement(this.engine, config, values) as Promise<pg.QueryResult>;
  }
  connect(): Promise<pg.PoolClient> {
    if (insideRequestScope())
      return Promise.reject(new StandaloneDatabaseError("KST_DRIZZLE_TRANSACTION_UNAVAILABLE"));
    return this.pool.connect();
  }
  end(): Promise<void> {
    return this.pool.end();
  }
}

/** Opens no connection and applies no migrations until the caller performs a data operation. */
export function connect(
  input: StandaloneCollectionSchema,
  options: {
    readonly connectionString?: string;
    readonly commit?: CommitMode;
    readonly currentUser?: StandaloneCurrentUser;
  } = {},
): ReturnType<typeof nodePostgresDrizzle> {
  const connectionString = options.connectionString ?? process.env.DATABASE_URL;
  const pool = new pg.Pool({ connectionString });
  if (!connectionString) {
    // Never let pg apply its localhost/PG* defaults when the export is unconfigured.
    const refuse = () =>
      Promise.reject(new StandaloneDatabaseError("KST_STANDALONE_DATABASE_UNAVAILABLE"));
    pool.query = refuse as typeof pool.query;
    pool.connect = refuse as typeof pool.connect;
  }
  const engine = pgEngine(pool);
  installStandaloneEngine(engine, options.commit ?? "transaction");
  const database = nodePostgresDrizzle({
    client: new RequestScopedPool(pool, engine) as unknown as pg.Pool,
  });
  installStandaloneCollectionDatabase(database, input, options);
  return database;
}
