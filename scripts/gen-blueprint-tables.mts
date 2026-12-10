/**
 * Library blueprint records.
 *
 * Evaluates each blueprint module in `packages/catalog/src/blueprints/` (one default
 * `blueprint({...})` export, written with `define.ts`) against the generated library template
 * tables and writes `packages/project-service/src/blueprints.gen.ts`: per blueprint its name,
 * description, parameters, raw parts, targets and version.
 *
 * Raw parts name child templates by name and carry no version pins; pins come from the library at
 * create. An assembly update without upgrade keeps the recorded version of a child whose key and
 * template the part's record holds; any other child takes the library's current one
 * (`pinnedFillsV1`). An upgrade takes current versions throughout. Every child node gets its
 * deterministic key here (`c:` plus 6 base32 characters of BLAKE3 over the blueprint name, part
 * key and the node's path in the source). A parameter fill keeps the slot's fill kind and names the parameter
 * (`{ kind: "literal", param }`, `{ kind: "field-path", param }`); expansion substitutes it.
 *
 * The catalog typecheck checks slot names and value kinds from `template-slots.gen.ts`. This
 * generator checks what types cannot, naming the file and path: unknown or unused parameters,
 * parameter kinds against slots and field parameters against their slot's collection and filter
 * (a collection title's field parameter: the collection the part creates, scalar kinds),
 * optional parameters feeding a slot required where it stands (an absent one leaves its slots
 * unfilled), `when` toggles and targets, children the fill would not admit (and pages and collections, which
 * are part roots only), stubs anywhere, scope bindings not visible at their slot, required slots in context, values
 * for slots a parent provides or the fill completes (`libraryTemplateSlotFillCompletedV1`), field
 * objects (a `param.fields` default or a literal `Collection.fields`: field kinds and relationship
 * targets), and key collisions. What a child receives follows
 * the fill (`libraryPassedV1`, `libraryProvidedFillsV1`). A `columnsOf(fields, titleField)` fill
 * becomes a computed fill (`{ kind: "literal", compute: "columns-of", params }`) after its check; `multilineOf(fields)` becomes `compute: "multiline-of"`
 * and `filtersOf(fields)` `compute: "filters-of"`.
 * The template tree reader (`templateTreeV1`) is shared with `gen-recipe-tables.mts`, whose
 * entries hold template trees too. `--check` is the staleness gate.
 */
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { canonicalJsonText } from "../packages/crypto/src/canonical-json.ts";
import { hashCanonicalId } from "../packages/crypto/src/js-primitives.ts";
import { libraryTemplateRecords } from "../packages/catalog/src/templates/tables.gen.ts";
import {
  BLUEPRINT_NODE,
  type Blueprint,
  type ParamDecl,
} from "../packages/catalog/src/blueprints/define.ts";
import type { TypeFact } from "../packages/nf-core/src/template-type-facts.ts";
import {
  templateSlotActiveV1,
  type TemplateFillValue,
} from "../packages/nf-transform/src/template/fill.ts";
import type {
  TemplateSlot,
  TemplateSlotTable,
} from "../packages/nf-transform/src/template/prepare.ts";
import type { TemplateFieldFilter } from "../packages/nf-core/src/template-holes.ts";
import {
  isLibraryStubModuleV1,
  libraryPassedV1,
  libraryPassesThroughV1,
  libraryTemplateSlotFillCompletedV1,
  type LibraryRowsSourceV1,
  type LibraryTemplateIdentityV1,
} from "../packages/project-service/src/library-templates.ts";
import { templateComparisonOperatorsV1 } from "../packages/nf-transform/src/template/specialization.ts";
import {
  blueprintChildAllowed,
  libraryIdentity,
  rootOnlyTemplate,
  slotParamKinds,
} from "./gen-template-tables.mts";
import { writeFileIfChanged } from "./write-if-changed.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const BLUEPRINT_DIR = join(REPO, "packages/catalog/src/blueprints");
const DEFAULT_OUTPUT = join(REPO, "packages/project-service/src/blueprints.gen.ts");
const NAME = "gen-blueprint-tables";
/** Modules in the blueprint directory that are not blueprints. */
const SUPPORT = new Set(["define.ts", "template-slots.gen.ts"]);
const FIELD_KINDS = new Set([
  "text",
  "number",
  "boolean",
  "date",
  "enum",
  "relationship",
  "join",
  "json",
  "blob",
]);
/** Field kinds a collection title may name. */
const TITLE_KINDS = new Set(["text", "number", "boolean", "date", "enum"]);

export class Refusal extends Error {}
class UsageError extends Error {}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

type Untagged<T> = T extends unknown ? Omit<T, typeof BLUEPRINT_NODE> : never;
export type BlueprintParamV1 = Untagged<ParamDecl>;

export type BlueprintFillV1 =
  | { readonly kind: "literal"; readonly value: Json }
  | { readonly kind: "literal" | "field-path" | "external-reference"; readonly param: string }
  /** Computed at expansion from parameter values: `columns-of` takes `[fields, titleField]`, `multiline-of` and `filters-of` `[fields]`. */
  | {
      readonly kind: "literal";
      readonly compute: "columns-of";
      readonly params: readonly [string, string];
    }
  | {
      readonly kind: "literal";
      readonly compute: "multiline-of" | "filters-of";
      readonly params: readonly [string];
    }
  /** `not` takes `[toggle]`: the toggle's opposite; `false-unless` false while it is off, else no value. */
  | {
      readonly kind: "literal";
      readonly compute: "not" | "false-unless";
      readonly params: readonly [string];
    }
  /** `while-set` takes `[toggle, param]`: the toggle's value while the optional param is set, else no value. */
  | {
      readonly kind: "literal";
      readonly compute: "while-set";
      readonly params: readonly [string, string];
    }
  | { readonly kind: "field-path"; readonly path: readonly string[] }
  | { readonly kind: "scope-binding"; readonly name: string }
  | { readonly kind: "expression"; readonly source: string }
  | { readonly kind: "external-reference"; readonly module: string; readonly export: string }
  | ({ readonly kind: "child-template" } & BlueprintChildV1)
  | { readonly kind: "child-list"; readonly items: readonly BlueprintChildV1[] };

export interface BlueprintChildV1 {
  readonly key: string;
  readonly template: string;
  readonly fills: Readonly<Record<string, BlueprintFillV1>>;
  readonly when?: string;
}

/** `when` names the toggle that keeps the part, or an optional parameter that keeps it while given. */
export interface BlueprintPartV1 {
  readonly template: string;
  readonly fills: Readonly<Record<string, BlueprintFillV1>>;
  readonly when?: string;
}

export interface BlueprintRecordV1 {
  readonly name: string;
  readonly description: string;
  readonly params: Readonly<Record<string, BlueprintParamV1>>;
  readonly parts: Readonly<Record<string, BlueprintPartV1>>;
  readonly targets: readonly ("project" | "program")[];
  readonly version: string;
}

