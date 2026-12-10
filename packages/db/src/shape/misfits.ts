import type { EntityStatement, FieldSpec, FieldType, JsonValue } from "@karst/nf-core";
import { snapshotJsonValue } from "@karst/nf-core";

import { ShapePlanCandidateDisposition, shapePlanErrorMetadata } from "./refusal";
import type { RetainedField, ShapeRowCheck, ShapeTransition } from "./transition";
import { validate } from "./validate";

/**
 * Misfit rows and the rules that resolve them. Pure: no IO.
 *
 * A misfit is a target rule that existing rows may violate, or a retained
 * column a declared field collides with. Its options are rules over rows; a
 * person picks one per misfit, and activation applies the picked rule to
 * whatever rows match when it runs. Every value here is JSON-serializable.
 *
 * Example: r2 appended `"archived"` to `Todo.status` and 3 rows hold it. Undo
 * to r1 has one misfit `enum/Todo/status/archived` with the options
 * `map-value` to each r1 value and `delete-rows` (and, for a multiple enum,
 * `remove-value`). The rule
 * `{ misfit: "enum/Todo/status/archived", action: "map-value", to: "done" }`
 * maps every row that holds `"archived"` at activation, including one archived
 * after the assessment.
 */

/**
 * - `enum`: rows hold `value`, which the target enum no longer allows; for a
 *   multiple enum, rows whose set holds it.
 * - `not-null`: the field becomes required without a default and rows hold NULL
 *   (every row when the column is new).
 * - `unique`: the field becomes unique and rows hold duplicate values.
 * - `retained-collision`: a retained column of another type has the declared
 *   field's name (KST_RETAINED_FIELD_COLLISION).
 * - `removed-data`: the transition retains a field or entity whose storage
 *   holds values, and `data.database.removedData` is `"delete"`.
 *   `field` is `""` for a whole entity. Its one option deletes the storage
 *   after the predecessor drains; cancelling the transition keeps it.
 */
export type ShapeMisfitKind =
  | "enum"
  | "not-null"
  | "unique"
  | "retained-collision"
  | "removed-data";

/** Field kinds a person can type a `set-value` value for. Dates are epoch milliseconds. */
export type ShapeSetValueInput = "string" | "number" | "boolean" | "date" | "json";

export type ShapeMisfitOption =
  /**
   * `enum`: set the rows holding the removed value to `to`, a target value; in a multiple enum's
   * set, replace it with `to`, each value once.
   */
  | { readonly action: "map-value"; readonly to: string }
  /** `enum` of a multiple enum: drop the value from each set; a set left empty is NULL. */
  | { readonly action: "remove-value" }
  /** `not-null` on an enum field: set the NULLs to `value`, a target value. */
  | { readonly action: "set-value"; readonly value: string }
  /** `not-null`: set the NULLs to a person-supplied value of kind `input`. */
  | { readonly action: "set-value"; readonly input: ShapeSetValueInput }
  /**
   * `not-null` on a multiple enum: set the NULLs to a person-chosen set, a non-empty array of
   * `values`, each once.
   */
  | {
      readonly action: "set-value";
      readonly input: "values";
      readonly values: readonly string[];
    }
  /** `enum`, `not-null`: delete the rows that violate the rule. */
  | { readonly action: "delete-rows" }
  /** `unique`: keep the row with the lowest id of each duplicate value; delete the rest. */
  | { readonly action: "keep-one"; readonly keep: "lowest-id" }
  /** `retained-collision`: drop the retained column and its values; the declared field starts empty. */
  | { readonly action: "delete-retained-column" }
  /** `removed-data`: drop the removed column or table once the predecessor drains. */
  | { readonly action: "delete-removed" };

export interface ShapeMisfit {
  /** Stable identity from (kind, entity, field[, value]); see {@link shapeMisfitId}. */
  readonly id: string;
  readonly kind: ShapeMisfitKind;
  readonly entity: string;
  /** `""` only for a `removed-data` misfit of a whole entity. */
  readonly field: string;
  /** `enum`: the removed value the rows hold. */
  readonly value?: string;
  /** `retained-collision`: the retained column's type and the declared type, as labels. */
  readonly retainedType?: string;
  readonly declaredType?: string;
  readonly options: readonly ShapeMisfitOption[];
}

