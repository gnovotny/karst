import { sha256Hex } from "@karst/crypto";
import type { CollectionProjectionFacts } from "./collection-facts";
import { shapePlanErrorMetadata } from "./refusal";
import { WRITE_GUARD } from "../standalone-schema";
import {
  assertSqliteIdentifiers,
  isCanonicalShapeProjection,
  POSTGRES_IDENTIFIER_BYTES,
  type EntityProjectionView,
  type PhysicalColumnView,
  type ShapeProjection,
} from "./projection";

/**
 * How an exported app's schema declares a required field's column: `not-null` (a standard export)
 * or `nullable` (a `--karst-compatible` export), as Karst's own tables are, where collection
 * operations check required fields.
 */
export type RequiredColumns = "not-null" | "nullable";

export interface CollectionSchemaSourceOptions {
  readonly profile: "karst" | "standalone";
  /** `standalone` only; absent is `not-null`. */
  readonly requiredColumns?: RequiredColumns;
}

/** Metadata must not take the export identity of any authored collection, including `default`. */
export function collectionSchemaBindingExportName(collectionNames: readonly string[]): string {
  const names = new Set(collectionNames);
  const prefix = "__karstCollectionDatabase";
  let name = prefix;
  let suffix = 0;
  while (names.has(name)) name = `${prefix}${++suffix}`;
  return name;
}

function literalSource(value: unknown): string {
  return JSON.stringify(value, null, 2).replace(/^(\s*)"__proto__":/gm, '$1["__proto__"]:');
}

function schemaSourceError(reason: string): Error {
  return Object.assign(
    new Error(`KST_DATABASE_EXECUTION_FAILED: collection schema source refused (${reason})`),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      name: "ShapeProjectionError",
      fault: "system" as const,
      repair: {
        id: "report-system-fault" as const,
        params: { component: "collection-schema-source", phase: reason },
      },
    },
  );
}

/** The translator's view of the same collection facts; no database connection is involved. */
export function runtimeSchema(facts: CollectionProjectionFacts) {
  return {
    generation: facts.generation,
    collections: Object.fromEntries(
      Object.entries(facts.collections).map(([key, collection]) => [
        key,
        {
          key: collection.key,
          entity: collection.entity,
          physicalTable: collection.physicalTable,
          idField: collection.idField,
          fields: Object.fromEntries(
            Object.entries(collection.fields).map(([name, field]) => [
              name,
              {
                physicalName: field.physicalName,
                kind:
                  field.kind === "id"
                    ? "uuid"
                    : field.kind === "relationship-id"
                      ? "reference"
                      : field.kind,
                required: field.required,
                ...(field.default === undefined ? {} : { default: field.default }),
                ...(field.enumValues === undefined ? {} : { enumValues: field.enumValues }),
                ...(field.stampWhen === undefined ? {} : { stampWhen: field.stampWhen }),
              },
            ]),
          ),
          relations: Object.fromEntries(
            Object.entries(collection.relations).map(([name, relation]) => [
              name,
              {
                target: relation.target,
                sourceField: relation.sourceField,
                targetField: relation.targetField,
                cardinality: relation.cardinality,
              },
            ]),
          ),
          ...(collection.title === undefined ? {} : { title: collection.title }),
          ...(collection.access === undefined ? {} : { access: collection.access }),
        },
      ]),
    ),
  };
}

function columnSource(column: PhysicalColumnView): string {
  const name = JSON.stringify(column.name);
  switch (column.pgType) {
    case "uuid":
      return `__karstPg.uuid(${name})`;
    case "text":
      return `__karstPg.text(${name}${
        column.enumValues === undefined ? "" : `, { enum: ${JSON.stringify(column.enumValues)} }`
      })`;
    case "double precision":
      return `__karstPg.doublePrecision(${name})`;
    case "boolean":
      return `__karstPg.boolean(${name})`;
    case "timestamptz":
      return `__karstPg.timestamp(${name}, { withTimezone: true })`;
    case "jsonb":
      return `__karstPg.jsonb(${name})`;
    default:
      throw schemaSourceError(`unsupported-column-type:${column.pgType}`);
  }
}

