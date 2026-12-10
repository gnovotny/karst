import type { AnyRelations, Column, DrizzleEntityClass, SQL, Table } from "drizzle-orm";

/** Runs one read and answers positional rows, in select-list order. */
export type CollectionRowSource = (
  sql: string,
  params: readonly unknown[],
) => Promise<readonly unknown[]>;

export type CollectionRows = readonly Record<string, unknown>[];

/** The builder surface collection reads use, which every Drizzle dialect implements. */
export interface CollectionSelect extends PromiseLike<CollectionRows> {
  from(table: Table): CollectionSelect;
  where(condition: SQL | undefined): CollectionSelect;
  groupBy(...columns: readonly Column[]): CollectionSelect;
  orderBy(...order: readonly SQL[]): CollectionSelect;
  limit(limit: number): CollectionSelect;
}

export interface CollectionRelationalQuery {
  findMany(config: unknown): PromiseLike<Record<string, unknown>[]>;
  findFirst(config: unknown): PromiseLike<Record<string, unknown> | undefined>;
}

export interface CollectionReader {
  select(selection: Readonly<Record<string, Column | SQL>>): CollectionSelect;
  readonly query: Readonly<Record<string, CollectionRelationalQuery>>;
}

/**
 * The engine-specific part of collection reads. `collection-runtime.ts` imports no Drizzle dialect,
 * so an isolate loads the one its binding installs.
 */
export interface CollectionDialect {
  /** The engine whose SQL this dialect writes. The host refuses a read from another engine's. */
  readonly engine: "postgres" | "sqlite";
  /**
   * This engine's tables, built from the facts, with no constraints. A Worker takes SQLite's for
   * every schema; on Postgres boot and saved schema revisions take the generated schema module's
   * tables and only a provisional update's schema takes these.
   */
  readonly tablesOf: (schema: {
    readonly collections: Readonly<
      Record<
        string,
        {
          readonly physicalTable: string;
          readonly fields: Readonly<
            Record<
              string,
              {
                readonly physicalName: string;
                readonly kind: string;
                readonly enumValues?: readonly string[];
              }
            >
          >;
        }
      >
    >;
  }) => Readonly<Record<string, Table>>;
  /** The drizzle namespaces this dialect adds to its isolate, for the isolate to freeze. */
  readonly drizzleNamespaces?: readonly Readonly<Record<string, unknown>>[];
  /** The class every table of this engine is an instance of. */
  readonly Table: DrizzleEntityClass<Table>;
  alias(table: Table, name: string): Table;
  getTableConfig(table: Table): { readonly schema?: string | undefined; readonly name: string };
  /** A reader over `rows` that decodes with {@link CollectionDialect.codecs}. */
  reader(rows: CollectionRowSource, relations: AnyRelations): CollectionReader;
  /** The value codecs a reader decodes and binds with. */
  readonly codecs: Readonly<Record<string, unknown>>;
  /** A row count that reads back as a JavaScript number. */
  count(): SQL;
  /** `column` matches an escaped pattern, ignoring case; `\` escapes. */
  contains(column: SQL, pattern: string): SQL;
  /** `column` matches an authored pattern, ignoring case. */
  like(column: SQL, pattern: unknown): SQL;
  /**
   * `column`, a JSON array of strings, holds at least one of `values` (non-empty): SQL TRUE or
   * FALSE, FALSE for a null column.
   */
  includesAny(column: SQL, values: readonly string[]): SQL;
  /** One sort term. A null sorts last ascending and first descending, on every engine. */
  order(value: Column | SQL, direction: "asc" | "desc"): SQL;
  /** The limit an unbounded read sends with an offset; undefined when an offset can stand alone. */
  readonly unbounded: number | undefined;
}