/** Rows of `entity` whose `field` references rows a delete option would delete. */
export interface ShapeDeleteBlock {
  readonly entity: string;
  readonly field: string;
  readonly rows: number;
}

/**
 * An option counted against the database: `rows` is how many rows it changes
 * (`map-value`, `set-value`), deletes (`delete-rows`, `keep-one`) or clears
 * (`delete-retained-column`, `delete-removed`) if it ran on the assessed rows.
 */
export type AssessedShapeMisfitOption = ShapeMisfitOption & { readonly rows: number };

/**
 * A misfit counted against the database. `rows` is the number of violating
 * rows: for `unique`, every row of a duplicate group, while `keep-one` deletes
 * all but one of each; for `retained-collision`, the rows with a value in the
 * retained column; for `removed-data`, the rows of the removed entity or the
 * rows with a value in the removed column. A delete option that `ON DELETE RESTRICT` references would
 * block is omitted, and `blockedBy` names those references; for a removed entity, those are the
 * reference values of storage retained outside the transition, which would keep its table.
 */
export interface AssessedShapeMisfit extends ShapeMisfit {
  readonly options: readonly AssessedShapeMisfitOption[];
  readonly rows: number;
  readonly blockedBy?: readonly ShapeDeleteBlock[];
  /**
   * Value options (`map-value`, `set-value`) omitted because they would write
   * one value of a unique field into several rows, or into a row while another
   * row holds it.
   */
  readonly duplicating?: readonly ShapeMisfitOption[];
  /**
   * `enum` of a required multiple enum: the rows whose set holds no target value, which
   * `remove-value` would leave without one, so it is omitted.
   */
  readonly emptying?: number;
}

/**
 * One person-chosen rule: the misfit it resolves, the action, and its value.
 * `rowRules` lists are sorted by `misfit` with at most one rule per misfit.
 */
export type ShapeRowRule =
  | { readonly misfit: string; readonly action: "map-value"; readonly to: string }
  | { readonly misfit: string; readonly action: "remove-value" }
  | { readonly misfit: string; readonly action: "set-value"; readonly value: JsonValue }
  | { readonly misfit: string; readonly action: "delete-rows" }
  | { readonly misfit: string; readonly action: "keep-one" }
  | { readonly misfit: string; readonly action: "delete-retained-column" }
  | { readonly misfit: string; readonly action: "delete-removed" };

/** A rule bound to the misfit it resolves in one derived transition. */
export interface BoundShapeRowRule {
  readonly rule: ShapeRowRule;
  readonly misfit: ShapeMisfit;
}

/**
 * What activation executes for one bound rule, in rule order, before the row
 * checks. `existing` says whether the column exists before the transition;
 * `default` is the unique check's declared default, which NULLs count as.
 */
export type ShapeRowRuleStep =
  | {
      readonly kind: "drop-retained-column";
      readonly misfit: string;
      readonly entity: string;
      readonly field: string;
      readonly declaration: FieldSpec;
    }
  | {
      readonly kind: "map-value";
      readonly misfit: string;
      readonly entity: string;
      readonly field: string;
      readonly from: string;
      readonly to: string;
      /** A multiple enum's target values, in order: the set is rewritten in this order. */
      readonly values?: readonly string[];
    }
  | {
      /** Drop `value` from a multiple enum's sets, rewritten in `values` order; empty is NULL. */
      readonly kind: "remove-value";
      readonly misfit: string;
      readonly entity: string;
      readonly field: string;
      readonly value: string;
      readonly values: readonly string[];
    }
  | {
      readonly kind: "set-value";
      readonly misfit: string;
      readonly entity: string;
      readonly field: string;
      readonly value: JsonValue;
      readonly existing: boolean;
    }
  | {
      readonly kind: "delete-rows";
      readonly misfit: string;
      readonly entity: string;
      readonly field: string;
      /**
       * `equals`: rows holding `value`; `includes`: rows whose set holds `value`; `null`: rows
       * holding NULL; `all`: every row.
       */
      readonly where: "equals" | "includes" | "null" | "all";
      readonly value?: string;
    }
  | {
      readonly kind: "keep-one";
      readonly misfit: string;
      readonly entity: string;
      readonly field: string;
      readonly existing: boolean;
      readonly default?: JsonValue;
    }
  | {
      /**
       * Mark the newly retained column (`field`) or table (`field` `""`) for
       * the cleanup owner to drop after the predecessor drains. Nothing is
       * dropped in the activation transaction.
       */
      readonly kind: "drop-removed";
      readonly misfit: string;
      readonly entity: string;
      readonly field: string;
    };

