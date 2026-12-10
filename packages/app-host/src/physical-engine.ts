import type { CollectionDialect } from "@karst/db/collection-dialect";
import {
  shapePlanErrorMetadata,
  type EnumSetSql,
  type KARST_TABLES,
  type ShapeProjection,
  type ShapeRename,
  type SubstrateTxn,
} from "@karst/db/shape";
import type { Column, SQL, Table } from "drizzle-orm";
import type { EntityStatement, FieldType, JsonValue } from "@karst/nf-core";

import {
  readDatabaseVehicleFailure,
  type ClaimedDatabaseSessionExecutor,
  type DatabaseVehicleFailure,
} from "./database-port.js";
import type { LEDGER_SQL, StorageStatements } from "./storage/index.js";

export type PhysicalFaultPhase =
  | "bind"
  | "execute"
  | "translate"
  | "decode-result"
  | "session-scope";

type PhysicalFaultReason =
  | "primary-key-collision"
  | "unresolved-constraint"
  | "malformed-wrapper"
  | "unbranded-cause"
  | "vehicle-failure"
  | "malformed-write-values"
  | "malformed-result"
  | "malformed-affected-count"
  | "session-refusal"
  | "change-journal-uninitialized"
  | "change-journal-incarnation-mismatch"
  | "change-journal-corrupt"
  | "change-journal-compaction-refused"
  | "change-journal-already-appended"
  | "canonical-database-realized"
  | "collection-dialect-mismatch";

export const physicalDatabaseErrors = new WeakSet<object>();

export interface TrustedApplicationDatabaseError {
  readonly code: string;
  readonly fault: "user" | "system";
  readonly message: string;
  readonly repair?: {
    readonly id: string;
    readonly params?: Readonly<Record<string, string | number | boolean>>;
  };
}
const applicationDatabaseErrorDetails = new WeakMap<object, TrustedApplicationDatabaseError>();

export function rememberApplicationDatabaseError(
  error: object,
  details: TrustedApplicationDatabaseError,
): void {
  applicationDatabaseErrorDetails.set(
    error,
    Object.freeze({
      code: details.code,
      fault: details.fault,
      message: details.message,
      ...(details.repair === undefined
        ? {}
        : {
            repair: Object.freeze({
              id: details.repair.id,
              ...(details.repair.params === undefined
                ? {}
                : { params: Object.freeze({ ...details.repair.params }) }),
            }),
          }),
    }),
  );
}

/** Package-private immutable metadata for errors minted by the physical application boundary. */
export function readTrustedApplicationDatabaseError(
  value: unknown,
): TrustedApplicationDatabaseError | undefined {
  return typeof value === "object" && value !== null
    ? applicationDatabaseErrorDetails.get(value)
    : undefined;
}

/**
 * The one order of a shape roster: by code unit, as `Object.keys(...).sort()` gives. Locale order and
 * a database's collation disagree with it on `my tasks` beside `Task`.
 */
export const compareShapeEntities = (
  left: { readonly entity: string },
  right: { readonly entity: string },
): number => (left.entity < right.entity ? -1 : left.entity > right.entity ? 1 : 0);

export function physicalFault(phase: PhysicalFaultPhase, reason: PhysicalFaultReason): Error {
  const error = Object.assign(
    new Error(`KST_DATABASE_EXECUTION_FAILED: physical database ${phase} failed (${reason})`),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      name: "PhysicalDatabaseError",
      fault: "system" as const,
      repair: {
        id: "report-system-fault" as const,
        params: Object.freeze({
          component: "physical-database" as const,
          phase,
          reason,
        }),
      },
    },
  );
  physicalDatabaseErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

/**
 * A PGlite or SQLite store's write was refused: the browser's quota, which also stops its Worker, or
 * a full disk under PGlite in Node. The port reports it as the `storage-quota` failure kind; the write
 * was not made durable.
 */
