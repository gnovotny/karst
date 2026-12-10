/**
 * The SQLite physical engine. Every transaction holds `BEGIN IMMEDIATE`, which excludes every other
 * writer in every process, so nothing here locks: a writer's reads are current, a snapshot keeps its
 * own shape, and activation cannot commit between a writer's shape read and its writes.
 *
 * A table's shape is read from SQLite's own catalog. SQLite keeps no constraint names, and writes
 * here report none, so every check is structural. A statement that rebuilds a table runs in a
 * transaction with `foreignKeys: "checked-at-commit"`.
 */
import { bytesToHex, sha256 } from "@karst/crypto";
import { canonicalJsonText } from "@karst/crypto/canonical-json";
import { collectionDialect, sqliteTablesOf } from "@karst/db/collection-dialect-sqlite";
import {
  declaredBlobFields,
  ENUM_SET_SQL,
  type KARST_TABLES,
  type ShapeProjection,
  type SubstrateTxn,
} from "@karst/db/shape";
import { sql, type SQL, type Table } from "drizzle-orm";
import { nodeSQLiteCodecs } from "drizzle-orm/node-sqlite/codecs";
import {
  getTableConfig,
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
  type AnySQLiteTable,
} from "drizzle-orm/sqlite-core";
import { drizzle } from "drizzle-orm/sqlite-proxy";

import {
  malformedResult,
  physicalFault,
  type PhysicalBlobInventory,
  type PhysicalDrizzle,
  type PhysicalEngine,
  type PhysicalRows,
  type PhysicalSelect,
  type PhysicalSqlExecutor,
} from "./physical-engine.js";
import { SQLITE_KARST_SCHEMA_KEY, SQLITE_POSITION_KEY } from "./sqlite-boot-ddl.js";
import { SQLITE_STORAGE_STATEMENTS } from "./storage/sqlite.js";

const KARST_PREFIX = "karst_";

const quoteIdentifier = (value: string): string => `"${value.replaceAll('"', '""')}"`;

const json = (name: string) => text(name, { mode: "json" });

/** `KARST_TABLES` on SQLite: `jsonb` is JSON text, `pg_lsn` a position, the bigints are integers. */
const SQLITE_KARST_TABLES = Object.freeze({
  versionActivations: sqliteTable(
    `${KARST_PREFIX}version_activations`,
    {
      tenantId: text("tenantId").notNull(),
      moduleId: text("moduleId").notNull(),
      acceptedHead: json("acceptedHead").notNull(),
      acceptedRevisionId: text("acceptedRevisionId").notNull(),
      acceptedRecordId: text("acceptedRecordId").notNull(),
      buildInputs: json("buildInputs"),
      rowRules: json("rowRules"),
      renames: json("renames"),
      lsn: text("lsn").notNull(),
      activatedSeq: integer("activatedSeq").primaryKey({ autoIncrement: true }),
    },
    (table) => [
      uniqueIndex(`${KARST_PREFIX}version_activations_tenant_record_unique`).on(
        table.tenantId,
        table.acceptedRecordId,
      ),
    ],
  ),
  shapeRegistry: sqliteTable(`${KARST_PREFIX}shape_registry`, {
    entity: text("entity").notNull(),
    ordinal: integer("ordinal").notNull(),
    contentId: text("contentId").notNull(),
    lsn: text("lsn").notNull(),
  }),
  retainedStorage: sqliteTable(
    `${KARST_PREFIX}retained_storage`,
    {
      entity: text("entity").notNull(),
      field: text("field").notNull(),
      declaration: json("declaration").notNull(),
      lsn: text("lsn").notNull(),
      drop: text("drop"),
    },
    (table) => [
      primaryKey({ name: "retained_storage_pkey", columns: [table.entity, table.field] }),
    ],
  ),
  rowRuleApplications: sqliteTable(
    `${KARST_PREFIX}row_rule_applications`,
    {
      tenantId: text("tenantId").notNull(),
      acceptedRecordId: text("acceptedRecordId").notNull(),
      changes: json("changes").notNull(),
      lsn: text("lsn").notNull(),
    },
    (table) => [
      primaryKey({
        name: "row_rule_applications_pkey",
        columns: [table.tenantId, table.acceptedRecordId],
      }),
    ],
  ),
  requestRecords: sqliteTable(`${KARST_PREFIX}request_records`, {
    requestId: text("requestId").notNull(),
    tenantId: text("tenantId").notNull(),
    route: text("route").notNull(),
    v: text("v").notNull(),
    pins: json("pins"),
    meters: json("meters"),
    substrateTxn: json("substrateTxn"),
    outcome: text("outcome").notNull(),
    argsHash: text("argsHash").notNull(),
    pin: json("pin"),
    capture: text("capture"),
    tape: json("tape"),
    args: json("args"),
  }),
  changeStreamHeads: sqliteTable(
    `${KARST_PREFIX}change_stream_heads`,
    {
      streamId: text("streamId").notNull(),
      incarnation: text("incarnation").notNull(),
      head: integer("head").notNull(),
      floor: integer("floor").notNull(),
    },
    (table) => [primaryKey({ name: "change_stream_heads_pkey", columns: [table.streamId] })],
  ),
  changeFacts: sqliteTable(
    `${KARST_PREFIX}change_facts`,
    {
      streamId: text("streamId").notNull(),
      incarnation: text("incarnation").notNull(),
      position: integer("position").notNull(),
      ordinal: integer("ordinal").notNull(),
      kind: text("kind").notNull(),
      scope: text("scope"),
    },
    (table) => [
      primaryKey({
        name: "change_facts_pkey",
        columns: [table.streamId, table.incarnation, table.position, table.ordinal],
      }),
      index(`${KARST_PREFIX}change_facts_stream_position_idx`).on(
        table.streamId,
        table.incarnation,
        table.position,
      ),
    ],
  ),
} satisfies Record<keyof typeof KARST_TABLES, AnySQLiteTable>);

