import { bytesToHex, sha256 } from "@karst/crypto";
import { collectionDialect } from "@karst/db/collection-dialect-pg";
import {
  BLOB_PG_TYPE,
  blobGuardFunctionName,
  declaredBlobFields,
  emitBlobGuardDdl,
  ENUM_SET_SQL,
  KARST_SCHEMA_NAME,
  KARST_TABLES,
  PUBLIC_SCHEMA,
  type ShapeProjection,
  type ShapeRename,
  type SubstrateTxn,
} from "@karst/db/shape";
import { normalizeLsn } from "@karst/server-operation/query";
import { sql, type Table } from "drizzle-orm";
// The codecs entry, not the driver: the driver imports pg, which this process may never use.
import { nodePgCodecs } from "drizzle-orm/node-postgres/codecs";
import { getTableConfig, type AnyPgColumn, type AnyPgTable } from "drizzle-orm/pg-core";
import { drizzle } from "drizzle-orm/pg-proxy";

import type { ClaimedDatabaseSessionExecutor } from "./database-port.js";
import {
  malformedResult,
  physicalFault,
  type BlobGuardConvergence,
  type BlobRefValues,
  type BlobWritePermit,
  type PhysicalBlobInventory,
  type PhysicalDrizzle,
  type PhysicalEngine,
  type PhysicalRows,
  type PhysicalSelect,
  type PhysicalSqlExecutor,
} from "./physical-engine.js";
import { LEDGER_SQL } from "./storage/index.js";

/**
 * Advisory transaction locks on `[name, seed]` keys, taken by one statement in the array's order:
 * the lock function is volatile, so it runs for each row after the sort.
 */
const SHAPE_LOCKS_SQL = `select pg_advisory_xact_lock(hashtextextended(lock.key ->> 0, (lock.key ->> 1)::bigint)) as "locked"
  from jsonb_array_elements($1::jsonb) with ordinality as lock(key, position)
 order by lock.position`;
/** The seeds of an entity's shape lock, which an application write takes shared, and of a tenant's activation lock. */
const SHAPE_ENTITY_LOCK_SEED = 0;
const VERSION_ACTIVATION_LOCK_SEED = 1;
const BLOB_WRITE_PERMIT_SQL = `select set_config('karst.storage_blob_write', $1, true)`;
const RESET_BLOB_WRITE_PERMIT_SQL = `select set_config('karst.storage_blob_write', '', true)`;
const SUPERSEDED_VERSION_ACTIVATION_INDEXES = Object.freeze([
  "version_activations_tenant_module_unique",
  "version_activations_tenant_revision_unique",
]);
const VERSION_ACTIVATIONS_TABLE = KARST_TABLES.versionActivations as unknown as AnyPgTable;

const quoteIdentifier = (value: string): string => `"${value.replaceAll('"', '""')}"`;

function qualifiedTable(table: AnyPgTable): string {
  const config = getTableConfig(table);
  return config.schema === undefined
    ? quoteIdentifier(config.name)
    : `${quoteIdentifier(config.schema)}.${quoteIdentifier(config.name)}`;
}

function entityTableName(entity: string): string {
  return `${quoteIdentifier(PUBLIC_SCHEMA)}.${quoteIdentifier(entity.toLowerCase())}`;
}

async function takeShapeLocks(
  pg: PhysicalSqlExecutor,
  entities: readonly string[],
  tenantId?: string,
): Promise<void> {
  const keys: (readonly [name: string, seed: number])[] = entities.map((entity) => [
    entity,
    SHAPE_ENTITY_LOCK_SEED,
  ]);
  if (tenantId !== undefined) keys.push([tenantId, VERSION_ACTIVATION_LOCK_SEED]);
  if (keys.length === 0) return;
  const { rows } = await pg.query(SHAPE_LOCKS_SQL, [JSON.stringify(keys)]);
  if (rows.length !== keys.length) malformedResult();
}

/**
 * Retained registry rows naming retained entities and retained reference
 * columns. The first column names are the union's.
 */
const RETAINED_REFERENCE_ROWS_SQL = `
  select 'retained-entity' as "kind", entity, '' as "value"
    from karst.retained_storage where field = ''
  union all
  select 'retained-reference', entity, field from karst.retained_storage
   where field <> '' and declaration->'type'->>'kind' = 'reference'
  union all
  select 'retained-entity-reference', retained.entity, declared.key
    from karst.retained_storage retained
    cross join lateral jsonb_each(retained.declaration->'fields') declared
   where retained.field = '' and declared.value->'type'->>'kind' = 'reference'`;

