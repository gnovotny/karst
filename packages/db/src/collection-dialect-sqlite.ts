import { canonicalJsonText } from "@karst/crypto/canonical-json";
import { asc, desc, sql, type SQL, type Table } from "drizzle-orm";
import { nodeSQLiteCodecs } from "drizzle-orm/node-sqlite/codecs";
import * as sqliteCore from "drizzle-orm/sqlite-core";
import {
  alias,
  customType,
  foreignKey,
  getTableConfig,
  index,
  integer,
  primaryKey,
  SQLiteTable,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteColumn,
  type AnySQLiteTable,
  type SQLiteColumnBuilder,
  type SQLiteTableExtraConfigValue,
} from "drizzle-orm/sqlite-core";
import * as sqliteProxy from "drizzle-orm/sqlite-proxy";

import type { CollectionDialect, CollectionReader } from "./collection-dialect";
import type { ShapeProjection } from "./shape/projection";

/**
 * What Postgres refuses in the database: a lone trailing escape in a `like`, and a malformed uuid in
 * authored Drizzle (the collection operations never bind one). SQLite would answer no match, and a
 * Worker cannot raise KST_DATABASE_EXECUTION_FAILED itself. So the value becomes a call of a function no connection
 * registers: the statement fails to prepare on the host whatever the rows hold, errcode 1, and the
 * author gets the failed statement Postgres gives.
 */
const REFUSED_VALUE = sql`karst_refused_value()`;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** A uuid is lowercased text, so `validate`'s case-blind uuids compare as Postgres's do. */
const uuidColumn = customType<{ data: string; driverData: string }>({
  dataType: () => "text",
  toDriver(value) {
    if (typeof value !== "string" || !UUID.test(value)) return REFUSED_VALUE as never;
    return value.toLowerCase();
  },
});

/** `mode: "json"` writes `JSON.stringify`, whose key order would make `equals` depend on it. */
const jsonColumn = customType<{ data: unknown; driverData: string }>({
  dataType: () => "text",
  toDriver: canonicalJsonText,
  fromDriver: (value) => JSON.parse(value) as unknown,
  // A text column reaches relation JSON as a string.
  fromJson: (value) => JSON.parse(value as string) as unknown,
});

/** SQLite renders a real in JSON with 15 significant digits, which would change the value. */
const numberColumn = customType<{ data: number; driverData: number }>({
  dataType: () => "real",
  forJsonSelect: (name, helpers) =>
    helpers`case when ${name} is null then null else printf('%!.17g', ${name}) end`,
  fromJson: (value) => Number(value),
});

type ColumnKind =
  | "uuid"
  | "reference"
  | "text"
  | "enum"
  | "number"
  | "boolean"
  | "date"
  | "json"
  | "blob"
  | "enum-set";

function columnBuilder(kind: string, name: string): SQLiteColumnBuilder {
  switch (kind as ColumnKind) {
    case "uuid":
    case "reference":
      return uuidColumn(name);
    case "text":
    case "enum":
      return text(name);
    case "number":
      return numberColumn(name);
    case "boolean":
      return integer(name, { mode: "boolean" });
    case "date":
      return integer(name, { mode: "timestamp_ms" });
    case "json":
    case "blob":
    case "enum-set":
      return jsonColumn(name);
  }
  throw new TypeError(`collection column ${name} has no SQLite type for kind ${kind}`);
}

const bareTableName = (physical: string): string =>
  physical.includes(".") ? physical.slice(physical.indexOf(".") + 1) : physical;

/** What a Worker needs to read: its tables by collection, with no constraints. */
const tablesOf: NonNullable<CollectionDialect["tablesOf"]> = (schema) =>
  Object.freeze(
    Object.fromEntries(
      Object.entries(schema.collections).map(([key, collection]) => [
        key,
        sqliteTable(
          bareTableName(collection.physicalTable),
          Object.fromEntries(
            Object.entries(collection.fields).map(([name, field]) => [
              name,
              columnBuilder(field.kind, field.physicalName),
            ]),
          ),
        ) as unknown as Table,
      ]),
    ),
  );

const VIEW_COLUMN_KIND: Readonly<Record<string, ColumnKind>> = Object.freeze({
  synthetic: "uuid",
  string: "text",
});

