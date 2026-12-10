/**
 * Library blueprint authoring helpers.
 *
 * A library blueprint is one module in this directory with one default `blueprint({...})` export.
 * Its parts are `template(name, fills)` trees. A fill is a literal, a field name, `param("name")`,
 * `scope("binding")`, `expr("source")`, an `{ module, export }` reference, a computed
 * `columnsOf("fields", "titleField")`, `filtersOf("fields")` or `multilineOf("fields")`, or child templates, some wrapped in `when("toggle", ...)`. Slot names and value kinds are typed from the generated
 * `template-slots.gen.ts`, so the catalog typecheck refuses a wrong slot. A parameter reference
 * does not carry its parameter's kind; `scripts/gen-blueprint-tables.mts` checks kinds, required
 * slots in context, `when` targets, unused parameters and optional parameters feeding required slots,
 * and writes the host records.
 *
 * Build-time input only: nothing in `karst/catalog` or authored code imports this directory.
 */
import type { TemplateName, TemplateSlots } from "./template-slots.gen";

/** Runtime tag of every helper value; the generator tells helper values from literals by it. */
export const BLUEPRINT_NODE: unique symbol = Symbol.for("karst.blueprint.node");

/** A JSON literal fill value. */
export type Json =
  | null
  | boolean
  | number
  | string
  | readonly Json[]
  | { readonly [key: string]: Json };

/** A JSON server filter literal for a `Where<CollectionName>` slot. */
export type WhereLiteral = { readonly [field: string]: Json };

export type ParamKind =
  | "collection"
  | "fields"
  | "field"
  | "text"
  | "number"
  | "enum"
  | "toggle"
  | "component"
  | "labels"
  | "fieldNames"
  | "json";

/** A field kind of `collection()`. */
export type FieldKind =
  | "text"
  | "number"
  | "boolean"
  | "date"
  | "enum"
  | "relationship"
  | "join"
  | "json"
  | "blob";

/**
 * A field declaration as `collection()` takes it: its kind, with a relationship's or join's target
 * collection, and any other member (`required`, `values`, ...) as JSON.
 */
export type FieldDeclaration = { readonly type: FieldKind; readonly [member: string]: Json };

/**
 * A `param.fields` value: an ordered list of named field declarations, optionally with the form
 * hint `multiline: true` on a text field. List order is the collection's field order.
 */
export type FieldList = readonly (FieldDeclaration & {
  readonly name: string;
  readonly multiline?: true;
})[];

/**
 * `param("name")`. `K` names the parameter kinds the slot accepts, for readers of the generated
 * slot types; a reference does not know its parameter's kind, so the generator checks it.
 */
// oxlint-disable-next-line eslint/no-unused-vars -- K is a phantom kind read by the generated slot types
export interface ParamRef<K extends ParamKind = ParamKind> {
  readonly [BLUEPRINT_NODE]: "param";
  readonly name: string;
}

/** `scope("name")`: a binding visible at the slot. */
export interface ScopeRef {
  readonly [BLUEPRINT_NODE]: "scope";
  readonly name: string;
}

/** `expr("source")`: an expression fill in source form. */
export interface ExprRef {
  readonly [BLUEPRINT_NODE]: "expr";
  readonly source: string;
}

/**
 * `columnsOf("fields", "titleField")`: table columns the expansion computes for a `row-keys` slot
 *: the title field first, then the other fields of the
 * `fields` parameter in declaration order, each as its stored key with a readable header. The
 * `field` parameter is a field of the collection the `fields` parameter declares, and the slot reads
 * that collection.
 */
export interface ColumnsOf {
  readonly [BLUEPRINT_NODE]: "columns-of";
  readonly fields: string;
  readonly title: string;
}

/**
 * `filtersOf("fields")`: a list's filter inputs for a `filter-fields` slot, the fields parameter's
 * enum and relationship fields in field order (a relationship by its stored key), each with a
 * readable label; the fill adds an enum's options and colors. No such field leaves the slot out.
 */
export interface FiltersOf {
  readonly [BLUEPRINT_NODE]: "filters-of";
  readonly fields: string;
}

/** `multilineOf("fields")`: the names of the fields parameter's `multiline: true` text fields, for a form's `multiline` slot. */
export interface MultilineOf {
  readonly [BLUEPRINT_NODE]: "multiline-of";
  readonly fields: string;
}

