/**
 * Whether a project holds an app database of each kind, read from where each host keeps it and
 * opening nothing. A leaf: the kind-change inspection and Helm's project status share it, and
 * serving's main thread loads it without the database hosts.
 */
import { lstat } from "node:fs/promises";
import { join } from "node:path";

import { browserPGliteRegistry } from "./browser-pglite-infrastructure.js";
import { browserSqliteRegistry } from "./browser-sqlite-infrastructure.js";

export type LocalDatabaseKind = "pglite" | "postgres-managed" | "sqlite";

/** Whether the project holds a database of that kind. */
export type DatabaseKindRetention = (kind: LocalDatabaseKind) => Promise<boolean>;

/** The managed Postgres state file under `.karst`. */
export function managedPostgresStatePath(karstDirectory: string): string {
  return join(karstDirectory, "state", "lifecycle", "postgres-managed.json");
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
}

/** A native host keeps each kind's database under `.karst/runtime`. */
export function nativeDatabaseKindRetention(karstDirectory: string): DatabaseKindRetention {
  const locations: Readonly<Record<LocalDatabaseKind, string>> = {
    pglite: join(karstDirectory, "runtime", "pglite"),
    "postgres-managed": managedPostgresStatePath(karstDirectory),
    sqlite: join(karstDirectory, "runtime", "sqlite"),
  };
  return (kind) => exists(locations[kind]);
}

/**
 * A browser host's `.karst/runtime` is memory, so each kind's retained database is its registry
 * record: a PGlite record exists from its first launch, and a SQLite record says `retained` once
 * its store served. Managed Postgres has no browser host.
 */
export function browserDatabaseKindRetention(projectRoot: string): DatabaseKindRetention {
  return async (kind) =>
    kind === "pglite"
      ? (await browserPGliteRegistry(projectRoot).read()) !== null
      : kind === "sqlite"
        ? (await browserSqliteRegistry(projectRoot).read())?.retained === true
        : false;
}
