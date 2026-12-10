import type { EntityStatement, FieldType } from "@karst/nf-core";
import {
  CollectionAccessError,
  snapshotJsonValue,
  validateCollectionRoster,
  type CollectionAccess,
} from "@karst/nf-core";
import {
  bigint,
  boolean,
  customType,
  doublePrecision,
  foreignKey,
  getTableConfig,
  index,
  jsonb,
  type AnyPgColumn,
  type AnyPgColumnBuilder,
  type AnyPgTable,
  type PgTableExtraConfigValue,
  pgSchema,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  type UpdateDeleteAction,
  uuid,
} from "drizzle-orm/pg-core";

import { BLOB_PG_TYPE } from "./blob-policy";
import { deriveCollectionFacts, type CollectionProjectionFacts } from "./collection-facts";
import { shapePlanErrorMetadata } from "./refusal";

export const POSTGRES_IDENTIFIER_BYTES = 63;
export const PUBLIC_SCHEMA = "public" as const;
export const KARST_SCHEMA_NAME = "karst" as const;

const PG_TYPE: Readonly<Record<FieldType["kind"], string>> = Object.freeze({
  string: "text",
  number: "double precision",
  boolean: "boolean",
  date: "timestamptz",
  json: "jsonb",
  blob: BLOB_PG_TYPE,
  enum: "text",
  "enum-set": "jsonb",
  reference: "uuid",
});

/** A column's storage kind: a field's kind, with a set of enum values (`enum-set`) stored as `json`. */
export type PhysicalColumnKind = "synthetic" | Exclude<FieldType["kind"], "enum-set">;

export interface PhysicalColumnView {
  /** Authored field key, which is also the exact PostgreSQL column identifier. */
  readonly name: string;
  readonly kind: PhysicalColumnKind;
  readonly pgType: string;
  readonly physicalNullable: boolean;
  readonly logicalOptional: boolean;
  readonly blob: boolean;
  readonly unique: boolean;
  readonly referenceTarget?: string;
  readonly enumValues?: readonly string[];
}

export interface EntityProjectionView {
  readonly entity: string;
  readonly schema: typeof PUBLIC_SCHEMA;
  readonly table: string;
  readonly columns: readonly PhysicalColumnView[];
}

export type ConstraintKind = "primary-key" | "unique" | "reference";

export interface ConstraintRosterRow {
  readonly name: string;
  readonly kind: ConstraintKind;
  readonly entity: string;
  readonly field: string;
  readonly targetEntity?: string;
  readonly onDelete?: "restrict";
}

export interface ReferenceRosterRow extends ConstraintRosterRow {
  readonly kind: "reference";
  readonly targetEntity: string;
  readonly indexName: string;
  readonly onDelete: "restrict";
}

export type IdentifierKind = "schema" | "relation" | "column" | "index" | "constraint";

export interface IdentifierRegistryRow {
  readonly kind: IdentifierKind;
  readonly namespace: string;
  readonly name: string;
  readonly owner: string;
  readonly entity?: string;
  readonly field?: string;
}

export interface PhysicalEntityRosterRow {
  readonly physical: string;
  readonly entity: string;
}

export interface GeneratedTableView {
  readonly entity: string;
  readonly schema: typeof PUBLIC_SCHEMA;
  readonly table: string;
  readonly columns: readonly PhysicalColumnView[];
  readonly constraints: readonly ConstraintRosterRow[];
}

export interface DrizzleKitInputView {
  readonly schema: Readonly<Record<string, AnyPgTable>>;
  readonly tables: readonly AnyPgTable[];
}

export type DrizzleKitIdentifierRole = "table" | "column" | "index" | "constraint";

/** One database identifier of the private aliased tables given to Kit. */
export interface DrizzleKitSchemaIdentifier {
  readonly role: DrizzleKitIdentifierRole;
  readonly table: string;
  readonly name: string;
}

/** A private, SQL-safe surrogate for one exact canonical identifier. */
export interface DrizzleKitIdentifierAlias extends DrizzleKitSchemaIdentifier {
  readonly alias: string;
}

export interface ShapeProjection {
  readonly entities: readonly EntityProjectionView[];
  readonly drizzleTables: Readonly<Record<string, AnyPgTable>>;
  readonly generatedTables: readonly GeneratedTableView[];
  readonly validators: Readonly<Record<string, EntityStatement>>;
  readonly physicalToEntity: readonly PhysicalEntityRosterRow[];
  readonly constraints: readonly ConstraintRosterRow[];
  readonly references: readonly ReferenceRosterRow[];
  readonly identifiers: readonly IdentifierRegistryRow[];
  readonly kit: DrizzleKitInputView;
  readonly collectionFacts: CollectionProjectionFacts;
}

const canonicalShapeProjections = new WeakSet<object>();
const drizzleKitSchemaIdentifierRosters = new WeakMap<
  object,
  readonly DrizzleKitSchemaIdentifier[]
>();

/** A provenance check: only projections minted by this module are admissible Kit inputs. */
export function isCanonicalShapeProjection(value: unknown): value is ShapeProjection {
  return typeof value === "object" && value !== null && canonicalShapeProjections.has(value);
}

/**
 * The exact identifier roster of the Drizzle tables this canonical
 * EntityStatement-to-Drizzle mapping produced, never a second schema map.
 */
export function drizzleKitSchemaIdentifiers(
  projection: ShapeProjection,
): readonly DrizzleKitSchemaIdentifier[] {
  const identifiers = drizzleKitSchemaIdentifierRosters.get(projection);
  if (!isCanonicalShapeProjection(projection) || identifiers === undefined) {
    throw projectionError("non-canonical-kit-input", "projection provenance is absent");
  }
  return identifiers;
}

