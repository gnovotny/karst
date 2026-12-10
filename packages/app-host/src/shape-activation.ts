/**
 * Authoring/activation Kit boundary. Runtime and the serving bundle consume
 * only the non-forgeable transition packet.
 */
import { projectShapeOnce } from "./project-shape-once.js";
import type { EntityStatement } from "@karst/nf-core";
import type {
  AcceptedProjectActivationSelectorV1,
  ActivationInput,
  RetainedEntity,
  RetainedField,
  ShapeProjection,
  ShapeRowRule,
} from "@karst/db/shape";
import {
  identityCompatibleTransition,
  requireAcceptedSelector,
  requireExpectedPriorActivation,
  requireRenames,
  requireRowRules,
  shapePlanErrorMetadata,
  shapeRenamesKey,
  shapeRowRulesKey,
  type ShapeRename,
} from "@karst/db/shape";

import type { DatabasePort } from "./database-port.js";
import type { VersionActivationWriteCheckpoint } from "./physical-database.js";
import { compareShapeEntities } from "./physical-engine.js";
import {
  createShapeDatabaseTransactionBinding,
  type ProductionProjectShapeActivation,
  type ShapeActivationResult,
  type ShapeDatabaseTransactionBinding,
  type ShapeSuccessorContext,
} from "./shape-database.js";

export type { ProductionProjectShapeActivation, ShapeActivationResult };
export { assessProjectShapeMisfits } from "./shape-database.js";
export { assessProjectShapeRenames } from "./shape-database.js";
export {
  assessProjectShapeTransition,
  NO_SHAPE_TRANSITION_READ,
  type RealizedShapeStorageV1,
  type ShapeStampedV1,
  type ShapeTransitionAssessment,
} from "./shape-database.js";
/** The rename model, for callers without `@karst/db`. */
export {
  composeRestoreShapeRenames,
  ownShapeRenames,
  shapeRenameAnswerRefusal,
  shapeRenameDroppedWarning,
  shapeRenameRefusal,
  shapeRenamesKey,
} from "@karst/db/shape";
export type {
  DroppedShapeRename,
  ShapeRename,
  ShapeRenameAnswerWay,
  ShapeRenameOption,
  ShapeRenameQuestion,
  ShapeRenameResolution,
} from "@karst/db/shape";
/** The misfit model and rule validator, for callers without `@karst/db`. */
export {
  bindAssessedShapeRowRules,
  bindShapeRowRules,
  ownShapeRowRules,
  shapeMisfitId,
  shapeRowRuleRefusal,
  shapeRowRulesKey,
} from "@karst/db/shape";
export type {
  AssessedShapeMisfit,
  AssessedShapeMisfitOption,
  ShapeDeleteBlock,
  ShapeMisfit,
  ShapeMisfitKind,
  ShapeMisfitOption,
  ShapeRowRule,
  ShapeRowRuleRefusalReason,
  ShapeSetValueInput,
} from "@karst/db/shape";

/**
 * The refusals restore admission can decide from declarations alone: an entity
 * renamed in letter case only (KST_ENTITY_NAME_CASE_CHANGE) and a declared field changing type
 * (KST_FIELD_TYPE_CHANGE_UNSUPPORTED). Activation reaches both too. Row checks, retained-field
 * collisions and a rebound entity's changes need the database.
 */
export { assertDeclaredShapeTransition as assertShapeTransitionActivatable } from "@karst/db/shape";

let generationModule: Promise<typeof import("@karst/db/shape/generation")> | undefined;

/** Loaded once; a failed load is retried by the next caller. */
function loadGenerationModule(): Promise<typeof import("@karst/db/shape/generation")> {
  if (generationModule === undefined) {
    const loading = import("@karst/db/shape/generation");
    generationModule = loading;
    loading.catch(() => {
      if (generationModule === loading) generationModule = undefined;
    });
  }
  return generationModule;
}

/**
 * Load the shape planner for `port`'s engine, and with `kit` SQLite's Kit, which the first shape
 * transition otherwise loads. A failed warm changes nothing: that transition loads them again.
 */
