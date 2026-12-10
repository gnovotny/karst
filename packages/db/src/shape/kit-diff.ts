// drizzle-kit/api-postgres is not covered by Drizzle's documentation. This module relies on
// the exact pinned 1.0.0-rc.5 surface: generateDrizzleJson, generateMigration, and the
// snapshot's `ddl` entity list.
import { generateDrizzleJson, generateMigration } from "drizzle-kit/api-postgres";

import type { AnyPgTable } from "drizzle-orm/pg-core";

import {
  drizzleKitSchemaIdentifierKey,
  drizzleKitSchemaIdentifiers,
  drizzleKitSchemaTables,
  drizzleKitTableIdentifiers,
  drizzleKitTables,
  projectShape,
  quotePgIdentifier,
  KARST_TABLES,
  type DrizzleKitIdentifierAlias,
  type DrizzleKitIdentifierRole,
  type DrizzleKitSchemaIdentifier,
  type ShapeProjection,
} from "./projection";
import {
  approvedPhysicalChanges,
  assertNormalizedProjection,
  kitCall,
  physicalSignature,
  refusal,
  refusingUnexpected,
  type ApprovedKitDiffInput,
} from "./kit-plan";

export type { ApprovedKitDiffInput, ApprovedKitPhysicalHint } from "./kit-plan";

type KitSnapshot = Awaited<ReturnType<typeof generateDrizzleJson>>;

/**
 * Kit 1.0.0-rc.5 emits column renames after CREATE TABLE and foreign-key drops and before
 * every other statement an approved diff can contain.
 */
const KIT_BEFORE_RENAME = /^(?:CREATE TABLE |ALTER TABLE "[^"]*" DROP CONSTRAINT "[^"]*";$)/;

function assignKitAliases(identifiers: readonly DrizzleKitSchemaIdentifier[]): {
  readonly aliasByIdentifier: ReadonlyMap<string, string>;
  readonly originalByAlias: ReadonlyMap<string, string>;
} {
  const all = new Map<string, DrizzleKitSchemaIdentifier>();
  for (const identifier of identifiers) {
    all.set(drizzleKitSchemaIdentifierKey(identifier), identifier);
  }
  const ordered = [...all].sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  const aliasByIdentifier = new Map<string, string>();
  const originalByAlias = new Map<string, string>();
  for (let index = 0; index < ordered.length; index++) {
    const [key, identifier] = ordered[index]!;
    const suffix = index.toString(36).padStart(8, "0");
    if (suffix.length !== 8) throw refusal("projection-not-normalized");
    const alias = `__karst_kit_${suffix}`;
    aliasByIdentifier.set(key, alias);
    originalByAlias.set(alias, identifier.name);
  }
  return { aliasByIdentifier, originalByAlias };
}

interface KitIdentifierCorrespondence {
  readonly before: readonly DrizzleKitIdentifierAlias[];
  readonly after: readonly DrizzleKitIdentifierAlias[];
  readonly aliasByIdentifier: ReadonlyMap<string, string>;
  readonly originalByAlias: ReadonlyMap<string, string>;
}

/**
 * A renamed table, column, or name derived from them carries its new alias on the before
 * side too, so Kit sees it unchanged and Karst states the rename itself.
 */
function kitIdentifierCorrespondence(
  before: ShapeProjection,
  after: ShapeProjection,
  renamedTo: ReadonlyMap<string, string>,
): KitIdentifierCorrespondence {
  const beforeIdentifiers = drizzleKitSchemaIdentifiers(before);
  const afterIdentifiers = drizzleKitSchemaIdentifiers(after);
  const { aliasByIdentifier, originalByAlias } = assignKitAliases([
    ...beforeIdentifiers,
    ...afterIdentifiers,
  ]);
  const aliasesFor = (
    identifiers: readonly DrizzleKitSchemaIdentifier[],
    renamed: ReadonlyMap<string, string>,
  ): readonly DrizzleKitIdentifierAlias[] =>
    Object.freeze(
      identifiers.map((identifier) => {
        const key = drizzleKitSchemaIdentifierKey(identifier);
        const alias = aliasByIdentifier.get(renamed.get(key) ?? key);
        if (alias === undefined) throw refusal("projection-not-normalized");
        return Object.freeze({ ...identifier, alias });
      }),
    );
  return Object.freeze({
    before: aliasesFor(beforeIdentifiers, renamedTo),
    after: aliasesFor(afterIdentifiers, new Map()),
    aliasByIdentifier,
    originalByAlias,
  });
}