/**
 * Rebuild the canonical projection tables under a complete, exact alias roster.
 * Real PostgreSQL identifiers never reach Kit.
 */
export function drizzleKitSchemaTables(
  projection: ShapeProjection,
  aliases: readonly DrizzleKitIdentifierAlias[],
): readonly AnyPgTable[] {
  const identifiers = drizzleKitSchemaIdentifiers(projection);
  return canonicalKitTables(projection.kit.tables, identifiers, aliases);
}

/** Aliased Kit tables for canonical control-plane tables that are not entity projections. */
export function drizzleKitTables(
  tables: readonly AnyPgTable[],
  aliases: readonly DrizzleKitIdentifierAlias[],
): readonly AnyPgTable[] {
  const identifiers = canonicalKitSchemaIdentifiers(tables);
  return canonicalKitTables(tables, identifiers, aliases);
}

export function drizzleKitTableIdentifiers(
  tables: readonly AnyPgTable[],
): readonly DrizzleKitSchemaIdentifier[] {
  return canonicalKitSchemaIdentifiers(tables);
}

function projectionError(reason: string, detail: string): Error {
  return Object.assign(
    new Error(`KST_DATABASE_EXECUTION_FAILED: shape projection ${reason}: ${detail}`),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      name: "ShapeProjectionError",
      fault: "system" as const,
      repair: {
        id: "report-system-fault" as const,
        params: { component: "shape-projection", phase: reason },
      },
    },
  );
}

function projectionUserError(
  reason: string,
  detail: string,
  params:
    | {
        readonly reason: "physical-identifier";
        readonly finalKind: IdentifierKind;
        readonly finalName: string;
        readonly namespace: string;
        readonly owners: readonly {
          readonly owner: string;
          readonly entity?: string;
          readonly field?: string;
        }[];
      }
    | {
        readonly reason: "dangling-ref";
        readonly entity: string;
        readonly field: string;
        readonly target: string;
      },
): Error {
  return Object.assign(
    new Error(`KST_DATABASE_IDENTIFIER_INVALID: shape projection ${reason}: ${detail}`),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_IDENTIFIER_INVALID"),
      name: "ShapeProjectionError",
      fault: "user" as const,
      repair: { id: "fix-entity-decl" as const, params },
    },
  );
}

const utf8Bytes = (value: string): number => Buffer.byteLength(value, "utf8");

function physicalIdentifierError(
  reason: string,
  detail: string,
  final: IdentifierRegistryRow,
  owners: readonly IdentifierRegistryRow[],
): Error {
  return projectionUserError(reason, detail, {
    reason: "physical-identifier",
    finalKind: final.kind,
    finalName: final.name,
    namespace: final.namespace,
    owners: owners.map(({ owner, entity, field }) => ({
      owner,
      ...(entity === undefined ? {} : { entity }),
      ...(field === undefined ? {} : { field }),
    })),
  });
}

function assertIdentifierRows(rows: readonly IdentifierRegistryRow[]): void {
  const occupied = new Map<string, IdentifierRegistryRow>();
  for (const row of rows) {
    const bytes = utf8Bytes(row.name);
    if (bytes > POSTGRES_IDENTIFIER_BYTES) {
      throw physicalIdentifierError(
        "identifier-over-limit",
        `${row.kind} ${JSON.stringify(row.name)} for ${row.owner} is ${bytes} UTF-8 bytes; maximum is ${POSTGRES_IDENTIFIER_BYTES}`,
        row,
        [row],
      );
    }
    const catalogClass = row.kind === "relation" || row.kind === "index" ? "relation" : row.kind;
    const key = `${catalogClass}\u0000${row.namespace}\u0000${row.name}`;
    const prior = occupied.get(key);
    if (prior !== undefined) {
      throw physicalIdentifierError(
        "identifier-collision",
        `${prior.kind}/${row.kind} ${JSON.stringify(row.name)} in ${JSON.stringify(row.namespace)} is claimed by ${prior.owner} and ${row.owner}`,
        row,
        [prior, row],
      );
    }
    occupied.set(key, row);
  }
}

/**
 * `sqlite_` is SQLite's, `karst_` is the host's, and a rebuild replaces a table through `__new_` plus
 * its name.
 */
const SQLITE_RESERVED_NAME_PREFIXES = ["sqlite_", "karst_", "__new_"] as const;

/** SQLite ignores case in a name for the ASCII letters only. */
const sqliteFoldedName = (name: string): string =>
  name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/**
 * What SQLite cannot hold of a projection Postgres can. Postgres keeps `name` beside `Name`, so this
 * is not part of `assertIdentifierRows`. Keys and foreign keys are unnamed on SQLite, so their names
 * claim nothing. A backtick is refused because Kit, which quotes with them, does not escape one; NUL
 * ends a name in SQLite's parser.
 */
