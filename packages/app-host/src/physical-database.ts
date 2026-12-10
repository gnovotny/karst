import { isProxy } from "node:util/types";

import {
  and,
  asc,
  desc,
  DrizzleQueryError,
  eq,
  getTableColumns,
  getTableName,
  gt,
  gte,
  inArray,
  isNull,
  lte,
  ne,
  sql,
  type Column,
  type SQL,
  type Table,
} from "drizzle-orm";
import { bytesToHex, sha256 } from "@karst/crypto";
import type { EntityStatement, FieldSpec, JsonValue } from "@karst/nf-core";
import {
  BLOB_GUARD_INVENTORY_MISMATCH_CONSTRAINT,
  classifyShapeChange,
  compatibleTransitionDetails,
  preparedDefault,
  validate,
  isCanonicalShapeProjection,
  ownShapeRowRules,
  requireAcceptedSelector,
  requireExpectedPriorActivation,
  requireRenames,
  requireRowRules,
  ownShapeRenames,
  shapePlanErrorMetadata,
  shapeRenamesKey,
  shapeRowRuleRefusal,
  shapeRowRulesKey,
  type ShapeRename,
  type AcceptedProjectActivationSelectorV1,
  type ActivationInput,
  type AssessedShapeMisfit,
  type AssessedShapeMisfitOption,
  type CompatibleTransitionDetails,
  type CompatibleTransitionPacket,
  type ConstraintRosterRow,
  type RetainedEntity,
  type RetainedField,
  type ShapeDeleteBlock,
  type ShapeMisfit,
  type ShapeMisfitOption,
  type ShapeProjection,
  type ShapeRowCheck,
  type ShapeRowRule,
  type ShapeRowRuleStep,
  type ShapeTransition,
  type SubstrateTxn,
} from "@karst/db/shape";
import {
  constrainWhere,
  operationAccessWhere,
  type AccessContext,
} from "@karst/db/collection-access";
import {
  captureCollectionOperation,
  collectionIncrementSet,
  executeCollectionOperation,
  renderCollectionGuard,
  type CollectionOperationPort,
} from "@karst/db/collection-runtime";
import {
  admitChangeCursor,
  canonicalChangeFacts,
  changeCursor,
  changeFactGroup,
  changeFloor,
  type ChangeCursor,
  type ChangeFact,
  type ChangeFactGroup,
  type ChangeFactInput,
  type ChangeFloor,
  type ChangeRead,
  type FullSnapshotChangeRead,
  MAX_CHANGE_FACTS_PER_TRANSACTION,
  PROJECT_SHAPE_SCOPE,
  tableShapeScope,
} from "@karst/server-operation/query";
import {
  encodeQueryCoverageRequest,
  INVOCATION_COVERAGE_MAX_BYTES,
  validateInvocationCoverage,
  type InvocationCoverageV1,
  type QueryCoverageRequestV1,
} from "@karst/server-operation/query";
import { decodeOperationResult } from "@karst/server-operation";
import type {
  InvocationId,
  JournalAttemptTransactionResult,
  JournalAttemptWork,
  JournalResult,
} from "@karst/server-operation/host";
import {
  acquireHashLocksSorted,
  assertContentHash,
  countRefs,
  deleteRef,
  insertRef,
  isContentHash,
  lockPendingPrincipalsSorted,
  releasePendingBytes,
  selectObjectByHash,
  selectRefsByHash,
  selectRefsForRow,
  StorageObjectMissingError,
  storageFaultForCode,
  storageRepairForCode,
  transitionAttachedToOrphaned,
  transitionOrphanedToAttached,
  transitionPendingToAttached,
  KST_STORAGE_PROVIDER_INCONSISTENT,
  KST_STORAGE_SWEEPER_FAILED,
  KST_STORAGE_OBJECT_MISSING,
  type ContentHash,
  type StorageDiagnosticCode,
  type StorageRefRow,
  type StorageObjectRow,
  type StorageTxn,
} from "./storage/index.js";

import {
  transactApplicationAttempt,
  type ApplicationInvocationAttemptStore,
} from "./invocation-attempts.js";
import {
  decodeInvocationCorrelationRequest,
  encodeInvocationCorrelationOwner,
  invocationCorrelationDigest,
  type InvocationCorrelationOwner,
  type InvocationCoverageReader,
} from "./invocation-correlation.js";

import {
  appendRecordToStore,
  readPreparedRequestRecordWrite,
  type PreparedJsonValue,
  type PreparedRequestRecordWrite,
  type RequestRecord,
  type RequestRecordStore,
} from "./record.js";
import {
  collectionGuardDatabase,
  mintModuleDatabaseAuthority,
  readAuthorizedModulePacket,
  type AuthorizedModulePacket,
  type ModuleDatabaseAuthority,
} from "./module-database.js";

import {
  DatabasePortRefusal,
  claimApplicationAssemblyDatabaseSession,
  claimDatabaseSession,
  readDatabaseVehicleFailure,
  splitDatabaseSqlStatements,
  type ApplicationAssemblyDatabaseExecutor,
  type ClaimedDatabaseSessionExecutor,
  type DatabaseOperationSavepoint,
  type DatabaseParameter,
  type DatabasePort,
  type DatabaseProviderKind,
  type DatabaseReadStatement,
  type DatabaseSession,
  type DatabaseVehicleFailure,
} from "./database-port.js";
import { pgPhysicalEngine } from "./physical-database-pg.js";
import {
  installedSqlitePhysicalEngine,
  malformedResult,
  physicalDatabaseErrors,
  physicalFault,
  quotaFault,
  browserStorageQuotaFault,
  rememberApplicationDatabaseError,
  type PhysicalDrizzle,
  type PhysicalEngine,
  type PhysicalRows,
  type PhysicalFaultPhase,
  type PhysicalSqlExecutor,
  compareShapeEntities,
} from "./physical-engine.js";

export {
  browserStorageQuotaFault,
  readTrustedApplicationDatabaseError,
  type TrustedApplicationDatabaseError,
} from "./physical-engine.js";

export interface PhysicalEntityRow {
  readonly [field: string]: unknown;
}

/** The session's engine. A session belongs to one port, and a port to one provider. */
function engineOf(provider: DatabaseProviderKind): PhysicalEngine {
  return provider === "sqlite" ? installedSqlitePhysicalEngine() : pgPhysicalEngine;
}

const storageClientStatements = ({ storage }: PhysicalEngine) =>
  storage.statements === undefined ? {} : { statements: storage.statements };

function readPhysicalBlobInventory(
  engine: PhysicalEngine,
  client: PhysicalSqlExecutor,
  entities: readonly string[],
) {
  return engine.readBlobInventory(
    client,
    new Map(entities.map((entity) => [entity, entity.toLowerCase()])),
  );
}

export interface PhysicalMutationResult {
  readonly rows: readonly PhysicalEntityRow[];
  readonly affectedRows: number;
}

interface PhysicalShapeRegistryRecord {
  readonly entity: string;
  readonly ordinal: number;
  readonly contentId: string;
  readonly lsn: string;
}

type PhysicalShapeActivationRegistryRecord = Omit<PhysicalShapeRegistryRecord, "lsn">;

export interface PhysicalChangeJournalHead {
  readonly head: ChangeCursor;
  readonly floor: ChangeFloor;
}

interface PhysicalChangeJournalAdmin {
  /** Bootstrap one logical journal with its durable public cursor identity. */
  readonly initializeChangeJournal: (
    journalId: string,
    cursorStreamId: string,
  ) => Promise<PhysicalChangeJournalHead>;
  /** Atomically advance the floor and delete only complete groups in its prefix. */
  readonly compactChangeFactsThrough: (
    journalId: string,
    cursor: ChangeCursor,
  ) => Promise<ChangeFloor>;
}

interface PhysicalChangeJournalWriter {
  /** Allocate the transaction's sole commit-ordered canonical fact group. */
  readonly appendChangeFacts: (
    journalId: string,
    facts: readonly ChangeFactInput[],
  ) => Promise<ChangeCursor>;
}

/** Transaction-local writer attachment. The owning assembly flushes it before commit. */
export interface AttachedProjectChangeJournal {
  readonly appendRecordedChangeFacts: () => Promise<ChangeCursor | undefined>;
}

/** Optional lossy accelerator issued only after the owning transaction commits. */
export type ProjectChangeWakeHint = (cursor: ChangeCursor) => void;

export interface PhysicalChangeJournalReader {
  /** Read the durable head/floor pair without scanning facts. */
  readonly readChangeJournalHead: (journalId: string) => Promise<PhysicalChangeJournalHead>;
  /** Read complete transaction groups strictly after the supplied cursor. */
  readonly scanChangeFacts: (journalId: string, after?: ChangeCursor) => Promise<ChangeRead>;
}

interface PhysicalChangeJournalDatabase
  extends PhysicalChangeJournalAdmin, PhysicalChangeJournalWriter, PhysicalChangeJournalReader {}

export interface ProjectPhysicalDatabase {
  readonly selectEntityById: (entity: string, id: string) => Promise<PhysicalEntityRow | undefined>;
  readonly insertEntity: (
    entity: string,
    values: PhysicalEntityRow,
  ) => Promise<PhysicalMutationResult>;
  readonly updateEntity: (
    entity: string,
    id: string,
    values: PhysicalEntityRow,
  ) => Promise<PhysicalMutationResult>;
  readonly deleteEntity: (entity: string, id: string) => Promise<PhysicalMutationResult>;
}

export interface PhysicalDatabase extends ProjectPhysicalDatabase, PhysicalChangeJournalDatabase {
  readonly recordShapeRegistry: (
    record: PhysicalShapeRegistryRecord,
  ) => Promise<PhysicalShapeRegistryRecord>;
}

export interface PhysicalDatabaseBinder {
  readonly bind: (session: DatabaseSession) => Promise<PhysicalDatabase>;
}

export interface ShapeEntityRegistryRecord {
  readonly entity: string;
  readonly ordinal: number;
  readonly contentId: string;
  readonly lsn: string;
}

/** A declared entity whose registry rows to read; a rename source's rows count as its own. */
export interface ShapeEntityRegistryRequest {
  readonly entity: string;
  readonly renamedFrom?: string | undefined;
}

/** One retained field row, with the position at which it was retained. */
export interface RetainedFieldRecord extends RetainedField {
  readonly lsn: string;
}

/** One retained entity row, with the position at which it was retained. */
export interface RetainedEntityRecord extends RetainedEntity {
  readonly lsn: string;
}

/**
 * What a confirmed cleanup drops: the retained columns of one declared entity
 * (`scope` `"columns"`), or one retained entity's table with every row
 * (`scope` `"entity"`; `columns` lists the table's columns). `cleanupId`
 * digests the entity and each retention position, so the same field or entity
 * retained again later is a different cleanup.
 */
export interface ShapeColumnCleanupV1 {
  readonly revision: 1;
  readonly cleanupId: string;
  readonly entity: string;
  readonly scope: "columns" | "entity";
  readonly columns: readonly Readonly<{ readonly field: string; readonly physical: string }>[];
}

/** What an after-drain drop removed: whole entities, and columns of declared ones. */
export interface ShapeRemovedStorageDropV1 {
  readonly entities: readonly string[];
  readonly columns: readonly Readonly<{ readonly entity: string; readonly field: string }>[];
  /** Entities a person confirmed deleting that stay retained: other tables still reference them. */
  readonly kept: readonly Readonly<{
    readonly entity: string;
    readonly referencedBy: readonly string[];
  }>[];
}

/**
 * A date field whose stamp rule a transition adds (`FieldSpec.stampWhen`): its rule `when`, and
 * whether the field held values before (`existing`); a conditional rule's field held them too.
 */
export interface ShapeStampV1 {
  readonly entity: string;
  readonly field: string;
  readonly when: NonNullable<FieldSpec["stampWhen"]>;
  readonly existing: boolean;
}

/** Package-private shape authority. No session, executor, or SQL crosses it. */
export interface ShapePhysicalDatabase {
  readonly changeJournal: AttachedProjectChangeJournal;
  readonly maintenance: {
    readonly reconcileCanonicalProjection: () => Promise<void>;
    /** Open-time Karst schema establishment; false while no Karst table exists. */
    readonly establishKarstSchema: () => Promise<boolean>;
    readonly convergeBlobGuards: () => Promise<ReadonlyMap<string, readonly string[]>>;
    /** Empty: no Karst shape tables and no public relations. Realized: any exist. */
    readonly canonicalDatabaseKind: () => Promise<"empty" | "realized">;
  };
  readonly activation: {
    /**
     * A full activation's locks, its first call after `bind` (it reads only the registered entity
     * names first): the entity locks of the bound projection and of every registered entity, then
     * the tenant's activation lock. It holds no lock yet, so the order is the global one. Every read of
     * the activation rows, the registry and retained storage after it is the transaction's own.
     */
    readonly lockTransition: (tenantId: string) => Promise<void>;
    readonly validateShapeOrdinals: (
      shapes: ActivationInput["shapes"],
      renames?: readonly ShapeRename[],
    ) => Promise<void>;
    readonly recordVersionActivation: (input: ActivationInput) => Promise<void>;
    /**
     * The version row of a successor whose shape is the current one, and nothing else: under the
     * activation lock it inserts only while the latest row is the input's expected predecessor.
     * `"stale"` when the latest row is another, or this occurrence already has a row; nothing is
     * written then. A recorded row marks a shape change for the journal unless an earlier row
     * already names the input's module, as `recordVersionActivation`'s callers do.
     */
    readonly recordUnchangedSuccessorActivation: (
      input: ActivationInput,
    ) => Promise<"recorded" | "stale">;
    readonly latestAcceptedActivation: (
      tenantId: string,
      moduleId?: string,
    ) => Promise<AcceptedVersionActivation | null>;
    readonly exactAcceptedActivation: (
      tenantId: string,
      acceptedRecordId: string,
    ) => Promise<AcceptedVersionActivation | null>;
    readonly recordShapeRegistry: (record: PhysicalShapeActivationRegistryRecord) => Promise<void>;
    /**
     * Apply the input's row rules, check and fill existing rows, run the
     * packet's DDL, verify the physical target, and record the retained
     * registry after the transition and what the rules changed. The packet
     * must have been derived with the input's row rules.
     */
    readonly applyCompatibleTransition: (
      packet: CompatibleTransitionPacket,
      input: ActivationInput,
    ) => Promise<void>;
    readonly currentTransactionIdentity: () => Promise<SubstrateTxn>;
  };
  readonly catalog: {
    /**
     * Newest registry row of every declared entity, including entities absent
     * from the bound candidate. Retained entities are not declared.
     */
    readonly readCurrentShapeRoster: () => Promise<readonly ShapeEntityRegistryRecord[]>;
    /** With `renamedFrom`, the rows of the entity it is renamed from count as its own. */
    readonly readEntityRegistry: (
      entity: string,
      renamedFrom?: string,
    ) => Promise<readonly ShapeEntityRegistryRecord[]>;
    /** `readEntityRegistry` of each request, keyed by its entity, in one registry statement. */
    readonly readEntityRegistries: (
      requests: readonly ShapeEntityRegistryRequest[],
    ) => Promise<ReadonlyMap<string, readonly ShapeEntityRegistryRecord[]>>;
    /** Every retained field row; whole-entity rows are not field rows. */
    readonly readRetainedFields: () => Promise<readonly RetainedFieldRecord[]>;
    /** Every retained entity row. */
    readonly readRetainedEntities: () => Promise<readonly RetainedEntityRecord[]>;
    /**
     * Count the rows of each misfit of `transition` (derived to the bound
     * projection), drop misfits no row violates, and omit delete options
     * that references block. Beside a misfit offering `keep-one` or
     * `delete-rows`, `selections` holds what that delete selects: a digest of
     * the ids `keep-one` keeps (the lowest of each duplicate group), or
     * `where:<null|all|equals|includes>`, so an answer can tell whether it changed. Reads only.
     */
    readonly assessMisfits: (
      transition: ShapeTransition,
      misfits: readonly ShapeMisfit[],
    ) => Promise<{
      readonly misfits: readonly AssessedShapeMisfit[];
      readonly selections: Readonly<Record<string, string>>;
    }>;
    /**
     * For each date field of the bound projection whose stamp rule a transition under `renames`
     * adds, the rows it leaves without a date, read in the database as it is before the
     * transition: every row for a new `"create"` date, the rows at the rule's value for a new
     * conditional one, and of those the rows without a value for an `existing` field. Reads only.
     */
    readonly countUnstamped: (
      renames: readonly ShapeRename[],
      stamps: readonly ShapeStampV1[],
    ) => Promise<readonly number[]>;
  };
  readonly cleanup: {
    /**
     * Drop the retained storage a person confirmed deleting and, under
     * `removedData: "delete"`, retained storage without values. The caller
     * proves the predecessor drained.
     */
    readonly dropRemoved: (removedData: "retain" | "delete") => Promise<ShapeRemovedStorageDropV1>;
    /** The retained storage a person confirmed deleting that is not dropped yet; takes no lock. */
    readonly pendingRemoved: () => Promise<
      readonly Readonly<{ readonly entity: string; readonly field: string }>[]
    >;
    readonly list: () => Promise<readonly ShapeColumnCleanupV1[]>;
    readonly inspect: (cleanupId: string) => Promise<ShapeColumnCleanupV1 | null>;
    /** True when no expected column is retained or physically present. */
    readonly completed: (expected: ShapeColumnCleanupV1) => Promise<boolean>;
    readonly complete: (
      expected: ShapeColumnCleanupV1,
      revalidate?: () => void,
    ) => Promise<"completed" | "already-completed">;
  };
}

/** The storage module owns detach + orphan transitions. */
export type ShapeStorageDetach = (
  transaction: StorageTxn,
  entity: string,
  fields: readonly string[],
) => Promise<void>;

export interface AcceptedVersionActivation {
  readonly moduleId: string;
  readonly acceptedSelector: AcceptedProjectActivationSelectorV1;
  /** The occurrence's row rules; absent when it had none. */
  readonly rowRules?: readonly ShapeRowRule[];
  /** The occurrence's declared renames; absent when it had none. */
  readonly renames?: readonly ShapeRename[];
}

export interface ShapePhysicalDatabaseBinder {
  /**
   * `karstSchemaEstablished`: the caller established the Karst schema on this session's database
   * when it opened it, so the Karst tables exist and the binding does not look for them. A table
   * dropped out of band then fails its statement with KST_DATABASE_EXECUTION_FAILED.
   */
  readonly bind: (
    session: DatabaseSession,
    karstSchemaEstablished?: boolean,
  ) => Promise<ShapePhysicalDatabase>;
}

type VersionActivationWriteStage = "insert-before" | "insert-conflict";
export type VersionActivationWriteCheckpoint = (
  stage: VersionActivationWriteStage,
) => Promise<void>;

/** Package-private application transaction composition surface. */
export interface ApplicationPhysicalDatabase extends ProjectPhysicalDatabase {
  /** {@link ProjectPhysicalDatabase.selectEntityById} that also locks the row until the transaction ends. */
  readonly selectEntityByIdForUpdate: (
    entity: string,
    id: string,
  ) => Promise<PhysicalEntityRow | undefined>;
  readonly changeJournal: AttachedProjectChangeJournal;
  readonly executeAuthorized: (packet: AuthorizedModulePacket) => Promise<readonly unknown[]>;
  readonly rollbackBoundary: <T>(callback: () => T | Promise<T>) => Promise<T>;
  /** One collection operation's adapter-internal savepoint. */
  readonly operationSavepoint: () => Promise<DatabaseOperationSavepoint>;
  /** Whether a failed statement left the transaction aborted. */
  readonly transactionAborted: () => boolean;
  readonly currentTransactionIdentity: () => Promise<SubstrateTxn>;
  readonly appendRequestRecord: (record: RequestRecord) => Promise<void>;
  readonly transactInvocationAttempt: (
    invocationId: InvocationId,
    fence: number,
    work: () => Promise<JournalAttemptWork>,
  ) => Promise<{
    readonly result: JournalResult<JournalAttemptTransactionResult>;
    readonly rollbackOuter: boolean;
  }>;
  readonly lookupStorageObject: (hash: ContentHash) => Promise<StorageObjectRow | null>;
  readonly lookupStorageRefs: (hash: ContentHash) => Promise<readonly StorageRefRow[]>;
  /** Whether `id` is a row `context` may read: the collection's read rule and the id in one statement. */
  readonly entityReadable: (entity: string, id: string, context: AccessContext) => Promise<boolean>;
  readonly executeStorageWriteBatch: (
    writes: readonly ExactApplicationWrite[],
  ) => Promise<readonly PhysicalMutationResult[]>;
}

/** Package-private binder used only by the application transaction assembler. */
export interface ApplicationPhysicalDatabaseBinder {
  readonly moduleAuthority?: ModuleDatabaseAuthority;
  readonly bind: (session: DatabaseSession) => Promise<ApplicationPhysicalDatabase>;
}

export interface ModuleApplicationPhysicalDatabaseBinder extends ApplicationPhysicalDatabaseBinder {
  readonly moduleAuthority: ModuleDatabaseAuthority;
}

/**
 * Read-only physical surface for one committed query snapshot. It reuses the
 * exact-image projection and packet authority but has no rollback boundary,
 * writer, or journal-admin/append operations.
 */
interface QuerySnapshotPhysicalDatabase {
  readonly readChangeJournalHead: PhysicalChangeJournalReader["readChangeJournalHead"];
  readonly scanChangeFacts: PhysicalChangeJournalReader["scanChangeFacts"];
  readonly readInvocationCoverage: (
    reader: InvocationCoverageReader,
    request: QueryCoverageRequestV1,
    ownersByToken?: ReadonlyMap<string, InvocationCorrelationOwner>,
  ) => Promise<PhysicalInvocationCoverageRead>;
  readonly executeAuthorized?: (packet: AuthorizedModulePacket) => Promise<readonly unknown[]>;
  readonly lookupStorageObject: (hash: ContentHash) => Promise<StorageObjectRow | null>;
  readonly lookupStorageRefs: (hash: ContentHash) => Promise<readonly StorageRefRow[]>;
  readonly entityReadable: (entity: string, id: string, context: AccessContext) => Promise<boolean>;
  /**
   * One collection read, captured and run here in this snapshot with access rules off, as inside
   * `asSystem`. It returns what the operation returns; a bad option is the operation's KST_COLLECTION_OPERATION_INVALID, and
   * on an image's binder, an entity it reaches whose shape activation has since changed is KST_SHAPE_CHANGED_DURING_WRITE.
   */
  readonly readCollection: (method: SnapshotCollectionRead, options: unknown) => Promise<unknown>;
  /**
   * The stored rows of `ids` in `entity`, whole, in the order of `ids`; an absent id has no row. On
   * an image's binder, an entity whose shape activation has since changed is KST_SHAPE_CHANGED_DURING_WRITE.
   */
  readonly selectEntityRows: (
    entity: string,
    ids: readonly string[],
  ) => Promise<readonly PhysicalEntityRow[]>;
}

/** The collection operations a snapshot reads with {@link QuerySnapshotPhysicalDatabase.readCollection}. */
export type SnapshotCollectionRead = "find" | "count" | "distinct" | "aggregate";

export interface PhysicalInvocationCoverageRead {
  readonly coverage: InvocationCoverageV1 | null;
  /** Present only when complete metadata exceeds its inherited result byte limit. */
  readonly coverageCapacity?: Readonly<{
    readonly axis: "coverage-bytes";
    readonly actual: number;
    readonly limit: number;
  }>;
}

/** Package-private binder used only by the query snapshot assembler. */
export interface QuerySnapshotPhysicalDatabaseBinder {
  readonly moduleAuthority?: ModuleDatabaseAuthority;
  readonly bind: (session: DatabaseSession) => Promise<QuerySnapshotPhysicalDatabase>;
  /**
   * Idempotent head-row bootstrap for the project change journal. Callers must
   * use a read-write DatabasePort.transaction session, never a read snapshot.
   */
  readonly initializeProjectChangeJournal: (
    session: DatabaseSession,
  ) => Promise<PhysicalChangeJournalHead>;
}

export interface ModuleQuerySnapshotPhysicalDatabaseBinder extends QuerySnapshotPhysicalDatabaseBinder {
  readonly moduleAuthority: ModuleDatabaseAuthority;
}

/**
 * One final physical app-table write. `physicalBlobFields` is the exact
 * blob inventory of the bound entity. Row identity is separate and cannot be
 * changed through `values`.
 */
export interface ExactApplicationWrite {
  readonly kind: "insert" | "update" | "delete";
  readonly entity: string;
  readonly rowId: string;
  readonly values: PhysicalEntityRow;
  readonly physicalBlobFields: readonly string[];
  /**
   * An update's or delete's logical `where`, conjoined with the id in the statement that writes the
   * row. Zero rows is then an ordinary result, so such a write has no
   * {@link PlannedStorageWrite.expectedRow}.
   */
  readonly guard?: Readonly<Record<string, unknown>>;
  readonly increments?: Readonly<Record<string, number>>;
  /** The columns the statement returns beside the id; every column when absent. */
  readonly returning?: readonly string[];
}

interface StorageRefDelta {
  readonly removed?: StorageRefRow;
  readonly added?: StorageRefRow;
}

interface PlannedStorageWrite {
  readonly write: ExactApplicationWrite;
  /** Present only when a blob-bearing row was pre-locked and planned. */
  readonly expectedRow?: boolean;
  readonly deltas: readonly StorageRefDelta[];
  readonly expectedOldBlobRefs: Readonly<Record<string, string | null>>;
  readonly expectedNewBlobRefs: Readonly<Record<string, string | null>>;
}

interface ProjectBindings {
  readonly entities: Readonly<Record<string, EntityTableBinding>>;
  readonly constraints: Readonly<Record<string, ConstraintRosterRow>>;
}

type EntityOperationContext =
  | {
      readonly kind: "select";
      readonly entity: string;
      readonly id: string;
      /** A read of an image bound to a shape roster: see {@link imageReadSuperseded}. */
      readonly imageRead?: true;
    }
  | {
      readonly kind: "insert" | "update";
      readonly entity: string;
      readonly values: PhysicalEntityRow;
      readonly physicalValues?: PhysicalEntityRow;
      /** A guarded update of an image bound to a shape roster: its statement reads like a select. */
      readonly imageRead?: true;
    }
  | {
      readonly kind: "delete";
      readonly entity: string;
      readonly id: string;
      /** A guarded delete of an image bound to a shape roster: as a guarded update. */
      readonly imageRead?: true;
    }
  | {
      readonly kind: "metadata";
      readonly imageRead?: true;
    };

interface EntityTableBinding {
  readonly table: Table;
  readonly selection: Readonly<Record<string, Column>>;
  readonly id: Column;
}

interface MetadataTableBinding {
  readonly table: Table;
  readonly columns: Readonly<Record<string, Column>>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const applicationStorageErrors = new WeakSet<object>();
function acceptedSelectorsEqual(
  left: AcceptedProjectActivationSelectorV1,
  right: AcceptedProjectActivationSelectorV1,
): boolean {
  return (
    left.acceptedRevisionId === right.acceptedRevisionId &&
    left.acceptedRecordId === right.acceptedRecordId &&
    left.head.seq === right.head.seq &&
    left.head.sessionId === right.head.sessionId &&
    left.head.walEpoch === right.head.walEpoch &&
    left.head.projectId === right.head.projectId
  );
}

function conflictingVersionActivationSelector(): Error {
  const error = Object.assign(
    new Error(
      "KST_DATABASE_EXECUTION_FAILED: version activation selector conflicts with the accepted row",
    ),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      fault: "system" as const,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          component: "shape-database" as const,
          phase: "activate" as const,
          reason: "conflicting-version-activation-selector" as const,
        }),
      }),
    },
  );
  physicalDatabaseErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

/** An exact retry of an accepted occurrence that carries other row rules or renames. */
function conflictingVersionActivation(part: "row-rules" | "renames"): Error {
  const error = Object.assign(
    new Error(
      `KST_DATABASE_EXECUTION_FAILED: version activation ${part === "row-rules" ? "row rules" : "renames"} conflict with the accepted row`,
    ),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      fault: "system" as const,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          component: "shape-database" as const,
          phase: "activate" as const,
          reason: `conflicting-version-activation-${part}` as const,
        }),
      }),
    },
  );
  physicalDatabaseErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

/**
 * True when `existing` is this occurrence: the same module and full selector.
 * The same occurrence with other row rules or renames refuses: both are part of it.
 */
function sameAcceptedActivation(
  existing: AcceptedVersionActivation,
  input: ActivationInput,
  accepted: AcceptedProjectActivationSelectorV1,
): boolean {
  if (
    existing.moduleId !== input.moduleId ||
    !acceptedSelectorsEqual(existing.acceptedSelector, accepted)
  )
    return false;
  if (shapeRowRulesKey(existing.rowRules) !== shapeRowRulesKey(requireRowRules(input))) {
    throw conflictingVersionActivation("row-rules");
  }
  if (shapeRenamesKey(existing.renames) !== shapeRenamesKey(requireRenames(input))) {
    throw conflictingVersionActivation("renames");
  }
  return true;
}

function decodeOwnedJson<T>(value: unknown, own: (value: unknown) => T): T | undefined {
  if (value === null || value === undefined) return undefined;
  let candidate = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      throw physicalFault("decode-result", "malformed-result");
    }
  }
  try {
    return own(candidate);
  } catch {
    throw physicalFault("decode-result", "malformed-result");
  }
}

function decodeAcceptedActivation(
  tenantId: string,
  row: PhysicalEntityRow,
): AcceptedVersionActivation {
  if (typeof row.moduleId !== "string" || row.moduleId.length === 0) {
    throw physicalFault("decode-result", "malformed-result");
  }
  let head: unknown = row.acceptedHead;
  if (typeof head === "string") {
    try {
      head = JSON.parse(head);
    } catch {
      throw physicalFault("decode-result", "malformed-result");
    }
  }
  try {
    const acceptedSelector = requireAcceptedSelector({
      tenantId,
      moduleId: row.moduleId,
      acceptedSelector: {
        head,
        acceptedRevisionId: row.acceptedRevisionId,
        acceptedRecordId: row.acceptedRecordId,
      },
      shapes: Object.freeze([]),
    } as ActivationInput);
    const rowRules = decodeOwnedJson(row.rowRules, ownShapeRowRules);
    const renames = decodeOwnedJson(row.renames, ownShapeRenames);
    return Object.freeze({
      moduleId: row.moduleId,
      acceptedSelector,
      ...(rowRules === undefined ? {} : { rowRules }),
      ...(renames === undefined ? {} : { renames }),
    });
  } catch (error) {
    if (error instanceof TypeError) {
      throw physicalFault("decode-result", "malformed-result");
    }
    throw error;
  }
}

/** KST_DATABASE_EXECUTION_FAILED for a SQLite transaction that never got the write lock; undefined for any other error. */
export function databaseBusyFault(error: unknown): Error | undefined {
  return readDatabaseVehicleFailure(error)?.kind === "busy"
    ? physicalFault("execute", "vehicle-failure")
    : undefined;
}

/** The coded fault for a vehicle failure no finer rule translates. */
function vehicleFailureFault(
  failure: DatabaseVehicleFailure,
  phase: PhysicalFaultPhase = "execute",
): Error {
  return quotaFault(failure) ?? physicalFault(phase, "vehicle-failure");
}

