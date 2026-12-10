import {
  enumSetRetypeFieldNameV1,
  enumSetRetypeStepsV1,
  type EntityStatement,
  type FieldSpec,
  type FieldType,
  type JsonValue,
} from "@karst/nf-core";

import { classifyShapeChange, fieldOf, putField, type ShapeChange } from "./classify";
import { shapePlanErrorMetadata } from "./refusal";
import {
  ownShapeRenames,
  renamedFieldSpec,
  renameTypesFit,
  shapeRenameRefusal,
  type ShapeRename,
} from "./renames";

/**
 * Synchronous shape transitions. Pure: no IO.
 *
 * A removed field keeps its column and values as a retained field. Its last
 * declaration is the retained row. Redeclaring it reuses the column. Every
 * authored column is physically nullable, so a transition reduces to row checks
 * against the target's validator rules plus Kit DDL between two physical forms.
 *
 * Declared renames rename tables and columns first; everything after
 * them, row checks included, uses the target's names. A removed and an added
 * name without a rename are unrelated: the old one is retained, the new one
 * starts empty.
 */

/** One retained field: its column exists, no declaration names it. */
export interface RetainedField {
  readonly entity: string;
  readonly field: string;
  readonly declaration: FieldSpec;
}

/**
 * One retained entity: its table and rows exist, no declaration names it. Its
 * last declaration describes every row, since nothing writes it while retained.
 * Its earlier retained fields stay retained field rows.
 */
export interface RetainedEntity {
  readonly entity: string;
  readonly declaration: EntityStatement;
}

/**
 * A target rule that existing rows may violate.
 * - `not-null`: a required field without a default that rows may hold NULL in.
 * - `fill-default`: the same with a default; activation writes it into NULLs.
 * - `enum`: rows may hold a value the target no longer allows (in a multiple
 *   enum's set).
 * - `unique`: rows may hold duplicate non-NULL values; with `default`, counted
 *   as if NULLs already held it, before any fill.
 * `existing` says whether the column exists before the transition (under its
 * old name when renamed).
 */
export type ShapeRowCheck =
  | {
      readonly entity: string;
      readonly field: string;
      readonly check: "not-null" | "unique";
      readonly existing: boolean;
      readonly default?: JsonValue;
    }
  | {
      readonly entity: string;
      readonly field: string;
      readonly check: "fill-default";
      readonly existing: boolean;
      readonly default: JsonValue;
    }
  | {
      readonly entity: string;
      readonly field: string;
      readonly check: "enum";
      readonly existing: true;
      readonly removed: readonly string[];
    };

export interface ShapeTransition {
  /** False when no declaration, rename or retained row changes. */
  readonly changed: boolean;
  /** The declared renames the transition applies, canonical; empty when none. */
  readonly renames: readonly ShapeRename[];
  /** The retained registry the transition was derived from, dropped rows included. */
  readonly retainedBefore: readonly RetainedField[];
  /** Target names: a retained field of a renamed entity moves to its new name. */
  readonly retainedAfter: readonly RetainedField[];
  /**
   * Retained fields whose column a declared field of another type, or a
   * declared rename, collides with (KST_RETAINED_FIELD_COLLISION) and that the transition drops:
   * activation drops each column before the column renames and the DDL, and
   * the declared field is added empty or takes the renamed column. Target
   * entity names.
   */
  readonly droppedRetained: readonly RetainedField[];
  readonly retainedEntitiesBefore: readonly RetainedEntity[];
  readonly retainedEntitiesAfter: readonly RetainedEntity[];
  /** Target names. */
  readonly rowChecks: readonly ShapeRowCheck[];
  /**
   * The realized physical form in the current names: prior declarations and
   * retained entities with every retained field merged in as an optional
   * column, dropped ones included.
   */
  readonly physicalCurrent: readonly EntityStatement[];
  /**
   * The realized physical form after the renames, without the dropped
   * retained columns: what row rules and row checks run against, and what the
   * transition's DDL starts from. Equal to `physicalCurrent` without the
   * dropped columns when nothing is renamed.
   */
  readonly physicalBefore: readonly EntityStatement[];
  /**
   * Target declarations and the entities retained after the transition, with
   * every retained field merged in as an optional column.
   */
  readonly physicalAfter: readonly EntityStatement[];
}

const byName = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);

const retainedKey = (entity: string, field: string): string => `${entity}\u0000${field}`;

function sortedRetained(rows: Iterable<RetainedField>): readonly RetainedField[] {
  return Object.freeze(
    [...rows].sort(
      (left, right) => byName(left.entity, right.entity) || byName(left.field, right.field),
    ),
  );
}

function sortedRetainedEntities(rows: Iterable<RetainedEntity>): readonly RetainedEntity[] {
  return Object.freeze([...rows].sort((left, right) => byName(left.entity, right.entity)));
}

