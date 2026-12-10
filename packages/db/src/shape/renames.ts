import type { EntityStatement, FieldSpec, FieldType } from "@karst/nf-core";

import { fieldOf } from "./classify";
import { ShapePlanCandidateDisposition, shapePlanErrorMetadata } from "./refusal";
import type { RetainedEntity, RetainedField } from "./transition";

/**
 * Declared renames of shape transitions. Pure: no IO.
 *
 * A transition that removes `title` and adds `name` of the same kind is either
 * a rename (the values carry over) or two unrelated fields (the old one is
 * retained, the new one starts empty). Activation does exactly what the
 * transition's renames say; a removed and an added field without a rename are
 * unrelated. Admission asks first: {@link listShapeRenameQuestions} lists the
 * pairs that may be renames, and each answer is a rename or "unrelated".
 *
 * Example: r1 declares `Todo { title }`, r2 declares `Todo { name }`. The
 * question `rename/field/Todo/title` offers `{ action: "rename", to: "name" }`
 * and `{ action: "unrelated" }`. Answering rename gives the rename
 * `{ kind: "field", entity: "Todo", from: "title", to: "name" }`; activation
 * renames the column and its values appear under `name`.
 */

/**
 * One rename of a transition. A field rename names its entity by the target's
 * name, after any entity rename in the same transition. `from` is a realized
 * name (declared before, or retained); `to` is a name the target declares.
 */
export type ShapeRename =
  | { readonly kind: "entity"; readonly from: string; readonly to: string }
  | { readonly kind: "field"; readonly entity: string; readonly from: string; readonly to: string };

/**
 * - `malformed`: not a non-empty array of exact rename records with non-empty,
 *   well-formed names, `from` differing from `to`, in canonical order.
 * - `duplicate-from`, `duplicate-to`: two renames out of, or onto, one name.
 * - `missing-entity`: a field rename names an entity the target does not declare.
 * - `missing-from`: `from` is neither declared before nor retained.
 * - `from-still-present`: the target still declares `from`.
 * - `missing-to`: the target does not declare `to`.
 * - `to-already-existed`: `to` was declared before the transition.
 * - `to-retained`: a retained entity holds the name or table of an entity rename's `to`.
 * - `type-mismatch`: a field rename changes the field kind or reference target.
 */
export type ShapeRenameRefusalReason =
  | "malformed"
  | "duplicate-from"
  | "duplicate-to"
  | "missing-entity"
  | "missing-from"
  | "from-still-present"
  | "missing-to"
  | "to-already-existed"
  | "to-retained"
  | "type-mismatch";

const LONE_SURROGATE = /\p{Cs}/u;

function canonicalRename(rename: ShapeRename): ShapeRename {
  return Object.freeze(
    rename.kind === "entity"
      ? { kind: "entity" as const, from: rename.from, to: rename.to }
      : { kind: "field" as const, entity: rename.entity, from: rename.from, to: rename.to },
  );
}

/**
 * KST_SHAPE_RENAMES_INVALID: declared renames are malformed or do not fit the transition.
 * `malformed` is permanent for the same renames; the other reasons depend on
 * the declarations and the retained registry.
 */
export function shapeRenameRefusal(
  reason: ShapeRenameRefusalReason,
  detail: string,
  rename?: ShapeRename,
): Error {
  return Object.assign(new Error(`KST_SHAPE_RENAMES_INVALID: ${detail}`), {
    ...shapePlanErrorMetadata("KST_SHAPE_RENAMES_INVALID"),
    candidateDisposition:
      reason === "malformed" || reason === "duplicate-from" || reason === "duplicate-to"
        ? ShapePlanCandidateDisposition.Permanent
        : ShapePlanCandidateDisposition.Transient,
    fault: "user" as const,
    repair: Object.freeze({
      id: "fix-shape-rename-declaration" as const,
      params: Object.freeze({
        reason,
        ...(rename === undefined ? {} : { rename: canonicalRename(rename) }),
      }),
    }),
  });
}

const name = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && !LONE_SURROGATE.test(value);

function ownRename(value: unknown, index: number): ShapeRename {
  const malformed = (detail: string): never => {
    throw shapeRenameRefusal("malformed", `rename ${index} ${detail}`);
  };
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return malformed("is not an object");
  // Read each field once: the record is untrusted and may have getters.
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  const kind = record.kind;
  const entity = record.entity;
  const from = record.from;
  const to = record.to;
  if (kind !== "entity" && kind !== "field") return malformed("has an unknown kind");
  const expected = kind === "entity" ? ["from", "kind", "to"] : ["entity", "from", "kind", "to"];
  if (keys.length !== expected.length || keys.some((key, at) => key !== expected[at])) {
    return malformed(`has keys other than ${expected.join(", ")}`);
  }
  if (!name(from) || !name(to) || (kind === "field" && !name(entity))) {
    return malformed("names an empty or not well-formed name");
  }
  if (from === to) return malformed("renames a name to itself");
  return kind === "entity"
    ? Object.freeze({ kind, from, to })
    : Object.freeze({ kind, entity: entity as string, from, to });
}