/** Preserve the recognizable constraint prefix even for long PostgreSQL identifiers. */
function blobConstraintName(table: string, column: string): string {
  const name = `karst_blob_unavailable_${table}_${column}`;
  if (Buffer.byteLength(name, "utf8") <= POSTGRES_IDENTIFIER_BYTES) return name;
  const hash = sha256Hex(name).slice(0, 12);
  let prefix = "";
  for (const character of name) {
    if (Buffer.byteLength(prefix + character, "utf8") > POSTGRES_IDENTIFIER_BYTES - hash.length - 1)
      break;
    prefix += character;
  }
  return `${prefix}_${hash}`;
}

const MODULE_HEADER =
  "// Generated from collection declarations. Physical column names preserve declared renames.";

/** Tables are numbered by position, so a collection name never becomes a module binding. */
function tableBindings(projection: ShapeProjection): Map<string, string> {
  if (!isCanonicalShapeProjection(projection)) throw schemaSourceError("non-canonical-projection");
  return new Map(projection.entities.map((view, index) => [view.entity, `__karstTable${index}`]));
}

/** One table declaration and its export under the exact collection name. */
function tableLines(
  binding: string,
  entity: string,
  declaration: string,
  columns: readonly (readonly [name: string, source: string])[],
  extras: readonly string[],
  extraConfigType: string,
): string[] {
  // Computed properties preserve exact keys without object-literal prototype semantics.
  const lines = [
    `const ${binding} = ${declaration}, {`,
    ...columns.map(([name, source]) => `  [${JSON.stringify(name)}]: ${source},`),
  ];
  if (extras.length === 0) lines.push("});");
  else
    lines.push(
      `}, (self): ${extraConfigType}[] => [`,
      ...extras.map((extra) => `  ${extra},`),
      "]);",
    );
  lines.push(`export { ${binding} as ${JSON.stringify(entity)} };`, "");
  return lines;
}

/**
 * Exact collection names are table exports. Runtime metadata uses a collision-free name so
 * collections named `entities`, `tables` or `default` retain their authored identity.
 */
function bindingLines(projection: ShapeProjection, tables: ReadonlyMap<string, string>): string[] {
  return [
    "function __karstFreeze<T>(value: T): T {",
    '  if (value !== null && typeof value === "object") {',
    "    for (const member of Object.values(value)) __karstFreeze(member);",
    "    Object.freeze(value);",
    "  }",
    "  return value;",
    "}",
    "",
    `const __karstCollectionSchema = __karstFreeze(${literalSource(runtimeSchema(projection.collectionFacts))} as const);`,
    `const __karstEntities = __karstFreeze(${literalSource(Object.values(projection.validators))} as const);`,
    "const __karstTables = Object.freeze({",
    ...[...tables].map(([entity, table]) => `  [${JSON.stringify(entity)}]: ${table},`),
    "});",
    "",
    "const __karstBinding = Object.freeze({",
    "  collectionSchema: __karstCollectionSchema,",
    "  entities: __karstEntities,",
    "  tables: __karstTables,",
    "});",
    `export { __karstBinding as ${collectionSchemaBindingExportName([...tables.keys()])} };`,
    "",
  ];
}