function fieldTypeLabel(type: FieldType): string {
  if (type.kind === "reference") return `reference(${type.entity})`;
  if (type.kind === "enum") return `enum(${type.values.join("|")})`;
  return type.kind;
}

/** Entity renames `from → to`, and field renames per target entity `from → to`. */
interface RenameMaps {
  readonly entityTo: ReadonlyMap<string, string>;
  readonly entityFrom: ReadonlyMap<string, string>;
  readonly fieldTo: ReadonlyMap<string, ReadonlyMap<string, string>>;
}

function renameMaps(renames: readonly ShapeRename[]): RenameMaps {
  const entityTo = new Map<string, string>();
  const entityFrom = new Map<string, string>();
  const fieldTo = new Map<string, Map<string, string>>();
  for (const rename of renames) {
    if (rename.kind === "entity") {
      entityTo.set(rename.from, rename.to);
      entityFrom.set(rename.to, rename.from);
      continue;
    }
    const fields = fieldTo.get(rename.entity) ?? new Map<string, string>();
    fields.set(rename.from, rename.to);
    fieldTo.set(rename.entity, fields);
  }
  return { entityTo, entityFrom, fieldTo };
}

/** Fields under their renamed names, with reference targets renamed. */
function renamedFields(
  fields: EntityStatement["fields"],
  entityTo: ReadonlyMap<string, string>,
  fieldTo?: ReadonlyMap<string, string>,
  drop?: (field: string) => boolean,
): Readonly<Record<string, FieldSpec>> {
  const renamed: Record<string, FieldSpec> = {};
  for (const [field, spec] of Object.entries(fields)) {
    if (drop?.(field) === true) continue;
    putField(renamed, fieldTo?.get(field) ?? field, renamedFieldSpec(spec, entityTo));
  }
  return Object.freeze(renamed);
}

/**
 * Physical forms renamed: entity names and reference targets by `entityTo`,
 * then fields by `fieldTo` (keyed by the renamed entity), without the columns
 * `drop` names (renamed entity, unrenamed field).
 */
function renamedPhysical(
  entities: readonly EntityStatement[],
  entityTo: ReadonlyMap<string, string>,
  fieldTo?: ReadonlyMap<string, ReadonlyMap<string, string>>,
  drop?: ReadonlySet<string>,
): readonly EntityStatement[] {
  return Object.freeze(
    entities.map((entity) => {
      const name = entityTo.get(entity.name) ?? entity.name;
      return Object.freeze({
        stmt: "entity" as const,
        name,
        fields: renamedFields(
          entity.fields,
          entityTo,
          fieldTo?.get(name),
          drop === undefined ? undefined : (field) => drop.has(retainedKey(name, field)),
        ),
      });
    }),
  );
}

/**
 * The physical forms between the current one and `physicalBefore`, in the
 * order activation reaches them: `tablesRenamed` after the table renames, and
 * `retainedDropped` after the colliding retained columns are dropped. The
 * column renames then reach `physicalBefore`.
 */
export function physicalRenamePhases(
  transition: Pick<ShapeTransition, "renames" | "droppedRetained" | "physicalCurrent">,
): {
  readonly tablesRenamed: readonly EntityStatement[];
  readonly retainedDropped: readonly EntityStatement[];
} {
  const { entityTo } = renameMaps(transition.renames);
  const drop = new Set(transition.droppedRetained.map((row) => retainedKey(row.entity, row.field)));
  return Object.freeze({
    tablesRenamed: renamedPhysical(transition.physicalCurrent, entityTo),
    retainedDropped: renamedPhysical(transition.physicalCurrent, entityTo, undefined, drop),
  });
}

/**
 * An entity whose name changes only in letter case keeps its table, but every
 * registry row, retained field and change fact is keyed by the exact name. It
 * is an entity rename only when declared as one.
 */
function entityCaseRenameRefusal(entity: string, declaredName: string): Error {
  return Object.assign(
    new Error(
      `KST_ENTITY_NAME_CASE_CHANGE: entity ${entity} is declared as ${declaredName}; declare the entity rename or keep the name ${entity}`,
    ),
    {
      ...shapePlanErrorMetadata("KST_ENTITY_NAME_CASE_CHANGE"),
      fault: "user" as const,
      repair: Object.freeze({
        id: "restore-entity-name" as const,
        params: Object.freeze({ entity, declaredName }),
      }),
    },
  );
}

function collidingEntityTableName(): Error {
  return Object.assign(
    new Error(
      "KST_DATABASE_EXECUTION_FAILED: colliding entity declarations share one physical table",
    ),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      fault: "system" as const,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          component: "shape-database" as const,
          phase: "compose" as const,
          reason: "colliding-entity-table-name" as const,
        }),
      }),
    },
  );
}

