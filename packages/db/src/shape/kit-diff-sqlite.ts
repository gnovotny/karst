/**
 * SQLite plans, from Kit's SQLite planner. `drizzle-kit/payload/sqlite` is not covered by Drizzle's
 * documentation. This relies on the pinned 1.0.0-rc.5 surface: `generateDrizzleJson`,
 * `generateMigration` with `hints`, and the statement forms `kitStatement` rewrites.
 *
 * Tables reach Kit with their real names, because Kit's SQLite statements quote with backticks,
 * which alias restoration does not read. Karst's collision checks make those names distinct, so
 * the path where `generateDrizzleJson` exits the process cannot be reached.
 *
 * Kit plans a rename as an `ALTER` only while no constraint carries a name derived from the renamed
 * table or column, so `sqliteTablesOf` leaves its keys and foreign keys unnamed.
 */
import { workCount } from "@karst/crypto/work";

import { sqliteTablesOf } from "../collection-dialect-sqlite";

import {
  approvedPhysicalChanges,
  assertNormalizedProjection,
  kitCall,
  physicalSignature,
  refusal,
  refusingUnexpected,
  type ApprovedKitDiffInput,
} from "./kit-plan";
import { assertSqliteIdentifiers, type ShapeProjection } from "./projection";

let kit: Promise<typeof import("drizzle-kit/payload/sqlite")> | undefined;

/**
 * Kit is 2.5 MB, loaded once per process: when a shape first changes, or earlier by a warm
 * (`warmShapePlanner`). A failed load is retried by the next caller.
 */
export function loadSqliteKit(): Promise<typeof import("drizzle-kit/payload/sqlite")> {
  if (kit === undefined) {
    workCount("db.shape.sqlite-kit-loads");
    const loading = import("drizzle-kit/payload/sqlite");
    kit = loading;
    loading.catch(() => {
      if (kit === loading) kit = undefined;
    });
  }
  return kit;
}

/**
 * Kit quotes every name with backticks except the target of a foreign key it adds to a table. That
 * one is the rest of the clause, whatever it holds, and no name holds a backtick.
 */
const KIT_ADDED_REFERENCE =
  /^(ALTER TABLE `[^`]*` ADD `[^`]*` [^`]*?) REFERENCES ([^`]+)\(id\)( ON DELETE RESTRICT);$/;
const KIT_FOREIGN_KEYS_PRAGMA = /^PRAGMA foreign_keys=(?:ON|OFF);$/;

/** Each backtick-quoted name, double-quoted. Outside them a quote or a second statement is refused. */
function doubleQuotedNames(statement: string): string {
  const parts = statement.split("`");
  if (parts.length % 2 === 0) throw refusal("malformed-sql");
  return parts
    .map((part, index) => {
      if (index % 2 === 1) return `"${part.replaceAll('"', '""')}"`;
      if (/["']/.test(part) || part.slice(0, -1).includes(";")) throw refusal("malformed-sql");
      return part;
    })
    .join("");
}

/**
 * Three rewrites of what Kit writes. A rebuild's `PRAGMA`s go, because a transaction ignores them and
 * the port turns foreign keys off before it opens one. `create table` gains `strict`, which Kit has
 * no option for and which is why a `$inc` cannot leave an integer in a real column. And backticks
 * become the double quotes every lexer on the statement's way reads.
 */
function kitStatement(statement: string): string | undefined {
  const text = statement.trim();
  if (KIT_FOREIGN_KEYS_PRAGMA.test(text)) return undefined;
  if (/^PRAGMA\b/i.test(text)) throw refusal("malformed-sql");
  const quoted = doubleQuotedNames(
    text.replace(KIT_ADDED_REFERENCE, "$1 REFERENCES `$2`(`id`)$3;"),
  );
  if (!quoted.startsWith("CREATE TABLE ")) return quoted;
  if (!quoted.endsWith(");")) throw refusal("malformed-sql");
  return `${quoted.slice(0, -1)} STRICT;`;
}

async function kitSnapshot(projection: ShapeProjection) {
  const { generateDrizzleJson } = await loadSqliteKit();
  const snapshot = await kitCall(() => generateDrizzleJson({ ...sqliteTablesOf(projection) }));
  if (!Array.isArray(snapshot.ddl)) throw refusal("kit-result");
  return snapshot;
}

/** Render SQL only between two adjacent physical targets already approved by Karst. */
export async function renderApprovedSqliteDiff(input: ApprovedKitDiffInput): Promise<string> {
  assertNormalizedProjection(input.before);
  assertNormalizedProjection(input.after);
  assertSqliteIdentifiers(input.after);
  const identical = physicalSignature(input.before) === physicalSignature(input.after);
  return refusingUnexpected(async () => {
    const changes = approvedPhysicalChanges(input);
    if (identical) return "";
    const { generateMigration } = await loadSqliteKit();
    const previous = await kitSnapshot(input.before);
    const current = await kitSnapshot(input.after);
    // Kit's ids have a schema slot on every dialect, and it stays missing unless it says "public".
    const statements: unknown = await kitCall(() =>
      generateMigration(previous, current, {
        hints: [
          ...changes.tableRenames.map((rename) => ({
            type: "rename" as const,
            kind: "table" as const,
            from: ["public", rename.from] as const,
            to: ["public", rename.to] as const,
          })),
          ...changes.renames.map((rename) => ({
            type: "rename" as const,
            kind: "column" as const,
            from: ["public", rename.table, rename.from] as const,
            to: ["public", rename.table, rename.to] as const,
          })),
        ],
      }),
    );
    if (!Array.isArray(statements) || statements.some((statement) => typeof statement !== "string"))
      throw refusal("kit-result");
    if (statements.length === 0) throw refusal("kit-result");
    return (statements as readonly string[])
      .map(kitStatement)
      .filter((statement) => statement !== undefined)
      .join("\n");
  });
}