function querySnapshotWrite(): Error {
  const error = Object.assign(
    new Error(
      "KST_QUERY_HOST_AUTHORITY_FAILED: the database refused a write inside a read-only query snapshot",
    ),
    {
      code: "KST_QUERY_HOST_AUTHORITY_FAILED" as const,
      name: "PhysicalDatabaseError",
      fault: "system" as const,
      repair: {
        id: "report-system-fault" as const,
        params: Object.freeze({ reason: "query-snapshot-write" as const }),
      },
    },
  );
  physicalDatabaseErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

function isCodedShapeFault(value: unknown): value is Error {
  if (typeof value !== "object" || value === null) return false;
  const fault = value as { readonly code?: unknown; readonly fault?: unknown };
  return (
    typeof fault.code === "string" &&
    /^KST_[A-Z0-9_]+$/u.test(fault.code) &&
    (fault.fault === "user" || fault.fault === "system")
  );
}

async function shapeBoundary<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (
      (typeof error === "object" && error !== null && physicalDatabaseErrors.has(error)) ||
      isCodedShapeFault(error)
    ) {
      throw error;
    }
    if (isExactPortRefusal(error)) throw faultForPortRefusal(error);
    throw browserStorageQuotaFault(error) ?? physicalFault("execute", "vehicle-failure");
  }
}

function storageFacetFault(
  code: StorageDiagnosticCode,
  reason: string,
  params?: Readonly<Record<string, string | number | boolean>>,
): Error {
  const error = Object.assign(new Error(`${code}: application storage ${reason}`), {
    name: "ApplicationStorageError",
    code,
    fault: storageFaultForCode(code),
    repair: storageRepairForCode(code, params),
  });
  applicationStorageErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

function isPhysicalDatabaseError(value: unknown): boolean {
  return typeof value === "object" && value !== null && physicalDatabaseErrors.has(value);
}

function isApplicationStorageError(value: unknown): boolean {
  return typeof value === "object" && value !== null && applicationStorageErrors.has(value);
}

function uniqueCollision(row: ConstraintRosterRow): Error {
  const error = Object.assign(
    new Error(`KST_UNIQUE_FIELD_CONFLICT: ${row.entity}.${row.field} must be unique`),
    {
      name: "PhysicalDatabaseError",
      code: "KST_UNIQUE_FIELD_CONFLICT" as const,
      fault: "user" as const,
      repair: {
        id: "deduplicate-values-and-retry" as const,
        params: Object.freeze({ entity: row.entity, field: row.field }),
      },
    },
  );
  physicalDatabaseErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

/**
 * An application write from an image whose shape for `entity` is no longer the
 * current one. Activation changed the entity after the image was bound, so the
 * write could store values the current shape forbids; the caller retries on
 * the current image.
 */
export function imageShapeSuperseded(entity?: string): Error {
  const error = Object.assign(
    new Error(
      entity === undefined
        ? "KST_SHAPE_CHANGED_DURING_WRITE: an entity this application image reads changed shape after the image was bound; retry on the current image"
        : `KST_SHAPE_CHANGED_DURING_WRITE: ${entity} changed shape after this application image was bound; retry on the current image`,
    ),
    {
      name: "PhysicalDatabaseError",
      code: "KST_SHAPE_CHANGED_DURING_WRITE" as const,
      fault: "system" as const,
      repair: {
        id: "retry-after" as const,
        params: Object.freeze<Record<string, string>>(
          entity === undefined
            ? { reason: "shape-superseded" }
            : { reason: "shape-superseded", entity },
        ),
      },
    },
  );
  physicalDatabaseErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

function referenceRejection(
  row: ConstraintRosterRow & {
    readonly kind: "reference";
    readonly targetEntity: string;
  },
  reason: "missing-target" | "restrict-delete",
  targetId: string,
): Error {
  const error = Object.assign(
    new Error(
      `KST_REFERENCE_CONSTRAINT_VIOLATED: ${row.entity}.${row.field} reference to ${row.targetEntity} was rejected`,
    ),
    {
      name: "PhysicalDatabaseError",
      code: "KST_REFERENCE_CONSTRAINT_VIOLATED" as const,
      fault: "user" as const,
      repair: {
        id: "resolve-reference-constraint" as const,
        params: Object.freeze({
          reason,
          sourceEntity: row.entity,
          field: row.field,
          targetEntity: row.targetEntity,
          targetId,
        }),
      },
    },
  );
  physicalDatabaseErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

/**
 * Deleting a row that a retained reference column, or a reference field of a
 * retained entity, still names. Retained columns and tables keep their
 * reference constraints so their values stay correct if they are declared
 * again. Column cleanup drops only a retained field of a declared entity, so a
 * retained entity's reference is resolved by declaring the entity again, with
 * the field when the field itself is retained.
 */
function retainedReferenceRejection(
  reference: RetainedReference,
  targetEntity: string,
  targetId: string,
): Error {
  const { entity, field, retained } = reference;
  const message =
    retained === "field"
      ? `KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE: ${targetEntity} row ${targetId} is still referenced by the retained field ${entity}.${field}; ` +
        `drop the column with karst db cleanup, or declare ${entity}.${field} again and clear or change its values`
      : retained === "entity"
        ? `KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE: ${targetEntity} row ${targetId} is still referenced by ${entity}.${field} of the retained entity ${entity}; ` +
          `declare ${entity} again and clear or change its ${field} values`
        : `KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE: ${targetEntity} row ${targetId} is still referenced by the retained field ${entity}.${field} of the retained entity ${entity}; ` +
          `declare ${entity} again with ${field} and clear or change its ${field} values`;
  const error = Object.assign(new Error(message), {
    name: "PhysicalDatabaseError",
    code: "KST_DELETE_BLOCKED_BY_RETAINED_REFERENCE" as const,
    fault: "user" as const,
    repair: {
      id: "resolve-retained-reference" as const,
      params: Object.freeze({ entity, field, targetEntity, targetId, retained }),
    },
  });
  physicalDatabaseErrors.add(error);
  rememberApplicationDatabaseError(error, error);
  return error;
}

/**
 * A reference column outside the declared roster that keeps its constraint:
 * a retained field of a declared entity (`field`), a reference field of a
 * retained entity's declaration (`entity`), or a retained field of a retained
 * entity (`entity-and-field`).
 */
interface RetainedReference {
  readonly entity: string;
  readonly field: string;
  readonly retained: "field" | "entity" | "entity-and-field";
}

/** Constraint name to its retained reference; `undefined` marks a name two references share. */
type RetainedReferenceRoster = ReadonlyMap<string, RetainedReference | undefined>;

/**
 * Projection names every reference constraint `<table>_<field>_reference_fk`,
 * and an entity's table is its lowercased name; retained columns and tables
 * keep theirs.
 */
function retainedReferenceRoster(
  rows: readonly Record<string, unknown>[],
): RetainedReferenceRoster {
  const retainedEntities = new Set(
    rows.filter((row) => row.kind === "retained-entity").map((row) => String(row.entity)),
  );
  const roster = new Map<string, RetainedReference | undefined>();
  for (const row of rows) {
    if (row.kind !== "retained-reference" && row.kind !== "retained-entity-reference") continue;
    const entity = String(row.entity);
    const field = String(row.value);
    const name = `${entity.toLowerCase()}_${field}_reference_fk`;
    const existing = roster.get(name);
    const ambiguous = roster.has(name) && (existing?.entity !== entity || existing.field !== field);
    roster.set(
      name,
      ambiguous
        ? undefined
        : Object.freeze({
            entity,
            field,
            retained:
              row.kind === "retained-entity-reference"
                ? ("entity" as const)
                : retainedEntities.has(entity)
                  ? ("entity-and-field" as const)
                  : ("field" as const),
          }),
    );
  }
  return roster;
}

function blobInventoryMismatch(): Error {
  return Object.assign(physicalFault("translate", "vehicle-failure"), {
    reason: "blob-inventory-mismatch" as const,
  });
}

function exactDrizzleCause(error: unknown): { readonly cause: unknown } | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  try {
    if (Object.getPrototypeOf(error) !== DrizzleQueryError.prototype) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(error, "cause");
    return descriptor !== undefined && "value" in descriptor
      ? { cause: descriptor.value }
      : undefined;
  } catch {
    return undefined;
  }
}

function isExactPortRefusal(value: unknown): value is DatabasePortRefusal {
  if (typeof value !== "object" || value === null) return false;
  try {
    return Object.getPrototypeOf(value) === DatabasePortRefusal.prototype;
  } catch {
    return false;
  }
}

const SESSION_REFUSALS = new Set([
  "nested-transaction",
  "settled-session",
  "forged-session",
  "claimed-session",
  "touched-session",
  "unawaited-operation",
  "nested-rollback-boundary",
  "settled-rollback-boundary",
  "settled-operation-savepoint",
  "rollback-boundary-scope",
  "rollback-boundary-read-snapshot",
]);

function faultForPortRefusal(refusal: DatabasePortRefusal): Error {
  if (SESSION_REFUSALS.has(refusal.kind)) {
    return physicalFault("session-scope", "session-refusal");
  }
  if (refusal.kind === "result-malformed") {
    return physicalFault("decode-result", "malformed-result");
  }
  if (refusal.kind === "affected-count-malformed") {
    return physicalFault("decode-result", "malformed-affected-count");
  }
  return physicalFault("execute", "vehicle-failure");
}

function constraintByName(
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
  failure: DatabaseVehicleFailure,
): ConstraintRosterRow | undefined {
  return failure.constraint === undefined
    ? undefined
    : Object.hasOwn(constraints, failure.constraint)
      ? constraints[failure.constraint]
      : undefined;
}

function targetIdForReference(
  row: ConstraintRosterRow & {
    readonly kind: "reference";
    readonly targetEntity: string;
  },
  context: EntityOperationContext,
):
  | { readonly reason: "missing-target" | "restrict-delete"; readonly targetId: string }
  | undefined {
  if (context.kind === "insert" || context.kind === "update") {
    if (context.entity !== row.entity) return undefined;
    const targetId = context.physicalValues?.[row.name] ?? context.values[row.field];
    return typeof targetId === "string" && UUID.test(targetId)
      ? { reason: "missing-target", targetId }
      : undefined;
  }
  if (context.kind === "delete" && context.entity === row.targetEntity && UUID.test(context.id)) {
    return { reason: "restrict-delete", targetId: context.id };
  }
  return undefined;
}

/**
 * An image reads only the tables and columns of its own canonical projection,
 * which its activation verified. Karst changes project tables only by
 * activating another shape, which renames, retains or cleans up what an older
 * image still names, so an undefined table or column in an
 * image read means the image is superseded (KST_SHAPE_CHANGED_DURING_WRITE). Writes check the shape
 * registry first instead, and so does a snapshot's `readCollection`, since a
 * retained column still answers a select. A guarded write does both, since its
 * statement reads the tables its guard names.
 */
function imageReadSuperseded(
  failure: DatabaseVehicleFailure,
  context: EntityOperationContext,
): boolean {
  return (
    (context.kind === "select" ||
      context.kind === "metadata" ||
      context.kind === "update" ||
      context.kind === "delete") &&
    context.imageRead === true &&
    failure.kind === "undefined-object"
  );
}

/** The image entities whose current shape is not the image's, from `readImageShapeRows`. */
function supersededImageEntities(
  rows: PhysicalRows,
  shapes: ImageShapeRoster,
): ReadonlySet<string> {
  const registered = new Map<string, unknown>();
  const retained = new Set<string>();
  for (const row of rows) {
    if (row.kind === "shape") registered.set(String(row.entity), row.value);
    else if (row.kind === "retained-entity") retained.add(String(row.entity));
  }
  // A retained entity is no longer declared: its table is no image's to write.
  return new Set(
    [...shapes]
      .filter(([entity, contentId]) => retained.has(entity) || registered.get(entity) !== contentId)
      .map(([entity]) => entity),
  );
}

/** The image entities activation has superseded, as a write reads them before its first statement. */
async function readSupersededImageEntities(
  engine: PhysicalEngine,
  client: PhysicalSqlExecutor,
  shapes: ImageShapeRoster,
): Promise<ReadonlySet<string>> {
  return supersededImageEntities(
    await engine.readImageShapeRows(client, [...shapes.keys()].sort()),
    shapes,
  );
}

/**
 * The SQLite half of {@link imageReadSuperseded}. An undefined table or column is errcode 1, SQLite's
 * generic error, and only its prose would say more, so the shape registry decides. A failed
 * statement leaves a SQLite transaction usable, so this reads in the same session.
 */
async function imageFailureSuperseded(
  engine: PhysicalEngine,
  client: PhysicalSqlExecutor,
  failure: DatabaseVehicleFailure,
  shapes: ImageShapeRoster,
): Promise<boolean> {
  if (failure.provider !== "sqlite" || failure.kind !== "vehicle-fault" || failure.errcode !== 1) {
    return false;
  }
  return (await readSupersededImageEntities(engine, client, shapes)).size > 0;
}

function translateVehicleFailure(
  failure: DatabaseVehicleFailure,
  context: EntityOperationContext,
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
  retainedReferences?: RetainedReferenceRoster,
): Error {
  if (
    failure.kind === "raised-exception" &&
    failure.constraint === BLOB_GUARD_INVENTORY_MISMATCH_CONSTRAINT
  ) {
    return blobInventoryMismatch();
  }
  if (imageReadSuperseded(failure, context)) {
    return imageShapeSuperseded(context.kind === "select" ? context.entity : undefined);
  }
  // The only read-only transactions the host opens are query snapshots, so this is authored code
  // writing inside a query (the same refusal as a non-empty snapshot write set).
  if (failure.kind === "read-only-transaction") return querySnapshotWrite();
  const roster = constraintByName(constraints, failure);
  if (failure.kind === "unique-constraint") {
    if (roster?.kind === "primary-key") {
      return physicalFault("translate", "primary-key-collision");
    }
    if (roster?.kind === "unique" && "entity" in context && context.entity === roster.entity) {
      return uniqueCollision(roster);
    }
    return physicalFault("translate", "unresolved-constraint");
  }
  if (failure.kind === "foreign-key-constraint") {
    if (roster === undefined && context.kind === "delete" && UUID.test(context.id)) {
      const retained =
        failure.constraint === undefined ? undefined : retainedReferences?.get(failure.constraint);
      if (retained !== undefined)
        return retainedReferenceRejection(retained, context.entity, context.id);
    }
    if (roster?.kind !== "reference" || roster.targetEntity === undefined) {
      return physicalFault("translate", "unresolved-constraint");
    }
    const target = targetIdForReference(
      roster as ConstraintRosterRow & {
        readonly kind: "reference";
        readonly targetEntity: string;
      },
      context,
    );
    return target === undefined
      ? physicalFault("translate", "unresolved-constraint")
      : referenceRejection(
          roster as ConstraintRosterRow & {
            readonly kind: "reference";
            readonly targetEntity: string;
          },
          target.reason,
          target.targetId,
        );
  }
  return vehicleFailureFault(failure, "translate");
}

function translateDrizzleFailure(
  error: unknown,
  context: EntityOperationContext,
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
  retainedReferences?: RetainedReferenceRoster,
): Error {
  const wrapper = exactDrizzleCause(error);
  if (wrapper === undefined) return physicalFault("execute", "malformed-wrapper");
  const failure = readDatabaseVehicleFailure(wrapper.cause);
  if (failure !== undefined)
    return translateVehicleFailure(failure, context, constraints, retainedReferences);
  if (isExactPortRefusal(wrapper.cause)) return faultForPortRefusal(wrapper.cause);
  return physicalFault("translate", "unbranded-cause");
}

function malformedWriteValues(): never {
  throw physicalFault("execute", "malformed-write-values");
}

function exactPrototype(value: object, prototype: object): boolean {
  if (isProxy(value)) return false;
  try {
    return Object.getPrototypeOf(value) === prototype;
  } catch {
    return false;
  }
}

function dataDescriptors(
  value: object,
  malformed: () => never,
): ReadonlyMap<PropertyKey, PropertyDescriptor> {
  if (isProxy(value)) return malformed();
  let entries: Array<readonly [PropertyKey, PropertyDescriptor]>;
  try {
    entries = Reflect.ownKeys(value).map(
      (key) => [key, Object.getOwnPropertyDescriptor(value, key)!] as const,
    );
  } catch {
    return malformed();
  }
  if (entries.some(([, descriptor]) => !("value" in descriptor))) {
    return malformed();
  }
  return new Map(entries);
}

function snapshotValue(
  value: unknown,
  ancestors: WeakSet<object>,
  malformed: () => never,
  depth = 0,
): unknown {
  if (depth > 64) return malformed();
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  )
    return value;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : malformed();
  }
  if (typeof value !== "object" || isProxy(value) || ancestors.has(value)) {
    return malformed();
  }
  if (exactPrototype(value, Date.prototype)) {
    try {
      const milliseconds = Date.prototype.getTime.call(value);
      return Number.isFinite(milliseconds) ? new Date(milliseconds) : malformed();
    } catch {
      return malformed();
    }
  }
  if (exactPrototype(value, Uint8Array.prototype)) {
    try {
      return new Uint8Array(value as Uint8Array);
    } catch {
      return malformed();
    }
  }
  if (exactPrototype(value, ArrayBuffer.prototype)) {
    try {
      return ArrayBuffer.prototype.slice.call(value, 0) as ArrayBuffer;
    } catch {
      return malformed();
    }
  }

  ancestors.add(value);
  try {
    const descriptors = dataDescriptors(value, malformed);
    if (Array.isArray(value)) {
      if (!exactPrototype(value, Array.prototype)) return malformed();
      const length = descriptors.get("length")?.value;
      if (!Number.isSafeInteger(length) || length < 0) return malformed();
      const allowed = new Set<PropertyKey>(["length"]);
      const snapshot: unknown[] = [];
      for (let index = 0; index < length; index += 1) {
        const key = String(index);
        const descriptor = descriptors.get(key);
        if (descriptor === undefined || !("value" in descriptor)) return malformed();
        allowed.add(key);
        snapshot.push(snapshotValue(descriptor.value, ancestors, malformed, depth + 1));
      }
      if ([...descriptors.keys()].some((key) => !allowed.has(key))) {
        return malformed();
      }
      return Object.freeze(snapshot);
    }
    if (!exactPrototype(value, Object.prototype)) return malformed();
    const entries: Array<readonly [string, unknown]> = [];
    for (const [key, descriptor] of descriptors) {
      if (typeof key !== "string" || descriptor.enumerable !== true || !("value" in descriptor)) {
        return malformed();
      }
      entries.push([key, snapshotValue(descriptor.value, ancestors, malformed, depth + 1)]);
    }
    return Object.freeze(Object.fromEntries(entries));
  } finally {
    ancestors.delete(value);
  }
}

function snapshotWriteRecord(value: unknown): PhysicalEntityRow {
  const snapshot = snapshotValue(value, new WeakSet<object>(), malformedWriteValues);
  if (
    typeof snapshot !== "object" ||
    snapshot === null ||
    Array.isArray(snapshot) ||
    !exactPrototype(snapshot, Object.prototype)
  )
    return malformedWriteValues();
  return snapshot as PhysicalEntityRow;
}

function snapshotRows(rows: readonly unknown[]): readonly PhysicalEntityRow[] {
  if (!Array.isArray(rows)) return malformedResult();
  return Object.freeze(
    rows.map((row) => {
      const snapshot = snapshotValue(row, new WeakSet<object>(), malformedResult);
      if (
        typeof snapshot !== "object" ||
        snapshot === null ||
        Array.isArray(snapshot) ||
        !exactPrototype(snapshot, Object.prototype)
      )
        return malformedResult();
      return snapshot as PhysicalEntityRow;
    }),
  );
}

function snapshotPositionalRows(rows: readonly unknown[]): readonly (readonly unknown[])[] {
  if (!Array.isArray(rows)) return malformedResult();
  return Object.freeze(
    rows.map((row) => {
      const snapshot = snapshotValue(row, new WeakSet<object>(), malformedResult);
      return Array.isArray(snapshot) ? snapshot : malformedResult();
    }),
  );
}

function snapshotStorageWrites(
  value: readonly ExactApplicationWrite[],
): readonly ExactApplicationWrite[] {
  const snapshot = snapshotValue(value, new WeakSet<object>(), malformedWriteValues);
  if (!Array.isArray(snapshot)) return malformedWriteValues();
  return Object.freeze(
    snapshot.map((candidate) => {
      if (
        typeof candidate !== "object" ||
        candidate === null ||
        Array.isArray(candidate) ||
        !exactPrototype(candidate, Object.prototype)
      )
        return malformedWriteValues();
      const keys = Object.keys(candidate).sort();
      const allowed = new Set([
        "entity",
        "guard",
        "increments",
        "kind",
        "physicalBlobFields",
        "returning",
        "rowId",
        "values",
      ]);
      if (
        !keys.includes("entity") ||
        !keys.includes("kind") ||
        !keys.includes("physicalBlobFields") ||
        !keys.includes("rowId") ||
        !keys.includes("values") ||
        keys.some((key) => !allowed.has(key))
      )
        return malformedWriteValues();
      const write = candidate as Record<string, unknown>;
      if (
        (write.kind !== "insert" && write.kind !== "update" && write.kind !== "delete") ||
        typeof write.entity !== "string" ||
        write.entity.length === 0 ||
        typeof write.rowId !== "string" ||
        write.rowId.length === 0 ||
        typeof write.values !== "object" ||
        write.values === null ||
        Array.isArray(write.values) ||
        !exactPrototype(write.values, Object.prototype) ||
        !Array.isArray(write.physicalBlobFields) ||
        (write.guard !== undefined &&
          (write.kind === "insert" ||
            typeof write.guard !== "object" ||
            write.guard === null ||
            !exactPrototype(write.guard, Object.prototype))) ||
        (write.increments !== undefined &&
          (write.kind !== "update" || !validIncrements(write.increments, write.values))) ||
        (write.returning !== undefined &&
          (!Array.isArray(write.returning) ||
            write.returning.some((column) => typeof column !== "string")))
      )
        return malformedWriteValues();
      if (Object.hasOwn(write.values, "id")) return malformedWriteValues();
      if (write.kind === "delete" && Object.keys(write.values).length !== 0) {
        return malformedWriteValues();
      }
      const fields = write.physicalBlobFields;
      if (
        fields.some((field) => typeof field !== "string" || field.length === 0) ||
        new Set(fields).size !== fields.length
      )
        return malformedWriteValues();
      return Object.freeze({
        kind: write.kind,
        entity: write.entity,
        rowId: write.rowId,
        values: write.values as PhysicalEntityRow,
        physicalBlobFields: Object.freeze([...fields].sort()) as readonly string[],
        ...(write.guard === undefined
          ? {}
          : { guard: write.guard as Readonly<Record<string, unknown>> }),
        ...(write.increments === undefined
          ? {}
          : { increments: write.increments as Readonly<Record<string, number>> }),
        ...(write.returning === undefined
          ? {}
          : { returning: write.returning as readonly string[] }),
      });
    }),
  );
}

/** A non-empty record of finite numbers on fields `values` does not also set. */
function validIncrements(increments: unknown, values: object): boolean {
  if (
    typeof increments !== "object" ||
    increments === null ||
    !exactPrototype(increments, Object.prototype)
  )
    return false;
  const entries = Object.entries(increments);
  return (
    entries.length > 0 &&
    entries.every(([name, n]) => Number.isFinite(n) && !Object.hasOwn(values, name))
  );
}

function canonicalBlobHash(value: unknown): ContentHash | undefined {
  if (value === null) return undefined;
  if (
    typeof value !== "object" ||
    value === null ||
    Array.isArray(value) ||
    !exactPrototype(value, Object.prototype)
  )
    return malformedWriteValues();
  const keys = Object.keys(value).sort();
  if (
    (keys.join("\0") !== "ref" && keys.join("\0") !== "name\0ref") ||
    typeof (value as Record<string, unknown>).ref !== "string" ||
    (Object.hasOwn(value, "name") && typeof (value as Record<string, unknown>).name !== "string")
  )
    return malformedWriteValues();
  try {
    return assertContentHash((value as { readonly ref: string }).ref);
  } catch {
    return malformedWriteValues();
  }
}

function storageRowHasKeys(row: PhysicalEntityRow, keys: readonly string[]): boolean {
  return Object.keys(row).sort().join("\0") === [...keys].sort().join("\0");
}

function isStorageInteger(value: unknown): boolean {
  if (typeof value === "bigint") return value >= 0n;
  if (typeof value === "number") return Number.isSafeInteger(value) && value >= 0;
  if (typeof value !== "string" || !/^\d+$/.test(value)) return false;
  try {
    return BigInt(value) >= 0n;
  } catch {
    return false;
  }
}

function isStorageTimestamp(value: unknown): boolean {
  return (
    (value instanceof Date && Number.isFinite(value.valueOf())) ||
    (typeof value === "string" && value.length > 0)
  );
}

function mutationResult(
  rows: readonly unknown[],
  expected: "exactly-one" | "zero-or-one",
): PhysicalMutationResult {
  const snapshots = snapshotRows(rows);
  if (
    (expected === "exactly-one" && snapshots.length !== 1) ||
    (expected === "zero-or-one" && snapshots.length > 1)
  ) {
    throw physicalFault("decode-result", "malformed-result");
  }
  return Object.freeze({ rows: snapshots, affectedRows: snapshots.length });
}

function buildEntityBinding(table: Table): EntityTableBinding {
  const selection = Object.freeze({ ...getTableColumns(table) });
  const id = selection.id;
  if (id === undefined) throw physicalFault("execute", "vehicle-failure");
  return Object.freeze({ table, id, selection });
}

/** What a write's statement returns: the id and `returning`, or every column when absent. */
function returningSelection(
  binding: EntityTableBinding,
  returning: readonly string[] | undefined,
): Readonly<Record<string, Column>> {
  if (returning === undefined) return binding.selection;
  const selection: Record<string, Column> = { id: binding.id };
  for (const column of returning) {
    if (!Object.hasOwn(binding.selection, column)) {
      throw physicalFault("execute", "vehicle-failure");
    }
    selection[column] = binding.selection[column]!;
  }
  return selection;
}

function buildMetadataBinding(table: Table): MetadataTableBinding {
  return Object.freeze({ table, columns: Object.freeze({ ...getTableColumns(table) }) });
}

/** The engine's Karst control tables, bound once per engine. */
const KARST_BINDINGS = new WeakMap<PhysicalEngine, ReturnType<typeof bindKarstTables>>();

function bindKarstTables({ karstTables }: PhysicalEngine) {
  return Object.freeze({
    SHAPE_REGISTRY: buildMetadataBinding(karstTables.shapeRegistry),
    VERSION_ACTIVATIONS: buildMetadataBinding(karstTables.versionActivations),
    REQUEST_RECORDS: buildMetadataBinding(karstTables.requestRecords),
    RETAINED_STORAGE: buildMetadataBinding(karstTables.retainedStorage),
    ROW_RULE_APPLICATIONS: buildMetadataBinding(karstTables.rowRuleApplications),
    CHANGE_STREAM_HEADS: buildMetadataBinding(karstTables.changeStreamHeads),
    CHANGE_FACTS: buildMetadataBinding(karstTables.changeFacts),
  });
}

function karstBindings(engine: PhysicalEngine) {
  let bindings = KARST_BINDINGS.get(engine);
  if (bindings === undefined) {
    bindings = bindKarstTables(engine);
    KARST_BINDINGS.set(engine, bindings);
  }
  return bindings;
}

/** Logical project journal key. Distinct from the durable public cursor identity. */
export const PROJECT_CHANGE_JOURNAL_ID = "project-changes";
/** Durable public cursor identity. It cannot rotate on reopen. */
export const PROJECT_CHANGE_JOURNAL_INCARNATION = "project-changes-incarnation-2";
const PROJECT_BINDINGS = new WeakMap<object, ProjectBindings>();

function drizzleJson(value: PreparedJsonValue, jsonNull: SQL): unknown {
  if (value.kind === "sql-null") return null;
  return value.value === null ? jsonNull : value.value;
}

function exactReturnedKey(rows: readonly unknown[], key: string, expected: string): void {
  const snapshots = snapshotRows(rows);
  if (snapshots.length !== 1 || snapshots[0]?.[key] !== expected) return malformedResult();
}

function projectBindings(projection: ShapeProjection, engine: PhysicalEngine): ProjectBindings {
  const tables = engine.entityTables(projection);
  const existing = PROJECT_BINDINGS.get(tables);
  if (existing !== undefined) return existing;
  const bindings = Object.freeze({
    entities: Object.freeze(
      Object.fromEntries(
        Object.entries(tables).map(([entity, table]) => [entity, buildEntityBinding(table)]),
      ),
    ),
    constraints: Object.freeze(
      Object.fromEntries(projection.constraints.map((row) => [row.name, row])),
    ),
  });
  PROJECT_BINDINGS.set(tables, bindings);
  return bindings;
}

/** A projection's own tables are always Postgres's: a malformed one faults before any session. */
function prepareCanonicalBindings(projection: ShapeProjection): void {
  projectBindings(projection, pgPhysicalEngine);
}

/** Entity name to its change-journal row-fact table name for one projection, on every engine. */
export function journalTableNamesOf(projection: ShapeProjection): ReadonlyMap<string, string> {
  return new Map(
    Object.entries(projection.drizzleTables).map(([entity, table]) => [
      entity,
      getTableName(table as unknown as Table),
    ]),
  );
}

function exactArtifactAuthority(
  projection: ShapeProjection,
  authority?: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  const projectionKeys = new Set<PropertyKey>([
    "collectionFacts",
    "constraints",
    "drizzleTables",
    "entities",
    "generatedTables",
    "identifiers",
    "kit",
    "physicalToEntity",
    "references",
    "validators",
  ]);
  let expected: readonly (readonly [string, string])[];
  let authorityEntries: readonly (readonly [string, string])[];
  try {
    if (
      !isCanonicalShapeProjection(projection) ||
      isProxy(projection) ||
      !Object.isFrozen(projection) ||
      Object.getPrototypeOf(projection) !== Object.prototype
    )
      throw new Error("projection shape");
    const projectionKeysFound = Reflect.ownKeys(projection);
    if (
      projectionKeysFound.length !== projectionKeys.size ||
      projectionKeysFound.some((key) => !projectionKeys.has(key))
    )
      throw new Error("projection keys");
    for (const key of projectionKeysFound) {
      const descriptor = Object.getOwnPropertyDescriptor(projection, key);
      if (descriptor === undefined || descriptor.enumerable !== true || !("value" in descriptor))
        throw new Error("projection descriptor");
    }
    const roster = Object.getOwnPropertyDescriptor(projection, "physicalToEntity")!
      .value as ShapeProjection["physicalToEntity"];
    if (!Array.isArray(roster) || isProxy(roster) || !Object.isFrozen(roster)) {
      throw new Error("projection roster");
    }
    const rosterKeys = Reflect.ownKeys(roster);
    if (
      rosterKeys.length !== roster.length + 1 ||
      rosterKeys.some(
        (key) =>
          key !== "length" &&
          (typeof key !== "string" ||
            !Number.isSafeInteger(Number(key)) ||
            Number(key) < 0 ||
            Number(key) >= roster.length ||
            String(Number(key)) !== key),
      )
    )
      throw new Error("projection roster keys");
    expected = Array.from({ length: roster.length }, (_, index) => {
      const rowDescriptor = Object.getOwnPropertyDescriptor(roster, String(index));
      if (
        rowDescriptor === undefined ||
        rowDescriptor.enumerable !== true ||
        !("value" in rowDescriptor)
      )
        throw new Error("projection roster entry");
      const row = rowDescriptor.value as unknown;
      if (
        typeof row !== "object" ||
        row === null ||
        isProxy(row) ||
        !Object.isFrozen(row) ||
        Object.getPrototypeOf(row) !== Object.prototype
      )
        throw new Error("projection roster row");
      const keys = Reflect.ownKeys(row);
      if (keys.length !== 2 || !keys.includes("physical") || !keys.includes("entity")) {
        throw new Error("projection roster row keys");
      }
      const physical = Object.getOwnPropertyDescriptor(row, "physical");
      const entity = Object.getOwnPropertyDescriptor(row, "entity");
      if (
        physical === undefined ||
        entity === undefined ||
        physical.enumerable !== true ||
        entity.enumerable !== true ||
        !("value" in physical) ||
        !("value" in entity) ||
        typeof physical.value !== "string" ||
        typeof entity.value !== "string"
      )
        throw new Error("projection roster row descriptors");
      return [physical.value, entity.value] as const;
    }).sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));

    if (authority === undefined) {
      authorityEntries = expected;
    } else {
      if (
        isProxy(authority) ||
        !Object.isFrozen(authority) ||
        Object.getPrototypeOf(authority) !== Object.prototype
      )
        throw new Error("authority shape");
      authorityEntries = Reflect.ownKeys(authority).map((key) => {
        const descriptor = Object.getOwnPropertyDescriptor(authority, key);
        if (
          typeof key !== "string" ||
          descriptor === undefined ||
          descriptor.enumerable !== true ||
          !("value" in descriptor) ||
          typeof descriptor.value !== "string"
        )
          throw new Error("authority descriptor");
        return [key, descriptor.value] as const;
      });
    }
  } catch {
    throw physicalFault("bind", "vehicle-failure");
  }
  const actual = [...authorityEntries].sort(([left], [right]) =>
    left < right ? -1 : left > right ? 1 : 0,
  );
  if (
    actual.length !== expected.length ||
    actual.some(
      ([physical, entity], index) =>
        physical !== expected[index]?.[0] || entity !== expected[index]?.[1],
    )
  ) {
    throw physicalFault("bind", "vehicle-failure");
  }
  return Object.freeze(Object.fromEntries(expected));
}

