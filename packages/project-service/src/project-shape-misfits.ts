/**
 * The read channel from admission to the project database: the rows of the realized
 * database that do not fit a target's declarations, counted before anything is accepted.
 */
import type { EntityStatement } from "@karst/nf-core";
import {
  assessProjectShapeMisfits,
  assessProjectShapeRenames,
  assessProjectShapeTransition,
  bindAssessedShapeRowRules,
  NO_SHAPE_TRANSITION_READ,
  ownShapeRowRules,
  type AssessedShapeMisfit,
  type RealizedShapeStorageV1,
  type ShapeRename,
  type ShapeRenameOption,
  type ShapeRenameResolution,
  type ShapeRowRule,
  type ShapeTransitionAssessment,
} from "@karst/app-host/shape-activation";
import type { HistoryShapeMisfitChoiceV1 } from "@karst/authoring-surface/project-history-contract";
import type { DatabasePort } from "@karst/app-host/project-database";
import { publishedEntitiesFromPublication } from "./production-host-activation.js";
import type {
  BoundProjectPublication,
  ProjectPublicationActivationSelector,
} from "./publication-store.js";

/**
 * The misfits of the transition from the realized database to `target`. No project database, or
 * one with no accepted activation, has none.
 */
export type ProjectShapeMisfitAssessmentV1 = (
  target: readonly EntityStatement[],
  signal: AbortSignal,
  /** The transition's renames: misfits are counted in the renamed columns. */
  renames?: readonly ShapeRename[],
) => Promise<readonly AssessedShapeMisfit[]>;

/**
 * A database lifecycle's assessment: {@link ProjectShapeMisfitAssessmentV1} under
 * `data.database.removedData`, which the runtime reads from the project configuration. Only
 * `"delete"` lists removed data.
 */
export type ProjectShapeMisfitDatabaseAssessmentV1 = (
  target: readonly EntityStatement[],
  signal: AbortSignal,
  renames?: readonly ShapeRename[],
  removedData?: "retain" | "delete",
) => Promise<readonly AssessedShapeMisfit[]>;

/** What settles a transition's rename questions; see `resolveShapeRenames`. */
export interface ProjectShapeRenameInputV1 {
  /** An agent's declared renames; one that does not fit refuses KST_SHAPE_RENAMES_INVALID. */
  readonly declared?: readonly ShapeRename[];
  /** A restore's renames composed from the records it crosses; those that do not fit are dropped. */
  readonly composed?: readonly ShapeRename[];
  /** Answers by question id; an answer that cannot be taken refuses KST_RENAME_ANSWERS_INVALID. */
  readonly answers?: Readonly<Record<string, ShapeRenameOption>>;
}

/**
 * The rename questions of the transition from the realized database to `target`, settled by
 * `input`. No project database, or one with no accepted activation, asks nothing and takes no
 * rename: no values are there to carry.
 */
export type ProjectShapeRenameAssessmentV1 = (
  target: readonly EntityStatement[],
  input: ProjectShapeRenameInputV1,
  signal: AbortSignal,
) => Promise<ShapeRenameResolution>;

/** A database with nothing to rename. */
export const NO_SHAPE_RENAMES: ShapeRenameResolution = NO_SHAPE_TRANSITION_READ.renaming;

/**
 * A shape read's renames, and whether it is a streamed preview's (counted apart; the read is the
 * same).
 */
export interface ProjectShapeTransitionReadInputV1 extends ProjectShapeRenameInputV1 {
  readonly preview?: boolean;
}

/** What a project source write, or a preview of one, carries into its shape assessment. */
interface ProjectShapeTransitionInputV1 extends ProjectShapeTransitionReadInputV1 {
  /** The person's choices for the misfits a confirmation listed. */
  readonly choices?: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>;
}

/**
 * A source write's two database reads in one snapshot: the rename questions of the transition
 * to `target`, settled by `input`, and, when none is open, its misfits under the settled renames
 * (see `assessProjectShapeTransition`). Null when the transition is the identity and nothing was
 * read: it asks no rename question and lists no misfit.
 */
export type ProjectShapeTransitionAssessmentV1 = (
  target: readonly EntityStatement[],
  input: ProjectShapeTransitionInputV1,
  signal: AbortSignal,
) => Promise<ShapeTransitionAssessment | null>;

/** A database lifecycle's {@link ProjectShapeTransitionAssessmentV1} under `removedData`. */
export type ProjectShapeTransitionDatabaseAssessmentV1 = (
  target: readonly EntityStatement[],
  input: ProjectShapeTransitionReadInputV1,
  signal: AbortSignal,
  removedData?: "retain" | "delete",
) => Promise<ShapeTransitionAssessment>;

/**
 * Assess on one database port. The prior declarations are those of the database's latest
 * accepted activation, from its exact publication built from accepted history.
 */