const sortKey = (rename: ShapeRename): readonly string[] =>
  rename.kind === "entity" ? ["entity", "", rename.from] : ["field", rename.entity, rename.from];

function compareKeys(left: readonly string[], right: readonly string[]): number {
  for (let at = 0; at < left.length; at++) {
    if (left[at]! < right[at]!) return -1;
    if (left[at]! > right[at]!) return 1;
  }
  return 0;
}

/**
 * Own an untrusted rename list: a non-empty array of exact rename records in
 * canonical order (entity renames by `from`, then field renames by entity and
 * `from`), one per `from` and one per `to`. Refuses KST_SHAPE_RENAMES_INVALID.
 */
export function ownShapeRenames(value: unknown): readonly ShapeRename[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw shapeRenameRefusal("malformed", "renames are not a non-empty array");
  }
  // A hole reads as undefined, which is not a rename.
  const renames = Array.from(value as readonly unknown[], (entry, index) =>
    ownRename(entry, index),
  );
  for (let at = 1; at < renames.length; at++) {
    const order = compareKeys(sortKey(renames[at - 1]!), sortKey(renames[at]!));
    if (order === 0) {
      throw shapeRenameRefusal("duplicate-from", "two renames rename one name", renames[at]);
    }
    if (order > 0) throw shapeRenameRefusal("malformed", "renames are not in canonical order");
  }
  const targets = new Set<string>();
  for (const rename of renames) {
    const target =
      rename.kind === "entity"
        ? `entity\u0000${rename.to}`
        : `field\u0000${rename.entity}\u0000${rename.to}`;
    if (targets.has(target))
      throw shapeRenameRefusal("duplicate-to", "two renames rename onto one name", rename);
    targets.add(target);
  }
  return Object.freeze(renames);
}

/** The canonical text of a rename list: equal lists have equal keys. Absent and empty are equal. */
export function shapeRenamesKey(renames: readonly ShapeRename[] | undefined): string {
  if (renames === undefined || renames.length === 0) return "";
  return JSON.stringify(renames.map(canonicalRename));
}

/** One answer to a rename question. */
export type ShapeRenameOption =
  | { readonly action: "rename"; readonly to: string }
  | { readonly action: "unrelated" };

/**
 * A pair that may be a rename. `id` is `rename/entity/<from>` or
 * `rename/field/<entity>/<from>`, each part URI-component encoded; `entity`
 * is the target's name of the field's entity. The options rename to each
 * candidate `to`, then `unrelated`. An entity whose name changes only in
 * letter case keeps its table, so "unrelated" is not offered beside such a
 * candidate: two entities cannot share one table.
 */
export interface ShapeRenameQuestion {
  readonly id: string;
  readonly kind: "entity" | "field";
  readonly entity?: string;
  readonly from: string;
  readonly options: readonly ShapeRenameOption[];
}

/** The question id of an entity rename (`entity` undefined) or a field rename. */
export function shapeRenameQuestionId(question: {
  readonly kind: "entity" | "field";
  readonly entity?: string;
  readonly from: string;
}): string {
  const parts =
    question.kind === "entity"
      ? ["rename", "entity", question.from]
      : ["rename", "field", question.entity ?? "", question.from];
  return parts.map(encodeURIComponent).join("/");
}

/** The rename an answer `{ action: "rename", to }` to `question` declares. */
export function shapeRenameOfChoice(question: ShapeRenameQuestion, to: string): ShapeRename {
  return question.kind === "entity"
    ? Object.freeze({ kind: "entity", from: question.from, to })
    : Object.freeze({ kind: "field", entity: question.entity!, from: question.from, to });
}

/** Kind and reference target equal: the values of one fit the other's column. */
export function renameTypesFit(left: FieldType, right: FieldType): boolean {
  if (left.kind !== right.kind) return false;
  return left.kind !== "reference" || right.kind !== "reference" || left.entity === right.entity;
}

/** A field type with its reference target renamed. */
export function renamedFieldType(
  type: FieldType,
  entityTo: ReadonlyMap<string, string>,
): FieldType {
  if (type.kind !== "reference") return type;
  const to = entityTo.get(type.entity);
  return to === undefined ? type : Object.freeze({ ...type, entity: to });
}