export function assertSqliteIdentifiers(projection: ShapeProjection): void {
  const unnamed = new Set(
    projection.constraints.filter(({ kind }) => kind === "primary-key").map(({ name }) => name),
  );
  const occupied = new Map<string, IdentifierRegistryRow>();
  for (const row of projection.identifiers) {
    if (row.kind === "schema" || row.kind === "constraint" || unnamed.has(row.name)) continue;
    if (row.name.includes("`") || row.name.includes("\u0000")) {
      throw physicalIdentifierError(
        "identifier-unrepresentable",
        `${row.kind} ${JSON.stringify(row.name)} for ${row.owner} holds a character a SQLite project's names cannot`,
        row,
        [row],
      );
    }
    const folded = sqliteFoldedName(row.name);
    if (row.kind !== "column") {
      const prefix = SQLITE_RESERVED_NAME_PREFIXES.find((value) => folded.startsWith(value));
      if (prefix !== undefined) {
        throw physicalIdentifierError(
          "identifier-reserved",
          `${row.kind} ${JSON.stringify(row.name)} for ${row.owner} takes the prefix ${JSON.stringify(prefix)}, reserved on a SQLite project`,
          row,
          [row],
        );
      }
    }
    const catalogClass = row.kind === "column" ? "column" : "relation";
    const key = `${catalogClass}\u0000${sqliteFoldedName(row.namespace)}\u0000${folded}`;
    const prior = occupied.get(key);
    if (prior !== undefined) {
      throw physicalIdentifierError(
        "identifier-collision",
        `${prior.kind} ${JSON.stringify(prior.name)} and ${row.kind} ${JSON.stringify(row.name)} are one name on SQLite, claimed by ${prior.owner} and ${row.owner}`,
        row,
        [prior, row],
      );
    }
    occupied.set(key, row);
  }
}

const freezeColumn = (column: PhysicalColumnView): PhysicalColumnView =>
  Object.freeze({
    ...column,
    ...(column.enumValues === undefined
      ? {}
      : { enumValues: Object.freeze([...column.enumValues]) }),
  });

function snapshotEntityStatement(entity: EntityStatement): EntityStatement {
  const fields = Object.fromEntries(
    Object.entries(entity.fields).map(([name, field]) => {
      const jsonDefault =
        field.type.kind === "json" && field.default !== undefined
          ? snapshotJsonValue(field.default)
          : undefined;
      if (
        jsonDefault?.ok === false ||
        (jsonDefault?.ok && jsonDefault.value === null && field.optional !== true)
      ) {
        throw projectionError("invalid-json-default", `${entity.name}.${name}`);
      }
      return [
        name,
        Object.freeze({
          ...field,
          ...(jsonDefault?.ok ? { default: jsonDefault.value } : {}),
          ...(field.type.kind === "enum-set" && Array.isArray(field.default)
            ? { default: Object.freeze([...(field.default as readonly string[])]) }
            : {}),
          ...(field.stampWhen === undefined
            ? {}
            : {
                stampWhen:
                  field.stampWhen === "create"
                    ? field.stampWhen
                    : Object.freeze({ ...field.stampWhen }),
              }),
          type: Object.freeze(
            field.type.kind === "enum" || field.type.kind === "enum-set"
              ? {
                  ...field.type,
                  values: Object.freeze([...field.type.values]),
                  ...(field.type.colors === undefined
                    ? {}
                    : { colors: Object.freeze({ ...field.type.colors }) }),
                }
              : { ...field.type },
          ),
        }),
      ];
    }),
  );
  // The declared type is established by the roster check that follows.
  const access = entity.access === undefined ? undefined : snapshotJsonValue(entity.access);
  if (access?.ok === false) throw new CollectionAccessError(entity.name, { reason: "non-literal" });
  return Object.freeze({
    stmt: "entity",
    name: entity.name,
    fields: Object.freeze(fields),
    ...(entity.relations === undefined
      ? {}
      : {
          relations: Object.freeze(
            Object.fromEntries(
              Object.entries(entity.relations).map(([name, relation]) => [
                name,
                Object.freeze({ ...relation }),
              ]),
            ),
          ),
        }),
    ...(entity.title === undefined ? {} : { title: entity.title }),
    ...(access === undefined ? {} : { access: access.value as unknown as CollectionAccess }),
  });
}

/** The one EntityStatement-to-physical mapping, before any consumer-specific view. */
export function entityProjectionView(entity: EntityStatement): EntityProjectionView {
  const columns: PhysicalColumnView[] = [
    freezeColumn({
      name: "id",
      kind: "synthetic",
      pgType: "uuid",
      physicalNullable: false,
      logicalOptional: false,
      blob: false,
      unique: true,
    }),
  ];
  for (const [name, field] of Object.entries(entity.fields)) {
    columns.push(
      freezeColumn({
        name,
        // A set of enum values is stored as JSON: every physical consumer reads the `json` kind.
        kind: field.type.kind === "enum-set" ? "json" : field.type.kind,
        pgType: PG_TYPE[field.type.kind],
        physicalNullable: true,
        logicalOptional: field.optional === true,
        blob: field.type.kind === "blob",
        unique: field.unique === true,
        ...(field.type.kind === "reference" ? { referenceTarget: field.type.entity } : {}),
        ...(field.type.kind === "enum" ? { enumValues: field.type.values } : {}),
      }),
    );
  }
  return Object.freeze({
    entity: entity.name,
    schema: PUBLIC_SCHEMA,
    table: entity.name.toLowerCase(),
    columns: Object.freeze(columns),
  });
}

/**
 * The physical names derived from a table and column name. A table or column
 * rename renames them too, so the canonical projection still verifies.
 */
export const derivedPhysicalNames = Object.freeze({
  primaryKey: (table: string): string => `${table}_pkey`,
  uniqueIndex: (table: string, field: string): string => `${table}_${field}_unique`,
  referenceIndex: (table: string, field: string): string => `${table}_${field}_reference_idx`,
  referenceConstraint: (table: string, field: string): string => `${table}_${field}_reference_fk`,
});

function primaryKeyName(view: EntityProjectionView): string {
  return derivedPhysicalNames.primaryKey(view.table);
}

function uniqueIndexName(view: EntityProjectionView, field: string): string {
  return derivedPhysicalNames.uniqueIndex(view.table, field);
}

function referenceIndexName(view: EntityProjectionView, field: string): string {
  return derivedPhysicalNames.referenceIndex(view.table, field);
}