function journalIdentity(value: string): string {
  return changeCursor(value, "0").streamId;
}

function journalPosition(value: unknown): string | undefined {
  let text: string;
  if (typeof value === "bigint") {
    text = String(value);
  } else if (typeof value === "number" && Number.isSafeInteger(value)) {
    text = String(value);
  } else if (typeof value === "string") {
    text = value;
  } else {
    return undefined;
  }
  try {
    return changeCursor("journal-position", text).position;
  } catch {
    return undefined;
  }
}

function sameChangeFact(left: ChangeFact, right: ChangeFact): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "row") {
    return right.kind === "row" && left.table === right.table;
  }
  if (left.kind === "shape") {
    return right.kind === "shape" && left.scope === right.scope;
  }
  return true;
}

function decodeChangeFactGroups(
  rows: readonly PhysicalEntityRow[],
  streamId: string,
  afterPosition: bigint,
  throughPosition: bigint,
):
  | { readonly ok: true; readonly groups: readonly ChangeFactGroup[] }
  | { readonly ok: false; readonly reason: "gap" | "malformed" } {
  const stored = new Map<string, Array<{ readonly ordinal: number; readonly fact: ChangeFact }>>();
  try {
    for (const row of rows) {
      if (!storageRowHasKeys(row, ["position", "ordinal", "kind", "scope"])) {
        throw new Error("malformed change fact row");
      }
      const storedPosition = journalPosition(row.position);
      if (
        storedPosition === undefined ||
        typeof row.ordinal !== "number" ||
        !Number.isSafeInteger(row.ordinal) ||
        row.ordinal < 0
      ) {
        throw new Error("malformed change fact coordinate");
      }
      let fact: ChangeFact;
      if (row.kind === "row" && typeof row.scope === "string") {
        fact = { kind: "row", table: row.scope };
      } else if (row.kind === "shape" && typeof row.scope === "string") {
        fact = { kind: "shape", scope: row.scope };
      } else if (row.kind === "scope-unknown" && row.scope === null) {
        fact = { kind: "scope-unknown" };
      } else {
        throw new Error("malformed change fact payload");
      }
      const group = stored.get(storedPosition) ?? [];
      group.push({ ordinal: row.ordinal, fact });
      stored.set(storedPosition, group);
    }
  } catch {
    return { ok: false, reason: "malformed" };
  }

  const groups: ChangeFactGroup[] = [];
  let expectedPosition = afterPosition + 1n;
  while (expectedPosition <= throughPosition) {
    const groupRows = stored.get(String(expectedPosition));
    if (groupRows === undefined) return { ok: false, reason: "gap" };
    if (groupRows.some((row, ordinal) => row.ordinal !== ordinal)) {
      return { ok: false, reason: "malformed" };
    }
    let canonical: readonly ChangeFact[];
    try {
      canonical = canonicalChangeFacts(groupRows.map(({ fact }) => fact));
    } catch {
      return { ok: false, reason: "malformed" };
    }
    if (
      canonical.length !== groupRows.length ||
      canonical.some((fact, index) => !sameChangeFact(fact, groupRows[index]!.fact))
    ) {
      return { ok: false, reason: "malformed" };
    }
    groups.push(changeFactGroup(changeCursor(streamId, String(expectedPosition)), canonical));
    expectedPosition += 1n;
  }
  return stored.size === groups.length
    ? { ok: true, groups: Object.freeze(groups) }
    : { ok: false, reason: "malformed" };
}

function changeJournalFullSnapshot(
  reason: FullSnapshotChangeRead["reason"],
  position: PhysicalChangeJournalHead,
): FullSnapshotChangeRead {
  return Object.freeze({
    type: "full-snapshot",
    reason,
    head: position.head,
    floor: position.floor,
  });
}

async function executeAuthorizedPacket(
  executor: ClaimedDatabaseSessionExecutor,
  moduleAuthority: ModuleDatabaseAuthority | undefined,
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
  packet: AuthorizedModulePacket,
  admitted: "select-only" | "all",
  onWrite?: (entity: string) => void,
  raw?: {
    readonly assertAllowed: () => Promise<void>;
    readonly recordScopeUnknown: () => void;
  },
  readRetainedReferences?: () => Promise<RetainedReferenceRoster | undefined>,
  /** The packet is an image's: an undefined table or column in a select is KST_SHAPE_CHANGED_DURING_WRITE. */
  imageShapes?: ImageShapeRoster,
): Promise<readonly unknown[]> {
  const authorized =
    moduleAuthority === undefined ? undefined : readAuthorizedModulePacket(packet, moduleAuthority);
  if (authorized === undefined) throw physicalFault("execute", "vehicle-failure");
  if (admitted === "select-only" && authorized.operation.kind !== "select") {
    throw physicalFault("execute", "vehicle-failure");
  }
  // A structured write has no SQL to run: only the write stage builds its statement.
  if (authorized.sql === "") throw physicalFault("execute", "vehicle-failure");
  // The Worker wrote this SQL with its own dialect, chosen apart from the session's engine.
  // Native SQL names no engine and is Postgres's, so a SQLite session takes only its own dialect's.
  if (
    executor.provider === "sqlite"
      ? authorized.collectionEngine !== "sqlite"
      : authorized.collectionEngine === "sqlite"
  ) {
    throw physicalFault("execute", "collection-dialect-mismatch");
  }
  if (authorized.operation.kind === "raw") {
    if (raw === undefined) throw physicalFault("execute", "vehicle-failure");
    await raw.assertAllowed();
  }
  let context: EntityOperationContext;
  if (authorized.operation.kind === "select" && imageShapes !== undefined) {
    context = { kind: "metadata", imageRead: true };
  } else if (
    authorized.operation.kind === "select" ||
    authorized.operation.kind === "raw" ||
    // One multi-row statement cannot name its failing row, so constraint
    // failures stay unresolved system faults. Hosts stage these rows singly.
    authorized.operation.kind === "insert-rows"
  ) {
    context = { kind: "metadata" };
  } else if (authorized.operation.kind === "delete") {
    context = {
      kind: "delete",
      entity: authorized.operation.entity,
      id: authorized.operation.targetId,
    };
  } else {
    context = {
      kind: authorized.operation.kind,
      entity: authorized.operation.entity,
      values: snapshotWriteRecord(authorized.operation.values),
    };
  }
  const retainedReferences =
    authorized.operation.kind === "delete" ? await readRetainedReferences?.() : undefined;
  let result;
  const mutation = authorized.operation.kind !== "select";
  try {
    result = await executor.execute({
      sql: authorized.sql,
      params: authorized.params as readonly DatabaseParameter[],
      result: mutation ? "affected-rows" : "rows",
      rowMode: authorized.method === "all" ? "array" : "object",
    });
  } catch (error) {
    const failure = readDatabaseVehicleFailure(error);
    if (failure !== undefined) {
      if (
        imageShapes !== undefined &&
        authorized.operation.kind === "select" &&
        (await imageFailureSuperseded(
          engineOf(executor.provider),
          strictSqlExecutor(executor),
          failure,
          imageShapes,
        ))
      ) {
        throw imageShapeSuperseded();
      }
      throw translateVehicleFailure(failure, context, constraints, retainedReferences);
    }
    if (isExactPortRefusal(error)) throw faultForPortRefusal(error);
    throw physicalFault("execute", "vehicle-failure");
  }
  if ((mutation && result.kind !== "affected-rows") || (!mutation && result.kind !== "rows"))
    return malformedResult();
  if (
    authorized.operation.kind === "raw" &&
    result.kind === "affected-rows" &&
    result.affectedRows > 0
  ) {
    raw!.recordScopeUnknown();
  } else if (
    authorized.operation.kind !== "raw" &&
    mutation &&
    result.kind === "affected-rows" &&
    result.affectedRows > 0
  ) {
    onWrite?.(authorized.operation.entity);
  }
  return authorized.method === "all"
    ? snapshotPositionalRows(result.rows)
    : snapshotRows(result.rows);
}

/**
 * Host-written statements outside any entity operation: a vehicle failure here is a fault with no
 * finer translation, and a refusal keeps its own.
 */
function strictSqlExecutor(executor: ClaimedDatabaseSessionExecutor): PhysicalSqlExecutor {
  return Object.freeze({
    async query(text: string, values: readonly unknown[] = []) {
      let result;
      try {
        result = await executor.execute({
          sql: text,
          params: values as readonly DatabaseParameter[],
          result: "rows",
          rowMode: "object",
        });
      } catch (error) {
        if (isExactPortRefusal(error)) throw faultForPortRefusal(error);
        throw physicalFault("execute", "vehicle-failure");
      }
      if (result.kind !== "rows") return malformedResult();
      return { rows: [...snapshotRows(result.rows)] };
    },
  });
}

/** One shared Drizzle/proxy bind used by project, application, and shape facets. */
async function bindDatabaseProxy(
  executor: ClaimedDatabaseSessionExecutor,
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
  retainedReferences?: () => RetainedReferenceRoster | undefined,
  imageShapes?: ImageShapeRoster,
) {
  const engine = engineOf(executor.provider);
  try {
    await engine.prepareSession(executor);
  } catch (error) {
    if (isExactPortRefusal(error)) throw faultForPortRefusal(error);
    throw physicalFault("bind", "vehicle-failure");
  }

  const database: PhysicalDrizzle = engine.drizzle(async (statement, params, rowMode) => {
    const result = await executor.execute({
      sql: statement,
      params: params as readonly DatabaseParameter[],
      result: "rows",
      rowMode,
    });
    if (result.kind !== "rows") {
      throw physicalFault("decode-result", "malformed-result");
    }
    return [...result.rows];
  });
  const execute = async <T>(
    context: EntityOperationContext,
    operation: () => PromiseLike<T>,
  ): Promise<T> => {
    try {
      return await operation();
    } catch (error) {
      if (imageShapes !== undefined && "imageRead" in context) {
        const failure = readDatabaseVehicleFailure(exactDrizzleCause(error)?.cause);
        if (
          failure !== undefined &&
          (await imageFailureSuperseded(engine, strictSqlExecutor(executor), failure, imageShapes))
        ) {
          throw imageShapeSuperseded(context.kind === "select" ? context.entity : undefined);
        }
      }
      throw translateDrizzleFailure(error, context, constraints, retainedReferences?.());
    }
  };
  return { engine, database, execute };
}

type BoundDatabaseProxy = Awaited<ReturnType<typeof bindDatabaseProxy>>;

type ReferenceRosterEntry = ConstraintRosterRow & {
  readonly kind: "reference";
  readonly targetEntity: string;
};

/**
 * SQLite reports a violated constraint by errcode alone, so a failed write cannot name the field,
 * the target or the kind of rejection Postgres reports. These checks find them first, inside the
 * write's own transaction, where `BEGIN IMMEDIATE` keeps what they read current. Foreign keys and
 * unique indexes stay on: a violation the checks miss answers KST_DATABASE_EXECUTION_FAILED, and never lands.
 */
function createSqliteWriteChecks({
  entities,
  constraints,
  database,
  execute,
  imageRead,
  retainedReferences,
  retainedProbe,
}: {
  readonly entities: Readonly<Record<string, EntityTableBinding>>;
  readonly constraints: Readonly<Record<string, ConstraintRosterRow>>;
  readonly database: PhysicalDrizzle;
  readonly execute: BoundDatabaseProxy["execute"];
  readonly imageRead: { readonly imageRead?: true };
  readonly retainedReferences: () => {
    readonly rows: PhysicalRows;
    readonly roster: RetainedReferenceRoster;
  };
  readonly retainedProbe: (reference: RetainedReference, id: string) => Promise<boolean>;
}) {
  const roster = Object.values(constraints);
  const uniqueRows = (entity: string) =>
    roster.filter((row) => row.kind === "unique" && row.entity === entity);
  const referenceRows = (entity: string) =>
    roster.filter(
      (row): row is ReferenceRosterEntry =>
        row.kind === "reference" && row.entity === entity && row.targetEntity !== undefined,
    );
  const bindingOf = (entity: string): EntityTableBinding => {
    const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
    if (binding === undefined) throw physicalFault("execute", "vehicle-failure");
    return binding;
  };
  const anyRow = async (binding: EntityTableBinding, where: SQL | undefined): Promise<boolean> =>
    (
      await execute({ kind: "metadata", ...imageRead }, () =>
        database.select({ id: binding.id }).from(binding.table).where(where).limit(1),
      )
    ).length > 0;
  const requireTarget = async (row: ReferenceRosterEntry, value: unknown): Promise<void> => {
    const target = bindingOf(row.targetEntity);
    if (!(await anyRow(target, eq(target.id, value)))) {
      throw referenceRejection(row, "missing-target", String(value));
    }
  };

  return Object.freeze({
    async beforeInsert(entity: string, values: PhysicalEntityRow): Promise<void> {
      const binding = bindingOf(entity);
      for (const row of uniqueRows(entity)) {
        const value = values[row.field];
        if (value === undefined || value === null) continue;
        if (await anyRow(binding, eq(binding.selection[row.field]!, value))) {
          throw uniqueCollision(row);
        }
      }
      const ownId = String(values.id).toLowerCase();
      for (const row of referenceRows(entity)) {
        const value = values[row.field];
        if (value === undefined || value === null) continue;
        // A row satisfies its own reference: the statement's end is when Postgres checks one.
        if (
          row.targetEntity === entity &&
          typeof value === "string" &&
          value.toLowerCase() === ownId
        ) {
          continue;
        }
        await requireTarget(row, value);
      }
    },

    async beforeUpdate(
      entity: string,
      id: string,
      values: PhysicalEntityRow,
      guardCondition: SQL | undefined,
      increments: Readonly<Record<string, number>> | undefined,
    ): Promise<void> {
      const binding = bindingOf(entity);
      const touched = (field: string): boolean =>
        Object.hasOwn(values, field) ||
        (increments !== undefined && Object.hasOwn(increments, field));
      const uniques = uniqueRows(entity).filter((row) => touched(row.field));
      const references = referenceRows(entity).filter((row) => touched(row.field));
      if (increments === undefined && uniques.length === 0 && references.length === 0) return;
      const target = eq(binding.id, id);
      const current = snapshotRows(
        await execute({ kind: "metadata", ...imageRead }, () =>
          database
            .select(binding.selection)
            .from(binding.table)
            .where(guardCondition === undefined ? target : and(guardCondition, target))
            .limit(1),
        ),
      )[0];
      // A missing or guard-failed row writes nothing: the write itself answers for that.
      if (current === undefined) return;
      const next: Record<string, unknown> = { ...values };
      for (const [field, amount] of Object.entries(increments ?? {})) {
        const sum = ((current[field] as number | null) ?? 0) + amount;
        // A real column would store the infinity Postgres's double precision refuses.
        if (!Number.isFinite(sum)) throw physicalFault("translate", "vehicle-failure");
        next[field] = sum;
      }
      for (const row of uniques) {
        const value = next[row.field];
        if (value === undefined || value === null) continue;
        const taken = and(eq(binding.selection[row.field]!, value), ne(binding.id, id));
        if (await anyRow(binding, taken)) throw uniqueCollision(row);
      }
      for (const row of references) {
        const value = next[row.field];
        if (value !== undefined && value !== null) await requireTarget(row, value);
      }
    },

    async beforeDelete(entity: string, id: string, guardCondition?: SQL): Promise<void> {
      if (guardCondition !== undefined) {
        const binding = bindingOf(entity);
        // A guard-failed row writes nothing, so its references must not refuse it by name.
        if (!(await anyRow(binding, and(guardCondition, eq(binding.id, id))))) return;
      }
      for (const row of roster) {
        if (row.kind !== "reference" || row.targetEntity !== entity) continue;
        const source = bindingOf(row.entity);
        const referencing = eq(source.selection[row.field]!, id);
        // A row may go with its own reference to itself, as on Postgres.
        const others = row.entity === entity ? and(referencing, ne(source.id, id)) : referencing;
        if (await anyRow(source, others)) {
          throw referenceRejection(row as ReferenceRosterEntry, "restrict-delete", id);
        }
      }
      const retained = retainedReferences();
      for (const row of retained.rows) {
        if (row.target !== entity) continue;
        const name = `${String(row.entity).toLowerCase()}_${String(row.value)}_reference_fk`;
        const reference = retained.roster.get(name);
        if (reference !== undefined && (await retainedProbe(reference, id))) {
          throw retainedReferenceRejection(reference, entity, id);
        }
      }
    },
  });
}

/**
 * A bound surface, its facets included, whose every method counts as session work from the call.
 * A write yields before its first statement, so a caller that drops its promise would otherwise
 * leave nothing in flight for the port to see, and the transaction would commit without the write.
 * The closures behind a surface call each other directly: only its callers can drop a promise.
 */
function trackedSurface<T extends object>(executor: ClaimedDatabaseSessionExecutor, surface: T): T {
  const tracked: Record<string, unknown> = {};
  for (const [name, member] of Object.entries(surface)) {
    tracked[name] =
      typeof member === "function"
        ? (...args: unknown[]) =>
            executor.track(() => (member as (...args: unknown[]) => unknown)(...args))
        : trackedSurface(executor, member as object);
  }
  return Object.freeze(tracked) as T;
}

/** Whether `id` is a row `context` may read: the collection's read rule and the id in one statement. */
async function readEntityReadable(
  { engine, database, execute }: BoundDatabaseProxy,
  projection: ShapeProjection,
  entities: Readonly<Record<string, EntityTableBinding>>,
  imageRead: { readonly imageRead?: true },
  entity: string,
  id: string,
  context: AccessContext,
): Promise<boolean> {
  const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
  if (binding === undefined) throw physicalFault("execute", "vehicle-failure");
  const guards = collectionGuardDatabase(
    projection,
    engine.entityTables(projection),
    engine.collectionDialect,
  );
  const collection = guards.schema.collections[entity]!;
  const rule = operationAccessWhere(guards.schema, collection, "read", context);
  if (rule === false) return false;
  const where = constrainWhere(collection, undefined, rule);
  const target = eq(binding.id, id);
  const rows = await execute({ kind: "select", entity, id, ...imageRead }, () =>
    database
      .select({ id: binding.id })
      .from(binding.table)
      .where(
        where === undefined
          ? target
          : and(renderCollectionGuard(guards, entity, where).condition, target),
      )
      .limit(1),
  );
  return snapshotRows(rows).length > 0;
}

/**
 * Capture and run one collection read on a snapshot session. An image's read first refuses KST_SHAPE_CHANGED_DURING_WRITE
 * when an entity it reaches has a newer shape, as a write does: a column activation retained still
 * answers the select, with values the current shape no longer declares. Only `query` is reachable
 * from a read; its statement runs as the Worker's packet does, and its rows are the positional rows
 * the packet returns, for the same dialect reader to decode.
 */
async function readSnapshotCollection(
  executor: ClaimedDatabaseSessionExecutor,
  engine: PhysicalEngine,
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
  projection: ShapeProjection,
  imageShapes: ImageShapeRoster | undefined,
  supersededEntities: (() => Promise<ReadonlySet<string>>) | undefined,
  method: SnapshotCollectionRead,
  options: unknown,
): Promise<unknown> {
  const database = collectionGuardDatabase(
    projection,
    engine.entityTables(projection),
    engine.collectionDialect,
  );
  const operation = captureCollectionOperation(database.schema, method, options);
  if (supersededEntities !== undefined) {
    const superseded = await supersededEntities();
    const stale = operation.reach.reads.find((entity) => superseded.has(entity));
    if (stale !== undefined) throw imageShapeSuperseded(stale);
  }
  // A read reaches its port only at `query`.
  const unreachable = (): Promise<never> =>
    Promise.reject(physicalFault("execute", "vehicle-failure"));
  const port: CollectionOperationPort = {
    transaction: (run) => run(port),
    async query(statement) {
      let result;
      try {
        result = await executor.execute({
          sql: statement.sql,
          params: statement.params as readonly DatabaseParameter[],
          result: "rows",
          rowMode: "array",
        });
      } catch (error) {
        const failure = readDatabaseVehicleFailure(error);
        if (failure !== undefined) {
          if (
            imageShapes !== undefined &&
            (await imageFailureSuperseded(
              engine,
              strictSqlExecutor(executor),
              failure,
              imageShapes,
            ))
          ) {
            throw imageShapeSuperseded();
          }
          throw translateVehicleFailure(
            failure,
            imageShapes === undefined
              ? { kind: "metadata" }
              : { kind: "metadata", imageRead: true },
            constraints,
          );
        }
        if (isExactPortRefusal(error)) throw faultForPortRefusal(error);
        throw physicalFault("execute", "vehicle-failure");
      }
      if (result.kind !== "rows") return malformedResult();
      // The reader decodes nested relation rows in place, so it gets a thawed copy, as a Worker's
      // packet result arrives by structured clone.
      return structuredClone(snapshotPositionalRows(result.rows));
    },
    insert: unreachable,
    insertMany: unreachable,
    update: unreachable,
    remove: unreachable,
  };
  return executeCollectionOperation(database, operation, port);
}

/** The ledger's statements on one session: only the admitted ones, and rows checked to their shape. */
function storageStatementClient(
  engine: PhysicalEngine,
  executor: Pick<ClaimedDatabaseSessionExecutor, "execute">,
): StorageTxn {
  const LEDGER_SQL = engine.storage.ledger;
  const storageAtMostOneRow = new Set<string>([
    LEDGER_SQL.selectObjectByHash,
    LEDGER_SQL.deleteRef,
    LEDGER_SQL.countRefs,
    LEDGER_SQL.transitionPendingToAttached,
    LEDGER_SQL.transitionAttachedToOrphaned,
    LEDGER_SQL.transitionOrphanedToAttached,
    LEDGER_SQL.insertRef,
    LEDGER_SQL.releasePending,
    LEDGER_SQL.selectPendingForUpdate,
  ]);
  const storageExactlyOneRow = new Set<string>([
    LEDGER_SQL.countRefs,
    LEDGER_SQL.advisoryHashLock,
    LEDGER_SQL.selectPendingForUpdate,
  ]);
  const storageStatements = new Set<string>([
    LEDGER_SQL.advisoryHashLock,
    LEDGER_SQL.countRefs,
    LEDGER_SQL.deleteRef,
    LEDGER_SQL.ensurePendingRow,
    LEDGER_SQL.insertRef,
    LEDGER_SQL.releasePending,
    LEDGER_SQL.resetRefDetachGuc,
    LEDGER_SQL.selectObjectByHash,
    LEDGER_SQL.selectPendingForUpdate,
    LEDGER_SQL.selectRefsByHash,
    LEDGER_SQL.selectRefsForRow,
    LEDGER_SQL.setRefDetachGuc,
    LEDGER_SQL.transitionAttachedToOrphaned,
    LEDGER_SQL.transitionOrphanedToAttached,
    LEDGER_SQL.transitionPendingToAttached,
    ...engine.storage.permitStatements,
  ]);
  const storageHashResultParameter = new Map<string, number>([
    [LEDGER_SQL.deleteRef, 3],
    [LEDGER_SQL.insertRef, 3],
    [LEDGER_SQL.transitionAttachedToOrphaned, 0],
    [LEDGER_SQL.transitionOrphanedToAttached, 0],
    [LEDGER_SQL.transitionPendingToAttached, 0],
  ]);
  const storageRowsAreValid = (
    text: string,
    values: readonly unknown[],
    rows: readonly PhysicalEntityRow[],
  ): boolean => {
    const control = engine.storage.controlRowsValid(text, values, rows);
    if (control !== undefined) return control;
    if (text === LEDGER_SQL.ensurePendingRow) return rows.length === 0;
    if (text === LEDGER_SQL.selectObjectByHash) {
      return rows.every(
        (row) =>
          storageRowHasKeys(row, [
            "hash",
            "sizeBytes",
            "contentType",
            "uploaderPrincipal",
            "uploadGrantDigest",
            "state",
            "createdAt",
            "orphanedAt",
          ]) &&
          row.hash === values[0] &&
          typeof row.hash === "string" &&
          isContentHash(row.hash) &&
          isStorageInteger(row.sizeBytes) &&
          typeof row.contentType === "string" &&
          row.contentType.length > 0 &&
          (row.uploaderPrincipal === null ||
            (typeof row.uploaderPrincipal === "string" && row.uploaderPrincipal.length > 0)) &&
          (row.uploadGrantDigest === null || typeof row.uploadGrantDigest === "string") &&
          (row.state === "pending" || row.state === "attached" || row.state === "orphaned") &&
          isStorageTimestamp(row.createdAt) &&
          (row.orphanedAt === null || isStorageTimestamp(row.orphanedAt)),
      );
    }
    if (text === LEDGER_SQL.selectRefsForRow) {
      return rows.every(
        (row) =>
          storageRowHasKeys(row, ["entity", "rowId", "field", "hash"]) &&
          row.entity === values[0] &&
          row.rowId === values[1] &&
          typeof row.field === "string" &&
          row.field.length > 0 &&
          typeof row.hash === "string" &&
          isContentHash(row.hash),
      );
    }
    if (text === LEDGER_SQL.selectRefsByHash) {
      return rows.every(
        (row) =>
          storageRowHasKeys(row, ["entity", "rowId", "field", "hash"]) &&
          typeof row.entity === "string" &&
          typeof row.rowId === "string" &&
          typeof row.field === "string" &&
          row.hash === values[0],
      );
    }
    if (text === LEDGER_SQL.countRefs) {
      return storageRowHasKeys(rows[0]!, ["n"]) && isStorageInteger(rows[0]!.n);
    }
    if (text === LEDGER_SQL.selectPendingForUpdate || text === LEDGER_SQL.releasePending) {
      return rows.every(
        (row) =>
          storageRowHasKeys(row, ["principal", "pendingBytes"]) &&
          row.principal === values[0] &&
          isStorageInteger(row.pendingBytes),
      );
    }
    const hashParameter = storageHashResultParameter.get(text);
    if (hashParameter !== undefined) {
      return rows.every(
        (row) =>
          storageRowHasKeys(row, ["hash"]) &&
          row.hash === values[hashParameter] &&
          typeof row.hash === "string" &&
          isContentHash(row.hash),
      );
    }
    return false;
  };
  return Object.freeze({
    ...storageClientStatements(engine),
    async query(text: string, values: readonly unknown[] = []) {
      if (!storageStatements.has(text)) return malformedResult();
      let result;
      try {
        result = await executor.execute({
          sql: text,
          params: values as readonly DatabaseParameter[],
          result: "rows",
          rowMode: "object",
        });
      } catch (error) {
        if (isExactPortRefusal(error)) throw faultForPortRefusal(error);
        const quota = browserStorageQuotaFault(error);
        if (quota !== undefined) throw quota;
        if (readDatabaseVehicleFailure(error) !== undefined) {
          throw storageFacetFault(KST_STORAGE_PROVIDER_INCONSISTENT, "ledger statement failed");
        }
        throw storageFacetFault(KST_STORAGE_PROVIDER_INCONSISTENT, "ledger statement failed");
      }
      if (result.kind !== "rows") return malformedResult();
      const rows = snapshotRows(result.rows);
      if (
        (storageAtMostOneRow.has(text) && rows.length > 1) ||
        (storageExactlyOneRow.has(text) && rows.length !== 1) ||
        !storageRowsAreValid(text, values, rows)
      )
        return malformedResult();
      return { rows: [...rows] };
    },
  });
}

async function runStorageOperation<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (isPhysicalDatabaseError(error) || isApplicationStorageError(error)) throw error;
    if (error instanceof StorageObjectMissingError) {
      throw storageFacetFault(KST_STORAGE_OBJECT_MISSING, "object missing", {
        hash: error.hash,
        reason: "object-missing",
      });
    }
    throw storageFacetFault(KST_STORAGE_PROVIDER_INCONSISTENT, "ledger invariant failed");
  }
}