export type ShapeRowRuleRefusalReason =
  | "malformed"
  | "unknown-misfit"
  | "invalid-option"
  | "delete-blocked"
  | "creates-duplicates"
  /** `remove-value` would leave a required multiple enum without a value. */
  | "empties-required"
  /** Admission: the misfits exceed what one confirmation can list. */
  | "confirmation-too-large";

/**
 * KST_SHAPE_ROW_RULE_INVALID: a row rule is malformed, names no misfit of the transition, picks
 * an option the misfit does not offer, deletes rows a reference still names,
 * or writes a value into a unique field that another row holds or that it
 * writes into several rows. `malformed` is permanent: the same rules always
 * refuse. The other reasons depend on rows and may pass once they change.
 */
export function shapeRowRuleRefusal(
  reason: ShapeRowRuleRefusalReason,
  detail: string,
  misfit?: string,
  blockedBy?: readonly ShapeDeleteBlock[],
): Error {
  return Object.assign(new Error(`KST_SHAPE_ROW_RULE_INVALID: ${detail}`), {
    ...shapePlanErrorMetadata("KST_SHAPE_ROW_RULE_INVALID"),
    candidateDisposition:
      reason === "malformed"
        ? ShapePlanCandidateDisposition.Permanent
        : ShapePlanCandidateDisposition.Transient,
    fault: "user" as const,
    repair: Object.freeze({
      id: "resolve-shape-row-rule" as const,
      params: Object.freeze({
        reason,
        ...(misfit === undefined ? {} : { misfit }),
        ...(blockedBy === undefined
          ? {}
          : { blockedBy: Object.freeze(blockedBy.map((block) => Object.freeze({ ...block }))) }),
      }),
    }),
  });
}

const KINDS: ReadonlySet<string> = new Set([
  "enum",
  "not-null",
  "unique",
  "retained-collision",
  "removed-data",
]);

const LONE_SURROGATE = /\p{Cs}/u;

/**
 * The misfit id: kind, entity, field and, for `enum`, the removed value, each
 * URI-component encoded and joined by `/`. A `removed-data` misfit of a whole
 * entity has an empty field: `removed-data/Todo/`. Counts are not identity. A part
 * that is not well-formed Unicode (a lone surrogate, which declarations do not
 * forbid) has no id: KST_SHAPE_ROW_RULE_INVALID `malformed`.
 */
export function shapeMisfitId(misfit: {
  readonly kind: ShapeMisfitKind;
  readonly entity: string;
  readonly field: string;
  readonly value?: string;
}): string {
  const parts = [misfit.kind, misfit.entity, misfit.field];
  if (misfit.kind === "enum") parts.push(misfit.value ?? "");
  if (parts.some((part) => LONE_SURROGATE.test(part))) {
    throw shapeRowRuleRefusal(
      "malformed",
      `misfit ${misfit.kind} of ${misfit.entity}.${misfit.field} names text that is not well-formed Unicode`,
    );
  }
  return parts.map(encodeURIComponent).join("/");
}

