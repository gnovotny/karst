/**
 * Schema specialization of dependent template slots.
 *
 * A prepared slot table (`prepareTemplate`, `@karst/nf-transform`) leaves schema-dependent slots generic:
 * the `CollectionName` slot, field paths `of` it, literal values `of` a field, and expression slots
 * `of` a collection. Specialization resolves them against one accepted schema generation into finite
 * lookup tables keyed by the upstream fills, so a fill is a lookup and an unlisted combination
 * (`collection: "tasks", field: "status"`) refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED.
 *
 * Type facts mirror the `karst/db` authoring types (`packages/db/src/collection-authoring.ts`)
 * exactly, because the grammar checker trusts them:
 * - a row is `StoredResult<N>`, the type `find({ collection })` returns: `id: string` and every
 *   `AppStored<N>` key as `FieldValue | null` (application columns are physically nullable,
 *   `PhysicalValue`). Relationship `K` is stored as `${K}Id: string`; joins are
 *   dropped. `date` is `Date`.
 * - a literal value for writable key `K` is `Writable<N>[K] | AllowsNull<N, K>`, the property type
 *   of both `PatchData<N>` and `CreateData<N>` without the optional-key `undefined`: `T` when the
 *   field is `required: true`, otherwise `T | null` (a default does not matter here).
 * - `json` and `blob` values are outside the closed type language. Their facts are `opaque` with
 *   `import("karst/db")` type text that the checker resolves against the project's collection registry.
 *   Blob has no fill-time literal, so it is never offered to a value slot.
 *
 * "Row of the chosen collection": an `expression` slot whose `of` names the `CollectionName` slot
 * gets the chosen collection's row fact as its first parameter. The parameter's spelled type is
 * replaced (write `unknown`); the remaining parameters and the result stay as spelled, e.g.
 * `hole<(row: unknown) => boolean>("filter", { of: "collection" })`. Scope bindings are not
 * specialized: a binding whose type depends on the chosen collection has no spelled type, so
 * preparation already excludes it from scope.
 */
import type { TemplateSlot, TemplateSlotTable } from "./prepare";
import { templateLiteralCoreV1 } from "./type-facts";
import {
  enumValueColorsV1,
  printTypeFact,
  relationshipStoredKeyV1,
  type ExpressionSlotFact,
  type TypeFact,
} from "@karst/nf-core";

/**
 * Structural view of `@karst/db/shape` `CollectionDescriptorFact`; a real descriptor is assignable.
 * Project-service does not depend on shape, the same way `@karst/nf-transform` reads collection facts.
 */
export type TemplateCollectionDescriptorV1 =
  | {
      readonly type: "text" | "number" | "boolean" | "date" | "blob" | "json";
      readonly required: boolean;
      readonly default?: unknown;
      /** A date's stamp rule: `"create"`, or the one field it watches and the value that stamps it. */
      readonly stampWhen?: Readonly<Record<string, string | boolean>> | "create";
      /** A number's digits after the decimal point, as views show it. */
      readonly decimals?: number;
    }
  | {
      readonly type: "enum";
      readonly values: readonly string[];
      /** Declared value colors; `enumValueColorsV1` resolves every value's. */
      readonly colors?: Readonly<Record<string, string>>;
      /** A multiple enum, which holds a set of `values` (`templateMultipleEnumV1`). */
      readonly multiple?: true;
      readonly required: boolean;
      readonly default?: unknown;
    }
  | { readonly type: "relationship"; readonly collection: string; readonly required: boolean }
  | { readonly type: "join"; readonly collection: string; readonly hasMany: boolean };

/** Whether `descriptor` is a multiple enum: an enum field declared `multiple: true`, holding a set of its values. */
export function templateMultipleEnumV1(descriptor: {
  readonly type: unknown;
  readonly multiple?: unknown;
}): boolean {
  return descriptor.type === "enum" && descriptor.multiple === true;
}

/**
 * A field's kind as a slot or blueprint parameter takes it: its `type`, but `"multiple enum"` for a
 * multiple enum, which no kind list naming `enum` takes.
 */
export function templateFieldKindV1(descriptor: {
  readonly type: unknown;
  readonly multiple?: unknown;
}): string | undefined {
  if (typeof descriptor.type !== "string") return undefined;
  return templateMultipleEnumV1(descriptor) ? "multiple enum" : descriptor.type;
}

/**
 * Why multiple enum `name` is no candidate of a slot that takes one value, such as a board's
 * column field or a sort field, or of a blueprint parameter (`taker`) that does.
 */
export function templateMultipleEnumReasonV1(name: string, taker = "slot"): string {
  return `${name} is a multiple enum, which holds several values, and this ${taker} takes a field of one value`;
}

/** Structural view of `CollectionView`: `key` is the `CollectionName`, descriptors are by authored key. */
export interface TemplateSchemaCollectionV1 {
  readonly key: string;
  readonly descriptors: Readonly<Record<string, TemplateCollectionDescriptorV1>>;
  /** The declared title field, a stored scalar key. */
  readonly title?: string;
}

/** Structural view of `CollectionProjectionFacts` (`projectShape(statements).collectionFacts`). */
export interface TemplateSchemaFactsV1 {
  /** Digest of the exact accepted schema projection; the specialization cache key. */
  readonly generation: string;
  readonly collections: Readonly<Record<string, TemplateSchemaCollectionV1>>;
}

/** A fill value of an upstream slot: a collection name or a field-path key. */
export type TemplateUpstreamFillsV1 = Readonly<Record<string, string>>;

