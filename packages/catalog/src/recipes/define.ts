/**
 * Library recipe authoring helpers.
 *
 * A library recipe is one module in this directory with one default `recipe({...})` export. Its
 * body is an ordered set of keyed entries in the batch's entry vocabulary: `instance` (a template
 * or stub create), `assembly` (a blueprint create) and `append` (an update that adds children to a
 * node of an existing instance). Every create lands in the recipe's area: one it creates, or
 * the area of a collection parameter. Parameters are the blueprint kinds plus `param.area`,
 * `param.instance` and `param.collection({ fromArea: true })`. A value anywhere in an entry may be
 * a parameter reference, a reference to an earlier entry, a condition or one of the computed
 * values below, or a blueprint's `columnsOf` over a fields parameter an assembly entry declares; `scripts/gen-recipe-tables.mts` checks what types cannot and writes the host
 * records that expansion reads.
 *
 * Build-time input only: nothing in `karst/catalog` or authored code imports this directory.
 */
import {
  BLUEPRINT_NODE,
  columnsOf,
  param as blueprintParam,
  scope,
  type ColumnsOf,
  type ExprRef,
  type ExternalRef,
  type FieldKind,
  type Json,
  type ParamDecl as BlueprintParamDecl,
  type ParamRef,
  type ScopeRef,
  type TemplateNode,
} from "../blueprints/define";
import type { StubSlots, TemplateName, TemplateSlots } from "../blueprints/template-slots.gen";

export { columnsOf, scope };
export type { ColumnsOf, ExprRef, ExternalRef, ScopeRef };

/** `present(param)`: whether an optional parameter was given; a boolean value, or a `when` condition. */
export interface Present {
  readonly [BLUEPRINT_NODE]: "present";
  readonly param: string;
}

/** `not(toggle)`: whether a toggle parameter is off; a `when` condition. */
export interface NotToggle {
  readonly [BLUEPRINT_NODE]: "not";
  readonly toggle: string;
}

/** A condition: a toggle parameter's name, `not(toggle)`, or `present(param)`. */
export type Condition = string | NotToggle | Present;

/**
 * `when(condition, value)`: the value, left out while the condition is false, so its slot or
 * parameter stays unset. Around an entry, the entry is left out; `present(p)` there makes `p`
 * present inside it.
 */
export interface RecipeWhen<T = unknown> {
  readonly [BLUEPRINT_NODE]: "recipe-when";
  readonly condition: Condition;
  readonly value: T;
}

/** `ref(key, part?)`: what the earlier entry `key` created, or with `part` that assembly part's. */
export interface EntryRef {
  readonly [BLUEPRINT_NODE]: "ref";
  readonly key: string;
  readonly part?: string;
}

/** `storedKey(param)`: the stored key of the field a text parameter names, such as `customerId` for a relationship `customer`. */
export interface StoredKey {
  readonly [BLUEPRINT_NODE]: "stored-key";
  readonly param: string;
}

/** A field declaration for `withField`: its name and members, any of them a recipe value. */
export type FieldValue = {
  readonly name: string | RecipeValue;
  readonly type: FieldKind;
  readonly [member: string]: RecipeJson;
};

/** `withField(fields, ...added)`: a `param.fields` value with more fields at its end, in order. */
export interface WithField {
  readonly [BLUEPRINT_NODE]: "with-field";
  readonly fields: string;
  readonly added: readonly FieldValue[];
}

/** `path(...)`: literal and parameter text joined, for a route path or a module path. */
export interface Path {
  readonly [BLUEPRINT_NODE]: "path";
  readonly parts: readonly (string | ParamRef)[];
}

/** `firstSet(...values)`: the first of its values that is set, for a placement or a name; every value but the last may be unset. */
export interface FirstSet {
  readonly [BLUEPRINT_NODE]: "first-set";
  readonly values: readonly RecipeJson[];
}

/** A value expansion computes. */
export type RecipeValue =
  | ParamRef
  | Present
  | RecipeWhen
  | EntryRef
  | StoredKey
  | WithField
  | Path
  | FirstSet;

/** JSON in which any value may be a recipe value. */
export type RecipeJson =
  | Json
  | RecipeValue
  | readonly RecipeJson[]
  | { readonly [key: string]: RecipeJson };

