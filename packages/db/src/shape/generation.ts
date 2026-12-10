import { workCount } from "@karst/crypto/work";
import type { EntityStatement } from "@karst/nf-core";

import {
  mintCompatibleTransitionPacket,
  type CompatibleTransitionPacket,
} from "./compatible-transition";
import type { ApprovedKitDiffInput, ApprovedKitPhysicalHint } from "./kit-plan";
import type { RequiredColumns } from "./collection-schema-source";
import { projectShape, type ShapeProjection } from "./projection";
import { shapeRowRuleDrops, shapeRowRuleSteps, type ShapeRowRule } from "./misfits";
import type { ShapeRename } from "./renames";
import {
  deriveShapeTransition,
  physicalRenamePhases,
  type RetainedEntity,
  type RetainedField,
  type ShapeTransition,
} from "./transition";

/** The engine a plan is written for. */
export type ShapePlanEngine = "postgres" | "sqlite";

type ShapePlanner = (input: ApprovedKitDiffInput) => Promise<string>;
const planners = new Map<ShapePlanEngine, Promise<ShapePlanner>>();

/**
 * Each engine's planner loads once per process, and a project only ever needs one. Postgres's
 * planner imports Kit with it; SQLite's imports Kit when a shape first changes.
 */
function loadPlanner(engine: ShapePlanEngine): Promise<ShapePlanner> {
  let planner = planners.get(engine);
  if (planner === undefined) {
    workCount("db.shape.planner-loads");
    planner =
      engine === "sqlite"
        ? import("./kit-diff-sqlite").then((module) => module.renderApprovedSqliteDiff)
        : import("./kit-diff").then((module) => module.renderApprovedKitDiff);
    planners.set(engine, planner);
    // A failed load is retried by the next caller.
    planner.catch(() => planners.delete(engine));
  }
  return planner;
}

/**
 * Load `engine`'s planner now; a later shape transition reuses it. With `kit`, SQLite's Kit too,
 * which its planner otherwise loads at the first shape change.
 */
export async function warmShapePlanner(
  engine: ShapePlanEngine,
  options: { readonly kit?: boolean } = {},
): Promise<void> {
  await loadPlanner(engine);
  if (options.kit === true && engine === "sqlite")
    await (await import("./kit-diff-sqlite")).loadSqliteKit();
}

/**
 * A reference gaining or losing `unique` keeps its column and changes which index serves it. Kit
 * replaces that index only on a hint, and the declaration is what approves it.
 */
function referenceIndexReplacements(
  before: ShapeProjection,
  after: ShapeProjection,
): readonly ApprovedKitPhysicalHint[] {
  const priorIndexes = new Map(
    before.references.map(({ entity, field, indexName }) => [`${entity}\u0000${field}`, indexName]),
  );
  const tables = new Map(after.generatedTables.map(({ entity, table }) => [entity, table]));
  return after.references.flatMap(({ entity, field, indexName }) => {
    const prior = priorIndexes.get(`${entity}\u0000${field}`);
    return prior === undefined || prior === indexName
      ? []
      : [
          {
            kind: "create-index" as const,
            schema: "public" as const,
            table: tables.get(entity)!,
            index: indexName,
          },
        ];
  });
}

/** Retain Kit's initial SQL and snapshot so the exported project can generate later diffs. */
export async function generateStandaloneCollectionMigration(
  projection: ShapeProjection,
  requiredColumns: RequiredColumns = "not-null",
): Promise<ReadonlyMap<string, string>> {
  return (await import("./standalone-migration")).generateStandaloneCollectionMigration(
    projection,
    requiredColumns,
  );
}

/** The same for an exported SQLite app. */
export async function generateStandaloneSqliteCollectionMigration(
  projection: ShapeProjection,
  requiredColumns: RequiredColumns = "not-null",
): Promise<ReadonlyMap<string, string>> {
  return (await import("./standalone-migration")).generateStandaloneSqliteCollectionMigration(
    projection,
    requiredColumns,
  );
}