export async function warmProductionShapePlanner(
  port: Pick<DatabasePort, "provider">,
  options: { readonly kit?: boolean } = {},
): Promise<void> {
  await (
    await loadGenerationModule()
  ).warmShapePlanner(port.provider === "sqlite" ? "sqlite" : "postgres", options);
}

function composeFault(reason: string, message: string): Error {
  return Object.assign(new Error(`KST_DATABASE_EXECUTION_FAILED: ${message}`), {
    ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
    fault: "system" as const,
    repair: Object.freeze({
      id: "report-system-fault" as const,
      params: Object.freeze({
        component: "shape-database" as const,
        phase: "compose" as const,
        reason,
      }),
    }),
  });
}

/**
 * Derive the transition from the accepted prior declarations and the retained
 * registry to the candidate projection, and render its Kit packet.
 */
export async function emitProductionShapeTransition(
  prior: readonly EntityStatement[],
  retained: readonly RetainedField[],
  retainedEntities: readonly RetainedEntity[],
  projection: ShapeProjection,
  rowRules: readonly ShapeRowRule[] = [],
  renames: readonly ShapeRename[] = [],
  port?: Pick<DatabasePort, "provider">,
): Promise<Awaited<ReturnType<typeof import("@karst/db/shape/generation").emitShapeTransition>>> {
  return (await loadGenerationModule()).emitShapeTransition(
    prior,
    retained,
    retainedEntities,
    projection,
    rowRules,
    renames,
    port?.provider === "sqlite" ? "sqlite" : "postgres",
  );
}

export async function resolveProductionPriorEntities(
  binding: ShapeDatabaseTransactionBinding,
  input: {
    readonly tenantId: string;
    readonly activeVersion: string;
    readonly readVersionEntities: (
      version: string,
    ) => Promise<readonly EntityStatement[] | undefined>;
  },
): Promise<readonly EntityStatement[]> {
  if ((await binding.canonicalDatabaseKind()) === "empty") return Object.freeze([]);
  const latest = await binding.latestAcceptedActivation(input.tenantId);
  if (latest === null) {
    throw composeFault(
      "authoritative-prior-version-unreadable",
      "realized database has no accepted prior version activation",
    );
  }
  const version = latest.moduleId === input.activeVersion ? input.activeVersion : latest.moduleId;
  const entities = await input.readVersionEntities(version);
  if (entities === undefined) {
    throw composeFault(
      "authoritative-prior-version-unreadable",
      `accepted prior version ${JSON.stringify(version)} has no readable entity declarations`,
    );
  }
  return Object.freeze([...entities]);
}

export interface ProductionProjectShapeLifecycle {
  readonly port: DatabasePort;
  readonly projection: ShapeProjection;
  readonly tenantId: string;
  readonly activeVersion: string;
  readonly readVersionEntities: (
    version: string,
  ) => Promise<readonly EntityStatement[] | undefined>;
  readonly priorEntities?: readonly EntityStatement[];
  readonly activationInput?: ActivationInput;
  /** Transition mechanics only. Selector authority is `activationInput`. */
  readonly activation?: { readonly transition: ProductionProjectShapeActivation["transition"] };
  /** Supervised progress at the exact version-activation insert arbitration boundary. */
  readonly activationWriteCheckpoint?: VersionActivationWriteCheckpoint;
  /**
   * Live successors run an unchanged-shape row write after their activation reply, as the short
   * transaction of `activateUnchangedSuccessor`.
   */
  readonly deferUnchangedActivation?: (write: () => Promise<ShapeActivationResult>) => void;
  /**
   * `readSuccessorContext` for this tenant and accepted record, which the caller started before
   * it had the candidate's projection (`startShapeSuccessorContext`). Read here otherwise.
   */
  readonly successorContext?: ShapeSuccessorContextRead;
  /**
   * The shape transaction's COMMIT waits for it (a live successor's `durable` line); a rejection
   * rolls the transaction back.
   */
  readonly commitAfter?: Promise<unknown>;
}