/** Decode a misfit id, or undefined when it is not one {@link shapeMisfitId} returns. */
export function parseShapeMisfitId(id: string):
  | {
      readonly kind: ShapeMisfitKind;
      readonly entity: string;
      readonly field: string;
      readonly value?: string;
    }
  | undefined {
  if (typeof id !== "string" || LONE_SURROGATE.test(id)) return undefined;
  const parts = id.split("/");
  let decoded: string[];
  try {
    decoded = parts.map((part) => decodeURIComponent(part));
  } catch {
    return undefined;
  }
  const [kind, entity, field, value] = decoded;
  if (
    kind === undefined ||
    !KINDS.has(kind) ||
    entity === undefined ||
    entity.length === 0 ||
    field === undefined ||
    (field.length === 0 && kind !== "removed-data")
  ) {
    return undefined;
  }
  if (parts.length !== (kind === "enum" ? 4 : 3)) return undefined;
  const parsed = Object.freeze({
    kind: kind as ShapeMisfitKind,
    entity,
    field,
    ...(kind === "enum" ? { value: value! } : {}),
  });
  // Exactly the canonical encoding, so one misfit has one id.
  return shapeMisfitId(parsed) === id ? parsed : undefined;
}

function fieldTypeLabel(type: FieldType): string {
  if (type.kind === "reference") return `reference(${type.entity})`;
  if (type.kind === "enum") return `enum(${type.values.join("|")})`;
  return type.kind;
}

const SETTABLE: ReadonlySet<string> = new Set(["string", "number", "boolean", "date", "json"]);

function notNullOptions(spec: FieldSpec): readonly ShapeMisfitOption[] {
  const set: ShapeMisfitOption[] =
    spec.type.kind === "enum"
      ? spec.type.values.map((value) => Object.freeze({ action: "set-value" as const, value }))
      : spec.type.kind === "enum-set"
        ? [
            Object.freeze({
              action: "set-value" as const,
              input: "values" as const,
              values: Object.freeze([...spec.type.values]),
            }),
          ]
        : SETTABLE.has(spec.type.kind)
          ? [
              Object.freeze({
                action: "set-value" as const,
                input: spec.type.kind as ShapeSetValueInput,
              }),
            ]
          : [];
  return Object.freeze([...set, Object.freeze({ action: "delete-rows" as const })]);
}

function misfit(
  fields: Omit<ShapeMisfit, "id" | "options">,
  options: readonly ShapeMisfitOption[],
): ShapeMisfit {
  return Object.freeze({
    id: shapeMisfitId(fields),
    ...fields,
    options: Object.freeze([...options]),
  });
}

function targetField(target: readonly EntityStatement[], entity: string, field: string): FieldSpec {
  const spec = target.find((candidate) => candidate.name === entity)?.fields[field];
  if (spec === undefined) {
    throw new TypeError(`shape misfits: ${entity}.${field} is not a target field`);
  }
  return spec;
}

/**
 * The fields and entities a transition newly retains: each is a `removed-data`
 * misfit, `field` `""` for a whole entity. A newly retained entity's earlier
 * retained fields go with its table and are not listed apart.
 */
function removedStorage(
  transition: Pick<
    ShapeTransition,
    | "renames"
    | "retainedBefore"
    | "retainedAfter"
    | "retainedEntitiesBefore"
    | "retainedEntitiesAfter"
  >,
): readonly Readonly<{ entity: string; field: string }>[] {
  const key = (entity: string, field: string) => `${entity}\u0000${field}`;
  // `retainedAfter` has target names: a retained field of a renamed entity moved
  // to its new name and is not newly retained. A renamed field or entity is
  // declared after the transition, so it is never listed.
  const entityTo = new Map(
    transition.renames.flatMap((rename) =>
      rename.kind === "entity" ? [[rename.from, rename.to] as const] : [],
    ),
  );
  const fieldsBefore = new Set(
    transition.retainedBefore.map((row) => key(entityTo.get(row.entity) ?? row.entity, row.field)),
  );
  const entitiesBefore = new Set(transition.retainedEntitiesBefore.map((row) => row.entity));
  const entitiesAfter = new Set(transition.retainedEntitiesAfter.map((row) => row.entity));
  return [
    ...transition.retainedAfter
      .filter(
        (row) => !fieldsBefore.has(key(row.entity, row.field)) && !entitiesAfter.has(row.entity),
      )
      .map((row) => Object.freeze({ entity: row.entity, field: row.field })),
    ...transition.retainedEntitiesAfter
      .filter((row) => !entitiesBefore.has(row.entity))
      .map((row) => Object.freeze({ entity: row.entity, field: "" })),
  ];
}