async function readBoundBlobInventory(
  pg: PhysicalSqlExecutor,
  entityTables: ReadonlyMap<string, string>,
): Promise<PhysicalBlobInventory> {
  const entities = [...entityTables.keys()];
  if (entities.length === 0) {
    return {
      tables: new Set(),
      columns: new Map(),
      blobColumns: new Map(),
    };
  }
  const byTable = new Map<string, string>();
  for (const [entity, table] of entityTables) {
    const prior = byTable.get(table);
    if (prior !== undefined && prior !== entity) {
      throw physicalFault("execute", "vehicle-failure");
    }
    byTable.set(table, entity);
  }
  // JSON and blobs share jsonb storage. Only the exact installed blob guard
  // establishes the retained physical floor; admitted declarations/plans add
  // fields before installation or restore a missing guard. SQL type alone must
  // never turn an ordinary JSON document into storage-refcount authority.
  const result = await pg.query(
    `select c.relname as "tableName",a.attname as "columnName",
            coalesce(nullif(t.typbasetype,0),t.oid)=to_regtype($2)
            and exists (
              select 1 from pg_catalog.pg_trigger guard
              join pg_catalog.pg_proc fn on fn.oid=guard.tgfoid
              join pg_catalog.pg_namespace fn_ns on fn_ns.oid=fn.pronamespace
              where guard.tgrelid=c.oid and not guard.tgisinternal
                and guard.tgname='karst_blob_update_path_guard'
                and a.attnum=any(guard.tgattr)
                and fn_ns.nspname=$3
                and fn.proname=($4::jsonb ->> c.relname)
            ) as "isBlob"
       from pg_catalog.pg_attribute a
       join pg_catalog.pg_class c on c.oid=a.attrelid
       join pg_catalog.pg_namespace n on n.oid=c.relnamespace
       join pg_catalog.pg_type t on t.oid=a.atttypid
      where n.nspname=$3
        and c.relkind in ('r', 'p')
        and c.relname in (select jsonb_array_elements_text($1::jsonb))
        and a.attnum > 0
        and not a.attisdropped
      order by c.relname,a.attnum`,
    [
      JSON.stringify([...byTable.keys()]),
      BLOB_PG_TYPE,
      PUBLIC_SCHEMA,
      JSON.stringify(
        Object.fromEntries(
          [...entityTables].map(([entity, table]) => [table, blobGuardFunctionName(entity)]),
        ),
      ),
    ],
  );
  const tables = new Set<string>();
  const columns = new Map<string, Set<string>>(
    entities.map((entity) => [entity, new Set<string>()]),
  );
  const blobColumns = new Map<string, Set<string>>(
    entities.map((entity) => [entity, new Set<string>()]),
  );
  for (const row of result.rows) {
    if (
      typeof row.tableName !== "string" ||
      typeof row.columnName !== "string" ||
      typeof row.isBlob !== "boolean"
    ) {
      return malformedResult();
    }
    const entity = byTable.get(row.tableName);
    if (entity === undefined) return malformedResult();
    tables.add(entity);
    columns.get(entity)!.add(row.columnName);
    if (row.isBlob) blobColumns.get(entity)!.add(row.columnName);
  }
  return { tables, columns, blobColumns };
}

function jsonStringArray(value: unknown): readonly string[] | undefined {
  let candidate = value;
  if (typeof value === "string") {
    try {
      candidate = JSON.parse(value);
    } catch {
      return undefined;
    }
  }
  return Array.isArray(candidate) && candidate.every((item) => typeof item === "string")
    ? Object.freeze([...candidate])
    : undefined;
}

function columnDefaultCorresponds(
  column: AnyPgColumn,
  observedDefault: unknown,
  identity: string,
): boolean {
  if (identity !== "") return observedDefault === null || observedDefault === undefined;
  if (column.default === undefined) {
    return observedDefault === null || observedDefault === undefined;
  }
  throw physicalFault("execute", "vehicle-failure");
}

function indexPredicateSql(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === "string") return value;
  throw physicalFault("execute", "vehicle-failure");
}

const foreignKeyActionCode = (action: string | undefined): string => {
  switch (action) {
    case undefined:
    case "no action":
      return "a";
    case "restrict":
      return "r";
    case "cascade":
      return "c";
    case "set null":
      return "n";
    case "set default":
      return "d";
    default:
      throw physicalFault("execute", "vehicle-failure");
  }
};

