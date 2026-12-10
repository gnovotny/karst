/**
 * The inspector's slot rows for a template instance: every slot of the instance's template, from
 * the template read under its recorded fills (`structureInstanceTemplateQueryV1`), with the record's
 * fills as current values. Pure; the view draws the rows and plans a committed value through
 * `planStructureInstanceEditV1`.
 *
 * Problem: Badge was inserted with `round` and `children` left empty. A form listing only the
 * recorded fills shows `variant` alone, so `round` can never be filled from the panel. Listing the
 * template's slots shows all three; an empty literal slot gets the control a filled one would.
 *
 * - A slot recorded as anything but a literal (an expression, a field path, a child) is shown, not
 *   edited here; so is a literal recorded as a structured JSON value.
 * - An unfilled slot is editable only when it takes a literal of a known kind: free text typed by
 *   its literal kind, or a choice among its listed values (a boolean is a choice of the two). A child slot, a data slot, an
 *   expression slot and a slot waiting on an upstream value are read-only.
 * - Without a template read (loading or failed) the rows are the recorded root fills alone. A
 *   recorded root fill the read does not list follows the read's rows.
 *
 * It also decides what a child-list slot's append control offers (`structureChildListAppendV1`).
 */
import type {
  SourceTargetCatalogInstanceReadV1,
  SourceTargetTemplateRefV1,
} from "@karst/authoring-surface/source-target-contract";

import type { ApplicationElementFactsV1, ApplicationTemplateSlotV1 } from "../projection-protocol";
import {
  structureChildListAppendGateV1,
  type StructureDefinitionModeV1,
  type StructureEditPlanV1,
  type StructureSlotIntentV1,
} from "./structure-edit-plan";
import {
  structurePaletteChildV1,
  structurePaletteRequiredSlotsV1,
  structurePaletteSlotRuleV1,
  type ApplicationCatalogListedV1,
} from "./structure-palette";

export type StructureSlotLiteralV1 = string | number | boolean;

/** Why a slot row has no control. */
export type StructureSlotReadOnlyReasonV1 =
  /** A child template or child list: changed by its own rows, never set as a value. */
  | "child"
  /** Recorded as something other than a literal (`kind` names it). */
  | "recorded"
  /** A literal recorded, or taken, as a structured JSON value. */
  | "structured"
  /** An upstream slot comes first (`waitingFor`). */
  | "waiting"
  /** Not a literal slot (expression, field path, scope binding, external reference). */
  | "slot-kind";

export type StructureSlotControlV1 =
  /** Free text parsed as `literal`. */
  | { readonly kind: "text"; readonly literal: "string" | "number" }
  /** One of `choices`. */
  | { readonly kind: "choose"; readonly choices: readonly StructureSlotLiteralV1[] }
  | {
      readonly kind: "read-only";
      readonly reason: StructureSlotReadOnlyReasonV1;
      /** The recorded fill's kind, or the slot's. */
      readonly of: string;
      readonly waitingFor?: readonly string[];
    };

export interface StructureInstanceSlotRowV1 {
  /** The slot id as the read lists it: `<slot>`, `<slot>/<child slot>`, `<slot>[<item>]/<child slot>`. */
  readonly id: string;
  /** Whether the template requires it; undefined for a recorded fill the read does not list. */
  readonly required: boolean | undefined;
  /** The recorded literal; undefined when not filled, or not filled with a literal. */
  readonly value: StructureSlotLiteralV1 | undefined;
  readonly control: StructureSlotControlV1;
}

type Json = unknown;
const isObject = (value: Json): value is Readonly<Record<string, Json>> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/** The recorded fill at slot id `id` in the record's fills (children by `fills`, list items by index). */
function recordedAt(fills: Json, id: string): Json {
  const steps = id.split("/");
  const last = steps.pop()!;
  let at: Json = fills;
  for (const step of steps) {
    const listed = /^(.+)\[(\d+)\]$/u.exec(step);
    const fill = isObject(at) ? at[listed === null ? step : listed[1]!] : undefined;
    if (!isObject(fill)) return undefined;
    const child =
      listed === null
        ? fill.kind === "child-template"
          ? fill
          : undefined
        : fill.kind === "child-list" && Array.isArray(fill.items)
          ? (fill.items as readonly Json[])[Number(listed[2])]
          : undefined;
    at = isObject(child) ? child.fills : undefined;
  }
  return isObject(at) && Object.hasOwn(at, last) ? at[last] : undefined;
}

const primitive = (value: Json): value is StructureSlotLiteralV1 =>
  typeof value === "string" || typeof value === "number" || typeof value === "boolean";