/**
 * Every misfit a derived transition may have, with its options, sorted by id.
 * Rows are not counted: a misfit no row violates is still listed. `target` is
 * the transition's target declarations; derive with `dropRetained: "all"` to
 * list retained collisions as misfits instead of refusing KST_RETAINED_FIELD_COLLISION. Every
 * removal is listed as `removed-data`, whatever `data.database.removedData`
 * says: admission asks only under `"delete"`, and activation binds a confirmed
 * `delete-removed` rule against this list.
 */
export function listShapeMisfits(
  transition: ShapeTransition,
  target: readonly EntityStatement[],
): readonly ShapeMisfit[] {
  const misfits: ShapeMisfit[] = [];
  for (const removed of removedStorage(transition)) {
    misfits.push(
      misfit({ kind: "removed-data", ...removed }, [
        Object.freeze({ action: "delete-removed" as const }),
      ]),
    );
  }
  for (const row of transition.droppedRetained) {
    const declared = targetField(target, row.entity, row.field);
    misfits.push(
      misfit(
        {
          kind: "retained-collision",
          entity: row.entity,
          field: row.field,
          retainedType: fieldTypeLabel(row.declaration.type),
          declaredType: fieldTypeLabel(declared.type),
        },
        [Object.freeze({ action: "delete-retained-column" as const })],
      ),
    );
  }
  for (const check of transition.rowChecks) {
    const spec = targetField(target, check.entity, check.field);
    switch (check.check) {
      case "fill-default":
        // Activation fills the NULLs from the declared default.
        break;
      case "not-null":
        misfits.push(
          misfit(
            { kind: "not-null", entity: check.entity, field: check.field },
            notNullOptions(spec),
          ),
        );
        break;
      case "unique":
        misfits.push(
          misfit({ kind: "unique", entity: check.entity, field: check.field }, [
            Object.freeze({ action: "keep-one" as const, keep: "lowest-id" as const }),
          ]),
        );
        break;
      case "enum": {
        const values =
          spec.type.kind === "enum" || spec.type.kind === "enum-set" ? spec.type.values : [];
        for (const value of check.removed) {
          misfits.push(
            misfit({ kind: "enum", entity: check.entity, field: check.field, value }, [
              ...values.map((to) => Object.freeze({ action: "map-value" as const, to })),
              ...(spec.type.kind === "enum-set"
                ? [Object.freeze({ action: "remove-value" as const })]
                : []),
              Object.freeze({ action: "delete-rows" as const }),
            ]),
          );
        }
        break;
      }
    }
  }
  return Object.freeze(
    misfits.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0)),
  );
}

const RULE_ACTIONS: Readonly<Record<ShapeRowRule["action"], readonly ShapeMisfitKind[]>> =
  Object.freeze({
    "map-value": ["enum"],
    "remove-value": ["enum"],
    "set-value": ["not-null"],
    "delete-rows": ["enum", "not-null"],
    "keep-one": ["unique"],
    "delete-retained-column": ["retained-collision"],
    "delete-removed": ["removed-data"],
  });

/**
 * The JSON value with every object's keys sorted by code unit, frozen. Stores
 * such as jsonb reorder keys; canonical order makes a stored rule equal the
 * supplied one.
 */
function canonicalJsonValue(value: JsonValue): JsonValue {
  if (Array.isArray(value)) return Object.freeze(value.map(canonicalJsonValue));
  if (value !== null && typeof value === "object") {
    const record = value as Readonly<Record<string, JsonValue>>;
    return Object.freeze(
      Object.fromEntries(
        Object.keys(record)
          .sort()
          .map((key) => [key, canonicalJsonValue(record[key]!)]),
      ),
    );
  }
  return value;
}