/** A recipe fill's condition: a toggle by name, on (or off with `not`), or whether an optional parameter is present. */
export type FillConditionV1 =
  | { readonly toggle: string; readonly not?: true }
  | { readonly present: string };

/**
 * A fill as the shared tree reader returns it: a blueprint fill, or one only a recipe writes
 * (`gen-recipe-tables.mts`): a computed `stored-key`, `present` or `path` fill, a literal whose
 * `value` holds recipe values (`holes`), a reference to an earlier entry, and the condition that
 * keeps any fill.
 */
export type TreeFillV1 = (
  | BlueprintFillV1
  | {
      readonly kind: "literal" | "field-path";
      readonly compute: "stored-key" | "present" | "path";
      readonly params: readonly string[];
      readonly type?: string;
      readonly parts?: readonly (string | { readonly param: string })[];
    }
  | {
      readonly kind: "literal";
      readonly compute: "holes";
      readonly params: readonly string[];
      readonly value: unknown;
    }
  | { readonly kind: "literal"; readonly ref: string; readonly part?: string }
) & { readonly condition?: FillConditionV1 };

/** The parameter a condition reads. */
export const conditionParam = (condition: FillConditionV1): string =>
  "toggle" in condition ? condition.toggle : condition.present;

const toPosix = (path: string): string => path.replaceAll(sep, "/");
export const tag = (value: unknown): string | undefined =>
  typeof value === "object" && value !== null
    ? (value as { [BLUEPRINT_NODE]?: string })[BLUEPRINT_NODE]
    : undefined;
export const plainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" &&
  value !== null &&
  Object.getPrototypeOf(value) === Object.prototype &&
  tag(value) === undefined;

/** `c:` plus 6 lowercase base32 characters of BLAKE3(blueprint name, part key, path); the encoding of `keyedTemplateFillsV1`. */
export function blueprintChildKeyV1(
  blueprint: string,
  part: string,
  path: readonly (string | number)[],
): string {
  const hex = hashCanonicalId(
    "b3:",
    new TextEncoder().encode(JSON.stringify([blueprint, part, path])),
  ).slice(3, 11);
  let bits = Number.parseInt(hex, 16) >>> 2;
  let text = "";
  for (let index = 0; index < 6; index += 1) {
    text = "abcdefghijklmnopqrstuvwxyz234567"[bits & 31]! + text;
    bits >>>= 5;
  }
  return `c:${text}`;
}

/** `v:` BLAKE3 of the canonical record without its description and parameter docs (A5). */
export function blueprintVersionV1(record: Omit<BlueprintRecordV1, "version">): string {
  const { description: _description, params, ...rest } = record;
  const semantic = {
    ...rest,
    params: Object.fromEntries(
      Object.entries(params).map(([name, { doc: _doc, ...decl }]) => [name, decl]),
    ),
  };
  return hashCanonicalId(
    "v:",
    new TextEncoder().encode(`catalog-blueprint-v1\0${canonicalJsonText(semantic)}`),
  );
}

export function json(value: unknown, at: string): Json {
  if (value === null || typeof value === "boolean" || typeof value === "string") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((item, index) => json(item, `${at}[${index}]`));
  if (plainObject(value))
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, json(item, `${at}.${key}`)]),
    );
  throw new Refusal(
    `${at}: ${tag(value) === undefined ? "not a JSON value" : `${tag(value)} is not allowed inside a literal`}`,
  );
}

/**
 * A field object as `collection()` takes it, for a `param.fields` default or a literal
 * `collection-fields` slot: each field an object with a field kind, a relationship or join with its
 * target collection. Fill time checks the rest (`collection-fields`).
 */
function fieldObject(value: unknown, at: string): void {
  if (!plainObject(value))
    throw new Refusal(`${at}: a field object maps field names to declarations`);
  for (const [name, field] of Object.entries(value)) {
    const type = plainObject(field) ? field.type : undefined;
    if (typeof type !== "string" || !FIELD_KINDS.has(type))
      throw new Refusal(
        `${at}.${name}: a field declaration needs a type among ${[...FIELD_KINDS].join(", ")}`,
      );
    if (
      (type === "relationship" || type === "join") &&
      typeof (field as Record<string, unknown>).collection !== "string"
    ) {
      throw new Refusal(`${at}.${name}: a ${type} field names its target collection`);
    }
  }
}

/** A `param.fields` default: an ordered list of `{ name, ...declaration }` fields with unique names. */
export function fieldList(value: unknown, at: string): void {
  if (!Array.isArray(value))
    throw new Refusal(`${at}: a fields value is an ordered list of { name, type, ... } fields`);
  const names = value.map((field, index) =>
    plainObject(field) && typeof field.name === "string" && field.name !== ""
      ? field.name
      : (() => {
          throw new Refusal(`${at}[${index}]: a field needs a name`);
        })(),
  );
  if (new Set(names).size !== names.length) throw new Refusal(`${at}: field names must be unique`);
  fieldObject(
    Object.fromEntries(
      value.map(({ name, multiline: _multiline, ...declaration }) => [name, declaration]),
    ),
    at,
  );
}

function literalFits(type: TypeFact | undefined, value: Json): boolean {
  switch (type?.kind) {
    case "string":
    case "date":
      return typeof value === "string";
    case "number":
      return typeof value === "number";
    case "boolean":
      return typeof value === "boolean";
    case "literal-union":
      return type.values.includes(value as string | number);
    case "nullable":
      return value === null || literalFits(type.inner, value);
    case "opaque":
      return type.text !== "CollectionName" || typeof value === "string";
    default:
      return true;
  }
}

/** What a template node receives from its parent: provided fills, the rows source and visible scope names. */
export interface Received {
  readonly provided: Readonly<Record<string, TreeFillV1>>;
  readonly rows: LibraryRowsSourceV1 | undefined;
  readonly outer: ReadonlySet<string>;
}

/** Whether a field of `kind` passes a field-path slot's filter (the specialization's field candidates). */
function filterAdmits(filter: TemplateFieldFilter, kind: string): boolean {
  switch (filter) {
    case "any":
    case "writable":
    // A declared kind is a type; a multiple enum, which no sortable slot takes, has kind "multiple enum".
    case "sortable":
      return true;
    case "editable-scalar":
      return ["text", "number", "boolean", "date", "enum"].includes(kind);
    case "enum-or-boolean":
      return kind === "enum" || kind === "boolean";
    case "groupable":
      return kind === "enum" || kind === "boolean" || kind === "date";
    case "comparable":
      return (
        templateComparisonOperatorsV1(
          kind as Parameters<typeof templateComparisonOperatorsV1>[0],
        ) !== undefined
      );
    case "relationship-to":
      return kind === "relationship";
    default:
      return kind === filter;
  }
}

