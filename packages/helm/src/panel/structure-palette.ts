/**
 * The structure view's palette (§5.5 of the visual editor plan): what the catalog list offers, where
 * the selection lets an item go, which slot and parameter values a form may take, and the one
 * `application_write` entry each submitted form lowers to. Pure and DOM-free.
 *
 * - **Items.** An element template (a component: library, project or derived from a catalog
 *   component) goes into JSX beside or inside the selection, a page template on a route, a
 *   collection preset in a new module; a blueprint creates an assembly, an area recipe expands. A
 *   family part admits no placement of its own: it is listed with the family slots that take it and
 *   is given only as a child in such a slot, whose `read` lists it among its candidates.
 * - **JSX placement.** From the selected element's facts: `first`/`last` inside it, `before`/`after`
 *   it only when its holder is an element or fragment (the holder is then the placement's parent).
 *   An insertion renders wherever the parent renders, so a place not proven to render once needs
 *   definition mode (D16), by the planner's rule (`structureInsertionNeedsModeV1`).
 * - **Values.** A slot or parameter with `waitingFor` is not fillable until its upstream is. A data
 *   slot (a collection, field, scope binding or child template) takes only a listed candidate; one
 *   that lists none cannot be filled here, so the form never invents a collection or server function.
 *   The form re-reads the template, blueprint or recipe after each change, since candidates depend
 *   on upstream values; a form lowers against the read made under its current values.
 *
 * Element addresses are emitted as handles (`formatAuthoredSiteHandle`), the one spelling the write
 * route takes everywhere it takes an address.
 */
import { formatAuthoredSiteHandle, type AuthoredSiteAddress } from "@karst/atlas";
import type {
  SourceTargetTemplateFillValueV1,
  SourceTargetTemplateFillsV1,
  SourceTargetTemplatePlacementV1,
  SourceTargetTemplateRefV1,
  TemplateLiteralJsonV1,
} from "@karst/authoring-surface/source-target-contract";

import type {
  ApplicationCatalogParamV1,
  ApplicationCatalogResultV1,
  ApplicationCatalogTemplateV1,
  ApplicationElementFactsV1,
  ApplicationProjectionWriteOperationV1,
  ApplicationTemplateCandidateV1,
  ApplicationTemplateSlotV1,
} from "../projection-protocol";
import { structureInsertionNeedsModeV1 } from "./structure-edit-plan";

export type ApplicationCatalogListedV1 = Extract<
  ApplicationCatalogResultV1,
  { readonly kind: "listed" }
>;
export type ApplicationCatalogTemplateReadV1 = Extract<
  ApplicationCatalogResultV1,
  { readonly kind: "read" }
>;
export type ApplicationCatalogBlueprintReadV1 = Extract<
  ApplicationCatalogResultV1,
  { readonly kind: "blueprint" }
>;
export type ApplicationCatalogRecipeReadV1 = Extract<
  ApplicationCatalogResultV1,
  { readonly kind: "recipe" }
>;

// ---------------------------------------------------------------------------------------------
// Items

/** The placement a template item lowers to: JSX for an element template, a route for a page, a new module for a collection preset. */
type StructurePalettePlacementKindV1 = "jsx" | "route" | "new-module";

export type StructurePaletteItemV1 =
  | {
      readonly kind: "template";
      readonly template: SourceTargetTemplateRefV1;
      readonly description: string | null;
      readonly role: "element" | "page" | "collection";
      readonly placement: StructurePalettePlacementKindV1;
      readonly layout?: true;
    }
  /** A family part: not placed on its own; given as a child in one of the `partOf` slots. */
  | {
      readonly kind: "part";
      readonly template: SourceTargetTemplateRefV1;
      readonly description: string | null;
      readonly partOf: readonly { readonly template: string; readonly slot: string }[];
    }
  | { readonly kind: "blueprint"; readonly blueprint: string; readonly description: string }
  | { readonly kind: "recipe"; readonly recipe: string; readonly description: string };

export type StructurePaletteTemplateItemV1 = Extract<
  StructurePaletteItemV1,
  { readonly kind: "template" }
>;