async function bindProxy(
  executor: ClaimedDatabaseSessionExecutor,
  entities: Readonly<Record<string, EntityTableBinding>>,
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
): Promise<PhysicalDatabase>;
async function bindProxy(
  executor: ClaimedDatabaseSessionExecutor,
  entities: Readonly<Record<string, EntityTableBinding>>,
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
  applicationExecutor: undefined,
  moduleAuthority: undefined,
  boundProxy: BoundDatabaseProxy,
): Promise<PhysicalDatabase>;
async function bindProxy(
  executor: ApplicationAssemblyDatabaseExecutor,
  entities: Readonly<Record<string, EntityTableBinding>>,
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
  applicationExecutor: ApplicationAssemblyDatabaseExecutor,
  moduleAuthority: ModuleDatabaseAuthority | undefined,
  boundProxy: undefined,
  imageShapes: ImageShapeRoster | undefined,
  projection: ShapeProjection,
): Promise<ApplicationPhysicalDatabase>;
async function bindProxy(
  executor: ClaimedDatabaseSessionExecutor,
  entities: Readonly<Record<string, EntityTableBinding>>,
  constraints: Readonly<Record<string, ConstraintRosterRow>>,
  applicationExecutor?: ApplicationAssemblyDatabaseExecutor,
  moduleAuthority?: ModuleDatabaseAuthority,
  boundProxy?: BoundDatabaseProxy,
  imageShapes?: ImageShapeRoster,
  projection?: ShapeProjection,
): Promise<PhysicalDatabase | ApplicationPhysicalDatabase> {
  // Names the retained reference constraints a refused delete's foreign key
  // may be. Read before the transaction's first delete: with the image shapes
  // when the binder has them, else on its own. A failed statement leaves the
  // PostgreSQL transaction aborted, so the failure path cannot read it.
  let retainedReferences: RetainedReferenceRoster | undefined;
  const { engine, database, execute } =
    boundProxy ??
    (await bindDatabaseProxy(executor, constraints, () => retainedReferences, imageShapes));
  const { CHANGE_FACTS, CHANGE_STREAM_HEADS, REQUEST_RECORDS, SHAPE_REGISTRY } =
    karstBindings(engine);
  const strict = strictSqlExecutor(executor);
  // The rows behind the roster, for the checks of an engine with no constraint names to translate.
  let retainedReferenceRows: PhysicalRows = [];
  const readRetainedReferences = async (): Promise<void> => {
    if (retainedReferences !== undefined) return;
    retainedReferenceRows = await engine.readRetainedReferenceRows(strict);
    retainedReferences = retainedReferenceRoster(retainedReferenceRows);
  };
  // An application write first reads which image entities activation has changed since the image
  // was bound, under a lock that keeps activation from changing them before the transaction ends.
  // The same read names the image entities' retained blob fields, whose refs a
  // row delete releases.
  let imageShapeState: Promise<ImageShapeState> | undefined;
  const imageRead = imageShapes === undefined ? {} : { imageRead: true as const };
  const readImageShapeState = async (shapes: ImageShapeRoster): Promise<ImageShapeState> => {
    const rows = await engine.readImageShapeRows(strict, [...shapes.keys()].sort());
    const retainedBlobEntities = new Set<string>();
    for (const row of rows) {
      if (row.kind === "retained-blob") retainedBlobEntities.add(String(row.entity));
    }
    const state = Object.freeze({
      superseded: supersededImageEntities(rows, shapes),
      retainedBlobEntities,
    });
    retainedReferenceRows = rows;
    retainedReferences = retainedReferenceRoster(rows);
    return state;
  };
  // Undefined without an image roster, so an unguarded write issues its
  // statement in the same turn as before.
  const requireCurrentImageShapes = (
    written: readonly string[],
  ): Promise<ImageShapeState> | undefined => {
    if (imageShapes === undefined || applicationExecutor === undefined) return undefined;
    imageShapeState ??= readImageShapeState(imageShapes);
    return imageShapeState.then((state) => {
      const stale = written.find((entity) => state.superseded.has(entity));
      if (stale !== undefined) throw imageShapeSuperseded(stale);
      return state;
    });
  };
  const currentTransactionIdentity = (): Promise<SubstrateTxn> =>
    engine.currentTransactionIdentity(strict);
  const recordedProjectTables = new Set<string>();
  let recordedScopeUnknown = false;
  const recordProjectEntity = (entity: string): void => {
    const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
    if (binding === undefined) throw physicalFault("execute", "vehicle-failure");
    recordedProjectTables.add(getTableName(binding.table));
  };
  let changeFactsAppended = false;
  const readChangeJournalHead = async (
    journalIdInput: string,
    lock = false,
  ): Promise<PhysicalChangeJournalHead> => {
    const journalId = journalIdentity(journalIdInput);
    const query = database
      .select({
        incarnation: CHANGE_STREAM_HEADS.columns.incarnation!,
        head: CHANGE_STREAM_HEADS.columns.head!,
        floor: CHANGE_STREAM_HEADS.columns.floor!,
      })
      .from(CHANGE_STREAM_HEADS.table)
      .where(eq(CHANGE_STREAM_HEADS.columns.streamId!, journalId))
      .limit(2);
    const rows = await execute({ kind: "metadata" }, () =>
      lock ? engine.lockSelectedRows(query) : query,
    );
    const snapshots = snapshotRows(rows);
    if (snapshots.length === 0) {
      throw physicalFault("execute", "change-journal-uninitialized");
    }
    if (snapshots.length !== 1) {
      throw physicalFault("decode-result", "change-journal-corrupt");
    }
    const row = snapshots[0]!;
    const head = journalPosition(row.head);
    const floor = journalPosition(row.floor);
    if (
      !storageRowHasKeys(row, ["incarnation", "head", "floor"]) ||
      typeof row.incarnation !== "string" ||
      head === undefined ||
      floor === undefined ||
      BigInt(floor) > BigInt(head)
    ) {
      throw physicalFault("decode-result", "change-journal-corrupt");
    }
    let cursorStreamId: string;
    try {
      cursorStreamId = journalIdentity(row.incarnation);
    } catch {
      throw physicalFault("decode-result", "change-journal-corrupt");
    }
    return Object.freeze({
      head: changeCursor(cursorStreamId, head),
      floor: changeFloor(cursorStreamId, floor),
    });
  };
  const journal: PhysicalChangeJournalDatabase = {
    async initializeChangeJournal(
      journalIdInput: string,
      cursorStreamIdInput: string,
    ): Promise<PhysicalChangeJournalHead> {
      const journalId = journalIdentity(journalIdInput);
      const cursorStreamId = journalIdentity(cursorStreamIdInput);
      await execute({ kind: "metadata" }, () =>
        database
          .insert(CHANGE_STREAM_HEADS.table)
          .values({
            streamId: journalId,
            incarnation: cursorStreamId,
            head: 0n,
            floor: 0n,
          })
          .onConflictDoNothing({
            target: [CHANGE_STREAM_HEADS.columns.streamId!],
          }),
      );
      const position = await readChangeJournalHead(journalId);
      if (position.head.streamId !== cursorStreamId) {
        throw physicalFault("execute", "change-journal-incarnation-mismatch");
      }
      return position;
    },

    async appendChangeFacts(
      journalIdInput: string,
      facts: readonly ChangeFactInput[],
    ): Promise<ChangeCursor> {
      const journalId = journalIdentity(journalIdInput);
      const canonical = canonicalChangeFacts(facts);
      if (canonical.length === 0) {
        return (await readChangeJournalHead(journalId)).head;
      }
      if (changeFactsAppended) {
        throw physicalFault("execute", "change-journal-already-appended");
      }
      changeFactsAppended = true;
      const rows = await execute({ kind: "metadata" }, () =>
        database
          .update(CHANGE_STREAM_HEADS.table)
          .set({ head: sql`${CHANGE_STREAM_HEADS.columns.head!} + 1` })
          .where(eq(CHANGE_STREAM_HEADS.columns.streamId!, journalId))
          .returning({
            incarnation: CHANGE_STREAM_HEADS.columns.incarnation!,
            head: CHANGE_STREAM_HEADS.columns.head!,
          }),
      );
      const snapshots = snapshotRows(rows);
      const row = snapshots.length === 1 ? snapshots[0] : undefined;
      const position = row === undefined ? undefined : journalPosition(row.head);
      if (row === undefined) {
        throw physicalFault("execute", "change-journal-uninitialized");
      }
      if (
        !storageRowHasKeys(row, ["incarnation", "head"]) ||
        typeof row.incarnation !== "string" ||
        position === undefined
      ) {
        throw physicalFault("decode-result", "change-journal-corrupt");
      }
      let cursorStreamId: string;
      try {
        cursorStreamId = journalIdentity(row.incarnation);
      } catch {
        throw physicalFault("decode-result", "change-journal-corrupt");
      }
      await execute({ kind: "metadata" }, () =>
        database.insert(CHANGE_FACTS.table).values(
          canonical.map((fact, ordinal) => ({
            streamId: journalId,
            incarnation: cursorStreamId,
            position: BigInt(position),
            ordinal,
            kind: fact.kind,
            scope: fact.kind === "row" ? fact.table : fact.kind === "shape" ? fact.scope : null,
          })),
        ),
      );
      return changeCursor(cursorStreamId, position);
    },

    readChangeJournalHead,

    async scanChangeFacts(journalIdInput: string, after?: ChangeCursor): Promise<ChangeRead> {
      const journalId = journalIdentity(journalIdInput);
      const position = await readChangeJournalHead(journalId);
      if (after === undefined) {
        return changeJournalFullSnapshot("initial", position);
      }
      const admitted = admitChangeCursor(after);
      if (admitted === undefined) {
        return changeJournalFullSnapshot("malformed", position);
      }
      if (admitted.streamId !== position.head.streamId) {
        return changeJournalFullSnapshot("stream-mismatch", position);
      }
      const afterPosition = BigInt(admitted.position);
      const floorPosition = BigInt(position.floor.position);
      const headPosition = BigInt(position.head.position);
      if (afterPosition < floorPosition) {
        return changeJournalFullSnapshot("below-floor", position);
      }
      if (afterPosition > headPosition) {
        return changeJournalFullSnapshot("gap", position);
      }
      const rows = await execute({ kind: "metadata" }, () =>
        database
          .select({
            position: CHANGE_FACTS.columns.position!,
            ordinal: CHANGE_FACTS.columns.ordinal!,
            kind: CHANGE_FACTS.columns.kind!,
            scope: CHANGE_FACTS.columns.scope!,
          })
          .from(CHANGE_FACTS.table)
          .where(
            and(
              eq(CHANGE_FACTS.columns.streamId!, journalId),
              eq(CHANGE_FACTS.columns.incarnation!, position.head.streamId),
              gt(CHANGE_FACTS.columns.position!, afterPosition),
              lte(CHANGE_FACTS.columns.position!, headPosition),
            )!,
          )
          .orderBy(asc(CHANGE_FACTS.columns.position!), asc(CHANGE_FACTS.columns.ordinal!)),
      );
      const decoded = decodeChangeFactGroups(
        snapshotRows(rows),
        position.head.streamId,
        afterPosition,
        headPosition,
      );
      if (!decoded.ok) {
        return changeJournalFullSnapshot(decoded.reason, position);
      }
      return Object.freeze({
        type: "incremental",
        head: position.head,
        floor: position.floor,
        groups: decoded.groups,
      });
    },

    async compactChangeFactsThrough(
      journalIdInput: string,
      cursor: ChangeCursor,
    ): Promise<ChangeFloor> {
      const journalId = journalIdentity(journalIdInput);
      const admitted = admitChangeCursor(cursor);
      if (admitted === undefined) {
        throw physicalFault("execute", "change-journal-compaction-refused");
      }
      const position = await readChangeJournalHead(journalId, true);
      if (admitted.streamId !== position.head.streamId) {
        throw physicalFault("execute", "change-journal-incarnation-mismatch");
      }
      const target = BigInt(admitted.position);
      if (target > BigInt(position.head.position)) {
        throw physicalFault("execute", "change-journal-compaction-refused");
      }
      if (target <= BigInt(position.floor.position)) return position.floor;
      const prefixRows = await execute({ kind: "metadata" }, () =>
        database
          .select({
            position: CHANGE_FACTS.columns.position!,
            ordinal: CHANGE_FACTS.columns.ordinal!,
            kind: CHANGE_FACTS.columns.kind!,
            scope: CHANGE_FACTS.columns.scope!,
          })
          .from(CHANGE_FACTS.table)
          .where(
            and(
              eq(CHANGE_FACTS.columns.streamId!, journalId),
              eq(CHANGE_FACTS.columns.incarnation!, admitted.streamId),
              gt(CHANGE_FACTS.columns.position!, BigInt(position.floor.position)),
              lte(CHANGE_FACTS.columns.position!, target),
            )!,
          )
          .orderBy(asc(CHANGE_FACTS.columns.position!), asc(CHANGE_FACTS.columns.ordinal!)),
      );
      const prefix = decodeChangeFactGroups(
        snapshotRows(prefixRows),
        admitted.streamId,
        BigInt(position.floor.position),
        target,
      );
      if (!prefix.ok) {
        throw physicalFault("execute", "change-journal-compaction-refused");
      }
      const rows = await execute({ kind: "metadata" }, () =>
        database
          .update(CHANGE_STREAM_HEADS.table)
          .set({ floor: target })
          .where(
            and(
              eq(CHANGE_STREAM_HEADS.columns.streamId!, journalId),
              eq(CHANGE_STREAM_HEADS.columns.incarnation!, admitted.streamId),
              eq(CHANGE_STREAM_HEADS.columns.floor!, BigInt(position.floor.position)),
              gte(CHANGE_STREAM_HEADS.columns.head!, target),
            )!,
          )
          .returning({ floor: CHANGE_STREAM_HEADS.columns.floor! }),
      );
      const snapshots = snapshotRows(rows);
      if (
        snapshots.length !== 1 ||
        !storageRowHasKeys(snapshots[0]!, ["floor"]) ||
        journalPosition(snapshots[0]!.floor) !== admitted.position
      ) {
        throw physicalFault("execute", "change-journal-compaction-refused");
      }
      await execute({ kind: "metadata" }, () =>
        database
          .delete(CHANGE_FACTS.table)
          .where(
            and(
              eq(CHANGE_FACTS.columns.streamId!, journalId),
              eq(CHANGE_FACTS.columns.incarnation!, admitted.streamId),
              lte(CHANGE_FACTS.columns.position!, target),
            )!,
          ),
      );
      return changeFloor(admitted.streamId, admitted.position);
    },
  };
  const writeChecks =
    executor.provider === "sqlite"
      ? createSqliteWriteChecks({
          entities,
          constraints,
          database,
          execute,
          imageRead,
          retainedReferences: () => ({
            rows: retainedReferenceRows,
            roster: retainedReferences ?? new Map(),
          }),
          retainedProbe: async (reference, id) =>
            (
              await strict.query(
                `select 1 as "present" from ${engine.entityTableName(reference.entity)}
                  where ${quoteIdentifier(reference.field)} = $1 limit 1`,
                [id.toLowerCase()],
              )
            ).rows.length > 0,
        })
      : undefined;
  const selectEntityByIdForUpdate = async (
    entity: string,
    id: string,
  ): Promise<PhysicalEntityRow | undefined> => {
    const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
    if (binding === undefined) throw physicalFault("execute", "vehicle-failure");
    const rows = await execute({ kind: "select", entity, id, ...imageRead }, () =>
      engine.lockSelectedRows(
        database.select(binding.selection).from(binding.table).where(eq(binding.id, id)).limit(2),
      ),
    );
    const snapshots = snapshotRows(rows);
    if (snapshots.length > 1) return malformedResult();
    return snapshots[0];
  };

  const updateEntityRow = async (
    entity: string,
    id: string,
    values: PhysicalEntityRow,
    guardCondition?: SQL,
    increments?: Readonly<Record<string, number>>,
    returning?: readonly string[],
  ): Promise<PhysicalMutationResult> => {
    const captured = snapshotWriteRecord(values);
    const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
    if (binding === undefined) throw physicalFault("execute", "vehicle-failure");
    const selection = returningSelection(binding, returning);
    if (increments !== undefined) {
      for (const name of Object.keys(increments)) {
        if (!Object.hasOwn(binding.selection, name)) {
          throw physicalFault("execute", "vehicle-failure");
        }
      }
    }
    const guard = requireCurrentImageShapes([entity]);
    if (guard !== undefined) await guard;
    const target = eq(binding.id, id);
    await writeChecks?.beforeUpdate(entity, id, captured, guardCondition, increments);
    const rows = await execute(
      {
        kind: "update",
        entity,
        values: captured,
        ...(guardCondition === undefined ? {} : imageRead),
      },
      () =>
        database
          .update(binding.table)
          .set(
            increments === undefined
              ? captured
              : { ...captured, ...collectionIncrementSet(binding.selection, increments) },
          )
          .where(guardCondition === undefined ? target : and(guardCondition, target))
          .returning(selection),
    );
    const result = mutationResult(rows, "zero-or-one");
    if (result.affectedRows > 0) recordProjectEntity(entity);
    return result;
  };

  const insertEntityRow = async (
    entity: string,
    values: PhysicalEntityRow,
    returning?: readonly string[],
  ): Promise<PhysicalMutationResult> => {
    const captured = snapshotWriteRecord(values);
    const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
    if (binding === undefined) throw physicalFault("execute", "vehicle-failure");
    const selection = returningSelection(binding, returning);
    const guard = requireCurrentImageShapes([entity]);
    if (guard !== undefined) await guard;
    await writeChecks?.beforeInsert(entity, captured);
    const rows = await execute({ kind: "insert", entity, values: captured }, () =>
      database.insert(binding.table).values(captured).returning(selection),
    );
    const result = mutationResult(rows, "exactly-one");
    if (result.affectedRows > 0) recordProjectEntity(entity);
    return result;
  };

  const deleteEntityRow = async (
    entity: string,
    id: string,
    guardCondition?: SQL,
    returning?: readonly string[],
  ): Promise<PhysicalMutationResult> => {
    const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
    if (binding === undefined) throw physicalFault("execute", "vehicle-failure");
    const selection = returningSelection(binding, returning);
    const guard = requireCurrentImageShapes([entity]);
    await (guard ?? readRetainedReferences());
    await writeChecks?.beforeDelete(entity, id, guardCondition);
    const target = eq(binding.id, id);
    const rows = await execute(
      { kind: "delete", entity, id, ...(guardCondition === undefined ? {} : imageRead) },
      () =>
        database
          .delete(binding.table)
          .where(guardCondition === undefined ? target : and(guardCondition, target))
          .returning(selection),
    );
    const result = mutationResult(rows, "zero-or-one");
    if (result.affectedRows > 0) recordProjectEntity(entity);
    return result;
  };

  const project: ProjectPhysicalDatabase = {
    async selectEntityById(entity: string, id: string): Promise<PhysicalEntityRow | undefined> {
      const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
      if (binding === undefined) throw physicalFault("execute", "vehicle-failure");
      const rows = await execute({ kind: "select", entity, id, ...imageRead }, () =>
        database.select(binding.selection).from(binding.table).where(eq(binding.id, id)).limit(2),
      );
      const snapshots = snapshotRows(rows);
      if (snapshots.length > 1) {
        throw physicalFault("decode-result", "malformed-result");
      }
      return snapshots[0];
    },

    insertEntity: (entity, values) => insertEntityRow(entity, values),

    updateEntity: (entity, id, values) => updateEntityRow(entity, id, values),

    deleteEntity: (entity, id) => deleteEntityRow(entity, id),
  };

  if (applicationExecutor === undefined) {
    const physical: PhysicalDatabase = {
      ...project,
      ...journal,
      async recordShapeRegistry(
        record: PhysicalShapeRegistryRecord,
      ): Promise<PhysicalShapeRegistryRecord> {
        const values = snapshotWriteRecord(record);
        const captured = Object.freeze({
          entity: values.entity as string,
          ordinal: values.ordinal as number,
          contentId: values.contentId as string,
          lsn: values.lsn as string,
        });
        const rows = await execute({ kind: "metadata" }, () =>
          database
            .insert(SHAPE_REGISTRY.table)
            .values(captured)
            .returning({ entity: SHAPE_REGISTRY.columns.entity! }),
        );
        exactReturnedKey(rows, "entity", captured.entity);
        return captured;
      },
    };
    return trackedSurface(executor, physical);
  }

  const recordStore: RequestRecordStore = Object.freeze({
    async append(prepared: PreparedRequestRecordWrite): Promise<void> {
      const values = readPreparedRequestRecordWrite(prepared);
      if (values === undefined) return malformedWriteValues();
      const rows = await execute({ kind: "metadata" }, () =>
        database
          .insert(REQUEST_RECORDS.table)
          .values({
            requestId: values.requestId,
            tenantId: values.tenantId,
            route: values.route,
            v: values.v,
            pins: drizzleJson(values.pins, engine.jsonNull),
            meters: drizzleJson(values.meters, engine.jsonNull),
            substrateTxn: drizzleJson(values.substrateTxn, engine.jsonNull),
            outcome: values.outcome,
            argsHash: values.argsHash,
            pin: drizzleJson(values.pin, engine.jsonNull),
            capture: values.capture,
            tape: drizzleJson(values.tape, engine.jsonNull),
            args: drizzleJson(values.args, engine.jsonNull),
          })
          .returning({ requestId: REQUEST_RECORDS.columns.requestId! }),
      );
      exactReturnedKey(rows, "requestId", values.requestId);
    },
  });

  const rollbackBoundary = async <T>(callback: () => T | Promise<T>): Promise<T> => {
    const recordedBeforeBoundary = new Set(recordedProjectTables);
    const scopeUnknownBeforeBoundary = recordedScopeUnknown;
    try {
      return await applicationExecutor.rollbackBoundary(callback);
    } catch (error) {
      recordedProjectTables.clear();
      for (const table of recordedBeforeBoundary) recordedProjectTables.add(table);
      recordedScopeUnknown = scopeUnknownBeforeBoundary;
      if (isExactPortRefusal(error)) throw faultForPortRefusal(error);
      const failure = readDatabaseVehicleFailure(error);
      if (failure !== undefined) throw vehicleFailureFault(failure);
      throw error;
    }
  };

  const translatedSavepointFault = (error: unknown): unknown => {
    if (isExactPortRefusal(error)) return faultForPortRefusal(error);
    const failure = readDatabaseVehicleFailure(error);
    return failure === undefined ? error : vehicleFailureFault(failure);
  };
  const operationSavepoint = async (): Promise<DatabaseOperationSavepoint> => {
    const recordedBeforeOperation = new Set(recordedProjectTables);
    const scopeUnknownBeforeOperation = recordedScopeUnknown;
    let savepoint: DatabaseOperationSavepoint;
    try {
      savepoint = await applicationExecutor.operationSavepoint();
    } catch (error) {
      throw translatedSavepointFault(error);
    }
    return trackedSurface(executor, {
      async release() {
        try {
          await savepoint.release();
        } catch (error) {
          throw translatedSavepointFault(error);
        }
      },
      async rollback() {
        try {
          await savepoint.rollback();
        } catch (error) {
          throw translatedSavepointFault(error);
        }
        recordedProjectTables.clear();
        for (const table of recordedBeforeOperation) recordedProjectTables.add(table);
        recordedScopeUnknown = scopeUnknownBeforeOperation;
      },
    });
  };

  const invocationJournal = sql.raw(engine.controlTableName("invocation_journal"));
  const invocationAttempts = sql.raw(engine.controlTableName("invocation_attempts"));
  const invocationStore: ApplicationInvocationAttemptStore = Object.freeze({
    async lockInvocation(invocationId: InvocationId) {
      const rows = await execute({ kind: "metadata" }, () =>
        database.execute(sql`
          select "phase", "committedFence", "maxFence"
            from ${invocationJournal}
           where "invocationId" = ${String(invocationId)}
             ${engine.rowLockClause}
        `),
      );
      const snapshots = snapshotRows(rows);
      if (snapshots.length > 1) return malformedResult();
      const row = snapshots[0];
      if (
        row !== undefined &&
        (!storageRowHasKeys(row, ["phase", "committedFence", "maxFence"]) ||
          !["accepted", "attempting", "committed", "settled"].includes(row.phase as string) ||
          (row.committedFence !== null &&
            !(
              typeof row.committedFence === "number" &&
              Number.isSafeInteger(row.committedFence) &&
              row.committedFence >= 1
            )) ||
          !(
            typeof row.maxFence === "number" &&
            Number.isSafeInteger(row.maxFence) &&
            row.maxFence >= 0
          ))
      ) {
        return malformedResult();
      }
      return row === undefined
        ? undefined
        : Object.freeze({
            phase: row.phase,
            committedFence: row.committedFence,
            maxFence: row.maxFence,
          });
    },

    async readAttemptStatus(invocationId: InvocationId, fence: number) {
      const rows = await execute({ kind: "metadata" }, () =>
        database.execute(sql`
          select "status"
            from ${invocationAttempts}
           where "invocationId" = ${String(invocationId)}
             and "fence" = ${fence}
        `),
      );
      const snapshots = snapshotRows(rows);
      if (snapshots.length > 1) return malformedResult();
      const row = snapshots[0];
      if (
        row !== undefined &&
        (!storageRowHasKeys(row, ["status"]) ||
          !["open", "rolled-back", "committed"].includes(row.status as string))
      ) {
        return malformedResult();
      }
      return row?.status;
    },

    async markAttemptRolledBack(invocationId: InvocationId, fence: number) {
      const rows = await execute({ kind: "metadata" }, () =>
        database.execute(sql`
          update ${invocationAttempts}
             set "status" = 'rolled-back'
           where "invocationId" = ${String(invocationId)}
             and "fence" = ${fence}
             and "status" = 'open'
          returning "fence"
        `),
      );
      const snapshots = snapshotRows(rows);
      if (snapshots.length === 0) return false;
      if (
        snapshots.length !== 1 ||
        !storageRowHasKeys(snapshots[0]!, ["fence"]) ||
        snapshots[0]!.fence !== fence
      ) {
        return malformedResult();
      }
      return true;
    },

    async markAttemptCommitted(invocationId: InvocationId, fence: number) {
      const rows = await execute({ kind: "metadata" }, () =>
        database.execute(sql`
          update ${invocationAttempts}
             set "status" = 'committed'
           where "invocationId" = ${String(invocationId)}
             and "fence" = ${fence}
             and "status" = 'open'
          returning "fence"
        `),
      );
      const snapshots = snapshotRows(rows);
      if (snapshots.length === 0) return false;
      if (
        snapshots.length !== 1 ||
        !storageRowHasKeys(snapshots[0]!, ["fence"]) ||
        snapshots[0]!.fence !== fence
      ) {
        return malformedResult();
      }
      return true;
    },

    async recordCommittedResult(invocationId: InvocationId, fence: number, encodedResult: string) {
      const rows = await execute({ kind: "metadata" }, () =>
        database.execute(sql`
          update ${invocationJournal}
             set "committedFence" = ${fence},
                 "encodedResult" = ${encodedResult},
                 "phase" = 'committed'
           where "invocationId" = ${String(invocationId)}
             and "committedFence" is null
             and "phase" = 'attempting'
          returning "invocationId"
        `),
      );
      const snapshots = snapshotRows(rows);
      if (snapshots.length === 0) return false;
      if (
        snapshots.length !== 1 ||
        !storageRowHasKeys(snapshots[0]!, ["invocationId"]) ||
        snapshots[0]!.invocationId !== String(invocationId)
      ) {
        return malformedResult();
      }
      return true;
    },

    rollbackBoundary,
  });

  const storageTxn = storageStatementClient(engine, applicationExecutor);

  const applyStorageChanges = async (deltas: readonly StorageRefDelta[]): Promise<void> =>
    runStorageOperation(async () => {
      for (const delta of deltas) {
        if (delta.removed !== undefined) {
          if (!(await deleteRef(storageTxn, delta.removed)).deleted) {
            throw storageFacetFault(
              KST_STORAGE_PROVIDER_INCONSISTENT,
              "authoritative reference disappeared",
            );
          }
          if ((await countRefs(storageTxn, delta.removed.hash)) === 0n) {
            if (!(await transitionAttachedToOrphaned(storageTxn, delta.removed.hash))) {
              throw storageFacetFault(
                KST_STORAGE_PROVIDER_INCONSISTENT,
                "last reference did not orphan object",
              );
            }
          }
        }

        if (delta.added !== undefined) {
          if (!(await insertRef(storageTxn, delta.added)).inserted) {
            throw storageFacetFault(
              KST_STORAGE_PROVIDER_INCONSISTENT,
              "new reference was not inserted",
            );
          }
          if (await transitionPendingToAttached(storageTxn, delta.added.hash)) {
            const object = await selectObjectByHash(storageTxn, delta.added.hash);
            if (object === null) {
              throw storageFacetFault(
                KST_STORAGE_PROVIDER_INCONSISTENT,
                "attached object disappeared",
              );
            }
            if (
              (await releasePendingBytes(
                storageTxn,
                object.uploaderPrincipal,
                object.sizeBytes,
              )) === null
            ) {
              throw storageFacetFault(KST_STORAGE_SWEEPER_FAILED, "pending-byte release underflow");
            }
          } else {
            await transitionOrphanedToAttached(storageTxn, delta.added.hash);
            const object = await selectObjectByHash(storageTxn, delta.added.hash);
            if (object === null || object.state !== "attached") {
              throw storageFacetFault(
                KST_STORAGE_PROVIDER_INCONSISTENT,
                "object was not attached after reference insert",
              );
            }
          }
        }
      }
    });

  const planStorageWriteBatch = async (
    writes: readonly ExactApplicationWrite[],
    retainedBlobEntities: ReadonlySet<string>,
  ): Promise<readonly PlannedStorageWrite[]> =>
    runStorageOperation(async () => {
      // A delete also releases the refs of the row's retained blob fields.
      const readsRefs = (write: ExactApplicationWrite) =>
        write.physicalBlobFields.length > 0 ||
        (write.kind === "delete" && retainedBlobEntities.has(write.entity));
      const blobRows = new Map<
        string,
        {
          readonly entity: string;
          readonly rowId: string;
          readonly fields: readonly string[];
        }
      >();
      for (const write of writes) {
        if (!Object.hasOwn(entities, write.entity)) return malformedWriteValues();
        if (!readsRefs(write)) continue;
        const key = JSON.stringify([write.entity, write.rowId]);
        const prior = blobRows.get(key);
        if (prior !== undefined && prior.fields.join("\0") !== write.physicalBlobFields.join("\0"))
          return malformedWriteValues();
        blobRows.set(key, {
          entity: write.entity,
          rowId: write.rowId,
          fields: write.physicalBlobFields,
        });
      }

      const orderedRows = [...blobRows.entries()].sort(([, left], [, right]) =>
        left.entity < right.entity
          ? -1
          : left.entity > right.entity
            ? 1
            : left.rowId < right.rowId
              ? -1
              : left.rowId > right.rowId
                ? 1
                : 0,
      );
      const rowExists = new Map<string, boolean>();
      for (const [key, target] of orderedRows) {
        rowExists.set(
          key,
          (await selectEntityByIdForUpdate(target.entity, target.rowId)) !== undefined,
        );
      }

      const refsByRow = new Map<string, Map<string, StorageRefRow>>();
      const retainedRefsByRow = new Map<string, StorageRefRow[]>();
      for (const [key, target] of orderedRows) {
        const fields = new Set(target.fields);
        const refs = new Map<string, StorageRefRow>();
        const retained: StorageRefRow[] = [];
        const seen = new Set<string>();
        for (const ref of await selectRefsForRow(storageTxn, target.entity, target.rowId)) {
          if (seen.has(ref.field)) {
            throw storageFacetFault(
              KST_STORAGE_PROVIDER_INCONSISTENT,
              "authoritative reference inventory mismatch",
            );
          }
          seen.add(ref.field);
          // A retained blob field's refs stay attached while its row lives; the
          // writer never writes that column, and deleting the row releases them.
          if (fields.has(ref.field)) refs.set(ref.field, ref);
          else retained.push(ref);
        }
        if (rowExists.get(key) === false && seen.size > 0) {
          throw storageFacetFault(
            KST_STORAGE_PROVIDER_INCONSISTENT,
            "reference exists for a missing app row",
          );
        }
        refsByRow.set(key, refs);
        retainedRefsByRow.set(key, retained);
      }

      const touched: ContentHash[] = [];
      const plans: PlannedStorageWrite[] = [];
      for (const write of writes) {
        if (!readsRefs(write)) {
          plans.push(
            Object.freeze({
              write,
              deltas: Object.freeze([]),
              expectedOldBlobRefs: Object.freeze({}),
              expectedNewBlobRefs: Object.freeze({}),
            }),
          );
          continue;
        }
        const key = JSON.stringify([write.entity, write.rowId]);
        const current = refsByRow.get(key)!;
        const wasPresent = rowExists.get(key)!;
        const expectedRow = write.kind === "insert" ? true : wasPresent;
        const oldValues: Record<string, string | null> = {};
        const newValues: Record<string, string | null> = {};
        const deltas: StorageRefDelta[] = [];

        if ((write.kind === "update" || write.kind === "delete") && !wasPresent) {
          for (const field of write.physicalBlobFields) {
            oldValues[field] = null;
            newValues[field] = null;
          }
        } else {
          for (const field of write.physicalBlobFields) {
            const oldRef = current.get(field);
            const newHash =
              write.kind === "delete"
                ? undefined
                : Object.hasOwn(write.values, field)
                  ? canonicalBlobHash(write.values[field])
                  : write.kind === "insert"
                    ? undefined
                    : oldRef?.hash;
            oldValues[field] = write.kind === "insert" ? null : (oldRef?.hash ?? null);
            newValues[field] = newHash ?? null;
            if (write.kind !== "insert" && oldRef?.hash === newHash) continue;
            const added =
              newHash === undefined
                ? undefined
                : Object.freeze({
                    entity: write.entity,
                    rowId: write.rowId,
                    field,
                    hash: newHash,
                  });
            const removed = write.kind === "insert" ? undefined : oldRef;
            if (removed !== undefined || added !== undefined) {
              deltas.push(
                Object.freeze({
                  ...(removed === undefined ? {} : { removed }),
                  ...(added === undefined ? {} : { added }),
                }),
              );
            }
            if (removed !== undefined) touched.push(removed.hash);
            if (added !== undefined) touched.push(added.hash);
            if (added === undefined) current.delete(field);
            else current.set(field, added);
          }
          if (write.kind === "delete") {
            for (const removed of retainedRefsByRow.get(key)!) {
              deltas.push(Object.freeze({ removed }));
              touched.push(removed.hash);
            }
            retainedRefsByRow.set(key, []);
            current.clear();
            rowExists.set(key, false);
          } else {
            rowExists.set(key, true);
          }
        }

        plans.push(
          Object.freeze({
            write,
            ...(write.guard === undefined ? { expectedRow } : {}),
            deltas: Object.freeze(deltas),
            expectedOldBlobRefs: Object.freeze(oldValues),
            expectedNewBlobRefs: Object.freeze(newValues),
          }),
        );
      }

      await acquireHashLocksSorted(storageTxn, touched);
      const principals: (string | null)[] = [];
      const addedHashes = [
        ...new Set(
          plans.flatMap((plan) =>
            plan.deltas.flatMap((delta) => (delta.added === undefined ? [] : [delta.added.hash])),
          ),
        ),
      ].sort();
      for (const hash of addedHashes) {
        const object = await selectObjectByHash(storageTxn, hash);
        if (object?.state === "pending") principals.push(object.uploaderPrincipal);
      }
      await lockPendingPrincipalsSorted(storageTxn, principals);
      return Object.freeze(plans);
    });

  const writeProjectedRow = async (
    write: ExactApplicationWrite,
    guardCondition: SQL | undefined,
  ): Promise<PhysicalMutationResult> => {
    if (write.kind === "insert") {
      return insertEntityRow(write.entity, { id: write.rowId, ...write.values }, write.returning);
    }
    if (write.kind === "update") {
      // Only a plain update with nothing to set has no write: an increment always writes.
      if (
        write.guard === undefined &&
        write.increments === undefined &&
        Object.keys(write.values).length === 0
      ) {
        const row = await selectEntityByIdForUpdate(write.entity, write.rowId);
        return Object.freeze({
          rows: Object.freeze(row === undefined ? [] : [row]),
          affectedRows: row === undefined ? 0 : 1,
        });
      }
      return updateEntityRow(
        write.entity,
        write.rowId,
        write.values,
        guardCondition,
        write.increments,
        write.returning,
      );
    }
    return deleteEntityRow(write.entity, write.rowId, guardCondition, write.returning);
  };

  const executeStorageWrite = async (
    plan: PlannedStorageWrite,
    guardCondition: SQL | undefined,
  ): Promise<PhysicalMutationResult> => {
    const { write } = plan;
    const result = await engine.withBlobWritePermit(
      storageTxn,
      {
        entity: write.entity,
        rowId: write.rowId,
        physicalBlobFields: write.physicalBlobFields,
        expectedOldBlobRefs: plan.expectedOldBlobRefs,
        expectedNewBlobRefs: plan.expectedNewBlobRefs,
      },
      () => writeProjectedRow(write, guardCondition),
    );
    if (
      result.affectedRows === 1 &&
      (result.rows.length !== 1 || result.rows[0]?.id !== write.rowId)
    ) {
      return malformedResult();
    }
    if (plan.expectedRow !== undefined && result.affectedRows !== (plan.expectedRow ? 1 : 0)) {
      throw storageFacetFault(
        KST_STORAGE_PROVIDER_INCONSISTENT,
        "app row changed after storage planning",
      );
    }
    if (result.affectedRows === 1) await applyStorageChanges(plan.deltas);
    return result;
  };

  const application: ApplicationPhysicalDatabase = {
    ...project,
    selectEntityByIdForUpdate,

    changeJournal: Object.freeze({
      async appendRecordedChangeFacts(): Promise<ChangeCursor | undefined> {
        if (recordedProjectTables.size === 0 && !recordedScopeUnknown) return undefined;
        await journal.initializeChangeJournal(
          PROJECT_CHANGE_JOURNAL_ID,
          PROJECT_CHANGE_JOURNAL_INCARNATION,
        );
        return journal.appendChangeFacts(
          PROJECT_CHANGE_JOURNAL_ID,
          recordedScopeUnknown
            ? [{ kind: "scope-unknown" as const }]
            : [...recordedProjectTables].map((table) => ({ kind: "row" as const, table })),
        );
      },
    }),

    async executeAuthorized(packet: AuthorizedModulePacket): Promise<readonly unknown[]> {
      return executeAuthorizedPacket(
        applicationExecutor,
        moduleAuthority,
        constraints,
        packet,
        "all",
        recordProjectEntity,
        {
          assertAllowed: async () => {
            await engine.takeShapeLocks(strict, Object.keys(entities).sort());
            await requireCurrentImageShapes(Object.keys(entities));
          },
          recordScopeUnknown: () => {
            recordedScopeUnknown = true;
          },
        },
        async () => {
          await readRetainedReferences();
          return retainedReferences;
        },
        imageShapes,
      );
    },

    rollbackBoundary,
    operationSavepoint,
    transactionAborted: () => applicationExecutor.transactionAborted(),

    async currentTransactionIdentity(): Promise<SubstrateTxn> {
      return currentTransactionIdentity();
    },

    async appendRequestRecord(record: RequestRecord): Promise<void> {
      await appendRecordToStore(recordStore, record);
    },

    async transactInvocationAttempt(invocationId, fence, work) {
      return transactApplicationAttempt(invocationStore, invocationId, fence, work);
    },

    lookupStorageObject: (hash) => runStorageOperation(() => selectObjectByHash(storageTxn, hash)),

    lookupStorageRefs: (hash) => runStorageOperation(() => selectRefsByHash(storageTxn, hash)),

    entityReadable: (entity, id, context) =>
      readEntityReadable(
        { engine, database, execute },
        projection!,
        entities,
        imageRead,
        entity,
        id,
        context,
      ),

    async executeStorageWriteBatch(writes) {
      const captured = snapshotStorageWrites(writes);
      const guards = new Map(
        captured.flatMap((write) =>
          write.guard === undefined
            ? []
            : [
                [
                  write,
                  renderCollectionGuard(
                    collectionGuardDatabase(
                      projection!,
                      engine.entityTables(projection!),
                      engine.collectionDialect,
                    ),
                    write.entity,
                    write.guard,
                  ),
                ] as const,
              ],
        ),
      );
      const shapes =
        (await requireCurrentImageShapes([
          ...new Set([
            ...captured.map((write) => write.entity),
            ...[...guards.values()].flatMap((guard) => guard.reads),
          ]),
        ])) ?? NO_IMAGE_SHAPE_STATE;
      const plans = await planStorageWriteBatch(captured, shapes.retainedBlobEntities);
      const results: PhysicalMutationResult[] = [];
      for (const plan of plans) {
        results.push(
          await runStorageOperation(() =>
            executeStorageWrite(plan, guards.get(plan.write)?.condition),
          ),
        );
      }
      return Object.freeze(results);
    },
  };
  return trackedSurface(executor, application);
}