/**
 * Checks one parameter declaration of a blueprint kind (recipes declare these too) and returns it
 * as the record keeps it. `params` are the definition's declarations, for a field's `of`.
 */
export function readParamDecl(
  params: { readonly [name: string]: { readonly kind?: string } },
  decl: unknown,
  at: string,
): BlueprintParamV1 {
  if (tag(decl) !== "param-decl")
    throw new Refusal(`${at}: declare parameters with param.<kind>({...})`);
  const { [BLUEPRINT_NODE]: _tag, ...data } = decl as ParamDecl;
  const fits = (fit: boolean, reason: string): void => {
    if (!fit) throw new Refusal(`${at}: ${reason}`);
  };
  fits(
    data.optional === undefined ||
      (data.optional === true && !("default" in data && data.default !== undefined)),
    "an optional parameter has no default: an absent one leaves its slots unfilled",
  );
  switch (data.kind) {
    case "collection":
    case "text":
      fits(
        data.default === undefined || typeof data.default === "string",
        "default must be a string",
      );
      break;
    case "fields":
      if (data.default !== undefined) fieldList(data.default, `${at}.default`);
      break;
    case "field":
      fits(
        params[data.of]?.kind === "collection",
        `of must name a collection parameter, not ${JSON.stringify(data.of)}`,
      );
      fits(
        data.kinds === undefined ||
          (data.kinds.length > 0 && data.kinds.every((kind) => FIELD_KINDS.has(kind))),
        "kinds must be field kinds",
      );
      fits(data.unique === undefined || data.unique === true, "unique is true or left out");
      fits(
        data.defaultFrom === undefined ||
          (data.unique === true &&
            data.optional === true &&
            params[data.defaultFrom]?.kind === "field" &&
            (params[data.defaultFrom] as { readonly of?: string }).of === data.of),
        "defaultFrom names a field parameter of the same of, on an optional unique field",
      );
      break;
    case "number":
      fits(!((data.min ?? -Infinity) > (data.max ?? Infinity)), "min must not exceed max");
      fits(
        data.default === undefined ||
          (Number.isFinite(data.default) &&
            !(data.default < (data.min ?? -Infinity)) &&
            !(data.default > (data.max ?? Infinity))),
        "default must be a number within min and max",
      );
      break;
    case "enum":
      fits(
        data.values.length > 0 && new Set(data.values).size === data.values.length,
        "values must be distinct and non-empty",
      );
      fits(
        data.default === undefined || data.values.includes(data.default),
        "default must be one of values",
      );
      break;
    case "toggle":
      fits(typeof data.default === "boolean", "a toggle needs a boolean default");
      break;
    case "component":
      break;
    case "labels":
      fits(
        (data.of === undefined) !== (data.fields === undefined),
        "labels names its fields by of (a fields parameter) or fields (a list), one of them",
      );
      fits(
        data.of === undefined || params[data.of]?.kind === "fields",
        `of must name a fields parameter, not ${JSON.stringify(data.of)}`,
      );
      fits(
        data.fields === undefined ||
          (data.fields.length > 0 &&
            new Set(data.fields).size === data.fields.length &&
            data.fields.every((name) => typeof name === "string" && name !== "")),
        "fields must be distinct non-empty field names",
      );
      break;
    case "fieldNames":
      fits(
        params[data.of]?.kind === "fields",
        `of must name a fields parameter, not ${JSON.stringify(data.of)}`,
      );
      break;
    case "json":
      break;
  }
  const { kind, ...options } = data;
  return json({ kind, ...options }, at) as BlueprintParamV1;
}

const article = (word: string): string => (/^[aeiou]/u.test(word) ? "an" : "a");

/** The shared template tree reader's inputs (`templateTreeV1`). */
export interface TemplateTreeOptionsV1 {
  readonly tables: ReadonlyMap<string, TemplateSlotTable>;
  readonly identify: LibraryTemplateIdentityV1;
  /** Parameters by name, as the slots they fill see them. */
  readonly params: Readonly<Record<string, BlueprintParamV1>>;
  /** Each parameter the tree reads is added here. */
  readonly used: Set<string>;
  /** Each `fields` parameter's collection parameter, for `columnsOf`. */
  readonly pairedCollection: ReadonlyMap<string, string>;
  /** Optional parameters present wherever this tree expands (a recipe entry's `given`). */
  readonly present?: ReadonlySet<string>;
  /** A child slot's item: the template node, and the toggle that keeps it. */
  readonly unwrap: (
    value: unknown,
    at: string,
  ) => { readonly node: unknown; readonly when?: string };
  /** A child's key, derived after the child is read; none leaves keys to the fill. */
  readonly key?: (path: readonly (string | number)[], at: string) => string;
  /**
   * A helper value the reader does not know, at a slot; `read` reads another value at the same
   * slot. Without a hook, or when it returns undefined, the value refuses as the slot's kind would.
   */
  readonly value?: (
    fill: unknown,
    table: TemplateSlotTable,
    slot: TemplateSlot,
    at: string,
    read: (fill: unknown) => TreeFillV1,
  ) => TreeFillV1 | undefined;
  /** A literal slot's array or object value; undefined reads it as JSON, which refuses helper values inside it. */
  readonly literal?: (fill: unknown, slot: TemplateSlot, at: string) => TreeFillV1 | undefined;
}

export interface TemplateTreeV1 {
  /** Reads a template node at `path` below `base`, with what its parent gives it. */
  readonly node: (
    value: unknown,
    path: readonly (string | number)[],
    received: Received,
  ) => { readonly template: string; readonly fills: Record<string, TreeFillV1> };
  /** Reads a child slot's item (`unwrap`, the family rule, the node, `key`). */
  readonly child: (
    value: unknown,
    slot: TemplateSlot,
    path: readonly (string | number)[],
    at: string,
    received: Received,
  ) => {
    readonly key?: string;
    readonly template: string;
    readonly fills: Record<string, TreeFillV1>;
    readonly when?: string;
  };
}

/** Helper tags the tree reader reads itself; any other goes to the `value` hook. */
const TREE_TAGS = new Set([
  "param",
  "multiline-of",
  "filters-of",
  "columns-of",
  "not",
  "false-unless",
  "while-set",
  "scope",
  "expr",
  "template",
  "when",
]);

/**
 * The template tree reader blueprint parts and recipe entries share: slots, kinds, children the
 * fill admits, scope bindings, required slots in context, and optional parameters or conditions
 * that would leave a required slot unfilled. `base` names the tree's root in refusals.
 */