function retainedRegistryFault(detail: string): Error {
  return Object.assign(
    new Error(`KST_DATABASE_EXECUTION_FAILED: retained storage registry ${detail}`),
    {
      ...shapePlanErrorMetadata("KST_DATABASE_EXECUTION_FAILED"),
      fault: "system" as const,
      repair: Object.freeze({
        id: "report-system-fault" as const,
        params: Object.freeze({
          component: "shape-database" as const,
          phase: "compose" as const,
          reason: "retained-storage-inconsistent" as const,
        }),
      }),
    },
  );
}

type ValueMappingChange = Extract<ShapeChange, { readonly kind: "retype-field" | "ref-retarget" }>;

const valueMappingRepairParams = (
  prev: EntityStatement,
  next: EntityStatement,
  changes: readonly ValueMappingChange[],
) => {
  const sourceFields = [...new Set(changes.map((change) => change.field))].sort();
  return {
    entity: next.name,
    changes: changes.map((change) => ({ kind: change.kind, field: change.field })),
    valuePolicy: "abandon-existing-values-without-mapping" as const,
    parallelField: {
      add: {
        kind: "add-fields-under-new-names" as const,
        sourceFields,
        candidateNewFields: [] as string[],
        chooseNewNamesFor: sourceFields.filter(
          (field) => fieldOf(next.fields, field) !== undefined,
        ),
        addAsOptionalOrDefaulted: sourceFields.filter(
          (field) =>
            fieldOf(prev.fields, field) !== undefined && fieldOf(next.fields, field) !== undefined,
        ),
      },
      rewrite: {
        kind: "rewrite-field-uses" as const,
        surfaces: ["reads", "writes", "bindings"] as const,
      },
      later: {
        kind: "remove-old-fields" as const,
        fields: sourceFields,
        optional: true as const,
      },
      retainedPhysicalColumns: true as const,
    },
    operatorEscape: {
      kind: "destroy-and-recreate-whole-local-app" as const,
      availability: "operator-only" as const,
      dataLoss: "all-local-entity-data" as const,
    },
  };
};

/** A scalar field type as a `collection()` descriptor names it; undefined for a reference or blob. */
const DESCRIPTOR_TYPE: Readonly<Partial<Record<FieldType["kind"], string>>> = {
  string: "text",
  number: "number",
  boolean: "boolean",
  date: "date",
  json: "json",
  enum: "enum",
};

/**
 * The steps that keep the values of a refused value mapping, which the agent copies itself: the
 * change edited back to the declared field plus a new optional one, a `data_update` per record,
 * then the moved uses. One retyped scalar field is named with both types and a new name
 * `<field><Type>` that neither declaration holds (`<field><Type>2`, ...), as the field add's
 * `name-taken` refusal names it; several fields or a reference retarget get the steps unnamed.
 */