async function verifyCanonicalProjection(
  pg: PhysicalSqlExecutor,
  tables: readonly AnyPgTable[],
): Promise<void> {
  for (const table of tables) {
    const config = getTableConfig(table);
    const schema = config.schema ?? PUBLIC_SCHEMA;
    const columnRows = await pg.query(
      `select a.attname as "columnName",
              pg_catalog.format_type(a.atttypid,a.atttypmod) as "sqlType",
              a.attnotnull as "notNull",
              a.attidentity as "identity",
              pg_catalog.pg_get_expr(def.adbin, def.adrelid) as "columnDefault"
         from pg_catalog.pg_attribute a
         join pg_catalog.pg_class c on c.oid=a.attrelid
         join pg_catalog.pg_namespace n on n.oid=c.relnamespace
         left join pg_catalog.pg_attrdef def
           on def.adrelid=a.attrelid and def.adnum=a.attnum
        where n.nspname=$1 and c.relname=$2
          and c.relkind in ('r','p') and a.attnum>0 and not a.attisdropped
        order by a.attnum`,
      [schema, config.name],
    );
    const observedColumns = new Map(columnRows.rows.map((row) => [row.columnName, row]));
    const expectedColumnNames = new Set(config.columns.map((column) => column.name));
    if (
      observedColumns.size !== expectedColumnNames.size ||
      [...observedColumns.keys()].some(
        (name) => typeof name !== "string" || !expectedColumnNames.has(name),
      )
    ) {
      throw physicalFault("execute", "vehicle-failure");
    }
    for (const column of config.columns) {
      const observed = observedColumns.get(column.name);
      const expectedIdentity = column.generatedIdentity === undefined ? "" : "a";
      if (
        observed === undefined ||
        observed.sqlType !== column.getSQLType() ||
        observed.notNull !== column.notNull ||
        observed.identity !== expectedIdentity ||
        !columnDefaultCorresponds(column, observed.columnDefault, expectedIdentity)
      ) {
        throw physicalFault("execute", "vehicle-failure");
      }
    }

    const constraintRows = await pg.query(
      `select con.conname as "constraintName",con.contype as "constraintType",
              (select jsonb_agg(a.attname order by source.ord)
                 from unnest(con.conkey) with ordinality source(attnum,ord)
                 join pg_catalog.pg_attribute a
                   on a.attrelid=con.conrelid and a.attnum=source.attnum) as "columns",
              target_ns.nspname as "targetSchema",target.relname as "targetTable",
              (select jsonb_agg(a.attname order by destination.ord)
                 from unnest(con.confkey) with ordinality destination(attnum,ord)
                 join pg_catalog.pg_attribute a
                   on a.attrelid=con.confrelid and a.attnum=destination.attnum) as "targetColumns",
              con.confdeltype as "onDelete",con.confupdtype as "onUpdate"
         from pg_catalog.pg_constraint con
         join pg_catalog.pg_class source_table on source_table.oid=con.conrelid
         join pg_catalog.pg_namespace source_ns on source_ns.oid=source_table.relnamespace
         left join pg_catalog.pg_class target on target.oid=con.confrelid
         left join pg_catalog.pg_namespace target_ns on target_ns.oid=target.relnamespace
        where source_ns.nspname=$1 and source_table.relname=$2
          and con.contype in ('p','f','u','c')`,
      [schema, config.name],
    );
    const constraints = new Map(constraintRows.rows.map((row) => [row.constraintName, row]));
    const expectedConstraintNames = new Set([
      ...config.primaryKeys.map((key) => key.getName()),
      ...config.foreignKeys.map((key) => key.getName()),
    ]);
    if (
      constraints.size !== expectedConstraintNames.size ||
      [...constraints.keys()].some(
        (name) => typeof name !== "string" || !expectedConstraintNames.has(name),
      )
    ) {
      throw physicalFault("execute", "vehicle-failure");
    }
    for (const key of config.primaryKeys) {
      const observed = constraints.get(key.getName());
      const columns = jsonStringArray(observed?.columns);
      if (
        observed?.constraintType !== "p" ||
        columns === undefined ||
        columns.length !== key.columns.length ||
        !columns.every((column, index) => column === key.columns[index]?.name)
      ) {
        throw physicalFault("execute", "vehicle-failure");
      }
    }
    for (const key of config.foreignKeys) {
      const reference = key.reference();
      const target = getTableConfig(reference.foreignTable as AnyPgTable);
      const observed = constraints.get(key.getName());
      const columns = jsonStringArray(observed?.columns);
      const targetColumns = jsonStringArray(observed?.targetColumns);
      if (
        observed?.constraintType !== "f" ||
        columns === undefined ||
        targetColumns === undefined ||
        columns.length !== reference.columns.length ||
        targetColumns.length !== reference.foreignColumns.length ||
        !columns.every((column, index) => column === reference.columns[index]?.name) ||
        !targetColumns.every((column, index) => column === reference.foreignColumns[index]?.name) ||
        observed.targetSchema !== (target.schema ?? PUBLIC_SCHEMA) ||
        observed.targetTable !== target.name ||
        observed.onDelete !== foreignKeyActionCode(key.onDelete) ||
        observed.onUpdate !== foreignKeyActionCode(key.onUpdate)
      ) {
        throw physicalFault("execute", "vehicle-failure");
      }
    }

    const indexRows = await pg.query(
      `select index_table.relname as "indexName",
              idx.indisunique as "isUnique",
              idx.indisvalid as "isValid",
              idx.indisready as "isReady",
              am.amname as "accessMethod",
              pg_catalog.pg_get_expr(idx.indpred, idx.indrelid) as "predicate",
              pg_catalog.pg_get_expr(idx.indexprs, idx.indrelid) as "expressions",
              (
                select jsonb_agg(
                  case
                    when key.attnum = 0 then null
                    else attribute.attname
                  end
                  order by key.ord
                )
                from unnest(idx.indkey) with ordinality key(attnum, ord)
                left join pg_catalog.pg_attribute attribute
                  on attribute.attrelid=idx.indrelid and attribute.attnum=key.attnum
              ) as "columns"
         from pg_catalog.pg_index idx
         join pg_catalog.pg_class source_table on source_table.oid=idx.indrelid
         join pg_catalog.pg_namespace source_ns on source_ns.oid=source_table.relnamespace
         join pg_catalog.pg_class index_table on index_table.oid=idx.indexrelid
         join pg_catalog.pg_am am on am.oid=index_table.relam
        where source_ns.nspname=$1 and source_table.relname=$2
          and not idx.indisprimary`,
      [schema, config.name],
    );
    const indexes = new Map(indexRows.rows.map((row) => [row.indexName, row]));
    const expectedIndexNames = new Set(
      config.indexes.flatMap((tableIndex) =>
        typeof tableIndex.config.name === "string" ? [tableIndex.config.name] : [],
      ),
    );
    if (
      expectedIndexNames.size !== config.indexes.length ||
      indexes.size !== expectedIndexNames.size ||
      [...indexes.keys()].some((name) => typeof name !== "string" || !expectedIndexNames.has(name))
    ) {
      throw physicalFault("execute", "vehicle-failure");
    }
    for (const tableIndex of config.indexes) {
      const indexConfig = tableIndex.config as {
        readonly name?: string;
        readonly unique?: boolean;
        readonly columns: readonly { readonly name?: unknown }[];
        readonly where?: unknown;
        readonly using?: unknown;
      };
      const name = indexConfig.name;
      const expectedColumns = indexConfig.columns.map((column) => column.name);
      const observed = typeof name === "string" ? indexes.get(name) : undefined;
      const columns = jsonStringArray(observed?.columns);
      const expectedPredicate = indexPredicateSql(indexConfig.where);
      const expectedMethod = typeof indexConfig.using === "string" ? indexConfig.using : "btree";
      if (
        expectedColumns.some((column) => typeof column !== "string") ||
        observed?.isUnique !== Boolean(indexConfig.unique) ||
        observed?.isValid !== true ||
        observed?.isReady !== true ||
        observed?.accessMethod !== expectedMethod ||
        (observed?.predicate ?? null) !== expectedPredicate ||
        (observed?.expressions ?? null) !== null ||
        columns === undefined ||
        columns.length !== expectedColumns.length ||
        !columns.every((column, index) => column === expectedColumns[index])
      ) {
        throw physicalFault("execute", "vehicle-failure");
      }
    }
  }
}

