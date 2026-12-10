import type { EntityStatement } from "@karst/nf-core";
import type {
  AcceptedProjectActivationSelectorV1,
  ActivationInput,
  AssessedShapeMisfit,
  CompatibleTransitionPacket,
  ShapeProjection,
  ShapeRename,
  ShapeRenameOption,
  ShapeRenameResolution,
  SubstrateTxn,
} from "@karst/db/shape";
import { workEnd, workStart, workTimed } from "@karst/crypto/work";
import {
  deriveShapeTransition,
  listShapeMisfits,
  projectShape,
  requireAcceptedSelector,
  requireExpectedPriorActivation,
  requireRenames,
  requireRowRules,
  resolveShapeRenames,
  compatibleTransitionDetails,
  shapePlanErrorMetadata,
} from "@karst/db/shape";
import { detachAndOrphanRemovedFieldRefs } from "./storage/index.js";

import {
  readDatabaseVehicleFailure,
  type DatabasePort,
  type DatabaseSession,
} from "./database-port.js";
import { compareShapeEntities, physicalFault } from "./physical-engine.js";
import {
  createShapePhysicalDatabaseBinder,
  readSuccessorCatalog,
  renamedEntitySource,
  transitionLeavesShapeUnchanged,
  type AcceptedVersionActivation,
  type ProjectChangeWakeHint,
  type RetainedEntityRecord,
  type RetainedFieldRecord,
  type ShapeColumnCleanupV1,
  type ShapeEntityRegistryRecord,
  type ShapePhysicalDatabase,
  type ShapeRemovedStorageDropV1,
  type ShapeStampV1,
  type VersionActivationWriteCheckpoint,
} from "./physical-database.js";

export type { ShapeColumnCleanupV1, ShapeStampV1 };

/** One Kit-rendered transition: row checks, DDL and the retained registry after it. */
export interface ShapeActivationTransition {
  readonly kind: "compatible";
  readonly packet: CompatibleTransitionPacket;
}

export interface ShapeActivationResult {
  readonly transaction: SubstrateTxn;
  readonly physicalBlobFields: ReadonlyMap<string, readonly string[]>;
}

export interface ShapeActivationIdentityRef {
  readonly entity: string;
  readonly contentId: string;
}

export type ResolvedShapeActivationRef = ActivationInput["shapes"][number];

type ShapeDatabaseFaultReason =
  | "conflicting-version-activation-projection"
  | "authoritative-prior-version-unreadable"
  | "shape-ordinal-unresolvable";