function templateItem(row: ApplicationCatalogTemplateV1): StructurePaletteItemV1 | undefined {
  const { template, description } = row;
  if (row.partOf !== undefined)
    return Object.freeze({ kind: "part", template, description, partOf: row.partOf });
  const role =
    row.page !== undefined ? "page" : row.collection !== undefined ? "collection" : "element";
  const placement = role === "page" ? "route" : role === "collection" ? "new-module" : "jsx";
  // A template that admits none of the palette's placements (a non-component module template) is not offered.
  if (!row.placements.includes(placement)) return undefined;
  return Object.freeze({
    kind: "template",
    template,
    description,
    role,
    placement,
    ...(row.page?.kind === "layout" ? { layout: true as const } : {}),
  });
}

/** The palette's items from a catalog list, in its order: templates, the blueprints a project holds, recipes. */
export function structurePaletteItemsV1(
  listed: ApplicationCatalogListedV1,
): readonly StructurePaletteItemV1[] {
  return Object.freeze([
    ...listed.templates.flatMap((row) => templateItem(row) ?? []),
    ...listed.blueprints
      .filter((row) => row.targets.includes("project"))
      .map(({ blueprint, description }) =>
        Object.freeze({ kind: "blueprint" as const, blueprint, description }),
      ),
    ...listed.recipes.map(({ recipe, description }) =>
      Object.freeze({ kind: "recipe" as const, recipe, description }),
    ),
  ]);
}

/** A template reference in one line: a library name, or the export and its module. */
export const refText = (ref: SourceTargetTemplateRefV1): string =>
  "library" in ref ? ref.library : `${ref.project.export} (${ref.project.path})`;

export type StructurePaletteGroupV1 =
  | "elements"
  | "pages"
  | "modules"
  | "assemblies"
  | "recipes"
  | "parts";

/** One picker row: its group, name and chips (where it comes from, or where a part goes). */
export interface StructurePaletteRowV1 {
  readonly item: StructurePaletteItemV1;
  readonly name: string;
  readonly chips: readonly string[];
}

const GROUP_ORDER: readonly StructurePaletteGroupV1[] = [
  "elements",
  "pages",
  "modules",
  "assemblies",
  "recipes",
  "parts",
];

function paletteRow(item: StructurePaletteItemV1): StructurePaletteRowV1 & {
  readonly group: StructurePaletteGroupV1;
} {
  if (item.kind === "blueprint")
    return { item, group: "assemblies", name: item.blueprint, chips: [] };
  if (item.kind === "recipe") return { item, group: "recipes", name: item.recipe, chips: [] };
  const ref = item.template;
  const name = "library" in ref ? ref.library : ref.project.export;
  const from = "library" in ref ? "library" : ref.project.path;
  if (item.kind === "part")
    return {
      item,
      group: "parts",
      name,
      chips: [from, ...item.partOf.map(({ template, slot }) => `goes into ${template}.${slot}`)],
    };
  const group =
    item.role === "page" ? "pages" : item.role === "collection" ? "modules" : "elements";
  return { item, group, name, chips: item.layout === true ? [from, "layout"] : [from] };
}

/**
 * What Enter in the picker's search takes when no row was reached with the arrows: the first row
 * that can be chosen (never a part), and only once something is typed.
 */
export function structurePaletteEnterV1(
  groups: ReturnType<typeof structurePaletteGroupsV1>,
  search: string,
): Exclude<StructurePaletteItemV1, { readonly kind: "part" }> | null {
  if (search.trim() === "") return null;
  for (const { rows } of groups) for (const { item } of rows) if (item.kind !== "part") return item;
  return null;
}

/**
 * The picker's groups over `items`: Elements, Pages, Modules, Assemblies, Recipes, Parts, each in
 * catalog order, empty ones left out. Every word of `query` must occur, case-insensitively, in a
 * row's name, chips or description.
 */
export function structurePaletteGroupsV1(
  items: readonly StructurePaletteItemV1[],
  query: string,
): readonly {
  readonly group: StructurePaletteGroupV1;
  readonly rows: readonly StructurePaletteRowV1[];
}[] {
  const words = query.toLowerCase().split(/\s+/u).filter(Boolean);
  const rows = items.map(paletteRow).filter((row) => {
    const text = [row.name, ...row.chips, row.item.description ?? ""].join(" ").toLowerCase();
    return words.every((word) => text.includes(word));
  });
  return GROUP_ORDER.flatMap((group) => {
    const shown = rows
      .filter((row) => row.group === group)
      .map(({ item, name, chips }) => ({ item, name, chips }));
    return shown.length === 0 ? [] : [{ group, rows: shown }];
  });
}