/** A field declaration with its reference target renamed. */
export function renamedFieldSpec(
  spec: FieldSpec,
  entityTo: ReadonlyMap<string, string>,
): FieldSpec {
  const type = renamedFieldType(spec.type, entityTo);
  return type === spec.type ? spec : Object.freeze({ ...spec, type });
}

/** Same field names, and per field the same kind, reference target, enum values, optionality and uniqueness. */
function equalFields(
  left: EntityStatement["fields"],
  right: EntityStatement["fields"],
  entityTo: ReadonlyMap<string, string>,
): boolean {
  const leftNames = Object.keys(left).sort();
  const rightNames = Object.keys(right).sort();
  return (
    leftNames.length === rightNames.length &&
    leftNames.every((field, at) => {
      if (field !== rightNames[at]) return false;
      const a = renamedFieldSpec(fieldOf(left, field)!, entityTo);
      const b = fieldOf(right, field)!;
      const values = (type: FieldType) =>
        type.kind === "enum" || type.kind === "enum-set" ? JSON.stringify(type.values) : undefined;
      return (
        renameTypesFit(a.type, b.type) &&
        values(a.type) === values(b.type) &&
        (a.optional === true) === (b.optional === true) &&
        (a.unique === true) === (b.unique === true)
      );
    })
  );
}

const byId = (left: ShapeRenameQuestion, right: ShapeRenameQuestion): number =>
  left.id < right.id ? -1 : left.id > right.id ? 1 : 0;

/**
 * The rename questions of the transition from the realized prior (declared
 * plus retained) to `target`, sorted by id. `renames` are already declared
 * renames: the questions they answer are not listed, and field questions of an
 * entity they rename are listed under the target's name.
 *
 * Only what the prior declares and the target removes is asked about. Retained
 * storage is never a candidate: an old retained field is not offered against
 * every new field of its kind. It is renamed only by a declared rename (a
 * restore's composed renames, or an agent's declaration).
 *
 * - Entity: a declared entity the target does not declare, against each new
 *   target entity with equal fields (kind, reference target, enum values,
 *   optional, unique; references to the pair itself count as equal), or whose
 *   name differs only in letter case. A target entity a retained entity names
 *   is a rebind, not a candidate.
 * - Field: per target entity whose source the prior declares, a declared field
 *   the target does not declare, against each new target field of the same
 *   kind and reference target. A target field that a retained field already
 *   names is a rebind, not a candidate.
 */