function referenceConstraintName(view: EntityProjectionView, field: string): string {
  return derivedPhysicalNames.referenceConstraint(view.table, field);
}

function constraintsFor(view: EntityProjectionView): readonly ConstraintRosterRow[] {
  const rows: ConstraintRosterRow[] = [
    {
      name: primaryKeyName(view),
      kind: "primary-key",
      entity: view.entity,
      field: "id",
    },
  ];
  for (const column of view.columns) {
    if (column.kind === "synthetic") continue;
    if (column.unique) {
      rows.push({
        name: uniqueIndexName(view, column.name),
        kind: "unique",
        entity: view.entity,
        field: column.name,
      });
    }
    if (column.kind === "reference") {
      rows.push({
        name: referenceConstraintName(view, column.name),
        kind: "reference",
        entity: view.entity,
        field: column.name,
        targetEntity: column.referenceTarget,
        onDelete: "restrict",
      });
    }
  }
  return Object.freeze(rows.map((row) => Object.freeze(row)));
}

function identifierRowsFor(
  views: readonly EntityProjectionView[],
  constraints: readonly ConstraintRosterRow[],
): readonly IdentifierRegistryRow[] {
  const rows: IdentifierRegistryRow[] = [
    {
      kind: "schema",
      namespace: "database",
      name: PUBLIC_SCHEMA,
      owner: "entity-schema",
    },
  ];
  for (const view of views) {
    rows.push({
      kind: "relation",
      namespace: PUBLIC_SCHEMA,
      name: view.table,
      owner: view.entity,
      entity: view.entity,
    });
    for (const column of view.columns) {
      rows.push({
        kind: "column",
        namespace: `${PUBLIC_SCHEMA}.${view.table}`,
        name: column.name,
        owner: `${view.entity}.${column.name}`,
        entity: view.entity,
        field: column.name,
      });
      if (column.kind === "reference" && !column.unique) {
        rows.push({
          kind: "index",
          namespace: PUBLIC_SCHEMA,
          name: referenceIndexName(view, column.name),
          owner: `${view.entity}.${column.name}`,
          entity: view.entity,
          field: column.name,
        });
      }
      if (column.unique && column.kind !== "synthetic") {
        rows.push({
          kind: "index",
          namespace: PUBLIC_SCHEMA,
          name: uniqueIndexName(view, column.name),
          owner: `${view.entity}.${column.name}`,
          entity: view.entity,
          field: column.name,
        });
      }
    }
  }
  for (const constraint of constraints) {
    const view = views.find(({ entity }) => entity === constraint.entity)!;
    rows.push({
      kind: "constraint",
      namespace: `${PUBLIC_SCHEMA}.${view.table}`,
      name: constraint.name,
      owner: `${constraint.entity}.${constraint.field}`,
      entity: constraint.entity,
      field: constraint.field,
    });
    if (constraint.kind === "primary-key") {
      rows.push({
        kind: "index",
        namespace: PUBLIC_SCHEMA,
        name: constraint.name,
        owner: `${constraint.entity}.${constraint.field}`,
        entity: constraint.entity,
        field: constraint.field,
      });
    }
  }
  rows.push({
    kind: "schema",
    namespace: "database",
    name: KARST_SCHEMA_NAME,
    owner: "control-schema",
  });
  for (const [owner, table] of Object.entries(KARST_TABLES)) {
    const config = getTableConfig(table);
    rows.push({
      kind: "relation",
      namespace: KARST_SCHEMA_NAME,
      name: config.name,
      owner,
    });
    for (const column of config.columns) {
      rows.push({
        kind: "column",
        namespace: `${KARST_SCHEMA_NAME}.${config.name}`,
        name: column.name,
        owner: `${owner}.${column.name}`,
      });
    }
    for (const key of config.primaryKeys) {
      const name = key.getName();
      rows.push(
        {
          kind: "constraint",
          namespace: `${KARST_SCHEMA_NAME}.${config.name}`,
          name,
          owner,
        },
        {
          kind: "index",
          namespace: KARST_SCHEMA_NAME,
          name,
          owner,
        },
      );
    }
    for (const tableIndex of config.indexes) {
      if (tableIndex.config.name !== undefined) {
        rows.push({
          kind: "index",
          namespace: KARST_SCHEMA_NAME,
          name: tableIndex.config.name,
          owner,
        });
      }
    }
  }
  return Object.freeze(rows.map((row) => Object.freeze(row)));
}

function columnBuilder(column: PhysicalColumnView): AnyPgColumnBuilder {
  switch (column.pgType) {
    case "uuid":
      return uuid(column.name);
    case "text":
      return column.enumValues === undefined
        ? text(column.name)
        : text(column.name, { enum: [...column.enumValues] as [string, ...string[]] });
    case "double precision":
      return doublePrecision(column.name);
    case "boolean":
      return boolean(column.name);
    case "timestamptz":
      return timestamp(column.name, { withTimezone: true });
    case "jsonb":
      return jsonb(column.name);
    default:
      throw projectionError(
        "unsupported-column-type",
        `${column.name} has unsupported PostgreSQL type ${JSON.stringify(column.pgType)}`,
      );
  }
}

function buildColumns(view: EntityProjectionView): Record<string, AnyPgColumnBuilder> {
  const columns: Record<string, AnyPgColumnBuilder> = {};
  for (const column of view.columns) {
    let builder = columnBuilder(column);
    if (!column.physicalNullable) {
      builder = (
        builder as AnyPgColumnBuilder & {
          notNull(): AnyPgColumnBuilder;
        }
      ).notNull();
    }
    columns[column.name] = builder;
  }
  return columns;
}