function valueMappingSteps(
  prev: EntityStatement,
  next: EntityStatement,
  changes: readonly ValueMappingChange[],
): string {
  const fields = [...new Set(changes.map((change) => change.field))].sort();
  const [only] = fields;
  const from = only === undefined ? undefined : fieldOf(prev.fields, only)?.type.kind;
  const to = only === undefined ? undefined : fieldOf(next.fields, only)?.type.kind;
  const declared = from === undefined ? undefined : DESCRIPTOR_TYPE[from];
  const given = to === undefined ? undefined : DESCRIPTOR_TYPE[to];
  const check = (shown: string) =>
    `Check: step 1's save returns "saved", and data_find shows ${shown} on every record.`;
  /** A new field name `<field><suffix>` neither declaration holds. */
  const fresh = (base: string) => {
    let added = base;
    for (let n = 2; fieldOf(prev.fields, added) || fieldOf(next.fields, added); n += 1)
      added = `${base}${n}`;
    return added;
  };
  const priorType = only === undefined ? undefined : fieldOf(prev.fields, only)?.type;
  if (
    fields.length === 1 &&
    changes[0]!.kind === "retype-field" &&
    (priorType?.kind === "enum" || priorType?.kind === "enum-set") &&
    (to === "enum" || to === "enum-set")
  ) {
    // Single to multiple, or back (D1): the values move to a parallel field by data_update, in the
    // steps a field add's retype refusal prints too.
    const multiple = to === "enum-set";
    const added = fresh(enumSetRetypeFieldNameV1(only!, multiple));
    return enumSetRetypeStepsV1({
      subject: `this change makes ${next.name} field ${only} a ${multiple ? "multiple" : "single"} enum; it is declared a ${multiple ? "single" : "multiple"} enum`,
      field: only!,
      added,
      values: priorType.values,
      multiple,
      first: `Edit this change so ${only} is declared ${multiple ? "without multiple" : "with multiple: true"} again, and add the ${multiple ? "multiple" : "single"} enum as a new optional field, such as ${added}.`,
    });
  }
  if (fields.length === 1 && changes[0]!.kind === "retype-field" && declared && given) {
    const added = fresh(`${only}${given.charAt(0).toUpperCase()}${given.slice(1)}`);
    return (
      `this change gives ${next.name} field ${only} type ${given}; it is declared ${declared}, and stored values keep their type, so ${given} values go in a new field. ` +
      `In order: 1. Edit this change so ${only} is declared with type ${declared} again, and add the ${given} field as a new optional field, such as ${added}. ` +
      `2. Once that save is live, copy each record's ${only} into ${added} with data_update, converted to type ${given}. ` +
      `3. Move reads, writes and bindings to ${added}. ${check(`a ${added} value`)}`
    );
  }
  const one = fields.length === 1;
  const list = one ? only! : `${fields.slice(0, -1).join(", ")} and ${fields.at(-1)!}`;
  const kinds = new Set(changes.map((change) => change.kind));
  const changed =
    kinds.size === 2
      ? "type or reference target"
      : kinds.has("retype-field")
        ? "type"
        : "reference target";
  const kept =
    kinds.size === 2
      ? "type and reference target"
      : kinds.has("retype-field")
        ? "type"
        : "reference target";
  // Each field's declared type, as the edit back restores it.
  const before = fields
    .map((name) => {
      const type = fieldOf(prev.fields, name)?.type;
      const label =
        type === undefined
          ? undefined
          : type.kind === "reference"
            ? `relationship to ${type.entity}`
            : type.kind === "enum-set"
              ? "multiple enum"
              : (DESCRIPTOR_TYPE[type.kind] ?? type.kind);
      return label === undefined ? name : `${name}: ${label}`;
    })
    .join(", ");
  const field = one ? "the new field" : "the new fields";
  return (
    `this change gives ${next.name} ${one ? "field" : "fields"} ${list} another ${changed}, and stored values keep their ${kept}, so the new ${one ? "declaration goes in a new field" : "declarations go in new fields"}. ` +
    `In order: 1. Edit this change so ${list} ${one ? "is" : "are"} declared as before (${before}), and add the new ${one ? "declaration as a new optional field" : "declarations as new optional fields"} under ${one ? "a new name" : "new names"}. ` +
    `2. Once that save is live, copy each record's value into ${field} with data_update, converted to the new ${changed}. ` +
    `3. Move reads, writes and bindings to ${field}. ${check(one ? "the new field's value" : "the new fields' values")}`
  );
}

function valueMappingRefusal(
  prev: EntityStatement,
  next: EntityStatement,
  changes: readonly ValueMappingChange[],
): Error {
  return Object.assign(
    new Error(`KST_FIELD_TYPE_CHANGE_UNSUPPORTED: ${valueMappingSteps(prev, next, changes)}`),
    {
      ...shapePlanErrorMetadata("KST_FIELD_TYPE_CHANGE_UNSUPPORTED"),
      fault: "user" as const,
      repair: {
        id: "replace-value-mapping-with-parallel-field" as const,
        params: valueMappingRepairParams(prev, next, changes),
      },
    },
  );
}

const valueMappings = (changes: readonly ShapeChange[]): readonly ValueMappingChange[] =>
  changes.filter(
    (change): change is ValueMappingChange =>
      change.kind === "retype-field" || change.kind === "ref-retarget",
  );

function retainedCollisionRefusal(
  entity: string,
  field: string,
  retained: FieldType,
  declared: FieldType,
  renamedOnto: boolean,
): Error {
  return Object.assign(
    new Error(
      renamedOnto
        ? `KST_RETAINED_FIELD_COLLISION: a declared rename onto ${entity}.${field} needs the name its retained ${fieldTypeLabel(retained)} column holds`
        : `KST_RETAINED_FIELD_COLLISION: ${entity}.${field} is declared as ${fieldTypeLabel(declared)} but its retained column holds ${fieldTypeLabel(retained)} values`,
    ),
    {
      ...shapePlanErrorMetadata("KST_RETAINED_FIELD_COLLISION"),
      fault: "user" as const,
      repair: Object.freeze({
        id: "resolve-retained-field-collision" as const,
        params: Object.freeze({
          entity,
          field,
          retainedType: fieldTypeLabel(retained),
          declaredType: fieldTypeLabel(declared),
        }),
      }),
    },
  );
}

function entityTableIndex(entities: readonly EntityStatement[]): Map<string, EntityStatement> {
  const index = new Map<string, EntityStatement>();
  for (const entity of entities) {
    const table = entity.name.toLowerCase();
    if (index.has(table)) throw collidingEntityTableName();
    index.set(table, entity);
  }
  return index;
}