export function listShapeRenameQuestions(input: {
  readonly prior: readonly EntityStatement[];
  readonly retained: readonly RetainedField[];
  readonly retainedEntities: readonly RetainedEntity[];
  readonly target: readonly EntityStatement[];
  readonly renames?: readonly ShapeRename[];
}): readonly ShapeRenameQuestion[] {
  const declared =
    input.renames === undefined || input.renames.length === 0 ? [] : ownShapeRenames(input.renames);
  const entityTo = new Map<string, string>();
  const entityFrom = new Map<string, string>();
  const fieldFrom = new Set<string>();
  const fieldTo = new Set<string>();
  for (const rename of declared) {
    if (rename.kind === "entity") {
      entityTo.set(rename.from, rename.to);
      entityFrom.set(rename.to, rename.from);
    } else {
      fieldFrom.add(`${rename.entity}\u0000${rename.from}`);
      fieldTo.add(`${rename.entity}\u0000${rename.to}`);
    }
  }
  const priorByName = new Map(input.prior.map((entity) => [entity.name, entity]));
  const retainedByName = new Map(
    input.retainedEntities.map((row) => [row.entity, row.declaration]),
  );
  const realized = (entity: string): EntityStatement | undefined =>
    priorByName.get(entity) ?? retainedByName.get(entity);
  const targetByName = new Map(input.target.map((entity) => [entity.name, entity]));
  const questions: ShapeRenameQuestion[] = [];

  const removedEntities = [...priorByName.keys()]
    .filter((entity) => !targetByName.has(entity) && !entityTo.has(entity))
    .sort();
  const addedEntities = [...targetByName.keys()]
    .filter((entity) => realized(entity) === undefined && !entityFrom.has(entity))
    .sort();
  for (const from of removedEntities) {
    const declaration = realized(from)!;
    let caseOnly = false;
    const candidates = addedEntities.filter((to) => {
      if (from.toLowerCase() === to.toLowerCase()) {
        caseOnly = true;
        return true;
      }
      return equalFields(
        declaration.fields,
        targetByName.get(to)!.fields,
        new Map([...entityTo, [from, to]]),
      );
    });
    if (candidates.length === 0) continue;
    questions.push(
      Object.freeze({
        id: shapeRenameQuestionId({ kind: "entity", from }),
        kind: "entity" as const,
        from,
        options: Object.freeze([
          ...candidates.map((to) => Object.freeze({ action: "rename" as const, to })),
          ...(caseOnly ? [] : [Object.freeze({ action: "unrelated" as const })]),
        ]),
      }),
    );
  }

  const retainedFields = new Map<string, Map<string, FieldSpec>>();
  for (const row of input.retained) {
    const fields = retainedFields.get(row.entity) ?? new Map<string, FieldSpec>();
    fields.set(row.field, row.declaration);
    retainedFields.set(row.entity, fields);
  }
  for (const next of [...input.target].sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  )) {
    const source = entityFrom.get(next.name) ?? next.name;
    const declaration = priorByName.get(source);
    if (declaration === undefined) continue;
    const retained = retainedFields.get(source) ?? new Map<string, FieldSpec>();
    const realizedFields = new Map<string, FieldSpec>([
      ...Object.entries(declaration.fields),
      ...retained,
    ]);
    const key = (field: string) => `${next.name}\u0000${field}`;
    const removed = Object.keys(declaration.fields)
      .filter((field) => fieldOf(next.fields, field) === undefined && !fieldFrom.has(key(field)))
      .sort();
    const added = Object.keys(next.fields)
      .filter((field) => realizedFields.get(field) === undefined && !fieldTo.has(key(field)))
      .sort();
    for (const from of removed) {
      const type = renamedFieldType(realizedFields.get(from)!.type, entityTo);
      const candidates = added.filter((to) => renameTypesFit(type, fieldOf(next.fields, to)!.type));
      if (candidates.length === 0) continue;
      questions.push(
        Object.freeze({
          id: shapeRenameQuestionId({ kind: "field", entity: next.name, from }),
          kind: "field" as const,
          entity: next.name,
          from,
          options: Object.freeze([
            ...candidates.map((to) => Object.freeze({ action: "rename" as const, to })),
            Object.freeze({ action: "unrelated" as const }),
          ]),
        }),
      );
    }
  }
  return Object.freeze(questions.sort(byId));
}

/** Why an answer to rename questions cannot be taken, or why a save cannot ask them. */
export type ShapeRenameAnswerRefusalReason =
  | "duplicate-to"
  | "invalid-option"
  | "unanswered-rename-questions";

/**
 * How a person answers rename questions a save without an answer channel
 * raised (`unanswered-rename-questions`): `agent-declares-renames` — revert the
 * edit and make it through the project agent, which declares the renames or
 * answers the questions; `separate-saves` — make the change unrelated in two
 * saves: remove the old names and save, then add the new ones.
 */
export type ShapeRenameAnswerWay = "agent-declares-renames" | "separate-saves";

/**
 * KST_RENAME_ANSWERS_INVALID: answers to rename questions cannot be taken.
 * `duplicate-to`: two answers, or an answer and a declared rename, rename onto
 * one name; `questions` names the questions, `to` the name. `invalid-option`:
 * the answer is not an option of `question` as it is asked now.
 * `unanswered-rename-questions`: a save with no channel to answer questions
 * raised `questions`; `ways` names how to make the change instead.
 */
export function shapeRenameAnswerRefusal(
  reason: ShapeRenameAnswerRefusalReason,
  detail: string,
  params: {
    readonly question?: string;
    readonly questions?: readonly string[];
    readonly to?: string;
    readonly ways?: readonly ShapeRenameAnswerWay[];
  },
): Error {
  return Object.assign(new Error(`KST_RENAME_ANSWERS_INVALID: ${detail}`), {
    ...shapePlanErrorMetadata("KST_RENAME_ANSWERS_INVALID"),
    fault: "user" as const,
    repair: Object.freeze({
      id: "answer-shape-rename-questions" as const,
      params: Object.freeze({
        reason,
        ...(params.question === undefined ? {} : { question: params.question }),
        ...(params.questions === undefined
          ? {}
          : { questions: Object.freeze([...params.questions]) }),
        ...(params.to === undefined ? {} : { to: params.to }),
        ...(params.ways === undefined ? {} : { ways: Object.freeze([...params.ways]) }),
      }),
    }),
  });
}

/**
 * A restore's composed rename that does not fit its transition and is not
 * applied ({@link resolveShapeRenames}). `because` is the KST_SHAPE_RENAMES_INVALID reason.
 * Nothing is lost: the values stay under `rename.from`, declared or retained.
 */
export interface DroppedShapeRename {
  readonly rename: ShapeRename;
  readonly because: ShapeRenameRefusalReason;
}