type KitColumnBuilder = AnyPgColumnBuilder & {
  notNull(): KitColumnBuilder;
  generatedAlwaysAsIdentity(): KitColumnBuilder;
};

function kitColumn(column: AnyPgColumn, physicalName: string): AnyPgColumnBuilder {
  let builder = ((): KitColumnBuilder => {
    switch (column.getSQLType()) {
      case "uuid":
        return uuid(physicalName) as unknown as KitColumnBuilder;
      case "smallint":
        return smallint(physicalName) as unknown as KitColumnBuilder;
      case "text":
        return text(physicalName) as unknown as KitColumnBuilder;
      case "double precision":
        return doublePrecision(physicalName) as unknown as KitColumnBuilder;
      case "timestamp with time zone":
        return timestamp(physicalName, { withTimezone: true }) as unknown as KitColumnBuilder;
      case "boolean":
        return boolean(physicalName) as unknown as KitColumnBuilder;
      case "jsonb":
        return jsonb(physicalName) as unknown as KitColumnBuilder;
      case "bigint":
        return bigint(physicalName, { mode: "bigint" }) as unknown as KitColumnBuilder;
      case "pg_lsn":
        return pgLsn(physicalName) as unknown as KitColumnBuilder;
      default:
        throw projectionError(
          "unsupported-kit-column-type",
          `${column.name} has unsupported PostgreSQL type ${JSON.stringify(column.getSQLType())}`,
        );
    }
  })();
  if (column.notNull) builder = builder.notNull();
  const identity = column.generatedIdentity as { readonly type?: unknown } | undefined;
  if (identity !== undefined) {
    if (identity.type !== "always") {
      throw projectionError(
        "unsupported-kit-column-type",
        `${column.name} has unsupported generated identity`,
      );
    }
    builder = builder.generatedAlwaysAsIdentity();
  }
  return builder;
}

export const drizzleKitSchemaIdentifierKey = (identifier: DrizzleKitSchemaIdentifier): string =>
  JSON.stringify([identifier.role, identifier.table, identifier.name]);

function canonicalKitSchemaIdentifiers(
  tables: readonly AnyPgTable[],
): readonly DrizzleKitSchemaIdentifier[] {
  const identifiers: DrizzleKitSchemaIdentifier[] = [];
  const sorted = [...tables].sort((left, right) =>
    getTableConfig(left).name.localeCompare(getTableConfig(right).name),
  );
  for (const table of sorted) {
    const config = getTableConfig(table);
    identifiers.push({ role: "table", table: config.name, name: config.name });
    for (const column of config.columns) {
      identifiers.push({ role: "column", table: config.name, name: column.name });
    }
    for (const key of config.primaryKeys) {
      identifiers.push({ role: "constraint", table: config.name, name: key.getName() });
    }
    for (const tableIndex of config.indexes) {
      if (tableIndex.config.name === undefined) {
        throw projectionError("unsupported-kit-index", config.name);
      }
      identifiers.push({
        role: "index",
        table: config.name,
        name: tableIndex.config.name,
      });
    }
    for (const key of config.foreignKeys) {
      identifiers.push({ role: "constraint", table: config.name, name: key.getName() });
    }
  }
  const seen = new Set<string>();
  for (const identifier of identifiers) {
    const key = drizzleKitSchemaIdentifierKey(identifier);
    if (seen.has(key)) {
      throw projectionError("duplicate-kit-identifier", identifier.name);
    }
    seen.add(key);
  }
  return Object.freeze(identifiers.map((identifier) => Object.freeze(identifier)));
}

function kitAliasLookup(
  identifiers: readonly DrizzleKitSchemaIdentifier[],
  aliases: readonly DrizzleKitIdentifierAlias[],
): ReadonlyMap<string, string> {
  if (aliases.length !== identifiers.length) {
    throw projectionError("malformed-kit-aliases", "alias roster is incomplete");
  }
  const expected = new Set(identifiers.map(drizzleKitSchemaIdentifierKey));
  const byIdentifier = new Map<string, string>();
  const usedAliases = new Set<string>();
  for (const entry of aliases) {
    const key = drizzleKitSchemaIdentifierKey(entry);
    if (
      !expected.has(key) ||
      byIdentifier.has(key) ||
      !/^__karst_kit_[0-9a-z]{8}$/.test(entry.alias) ||
      usedAliases.has(entry.alias)
    ) {
      throw projectionError("malformed-kit-aliases", "alias correspondence is invalid");
    }
    byIdentifier.set(key, entry.alias);
    usedAliases.add(entry.alias);
  }
  return byIdentifier;
}

interface KitForeignKeySpec {
  readonly name: string;
  readonly columns: readonly string[];
  readonly targetTable: string;
  readonly targetColumns: readonly string[];
  readonly onDelete: UpdateDeleteAction;
}

type KitColumnSelection = [AnyPgColumn, ...AnyPgColumn[]];