/**
 * Freeze the canonical projection and constraint lookup once per project.
 * Each transaction bind then creates only a fresh proxy/module wrapper around
 * the exact shared table and roster identities.
 */
export function createPhysicalDatabaseBinder(projection: ShapeProjection): PhysicalDatabaseBinder {
  prepareCanonicalBindings(projection);
  return Object.freeze({
    async bind(session: DatabaseSession): Promise<PhysicalDatabase> {
      let executor: ClaimedDatabaseSessionExecutor;
      try {
        executor = claimDatabaseSession(session);
      } catch (error) {
        throw isExactPortRefusal(error)
          ? faultForPortRefusal(error)
          : physicalFault("session-scope", "session-refusal");
      }
      const { entities, constraints } = projectBindings(projection, engineOf(executor.provider));
      return bindProxy(executor, entities, constraints);
    },
  });
}

const quoteIdentifier = (value: string): string => `"${value.replaceAll('"', '""')}"`;

function coerceNonnegativeSafeIntegerCell(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
  }
  if (typeof value === "bigint") {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  }
  if (typeof value === "string" && /^(0|[1-9]\d*)$/.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : undefined;
  }
  return undefined;
}

function freezeEntityRegistryRecord(
  row: PhysicalEntityRow,
  engine: PhysicalEngine,
): ShapeEntityRegistryRecord {
  if (
    typeof row.entity !== "string" ||
    row.entity.length === 0 ||
    typeof row.contentId !== "string" ||
    row.contentId.length === 0
  ) {
    return malformedResult();
  }
  const ordinal = coerceNonnegativeSafeIntegerCell(row.ordinal);
  if (ordinal === undefined) return malformedResult();
  const rawLsn = row.lsn;
  if (typeof rawLsn !== "string") return malformedResult();
  return Object.freeze({
    entity: row.entity,
    ordinal,
    contentId: row.contentId,
    lsn: engine.normalizePosition(rawLsn),
  });
}

/**
 * The current registry row of every entity no retained entity row names: of registry rows ordered by
 * entity, then newest position and ordinal first, each entity's first.
 */
function currentShapeRoster(
  rows: readonly PhysicalEntityRow[],
  retainedEntities: readonly RetainedEntityRecord[],
  engine: PhysicalEngine,
): readonly ShapeEntityRegistryRecord[] {
  const retained = new Set(retainedEntities.map((row) => row.entity));
  const current = new Map<string, ShapeEntityRegistryRecord>();
  for (const row of rows.map((row) => freezeEntityRegistryRecord(row, engine))) {
    if (!current.has(row.entity) && !retained.has(row.entity)) current.set(row.entity, row);
  }
  return Object.freeze([...current.values()].sort(compareShapeEntities));
}

async function registeredShapeEntities(
  engine: PhysicalEngine,
  client: PhysicalSqlExecutor,
): Promise<ReadonlySet<string>> {
  const { SHAPE_REGISTRY } = karstBindings(engine);
  const registryColumns = SHAPE_REGISTRY.columns;
  const rows = await client.query(
    `select ${quoteIdentifier(registryColumns.entity!.name)} as "entity"
       from ${engine.qualifiedTable(SHAPE_REGISTRY.table)}`,
  );
  const registered = new Set<string>();
  for (const row of rows.rows) {
    if (typeof row.entity !== "string" || row.entity.length === 0) {
      return malformedResult();
    }
    registered.add(row.entity);
  }
  return registered;
}

const FIELD_KINDS: ReadonlySet<string> = new Set([
  "string",
  "number",
  "boolean",
  "date",
  "json",
  "blob",
  "enum",
  "enum-set",
  "reference",
]);

/** Decode one stored retained declaration. Karst wrote it; any other shape is a fault. */
function decodeRetainedDeclaration(value: unknown): RetainedField["declaration"] {
  let candidate = value;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return malformedResult();
    }
  }
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return malformedResult();
  }
  const spec = candidate as Record<string, unknown>;
  const type = spec.type as Record<string, unknown> | null | undefined;
  if (
    typeof type !== "object" ||
    type === null ||
    typeof type.kind !== "string" ||
    !FIELD_KINDS.has(type.kind) ||
    ((type.kind === "enum" || type.kind === "enum-set") &&
      (!Array.isArray(type.values) || !type.values.every((entry) => typeof entry === "string"))) ||
    (type.kind === "reference" && typeof type.entity !== "string") ||
    (spec.optional !== undefined && spec.optional !== true) ||
    (spec.unique !== undefined && spec.unique !== true)
  ) {
    return malformedResult();
  }
  return Object.freeze(spec) as unknown as RetainedField["declaration"];
}

/** Retained field rows. A whole-entity row (`field = ''`) is not a field row. */
async function readRetainedFieldRows(
  engine: PhysicalEngine,
  client: PhysicalSqlExecutor,
): Promise<readonly RetainedFieldRecord[]> {
  const { RETAINED_STORAGE } = karstBindings(engine);
  const columns = RETAINED_STORAGE.columns;
  const rows = await client.query(
    `select ${quoteIdentifier(columns.entity!.name)} as "entity",
            ${quoteIdentifier(columns.field!.name)} as "field",
            ${quoteIdentifier(columns.declaration!.name)} as "declaration",
            ${engine.textOf(quoteIdentifier(columns.lsn!.name))} as "lsn"
       from ${engine.qualifiedTable(RETAINED_STORAGE.table)}
      where ${quoteIdentifier(columns.field!.name)} <> ''
      order by 1, 2`,
  );
  return Object.freeze(rows.rows.map((row) => decodeRetainedFieldRow(row, engine)));
}

function decodeRetainedFieldRow(
  row: PhysicalEntityRow,
  engine: PhysicalEngine,
): RetainedFieldRecord {
  if (
    typeof row.entity !== "string" ||
    row.entity.length === 0 ||
    typeof row.field !== "string" ||
    typeof row.lsn !== "string"
  ) {
    return malformedResult();
  }
  return Object.freeze({
    entity: row.entity,
    field: row.field,
    declaration: decodeRetainedDeclaration(row.declaration),
    lsn: engine.normalizePosition(row.lsn),
  });
}

/** The mark a person-confirmed removal carries until the cleanup owner drops it. */
const DROP_AFTER_DRAIN = "after-drain";

/** Keys (`entity\u0000field`, `field` `''` for an entity) of the retained rows marked to drop. */
async function readDropMarks(
  engine: PhysicalEngine,
  client: PhysicalSqlExecutor,
): Promise<ReadonlySet<string>> {
  const { RETAINED_STORAGE } = karstBindings(engine);
  const columns = RETAINED_STORAGE.columns;
  const rows = await client.query(
    `select ${quoteIdentifier(columns.entity!.name)} as "entity", ${quoteIdentifier(columns.field!.name)} as "field"
       from ${engine.qualifiedTable(RETAINED_STORAGE.table)}
      where ${quoteIdentifier(columns.drop!.name)} = $1`,
    [DROP_AFTER_DRAIN],
  );
  return new Set(
    rows.rows.map((row) => {
      if (typeof row.entity !== "string" || typeof row.field !== "string") return malformedResult();
      return `${row.entity}\u0000${row.field}`;
    }),
  );
}

/** Retained entity rows: `field = ''` holds the entity's last declaration. */
async function readRetainedEntityRows(
  engine: PhysicalEngine,
  client: PhysicalSqlExecutor,
): Promise<readonly RetainedEntityRecord[]> {
  const { RETAINED_STORAGE } = karstBindings(engine);
  const columns = RETAINED_STORAGE.columns;
  const rows = await client.query(
    `select ${quoteIdentifier(columns.entity!.name)} as "entity",
            ${quoteIdentifier(columns.declaration!.name)} as "declaration",
            ${engine.textOf(quoteIdentifier(columns.lsn!.name))} as "lsn"
       from ${engine.qualifiedTable(RETAINED_STORAGE.table)}
      where ${quoteIdentifier(columns.field!.name)} = ''
      order by 1`,
  );
  return Object.freeze(rows.rows.map((row) => decodeRetainedEntityRow(row, engine)));
}

function decodeRetainedEntityRow(
  row: PhysicalEntityRow,
  engine: PhysicalEngine,
): RetainedEntityRecord {
  if (typeof row.entity !== "string" || row.entity.length === 0 || typeof row.lsn !== "string") {
    return malformedResult();
  }
  let candidate: unknown = row.declaration;
  if (typeof candidate === "string") {
    try {
      candidate = JSON.parse(candidate);
    } catch {
      return malformedResult();
    }
  }
  const statement = candidate as Record<string, unknown> | null;
  if (
    typeof statement !== "object" ||
    statement === null ||
    Array.isArray(statement) ||
    statement.stmt !== "entity" ||
    statement.name !== row.entity ||
    typeof statement.fields !== "object" ||
    statement.fields === null ||
    Array.isArray(statement.fields)
  ) {
    return malformedResult();
  }
  const fields = Object.freeze(
    Object.fromEntries(
      Object.entries(statement.fields as Record<string, unknown>).map(([field, spec]) => [
        field,
        decodeRetainedDeclaration(spec),
      ]),
    ),
  );
  return Object.freeze({
    entity: row.entity,
    declaration: Object.freeze({ stmt: "entity" as const, name: row.entity, fields }),
    lsn: engine.normalizePosition(row.lsn),
  });
}

/** Every retained storage row in one read: field rows, entity rows and drop marks. */
interface RetainedStorageRows {
  readonly fields: readonly RetainedFieldRecord[];
  readonly entities: readonly RetainedEntityRecord[];
  readonly marks: ReadonlySet<string>;
}

async function readRetainedStorageRows(
  engine: PhysicalEngine,
  client: PhysicalSqlExecutor,
): Promise<RetainedStorageRows> {
  const { RETAINED_STORAGE } = karstBindings(engine);
  const columns = RETAINED_STORAGE.columns;
  const rows = await client.query(
    `select ${quoteIdentifier(columns.entity!.name)} as "entity",
            ${quoteIdentifier(columns.field!.name)} as "field",
            ${quoteIdentifier(columns.declaration!.name)} as "declaration",
            ${engine.textOf(quoteIdentifier(columns.lsn!.name))} as "lsn",
            ${quoteIdentifier(columns.drop!.name)} as "drop"
       from ${engine.qualifiedTable(RETAINED_STORAGE.table)}
      order by 1, 2`,
  );
  const fields: RetainedFieldRecord[] = [];
  const entities: RetainedEntityRecord[] = [];
  const marks = new Set<string>();
  for (const row of rows.rows) {
    if (typeof row.entity !== "string" || typeof row.field !== "string") return malformedResult();
    if (row.field === "") entities.push(decodeRetainedEntityRow(row, engine));
    else fields.push(decodeRetainedFieldRow(row, engine));
    if (row.drop === DROP_AFTER_DRAIN) marks.add(`${row.entity}\u0000${row.field}`);
  }
  return Object.freeze({
    fields: Object.freeze(fields),
    entities: Object.freeze(entities),
    marks,
  });
}

/**
 * The physical tables a transition changes, by table name: an entity's table when the entity is
 * new to the physical form, its physical declaration (retained columns included) differs from
 * before, a rename touches it, or a rule drops one of its retained columns. Kit renders DDL only
 * for those, and no Karst path alters a project table outside a recorded transition or cleanup.
 * A table no entity names counts as changed.
 */
function changedPhysicalTables(details: CompatibleTransitionDetails): (table: string) => boolean {
  const before = new Map(details.physicalBefore.map((statement) => [statement.name, statement]));
  const touched = new Set<string>([
    ...details.renames.map((rename) => (rename.kind === "entity" ? rename.to : rename.entity)),
    ...details.droppedRetained.map((row) => row.entity),
  ]);
  const entityOf = new Map<string, string>(
    [...details.physicalTarget.entities, ...details.physicalTarget.generatedTables].map((view) => [
      view.table,
      view.entity,
    ]),
  );
  return (table) => {
    const entity = entityOf.get(table);
    if (entity === undefined || touched.has(entity)) return true;
    const prior = before.get(entity);
    const target = details.physicalTarget.validators[entity];
    return (
      prior === undefined ||
      target === undefined ||
      classifyShapeChange(prior, target).class !== "identical"
    );
  };
}

/**
 * The journal tables a compatible transition changes the shape of: its changed tables and the
 * entities it retains or declares again. Each entity whose declaration changed is named when its
 * registry row is recorded. A renamed entity,
 * or one the target neither declares nor retains, has no journal name both images share, so it
 * is `project`.
 */
function transitionShapeTables(
  details: CompatibleTransitionDetails,
  changed: (table: string) => boolean,
): ReadonlySet<string> | "project" {
  const target = details.physicalTarget.validators;
  if (
    details.renames.some((rename) => rename.kind === "entity") ||
    details.physicalBefore.some((statement) => !Object.hasOwn(target, statement.name))
  ) {
    return "project";
  }
  const retainedBefore = new Set(details.retainedEntitiesBefore.map((row) => row.entity));
  const retainedAfter = new Set(details.retainedEntitiesAfter.map((row) => row.entity));
  // A row rule's entity changed its declaration: `recordShapeRegistry` names it.
  const named = new Set<string>();
  for (const entity of retainedBefore) if (!retainedAfter.has(entity)) named.add(entity);
  for (const entity of retainedAfter) if (!retainedBefore.has(entity)) named.add(entity);
  const tables = new Set<string>();
  for (const [entity, table] of journalTableNamesOf(details.physicalTarget)) {
    if (named.has(entity) || changed(table)) tables.add(table);
  }
  return tables;
}

function canonicalShapeTables(
  projection: ShapeProjection,
  engine: PhysicalEngine,
): readonly Table[] {
  return Object.freeze([...Object.values(engine.karstTables), ...engine.kitTables(projection)]);
}

async function executeSqlBatch(
  executor: ClaimedDatabaseSessionExecutor,
  source: string,
): Promise<void> {
  if (source.length === 0) return;
  for (const statement of splitDatabaseSqlStatements(source)) {
    const result = await executor.execute({
      sql: statement,
      params: [],
      result: "rows",
    });
    if (result.kind !== "rows") return malformedResult();
  }
}

function physicalSqlExecutor(executor: ClaimedDatabaseSessionExecutor): PhysicalSqlExecutor {
  return Object.freeze({
    async query(
      statement: string,
      values: readonly unknown[] = [],
    ): Promise<{ rows: Array<Record<string, unknown>> }> {
      try {
        const statements =
          values.length === 0 ? splitDatabaseSqlStatements(statement) : Object.freeze([statement]);
        if (statements.length === 0) throw physicalFault("execute", "vehicle-failure");
        let rows: readonly Record<string, unknown>[] = [];
        for (const [index, executable] of statements.entries()) {
          const result = await executor.execute({
            sql: executable,
            params: index === 0 ? (values as readonly DatabaseParameter[]) : [],
            result: "rows",
            rowMode: "object",
          });
          if (result.kind !== "rows") return malformedResult();
          rows = snapshotRows(result.rows);
        }
        return { rows: [...rows] };
      } catch (error) {
        const failure = readDatabaseVehicleFailure(error);
        if (failure !== undefined) {
          const quota = quotaFault(failure);
          if (quota !== undefined) throw quota;
          throw new Error(`shape database ${failure.operation} failed`);
        }
        if (isExactPortRefusal(error)) throw faultForPortRefusal(error);
        throw physicalFault("execute", "vehicle-failure");
      }
    },
  });
}

/**
 * The retained columns a confirmed cleanup names changed since its preview
 * (a field was redeclared or retained again). Nothing is dropped; the caller
 * reviews a fresh preview.
 */
function columnCleanupStale(cleanupId: string): Error {
  return Object.assign(
    new Error(
      `KST_DATA_CHANGE_REFUSED: column cleanup ${cleanupId} no longer matches the retained columns; review a fresh preview`,
    ),
    {
      name: "ShapeColumnCleanupStale",
      code: "KST_DATA_CHANGE_REFUSED" as const,
      fault: "user" as const,
      repair: Object.freeze({
        id: "review-database-cleanup" as const,
        params: Object.freeze({
          component: "project-database-cleanup" as const,
          reason: "stale" as const,
          cleanupId,
          operationId: "",
        }),
      }),
    },
  );
}

/**
 * A retained entity whose table another table's foreign keys still reference
 * cannot be dropped alone: clean up the referencing entity first. Nothing is
 * dropped.
 */
function entityCleanupReferenced(
  cleanupId: string,
  entity: string,
  tables: readonly string[],
): Error {
  return Object.assign(
    new Error(
      `KST_DATA_CHANGE_REFUSED: ${entity} cannot be deleted while ${tables.join(", ")} reference it; clean those up first`,
    ),
    {
      name: "ShapeEntityCleanupReferenced",
      code: "KST_DATA_CHANGE_REFUSED" as const,
      fault: "user" as const,
      repair: Object.freeze({
        id: "review-database-cleanup" as const,
        params: Object.freeze({
          component: "project-database-cleanup" as const,
          reason: "not-eligible" as const,
          cleanupId,
          operationId: "",
        }),
      }),
    },
  );
}

function shapeTransitionFault(
  reason:
    | "row-check-target-mismatch"
    | "retained-storage-changed"
    | "row-rules-transition-mismatch"
    | "renames-transition-mismatch",
): Error {
  return Object.assign(new Error(`KST_DATABASE_EXECUTION_FAILED: shape transition ${reason}`), {
    ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
    fault: "system" as const,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        component: "shape-database" as const,
        phase: "activate" as const,
        reason,
      }),
    }),
  });
}

function shapeRowCheckRefusal(check: ShapeRowCheck, rows: number): Error {
  const constraint = check.check === "fill-default" ? "not-null" : check.check;
  return Object.assign(
    new Error(
      `KST_EXISTING_ROWS_VIOLATE_SHAPE: ${rows} existing ${check.entity} row(s) violate the ${constraint} rule of ${check.entity}.${check.field}`,
    ),
    {
      ...shapePlanErrorMetadata("KST_EXISTING_ROWS_VIOLATE_SHAPE"),
      fault: "user" as const,
      repair: Object.freeze({
        id: "resolve-shape-row-violations" as const,
        params: Object.freeze({
          entity: check.entity,
          field: check.field,
          constraint,
          rows: String(rows),
          ...(check.check === "enum" ? { values: Object.freeze([...check.removed]) } : {}),
        }),
      }),
    },
  );
}

/** jsonb reorders object keys, so retained declarations compare with sorted keys. */
function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, canonicalJson((value as Record<string, unknown>)[key])]),
  );
}

/** Order- and key-order-independent identity of a set of retained field rows. */
const retainedIdentity = (rows: readonly RetainedField[]): string =>
  JSON.stringify(
    rows
      .map((row) => [row.entity, row.field, canonicalJson(row.declaration)] as const)
      .sort(([leftEntity, leftField], [rightEntity, rightField]) =>
        leftEntity < rightEntity
          ? -1
          : leftEntity > rightEntity
            ? 1
            : leftField < rightField
              ? -1
              : leftField > rightField
                ? 1
                : 0,
      ),
  );

/** Order- and key-order-independent identity of a set of retained entity rows. */
const retainedEntityIdentity = (rows: readonly RetainedEntity[]): string =>
  JSON.stringify(
    rows
      .map((row) => [row.entity, canonicalJson(row.declaration)] as const)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0)),
  );

/**
 * True when `packet`, admitted for `projection`, asks for no physical work: no DDL, table or column
 * rename, dropped retained column, row check, row rule or rename, and the retained registry it
 * leaves is the one it was derived from.
 */
export function transitionLeavesShapeUnchanged(
  packet: CompatibleTransitionPacket,
  projection: ShapeProjection,
): boolean {
  const details = compatibleTransitionDetails(packet, projection);
  return (
    details !== undefined &&
    details.ddl.length === 0 &&
    details.tableRenameDdl.length === 0 &&
    details.columnRenameDdl.length === 0 &&
    details.droppedRetained.length === 0 &&
    details.rowChecks.length === 0 &&
    details.rowRuleSteps.length === 0 &&
    details.rowRules.length === 0 &&
    details.renames.length === 0 &&
    retainedIdentity(details.retainedBefore) === retainedIdentity(details.retainedAfter) &&
    retainedEntityIdentity(details.retainedEntitiesBefore) ===
      retainedEntityIdentity(details.retainedEntitiesAfter)
  );
}

function shapeOrdinalCorrespondenceFault(reason: string): Error {
  return Object.assign(
    new Error(`KST_DATABASE_EXECUTION_FAILED: shape activation ordinal ${reason}`),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      fault: "system" as const,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          component: "shape-database" as const,
          phase: "activation-ordinal" as const,
          reason,
        }),
      }),
    },
  );
}

/** The entity a declared entity rename renames to `entity`, if any. */
export function renamedEntitySource(
  renames: readonly ShapeRename[] | undefined,
  entity: string,
): string | undefined {
  return renames?.find((rename) => rename.kind === "entity" && rename.to === entity)?.from;
}

/** A realized database's successor catalog: the reads after the latest accepted activation. */
export type SuccessorCatalog =
  | Readonly<{ latest: null }>
  | Readonly<{
      latest: AcceptedVersionActivation;
      exact: AcceptedVersionActivation | null;
      roster: readonly ShapeEntityRegistryRecord[];
      retained: readonly RetainedFieldRecord[];
      retainedEntities: readonly RetainedEntityRecord[];
    }>;

/**
 * A successor's catalog reads in one `readStatement` (`successorCatalogSql`): the tenant's latest
 * accepted activation and, when there is one, the exact accepted occurrence, the current shape roster
 * and the retained fields and entities, decoded as the binding's single reads decode them. One
 * statement sees one snapshot and holds nothing afterwards. Undefined when the statement fails: it
 * names the Karst tables, so an empty database or one without them fails it, and the caller reads
 * that database another way. A malformed answer is a fault.
 */
export async function readSuccessorCatalog(
  port: DatabasePort,
  tenantId: string,
  acceptedRecordId: string,
): Promise<SuccessorCatalog | undefined> {
  const provider = port.provider ?? "pg";
  let result: Awaited<ReturnType<DatabasePort["readStatement"]>>;
  try {
    result = await port.readStatement(
      successorCatalogStatement(provider, tenantId, acceptedRecordId),
    );
  } catch {
    return undefined;
  }
  return decodeSuccessorCatalog(provider, tenantId, result.rows);
}

/** The one statement of {@link readSuccessorCatalog}: a plain select that takes no lock. */
export function successorCatalogStatement(
  provider: DatabaseProviderKind,
  tenantId: string,
  acceptedRecordId: string,
): DatabaseReadStatement {
  return {
    sql: engineOf(provider).successorCatalogSql,
    params: [tenantId, acceptedRecordId],
    result: "rows",
    rowMode: "object",
  };
}

/** Decode the rows of {@link successorCatalogStatement}; a malformed answer is a fault. */
export function decodeSuccessorCatalog(
  provider: DatabaseProviderKind,
  tenantId: string,
  rows: readonly unknown[],
): Promise<SuccessorCatalog> {
  const engine = engineOf(provider);
  return shapeBoundary(async () => {
    const cell = snapshotRows(rows)[0]?.catalog;
    if (rows.length !== 1 || typeof cell !== "string") return malformedResult();
    let catalog: unknown;
    try {
      catalog = JSON.parse(cell);
    } catch {
      return malformedResult();
    }
    const part = (name: string): readonly PhysicalEntityRow[] => {
      const rows =
        typeof catalog === "object" && catalog !== null
          ? (catalog as Record<string, unknown>)[name]
          : undefined;
      return Array.isArray(rows) ? snapshotRows(rows) : malformedResult();
    };
    const latestRows = part("latest");
    if (latestRows.length === 0) return Object.freeze({ latest: null });
    if (latestRows.length !== 1) return malformedResult();
    const latest = decodeAcceptedActivation(tenantId, latestRows[0]!);
    const exactRows = part("exact");
    if (exactRows.length > 1) return malformedResult();
    const exact = exactRows.length === 0 ? null : decodeAcceptedActivation(tenantId, exactRows[0]!);
    const retainedEntities = Object.freeze(
      part("retainedEntities").map((row) => decodeRetainedEntityRow(row, engine)),
    );
    return Object.freeze({
      latest,
      exact,
      roster: currentShapeRoster(part("roster"), retainedEntities, engine),
      retained: Object.freeze(
        part("retainedFields").map((row) => decodeRetainedFieldRow(row, engine)),
      ),
      retainedEntities,
    });
  });
}