/**
 * KST_RENAME_ANSWERS_INVALID `composed-rename-dropped`, a warning: the restore is admitted
 * without `rename`, and the values stay under its `from` name (`keptAs`:
 * `{entity, field?}`), declared or retained. A later change can declare the
 * rename from that name.
 */
export function shapeRenameDroppedWarning(dropped: DroppedShapeRename): Error {
  const { rename, because } = dropped;
  const keptAs =
    rename.kind === "entity"
      ? Object.freeze({ entity: rename.from })
      : Object.freeze({ entity: rename.entity, field: rename.from });
  const named = rename.kind === "entity" ? rename.from : `${rename.entity}.${rename.from}`;
  return Object.assign(
    new Error(
      `KST_RENAME_ANSWERS_INVALID: the restore does not rename ${named} to ${rename.to} (${because}); ` +
        `its values stay under ${named}`,
    ),
    {
      ...shapePlanErrorMetadata("KST_RENAME_ANSWERS_INVALID"),
      fault: "user" as const,
      repair: Object.freeze({
        id: "answer-shape-rename-questions" as const,
        params: Object.freeze({
          reason: "composed-rename-dropped" as const,
          rename: canonicalRename(rename),
          because,
          keptAs,
        }),
      }),
    },
  );
}

/** The scope a rename's `to` is unique in: entities, or the fields of one target entity. */
const toScope = (kind: "entity" | "field", entity: string | undefined, to: string): string =>
  kind === "entity" ? `entity\u0000${to}` : `field\u0000${entity ?? ""}\u0000${to}`;

/** The kind and target entity a question id names, or undefined for an id no question has. */
function questionScope(
  id: string,
): { readonly kind: "entity" | "field"; readonly entity?: string } | undefined {
  const parts = id.split("/");
  try {
    if (parts.length === 3 && parts[0] === "rename" && parts[1] === "entity")
      return { kind: "entity" };
    if (parts.length === 4 && parts[0] === "rename" && parts[1] === "field") {
      return { kind: "field", entity: decodeURIComponent(parts[2]!) };
    }
  } catch {
    return undefined;
  }
  return undefined;
}

function canonicalRenames(renames: Iterable<ShapeRename>): readonly ShapeRename[] {
  const sorted = [...renames].sort((left, right) => compareKeys(sortKey(left), sortKey(right)));
  return sorted.length === 0 ? Object.freeze([]) : ownShapeRenames(sorted);
}

/** The realized prior and the target of one transition. */
interface RenameRealm {
  readonly prior: readonly EntityStatement[];
  readonly retained: readonly RetainedField[];
  readonly retainedEntities: readonly RetainedEntity[];
  readonly target: readonly EntityStatement[];
}

const fromScope = (rename: ShapeRename): string =>
  rename.kind === "entity"
    ? `entity\u0000${rename.from}`
    : `field\u0000${rename.entity}\u0000${rename.from}`;
const renameToScope = (rename: ShapeRename): string =>
  toScope(rename.kind, rename.kind === "field" ? rename.entity : undefined, rename.to);

/**
 * Check `renames` one by one as activation checks them (KST_SHAPE_RENAMES_INVALID reasons),
 * entity renames first so field renames see them: `from` declared or retained
 * and absent from the target, `to` declared by the target and not before, no
 * other realized entity holding `to`'s table, field kinds and reference
 * targets equal, and no rename sharing a `from` or `to` with `taken` or with
 * an earlier fitting one. `misfit` receives each rename that does not fit,
 * with its reason; the fitting ones are returned.
 */
