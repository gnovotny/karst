/**
 * Library recipe records.
 *
 * Evaluates each recipe module in `packages/catalog/src/recipes/` (one default `recipe({...})`
 * export, written with `define.ts`) against the library template tables and blueprint records, and
 * writes `packages/authoring-surface/src/recipes.gen.ts`: per recipe its name, description,
 * parameters, area form and keyed entries in order.
 *
 * An entry is recorded as the `application_write` entry it expands to, in that entry's own form,
 * with what expansion computes left as holes: objects with a `$recipe` member (`RecipeHoleV1`,
 * rendered with the records). The area is not in the entries: expansion writes the `area.create`
 * or adds the collection's area to every create. Child templates carry no keys; the fill allocates
 * them.
 *
 * The catalog typecheck checks slot names and value kinds from `template-slots.gen.ts`. This
 * generator checks what types cannot, naming the file and path: unknown and unused parameters,
 * parameter kinds against the slots and blueprint parameters they feed (a `text` parameter feeds a
 * field slot only through `storedKey`), templates, stubs and blueprints that exist, child templates
 * by the blueprint generator's rules (`templateTreeV1`: required slots in context, visible scope
 * bindings, children the slot admits), refs to earlier keys (a ref to an entry under `when` comes
 * from an entry under the same condition), entry conditions, and the optional-parameter rule: an
 * optional parameter feeds only entries and values under `when(present(...))`, and slots or
 * blueprint parameters an absent value may leave unset, which
 * includes slots active only through an optional member turned off by that absence. `firstSet`
 * feeds only a placement or a name, and every value but its last must be one that may be unset. `columnsOf`
 * reads a fields parameter that an assembly entry pairs with a collection parameter, as the
 * blueprint generator pairs them through a Collection part. Last, each
 * entry with every parameter at a sample value is owned by `ownApplicationWriteRequestV1`, so its
 * input fits the batch entry it is. `--check` is the staleness gate.
 */
import { lstatSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { ownApplicationWriteRequestV1 } from "../packages/authoring-surface/src/application-projection-contract.ts";
import {
  LIBRARY_BLUEPRINT_RECORDS,
  type LibraryBlueprintRecordV1,
} from "../packages/project-service/src/blueprints.gen.ts";
import { isLibraryStubModuleV1 } from "../packages/project-service/src/library-templates.ts";
import type {
  TemplateSlot,
  TemplateSlotTable,
} from "../packages/nf-transform/src/template/prepare.ts";
import { BLUEPRINT_NODE } from "../packages/catalog/src/blueprints/define.ts";
import type { Recipe } from "../packages/catalog/src/recipes/define.ts";
import {
  Refusal,
  childReceived,
  fieldList,
  json,
  libraryTables,
  plainObject,
  readParamDecl,
  tag,
  templateTreeV1,
  type BlueprintParamV1,
  type FillConditionV1,
  type TreeFillV1,
} from "./gen-blueprint-tables.mts";
import { libraryIdentity, slotParamKinds } from "./gen-template-tables.mts";
import { writeFileIfChanged } from "./write-if-changed.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = resolve(HERE, "..");
const RECIPE_DIR = join(REPO, "packages/catalog/src/recipes");
const DEFAULT_OUTPUT = join(REPO, "packages/authoring-surface/src/recipes.gen.ts");
const NAME = "gen-recipe-tables";
/** Modules in the recipe directory that are not recipes. */
const SUPPORT = new Set(["define.ts"]);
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
const SLUG = /^[a-z][a-z0-9-]*$/u;
/** Parameter kinds whose value is text, for `path`. */
const TEXT_KINDS = new Set(["text", "area", "collection", "field", "enum"]);

class UsageError extends Error {}

type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };

/** A recipe parameter as recorded: a blueprint kind (a collection with `fromArea`), an area slug or an existing instance. */
export type RecipeParamV1 =
  | BlueprintParamV1
  | {
      readonly kind: "text";
      readonly default?: string;
      readonly singularOf?: string;
      readonly doc?: string;
      readonly optional?: true;
    }
  | {
      readonly kind: "collection";
      readonly fromArea?: true;
      readonly default?: string;
      readonly doc?: string;
      readonly optional?: true;
    }
  | {
      readonly kind: "area";
      readonly default?: string;
      readonly doc?: string;
      readonly optional?: true;
    }
  | {
      readonly kind: "instance";
      readonly holds: string;
      readonly of: string;
      readonly doc?: string;
      readonly optional?: true;
    };

/** A value expansion computes, where the entry holds it. With `fill`, it stands for a whole slot fill of that kind. */
export type RecipeHoleV1 =
  | {
      readonly $recipe: "param";
      readonly param: string;
      readonly fill?: "literal" | "field-path" | "external-reference";
    }
  | { readonly $recipe: "present"; readonly param: string; readonly fill?: "literal" }
  | {
      readonly $recipe: "stored-key";
      readonly param: string;
      readonly type: string;
      readonly fill?: "literal" | "field-path";
    }
  | {
      readonly $recipe: "path";
      readonly parts: readonly (string | { readonly $recipe: "param"; readonly param: string })[];
      readonly fill?: "literal";
    }
  | {
      readonly $recipe: "with-field";
      readonly fields: string;
      readonly added: readonly RecipeValueV1[];
    }
  | {
      readonly $recipe: "columns-of";
      readonly fields: string;
      readonly title: string;
      readonly fill: "literal";
    }
  | { readonly $recipe: "ref"; readonly key: string; readonly part?: string }
  | {
      readonly $recipe: "when";
      readonly condition: FillConditionV1;
      readonly value: RecipeValueV1;
    }
  | { readonly $recipe: "first-set"; readonly values: readonly RecipeValueV1[] };

export type RecipeValueV1 =
  | Json
  | RecipeHoleV1
  | readonly RecipeValueV1[]
  | { readonly [key: string]: RecipeValueV1 };

export interface RecipeEntryV1 {
  readonly key: string;
  /** The condition that keeps the entry; while it is false the entry is left out. */
  readonly condition?: FillConditionV1;
  /** A CRUD entry's related lists (`RelatedLists` in `define.ts`). */
  readonly relatedLists?: { readonly except?: string; readonly headings?: "other" };
  readonly entry: {
    readonly kind: "instance.create" | "assembly.create" | "instance.update";
    readonly [field: string]: RecipeValueV1;
  };
}

/** The roles a construction fills, the classifier's construction-pool vocabulary. */
const ROLES = ["collection", "create form", "edit form", "list", "record page"];

export interface RecipeRecordV1 {
  readonly name: string;
  readonly description: string;
  readonly roles: readonly string[];
  readonly params: Readonly<Record<string, RecipeParamV1>>;
  readonly area: { readonly create: string } | { readonly of: string; readonly optional?: true };
  readonly entries: readonly RecipeEntryV1[];
}

const toPosix = (path: string): string => path.replaceAll(sep, "/");
const article = (word: string): string => (/^[aeiou]/u.test(word) ? "an" : "a");
const isHole = (value: unknown): value is RecipeHoleV1 =>
  plainObject(value) && Object.hasOwn(value, "$recipe");

