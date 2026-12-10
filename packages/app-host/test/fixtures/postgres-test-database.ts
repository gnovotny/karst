import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";
import {
  openSharedTestPostgresDatabase,
  type SharedTestPostgresDatabase,
  type TestPostgresClient,
} from "../../../../scripts/test-postgres-database.js";

import {
  createPgDatabasePort,
  type DatabasePort,
  type PgPoolSource,
} from "../../src/database-port.js";

type QueryObserver = (sql: string, params: readonly unknown[]) => void;

const POOL_CLOSE_TIMEOUT_MS = 5_000;

interface PostgresTestPortOptions {
  readonly beforeTransaction?: Promise<void>;
  readonly onTransaction?: () => void;
  readonly observeQuery?: QueryObserver;
}

export interface PostgresTestDatabaseConfig {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly database: string;
  readonly options: string;
}

interface PostgresTestDatabaseOptions {
  readonly max?: number;
}

class PgTestClient implements TestPostgresClient {
  readonly #pool: Pool;

  constructor(config: SharedTestPostgresDatabase["config"]) {
    this.#pool = new Pool({ ...config, max: 1 });
  }

  async connect(): Promise<void> {
    await this.#pool.query("select 1");
  }

  query(sql: string, params?: readonly unknown[]): Promise<unknown> {
    return this.#pool.query(sql, params === undefined ? undefined : [...params]);
  }

  end(): Promise<void> {
    return this.#pool.end();
  }
}

async function withTimeout<T>(promise: Promise<T>, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), POOL_CLOSE_TIMEOUT_MS);
    timer.unref();
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface PostgresTestDatabase {
  readonly config: PostgresTestDatabaseConfig;
  readonly pool: Pool;
  query<Row extends QueryResultRow = QueryResultRow>(
    sql: string,
    params?: readonly unknown[],
  ): Promise<QueryResult<Row>>;
  exec(sql: string): Promise<void>;
  session<T>(callback: (client: PoolClient) => Promise<T>): Promise<T>;
  transaction<T>(callback: (client: PoolClient) => Promise<T>): Promise<T>;
  port(options?: QueryObserver | PostgresTestPortOptions): DatabasePort;
  close(): Promise<void>;
}

export interface PostgresTestDatabaseLease {
  readonly config: PostgresTestDatabaseConfig;
  close(): Promise<void>;
}

export async function openPostgresTestDatabaseLease(): Promise<PostgresTestDatabaseLease> {
  const lease = await openSharedTestPostgresDatabase(PgTestClient);
  return Object.freeze({
    config: Object.freeze({ ...lease.config, options: "-c search_path=public" }),
    close: () => lease.close(),
  });
}

/** One isolated database inside the shared test PostgreSQL server. */
export async function openPostgresTestDatabase(
  options: PostgresTestDatabaseOptions = {},
): Promise<PostgresTestDatabase> {
  const lease = await openPostgresTestDatabaseLease();
  const databaseConfig = lease.config;
  const pool = new Pool({ ...databaseConfig, max: options.max ?? 8 });
  let databaseDropped = false;
  let poolEnded = false;
  let poolEnding: Promise<void> | undefined;

  const cleanup = async (): Promise<void> => {
    const failures: unknown[] = [];
    if (!poolEnded && poolEnding === undefined) poolEnding = pool.end();
    if (!poolEnded && poolEnding !== undefined) {
      try {
        await withTimeout(
          poolEnding,
          `PostgreSQL test database pool did not close within ${POOL_CLOSE_TIMEOUT_MS}ms`,
        );
        poolEnded = true;
      } catch (error) {
        failures.push(error);
      }
    }
    if (poolEnded && !databaseDropped) {
      try {
        await lease.close();
        databaseDropped = true;
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1) {
      throw new AggregateError(failures, "PostgreSQL test database cleanup failed");
    }
  };

  try {
    await pool.query("select 1");
  } catch (error) {
    try {
      await cleanup();
    } catch (cleanupError) {
      throw new AggregateError(
        [error, cleanupError],
        "PostgreSQL test database open failed and cleanup failed",
      );
    }
    throw error;
  }

  let closed = false;
  let closing: Promise<void> | undefined;

  const port = (input?: QueryObserver | PostgresTestPortOptions): DatabasePort => {
    const options = typeof input === "function" ? { observeQuery: input } : input ?? {};
    const source: PgPoolSource = {
      async connect() {
        await options.beforeTransaction;
        options.onTransaction?.();
        const client = await pool.connect();
        return {
          async query(statement, params) {
            const sql = typeof statement === "string" ? statement : statement.text;
            const values = typeof statement === "string" ? params ?? [] : statement.values;
            options.observeQuery?.(sql, values);
            return typeof statement === "string"
              ? client.query(sql, params)
              : client.query(statement);
          },
          release(error) {
            client.release(error);
          },
        };
      },
    };
    return createPgDatabasePort(source);
  };

  return Object.freeze({
    config: databaseConfig,
    pool,
    query<Row extends QueryResultRow = QueryResultRow>(sql: string, params: readonly unknown[] = []) {
      return pool.query<Row>(sql, [...params]);
    },
    async exec(sql: string) {
      await pool.query(sql);
    },
    async session<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        return await callback(client);
      } finally {
        client.release();
      }
    },
    async transaction<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query("begin");
        const value = await callback(client);
        await client.query("commit");
        return value;
      } catch (error) {
        await client.query("rollback");
        throw error;
      } finally {
        client.release();
      }
    },
    port,
    async close() {
      if (closed) return;
      if (closing === undefined) {
        closing = cleanup().then(
          () => {
            closed = true;
          },
          (error: unknown) => {
            closing = undefined;
            throw error;
          },
        );
      }
      await closing;
    },
  });
}
