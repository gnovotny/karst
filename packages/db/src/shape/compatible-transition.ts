import type { EntityStatement } from "@karst/nf-core";

import type { ShapeProjection } from "./projection";
import { classifyShapeChange } from "./classify";
import type { ShapeRowRule, ShapeRowRuleStep } from "./misfits";
import type { ShapeRename } from "./renames";
import type { RetainedEntity, RetainedField, ShapeRowCheck } from "./transition";

/**
 * Opaque authority for one Kit-rendered project shape transition.
 * The executable statements and target projection never live on the public
 * object, so a structural lookalike cannot acquire DDL authority.
 */
export interface CompatibleTransitionPacket {
  readonly kind: "compatible-transition";
}

export interface CompatibleTransitionDetails {
  /** The served target: declared fields only. */
  readonly target: ShapeProjection;
  /** The physical target the DDL produces: declared plus retained columns. */
  readonly physicalTarget: ShapeProjection;
  /**
   * The physical form before the DDL, after the renames and the dropped
   * retained columns: what references a rule delete.
   */
  readonly physicalBefore: readonly EntityStatement[];
  /** The declared renames the transition was derived with: the activation input's `renames`. */
  readonly renames: readonly ShapeRename[];
  /** Renames the tables of renamed entities, with the names derived from them. First. */
  readonly tableRenameDdl: readonly string[];
  /**
   * Renames the columns of renamed fields, with the names derived from them.
   * After the dropped retained columns, before the row rules.
   */
  readonly columnRenameDdl: readonly string[];
  readonly ddl: readonly string[];
  readonly rowChecks: readonly ShapeRowCheck[];
  /** The retained registry the transition was derived from. */
  readonly retainedBefore: readonly RetainedField[];
  /** The retained registry after the transition. */
  readonly retainedAfter: readonly RetainedField[];
  /** The retained entities the transition was derived from. */
  readonly retainedEntitiesBefore: readonly RetainedEntity[];
  /** The retained entities after the transition. */
  readonly retainedEntitiesAfter: readonly RetainedEntity[];
  /** Retained columns a `delete-retained-column` rule drops before the DDL. */
  readonly droppedRetained: readonly RetainedField[];
  /** The rules the transition was derived with: the activation input's `rowRules`. */
  readonly rowRules: readonly ShapeRowRule[];
  /** The rules bound to this transition's misfits, in rule order. */
  readonly rowRuleSteps: readonly ShapeRowRuleStep[];
}

const DETAILS = new WeakMap<object, CompatibleTransitionDetails>();

function projectionsCorrespond(left: ShapeProjection, right: ShapeProjection): boolean {
  const leftNames = Object.keys(left.validators).sort();
  const rightNames = Object.keys(right.validators).sort();
  const physicalColumns = (projection: ShapeProjection, entity: string): string => {
    const view = projection.entities.find((candidate) => candidate.entity === entity);
    if (view === undefined) return "";
    return JSON.stringify({
      schema: view.schema,
      table: view.table,
      columns: view.columns.map((column) => column.name),
    });
  };
  return (
    left.collectionFacts.generation === right.collectionFacts.generation &&
    leftNames.length === rightNames.length &&
    leftNames.every(
      (name, index) =>
        name === rightNames[index] &&
        classifyShapeChange(left.validators[name]!, right.validators[name]!).class ===
          "identical" &&
        physicalColumns(left, name) === physicalColumns(right, name),
    )
  );
}

/**
 * Empty-DDL packet for verifying an already-realized exact canonical projection
 * that has no retained columns or entities: a first activation. It has no
 * misfits, so supplied row rules bind to nothing.
 */
export function identityCompatibleTransition(
  target: ShapeProjection,
  rowRules: readonly ShapeRowRule[] = [],
): CompatibleTransitionPacket {
  return mintCompatibleTransitionPacket({
    target,
    physicalTarget: target,
    physicalBefore: Object.values(target.validators),
    renames: [],
    tableRenameDdl: [],
    columnRenameDdl: [],
    ddl: [],
    rowChecks: [],
    retainedBefore: [],
    retainedAfter: [],
    retainedEntitiesBefore: [],
    retainedEntitiesAfter: [],
    droppedRetained: [],
    rowRules,
    rowRuleSteps: [],
  });
}

/** Package-private issuer used only by the authoring-only Kit module. */
export function mintCompatibleTransitionPacket(
  details: CompatibleTransitionDetails,
): CompatibleTransitionPacket {
  const packet = Object.freeze({ kind: "compatible-transition" as const });
  DETAILS.set(
    packet,
    Object.freeze({
      target: details.target,
      physicalTarget: details.physicalTarget,
      physicalBefore: Object.freeze([...details.physicalBefore]),
      renames: Object.freeze([...details.renames]),
      tableRenameDdl: Object.freeze([...details.tableRenameDdl]),
      columnRenameDdl: Object.freeze([...details.columnRenameDdl]),
      ddl: Object.freeze([...details.ddl]),
      rowChecks: Object.freeze([...details.rowChecks]),
      retainedBefore: Object.freeze([...details.retainedBefore]),
      retainedAfter: Object.freeze([...details.retainedAfter]),
      retainedEntitiesBefore: Object.freeze([...details.retainedEntitiesBefore]),
      retainedEntitiesAfter: Object.freeze([...details.retainedEntitiesAfter]),
      droppedRetained: Object.freeze([...details.droppedRetained]),
      rowRules: Object.freeze([...details.rowRules]),
      rowRuleSteps: Object.freeze([...details.rowRuleSteps]),
    }),
  );
  return packet;
}

/**
 * Admit one opaque packet for an exact canonical target. Independently built
 * canonical projections correspond when every normalized entity declaration
 * does; object identity is not a cross-package composition protocol.
 */
export function compatibleTransitionDetails(
  packet: CompatibleTransitionPacket,
  target: ShapeProjection,
): CompatibleTransitionDetails | undefined {
  const details = typeof packet === "object" && packet !== null ? DETAILS.get(packet) : undefined;
  return details !== undefined && projectionsCorrespond(details.target, target)
    ? details
    : undefined;
}