/** A started `readSuccessorContext` and the tenant and accepted record it reads for. */
export interface ShapeSuccessorContextRead {
  readonly tenantId: string;
  readonly acceptedRecordId: string;
  readonly context: Promise<ShapeSuccessorContext>;
}

/**
 * Start a successor's leading reads, one statement on a realized database. They read only Karst catalog rows,
 * so any projection's binding reads them; the caller passes the active one while it decodes and
 * admits the candidate. The returned read is handled, so an unused one rejects nothing.
 */
export function startShapeSuccessorContext(
  port: DatabasePort,
  projection: ShapeProjection,
  tenantId: string,
  acceptedRecordId: string,
): ShapeSuccessorContextRead {
  const context = createShapeDatabaseTransactionBinding(port, projection).readSuccessorContext(
    tenantId,
    acceptedRecordId,
  );
  context.catch(() => undefined);
  return Object.freeze({ tenantId, acceptedRecordId, context });
}

function missingActivationInput(message: string): Error {
  return composeFault("missing-successor-activation-input", message);
}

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

function requireLifecycleBoundActivationInput(
  lifecycle: Pick<ProductionProjectShapeLifecycle, "tenantId" | "activeVersion">,
  supplied: ActivationInput,
): ActivationInput {
  try {
    requireAcceptedSelector(supplied);
  } catch (error) {
    if (error instanceof TypeError) {
      throw missingActivationInput("active project version has an invalid accepted selector input");
    }
    throw error;
  }
  if (supplied.tenantId !== lifecycle.tenantId) {
    throw composeFault(
      "activation-tenant-mismatch",
      "activation input tenant does not match the process tenant",
    );
  }
  if (supplied.moduleId !== lifecycle.activeVersion) {
    throw composeFault(
      "activation-module-mismatch",
      "activation input module does not match the active version",
    );
  }
  return supplied;
}

function requiredActivationInput(
  input: ProductionProjectShapeLifecycle,
  message: string,
): ActivationInput {
  if (input.activationInput === undefined) throw missingActivationInput(message);
  return requireLifecycleBoundActivationInput(input, input.activationInput);
}

/** Require and bind the publisher input before process boot mutates or listens. */
export function requireProductionActivationInputForActive(
  tenantId: string,
  activeVersion: string,
  activationInput?: ActivationInput,
): ActivationInput {
  if (activationInput === undefined) {
    throw missingActivationInput("active project version is missing the accepted selector input");
  }
  return requireLifecycleBoundActivationInput({ tenantId, activeVersion }, activationInput);
}

/** Bind the accepted shape roster to the artifact selected for this boot. */
export function requireProductionActivationInputForArtifact(
  tenantId: string,
  activeVersion: string,
  activationInput: ActivationInput | undefined,
  entities: readonly EntityStatement[],
): ActivationInput {
  const supplied = requireProductionActivationInputForActive(
    tenantId,
    activeVersion,
    activationInput,
  );
  canonicalShapeRefsForCurrentProjection(supplied, projectShapeOnce(entities));
  return supplied;
}

function canonicalShapeRefsForCurrentProjection(
  input: ActivationInput,
  projection: ShapeProjection,
): readonly { readonly entity: string; readonly ordinal: number; readonly contentId: string }[] {
  const entities = Object.keys(projection.validators).sort();
  const shapes = [...input.shapes].sort(
    (left, right) =>
      compareShapeEntities(left, right) ||
      left.ordinal - right.ordinal ||
      left.contentId.localeCompare(right.contentId),
  );
  if (
    shapes.length !== entities.length ||
    shapes.some((shape, index) => shape.entity !== entities[index])
  ) {
    throw composeFault(
      "conflicting-version-activation-projection",
      "activation shape roster differs from the active artifact projection",
    );
  }
  return Object.freeze(shapes);
}