async function missingCanonicalTables(
  pg: PhysicalSqlExecutor,
  tables: readonly AnyPgTable[],
): Promise<AnyPgTable[]> {
  if (tables.length === 0) return [];
  const observed = await pg.query(
    `select to_regclass(relation.name) is null as "missing"
       from jsonb_array_elements_text($1::jsonb) with ordinality as relation(name, ord)
      order by relation.ord`,
    [JSON.stringify(tables.map(canonicalRegclass))],
  );
  if (observed.rows.length !== tables.length) return malformedResult();
  return tables.filter((_, index) => {
    const missing = observed.rows[index]?.missing;
    if (typeof missing !== "boolean") return malformedResult();
    return missing;
  });
}

function canonicalRegclass(table: AnyPgTable): string {
  const config = getTableConfig(table);
  return `${config.schema ?? PUBLIC_SCHEMA}.${quoteIdentifier(config.name)}`;
}

async function createCanonicalTables(
  pg: PhysicalSqlExecutor,
  tables: readonly AnyPgTable[],
): Promise<void> {
  for (const table of tables) await pg.query(renderCanonicalTable(table));
  for (const table of tables) {
    for (const statement of renderCanonicalIndexes(table)) await pg.query(statement);
  }
  for (const table of tables) {
    for (const statement of renderCanonicalForeignKeys(table)) await pg.query(statement);
  }
}

function renderCanonicalTable(table: AnyPgTable): string {
  const config = getTableConfig(table);
  const columns = config.columns.map((column) => {
    let declaration = `${quoteIdentifier(column.name)} ${column.getSQLType()}`;
    const identity = column.generatedIdentity as { readonly type?: unknown } | undefined;
    if (identity !== undefined) {
      if (identity.type !== "always") throw physicalFault("execute", "vehicle-failure");
      declaration += " generated always as identity";
    } else if (column.default !== undefined) {
      throw physicalFault("execute", "vehicle-failure");
    }
    if (column.notNull) declaration += " not null";
    return declaration;
  });
  const primaryKeys = config.primaryKeys.map(
    (key) =>
      `constraint ${quoteIdentifier(key.getName())} primary key (${key.columns
        .map((column) => quoteIdentifier(column.name))
        .join(", ")})`,
  );
  return `create table ${qualifiedTable(table)} (\n  ${[...columns, ...primaryKeys].join(
    ",\n  ",
  )}\n)`;
}

function renderCanonicalIndexes(
  table: AnyPgTable,
  options: { readonly ifNotExists?: boolean } = {},
): readonly string[] {
  const config = getTableConfig(table);
  return config.indexes.map((tableIndex) => {
    const indexConfig = tableIndex.config as {
      readonly name?: string;
      readonly unique?: boolean;
      readonly columns: readonly { readonly name?: unknown }[];
      readonly where?: unknown;
      readonly using?: unknown;
    };
    const name = indexConfig.name;
    const columns = indexConfig.columns;
    if (
      name === undefined ||
      columns.some((column) => typeof column.name !== "string") ||
      indexConfig.where !== undefined ||
      (indexConfig.using !== undefined && indexConfig.using !== "btree")
    ) {
      throw physicalFault("execute", "vehicle-failure");
    }
    return `create ${indexConfig.unique ? "unique " : ""}index ${
      options.ifNotExists === true ? "if not exists " : ""
    }${quoteIdentifier(name)} on ${qualifiedTable(table)} (${columns
      .map((column) => quoteIdentifier((column as { readonly name: string }).name))
      .join(", ")})`;
  });
}

async function observedIndexNames(
  pg: PhysicalSqlExecutor,
  table: AnyPgTable,
): Promise<Set<string>> {
  const config = getTableConfig(table);
  const indexRows = await pg.query(
    `select index_table.relname as "indexName"
       from pg_catalog.pg_index idx
       join pg_catalog.pg_class source_table on source_table.oid=idx.indrelid
       join pg_catalog.pg_namespace source_ns on source_ns.oid=source_table.relnamespace
       join pg_catalog.pg_class index_table on index_table.oid=idx.indexrelid
      where source_ns.nspname=$1 and source_table.relname=$2
        and not idx.indisprimary`,
    [config.schema ?? PUBLIC_SCHEMA, config.name],
  );
  return new Set(
    indexRows.rows.flatMap((row) => (typeof row.indexName === "string" ? [row.indexName] : [])),
  );
}