export function templateTreeV1(base: string, options: TemplateTreeOptionsV1): TemplateTreeV1 {
  const { tables, identify, params, used, pairedCollection } = options;
  // Grows while a child under `when` of an optional parameter is read: that parameter is present there.
  const present = new Set(options.present ?? []);
  const reads = (fill: TreeFillV1): readonly string[] =>
    "compute" in fill ? fill.params : "param" in fill ? [fill.param] : [];
  const node = (
    value: unknown,
    path: readonly (string | number)[],
    received: Received,
  ): { template: string; fills: Record<string, TreeFillV1> } => {
    const at = `${base}${path.map((step) => (typeof step === "number" ? `[${step}]` : `.${step}`)).join("")}`;
    if (tag(value) !== "template") throw new Refusal(`${at}: expected template(name, fills)`);
    const { template, fills: authored } = value as {
      template: string;
      fills: Record<string, unknown>;
    };
    const table = tables.get(template);
    if (table === undefined)
      throw new Refusal(`${at}: unknown library template ${JSON.stringify(template)}`);
    const fills: Record<string, TreeFillV1> = {};
    const entries = Object.entries(authored)
      .filter(([, fill]) => fill !== undefined)
      .map(([id, fill]) => {
        const slot = table.slots.find((candidate) => candidate.id === id);
        if (slot === undefined)
          throw new Refusal(`${at}: ${template} has no slot ${JSON.stringify(id)}`);
        if (received.provided[id] !== undefined)
          throw new Refusal(`${at}.${id}: ${template}.${id} is provided by the parent template`);
        if (libraryTemplateSlotFillCompletedV1(table, slot))
          throw new Refusal(
            `${at}.${id}: the fill completes ${template}.${id} (from: ${slot.from})`,
          );
        return [slot, fill] as const;
      });
    const isChild = (slot: TemplateSlot): boolean =>
      slot.kind === "child-template" || slot.kind === "child-list";
    for (const [slot, fill] of entries)
      if (!isChild(slot))
        fills[slot.id] = slotFill(
          table,
          slot,
          fill,
          [...path, slot.id],
          `${at}.${slot.id}`,
          received,
        );
    // Children receive what the fill passes them (`libraryPassedV1`, `libraryProvidedFillsV1`).
    const out = {
      ...Object.fromEntries(
        Object.entries(received.provided).filter(([id]) =>
          table.slots.some((slot) => slot.id === id),
        ),
      ),
      ...fills,
    };
    for (const [slot, fill] of entries) {
      if (!isChild(slot)) continue;
      fills[slot.id] = slotFill(
        table,
        slot,
        fill,
        [...path, slot.id],
        `${at}.${slot.id}`,
        childReceived(table, slot, out, received),
      );
    }
    // An optional member is on while its fill is; `off` names a parameter that is absent or a toggle
    // that is off, which turns off every member whose fill reads it.
    const members = (off?: string) =>
      Object.fromEntries(
        (table.optionalMembers ?? []).map(({ slot }): [string, TemplateFillValue] => {
          const fill = fills[slot];
          const on =
            fill?.kind === "literal" &&
            ("param" in fill ||
              ("value" in fill && fill.value === true) ||
              ("compute" in fill && fill.compute === "present")) &&
            (off === undefined ||
              !(
                reads(fill).includes(off) ||
                (fill.condition !== undefined &&
                  !("not" in fill.condition) &&
                  conditionParam(fill.condition) === off)
              ));
          return [slot, { kind: "literal", value: on }];
        }),
      );
    for (const slot of table.slots) {
      const fill = fills[slot.id];
      const empty = fill === undefined || (fill.kind === "child-list" && fill.items.length === 0);
      // Preparation keeps `required` only on sources without a host default (`sourceKeepsRequired`).
      const requiredUnder = (off?: string): boolean =>
        slot.required &&
        received.provided[slot.id] === undefined &&
        templateSlotActiveV1(table, slot, members(off));
      if (requiredUnder() && empty)
        throw new Refusal(`${at}: required slot ${template}.${slot.id} is unfilled`);
      // A false condition and an absent optional parameter leave the slot unfilled, so it must not be required then.
      const condition = fill?.condition;
      // Under not(toggle) the slot is unfilled while the toggle is on, which turns no member off.
      if (
        condition !== undefined &&
        requiredUnder("not" in condition ? undefined : conditionParam(condition))
      ) {
        throw new Refusal(
          `${at}.${slot.id}: when leaves the required slot ${template}.${slot.id} unfilled while ${
            "toggle" in condition
              ? `toggle ${condition.toggle} is ${condition.not === true ? "on" : "off"}`
              : `${condition.present} is absent`
          }`,
        );
      }
      // `present(p)` is a value either way.
      const optional =
        fill === undefined || ("compute" in fill && fill.compute === "present")
          ? undefined
          : reads(fill).find(
              (id) =>
                params[id]!.optional === true &&
                !present.has(id) &&
                !(condition !== undefined && "present" in condition && condition.present === id) &&
                requiredUnder(id),
            );
      if (optional !== undefined) {
        throw new Refusal(
          `${at}.${slot.id}: optional parameter ${optional} feeds the required slot ${template}.${slot.id}`,
        );
      }
      if (
        fill !== undefined &&
        "compute" in fill &&
        (fill.compute === "columns-of" || fill.compute === "filters-of")
      ) {
        // A5: the slot reads the collection the `fields` parameter's Collection part declares.
        const collection = pairedCollection.get(fill.params[0])!;
        const source = slot.dependsOn.length === 1 ? out[slot.dependsOn[0]!] : undefined;
        if (source?.kind !== "literal" || !("param" in source) || source.param !== collection) {
          throw new Refusal(
            `${at}.${slot.id}: ${fill.compute === "columns-of" ? "columnsOf" : "filtersOf"} reads collection ${collection}, but ${template}.${slot.id} reads another collection`,
          );
        }
      }
      const named = fill?.kind === "literal" && "param" in fill ? params[fill.param] : undefined;
      if ((named?.kind === "labels" || named?.kind === "fieldNames") && named.of !== undefined) {
        // The slot reads the collection the `of` fields parameter's Collection part declares.
        const collection = pairedCollection.get(named.of);
        const source = slot.dependsOn.length === 1 ? out[slot.dependsOn[0]!] : undefined;
        if (
          collection === undefined ||
          source?.kind !== "literal" ||
          !("param" in source) ||
          source.param !== collection
        ) {
          throw new Refusal(
            `${at}.${slot.id}: ${named.kind} parameter ${(fill as { param: string }).param} names fields of ${named.of}, but ${template}.${slot.id} reads another collection`,
          );
        }
      }
      if (fill?.kind === "literal" && "param" in fill && params[fill.param]!.kind === "field") {
        // A collection title: a scalar field of the collection the part creates.
        const decl = params[fill.param] as Extract<BlueprintParamV1, { kind: "field" }>;
        const name =
          table.collection !== undefined && "nameSlot" in table.collection
            ? out[table.collection.nameSlot]
            : undefined;
        if (name?.kind !== "literal" || !("param" in name) || name.param !== decl.of) {
          throw new Refusal(
            `${at}.${slot.id}: field parameter ${fill.param} is a field of ${decl.of}, but ${template} creates another collection`,
          );
        }
        if (decl.kinds === undefined || !decl.kinds.every((kind) => TITLE_KINDS.has(kind))) {
          throw new Refusal(
            `${at}.${slot.id}: field parameter ${fill.param} titles a collection, so its kinds are among ${[...TITLE_KINDS].join(", ")}`,
          );
        }
      }
      if (fill?.kind === "field-path" && "param" in fill) {
        const decl = params[fill.param] as Extract<BlueprintParamV1, { kind: "field" }>;
        const source = slot.dependsOn.length === 1 ? out[slot.dependsOn[0]!] : undefined;
        if (source?.kind !== "literal" || !("param" in source) || source.param !== decl.of) {
          throw new Refusal(
            `${at}.${slot.id}: field parameter ${fill.param} is a field of ${decl.of}, but ${template}.${slot.id} reads another collection`,
          );
        }
        if (
          decl.kinds !== undefined &&
          slot.filter !== undefined &&
          !decl.kinds.every((kind) => filterAdmits(slot.filter!, kind))
        ) {
          throw new Refusal(
            `${at}.${slot.id}: field parameter ${fill.param} admits kinds outside ${template}.${slot.id}'s ${slot.filter} filter`,
          );
        }
      }
    }
    return { template, fills };
  };

  const child = (
    value: unknown,
    slot: TemplateSlot,
    path: readonly (string | number)[],
    at: string,
    received: Received,
  ) => {
    const unwrapped = options.unwrap(value, at);
    const table =
      tag(unwrapped.node) === "template"
        ? tables.get((unwrapped.node as { template: string }).template)
        : undefined;
    if (table !== undefined && !blueprintChildAllowed(slot, table, identify)) {
      const name = table.template.export;
      throw new Refusal(
        `${at}: ${
          isLibraryStubModuleV1(table.template.module)
            ? `${name} is a stub, which writes no instance record; it is never a child`
            : rootOnlyTemplate(table)
              ? `${name} is a page or collection template, placed only as a part root`
              : slot.templates !== undefined
                ? `${name} is not one of ${slot.id}'s templates (${slot.templates.join(", ")})`
                : `${name} is a family part of another template`
        }`,
      );
    }
    const presence =
      unwrapped.when !== undefined &&
      params[unwrapped.when]?.kind !== "toggle" &&
      !present.has(unwrapped.when)
        ? unwrapped.when
        : undefined;
    if (presence !== undefined) present.add(presence);
    let filled: ReturnType<typeof node>;
    try {
      filled = node(unwrapped.node, path, received);
    } finally {
      if (presence !== undefined) present.delete(presence);
    }
    const key = options.key?.(path, at);
    return {
      ...(key === undefined ? {} : { key }),
      template: filled.template,
      fills: filled.fills,
      ...(unwrapped.when === undefined ? {} : { when: unwrapped.when }),
    };
  };

  const slotFill = (
    table: TemplateSlotTable,
    slot: TemplateSlot,
    fill: unknown,
    path: readonly (string | number)[],
    at: string,
    received: Received,
  ): TreeFillV1 => {
    if (tag(fill) === "param") {
      const id = (fill as { name: string }).name;
      const decl = params[id];
      if (decl === undefined) throw new Refusal(`${at}: unknown parameter ${JSON.stringify(id)}`);
      used.add(id);
      const kinds = slotParamKinds(table, slot);
      const type = slot.type as TypeFact | undefined;
      if (!kinds.includes(decl.kind)) {
        throw new Refusal(
          `${at}: ${article(decl.kind)} ${decl.kind} parameter cannot fill ${table.template.export}.${slot.id}${decl.kind === "fields" ? " (only Collection.fields)" : ""}`,
        );
      }
      if (
        decl.kind === "enum" &&
        type?.kind === "literal-union" &&
        decl.values.some((item) => !type.values.includes(item))
      ) {
        throw new Refusal(`${at}: enum ${id} has values outside ${type.values.join(" | ")}`);
      }
      return {
        kind:
          slot.kind === "field-path" || slot.kind === "external-reference" ? slot.kind : "literal",
        param: id,
      };
    }
    if (tag(fill) === "multiline-of") {
      const { fields } = fill as { fields: string };
      if (slot.kind !== "literal" || slot.id !== "multiline")
        throw new Refusal(`${at}: multilineOf fills only a multiline slot`);
      if (params[fields]?.kind !== "fields")
        throw new Refusal(
          `${at}: multilineOf takes a fields parameter, not ${JSON.stringify(fields)}`,
        );
      used.add(fields);
      return { kind: "literal", compute: "multiline-of", params: [fields] };
    }
    if (tag(fill) === "not" || tag(fill) === "false-unless") {
      const { toggle } = fill as { toggle: string };
      const name = tag(fill) === "not" ? "not" : "falseUnless";
      if (slot.kind !== "literal" || (slot.type as TypeFact | undefined)?.kind !== "boolean")
        throw new Refusal(`${at}: ${name} fills only a boolean slot`);
      if (params[toggle]?.kind !== "toggle")
        throw new Refusal(`${at}: ${name} takes a toggle parameter, not ${JSON.stringify(toggle)}`);
      used.add(toggle);
      return {
        kind: "literal",
        compute: tag(fill) === "not" ? "not" : "false-unless",
        params: [toggle],
      };
    }
    if (tag(fill) === "while-set") {
      const { toggle, param } = fill as { toggle: string; param: string };
      if (slot.kind !== "literal" || (slot.type as TypeFact | undefined)?.kind !== "boolean")
        throw new Refusal(`${at}: whileSet fills only a boolean slot`);
      if (params[toggle]?.kind !== "toggle")
        throw new Refusal(
          `${at}: whileSet takes a toggle parameter, not ${JSON.stringify(toggle)}`,
        );
      if (
        params[param] === undefined ||
        params[param].kind === "toggle" ||
        params[param].optional !== true
      )
        throw new Refusal(
          `${at}: whileSet takes an optional parameter after its toggle, not ${JSON.stringify(param)}`,
        );
      used.add(toggle);
      used.add(param);
      return { kind: "literal", compute: "while-set", params: [toggle, param] };
    }
    if (tag(fill) === "filters-of") {
      const { fields } = fill as { fields: string };
      if (slot.kind !== "literal" || slot.from !== "filter-fields")
        throw new Refusal(`${at}: filtersOf fills only a filter-fields slot`);
      if (params[fields]?.kind !== "fields")
        throw new Refusal(
          `${at}: filtersOf takes a fields parameter, not ${JSON.stringify(fields)}`,
        );
      if (!pairedCollection.has(fields))
        throw new Refusal(
          `${at}: filtersOf needs a Collection part fed by ${fields} and a collection parameter`,
        );
      used.add(fields);
      return { kind: "literal", compute: "filters-of", params: [fields] };
    }
    if (tag(fill) === "columns-of") {
      const { fields, title } = fill as { fields: string; title: string };
      if (slot.kind !== "literal" || slot.from !== "row-keys")
        throw new Refusal(`${at}: columnsOf fills only a row-keys slot`);
      for (const id of [fields, title]) {
        if (params[id] === undefined)
          throw new Refusal(`${at}: unknown parameter ${JSON.stringify(id)}`);
        used.add(id);
      }
      if (params[fields]!.kind !== "fields")
        throw new Refusal(
          `${at}: columnsOf takes a fields parameter first, not the ${params[fields]!.kind} parameter ${fields}`,
        );
      const titleDecl = params[title]!;
      if (titleDecl.kind !== "field")
        throw new Refusal(
          `${at}: columnsOf takes a field parameter second, not the ${titleDecl.kind} parameter ${title}`,
        );
      const collection = pairedCollection.get(fields);
      if (collection === undefined)
        throw new Refusal(
          `${at}: columnsOf needs a Collection part fed by ${fields} and a collection parameter`,
        );
      if (titleDecl.of !== collection) {
        throw new Refusal(
          `${at}: field parameter ${title} is a field of ${titleDecl.of}, but ${fields} declares collection ${collection}`,
        );
      }
      return { kind: "literal", compute: "columns-of", params: [fields, title] };
    }
    const other =
      tag(fill) !== undefined && !TREE_TAGS.has(tag(fill)!) && options.value !== undefined
        ? options.value(fill, table, slot, at, (inner) =>
            slotFill(table, slot, inner, path, at, received),
          )
        : undefined;
    if (other !== undefined) return other;
    const expect = (expected: string, ok: boolean): void => {
      if (!ok) throw new Refusal(`${at}: ${slot.kind} slot needs ${expected}`);
    };
    switch (slot.kind) {
      case "literal": {
        const computed = options.literal?.(fill, slot, at);
        if (computed !== undefined) return computed;
        const value = json(fill, at);
        if (slot.from === "collection-fields") fieldObject(value, at);
        expect("a literal of its type", literalFits(slot.type as TypeFact | undefined, value));
        return { kind: "literal", value };
      }
      case "field-path":
        expect("a field name or param()", typeof fill === "string" && fill !== "");
        return { kind: "field-path", path: [fill as string] };
      case "scope-binding": {
        expect("scope()", tag(fill) === "scope");
        const binding = (fill as { name: string }).name;
        // The fill's scope at this slot: the slot's own bindings, then the parents' child-slot scopes.
        if (!slot.scope.some((own) => own.name === binding) && !received.outer.has(binding)) {
          throw new Refusal(
            `${at}: scope binding ${JSON.stringify(binding)} is not visible at ${table.template.export}.${slot.id}`,
          );
        }
        return { kind: "scope-binding", name: binding };
      }
      case "expression":
        expect("expr()", tag(fill) === "expr");
        return { kind: "expression", source: (fill as { source: string }).source };
      case "external-reference": {
        const ref = fill as { module?: unknown; export?: unknown };
        expect(
          "{ module, export }",
          plainObject(fill) &&
            Object.keys(fill).length === 2 &&
            typeof ref.module === "string" &&
            typeof ref.export === "string",
        );
        return {
          kind: "external-reference",
          module: ref.module as string,
          export: ref.export as string,
        };
      }
      case "child-template":
        if (slot.required && tag(fill) === "when")
          throw new Refusal(`${at}: when cannot wrap the required slot ${slot.id}`);
        return { kind: "child-template", ...child(fill, slot, path, at, received) } as TreeFillV1;
      case "child-list": {
        expect("an array of templates", Array.isArray(fill));
        const items = fill as unknown[];
        if (
          slot.required &&
          items.length > 0 &&
          items.every((item) => tag(item) === "when" || tag(item) === "recipe-when")
        ) {
          throw new Refusal(`${at}: the required list ${slot.id} needs an item outside when`);
        }
        return {
          kind: "child-list",
          items: items.map((item, index) =>
            child(item, slot, [...path, index], `${at}[${index}]`, received),
          ),
        } as TreeFillV1;
      }
    }
  };

  return { node, child };
}

/**
 * What the children of `slot` receive from a template node whose fills so far are `out` (the
 * shared reader's rule; an append into an existing node passes stand-ins for the node's fills).
 */
export function childReceived(
  table: TemplateSlotTable,
  slot: TemplateSlot,
  out: Readonly<Record<string, TreeFillV1>>,
  received: Received,
): Received {
  const passed = libraryPassesThroughV1(slot)
    ? libraryPassedV1(
        table,
        slot,
        received.provided as Readonly<Record<string, TemplateFillValue>>,
        received.rows,
      )
    : undefined;
  const provided =
    passed !== undefined
      ? (passed.provided as Readonly<Record<string, TreeFillV1>>)
      : slot.provides === undefined || out[slot.provides] === undefined
        ? {}
        : { [slot.provides]: out[slot.provides]! };
  const rows =
    passed !== undefined
      ? passed.rows
      : slot.rows === undefined
        ? undefined
        : {
            name: slot.rows,
            collection:
              slot.provides === undefined
                ? undefined
                : (out[slot.provides] as TemplateFillValue | undefined),
          };
  const outer = new Set([...slot.scope.map((binding) => binding.name), ...received.outer]);
  return { provided, rows, outer };
}

/** Reads one blueprint value against the library tables. */
export function readBlueprint(
  file: string,
  value: unknown,
  tables: ReadonlyMap<string, TemplateSlotTable>,
): BlueprintRecordV1 {
  if (tag(value) !== "blueprint")
    throw new Refusal(`${file}: the default export is not blueprint({...})`);
  const definition = value as Blueprint;
  const name = definition.name;
  if (typeof name !== "string" || !/^[A-Z][A-Za-z0-9]*$/u.test(name))
    throw new Refusal(`${file}: name must be a PascalCase identifier`);
  if (tables.has(name)) throw new Refusal(`${file}: name ${name} is also a library template`);
  if (typeof definition.description !== "string" || definition.description.trim() === "")
    throw new Refusal(`${file}: description must be non-empty`);
  const identify = libraryIdentity([...tables.values()]);

  const params: Record<string, BlueprintParamV1> = {};
  for (const [id, decl] of Object.entries(definition.params))
    params[id] = readParamDecl(definition.params, decl, `${file}: params.${id}`);

  // Each `fields` parameter's collection parameter: a Collection part fed by both (G3), for `columnsOf` (A5).
  const pairedCollection = new Map<string, string>();
  for (const root of Object.values(definition.parts)) {
    const node = tag(root) === "when" ? (root as { node: unknown }).node : root;
    const table =
      tag(node) === "template" ? tables.get((node as { template: string }).template) : undefined;
    if (table?.collection === undefined || !("nameSlot" in table.collection)) continue;
    const fills = (node as { fills: Record<string, unknown> }).fills;
    const name = fills[table.collection.nameSlot];
    const fieldsSlot = table.slots.find((slot) => slot.from === "collection-fields")?.id;
    const fields = fieldsSlot === undefined ? undefined : fills[fieldsSlot];
    if (tag(name) === "param" && tag(fields) === "param")
      pairedCollection.set((fields as { name: string }).name, (name as { name: string }).name);
  }

  const used = new Set<string>();
  // A child's `when` may also name an optional parameter: the child is kept while it has a value.
  const toggle = (id: string, at: string, child = false): string => {
    if (params[id] === undefined)
      throw new Refusal(`${at}: unknown parameter ${JSON.stringify(id)}`);
    if (params[id]!.kind !== "toggle" && !(child && params[id]!.optional === true))
      throw new Refusal(
        `${at}: when names ${id}, a ${params[id]!.kind} parameter, not a toggle${child ? " or an optional parameter" : ""}`,
      );
    used.add(id);
    return id;
  };

  const part = (key: string, root: unknown): BlueprintPartV1 => {
    if (!/^[a-z][A-Za-z0-9]*$/u.test(key))
      throw new Refusal(`${file}: parts.${key}: a part key is a lowerCamel identifier`);
    // A part's when names a toggle or an optional parameter, which the part's slots then read as given.
    let condition: string | undefined;
    if (tag(root) === "when") {
      const id = (root as { toggle: string }).toggle;
      const at = `${file}: parts.${key}`;
      if (
        params[id] !== undefined &&
        params[id]!.kind !== "toggle" &&
        params[id]!.optional !== true
      )
        throw new Refusal(
          `${at}: when names ${id}, a required ${params[id]!.kind} parameter: a part's when names a toggle or an optional parameter`,
        );
      condition =
        params[id] !== undefined && params[id]!.kind !== "toggle"
          ? (used.add(id), id)
          : toggle(id, at);
      root = (root as { node: unknown }).node;
    }
    const keys = new Set<string>();
    const tree = templateTreeV1(`${file}: parts.${key}`, {
      tables,
      identify,
      params,
      used,
      pairedCollection,
      ...(condition !== undefined && params[condition]!.kind !== "toggle"
        ? { present: new Set([condition]) }
        : {}),
      unwrap: (value, at) =>
        tag(value) === "when"
          ? {
              when: toggle((value as { toggle: string }).toggle, at, true),
              node: (value as { node: unknown }).node,
            }
          : { node: value },
      key: (path, at) => {
        const childKey = blueprintChildKeyV1(name, key, path);
        if (keys.has(childKey))
          throw new Refusal(`${at}: derived child key ${childKey} collides in part ${key}`);
        keys.add(childKey);
        return childKey;
      },
    });

    const rootTable =
      tag(root) === "template" ? tables.get((root as { template: string }).template) : undefined;
    if (rootTable !== undefined && isLibraryStubModuleV1(rootTable.template.module)) {
      throw new Refusal(
        `${file}: parts.${key}: ${rootTable.template.export} is a stub, which writes no instance record; it is never a blueprint part`,
      );
    }
    const filled = tree.node(root, [], { provided: {}, rows: undefined, outer: new Set() }) as {
      template: string;
      fills: Record<string, BlueprintFillV1>;
    };
    if (condition !== undefined && tables.get(filled.template)!.collection !== undefined) {
      throw new Refusal(
        `${file}: parts.${key}: when cannot wrap the ${filled.template} part: collections are never removed`,
      );
    }
    return { ...filled, ...(condition === undefined ? {} : { when: condition }) };
  };

  if (Object.keys(definition.parts).length === 0)
    throw new Refusal(`${file}: parts needs at least one part`);
  const parts = Object.fromEntries(
    Object.entries(definition.parts).map(([key, root]) => [key, part(key, root)]),
  );
  for (const id of Object.keys(params))
    if (!used.has(id)) throw new Refusal(`${file}: params.${id} is unused`);
  const projectOnly = Object.values(parts).some((entry) =>
    rootOnlyTemplate(tables.get(entry.template)!),
  );
  const record = {
    name,
    description: definition.description,
    params,
    parts,
    targets: projectOnly ? ["project" as const] : ["project" as const, "program" as const],
  };
  return { ...record, version: blueprintVersionV1(record) };
}