/**
 * Bind the sibling shape assembly over the same canonical projection and
 * claimed vehicle session as the project physical module. Only named shape
 * facets cross this boundary; project CRUD and the executor remain private.
 */
export function createShapePhysicalDatabaseBinder(
  projection: ShapeProjection,
  detachRemovedFieldRefs: ShapeStorageDetach,
  activationWriteCheckpoint?: VersionActivationWriteCheckpoint,
): ShapePhysicalDatabaseBinder {
  exactArtifactAuthority(projection);
  prepareCanonicalBindings(projection);
  const projectionEntityLockRoster = Object.freeze(Object.keys(projection.drizzleTables).sort());
  const declarations = Object.freeze(Object.values(projection.validators));
  return Object.freeze({
    async bind(
      session: DatabaseSession,
      karstSchemaEstablished = false,
    ): Promise<ShapePhysicalDatabase> {
      let executor: ClaimedDatabaseSessionExecutor;
      try {
        executor = claimDatabaseSession(session);
      } catch (error) {
        throw isExactPortRefusal(error)
          ? faultForPortRefusal(error)
          : physicalFault("session-scope", "session-refusal");
      }
      const engine = engineOf(executor.provider);
      const { entities, constraints } = projectBindings(projection, engine);
      const tables = canonicalShapeTables(projection, engine);
      const { RETAINED_STORAGE, ROW_RULE_APPLICATIONS, SHAPE_REGISTRY, VERSION_ACTIVATIONS } =
        karstBindings(engine);
      const LEDGER_SQL = engine.storage.ledger;
      const boundProxy = await bindDatabaseProxy(executor, constraints);
      const { database, execute } = boundProxy;
      const journalPhysical = await bindProxy(
        executor,
        entities,
        constraints,
        undefined,
        undefined,
        boundProxy,
      );
      /** Journal tables whose shape this transaction changed; `project` when one has no name. */
      let shapeChange: Set<string> | "project" = new Set();
      const recordShapeChange = (tables: Iterable<string> | "project"): void => {
        if (shapeChange === "project") return;
        if (tables === "project") shapeChange = "project";
        else for (const table of tables) shapeChange.add(table);
      };
      const recordEntityShapeChange = (entity: string): void => {
        const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
        recordShapeChange(binding === undefined ? "project" : [getTableName(binding.table)]);
      };
      const changeJournal: AttachedProjectChangeJournal = Object.freeze({
        async appendRecordedChangeFacts(): Promise<ChangeCursor | undefined> {
          if (shapeChange !== "project" && shapeChange.size === 0) return undefined;
          await journalPhysical.initializeChangeJournal(
            PROJECT_CHANGE_JOURNAL_ID,
            PROJECT_CHANGE_JOURNAL_INCARNATION,
          );
          return journalPhysical.appendChangeFacts(
            PROJECT_CHANGE_JOURNAL_ID,
            shapeChange === "project" || shapeChange.size > MAX_CHANGE_FACTS_PER_TRANSACTION
              ? [{ kind: "shape", scope: PROJECT_SHAPE_SCOPE }]
              : [...shapeChange].map((table) => ({
                  kind: "shape" as const,
                  scope: tableShapeScope(table),
                })),
          );
        },
      });
      const client = physicalSqlExecutor(executor);
      // Advisory transaction locks are re-entrant and held to the transaction's end (a shape
      // transaction takes no savepoint), so this transaction takes each key once.
      const heldEntityLocks = new Set<string>();
      const lockEntities = async (names: readonly string[]): Promise<void> => {
        const fresh = names.filter((name) => !heldEntityLocks.has(name));
        if (fresh.length === 0) return;
        await engine.takeShapeLocks(client, fresh);
        for (const name of fresh) heldEntityLocks.add(name);
      };
      const heldActivationLocks = new Set<string>();
      const lockActivation = async (tenantId: string): Promise<void> => {
        if (heldActivationLocks.has(tenantId)) return;
        await engine.takeShapeLocks(client, [], tenantId);
        heldActivationLocks.add(tenantId);
      };
      /**
       * Under the tenant's activation lock only this transaction writes the tenant's activation
       * rows (every insert follows that lock), so each read of them runs once and this
       * transaction's own insert drops the copies.
       */
      const activationCopies = new Map<string, Promise<AcceptedVersionActivation | null>>();
      const activationOnce = (
        tenantId: string,
        key: string,
        read: () => Promise<AcceptedVersionActivation | null>,
      ): Promise<AcceptedVersionActivation | null> => {
        if (!heldActivationLocks.has(tenantId)) return read();
        const held = `${tenantId}\u0000${key}`;
        let copy = activationCopies.get(held);
        if (copy === undefined) {
          copy = read();
          activationCopies.set(held, copy);
        }
        return copy;
      };
      /**
       * Shape registry and retained storage rows are read once while this transaction holds its
       * roster's entity locks and an activation lock. Every writer of these tables holds one of
       * them first: an activation writes them only after its activation lock, and a cleanup
       * after the locks of the entities it drops, which are registered and so in every roster.
       * Only this transaction's own writes change them then, and each drops its copy once the
       * write has run, so no read can cache the rows it replaced.
       * Both tables are shared by every tenant in the database while the activation lock is per
       * tenant, so this holds only because a database serves one tenant: each opening binds its
       * process tenant (`project-session`), and an activation for another refuses
       * `activation-tenant-mismatch`. A second tenant in one database needs a database-wide lock
       * here.
       */
      let rosterLocked = false;
      const catalogLocked = (): boolean => rosterLocked && heldActivationLocks.size > 0;
      let registryCopy: Promise<readonly PhysicalEntityRow[]> | undefined;
      let retainedCopy: Promise<RetainedStorageRows> | undefined;
      const selectRegistryRows = async (): Promise<readonly PhysicalEntityRow[]> =>
        snapshotRows(
          await execute({ kind: "metadata" }, () =>
            database
              .select({
                entity: SHAPE_REGISTRY.columns.entity!,
                ordinal: SHAPE_REGISTRY.columns.ordinal!,
                contentId: SHAPE_REGISTRY.columns.contentId!,
                lsn: SHAPE_REGISTRY.columns.lsn!,
              })
              .from(SHAPE_REGISTRY.table)
              .orderBy(
                asc(SHAPE_REGISTRY.columns.entity!),
                desc(SHAPE_REGISTRY.columns.lsn!),
                desc(SHAPE_REGISTRY.columns.ordinal!),
              ),
          ),
        );
      /** Every registry row, newest first per entity. */
      const registryRows = (): Promise<readonly PhysicalEntityRow[]> => {
        if (!catalogLocked()) return selectRegistryRows();
        registryCopy ??= selectRegistryRows();
        return registryCopy;
      };
      const registeredEntities = async (): Promise<ReadonlySet<string>> => {
        if (!catalogLocked()) return registeredShapeEntities(engine, client);
        const registered = new Set<string>();
        for (const row of await registryRows()) {
          if (typeof row.entity !== "string" || row.entity.length === 0) return malformedResult();
          registered.add(row.entity);
        }
        return registered;
      };
      const retainedRows = (): Promise<RetainedStorageRows> =>
        (retainedCopy ??= readRetainedStorageRows(engine, client));
      // A realized database stays realized: no shape transaction drops a Karst table.
      let realized = karstSchemaEstablished;
      // A transition may retain or rebind an entity the bound projection does
      // not declare, so it locks every registered entity too. One sorted roster
      // per transaction keeps the exclusive locks in the order application
      // writes take theirs shared.
      let entityLockRoster: readonly string[] | undefined;
      const projectionEntityLocks = async (): Promise<readonly string[]> => {
        if (entityLockRoster === undefined) {
          const registryPresent =
            karstSchemaEstablished ||
            (await engine.relationPresent(client, engine.qualifiedTable(SHAPE_REGISTRY.table)));
          entityLockRoster = Object.freeze(
            [
              ...new Set([
                ...projectionEntityLockRoster,
                ...(registryPresent ? await registeredShapeEntities(engine, client) : []),
              ]),
            ].sort(),
          );
        }
        return entityLockRoster;
      };
      const withProjectionEntityLocks = async <T>(work: () => Promise<T>): Promise<T> => {
        await lockEntities(await projectionEntityLocks());
        rosterLocked = true;
        return work();
      };
      /**
       * A full activation's locks, its first call after `bind`: the roster's entity locks, then the
       * tenant's activation lock, in the order every transaction takes them, as one statement.
       */
      const lockTransition = async (tenantId: string): Promise<void> => {
        const roster = await projectionEntityLocks();
        await engine.takeShapeLocks(client, roster, tenantId);
        for (const name of roster) heldEntityLocks.add(name);
        heldActivationLocks.add(tenantId);
        rosterLocked = true;
      };
      const karstTables = Object.values(engine.karstTables);
      const canonicalDatabaseKind = (): Promise<"empty" | "realized"> =>
        shapeBoundary(async () => {
          if (realized) return "realized";
          const kind = await engine.databaseKind(client);
          realized = kind === "realized";
          return kind;
        });
      /** True when this call created the Karst control plane. A realized
       *  database's Karst schema is established when it is opened. */
      const createEmptyControlPlane = async (): Promise<boolean> => {
        if ((await canonicalDatabaseKind()) === "realized") return false;
        await engine.createTables(client, karstTables);
        await engine.writeKarstSchemaState(client);
        realized = true;
        return true;
      };
      const reconcileCanonicalProjection = async (): Promise<void> => {
        await shapeBoundary(async () => {
          if ((await canonicalDatabaseKind()) === "realized") {
            throw physicalFault("execute", "canonical-database-realized");
          }
          await engine.createTables(client, tables);
          await engine.verifyTables(client, tables);
          await engine.writeKarstSchemaState(client);
          realized = true;
        });
      };
      const requireEntityBinding = (entity: string): EntityTableBinding => {
        const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
        if (binding === undefined) throw physicalFault("execute", "vehicle-failure");
        return binding;
      };
      const columnForLogicalName = (
        binding: EntityTableBinding | undefined,
        name: string,
      ): Column | undefined => binding?.selection[name];
      const recordShapeRegistry = async (
        record: PhysicalShapeActivationRegistryRecord,
      ): Promise<void> => {
        const values = snapshotWriteRecord(record);
        const captured = Object.freeze({
          entity: values.entity as string,
          ordinal: values.ordinal as number,
          contentId: values.contentId as string,
        });
        const lsn = await engine.positionValue(client);
        const rows = await execute({ kind: "metadata" }, () =>
          database
            .insert(SHAPE_REGISTRY.table)
            .values({
              ...captured,
              lsn,
            })
            .returning({ entity: SHAPE_REGISTRY.columns.entity! }),
        );
        registryCopy = undefined;
        exactReturnedKey(rows, "entity", captured.entity);
        // An activation records a row only for a declaration whose content changed. An access
        // rule, a relation or a title changes no physical table, yet what a read of the entity's
        // table answers, or may answer, can differ: its journal table changes shape.
        recordEntityShapeChange(captured.entity);
      };

      const shapeStorageTransaction = (): StorageTxn => {
        const allowed = new Set<string>([
          LEDGER_SQL.setRefDetachGuc,
          LEDGER_SQL.resetRefDetachGuc,
          LEDGER_SQL.detachRefsForRemovedField,
          LEDGER_SQL.advisoryHashLock,
          LEDGER_SQL.countRefs,
          LEDGER_SQL.transitionAttachedToOrphaned,
          LEDGER_SQL.selectRefsForRow,
          LEDGER_SQL.deleteRef,
        ]);
        return Object.freeze({
          ...storageClientStatements(engine),
          async query(statement: string, values: readonly unknown[] = []) {
            if (!allowed.has(statement)) return malformedResult();
            const result = await executor.execute({
              sql: statement,
              params: values as readonly DatabaseParameter[],
              result: "rows",
              rowMode: "object",
            });
            if (result.kind !== "rows") return malformedResult();
            return { rows: [...snapshotRows(result.rows)] };
          },
        });
      };
      // Once observed in this transaction the table stays present: Karst
      // never drops it, and a concurrent drop waits for this transaction's lock.
      let versionActivationsPresent = karstSchemaEstablished;
      const versionActivationsMissing = async (): Promise<boolean> => {
        if (versionActivationsPresent) return false;
        versionActivationsPresent = await engine.relationPresent(
          client,
          engine.qualifiedTable(VERSION_ACTIVATIONS.table),
        );
        return !versionActivationsPresent;
      };
      const selectAcceptedActivation = async (
        tenantId: string,
        moduleId?: string,
      ): Promise<AcceptedVersionActivation | null> => {
        if (await versionActivationsMissing()) return null;
        const tenant = eq(VERSION_ACTIVATIONS.columns.tenantId!, tenantId);
        const filter =
          moduleId === undefined
            ? tenant
            : and(tenant, eq(VERSION_ACTIVATIONS.columns.moduleId!, moduleId));
        if (filter === undefined) return null;
        const rows = await execute({ kind: "metadata" }, () =>
          database
            .select({
              moduleId: VERSION_ACTIVATIONS.columns.moduleId!,
              acceptedHead: VERSION_ACTIVATIONS.columns.acceptedHead!,
              acceptedRevisionId: VERSION_ACTIVATIONS.columns.acceptedRevisionId!,
              acceptedRecordId: VERSION_ACTIVATIONS.columns.acceptedRecordId!,
              rowRules: VERSION_ACTIVATIONS.columns.rowRules!,
              renames: VERSION_ACTIVATIONS.columns.renames!,
            })
            .from(VERSION_ACTIVATIONS.table)
            .where(filter)
            .orderBy(desc(VERSION_ACTIVATIONS.columns.activatedSeq!))
            .limit(1),
        );
        const snapshots = snapshotRows(rows);
        if (snapshots.length === 0) return null;
        return decodeAcceptedActivation(tenantId, snapshots[0]!);
      };
      const readAcceptedActivation = (
        tenantId: string,
        moduleId?: string,
      ): Promise<AcceptedVersionActivation | null> =>
        activationOnce(
          tenantId,
          moduleId === undefined ? "latest" : `module\u0000${moduleId}`,
          () => selectAcceptedActivation(tenantId, moduleId),
        );
      const selectExactAcceptedActivation = async (
        tenantId: string,
        acceptedRecordId: string,
      ): Promise<AcceptedVersionActivation | null> => {
        if (await versionActivationsMissing()) return null;
        const rows = await execute({ kind: "metadata" }, () =>
          database
            .select({
              moduleId: VERSION_ACTIVATIONS.columns.moduleId!,
              acceptedHead: VERSION_ACTIVATIONS.columns.acceptedHead!,
              acceptedRevisionId: VERSION_ACTIVATIONS.columns.acceptedRevisionId!,
              acceptedRecordId: VERSION_ACTIVATIONS.columns.acceptedRecordId!,
              rowRules: VERSION_ACTIVATIONS.columns.rowRules!,
              renames: VERSION_ACTIVATIONS.columns.renames!,
            })
            .from(VERSION_ACTIVATIONS.table)
            .where(
              and(
                eq(VERSION_ACTIVATIONS.columns.tenantId!, tenantId),
                eq(VERSION_ACTIVATIONS.columns.acceptedRecordId!, acceptedRecordId),
              ),
            ),
        );
        const snapshots = snapshotRows(rows);
        if (snapshots.length === 0) return null;
        if (snapshots.length !== 1) return malformedResult();
        return decodeAcceptedActivation(tenantId, snapshots[0]!);
      };
      const readExactAcceptedActivation = (
        tenantId: string,
        acceptedRecordId: string,
      ): Promise<AcceptedVersionActivation | null> =>
        activationOnce(tenantId, `exact\u0000${acceptedRecordId}`, () =>
          selectExactAcceptedActivation(tenantId, acceptedRecordId),
        );
      const readRetainedFields = async (): Promise<readonly RetainedFieldRecord[]> =>
        catalogLocked() ? (await retainedRows()).fields : readRetainedFieldRows(engine, client);
      const readRetainedEntities = async (): Promise<readonly RetainedEntityRecord[]> =>
        catalogLocked() ? (await retainedRows()).entities : readRetainedEntityRows(engine, client);
      const readRetainedDropMarks = async (): Promise<ReadonlySet<string>> =>
        catalogLocked() ? (await retainedRows()).marks : readDropMarks(engine, client);
      /**
       * Replace the retained rows `before` with `after`. An entity row is a
       * field row with `field = ''` holding the entity declaration. A new row
       * whose key `marked` names is marked for the cleanup owner to drop after
       * the predecessor drains. A mark already set moves with its
       * row: `after` names a retained field of a renamed entity by the new
       * entity name (`renames`), and a declaration that names a renamed entity
       * is rewritten, so the row is replaced under its new key or declaration
       * and keeps the person's confirmation. A rename out of retained storage
       * rebinds it; its row goes, and the mark with it.
       */
      const writeRetainedStorage = async (
        before: readonly RetainedField[],
        after: readonly RetainedField[],
        entitiesBefore: readonly RetainedEntity[],
        entitiesAfter: readonly RetainedEntity[],
        marked: ReadonlySet<string> = new Set(),
        renames: readonly ShapeRename[] = [],
      ): Promise<void> => {
        const marks = await readRetainedDropMarks();
        const lsn = await engine.positionValue(client);
        const rows = (fields: readonly RetainedField[], entities: readonly RetainedEntity[]) => [
          ...fields.map((row) => ({
            entity: row.entity,
            field: row.field,
            declaration: row.declaration as unknown,
            identity: retainedIdentity([row]),
          })),
          ...entities.map((row) => ({
            entity: row.entity,
            field: "",
            declaration: row.declaration as unknown,
            identity: `entity:${retainedEntityIdentity([row])}`,
          })),
        ];
        const beforeRows = rows(before, entitiesBefore);
        const afterRows = rows(after, entitiesAfter);
        const kept = new Set(afterRows.map((row) => row.identity));
        for (const row of beforeRows) {
          if (kept.has(row.identity)) continue;
          await execute({ kind: "metadata" }, () =>
            database
              .delete(RETAINED_STORAGE.table)
              .where(
                and(
                  eq(RETAINED_STORAGE.columns.entity!, row.entity),
                  eq(RETAINED_STORAGE.columns.field!, row.field),
                ),
              ),
          );
          retainedCopy = undefined;
        }
        const prior = new Set(beforeRows.map((row) => row.identity));
        for (const row of afterRows) {
          if (prior.has(row.identity)) continue;
          await execute({ kind: "metadata" }, () =>
            database.insert(RETAINED_STORAGE.table).values({
              entity: row.entity,
              field: row.field,
              declaration: row.declaration,
              lsn,
              drop:
                marked.has(fieldKey(row.entity, row.field)) ||
                marks.has(
                  fieldKey(renamedEntitySource(renames, row.entity) ?? row.entity, row.field),
                )
                  ? DROP_AFTER_DRAIN
                  : null,
            }),
          );
          retainedCopy = undefined;
        }
      };
      const defaultValue = (entity: string, field: string): unknown => {
        const declaration = projection.validators[entity];
        const spec = declaration?.fields[field];
        if (declaration === undefined || spec?.default === undefined) {
          throw shapeTransitionFault("row-check-target-mismatch");
        }
        const prepared = preparedDefault(declaration, field);
        if (!prepared.ok) throw physicalFault("execute", "malformed-write-values");
        return prepared.value;
      };
      const countRows = async (
        statement: string,
        values: readonly unknown[] = [],
      ): Promise<number> => {
        const observed = await client.query(statement, values);
        const count = coerceNonnegativeSafeIntegerCell(observed.rows[0]?.count);
        if (observed.rows.length !== 1 || count === undefined) return malformedResult();
        return count;
      };
      /**
       * A declared default or rule value of one target field as a SQL
       * expression of the column's type, bound to parameter `$index`: a date
       * value is epoch milliseconds and compares as `timestamptz`.
       */
      const typedValue = (
        entity: string,
        field: string,
        value: JsonValue,
        index: number,
      ): { readonly sql: string; readonly param: unknown } => {
        const kind = projection.validators[entity]?.fields[field]?.type.kind;
        if (kind === undefined) throw shapeTransitionFault("row-check-target-mismatch");
        return engine.typedValue(kind, value, index);
      };
      /**
       * The SQL names of target entities and fields in the database as it is.
       * Activation renames first, so these are the target's own names; an
       * assessment runs before the renames and reads the names they rename.
       */
      interface CurrentNames {
        readonly table: (entity: string) => string;
        readonly column: (entity: string, field: string) => string;
      }
      const targetNames: CurrentNames = Object.freeze({
        table: (entity: string) => engine.qualifiedTable(requireEntityBinding(entity).table),
        column: (_entity: string, field: string) => quoteIdentifier(field),
      });
      const namesBeforeRenames = (renames: readonly ShapeRename[]): CurrentNames => {
        if (renames.length === 0) return targetNames;
        const fieldFrom = new Map(
          renames.flatMap((rename) =>
            rename.kind === "field"
              ? [[fieldKey(rename.entity, rename.to), rename.from] as const]
              : [],
          ),
        );
        return Object.freeze({
          table: (entity: string) => {
            return engine.entityTableName(renamedEntitySource(renames, entity) ?? entity);
          },
          column: (entity: string, field: string) =>
            quoteIdentifier(fieldFrom.get(fieldKey(entity, field)) ?? field),
        });
      };
      /**
       * Rows violating one target rule, after defaults filled existing NULLs.
       * `filled` names the new columns a `set-value` rule fills after the DDL.
       */
      const violatingRows = async (
        check: ShapeRowCheck,
        filled: ReadonlySet<string> = new Set(),
        names: CurrentNames = targetNames,
      ): Promise<number> => {
        if (check.check === "fill-default") return 0;
        const table = names.table(check.entity);
        const column = names.column(check.entity, check.field);
        const filledNew = !check.existing && filled.has(fieldKey(check.entity, check.field));
        switch (check.check) {
          case "not-null":
            if (filledNew) return 0;
            return countRows(
              check.existing
                ? `select count(*) as "count" from ${table} where ${column} is null`
                : `select count(*) as "count" from ${table}`,
            );
          case "enum": {
            const spec = projection.validators[check.entity]?.fields[check.field];
            if (spec?.type.kind === "enum-set") {
              // A required set a `remove-value` emptied holds NULL, which it may not.
              const own = `karst_row.${column}`;
              return countRows(
                `select count(*) as "count" from ${table} as karst_row
                  where ${engine.enumSet.holds(own, check.removed)}${spec.optional === true ? "" : ` or ${own} is null`}`,
              );
            }
            return countRows(
              `select count(*) as "count" from ${table}
                where ${engine.textOf(column)} in (${engine.jsonTextList(1)})`,
              [JSON.stringify(check.removed)],
            );
          }
          case "unique": {
            if (check.existing && check.default !== undefined) {
              // NULLs count as the default they are about to be filled with.
              const fill = typedValue(check.entity, check.field, check.default, 1);
              return countRows(
                `select coalesce(sum(duplicates.n), 0) as "count"
                   from (select count(*) as n from ${table}
                          group by coalesce(${column}, ${fill.sql})
                         having count(*) > 1) duplicates`,
                [fill.param],
              );
            }
            if (check.existing) {
              return countRows(
                `select coalesce(sum(duplicates.n), 0) as "count"
                   from (select count(*) as n from ${table}
                          where ${column} is not null
                          group by ${column} having count(*) > 1) duplicates`,
              );
            }
            // One default, or one set value, filled into every row of a new column.
            if (check.default === undefined && !filledNew) return 0;
            const rows = await countRows(`select count(*) as "count" from ${table}`);
            return rows > 1 ? rows : 0;
          }
        }
      };
      /**
       * A newly required field with a default takes it in existing NULLs.
       * Then every rule existing rows may violate is counted; any violation
       * refuses before DDL and the transaction rolls the fill back.
       */
      const applyRowChecks = async (
        checks: readonly ShapeRowCheck[],
        filled: ReadonlySet<string>,
      ): Promise<void> => {
        // A unique field's default is checked before it is filled in.
        const beforeFill = (check: ShapeRowCheck) =>
          check.check === "unique" && check.existing && check.default !== undefined;
        for (const check of checks.filter(beforeFill)) {
          const rows = await violatingRows(check, filled);
          if (rows > 0) throw shapeRowCheckRefusal(check, rows);
        }
        for (const check of checks) {
          if (check.check !== "fill-default" || !check.existing) continue;
          const binding = requireEntityBinding(check.entity);
          const column = columnForLogicalName(binding, check.field);
          if (column === undefined) throw shapeTransitionFault("row-check-target-mismatch");
          const values = { [check.field]: defaultValue(check.entity, check.field) };
          await execute({ kind: "update", entity: check.entity, values }, () =>
            database.update(binding.table).set(values).where(isNull(column)),
          );
        }
        for (const check of checks) {
          if (beforeFill(check)) continue;
          const rows = await violatingRows(check, filled);
          if (rows > 0) throw shapeRowCheckRefusal(check, rows);
        }
      };
      const idsOf = (rows: readonly Record<string, unknown>[]): readonly string[] =>
        Object.freeze(rows.map((row) => (typeof row.id === "string" ? row.id : malformedResult())));
      /** A `set-value` rule's value in stored form, prepared as a declared default would be. */
      const ruleValue = (
        misfit: string,
        entity: string,
        field: string,
        value: JsonValue,
      ): unknown => {
        const declaration = projection.validators[entity];
        const spec = declaration?.fields[field];
        if (declaration === undefined || spec === undefined) {
          throw shapeTransitionFault("row-check-target-mismatch");
        }
        const prepared = validate(
          { ...declaration, fields: { [field]: { ...spec, default: value } } },
          "insert",
          {},
        );
        if (!prepared.ok) {
          throw shapeRowRuleRefusal(
            "invalid-option",
            `the value of row rule ${misfit} is not a ${entity}.${field} value`,
            misfit,
          );
        }
        return prepared.row[field];
      };
      /** A subquery selecting the ids a delete step deletes; undefined when it deletes none. */
      const deletedRows = (
        step: Extract<ShapeRowRuleStep, { readonly kind: "delete-rows" | "keep-one" }>,
        names: CurrentNames = targetNames,
      ): { readonly sql: string; readonly params: readonly unknown[] } | undefined => {
        const table = names.table(step.entity);
        const column = names.column(step.entity, step.field);
        if (step.kind === "delete-rows") {
          switch (step.where) {
            case "equals":
              return {
                sql: `select id from ${table} where ${engine.textOf(column)} = $1`,
                params: [step.value],
              };
            case "includes":
              return {
                sql: `select id from ${table} as karst_row where ${engine.enumSet.holds(`karst_row.${column}`, [step.value!])}`,
                params: [],
              };
            case "null":
              return { sql: `select id from ${table} where ${column} is null`, params: [] };
            case "all":
              return { sql: `select id from ${table}`, params: [] };
          }
        }
        // Every row of a duplicate group but the lowest id.
        const groups = duplicateGroups(step, names);
        return groups === undefined
          ? undefined
          : {
              sql: `select id from (select id, row_number() over (partition by ${groups.key} order by id) as "rank"
                  from ${groups.from}) ranked
                 where "rank" > 1`,
              params: groups.params,
            };
      };
      /**
       * A `keep-one` step's duplicate groups, grouped as the unique check counts: NULLs count as
       * the default they will be filled with. Undefined when the step deletes nothing.
       */
      const duplicateGroups = (
        step: Extract<ShapeRowRuleStep, { readonly kind: "keep-one" }>,
        names: CurrentNames,
      ) => {
        if (!step.existing && step.default === undefined) return undefined;
        const table = names.table(step.entity);
        const column = names.column(step.entity, step.field);
        const fill =
          step.existing && step.default !== undefined
            ? typedValue(step.entity, step.field, step.default, 1)
            : undefined;
        return {
          key: !step.existing
            ? "1"
            : fill === undefined
              ? column
              : `coalesce(${column}, ${fill.sql})`,
          from: `${table}${step.existing && step.default === undefined ? ` where ${column} is not null` : ""}`,
          params: fill === undefined ? [] : [fill.param],
        };
      };
      /**
       * A digest of the ids a `keep-one` step keeps: the lowest of each group of more than one
       * row. Row ids are minted, so a row added later can sort below the one kept now.
       */
      const keptRowsDigest = async (
        step: Extract<ShapeRowRuleStep, { readonly kind: "keep-one" }>,
        names: CurrentNames,
      ): Promise<string | undefined> => {
        const groups = duplicateGroups(step, names);
        if (groups === undefined) return undefined;
        // Ranked as `deletedRows` ranks them: the first of each group of more than one is kept.
        const observed = await client.query(
          `select id from (select id, row_number() over (g order by id) as "rank", count(*) over g as "size"
                  from ${groups.from} window g as (partition by ${groups.key})) ranked
                 where "rank" = 1 and "size" > 1`,
          groups.params,
        );
        const ids = observed.rows.map((row) => String(row.id)).sort();
        return `kr1_${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(ids))))}`;
      };
      /**
       * Rows of declared and retained entities whose reference names a row the
       * selection deletes: `ON DELETE RESTRICT` would refuse that delete.
       */
      const deleteBlocks = async (
        entity: string,
        selection: { readonly sql: string; readonly params: readonly unknown[] },
        physicalBefore: readonly EntityStatement[],
        renames: readonly ShapeRename[] = [],
      ): Promise<readonly ShapeDeleteBlock[]> => {
        const names = namesBeforeRenames(renames);
        const blocks: ShapeDeleteBlock[] = [];
        for (const source of [...physicalBefore].sort((left, right) =>
          left.name.localeCompare(right.name),
        )) {
          for (const field of Object.keys(source.fields).sort()) {
            const type = source.fields[field]!.type;
            if (type.kind !== "reference" || type.entity !== entity) continue;
            const rows = await countRows(
              `select count(*) as "count"
                 from ${
                   renames.length === 0
                     ? engine.entityTableName(source.name)
                     : names.table(source.name)
                 }
                where ${names.column(source.name, field)} in (${selection.sql})`,
              selection.params,
            );
            if (rows > 0) blocks.push(Object.freeze({ entity: source.name, field, rows }));
          }
        }
        return Object.freeze(blocks);
      };
      const storageLedgerPresent = (): Promise<boolean> =>
        engine.relationPresent(client, engine.controlTableName("storage_ref"));
      /**
       * Delete the selected rows as ordinary deletes do: a row with a guarded
       * blob value under its write permit, and every storage ref of a deleted
       * row released, orphaning objects no ref names any more. Refuses
       * KST_SHAPE_ROW_RULE_INVALID when a reference still names a selected row.
       */
      const deleteSelectedRows = async (
        step: Extract<ShapeRowRuleStep, { readonly kind: "delete-rows" | "keep-one" }>,
        physicalBefore: readonly EntityStatement[],
      ): Promise<readonly string[]> => {
        const selection = deletedRows(step);
        if (selection === undefined) return Object.freeze([]);
        const blockedBy = await deleteBlocks(step.entity, selection, physicalBefore);
        if (blockedBy.length > 0) {
          throw shapeRowRuleRefusal(
            "delete-blocked",
            `row rule ${step.misfit} deletes ${step.entity} rows that references still name`,
            step.misfit,
            blockedBy,
          );
        }
        const table = engine.qualifiedTable(requireEntityBinding(step.entity).table);
        const guarded = [
          ...((await readPhysicalBlobInventory(engine, client, [step.entity])).blobColumns.get(
            step.entity,
          ) ?? []),
        ].sort();
        const victims = await client.query(
          `select id${guarded.map((field, index) => `, ${engine.blobRefOf(quoteIdentifier(field))} as "blob${index}"`).join("")}
             from ${table} where id in (${selection.sql}) order by id`,
          selection.params,
        );
        const ids = idsOf(victims.rows);
        if (ids.length === 0) return ids;
        const storage = shapeStorageTransaction();
        const refs: StorageRefRow[] = [];
        if (await storageLedgerPresent()) {
          for (const id of ids) refs.push(...(await selectRefsForRow(storage, step.entity, id)));
        }
        const hashes = await acquireHashLocksSorted(
          storage,
          refs.map((ref) => ref.hash),
        );
        for (const ref of refs) {
          if (!(await deleteRef(storage, ref)).deleted)
            throw physicalFault("execute", "vehicle-failure");
        }
        const unguarded: string[] = [];
        for (const [index, row] of victims.rows.entries()) {
          const id = ids[index]!;
          const old = Object.fromEntries(
            guarded.map((field, at) => {
              const ref = row[`blob${at}`];
              return [field, typeof ref === "string" ? ref : null];
            }),
          );
          if (Object.values(old).every((ref) => ref === null)) {
            unguarded.push(id);
            continue;
          }
          await engine.withBlobWritePermit(
            client,
            {
              entity: step.entity,
              rowId: id,
              physicalBlobFields: guarded,
              expectedOldBlobRefs: old,
              expectedNewBlobRefs: {},
            },
            () => client.query(`delete from ${table} where id = $1`, [id]),
          );
        }
        if (unguarded.length > 0) {
          await client.query(
            `delete from ${table} where ${engine.textOf("id")} in (${engine.jsonTextList(1)})`,
            [JSON.stringify(unguarded)],
          );
        }
        for (const hash of hashes) {
          if ((await countRefs(storage, hash)) === 0n)
            await transitionAttachedToOrphaned(storage, hash);
        }
        return ids;
      };
      /** One applied rule: the misfit, the action and the ids of the rows it changed. */
      interface RowRuleChange {
        readonly misfit: string;
        readonly action: ShapeRowRule["action"];
        ids: readonly string[];
      }
      /** A `set-value` rule on a new column, filled after the DDL creates it. */
      interface DeferredFill {
        readonly change: RowRuleChange;
        readonly entity: string;
        readonly field: string;
        readonly binding: EntityTableBinding;
        readonly values: Record<string, unknown>;
      }
      /**
       * Rows a `map-value` or existing-column `set-value` step changes, and
       * rows that already hold the value it writes.
       */
      const valueWriteCounts = async (
        step: Extract<ShapeRowRuleStep, { readonly kind: "map-value" | "set-value" }>,
      ): Promise<{ readonly changed: number; readonly holding: number }> => {
        const table = engine.qualifiedTable(requireEntityBinding(step.entity).table);
        const column = quoteIdentifier(step.field);
        const changed =
          step.kind === "map-value"
            ? await countRows(
                `select count(*) as "count" from ${table} where ${engine.textOf(column)} = $1`,
                [step.from],
              )
            : await countRows(`select count(*) as "count" from ${table} where ${column} is null`);
        const written =
          step.kind === "map-value"
            ? typedValue(step.entity, step.field, step.to, 1)
            : typedValue(step.entity, step.field, step.value, 1);
        const holding = await countRows(
          `select count(*) as "count" from ${table} where ${column} = ${written.sql}`,
          [written.param],
        );
        return { changed, holding };
      };
      /**
       * A value written into a unique target field must leave it unique: one
       * changed row, and no other row holding the value. Checked before the
       * write, because an already-unique column's index would refuse it raw.
       */
      const requireUniqueAfterWrite = async (
        step: Extract<ShapeRowRuleStep, { readonly kind: "map-value" | "set-value" }>,
      ): Promise<void> => {
        if (projection.validators[step.entity]?.fields[step.field]?.unique !== true) return;
        const { changed, holding } = await valueWriteCounts(step);
        if (changed > 0 && changed + holding > 1) {
          throw shapeRowRuleRefusal(
            "creates-duplicates",
            `row rule ${step.misfit} writes one value into ${changed + holding} rows of unique field ${step.entity}.${step.field}`,
            step.misfit,
          );
        }
      };
      /**
       * Apply the bound rules to the rows that match now: drop colliding
       * retained columns first, then each rule in rule order. A `set-value` on
       * a column the DDL creates is returned to fill after the DDL.
       */
      const applyRowRuleSteps = async (
        steps: readonly ShapeRowRuleStep[],
        physicalBefore: readonly EntityStatement[],
        afterDrops: () => Promise<void>,
      ): Promise<{
        readonly changes: readonly RowRuleChange[];
        readonly deferred: readonly DeferredFill[];
        /** Retained keys a confirmed `delete-removed` rule marks; nothing is dropped here. */
        readonly marked: ReadonlySet<string>;
      }> => {
        const actions: Readonly<Record<ShapeRowRuleStep["kind"], ShapeRowRule["action"]>> = {
          "drop-retained-column": "delete-retained-column",
          "map-value": "map-value",
          "remove-value": "remove-value",
          "set-value": "set-value",
          "delete-rows": "delete-rows",
          "keep-one": "keep-one",
          "drop-removed": "delete-removed",
        };
        const marked = new Set<string>();
        const changes = new Map<string, RowRuleChange>(
          steps.map((step) => [
            step.misfit,
            { misfit: step.misfit, action: actions[step.kind], ids: Object.freeze([]) },
          ]),
        );
        const deferred: DeferredFill[] = [];
        const ordered = [
          ...steps.filter((step) => step.kind === "drop-retained-column"),
          ...steps.filter((step) => step.kind !== "drop-retained-column"),
        ];
        let dropped = false;
        for (const step of ordered) {
          if (!dropped && step.kind !== "drop-retained-column") {
            dropped = true;
            await afterDrops();
          }
          const change = changes.get(step.misfit)!;
          switch (step.kind) {
            case "drop-retained-column": {
              const table = engine.qualifiedTable(requireEntityBinding(step.entity).table);
              const column = quoteIdentifier(step.field);
              change.ids = idsOf(
                (
                  await client.query(
                    `select id from ${table} where ${column} is not null order by id`,
                  )
                ).rows,
              );
              // A retained blob column is outside the guard; its refs go with it.
              if (step.declaration.type.kind === "blob" && (await storageLedgerPresent())) {
                await detachRemovedFieldRefs(shapeStorageTransaction(), step.entity, [step.field]);
              }
              await engine.dropColumns(client, table, [step.field]);
              break;
            }
            case "remove-value":
            case "map-value":
            case "set-value": {
              if (
                step.kind === "remove-value" ||
                (step.kind === "map-value" && step.values !== undefined)
              ) {
                // A multiple enum's sets are rewritten in place, in the target's value order.
                const table = engine.qualifiedTable(requireEntityBinding(step.entity).table);
                const own = `karst_row.${quoteIdentifier(step.field)}`;
                const from = step.kind === "remove-value" ? step.value : step.from;
                const to = step.kind === "remove-value" ? undefined : step.to;
                const changed = await client.query(
                  `update ${table} as karst_row
                      set ${quoteIdentifier(step.field)} = ${engine.enumSet.rewrite(own, from, to, step.values!)}
                    where ${engine.enumSet.holds(own, [from])}
                    returning id`,
                );
                change.ids = Object.freeze([...idsOf(changed.rows)].sort());
                break;
              }
              const binding = requireEntityBinding(step.entity);
              const values = {
                [step.field]:
                  step.kind === "map-value"
                    ? step.to
                    : ruleValue(step.misfit, step.entity, step.field, step.value),
              };
              if (step.kind === "set-value" && !step.existing) {
                deferred.push({ change, entity: step.entity, field: step.field, binding, values });
                break;
              }
              const column = columnForLogicalName(binding, step.field);
              if (column === undefined) throw shapeTransitionFault("row-check-target-mismatch");
              await requireUniqueAfterWrite(step);
              const rows = await execute({ kind: "update", entity: step.entity, values }, () =>
                database
                  .update(binding.table)
                  .set(values)
                  .where(step.kind === "map-value" ? eq(column, step.from) : isNull(column))
                  .returning({ id: binding.id }),
              );
              change.ids = idsOf(snapshotRows(rows));
              break;
            }
            case "delete-rows":
            case "keep-one":
              change.ids = await deleteSelectedRows(step, physicalBefore);
              break;
            case "drop-removed":
              marked.add(fieldKey(step.entity, step.field));
              break;
          }
        }
        if (!dropped) await afterDrops();
        return { changes: [...changes.values()], deferred, marked };
      };
      /**
       * The entities a transition's renames touch, by their names before it:
       * each entity rename's source, and the entity of each field rename.
       */
      const renamedSourceEntities = (renames: readonly ShapeRename[]): readonly string[] => {
        const entityFrom = new Map(
          renames.flatMap((rename) =>
            rename.kind === "entity" ? [[rename.to, rename.from] as const] : [],
          ),
        );
        return [
          ...new Set(
            renames.map((rename) =>
              rename.kind === "entity"
                ? rename.from
                : (entityFrom.get(rename.entity) ?? rename.entity),
            ),
          ),
        ].sort();
      };
      /**
       * Rename the tables of renamed entities, with the registry rows and
       * storage refs that name them. A blob guard names its entity and its
       * columns, so each touched entity's guard goes first; converging the
       * guards after the transition installs them under the target's names.
       */
      const renameTables = async (details: CompatibleTransitionDetails): Promise<void> => {
        if (details.renames.length === 0) return;
        for (const entity of renamedSourceEntities(details.renames)) {
          await engine.dropBlobGuard(client, entity);
        }
        for (const statement of details.tableRenameDdl) {
          await executeSqlBatch(executor, statement);
        }
        const ledger = await storageLedgerPresent();
        for (const rename of details.renames) {
          if (rename.kind !== "entity") continue;
          await client.query(
            `update ${engine.controlTableName("shape_registry")} set entity = $2 where entity = $1`,
            [rename.from, rename.to],
          );
          registryCopy = undefined;
          if (ledger) {
            await client.query(
              `update ${engine.controlTableName("storage_ref")} set entity = $2 where entity = $1`,
              [rename.from, rename.to],
            );
          }
        }
      };
      /** Rename the columns of renamed fields, with the storage refs that name them. */
      const renameColumns = async (details: CompatibleTransitionDetails): Promise<void> => {
        for (const statement of details.columnRenameDdl) {
          await executeSqlBatch(executor, statement);
        }
        if (details.renames.length > 0)
          await engine.renameDerivedConstraints(client, details.renames);
        if (
          !details.renames.some((rename) => rename.kind === "field") ||
          !(await storageLedgerPresent())
        )
          return;
        for (const rename of details.renames) {
          if (rename.kind !== "field") continue;
          await client.query(
            `update ${engine.controlTableName("storage_ref")} set field = $3 where entity = $1 and field = $2`,
            [rename.entity, rename.from, rename.to],
          );
        }
      };
      const fieldKey = (entity: string, field: string): string => `${entity}\u0000${field}`;
      /**
       * The retained storage outside a transition that keeps a removed entity's table: retained
       * reference fields, and reference fields of retained entities, that were retained before the
       * transition, stay retained after it and hold values naming the entity. Its drop would wait
       * for them, so deleting it is not offered. Storage this transition removes is asked about
       * with it, and storage without values is dropped first under `"delete"`.
       */
      const removedEntityBlocks = async (
        transition: ShapeTransition,
        entity: string,
      ): Promise<readonly ShapeDeleteBlock[]> => {
        const key = (source: string, field: string) => `${source}\u0000${field}`;
        // `retainedAfter` has target names: a retained field of a renamed entity moved to its new name.
        const fieldsBefore = new Set(
          transition.retainedBefore.map((row) =>
            key(
              transition.renames.find(
                (rename) => rename.kind === "entity" && rename.from === row.entity,
              )?.to ?? row.entity,
              row.field,
            ),
          ),
        );
        const entitiesBefore = new Map(
          transition.retainedEntitiesBefore.map((row) => [row.entity, row]),
        );
        const sources: { readonly entity: string; readonly field: string }[] = [];
        for (const row of transition.retainedAfter) {
          if (
            row.entity !== entity &&
            fieldsBefore.has(key(row.entity, row.field)) &&
            row.declaration.type.kind === "reference" &&
            row.declaration.type.entity === entity
          ) {
            sources.push({ entity: row.entity, field: row.field });
          }
        }
        for (const row of transition.retainedEntitiesAfter) {
          if (row.entity === entity || !entitiesBefore.has(row.entity)) continue;
          for (const [field, spec] of Object.entries(row.declaration.fields)) {
            if (spec.type.kind === "reference" && spec.type.entity === entity)
              sources.push({ entity: row.entity, field });
          }
        }
        const blocks: ShapeDeleteBlock[] = [];
        const seen = new Set<string>();
        for (const source of sources.sort(
          (left, right) =>
            left.entity.localeCompare(right.entity) || left.field.localeCompare(right.field),
        )) {
          if (seen.has(key(source.entity, source.field))) continue;
          seen.add(key(source.entity, source.field));
          // The assessment reads the database before the transition renames its tables.
          const table = engine.entityTableName(
            renamedEntitySource(transition.renames, source.entity) ?? source.entity,
          );
          const rows = await countRows(
            `select count(*) as "count" from ${table} where ${quoteIdentifier(source.field)} is not null`,
          );
          if (rows > 0)
            blocks.push(Object.freeze({ entity: source.entity, field: source.field, rows }));
        }
        return Object.freeze(blocks);
      };
      /** The rows each stamp leaves without a date (`catalog.countUnstamped`). */
      const countUnstamped = async (
        renames: readonly ShapeRename[],
        stamps: readonly ShapeStampV1[],
      ): Promise<readonly number[]> => {
        const names = namesBeforeRenames(renames);
        const counts: number[] = [];
        for (const stamp of stamps) {
          const conditions: string[] = [];
          const values: unknown[] = [];
          if (stamp.existing) conditions.push(`${names.column(stamp.entity, stamp.field)} is null`);
          if (stamp.when !== "create") {
            const value = typedValue(stamp.entity, stamp.when.field, stamp.when.value, 1);
            conditions.push(`${names.column(stamp.entity, stamp.when.field)} = ${value.sql}`);
            values.push(value.param);
          }
          counts.push(
            await countRows(
              `select count(*) as "count" from ${names.table(stamp.entity)}${
                conditions.length === 0 ? "" : ` where ${conditions.join(" and ")}`
              }`,
              values,
            ),
          );
        }
        return Object.freeze(counts);
      };
      /** Count each misfit's rows and omit the options the database rules out. */
      const assessMisfits = async (
        transition: ShapeTransition,
        misfits: readonly ShapeMisfit[],
      ): Promise<{
        readonly misfits: readonly AssessedShapeMisfit[];
        readonly selections: Readonly<Record<string, string>>;
      }> => {
        const selections: Record<string, string> = {};
        const checkOf = (kind: "not-null" | "unique", misfit: ShapeMisfit): ShapeRowCheck => {
          const check = transition.rowChecks.find(
            (candidate) =>
              candidate.check === kind &&
              candidate.entity === misfit.entity &&
              candidate.field === misfit.field,
          );
          if (check === undefined) throw shapeTransitionFault("row-check-target-mismatch");
          return check;
        };
        const assessed: AssessedShapeMisfit[] = [];
        // The database is as before the transition: read the names it renames.
        const names = namesBeforeRenames(transition.renames);
        for (const misfit of misfits) {
          // A removed entity has no binding in the target projection and is never renamed.
          const table =
            misfit.kind === "removed-data" && misfit.field === ""
              ? engine.entityTableName(misfit.entity)
              : names.table(misfit.entity);
          // A retained collision is the retained column itself, and a removed
          // field is no rename's target: neither is renamed.
          const column =
            misfit.kind === "retained-collision" || misfit.kind === "removed-data"
              ? quoteIdentifier(misfit.field)
              : names.column(misfit.entity, misfit.field);
          const base = { misfit: misfit.id, entity: misfit.entity, field: misfit.field };
          let rows: number;
          let deletes:
            | Extract<ShapeRowRuleStep, { readonly kind: "delete-rows" | "keep-one" }>
            | undefined;
          /** A required multiple enum's rows that `remove-value` would leave without a value. */
          let emptying = 0;
          const spec = projection.validators[misfit.entity]?.fields[misfit.field];
          switch (misfit.kind) {
            case "retained-collision":
              // Listed even without values: without its rule the activation refuses KST_RETAINED_FIELD_COLLISION.
              rows = await countRows(
                `select count(*) as "count" from ${table} where ${column} is not null`,
              );
              break;
            case "removed-data":
              // Storage without values is not asked: the cleanup owner drops it under "delete".
              rows = await countRows(
                misfit.field === ""
                  ? `select count(*) as "count" from ${table}`
                  : `select count(*) as "count" from ${table} where ${column} is not null`,
              );
              break;
            case "enum": {
              if (spec?.type.kind !== "enum-set") {
                rows = await countRows(
                  `select count(*) as "count" from ${table} where ${engine.textOf(column)} = $1`,
                  [misfit.value],
                );
                deletes = { kind: "delete-rows", ...base, where: "equals", value: misfit.value! };
                break;
              }
              const own = `karst_row.${column}`;
              const holding = engine.enumSet.holds(own, [misfit.value!]);
              rows = await countRows(
                `select count(*) as "count" from ${table} as karst_row where ${holding}`,
              );
              deletes = { kind: "delete-rows", ...base, where: "includes", value: misfit.value! };
              // A set holding no target value would empty, whatever the other removed values take.
              if (spec.optional !== true && rows > 0)
                emptying = await countRows(
                  `select count(*) as "count" from ${table} as karst_row
                    where ${holding} and not ${engine.enumSet.holds(own, spec.type.values)}`,
                );
              break;
            }
            case "not-null": {
              const check = checkOf("not-null", misfit);
              rows = await violatingRows(check, new Set(), names);
              deletes = { kind: "delete-rows", ...base, where: check.existing ? "null" : "all" };
              break;
            }
            case "unique": {
              const check = checkOf("unique", misfit);
              rows = await violatingRows(check, new Set(), names);
              deletes = {
                kind: "keep-one",
                ...base,
                existing: check.existing,
                ...(check.check === "unique" && check.default !== undefined
                  ? { default: check.default }
                  : {}),
              };
              break;
            }
          }
          if (rows === 0 && misfit.kind !== "retained-collision") continue;
          const selection = deletes === undefined ? undefined : deletedRows(deletes, names);
          const blockedBy =
            misfit.kind === "removed-data"
              ? misfit.field === ""
                ? await removedEntityBlocks(transition, misfit.entity)
                : []
              : selection === undefined
                ? []
                : await deleteBlocks(
                    misfit.entity,
                    selection,
                    transition.physicalBefore,
                    transition.renames,
                  );
          const deleted =
            selection === undefined
              ? 0
              : await countRows(
                  `select count(*) as "count" from (${selection.sql}) deleted`,
                  selection.params,
                );
          const unique =
            projection.validators[misfit.entity]?.fields[misfit.field]?.unique === true;
          const existing = misfit.kind === "not-null" ? checkOf("not-null", misfit).existing : true;
          const options: AssessedShapeMisfitOption[] = [];
          const duplicating: ShapeMisfitOption[] = [];
          for (const option of misfit.options) {
            if (option.action === "remove-value" && emptying > 0) continue;
            if (
              blockedBy.length > 0 &&
              (option.action === "delete-rows" ||
                option.action === "keep-one" ||
                option.action === "delete-removed")
            ) {
              continue;
            }
            if (unique && (option.action === "map-value" || option.action === "set-value")) {
              // A value written into a unique field must not duplicate itself or another row.
              if (rows > 1) {
                duplicating.push(option);
                continue;
              }
              const value =
                option.action === "map-value"
                  ? option.to
                  : "value" in option
                    ? option.value
                    : undefined;
              if (value !== undefined && existing) {
                const written = typedValue(misfit.entity, misfit.field, value, 1);
                const holding = await countRows(
                  `select count(*) as "count" from ${table} where ${column} = ${written.sql}`,
                  [written.param],
                );
                if (holding > 0) {
                  duplicating.push(option);
                  continue;
                }
              }
            }
            options.push(
              Object.freeze({ ...option, rows: option.action === "keep-one" ? deleted : rows }),
            );
          }
          // What the offered delete selects, so an answer given for this misfit id applies only to
          // the same selection: the rows a `keep-one` keeps, or which rows `delete-rows` takes.
          if (deletes !== undefined && options.some((option) => option.action === deletes.kind)) {
            const selection =
              deletes.kind === "keep-one"
                ? await keptRowsDigest(deletes, names)
                : `where:${deletes.where}`;
            if (selection !== undefined) selections[misfit.id] = selection;
          }
          assessed.push(
            Object.freeze({
              ...misfit,
              options: Object.freeze(options),
              rows,
              ...(blockedBy.length === 0 ? {} : { blockedBy }),
              ...(duplicating.length === 0 ? {} : { duplicating: Object.freeze(duplicating) }),
              ...(emptying === 0 ? {} : { emptying }),
            }),
          );
        }
        return Object.freeze({
          misfits: Object.freeze(assessed),
          selections: Object.freeze(selections),
        });
      };
      const cleanupDigest = (value: unknown): string =>
        `rc1_${bytesToHex(sha256(new TextEncoder().encode(JSON.stringify(value))))}`;
      const cleanupFor = (
        entity: string,
        rows: readonly RetainedFieldRecord[],
      ): ShapeColumnCleanupV1 => {
        const sorted = [...rows].sort((left, right) => left.field.localeCompare(right.field));
        return Object.freeze({
          revision: 1 as const,
          cleanupId: cleanupDigest({ entity, columns: sorted.map((row) => [row.field, row.lsn]) }),
          entity,
          scope: "columns" as const,
          columns: Object.freeze(
            sorted.map((row) => Object.freeze({ field: row.field, physical: row.field })),
          ),
        });
      };
      /** A retained entity's plan drops its table: every column it had, retained ones included. */
      const entityCleanupFor = (
        row: RetainedEntityRecord,
        fields: readonly RetainedFieldRecord[],
      ): ShapeColumnCleanupV1 => {
        const columns = [
          ...new Set([
            ...Object.keys(row.declaration.fields),
            ...fields.map((field) => field.field),
          ]),
        ].sort((left, right) => left.localeCompare(right));
        return Object.freeze({
          revision: 1 as const,
          cleanupId: cleanupDigest({
            entity: row.entity,
            scope: "entity",
            lsn: row.lsn,
            columns: [...fields]
              .sort((left, right) => left.field.localeCompare(right.field))
              .map((field) => [field.field, field.lsn]),
          }),
          entity: row.entity,
          scope: "entity" as const,
          columns: Object.freeze(columns.map((field) => Object.freeze({ field, physical: field }))),
        });
      };
      const retainedFieldsByEntity = (
        rows: readonly RetainedFieldRecord[],
      ): ReadonlyMap<string, readonly RetainedFieldRecord[]> => {
        const byEntity = new Map<string, RetainedFieldRecord[]>();
        for (const row of rows) {
          const fields = byEntity.get(row.entity) ?? [];
          fields.push(row);
          byEntity.set(row.entity, fields);
        }
        return byEntity;
      };
      /** One plan per retained entity, and one per declared entity with retained columns. */
      const listColumnCleanups = async (): Promise<readonly ShapeColumnCleanupV1[]> => {
        const retainedEntities = await readRetainedEntities();
        const names = new Set(retainedEntities.map((row) => row.entity));
        const byEntity = retainedFieldsByEntity(await readRetainedFields());
        // A retained entity's fields leave with its table, not as column cleanups.
        const plans = [
          ...[...byEntity]
            .filter(([entity]) => !names.has(entity))
            .map(([entity, rows]) => cleanupFor(entity, rows)),
          ...retainedEntities.map((row) => entityCleanupFor(row, byEntity.get(row.entity) ?? [])),
        ];
        return Object.freeze(plans.sort((left, right) => left.entity.localeCompare(right.entity)));
      };
      const cleanupRecord = async (cleanupId: string): Promise<ShapeColumnCleanupV1 | null> =>
        (await listColumnCleanups()).find((cleanup) => cleanup.cleanupId === cleanupId) ?? null;
      const cleanupEqual = (left: ShapeColumnCleanupV1, right: ShapeColumnCleanupV1): boolean =>
        JSON.stringify(left) ===
        JSON.stringify({
          revision: right.revision,
          cleanupId: right.cleanupId,
          entity: right.entity,
          scope: right.scope,
          columns: right.columns.map(({ field, physical }) => ({ field, physical })),
        });
      const cleanupCompleted = async (expected: ShapeColumnCleanupV1): Promise<boolean> => {
        if (expected.scope === "entity") {
          if ((await readRetainedEntities()).some((row) => row.entity === expected.entity))
            return false;
          return !(await engine.relationPresent(client, engine.entityTableName(expected.entity)));
        }
        const fields = new Set(expected.columns.map(({ field }) => field));
        if (
          (await readRetainedFields()).some(
            (row) => row.entity === expected.entity && fields.has(row.field),
          )
        )
          return false;
        const inventory = await readPhysicalBlobInventory(engine, client, [expected.entity]);
        const present = inventory.columns.get(expected.entity) ?? new Set<string>();
        return expected.columns.every(({ physical }) => !present.has(physical));
      };
      /**
       * Drop retained columns of one declared entity with their values. A
       * retained blob column is outside the guard; its refs stay attached until
       * the column goes, and objects no ref names any more are orphaned.
       */
      const dropRetainedColumns = async (
        entity: string,
        rows: readonly RetainedFieldRecord[],
      ): Promise<void> => {
        const blobFields = rows
          .filter((row) => row.declaration.type.kind === "blob")
          .map((row) => row.field);
        if (blobFields.length > 0 && (await storageLedgerPresent())) {
          await detachRemovedFieldRefs(shapeStorageTransaction(), entity, blobFields);
        }
        await engine.dropColumns(
          client,
          engine.entityTableName(entity),
          rows.map((row) => row.field),
        );
        await execute({ kind: "metadata" }, () =>
          database.delete(RETAINED_STORAGE.table).where(
            and(
              eq(RETAINED_STORAGE.columns.entity!, entity),
              inArray(
                RETAINED_STORAGE.columns.field!,
                rows.map((row) => row.field),
              ),
            ),
          ),
        );
        retainedCopy = undefined;
      };
      /**
       * Drop retained entity tables with their rows. An entity a
       * table outside the set references stays, and so does every entity that
       * then references it; the rest go together with their blob refs, their
       * retained registry rows and their shape history, so a later declaration
       * of the same name starts empty at ordinal 0. Returns the entities
       * dropped.
       */
      const dropRetainedEntities = async (
        candidates: readonly string[],
        retainedEntities: readonly RetainedEntityRecord[],
        retainedFields: readonly RetainedFieldRecord[],
      ): Promise<readonly string[]> => {
        const dropping = new Set(candidates);
        for (let changed = true; changed;) {
          changed = false;
          for (const entity of [...dropping]) {
            const tables = new Set([...dropping].map((name) => name.toLowerCase()));
            if (
              (await engine.referencingTables(client, entity)).some((table) => !tables.has(table))
            ) {
              dropping.delete(entity);
              changed = true;
            }
          }
        }
        const dropped = [...dropping].sort((left, right) => left.localeCompare(right));
        if (dropped.length === 0) return Object.freeze([]);
        const storage = await storageLedgerPresent();
        for (const entity of dropped) {
          const declaration = retainedEntities.find((row) => row.entity === entity)!.declaration;
          const blobFields = [
            ...Object.entries(declaration.fields)
              .filter(([, spec]) => spec.type.kind === "blob")
              .map(([field]) => field),
            ...retainedFields
              .filter((row) => row.entity === entity && row.declaration.type.kind === "blob")
              .map((row) => row.field),
          ];
          if (blobFields.length > 0 && storage) {
            await detachRemovedFieldRefs(shapeStorageTransaction(), entity, blobFields);
          }
          // The guard's triggers go with the table; its function would stay.
          await engine.dropBlobGuard(client, entity);
        }
        await engine.dropTables(
          client,
          dropped.map((entity) => engine.entityTableName(entity)),
        );
        await execute({ kind: "metadata" }, () =>
          database
            .delete(RETAINED_STORAGE.table)
            .where(inArray(RETAINED_STORAGE.columns.entity!, dropped)),
        );
        retainedCopy = undefined;
        await execute({ kind: "metadata" }, () =>
          database
            .delete(SHAPE_REGISTRY.table)
            .where(inArray(SHAPE_REGISTRY.columns.entity!, dropped)),
        );
        registryCopy = undefined;
        return Object.freeze(dropped);
      };
      const holdsRow = async (statement: string): Promise<boolean> => {
        const observed = await client.query(`select 1 as "present" where exists (${statement})`);
        return observed.rows.length > 1 ? malformedResult() : observed.rows.length === 1;
      };
      /**
       * The retained storage an after-drain drop removes: what a person confirmed (marked) and,
       * under `"delete"`, what holds no value. Fields of retained entities go with their table.
       */
      const removedCandidates = async (removedData: "retain" | "delete") => {
        const marks = await readDropMarks(engine, client);
        if (marks.size === 0 && removedData === "retain") return undefined;
        const retainedEntities = await readRetainedEntities();
        const retainedFields = await readRetainedFields();
        const names = new Set(retainedEntities.map((row) => row.entity));
        const entities: string[] = [];
        for (const row of retainedEntities) {
          if (
            marks.has(fieldKey(row.entity, "")) ||
            (removedData === "delete" &&
              !(await holdsRow(`select 1 from ${engine.entityTableName(row.entity)}`)))
          ) {
            entities.push(row.entity);
          }
        }
        const columns = new Map<string, RetainedFieldRecord[]>();
        for (const [entity, rows] of retainedFieldsByEntity(retainedFields)) {
          if (names.has(entity)) continue;
          for (const row of rows) {
            if (
              marks.has(fieldKey(entity, row.field)) ||
              (removedData === "delete" &&
                !(await holdsRow(
                  `select 1 from ${engine.entityTableName(entity)} where ${quoteIdentifier(row.field)} is not null`,
                )))
            )
              columns.set(entity, [...(columns.get(entity) ?? []), row]);
          }
        }
        return { marks, retainedEntities, retainedFields, entities, columns };
      };
      /** The entities a drop touches: its own and those its reference fields name, sorted. */
      const removedLockRoster = (
        candidates: NonNullable<Awaited<ReturnType<typeof removedCandidates>>>,
      ) => {
        const roster = new Set<string>([...candidates.entities, ...candidates.columns.keys()]);
        const name = (spec: EntityStatement["fields"][string]) => {
          if (spec.type.kind === "reference") roster.add(spec.type.entity);
        };
        for (const row of candidates.retainedEntities) {
          if (candidates.entities.includes(row.entity))
            Object.values(row.declaration.fields).forEach(name);
        }
        for (const row of candidates.retainedFields) {
          if (roster.has(row.entity)) name(row.declaration);
        }
        return [...roster].sort();
      };
      /**
       * After the predecessor drained: drop every retained column and entity a
       * person confirmed deleting, and under `removedData: "delete"` every one
       * that holds no value. Columns go first, so an entity only they referenced
       * goes in the same run; an entity other tables still reference stays and is
       * reported as kept. An unlocked read returns early when nothing qualifies;
       * otherwise the involved entities are locked and the read repeated.
       */
      const dropRemoved = async (
        removedData: "retain" | "delete",
      ): Promise<ShapeRemovedStorageDropV1> => {
        const none: ShapeRemovedStorageDropV1 = Object.freeze({
          entities: Object.freeze([]),
          columns: Object.freeze([]),
          kept: Object.freeze([]),
        });
        const unlocked = await removedCandidates(removedData);
        if (
          unlocked === undefined ||
          (unlocked.entities.length === 0 && unlocked.columns.size === 0)
        )
          return none;
        const roster = removedLockRoster(unlocked);
        await lockEntities(roster);
        const locked = await removedCandidates(removedData);
        if (locked === undefined) return none;
        // Storage that became a candidate after the unlocked read waits for the next run.
        const lockedEntities = new Set(roster);
        const entities = locked.entities.filter((entity) => lockedEntities.has(entity));
        const columns = [...locked.columns].filter(([entity]) => lockedEntities.has(entity));
        for (const [entity, rows] of columns) await dropRetainedColumns(entity, rows);
        const confirmed = new Set(
          entities.filter((entity) => locked.marks.has(fieldKey(entity, ""))),
        );
        const dropped = await dropRetainedEntities(
          entities,
          locked.retainedEntities,
          locked.retainedFields,
        );
        const kept: { entity: string; referencedBy: readonly string[] }[] = [];
        for (const entity of confirmed) {
          if (!dropped.includes(entity)) {
            kept.push(
              Object.freeze({
                entity,
                referencedBy: Object.freeze(
                  [...(await engine.referencingTables(client, entity))].sort(),
                ),
              }),
            );
          }
        }
        // A dropped retained table has no image journal name, so it fences every binding.
        if (dropped.length > 0) recordShapeChange("project");
        for (const [entity] of columns) recordEntityShapeChange(entity);
        return Object.freeze({
          entities: dropped,
          columns: Object.freeze(
            columns.flatMap(([entity, rows]) =>
              rows.map((row) => Object.freeze({ entity, field: row.field })),
            ),
          ),
          kept: Object.freeze(kept.sort((left, right) => left.entity.localeCompare(right.entity))),
        });
      };
      const pendingRemoved = async () =>
        Object.freeze(
          [...(await readDropMarks(engine, client))].sort().map((key) => {
            const [entity, field] = key.split("\u0000") as [string, string];
            return Object.freeze({ entity, field });
          }),
        );
      /** Insert the occurrence's row; the rows it returned, none when the occurrence has one. */
      const insertVersionActivation = async (
        input: ActivationInput,
        accepted: AcceptedProjectActivationSelectorV1,
      ): Promise<readonly Record<string, unknown>[]> => {
        const lsn = await engine.positionValue(client);
        const rows = await execute({ kind: "metadata" }, () =>
          database
            .insert(VERSION_ACTIVATIONS.table)
            .values({
              tenantId: input.tenantId,
              moduleId: input.moduleId,
              acceptedHead: accepted.head,
              acceptedRevisionId: accepted.acceptedRevisionId,
              acceptedRecordId: accepted.acceptedRecordId,
              buildInputs: input.buildInputs ?? null,
              rowRules: requireRowRules(input) ?? null,
              renames: requireRenames(input) ?? null,
              lsn,
            })
            .onConflictDoNothing({
              target: [
                VERSION_ACTIVATIONS.columns.tenantId!,
                VERSION_ACTIVATIONS.columns.acceptedRecordId!,
              ],
            })
            .returning({ acceptedRecordId: VERSION_ACTIVATIONS.columns.acceptedRecordId! }),
        );
        activationCopies.clear();
        const inserted = snapshotRows(rows);
        if (inserted.length === 1)
          exactReturnedKey(rows, "acceptedRecordId", accepted.acceptedRecordId);
        else if (inserted.length !== 0) return malformedResult();
        return inserted;
      };
      const activation = Object.freeze({
        lockTransition: (tenantId: string) => shapeBoundary(() => lockTransition(tenantId)),
        /**
         * `renames` are the activation's declared renames: a renamed entity's
         * registry history is its source's, which activation carries to it.
         */
        validateShapeOrdinals: (
          shapes: ActivationInput["shapes"],
          renames: readonly ShapeRename[] = [],
        ) =>
          shapeBoundary(() =>
            withProjectionEntityLocks(async () => {
              if ((await canonicalDatabaseKind()) === "empty") {
                if (shapes.some((shape) => shape.ordinal !== 0)) {
                  throw shapeOrdinalCorrespondenceFault("initial-shape-not-zero");
                }
                return;
              }
              const sorted = [...shapes].sort((left, right) =>
                left.entity.localeCompare(right.entity),
              );
              const registries = await readEntityRegistries(
                sorted.map((shape) => ({
                  entity: shape.entity,
                  renamedFrom: renamedEntitySource(renames, shape.entity),
                })),
              );
              const seen = new Set<string>();
              for (const shape of sorted) {
                if (seen.has(shape.entity)) {
                  throw shapeOrdinalCorrespondenceFault("duplicate-entity");
                }
                seen.add(shape.entity);
                const rows = registries.get(shape.entity)!;
                const exactOrdinals = [
                  ...new Set(
                    rows
                      .filter((row) => row.contentId === shape.contentId)
                      .map((row) => row.ordinal),
                  ),
                ];
                if (exactOrdinals.length > 1) {
                  throw shapeOrdinalCorrespondenceFault("ambiguous-content-identity");
                }
                if (exactOrdinals.length === 1) {
                  if (exactOrdinals[0] !== shape.ordinal) {
                    throw shapeOrdinalCorrespondenceFault("existing-content-changed-ordinal");
                  }
                } else {
                  const maximum = rows.reduce((value, row) => Math.max(value, row.ordinal), -1);
                  if (maximum >= 32_767 || shape.ordinal !== maximum + 1) {
                    throw shapeOrdinalCorrespondenceFault("new-content-not-next-ordinal");
                  }
                }
              }
            }),
          ),
        async recordVersionActivation(input: ActivationInput): Promise<void> {
          // The Karst schema, including the accepted-occurrence unique index,
          // is established when the database is opened. The advisory lock and
          // the read under it keep rows unique per accepted record (on the
          // activate path the lock is already held and both reads are one
          // copy); a schema changed out of band fails these statements with
          // KST_DATABASE_EXECUTION_FAILED.
          const accepted = requireAcceptedSelector(input);
          const expectedPrior = requireExpectedPriorActivation(input);
          const existing = await readExactAcceptedActivation(
            input.tenantId,
            accepted.acceptedRecordId,
          );
          if (existing !== null) {
            if (sameAcceptedActivation(existing, input, accepted)) return;
            throw conflictingVersionActivationSelector();
          }
          await activationWriteCheckpoint?.("insert-before");
          await lockActivation(input.tenantId);
          const raced = await readExactAcceptedActivation(
            input.tenantId,
            accepted.acceptedRecordId,
          );
          if (raced !== null) {
            await activationWriteCheckpoint?.("insert-conflict");
            if (sameAcceptedActivation(raced, input, accepted)) return;
            throw conflictingVersionActivationSelector();
          }
          const current = await readAcceptedActivation(input.tenantId);
          const priorMatches =
            current === null
              ? expectedPrior === undefined
              : expectedPrior !== undefined &&
                current.moduleId === expectedPrior.moduleId &&
                acceptedSelectorsEqual(current.acceptedSelector, expectedPrior.acceptedSelector);
          if (!priorMatches) {
            await activationWriteCheckpoint?.("insert-conflict");
            throw conflictingVersionActivationSelector();
          }
          if ((await insertVersionActivation(input, accepted)).length === 1) return;
          await activationWriteCheckpoint?.("insert-conflict");
          const conflicted = await readExactAcceptedActivation(
            input.tenantId,
            accepted.acceptedRecordId,
          );
          if (conflicted !== null && sameAcceptedActivation(conflicted, input, accepted)) return;
          if (conflicted !== null) throw conflictingVersionActivationSelector();
          return malformedResult();
        },
        async recordUnchangedSuccessorActivation(
          input: ActivationInput,
        ): Promise<"recorded" | "stale"> {
          const accepted = requireAcceptedSelector(input);
          const expectedPrior = requireExpectedPriorActivation(input);
          if (expectedPrior === undefined) return "stale";
          await activationWriteCheckpoint?.("insert-before");
          await lockActivation(input.tenantId);
          // The caller read the expected predecessor from this table, and Karst never drops it; a
          // table dropped out of band fails the read below with KST_DATABASE_EXECUTION_FAILED.
          versionActivationsPresent = true;
          const current = await readAcceptedActivation(input.tenantId);
          if (
            current === null ||
            current.moduleId !== expectedPrior.moduleId ||
            !acceptedSelectorsEqual(current.acceptedSelector, expectedPrior.acceptedSelector)
          ) {
            return "stale";
          }
          // No table changes shape, so this records no `shape` fact.
          if ((await insertVersionActivation(input, accepted)).length === 0) return "stale";
          return "recorded";
        },
        recordShapeRegistry,
        async applyCompatibleTransition(
          packet: CompatibleTransitionPacket,
          input: ActivationInput,
        ): Promise<void> {
          await shapeBoundary(() =>
            withProjectionEntityLocks(async () => {
              const createdControlPlane = await createEmptyControlPlane();
              const details = compatibleTransitionDetails(packet, projection);
              if (details === undefined) {
                throw physicalFault("execute", "vehicle-failure");
              }
              const accepted = requireAcceptedSelector(input);
              const rowRules = requireRowRules(input);
              // The packet's rule steps and dropped columns were derived from these rules.
              if (shapeRowRulesKey(details.rowRules) !== shapeRowRulesKey(rowRules)) {
                throw shapeTransitionFault("row-rules-transition-mismatch");
              }
              // The packet was derived from the retained registry; it must still hold.
              if (
                retainedIdentity(await readRetainedFields()) !==
                  retainedIdentity(details.retainedBefore) ||
                retainedEntityIdentity(await readRetainedEntities()) !==
                  retainedEntityIdentity(details.retainedEntitiesBefore)
              ) {
                throw shapeTransitionFault("retained-storage-changed");
              }
              // The packet's renames were derived from these renames.
              if (shapeRenamesKey(details.renames) !== shapeRenamesKey(requireRenames(input))) {
                throw shapeTransitionFault("renames-transition-mismatch");
              }
              // Renames first: tables, then, after the colliding
              // retained columns are dropped, columns. Everything after them uses
              // the target's names.
              await renameTables(details);
              // Confirmed rules next, over the rows as the person was shown them;
              // then default fills and the row checks of every target rule. A
              // rule that no longer leaves the rows valid refuses here, before DDL.
              const applied = await applyRowRuleSteps(
                details.rowRuleSteps,
                details.physicalBefore,
                () => renameColumns(details),
              );
              await applyRowChecks(
                details.rowChecks,
                new Set(applied.deferred.map((fill) => fieldKey(fill.entity, fill.field))),
              );
              // Defaults belong to the validator, not PostgreSQL DDL. Physically
              // new columns take their default here; existing columns took it in
              // the row checks only where the field became required.
              const addedDefaults: Array<{
                entity: string;
                binding: EntityTableBinding;
                values: Record<string, unknown>;
              }> = [];
              for (const declaration of declarations) {
                const defaults = Object.entries(declaration.fields).filter(
                  ([, field]) => field.default !== undefined,
                );
                if (defaults.length === 0) continue;
                const binding = requireEntityBinding(declaration.name);
                const existing = await engine.tableColumns(client, binding.table);
                const values: Record<string, unknown> = {};
                for (const [field] of defaults) {
                  const column = columnForLogicalName(binding, field);
                  if (column === undefined) throw physicalFault("execute", "vehicle-failure");
                  if (existing.has(column.name)) continue;
                  values[field] = defaultValue(declaration.name, field);
                }
                if (Object.keys(values).length > 0) {
                  addedDefaults.push({ entity: declaration.name, binding, values });
                }
              }
              for (const statement of details.ddl) {
                await executeSqlBatch(executor, statement);
              }
              // The packet's DDL owns the project tables, and only the tables it changes are
              // verified. Karst tables change only when this call created them; otherwise
              // opening established them.
              const changed = changedPhysicalTables(details);
              const physicalTables = engine
                .kitTables(details.physicalTarget)
                .filter((table) => changed(getTableName(table)));
              const verifiedTables = createdControlPlane
                ? [...karstTables, ...physicalTables]
                : physicalTables;
              if (verifiedTables.length > 0) {
                await engine.verifyTables(client, verifiedTables);
              }
              for (const { entity, binding, values } of addedDefaults) {
                await execute({ kind: "update", entity, values }, () =>
                  database.update(binding.table).set(values),
                );
              }
              // A set value fills every row of its new column, as a default does.
              for (const { change, entity, binding, values } of applied.deferred) {
                const rows = await execute({ kind: "update", entity, values }, () =>
                  database.update(binding.table).set(values).returning({ id: binding.id }),
                );
                change.ids = idsOf(snapshotRows(rows));
              }
              await writeRetainedStorage(
                details.retainedBefore,
                details.retainedAfter,
                details.retainedEntitiesBefore,
                details.retainedEntitiesAfter,
                applied.marked,
                details.renames,
              );
              if (rowRules !== undefined) {
                const changes = applied.changes.map(({ misfit, action, ids }) => ({
                  misfit,
                  action,
                  ids: [...ids].sort(),
                }));
                const lsn = await engine.positionValue(client);
                await execute({ kind: "metadata" }, () =>
                  database.insert(ROW_RULE_APPLICATIONS.table).values({
                    tenantId: input.tenantId,
                    acceptedRecordId: accepted.acceptedRecordId,
                    changes,
                    lsn,
                  }),
                );
              }
              recordShapeChange(transitionShapeTables(details, changed));
            }),
          );
        },
        currentTransactionIdentity: () =>
          engine.currentTransactionIdentity(strictSqlExecutor(executor)),
        async latestAcceptedActivation(
          tenantId: string,
          moduleId?: string,
        ): Promise<AcceptedVersionActivation | null> {
          return shapeBoundary(() => readAcceptedActivation(tenantId, moduleId));
        },
        async exactAcceptedActivation(
          tenantId: string,
          acceptedRecordId: string,
        ): Promise<AcceptedVersionActivation | null> {
          return shapeBoundary(() => readExactAcceptedActivation(tenantId, acceptedRecordId));
        },
      });
      const maintenance = Object.freeze({
        reconcileCanonicalProjection,
        establishKarstSchema: () => shapeBoundary(() => engine.establishKarstSchema(client)),
        convergeBlobGuards: () =>
          shapeBoundary(() =>
            withProjectionEntityLocks(async () =>
              engine.convergeBlobGuards(client, {
                declarations,
                registered: await registeredEntities(),
                tableOf: (entity) => {
                  const binding = Object.hasOwn(entities, entity) ? entities[entity] : undefined;
                  return binding === undefined ? entity.toLowerCase() : getTableName(binding.table);
                },
                retainedBlobFields: async () =>
                  new Set(
                    (await readRetainedFields())
                      .filter((row) => row.declaration.type.kind === "blob")
                      .map((row) => `${row.entity}\u0000${row.field}`),
                  ),
                lockEntities,
              }),
            ),
          ),
        canonicalDatabaseKind,
      });
      /**
       * The registry rows of a declared entity. With `renamedFrom`, the entity
       * is renamed from that one, and its rows count as the entity's: they are
       * the history activation carries to it.
       */
      const readEntityRegistries = async (
        requests: readonly ShapeEntityRegistryRequest[],
      ): Promise<ReadonlyMap<string, readonly ShapeEntityRegistryRecord[]>> => {
        const names = new Set<string>();
        for (const { entity, renamedFrom } of requests) {
          requireEntityBinding(entity);
          names.add(entity);
          if (renamedFrom !== undefined) names.add(renamedFrom);
        }
        const rows =
          names.size === 0
            ? []
            : catalogLocked()
              ? (await registryRows()).filter((row) => names.has(row.entity as string))
              : snapshotRows(
                  await execute({ kind: "metadata" }, () =>
                    database
                      .select({
                        entity: SHAPE_REGISTRY.columns.entity!,
                        ordinal: SHAPE_REGISTRY.columns.ordinal!,
                        contentId: SHAPE_REGISTRY.columns.contentId!,
                        lsn: SHAPE_REGISTRY.columns.lsn!,
                      })
                      .from(SHAPE_REGISTRY.table)
                      .where(inArray(SHAPE_REGISTRY.columns.entity!, [...names])),
                  ),
                );
        return new Map(
          requests.map(({ entity, renamedFrom }) => [
            entity,
            Object.freeze(
              rows
                .filter((row) => row.entity === entity || row.entity === renamedFrom)
                .map((row) => freezeEntityRegistryRecord({ ...row, entity }, engine)),
            ),
          ]),
        );
      };
      const readEntityRegistry = async (
        entity: string,
        renamedFrom?: string,
      ): Promise<readonly ShapeEntityRegistryRecord[]> =>
        (await readEntityRegistries([{ entity, renamedFrom }])).get(entity)!;
      const readCurrentShapeRoster = async (): Promise<readonly ShapeEntityRegistryRecord[]> =>
        currentShapeRoster(await registryRows(), await readRetainedEntities(), engine);
      const catalog = Object.freeze({
        readCurrentShapeRoster: () => shapeBoundary(() => readCurrentShapeRoster()),
        readEntityRegistry: (entity: string, renamedFrom?: string) =>
          shapeBoundary(() => readEntityRegistry(entity, renamedFrom)),
        readEntityRegistries: (requests: readonly ShapeEntityRegistryRequest[]) =>
          shapeBoundary(() => readEntityRegistries(requests)),
        readRetainedFields: () => shapeBoundary(() => readRetainedFields()),
        readRetainedEntities: () => shapeBoundary(() => readRetainedEntities()),
        assessMisfits: (transition: ShapeTransition, misfits: readonly ShapeMisfit[]) =>
          shapeBoundary(() => assessMisfits(transition, misfits)),
        countUnstamped: (renames: readonly ShapeRename[], stamps: readonly ShapeStampV1[]) =>
          shapeBoundary(() => countUnstamped(renames, stamps)),
      });
      const cleanup = Object.freeze({
        dropRemoved: (removedData: "retain" | "delete") =>
          shapeBoundary(() => dropRemoved(removedData)),
        pendingRemoved: () => shapeBoundary(() => pendingRemoved()),
        list: () => shapeBoundary(() => listColumnCleanups()),
        inspect: (cleanupId: string) => shapeBoundary(() => cleanupRecord(cleanupId)),
        completed: (expected: ShapeColumnCleanupV1) =>
          shapeBoundary(() => cleanupCompleted(expected)),
        complete: (expected: ShapeColumnCleanupV1, revalidate?: () => void) =>
          shapeBoundary(async () => {
            let current = await cleanupRecord(expected.cleanupId);
            if (current === null) {
              if (await cleanupCompleted(expected)) return "already-completed" as const;
              throw columnCleanupStale(expected.cleanupId);
            }
            if (!cleanupEqual(current, expected)) {
              throw columnCleanupStale(expected.cleanupId);
            }
            await lockEntities([current.entity]);
            await engine.lockTableExclusive(client, engine.entityTableName(current.entity));
            revalidate?.();
            current = await cleanupRecord(expected.cleanupId);
            if (current === null || !cleanupEqual(current, expected)) {
              throw columnCleanupStale(expected.cleanupId);
            }
            const entity = current.entity;
            const retainedFields = await readRetainedFields();
            if (current.scope === "entity") {
              const dropped = await dropRetainedEntities(
                [entity],
                await readRetainedEntities(),
                retainedFields,
              );
              if (dropped.length === 0) {
                throw entityCleanupReferenced(
                  expected.cleanupId,
                  entity,
                  await engine.referencingTables(client, entity),
                );
              }
              recordShapeChange("project");
            } else {
              const fields = new Set(current.columns.map(({ field }) => field));
              await dropRetainedColumns(
                entity,
                retainedFields.filter((row) => row.entity === entity && fields.has(row.field)),
              );
              recordEntityShapeChange(entity);
            }
            return "completed" as const;
          }),
      });
      return trackedSurface(executor, {
        changeJournal,
        maintenance,
        activation,
        catalog,
        cleanup,
      });
    },
  });
}