/**
 * A projection's tables on SQLite by entity, with its roster's keys, unique indexes and foreign
 * keys. Constraints reach their target tables only once every table exists. Keys and foreign keys
 * are unnamed: SQLite reports no constraint names, and Kit rebuilds a table whose constraint name
 * changes, where a rename could stay an `ALTER`.
 */
export function sqliteTablesOf(
  projection: ShapeProjection,
): Readonly<Record<string, AnySQLiteTable>> {
  const tables: Record<string, AnySQLiteTable> = Object.create(null);
  for (const view of projection.entities) {
    const columns = Object.fromEntries(
      view.columns.map((column) => {
        const builder = columnBuilder(VIEW_COLUMN_KIND[column.kind] ?? column.kind, column.name);
        return [
          column.name,
          column.physicalNullable
            ? builder
            : (builder as unknown as { notNull(): SQLiteColumnBuilder }).notNull(),
        ];
      }),
    );
    tables[view.entity] = sqliteTable(view.table, columns, (table) => {
      const own = (field: string) => table[field] as AnySQLiteColumn;
      return projection.constraints
        .filter((row) => row.entity === view.entity)
        .flatMap((row): SQLiteTableExtraConfigValue[] => {
          if (row.kind === "primary-key") {
            return [primaryKey({ columns: [own(row.field)] })];
          }
          if (row.kind === "unique") return [uniqueIndex(row.name).on(own(row.field))];
          const target = tables[row.targetEntity!];
          if (target === undefined) {
            throw new TypeError(`${row.entity}.${row.field} has no table for its target`);
          }
          const reference = projection.references.find(({ name }) => name === row.name)!;
          const column = own(row.field);
          return [
            foreignKey({
              columns: [column],
              foreignColumns: [(target as unknown as Record<string, AnySQLiteColumn>).id!],
            }).onDelete("restrict"),
            // A unique reference is served by its unique index.
            ...(view.columns.find(({ name }) => name === row.field)!.unique
              ? []
              : [index(reference.indexName).on(column)]),
          ];
        });
    }) as unknown as AnySQLiteTable;
  }
  for (const table of Object.values(tables)) getTableConfig(table);
  return Object.freeze({ ...tables });
}

const likeCondition = (column: SQL, pattern: unknown): SQL => {
  // This refuses every pattern ending in a lone escape, where SQLite would answer no match. Postgres
  // refuses one only when a row reaches the escape, so it can answer no rows where this refuses.
  const endsInEscape = typeof pattern === "string" && /(?:^|[^\\])(?:\\\\)*\\$/u.test(pattern);
  return sql`${column} like ${endsInEscape ? REFUSED_VALUE : pattern} escape '\\'`;
};

export const collectionDialect: CollectionDialect = Object.freeze({
  engine: "sqlite",
  tablesOf,
  drizzleNamespaces: Object.freeze([sqliteCore, sqliteProxy]),
  Table: SQLiteTable as unknown as CollectionDialect["Table"],
  alias: (table: Table, name: string) => alias(table as AnySQLiteTable, name) as unknown as Table,
  getTableConfig: (table: Table) => getTableConfig(table as AnySQLiteTable),
  reader: (rows, relations) => {
    // Every read is array mode: `select` and the relational builder map rows by position.
    const all = async (text: string, params: unknown[]): Promise<never[]> =>
      (await rows(text, params)) as never[];
    return sqliteProxy.drizzle(
      {
        all,
        get: async (text, params) => (await all(text, params))[0] as never,
        run: () => {
          throw new Error("a collection reader runs no write");
        },
      },
      { relations, codecs: nodeSQLiteCodecs },
    ) as unknown as CollectionReader;
  },
  codecs: nodeSQLiteCodecs,
  count: () => sql`count(*)`,
  contains: (column, pattern) => likeCondition(column, pattern),
  // ASCII case folding is SQLite's `like`, and the ruled limit of this engine.
  like: likeCondition,
  // `json_each` of a null column has no rows.
  includesAny: (column, values) =>
    sql`exists (select 1 from json_each(${column}) as karst_set where karst_set.value in (${sql.join(
      values.map((value) => sql`${value}`),
      sql`, `,
    )}))`,
  // Spelled out because SQLite otherwise sorts nulls first ascending and last descending.
  order: (value, direction) =>
    direction === "asc" ? sql`${asc(value)} nulls last` : sql`${desc(value)} nulls first`,
  unbounded: -1,
} satisfies CollectionDialect);