// ---------------------------------------------------------------------------------------------
// JSX placement from the selection

export type StructurePaletteJsxPositionV1 = "first" | "last" | "before" | "after";

/** A JSX position as the palette's and Move to's controls name it. */
export const STRUCTURE_POSITION_TEXT_V1: Readonly<Record<StructurePaletteJsxPositionV1, string>> = {
  first: "Inside, first",
  last: "Inside, last",
  before: "Before",
  after: "After",
};
type StructurePaletteJsxPlacementV1 = Extract<
  SourceTargetTemplatePlacementV1,
  { readonly kind: "jsx" }
>;

/**
 * Why a position is not offered. `holder-other`: the element is a component's returned root, a
 * condition or ternary branch, an attribute value or a callback's result, so nothing goes beside it.
 * `unwritable`: the project may not write the element's module.
 */
type StructurePaletteJsxDisabledReasonV1 = "holder-other" | "unwritable";

export type StructurePaletteJsxChoiceV1 =
  | {
      readonly position: StructurePaletteJsxPositionV1;
      readonly enabled: true;
      readonly placement: StructurePaletteJsxPlacementV1;
      /** The insertion renders wherever the parent does, which is not provably once: definition mode first. */
      readonly needsDefinitionMode: boolean;
    }
  | {
      readonly position: StructurePaletteJsxPositionV1;
      readonly enabled: false;
      readonly reason: StructurePaletteJsxDisabledReasonV1;
    };

/**
 * The handle spelling where the placement contract types the decoded address: the write route's
 * owner parses either, and a handle is the spelling it takes for every element address.
 */
const handle = (address: AuthoredSiteAddress): AuthoredSiteAddress =>
  formatAuthoredSiteHandle(address) as unknown as AuthoredSiteAddress;

const POSITIONS: readonly StructurePaletteJsxPositionV1[] = ["first", "last", "before", "after"];

/**
 * The four JSX positions around the selected element, each with its placement or why it is
 * disabled. `needsDefinitionMode` is the need without a mode; the form's `definitionMode` lifts it.
 */
export function structurePaletteJsxChoicesV1(
  element: ApplicationElementFactsV1,
): readonly StructurePaletteJsxChoiceV1[] {
  return Object.freeze(
    POSITIONS.map((position): StructurePaletteJsxChoiceV1 => {
      if (!element.writable)
        return Object.freeze({ position, enabled: false, reason: "unwritable" });
      const needsDefinitionMode = structureInsertionNeedsModeV1(
        element,
        position === "first" || position === "last" ? "inside" : "beside",
        undefined,
      );
      if (position === "first" || position === "last") {
        return Object.freeze({
          position,
          enabled: true,
          needsDefinitionMode,
          placement: Object.freeze({
            kind: "jsx",
            parent: handle(element.address),
            placement: Object.freeze({ kind: position }),
          }),
        });
      }
      if (element.holder.kind === "other")
        return Object.freeze({ position, enabled: false, reason: "holder-other" });
      return Object.freeze({
        position,
        enabled: true,
        needsDefinitionMode,
        placement: Object.freeze({
          kind: "jsx",
          parent: handle(element.holder.parent),
          placement: Object.freeze({ kind: position, sibling: handle(element.address) }),
        }),
      });
    }),
  );
}

// ---------------------------------------------------------------------------------------------
// Slots and parameters

/**
 * What a form may put in a slot or parameter. `waiting`: an upstream value comes first. `choose`:
 * only one of `choices`. `free`: any value of its kind; the create checks it. `unfillable`: a data
 * slot the catalog lists no candidate for.
 */
export type StructurePaletteValueRuleV1 =
  | { readonly kind: "waiting"; readonly waitingFor: readonly string[] }
  | { readonly kind: "choose"; readonly choices: readonly ApplicationTemplateCandidateV1[] }
  | { readonly kind: "free" }
  | { readonly kind: "unfillable" };