/** Every `$recipe` member a literal holds would read as a hole. */
function plainLiteral(value: Json, at: string): Json {
  if (Array.isArray(value)) value.forEach((item, index) => plainLiteral(item, `${at}[${index}]`));
  else if (plainObject(value)) {
    if (Object.hasOwn(value, "$recipe"))
      throw new Refusal(`${at}: $recipe is reserved for the values expansion computes`);
    for (const [key, item] of Object.entries(value)) plainLiteral(item as Json, `${at}.${key}`);
  }
  return value;
}

/** Each object a value holds, depth first: tagged helper values and plain objects alike. */
function walk(value: unknown, visit: (node: unknown) => void): void {
  if (value === null || typeof value !== "object") return;
  visit(value);
  for (const item of Array.isArray(value) ? value : Object.values(value)) walk(item, visit);
}

/** Reads one recipe value against the library tables and blueprint records. */
export function readRecipe(
  file: string,
  value: unknown,
  tables: ReadonlyMap<string, TemplateSlotTable>,
  blueprints: readonly LibraryBlueprintRecordV1[],
): RecipeRecordV1 {
  if (tag(value) !== "recipe")
    throw new Refusal(`${file}: the default export is not recipe({...})`);
  const definition = value as Recipe;
  const name = definition.name;
  if (typeof name !== "string" || !/^[A-Z][A-Za-z0-9]*$/u.test(name))
    throw new Refusal(`${file}: name must be a PascalCase identifier`);
  if (tables.has(name)) throw new Refusal(`${file}: name ${name} is also a library template`);
  if (blueprints.some((blueprint) => blueprint.name === name))
    throw new Refusal(`${file}: name ${name} is also a library blueprint`);
  if (typeof definition.description !== "string" || definition.description.trim() === "")
    throw new Refusal(`${file}: description must be non-empty`);
  const roles: readonly unknown[] = Array.isArray(definition.roles) ? definition.roles : [];
  if (roles.length === 0) throw new Refusal(`${file}: roles must name at least one role`);
  for (const role of roles)
    if (typeof role !== "string" || !ROLES.includes(role))
      throw new Refusal(
        `${file}: roles: ${JSON.stringify(role)} is not one of ${ROLES.join(", ")}`,
      );
  if (new Set(roles).size !== roles.length) throw new Refusal(`${file}: roles names a role twice`);
  const identify = libraryIdentity([...tables.values()]);

  // Parameters: the blueprint kinds' checks, then the recipe kinds'.
  const params: Record<string, RecipeParamV1> = {};
  for (const [id, decl] of Object.entries(definition.params)) {
    const at = `${file}: params.${id}`;
    const read = readParamDecl(definition.params, decl, at);
    // A recipe writes its literals itself; no recipe takes a JSON parameter.
    if (read.kind === "json") throw new Refusal(`${at}: a recipe takes no json parameter`);
    if (read.kind === "field" && read.defaultFrom !== undefined)
      throw new Refusal(`${at}: a recipe takes no defaultFrom`);
    const data = read as RecipeParamV1;
    const fits = (fit: boolean, reason: string): void => {
      if (!fit) throw new Refusal(`${at}: ${reason}`);
    };
    if (data.kind === "collection")
      fits(!("fromArea" in data) || data.fromArea === true, "fromArea is true or absent");
    if (data.kind === "text" && "singularOf" in data && data.singularOf !== undefined) {
      const of = definition.params[data.singularOf] as
        | { kind?: string; fromArea?: true; optional?: true }
        | undefined;
      fits(
        of?.kind === "collection" && of.optional !== true,
        `singularOf must name a required collection parameter, not ${JSON.stringify(data.singularOf)}`,
      );
      fits(
        data.optional !== true && data.default === undefined,
        "a singularOf parameter has neither optional nor a default: left out, it is the singular",
      );
    }
    if (data.kind === "area")
      fits(
        data.default === undefined || (typeof data.default === "string" && SLUG.test(data.default)),
        "default must be an area slug",
      );
    if (data.kind === "instance") {
      const held = tables.get(data.holds);
      fits(held !== undefined, `holds names no library template: ${JSON.stringify(data.holds)}`);
      fits(
        !isLibraryStubModuleV1(held!.template.module),
        `holds names the stub ${data.holds}, which writes no instance record`,
      );
      const of = definition.params[data.of] as { kind?: string; fromArea?: true } | undefined;
      fits(
        of?.kind === "collection" && of.fromArea === true,
        `of must name a collection({ fromArea: true }) parameter, not ${JSON.stringify(data.of)}`,
      );
    }
    params[id] = data;
  }
  // As slots see them: an area slug is text, an instance id fills no slot.
  const slotParams = Object.fromEntries(
    Object.entries(params).map(([id, decl]) => [
      id,
      decl.kind === "area" ? { ...decl, kind: "text" } : decl,
    ]),
  ) as Record<string, BlueprintParamV1>;
  const used = new Set<string>();
  const known = (id: string, at: string): RecipeParamV1 => {
    const decl = params[id];
    if (decl === undefined) throw new Refusal(`${at}: unknown parameter ${JSON.stringify(id)}`);
    used.add(id);
    return decl;
  };

  // The area.
  const authoredArea = definition.area as unknown;
  let area: RecipeRecordV1["area"];
  if (
    plainObject(authoredArea) &&
    Object.keys(authoredArea).length === 1 &&
    tag(authoredArea.create) === "param"
  ) {
    const id = (authoredArea.create as { name: string }).name;
    const decl = known(id, `${file}: area.create`);
    if (decl.kind !== "area" || decl.optional === true)
      throw new Refusal(`${file}: area.create names ${id}, which is not a required area parameter`);
    area = { create: id };
  } else if (
    plainObject(authoredArea) &&
    typeof authoredArea.of === "string" &&
    Object.keys(authoredArea).every((member) => member === "of" || member === "optional") &&
    (authoredArea.optional === undefined || authoredArea.optional === true)
  ) {
    const decl = known(authoredArea.of, `${file}: area.of`);
    if (decl.kind !== "collection" || !("fromArea" in decl) || decl.optional === true) {
      throw new Refusal(
        `${file}: area.of names ${authoredArea.of}, which is not a required collection({ fromArea: true }) parameter`,
      );
    }
    area = {
      of: authoredArea.of,
      ...(authoredArea.optional === true ? { optional: true as const } : {}),
    };
  } else {
    throw new Refusal(
      `${file}: area is { create: param(<area parameter>) } or { of: "<collection parameter>", optional?: true }`,
    );
  }

  // `storedKey(p)` reads the field kind a `withField` declares under the name `p`.
  const declaredFields = new Map<string, string>();
  walk(definition.entries, (node) => {
    if (tag(node) !== "with-field") return;
    for (const field of (node as { added: readonly Record<string, unknown>[] }).added)
      if (plainObject(field) && tag(field.name) === "param" && typeof field.type === "string")
        declaredFields.set((field.name as { name: string }).name, field.type);
  });

  // Each fields parameter's collection parameter, for `columnsOf`: an assembly entry feeds a blueprint
  // Collection part's name from param(collection) and its fields from the fields parameter, or from
  // withField over it. A blueprint missing here is refused when its entry is read.
  const pairedCollection = new Map<string, string>();
  for (const authored of Object.values(definition.entries) as unknown[]) {
    const entry =
      tag(authored) === "recipe-when" ? (authored as { value: unknown }).value : authored;
    if (tag(entry) !== "assembly") continue;
    const { blueprint, params: values } = entry as {
      blueprint: string;
      params: Record<string, unknown>;
    };
    for (const part of Object.values(
      blueprints.find((candidate) => candidate.name === blueprint)?.parts ?? {},
    )) {
      const table = tables.get(part.template);
      if (table?.collection === undefined || !("nameSlot" in table.collection)) continue;
      const fieldsSlot = table.slots.find((slot) => slot.from === "collection-fields")?.id;
      const name = part.fills[table.collection.nameSlot];
      const fields = fieldsSlot === undefined ? undefined : part.fills[fieldsSlot];
      if (name === undefined || !("param" in name) || fields === undefined || !("param" in fields))
        continue;
      const collection = values[name.param];
      const list = values[fields.param];
      const fieldsParam =
        tag(list) === "param"
          ? (list as { name: string }).name
          : tag(list) === "with-field"
            ? (list as { fields: string }).fields
            : undefined;
      if (tag(collection) === "param" && fieldsParam !== undefined)
        pairedCollection.set(fieldsParam, (collection as { name: string }).name);
    }
  }

  // Entries read so far, for refs; and the entry being read.
  const earlier = new Map<
    string,
    {
      readonly kind: string;
      readonly condition?: FillConditionV1;
      readonly blueprint?: LibraryBlueprintRecordV1;
    }
  >();
  let entryKey = "";
  let entryCondition: FillConditionV1 | undefined;

  const condition = (authored: unknown, at: string): FillConditionV1 => {
    if (typeof authored === "string") {
      if (known(authored, at).kind !== "toggle")
        throw new Refusal(
          `${at}: when names ${authored}, a ${params[authored]!.kind} parameter, not a toggle`,
        );
      return { toggle: authored };
    }
    if (tag(authored) === "not") {
      const toggle = (authored as { toggle: string }).toggle;
      if (known(toggle, at).kind !== "toggle")
        throw new Refusal(
          `${at}: not names ${toggle}, a ${params[toggle]!.kind} parameter, not a toggle`,
        );
      return { toggle, not: true };
    }
    if (tag(authored) === "present")
      return { present: presentParam((authored as { param: string }).param, at) };
    throw new Refusal(`${at}: a condition is a toggle's name, not(toggle) or present(param)`);
  };
  const presentParam = (id: string, at: string): string => {
    if (known(id, at).optional !== true)
      throw new Refusal(`${at}: present(${id}) names a parameter that is not optional`);
    return id;
  };
  const refHole = (authored: { key: string; part?: string }, at: string): RecipeHoleV1 => {
    const target = earlier.get(authored.key);
    if (target === undefined)
      throw new Refusal(
        `${at}: ref names ${JSON.stringify(authored.key)}, which is no earlier entry`,
      );
    if (target.kind === "instance.update")
      throw new Refusal(`${at}: ref names ${authored.key}, an append, which creates nothing`);
    if (
      authored.part !== undefined &&
      (target.blueprint === undefined || target.blueprint.parts[authored.part] === undefined)
    ) {
      throw new Refusal(
        `${at}: ref names part ${authored.part} of ${authored.key}, which ${
          target.blueprint === undefined
            ? "is no assembly"
            : `blueprint ${target.blueprint.name} has no such part`
        }`,
      );
    }
    if (
      target.condition !== undefined &&
      JSON.stringify(target.condition) !== JSON.stringify(entryCondition)
    ) {
      const shown =
        "toggle" in target.condition
          ? target.condition.not === true
            ? `not(${JSON.stringify(target.condition.toggle)})`
            : JSON.stringify(target.condition.toggle)
          : `present(${JSON.stringify(target.condition.present)})`;
      throw new Refusal(
        `${at}: ref names ${authored.key}, which when(${shown}, ...) leaves out while ${entryKey} is kept`,
      );
    }
    return {
      $recipe: "ref",
      key: authored.key,
      ...(authored.part === undefined ? {} : { part: authored.part }),
    };
  };
  const storedKeyType = (id: string, at: string): string => {
    if (known(id, at).kind !== "text")
      throw new Refusal(
        `${at}: storedKey takes a text parameter, not the ${params[id]!.kind} parameter ${id}`,
      );
    const type = declaredFields.get(id);
    if (type === undefined)
      throw new Refusal(
        `${at}: storedKey(${id}) needs a withField that declares a field named by ${id}`,
      );
    return type;
  };
  const pathParts = (
    parts: readonly unknown[],
    at: string,
  ): (string | { $recipe: "param"; param: string })[] =>
    parts.map((part, index) => {
      if (typeof part === "string") return part;
      if (tag(part) !== "param")
        throw new Refusal(`${at}[${index}]: path joins text and param() references`);
      const id = (part as { name: string }).name;
      const decl = known(id, `${at}[${index}]`);
      if (!TEXT_KINDS.has(decl.kind))
        throw new Refusal(`${at}[${index}]: path joins text, not the ${decl.kind} parameter ${id}`);
      return { $recipe: "param", param: id };
    });

  /** Whether `value`, read under the parameters `present` names, may be left unset. */
  const mayBeUnset = (value: RecipeValueV1, present: ReadonlySet<string>): boolean => {
    if (!isHole(value)) return false;
    const absent = (id: string) => params[id]!.optional === true && !present.has(id);
    switch (value.$recipe) {
      case "param":
      case "stored-key":
        return absent(value.param);
      case "path":
        return value.parts.some((part) => typeof part !== "string" && absent(part.param));
      case "when":
        return true;
      case "first-set":
        return mayBeUnset(value.values.at(-1)!, present);
      default:
        return false;
    }
  };

  /**
   * A value outside a template's slots: a placement, a declaration name, a blueprint parameter's
   * inner value. `unset` says what an absent optional parameter or a false `when` leaves unset,
   * when that is allowed; otherwise each must be present (`present`, an entry's or a value's
   * `when(present)`).
   */
  const plain = (
    authored: unknown,
    at: string,
    present: ReadonlySet<string>,
    unset: boolean,
  ): RecipeValueV1 => {
    switch (tag(authored)) {
      case undefined:
        break;
      case "param": {
        const id = (authored as { name: string }).name;
        const decl = known(id, at);
        if (decl.kind === "instance")
          throw new Refusal(
            `${at}: an instance parameter names only the instance an append updates`,
          );
        if (decl.optional === true && !present.has(id) && !unset)
          throw new Refusal(
            `${at}: optional parameter ${id} feeds a value its absence cannot leave unset`,
          );
        return { $recipe: "param", param: id };
      }
      case "present":
        return {
          $recipe: "present",
          param: presentParam((authored as { param: string }).param, at),
        };
      case "recipe-when": {
        const when = authored as { condition: unknown; value: unknown };
        const kept = condition(when.condition, at);
        if (!unset) throw new Refusal(`${at}: when leaves a value unset that must be set`);
        return {
          $recipe: "when",
          condition: kept,
          value: plain(
            when.value,
            at,
            "present" in kept ? new Set([...present, kept.present]) : present,
            unset,
          ),
        };
      }
      case "ref":
        return refHole(authored as { key: string; part?: string }, at);
      case "stored-key": {
        const id = (authored as { param: string }).param;
        const type = storedKeyType(id, at);
        if (params[id]!.optional === true && !present.has(id) && !unset)
          throw new Refusal(
            `${at}: optional parameter ${id} feeds a value its absence cannot leave unset`,
          );
        return { $recipe: "stored-key", param: id, type };
      }
      case "path": {
        const parts = pathParts((authored as { parts: readonly unknown[] }).parts, `${at}.path`);
        const optional = parts.find(
          (part) =>
            typeof part !== "string" &&
            params[part.param]!.optional === true &&
            !present.has(part.param),
        );
        if (optional !== undefined && !unset)
          throw new Refusal(
            `${at}: optional parameter ${(optional as { param: string }).param} feeds a value its absence cannot leave unset`,
          );
        return { $recipe: "path", parts };
      }
      case "first-set": {
        const { values } = authored as { values: readonly unknown[] };
        if (!Array.isArray(values) || values.length < 2)
          throw new Refusal(`${at}: firstSet takes two or more values`);
        return {
          $recipe: "first-set",
          values: values.map((value, index) => {
            const last = index === values.length - 1;
            const read = plain(value, `${at}.firstSet[${index}]`, present, last ? unset : true);
            if (!last && !mayBeUnset(read, present))
              throw new Refusal(
                `${at}.firstSet[${index}]: the value is always set, so the values after it are never used`,
              );
            return read;
          }),
        };
      }
      default:
        throw new Refusal(
          `${at}: ${tag(authored) === "with-field" ? "withField feeds only a blueprint fields parameter" : `${tag(authored)} is not a value here`}`,
        );
    }
    // An array item left unset is left out of the array.
    if (Array.isArray(authored))
      return authored.map((item, index) => plain(item, `${at}[${index}]`, present, true));
    if (plainObject(authored)) {
      if (Object.hasOwn(authored, "$recipe"))
        throw new Refusal(`${at}: $recipe is reserved for the values expansion computes`);
      return Object.fromEntries(
        Object.entries(authored)
          .filter(([, item]) => item !== undefined)
          .map(([key, item]) => [key, plain(item, `${at}.${key}`, present, false)]),
      );
    }
    return json(authored, at);
  };

  /** A blueprint parameter's value: kinds against the blueprint's declaration, then the value. */
  const blueprintParam = (
    blueprint: LibraryBlueprintRecordV1,
    id: string,
    authored: unknown,
    all: Readonly<Record<string, unknown>>,
    at: string,
    present: ReadonlySet<string>,
  ): RecipeValueV1 => {
    const target = blueprint.params[id]!;
    const droppable =
      target.optional === true || ("default" in target && target.default !== undefined);
    const feeds = `${blueprint.name}.${id}`;
    const absent = (param: string): void => {
      if (params[param]!.optional === true && !present.has(param) && !droppable) {
        throw new Refusal(
          `${at}: optional parameter ${param} feeds the required parameter ${feeds}`,
        );
      }
    };
    const kinds = (fit: boolean, what: string): void => {
      if (!fit)
        throw new Refusal(
          `${at}: ${what} cannot feed ${feeds}, ${article(target.kind)} ${target.kind} parameter`,
        );
    };
    switch (tag(authored)) {
      case "recipe-when": {
        const when = authored as { condition: unknown; value: unknown };
        const kept = condition(when.condition, at);
        if (!droppable)
          throw new Refusal(`${at}: when may leave the required parameter ${feeds} unset`);
        return {
          $recipe: "when",
          condition: kept,
          value: blueprintParam(
            blueprint,
            id,
            when.value,
            all,
            at,
            "present" in kept ? new Set([...present, kept.present]) : present,
          ),
        };
      }
      case "param": {
        const source = (authored as { name: string }).name;
        const decl = known(source, at);
        const as = decl.kind === "area" ? "text" : decl.kind;
        kinds(as === target.kind, `${article(decl.kind)} ${decl.kind} parameter`);
        if (
          decl.kind === "enum" &&
          target.kind === "enum" &&
          decl.values.some((item) => !target.values.includes(item))
        ) {
          throw new Refusal(
            `${at}: enum ${source} has values outside ${feeds}'s ${target.values.join(" | ")}`,
          );
        }
        if (decl.kind === "field" && target.kind === "field") {
          // The field's collection parameter feeds the blueprint field's collection parameter.
          const of = all[target.of];
          const fed = tag(of) === "recipe-when" ? (of as { value: unknown }).value : of;
          if (tag(fed) !== "param" || (fed as { name: string }).name !== decl.of) {
            throw new Refusal(
              `${at}: field parameter ${source} is a field of ${decl.of}, but ${blueprint.name}.${target.of} is not param(${JSON.stringify(decl.of)})`,
            );
          }
        }
        absent(source);
        return { $recipe: "param", param: source };
      }
      case "stored-key": {
        kinds(target.kind === "field", "storedKey");
        absent((authored as { param: string }).param);
        return plain(authored, at, present, true);
      }
      case "present":
        kinds(target.kind === "toggle", "present");
        return plain(authored, at, present, true);
      case "path": {
        kinds(target.kind === "text", "path");
        for (const part of (authored as { parts: readonly unknown[] }).parts)
          if (tag(part) === "param") absent((part as { name: string }).name);
        return plain(authored, at, present, true);
      }
      case "with-field": {
        kinds(target.kind === "fields", "withField");
        const { fields, added } = authored as { fields: string; added: readonly unknown[] };
        if (known(fields, at).kind !== "fields")
          throw new Refusal(
            `${at}: withField extends a fields parameter, not ${JSON.stringify(fields)}`,
          );
        absent(fields);
        if (!Array.isArray(added) || added.length === 0)
          throw new Refusal(`${at}: withField adds one or more fields`);
        const names = new Set<string>();
        const read = added.map((field, index) => {
          const where = `${at}.added[${index}]`;
          if (!plainObject(field))
            throw new Refusal(`${where}: a field declaration is { name, type, ... }`);
          if (
            field.name === undefined ||
            (typeof field.name !== "string" && tag(field.name) !== "param")
          )
            throw new Refusal(`${where}.name: a field needs a name`);
          const name =
            typeof field.name === "string"
              ? field.name
              : `param:${(field.name as { name: string }).name}`;
          if (names.has(name)) throw new Refusal(`${where}.name: withField adds ${name} twice`);
          names.add(name);
          if (typeof field.type !== "string" || !FIELD_KINDS.has(field.type))
            throw new Refusal(
              `${where}.type: a field declaration needs a type among ${[...FIELD_KINDS].join(", ")}`,
            );
          if (
            (field.type === "relationship" || field.type === "join") &&
            field.collection === undefined
          ) {
            throw new Refusal(`${where}: a ${field.type} field names its target collection`);
          }
          // A member other than name and type may be left unset (`required: when("toggle", true)`).
          return Object.fromEntries(
            Object.entries(field)
              .filter(([, item]) => item !== undefined)
              .map(([key, item]) => [
                key,
                plain(item, `${where}.${key}`, present, key !== "name" && key !== "type"),
              ]),
          );
        });
        return { $recipe: "with-field", fields, added: read };
      }
      case "ref":
        throw new Refusal(`${at}: an assembly's parameters are values, not references`);
      case undefined:
        break;
      default:
        throw new Refusal(`${at}: ${tag(authored)} is not a value here`);
    }
    const literal = plainLiteral(json(authored, at), at);
    const wrong = (expected: string): never => {
      throw new Refusal(`${at}: ${feeds} takes ${expected}, not ${JSON.stringify(literal)}`);
    };
    switch (target.kind) {
      case "collection":
      case "text":
      case "field":
        if (typeof literal !== "string") wrong("a string");
        break;
      case "number":
        if (
          typeof literal !== "number" ||
          literal < (target.min ?? -Infinity) ||
          literal > (target.max ?? Infinity)
        )
          wrong("a number within its range");
        break;
      case "enum":
        if (typeof literal !== "string" || !target.values.includes(literal))
          wrong(`one of ${target.values.join(", ")}`);
        break;
      case "toggle":
        if (typeof literal !== "boolean") wrong("a boolean");
        break;
      case "fields":
        fieldList(literal, at);
        break;
      case "labels":
        if (!plainObject(literal) || !Object.values(literal).every((v) => typeof v === "string"))
          wrong("labels by field name");
        break;
      case "fieldNames":
        if (!Array.isArray(literal) || !literal.every((name) => typeof name === "string"))
          wrong("a list of field names");
        break;
      case "component": {
        const ok =
          plainObject(literal) &&
          Object.keys(literal).length === 2 &&
          typeof literal.module === "string" &&
          typeof literal.export === "string";
        if (!ok) wrong("{ module, export }");
        break;
      }
      case "json":
        if (!plainObject(literal) && !Array.isArray(literal)) wrong("a JSON object or list");
        break;
    }
    return literal;
  };

  /** A tree fill in the request fill form, holes where expansion computes. */
  const fillOut = (fill: TreeFillV1, at: string): RecipeValueV1 => {
    const { condition: kept, ...bare } = fill as TreeFillV1 & { condition?: FillConditionV1 };
    const value = ((): RecipeValueV1 => {
      if ("ref" in bare)
        return {
          $recipe: "ref",
          key: bare.ref,
          ...(bare.part === undefined ? {} : { part: bare.part }),
        };
      if ("compute" in bare) {
        switch (bare.compute) {
          case "stored-key":
            return {
              $recipe: "stored-key",
              param: bare.params[0]!,
              type: (bare as { type: string }).type,
              fill: bare.kind,
            };
          case "present":
            return { $recipe: "present", param: bare.params[0]!, fill: "literal" };
          case "path":
            return {
              $recipe: "path",
              parts: (bare as { parts?: unknown }).parts as never,
              fill: "literal",
            };
          case "columns-of":
            return {
              $recipe: "columns-of",
              fields: bare.params[0]!,
              title: bare.params[1]!,
              fill: "literal",
            };
          case "holes":
            return { kind: "literal", value: (bare as { value: RecipeValueV1 }).value };
          default:
            throw new Refusal(
              bare.compute === "not"
                ? `${at}: not is a condition in a recipe; fill the slot with when(not("${bare.params[0]}"), true)`
                : `${at}: ${bare.compute} is a blueprint fill; a recipe fills that slot with a value`,
            );
        }
      }
      if ("param" in bare) return { $recipe: "param", param: bare.param, fill: bare.kind };
      if (bare.kind === "literal")
        return { kind: "literal", value: plainLiteral(bare.value as Json, at) };
      const child = (item: { template: string; fills: Record<string, TreeFillV1> }) => ({
        template: { library: item.template },
        fills: fillsOut(item.fills, at),
      });
      if (bare.kind === "child-template")
        return { kind: "child-template", ...child(bare as never) };
      // A child list's item in when(toggle, ...) keeps its condition.
      if (bare.kind === "child-list")
        return {
          kind: "child-list",
          items: (
            bare.items as readonly {
              template: string;
              fills: Record<string, TreeFillV1>;
              when?: string;
            }[]
          ).map((item): RecipeValueV1 =>
            item.when === undefined
              ? child(item)
              : { $recipe: "when", condition: { toggle: item.when }, value: child(item) },
          ),
        };
      return bare as RecipeValueV1;
    })();
    return kept === undefined ? value : { $recipe: "when", condition: kept, value };
  };
  const fillsOut = (
    fills: Readonly<Record<string, TreeFillV1>>,
    at: string,
  ): Record<string, RecipeValueV1> =>
    Object.fromEntries(
      Object.entries(fills).map(([slot, fill]) => [slot, fillOut(fill, `${at}.${slot}`)]),
    );

  /** The template tree reader, with the recipe values a slot may hold. */
  const tree = (base: string, present: ReadonlySet<string>) =>
    templateTreeV1(base, {
      tables,
      identify,
      params: slotParams,
      used,
      pairedCollection,
      present,
      // A child list's item in `when(toggle, ...)` is left out while the toggle is off.
      unwrap: (node, at) => {
        if (tag(node) !== "recipe-when") return { node };
        const when = node as { condition: unknown; value: unknown };
        const kept = condition(when.condition, at);
        if ("present" in kept)
          throw new Refusal(`${at}: a child's when takes a toggle, not present(${kept.present})`);
        if (kept.not === true)
          throw new Refusal(`${at}: a child's when takes a toggle, not not(${kept.toggle})`);
        return { node: when.value, when: kept.toggle };
      },
      // A literal's array or object may hold values expansion computes; an array item left unset is
      // left out. The literal itself is always set, so no parameter's absence unsets the slot.
      literal: (fill, slot, at) => {
        let holes = false;
        walk(fill, (item) => {
          if (tag(item) !== undefined) holes = true;
        });
        if (!holes) return undefined;
        if (slot.from === "collection-fields")
          throw new Refusal(
            `${at}: a field object is a literal; give the fields as a fields parameter`,
          );
        const value = plain(fill, at, present, false);
        if (
          slot.required &&
          Array.isArray(value) &&
          value.every((item) => mayBeUnset(item, present))
        )
          throw new Refusal(`${at}: the required list ${slot.id} needs an item that is always set`);
        return { kind: "literal", compute: "holes", params: [], value };
      },
      value: (fill, table, slot, at, read): TreeFillV1 | undefined => {
        const kinds = slotParamKinds(table, slot);
        const where = `${table.template.export}.${slot.id}`;
        switch (tag(fill)) {
          case "recipe-when": {
            const when = fill as { condition: unknown; value: unknown };
            const kept = condition(when.condition, at);
            const inner = read(when.value);
            if (inner.condition !== undefined)
              throw new Refusal(`${at}: when inside when; join the conditions in one when`);
            return { ...inner, condition: kept };
          }
          case "present":
            if (!kinds.includes("toggle"))
              throw new Refusal(`${at}: present fills only a boolean slot, not ${where}`);
            return {
              kind: "literal",
              compute: "present",
              params: [presentParam((fill as { param: string }).param, at)],
            };
          case "stored-key": {
            if (slot.kind !== "field-path")
              throw new Refusal(`${at}: storedKey fills only a field slot, not ${where}`);
            const id = (fill as { param: string }).param;
            return {
              kind: "field-path",
              compute: "stored-key",
              params: [id],
              type: storedKeyType(id, at),
            };
          }
          case "path": {
            if (!kinds.includes("text"))
              throw new Refusal(`${at}: path fills only a text slot, not ${where}`);
            const parts = pathParts((fill as { parts: readonly unknown[] }).parts, `${at}.path`);
            return {
              kind: "literal",
              compute: "path",
              params: parts.flatMap((part) => (typeof part === "string" ? [] : [part.param])),
              parts: parts as never,
            };
          }
          case "ref": {
            // A create's reference fills a collection slot with the collection it declares.
            if (!kinds.includes("collection"))
              throw new Refusal(`${at}: a reference fills only a collection slot, not ${where}`);
            const hole = refHole(fill as { key: string; part?: string }, at) as {
              key: string;
              part?: string;
            };
            return {
              kind: "literal",
              ref: hole.key,
              ...(hole.part === undefined ? {} : { part: hole.part }),
            };
          }
          case "with-field":
            throw new Refusal(`${at}: withField feeds only a blueprint fields parameter`);
          case "first-set":
            throw new Refusal(
              `${at}: firstSet feeds only a placement, a name or a value inside a literal slot's array or object, not a slot`,
            );
          default:
            return undefined;
        }
      },
    });

  const entries: RecipeEntryV1[] = [];
  for (const [key, authored] of Object.entries(definition.entries)) {
    const at = `${file}: entries.${key}`;
    if (!/^[a-z][A-Za-z0-9]*$/u.test(key))
      throw new Refusal(`${at}: an entry key is a lowerCamel identifier`);
    if (key === "area")
      throw new Refusal(`${at}: the entry key area is reserved for the area a recipe creates`);
    entryKey = key;
    entryCondition = undefined;
    let entry = authored as unknown;
    if (tag(entry) === "recipe-when") {
      entryCondition = condition((entry as { condition: unknown }).condition, at);
      entry = (entry as { value: unknown }).value;
    }
    // `when(present(p), ...)` makes `p` present inside its entry; a toggle condition makes nothing present.
    const present = new Set(
      entryCondition !== undefined && "present" in entryCondition ? [entryCondition.present] : [],
    );
    let out: RecipeEntryV1["entry"];
    let blueprintRecord: LibraryBlueprintRecordV1 | undefined;
    let relatedLists: RecipeEntryV1["relatedLists"];
    switch (tag(entry)) {
      case "instance": {
        const {
          template,
          fills,
          placement,
          name: declared,
        } = entry as {
          template: string;
          fills: Record<string, unknown>;
          placement: unknown;
          name?: unknown;
        };
        if (!tables.has(template))
          throw new Refusal(`${at}: unknown library template or stub ${JSON.stringify(template)}`);
        const read = tree(at, present).node({ [BLUEPRINT_NODE]: "template", template, fills }, [], {
          provided: {},
          rows: undefined,
          outer: new Set(),
        });
        out = {
          kind: "instance.create",
          template: { library: template },
          fills: fillsOut(read.fills, at),
          placement: plain(placement, `${at}.placement`, present, false),
          ...(declared === undefined
            ? {}
            : { name: plain(declared, `${at}.name`, present, false) }),
        };
        break;
      }
      case "assembly": {
        const {
          blueprint,
          params: values,
          placements,
          relatedLists: lists,
        } = entry as {
          blueprint: string;
          params: Record<string, unknown>;
          placements?: Record<string, unknown>;
          relatedLists?: { except?: unknown; headings?: unknown };
        };
        if (lists !== undefined) {
          if (blueprint !== "CRUD")
            throw new Refusal(`${at}.relatedLists: only a CRUD entry takes related lists`);
          if (entries.some((other) => other.relatedLists !== undefined))
            throw new Refusal(`${at}.relatedLists: a recipe takes related lists on one entry`);
          const extra = Object.keys(lists).find((name) => name !== "except" && name !== "headings");
          if (extra !== undefined) throw new Refusal(`${at}.relatedLists: unknown member ${extra}`);
          if (
            lists.except !== undefined &&
            known(lists.except as string, `${at}.relatedLists.except`).kind !== "text"
          )
            throw new Refusal(`${at}.relatedLists.except names a text parameter`);
          if (lists.headings !== undefined && lists.headings !== "other")
            throw new Refusal(`${at}.relatedLists.headings is "other" or absent`);
          relatedLists = {
            ...(lists.except === undefined ? {} : { except: lists.except as string }),
            ...(lists.headings === undefined ? {} : { headings: "other" as const }),
          };
        }
        blueprintRecord = blueprints.find((candidate) => candidate.name === blueprint);
        if (blueprintRecord === undefined)
          throw new Refusal(`${at}: unknown library blueprint ${JSON.stringify(blueprint)}`);
        const record = blueprintRecord;
        const authoredParams = Object.entries(values).filter(([, item]) => item !== undefined);
        for (const [id] of authoredParams)
          if (record.params[id] === undefined)
            throw new Refusal(`${at}.params.${id}: blueprint ${blueprint} has no parameter ${id}`);
        const missing = Object.entries(record.params).find(
          ([id, decl]) =>
            decl.optional !== true &&
            !("default" in decl && decl.default !== undefined) &&
            values[id] === undefined,
        )?.[0];
        if (missing !== undefined)
          throw new Refusal(`${at}.params: blueprint ${blueprint} needs parameter ${missing}`);
        for (const [part] of Object.entries(placements ?? {})) {
          if (record.parts[part] === undefined)
            throw new Refusal(
              `${at}.placements.${part}: blueprint ${blueprint} has no part ${part}`,
            );
        }
        out = {
          kind: "assembly.create",
          blueprint,
          params: Object.fromEntries(
            authoredParams.map(([id, item]) => [
              id,
              blueprintParam(record, id, item, values, `${at}.params.${id}`, present),
            ]),
          ),
          ...(placements === undefined
            ? {}
            : { placements: plain(placements, `${at}.placements`, present, false) }),
        };
        break;
      }
      case "append": {
        const {
          id: target,
          template,
          slot: slotId,
          children,
        } = entry as { id: unknown; template: string; slot: string; children: readonly unknown[] };
        if (tag(target) !== "param")
          throw new Refusal(
            `${at}.id: append updates the instance a param.instance parameter names`,
          );
        const id = (target as { name: string }).name;
        const decl = known(id, `${at}.id`);
        if (decl.kind !== "instance")
          throw new Refusal(
            `${at}.id: append updates the instance a param.instance parameter names, not the ${decl.kind} parameter ${id}`,
          );
        if (decl.optional === true && !present.has(id))
          throw new Refusal(
            `${at}.id: optional parameter ${id} names the instance, so the entry needs when(present(${JSON.stringify(id)}), ...)`,
          );
        if (template !== decl.holds)
          throw new Refusal(`${at}: append into ${template}, but ${id} holds ${decl.holds}`);
        const table = tables.get(template)!;
        const slot = table.slots.find((candidate) => candidate.id === slotId);
        if (slot?.kind !== "child-list")
          throw new Refusal(`${at}: ${template} has no child-list slot ${JSON.stringify(slotId)}`);
        if (!Array.isArray(children) || children.length === 0)
          throw new Refusal(`${at}.children: append adds a non-empty list of children`);
        // The node's own fills are the instance's; its collection is the `of` parameter's.
        const standIn: Record<string, TreeFillV1> = table.slots.some(
          (candidate) => candidate.id === "collection",
        )
          ? { collection: { kind: "literal", param: decl.of } }
          : {};
        used.add(decl.of);
        const received = childReceived(table, slot as TemplateSlot, standIn, {
          provided: {},
          rows: undefined,
          outer: new Set(),
        });
        const read = tree(`${at}.children`, present);
        out = {
          kind: "instance.update",
          id: { $recipe: "param", param: id },
          changes: {
            append: {
              template: { library: template },
              slot: slotId,
              children: children.map((child, index) => {
                const filled = read.child(
                  child,
                  slot as TemplateSlot,
                  [index],
                  `${at}.children[${index}]`,
                  received,
                );
                if (filled.when !== undefined)
                  throw new Refusal(
                    `${at}.children[${index}]: an appended child takes no when; put the append entry in when(...)`,
                  );
                return {
                  template: { library: filled.template },
                  fills: fillsOut(filled.fills, `${at}.children[${index}]`),
                };
              }),
            },
          },
        };
        break;
      }
      default:
        throw new Refusal(
          `${at}: an entry is instance(...), assembly(...) or append(...), optionally in when(condition, ...)`,
        );
    }
    earlier.set(key, {
      kind: out.kind,
      ...(entryCondition === undefined ? {} : { condition: entryCondition }),
      ...(blueprintRecord === undefined ? {} : { blueprint: blueprintRecord }),
    });
    entries.push({
      key,
      ...(entryCondition === undefined ? {} : { condition: entryCondition }),
      ...(relatedLists === undefined ? {} : { relatedLists }),
      entry: out,
    });
  }
  if (entries.length === 0) throw new Refusal(`${file}: entries needs at least one entry`);
  for (const id of Object.keys(params))
    if (!used.has(id)) throw new Refusal(`${file}: params.${id} is unused`);
  const record = {
    name,
    description: definition.description,
    roles: roles as readonly string[],
    params,
    area,
    entries,
  };
  batchShape(file, record);
  return record;
}