async function requireRealizedActivationCorrespondence(
  binding: Pick<
    ShapeDatabaseTransactionBinding,
    "exactAcceptedActivation" | "readCurrentShapeRoster"
  >,
  supplied: ActivationInput,
  canonicalShapes: readonly {
    readonly entity: string;
    readonly ordinal: number;
    readonly contentId: string;
  }[],
  requireCurrentProjection = true,
): Promise<boolean> {
  const accepted = requireAcceptedSelector(supplied);
  const existing = await binding.exactAcceptedActivation(
    supplied.tenantId,
    accepted.acceptedRecordId,
  );
  if (existing === null) return false;
  if (
    existing.moduleId !== supplied.moduleId ||
    !acceptedSelectorsEqual(existing.acceptedSelector, accepted)
  ) {
    throw composeFault(
      "conflicting-version-activation-selector",
      "version activation selector conflicts with the accepted row",
    );
  }
  // Row rules are part of the occurrence; a retry with other rules is no retry.
  if (shapeRowRulesKey(existing.rowRules) !== shapeRowRulesKey(requireRowRules(supplied))) {
    throw composeFault(
      "conflicting-version-activation-row-rules",
      "version activation row rules conflict with the accepted row",
    );
  }
  // So are renames: the same target under other renames is another transition.
  if (shapeRenamesKey(existing.renames) !== shapeRenamesKey(requireRenames(supplied))) {
    throw composeFault(
      "conflicting-version-activation-renames",
      "version activation renames conflict with the accepted row",
    );
  }
  if (requireCurrentProjection) {
    await requireCurrentProjectionCorrespondence(binding, canonicalShapes);
  }
  return true;
}

async function requireCurrentProjectionCorrespondence(
  binding: Pick<ShapeDatabaseTransactionBinding, "readCurrentShapeRoster">,
  canonicalShapes: readonly {
    readonly entity: string;
    readonly ordinal: number;
    readonly contentId: string;
  }[],
): Promise<void> {
  const current = await binding.readCurrentShapeRoster();
  const expected = [...canonicalShapes].sort(compareShapeEntities);
  if (
    current.length !== expected.length ||
    current.some((row, index) => {
      const shape = expected[index];
      return (
        shape === undefined ||
        row.entity !== shape.entity ||
        row.contentId !== shape.contentId ||
        row.ordinal !== shape.ordinal
      );
    })
  ) {
    throw composeFault(
      "conflicting-version-activation-projection",
      "version activation shape roster conflicts with the accepted rows",
    );
  }
}

/** Host-loss recovery may only reopen the browser's image on its existing database shapes. */
export async function requireCurrentProductionProjectShapes(input: {
  readonly port: DatabasePort;
  readonly entities: readonly EntityStatement[];
  readonly activationInput: ActivationInput;
}): Promise<void> {
  const projection = projectShapeOnce(input.entities);
  const binding = createShapeDatabaseTransactionBinding(input.port, projection);
  await requireCurrentProjectionCorrespondence(
    binding,
    canonicalShapeRefsForCurrentProjection(input.activationInput, projection),
  );
}

function requireExpectedPriorCorrespondence(
  latest: Awaited<ReturnType<ShapeDatabaseTransactionBinding["latestAcceptedActivation"]>>,
  supplied: ActivationInput,
): void {
  const expected = requireExpectedPriorActivation(supplied);
  const matches =
    latest === null
      ? expected === undefined
      : expected !== undefined &&
        latest.moduleId === expected.moduleId &&
        acceptedSelectorsEqual(latest.acceptedSelector, expected.acceptedSelector);
  if (!matches) {
    throw composeFault(
      "conflicting-version-activation-selector",
      "version activation predecessor conflicts with the accepted row",
    );
  }
}

/** Read-only same-version restart check run before process boot DDL or listen.
 *  A different realized module is a successor; the write lifecycle owns that transition. */