async function convergeCanonicalIndexes(
  pg: PhysicalSqlExecutor,
  tables: readonly AnyPgTable[],
): Promise<void> {
  for (const table of tables) {
    if ((await missingCanonicalTables(pg, [table])).length > 0) continue;
    const observed = await observedIndexNames(pg, table);
    if (table === VERSION_ACTIVATIONS_TABLE) {
      // Serving may outlive a relaxed acceptance that history later rolls back.
      // A recapture can reuse its revision while producing a new complete record.
      for (const name of SUPERSEDED_VERSION_ACTIVATION_INDEXES) {
        if (observed.has(name)) {
          await pg.query(
            `drop index if exists ${quoteIdentifier(KARST_SCHEMA_NAME)}.${quoteIdentifier(name)}`,
          );
        }
      }
    }
    const statements = renderCanonicalIndexes(table, { ifNotExists: true });
    const config = getTableConfig(table);
    for (const [index, tableIndex] of config.indexes.entries()) {
      const name = tableIndex.config.name;
      if (typeof name !== "string") throw physicalFault("execute", "vehicle-failure");
      if (observed.has(name)) continue;
      await pg.query(statements[index]!);
    }
  }
}

const KARST_TABLE_ROSTER: readonly AnyPgTable[] = Object.freeze(
  Object.values(KARST_TABLES).map((table) => table as unknown as AnyPgTable),
);
const KARST_SCHEMA_STATE_PREFIX = "server-host-karst-tables:v1:";
let expectedKarstSchemaStateValue: string | undefined;

/**
 * Digest of the Karst-owned schema this build expects, derived from the same
 * definitions that render its DDL. It changes exactly when that schema does.
 */
function expectedKarstSchemaState(): string {
  if (expectedKarstSchemaStateValue !== undefined) return expectedKarstSchemaStateValue;
  const rendered = JSON.stringify({
    tables: KARST_TABLE_ROSTER.map((table) => [
      renderCanonicalTable(table),
      ...renderCanonicalIndexes(table),
      ...renderCanonicalForeignKeys(table),
    ]),
    supersededVersionActivationIndexes: SUPERSEDED_VERSION_ACTIVATION_INDEXES,
  });
  expectedKarstSchemaStateValue = `${KARST_SCHEMA_STATE_PREFIX}${bytesToHex(
    sha256(new TextEncoder().encode(rendered)),
  )}`;
  return expectedKarstSchemaStateValue;
}

/**
 * The schema-state marker is the comment on `karst.version_activations`, a
 * server-host-owned Karst table; the `karst` schema comment belongs to the
 * project-service worker boot DDL. A row would need its table to exist before
 * the read, while one catalog read returns this comment, or null when the
 * table or the marker is absent. Comments are transactional, so the marker
 * commits or rolls back with the DDL it describes.
 */
async function readKarstSchemaState(pg: PhysicalSqlExecutor): Promise<string | null> {
  const observed = await pg.query(
    `select pg_catalog.obj_description(to_regclass($1), 'pg_class') as "state"`,
    [canonicalRegclass(VERSION_ACTIVATIONS_TABLE)],
  );
  if (observed.rows.length !== 1) return malformedResult();
  const state = observed.rows[0]?.state;
  if (state !== null && typeof state !== "string") return malformedResult();
  return state;
}

/** Callers write the marker in the transaction that established the schema. */
async function writeKarstSchemaState(pg: PhysicalSqlExecutor): Promise<void> {
  const state = expectedKarstSchemaState();
  if (!/^[a-z0-9:-]+$/u.test(state)) throw physicalFault("execute", "vehicle-failure");
  await pg.query(`comment on table ${qualifiedTable(VERSION_ACTIVATIONS_TABLE)} is '${state}'`);
}

/**
 * Establish the Karst-owned schema once per opened database. A matching
 * marker proves an earlier transaction converged and verified this exact
 * schema. Otherwise converge and verify it, then write the marker in the same
 * transaction. Returns false when no Karst table exists yet: creation owns
 * that database's first marker.
 */
async function establishKarstSchema(pg: PhysicalSqlExecutor): Promise<boolean> {
  if ((await readKarstSchemaState(pg)) === expectedKarstSchemaState()) return true;
  const missing = await missingCanonicalTables(pg, KARST_TABLE_ROSTER);
  if (missing.length === KARST_TABLE_ROSTER.length) return false;
  await convergeCanonicalIndexes(pg, KARST_TABLE_ROSTER);
  await verifyCanonicalProjection(pg, KARST_TABLE_ROSTER);
  await writeKarstSchemaState(pg);
  return true;
}

function renderCanonicalForeignKeys(table: AnyPgTable): readonly string[] {
  return getTableConfig(table).foreignKeys.map((key) => {
    const reference = key.reference();
    const target = reference.foreignTable as AnyPgTable;
    let statement = `alter table ${qualifiedTable(table)} add constraint ${quoteIdentifier(
      key.getName(),
    )} foreign key (${reference.columns.map((column) => quoteIdentifier(column.name)).join(", ")}) references ${qualifiedTable(
      target,
    )} (${reference.foreignColumns.map((column) => quoteIdentifier(column.name)).join(", ")})`;
    if (key.onDelete !== undefined) statement += ` on delete ${key.onDelete}`;
    if (key.onUpdate !== undefined) statement += ` on update ${key.onUpdate}`;
    return statement;
  });
}

/**
 * Install each bound entity's guard over exactly its declared blob columns. A
 * guarded column the declaration no longer names leaves the guard only when the
 * retained registry holds it as a blob field; its refs stay attached until
 * column cleanup. Entities outside the bound declarations keep their guard.
 */