const readOnly = (
  reason: StructureSlotReadOnlyReasonV1,
  of: string,
  waitingFor?: readonly string[],
): StructureSlotControlV1 => ({
  kind: "read-only",
  reason,
  of,
  ...(waitingFor === undefined ? {} : { waitingFor }),
});

/** A boolean is a choice of the two. */
const BOOLEAN: StructureSlotControlV1 = Object.freeze({
  kind: "choose",
  choices: Object.freeze([true, false]),
});

const kindOf = (value: Json): string =>
  isObject(value) && typeof value.kind === "string" ? value.kind : "value";

/** A recorded fill's control where the template read does not describe the slot: typed like the value. */
function recordedControl(recorded: Json): StructureSlotControlV1 {
  if (kindOf(recorded) !== "literal") return readOnly("recorded", kindOf(recorded));
  const value = (recorded as { value?: Json }).value;
  if (!primitive(value)) return readOnly("structured", "literal");
  if (typeof value === "boolean") return BOOLEAN;
  return { kind: "text", literal: typeof value === "number" ? "number" : "string" };
}

/** A literal slot's control from the template read: its listed values, else its literal kind. */
function literalControl(slot: ApplicationTemplateSlotV1): StructureSlotControlV1 {
  const rule = structurePaletteSlotRuleV1(slot);
  if (rule.kind === "waiting") return readOnly("waiting", slot.kind, rule.waitingFor);
  if (rule.kind === "choose") {
    const choices = rule.choices.flatMap((choice) =>
      typeof choice.value === "object" ? [] : [choice.value],
    );
    return choices.length === rule.choices.length
      ? { kind: "choose", choices }
      : readOnly("structured", slot.kind);
  }
  const literal = slot.literal;
  if (literal === undefined || rule.kind !== "free") return readOnly("structured", slot.kind);
  if (literal.kind === "union") return { kind: "choose", choices: literal.values };
  if (literal.kind === "boolean") return BOOLEAN;
  return { kind: "text", literal: literal.kind === "date" ? "string" : literal.kind };
}

/**
 * The rows of an instance's slots: each slot `slots` (the template read's, in its order) lists,
 * then each recorded root fill it does not list; only the recorded root fills when `slots` is
 * undefined.
 */
export function structureInstanceSlotRowsV1(
  instance: SourceTargetCatalogInstanceReadV1,
  slots: readonly ApplicationTemplateSlotV1[] | undefined,
): readonly StructureInstanceSlotRowV1[] {
  const fills = instance.record.fills as Readonly<Record<string, Json>>;
  const rows: StructureInstanceSlotRowV1[] = [];
  const listed = new Set<string>();
  for (const slot of slots ?? []) {
    listed.add(slot.id);
    const recorded = recordedAt(fills, slot.id);
    const value = kindOf(recorded) === "literal" ? (recorded as { value?: Json }).value : undefined;
    let control: StructureSlotControlV1;
    if (slot.kind === "child-template" || slot.kind === "child-list")
      control = readOnly("child", slot.kind);
    else if (recorded !== undefined && kindOf(recorded) !== "literal")
      control = readOnly("recorded", kindOf(recorded));
    else if (recorded !== undefined && !primitive(value))
      control = readOnly("structured", "literal");
    else if (slot.kind !== "literal")
      control = primitive(value) ? recordedControl(recorded) : readOnly("slot-kind", slot.kind);
    else {
      // A recorded literal stays editable: by the read's control when it holds the value, else as
      // text of the value's own type (a value the read no longer lists, a slot now waiting).
      const fromSlot = literalControl(slot);
      control =
        primitive(value) &&
        (fromSlot.kind === "read-only" ||
          (fromSlot.kind === "choose" && !fromSlot.choices.includes(value)))
          ? recordedControl(recorded)
          : fromSlot;
    }
    rows.push({
      id: slot.id,
      required: slot.required,
      value: primitive(value) ? value : undefined,
      control,
    });
  }
  for (const [id, recorded] of Object.entries(fills)) {
    if (listed.has(id)) continue;
    const value = kindOf(recorded) === "literal" ? (recorded as { value?: Json }).value : undefined;
    rows.push({
      id,
      required: undefined,
      value: primitive(value) ? value : undefined,
      control: recordedControl(recorded),
    });
  }
  return rows;
}

/** A child a press appends: the palette's child for the candidate, in the one intent it saves. */
export interface StructureListAppendChoiceV1 {
  readonly template: SourceTargetTemplateRefV1;
  readonly intent: Extract<StructureSlotIntentV1, { readonly kind: "slot.append" }>;
}

/** A candidate with no valid child until a value is given: its required slots. */
export interface StructureListAppendNeedsV1 {
  readonly template: SourceTargetTemplateRefV1;
  readonly slots: readonly string[];
}