/** One field-path candidate: a key of the chosen collection's row. */
export interface TemplateFieldCandidateV1 {
  /** Row key (`StoredResult<N>`): `id`, an authored field, or `${relationship}Id`. */
  readonly name: string;
  /** The row member's fact (`rowTypeFactV1(...).members[name]`). */
  readonly type: TypeFact;
  /** Target collection of a relationship key. */
  readonly target?: string;
}

/** The specialized table row for one slot under one upstream assignment. */
export type TemplateSpecializedEntryV1 =
  | {
      readonly kind: "collection";
      /** Accepted-schema collection names, sorted. */
      readonly candidates: readonly string[];
      readonly type: TypeFact;
    }
  | {
      readonly kind: "field";
      /** The collection whose row keys are offered. */
      readonly collection: string;
      /** Sorted by name. */
      readonly candidates: readonly TemplateFieldCandidateV1[];
      /** Literal union of the candidate names. */
      readonly type: TypeFact;
      /** Why a field the filter would take is no candidate, by name: a multiple enum's. */
      readonly reasons?: Readonly<Record<string, string>>;
    }
  | {
      readonly kind: "value";
      readonly collection: string;
      readonly field: string;
      /** Finite values (enum fields, in declared order); absent when any literal of `type` fits. */
      readonly candidates?: readonly string[];
      readonly type: TypeFact;
    }
  | {
      readonly kind: "literal";
      /** The chosen collection; absent for a literal typed from a bound accessor. */
      readonly collection?: string;
      readonly candidates?: readonly string[];
      readonly type: TypeFact;
    }
  | {
      readonly kind: "expression";
      readonly collection: string;
      readonly type: ExpressionSlotFact;
    };

interface TemplateSpecializedSlotV1 {
  readonly slot: string;
  /** Transitive upstream slot ids, sorted; the keys of every assignment in `entries`. */
  readonly upstream: readonly string[];
  /** Keyed by `templateUpstreamKeyV1(assignment)`; insertion order is deterministic. */
  readonly entries: ReadonlyMap<string, TemplateSpecializedEntryV1>;
  /**
   * A literal typed from a bound accessor: `binding` is the
   * scope-binding slot whose upstream value is the accessor's printed result fact. Its open set of
   * types is not enumerated; the lookup derives the entry from that value, and `entries` is empty.
   */
  readonly bound?: { readonly binding: string; readonly operators: boolean };
}

export interface TemplateSpecializationV1 {
  readonly template: TemplateSlotTable["template"];
  readonly generation: string;
  readonly dependencyBasis: string;
  /** Specialized slots in table order. Slots absent here keep their prepared row. */
  readonly slots: ReadonlyMap<string, TemplateSpecializedSlotV1>;
}

interface TemplateCombinationRefusalV1 {
  readonly ok: false;
  readonly code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED";
  readonly slot: string;
  readonly upstream: TemplateUpstreamFillsV1;
  readonly repair: Readonly<{
    id: "fix-template-fill";
    params: Readonly<{ slot: string; upstream: TemplateUpstreamFillsV1 }>;
  }>;
}

export type TemplateSlotLookupV1 =
  | { readonly ok: true; readonly entry: TemplateSpecializedEntryV1 }
  | TemplateCombinationRefusalV1;

/**
 * How a create form collects one field. `literal` is a fill-time JSON literal (no catalog input);
 * `file` is a blob field's file input, offered only by a form whose entries can name it.
 */
type TemplateCreateInputV1 =
  | { readonly kind: "text" | "number" | "boolean" | "date" | "literal" | "file" }
  | {
      readonly kind: "enum";
      readonly values: readonly string[];
      readonly colors: readonly { readonly value: string; readonly color: string }[];
      /** A multiple enum, whose input picks a set of `values`. */
      readonly multiple?: true;
    }
  | { readonly kind: "relationship"; readonly target: string };

export interface TemplateCreateFieldV1 {
  /** `CreateData<N>` key (`${relationship}Id` for a relationship). */
  readonly field: string;
  /** `RequiredKey<N>`: required and no default. */
  readonly required: boolean;
  readonly input: TemplateCreateInputV1;
  /** The value's fact (`CreateData<N>[field]` without the optional-key `undefined`). */
  readonly value: TypeFact;
}

export interface TemplateCreateCandidatesV1 {
  readonly collection: string;
  readonly fields: readonly TemplateCreateFieldV1[];
}

const STRING: TypeFact = Object.freeze({ kind: "string" });
const NUMBER: TypeFact = Object.freeze({ kind: "number" });
const BOOLEAN: TypeFact = Object.freeze({ kind: "boolean" });
const DATE: TypeFact = Object.freeze({ kind: "date" });
/** An empty candidate set: no fill fits. */
const NEVER: TypeFact = Object.freeze({ kind: "opaque", text: "never" });

const compare = (left: string, right: string): number => (left < right ? -1 : left > right ? 1 : 0);
const nullable = (inner: TypeFact): TypeFact => Object.freeze({ kind: "nullable", inner });
const literalUnion = (values: readonly string[]): TypeFact =>
  values.length === 0
    ? NEVER
    : Object.freeze({ kind: "literal-union", values: Object.freeze([...values]) });
const dbType = (text: string): TypeFact => Object.freeze({ kind: "opaque", text });

/** A row key with the authored descriptor it stores. */
interface StoredField {
  readonly name: string;
  readonly descriptor: Exclude<TemplateCollectionDescriptorV1, { readonly type: "join" }>;
}

/**
 * The row key field `key` stores under (`AppStored<N>`): relationship `K` → `${K}Id`, any other
 * stored kind its own key; a join stores none. Shared by the specialization, row-keys candidates
 * and blueprint `columnsOf`.
 */
