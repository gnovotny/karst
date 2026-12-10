import { asc, desc, sql, type Table } from "drizzle-orm";
import {
  alias,
  boolean,
  doublePrecision,
  getTableConfig,
  jsonb,
  PgTable,
  pgTable,
  text,
  timestamp,
  uuid,
  type AnyPgColumnBuilder,
} from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";

import type { CollectionDialect, CollectionReader } from "./collection-dialect";

const toDate = (value: unknown) => (value instanceof Date ? value : new Date(value as string));
// Generated columns (packages/db/src/shape/collection-schema-source.ts:66-79) need two codecs: timestamptz
// decodes top-level and inside relation JSON; jsonb parameters bind as JSON text.
const READ_CODECS = Object.freeze({
  timestamptz: Object.freeze({ normalize: toDate, normalizeInJson: toDate }),
  jsonb: Object.freeze({ normalizeParam: (value: unknown) => JSON.stringify(value) }),
});

/**
 * The column builder `emitCollectionSchemaModule` (`shape/collection-schema-source.ts`, `columnSource`)
 * emits for a field fact's kind, `id` not null as there.
 */
function columnBuilder(
  kind: string,
  name: string,
  enumValues: readonly string[] | undefined,
): AnyPgColumnBuilder {
  switch (kind) {
    case "uuid":
      return uuid(name).notNull();
    case "reference":
      return uuid(name);
    case "text":
      return text(name);
    case "enum":
      return enumValues === undefined
        ? text(name)
        : text(name, { enum: enumValues as [string, ...string[]] });
    case "number":
      return doublePrecision(name);
    case "boolean":
      return boolean(name);
    case "date":
      return timestamp(name, { withTimezone: true });
    case "json":
    case "blob":
    case "enum-set":
      return jsonb(name);
  }
  throw new TypeError(`collection column ${name} has no PostgreSQL type for kind ${kind}`);
}

const bareTableName = (physical: string): string =>
  physical.includes(".") ? physical.slice(physical.indexOf(".") + 1) : physical;

export const collectionDialect: CollectionDialect = Object.freeze({
  engine: "postgres",
  // Read only for a provisional update's schema: boot and saved schema revisions take the
  // generated module's tables.
  tablesOf: (schema) =>
    Object.freeze(
      Object.fromEntries(
        Object.entries(schema.collections).map(([key, collection]) => [
          key,
          pgTable(
            bareTableName(collection.physicalTable),
            Object.fromEntries(
              Object.entries(collection.fields).map(([name, field]) => [
                name,
                columnBuilder(field.kind, field.physicalName, field.enumValues),
              ]),
            ),
          ) as unknown as Table,
        ]),
      ),
    ),
  Table: PgTable as unknown as CollectionDialect["Table"],
  alias: (table: Table, name: string) => alias(table as PgTable, name) as unknown as Table,
  getTableConfig: (table: Table) => getTableConfig(table as PgTable),
  // Drizzle maps rows by position, so object rows would read as undefined fields.
  reader: (rows, relations) =>
    drizzle(
      async (text, params, method) => {
        if (method !== "all") throw new Error("collection reads require positional rows");
        return { rows: (await rows(text, params)) as unknown[] };
      },
      { relations, codecs: READ_CODECS },
    ) as unknown as CollectionReader,
  codecs: READ_CODECS,
  count: () => sql`count(*)::integer`,
  contains: (column, pattern) => sql`${column} ilike ${pattern} escape '\\'`,
  like: (column, pattern) => sql`${column} ilike ${pattern}`,
  // `?|` is true when a top-level array element is one of the texts; a null column is null.
  includesAny: (column, values) =>
    sql`coalesce(${column} ?| array[${sql.join(
      values.map((value) => sql`${value}`),
      sql`, `,
    )}]::text[], false)`,
  // PostgreSQL already sorts nulls last ascending and first descending.
  order: (value, direction) => (direction === "asc" ? asc(value) : desc(value)),
  unbounded: undefined,
} satisfies CollectionDialect);