const KARST_TABLE_ROSTER: readonly AnySQLiteTable[] = Object.freeze(
  Object.values(SQLITE_KARST_TABLES),
);

function tableName(table: Table): string {
  return quoteIdentifier(getTableConfig(table as AnySQLiteTable).name);
}

/** A table's statements. SQLite has no `add constraint`, so its foreign keys are in `create table`. */
function renderTable(table: AnySQLiteTable): readonly string[] {
  const config = getTableConfig(table);
  const columns = config.columns.map((column) => {
    let declaration = `${quoteIdentifier(column.name)} ${column.getSQLType()}`;
    if (column.primary) declaration += " primary key";
    if ((column as { readonly autoIncrement?: boolean }).autoIncrement === true) {
      declaration += " autoincrement";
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
  const foreignKeys = config.foreignKeys.map((key) => {
    const { columns: own, foreignTable, foreignColumns } = key.reference();
    return (
      `constraint ${quoteIdentifier(key.getName())} foreign key (${own
        .map((column) => quoteIdentifier(column.name))
        .join(", ")}) references ${tableName(foreignTable)} (${foreignColumns
        .map((column) => quoteIdentifier(column.name))
        .join(", ")})` + (key.onDelete === undefined ? "" : ` on delete ${key.onDelete}`)
    );
  });
  return [
    `create table ${tableName(table)} (\n  ${[...columns, ...primaryKeys, ...foreignKeys].join(",\n  ")}\n) strict`,
    ...config.indexes.map((tableIndex) => {
      const { name, unique, columns: indexed } = tableIndex.config;
      return `create ${unique ? "unique " : ""}index ${quoteIdentifier(name)} on ${tableName(table)} (${indexed
        .map((column) => quoteIdentifier((column as { readonly name: string }).name))
        .join(", ")})`;
    }),
  ];
}

const karstSchemaState = (): string =>
  `server-host-karst-tables:sqlite:v1:${bytesToHex(
    sha256(new TextEncoder().encode(JSON.stringify(KARST_TABLE_ROSTER.map(renderTable)))),
  )}`;

async function readKarstSchemaState(client: PhysicalSqlExecutor): Promise<unknown> {
  const { rows } = await client.query(`select value from karst_control where key = $1`, [
    SQLITE_KARST_SCHEMA_KEY,
  ]);
  return rows[0]?.value;
}

async function writeKarstSchemaState(client: PhysicalSqlExecutor): Promise<void> {
  await client.query(
    `insert into karst_control (key, value) values ($1, $2)
       on conflict (key) do update set value = excluded.value`,
    [SQLITE_KARST_SCHEMA_KEY, karstSchemaState()],
  );
}

/** Names as `sqlite_schema` holds them: a table's quoted name, unquoted. */
function storedName(name: string): string {
  return name.startsWith('"') && name.endsWith('"')
    ? name.slice(1, -1).replaceAll('""', '"')
    : name;
}

async function relationPresent(client: PhysicalSqlExecutor, name: string): Promise<boolean> {
  const { rows } = await client.query(
    `select 1 as "present" from sqlite_schema where type = 'table' and name = $1`,
    [storedName(name)],
  );
  return rows.length === 1;
}

async function anyKarstTable(client: PhysicalSqlExecutor): Promise<boolean> {
  const { rows } = await client.query(
    `select 1 as "present" from sqlite_schema
      where type = 'table' and name in (select value from json_each($1)) limit 1`,
    [JSON.stringify(KARST_TABLE_ROSTER.map((table) => getTableConfig(table).name))],
  );
  return rows.length === 1;
}

/** The next position. It rolls back with its transaction, and sorts lexically as 16 hex digits. */
async function nextPosition(client: PhysicalSqlExecutor): Promise<string> {
  const { rows } = await client.query(
    `update karst_control set value = value + 1 where key = $1 returning value`,
    [SQLITE_POSITION_KEY],
  );
  const value = rows.length === 1 ? rows[0]?.value : undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 1) {
    return malformedResult();
  }
  return value.toString(16).padStart(16, "0");
}

const ACTIVATION_ROW_JSON = `json_object('moduleId', "moduleId", 'acceptedHead', json("acceptedHead"),
  'acceptedRevisionId', "acceptedRevisionId", 'acceptedRecordId', "acceptedRecordId",
  'rowRules', json("rowRules"), 'renames', json("renames"))`;

/**
 * `PhysicalEngine.successorCatalogSql`. `json()` marks each part and activation column as JSON, so
 * `json_object` nests it rather than quoting it as text. A declaration stays text, as the single
 * reads return it.
 */
const SUCCESSOR_CATALOG_SQL = `select json_object(
  'latest', json((select json_group_array(${ACTIVATION_ROW_JSON}) from (
      select * from karst_version_activations where "tenantId" = $1
       order by "activatedSeq" desc limit 1))),
  'exact', json((select json_group_array(${ACTIVATION_ROW_JSON}) from karst_version_activations
      where "tenantId" = $1 and "acceptedRecordId" = $2)),
  'roster', json((select json_group_array(json_object('entity', entity, 'ordinal', ordinal,
        'contentId', "contentId", 'lsn', cast(lsn as text)) order by entity, lsn desc, ordinal desc)
      from karst_shape_registry)),
  'retainedFields', json((select json_group_array(json_object('entity', entity, 'field', field,
        'declaration', declaration, 'lsn', cast(lsn as text)) order by entity, field)
      from karst_retained_storage where field <> '')),
  'retainedEntities', json((select json_group_array(json_object('entity', entity,
        'declaration', declaration, 'lsn', cast(lsn as text)) order by entity)
      from karst_retained_storage where field = ''))
) as "catalog"`;

/** `target` is the referenced entity: this engine's write checks probe by it, having no names. */
const RETAINED_REFERENCE_ROWS_SQL = `
  select 'retained-entity' as "kind", entity, '' as "value", null as "target"
    from karst_retained_storage where field = ''
  union all
  select 'retained-reference', entity, field, declaration ->> '$.type.entity'
    from karst_retained_storage
   where field <> '' and declaration ->> '$.type.kind' = 'reference'
  union all
  select 'retained-entity-reference', retained.entity, declared.key,
         declared.value ->> '$.type.entity'
    from karst_retained_storage retained, json_each(retained.declaration, '$.fields') declared
   where retained.field = '' and declared.value ->> '$.type.kind' = 'reference'`;

const onlyKey = (row: Readonly<Record<string, unknown>>, key: string): boolean =>
  Object.keys(row).length === 1 && Object.hasOwn(row, key);

const PROJECT_TABLES = new WeakMap<ShapeProjection, Readonly<Record<string, Table>>>();

function entityTables(projection: ShapeProjection): Readonly<Record<string, Table>> {
  let tables = PROJECT_TABLES.get(projection);
  if (tables === undefined) {
    try {
      tables = sqliteTablesOf(projection) as unknown as Readonly<Record<string, Table>>;
    } catch {
      // This runs after the session is claimed, so the failure has to be a coded one.
      throw physicalFault("bind", "vehicle-failure");
    }
    PROJECT_TABLES.set(projection, tables);
  }
  return tables;
}

/** What `sqlite_schema` holds of a table: its columns, foreign keys and created indexes. */
async function verifyTable(client: PhysicalSqlExecutor, table: AnySQLiteTable): Promise<void> {
  const config = getTableConfig(table);
  const keyed = new Set(config.primaryKeys.flatMap((key) => key.columns.map(({ name }) => name)));
  const sorted = (entries: readonly string[]): string => JSON.stringify([...entries].sort());
  // A real column holding an integer depends on this, and a rebuild can lose it silently.
  const { rows: listed } = await client.query(
    `select "strict" from pragma_table_list($1) where schema = 'main'`,
    [config.name],
  );
  if (listed.length !== 1 || listed[0]!.strict !== 1) {
    throw physicalFault("execute", "vehicle-failure");
  }
  const { rows: columns } = await client.query(
    `select name, type, "notnull", pk from pragma_table_xinfo($1) where hidden = 0`,
    [config.name],
  );
  const { rows: foreignKeys } = await client.query(
    `select "from", "table", "to", on_delete from pragma_foreign_key_list($1)`,
    [config.name],
  );
  const { rows: indexes } = await client.query(
    `select list.name, list."unique", group_concat(info.name) as columns
       from pragma_index_list($1) list, pragma_index_info(list.name) info
      where list.origin = 'c' group by list.name`,
    [config.name],
  );
  const exact =
    sorted(
      columns.map((row) =>
        JSON.stringify([
          row.name,
          String(row.type).toLowerCase(),
          row.notnull === 1,
          Number(row.pk) > 0,
        ]),
      ),
    ) ===
      sorted(
        config.columns.map((column) =>
          JSON.stringify([
            column.name,
            column.getSQLType().toLowerCase(),
            column.notNull,
            column.primary || keyed.has(column.name),
          ]),
        ),
      ) &&
    sorted(
      foreignKeys.map((row) =>
        JSON.stringify([row.from, row.table, row.to, String(row.on_delete).toLowerCase()]),
      ),
    ) ===
      sorted(
        config.foreignKeys.map((key) => {
          const { columns: own, foreignTable, foreignColumns } = key.reference();
          return JSON.stringify([
            own[0]!.name,
            getTableConfig(foreignTable).name,
            foreignColumns[0]!.name,
            key.onDelete ?? "no action",
          ]);
        }),
      ) &&
    sorted(indexes.map((row) => JSON.stringify([row.name, row.unique === 1, row.columns]))) ===
      sorted(
        config.indexes.map(({ config: index }) =>
          JSON.stringify([
            index.name,
            index.unique === true,
            index.columns.map((column) => (column as { readonly name: string }).name).join(","),
          ]),
        ),
      );
  if (!exact) throw physicalFault("execute", "vehicle-failure");
}

/**
 * Drop columns by rebuilding the table from SQLite's catalog. `DROP COLUMN` refuses a column with a
 * foreign key or an index, which a retained reference has. The planner has no input here: a table
 * holds columns the bound projection does not declare, and a retained entity has no projection.
 * Karst's keys and indexes are all on one column.
 */
async function dropColumns(
  client: PhysicalSqlExecutor,
  table: string,
  columns: readonly string[],
): Promise<void> {
  const name = storedName(table);
  const dropped = new Set(columns);
  const present = (
    await client.query(
      `select name, type, "notnull", pk from pragma_table_xinfo($1) where hidden = 0 order by cid`,
      [name],
    )
  ).rows;
  const kept = present.filter((column) => !dropped.has(String(column.name)));
  if (present.length - kept.length !== dropped.size) {
    throw physicalFault("execute", "vehicle-failure");
  }
  const foreignKeys = (
    await client.query(
      `select "from", "table", "to", on_update, on_delete from pragma_foreign_key_list($1)`,
      [name],
    )
  ).rows.filter((key) => !dropped.has(String(key.from)));
  const indexes = (
    await client.query(
      `select list.name, list."unique", info.name as "column"
       from pragma_index_list($1) list, pragma_index_info(list.name) info
      where list.origin = 'c'`,
      [name],
    )
  ).rows.filter((index) => !dropped.has(String(index.column)));
  const quoted = (value: unknown): string => quoteIdentifier(String(value));
  const names = kept.map((column) => quoted(column.name)).join(", ");
  const rebuilt = quoteIdentifier(`__new_${name}`);
  const definition = [
    ...kept.map(
      (column) =>
        `${quoted(column.name)} ${String(column.type)}${column.notnull === 1 ? " not null" : ""}`,
    ),
    ...kept
      .filter((column) => Number(column.pk) > 0)
      .map((column) => `primary key (${quoted(column.name)})`),
    ...foreignKeys.map(
      (key) =>
        `foreign key (${quoted(key.from)}) references ${quoted(key.table)} (${quoted(key.to)}) ` +
        `on update ${String(key.on_update)} on delete ${String(key.on_delete)}`,
    ),
  ];
  await client.query(`create table ${rebuilt} (${definition.join(", ")}) strict`);
  await client.query(`insert into ${rebuilt} (${names}) select ${names} from ${table}`);
  await client.query(`drop table ${table}`);
  await client.query(`alter table ${rebuilt} rename to ${table}`);
  for (const index of indexes) {
    await client.query(
      `create ${index.unique === 1 ? "unique " : ""}index ${quoted(index.name)} on ${table} (${quoted(index.column)})`,
    );
  }
}

/** Blob columns stay empty: no guard exists, and a delete releases its refs from the ledger. */
async function readBlobInventory(
  client: PhysicalSqlExecutor,
  entityTables: ReadonlyMap<string, string>,
): Promise<PhysicalBlobInventory> {
  const tables = new Set<string>();
  const columns = new Map<string, ReadonlySet<string>>();
  const blobColumns = new Map<string, ReadonlySet<string>>();
  for (const [entity, table] of entityTables) {
    const { rows } = await client.query(
      `select name from pragma_table_xinfo($1) where hidden = 0`,
      [table],
    );
    if (rows.length > 0) tables.add(entity);
    columns.set(entity, new Set(rows.map((row) => String(row.name))));
    blobColumns.set(entity, new Set());
  }
  return { tables, columns, blobColumns };
}

const LEDGER = SQLITE_STORAGE_STATEMENTS.ledger;

export const sqlitePhysicalEngine: PhysicalEngine = Object.freeze({
  collectionDialect,
  karstTables: SQLITE_KARST_TABLES,
  entityTables,
  kitTables: (projection: ShapeProjection) =>
    Object.freeze(Object.values(entityTables(projection))),
  qualifiedTable: tableName,
  entityTableName: (entity: string) => quoteIdentifier(entity.toLowerCase()),
  controlTableName: (table: string) => quoteIdentifier(`${KARST_PREFIX}${table}`),
  storage: Object.freeze({
    ledger: LEDGER,
    statements: SQLITE_STORAGE_STATEMENTS,
    permitStatements: Object.freeze([]),
    controlRowsValid(text: string, values: readonly unknown[], rows: PhysicalRows) {
      if (text === LEDGER.advisoryHashLock) return onlyKey(rows[0]!, "locked");
      if (text === LEDGER.setRefDetachGuc) {
        return (
          rows.length === 1 && onlyKey(rows[0]!, "set_config") && rows[0]!.set_config === values[1]
        );
      }
      return undefined;
    },
  }),

  prepareSession: async () => {},
  drizzle(rows) {
    const objects = async (
      statement: string,
      params: unknown[],
      mode: "array" | "object" | undefined,
      // oxlint-disable-next-line typescript/no-explicit-any -- the proxy driver's row type
    ): Promise<any[]> => rows(statement, params, mode ?? "object");
    const database = drizzle(
      {
        all: objects,
        get: async (statement, params, mode) => (await objects(statement, params, mode))[0],
        run: (statement, params) => rows(statement, params, "object"),
      },
      { codecs: nodeSQLiteCodecs },
    );
    // This driver has no `execute`. `all` with no selection answers object rows.
    return Object.assign(database, {
      execute: (statement: SQL) => database.all(statement),
    }) as unknown as PhysicalDrizzle;
  },

  jsonNull: sql`'null'`,
  rowLockClause: sql``,
  lockSelectedRows: (select: PhysicalSelect) => select,
  textOf: (expression: string) => `cast(${expression} as text)`,
  jsonTextList: (index: number) => `select value from json_each($${index})`,
  enumSet: ENUM_SET_SQL.sqlite,
  blobRefOf: (column: string) => `${column} ->> '$.ref'`,
  /** A value in its stored form, as `sqliteTablesOf` writes it. A date is already milliseconds. */
  typedValue(kind, value, index) {
    switch (kind) {
      case "json":
      case "blob":
      case "enum-set":
        return { sql: `$${index}`, param: canonicalJsonText(value) };
      case "reference":
        return { sql: `$${index}`, param: typeof value === "string" ? value.toLowerCase() : value };
      default:
        return { sql: `$${index}`, param: value };
    }
  },

  positionValue: nextPosition,
  normalizePosition(value: string): string {
    if (!/^[0-9a-f]{16}$/.test(value)) throw new Error("malformed SQLite position");
    return value;
  },
  async currentTransactionIdentity(client: PhysicalSqlExecutor): Promise<SubstrateTxn> {
    return Object.freeze({ kind: "sqlite-seq", value: await nextPosition(client) });
  },

  takeShapeLocks: async () => {},
  lockTableExclusive: async () => {},

  relationPresent,
  successorCatalogSql: SUCCESSOR_CATALOG_SQL,
  async databaseKind(client: PhysicalSqlExecutor): Promise<"empty" | "realized"> {
    if (await anyKarstTable(client)) return "realized";
    const { rows } = await client.query(
      `select 1 as "present" from sqlite_schema
        where type = 'table' and name not like 'karst\\_%' escape '\\'
          and name not like 'sqlite\\_%' escape '\\' limit 1`,
    );
    return rows.length === 1 ? "realized" : "empty";
  },
  async createTables(client: PhysicalSqlExecutor, tables: readonly Table[]): Promise<void> {
    for (const table of tables) {
      for (const statement of renderTable(table as AnySQLiteTable)) await client.query(statement);
    }
  },
  async verifyTables(client: PhysicalSqlExecutor, tables: readonly Table[]): Promise<void> {
    for (const table of tables) await verifyTable(client, table as AnySQLiteTable);
  },
  async tableColumns(client: PhysicalSqlExecutor, table: Table): Promise<ReadonlySet<string>> {
    const { rows } = await client.query(
      `select name from pragma_table_xinfo($1) where hidden = 0`,
      [getTableConfig(table as AnySQLiteTable).name],
    );
    return new Set(rows.map((row) => String(row.name)));
  },
  async referencingTables(client: PhysicalSqlExecutor, entity: string): Promise<readonly string[]> {
    const { rows } = await client.query(
      `select distinct source.name as "table"
         from sqlite_schema source, pragma_foreign_key_list(source.name) reference
        where source.type = 'table' and reference."table" = $1 and source.name <> $1`,
      [entity.toLowerCase()],
    );
    return rows.map((row) => (typeof row.table === "string" ? row.table : malformedResult()));
  },
  /** Nothing converges: no database predates this engine, so tables that differ are a fault. */
  async establishKarstSchema(client: PhysicalSqlExecutor): Promise<boolean> {
    if ((await readKarstSchemaState(client)) === karstSchemaState()) return true;
    if (!(await anyKarstTable(client))) return false;
    for (const table of KARST_TABLE_ROSTER) await verifyTable(client, table);
    await writeKarstSchemaState(client);
    return true;
  },
  writeKarstSchemaState,

  // SQLite derives no names from a table's or a column's.
  renameDerivedConstraints: async () => {},
  dropColumns,
  async dropTables(client: PhysicalSqlExecutor, tables: readonly string[]): Promise<void> {
    for (const table of tables) await client.query(`drop table ${table}`);
  },

  async readRetainedReferenceRows(client: PhysicalSqlExecutor): Promise<PhysicalRows> {
    if (!(await relationPresent(client, "karst_retained_storage"))) return [];
    return (await client.query(RETAINED_REFERENCE_ROWS_SQL)).rows;
  },
  async readImageShapeRows(
    client: PhysicalSqlExecutor,
    entities: readonly string[],
  ): Promise<PhysicalRows> {
    const { rows } = await client.query(
      `select 'shape' as "kind", entity, "contentId" as "value", null as "target" from (
          select entity, "contentId",
                 row_number() over (partition by entity order by lsn desc, ordinal desc) as latest
            from karst_shape_registry
           where entity in (select value from json_each($1)))
        where latest = 1
        union all
        select 'retained-blob', entity, field, null from karst_retained_storage
         where entity in (select value from json_each($1))
           and field <> '' and declaration ->> '$.type.kind' = 'blob'
        union all ${RETAINED_REFERENCE_ROWS_SQL}`,
      [JSON.stringify(entities)],
    );
    return rows;
  },

  readBlobInventory,
  // No guards exist: every declared blob column is a blob column, and a write needs no permit.
  convergeBlobGuards: async (_client, { declarations, registered }) =>
    new Map<string, readonly string[]>([
      ...[...registered].map((entity) => [entity, Object.freeze([] as string[])] as const),
      ...declarations.map((entity) => [entity.name, declaredBlobFields(entity)] as const),
    ]),
  dropBlobGuard: async () => {},
  withBlobWritePermit: (_client, _permit, write) => write(),
} satisfies PhysicalEngine);