export interface GeneratedShapeTransition {
  /** The derived transition: row checks and retained registry before and after. */
  readonly transition: ShapeTransition;
  /** Opaque Kit-derived execution authority bound to the served target projection. */
  readonly packet: CompatibleTransitionPacket;
}

/**
 * Derive and render one synchronous project transition. Kit diffs the prior
 * physical form against the target physical form; both carry every retained
 * column and retained entity table, so Kit never drops one. Empty-database
 * first realization passes no prior declarations and nothing retained.
 *
 * `rowRules` are the activation input's confirmed rules: a
 * `delete-retained-column` rule drops its colliding retained column, and every
 * rule is bound to the transition's misfits (KST_SHAPE_ROW_RULE_INVALID when it picks an option
 * its misfit does not offer; skipped when its misfit no longer exists).
 *
 * `renames` are the activation input's declared renames. Kit
 * renders them as two diffs before the main one: the table renames, then,
 * after the colliding retained columns are dropped, the column renames. Each
 * renames the primary keys, indexes and constraints named after it too.
 */
export async function emitShapeTransition(
  prior: readonly EntityStatement[],
  retained: readonly RetainedField[],
  retainedEntities: readonly RetainedEntity[],
  projection: ShapeProjection,
  rowRules: readonly ShapeRowRule[] = [],
  renames: readonly ShapeRename[] = [],
  engine: ShapePlanEngine = "postgres",
): Promise<GeneratedShapeTransition> {
  const renderDiff = await loadPlanner(engine);
  const target = Object.values(projection.validators);
  const transition = deriveShapeTransition({
    prior,
    retained,
    retainedEntities,
    target,
    dropRetained: shapeRowRuleDrops(rowRules),
    renames,
  });
  const rowRuleSteps = shapeRowRuleSteps(transition, target, rowRules);
  const physicalTarget = projectShape(transition.physicalAfter);
  const phases = physicalRenamePhases(transition);
  const tableHints: ApprovedKitPhysicalHint[] = transition.renames
    .flatMap((rename) =>
      rename.kind === "entity"
        ? [
            {
              kind: "rename-table" as const,
              schema: "public" as const,
              from: rename.from.toLowerCase(),
              to: rename.to.toLowerCase(),
            },
          ]
        : [],
    )
    .filter((hint) => hint.from !== hint.to);
  const columnHints: ApprovedKitPhysicalHint[] = transition.renames.flatMap((rename) =>
    rename.kind === "field"
      ? [
          {
            kind: "rename-column" as const,
            schema: "public" as const,
            table: rename.entity.toLowerCase(),
            from: rename.from,
            to: rename.to,
          },
        ]
      : [],
  );
  const tableRenameDdl =
    tableHints.length === 0
      ? ""
      : await renderDiff({
          before: projectShape(transition.physicalCurrent),
          after: projectShape(phases.tablesRenamed),
          hints: tableHints,
        });
  const columnRenameDdl =
    columnHints.length === 0
      ? ""
      : await renderDiff({
          before: projectShape(phases.retainedDropped),
          after: projectShape(transition.physicalBefore),
          hints: columnHints,
        });
  const physicalBefore = projectShape(transition.physicalBefore);
  const rendered = await renderDiff({
    before: physicalBefore,
    after: physicalTarget,
    hints: referenceIndexReplacements(physicalBefore, physicalTarget),
  });
  const packet = mintCompatibleTransitionPacket({
    target: projection,
    physicalTarget,
    physicalBefore: transition.physicalBefore,
    renames: transition.renames,
    tableRenameDdl: tableRenameDdl.length === 0 ? [] : [tableRenameDdl],
    columnRenameDdl: columnRenameDdl.length === 0 ? [] : [columnRenameDdl],
    ddl: rendered.length === 0 ? [] : [rendered],
    rowChecks: transition.rowChecks,
    retainedBefore: transition.retainedBefore,
    retainedAfter: transition.retainedAfter,
    retainedEntitiesBefore: transition.retainedEntitiesBefore,
    retainedEntitiesAfter: transition.retainedEntitiesAfter,
    droppedRetained: transition.droppedRetained,
    rowRules,
    rowRuleSteps,
  });
  return Object.freeze({ transition, packet });
}
