import { KARST_TABLES } from "@karst/db/shape";
import { getTableConfig } from "drizzle-orm/pg-core";

const quote = (identifier: string): string =>
  `"${identifier.replaceAll('"', '""')}"`;

function canonicalTableConfig(
  table: unknown,
): ReturnType<typeof getTableConfig> {
  return getTableConfig(
    table as unknown as Parameters<typeof getTableConfig>[0],
  );
}

function qualifiedTableName(
  config: ReturnType<typeof getTableConfig>,
): string {
  return config.schema === undefined
    ? quote(config.name)
    : `${quote(config.schema)}.${quote(config.name)}`;
}

function renderTable(table: unknown): string {
  const config = canonicalTableConfig(table);
  const columns = config.columns.map((column) =>
    `${quote(column.name)} ${column.getSQLType()}${column.notNull ? " not null" : ""}`
  );
  const primaryKeys = config.primaryKeys.map((key) =>
    `constraint ${quote(key.getName())} primary key (${key.columns
      .map((column) => quote(column.name))
      .join(", ")})`
  );
  return `create table if not exists ${qualifiedTableName(config)} (\n  ${[
    ...columns,
    ...primaryKeys,
  ].join(",\n  ")}\n);`;
}

function renderIndexes(table: unknown): readonly string[] {
  const config = canonicalTableConfig(table);
  return config.indexes.map((tableIndex) => {
    const { name, columns, unique } = tableIndex.config;
    if (
      name === undefined ||
      columns.some((column) => typeof (column as { name?: unknown }).name !== "string")
    ) {
      throw new Error("change-journal test schema contains an unsupported canonical index");
    }
    return `create ${unique ? "unique " : ""}index if not exists ${quote(name)} on ${
      qualifiedTableName(config)
    } (${columns
      .map((column) => quote((column as { name: string }).name))
      .join(", ")});`;
  });
}

const journalTables = [
  KARST_TABLES.changeStreamHeads,
  KARST_TABLES.changeFacts,
] as const;

export function renderCanonicalTestDdl(tables: readonly unknown[]): string {
  const schemas = [...new Set(tables.map((table) => canonicalTableConfig(table).schema))]
    .filter((schema): schema is string => schema !== undefined);
  return [
    ...schemas.map((schema) => `create schema if not exists ${quote(schema)};`),
    ...tables.map(renderTable),
    ...tables.flatMap(renderIndexes),
  ].join("\n");
}

export interface CanonicalTestTableSql {
  readonly table: string;
  readonly columns: Readonly<Record<string, string>>;
}

function canonicalTestTableSql(table: unknown): CanonicalTestTableSql {
  const config = canonicalTableConfig(table);
  return Object.freeze({
    table: qualifiedTableName(config),
    columns: Object.freeze(Object.fromEntries(
      config.columns.map((column) => [column.name, quote(column.name)]),
    )),
  });
}

/**
 * Test-only empty-database realization of the canonical Drizzle journal tables.
 * Production bootstrap is owned elsewhere; journal tests must not create a
 * second handwritten table/column/constraint mapping while that cut is pending.
 */
export const CHANGE_JOURNAL_TEST_DDL = renderCanonicalTestDdl(journalTables);

export const SHAPE_REGISTRY_TEST_DDL = renderCanonicalTestDdl([
  KARST_TABLES.shapeRegistry,
]);

export const CHANGE_STREAM_HEADS_TEST_SQL = canonicalTestTableSql(
  KARST_TABLES.changeStreamHeads,
);
export const CHANGE_FACTS_TEST_SQL = canonicalTestTableSql(
  KARST_TABLES.changeFacts,
);
export const SHAPE_REGISTRY_TEST_SQL = canonicalTestTableSql(
  KARST_TABLES.shapeRegistry,
);
