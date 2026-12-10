import { formatToMillis } from "drizzle-orm/migrator.utils";

import { connectSaveAtEnd, type SaveAtEndStore } from "./standalone-save-at-end";
import type { CommitMode, StandaloneCurrentUser } from "./standalone-scope";
import type { StandaloneCollectionSchema } from "./standalone-schema";
import { workersBinding } from "./standalone-workers";

export type { StandaloneCollectionSchema } from "./standalone-schema";
export {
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

/** The calls the store makes of a D1 prepared statement. */
export interface D1Statement {
  bind(...values: unknown[]): D1Statement;
  raw(): Promise<unknown[][]>;
}

/** The calls the store makes of a D1 database binding (`env.DB`). */
export interface D1Binding {
  prepare(sql: string): D1Statement;
  /** Runs the statements as one transaction: a failing one rolls back the rest. */
  batch(statements: D1Statement[]): Promise<readonly { readonly results?: unknown[] }[]>;
}

/** Each migration's SQL by its folder name under `drizzle/`, as `drizzle-kit generate` writes them. */
export type Migrations = Readonly<Record<string, string>>;

/** The table `drizzle-kit migrate` and Drizzle's migrators record applied migrations in. */
const MIGRATIONS_TABLE = '"__drizzle_migrations"';
const BREAKPOINT = "--> statement-breakpoint";

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/** The applied migration names and the last record's id, creating the table on the first call. */
async function appliedMigrations(
  binding: D1Binding,
): Promise<{ readonly names: Set<string>; readonly last: number }> {
  const [, applied] = await binding.batch([
    binding.prepare(
      `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT)`,
    ),
    binding.prepare(`SELECT id, name FROM ${MIGRATIONS_TABLE}`),
  ]);
  const rows = (applied?.results ?? []) as { id: number; name: string }[];
  return {
    names: new Set(rows.map((row) => row.name)),
    last: Math.max(0, ...rows.map((row) => row.id)),
  };
}

/**
 * Applies the migrations the database has not recorded, in name order, in one batch that records
 * each one as Drizzle's migrators do (hash, folder time, name) just before its statements. Each
 * record takes the next id after the last one read, so of two first calls that read the same
 * record, the later batch fails at its first statement on that id, before any migration statement
 * runs; it rolls back, and the caller rereads the record and finds nothing left to apply. Drizzle's
 * migrators insert without an id, which then continues after these.
 */
async function migrate(binding: D1Binding, migrations: Migrations): Promise<void> {
  const pending = (applied: { names: Set<string> }) =>
    Object.keys(migrations)
      .sort()
      .filter((name) => !applied.names.has(name));
  const applied = await appliedMigrations(binding);
  const names = pending(applied);
  if (names.length === 0) return;
  const statements: D1Statement[] = [];
  for (const [at, name] of names.entries()) {
    const text = migrations[name]!;
    statements.push(
      binding
        .prepare(
          `INSERT INTO ${MIGRATIONS_TABLE} ("id", "hash", "created_at", "name", "applied_at") VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(
          applied.last + at + 1,
          await sha256(text),
          formatToMillis(name.slice(0, 14)),
          name,
          new Date().toISOString(),
        ),
    );
    for (const part of text.split(BREAKPOINT))
      if (part.trim() !== "") statements.push(binding.prepare(part));
  }
  try {
    await binding.batch(statements);
  } catch (error) {
    if (pending(await appliedMigrations(binding)).length > 0) throw error;
  }
}

/**
 * A save-at-end store on the D1 binding `open` resolves. Until a call has seen the migrations
 * applied, each call applies them first; concurrent first calls may each try, and all but one
 * find them applied. Only completion is remembered: a first request the runtime cancels leaves
 * I/O that never settles, which later calls must not wait on.
 */
export function d1Store(open: () => Promise<D1Binding>, migrations: Migrations): SaveAtEndStore {
  let migrated = false;
  const ready = async (): Promise<D1Binding> => {
    const binding = await open();
    if (!migrated) {
      await migrate(binding, migrations);
      migrated = true;
    }
    return binding;
  };
  return {
    async read(sql, params) {
      return (await ready())
        .prepare(sql)
        .bind(...params)
        .raw();
    },
    async commit(statements) {
      const binding = await ready();
      await binding.batch(
        statements.map(({ sql, params }) => binding.prepare(sql).bind(...params)),
      );
    },
  };
}

/**
 * Binds the export's collection operations to the Worker's D1 database whose `wrangler.jsonc`
 * binding is named `binding` (`"DB"`), read from `env` at the first data call. A request's writes
 * are saved at its end as one `batch()` (save-at-end); the first data call also applies the
 * `migrations` the database has not recorded.
 */
export function connect(
  input: StandaloneCollectionSchema,
  options: {
    readonly binding: string;
    readonly migrations: Migrations;
    readonly commit?: CommitMode;
    readonly currentUser?: StandaloneCurrentUser;
  },
): void {
  const { binding, migrations, ...rest } = options;
  connectSaveAtEnd(input, {
    ...rest,
    store: d1Store(() => workersBinding<D1Binding>(binding), migrations),
  });
}