/** A sample value of each parameter kind, for the batch owner. */
function sampleOf(decl: RecipeParamV1): Json {
  switch (decl.kind) {
    case "collection":
    case "text":
    case "area":
      return decl.default ?? "sample";
    case "field":
      return "sample";
    case "enum":
      return decl.default ?? decl.values[0]!;
    case "number":
      return decl.default ?? decl.min ?? decl.max ?? 0;
    case "toggle":
      return decl.default;
    case "fields":
      return decl.default ?? [{ name: "sample", type: "text" }];
    case "component":
      return { module: "src/sample.tsx", export: "Sample" };
    case "labels":
      return decl.fields === undefined ? {} : { [decl.fields[0]!]: "Sample" };
    case "fieldNames":
      return ["sample"];
    case "instance":
      return "i:sample";
    case "json":
      return {};
  }
}

/**
 * Each entry, with every parameter at a sample value and every condition true, as
 * `ownApplicationWriteRequestV1` owns it: the area first when the recipe creates one, then the
 * entries with their area. A refusal names the entry.
 */
function batchShape(file: string, record: RecipeRecordV1): void {
  const samples = Object.fromEntries(
    Object.entries(record.params).map(([id, decl]) => [id, sampleOf(decl)]),
  );
  const created = "create" in record.area;
  const index = new Map(
    record.entries.map(({ key }, position) => [key, position + (created ? 1 : 0)]),
  );
  const fill = (value: Json, kind: string | undefined): Json =>
    kind === undefined
      ? value
      : kind === "field-path"
        ? { kind, path: [value] }
        : kind === "external-reference"
          ? { kind, ...(value as Record<string, Json>) }
          : { kind, value };
  const resolveValue = (value: RecipeValueV1): Json => {
    if (Array.isArray(value)) return value.map(resolveValue);
    if (!plainObject(value)) return value as Json;
    if (!isHole(value))
      return Object.fromEntries(
        Object.entries(value).map(([key, item]) => [key, resolveValue(item as RecipeValueV1)]),
      );
    switch (value.$recipe) {
      case "param":
        return fill(samples[value.param]!, value.fill);
      case "present":
        return fill(true, value.fill);
      case "stored-key":
        return fill("sampleId", value.fill);
      case "path":
        return fill(
          value.parts
            .map((part) => (typeof part === "string" ? part : (samples[part.param] as string)))
            .join(""),
          value.fill,
        );
      case "with-field":
        return [...(samples[value.fields] as Json[]), ...value.added.map(resolveValue)];
      case "columns-of":
        return fill([{ key: "sample", header: "Sample" }], value.fill);
      case "ref":
        return {
          ref: index.get(value.key)!,
          ...(value.part === undefined ? {} : { part: value.part }),
        };
      case "when":
        return resolveValue(value.value);
      case "first-set":
        return resolveValue(value.values[0]!);
    }
  };
  const area: Json = created ? { ref: 0 } : "sample";
  const operations = [
    ...(created
      ? [{ kind: "area.create", slug: samples[(record.area as { create: string }).create]! }]
      : []),
    ...record.entries.map(({ entry }) => {
      const resolved = resolveValue(entry) as Record<string, Json>;
      return entry.kind === "instance.update" ? resolved : { ...resolved, area };
    }),
  ];
  try {
    ownApplicationWriteRequestV1({ operations });
  } catch (error) {
    const at = (error as { repair?: { params?: { index?: unknown } } }).repair?.params?.index;
    const position = typeof at === "number" ? at - (created ? 1 : 0) : -1;
    const key = record.entries[position]?.key;
    throw new Refusal(
      `${file}: ${key === undefined ? "entries" : `entries.${key}`}: the batch refuses the entry: ${String((error as Error).message)}`,
    );
  }
}