const FREE: StructurePaletteValueRuleV1 = Object.freeze({ kind: "free" });
const UNFILLABLE: StructurePaletteValueRuleV1 = Object.freeze({ kind: "unfillable" });
const choose = (choices: readonly ApplicationTemplateCandidateV1[]): StructurePaletteValueRuleV1 =>
  choices.length === 0 ? UNFILLABLE : Object.freeze({ kind: "choose", choices });

/**
 * A slot's rule. Data slots take only a listed candidate: a field, a scope binding, a child
 * template, a collection or literal union a `literal` slot lists. A `literal` slot whose candidates
 * only inform a structured value (row keys, a new collection's relationship targets) is free. An
 * `external-reference` slot names a module export, which no read lists, so it is never filled here.
 */
export function structurePaletteSlotRuleV1(
  slot: ApplicationTemplateSlotV1,
): StructurePaletteValueRuleV1 {
  if (slot.waitingFor !== undefined && slot.waitingFor.length > 0)
    return Object.freeze({ kind: "waiting", waitingFor: slot.waitingFor });
  switch (slot.kind) {
    case "external-reference":
      return UNFILLABLE;
    case "field-path":
    case "scope-binding":
    case "child-template":
    case "child-list":
      return choose(slot.candidates ?? []);
    case "literal":
      return slot.candidates === undefined ||
        slot.rowKeys !== undefined ||
        slot.from === "collection-fields"
        ? FREE
        : choose(slot.candidates);
    case "expression":
      return FREE;
  }
}

/** Whether a create needs a value for `param`: it has neither a `default` nor `optional`. */
export function structurePaletteParamRequiredV1(param: ApplicationCatalogParamV1): boolean {
  return param.default === undefined && param.optional !== true;
}

/**
 * A blueprint's or recipe's parameter rule. A recipe lists candidates exactly where a value must be
 * one of them. A blueprint's candidates are its first slot's; a `field` or `enum` takes only one of
 * them (an enum its `values` when none are listed), while a collection it may create, fields and
 * plain values are free.
 */
export function structurePaletteParamRuleV1(
  param: ApplicationCatalogParamV1,
  of: "blueprint" | "recipe",
): StructurePaletteValueRuleV1 {
  if (param.waitingFor !== undefined && param.waitingFor.length > 0)
    return Object.freeze({ kind: "waiting", waitingFor: param.waitingFor });
  if (of === "recipe") return param.candidates === undefined ? FREE : choose(param.candidates);
  if (param.kind === "field") return choose(param.candidates ?? []);
  if (param.kind === "enum")
    return choose(param.candidates ?? (param.values ?? []).map((value) => ({ value })));
  return FREE;
}

/**
 * A free parameter's typed text as its value, or undefined while it is not one. A `fields`
 * parameter is JSON: an array of `{ name, type, ... }` objects, as the blueprint and recipe tables
 * give it; a `json` parameter is a JSON object or list; a number or a toggle parses as one; any
 * other kind is the text.
 */
export function structurePaletteFreeParamV1(
  param: ApplicationCatalogParamV1,
  text: string,
): TemplateLiteralJsonV1 | undefined {
  if (text === "") return undefined;
  if (param.kind === "number") {
    const number = Number(text);
    return Number.isNaN(number) ? undefined : number;
  }
  if (param.kind === "toggle") return text === "true" ? true : text === "false" ? false : undefined;
  if (param.kind === "json") {
    try {
      const value: unknown = JSON.parse(text);
      return typeof value === "object" && value !== null
        ? (value as TemplateLiteralJsonV1)
        : undefined;
    } catch {
      return undefined;
    }
  }
  if (param.kind === "fields") {
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return undefined;
    }
    const field = (row: unknown) =>
      row !== null &&
      typeof row === "object" &&
      !Array.isArray(row) &&
      typeof (row as { name?: unknown }).name === "string" &&
      typeof (row as { type?: unknown }).type === "string";
    return Array.isArray(value) && value.length > 0 && value.every(field)
      ? (value as TemplateLiteralJsonV1)
      : undefined;
  }
  return text;
}

/**
 * `next`, or `previous` when it lists the same keys in the same order: a chooser keeps its option
 * rows across reads that list the same values, so an open list is not rebuilt under the person.
 */
export function keepStructurePaletteChoicesV1<T>(
  previous: readonly T[],
  next: readonly T[],
  key: (row: T) => string,
): readonly T[] {
  return previous.length === next.length &&
    previous.every((row, index) => key(row) === key(next[index]!))
    ? previous
    : next;
}