function aliasFor(
  correspondence: KitIdentifierCorrespondence,
  role: DrizzleKitIdentifierRole,
  table: string,
  name: string,
): string {
  const alias = correspondence.aliasByIdentifier.get(
    drizzleKitSchemaIdentifierKey({ role, table, name }),
  );
  if (alias === undefined) throw refusal("projection-not-normalized");
  return alias;
}

function kitImports(tables: readonly AnyPgTable[]): Record<string, AnyPgTable> {
  return Object.fromEntries(tables.map((table, index) => [`table${index}`, table]));
}

/**
 * generateDrizzleJson exits the process on a schema error. Its inputs here cannot raise one:
 * every table, column, index, and constraint name is a distinct alias, and every index is
 * named over plain columns, which drizzleKitSchemaTables and drizzleKitTables enforce.
 */
async function kitSnapshot(tables: readonly AnyPgTable[]): Promise<KitSnapshot> {
  const snapshot = await kitCall(() => generateDrizzleJson(kitImports(tables)));
  if (!Array.isArray(snapshot.ddl)) throw refusal("kit-result");
  return snapshot;
}

async function kitMigration(
  previous: KitSnapshot,
  current: KitSnapshot,
): Promise<readonly string[]> {
  const statements: unknown = await kitCall(() => generateMigration(previous, current));
  if (!Array.isArray(statements) || statements.some((statement) => typeof statement !== "string"))
    throw refusal("kit-result");
  return statements as readonly string[];
}

/** Remove exactly the named index entities from Kit's snapshot of the before tables. */
function withoutIndexes(
  snapshot: KitSnapshot,
  indexes: readonly { readonly table: string; readonly name: string }[],
): KitSnapshot {
  const removed = new Set(indexes.map(({ table, name }) => `${table}\u0000${name}`));
  const ddl = snapshot.ddl.filter((entity) => {
    const fields = entity as {
      readonly entityType?: unknown;
      readonly schema?: unknown;
      readonly table?: unknown;
      readonly name?: unknown;
    };
    return !(
      fields.entityType === "indexes" &&
      fields.schema === "public" &&
      removed.has(`${String(fields.table)}\u0000${String(fields.name)}`)
    );
  });
  if (snapshot.ddl.length - ddl.length !== removed.size) throw refusal("kit-result");
  return { ...snapshot, ddl };
}

function normalizeSql(sql: string): string {
  if (sql.includes("\u0000")) throw refusal("malformed-sql");
  return sql
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.trimEnd())
    .join("\n")
    .trim();
}