function ownRule(value: unknown, index: number): ShapeRowRule {
  const malformed = (detail: string): never => {
    throw shapeRowRuleRefusal("malformed", `row rule ${index} ${detail}`);
  };
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return malformed("is not an object");
  // Read each field once: the record is untrusted and may have getters.
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const action = record.action;
  const misfitId = record.misfit;
  const to = record.to;
  const supplied = record.value;
  if (typeof action !== "string" || !Object.hasOwn(RULE_ACTIONS, action)) {
    return malformed("has an unknown action");
  }
  const expected = [
    "action",
    "misfit",
    ...(action === "map-value" ? ["to"] : action === "set-value" ? ["value"] : []),
  ].sort();
  if (keys.length !== expected.length || keys.some((key, at) => key !== expected[at])) {
    return malformed(`has keys other than ${expected.join(", ")}`);
  }
  const parsed = typeof misfitId === "string" ? parseShapeMisfitId(misfitId) : undefined;
  if (parsed === undefined) return malformed("names no misfit id");
  const misfit = misfitId as string;
  if (!RULE_ACTIONS[action as ShapeRowRule["action"]].includes(parsed.kind)) {
    throw shapeRowRuleRefusal(
      "invalid-option",
      `${action} does not resolve a ${parsed.kind} misfit`,
      misfit,
    );
  }
  switch (action as ShapeRowRule["action"]) {
    case "map-value":
      if (typeof to !== "string") return malformed("maps to a non-string value");
      return Object.freeze({ misfit, action: "map-value", to });
    case "set-value": {
      const snapshot = snapshotJsonValue(supplied);
      if (!snapshot.ok || snapshot.value === null)
        return malformed("sets a value that is not non-null JSON");
      return Object.freeze({
        misfit,
        action: "set-value",
        value: canonicalJsonValue(snapshot.value as JsonValue),
      });
    }
    case "remove-value":
      return Object.freeze({ misfit, action: "remove-value" });
    case "delete-rows":
      return Object.freeze({ misfit, action: "delete-rows" });
    case "keep-one":
      return Object.freeze({ misfit, action: "keep-one" });
    case "delete-retained-column":
      return Object.freeze({ misfit, action: "delete-retained-column" });
    case "delete-removed":
      return Object.freeze({ misfit, action: "delete-removed" });
  }
}

/**
 * Own an untrusted rule list: a non-empty array of exact rule records, each
 * naming a well-formed misfit id with an action for its kind, sorted by misfit
 * with one rule per misfit. A `set-value` value is copied with its object keys
 * sorted. Refuses KST_SHAPE_ROW_RULE_INVALID (`malformed`, or `invalid-option` for an action of
 * another misfit kind).
 */
export function ownShapeRowRules(value: unknown): readonly ShapeRowRule[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw shapeRowRuleRefusal("malformed", "row rules are not a non-empty array");
  }
  // A hole reads as undefined, which is not a rule.
  const rules = Array.from(value as readonly unknown[], (entry, index) => ownRule(entry, index));
  for (let at = 1; at < rules.length; at++) {
    if (!(rules[at - 1]!.misfit < rules[at]!.misfit)) {
      throw shapeRowRuleRefusal(
        "malformed",
        "row rules are not sorted by misfit with one rule per misfit",
      );
    }
  }
  return Object.freeze(rules);
}

/**
 * The canonical text of a rule list: equal lists have equal keys, whatever the
 * key order of a `set-value` object value. Absent and empty are equal.
 */
export function shapeRowRulesKey(rules: readonly ShapeRowRule[] | undefined): string {
  if (rules === undefined || rules.length === 0) return "";
  return JSON.stringify(
    rules.map((rule) => {
      switch (rule.action) {
        case "map-value":
          return { misfit: rule.misfit, action: rule.action, to: rule.to };
        case "set-value":
          return {
            misfit: rule.misfit,
            action: rule.action,
            value: canonicalJsonValue(rule.value),
          };
        default:
          return { misfit: rule.misfit, action: rule.action };
      }
    }),
  );
}

/**
 * Validate a person-supplied `set-value` value as a declared default of the option's field type
 * would be: a multiple enum's, a non-empty array of its listed values, each once.
 */