function fittingShapeRenames(
  realm: RenameRealm,
  renames: readonly ShapeRename[],
  taken: readonly ShapeRename[],
  misfit: (rename: ShapeRename, reason: ShapeRenameRefusalReason, detail: string) => void,
): readonly ShapeRename[] {
  const priorByName = new Map(realm.prior.map((entity) => [entity.name, entity]));
  const retainedByName = new Map(
    realm.retainedEntities.map((row) => [row.entity, row.declaration]),
  );
  const targetByName = new Map(realm.target.map((entity) => [entity.name, entity]));
  const tables = new Map<string, string>();
  for (const entity of [...realm.prior, ...realm.retainedEntities.map((row) => row.declaration)]) {
    tables.set(entity.name.toLowerCase(), entity.name);
  }
  const froms = new Set(taken.map(fromScope));
  const tos = new Set(taken.map(renameToScope));
  const kept: ShapeRename[] = [];
  const check = (rename: ShapeRename): readonly [ShapeRenameRefusalReason, string] | undefined => {
    if (froms.has(fromScope(rename)))
      return ["duplicate-from", `${rename.from} is renamed already`];
    if (tos.has(renameToScope(rename)))
      return ["duplicate-to", `${rename.to} is renamed onto already`];
    if (rename.kind === "entity") {
      if (!priorByName.has(rename.from) && !retainedByName.has(rename.from))
        return ["missing-from", `${rename.from} is neither declared nor retained`];
      if (targetByName.has(rename.from))
        return ["from-still-present", `the target still declares ${rename.from}`];
      if (!targetByName.has(rename.to))
        return ["missing-to", `the target does not declare ${rename.to}`];
      if (priorByName.has(rename.to))
        return ["to-already-existed", `${rename.to} is already declared`];
      const holder = tables.get(rename.to.toLowerCase());
      if (holder !== undefined && holder !== rename.from)
        return [
          "to-retained",
          `the retained entity ${holder} holds the name or table of ${rename.to}`,
        ];
      return undefined;
    }
    const next = targetByName.get(rename.entity);
    if (next === undefined)
      return ["missing-entity", `the target does not declare ${rename.entity}`];
    const source = entityFrom.get(rename.entity) ?? rename.entity;
    const declaration = priorByName.get(source) ?? retainedByName.get(source);
    const from =
      (declaration === undefined ? undefined : fieldOf(declaration.fields, rename.from)) ??
      realm.retained.find((row) => row.entity === source && row.field === rename.from)?.declaration;
    if (declaration === undefined || from === undefined)
      return ["missing-from", `${rename.from} is neither declared nor retained`];
    if (fieldOf(next.fields, rename.from) !== undefined)
      return ["from-still-present", `the target still declares ${rename.from}`];
    const to = fieldOf(next.fields, rename.to);
    if (to === undefined) return ["missing-to", `the target does not declare ${rename.to}`];
    if (fieldOf(declaration.fields, rename.to) !== undefined)
      return ["to-already-existed", `${rename.to} is already declared`];
    if (!renameTypesFit(renamedFieldSpec(from, entityTo).type, to.type))
      return ["type-mismatch", "the field kinds or reference targets differ"];
    return undefined;
  };
  const entityTo = new Map<string, string>();
  const entityFrom = new Map<string, string>();
  const take = (rename: ShapeRename) => {
    froms.add(fromScope(rename));
    tos.add(renameToScope(rename));
    if (rename.kind === "entity") {
      entityTo.set(rename.from, rename.to);
      entityFrom.set(rename.to, rename.from);
    }
  };
  for (const rename of taken) take(rename);
  for (const kind of ["entity", "field"] as const) {
    for (const rename of renames) {
      if (rename.kind !== kind) continue;
      const refused = check(rename);
      if (refused !== undefined) {
        misfit(rename, refused[0], refused[1]);
        continue;
      }
      take(rename);
      kept.push(rename);
    }
  }
  return Object.freeze(kept);
}

/**
 * Whether the realized database holds `rename.from`: a declared or retained
 * entity, or a declared or retained field of the entity the rename names (by
 * its realized name when `renames` rename that entity). A dropped rename of a
 * name it does not hold carries nothing, so it is not reported.
 */
function holdsFrom(
  realm: RenameRealm,
  renames: readonly ShapeRename[],
  rename: ShapeRename,
): boolean {
  if (rename.kind === "entity") {
    return (
      realm.prior.some((entity) => entity.name === rename.from) ||
      realm.retainedEntities.some((row) => row.entity === rename.from)
    );
  }
  const names = new Set([
    rename.entity,
    ...renames.flatMap((other) =>
      other.kind === "entity" && other.to === rename.entity ? [other.from] : [],
    ),
  ]);
  return (
    realm.prior.some(
      (entity) => names.has(entity.name) && fieldOf(entity.fields, rename.from) !== undefined,
    ) ||
    realm.retainedEntities.some(
      (row) => names.has(row.entity) && fieldOf(row.declaration.fields, rename.from) !== undefined,
    ) ||
    realm.retained.some((row) => names.has(row.entity) && row.field === rename.from)
  );
}

/** How the rename questions of a transition stand after the declared renames and the answers. */
export interface ShapeRenameResolution {
  /** Every rename the transition takes, canonical: declared, composed and answered. */
  readonly renames: readonly ShapeRename[];
  /** Questions no rename or answer settles, sorted by id. Empty when every one is settled. */
  readonly questions: readonly ShapeRenameQuestion[];
  /** The answers taken, by question id. An answer to a question not asked now is not taken. */
  readonly answered: Readonly<Record<string, ShapeRenameOption>>;
  /** Composed renames that do not fit the transition and are not applied, with why. */
  readonly dropped: readonly DroppedShapeRename[];
}

