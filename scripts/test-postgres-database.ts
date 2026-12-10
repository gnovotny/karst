import { randomUUID } from "node:crypto";

import { ensureSharedTestPostgres } from "./test-postgres.js";

const DATABASE_DROP_TIMEOUT_MS = 5_000;
const DATABASE_DROP_RETRY_MS = 25;

export interface TestPostgresClient {
  connect(): Promise<unknown>;
  end(): Promise<void>;
  query(sql: string, params?: readonly unknown[]): Promise<unknown>;
}

export interface TestPostgresClientConstructor {
  new (config: SharedTestPostgresDatabase["config"]): TestPostgresClient;
}

export interface SharedTestPostgresDatabase {
  readonly config: {
    readonly host: string;
    readonly port: number;
    readonly user: string;
    readonly password: string;
    readonly database: string;
    readonly options: string;
  };
  close(): Promise<void>;
}

function sharedConfig() {
  return {
    host: process.env.PGHOST!,
    port: Number(process.env.PGPORT),
    user: process.env.PGUSER!,
    password: process.env.PGPASSWORD ?? "",
    database: process.env.PGDATABASE!,
    options: "-c search_path=public",
  };
}

function errorCode(error: unknown): string | undefined {
  return typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
    ? error.code
    : undefined;
}

async function dropDatabaseWhenUnused(admin: TestPostgresClient, database: string): Promise<void> {
  const deadline = Date.now() + DATABASE_DROP_TIMEOUT_MS;
  while (true) {
    try {
      await admin.query(`drop database "${database}"`);
      return;
    } catch (error) {
      if (errorCode(error) !== "55006" || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, DATABASE_DROP_RETRY_MS));
    }
  }
}

/** One isolated database on the Docker PostgreSQL server shared by ordinary tests. */
export async function openSharedTestPostgresDatabase(
  Client: TestPostgresClientConstructor,
): Promise<SharedTestPostgresDatabase> {
  await ensureSharedTestPostgres();
  const base = sharedConfig();
  const database = `karst_test_${randomUUID().replaceAll("-", "")}`;
  const admin = new Client(base);
  try {
    await admin.connect();
    await admin.query(`create database "${database}"`);
  } catch (error) {
    try {
      await admin.end();
    } catch (cleanupError) {
      throw new AggregateError([error, cleanupError], "test PostgreSQL setup and cleanup failed");
    }
    throw error;
  }
  let closed = false;
  let databaseDropped = false;
  let adminEnded = false;
  let closing: Promise<void> | undefined;
  return Object.freeze({
    config: Object.freeze({ ...base, database }),
    close() {
      if (closed) return Promise.resolve();
      if (closing !== undefined) return closing;
      closing = (async () => {
        if (!databaseDropped) {
          // Pool shutdown can resolve just before PostgreSQL removes its backend
          // from pg_stat_activity. Retry that short handoff without killing a
          // still-owned client: FORCE turns the race into an asynchronous 57P01
          // in the owning test and hides genuine connection leaks.
          await dropDatabaseWhenUnused(admin, database);
          databaseDropped = true;
        }
        if (!adminEnded) {
          await admin.end();
          adminEnded = true;
        }
        closed = true;
      })().finally(() => {
        if (!closed) closing = undefined;
      });
      return closing;
    },
  });
}