/** The Postgres schema module: the Worker's tables (`karst`) or an exported app's (`standalone`). */
export function emitCollectionSchemaModule(
  projection: ShapeProjection,
  options: CollectionSchemaSourceOptions,
): string {
  const tables = tableBindings(projection);
  if (options.profile !== "karst" && options.profile !== "standalone")
    throw schemaSourceError("invalid-profile");
  const standalone = options.profile === "standalone";
  const lines = [
    MODULE_HEADER,
    'import * as __karstPg from "drizzle-orm/pg-core";',
    ...(standalone ? ['import { sql as __karstSql } from "drizzle-orm";'] : []),
    "",
  ];

  for (const view of projection.entities) {
    const columns: (readonly [string, string])[] = [];
    for (const column of view.columns) {
      let source = columnSource(column);
      if (
        !column.physicalNullable ||
        (standalone && options.requiredColumns !== "nullable" && !column.logicalOptional)
      )
        source += ".notNull()";
      if (standalone) {
        if (column.name === "id") source += ".defaultRandom()";
        else {
          const spec = projection.validators[view.entity]!.fields[column.name]!;
          // A multiple enum's column holds an array of its values for the app's own Drizzle reads.
          if (spec.type.kind === "enum-set") source += ".$type<string[]>()";
          if (spec.default !== undefined) {
            source += `.default(${
              spec.type.kind === "date"
                ? `new Date(${JSON.stringify(spec.default)})`
                : literalSource(spec.default)
            })`;
          }
        }
      }
      columns.push([column.name, source]);
    }
    const extras: string[] = [];
    if (standalone) {
      for (const constraint of constraintSources(projection, view, tables)) {
        const name = JSON.stringify(constraint.name);
        const field = constraint.field;
        if (constraint.kind === "primary-key")
          extras.push(`__karstPg.primaryKey({ name: ${name}, columns: [${field}] })`);
        if (constraint.kind === "unique")
          extras.push(`__karstPg.uniqueIndex(${name}).on(${field})`);
        if (constraint.kind === "reference") {
          extras.push(
            `__karstPg.foreignKey({ name: ${name}, columns: [${field}], foreignColumns: [${constraint.target}] }).onDelete("restrict")`,
          );
          if (constraint.index !== undefined)
            extras.push(`__karstPg.index(${JSON.stringify(constraint.index)}).on(${field})`);
        }
      }
      for (const column of view.columns.filter((column) => column.blob)) {
        extras.push(
          `__karstPg.check(${JSON.stringify(blobConstraintName(view.table, column.name))}, __karstSql\`${"${"}self[${JSON.stringify(column.name)}]} IS NULL\`)`,
        );
      }
    }
    lines.push(
      ...tableLines(
        tables.get(view.entity)!,
        view.entity,
        `__karstPg.pgTable(${JSON.stringify(view.table)}`,
        columns,
        extras,
        "__karstPg.PgTableExtraConfigValue",
      ),
    );
  }
  lines.push(...bindingLines(projection, tables));
  return lines.join("\n");
}

/**
 * A view's roster constraints in roster order, as source over the table's `self` columns. A
 * reference's own index is absent when the reference is unique: its unique index serves it.
 */
function constraintSources(
  projection: ShapeProjection,
  view: EntityProjectionView,
  tables: ReadonlyMap<string, string>,
) {
  return projection.constraints
    .filter((row) => row.entity === view.entity)
    .map((constraint) => {
      const field = `self[${JSON.stringify(constraint.field)}]`;
      if (constraint.kind !== "reference")
        return { kind: constraint.kind, name: constraint.name, field };
      const unique = view.columns.find((column) => column.name === constraint.field)!.unique;
      return {
        kind: constraint.kind,
        name: constraint.name,
        field,
        target: `${tables.get(constraint.targetEntity!)!}["id"]`,
        index: unique
          ? undefined
          : projection.references.find((row) => row.name === constraint.name)!.indexName,
      };
    });
}

/*
 * The SQLite module declares Karst's SQLite value encodings (`collection-dialect-sqlite.ts`) as
 * custom types, so rows it writes read back through Karst's SQLite reader unchanged. Each is
 * emitted only when a column uses it.
 */
const SQLITE_UUID_TYPE = [
  "const __karstUuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;",
  "/** A uuid is lowercased text. A value that is not a uuid becomes a call no connection defines, so its statement fails. */",
  "const __karstUuid = __karstSqlite.customType<{ data: string; driverData: string }>({",
  '  dataType: () => "text",',
  "  toDriver(value) {",
  '    if (typeof value !== "string" || !__karstUuidPattern.test(value))',
  "      return __karstSql`karst_refused_value()` as never;",
  "    return value.toLowerCase();",
  "  },",
  "});",
  "",
];