/** `not("toggle")`: the toggle parameter's opposite, for a boolean slot. */
export interface Not {
  readonly [BLUEPRINT_NODE]: "not";
  readonly toggle: string;
}

/**
 * `falseUnless("toggle")`: false while the toggle parameter is off; left out while it is on, so a
 * boolean slot keeps its default.
 */
export interface FalseUnless {
  readonly [BLUEPRINT_NODE]: "false-unless";
  readonly toggle: string;
}

/**
 * `whileSet("toggle", "param")`: the toggle's value while the optional parameter is set; left out
 * while it is unset, so a boolean slot keeps its default. Dashboard sorts its list descending only
 * by a given `listSortField`.
 */
export interface WhileSet {
  readonly [BLUEPRINT_NODE]: "while-set";
  readonly toggle: string;
  readonly param: string;
}

/** An export of a target module (project path) or of a package (specifier). */
export type ExternalRef = { readonly module: string; readonly export: string };

/** `template(name, fills)`. */
export interface TemplateNode<N extends TemplateName = TemplateName> {
  readonly [BLUEPRINT_NODE]: "template";
  readonly template: N;
  readonly fills: { readonly [slot: string]: unknown };
}

/**
 * `when(toggle, node)`: `node` is left out of the expansion while the toggle is off. A part root or
 * a child template may name an optional parameter instead: the node is left out while that
 * parameter is absent, and its slots read the parameter as given.
 */
export interface When<T extends TemplateNode = TemplateNode> {
  readonly [BLUEPRINT_NODE]: "when";
  readonly toggle: string;
  readonly node: T;
}

interface ParamDeclBase {
  readonly [BLUEPRINT_NODE]: "param-decl";
  /** Documentation for authors; not part of the blueprint version. */
  readonly doc?: string;
  /**
   * The parameter may be absent: expansion then leaves the slots it feeds unfilled, so it feeds
   * only slots that are optional where they stand. It has no default.
   */
  readonly optional?: true;
}

export type ParamDecl = ParamDeclBase &
  (
    | { readonly kind: "collection"; readonly default?: string }
    | { readonly kind: "fields"; readonly default?: FieldList }
    /**
     * A field of the collection parameter `of`, of one of `kinds`; `unique: true` takes only a
     * field declared `required: true` and `unique: true`, as a record page's slug field, or `"id"`,
     * which fills no slot. `defaultFrom` (with `unique`) names a field parameter of the same `of`:
     * left out, this one takes that one's field when it qualifies, else `"id"`.
     */
    | {
        readonly kind: "field";
        readonly of: string;
        readonly kinds?: readonly string[];
        readonly unique?: true;
        readonly defaultFrom?: string;
      }
    | { readonly kind: "text"; readonly default?: string }
    | {
        readonly kind: "number";
        readonly default?: number;
        readonly min?: number;
        readonly max?: number;
      }
    | { readonly kind: "enum"; readonly values: readonly string[]; readonly default?: string }
    | { readonly kind: "toggle"; readonly default: boolean }
    | { readonly kind: "component" }
    /**
     * Labels by field name, `{ <field>: "<label>" }`, for a `field-labels` slot: each key a field of
     * the `fields` parameter `of` (a recipe names its fields in `fields` instead).
     */
    | {
        readonly kind: "labels";
        readonly of?: string;
        readonly fields?: readonly string[];
      }
    /**
     * Field names of the `fields` parameter `of`, in order, each once, for an `asked-fields` slot;
     * every required field without a default among them.
     */
    | { readonly kind: "fieldNames"; readonly of: string }
    /**
     * A JSON object or list for a literal slot whose fill-time source checks it: a `where` filter, a
     * list's `columns` (`row-keys`), a dashboard's `counts` (`count-cards`) or a list's `badges`
     * (`badge-fields`).
     */
    | { readonly kind: "json" }
  );

export interface BlueprintDefinition {
  readonly name: string;
  readonly description: string;
  readonly params: { readonly [name: string]: ParamDecl };
  /** Part keys are fixed here; no key is privileged. The assembly record has its own module. */
  readonly parts: { readonly [part: string]: TemplateNode | When };
}

export interface Blueprint extends BlueprintDefinition {
  readonly [BLUEPRINT_NODE]: "blueprint";
}