export function assessPublishedProjectShapeMisfits(input: {
  readonly port: DatabasePort;
  readonly tenantId: string;
  readonly publicationAt: (
    selector: ProjectPublicationActivationSelector,
  ) => Promise<BoundProjectPublication>;
  readonly target: readonly EntityStatement[];
  readonly removedData?: "retain" | "delete";
  readonly renames?: readonly ShapeRename[];
  readonly signal: AbortSignal;
}): Promise<readonly AssessedShapeMisfit[]> {
  return assessProjectShapeMisfits({
    port: input.port,
    tenantId: input.tenantId,
    target: input.target,
    ...(input.removedData === undefined ? {} : { removedData: input.removedData }),
    ...(input.renames === undefined || input.renames.length === 0
      ? {}
      : { renames: input.renames }),
    signal: input.signal,
    readVersionEntities: publishedVersionEntities(input),
  });
}

/**
 * The declarations of the database's accepted activation, from its exact publication. A
 * publication history cannot build, or of another version, answers undefined: the read refuses
 * KST_DATABASE_EXECUTION_FAILED `authoritative-prior-version-unreadable`.
 */
function publishedVersionEntities(input: {
  readonly publicationAt: (
    selector: ProjectPublicationActivationSelector,
  ) => Promise<BoundProjectPublication>;
}) {
  return async (version: string, selector: ProjectPublicationActivationSelector) => {
    const publication = await input.publicationAt(selector).catch(() => undefined);
    return publication === undefined || publication.receipt.versionId !== version
      ? undefined
      : publishedEntitiesFromPublication(publication);
  };
}

/** Settle rename questions on one database port, against the same prior as misfits. */
export function assessPublishedProjectShapeRenames(input: {
  readonly port: DatabasePort;
  readonly tenantId: string;
  readonly publicationAt: (
    selector: ProjectPublicationActivationSelector,
  ) => Promise<BoundProjectPublication>;
  readonly target: readonly EntityStatement[];
  readonly renames: ProjectShapeRenameInputV1;
  readonly signal: AbortSignal;
}): Promise<ShapeRenameResolution> {
  return assessProjectShapeRenames({
    port: input.port,
    tenantId: input.tenantId,
    target: input.target,
    ...input.renames,
    signal: input.signal,
    readVersionEntities: publishedVersionEntities(input),
  });
}

/**
 * Renames and misfits on one database port in one snapshot, against the same prior. Once the read
 * settles, `noteRealized` receives what it found realized (see `assessProjectShapeTransition`).
 */
export async function assessPublishedProjectShapeTransition(input: {
  readonly port: DatabasePort;
  readonly tenantId: string;
  readonly publicationAt: (
    selector: ProjectPublicationActivationSelector,
  ) => Promise<BoundProjectPublication>;
  readonly target: readonly EntityStatement[];
  readonly renames: ProjectShapeTransitionReadInputV1;
  readonly removedData?: "retain" | "delete";
  readonly noteRealized?: (realized: RealizedShapeStorageV1) => Promise<void>;
  readonly signal: AbortSignal;
}): Promise<ShapeTransitionAssessment> {
  const { preview: _preview, ...renames } = input.renames;
  let realized: RealizedShapeStorageV1 | undefined;
  const assessment = await assessProjectShapeTransition({
    port: input.port,
    tenantId: input.tenantId,
    target: input.target,
    ...renames,
    ...(input.removedData === undefined ? {} : { removedData: input.removedData }),
    ...(input.noteRealized === undefined
      ? {}
      : { observeRealized: (value: RealizedShapeStorageV1) => void (realized = value) }),
    signal: input.signal,
    readVersionEntities: publishedVersionEntities(input),
  });
  if (realized !== undefined) await input.noteRealized!(realized);
  return assessment;
}

/** Whether `choices` name exactly the misfits the assessment lists: a changed set asks again. */
export function choicesAnswerShapeMisfits(
  misfits: readonly AssessedShapeMisfit[],
  choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>> | undefined,
): boolean {
  const chosen = Object.keys(choices ?? {}).sort();
  const listed = misfits.map((misfit) => misfit.id).sort();
  return chosen.length === listed.length && chosen.every((id, index) => id === listed[index]);
}

/**
 * The person's choices as rules: one per misfit, each an option the assessment offered. A choice
 * the assessment omitted refuses KST_SHAPE_ROW_RULE_INVALID with its reason (a delete references block, a value
 * that duplicates a unique value, or another invalid option).
 */
export function shapeRowRulesOfChoices(
  misfits: readonly AssessedShapeMisfit[],
  choices: Readonly<Record<string, HistoryShapeMisfitChoiceV1>>,
): readonly ShapeRowRule[] {
  const rules = ownShapeRowRules(
    Object.keys(choices)
      .sort()
      .map((misfit) => ({ ...choices[misfit], misfit })),
  );
  bindAssessedShapeRowRules(misfits, rules);
  return rules;
}