function restoreKitIdentifiers(sql: string, correspondence: KitIdentifierCorrespondence): string {
  let output = "";
  for (let index = 0; index < sql.length;) {
    const current = sql[index]!;
    if (current === "'") {
      const start = index;
      index += 1;
      let closed = false;
      while (index < sql.length) {
        if (sql[index] !== "'") {
          index += 1;
          continue;
        }
        if (sql[index + 1] === "'") {
          index += 2;
          continue;
        }
        index += 1;
        closed = true;
        break;
      }
      if (!closed) throw refusal("malformed-sql");
      output += sql.slice(start, index);
      continue;
    }
    if (current !== '"') {
      const identifier = /^[A-Za-z_][A-Za-z0-9_$]*/.exec(sql.slice(index))?.[0];
      if (identifier !== undefined) {
        if (/^__karst_kit_[0-9a-z]{8}$/.test(identifier)) {
          throw refusal("malformed-sql");
        }
        output += identifier;
        index += identifier.length;
      } else {
        output += current;
        index += 1;
      }
      continue;
    }
    let decoded = "";
    let cursor = index + 1;
    let closed = false;
    while (cursor < sql.length) {
      const char = sql[cursor]!;
      if (char !== '"') {
        decoded += char;
        cursor += 1;
        continue;
      }
      if (sql[cursor + 1] === '"') {
        decoded += '"';
        cursor += 2;
        continue;
      }
      cursor += 1;
      closed = true;
      break;
    }
    if (!closed) throw refusal("malformed-sql");
    const original = correspondence.originalByAlias.get(decoded);
    if (original !== undefined) {
      output += quotePgIdentifier(original);
    } else if (decoded === "public" || decoded === "karst") {
      output += quotePgIdentifier(decoded);
    } else {
      const restored = decoded.replace(/__karst_kit_[0-9a-z]{8}/g, (alias) => {
        const name = correspondence.originalByAlias.get(alias);
        if (name === undefined) throw refusal("malformed-sql");
        return name;
      });
      if (restored === decoded || restored.includes("__karst_kit_")) {
        throw refusal("malformed-sql");
      }
      output += quotePgIdentifier(restored);
    }
    index = cursor;
  }
  return output;
}

function restoredSql(
  statements: readonly string[],
  correspondence: KitIdentifierCorrespondence,
): string {
  const sql = restoreKitIdentifiers(normalizeSql(statements.join("\n")), correspondence);
  if (sql.length === 0) throw refusal("malformed-sql");
  return sql;
}

/** Kit-backed SQL that creates one approved projection from an empty database. */
export function renderApprovedKitBootstrap(projection: ShapeProjection): Promise<string> {
  return renderApprovedKitDiff({
    before: projectShape([]),
    after: projection,
    hints: [],
  });
}

/** Kit-backed SQL that creates the supplied Drizzle tables from an empty catalog. */
export async function renderApprovedKitTablesBootstrap(
  tables: readonly AnyPgTable[],
): Promise<string> {
  if (tables.length === 0) return "";
  return refusingUnexpected(async () => {
    const correspondence = tableIdentifierCorrespondence(tables);
    const statements = await kitMigration(
      await kitSnapshot([]),
      await kitSnapshot(drizzleKitTables(tables, correspondence.after)),
    );
    if (statements.length === 0) throw refusal("kit-result");
    return restoredSql(statements, correspondence);
  });
}

function tableIdentifierCorrespondence(tables: readonly AnyPgTable[]): KitIdentifierCorrespondence {
  const identifiers = drizzleKitTableIdentifiers(tables);
  const { aliasByIdentifier, originalByAlias } = assignKitAliases(identifiers);
  const aliases = Object.freeze(
    identifiers.map((identifier) => {
      const alias = aliasByIdentifier.get(drizzleKitSchemaIdentifierKey(identifier));
      if (alias === undefined) throw refusal("projection-not-normalized");
      return Object.freeze({ ...identifier, alias });
    }),
  );
  return Object.freeze({
    before: aliases,
    after: aliases,
    aliasByIdentifier,
    originalByAlias,
  });
}

/** Kit-backed SQL that creates the canonical Karst control-plane tables. */
export function renderApprovedKitControlPlaneBootstrap(): Promise<string> {
  return renderApprovedKitTablesBootstrap(
    Object.values(KARST_TABLES).map((table) => table as unknown as AnyPgTable),
  );
}