async function convergeBlobGuards(
  pg: PhysicalSqlExecutor,
  { declarations, registered, tableOf, retainedBlobFields, lockEntities }: BlobGuardConvergence,
): Promise<ReadonlyMap<string, readonly string[]>> {
  const declared = new Map(declarations.map((entity) => [entity.name, declaredBlobFields(entity)]));
  const names = [...new Set([...declared.keys(), ...registered])].sort();
  const installedInventory = new Map<string, readonly string[]>(
    names.map((entity) => [entity, Object.freeze([] as string[])]),
  );
  if (names.length === 0) return installedInventory;

  await pg.query(
    `select set_config('lock_timeout', $1, true), set_config('statement_timeout', $2, true)`,
    ["2000ms", "10000ms"],
  );
  await lockEntities(names);

  const entityTables = new Map(names.map((entity) => [entity, tableOf(entity)]));
  const physical = await readBoundBlobInventory(pg, entityTables);
  for (const entity of registered) {
    if (!physical.tables.has(entity)) {
      throw physicalFault("execute", "vehicle-failure");
    }
  }
  // Read only when a guarded column is no longer declared: it must be retained.
  let retainedBlobs: ReadonlySet<string> | undefined;
  const isRetainedBlob = async (entity: string, column: string): Promise<boolean> => {
    retainedBlobs ??= await retainedBlobFields();
    return retainedBlobs.has(`${entity}\u0000${column}`);
  };

  for (const entity of names) {
    if (!physical.tables.has(entity)) continue;
    const guarded = physical.blobColumns.get(entity) ?? new Set<string>();
    const intended = declared.get(entity);
    if (intended === undefined) {
      installedInventory.set(entity, Object.freeze([...guarded].sort()));
      continue;
    }
    const existing = physical.columns.get(entity) ?? new Set<string>();
    const fields = intended.filter((field) => existing.has(field));
    for (const column of guarded) {
      if (!fields.includes(column) && !(await isRetainedBlob(entity, column))) {
        throw physicalFault("execute", "vehicle-failure");
      }
    }
    if (fields.length > 0 || guarded.size > 0) {
      await pg.query(emitBlobGuardDdl(entity, fields));
      installedInventory.set(entity, Object.freeze([...fields]));
    }
  }
  return installedInventory;
}

/**
 * PostgreSQL 18 records each NOT NULL as a constraint named
 * `<table>_<column>_not_null`, and a table or column rename keeps that
 * name. Rename the ones that still carry a renamed table's or column's
 * old name. PostgreSQL 16 has no such constraints, so nothing matches.
 */
async function renameNotNullConstraints(
  pg: PhysicalSqlExecutor,
  renames: readonly ShapeRename[],
): Promise<void> {
  const tableFrom = new Map<string, string>();
  const columnFrom = new Map<string, string>();
  for (const rename of renames) {
    if (rename.kind === "entity") tableFrom.set(rename.to.toLowerCase(), rename.from.toLowerCase());
    else columnFrom.set(`${rename.entity.toLowerCase()}\u0000${rename.to}`, rename.from);
  }
  const tables = new Set([
    ...tableFrom.keys(),
    ...renames.flatMap((rename) => (rename.kind === "field" ? [rename.entity.toLowerCase()] : [])),
  ]);
  for (const table of [...tables].sort()) {
    const qualified = `${quoteIdentifier(PUBLIC_SCHEMA)}.${quoteIdentifier(table)}`;
    const observed = await pg.query(
      `select c.conname as "name", a.attname as "column"
         from pg_catalog.pg_constraint c
         join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
        where c.conrelid = to_regclass($1) and c.contype = 'n'
        order by c.conname`,
      [qualified],
    );
    for (const row of observed.rows) {
      const name = String(row.name);
      const column = String(row.column);
      const before = `${tableFrom.get(table) ?? table}_${columnFrom.get(`${table}\u0000${column}`) ?? column}_not_null`;
      const after = `${table}_${column}_not_null`;
      if (name !== before || before === after) continue;
      await pg.query(
        `alter table ${qualified} rename constraint ${quoteIdentifier(before)} to ${quoteIdentifier(after)}`,
      );
    }
  }
}

async function withBlobWritePermit<T>(
  client: PhysicalSqlExecutor,
  permit: BlobWritePermit,
  write: () => Promise<T>,
): Promise<T> {
  if (permit.physicalBlobFields.length === 0) return write();
  const fields = [...new Set(permit.physicalBlobFields)].sort();
  const project = (refs: BlobRefValues): Record<string, string | null> =>
    Object.fromEntries(fields.map((field) => [field, refs[field] ?? null]));
  await client.query(BLOB_WRITE_PERMIT_SQL, [
    JSON.stringify({
      entity: permit.entity,
      rowId: permit.rowId,
      physicalBlobFields: fields,
      expectedOldBlobRefs: project(permit.expectedOldBlobRefs),
      expectedNewBlobRefs: project(permit.expectedNewBlobRefs),
    }),
  ]);
  try {
    const result = await write();
    await client.query(RESET_BLOB_WRITE_PERMIT_SQL);
    return result;
  } catch (error) {
    await client.query(RESET_BLOB_WRITE_PERMIT_SQL).catch(() => {});
    throw error;
  }
}

async function currentTransactionIdentity(pg: PhysicalSqlExecutor): Promise<SubstrateTxn> {
  const { rows } = await pg.query("select pg_current_wal_insert_lsn() as lsn");
  const lsn = rows.length === 1 ? rows[0]?.lsn : undefined;
  if (typeof lsn !== "string") return malformedResult();
  try {
    return Object.freeze({ kind: "pg-lsn", value: normalizeLsn(lsn) });
  } catch {
    return malformedResult();
  }
}

