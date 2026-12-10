import type { Table } from "drizzle-orm";

/** Serialized declaration data carried by the emitted standalone schema. */
type JsonValue =
  | null
  | boolean
  | number
  | string
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };
type FieldType =
  | { readonly kind: "string" | "number" | "boolean" | "date" | "json" | "blob" }
  | { readonly kind: "enum" | "enum-set"; readonly values: readonly string[] }
  | { readonly kind: "reference"; readonly entity: string };
type AccessRole = { readonly role: string | readonly string[] };
type AccessRule =
  | "public"
  | "authenticated"
  | "none"
  | "owner"
  | AccessRole
  | { readonly field: string; readonly equals: JsonValue }
  | { readonly path: string; readonly contains: string }
  | { readonly any: readonly AccessRule[] }
  | { readonly all: readonly AccessRule[] };
type AccessFieldRule =
  | "authenticated"
  | "none"
  | AccessRole
  | { readonly any: readonly AccessFieldRule[] }
  | { readonly all: readonly AccessFieldRule[] };
interface CollectionAccess {
  readonly read?: AccessRule;
  readonly create?: AccessRule;
  readonly update?: AccessRule;
  readonly remove?: AccessRule;
  readonly write?: AccessRule;
  readonly ownerField?: string;
  readonly fields?: Readonly<
    Record<
      string,
      {
        readonly create?: AccessFieldRule;
        readonly update?: AccessFieldRule;
        readonly write?: AccessFieldRule;
      }
    >
  >;
}
interface StandaloneEntity {
  readonly stmt: "entity";
  readonly name: string;
  readonly fields: Readonly<
    Record<
      string,
      {
        readonly type: FieldType;
        readonly optional?: true;
        readonly default?: JsonValue;
        readonly unique?: true;
      }
    >
  >;
  readonly title?: string;
  readonly access?: CollectionAccess;
}
interface StandaloneCollection {
  readonly key: string;
  readonly entity: string;
  readonly physicalTable: string;
  readonly idField?: string;
  readonly fields: Readonly<
    Record<
      string,
      {
        readonly physicalName: string;
        readonly kind:
          | "text"
          | "number"
          | "boolean"
          | "date"
          | "json"
          | "blob"
          | "enum"
          | "enum-set"
          | "reference"
          | "uuid";
        readonly required?: boolean;
        readonly default?: unknown;
        readonly enumValues?: readonly string[];
      }
    >
  >;
  readonly relations: Readonly<
    Record<
      string,
      {
        readonly target: string;
        readonly sourceField: string;
        readonly targetField: string;
        readonly cardinality: "one" | "many";
      }
    >
  >;
  readonly title?: string;
  readonly access?: CollectionAccess;
}

/** Public, source-independent metadata for an explicitly connected exported database. */
export interface StandaloneCollectionSchema {
  readonly collectionSchema: {
    readonly generation: string;
    readonly collections: Readonly<Record<string, StandaloneCollection>>;
  };
  readonly entities: readonly StandaloneEntity[];
  readonly tables: Readonly<Record<string, Table>>;
}

/**
 * Save-at-end's guard table (`standalone-save-at-end.ts`): a row inserted into a column fails that
 * column's named check, which fails the whole commit. An exported SQLite app's schema declares it
 * (`emitSqliteCollectionSchemaModule`), so `drizzle-kit` keeps it; a Node app never writes it.
 */
export const WRITE_GUARD = Object.freeze({
  table: "karst_write_guard",
  /** An `update` or `remove` target gone, or no longer matching its `where`. */
  stale: Object.freeze({ column: "stale", check: "karst_write_target_stale" }),
  /** A written row failing an access rule only the database can decide. */
  denied: Object.freeze({ column: "denied", check: "karst_access_rule_denied" }),
});