const SQLITE_JSON_TYPE = [
  "/** Unicode code point order, which is UTF-8 byte order. */",
  "function __karstKeyOrder(left: string, right: string): number {",
  "  const a = Array.from(left, (character) => character.codePointAt(0)!);",
  "  const b = Array.from(right, (character) => character.codePointAt(0)!);",
  "  for (let index = 0; index < a.length && index < b.length; index++)",
  "    if (a[index] !== b[index]) return a[index]! - b[index]!;",
  "  return a.length - b.length;",
  "}",
  "/** Canonical JSON: object keys in UTF-8 byte order and no whitespace, so equal values store equal text. */",
  "function __karstCanonicalJson(value: unknown): string {",
  '  if (value === null || typeof value === "string" || typeof value === "boolean")',
  "    return JSON.stringify(value);",
  '  if (typeof value === "number") {',
  '    if (!Number.isFinite(value)) throw new TypeError("canonical JSON numbers must be finite");',
  "    return JSON.stringify(value);",
  "  }",
  "  if (Array.isArray(value)) {",
  "    const members: string[] = [];",
  "    for (let index = 0; index < value.length; index++) {",
  "      if (!Object.hasOwn(value, index))",
  "        throw new TypeError(`canonical JSON array has a hole at ${index}`);",
  "      members.push(__karstCanonicalJson(value[index]));",
  "    }",
  '    return `[${members.join(",")}]`;',
  "  }",
  "  const prototype: unknown =",
  '    typeof value === "object" ? Object.getPrototypeOf(value) : undefined;',
  "  if (prototype !== Object.prototype && prototype !== null)",
  '    throw new TypeError("canonical JSON accepts only JSON values");',
  "  const record = value as Record<string, unknown>;",
  "  const members = Object.keys(record)",
  "    .sort(__karstKeyOrder)",
  "    .map((key) => {",
  "      if (/\\p{Cs}/u.test(key))",
  '        throw new TypeError("canonical JSON object keys must be well-formed UTF-16");',
  "      if (record[key] === undefined) throw new TypeError(`canonical JSON key ${key} is undefined`);",
  "      return `${JSON.stringify(key)}:${__karstCanonicalJson(record[key])}`;",
  "    });",
  '  return `{${members.join(",")}}`;',
  "}",
  "/** JSON is canonical JSON text. */",
  "const __karstJson = __karstSqlite.customType<{ data: unknown; driverData: string }>({",
  '  dataType: () => "text",',
  "  toDriver: __karstCanonicalJson,",
  "  fromDriver: (value) => JSON.parse(value) as unknown,",
  "  fromJson: (value) => JSON.parse(value as string) as unknown,",
  "});",
  "",
];

const SQLITE_NUMBER_TYPE = [
  "/** A number is a real; relational reads print all 17 significant digits. */",
  "const __karstNumber = __karstSqlite.customType<{ data: number; driverData: number }>({",
  '  dataType: () => "real",',
  "  forJsonSelect: (name, helpers) =>",
  "    helpers`case when ${name} is null then null else printf('%!.17g', ${name}) end`,",
  "  fromJson: (value) => Number(value),",
  "});",
  "",
];

const SQLITE_WRITE_GUARD: readonly string[] = [
  "/** Save-at-end's guard table: a row inserted into it fails a named check, failing the commit. */",
  `const __karstWriteGuard = __karstSqlite.sqliteTable(${JSON.stringify(WRITE_GUARD.table)}, {`,
  ...[WRITE_GUARD.stale, WRITE_GUARD.denied].map(
    ({ column }) =>
      `  [${JSON.stringify(column)}]: __karstSqlite.integer(${JSON.stringify(column)}),`,
  ),
  "}, (self): __karstSqlite.SQLiteTableExtraConfigValue[] => [",
  ...[WRITE_GUARD.stale, WRITE_GUARD.denied].map(
    ({ column, check }) =>
      `  __karstSqlite.check(${JSON.stringify(check)}, __karstSql\`${"${"}self[${JSON.stringify(column)}]} IS NULL\`),`,
  ),
  "]);",
  `export { __karstWriteGuard as ${JSON.stringify(WRITE_GUARD.table)} };`,
  "",
];

/** The column builder `sqliteTablesOf` uses for each column kind. */
function sqliteColumnSource(column: PhysicalColumnView): {
  readonly source: string;
  readonly type?: "uuid" | "json" | "number";
} {
  const name = JSON.stringify(column.name);
  switch (column.kind) {
    case "synthetic":
    case "reference":
      return { source: `__karstUuid(${name})`, type: "uuid" };
    case "string":
      return { source: `__karstSqlite.text(${name})` };
    case "enum":
      return {
        source: `__karstSqlite.text(${name}, { enum: ${JSON.stringify(column.enumValues)} })`,
      };
    case "number":
      return { source: `__karstNumber(${name})`, type: "number" };
    case "boolean":
      return { source: `__karstSqlite.integer(${name}, { mode: "boolean" })` };
    case "date":
      return { source: `__karstSqlite.integer(${name}, { mode: "timestamp_ms" })` };
    case "json":
    case "blob":
      return { source: `__karstJson(${name})`, type: "json" };
    default:
      throw schemaSourceError(`unsupported-column-kind:${String(column.kind)}`);
  }
}