export function templateStoredKeyV1(
  key: string,
  descriptor: { readonly type: string },
): string | undefined {
  return descriptor.type === "join"
    ? undefined
    : descriptor.type === "relationship"
      ? relationshipStoredKeyV1(key)
      : key;
}

/**
 * `AppStored<N>` keys (relationship `K` → `${K}Id`, joins dropped) in the collection's declaration
 * order, which record forms follow.
 */
function declaredStoredFields(collection: TemplateSchemaCollectionV1): StoredField[] {
  const fields: StoredField[] = [];
  for (const [key, descriptor] of Object.entries(collection.descriptors)) {
    if (descriptor.type === "join") continue;
    fields.push({ name: templateStoredKeyV1(key, descriptor)!, descriptor });
  }
  return fields;
}

function storedFields(collection: TemplateSchemaCollectionV1): readonly StoredField[] {
  return declaredStoredFields(collection).sort((left, right) => compare(left.name, right.name));
}

const COMPARISON_OPERATORS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  text: Object.freeze(["equals", "not-equals"]),
  enum: Object.freeze(["equals", "not-equals"]),
  boolean: Object.freeze(["equals", "not-equals"]),
  number: Object.freeze(["equals", "not-equals", "greater-than", "less-than"]),
  date: Object.freeze(["before", "after", "before-now", "after-now"]),
});

/**
 * The `comparison-operators` source: the operators that
 * compare a stored field of this kind (`templateFieldKindV1`) with a literal, or undefined for a
 * kind that is not comparable (relationship, JSON, blob, a multiple enum). These are also the
 * `comparable` filter's field kinds.
 */
export function templateComparisonOperatorsV1(kind: string): readonly string[] | undefined {
  return Object.hasOwn(COMPARISON_OPERATORS, kind) ? COMPARISON_OPERATORS[kind] : undefined;
}

/**
 * Library slots given together or not at all: a picker renders one relationship field, so each of
 * the pair needs the other. The slot table does not mark the pair.
 */
export const TEMPLATE_SLOT_PAIRS_V1: readonly (readonly [string, string])[] = Object.freeze([
  Object.freeze(["picker", "pickerField"] as const),
]);

/** The other slot of `slot`'s pair (`TEMPLATE_SLOT_PAIRS_V1`), or undefined for an unpaired slot. */
export function templateSlotPartnerV1(slot: string): string | undefined {
  const pair = TEMPLATE_SLOT_PAIRS_V1.find((row) => row.includes(slot));
  return pair === undefined ? undefined : pair[0] === slot ? pair[1] : pair[0];
}

/** Operators that compare with the current time and take no literal value. */
export function templateComparisonTakesValueV1(operator: string): boolean {
  return operator !== "before-now" && operator !== "after-now";
}

/**
 * The field filters of slots that take a field of one value, which never offer a multiple enum: a
 * board column, a group, a sort or title, a comparison, a value pick.
 */
const SINGLE_VALUE_FILTERS: ReadonlySet<string> = new Set([
  "enum",
  "enum-or-boolean",
  "groupable",
  "comparable",
  "sortable",
]);

/** The operators of a multiple enum: it holds one value, any of several, or none. */
const MULTIPLE_ENUM_OPERATORS: readonly string[] = Object.freeze([
  "includes",
  "includes_any",
  "exists",
]);

/** The fill-time Where subset; shared by named-source validation and printed discovery. */
export function templateWhereFieldsV1(
  collection: TemplateSchemaCollectionV1,
): readonly (StoredField & { readonly operators: readonly string[] })[] {
  const fields: StoredField[] = [
    {
      name: "id",
      descriptor: { type: "relationship", collection: collection.key, required: true },
    },
    ...storedFields(collection).filter((field) => field.name !== "id"),
  ];
  return fields.map((field) => ({
    ...field,
    operators:
      field.descriptor.type === "date"
        ? ["exists", "days", "months"]
        : field.descriptor.type === "blob"
          ? ["exists"]
          : templateMultipleEnumV1(field.descriptor)
            ? MULTIPLE_ENUM_OPERATORS
            : [
                "equals",
                "not_equals",
                "in",
                "not_in",
                "exists",
                ...(field.descriptor.type === "number"
                  ? ["greater_than", "greater_than_equal", "less_than", "less_than_equal"]
                  : []),
                ...(field.descriptor.type === "text" ? ["contains", "like", "not_like"] : []),
              ],
  }));
}

/**
 * A self-contained description of the JSON Where subset, without widening the checker's actual type.
 * A field whose operators repeat an earlier field's names that field, so the text grows by a name.
 */
export function templateWhereTypeTextV1(collection: TemplateSchemaCollectionV1): string {
  const shapes = new Map<string, string>();
  const fields = templateWhereFieldsV1(collection).map(({ name, descriptor, operators }) => {
    const value =
      descriptor.type === "enum"
        ? descriptor.values.map((item) => JSON.stringify(item)).join(" | ") || "never"
        : descriptor.type === "number" || descriptor.type === "boolean"
          ? descriptor.type
          : descriptor.type === "json"
            ? "Exclude<Json, null>"
            : "string";
    const rows = operators.map(
      (operator) =>
        `${operator}?: ${
          operator === "exists"
            ? "boolean"
            : operator === "days" || operator === "months"
              ? "{ from?: number; to?: number }"
              : operator === "in" || operator === "not_in" || operator === "includes_any"
                ? `readonly (${value})[]`
                : operator === "equals" || operator === "not_equals"
                  ? `${value} | null`
                  : value
        }`,
    );
    const shape = `{ ${rows.join("; ")} }`;
    const key = JSON.stringify(name);
    const earlier = shapes.get(shape);
    if (earlier !== undefined) return `${key}?: Where[${earlier}]`;
    shapes.set(shape, key);
    return `${key}?: ${shape}`;
  });
  const json = Object.values(collection.descriptors).some((field) => field.type === "json")
    ? "type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json }; "
    : "";
  return `${json}type Where = { and?: readonly Where[]; or?: readonly Where[]; ${fields.join("; ")} }`;
}