const sameRef = (
  left: SourceTargetTemplateRefV1,
  right: ApplicationTemplateCandidateV1["value"],
): boolean => {
  if (typeof right !== "object") return false;
  if ("library" in left) return "library" in right && right.library === left.library;
  return (
    "project" in right &&
    right.project.path === left.project.path &&
    right.project.export === left.project.export
  );
};

/**
 * The child a form gives a child slot for a chosen candidate: the template with no fills. Its own
 * slots follow from the next read; a required one still needs a value before the child is valid.
 */
export function structurePaletteChildV1(template: SourceTargetTemplateRefV1): {
  readonly template: SourceTargetTemplateRefV1;
  readonly fills: SourceTargetTemplateFillsV1;
} {
  return Object.freeze({ template, fills: Object.freeze({}) });
}

/** A listed template's required slots, or undefined when the list does not hold the template. */
export function structurePaletteRequiredSlotsV1(
  listed: ApplicationCatalogListedV1,
  template: SourceTargetTemplateRefV1,
): readonly string[] | undefined {
  return listed.templates.find((row) => sameRef(template, row.template))?.requiredSlots;
}

/** Whether `fill` is one of `choices` for a slot of `kind`. */
function fillListed(
  kind: ApplicationTemplateSlotV1["kind"],
  fill: SourceTargetTemplateFillValueV1,
  choices: readonly ApplicationTemplateCandidateV1[],
): boolean {
  switch (fill.kind) {
    case "literal":
      return kind === "literal" && choices.some((choice) => choice.value === fill.value);
    case "field-path":
      return (
        kind === "field-path" &&
        fill.path.length === 1 &&
        choices.some((choice) => choice.value === fill.path[0])
      );
    case "scope-binding":
      return kind === "scope-binding" && choices.some((choice) => choice.value === fill.name);
    case "child-template":
      return (
        kind === "child-template" && choices.some((choice) => sameRef(fill.template, choice.value))
      );
    case "child-list":
      return (
        kind === "child-list" &&
        fill.items.every((item) => choices.some((choice) => sameRef(item.template, choice.value)))
      );
    default:
      return false;
  }
}

/** A slot id's path: `<slot>`, `<slot>/<child slot>` or `<slot>[<item>]/<child slot>`, at any depth. */
function slotPath(id: string): readonly { readonly slot: string; readonly item?: number }[] {
  return id.split("/").map((segment) => {
    const match = /^(.+)\[(\d+)\]$/u.exec(segment);
    return match === null ? { slot: segment } : { slot: match[1]!, item: Number(match[2]) };
  });
}

/** The fills of the child a path segment names, or undefined when it is not filled. */
function childFills(
  fill: SourceTargetTemplateFillValueV1 | undefined,
  item: number | undefined,
): SourceTargetTemplateFillsV1 | undefined {
  if (fill === undefined) return undefined;
  if (item === undefined) return fill.kind === "child-template" ? fill.fills : undefined;
  return fill.kind === "child-list" ? fill.items[item]?.fills : undefined;
}

/** The fill at a read's slot id in nested `fills`, or undefined. */
export function structurePaletteFillAtV1(
  fills: SourceTargetTemplateFillsV1,
  id: string,
): SourceTargetTemplateFillValueV1 | undefined {
  const path = slotPath(id);
  let at: SourceTargetTemplateFillsV1 | undefined = fills;
  for (const segment of path.slice(0, -1))
    at = childFills(
      at === undefined || !Object.hasOwn(at, segment.slot) ? undefined : at[segment.slot],
      segment.item,
    );
  const last = path.at(-1)!.slot;
  return at !== undefined && Object.hasOwn(at, last) ? at[last] : undefined;
}

/**
 * `fills` with the fill at slot id `id` set, or removed when `value` is undefined. A child row's id
 * names a filled child; setting under a child that is not filled throws.
 */