function kitTable(
  table: AnyPgTable,
  aliasFor: (identifier: DrizzleKitSchemaIdentifier) => string,
  tables: ReadonlyMap<string, AnyPgTable>,
): AnyPgTable {
  const config = getTableConfig(table);
  const tableAlias = aliasFor({
    role: "table",
    table: config.name,
    name: config.name,
  });
  const columnAlias = (column: { readonly name: string }): string =>
    aliasFor({
      role: "column",
      table: config.name,
      name: column.name,
    });
  const columns: Record<string, AnyPgColumnBuilder> = {};
  for (const column of config.columns) {
    const alias = columnAlias(column);
    columns[alias] = kitColumn(column, alias);
  }
  // Every alias is resolved here so the lazily evaluated extra config below only selects
  // columns; an unsupported table refuses before Kit ever reads it.
  const primaryKeys = config.primaryKeys.map((key) => ({
    name: aliasFor({ role: "constraint", table: config.name, name: key.getName() }),
    columns: key.columns.map(columnAlias),
  }));
  const indexes = config.indexes.map((tableIndex) => {
    const indexName = tableIndex.config.name;
    if (indexName === undefined || tableIndex.config.columns.length === 0) {
      throw projectionError("unsupported-kit-index", config.name);
    }
    return {
      unique: tableIndex.config.unique,
      name: aliasFor({ role: "index", table: config.name, name: indexName }),
      columns: tableIndex.config.columns.map((column) => {
        if (!("name" in column) || typeof column.name !== "string") {
          throw projectionError("unsupported-kit-index", config.name);
        }
        return columnAlias({ name: column.name });
      }),
    };
  });
  const foreignKeys = config.foreignKeys.map((key): KitForeignKeySpec => {
    const reference = key.reference();
    const target = getTableConfig(reference.foreignTable).name;
    return {
      name: aliasFor({ role: "constraint", table: config.name, name: key.getName() }),
      columns: reference.columns.map(columnAlias),
      targetTable: aliasFor({ role: "table", table: target, name: target }),
      targetColumns: reference.foreignColumns.map((column) =>
        aliasFor({ role: "column", table: target, name: column.name }),
      ),
      onDelete: key.onDelete ?? "no action",
    };
  });
  const select = (
    source: Readonly<Record<string, unknown>> | undefined,
    names: readonly string[],
  ): KitColumnSelection =>
    names.map((name) => {
      const column = source?.[name];
      if (column === undefined) {
        throw projectionError("malformed-kit-aliases", `${config.name} selects an absent column`);
      }
      return column as AnyPgColumn;
    }) as KitColumnSelection;
  const extra = (self: Readonly<Record<string, unknown>>) => [
    ...primaryKeys.map((key) => primaryKey({ name: key.name, columns: select(self, key.columns) })),
    ...indexes.map((tableIndex) =>
      (tableIndex.unique ? uniqueIndex : index)(tableIndex.name).on(
        ...select(self, tableIndex.columns),
      ),
    ),
    ...foreignKeys.map((key) =>
      foreignKey({
        name: key.name,
        columns: select(self, key.columns),
        foreignColumns: select(
          tables.get(key.targetTable) as unknown as Readonly<Record<string, unknown>> | undefined,
          key.targetColumns,
        ),
      }).onDelete(key.onDelete),
    ),
  ];
  return config.schema === undefined || config.schema === PUBLIC_SCHEMA
    ? pgTable(tableAlias, columns, extra)
    : pgSchema(config.schema).table(tableAlias, columns, extra);
}

function canonicalKitTables(
  tables: readonly AnyPgTable[],
  identifiers: readonly DrizzleKitSchemaIdentifier[],
  aliases: readonly DrizzleKitIdentifierAlias[],
): readonly AnyPgTable[] {
  const sorted = [...tables].sort((left, right) =>
    getTableConfig(left).name.localeCompare(getTableConfig(right).name),
  );
  const aliasByIdentifier = kitAliasLookup(identifiers, aliases);
  const aliasFor = (identifier: DrizzleKitSchemaIdentifier): string => {
    const alias = aliasByIdentifier.get(drizzleKitSchemaIdentifierKey(identifier));
    if (alias === undefined) {
      throw projectionError("malformed-kit-aliases", "source identifier has no alias");
    }
    return alias;
  };
  // Foreign keys may name a later table or their own table, so targets resolve by alias
  // once every table exists.
  const byAlias = new Map<string, AnyPgTable>();
  const built = sorted.map((table) => {
    const name = getTableConfig(table).name;
    const aliased = kitTable(table, aliasFor, byAlias);
    byAlias.set(aliasFor({ role: "table", table: name, name }), aliased);
    return aliased;
  });
  // Evaluate each extra config now, so an unresolved selection refuses here rather than
  // inside Kit.
  for (const table of built) getTableConfig(table);
  return Object.freeze(built);
}

function independentlyDerivePhysicalRoster(
  entities: readonly EntityStatement[],
): readonly PhysicalEntityRosterRow[] {
  return Object.freeze(
    entities
      .map((entity) =>
        Object.freeze({
          physical: `${PUBLIC_SCHEMA}.${entity.name.toLowerCase()}`,
          entity: entity.name,
        }),
      )
      .sort((left, right) =>
        left.physical < right.physical ? -1 : left.physical > right.physical ? 1 : 0,
      ),
  );
}