/**
 * `FieldValue<D>` for a descriptor inside the closed language; undefined for json, blob and a
 * multiple enum, whose array of values the language has no fact for.
 */
function coreFact(descriptor: StoredField["descriptor"]): TypeFact | undefined {
  if (templateMultipleEnumV1(descriptor)) return undefined;
  switch (descriptor.type) {
    case "text":
    case "relationship":
      return STRING;
    case "number":
      return NUMBER;
    case "boolean":
      return BOOLEAN;
    case "date":
      return DATE;
    case "enum":
      return literalUnion(descriptor.values);
    case "json":
    case "blob":
      return undefined;
  }
}

const indexText = (collection: string, field: string): string =>
  `<${JSON.stringify(collection)}>[${JSON.stringify(field)}]`;

/** `StoredResult<N>[K]`: `FieldValue | null` for an application column. */
function rowMemberFact(collection: string, field: StoredField): TypeFact {
  const core = coreFact(field.descriptor);
  return core === undefined
    ? dbType(`import("karst/db").StoredResult${indexText(collection, field.name)}`)
    : nullable(core);
}

/**
 * The value a fill-time literal must have for a writable key: `Writable<N>[K] | AllowsNull<N, K>`.
 * Undefined for blob, which has no fill-time literal.
 */
function writableValueFact(collection: string, field: StoredField): TypeFact | undefined {
  if (field.descriptor.type === "blob") return undefined;
  const core = coreFact(field.descriptor);
  if (core === undefined) {
    return dbType(
      `Exclude<import("karst/db").PatchData${indexText(collection, field.name)}, undefined>`,
    );
  }
  return field.descriptor.required ? core : nullable(core);
}

/** The fact of one stored row of `collection`: exactly `StoredResult<N>` from `karst/db`. */
export function rowTypeFactV1(
  collection: TemplateSchemaCollectionV1,
): Extract<TypeFact, { kind: "object" }> {
  const members: Record<string, TypeFact> = { id: STRING };
  for (const field of storedFields(collection))
    members[field.name] = rowMemberFact(collection.key, field);
  return Object.freeze({ kind: "object", members: Object.freeze(members) });
}

/** Stored display keys in accepted schema order; joined rows are not display fields. */
export function templateRowKeyFieldsV1(
  collection: TemplateSchemaCollectionV1,
): readonly TemplateFieldCandidateV1[] {
  const members = rowTypeFactV1(collection).members;
  return [
    { name: "id", type: STRING },
    ...Object.entries(collection.descriptors).flatMap(([key, descriptor]) => {
      const name = templateStoredKeyV1(key, descriptor);
      return name === undefined || name === "id"
        ? []
        : [
            {
              name,
              type: members[name]!,
              ...(descriptor.type === "relationship" ? { target: descriptor.collection } : {}),
            },
          ];
    }),
  ];
}

/** Canonical key of an upstream assignment: entries sorted by slot id. */
function templateUpstreamKeyV1(assignment: TemplateUpstreamFillsV1): string {
  return JSON.stringify(
    Object.keys(assignment)
      .sort(compare)
      .map((id) => [id, assignment[id]]),
  );
}

/** A value of an upstream slot together with what it resolves to downstream. */
interface Produced {
  readonly assignment: TemplateUpstreamFillsV1;
  /** The collection a collection slot chose, or the target of a chosen relationship key. */
  readonly collection?: string;
  /** The field a field-path slot chose. */
  readonly field?: { readonly collection: string; readonly stored: StoredField | "id" };
}

/**
 * Specialize `table`'s schema-dependent slots against `schema`. Library templates (generic table
 * from the build) and project templates take the same path.
 */