/** A declaration under `name` with its fields renamed and reference targets renamed. */
function renamedDeclaration(
  entity: EntityStatement,
  name: string,
  entityTo: ReadonlyMap<string, string>,
  fieldTo?: ReadonlyMap<string, string>,
): EntityStatement {
  return Object.freeze({
    stmt: "entity" as const,
    name,
    fields: renamedFields(entity.fields, entityTo, fieldTo),
  });
}

/**
 * The refusals decidable from declarations alone: an entity renamed in letter
 * case only without a declared entity rename (KST_ENTITY_NAME_CASE_CHANGE) and a declared field
 * changing type or reference target (KST_FIELD_TYPE_CHANGE_UNSUPPORTED). `renames` are the transition's
 * declared renames: a reference to a renamed entity is not a retarget. Every
 * retained state reaches these refusals too, so restore admission can run this
 * before it accepts without reading the database. A removed entity is
 * retained, not refused. Renames that need the retained registry to check are
 * checked by {@link deriveShapeTransition}.
 */
export function assertDeclaredShapeTransition(
  prior: readonly EntityStatement[],
  target: readonly EntityStatement[],
  renames: readonly ShapeRename[] = [],
): void {
  const { entityTo, entityFrom, fieldTo } = renameMaps(
    renames.length === 0 ? [] : ownShapeRenames(renames),
  );
  const priorByName = new Map(prior.map((entity) => [entity.name, entity]));
  const priorByTable = entityTableIndex(prior);
  const targetByTable = entityTableIndex(target);
  for (const [table, next] of targetByTable) {
    const prev = priorByTable.get(table);
    if (prev === undefined || prev.name === next.name) continue;
    if (entityTo.get(prev.name) !== next.name) throw entityCaseRenameRefusal(prev.name, next.name);
  }
  for (const next of target) {
    const prev = priorByName.get(entityFrom.get(next.name) ?? next.name);
    if (prev === undefined) continue;
    // Only renames that fit the declarations apply here; the rest refuse later.
    const fields = new Map(
      [...(fieldTo.get(next.name) ?? [])].filter(
        ([from, to]) =>
          fieldOf(prev.fields, from) !== undefined &&
          fieldOf(prev.fields, to) === undefined &&
          fieldOf(next.fields, to) !== undefined,
      ),
    );
    for (const [from, to] of fields) {
      const before = renamedFieldSpec(fieldOf(prev.fields, from)!, entityTo).type;
      const after = fieldOf(next.fields, to)!.type;
      if (!renameTypesFit(before, after)) {
        throw shapeRenameRefusal(
          "type-mismatch",
          `field rename ${next.name}.${from} to ${to}: ${fieldTypeLabel(before)} values do not fit ${fieldTypeLabel(after)}`,
          { kind: "field", entity: next.name, from, to },
        );
      }
    }
    const renamed = renamedDeclaration(prev, next.name, entityTo, fields);
    const classification = classifyShapeChange(renamed, next);
    if (classification.class === "identical") continue;
    const mappings = valueMappings(classification.changes);
    if (mappings.length > 0) throw valueMappingRefusal(renamed, next, mappings);
  }
}

/** Retained fields become optional columns: no default, no relation, no title, no access. */
function physicalEntity(
  entity: EntityStatement,
  retained: readonly RetainedField[],
): EntityStatement {
  const fields: Record<string, FieldSpec> = { ...entity.fields };
  for (const row of retained) {
    const { default: _default, optional: _optional, ...spec } = row.declaration;
    putField(fields, row.field, Object.freeze({ ...spec, optional: true as const }));
  }
  return Object.freeze({
    stmt: "entity" as const,
    name: entity.name,
    fields: Object.freeze(fields),
  });
}

function rowChecksFor(
  declared: EntityStatement,
  realized: EntityStatement,
  next: EntityStatement,
): readonly ShapeRowCheck[] {
  const checks: ShapeRowCheck[] = [];
  for (const field of Object.keys(next.fields).sort()) {
    const spec = fieldOf(next.fields, field)!;
    const before = fieldOf(realized.fields, field);
    const existing = before !== undefined;
    const declaredBefore = fieldOf(declared.fields, field);
    const newlyRequired =
      spec.optional !== true && (declaredBefore === undefined || declaredBefore.optional === true);
    if (newlyRequired) {
      checks.push(
        Object.freeze(
          spec.default === undefined
            ? { entity: next.name, field, check: "not-null" as const, existing }
            : {
                entity: next.name,
                field,
                check: "fill-default" as const,
                existing,
                default: spec.default,
              },
        ),
      );
    }
    if (
      existing &&
      (before.type.kind === "enum" || before.type.kind === "enum-set") &&
      before.type.kind === spec.type.kind
    ) {
      const allowed = new Set(spec.type.values);
      const removed = before.type.values.filter((value) => !allowed.has(value));
      if (removed.length > 0) {
        checks.push(
          Object.freeze({
            entity: next.name,
            field,
            check: "enum" as const,
            existing: true as const,
            removed: Object.freeze(removed),
          }),
        );
      }
    }
    // A default filled into several NULLs of a unique field duplicates itself,
    // so the fill is checked for uniqueness even when the field was unique.
    if (
      spec.unique === true &&
      (before?.unique !== true || (newlyRequired && spec.default !== undefined))
    ) {
      checks.push(
        Object.freeze({
          entity: next.name,
          field,
          check: "unique" as const,
          existing,
          // A default reaches existing rows only through a fill: every row of a
          // new column, or the NULLs of a newly required one.
          ...(spec.default === undefined || (existing && !newlyRequired)
            ? {}
            : { default: spec.default }),
        }),
      );
    }
  }
  return checks;
}