export function withStructurePaletteFillV1(
  fills: SourceTargetTemplateFillsV1,
  id: string,
  value: SourceTargetTemplateFillValueV1 | undefined,
): SourceTargetTemplateFillsV1 {
  const set = (
    at: SourceTargetTemplateFillsV1,
    path: ReturnType<typeof slotPath>,
  ): SourceTargetTemplateFillsV1 => {
    const [head, ...rest] = path as [
      ReturnType<typeof slotPath>[number],
      ...ReturnType<typeof slotPath>,
    ];
    if (rest.length === 0) {
      const { [head.slot]: _removed, ...kept } = at;
      return Object.freeze(value === undefined ? kept : { ...kept, [head.slot]: value });
    }
    const fill = Object.hasOwn(at, head.slot) ? at[head.slot] : undefined;
    const inner = childFills(fill, head.item);
    if (fill === undefined || inner === undefined)
      throw new TypeError(
        `No child is filled at ${head.slot}${head.item === undefined ? "" : `[${String(head.item)}]`}`,
      );
    const next = set(inner, rest);
    const child =
      fill.kind === "child-template"
        ? Object.freeze({ ...fill, fills: next })
        : Object.freeze({
            ...fill,
            items: Object.freeze(
              (fill as Extract<SourceTargetTemplateFillValueV1, { kind: "child-list" }>).items.map(
                (item, index) =>
                  index === head.item ? Object.freeze({ ...item, fills: next }) : item,
              ),
            ),
          });
    return Object.freeze({ ...at, [head.slot]: child });
  };
  return set(fills, slotPath(id));
}

// ---------------------------------------------------------------------------------------------
// Forms and lowering

/** A submitted JSX position at the selected element. */
interface StructurePaletteJsxTargetV1 {
  readonly element: ApplicationElementFactsV1;
  readonly position: StructurePaletteJsxPositionV1;
}

/**
 * A submitted form. `read` is the catalog read under the form's current `fills` or `params`.
 * `definitionMode`: the person took "Edit definition" for the selection's definition.
 */
export type StructurePaletteFormV1 =
  | {
      readonly kind: "template";
      readonly item: StructurePaletteTemplateItemV1;
      readonly read: ApplicationCatalogTemplateReadV1;
      readonly fills: SourceTargetTemplateFillsV1;
      readonly name?: string;
      readonly placement:
        | {
            readonly kind: "jsx";
            readonly at: StructurePaletteJsxTargetV1;
            readonly definitionMode: boolean;
          }
        | { readonly kind: "route"; readonly path: string; readonly routePath?: string }
        | { readonly kind: "new-module"; readonly path: string };
    }
  | {
      readonly kind: "blueprint";
      readonly read: ApplicationCatalogBlueprintReadV1;
      readonly params: Readonly<Record<string, TemplateLiteralJsonV1>>;
      /** The selected element; each component part's position at it, by part key. */
      readonly element?: ApplicationElementFactsV1;
      readonly positions: Readonly<Record<string, StructurePaletteJsxPositionV1>>;
      readonly definitionMode: boolean;
    }
  | {
      readonly kind: "recipe";
      readonly read: ApplicationCatalogRecipeReadV1;
      readonly params: Readonly<Record<string, TemplateLiteralJsonV1>>;
    };

/**
 * Why a form does not lower, at `field` (`fills.<slot id>`, `params.<name>`, `placements.<part>`,
 * `placement`, `template` or `read`):
 * - `waiting`: a value given where an upstream value comes first (`waitingFor`);
 * - `required`: a required value is missing;
 * - `not-a-candidate`: a data value that is no listed candidate;
 * - `unfillable`: a value given to a data slot that lists no candidate;
 * - `placement`: the item does not take this placement kind, or a layout page a URL route path;
 * - `holder-other`, `unwritable`: the chosen JSX position is disabled at the selection;
 * - `definition-mode`: the parent renders more than once and definition mode is not taken;
 * - `selection`: a component part needs a selected element;
 * - `diagnostics`: the read names a refused value (KST_TEMPLATE_FILL_COMBINATION_UNLISTED, KST_BLUEPRINT_PARAM_INVALID, KST_RECIPE_PARAM_INVALID);
 * - `stale-read`: the read is of another template than the item.
 */
export interface StructurePaletteProblemV1 {
  readonly field: string;
  readonly reason:
    | "waiting"
    | "required"
    | "not-a-candidate"
    | "unfillable"
    | "placement"
    | StructurePaletteJsxDisabledReasonV1
    | "definition-mode"
    | "selection"
    | "diagnostics"
    | "stale-read";
  readonly waitingFor?: readonly string[];
}