export function specializeTemplateV1(
  table: TemplateSlotTable,
  schema: TemplateSchemaFactsV1,
  dependencyBasis: string,
): TemplateSpecializationV1 {
  const byId = new Map(table.slots.map((slot) => [slot.id, slot]));
  const names = Object.keys(schema.collections).sort(compare);
  const produced = new Map<string, readonly Produced[] | undefined>();
  const specialized = new Map<string, TemplateSpecializedSlotV1>();
  const valueDependents = new Set(
    table.slots
      .filter((slot) => slot.kind === "literal" && slot.source === undefined)
      .flatMap((slot) => slot.dependsOn),
  );
  // A value compared by a comparison-operators source never matches null, so it is typed without it.
  const comparedFields = new Set(
    table.slots
      .filter((slot) => slot.from === "comparison-operators")
      .flatMap((slot) => slot.dependsOn),
  );

  /** Transitive upstream ids up to and including the collection slot, which is a root. */
  const upstreamOf = (slot: TemplateSlot): readonly string[] => {
    const ids = new Set<string>();
    const walk = (id: string): void => {
      for (const upstream of byId.get(id)?.dependsOn ?? []) {
        ids.add(upstream);
        if (
          byId.get(upstream)?.source !== "schema-collections" ||
          byId.get(upstream)?.from !== undefined
        )
          walk(upstream);
      }
    };
    walk(slot.id);
    return [...ids].sort(compare);
  };

  const fieldCandidates = (
    slot: TemplateSlot,
    collection: TemplateSchemaCollectionV1,
    assignment: TemplateUpstreamFillsV1,
  ) => {
    const filter = slot.filter ?? "any";
    const rows: { candidate: TemplateFieldCandidateV1; stored: StoredField | "id" }[] = [];
    const reasons: Record<string, string> = {};
    if (filter === "any" || filter === "sortable") {
      rows.push({ candidate: { name: "id", type: STRING }, stored: "id" });
    }
    for (const field of storedFields(collection)) {
      if (SINGLE_VALUE_FILTERS.has(filter) && templateMultipleEnumV1(field.descriptor)) {
        reasons[field.name] = templateMultipleEnumReasonV1(field.name);
        continue;
      }
      if (filter === "editable-scalar") {
        if (!["text", "number", "boolean", "date", "enum"].includes(field.descriptor.type))
          continue;
      } else if (filter === "enum-or-boolean") {
        if (field.descriptor.type !== "enum" && field.descriptor.type !== "boolean") continue;
      } else if (filter === "groupable") {
        if (
          field.descriptor.type !== "enum" &&
          field.descriptor.type !== "boolean" &&
          field.descriptor.type !== "date"
        )
          continue;
      } else if (filter === "comparable") {
        if (templateComparisonOperatorsV1(field.descriptor.type) === undefined) continue;
      } else if (filter === "relationship-to") {
        const relatedSlot = byId.get(slot.dependsOn[0]!);
        const parent = relatedSlot?.dependsOn[0];
        if (
          field.descriptor.type !== "relationship" ||
          parent === undefined ||
          field.descriptor.collection !== assignment[parent]
        )
          continue;
      } else if (
        // `sortable` is any field but a multiple enum.
        filter !== "any" &&
        filter !== "writable" &&
        filter !== "sortable" &&
        field.descriptor.type !== filter
      )
        continue;
      // A value slot depends on this field: offer only fields a fill-time literal can set.
      if (valueDependents.has(slot.id) && field.descriptor.type === "blob") continue;
      rows.push({
        candidate: Object.freeze({
          name: field.name,
          type: rowMemberFact(collection.key, field),
          ...(field.descriptor.type === "relationship"
            ? { target: field.descriptor.collection }
            : {}),
        }),
        stored: field,
      });
    }
    rows.sort((left, right) => compare(left.candidate.name, right.candidate.name));
    return { rows, reasons };
  };

  const resolve = (slot: TemplateSlot): readonly Produced[] | undefined => {
    if (produced.has(slot.id)) return produced.get(slot.id);
    produced.set(slot.id, undefined);
    const entries = new Map<string, TemplateSpecializedEntryV1>();
    const out: Produced[] = [];
    const upstreamSlot = slot.dependsOn.length === 1 ? byId.get(slot.dependsOn[0]!) : undefined;
    const upstream = upstreamSlot === undefined ? undefined : resolve(upstreamSlot);

    if (slot.from === "related-collections" && upstream !== undefined) {
      for (const row of upstream) {
        const candidates = names.filter((name) =>
          Object.values(schema.collections[name]!.descriptors).some(
            (descriptor) =>
              descriptor.type === "relationship" && descriptor.collection === row.collection,
          ),
        );
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({
            kind: "collection",
            candidates: Object.freeze(candidates),
            type: literalUnion(candidates),
          }),
        );
        for (const name of candidates)
          out.push({ assignment: { ...row.assignment, [slot.id]: name }, collection: name });
      }
    } else if (slot.source === "schema-rows") {
      // The binding keeps its accessor type; only dependents use the associated collection.
      const rows = names.map((name) => ({ assignment: { [slot.id]: name }, collection: name }));
      produced.set(slot.id, rows);
      return rows;
    } else if (slot.source === "schema-collections") {
      entries.set(
        templateUpstreamKeyV1({}),
        Object.freeze({
          kind: "collection",
          candidates: Object.freeze(names),
          type: literalUnion(names),
        }),
      );
      for (const name of names) out.push({ assignment: { [slot.id]: name }, collection: name });
    } else if (slot.kind === "field-path" && upstream !== undefined) {
      for (const row of upstream) {
        const collection =
          row.collection === undefined ? undefined : schema.collections[row.collection];
        if (collection === undefined) continue;
        const { rows, reasons } = fieldCandidates(slot, collection, row.assignment);
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({
            kind: "field",
            collection: collection.key,
            candidates: Object.freeze(rows.map((entry) => entry.candidate)),
            type: literalUnion(rows.map((entry) => entry.candidate.name)),
            ...(Object.keys(reasons).length === 0 ? {} : { reasons: Object.freeze(reasons) }),
          }),
        );
        for (const { candidate, stored } of rows) {
          out.push({
            assignment: { ...row.assignment, [slot.id]: candidate.name },
            ...(candidate.target === undefined ? {} : { collection: candidate.target }),
            field: { collection: collection.key, stored },
          });
        }
      }
    } else if (slot.kind === "literal" && slot.from === "row-keys" && upstream !== undefined) {
      // Preparation records a row-keys slot's record shape.
      const shape = slot.rowKeys!;
      for (const row of upstream) {
        const collection =
          row.collection === undefined ? undefined : schema.collections[row.collection];
        if (collection === undefined) continue;
        const members = {
          ...Object.fromEntries(shape.members.map((member) => [member.name, member.type])),
          key: literalUnion(templateRowKeyFieldsV1(collection).map((field) => field.name)),
        };
        const record = printTypeFact({ kind: "object", members });
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({
            kind: "literal",
            collection: collection.key,
            type: dbType(shape.kind === "array" ? `readonly (${record})[]` : record),
          }),
        );
      }
    } else if (
      slot.kind === "literal" &&
      (slot.from === "field-tones" ||
        slot.from === "field-colors" ||
        slot.from === "field-decimals") &&
      upstream !== undefined
    ) {
      // A field-path dependency (a field-colors slot of one field) lists every field of its collection.
      for (const row of upstream) {
        const name = upstreamSlot?.kind === "field-path" ? row.field?.collection : row.collection;
        const collection = name === undefined ? undefined : schema.collections[name];
        if (collection === undefined) continue;
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({ kind: "literal", collection: collection.key, type: slot.type }),
        );
      }
    } else if (
      slot.kind === "literal" &&
      slot.from === "where" &&
      upstreamSlot?.source === "schema-collections" &&
      upstream !== undefined
    ) {
      for (const row of upstream) {
        const collection = schema.collections[row.collection!]!;
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({
            kind: "literal",
            collection: collection.key,
            type: dbType(`import("karst/db").Where<${JSON.stringify(collection.key)}>`),
          }),
        );
      }
    } else if (
      slot.kind === "literal" &&
      (slot.from === "edit-fields" || slot.from === "field-label") &&
      upstreamSlot?.kind === "field-path" &&
      upstream !== undefined
    ) {
      // One field's form descriptor, or its label (text, not one of its values), of any kind.
      for (const row of upstream) {
        if (row.field === undefined) continue;
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({ kind: "literal", collection: row.field.collection, type: slot.type }),
        );
      }
    } else if (
      slot.kind === "literal" &&
      slot.from === "number-aggregate" &&
      upstreamSlot?.kind === "field-path" &&
      upstream !== undefined
    ) {
      for (const row of upstream) {
        if (
          row.field === undefined ||
          typeof row.field.stored === "string" ||
          row.field.stored.descriptor.type !== "number"
        )
          continue;
        const candidates = Object.freeze(["sum", "average", "min", "max"]);
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({
            kind: "literal",
            collection: row.field.collection,
            candidates,
            type: literalUnion(candidates),
          }),
        );
      }
    } else if (
      slot.kind === "literal" &&
      slot.from === "group-order" &&
      upstreamSlot?.kind === "field-path" &&
      upstream !== undefined
    ) {
      for (const row of upstream) {
        if (
          row.field === undefined ||
          typeof row.field.stored === "string" ||
          row.field.stored.descriptor.type !== "enum" ||
          templateMultipleEnumV1(row.field.stored.descriptor)
        )
          continue;
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({ kind: "literal", collection: row.field.collection, type: slot.type }),
        );
      }
    } else if (
      slot.kind === "literal" &&
      slot.from === "date-bucket" &&
      upstreamSlot?.kind === "field-path" &&
      upstream !== undefined
    ) {
      // Only a date field has buckets; any other field leaves the combination unlisted.
      for (const row of upstream) {
        if (
          row.field === undefined ||
          typeof row.field.stored === "string" ||
          row.field.stored.descriptor.type !== "date"
        )
          continue;
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({ kind: "literal", collection: row.field.collection, type: slot.type }),
        );
      }
    } else if (
      slot.kind === "literal" &&
      slot.from === "comparison-operators" &&
      upstreamSlot?.kind === "field-path" &&
      upstream !== undefined
    ) {
      // Operators per field kind; a field that is not comparable leaves the combination unlisted.
      for (const row of upstream) {
        if (row.field === undefined || typeof row.field.stored === "string") continue;
        const operators = templateComparisonOperatorsV1(
          templateFieldKindV1(row.field.stored.descriptor)!,
        );
        if (operators === undefined) continue;
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({
            kind: "literal",
            collection: row.field.collection,
            candidates: operators,
            type: literalUnion(operators),
          }),
        );
      }
    } else if (
      slot.kind === "literal" &&
      upstreamSlot?.kind === "field-path" &&
      upstream !== undefined
    ) {
      for (const row of upstream) {
        if (row.field === undefined) continue;
        const { collection, stored } = row.field;
        const name = typeof stored === "string" ? stored : stored.name;
        const writable = stored === "id" ? STRING : writableValueFact(collection, stored);
        const type =
          writable?.kind === "nullable" && comparedFields.has(upstreamSlot.id)
            ? writable.inner
            : writable;
        if (type === undefined) continue;
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({
            kind: "value",
            collection,
            field: name,
            ...(typeof stored !== "string" &&
            stored.descriptor.type === "enum" &&
            !templateMultipleEnumV1(stored.descriptor)
              ? { candidates: Object.freeze([...stored.descriptor.values]) }
              : {}),
            type,
          }),
        );
      }
    } else if (
      slot.kind === "expression" &&
      (upstreamSlot?.source === "schema-collections" || upstreamSlot?.source === "schema-rows") &&
      upstream !== undefined &&
      slot.type.params.length > 0
    ) {
      const [first, ...rest] = slot.type.params;
      for (const row of upstream) {
        const collection = schema.collections[row.collection!]!;
        entries.set(
          templateUpstreamKeyV1(row.assignment),
          Object.freeze({
            kind: "expression",
            collection: collection.key,
            type: Object.freeze({
              params: Object.freeze([
                Object.freeze({ name: first!.name, type: rowTypeFactV1(collection) }),
                ...rest,
              ]),
              result: slot.type.result,
            }),
          }),
        );
      }
    } else {
      return undefined;
    }
    // A collection slot is a root: its one entry is keyed by the empty assignment, even with `of`.
    const keys =
      slot.source === "schema-collections" && slot.from === undefined ? [] : upstreamOf(slot);
    specialized.set(
      slot.id,
      Object.freeze({ slot: slot.id, upstream: Object.freeze(keys), entries }),
    );
    produced.set(slot.id, out);
    return out;
  };

  for (const slot of table.slots) {
    const upstream = slot.dependsOn.length === 1 ? byId.get(slot.dependsOn[0]!) : undefined;
    if (
      slot.kind === "literal" &&
      upstream?.kind === "scope-binding" &&
      upstream.source === undefined
    ) {
      specialized.set(
        slot.id,
        Object.freeze({
          slot: slot.id,
          upstream: Object.freeze([upstream.id]),
          entries: new Map(),
          bound: Object.freeze({
            binding: upstream.id,
            operators: slot.from === "comparison-operators",
          }),
        }),
      );
      continue;
    }
    resolve(slot);
  }
  const ordered = new Map(
    table.slots.flatMap((slot) => {
      const row = specialized.get(slot.id);
      return row === undefined ? [] : [[slot.id, row] as const];
    }),
  );
  return Object.freeze({
    template: table.template,
    generation: schema.generation,
    dependencyBasis,
    slots: ordered,
  });
}