type Slots = TemplateSlots & StubSlots;
/** A template or a stub, which an `instance` entry fills. */
type Fillable = keyof Slots;
/**
 * A slot value as a recipe fills it: its blueprint value, a recipe value, or the value with recipe
 * values in its arrays and objects. Expansion leaves out an array item that is unset, such as a
 * column or a child in `when(toggle, ...)` while the toggle is off.
 */
type RecipeFill<T> =
  | T
  | RecipeValue
  | (T extends readonly (infer I)[]
      ? readonly RecipeFill<I>[]
      : T extends object
        ? { readonly [K in keyof T]: RecipeFill<T[K]> }
        : never);
/** A template's or stub's slots as a recipe fills them. */
export type RecipeFills<N extends Fillable> = {
  readonly [S in keyof Slots[N]]: RecipeFill<Slots[N][S]>;
};

/** `instance(template, fills, { placement, name })`: an `instance.create` of a template or stub. */
export interface InstanceEntry {
  readonly [BLUEPRINT_NODE]: "instance";
  readonly template: string;
  readonly fills: { readonly [slot: string]: unknown };
  readonly placement: RecipeJson;
  readonly name?: string | RecipeValue;
}

/**
 * A CRUD entry's related lists, as a CRUD create of the request gets them (`crudRelatedListsV1`):
 * each relationship target's one record page lists the new records, except the relationship the
 * text parameter `except` names (one the recipe lists itself). With `headings: "other"`, a
 * collection holding two relationships heads each list by the other target's plural label, such
 * as Ingredients on a recipe's page.
 */
export interface RelatedLists {
  readonly except?: string;
  readonly headings?: "other";
}

/** `assembly(blueprint, params, { placements, relatedLists })`: an `assembly.create`. */
export interface AssemblyEntry {
  readonly [BLUEPRINT_NODE]: "assembly";
  readonly blueprint: string;
  readonly params: { readonly [param: string]: RecipeJson };
  readonly placements?: { readonly [part: string]: RecipeJson };
  readonly relatedLists?: RelatedLists;
}

/** `append(instance, { template, slot }, children)`: an `instance.update` with only `append`. */
export interface AppendEntry {
  readonly [BLUEPRINT_NODE]: "append";
  readonly id: ParamRef;
  readonly template: string;
  readonly slot: string;
  readonly children: readonly TemplateNode[];
}

export type Entry = InstanceEntry | AssemblyEntry | AppendEntry;

interface ParamDeclBase {
  readonly [BLUEPRINT_NODE]: "param-decl";
  readonly doc?: string;
  readonly optional?: true;
}

/** A recipe parameter: a blueprint kind, an existing collection, an existing instance or an area slug. */
export type ParamDecl =
  | Exclude<BlueprintParamDecl, { readonly kind: "collection" | "text" }>
  | (ParamDeclBase & {
      readonly kind: "text";
      readonly default?: string;
      /** Left out, the value is the singular of the collection parameter it names, such as recipe for recipes. */
      readonly singularOf?: string;
    })
  | (ParamDeclBase & {
      readonly kind: "collection";
      readonly default?: string;
      readonly fromArea?: true;
    })
  | (ParamDeclBase & { readonly kind: "area"; readonly default?: string })
  | (ParamDeclBase & {
      readonly kind: "instance";
      readonly holds: TemplateName;
      readonly of: string;
    });

/**
 * A part of an application a construction builds, from the one vocabulary the classifier's
 * construction pool uses: a recipe declares every role it fills, and selection keeps one
 * construction per role.
 */
export type RecipeRole =
  | "collection"
  | "create form"
  | "edit form"
  | "list"
  | "board"
  | "calendar"
  | "record page";

export interface RecipeDefinition {
  readonly name: string;
  readonly description: string;
  /** The roles the recipe fills, each once. */
  readonly roles: readonly RecipeRole[];
  readonly params: { readonly [name: string]: ParamDecl };
  /**
   * A new area named by an area parameter, or the area of a `collection({ fromArea: true })`
   * parameter's collection; with `optional: true`, no area while that collection has none.
   */
  readonly area: { readonly create: ParamRef } | { readonly of: string; readonly optional?: true };
  /** Keyed entries in order; a key names its entry in results and in `ref`. */
  readonly entries: { readonly [key: string]: Entry | RecipeWhen<Entry> };
}

export interface Recipe extends RecipeDefinition {
  readonly [BLUEPRINT_NODE]: "recipe";
}

const node = <T extends object>(value: T): T => Object.freeze(value);