/**
 * Settle the rename questions of the transition from the realized prior to
 * `target`.
 *
 * - `declared`: an agent's declared renames. Each must fit the transition, or
 *   the first that does not refuses KST_SHAPE_RENAMES_INVALID with its reason. They settle the
 *   questions they answer.
 * - `composed`: a restore's renames composed from the records it crosses
 *   ({@link composeRestoreShapeRenames}). Those that do not fit the
 *   transition, or collide with a declared rename, are dropped and listed in
 *   `dropped` (except a `from` the realized database no longer holds: there is
 *   nothing to carry); the rest settle their questions.
 * - `answers`: answers by question id. Answering an entity question can list
 *   field questions of the renamed entity; they are asked next, or settled by
 *   `answers` too.
 *
 * Two answers to listed questions renaming onto one name, or an answer onto a
 * name a declared, composed or earlier answered rename takes, refuse KST_RENAME_ANSWERS_INVALID
 * `duplicate-to`. An answer that is not an option of its question refuses
 * KST_RENAME_ANSWERS_INVALID `invalid-option`. An answer to a question that is not listed is
 * ignored: it neither takes a name nor refuses.
 */
export function resolveShapeRenames(
  input: RenameRealm & {
    readonly declared?: readonly ShapeRename[];
    readonly composed?: readonly ShapeRename[];
    readonly answers?: Readonly<Record<string, ShapeRenameOption>>;
  },
): ShapeRenameResolution {
  const realm: RenameRealm = {
    prior: input.prior,
    retained: input.retained,
    retainedEntities: input.retainedEntities,
    target: input.target,
  };
  const declared =
    input.declared === undefined || input.declared.length === 0
      ? []
      : ownShapeRenames(input.declared);
  fittingShapeRenames(realm, declared, [], (rename, reason, detail) => {
    throw shapeRenameRefusal(
      reason,
      `${rename.kind} rename ${rename.kind === "field" ? `${rename.entity}.` : ""}${rename.from} to ${rename.to}: ${detail}`,
      rename,
    );
  });
  const dropped: DroppedShapeRename[] = [];
  const composed =
    input.composed === undefined || input.composed.length === 0
      ? []
      : fittingShapeRenames(realm, input.composed, declared, (rename, because) => {
          if (holdsFrom(realm, [...declared, ...input.composed!], rename))
            dropped.push(Object.freeze({ rename, because }));
        });
  let renames = canonicalRenames([...declared, ...composed]);
  const answers = input.answers ?? {};

  // Exclusive targets: each answer to a listed question takes its name in the
  // scope of its question; a name taken already refuses.
  const takenTo = new Map<string, string | null>(
    renames.map((rename) => [renameToScope(rename), null]),
  );
  const takeTo = (id: string, to: string) => {
    const scope = questionScope(id);
    if (scope === undefined) return;
    const key = toScope(scope.kind, scope.entity, to);
    if (takenTo.has(key)) {
      const other = takenTo.get(key)!;
      throw shapeRenameAnswerRefusal(
        "duplicate-to",
        other === null
          ? `the answer to ${id} renames onto ${to}, which a declared rename already takes`
          : `the answers to ${other} and ${id} both rename onto ${to}; choose it for one of them`,
        { questions: other === null ? [id] : [other, id], to },
      );
    }
    takenTo.set(key, id);
  };

  const answered: Record<string, ShapeRenameOption> = {};
  for (;;) {
    const questions = listShapeRenameQuestions({ ...realm, renames }).filter(
      (question) => !Object.hasOwn(answered, question.id),
    );
    const pending: ShapeRenameQuestion[] = [];
    const taken: ShapeRename[] = [];
    for (const question of questions) {
      const answer = Object.hasOwn(answers, question.id) ? answers[question.id] : undefined;
      if (answer === undefined) {
        pending.push(question);
        continue;
      }
      const offered = question.options.some((option) =>
        option.action === "unrelated"
          ? answer.action === "unrelated"
          : answer.action === "rename" && option.to === answer.to,
      );
      if (!offered) {
        throw shapeRenameAnswerRefusal(
          "invalid-option",
          `the answer to ${question.id} is not one of its options`,
          { question: question.id, ...(answer.action === "rename" ? { to: answer.to } : {}) },
        );
      }
      answered[question.id] =
        answer.action === "rename"
          ? Object.freeze({ action: "rename" as const, to: answer.to })
          : Object.freeze({ action: "unrelated" as const });
      if (answer.action === "rename") {
        takeTo(question.id, answer.to);
        taken.push(shapeRenameOfChoice(question, answer.to));
      }
    }
    if (taken.length === 0) {
      return Object.freeze({
        renames,
        questions: Object.freeze(pending),
        answered: Object.freeze({ ...answered }),
        dropped: Object.freeze(dropped),
      });
    }
    renames = canonicalRenames([...renames, ...taken]);
  }
}