function combinationRefusal(
  slot: string,
  upstream: TemplateUpstreamFillsV1,
): TemplateCombinationRefusalV1 {
  const frozen = Object.freeze({ ...upstream });
  return Object.freeze({
    ok: false,
    code: "KST_TEMPLATE_FILL_COMBINATION_UNLISTED",
    slot,
    upstream: frozen,
    repair: Object.freeze({
      id: "fix-template-fill",
      params: Object.freeze({ slot, upstream: frozen }),
    }),
  });
}

/** The values in `fills` of the slot's upstream slots (other entries are ignored). */
function upstreamFills(
  row: TemplateSpecializedSlotV1,
  fills: TemplateUpstreamFillsV1,
): TemplateUpstreamFillsV1 {
  const upstream: Record<string, string> = {};
  for (const id of row.upstream) if (Object.hasOwn(fills, id)) upstream[id] = fills[id]!;
  return upstream;
}

/**
 * The specialized row of `slot` for the upstream values in `fills` (extra entries are ignored).
 * Refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED when the combination is not listed. Undefined for a slot that specialization
 * does not change; its prepared row applies.
 */
export function lookupTemplateSlotV1(
  specialization: TemplateSpecializationV1,
  slot: string,
  fills: TemplateUpstreamFillsV1,
): TemplateSlotLookupV1 | undefined {
  const row = specialization.slots.get(slot);
  if (row === undefined) return undefined;
  const upstream = upstreamFills(row, fills);
  const entry =
    row.bound === undefined
      ? row.entries.get(templateUpstreamKeyV1(upstream))
      : boundEntry(row.bound, upstream);
  return entry === undefined ? combinationRefusal(slot, upstream) : { ok: true, entry };
}