export function projectShape(entities: readonly EntityStatement[]): ShapeProjection {
  const snapshots = Object.freeze(entities.map(snapshotEntityStatement));
  validateCollectionRoster(snapshots);
  const views = Object.freeze(snapshots.map((entity) => entityProjectionView(entity)));
  const constraints = Object.freeze(views.flatMap(constraintsFor));
  const identifiers = identifierRowsFor(views, constraints);
  assertIdentifierRows(identifiers);

  const names = new Set(views.map(({ entity }) => entity));
  for (const constraint of constraints) {
    if (
      constraint.kind === "reference" &&
      constraint.targetEntity !== undefined &&
      !names.has(constraint.targetEntity)
    ) {
      throw projectionUserError(
        "dangling-reference",
        `${constraint.entity}.${constraint.field} targets undeclared entity ${JSON.stringify(constraint.targetEntity)}`,
        {
          reason: "dangling-ref",
          entity: constraint.entity,
          field: constraint.field,
          target: constraint.targetEntity,
        },
      );
    }
  }

  const tableByEntity: Record<string, AnyPgTable> = Object.create(null);
  for (const view of views) {
    const table = pgTable(view.table, buildColumns(view), (self) => {
      const extras: PgTableExtraConfigValue[] = [
        primaryKey({
          name: primaryKeyName(view),
          columns: [self.id as AnyPgColumn],
        }),
      ];
      for (const column of view.columns) {
        if (column.kind === "synthetic") continue;
        const own = self[column.name] as AnyPgColumn;
        if (column.unique) {
          extras.push(uniqueIndex(uniqueIndexName(view, column.name)).on(own));
        } else if (column.kind === "reference") {
          extras.push(index(referenceIndexName(view, column.name)).on(own));
        }
        if (column.kind === "reference") {
          const target = tableByEntity[column.referenceTarget!];
          if (target === undefined) {
            throw projectionError(
              "missing-reference-table",
              `${view.entity}.${column.name} has no Drizzle target ${JSON.stringify(column.referenceTarget)}`,
            );
          }
          extras.push(
            foreignKey({
              name: referenceConstraintName(view, column.name),
              columns: [own],
              foreignColumns: [(target as AnyPgTable & Record<string, AnyPgColumn>)["id"]!],
            }).onDelete("restrict"),
          );
        }
      }
      return extras;
    });
    tableByEntity[view.entity] = table;
  }
  const drizzleTables = Object.freeze({ ...tableByEntity });
  const physicalToEntity = independentlyDerivePhysicalRoster(snapshots);
  for (const row of physicalToEntity) {
    const projected = views.find((view) => `${view.schema}.${view.table}` === row.physical);
    if (projected?.entity !== row.entity) {
      throw projectionError("physical-roster-disagreement", row.physical);
    }
  }
  const references: readonly ReferenceRosterRow[] = Object.freeze(
    constraints
      .filter(
        (
          row,
        ): row is ConstraintRosterRow & {
          readonly kind: "reference";
          readonly targetEntity: string;
          readonly onDelete: "restrict";
        } =>
          row.kind === "reference" && row.targetEntity !== undefined && row.onDelete === "restrict",
      )
      .map((row) =>
        Object.freeze({
          ...row,
          indexName: (() => {
            const view = views.find(({ entity }) => entity === row.entity)!;
            const column = view.columns.find(({ name }) => name === row.field)!;
            return column.unique
              ? uniqueIndexName(view, column.name)
              : referenceIndexName(view, column.name);
          })(),
        }),
      ),
  );
  const generatedTables = Object.freeze(
    views.map((view) =>
      Object.freeze({
        ...view,
        constraints: Object.freeze(constraints.filter(({ entity }) => entity === view.entity)),
      }),
    ),
  );
  const validators = Object.freeze(
    Object.fromEntries(snapshots.map((entity) => [entity.name, entity])),
  );
  const tables = Object.freeze(Object.values(drizzleTables));
  const collectionFacts = deriveCollectionFacts(snapshots, views);
  const projection = Object.freeze({
    entities: views,
    drizzleTables,
    generatedTables,
    validators,
    physicalToEntity,
    constraints,
    references,
    identifiers,
    kit: Object.freeze({ schema: drizzleTables, tables }),
    collectionFacts,
  });
  drizzleKitSchemaIdentifierRosters.set(projection, canonicalKitSchemaIdentifiers(tables));
  canonicalShapeProjections.add(projection);
  return projection;
}

export const quotePgIdentifier = (identifier: string): string =>
  `"${identifier.replace(/"/g, '""')}"`;

export const columnIndexDdl = (table: string, column: string, unique: boolean): string =>
  `create ${unique ? "unique " : ""}index ${quotePgIdentifier(
    unique ? `${table}_${column}_unique` : `${table}_${column}_reference_idx`,
  )} on ${PUBLIC_SCHEMA}.${quotePgIdentifier(table)} (${quotePgIdentifier(column)});`;

export const SYNTHETIC_COLUMNS: readonly string[] = Object.freeze(["id"]);

export interface EntityReconciliation {
  readonly missingSynthetic: readonly string[];
  readonly missing: readonly PhysicalColumnView[];
}

export function reconcileEntityView(
  view: EntityProjectionView,
  observedColumns: Iterable<string>,
): EntityReconciliation {
  const present = new Set(observedColumns);
  const synthetic = new Set(SYNTHETIC_COLUMNS);
  const missingSynthetic = SYNTHETIC_COLUMNS.filter((name) => !present.has(name));
  const missing = view.columns.filter(
    (column) => !synthetic.has(column.name) && !present.has(column.name),
  );
  return Object.freeze({
    missingSynthetic: Object.freeze(missingSynthetic),
    missing: Object.freeze(missing),
  });
}

const pgLsn = customType<{ data: string }>({ dataType: () => "pg_lsn" });
export const KARST_SCHEMA = pgSchema(KARST_SCHEMA_NAME);