/** Render SQL only between two adjacent physical targets already approved by Karst. */
export async function renderApprovedKitDiff(input: ApprovedKitDiffInput): Promise<string> {
  assertNormalizedProjection(input.before);
  assertNormalizedProjection(input.after);
  const identical = physicalSignature(input.before) === physicalSignature(input.after);
  return refusingUnexpected(async () => {
    const changes = approvedPhysicalChanges(input);
    const correspondence = kitIdentifierCorrespondence(
      input.before,
      input.after,
      changes.correspondence,
    );
    const previous = await kitSnapshot(drizzleKitSchemaTables(input.before, correspondence.before));
    const current = await kitSnapshot(drizzleKitSchemaTables(input.after, correspondence.after));
    // A reference index that changes kind is a drop and a create of indexes in one table.
    // Diffing that table's index drops on their own first leaves Kit nothing to pair.
    let replaced: readonly string[] = [];
    let base = previous;
    if (changes.droppedIndexes.length > 0) {
      base = withoutIndexes(
        previous,
        changes.droppedIndexes.map(({ table, name }) => ({
          table: aliasFor(
            correspondence,
            "table",
            changes.tableMap.get(table) ?? table,
            changes.tableMap.get(table) ?? table,
          ),
          name: aliasFor(correspondence, "index", table, name),
        })),
      );
      replaced = await kitMigration(previous, base);
      if (
        replaced.length !== changes.droppedIndexes.length ||
        replaced.some((statement) => !statement.startsWith("DROP INDEX "))
      )
        throw refusal("kit-result");
    }
    const rest = await kitMigration(base, current);
    const quoted = (role: DrizzleKitIdentifierRole, table: string, name: string): string =>
      quotePgIdentifier(aliasFor(correspondence, role, table, name));
    const tableRenames = changes.tableRenames.map(
      (rename) =>
        `ALTER TABLE ${quoted("table", rename.from, rename.from)} RENAME TO ${quoted("table", rename.to, rename.to)};`,
    );
    const renames = changes.renames.map((rename) => {
      const beforeTable =
        [...changes.tableMap].find(([, to]) => to === rename.table)?.[0] ?? rename.table;
      return `ALTER TABLE ${quoted("table", rename.table, rename.table)} RENAME COLUMN ${quoted(
        "column",
        beforeTable,
        rename.from,
      )} TO ${quoted("column", rename.table, rename.to)};`;
    });
    // Renaming a table or column leaves the names derived from it; Postgres renames a
    // primary key or unique constraint with its index.
    const derived = changes.derived.map((rename) =>
      rename.role === "index"
        ? `ALTER INDEX ${quoted("index", rename.before.table, rename.before.name)} RENAME TO ${quoted(
            "index",
            rename.after.table,
            rename.after.name,
          )};`
        : `ALTER TABLE ${quoted("table", rename.after.table, rename.after.table)} RENAME CONSTRAINT ${quoted(
            "constraint",
            rename.before.table,
            rename.before.name,
          )} TO ${quoted("constraint", rename.after.table, rename.after.name)};`,
    );
    // Restore Kit's single-diff order: CREATE TABLE and foreign-key drops, renames, the
    // replaced index drops, then the rest. Table renames come first: Kit's statements
    // name every renamed table by its new name.
    let leading = 0;
    while (leading < rest.length && KIT_BEFORE_RENAME.test(rest[leading]!)) leading += 1;
    const statements = [
      ...tableRenames,
      ...rest.slice(0, leading),
      ...renames,
      ...derived,
      ...replaced,
      ...rest.slice(leading),
    ];
    // Kit's own statements describe everything but the renames Karst states itself.
    const kitChanges =
      physicalSignature(
        input.before,
        changes.renames,
        (table) => changes.tableMap.get(table) ?? table,
      ) !== physicalSignature(input.after);
    if (replaced.length + rest.length > 0 !== kitChanges) throw refusal("kit-result");
    if ((statements.length === 0) !== identical) throw refusal("kit-result");
    return identical ? "" : restoredSql(statements, correspondence);
  });
}