/**
 * The entry of a literal typed from a bound accessor whose printed result fact is
 * `upstream[bound.binding]`. Its type is the result without `null` and `undefined`: a value
 * compared with null never matches. Operators follow that type as they follow a field kind; the
 * string members of a literal union are a value's candidates. Undefined (KST_TEMPLATE_FILL_COMBINATION_UNLISTED) for a result that
 * is not a literal's type.
 */
function boundEntry(
  bound: NonNullable<TemplateSpecializedSlotV1["bound"]>,
  upstream: TemplateUpstreamFillsV1,
): TemplateSpecializedEntryV1 | undefined {
  const text = upstream[bound.binding];
  const result = text === undefined ? undefined : printedResultFact(text);
  const core = result === undefined ? undefined : templateLiteralCoreV1(result);
  if (core === undefined) return undefined;
  if (bound.operators) {
    const kind =
      core.kind === "string"
        ? "text"
        : core.kind === "literal-union"
          ? core.values.every((value) => typeof value === "number")
            ? "number"
            : "enum"
          : core.kind === "number" || core.kind === "boolean" || core.kind === "date"
            ? core.kind
            : undefined;
    const operators = kind === undefined ? undefined : templateComparisonOperatorsV1(kind);
    if (operators === undefined) return undefined;
    return Object.freeze({ kind: "literal", candidates: operators, type: literalUnion(operators) });
  }
  const strings =
    core.kind === "literal-union" && core.values.every((value) => typeof value === "string")
      ? Object.freeze(core.values as readonly string[])
      : undefined;
  return Object.freeze({
    kind: "literal",
    ...(strings === undefined ? {} : { candidates: strings }),
    type: core,
  });
}

const PRINTED_MEMBER = /\s*("(?:[^"\\]|\\.)*"|[A-Za-z]+|-?[0-9][0-9A-Za-z.+-]*)\s*(\||$)/uy;

/**
 * The fact `printTypeFact` printed as `text`, for a literal's type with optional `null` and
 * `undefined` members (`number`, `"a" | "b" | undefined`); undefined for any other text. The parse
 * is exact: the fact must print back to `text`.
 */