function validSetValue(
  misfit: ShapeMisfit,
  option: Extract<ShapeMisfitOption, { readonly input: unknown }>,
  value: JsonValue,
): boolean {
  // An empty set is stored as NULL, which the field the misfit makes required cannot hold.
  if (option.input === "values" && (!Array.isArray(value) || value.length === 0)) return false;
  const spec: FieldSpec = {
    type:
      option.input === "values"
        ? { kind: "enum-set", values: [...option.values] }
        : { kind: option.input },
    default: value,
  };
  return validate(
    { stmt: "entity", name: misfit.entity, fields: { [misfit.field]: spec } },
    "insert",
    {},
  ).ok;
}

function offers(misfit: ShapeMisfit, rule: ShapeRowRule): boolean {
  return misfit.options.some((option) => {
    if (option.action !== rule.action) return false;
    if (rule.action === "map-value") return option.action === "map-value" && option.to === rule.to;
    if (rule.action === "set-value" && option.action === "set-value") {
      return "value" in option
        ? option.value === rule.value
        : validSetValue(misfit, option, rule.value);
    }
    return true;
  });
}

/**
 * Bind owned rules to the misfits of one transition. A rule must pick an
 * option its misfit offers (KST_SHAPE_ROW_RULE_INVALID `invalid-option`). A rule naming no
 * listed misfit refuses KST_SHAPE_ROW_RULE_INVALID `unknown-misfit` under `unknown: "refuse"`
 * (admission, against the assessed misfits) and is skipped under
 * `unknown: "skip"` (activation: the rows no longer need it).
 */
export function bindShapeRowRules(
  misfits: readonly ShapeMisfit[],
  rules: readonly ShapeRowRule[],
  options: { readonly unknown: "refuse" | "skip" },
): readonly BoundShapeRowRule[] {
  const byId = new Map(misfits.map((entry) => [entry.id, entry]));
  const bound: BoundShapeRowRule[] = [];
  for (const rule of rules) {
    const target = byId.get(rule.misfit);
    if (target === undefined) {
      if (options.unknown === "skip") continue;
      throw shapeRowRuleRefusal(
        "unknown-misfit",
        `row rule names no misfit ${rule.misfit}`,
        rule.misfit,
      );
    }
    if (!offers(target, rule)) {
      throw shapeRowRuleRefusal(
        "invalid-option",
        `${rule.action} is not an option of misfit ${rule.misfit}`,
        rule.misfit,
      );
    }
    bound.push(Object.freeze({ rule, misfit: target }));
  }
  return Object.freeze(bound);
}

/**
 * Bind person-chosen rules to assessed misfits (admission). A choice the
 * assessment omitted refuses with its reason: a delete that references block
 * `delete-blocked` with `blockedBy`, a value that would duplicate a unique
 * value `creates-duplicates`, a `remove-value` that would empty a required set
 * `empties-required`; any other choice that is not an option
 * `invalid-option`, and a rule for a misfit the assessment does not list
 * `unknown-misfit` (KST_SHAPE_ROW_RULE_INVALID).
 */
export function bindAssessedShapeRowRules(
  misfits: readonly AssessedShapeMisfit[],
  rules: readonly ShapeRowRule[],
): readonly BoundShapeRowRule[] {
  const byId = new Map(misfits.map((entry) => [entry.id, entry]));
  for (const rule of rules) {
    const target = byId.get(rule.misfit);
    if (target === undefined || offers(target, rule)) continue;
    if (
      (rule.action === "delete-rows" ||
        rule.action === "keep-one" ||
        rule.action === "delete-removed") &&
      target.blockedBy !== undefined
    ) {
      throw shapeRowRuleRefusal(
        "delete-blocked",
        `${rule.action} of misfit ${rule.misfit} would delete rows that references still name`,
        rule.misfit,
        target.blockedBy,
      );
    }
    if (rule.action === "remove-value" && target.emptying !== undefined) {
      throw shapeRowRuleRefusal(
        "empties-required",
        `remove-value of misfit ${rule.misfit} would leave ${target.emptying} rows of required field ${target.entity}.${target.field} without a value`,
        rule.misfit,
      );
    }
    if (
      target.duplicating !== undefined &&
      offers({ ...target, options: target.duplicating }, rule)
    ) {
      throw shapeRowRuleRefusal(
        "creates-duplicates",
        `${rule.action} of misfit ${rule.misfit} would write a value of a unique field that another row holds`,
        rule.misfit,
      );
    }
  }
  return bindShapeRowRules(misfits, rules, { unknown: "refuse" });
}