export const KARST_TABLES = Object.freeze({
  versionActivations: KARST_SCHEMA.table(
    "version_activations",
    {
      tenantId: text("tenantId").notNull(),
      moduleId: text("moduleId").notNull(),
      acceptedHead: jsonb("acceptedHead").notNull(),
      acceptedRevisionId: text("acceptedRevisionId").notNull(),
      acceptedRecordId: text("acceptedRecordId").notNull(),
      buildInputs: jsonb("buildInputs"),
      /** The occurrence's confirmed row rules; NULL when it has none. */
      rowRules: jsonb("rowRules"),
      /** The occurrence's declared renames; NULL when it has none. */
      renames: jsonb("renames"),
      lsn: pgLsn("lsn").notNull(),
      activatedSeq: bigint("activatedSeq", { mode: "bigint" }).generatedAlwaysAsIdentity(),
    },
    (table) => [
      uniqueIndex("version_activations_tenant_record_unique").on(
        table.tenantId,
        table.acceptedRecordId,
      ),
    ],
  ),
  shapeRegistry: KARST_SCHEMA.table("shape_registry", {
    entity: text("entity").notNull(),
    ordinal: smallint("ordinal").notNull(),
    contentId: text("contentId").notNull(),
    lsn: pgLsn("lsn").notNull(),
  }),
  /**
   * Retained storage: a column, or later a table, that no
   * declaration names but whose values are kept. A field row holds the
   * field's last declaration; `field = ''` is reserved for a whole entity.
   * `drop` is `'after-drain'` when a person confirmed deleting it: the cleanup owner drops it once the predecessor drains.
   */
  retainedStorage: KARST_SCHEMA.table(
    "retained_storage",
    {
      entity: text("entity").notNull(),
      field: text("field").notNull(),
      declaration: jsonb("declaration").notNull(),
      lsn: pgLsn("lsn").notNull(),
      drop: text("drop"),
    },
    (table) => [
      primaryKey({
        name: "retained_storage_pkey",
        columns: [table.entity, table.field],
      }),
    ],
  ),
  /**
   * What an activation's row rules changed: one row per
   * activation that carried rules, `changes` listing `{misfit, action, ids}`
   * per applied rule in rule order.
   */
  rowRuleApplications: KARST_SCHEMA.table(
    "row_rule_applications",
    {
      tenantId: text("tenantId").notNull(),
      acceptedRecordId: text("acceptedRecordId").notNull(),
      changes: jsonb("changes").notNull(),
      lsn: pgLsn("lsn").notNull(),
    },
    (table) => [
      primaryKey({
        name: "row_rule_applications_pkey",
        columns: [table.tenantId, table.acceptedRecordId],
      }),
    ],
  ),
  requestRecords: KARST_SCHEMA.table("request_records", {
    requestId: text("requestId").notNull(),
    tenantId: text("tenantId").notNull(),
    route: text("route").notNull(),
    v: text("v").notNull(),
    pins: jsonb("pins"),
    meters: jsonb("meters"),
    substrateTxn: jsonb("substrateTxn"),
    outcome: text("outcome").notNull(),
    argsHash: text("argsHash").notNull(),
    pin: jsonb("pin"),
    capture: text("capture"),
    tape: jsonb("tape"),
    args: jsonb("args"),
  }),
  changeStreamHeads: KARST_SCHEMA.table(
    "change_stream_heads",
    {
      streamId: text("streamId").notNull(),
      incarnation: text("incarnation").notNull(),
      head: bigint("head", { mode: "bigint" }).notNull(),
      floor: bigint("floor", { mode: "bigint" }).notNull(),
    },
    (table) => [primaryKey({ name: "change_stream_heads_pkey", columns: [table.streamId] })],
  ),
  changeFacts: KARST_SCHEMA.table(
    "change_facts",
    {
      streamId: text("streamId").notNull(),
      incarnation: text("incarnation").notNull(),
      position: bigint("position", { mode: "bigint" }).notNull(),
      ordinal: smallint("ordinal").notNull(),
      kind: text("kind").notNull(),
      scope: text("scope"),
    },
    (table) => [
      primaryKey({
        name: "change_facts_pkey",
        columns: [table.streamId, table.incarnation, table.position, table.ordinal],
      }),
      index("change_facts_stream_position_idx").on(
        table.streamId,
        table.incarnation,
        table.position,
      ),
    ],
  ),
});

function karstTableSql(table: unknown): string {
  const config = getTableConfig(table as AnyPgTable);
  const columns = config.columns.map((column) => {
    let declaration = `${quotePgIdentifier(column.name)} ${column.getSQLType()}`;
    const identity = (column as { generatedIdentity?: { readonly type?: unknown } })
      .generatedIdentity;
    if (identity !== undefined) {
      declaration += " generated always as identity";
    }
    if (column.notNull) declaration += " not null";
    return declaration;
  });
  const primaryKeys = config.primaryKeys.map(
    (key) =>
      `constraint ${quotePgIdentifier(key.getName())} primary key (${key.columns
        .map((column) => quotePgIdentifier(column.name))
        .join(", ")})`,
  );
  const schema = config.schema ?? KARST_SCHEMA_NAME;
  return `create table if not exists ${quotePgIdentifier(schema)}.${quotePgIdentifier(config.name)} (\n  ${[
    ...columns,
    ...primaryKeys,
  ].join(",\n  ")}\n);`;
}

function karstIndexSql(table: unknown): readonly string[] {
  const config = getTableConfig(table as AnyPgTable);
  const schema = config.schema ?? KARST_SCHEMA_NAME;
  return config.indexes.map((tableIndex) => {
    const { name, columns, unique } = tableIndex.config;
    if (name === undefined) {
      throw new Error("KARST_TABLES index is missing a name");
    }
    return `create ${unique ? "unique " : ""}index if not exists ${quotePgIdentifier(name)} on ${quotePgIdentifier(
      schema,
    )}.${quotePgIdentifier(config.name)} (${columns
      .map((column) => quotePgIdentifier((column as { name: string }).name))
      .join(", ")});`;
  });
}

/** Canonical `karst.*` metadata DDL from {@link KARST_TABLES}. Replaces handwritten PLATFORM_DDL. */
export function renderKarstMetadataDdl(): string {
  const tables = Object.values(KARST_TABLES);
  return [
    `create schema if not exists ${quotePgIdentifier(KARST_SCHEMA_NAME)};`,
    ...tables.map(karstTableSql),
    ...tables.flatMap(karstIndexSql),
  ].join("\n");
}