/**
 * Freeze one project binding for the sole application transaction assembler.
 * This source export is intentionally absent from the package barrel.
 */
interface ImageShapeState {
  /** Image entities whose current registry shape differs from the image's, or that are retained. */
  readonly superseded: ReadonlySet<string>;
  /** Image entities with at least one retained blob field. */
  readonly retainedBlobEntities: ReadonlySet<string>;
}

/** A binder without an image roster neither checks shapes nor knows retained fields. */
const NO_IMAGE_SHAPE_STATE: ImageShapeState = Object.freeze({
  superseded: new Set<string>(),
  retainedBlobEntities: new Set<string>(),
});

/**
 * Entity name to the shape content id of the image's declaration, as the
 * activation registry records it. A binder with this roster refuses writes to
 * an entity whose current shape differs (KST_SHAPE_CHANGED_DURING_WRITE).
 */
export type ImageShapeRoster = ReadonlyMap<string, string>;

export function createApplicationPhysicalDatabaseBinder(
  projection: ShapeProjection,
  moduleAuthority: Readonly<Record<string, string>>,
  imageShapes?: ImageShapeRoster,
): ModuleApplicationPhysicalDatabaseBinder;
export function createApplicationPhysicalDatabaseBinder(
  projection: ShapeProjection,
  moduleAuthority?: undefined,
  imageShapes?: ImageShapeRoster,
): ApplicationPhysicalDatabaseBinder;
export function createApplicationPhysicalDatabaseBinder(
  projection: ShapeProjection,
  moduleAuthority?: Readonly<Record<string, string>>,
  imageShapes?: ImageShapeRoster,
): ApplicationPhysicalDatabaseBinder {
  const shapes = imageShapes === undefined ? undefined : Object.freeze(new Map(imageShapes));
  const authority = exactArtifactAuthority(projection, moduleAuthority);
  prepareCanonicalBindings(projection);
  const packetAuthority =
    moduleAuthority === undefined
      ? undefined
      : mintModuleDatabaseAuthority(moduleAuthority, authority, projection);
  return Object.freeze({
    ...(packetAuthority === undefined ? {} : { moduleAuthority: packetAuthority }),
    async bind(session: DatabaseSession): Promise<ApplicationPhysicalDatabase> {
      let executor: ApplicationAssemblyDatabaseExecutor;
      try {
        executor = claimApplicationAssemblyDatabaseSession(session);
      } catch (error) {
        throw isExactPortRefusal(error)
          ? faultForPortRefusal(error)
          : physicalFault("session-scope", "session-refusal");
      }
      const { entities, constraints } = projectBindings(projection, engineOf(executor.provider));
      return bindProxy(
        executor,
        entities,
        constraints,
        executor,
        packetAuthority,
        undefined,
        shapes,
        projection,
      ) as Promise<ApplicationPhysicalDatabase>;
    },
  });
}