/**
 * A form's problems by where they show: under the row of a slot, parameter, part or the placement
 * (keyed by `field`), or above the form's footer (the template and the read).
 */
export function structurePaletteProblemsByRowV1(problems: readonly StructurePaletteProblemV1[]): {
  readonly rows: ReadonlyMap<string, readonly StructurePaletteProblemV1[]>;
  readonly form: readonly StructurePaletteProblemV1[];
} {
  const rows = new Map<string, StructurePaletteProblemV1[]>();
  const form: StructurePaletteProblemV1[] = [];
  for (const problem of problems) {
    const field = problem.field;
    if (field === "placement" || /^(fills|params|placements)\./u.test(field))
      rows.set(field, [...(rows.get(field) ?? []), problem]);
    else form.push(problem);
  }
  return { rows, form };
}

export type StructurePaletteLoweringV1 =
  /** Exactly one write's entries. */
  | {
      readonly kind: "entries";
      readonly operations: readonly [ApplicationProjectionWriteOperationV1];
    }
  | { readonly kind: "blocked"; readonly problems: readonly StructurePaletteProblemV1[] };

const problem = (
  field: string,
  reason: StructurePaletteProblemV1["reason"],
  waitingFor?: readonly string[],
): StructurePaletteProblemV1 =>
  Object.freeze({ field, reason, ...(waitingFor === undefined ? {} : { waitingFor }) });

/** The problems of one value against its rule; `given` is whether a value is given and `listed` whether it is a choice. */
function valueProblems(
  field: string,
  rule: StructurePaletteValueRuleV1,
  required: boolean,
  given: boolean,
  listed: () => boolean,
): StructurePaletteProblemV1[] {
  if (!given)
    return required
      ? [problem(field, "required", rule.kind === "waiting" ? rule.waitingFor : undefined)]
      : [];
  switch (rule.kind) {
    case "waiting":
      return [problem(field, "waiting", rule.waitingFor)];
    case "unfillable":
      return [problem(field, "unfillable")];
    case "choose":
      return listed() ? [] : [problem(field, "not-a-candidate")];
    case "free":
      return [];
  }
}

/** A JSX position's placement at `element`, or why it is not available. */
function jsxPlacement(
  field: string,
  element: ApplicationElementFactsV1,
  position: StructurePaletteJsxPositionV1,
  definitionMode: boolean,
):
  | { readonly placement: StructurePaletteJsxPlacementV1 }
  | { readonly problem: StructurePaletteProblemV1 } {
  const choice = structurePaletteJsxChoicesV1(element).find((row) => row.position === position)!;
  if (!choice.enabled) return { problem: problem(field, choice.reason) };
  if (choice.needsDefinitionMode && !definitionMode)
    return { problem: problem(field, "definition-mode") };
  return { placement: choice.placement };
}

function lowerTemplate(
  form: Extract<StructurePaletteFormV1, { kind: "template" }>,
  problems: StructurePaletteProblemV1[],
): ApplicationProjectionWriteOperationV1 | undefined {
  const { item, read, fills } = form;
  if (!sameRef(item.template, read.template)) problems.push(problem("template", "stale-read"));
  if (read.diagnostics.length > 0) problems.push(problem("read", "diagnostics"));
  for (const slot of read.slots) {
    const fill = structurePaletteFillAtV1(fills, slot.id);
    const rule = structurePaletteSlotRuleV1(slot);
    problems.push(
      ...valueProblems(
        `fills.${slot.id}`,
        rule,
        slot.required,
        fill !== undefined,
        () =>
          rule.kind === "choose" && fill !== undefined && fillListed(slot.kind, fill, rule.choices),
      ),
    );
  }
  const wanted = form.placement;
  let placement: SourceTargetTemplatePlacementV1 | undefined;
  if (
    wanted.kind !== item.placement ||
    (wanted.kind === "route" && item.layout === true && wanted.routePath !== undefined)
  ) {
    problems.push(problem("placement", "placement"));
  } else if (wanted.kind === "jsx") {
    const found = jsxPlacement(
      "placement",
      wanted.at.element,
      wanted.at.position,
      wanted.definitionMode,
    );
    if ("problem" in found) problems.push(found.problem);
    else placement = found.placement;
  } else {
    placement =
      wanted.kind === "route"
        ? Object.freeze({
            kind: "route",
            path: wanted.path,
            ...(wanted.routePath === undefined ? {} : { routePath: wanted.routePath }),
          })
        : Object.freeze({ kind: "new-module", path: wanted.path });
  }
  if (placement === undefined) return undefined;
  return Object.freeze({
    kind: "instance.create",
    template: item.template,
    fills,
    placement,
    ...(form.name === undefined ? {} : { name: form.name }),
  });
}