/** The retained collisions the rules drop, for `deriveShapeTransition({ dropRetained })`. */
export function shapeRowRuleDrops(
  rules: readonly ShapeRowRule[],
): readonly Readonly<{ entity: string; field: string }>[] {
  return Object.freeze(
    rules.flatMap((rule) => {
      if (rule.action !== "delete-retained-column") return [];
      const parsed = parseShapeMisfitId(rule.misfit);
      return parsed === undefined
        ? []
        : [Object.freeze({ entity: parsed.entity, field: parsed.field })];
    }),
  );
}

function checkFor(
  checks: readonly ShapeRowCheck[],
  kind: "not-null" | "unique",
  entity: string,
  field: string,
): ShapeRowCheck {
  const check = checks.find(
    (candidate) =>
      candidate.check === kind && candidate.entity === entity && candidate.field === field,
  );
  if (check === undefined)
    throw new TypeError(`shape misfits: no ${kind} check for ${entity}.${field}`);
  return check;
}

/**
 * Bind rules to a derived transition and lower them to activation steps.
 * Rules for misfits the transition no longer has are skipped.
 */
export function shapeRowRuleSteps(
  transition: ShapeTransition,
  target: readonly EntityStatement[],
  rules: readonly ShapeRowRule[],
): readonly ShapeRowRuleStep[] {
  if (rules.length === 0) return Object.freeze([]);
  const dropped = new Map<string, RetainedField>(
    transition.droppedRetained.map((row) => [`${row.entity}\u0000${row.field}`, row]),
  );
  const bound = bindShapeRowRules(listShapeMisfits(transition, target), rules, { unknown: "skip" });
  return Object.freeze(
    bound.map(({ rule, misfit: resolved }): ShapeRowRuleStep => {
      const { entity, field } = resolved;
      const base = { misfit: resolved.id, entity, field };
      // A multiple enum's value steps rewrite its set in the target's value order.
      const type = resolved.kind === "enum" ? targetField(target, entity, field).type : undefined;
      const values = type?.kind === "enum-set" ? type.values : undefined;
      switch (rule.action) {
        case "delete-removed":
          return Object.freeze({ kind: "drop-removed", ...base });
        case "delete-retained-column":
          return Object.freeze({
            kind: "drop-retained-column",
            ...base,
            declaration: dropped.get(`${entity}\u0000${field}`)!.declaration,
          });
        case "map-value":
          return Object.freeze({
            kind: "map-value",
            ...base,
            from: resolved.value!,
            to: rule.to,
            ...(values === undefined ? {} : { values }),
          });
        case "remove-value":
          return Object.freeze({
            kind: "remove-value",
            ...base,
            value: resolved.value!,
            values: values!,
          });
        case "set-value":
          return Object.freeze({
            kind: "set-value",
            ...base,
            value: rule.value,
            existing: checkFor(transition.rowChecks, "not-null", entity, field).existing,
          });
        case "delete-rows":
          return Object.freeze(
            resolved.kind === "enum"
              ? {
                  kind: "delete-rows",
                  ...base,
                  where: values === undefined ? "equals" : "includes",
                  value: resolved.value!,
                }
              : {
                  kind: "delete-rows",
                  ...base,
                  where: checkFor(transition.rowChecks, "not-null", entity, field).existing
                    ? "null"
                    : "all",
                },
          );
        case "keep-one": {
          const check = checkFor(transition.rowChecks, "unique", entity, field);
          return Object.freeze({
            kind: "keep-one",
            ...base,
            existing: check.existing,
            ...(check.check === "unique" && check.default !== undefined
              ? { default: check.default }
              : {}),
          });
        }
      }
    }),
  );
}
