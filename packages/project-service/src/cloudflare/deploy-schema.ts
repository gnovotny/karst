/**
 * Whether a deployed D1 database has the schema an export carries. The Worker records each migration
 * it applies by folder name and SHA-256 (`packages/db/src/standalone-d1.ts`) and applies only names
 * it has not recorded. An export holds one migration whose name never changes, so a changed schema
 * over an old database would be skipped: an update compares the record first.
 */
import { sha256Hex } from "@karst/crypto/sha2";

export const MIGRATIONS_TABLE = "__drizzle_migrations";
const BREAKPOINT = "--> statement-breakpoint";

/** One migration of the exported tree: its folder under `drizzle/` and its SQL. */
export interface ExportedMigration {
  readonly name: string;
  readonly sql: string;
}

/** One migration the deployed database has recorded. */
export interface RecordedMigration {
  readonly name: string;
  readonly hash: string;
}

/** The tree's migrations in the order the Worker applies them. */
export function exportedMigrations(
  tree: ReadonlyMap<string, Uint8Array>,
): readonly ExportedMigration[] {
  const found: ExportedMigration[] = [];
  for (const [path, bytes] of tree) {
    const name = /^drizzle\/([^/]+)\/migration\.sql$/u.exec(path)?.[1];
    if (name !== undefined) found.push({ name, sql: new TextDecoder().decode(bytes) });
  }
  return found.sort((a, b) => (a.name < b.name ? -1 : 1));
}

const hashOf = (sql: string): string => sha256Hex(new TextEncoder().encode(sql));

/**
 * Whether the new Worker can keep the database: the tree needs no tables, or everything recorded is
 * in the tree with the same SQL (the Worker applies the rest).
 */
export function keepsDatabase(
  migrations: readonly ExportedMigration[],
  recorded: readonly RecordedMigration[],
): boolean {
  return (
    migrations.length === 0 ||
    recorded.every((row) =>
      migrations.some(({ name, sql }) => name === row.name && hashOf(sql) === row.hash),
    )
  );
}

const identifier = (name: string): string => `"${name.replaceAll('"', '""')}"`;
const literal = (text: string): string => `'${text.replaceAll("'", "''")}'`;

/** A migration folder's leading `YYYYMMDDHHMMSS` as ms, as Drizzle records it. */
function folderTime(name: string): number {
  const at = (from: number, to: number) => Number(name.slice(from, to));
  const ms = Date.UTC(at(0, 4), at(4, 6) - 1, at(6, 8), at(8, 10), at(10, 12), at(12, 14));
  return Number.isNaN(ms) ? 0 : ms;
}

/**
 * The SQL that drops `objects` and builds `migrations`, recorded as the Worker records
 * them. D1's query call runs it as one unit: a failing statement keeps nothing of it.
 */
export function resetSql(
  objects: readonly { readonly type: string; readonly name: string }[],
  migrations: readonly ExportedMigration[],
  now: Date,
): string {
  const statements = ["PRAGMA defer_foreign_keys = on"];
  for (const { type, name } of objects)
    statements.push(`DROP ${type === "view" ? "VIEW" : "TABLE"} IF EXISTS ${identifier(name)}`);
  statements.push(
    `CREATE TABLE IF NOT EXISTS ${identifier(MIGRATIONS_TABLE)} (id INTEGER PRIMARY KEY, hash text NOT NULL, created_at numeric, name text, applied_at TEXT)`,
  );
  for (const [index, { name, sql }] of migrations.entries()) {
    statements.push(
      `INSERT INTO ${identifier(MIGRATIONS_TABLE)} (id, hash, created_at, name, applied_at) VALUES (${String(index + 1)}, ${literal(hashOf(sql))}, ${String(folderTime(name))}, ${literal(name)}, ${literal(now.toISOString())})`,
    );
    for (const part of sql.split(BREAKPOINT))
      if (part.trim() !== "") statements.push(part.trim().replace(/;$/u, ""));
  }
  return `${statements.join(";\n")};`;
}