function shapeDatabaseFault(reason: ShapeDatabaseFaultReason, detail: string = reason): Error {
  return Object.assign(new Error(`KST_DATABASE_EXECUTION_FAILED: shape database ${detail}`), {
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

/**
 * A transaction that may rewrite tables. Every engine accepts it, and only SQLite reads the option.
 * With foreign keys off there, only the check before the commit can report one: a plan that leaves a
 * reference naming no row. That is a system fault, because row rules and row checks find those first.
 */
async function shapePlanTransaction<T>(
  port: DatabasePort,
  callback: (session: DatabaseSession) => Promise<T>,
): Promise<T> {
  try {
    return await port.transaction(callback, { foreignKeys: "checked-at-commit" });
  } catch (error) {
    const failure = readDatabaseVehicleFailure(error);
    if (failure?.kind === "foreign-key-constraint" && failure.provider === "sqlite") {
      throw physicalFault("execute", "unresolved-constraint");
    }
    throw error;
  }
}

/** A transition that changes no table's shape keeps foreign keys on and pays for no check. */
function transitionRewritesTables(
  packet: CompatibleTransitionPacket,
  projection: ShapeProjection,
): boolean {
  const details = compatibleTransitionDetails(packet, projection);
  return (
    details !== undefined &&
    details.ddl.length +
      details.tableRenameDdl.length +
      details.columnRenameDdl.length +
      details.droppedRetained.length >
      0
  );
}

function newestRegistryRow(
  rows: readonly ShapeEntityRegistryRecord[],
): ShapeEntityRegistryRecord | undefined {
  return [...rows].sort(
    (left, right) => right.lsn.localeCompare(left.lsn) || right.ordinal - left.ordinal,
  )[0];
}

function shapeRosterMatches(
  current: readonly ShapeEntityRegistryRecord[],
  expected: ActivationInput["shapes"],
): boolean {
  const sorted = [...expected].sort(compareShapeEntities);
  return (
    current.length === sorted.length &&
    current.every((row, index) => {
      const shape = sorted[index];
      return (
        shape !== undefined &&
        row.entity === shape.entity &&
        row.ordinal === shape.ordinal &&
        row.contentId === shape.contentId
      );
    })
  );
}

function issueWakeHint(
  wake: ProjectChangeWakeHint | undefined,
  cursor: Awaited<ReturnType<ShapePhysicalDatabase["changeJournal"]["appendRecordedChangeFacts"]>>,
): void {
  if (cursor === undefined) return;
  try {
    wake?.(cursor);
  } catch {
    // The durable journal is authoritative; wake delivery is deliberately lossy.
  }
}

export interface ShapeDatabaseTransactionBinding {
  /** Empty-database realization. This surface has no change-journal writer. */
  readonly bootstrap: () => Promise<ReadonlyMap<string, readonly string[]>>;
  /**
   * Establish the Karst-owned schema once per opened database port: one
   * marker read when it matches, otherwise converge, verify and mark.
   */
  readonly establishKarstSchema: () => Promise<void>;
  /** Cold-start repair over an already-activated physical projection. */
  readonly convergeBlobGuards: () => Promise<ReadonlyMap<string, readonly string[]>>;
  /** Empty catalog vs any Karst shape table or public relation. */
  readonly canonicalDatabaseKind: () => Promise<"empty" | "realized">;
  /** Newest accepted serving activation for this tenant, or the named module. */
  readonly latestAcceptedActivation: (
    tenantId: string,
    moduleId?: string,
  ) => Promise<AcceptedVersionActivation | null>;
  /** Exact accepted occurrence, independently of reusable module identity. */
  readonly exactAcceptedActivation: (
    tenantId: string,
    acceptedRecordId: string,
  ) => Promise<AcceptedVersionActivation | null>;
  /** Newest registry row of every declared entity, not merely the candidate's subset. */
  readonly readCurrentShapeRoster: () => Promise<readonly ShapeEntityRegistryRecord[]>;
  /**
   * A successor's leading reads: the newest accepted activation and, when there is one, the exact
   * accepted occurrence, the current roster and the retained fields and entities, as one statement
   * (`readSuccessorCatalog`). When that statement fails, as on a database without the Karst tables,
   * they run one by one in one transaction after the database kind: an empty database, or one
   * without an accepted activation, returns before the later reads.
   */
  readonly readSuccessorContext: (
    tenantId: string,
    acceptedRecordId: string,
  ) => Promise<ShapeSuccessorContext>;
  /**
   * One version/shape/row-check/DDL/retained-registry/guard transaction. With `commitAfter`, its
   * COMMIT waits for that promise, and a rejection rolls the transaction back with its error.
   */
  readonly activate: (
    input: ActivationInput,
    transition: ShapeActivationTransition,
    commitAfter?: Promise<unknown>,
  ) => Promise<ShapeActivationResult>;
  /**
   * A live successor's activation when `transition` changes nothing physical and the input's
   * shapes are `current.roster`, the roster read with its expected predecessor: one transaction
   * that writes the version row, its change fact and the WAL position, under the activation lock
   * and only while the latest row is the expected predecessor. It verifies no table and converges
   * no blob guard: only an activation with DDL, or a boot whose selector has no row yet, verifies
   * the project tables, and a restart on a recorded selector checks only the Karst schema marker
   * and blob guards. Anything else, a latest row that moved, or a row this occurrence already has,
   * takes `activate`. `physicalBlobFields` is empty.
   */
  readonly activateUnchangedSuccessor: (
    input: ActivationInput,
    transition: ShapeActivationTransition,
    current: Readonly<{ roster: readonly ShapeEntityRegistryRecord[] }>,
  ) => Promise<ShapeActivationResult>;
  readonly readRetainedFields: () => Promise<readonly RetainedFieldRecord[]>;
}

export interface ShapeDatabaseCleanupBinding {
  /**
   * Drop removed storage once the predecessor drained: what a
   * person confirmed deleting and, under `"delete"`, what holds no value.
   */
  readonly dropRemoved: (removedData: "retain" | "delete") => Promise<ShapeRemovedStorageDropV1>;
  /** The removed storage a person confirmed deleting that is not dropped yet. */
  readonly pendingRemoved: () => Promise<
    readonly Readonly<{ readonly entity: string; readonly field: string }>[]
  >;
  readonly list: () => Promise<readonly ShapeColumnCleanupV1[]>;
  readonly inspect: (cleanupId: string) => Promise<ShapeColumnCleanupV1 | null>;
  /** True when no expected column is retained or physically present. */
  readonly completed: (expected: ShapeColumnCleanupV1) => Promise<boolean>;
  readonly cleanup: (
    expected: ShapeColumnCleanupV1,
    revalidate?: () => void,
  ) => Promise<"completed" | "already-completed">;
}

/** Human-confirmed physical cleanup seam. Lifecycle fencing remains the host's responsibility. */
export function createShapeDatabaseCleanupBinding(
  port: DatabasePort,
  projection: ShapeProjection,
  wake?: ProjectChangeWakeHint,
): ShapeDatabaseCleanupBinding {
  const binder = createShapePhysicalDatabaseBinder(projection, detachAndOrphanRemovedFieldRefs);
  return Object.freeze({
    dropRemoved: async (removedData: "retain" | "delete") => {
      let committedCursor: Awaited<
        ReturnType<ShapePhysicalDatabase["changeJournal"]["appendRecordedChangeFacts"]>
      >;
      const result = await shapePlanTransaction(port, async (session) => {
        const physical = await binder.bind(session);
        const dropped = await physical.cleanup.dropRemoved(removedData);
        committedCursor = await physical.changeJournal.appendRecordedChangeFacts();
        return dropped;
      });
      issueWakeHint(wake, committedCursor);
      return result;
    },
    pendingRemoved: () =>
      port.readSnapshot(async (session) => (await binder.bind(session)).cleanup.pendingRemoved()),
    list: () => port.transaction(async (session) => (await binder.bind(session)).cleanup.list()),
    inspect: (cleanupId: string) =>
      port.transaction(async (session) => (await binder.bind(session)).cleanup.inspect(cleanupId)),
    completed: (expected: ShapeColumnCleanupV1) =>
      port.transaction(async (session) => (await binder.bind(session)).cleanup.completed(expected)),
    cleanup: async (expected: ShapeColumnCleanupV1, revalidate?: () => void) => {
      let committedCursor: Awaited<
        ReturnType<ShapePhysicalDatabase["changeJournal"]["appendRecordedChangeFacts"]>
      >;
      const result = await shapePlanTransaction(port, async (session) => {
        const physical = await binder.bind(session);
        const completed = await physical.cleanup.complete(expected, revalidate);
        committedCursor = await physical.changeJournal.appendRecordedChangeFacts();
        return completed;
      });
      issueWakeHint(wake, committedCursor);
      return result;
    },
  });
}

/** Narrow project-service adapter: callers provide accepted artifact declarations, not ShapeProjection. */
export function createProjectServiceShapeDatabaseCleanupBinding(
  port: DatabasePort,
  entities: readonly EntityStatement[],
  wake?: ProjectChangeWakeHint,
): ShapeDatabaseCleanupBinding {
  return createShapeDatabaseCleanupBinding(
    port,
    workTimed("server-host.project-shape", () => projectShape(entities)),
    wake,
  );
}

/**
 * The misfits of the transition to the `target` declarations,
 * counted in one read-only snapshot of the project database. The prior
 * declarations are the ones activation derives from: those of the tenant's
 * latest accepted activation, read through `readVersionEntities`. Misfits no
 * row violates are dropped; a retained-field collision is listed even without
 * values, since activation refuses it (KST_RETAINED_FIELD_COLLISION) without a
 * `delete-retained-column` rule. Each option carries the rows it would change
 * or delete. A delete option that a reference from a declared or retained
 * entity would block is omitted and `blockedBy` names those references, and a
 * value option that would duplicate a value of a unique field is omitted. A
 * database with no accepted activation has no misfits. `renames` are the
 * transition's declared renames: misfits name the target's
 * entities and fields, counted in the columns the renames rename.
 * Declaration-only refusals (KST_FIELD_TYPE_CHANGE_UNSUPPORTED, KST_ENTITY_NAME_CASE_CHANGE) and invalid renames
 * (KST_SHAPE_RENAMES_INVALID) throw as at activation; unreadable prior declarations refuse
 * KST_DATABASE_EXECUTION_FAILED `authoritative-prior-version-unreadable`.
 */
export async function assessProjectShapeMisfits(input: {
  readonly port: DatabasePort;
  readonly tenantId: string;
  readonly readVersionEntities: ReadVersionEntities;
  readonly target: readonly EntityStatement[];
  /**
   * `data.database.removedData`: only `"delete"` asks about removed data, so only
   * then are `removed-data` misfits counted and listed. Default `"retain"`.
   */
  readonly removedData?: "retain" | "delete";
  readonly renames?: readonly ShapeRename[];
  readonly signal?: AbortSignal;
}): Promise<readonly AssessedShapeMisfit[]> {
  const projection = workTimed("server-host.project-shape", () => projectShape(input.target));
  const binder = createShapePhysicalDatabaseBinder(projection, detachAndOrphanRemovedFieldRefs);
  return input.port.readSnapshot(async (session) => {
    const physical = await binder.bind(session);
    const from = await readShapeTransitionPrior(
      physical,
      input.tenantId,
      input.readVersionEntities,
    );
    if (from === null) return Object.freeze([]);
    return (
      await countShapeMisfits(
        physical,
        from,
        Object.values(projection.validators),
        input.renames,
        input.removedData,
      )
    ).misfits;
  }, input.signal);
}

/** The declarations of `version`, the accepted occurrence `selector` names. */
type ReadVersionEntities = (
  version: string,
  selector: AcceptedProjectActivationSelectorV1,
) => Promise<readonly EntityStatement[] | undefined>;

/** What a transition from the realized database is derived from. */
interface ShapeTransitionPrior {
  readonly prior: readonly EntityStatement[];
  readonly retained: readonly RetainedFieldRecord[];
  readonly retainedEntities: readonly RetainedEntityRecord[];
  /** The record of the latest accepted activation `prior` is read from. */
  readonly acceptedRecordId: string;
}

/**
 * What a transition read found realized: the latest accepted activation it read against and the
 * entities whose tables retained storage holds.
 */
export interface RealizedShapeStorageV1 {
  readonly acceptedRecordId: string;
  readonly retainedEntities: readonly string[];
}

/**
 * The declarations of the tenant's latest accepted activation and the retained registry, read in
 * one snapshot. An empty database, or a realized one without an accepted activation, is `null`:
 * activating it is a first realization or an identity transition, which has no misfits and asks
 * nothing.
 */
async function readShapeTransitionPrior(
  physical: ShapePhysicalDatabase,
  tenantId: string,
  readVersionEntities: ReadVersionEntities,
): Promise<ShapeTransitionPrior | null> {
  if ((await physical.maintenance.canonicalDatabaseKind()) === "empty") return null;
  const latest = await physical.activation.latestAcceptedActivation(tenantId);
  if (latest === null) return null;
  const prior = await readVersionEntities(latest.moduleId, latest.acceptedSelector);
  if (prior === undefined) {
    throw shapeDatabaseFault(
      "authoritative-prior-version-unreadable",
      `accepted prior version ${JSON.stringify(latest.moduleId)} has no readable entity declarations`,
    );
  }
  return {
    prior,
    retained: await physical.catalog.readRetainedFields(),
    retainedEntities: await physical.catalog.readRetainedEntities(),
    acceptedRecordId: latest.acceptedSelector.acceptedRecordId,
  };
}

/** The misfits of the transition from `from` to `target` under `renames`, counted in `physical`. */
function countShapeMisfits(
  physical: ShapePhysicalDatabase,
  from: ShapeTransitionPrior,
  target: readonly EntityStatement[],
  renames: readonly ShapeRename[] | undefined,
  removedData: "retain" | "delete" | undefined,
): ReturnType<ShapePhysicalDatabase["catalog"]["assessMisfits"]> {
  const transition = deriveShapeTransition({
    ...from,
    target,
    dropRetained: "all",
    ...(renames === undefined ? {} : { renames }),
  });
  const misfits = listShapeMisfits(transition, target);
  return physical.catalog.assessMisfits(
    transition,
    removedData === "delete" ? misfits : misfits.filter((misfit) => misfit.kind !== "removed-data"),
  );
}

/**
 * An admission's read of the realized database: its rename questions and its misfits. Beside a
 * misfit offering `keep-one` or `delete-rows`, `selections` holds what that delete selects (a
 * digest of the rows `keep-one` keeps, read in the same snapshot, or the `where` of `delete-rows`),
 * so an answer given earlier applies only to the same selection.
 */
export interface ShapeTransitionAssessment {
  readonly renaming: ShapeRenameResolution;
  readonly misfits: readonly AssessedShapeMisfit[];
  readonly selections?: Readonly<Record<string, string>>;
  /**
   * Each date field whose stamp rule the transition adds and the existing rows it leaves
   * without a date (`rows`, more than 0), by entity and field: a rule fills no existing row.
   */
  readonly stamped?: readonly ShapeStampedV1[];
}

/** A stamp rule a transition adds (`ShapeStampV1`) and the rows it leaves without a date. */
export interface ShapeStampedV1 extends ShapeStampV1 {
  readonly rows: number;
}

/**
 * The stamp rules the transition from `prior` to `target` under `renames` adds, on entities
 * `prior` declares: a date field that is new or held no rule or another one. A conditional rule
 * over a field `prior` did not declare matches no existing row and is left out. By entity, then
 * field.
 */
function addedStamps(
  prior: readonly EntityStatement[],
  target: readonly EntityStatement[],
  renames: readonly ShapeRename[],
): readonly ShapeStampV1[] {
  const priorOf = new Map(prior.map((entity) => [entity.name, entity]));
  const stamps: ShapeStampV1[] = [];
  for (const entity of target) {
    const before = priorOf.get(renamedEntitySource(renames, entity.name) ?? entity.name);
    if (before === undefined) continue;
    const source = (field: string) =>
      renames.find(
        (rename) => rename.kind === "field" && rename.entity === entity.name && rename.to === field,
      )?.from ?? field;
    for (const [field, spec] of Object.entries(entity.fields)) {
      const when = spec.stampWhen;
      if (when === undefined) continue;
      const was = before.fields[source(field)];
      if (was !== undefined && JSON.stringify(was.stampWhen) === JSON.stringify(when)) continue;
      if (when !== "create" && before.fields[source(when.field)] === undefined) continue;
      stamps.push(Object.freeze({ entity: entity.name, field, when, existing: was !== undefined }));
    }
  }
  return stamps.sort(
    (left, right) =>
      compareShapeEntities(left, right) ||
      (left.field < right.field ? -1 : left.field > right.field ? 1 : 0),
  );
}

/** The read of a database that holds no values to carry: no rename and no misfit. */
export const NO_SHAPE_TRANSITION_READ: ShapeTransitionAssessment = Object.freeze({
  renaming: Object.freeze({
    renames: Object.freeze([]),
    questions: Object.freeze([]),
    answered: Object.freeze({}),
    dropped: Object.freeze([]),
  }),
  misfits: Object.freeze([]),
});

/**
 * The rename questions, as {@link assessProjectShapeRenames} settles them, and the misfits under
 * the settled renames, as {@link assessProjectShapeMisfits} counts them, in one read-only
 * snapshot. While a question is open no misfit is counted: its columns depend on the answer.
 * `countMisfits: false` counts none. `observeRealized` receives what the read found realized,
 * unless the database holds no accepted activation.
 */
export async function assessProjectShapeTransition(input: {
  readonly port: DatabasePort;
  readonly tenantId: string;
  readonly readVersionEntities: ReadVersionEntities;
  readonly target: readonly EntityStatement[];
  readonly declared?: readonly ShapeRename[];
  readonly composed?: readonly ShapeRename[];
  readonly answers?: Readonly<Record<string, ShapeRenameOption>>;
  readonly removedData?: "retain" | "delete";
  readonly countMisfits?: boolean;
  readonly observeRealized?: (realized: RealizedShapeStorageV1) => void;
  readonly signal?: AbortSignal;
}): Promise<ShapeTransitionAssessment> {
  const projection = workTimed("server-host.project-shape", () => projectShape(input.target));
  const binder = createShapePhysicalDatabaseBinder(projection, detachAndOrphanRemovedFieldRefs);
  return input.port.readSnapshot(async (session) => {
    const physical = await binder.bind(session);
    const from = await readShapeTransitionPrior(
      physical,
      input.tenantId,
      input.readVersionEntities,
    );
    if (from === null) return NO_SHAPE_TRANSITION_READ;
    input.observeRealized?.(
      Object.freeze({
        acceptedRecordId: from.acceptedRecordId,
        retainedEntities: Object.freeze(from.retainedEntities.map((row) => row.entity)),
      }),
    );
    const target = Object.values(projection.validators);
    const renaming = resolveShapeRenames({
      ...from,
      target,
      ...(input.declared === undefined ? {} : { declared: input.declared }),
      ...(input.composed === undefined ? {} : { composed: input.composed }),
      ...(input.answers === undefined ? {} : { answers: input.answers }),
    });
    if (input.countMisfits === false || renaming.questions.length > 0)
      return Object.freeze({ renaming, misfits: NO_SHAPE_TRANSITION_READ.misfits });
    const { misfits, selections } = await countShapeMisfits(
      physical,
      from,
      target,
      renaming.renames,
      input.removedData,
    );
    const stamps = addedStamps(from.prior, target, renaming.renames);
    const counts =
      stamps.length === 0 ? [] : await physical.catalog.countUnstamped(renaming.renames, stamps);
    const stamped = stamps.flatMap((stamp, index) =>
      counts[index]! > 0 ? [Object.freeze({ ...stamp, rows: counts[index]! })] : [],
    );
    return Object.freeze({
      renaming,
      misfits,
      ...(Object.keys(selections).length === 0 ? {} : { selections }),
      ...(stamped.length === 0 ? {} : { stamped: Object.freeze(stamped) }),
    });
  }, input.signal);
}

/**
 * The rename questions of the transition to the `target` declarations,
 * settled by `declared`, `composed` and `answers` as
 * `resolveShapeRenames` settles them, against the prior declarations and the
 * retained registry of one read-only snapshot. The prior declarations are
 * those of the tenant's latest accepted activation, as for
 * {@link assessProjectShapeMisfits}. A database with no accepted activation
 * holds no values to carry: it asks nothing and takes no rename, so an
 * activation that is a first realization is not handed renames it would
 * refuse. Declared renames that do not fit refuse KST_SHAPE_RENAMES_INVALID; answers that
 * cannot be taken refuse KST_RENAME_ANSWERS_INVALID.
 */
export async function assessProjectShapeRenames(input: {
  readonly port: DatabasePort;
  readonly tenantId: string;
  readonly readVersionEntities: ReadVersionEntities;
  readonly target: readonly EntityStatement[];
  readonly declared?: readonly ShapeRename[];
  readonly composed?: readonly ShapeRename[];
  readonly answers?: Readonly<Record<string, ShapeRenameOption>>;
  readonly signal?: AbortSignal;
}): Promise<ShapeRenameResolution> {
  return (await assessProjectShapeTransition({ ...input, countMisfits: false })).renaming;
}

/** Resolve publication shape identities to their durable per-entity smallint ordinals. */
export async function resolveProjectServiceShapeActivationRefs(
  port: DatabasePort,
  entities: readonly EntityStatement[],
  refs: readonly ShapeActivationIdentityRef[],
  /** The activation's declared renames: a renamed entity continues its source's ordinals. */
  renames?: readonly ShapeRename[],
): Promise<readonly ResolvedShapeActivationRef[]> {
  const projection = workTimed("server-host.project-shape", () => projectShape(entities));
  const expectedEntities = Object.keys(projection.validators).sort();
  const sorted = [...refs].sort(compareShapeEntities);
  if (
    sorted.length !== expectedEntities.length ||
    sorted.some(
      (ref, index) => ref.entity !== expectedEntities[index] || ref.contentId.length === 0,
    )
  ) {
    throw shapeDatabaseFault(
      "shape-ordinal-unresolvable",
      "activation identity roster differs from its entity declarations",
    );
  }
  const binder = createShapePhysicalDatabaseBinder(projection, detachAndOrphanRemovedFieldRefs);
  return port.transaction(async (session) => {
    const physical = await binder.bind(session);
    const empty = (await physical.maintenance.canonicalDatabaseKind()) === "empty";
    // Every entity's registry rows in one statement.
    const registries = empty
      ? undefined
      : await physical.catalog.readEntityRegistries(
          sorted.map((ref) => ({
            entity: ref.entity,
            renamedFrom: renamedEntitySource(renames, ref.entity),
          })),
        );
    const resolved: ResolvedShapeActivationRef[] = [];
    for (const ref of sorted) {
      const rows: readonly ShapeEntityRegistryRecord[] =
        registries?.get(ref.entity) ?? Object.freeze([]);
      const exactOrdinals = [
        ...new Set(rows.filter((row) => row.contentId === ref.contentId).map((row) => row.ordinal)),
      ];
      if (exactOrdinals.length > 1) {
        throw shapeDatabaseFault(
          "shape-ordinal-unresolvable",
          `${JSON.stringify(ref.entity)} content ${JSON.stringify(ref.contentId)} has ambiguous ordinals`,
        );
      }
      const maximum = rows.reduce((value, row) => Math.max(value, row.ordinal), -1);
      if (exactOrdinals.length === 0 && maximum >= 32_767) {
        throw shapeDatabaseFault(
          "shape-ordinal-unresolvable",
          `${JSON.stringify(ref.entity)} exhausted shape ordinals`,
        );
      }
      resolved.push(
        Object.freeze({
          ...ref,
          ordinal: exactOrdinals[0] ?? maximum + 1,
        }),
      );
    }
    return Object.freeze(resolved);
  });
}

function requireActivationTransition(
  transition: ShapeActivationTransition,
): ShapeActivationTransition {
  if (typeof transition !== "object" || transition === null || transition.kind !== "compatible") {
    throw Object.assign(
      new Error(
        "KST_DATABASE_EXECUTION_FAILED: physical database activation received no admitted transition",
      ),
      {
        ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
        repair: Object.freeze({
          id: "report-system-fault" as const,
          params: Object.freeze({
            component: "shape-database",
            phase: "activate",
            reason: "unadmitted-transition",
          }),
        }),
      },
    );
  }
  return transition;
}

/**
 * Ports whose database had its Karst-owned schema established in this
 * process. The marker carries the same fact across processes; this set makes
 * activations on an already-opened port do no schema work at all.
 */
const ESTABLISHED_KARST_SCHEMA_PORTS = new WeakSet<DatabasePort>();

/** What `readSuccessorContext` read, ending at the first early return. */
export type ShapeSuccessorContext =
  | Readonly<{ kind: "empty" }>
  | Readonly<{ kind: "realized"; latest: null }>
  | Readonly<{
      kind: "realized";
      latest: AcceptedVersionActivation;
      exact: AcceptedVersionActivation | null;
      roster: readonly ShapeEntityRegistryRecord[];
      retained: readonly RetainedFieldRecord[];
      retainedEntities: readonly RetainedEntityRecord[];
    }>;

/**
 * Own the shape transaction boundaries over one exact canonical target. The
 * callback-scoped session is claimed and consumed entirely below this seam.
 */
export function createShapeDatabaseTransactionBinding(
  port: DatabasePort,
  projection: ShapeProjection,
  wake?: ProjectChangeWakeHint,
  activationWriteCheckpoint?: VersionActivationWriteCheckpoint,
): ShapeDatabaseTransactionBinding {
  const binder = createShapePhysicalDatabaseBinder(
    projection,
    detachAndOrphanRemovedFieldRefs,
    activationWriteCheckpoint,
  );
  const establishKarstSchema = async (): Promise<void> => {
    if (ESTABLISHED_KARST_SCHEMA_PORTS.has(port)) return;
    const established = await port.transaction(async (session) =>
      (await binder.bind(session)).maintenance.establishKarstSchema(),
    );
    if (established) ESTABLISHED_KARST_SCHEMA_PORTS.add(port);
  };
  const activate = async (
    input: ActivationInput,
    transition: ShapeActivationTransition,
    commitAfter?: Promise<unknown>,
  ): Promise<ShapeActivationResult> => {
    requireAcceptedSelector(input);
    const admittedTransition = requireActivationTransition(transition);
    await establishKarstSchema();
    let committedCursor: Awaited<
      ReturnType<ShapePhysicalDatabase["changeJournal"]["appendRecordedChangeFacts"]>
    >;
    const runActivation = async (session: DatabaseSession): Promise<ShapeActivationResult> => {
      const physical = await binder.bind(session, ESTABLISHED_KARST_SCHEMA_PORTS.has(port));
      // Entity locks, then the activation lock (after the registered entity names, which make the
      // roster): every catalog read below is under both, so each runs once.
      await physical.activation.lockTransition(input.tenantId);
      const hadAcceptedGeneration =
        (await physical.activation.latestAcceptedActivation(input.tenantId)) !== null;
      const exact = await physical.activation.exactAcceptedActivation(
        input.tenantId,
        input.acceptedSelector.acceptedRecordId,
      );
      if (exact !== null) {
        if (!shapeRosterMatches(await physical.catalog.readCurrentShapeRoster(), input.shapes)) {
          throw shapeDatabaseFault("conflicting-version-activation-projection");
        }
        await physical.activation.recordVersionActivation(input);
        const transaction = await physical.activation.currentTransactionIdentity();
        if (hadAcceptedGeneration) {
          committedCursor = await physical.changeJournal.appendRecordedChangeFacts();
        }
        return Object.freeze({
          transaction,
          physicalBlobFields: Object.freeze(new Map<string, readonly string[]>()),
        });
      }
      // A realized database already owns the activation catalog. Arbitrate a
      // successor's unique version row before the transition. The
      // surrounding transaction still rolls a new row back if any later
      // transition step refuses.
      const expectedPrior = requireExpectedPriorActivation(input);
      if (
        expectedPrior?.shapes !== undefined &&
        !shapeRosterMatches(await physical.catalog.readCurrentShapeRoster(), expectedPrior.shapes)
      ) {
        throw shapeDatabaseFault("authoritative-prior-version-unreadable");
      }
      await physical.activation.validateShapeOrdinals(input.shapes, requireRenames(input));
      // Module reuse alone cannot prove a retry. Only an exact current
      // projection is metadata-only; otherwise this occurrence owns the
      // ordinary transition below, which retains or rebinds entities the
      // two rosters do not share. The roster is the transaction's copy, so
      // the module's row is read only when the projection matches; without
      // an accepted generation there is no row and maybe no registry table.
      if (
        hadAcceptedGeneration &&
        shapeRosterMatches(await physical.catalog.readCurrentShapeRoster(), input.shapes) &&
        (await physical.activation.latestAcceptedActivation(input.tenantId, input.moduleId)) !==
          null
      ) {
        await physical.activation.recordVersionActivation(input);
        return Object.freeze({
          transaction: await physical.activation.currentTransactionIdentity(),
          physicalBlobFields: Object.freeze(new Map<string, readonly string[]>()),
        });
      }
      if (hadAcceptedGeneration) {
        await physical.activation.recordVersionActivation(input);
      }
      await physical.activation.applyCompatibleTransition(admittedTransition.packet, input);
      const physicalBlobFields = await physical.maintenance.convergeBlobGuards();
      if (!hadAcceptedGeneration) {
        await physical.activation.recordVersionActivation(input);
      }
      // Every entity's registry rows in one read.
      const registries = await physical.catalog.readEntityRegistries(
        [...new Set(input.shapes.map((shape) => shape.entity))].map((entity) => ({ entity })),
      );
      const priorRegistryRows = new Map<string, ShapeEntityRegistryRecord | undefined>(
        [...registries].map(([entity, rows]) => [entity, newestRegistryRow(rows)]),
      );
      for (const shape of input.shapes) {
        const prior = priorRegistryRows.get(shape.entity);
        if (prior?.ordinal === shape.ordinal && prior.contentId === shape.contentId) continue;
        await physical.activation.recordShapeRegistry(shape);
      }
      // The transition retained every entity the target does not declare, so
      // the declared roster is now exactly the target's. A packet derived from
      // another realized state leaves an extra entity declared; it refuses and
      // the transaction rolls back.
      if (!shapeRosterMatches(await physical.catalog.readCurrentShapeRoster(), input.shapes)) {
        throw shapeDatabaseFault("conflicting-version-activation-projection");
      }
      const transaction = await physical.activation.currentTransactionIdentity();
      const activationResult = Object.freeze({ transaction, physicalBlobFields });
      if (hadAcceptedGeneration) {
        committedCursor = await physical.changeJournal.appendRecordedChangeFacts();
      }
      return activationResult;
    };
    // Every statement runs before `commitAfter` settles; only the COMMIT waits for it.
    const runGated = async (session: DatabaseSession): Promise<ShapeActivationResult> => {
      const activated = await runActivation(session);
      if (commitAfter !== undefined) {
        const waited = workStart();
        await commitAfter;
        workEnd("server-host.shape-commit.durable-wait", waited);
      }
      return activated;
    };
    const result = transitionRewritesTables(admittedTransition.packet, projection)
      ? await shapePlanTransaction(port, runGated)
      : await port.transaction(runGated);
    issueWakeHint(wake, committedCursor);
    return result;
  };
  return Object.freeze({
    bootstrap: async () => {
      const installed = await port.transaction(async (session) => {
        const physical = await binder.bind(session);
        await physical.maintenance.reconcileCanonicalProjection();
        return physical.maintenance.convergeBlobGuards();
      });
      // Reconciliation created, verified and marked the Karst schema.
      ESTABLISHED_KARST_SCHEMA_PORTS.add(port);
      return installed;
    },

    establishKarstSchema,

    convergeBlobGuards: async () => {
      await establishKarstSchema();
      return port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.maintenance.convergeBlobGuards();
      });
    },

    canonicalDatabaseKind: () =>
      port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.maintenance.canonicalDatabaseKind();
      }),

    latestAcceptedActivation: (tenantId: string, moduleId?: string) =>
      port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.activation.latestAcceptedActivation(tenantId, moduleId);
      }),

    exactAcceptedActivation: (tenantId: string, acceptedRecordId: string) =>
      port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.activation.exactAcceptedActivation(tenantId, acceptedRecordId);
      }),

    readCurrentShapeRoster: () =>
      port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.catalog.readCurrentShapeRoster();
      }),

    readSuccessorContext: async (tenantId: string, acceptedRecordId: string) => {
      const catalog = await readSuccessorCatalog(port, tenantId, acceptedRecordId);
      if (catalog !== undefined) return Object.freeze({ kind: "realized" as const, ...catalog });
      return port.transaction(async (session): Promise<ShapeSuccessorContext> => {
        const physical = await binder.bind(session);
        if ((await physical.maintenance.canonicalDatabaseKind()) === "empty")
          return Object.freeze({ kind: "empty" as const });
        const latest = await physical.activation.latestAcceptedActivation(tenantId);
        if (latest === null) return Object.freeze({ kind: "realized" as const, latest });
        const exact = await physical.activation.exactAcceptedActivation(tenantId, acceptedRecordId);
        const roster = await physical.catalog.readCurrentShapeRoster();
        const retained = await physical.catalog.readRetainedFields();
        const retainedEntities = await physical.catalog.readRetainedEntities();
        return Object.freeze({
          kind: "realized" as const,
          latest,
          exact,
          roster,
          retained,
          retainedEntities,
        });
      });
    },

    activate,

    activateUnchangedSuccessor: async (
      input: ActivationInput,
      transition: ShapeActivationTransition,
      current: Readonly<{ roster: readonly ShapeEntityRegistryRecord[] }>,
    ) => {
      requireAcceptedSelector(input);
      const admittedTransition = requireActivationTransition(transition);
      const expectedPrior = requireExpectedPriorActivation(input);
      if (
        expectedPrior === undefined ||
        requireRowRules(input) !== undefined ||
        (requireRenames(input) ?? []).length > 0 ||
        !shapeRosterMatches(current.roster, input.shapes) ||
        !transitionLeavesShapeUnchanged(admittedTransition.packet, projection)
      ) {
        return activate(input, transition);
      }
      await establishKarstSchema();
      let committedCursor: Awaited<
        ReturnType<ShapePhysicalDatabase["changeJournal"]["appendRecordedChangeFacts"]>
      >;
      const recorded = await port.transaction(
        async (session): Promise<ShapeActivationResult | undefined> => {
          const physical = await binder.bind(session);
          if ((await physical.activation.recordUnchangedSuccessorActivation(input)) === "stale")
            return undefined;
          const transaction = await physical.activation.currentTransactionIdentity();
          committedCursor = await physical.changeJournal.appendRecordedChangeFacts();
          return Object.freeze({
            transaction,
            physicalBlobFields: Object.freeze(new Map<string, readonly string[]>()),
          });
        },
      );
      // A moved latest row or an existing row of this occurrence wrote nothing: the full
      // transaction decides it as it decides any successor.
      if (recorded === undefined) return activate(input, transition);
      issueWakeHint(wake, committedCursor);
      return recorded;
    },

    readRetainedFields: () =>
      port.transaction(async (session) => {
        const physical = await binder.bind(session);
        return physical.catalog.readRetainedFields();
      }),
  });
}

export interface ProductionProjectShapeActivation {
  readonly input: ActivationInput;
  readonly transition: ShapeActivationTransition;
}

/**
 * Test helper: empty databases bootstrap the bound projection with no change
 * fact. Production first realization uses `runProductionProjectShapeLifecycle`
 * so catalog creation, accepted version/shape rows, and guard convergence are
 * one activate transaction. Realized databases never create missing successor
 * tables here; new entities and columns enter only through an admitted
 * activate transaction.
 */
export async function startProductionProjectShape(
  port: DatabasePort,
  projection: ShapeProjection,
  activation?: ProductionProjectShapeActivation,
): Promise<ShapeActivationResult | undefined> {
  const binding = createShapeDatabaseTransactionBinding(port, projection);
  if ((await binding.canonicalDatabaseKind()) === "empty") {
    await binding.bootstrap();
  } else if (activation === undefined) {
    await binding.convergeBlobGuards();
  }
  if (activation === undefined) return undefined;
  return binding.activate(activation.input, activation.transition);
}