async function relationPresent(pg: PhysicalSqlExecutor, name: string): Promise<boolean> {
  const observed = await pg.query(`select to_regclass($1) is not null as "present"`, [name]);
  const present = observed.rows.length === 1 ? observed.rows[0]?.present : undefined;
  return typeof present === "boolean" ? present : malformedResult();
}

async function databaseKind(pg: PhysicalSqlExecutor): Promise<"empty" | "realized"> {
  const observed = await pg.query(
    `select exists (
              select 1
                from jsonb_array_elements_text($1::jsonb) as relation(name)
               where to_regclass(relation.name) is not null
            ) or exists (
              select 1
                from pg_catalog.pg_class c
                join pg_catalog.pg_namespace n on n.oid = c.relnamespace
               where n.nspname = $2 and c.relkind in ('r', 'p')
            ) as "realized"`,
    [JSON.stringify(KARST_TABLE_ROSTER.map(canonicalRegclass)), PUBLIC_SCHEMA],
  );
  const realized = observed.rows.length === 1 ? observed.rows[0]?.realized : undefined;
  if (typeof realized !== "boolean") return malformedResult();
  return realized ? "realized" : "empty";
}

async function referencingTables(
  pg: PhysicalSqlExecutor,
  entity: string,
): Promise<readonly string[]> {
  const observed = await pg.query(
    `select distinct c.relname as "table"
       from pg_catalog.pg_constraint k
       join pg_catalog.pg_class c on c.oid = k.conrelid
      where k.contype = 'f' and k.confrelid = to_regclass($1) and k.conrelid <> k.confrelid`,
    [entityTableName(entity)],
  );
  return observed.rows.map((row) =>
    typeof row.table === "string" ? row.table : malformedResult(),
  );
}

async function readRetainedReferenceRows(pg: PhysicalSqlExecutor): Promise<PhysicalRows> {
  const { rows } = await pg.query(
    `select to_regclass('karst.retained_storage') is not null as "present"`,
  );
  if (rows[0]?.present !== true) return [];
  return (await pg.query(RETAINED_REFERENCE_ROWS_SQL)).rows;
}

/**
 * An application write holds every image entity's shape lock shared. Activation holds the same locks
 * exclusively, so it cannot commit between this read and the transaction's writes. Two statements:
 * the read needs a snapshot taken after the lock is granted.
 */
async function readImageShapeRows(
  pg: PhysicalSqlExecutor,
  entities: readonly string[],
): Promise<PhysicalRows> {
  const names = JSON.stringify(entities);
  const locked = await pg.query(
    `select pg_advisory_xact_lock_shared(hashtextextended(name, 0)) as locked
       from jsonb_array_elements_text($1::jsonb) as entity(name)`,
    [names],
  );
  if (locked.rows.length !== entities.length) return malformedResult();
  const current = await pg.query(
    `select 'shape' as "kind", entity, "contentId" as "value" from (
        select distinct on (entity) entity, "contentId" from karst.shape_registry
         where entity in (select jsonb_array_elements_text($1::jsonb))
         order by entity, lsn desc, ordinal desc) current
      union all
      select 'retained-blob', entity, field from karst.retained_storage
       where entity in (select jsonb_array_elements_text($1::jsonb))
         and field <> '' and declaration->'type'->>'kind' = 'blob'
      union all ${RETAINED_REFERENCE_ROWS_SQL}`,
    [names],
  );
  return current.rows;
}

const ACTIVATION_ROW_JSON = `json_build_object('moduleId', "moduleId", 'acceptedHead', "acceptedHead",
  'acceptedRevisionId', "acceptedRevisionId", 'acceptedRecordId', "acceptedRecordId",
  'rowRules', "rowRules", 'renames', "renames")`;

/** `PhysicalEngine.successorCatalogSql`: each part a `json_agg`, `[]` when it has no row. */
const SUCCESSOR_CATALOG_SQL = `select json_build_object(
  'latest', (select coalesce(json_agg(${ACTIVATION_ROW_JSON}), '[]') from (
      select * from karst.version_activations where "tenantId" = $1
       order by "activatedSeq" desc limit 1) latest),
  'exact', (select coalesce(json_agg(${ACTIVATION_ROW_JSON}), '[]') from karst.version_activations
      where "tenantId" = $1 and "acceptedRecordId" = $2),
  'roster', (select coalesce(json_agg(json_build_object('entity', entity, 'ordinal', ordinal,
        'contentId', "contentId", 'lsn', lsn::text) order by entity, lsn desc, ordinal desc), '[]')
      from karst.shape_registry),
  'retainedFields', (select coalesce(json_agg(json_build_object('entity', entity, 'field', field,
        'declaration', declaration, 'lsn', lsn::text) order by entity, field), '[]')
      from karst.retained_storage where field <> ''),
  'retainedEntities', (select coalesce(json_agg(json_build_object('entity', entity,
        'declaration', declaration, 'lsn', lsn::text) order by entity), '[]')
      from karst.retained_storage where field = '')
)::text as "catalog"`;

const onlyKey = (row: Readonly<Record<string, unknown>>, key: string): boolean =>
  Object.keys(row).length === 1 && Object.hasOwn(row, key);