/** Why a child-list slot has no append control. */
type StructureListAppendWhyV1 =
  /** An agent's turn, an unsettled gesture or a selection still being read: every control waits. */
  | { readonly reason: "blocked" }
  /** The selected row's output is from another revision (D11). */
  | { readonly reason: "basis-differs" }
  /** The gate a slot edit takes, or what stops the list's reorder. */
  | {
      readonly reason: "plan";
      readonly plan: Extract<StructureEditPlanV1, { readonly kind: "disabled" }>;
    }
  /** The template read or the catalog list is not in hand. */
  | { readonly reason: "unread" }
  /** An upstream slot comes first. */
  | { readonly reason: "waiting"; readonly waitingFor: readonly string[] }
  /** The read lists no template this slot takes. */
  | { readonly reason: "no-candidate" }
  /** Every candidate needs a value this control has no way to ask for. */
  | { readonly reason: "needs-values"; readonly needs: readonly StructureListAppendNeedsV1[] };

export type StructureListAppendV1 =
  | {
      readonly offered: true;
      readonly choices: readonly StructureListAppendChoiceV1[];
      /** The candidates left out because they need values. */
      readonly needs: readonly StructureListAppendNeedsV1[];
    }
  | { readonly offered: false; readonly why: StructureListAppendWhyV1 };

/**
 * What a child-list slot's append control offers. The child is the one the palette builds for a
 * candidate: the template with no fills, and no key, so the update allocates it; existing children
 * are not restated, so they keep theirs. That child is valid only for a template with no required
 * slot, so a candidate with one is left out rather than given an invented value. The catalog list
 * states a template's required slots; a slot a parent would supply reads as required there too, so
 * it errs towards not offering. A candidate the list does not hold is left out with no reason to
 * give, since nothing says what it needs.
 */
export function structureChildListAppendV1(input: {
  /** The session's block: an agent's turn, an unsettled gesture, the facts out. */
  readonly blocked: boolean;
  /** The selected row's output is from another revision. */
  readonly basisDiffers: boolean;
  readonly facts: ApplicationElementFactsV1;
  readonly mode?: StructureDefinitionModeV1 | undefined;
  readonly instance: SourceTargetCatalogInstanceReadV1;
  readonly id: string;
  readonly override?: boolean;
  /** The slot's row in the template read, once read. */
  readonly slot: ApplicationTemplateSlotV1 | undefined;
  /** The catalog list, once read. */
  readonly listed: ApplicationCatalogListedV1 | undefined;
}): StructureListAppendV1 {
  const notOffered = (why: StructureListAppendWhyV1): StructureListAppendV1 => ({
    offered: false,
    why,
  });
  if (input.blocked) return notOffered({ reason: "blocked" });
  if (input.basisDiffers) return notOffered({ reason: "basis-differs" });
  const plan = structureChildListAppendGateV1({
    facts: input.facts,
    mode: input.mode,
    instance: input.instance,
    slot: input.id,
    ...(input.override === undefined ? {} : { override: input.override }),
  });
  if (plan !== undefined) return notOffered({ reason: "plan", plan });
  const { slot, listed } = input;
  if (slot === undefined || listed === undefined) return notOffered({ reason: "unread" });
  const rule = structurePaletteSlotRuleV1(slot);
  if (rule.kind === "waiting")
    return notOffered({ reason: "waiting", waitingFor: rule.waitingFor });
  if (rule.kind !== "choose") return notOffered({ reason: "no-candidate" });
  const choices: StructureListAppendChoiceV1[] = [];
  const needs: StructureListAppendNeedsV1[] = [];
  for (const { value: template } of rule.choices) {
    if (typeof template !== "object") continue;
    const required = structurePaletteRequiredSlotsV1(listed, template);
    if (required === undefined) continue;
    if (required.length > 0) needs.push({ template, slots: required });
    else
      choices.push({
        template,
        intent: {
          kind: "slot.append",
          slot: input.id,
          children: [structurePaletteChildV1(template)],
        },
      });
  }
  if (choices.length > 0) return { offered: true, choices, needs };
  return notOffered(
    needs.length > 0 ? { reason: "needs-values", needs } : { reason: "no-candidate" },
  );
}

/** A committed text or choice as the slot's literal, or null when it is not one of `control`'s kind. */
export function structureSlotLiteralOfV1(
  control: StructureSlotControlV1,
  text: string,
): StructureSlotLiteralV1 | null {
  if (control.kind === "read-only") return null;
  if (control.kind === "choose")
    return control.choices.find((choice) => String(choice) === text) ?? null;
  if (control.literal === "number") {
    const number = Number(text);
    return text.trim() === "" || !Number.isFinite(number) ? null : number;
  }
  return text;
}