/** The blueprint records, as shipped. */
export function libraryBlueprints(): readonly LibraryBlueprintRecordV1[] {
  return LIBRARY_BLUEPRINT_RECORDS;
}

async function readRecipes(): Promise<readonly RecipeRecordV1[]> {
  const tables = libraryTables();
  const files = readdirSync(RECIPE_DIR)
    .filter((file) => file.endsWith(".ts") && !SUPPORT.has(file))
    .sort();
  const records: RecipeRecordV1[] = [];
  for (const file of files) {
    const module = (await import(pathToFileURL(join(RECIPE_DIR, file)).href)) as {
      default?: unknown;
    };
    const record = readRecipe(file, module.default, tables, LIBRARY_BLUEPRINT_RECORDS);
    if (records.some((other) => other.name === record.name))
      throw new Refusal(`${file}: recipe ${record.name} is defined twice`);
    records.push(record);
  }
  return records;
}

export function renderRecipes(records: readonly RecipeRecordV1[]): string {
  return [
    "// Generated by scripts/gen-recipe-tables.mts; do not edit.",
    "// Library recipe records: each entry in its application_write form,",
    "// with the values expansion computes left as `$recipe` holes.",
    "",
    "type Json = null | boolean | number | string | readonly Json[] | { readonly [key: string]: Json };",
    "",
    "/** A recipe parameter: the blueprint kinds, a collection of any area (`fromArea`), an area slug, an existing instance. */",
    "export type LibraryRecipeParamV1 = { readonly doc?: string; readonly optional?: true } & (",
    '  | { readonly kind: "collection"; readonly default?: string; readonly fromArea?: true }',
    '  | { readonly kind: "fields"; readonly default?: readonly { readonly name: string; readonly type: string; readonly [member: string]: Json }[] }',
    '  | { readonly kind: "field"; readonly of: string; readonly kinds?: readonly string[] }',
    '  | { readonly kind: "text"; readonly default?: string; readonly singularOf?: string }',
    '  | { readonly kind: "number"; readonly default?: number; readonly min?: number; readonly max?: number }',
    '  | { readonly kind: "enum"; readonly values: readonly string[]; readonly default?: string }',
    '  | { readonly kind: "toggle"; readonly default: boolean }',
    '  | { readonly kind: "component" }',
    '  | { readonly kind: "labels"; readonly of?: string; readonly fields?: readonly string[] }',
    '  | { readonly kind: "fieldNames"; readonly of: string }',
    '  | { readonly kind: "area"; readonly default?: string }',
    '  | { readonly kind: "instance"; readonly holds: string; readonly of: string }',
    ");",
    "",
    "/** A condition: a toggle parameter is on (off with `not`), or an optional parameter is present. */",
    "export type LibraryRecipeConditionV1 = { readonly toggle: string; readonly not?: true } | { readonly present: string };",
    "",
    "/**",
    " * A value expansion computes. With `fill` it stands for a whole slot fill of that kind:",
    ' * `{ kind: "literal", value }`, `{ kind: "field-path", path: [value] }` or `{ kind: "external-reference", ...value }`',
    " * (a `fields` value as its field object, as blueprint fills take it). `param` is the parameter's value, a",
    " * component's as `{ module, export }`; an absent optional parameter leaves its member unset.",
    " * `present` is whether the parameter was given. `stored-key` is the stored key of the field the text",
    " * parameter names, of kind `type` (a relationship `customer` is `customerId`). `path` joins its parts.",
    " * `with-field` is the fields parameter's list with `added` appended in order. `columns-of` is the table columns of the",
    " * fields parameter's fields, the title field's first, as a blueprint's `columnsOf` computes them",
    " * (`blueprintColumnsOfV1`). `ref` is `{ ref, part? }` naming the entry with that key. `when` is its value,",
    " * or leaves its member unset while the condition is false. `first-set` is the first of its values that is set.",
    " */",
    "export type LibraryRecipeHoleV1 =",
    '  | { readonly $recipe: "param"; readonly param: string; readonly fill?: "literal" | "field-path" | "external-reference" }',
    '  | { readonly $recipe: "present"; readonly param: string; readonly fill?: "literal" }',
    '  | { readonly $recipe: "stored-key"; readonly param: string; readonly type: string; readonly fill?: "literal" | "field-path" }',
    '  | { readonly $recipe: "path"; readonly parts: readonly (string | { readonly $recipe: "param"; readonly param: string })[]; readonly fill?: "literal" }',
    '  | { readonly $recipe: "with-field"; readonly fields: string; readonly added: readonly LibraryRecipeValueV1[] }',
    '  | { readonly $recipe: "columns-of"; readonly fields: string; readonly title: string; readonly fill: "literal" }',
    '  | { readonly $recipe: "ref"; readonly key: string; readonly part?: string }',
    '  | { readonly $recipe: "when"; readonly condition: LibraryRecipeConditionV1; readonly value: LibraryRecipeValueV1 }',
    '  | { readonly $recipe: "first-set"; readonly values: readonly LibraryRecipeValueV1[] };',
    "",
    "export type LibraryRecipeValueV1 = Json | LibraryRecipeHoleV1 | readonly LibraryRecipeValueV1[] | { readonly [key: string]: LibraryRecipeValueV1 };",
    "",
    "/**",
    " * One keyed entry: an `instance.create`, an `assembly.create` or an `instance.update` with only `append`,",
    " * in its application_write form. Creates carry no `area`; expansion adds it. While `condition` is false",
    " * the entry is left out. A CRUD create with `relatedLists` lists its records on each relationship",
    " * target's record page as a request's CRUD create does, but the relationship the text parameter",
    ' * `except` names; `headings: "other"` heads a two-relationship collection\'s lists by the other target.',
    " */",
    "export interface LibraryRecipeEntryV1 {",
    "  readonly key: string;",
    "  readonly condition?: LibraryRecipeConditionV1;",
    '  readonly relatedLists?: { readonly except?: string; readonly headings?: "other" };',
    '  readonly entry: { readonly kind: "instance.create" | "assembly.create" | "instance.update"; readonly [field: string]: LibraryRecipeValueV1 };',
    "}",
    "",
    "/** A part of an application a construction fills: the classifier's construction-pool vocabulary. */",
    `export type LibraryRecipeRoleV1 = ${ROLES.map((role) => JSON.stringify(role)).join(" | ")};`,
    "",
    "/** `area`: `create` names the area parameter of the area expansion creates first; `of` the collection parameter whose area every create joins (with `optional`, none while it has none). `roles`: the roles the recipe fills. */",
    "export interface LibraryRecipeRecordV1 {",
    "  readonly name: string;",
    "  readonly description: string;",
    "  readonly roles: readonly LibraryRecipeRoleV1[];",
    "  readonly params: { readonly [name: string]: LibraryRecipeParamV1 };",
    "  readonly area: { readonly create: string } | { readonly of: string; readonly optional?: true };",
    "  readonly entries: readonly LibraryRecipeEntryV1[];",
    "}",
    "",
    "function deepFreeze<T>(value: T): T {",
    '  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;',
    "  for (const key of Object.getOwnPropertyNames(value)) deepFreeze((value as Record<string, unknown>)[key]);",
    "  return Object.freeze(value);",
    "}",
    "",
    `export const LIBRARY_RECIPE_RECORDS = deepFreeze<readonly LibraryRecipeRecordV1[]>(${JSON.stringify(records, null, 2)});`,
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

export async function main(argv: readonly string[]): Promise<number> {
  let args: Arguments;
  try {
    args = parseArguments(argv);
  } catch (error) {
    if (error instanceof UsageError) {
      console.error(
        `${NAME}: ${error.message}\nusage:\n  tsx scripts/gen-recipe-tables.mts [--check] [--output <file>]`,
      );
      return 2;
    }
    throw error;
  }
  try {
    const outputPath = resolve(REPO, args.output ?? DEFAULT_OUTPUT);
    assertSafeOutput(outputPath);
    const records = await readRecipes();
    const rendered = renderRecipes(records);
    for (const record of records)
      console.log(`${NAME}: ${record.name} ${record.entries.map(({ key }) => key).join(",")}`);
    if (args.mode === "generate") {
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
        `${NAME}: recipe records are stale: ${toPosix(relative(REPO, outputPath))}\n${NAME}: rerun without --check to regenerate`,
      );
      return 1;
    }
    console.log(`${NAME}: recipe records up to date (${toPosix(relative(REPO, outputPath))})`);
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