/**
 * Compose the renames a restore applies from the records it crosses. A restore from the latest record rn to an earlier rk crosses rk+1..rn;
 * `crossed` lists their stored renames newest first (rn first). Each record's
 * renames take its predecessor's names to its own; the restore runs them
 * backwards, so the result is the inverse of each, composed into one mapping
 * from the realized names (rn's) to the target's (rk's). Entity renames carry
 * the entity names of field renames.
 *
 * Example: r2 renames `title` to `name`; undoing r2 composes `name` to
 * `title`, and a redo, which crosses that undo, composes `title` to `name`.
 * r2 renames `a` to `b` and r3 `b` to `c`; restoring r1 from r3 composes `c`
 * to `a`. A name a later record took over for something else no longer names
 * its earlier owner and composes nothing. The result is not checked against
 * the transition: {@link resolveShapeRenames} drops what does not fit it.
 */
export function composeRestoreShapeRenames(
  crossed: readonly (readonly ShapeRename[] | undefined)[],
): readonly ShapeRename[] {
  interface EntityChain {
    readonly realized: string | null;
    current: string;
  }
  interface FieldChain {
    readonly realizedEntity: string | null;
    readonly realizedField: string | null;
    entity: string;
    current: string;
  }
  const entities: EntityChain[] = [];
  const fields: FieldChain[] = [];
  const realizedEntity = (current: string): string | null => {
    const chain = entities.find((row) => row.current === current);
    if (chain !== undefined) return chain.realized;
    // A realized name whose chain moved away no longer names this entity.
    return entities.some((row) => row.realized === current) ? null : current;
  };
  const realizedField = (entity: string | null, current: string): string | null =>
    entity === null ||
    fields.some((row) => row.realizedEntity === entity && row.realizedField === current)
      ? null
      : current;
  for (const record of crossed) {
    const renames = record === undefined || record.length === 0 ? [] : ownShapeRenames(record);
    // One record's renames happen at once (a swap is two renames): every match
    // is found before any chain moves. The record renamed `from` to `to`; the
    // restore goes back. Field renames name the entity by the record's name.
    const fieldMoves: (() => void)[] = [];
    for (const rename of renames) {
      if (rename.kind !== "field") continue;
      const chain = fields.find((row) => row.entity === rename.entity && row.current === rename.to);
      if (chain !== undefined) {
        fieldMoves.push(() => {
          chain.current = rename.from;
        });
        continue;
      }
      const entity = realizedEntity(rename.entity);
      const field = realizedField(entity, rename.to);
      fieldMoves.push(() => {
        fields.push({
          realizedEntity: entity,
          realizedField: field,
          entity: rename.entity,
          current: rename.from,
        });
      });
    }
    for (const move of fieldMoves) move();
    const entityBack = new Map<string, string>();
    const entityMoves: (() => void)[] = [];
    for (const rename of renames) {
      if (rename.kind !== "entity") continue;
      entityBack.set(rename.to, rename.from);
      const chain = entities.find((row) => row.current === rename.to);
      if (chain !== undefined) {
        entityMoves.push(() => {
          chain.current = rename.from;
        });
        continue;
      }
      const realized = realizedEntity(rename.to);
      entityMoves.push(() => {
        entities.push({ realized, current: rename.from });
      });
    }
    for (const move of entityMoves) move();
    for (const row of fields) row.entity = entityBack.get(row.entity) ?? row.entity;
  }
  const composed: ShapeRename[] = [];
  for (const chain of entities) {
    if (chain.realized !== null && chain.realized !== chain.current) {
      composed.push({ kind: "entity", from: chain.realized, to: chain.current });
    }
  }
  for (const chain of fields) {
    if (
      chain.realizedEntity !== null &&
      chain.realizedField !== null &&
      chain.realizedField !== chain.current
    ) {
      composed.push({
        kind: "field",
        entity: chain.entity,
        from: chain.realizedField,
        to: chain.current,
      });
    }
  }
  // Names a later record reused can meet in one name; such renames compose nothing.
  const count = (key: string, keys: readonly string[]) =>
    keys.filter((other) => other === key).length;
  const froms = composed.map(fromScope);
  const tos = composed.map(renameToScope);
  return canonicalRenames(
    composed.filter((_rename, at) => count(froms[at]!, froms) === 1 && count(tos[at]!, tos) === 1),
  );
}