function paramProblems(
  params: readonly ApplicationCatalogParamV1[],
  values: Readonly<Record<string, TemplateLiteralJsonV1>>,
  of: "blueprint" | "recipe",
): StructurePaletteProblemV1[] {
  return params.flatMap((param) => {
    const given = Object.hasOwn(values, param.name);
    const rule = structurePaletteParamRuleV1(param, of);
    return valueProblems(
      `params.${param.name}`,
      rule,
      structurePaletteParamRequiredV1(param),
      given,
      () =>
        rule.kind === "choose" &&
        rule.choices.some((choice) => choice.value === values[param.name]),
    );
  });
}

function lowerBlueprint(
  form: Extract<StructurePaletteFormV1, { kind: "blueprint" }>,
  problems: StructurePaletteProblemV1[],
): ApplicationProjectionWriteOperationV1 {
  const { read, params } = form;
  if (read.diagnostics.length > 0) problems.push(problem("read", "diagnostics"));
  problems.push(...paramProblems(read.params, params, "blueprint"));
  // A part its `when` leaves out (a toggle off, an optional parameter absent) is not created, and
  // the write refuses a placement for it, so a position picked for it earlier is not sent.
  const value = (name: string) =>
    Object.hasOwn(params, name)
      ? params[name]
      : read.params.find((param) => param.name === name)?.default;
  const kept = (name: string) =>
    read.params.find((param) => param.name === name)?.kind === "toggle"
      ? value(name) === true
      : value(name) !== undefined;
  const placements: Record<string, SourceTargetTemplatePlacementV1> = {};
  for (const part of read.parts) {
    if (part.placement !== "component") continue;
    if (part.when !== undefined && !kept(part.when)) continue;
    const field = `placements.${part.part}`;
    const position = Object.hasOwn(form.positions, part.part)
      ? form.positions[part.part]
      : undefined;
    if (position === undefined) {
      problems.push(problem(field, form.element === undefined ? "selection" : "required"));
      continue;
    }
    if (form.element === undefined) {
      problems.push(problem(field, "selection"));
      continue;
    }
    const found = jsxPlacement(field, form.element, position, form.definitionMode);
    if ("problem" in found) problems.push(found.problem);
    else placements[part.part] = found.placement;
  }
  return Object.freeze({
    kind: "assembly.create",
    blueprint: read.blueprint,
    params,
    ...(Object.keys(placements).length === 0 ? {} : { placements: Object.freeze(placements) }),
  });
}

/**
 * Lower a submitted form to its one `application_write` entry: `instance.create` with a `jsx`,
 * `route` or `new-module` placement, `assembly.create {blueprint, params, placements}` or
 * `recipe.expand {recipe, params}`. A form with any problem lowers to none and names every problem.
 */
export function lowerStructurePaletteFormV1(
  form: StructurePaletteFormV1,
): StructurePaletteLoweringV1 {
  const problems: StructurePaletteProblemV1[] = [];
  let operation: ApplicationProjectionWriteOperationV1 | undefined;
  switch (form.kind) {
    case "template":
      operation = lowerTemplate(form, problems);
      break;
    case "blueprint":
      operation = lowerBlueprint(form, problems);
      break;
    case "recipe":
      if (form.read.diagnostics.length > 0) problems.push(problem("read", "diagnostics"));
      problems.push(...paramProblems(form.read.params, form.params, "recipe"));
      operation = Object.freeze({
        kind: "recipe.expand",
        recipe: form.read.recipe,
        params: form.params,
      });
      break;
  }
  if (problems.length > 0 || operation === undefined)
    return Object.freeze({ kind: "blocked", problems: Object.freeze(problems) });
  return Object.freeze({
    kind: "entries",
    operations: Object.freeze([operation]) as readonly [ApplicationProjectionWriteOperationV1],
  });
}