export async function preflightProductionProjectShapeActivation(input: {
  readonly port: DatabasePort;
  readonly tenantId: string;
  readonly activeVersion: string;
  readonly entities: readonly EntityStatement[];
  readonly activationInput?: ActivationInput;
}): Promise<void> {
  const supplied = requireProductionActivationInputForArtifact(
    input.tenantId,
    input.activeVersion,
    input.activationInput,
    input.entities,
  );
  const projection = projectShapeOnce(input.entities);
  const binding = createShapeDatabaseTransactionBinding(input.port, projection);
  if ((await binding.canonicalDatabaseKind()) === "empty") {
    if (supplied.viewMode === "historical") {
      throw composeFault(
        "historical-schema-unavailable",
        "historical view requires an already-realized database",
      );
    }
    return;
  }
  const latest = await binding.latestAcceptedActivation(input.tenantId);
  const exact = await requireRealizedActivationCorrespondence(
    binding,
    supplied,
    canonicalShapeRefsForCurrentProjection(supplied, projection),
  );
  if (supplied.viewMode === "historical") {
    if (!exact)
      throw composeFault(
        "historical-schema-incompatible",
        "historical view has no exact realized activation",
      );
    return;
  }
  if (exact) return;
  requireExpectedPriorCorrespondence(latest, supplied);
}

function bindSuppliedActivationInputs(input: ProductionProjectShapeLifecycle): void {
  if (input.activation !== undefined && Object.hasOwn(input.activation, "input")) {
    throw composeFault(
      "parallel-activation-selector",
      "projectShapeActivation cannot carry a selector",
    );
  }
  if (input.activationInput !== undefined) {
    requireLifecycleBoundActivationInput(input, input.activationInput);
  }
}

/**
 * Process-boot selector source. Only the publisher-supplied
 * `ProductionHostConfig.projectShapeActivationInput` is authority. ACTIVE,
 * READY, catalog, environment fragments, module bytes, provider adapters, and
 * `projectShapeActivation.input` never mint or reconstruct accepted-history ids.
 */
export function sourceProductionActivationInput(sources: {
  readonly activationInput?: ActivationInput;
}): ActivationInput | undefined {
  return sources.activationInput;
}

/** Transition mechanics must not carry a second accepted selector. */
export function refuseParallelProductionActivationSelector(activation: unknown): void {
  if (
    activation !== undefined &&
    activation !== null &&
    typeof activation === "object" &&
    Object.hasOwn(activation, "input")
  ) {
    throw composeFault(
      "parallel-activation-selector",
      "projectShapeActivation cannot carry a selector",
    );
  }
}

/**
 * Production owner: empty databases require `ActivationInput.acceptedSelector`
 * and realize catalog, project tables, accepted version/shape rows, and blob
 * guards in one activate transaction via the Kit empty-to-target packet.
 * Realized catalogs with zero version activations either complete that first
 * activation with exact catalog verification or refuse without mutation.
 * Realized databases with an accepted prior derive one synchronous transition
 * from the prior declarations and the retained registry (fields and entities)
 * to the candidate, and activate it. The current roster holds declared
 * entities only, so it must equal the prior declarations. An identical-schema successor module is not a restart no-op: it
 * requires bound `ActivationInput` and records its own unique
 * accepted-occurrence row. A successor occurrence that reuses the current
 * module also requires the exact prior declarations because module lookup
 * cannot distinguish the two occurrences. An exact accepted selector whose
 * projection is already selected is a no-op. Missing authority refuses
 * instead of serving the old physical form.
 */