/** The Postgres engine, for a `pg` server and for PGlite alike. */
export const pgPhysicalEngine: PhysicalEngine = Object.freeze({
  collectionDialect,
  karstTables: KARST_TABLES as unknown as PhysicalEngine["karstTables"],
  entityTables: (projection: ShapeProjection) =>
    projection.drizzleTables as unknown as Readonly<Record<string, Table>>,
  kitTables: (projection: ShapeProjection) => projection.kit.tables as unknown as readonly Table[],
  qualifiedTable: (table: Table) => qualifiedTable(table as AnyPgTable),
  entityTableName,
  controlTableName: (table: string) =>
    `${quoteIdentifier(KARST_SCHEMA_NAME)}.${quoteIdentifier(table)}`,
  storage: Object.freeze({
    ledger: LEDGER_SQL,
    permitStatements: Object.freeze([BLOB_WRITE_PERMIT_SQL, RESET_BLOB_WRITE_PERMIT_SQL]),
    controlRowsValid(text: string, values: readonly unknown[], rows: PhysicalRows) {
      if (text === LEDGER_SQL.advisoryHashLock) return onlyKey(rows[0]!, "pg_advisory_xact_lock");
      if (text === BLOB_WRITE_PERMIT_SQL) {
        return (
          values.length === 1 &&
          typeof values[0] === "string" &&
          rows.length === 1 &&
          onlyKey(rows[0]!, "set_config") &&
          rows[0]!.set_config === values[0]
        );
      }
      if (text === RESET_BLOB_WRITE_PERMIT_SQL) {
        return (
          values.length === 0 &&
          rows.length === 1 &&
          onlyKey(rows[0]!, "set_config") &&
          rows[0]!.set_config === ""
        );
      }
      if (text === LEDGER_SQL.setRefDetachGuc || text === LEDGER_SQL.resetRefDetachGuc) {
        return (
          rows.length === 1 && onlyKey(rows[0]!, "set_config") && rows[0]!.set_config === values[1]
        );
      }
      return undefined;
    },
  }),

  async prepareSession(executor: ClaimedDatabaseSessionExecutor): Promise<void> {
    await executor.execute({
      sql: "SET LOCAL search_path = public",
      params: [],
      result: "rows",
    });
  },
  drizzle: (rows) =>
    drizzle(
      async (statement, params, method) => ({
        rows: await rows(statement, params, method === "all" ? "array" : "object"),
      }),
      { codecs: nodePgCodecs },
    ) as unknown as PhysicalDrizzle,

  jsonNull: sql`'null'::jsonb`,
  rowLockClause: sql`for update`,
  lockSelectedRows: (select: PhysicalSelect) =>
    (select as unknown as { for(strength: "update"): PhysicalSelect }).for("update"),
  textOf: (expression: string) => `${expression}::text`,
  jsonTextList: (index: number) => `select jsonb_array_elements_text($${index}::jsonb)`,
  enumSet: ENUM_SET_SQL.postgres,
  blobRefOf: (column: string) => `${column}->>'ref'`,
  typedValue(kind, value, index) {
    switch (kind) {
      case "date":
        return { sql: `to_timestamp($${index}::double precision / 1000)`, param: value };
      case "number":
        return { sql: `$${index}::double precision`, param: value };
      case "boolean":
        return { sql: `$${index}::boolean`, param: value };
      case "string":
      case "enum":
        return { sql: `$${index}::text`, param: value };
      case "reference":
        return { sql: `$${index}::uuid`, param: value };
      case "json":
      case "blob":
      case "enum-set":
        return { sql: `$${index}::jsonb`, param: JSON.stringify(value) };
    }
  },

  positionValue: async () => sql`pg_current_wal_insert_lsn()`,
  normalizePosition: normalizeLsn,
  currentTransactionIdentity,

  takeShapeLocks,
  async lockTableExclusive(pg: PhysicalSqlExecutor, table: string): Promise<void> {
    await pg.query(`lock table ${table} in access exclusive mode`);
  },

  relationPresent,
  databaseKind,
  successorCatalogSql: SUCCESSOR_CATALOG_SQL,
  async createTables(pg: PhysicalSqlExecutor, tables: readonly Table[]): Promise<void> {
    await pg.query(`create schema if not exists ${quoteIdentifier(PUBLIC_SCHEMA)}`);
    await pg.query(`create schema if not exists ${quoteIdentifier(KARST_SCHEMA_NAME)}`);
    await createCanonicalTables(pg, tables as readonly AnyPgTable[]);
  },
  verifyTables: (pg: PhysicalSqlExecutor, tables: readonly Table[]) =>
    verifyCanonicalProjection(pg, tables as readonly AnyPgTable[]),
  async tableColumns(pg: PhysicalSqlExecutor, table: Table): Promise<ReadonlySet<string>> {
    const observed = await pg.query(
      `select attname as name from pg_catalog.pg_attribute
      where attrelid=to_regclass($1) and attnum > 0 and not attisdropped`,
      [qualifiedTable(table as AnyPgTable)],
    );
    return new Set(observed.rows.map((row) => String(row.name)));
  },
  referencingTables,
  establishKarstSchema,
  writeKarstSchemaState,

  renameDerivedConstraints: renameNotNullConstraints,
  async dropColumns(
    pg: PhysicalSqlExecutor,
    table: string,
    columns: readonly string[],
  ): Promise<void> {
    await pg.query(
      `alter table ${table} ${columns
        .map((column) => `drop column ${quoteIdentifier(column)}`)
        .join(", ")}`,
    );
  },
  async dropTables(pg: PhysicalSqlExecutor, tables: readonly string[]): Promise<void> {
    await pg.query(`drop table ${tables.join(", ")}`);
  },

  readRetainedReferenceRows,
  readImageShapeRows,

  readBlobInventory: readBoundBlobInventory,
  convergeBlobGuards,
  async dropBlobGuard(pg: PhysicalSqlExecutor, entity: string): Promise<void> {
    await pg.query(emitBlobGuardDdl(entity, []));
  },
  withBlobWritePermit,
} satisfies PhysicalEngine);