/** The library template tables by export name, as shipped. */
export function libraryTables(): ReadonlyMap<string, TemplateSlotTable> {
  return new Map(
    libraryTemplateRecords().map((record) => [record.export, record.table as TemplateSlotTable]),
  );
}

async function readBlueprints(): Promise<readonly BlueprintRecordV1[]> {
  const tables = libraryTables();
  const files = readdirSync(BLUEPRINT_DIR)
    .filter((file) => file.endsWith(".ts") && !SUPPORT.has(file))
    .sort();
  const records: BlueprintRecordV1[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(BLUEPRINT_DIR, file)).href)) as {
      default?: unknown;
    };
    const record = readBlueprint(file, module.default, tables);
    if (records.some((other) => other.name === record.name))
      throw new Refusal(`${file}: blueprint ${record.name} is defined twice`);
    records.push(record);
  }
  return records;
}

export function renderBlueprints(records: readonly BlueprintRecordV1[]): string {
  return [
    "// Generated by scripts/gen-blueprint-tables.mts; do not edit.",
    "// Library blueprint records: raw parts with deterministic child keys,",
    "// parameter fills naming their parameter, no template version pins.",
    "",
    "type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };",
    "",
    "/** `optional`: the parameter may be absent, leaving the slots it feeds unfilled. */",
    "export type LibraryBlueprintParamV1 = { readonly doc?: string; readonly optional?: true } & (",
    '  | { readonly kind: "collection"; readonly default?: string }',
    '  | { readonly kind: "fields"; readonly default?: readonly { readonly name: string; readonly type: string; readonly [member: string]: Json }[] }',
    '  /** `unique`: the field is declared `required: true` and `unique: true`, or `"id"`, which fills no slot; `defaultFrom`: left out, that field parameter\'s field when it qualifies, else `"id"`. */',
    '  | { readonly kind: "field"; readonly of: string; readonly kinds?: readonly string[]; readonly unique?: true; readonly defaultFrom?: string }',
    '  | { readonly kind: "text"; readonly default?: string }',
    '  | { readonly kind: "number"; readonly default?: number; readonly min?: number; readonly max?: number }',
    '  | { readonly kind: "enum"; readonly values: readonly string[]; readonly default?: string }',
    '  | { readonly kind: "toggle"; readonly default: boolean }',
    '  | { readonly kind: "component" }',
    "  /** `of` a fields parameter, or `fields` (a recipe's) naming the fields. */",
    '  | { readonly kind: "labels"; readonly of?: string; readonly fields?: readonly string[] }',
    '  | { readonly kind: "fieldNames"; readonly of: string }',
    "  /** A JSON object or list for a `where`, `row-keys`, `count-cards` or `badge-fields` slot, which checks it at fill time. */",
    '  | { readonly kind: "json" }',
    ");",
    "",
    "/** A raw fill: the request fill form, child templates by library name, parameters by name. */",
    "export type LibraryBlueprintFillV1 =",
    '  | { readonly kind: "literal"; readonly value: Json }',
    '  | { readonly kind: "literal" | "field-path" | "external-reference"; readonly param: string }',
    "  /** Computed at expansion from parameter values: `columns-of` takes `[fields, titleField]`, `multiline-of` and `filters-of` `[fields]`. */",
    '  | { readonly kind: "literal"; readonly compute: "columns-of"; readonly params: readonly [string, string] }',
    '  | { readonly kind: "literal"; readonly compute: "multiline-of" | "filters-of"; readonly params: readonly [string] }',
    "  /** `not` takes `[toggle]`: the toggle's opposite; `false-unless` false while it is off, else no value. */",
    '  | { readonly kind: "literal"; readonly compute: "not" | "false-unless"; readonly params: readonly [string] }',
    "  /** `while-set` takes `[toggle, param]`: the toggle's value while the optional param is set, else no value. */",
    '  | { readonly kind: "literal"; readonly compute: "while-set"; readonly params: readonly [string, string] }',
    '  | { readonly kind: "field-path"; readonly path: readonly string[] }',
    '  | { readonly kind: "scope-binding"; readonly name: string }',
    '  | { readonly kind: "expression"; readonly source: string }',
    '  | { readonly kind: "external-reference"; readonly module: string; readonly export: string }',
    '  | ({ readonly kind: "child-template" } & LibraryBlueprintChildV1)',
    '  | { readonly kind: "child-list"; readonly items: readonly LibraryBlueprintChildV1[] };',
    "",
    "/** A child template; `when` names the toggle, or the optional parameter with a value, that keeps it. */",
    "export interface LibraryBlueprintChildV1 {",
    "  readonly key: string;",
    "  readonly template: string;",
    "  readonly fills: { readonly [slot: string]: LibraryBlueprintFillV1 };",
    "  readonly when?: string;",
    "}",
    "",
    "/** A part; `when` names the toggle that keeps it, or an optional parameter that keeps it while given. */",
    "export interface LibraryBlueprintPartV1 {",
    "  readonly template: string;",
    "  readonly fills: { readonly [slot: string]: LibraryBlueprintFillV1 };",
    "  readonly when?: string;",
    "}",
    "",
    "export interface LibraryBlueprintRecordV1 {",
    "  readonly name: string;",
    "  readonly description: string;",
    "  readonly params: { readonly [name: string]: LibraryBlueprintParamV1 };",
    "  readonly parts: { readonly [part: string]: LibraryBlueprintPartV1 };",
    '  readonly targets: readonly ("project" | "program")[];',
    "  readonly version: string;",
    "}",
    "",
    "function deepFreeze<T>(value: T): T {",
    '  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;',
    "  for (const key of Object.getOwnPropertyNames(value)) deepFreeze((value as Record<string, unknown>)[key]);",
    "  return Object.freeze(value);",
    "}",
    "",
    `export const LIBRARY_BLUEPRINT_RECORDS = deepFreeze<readonly LibraryBlueprintRecordV1[]>(${JSON.stringify(records, null, 2)});`,
    "",
  ].join("\n");
}