function printedResultFact(text: string): TypeFact | undefined {
  const members: string[] = [];
  PRINTED_MEMBER.lastIndex = 0;
  while (PRINTED_MEMBER.lastIndex < text.length) {
    const match = PRINTED_MEMBER.exec(text);
    if (match === null) return undefined;
    members.push(match[1]!);
    if (match[2] === "") break;
  }
  let nullable = false;
  let optional = false;
  let base: TypeFact | undefined;
  const values: (string | number)[] = [];
  for (const member of members) {
    if (member === "null") nullable = true;
    else if (member === "undefined") optional = true;
    else if (member === "string" || member === "number" || member === "boolean")
      base = { kind: member };
    else if (member === "Date") base = DATE;
    else if (member.startsWith('"')) {
      try {
        values.push(JSON.parse(member) as string);
      } catch {
        return undefined;
      }
    } else if (Number.isFinite(Number(member))) values.push(Number(member));
    else return undefined;
  }
  let fact: TypeFact | undefined =
    base !== undefined && values.length === 0
      ? base
      : base === undefined && values.length > 0
        ? { kind: "literal-union", values }
        : undefined;
  if (fact === undefined) return undefined;
  if (nullable) fact = { kind: "nullable", inner: fact };
  if (optional) fact = { kind: "optional", inner: fact };
  return printTypeFact(fact) === text ? fact : undefined;
}

/**
 * Check one fill of a specialized slot: its upstream combination is listed and, where the
 * candidate set is finite, `value` is one of them (a collection name, a field-path key, or an enum
 * value). Refuses KST_TEMPLATE_FILL_COMBINATION_UNLISTED otherwise; undefined for a slot that specialization does not change.
 */
export function checkTemplateSlotFillV1(
  specialization: TemplateSpecializationV1,
  slot: string,
  value: string,
  fills: TemplateUpstreamFillsV1,
): TemplateSlotLookupV1 | undefined {
  const found = lookupTemplateSlotV1(specialization, slot, fills);
  if (found === undefined || !found.ok) return found;
  const { entry } = found;
  const listed =
    entry.kind === "collection"
      ? entry.candidates.includes(value)
      : entry.kind === "field"
        ? entry.candidates.some((candidate) => candidate.name === value)
        : (entry.kind === "value" || entry.kind === "literal") && entry.candidates !== undefined
          ? entry.candidates.includes(value)
          : true;
  return listed
    ? found
    : combinationRefusal(slot, upstreamFills(specialization.slots.get(slot)!, fills));
}

export interface TemplateSpecializationCacheV1 {
  /**
   * The specialization of `table` for this schema generation and dependency basis, computed on
   * first use. One entry per prepared table: a new generation or basis replaces it.
   */
  get(
    table: TemplateSlotTable,
    schema: TemplateSchemaFactsV1,
    dependencyBasis: string,
  ): TemplateSpecializationV1;
}

/**
 * Lazy, in-memory specialization cache. The key is the prepared table object plus the
 * schema generation and dependency basis. Table identity stands for the template declaration id:
 * a prepared table is immutable and is re-prepared when the declaration, its module or a
 * dependency it reads changes, so identity also covers module type context that the declaration
 * id alone does not. Entries die with their table; nothing is persisted.
 */
export function specializationCacheV1(): TemplateSpecializationCacheV1 {
  const entries = new WeakMap<TemplateSlotTable, TemplateSpecializationV1>();
  return Object.freeze({
    get(table: TemplateSlotTable, schema: TemplateSchemaFactsV1, dependencyBasis: string) {
      const cached = entries.get(table);
      if (
        cached !== undefined &&
        cached.generation === schema.generation &&
        cached.dependencyBasis === dependencyBasis
      ) {
        return cached;
      }
      const computed = specializeTemplateV1(table, schema, dependencyBasis);
      entries.set(table, computed);
      return computed;
    },
  });
}

/** The catalog input for a field type: a blob's is a file input, with no fill-time literal. */
function createInput(descriptor: StoredField["descriptor"]): TemplateCreateInputV1 | undefined {
  switch (descriptor.type) {
    case "text":
    case "number":
    case "boolean":
    case "date":
      return Object.freeze({ kind: descriptor.type });
    case "enum":
      return Object.freeze({
        kind: "enum",
        values: Object.freeze([...descriptor.values]),
        colors: enumValueColorsV1(descriptor.values, descriptor.colors),
        ...(templateMultipleEnumV1(descriptor) ? { multiple: true as const } : {}),
      });
    case "relationship":
      return Object.freeze({ kind: "relationship", target: descriptor.collection });
    case "json":
      return Object.freeze({ kind: "literal" });
    case "blob":
      return Object.freeze({ kind: "file" });
  }
}

/**
 * The create candidates of one collection, in declaration order: every stored field with a catalog
 * input (a blob's file input included), and a required JSON field as a fill-time literal. An
 * optional JSON field and a date with `stampWhen` are never listed. Whether a form can hold every
 * required candidate is the form's question (`libraryCreateFieldsV1`).
 */
export function createCandidatesV1(
  collection: TemplateSchemaCollectionV1,
): TemplateCreateCandidatesV1 {
  const fields: TemplateCreateFieldV1[] = [];
  for (const field of declaredStoredFields(collection)) {
    const { descriptor } = field;
    // Every write sets a stamped date, so no form asks for it.
    if ("stampWhen" in descriptor && descriptor.stampWhen !== undefined) continue;
    const required =
      descriptor.required && !("default" in descriptor && descriptor.default !== undefined);
    const input = createInput(descriptor);
    // A blob has no fill-time literal; its value is the uploaded blob the form submits.
    const value =
      descriptor.type === "blob"
        ? dbType(
            `Exclude<import("karst/db").CreateData${indexText(collection.key, field.name)}, undefined>`,
          )
        : writableValueFact(collection.key, field);
    if (input === undefined || value === undefined) continue;
    if (input.kind === "literal" && !required) continue;
    fields.push(Object.freeze({ field: field.name, required, input, value }));
  }
  return Object.freeze({ collection: collection.key, fields: Object.freeze(fields) });
}