/**
 * Freeze one read-only snapshot binder over the same projection and packet
 * authority as the application assembler. Each snapshot bind claims the
 * generic session, not the application rollback-boundary assembly.
 */
export function createQuerySnapshotPhysicalDatabaseBinder(
  projection: ShapeProjection,
  moduleAuthority: ModuleDatabaseAuthority,
  imageShapes?: ImageShapeRoster,
): ModuleQuerySnapshotPhysicalDatabaseBinder;
export function createQuerySnapshotPhysicalDatabaseBinder(
  projection: ShapeProjection,
  moduleAuthority?: undefined,
  imageShapes?: ImageShapeRoster,
): QuerySnapshotPhysicalDatabaseBinder;
/**
 * `imageShapes` marks the binder as an image's, bound to its shape roster: a
 * select that names a table or column activation has since renamed or
 * dropped refuses KST_SHAPE_CHANGED_DURING_WRITE instead of a system fault.
 */
export function createQuerySnapshotPhysicalDatabaseBinder(
  projection: ShapeProjection,
  moduleAuthority?: ModuleDatabaseAuthority,
  imageShapes?: ImageShapeRoster,
): QuerySnapshotPhysicalDatabaseBinder {
  exactArtifactAuthority(projection);
  prepareCanonicalBindings(projection);
  async function claimPhysical(session: DatabaseSession): Promise<{
    readonly executor: ClaimedDatabaseSessionExecutor;
    readonly engine: PhysicalEngine;
    readonly constraints: Readonly<Record<string, ConstraintRosterRow>>;
    readonly entities: Readonly<Record<string, EntityTableBinding>>;
    readonly proxy: BoundDatabaseProxy;
    readonly physical: PhysicalDatabase;
  }> {
    let executor: ClaimedDatabaseSessionExecutor;
    try {
      executor = claimDatabaseSession(session);
    } catch (error) {
      throw isExactPortRefusal(error)
        ? faultForPortRefusal(error)
        : physicalFault("session-scope", "session-refusal");
    }
    const engine = engineOf(executor.provider);
    const { entities, constraints } = projectBindings(projection, engine);
    const proxy = await bindDatabaseProxy(executor, constraints, undefined, imageShapes);
    return {
      executor,
      engine,
      constraints,
      entities,
      proxy,
      physical: await bindProxy(executor, entities, constraints, undefined, undefined, proxy),
    };
  }
  return Object.freeze({
    ...(moduleAuthority === undefined ? {} : { moduleAuthority }),
    async bind(session: DatabaseSession): Promise<QuerySnapshotPhysicalDatabase> {
      const claimed = await claimPhysical(session);
      // Read once per snapshot, before its first collection statement: the snapshot's rows and its
      // shape registry are one point in time, and on Postgres the shared shape locks are then taken
      // before the session holds any table activation could wait on.
      let superseded: Promise<ReadonlySet<string>> | undefined;
      const supersededEntities =
        imageShapes === undefined
          ? undefined
          : () =>
              (superseded ??= readSupersededImageEntities(
                claimed.engine,
                strictSqlExecutor(claimed.executor),
                imageShapes,
              ));
      return trackedSurface(claimed.executor, {
        readChangeJournalHead: claimed.physical.readChangeJournalHead,
        scanChangeFacts: claimed.physical.scanChangeFacts,
        // `Storage.metadata` in a query reads in the query's own snapshot. A statement outside it
        // would wait behind this session on the one-session engines.
        lookupStorageObject: (hash: ContentHash) =>
          runStorageOperation(() =>
            selectObjectByHash(storageStatementClient(claimed.engine, claimed.executor), hash),
          ),
        lookupStorageRefs: (hash: ContentHash) =>
          runStorageOperation(() =>
            selectRefsByHash(storageStatementClient(claimed.engine, claimed.executor), hash),
          ),
        entityReadable: (entity: string, id: string, context: AccessContext) =>
          readEntityReadable(
            claimed.proxy,
            projection,
            claimed.entities,
            imageShapes === undefined ? {} : { imageRead: true },
            entity,
            id,
            context,
          ),
        readCollection: (method: SnapshotCollectionRead, options: unknown) =>
          readSnapshotCollection(
            claimed.executor,
            claimed.engine,
            claimed.constraints,
            projection,
            imageShapes,
            supersededEntities,
            method,
            options,
          ),
        async selectEntityRows(entity: string, ids: readonly string[]) {
          if (supersededEntities !== undefined && (await supersededEntities()).has(entity))
            throw imageShapeSuperseded(entity);
          const rows: PhysicalEntityRow[] = [];
          for (const id of ids) {
            const row = await claimed.physical.selectEntityById(entity, id);
            if (row !== undefined) rows.push(row);
          }
          return Object.freeze(rows);
        },
        async readInvocationCoverage(
          reader: InvocationCoverageReader,
          request: QueryCoverageRequestV1,
          ownersByToken?: ReadonlyMap<string, InvocationCorrelationOwner>,
        ): Promise<PhysicalInvocationCoverageRead> {
          if (encodeQueryCoverageRequest(request) === undefined) return { coverage: null };
          const digests = request.tokens.map(invocationCorrelationDigest);
          if (digests.some((digest) => digest === undefined)) return { coverage: null };
          if (request.tokens.length === 0) {
            return Object.freeze({
              coverage: Object.freeze({
                revision: 1,
                rosterRevision: request.rosterRevision,
                rows: Object.freeze([]),
              }),
            });
          }
          let result;
          try {
            result = await claimed.executor.execute({
              sql: `select correlation_digest as "digest",
                           correlation_owner as "owner",
                           correlation_user as "user",
                           correlation_request as "request",
                           "committedFence" as "committedFence",
                           "encodedResult" as "encodedResult"
                      from ${claimed.engine.controlTableName("invocation_journal")}
                     where correlation_digest in
                       (${claimed.engine.jsonTextList(1)})`,
              params: [JSON.stringify(digests)],
              result: "rows",
              rowMode: "object",
            });
          } catch (error) {
            if (isExactPortRefusal(error)) throw faultForPortRefusal(error);
            throw physicalFault("execute", "vehicle-failure");
          }
          if (result.kind !== "rows") return malformedResult();
          const stored = snapshotRows(result.rows);
          if (stored.length > request.tokens.length) return { coverage: null };
          const byDigest = new Map<string, PhysicalEntityRow>();
          for (const row of stored) {
            if (
              !storageRowHasKeys(row, [
                "digest",
                "owner",
                "user",
                "request",
                "committedFence",
                "encodedResult",
              ]) ||
              typeof row.digest !== "string" ||
              byDigest.has(row.digest)
            ) {
              return { coverage: null };
            }
            byDigest.set(row.digest, row);
          }
          const rows = request.tokens.map((token, index) => {
            const row = byDigest.get(digests[index]!);
            const tokenOwner = ownersByToken?.get(token) ?? reader;
            const expectedOwner = encodeInvocationCorrelationOwner(
              tokenOwner.sessionId,
              tokenOwner.incarnation,
            );
            if (
              row === undefined ||
              row.user !== reader.userId ||
              row.owner !== expectedOwner ||
              typeof row.request !== "string" ||
              decodeInvocationCorrelationRequest(row.request) === undefined
            ) {
              return { token, status: "unknown" as const };
            }
            if (row.committedFence === null && row.encodedResult === null) {
              return { token, status: "uncovered" as const };
            }
            if (
              typeof row.committedFence === "number" &&
              Number.isSafeInteger(row.committedFence) &&
              row.committedFence > 0 &&
              typeof row.encodedResult === "string" &&
              decodeOperationResult(row.encodedResult).ok
            ) {
              return {
                token,
                status: "covered" as const,
                committedFence: row.committedFence,
                encodedResult: row.encodedResult,
              };
            }
            return { token, status: "unknown" as const };
          });
          const assembled = {
            revision: 1 as const,
            rosterRevision: request.rosterRevision,
            rows,
          };
          const actual = new TextEncoder().encode(JSON.stringify(assembled)).byteLength;
          if (actual > INVOCATION_COVERAGE_MAX_BYTES) {
            return Object.freeze({
              coverage: null,
              coverageCapacity: Object.freeze({
                axis: "coverage-bytes" as const,
                actual,
                limit: INVOCATION_COVERAGE_MAX_BYTES,
              }),
            });
          }
          const checked = validateInvocationCoverage(request, assembled);
          return { coverage: checked.ok ? checked.coverage : null };
        },
        ...(moduleAuthority === undefined
          ? {}
          : {
              executeAuthorized: (packet: AuthorizedModulePacket) =>
                executeAuthorizedPacket(
                  claimed.executor,
                  moduleAuthority,
                  claimed.constraints,
                  packet,
                  "select-only",
                  undefined,
                  undefined,
                  undefined,
                  imageShapes,
                ),
            }),
      });
    },
    async initializeProjectChangeJournal(
      session: DatabaseSession,
    ): Promise<PhysicalChangeJournalHead> {
      const claimed = await claimPhysical(session);
      return claimed.physical.initializeChangeJournal(
        PROJECT_CHANGE_JOURNAL_ID,
        PROJECT_CHANGE_JOURNAL_INCARNATION,
      );
    },
  });
}