interface Arguments {
  mode: "generate" | "check";
  output?: string;
}

function parseArguments(argv: readonly string[]): Arguments {
  const args: Arguments = { mode: "generate" };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--check") args.mode = "check";
    else if (flag === "--output") {
      const next = argv[index + 1];
      index += 1;
      if (next === undefined || next.startsWith("--"))
        throw new UsageError("flag --output requires a value");
      args.output = next;
    } else {
      throw new UsageError(`unknown argument: ${flag}`);
    }
  }
  return args;
}

function assertSafeOutput(outputPath: string): void {
  const inside = relative(REPO, outputPath);
  if (inside.startsWith("..") || resolve(REPO, inside) !== outputPath) {
    throw new Refusal(`generated output escapes the workspace: ${toPosix(outputPath)}`);
  }
  try {
    if (!lstatSync(outputPath).isFile())
      throw new Refusal(`generated output is not a regular file: ${toPosix(outputPath)}`);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function writeOutput(outputPath: string, rendered: string): void {
  let wrote: boolean;
  try {
    wrote = writeFileIfChanged(outputPath, rendered);
  } catch (error) {
    throw new Refusal(
      `generated output write failed: ${String((error as Error).message ?? error)}`,
    );
  }
  console.log(
    `${NAME}: ${wrote ? "wrote" : "unchanged"} ${toPosix(relative(REPO, outputPath))} (${Buffer.byteLength(rendered, "utf8")} bytes)`,
  );
}

export async function main(argv: readonly string[]): Promise<number> {
  let args: Arguments;
  try {
    args = parseArguments(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(
        `${NAME}: ${error.message}\nusage:\n  tsx scripts/gen-blueprint-tables.mts [--check] [--output <file>]`,
      );
      return 2;
    }
    throw error;
  }
  try {
    const outputPath = resolve(REPO, args.output ?? DEFAULT_OUTPUT);
    assertSafeOutput(outputPath);
    const records = await readBlueprints();
    const rendered = renderBlueprints(records);
    for (const record of records)
      console.log(`${NAME}: ${record.name} ${record.version} ${record.targets.join(",")}`);
    if (args.mode === "generate") {
      writeOutput(outputPath, rendered);
      return 0;
    }
    let actual: string | null = null;
    try {
      actual = readFileSync(outputPath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    }
    if (actual !== rendered) {
      console.error(
        `${NAME}: blueprint records are stale: ${toPosix(relative(REPO, outputPath))}\n${NAME}: rerun without --check to regenerate`,
      );
      return 1;
    }
    console.log(`${NAME}: blueprint records up to date (${toPosix(relative(REPO, outputPath))})`);
    return 0;
  } catch (error) {
    if (error instanceof Refusal) {
      console.error(`${NAME}: ${error.message}`);
      return 1;
    }
    console.error(`${NAME}: refused: ${String((error as Error)?.message ?? error).split("\n")[0]}`);
    return 1;
  }
}

if (resolve(process.argv[1] ?? "") === fileURLToPath(import.meta.url)) {
  void main(process.argv.slice(2)).then((code) => {
    process.exitCode = code;
  });
}