export function recipe(definition: RecipeDefinition): Recipe {
  return node({ ...definition, [BLUEPRINT_NODE]: "recipe" as const });
}

/** A child template under an `instance` fill or `append`, with recipe values in its slots. */
export function template<N extends TemplateName>(
  name: N,
  fills: NoInfer<RecipeFills<N>>,
): TemplateNode<N> {
  return node({
    [BLUEPRINT_NODE]: "template" as const,
    template: name,
    fills: fills as TemplateNode["fills"],
  });
}

export function instance<N extends Fillable>(
  name: N,
  fills: NoInfer<RecipeFills<N>>,
  options: { readonly placement: RecipeJson; readonly name?: string | RecipeValue },
): InstanceEntry {
  return node({
    [BLUEPRINT_NODE]: "instance" as const,
    template: name,
    fills: fills as InstanceEntry["fills"],
    ...options,
  });
}

export function assembly(
  blueprint: string,
  params: AssemblyEntry["params"],
  options: {
    readonly placements?: AssemblyEntry["placements"];
    readonly relatedLists?: RelatedLists;
  } = {},
): AssemblyEntry {
  return node({ [BLUEPRINT_NODE]: "assembly" as const, blueprint, params, ...options });
}

export function append<N extends TemplateName>(
  id: ParamRef,
  at: { readonly template: N; readonly slot: keyof TemplateSlots[N] & string },
  children: readonly TemplateNode[],
): AppendEntry {
  return node({
    [BLUEPRINT_NODE]: "append" as const,
    id,
    template: at.template,
    slot: at.slot,
    children,
  });
}

export function when<T>(condition: Condition, value: T): RecipeWhen<T> {
  return node({ [BLUEPRINT_NODE]: "recipe-when" as const, condition, value });
}

export function not(toggle: string): NotToggle {
  return node({ [BLUEPRINT_NODE]: "not" as const, toggle });
}

export function present(param: string): Present {
  return node({ [BLUEPRINT_NODE]: "present" as const, param });
}

export function ref(key: string, part?: string): EntryRef {
  return node({ [BLUEPRINT_NODE]: "ref" as const, key, ...(part === undefined ? {} : { part }) });
}

export function storedKey(param: string): StoredKey {
  return node({ [BLUEPRINT_NODE]: "stored-key" as const, param });
}

export function withField(
  fields: string,
  ...added: readonly [FieldValue, ...FieldValue[]]
): WithField {
  return node({ [BLUEPRINT_NODE]: "with-field" as const, fields, added });
}

export function path(...parts: readonly (string | ParamRef)[]): Path {
  return node({ [BLUEPRINT_NODE]: "path" as const, parts });
}

export function firstSet(
  first: RecipeJson,
  ...rest: readonly [RecipeJson, ...RecipeJson[]]
): FirstSet {
  return node({ [BLUEPRINT_NODE]: "first-set" as const, values: [first, ...rest] });
}

type Options<D> = Omit<D, typeof BLUEPRINT_NODE | "kind">;
const declare = <K extends ParamDecl["kind"]>(
  kind: K,
  options: Options<Extract<ParamDecl, { readonly kind: K }>>,
): ParamDecl => node({ ...options, kind, [BLUEPRINT_NODE]: "param-decl" as const }) as ParamDecl;

/** `param("name")` references a parameter; `param.<kind>({...})` declares one, the blueprint kinds among them. */
export const param = Object.assign((name: string): ParamRef => blueprintParam(name), {
  // oxlint-disable-next-line typescript/no-misused-spread -- blueprintParam is Object.assign'd; this copies its kind declarers
  ...blueprintParam,
  /** A new collection's name; with `fromArea: true` an existing collection of any area, which must exist. */
  collection: (options: Options<Extract<ParamDecl, { readonly kind: "collection" }>> = {}) =>
    declare("collection", options),
  /** Text; with `singularOf`, a left-out value is the singular of that collection parameter's value. */
  text: (options: Options<Extract<ParamDecl, { readonly kind: "text" }>> = {}) =>
    declare("text", options),
  /** An area slug, `[a-z][a-z0-9-]*`: a new area's with `area: { create }`. */
  area: (options: Options<Extract<ParamDecl, { readonly kind: "area" }>> = {}) =>
    declare("area", options),
  /** An existing instance holding exactly one node of template `holds` over the collection parameter `of`'s collection. */
  instance: (options: Options<Extract<ParamDecl, { readonly kind: "instance" }>>) =>
    declare("instance", options),
});