/**
 * One SQL comment naming how each column of an exported SQLite app is stored. Kinds share SQL types
 * (JSON is text, a date and a boolean are integers), so without it a changed kind would leave the
 * initial migration's bytes, and the hash a deployed database records of them, unchanged
 * (`packages/project-service/src/cloudflare/deploy-schema.ts`). An enum is text: its values are not
 * stored. A multiple enum's column is a `json` column.
 */
export function sqliteStorageComment(projection: ShapeProjection): string {
  const storage = (kind: PhysicalColumnView["kind"]): string =>
    kind === "synthetic" || kind === "reference"
      ? "uuid"
      : kind === "string" || kind === "enum"
        ? "text"
        : kind;
  const tables = projection.entities.map((view) => [
    view.entity,
    view.columns.map((column) => `${column.name} ${storage(column.kind)}`),
  ]);
  return `-- Karst column storage: ${JSON.stringify(tables)}\n`;
}

/**
 * An exported app's SQLite schema module: the tables of `sqliteTablesOf` (types, nullability,
 * unnamed keys and foreign keys, named indexes), save-at-end's guard table when there is a table,
 * and the same binding metadata as the Postgres module. SQLite keeps no key or foreign-key names, and Kit rebuilds a table whose constraint name
 * changes, so they stay unnamed here too.
 */
export function emitSqliteCollectionSchemaModule(
  projection: ShapeProjection,
  requiredColumns: RequiredColumns = "not-null",
): string {
  const tables = tableBindings(projection);
  assertSqliteIdentifiers(projection);
  const used = new Set<string>();
  const body: string[] = [];
  for (const view of projection.entities) {
    // Kit's API reads the module's exports sorted by name and `drizzle-kit generate` reads them in
    // declaration order, so the guard table is declared at its sorted place to keep the two equal.
    if (view.entity > WRITE_GUARD.table && !body.includes(SQLITE_WRITE_GUARD[0]!))
      body.push(...SQLITE_WRITE_GUARD);
    const columns = view.columns.map((column) => {
      const { source: stored, type } = sqliteColumnSource(column);
      if (type !== undefined) used.add(type);
      // A multiple enum's column holds an array of its values for the app's own Drizzle reads.
      const source =
        projection.validators[view.entity]!.fields[column.name]?.type.kind === "enum-set"
          ? `${stored}.$type<string[]>()`
          : stored;
      const nullable =
        column.physicalNullable && (requiredColumns === "nullable" || column.logicalOptional);
      return [column.name, nullable ? source : `${source}.notNull()`] as const;
    });
    const extras = constraintSources(projection, view, tables).flatMap((constraint) => {
      const field = constraint.field;
      if (constraint.kind === "primary-key")
        return [`__karstSqlite.primaryKey({ columns: [${field}] })`];
      if (constraint.kind === "unique")
        return [`__karstSqlite.uniqueIndex(${JSON.stringify(constraint.name)}).on(${field})`];
      return [
        `__karstSqlite.foreignKey({ columns: [${field}], foreignColumns: [${constraint.target}] }).onDelete("restrict")`,
        ...(constraint.index === undefined
          ? []
          : [`__karstSqlite.index(${JSON.stringify(constraint.index)}).on(${field})`]),
      ];
    });
    body.push(
      ...tableLines(
        tables.get(view.entity)!,
        view.entity,
        `__karstSqlite.sqliteTable(${JSON.stringify(view.table)}`,
        columns,
        extras,
        "__karstSqlite.SQLiteTableExtraConfigValue",
      ),
    );
  }
  return [
    MODULE_HEADER,
    'import * as __karstSqlite from "drizzle-orm/sqlite-core";',
    'import { sql as __karstSql } from "drizzle-orm";',
    "",
    ...(used.has("uuid") ? SQLITE_UUID_TYPE : []),
    ...(used.has("json") ? SQLITE_JSON_TYPE : []),
    ...(used.has("number") ? SQLITE_NUMBER_TYPE : []),
    ...body,
    ...(body.length === 0 || body.includes(SQLITE_WRITE_GUARD[0]!) ? [] : SQLITE_WRITE_GUARD),
    ...bindingLines(projection, tables),
  ].join("\n");
}