function browserStorageQuota(provider: "pglite" | "sqlite"): Error {
  const component =
    provider === "sqlite" ? ("browser-sqlite" as const) : ("browser-pglite" as const);
  const error = Object.assign(
    new Error(
      `KST_BROWSER_STORAGE_QUOTA_EXCEEDED: durable write refused (${component}): storage is full`,
    ),
    {
      code: "KST_BROWSER_STORAGE_QUOTA_EXCEEDED" as const,
      name: "PhysicalDatabaseError",
      fault: "user" as const,
      repair: {
        id: "free-browser-storage" as const,
        params: Object.freeze({ component }),
      },
    },
  );
  physicalDatabaseErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

/** KST_BROWSER_STORAGE_QUOTA_EXCEEDED for a write the browser refused for quota, naming the failing engine; else undefined. */
export function quotaFault(failure: DatabaseVehicleFailure | undefined): Error | undefined {
  return failure?.kind === "storage-quota" ? browserStorageQuota(failure.provider) : undefined;
}

/** KST_BROWSER_STORAGE_QUOTA_EXCEEDED for a PGlite or SQLite write the browser refused for quota; undefined for any other error. */
export function browserStorageQuotaFault(error: unknown): Error | undefined {
  return quotaFault(readDatabaseVehicleFailure(error));
}

export function malformedResult(): never {
  throw physicalFault("decode-result", "malformed-result");
}

/** Internal catalog/bootstrap query view over a claimed session. Not a public seam. */
export interface PhysicalSqlExecutor {
  query(
    text: string,
    values?: readonly unknown[],
  ): Promise<{ rows: Array<Record<string, unknown>> }>;
}

export type BlobRefValues = Readonly<Record<string, string | null>>;

/** The one row write a blob guard admits: its old and new refs, by physical field. */
export interface BlobWritePermit {
  readonly entity: string;
  readonly rowId: string;
  readonly physicalBlobFields: readonly string[];
  readonly expectedOldBlobRefs: BlobRefValues;
  readonly expectedNewBlobRefs: BlobRefValues;
}

export interface PhysicalBlobInventory {
  /** Entities whose table exists. */
  readonly tables: ReadonlySet<string>;
  readonly columns: ReadonlyMap<string, ReadonlySet<string>>;
  /** The columns that hold storage refs. */
  readonly blobColumns: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface BlobGuardConvergence {
  readonly declarations: readonly EntityStatement[];
  /** Every entity the shape registry names. */
  readonly registered: ReadonlySet<string>;
  /** The physical table of an entity, declared or not. */
  readonly tableOf: (entity: string) => string;
  /** Retained blob fields as `entity\0field`, read only when a guard would lose a column. */
  readonly retainedBlobFields: () => Promise<ReadonlySet<string>>;
  /** Takes the entities' shape locks this transaction does not hold yet. */
  readonly lockEntities: (entities: readonly string[]) => Promise<void>;
}

export type PhysicalRows = readonly Record<string, unknown>[];

/** Runs one Drizzle-built statement and answers its rows in the requested form. */
type PhysicalRowSource = (
  sql: string,
  params: readonly unknown[],
  rowMode: "array" | "object",
) => Promise<unknown[]>;

export interface PhysicalSelect extends PromiseLike<PhysicalRows> {
  from(table: Table): PhysicalSelect;
  where(condition: SQL | undefined): PhysicalSelect;
  orderBy(...order: readonly SQL[]): PhysicalSelect;
  limit(limit: number): PhysicalSelect;
}

interface PhysicalWrite extends PromiseLike<PhysicalRows> {
  values(values: unknown): PhysicalWrite;
  set(values: Readonly<Record<string, unknown>>): PhysicalWrite;
  where(condition: SQL | undefined): PhysicalWrite;
  returning(selection?: Readonly<Record<string, Column>>): PhysicalWrite;
  onConflictDoNothing(config?: { readonly target: readonly Column[] }): PhysicalWrite;
}

/** The Drizzle surface the physical module uses, which every engine's proxy driver implements. */
export interface PhysicalDrizzle {
  select(selection: Readonly<Record<string, Column>>): PhysicalSelect;
  insert(table: Table): PhysicalWrite;
  update(table: Table): PhysicalWrite;
  delete(table: Table): PhysicalWrite;
  /** One host-written statement, whose rows are objects. */
  execute(statement: SQL): PromiseLike<readonly unknown[]>;
}

let sqlitePhysicalEngine: PhysicalEngine | undefined;

/** Opening a SQLite database installs its engine, so no other host loads `sqlite-core`. */
export function installSqlitePhysicalEngine(engine: PhysicalEngine): void {
  sqlitePhysicalEngine = engine;
}

/** The engine a SQLite session runs on. Only a source that installed it can have opened one. */
export function installedSqlitePhysicalEngine(): PhysicalEngine {
  if (sqlitePhysicalEngine === undefined) throw physicalFault("bind", "vehicle-failure");
  return sqlitePhysicalEngine;
}

/**
 * Everything the physical module runs that depends on the engine. The module itself holds the
 * flow, the row decoding and the faults, and writes only SQL every engine accepts.
 */
export interface PhysicalEngine {
  // The objects
  /** The collection SQL of this engine. */
  readonly collectionDialect: CollectionDialect;
  /** This engine's tables for the Karst control plane. */
  readonly karstTables: Readonly<Record<keyof typeof KARST_TABLES, Table>>;
  /** A projection's tables by entity. The result is stable per projection. */
  entityTables(projection: ShapeProjection): Readonly<Record<string, Table>>;
  /** A projection's tables as its migration planner orders them. */
  kitTables(projection: ShapeProjection): readonly Table[];
  /** A table's name, ready to place in SQL. */
  qualifiedTable(table: Table): string;
  /** The table of an entity by name, for one the bound projection does not declare. */
  entityTableName(entity: string): string;
  /** A Karst control table by its bare name (`shape_registry`), ready to place in SQL. */
  controlTableName(table: string): string;
  /** Exact text of the ledger, and of the control statements the storage facet may run. */
  readonly storage: PhysicalStorageStatements;

  // A session
  /** Runs first on every bound session. */
  prepareSession(executor: ClaimedDatabaseSessionExecutor): Promise<void>;
  /** A Drizzle database over `rows`. */
  drizzle(rows: PhysicalRowSource): PhysicalDrizzle;

  // SQL pieces
  /** A JSON `null` value, as opposed to SQL NULL. */
  readonly jsonNull: SQL;
  /** The clause that closes a host-written select to lock the row it reads; empty if unneeded. */
  readonly rowLockClause: SQL;
  /** The same select, locking the rows it reads where that is needed. */
  lockSelectedRows(select: PhysicalSelect): PhysicalSelect;
  /** An expression compared as text. */
  textOf(expression: string): string;
  /** The SQL over a multiple enum's set column. */
  readonly enumSet: EnumSetSql;
  /** A subquery of the strings in the JSON array bound to parameter `index`. */
  jsonTextList(index: number): string;
  /** The ref a blob column holds, as text. */
  blobRefOf(column: string): string;
  /** A declared value as an expression of its column's type, bound to parameter `index`. */
  typedValue(
    kind: FieldType["kind"],
    value: JsonValue,
    index: number,
  ): { readonly sql: string; readonly param: unknown };

  // Ordering
  /** The value a registry or history row records now. It orders with the transaction's commit. */
  positionValue(client: PhysicalSqlExecutor): Promise<SQL | string>;
  /** A stored position in canonical form; throws when it is malformed. */
  normalizePosition(value: string): string;
  currentTransactionIdentity(client: PhysicalSqlExecutor): Promise<SubstrateTxn>;

  // Locks
  /**
   * Until the transaction ends, hold each entity's shape exclusively, then, given a tenant, that
   * tenant's version activations: one statement that takes the locks in that order.
   */
  takeShapeLocks(
    client: PhysicalSqlExecutor,
    entities: readonly string[],
    tenantId?: string,
  ): Promise<void>;
  /** Exclude every other reader and writer of a table until the transaction ends. */
  lockTableExclusive(client: PhysicalSqlExecutor, table: string): Promise<void>;

  // Catalog
  /** Whether a table exists, by a name from this interface. */
  relationPresent(client: PhysicalSqlExecutor, name: string): Promise<boolean>;
  /** Empty: no Karst table and no project table. Realized: any exists. */
  databaseKind(client: PhysicalSqlExecutor): Promise<"empty" | "realized">;
  /** Create the tables, then their indexes, then their foreign keys. */
  createTables(client: PhysicalSqlExecutor, tables: readonly Table[]): Promise<void>;
  /** Fault unless each table's columns, keys and indexes are exactly its definition's. */
  verifyTables(client: PhysicalSqlExecutor, tables: readonly Table[]): Promise<void>;
  /** The column names of a table the bound projection declares. */
  tableColumns(client: PhysicalSqlExecutor, table: Table): Promise<ReadonlySet<string>>;
  /** Tables, other than its own, whose foreign keys reference an entity's table. */
  referencingTables(client: PhysicalSqlExecutor, entity: string): Promise<readonly string[]>;
  /**
   * Bring an opened database's Karst schema to this build's and record it. False when no Karst
   * table exists yet: creation then owns the first record.
   */
  establishKarstSchema(client: PhysicalSqlExecutor): Promise<boolean>;
  /** Record this build's Karst schema, in the transaction that established it. */
  writeKarstSchemaState(client: PhysicalSqlExecutor): Promise<void>;

  // Shape changes
  /** Bring names the engine derives from table and column names into line after renames. */
  renameDerivedConstraints(
    client: PhysicalSqlExecutor,
    renames: readonly ShapeRename[],
  ): Promise<void>;
  /** Drop columns of a table, with their values. */
  dropColumns(
    client: PhysicalSqlExecutor,
    table: string,
    columns: readonly string[],
  ): Promise<void>;
  /** Drop tables that may reference each other. */
  dropTables(client: PhysicalSqlExecutor, tables: readonly string[]): Promise<void>;

  /**
   * One read statement over the Karst tables, for `readSuccessorCatalog`: one row whose `catalog`
   * column is JSON text of `latest` (the tenant `$1`'s newest activation row), `exact` (its row for
   * accepted record `$2`), `roster` (every registry row by entity, then newest position and ordinal
   * first), `retainedFields` and `retainedEntities`, each an array of the rows, columns and order the
   * single reads select. It fails on a database without those tables.
   */
  readonly successorCatalogSql: string;

  // Retained storage and image shapes
  /**
   * Rows naming retained entities and retained reference columns, with the columns `kind`, `entity`
   * and `value`. Empty on a database no activation has prepared.
   */
  readRetainedReferenceRows(client: PhysicalSqlExecutor): Promise<PhysicalRows>;
  /**
   * Hold the shapes of an image's entities against activation, then read as rows of `kind`, `entity`
   * and `value`: `shape` (the current content id), `retained-blob`, and the retained reference
   * rows. The read's snapshot follows the lock.
   */
  readImageShapeRows(
    client: PhysicalSqlExecutor,
    entities: readonly string[],
  ): Promise<PhysicalRows>;

  // Blobs
  /** Each entity's columns and blob columns, with entity to table in `entityTables`. */
  readBlobInventory(
    client: PhysicalSqlExecutor,
    entityTables: ReadonlyMap<string, string>,
  ): Promise<PhysicalBlobInventory>;
  /** Make the blob guards match the declarations; answers each entity's guarded fields. */
  convergeBlobGuards(
    client: PhysicalSqlExecutor,
    input: BlobGuardConvergence,
  ): Promise<ReadonlyMap<string, readonly string[]>>;
  /** Remove an entity's blob guard, if any. */
  dropBlobGuard(client: PhysicalSqlExecutor, entity: string): Promise<void>;
  /** Run one row write, under a permit where the engine guards blob columns. */
  withBlobWritePermit<T>(
    client: PhysicalSqlExecutor,
    permit: BlobWritePermit,
    write: () => Promise<T>,
  ): Promise<T>;
}

/** The storage facets run only these texts: the allow-lists compare them exactly. */
interface PhysicalStorageStatements {
  readonly ledger: Readonly<Record<keyof typeof LEDGER_SQL, string>>;
  /** What a storage client on this engine carries. Absent on Postgres, whose are the defaults. */
  readonly statements?: StorageStatements;
  /** The statements `withBlobWritePermit` runs. */
  readonly permitStatements: readonly string[];
  /**
   * Whether the rows of an engine control statement (a lock, a permit, a detach setting) are what it
   * must answer; undefined when `text` is not one.
   */
  controlRowsValid(
    text: string,
    values: readonly unknown[],
    rows: PhysicalRows,
  ): boolean | undefined;
}