/**
 * Derive one synchronous transition from the prior declarations, the retained
 * registry and the target declarations, under the declared `renames`.
 *
 * Renames apply first. An entity rename moves a declared or retained entity
 * to the target's name, with its retained fields and every reference to it.
 * A field rename moves a declared or retained field to the target's name; a
 * retained column under that name collides (KST_RETAINED_FIELD_COLLISION, or dropped by
 * `dropRetained`). Invalid renames refuse KST_SHAPE_RENAMES_INVALID.
 *
 * For each entity the realized prior is then its declared fields plus the
 * retained fields the target declares again. Classification runs against that
 * realized prior, so redeclaring a retained field is an ordinary add of an
 * existing column. Retained fields the target does not declare stay retained,
 * and so does a declared field the target removes, whether or not the target
 * adds another of its type: without a rename the two are unrelated.
 *
 * A prior entity the target does not declare is retained with its declaration;
 * its table, rows and retained fields stay. A target entity whose table belongs
 * to a retained entity rebinds it: its realized prior is the retained
 * declaration plus its retained fields, classified as for a declared entity.
 */
export function deriveShapeTransition(input: {
  readonly prior: readonly EntityStatement[];
  readonly retained: readonly RetainedField[];
  readonly retainedEntities: readonly RetainedEntity[];
  readonly target: readonly EntityStatement[];
  /**
   * Retained-field collisions to resolve by dropping the retained column
   * (`"all"`: every collision), by target entity name. Any other collision
   * refuses KST_RETAINED_FIELD_COLLISION.
   */
  readonly dropRetained?: "all" | readonly Readonly<{ entity: string; field: string }>[];
  /** Declared renames, canonical ({@link ownShapeRenames}); absent or empty when none. */
  readonly renames?: readonly ShapeRename[];
}): ShapeTransition {
  const renames =
    input.renames === undefined || input.renames.length === 0
      ? (Object.freeze([]) as readonly ShapeRename[])
      : ownShapeRenames(input.renames);
  assertDeclaredShapeTransition(input.prior, input.target, renames);
  const retainedEntities = input.retainedEntities;
  const priorByName = new Map(input.prior.map((entity) => [entity.name, entity]));
  const retainedEntityByName = new Map<string, RetainedEntity>();
  for (const row of retainedEntities) {
    if (row.declaration.name !== row.entity) {
      throw retainedRegistryFault(
        `names entity ${JSON.stringify(row.entity)} with another declaration`,
      );
    }
    if (priorByName.has(row.entity)) {
      throw retainedRegistryFault(`retains declared entity ${JSON.stringify(row.entity)}`);
    }
    if (retainedEntityByName.has(row.entity)) {
      throw retainedRegistryFault(`repeats entity ${JSON.stringify(row.entity)}`);
    }
    retainedEntityByName.set(row.entity, row);
  }
  // Declared and retained tables are one physical namespace.
  const realizedByTable = entityTableIndex([
    ...input.prior,
    ...retainedEntities.map((row) => row.declaration),
  ]);
  const retainedEntityByTable = new Map(
    retainedEntities.map((row) => [row.entity.toLowerCase(), row]),
  );
  const realizedDeclaration = (entity: string): EntityStatement | undefined =>
    priorByName.get(entity) ?? retainedEntityByName.get(entity)?.declaration;

  const retainedByEntity = new Map<string, Map<string, RetainedField>>();
  for (const row of input.retained) {
    const declaration = realizedDeclaration(row.entity);
    if (declaration === undefined) {
      throw retainedRegistryFault(`names undeclared entity ${JSON.stringify(row.entity)}`);
    }
    if (Object.hasOwn(declaration.fields, row.field)) {
      throw retainedRegistryFault(
        `retains declared field ${JSON.stringify(`${row.entity}.${row.field}`)}`,
      );
    }
    let fields = retainedByEntity.get(row.entity);
    if (fields === undefined) {
      fields = new Map();
      retainedByEntity.set(row.entity, fields);
    }
    if (fields.has(row.field)) {
      throw retainedRegistryFault(`repeats ${JSON.stringify(`${row.entity}.${row.field}`)}`);
    }
    fields.set(row.field, row);
  }

  const targetByName = new Map(input.target.map((entity) => [entity.name, entity]));
  const { entityTo, entityFrom, fieldTo } = renameMaps(renames);
  for (const rename of renames) {
    if (rename.kind !== "entity") continue;
    const refuse = (reason: Parameters<typeof shapeRenameRefusal>[0], detail: string): never => {
      throw shapeRenameRefusal(
        reason,
        `entity rename ${rename.from} to ${rename.to}: ${detail}`,
        rename,
      );
    };
    if (realizedDeclaration(rename.from) === undefined)
      refuse("missing-from", `${rename.from} is neither declared nor retained`);
    if (targetByName.has(rename.from))
      refuse("from-still-present", `the target still declares ${rename.from}`);
    if (!targetByName.has(rename.to))
      refuse("missing-to", `the target does not declare ${rename.to}`);
    if (priorByName.has(rename.to))
      refuse("to-already-existed", `${rename.to} is already declared`);
    const holder = realizedByTable.get(rename.to.toLowerCase());
    if (holder !== undefined && holder.name !== rename.from) {
      refuse(
        "to-retained",
        `the retained entity ${holder.name} holds the name or table of ${rename.to}`,
      );
    }
  }
  for (const rename of renames) {
    if (rename.kind !== "field") continue;
    const refuse = (reason: Parameters<typeof shapeRenameRefusal>[0], detail: string): never => {
      throw shapeRenameRefusal(
        reason,
        `field rename ${rename.entity}.${rename.from} to ${rename.to}: ${detail}`,
        rename,
      );
    };
    const next = targetByName.get(rename.entity);
    if (next === undefined)
      return refuse("missing-entity", `the target does not declare ${rename.entity}`);
    const source = entityFrom.get(rename.entity) ?? rename.entity;
    const declaration = realizedDeclaration(source);
    const from =
      (declaration === undefined ? undefined : fieldOf(declaration.fields, rename.from)) ??
      retainedByEntity.get(source)?.get(rename.from)?.declaration;
    if (declaration === undefined || from === undefined) {
      return refuse("missing-from", `${rename.from} is neither declared nor retained`);
    }
    if (fieldOf(next.fields, rename.from) !== undefined) {
      refuse("from-still-present", `the target still declares ${rename.from}`);
    }
    const to = fieldOf(next.fields, rename.to);
    if (to === undefined) return refuse("missing-to", `the target does not declare ${rename.to}`);
    if (fieldOf(declaration.fields, rename.to) !== undefined) {
      refuse("to-already-existed", `${rename.to} is already declared`);
    }
    if (!renameTypesFit(renamedFieldSpec(from, entityTo).type, to.type)) {
      refuse(
        "type-mismatch",
        `${fieldTypeLabel(from.type)} values do not fit ${fieldTypeLabel(to.type)}`,
      );
    }
  }

  const dropRetained = input.dropRetained;
  const dropped = new Set(
    dropRetained === undefined || dropRetained === "all"
      ? []
      : dropRetained.map((row) => retainedKey(row.entity, row.field)),
  );
  const droppedRetained: RetainedField[] = [];
  const retainedAfter = new Map<string, RetainedField>();
  const retainedEntitiesAfter = new Map<string, RetainedEntity>();
  const rowChecks: ShapeRowCheck[] = [];
  let changed = renames.length > 0;
  for (const next of input.target) {
    const source = entityFrom.get(next.name) ?? next.name;
    let declared = priorByName.get(source);
    if (declared === undefined) {
      const retainedEntity = entityFrom.has(next.name)
        ? retainedEntityByName.get(source)
        : retainedEntityByTable.get(next.name.toLowerCase());
      if (retainedEntity === undefined) {
        changed = true;
        continue;
      }
      if (retainedEntity.entity !== source) {
        throw entityCaseRenameRefusal(retainedEntity.entity, next.name);
      }
      // Rebind: the retained table and rows become the declared entity again.
      declared = retainedEntity.declaration;
      changed = true;
    }
    const fieldsTo = fieldTo.get(next.name) ?? new Map<string, string>();
    const renamedOnto = new Set(fieldsTo.values());
    // The declared prior under the target's names.
    const prior = renamedDeclaration(declared, next.name, entityTo, fieldsTo);
    const realizedFields: Record<string, FieldSpec> = { ...prior.fields };
    for (const [field, row] of retainedByEntity.get(source) ?? new Map<string, RetainedField>()) {
      const declaration = renamedFieldSpec(row.declaration, entityTo);
      const to = fieldsTo.get(field);
      if (to !== undefined) {
        // A renamed retained field rebinds under its new name.
        putField(realizedFields, to, declaration);
        continue;
      }
      const target = fieldOf(next.fields, field);
      if (target === undefined) {
        retainedAfter.set(
          retainedKey(next.name, field),
          Object.freeze({ entity: next.name, field, declaration }),
        );
        continue;
      }
      const onto = renamedOnto.has(field);
      if (onto || !renameTypesFit(declaration.type, target.type)) {
        if (dropRetained !== "all" && !dropped.has(retainedKey(next.name, field))) {
          throw retainedCollisionRefusal(next.name, field, declaration.type, target.type, onto);
        }
        // The retained column goes; the declared field is added as a new one
        // or takes the renamed column.
        droppedRetained.push(Object.freeze({ entity: next.name, field, declaration }));
        continue;
      }
      putField(realizedFields, field, declaration);
    }
    const realized: EntityStatement = { stmt: "entity", name: next.name, fields: realizedFields };
    const classification = classifyShapeChange(realized, next);
    if (classification.class !== "identical") {
      changed = true;
      // A rebind's retained declaration was not checked from declarations alone.
      const mappings = valueMappings(classification.changes);
      if (mappings.length > 0) throw valueMappingRefusal(realized, next, mappings);
      for (const change of classification.changes) {
        if (change.kind !== "remove-field") continue;
        retainedAfter.set(
          retainedKey(next.name, change.field),
          Object.freeze({
            entity: next.name,
            field: change.field,
            declaration: fieldOf(prior.fields, change.field)!,
          }),
        );
      }
    }
    // A redeclared retained field can equal its retained declaration and still
    // be newly required against the prior declared entity, so checks always run.
    rowChecks.push(...rowChecksFor(prior, realized, next));
  }
  // Entities the target does not declare: removed now, or retained before. A
  // retained entity rebound under its table name above is declared again, and
  // a renamed one is declared under its new name.
  const rebound = new Set(input.target.map((entity) => entity.name.toLowerCase()));
  for (const entity of [
    ...input.prior.map((declaration) => ({ entity: declaration.name, declaration })),
    ...retainedEntities,
  ]) {
    if (
      targetByName.has(entity.entity) ||
      entityTo.has(entity.entity) ||
      rebound.has(entity.entity.toLowerCase())
    ) {
      continue;
    }
    if (priorByName.has(entity.entity)) changed = true;
    // Only the fields describe the table; relations, title and access have no physical effect.
    retainedEntitiesAfter.set(
      entity.entity,
      Object.freeze({
        entity: entity.entity,
        declaration: renamedDeclaration(entity.declaration, entity.entity, entityTo),
      }),
    );
    for (const [field, row] of retainedByEntity.get(entity.entity) ?? []) {
      retainedAfter.set(
        retainedKey(entity.entity, field),
        Object.freeze({
          ...row,
          declaration: renamedFieldSpec(row.declaration, entityTo),
        }),
      );
    }
  }

  const retainedBefore = sortedRetained(input.retained);
  const after = sortedRetained(retainedAfter.values());
  const entitiesBefore = sortedRetainedEntities(retainedEntities);
  const entitiesAfter = sortedRetainedEntities(retainedEntitiesAfter.values());
  const retainedFor = (rows: readonly RetainedField[], entity: string) =>
    rows.filter((row) => row.entity === entity);
  const retainedPhysical = (rows: readonly RetainedEntity[], fields: readonly RetainedField[]) =>
    rows.map((row) => physicalEntity(row.declaration, retainedFor(fields, row.entity)));
  const physicalCurrent = Object.freeze([
    ...input.prior.map((entity) =>
      physicalEntity(entity, retainedFor(retainedBefore, entity.name)),
    ),
    ...retainedPhysical(entitiesBefore, retainedBefore),
  ]);
  const droppedKeys = new Set(droppedRetained.map((row) => retainedKey(row.entity, row.field)));
  return Object.freeze({
    changed: changed || after.length !== retainedBefore.length,
    renames,
    retainedBefore,
    retainedAfter: after,
    retainedEntitiesBefore: entitiesBefore,
    retainedEntitiesAfter: entitiesAfter,
    droppedRetained: sortedRetained(droppedRetained),
    rowChecks: Object.freeze(rowChecks),
    physicalCurrent,
    physicalBefore: renamedPhysical(physicalCurrent, entityTo, fieldTo, droppedKeys),
    physicalAfter: Object.freeze([
      ...input.target.map((entity) => physicalEntity(entity, retainedFor(after, entity.name))),
      ...retainedPhysical(entitiesAfter, after),
    ]),
  });
}