export function blueprint(definition: BlueprintDefinition): Blueprint {
  return Object.freeze({ ...definition, [BLUEPRINT_NODE]: "blueprint" as const });
}

export function template<N extends TemplateName>(
  name: N,
  fills: NoInfer<TemplateSlots[N]>,
): TemplateNode<N> {
  return Object.freeze({
    [BLUEPRINT_NODE]: "template" as const,
    template: name,
    fills: fills as TemplateNode["fills"],
  });
}

export function scope(name: string): ScopeRef {
  return Object.freeze({ [BLUEPRINT_NODE]: "scope" as const, name });
}

export function expr(source: string): ExprRef {
  return Object.freeze({ [BLUEPRINT_NODE]: "expr" as const, source });
}

export function columnsOf(fields: string, title: string): ColumnsOf {
  return Object.freeze({ [BLUEPRINT_NODE]: "columns-of" as const, fields, title });
}

export function filtersOf(fields: string): FiltersOf {
  return Object.freeze({ [BLUEPRINT_NODE]: "filters-of" as const, fields });
}

export function multilineOf(fields: string): MultilineOf {
  return Object.freeze({ [BLUEPRINT_NODE]: "multiline-of" as const, fields });
}

export function not(toggle: string): Not {
  return Object.freeze({ [BLUEPRINT_NODE]: "not" as const, toggle });
}

export function falseUnless(toggle: string): FalseUnless {
  return Object.freeze({ [BLUEPRINT_NODE]: "false-unless" as const, toggle });
}

export function whileSet(toggle: string, param: string): WhileSet {
  return Object.freeze({ [BLUEPRINT_NODE]: "while-set" as const, toggle, param });
}

export function when<T extends TemplateNode>(toggle: string, node: T): When<T> {
  return Object.freeze({ [BLUEPRINT_NODE]: "when" as const, toggle, node });
}

type Options<K extends ParamDecl["kind"]> = Omit<
  Extract<ParamDecl, { readonly kind: K }>,
  typeof BLUEPRINT_NODE | "kind"
>;

const declare = <K extends ParamDecl["kind"]>(kind: K, options: Options<K>): ParamDecl =>
  Object.freeze({ ...options, kind, [BLUEPRINT_NODE]: "param-decl" as const }) as ParamDecl;

/** `param("name")` references a parameter; `param.<kind>({...})` declares one. */
export const param = Object.assign(
  (name: string): ParamRef => Object.freeze({ [BLUEPRINT_NODE]: "param" as const, name }),
  {
    /** An existing collection, or a new collection's name in a schema blueprint. */
    collection: (options: Options<"collection"> = {}) => declare("collection", options),
    /**
     * An ordered field list such as `[{ name: "title", type: "text", required: true }, { name:
     * "owner", type: "relationship", collection: "people" }]`; feeds only `Collection.fields` (as its
     * field object, in list order), `columnsOf`, `filtersOf` and `multilineOf`. A create checks the declarations
     * at fill time. Over an existing collection the part borrows it when every declared
     * field exists there with the same kind and target; assembly updates may add only fields that are
     * optional or required with a default.
     */
    fields: (options: Options<"fields"> = {}) => declare("fields", options),
    /** A field of the collection parameter `of`. */
    field: (options: Options<"field">) => declare("field", options),
    text: (options: Options<"text"> = {}) => declare("text", options),
    number: (options: Options<"number"> = {}) => declare("number", options),
    enum: (options: Options<"enum">) => declare("enum", options),
    toggle: (options: Options<"toggle">) => declare("toggle", options),
    /**
     * An exported component as `{ module, export }`, a project module path or a package specifier;
     * feeds only `external-reference` slots. The fill refuses a project module that does not export it.
     */
    component: (options: Options<"component"> = {}) => declare("component", options),
    /** Labels by field name; feeds only `field-labels` slots, such as a page's `labels`. */
    labels: (options: Options<"labels">) => declare("labels", options),
    /** Field names in order; feeds only `asked-fields` slots, such as a create form's `askFields`. */
    fieldNames: (options: Options<"fieldNames">) => declare("fieldNames", options),
    /** A JSON object or list; feeds only a `where`, `row-keys`, `count-cards` or `badge-fields` slot, which checks it at fill time. */
    json: (options: Options<"json"> = {}) => declare("json", options),
  },
);