export async function runProductionProjectShapeLifecycle(
  input: ProductionProjectShapeLifecycle,
): Promise<ShapeActivationResult | undefined> {
  bindSuppliedActivationInputs(input);
  const supplied = requiredActivationInput(
    input,
    "active project version is missing the accepted selector input",
  );
  const canonicalShapes = canonicalShapeRefsForCurrentProjection(supplied, input.projection);
  const binding = createShapeDatabaseTransactionBinding(
    input.port,
    input.projection,
    undefined,
    input.activationWriteCheckpoint,
  );
  if (supplied.viewMode === "historical") {
    if ((await binding.canonicalDatabaseKind()) === "empty") {
      throw composeFault(
        "historical-schema-unavailable",
        "historical view requires an already-realized database",
      );
    }
    const exact = await requireRealizedActivationCorrespondence(binding, supplied, canonicalShapes);
    if (!exact)
      throw composeFault(
        "historical-schema-incompatible",
        "historical view has no exact realized activation",
      );
    return undefined;
  }
  // One statement reads what the realized successor path needs before it writes.
  const acceptedRecordId = requireAcceptedSelector(supplied).acceptedRecordId;
  const started = input.successorContext;
  const context =
    started !== undefined &&
    started.tenantId === input.tenantId &&
    started.acceptedRecordId === acceptedRecordId
      ? await started.context
      : await binding.readSuccessorContext(input.tenantId, acceptedRecordId);
  const rowRules = requireRowRules(supplied) ?? [];
  const renames = requireRenames(supplied) ?? [];
  if (context.kind === "empty") {
    requireExpectedPriorCorrespondence(null, supplied);
    if (input.activation !== undefined) {
      return binding.activate(supplied, input.activation.transition, input.commitAfter);
    }
    // Renames on a first realization name nothing: derivation refuses them (KST_SHAPE_RENAMES_INVALID).
    const generated = await emitProductionShapeTransition(
      [],
      [],
      [],
      input.projection,
      rowRules,
      renames,
      input.port,
    );
    return binding.activate(
      supplied,
      { kind: "compatible", packet: generated.packet },
      input.commitAfter,
    );
  }

  if (context.latest === null) {
    requireExpectedPriorCorrespondence(null, supplied);
    return binding.activate(
      supplied,
      {
        kind: "compatible",
        packet: identityCompatibleTransition(input.projection, rowRules),
      },
      input.commitAfter,
    );
  }

  const { latest } = context;
  // Acceptance rows are immutable history, not the current application
  // selection. An already-accepted selector is a no-op only when the current
  // registry has its exact projection; undo, redo and restore accept new
  // occurrences instead of reselecting old ones.
  const exact = await requireRealizedActivationCorrespondence(
    {
      exactAcceptedActivation: async () => context.exact,
      readCurrentShapeRoster: async () => context.roster,
    },
    supplied,
    canonicalShapes,
  );
  if (exact) {
    await binding.convergeBlobGuards();
    return undefined;
  }
  requireExpectedPriorCorrespondence(latest, supplied);
  const expectedPrior = requireExpectedPriorActivation(supplied);
  let prior: readonly EntityStatement[];
  if (input.priorEntities !== undefined) {
    prior = input.priorEntities;
  } else if (latest.moduleId === input.activeVersion) {
    throw composeFault(
      "authoritative-prior-version-unreadable",
      "same-module successor has no exact prior entity declarations",
    );
  } else {
    prior = await resolveProductionPriorEntities(binding, {
      tenantId: input.tenantId,
      activeVersion: input.activeVersion,
      readVersionEntities: input.readVersionEntities,
    });
  }
  const priorProjection = projectShapeOnce(prior);
  const currentRoster = context.roster;
  const priorEntities = Object.keys(priorProjection.validators).sort();
  const priorShapes =
    expectedPrior?.shapes === undefined
      ? undefined
      : [...expectedPrior.shapes].sort(compareShapeEntities);
  if (
    (latest.moduleId === input.activeVersion && priorShapes === undefined) ||
    currentRoster.length !== priorEntities.length ||
    currentRoster.some((shape, index) => shape.entity !== priorEntities[index]) ||
    (priorShapes !== undefined &&
      (currentRoster.length !== priorShapes.length ||
        currentRoster.some((shape, index) => {
          const priorShape = priorShapes[index];
          return (
            priorShape === undefined ||
            shape.entity !== priorShape.entity ||
            shape.ordinal !== priorShape.ordinal ||
            shape.contentId !== priorShape.contentId
          );
        })))
  ) {
    throw composeFault(
      "authoritative-prior-version-unreadable",
      "accepted prior declarations do not match the complete current shape selection",
    );
  }
  const generated = await emitProductionShapeTransition(
    prior,
    context.retained,
    context.retainedEntities,
    input.projection,
    rowRules,
    renames,
    input.port,
  );
  const transition = { kind: "compatible" as const, packet: generated.packet };
  if (!generated.transition.changed && input.deferUnchangedActivation !== undefined) {
    const roster = context.roster;
    input.deferUnchangedActivation(() =>
      binding.activateUnchangedSuccessor(supplied, transition, { roster }),
    );
    return undefined;
  }
  return binding.activate(supplied, transition, input.commitAfter);
}
