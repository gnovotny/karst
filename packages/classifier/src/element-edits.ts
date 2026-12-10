// Element edit capabilities.
//
// A capability is one kind of change the classifier can make to one existing element. The edit round asks,
// for every capability, whether the request includes it and what its arguments are, before the
// target is known. Once the chosen element's facts are read, each included capability plans its
// part: it refuses a shape it does not support, asks one follow-up question about the element
// when the round's answers do not settle it, or contributes to the element's one change. The
// contributions fold in registry order into one `ElementChange`, lowered once: one value per
// property and one content text, so two capabilities never write the same attribute twice. A
// contribution sees what the earlier ones set and may refuse on it, which ends as a failed check.
//
// A structural capability (remove, move) is the
// target's whole change: its plan is one operation on the element, and a request that asks it
// beside any other change of the same element is unsupported before the element is read.
//
// Move is structural too, but where the element goes is the controller's to ask: its plan
// is `move`, and the helpers below say the positions, the places it may go into and its result.
//
// A new capability is one more entry of `ELEMENT_EDIT_CAPABILITIES`.
import { solidCatalogCanonicalKnowledge } from "@karst/catalog/solid-knowledge";
import type {
  SourceTargetJsxPlacementV1,
  SourceTargetNfEditOperationV1,
} from "@karst/authoring-surface/source-target-contract";
import type { NfMovedDeclarationV1 } from "@karst/nf-transform/nf-operations";
import {
  intrinsicContentModel,
  intrinsicDescendantModel,
  intrinsicHoldsContent,
  intrinsicParentModel,
} from "@karst/nf-core";

import type { HostCatalogValuesV1, HostElementFactsV1, HostElementTagV1 } from "./host-types.js";
import {
  classEditOptionValue,
  COLOR_ROLE_OPTIONS,
  COLOR_SHADE_OPTIONS,
  colorHueOptions,
  planColorEdit,
  planHideEdit,
  planShowEdit,
  planSizeEdit,
  SIZE_AMOUNT_OPTIONS,
  SIZE_DIRECTION_OPTIONS,
  SIZE_ROLE_OPTIONS,
  type ClassEditOption,
  type ClassEffectPlan,
  type ColorPick,
  type ColorShade,
  type SizePick,
  type VisibilityPlan,
} from "./class-effects.js";
import type { ClassifierChoiceQuestion } from "./client.js";
import type {
  ClassifierEditDecisions,
  Decision,
  EditQuestionTarget,
  QuestionBook,
} from "./rounds.js";
import {
  decodeClassifierTextOption,
  classifierTextOptions,
  type ClassifierSpanPool,
} from "./spans.js";

/**
 * What a change does to one property: sets a literal value, or removes the property (`removed`).
 * `flag` is the bare attribute (`hidden`), which NF holds as `{true}` and prints bare.
 */
type ElementPropertyChange =
  | { readonly kind: "string"; readonly text: string }
  | { readonly kind: "number"; readonly number: number }
  | { readonly kind: "boolean"; readonly boolean: boolean }
  | { readonly kind: "flag" }
  | { readonly kind: "removed" };

/** One element's change: what it does to each property by name, and one text content. */
export interface ElementChange {
  readonly properties: Readonly<Record<string, ElementPropertyChange>>;
  readonly content?: string;
}
export const NO_ELEMENT_CHANGE: ElementChange = Object.freeze({ properties: Object.freeze({}) });

/**
 * A property's text as the change has it so far, else the element's own string literal; undefined
 * when the element has no such property, its value is not a string literal, or the change removes
 * it. A capability that composes a value (`class`) reads it here, so it builds on an earlier
 * capability's contribution.
 */
function elementPropertyText(
  facts: HostElementFactsV1,
  change: ElementChange,
  name: string,
): string | undefined {
  if (Object.hasOwn(change.properties, name)) {
    const changed = change.properties[name]!;
    return changed.kind === "string" ? changed.text : undefined;
  }
  const own = facts.attributes.find((attribute) => attribute.name === name);
  return own?.value === "string" ? own.text : undefined;
}
/** What an earlier capability did to a property in this change; undefined when none did. */
function changedElementProperty(
  change: ElementChange,
  name: string,
): ElementPropertyChange | undefined {
  return Object.hasOwn(change.properties, name) ? change.properties[name] : undefined;
}
function withElementProperty(
  change: ElementChange,
  name: string,
  value: ElementPropertyChange,
): ElementChange {
  return { ...change, properties: { ...change.properties, [name]: value } };
}
function withElementContent(change: ElementChange, text: string): ElementChange {
  return { ...change, content: text };
}
/**
 * The element as a change so far leaves it: every property the change sets has the changed
 * literal, and every property it removes is gone. A capability whose write depends on the
 * element's other properties (`class`, a variant prop) plans on this, so it builds on what an
 * earlier capability set. A set property keeps its place, and a new one goes after every spread
 * (`jsx.property.set`).
 */
export function elementWithChangedProperties(
  facts: HostElementFactsV1,
  change: ElementChange,
): HostElementFactsV1 {
  const changed = Object.entries(change.properties);
  if (changed.length === 0) return facts;
  const set = changed.flatMap(([name, value]): HostElementFactsV1["attributes"][number][] => {
    const spreadAfter =
      facts.attributes.find((attribute) => attribute.name === name)?.spreadAfter ?? false;
    switch (value.kind) {
      case "removed":
        return [];
      case "string":
        return [{ name, spreadAfter, value: "string", text: value.text }];
      case "number":
        return [{ name, spreadAfter, value: "number", number: value.number }];
      case "boolean":
        return [{ name, spreadAfter, value: "boolean", boolean: value.boolean }];
      case "flag":
        return [{ name, spreadAfter, value: "boolean", boolean: true }];
    }
  });
  return {
    ...facts,
    attributes: [
      ...facts.attributes.filter((attribute) => !Object.hasOwn(change.properties, attribute.name)),
      ...set,
    ],
  };
}

/** A set property's value as source writes it. */
function propertyExpression(
  value: Exclude<ElementPropertyChange, { readonly kind: "removed" }>,
): string {
  switch (value.kind) {
    case "string":
      return JSON.stringify(value.text);
    case "number":
      return String(value.number);
    case "boolean":
      return String(value.boolean);
    case "flag":
      return "true";
  }
}

/** The operations of one `nf-edit` on the element: one per changed property, then the content. */
export function lowerElementChange(
  facts: HostElementFactsV1,
  change: ElementChange,
): readonly SourceTargetNfEditOperationV1[] {
  return [
    ...Object.entries(change.properties).map(([name, value]): SourceTargetNfEditOperationV1 =>
      value.kind === "removed"
        ? { kind: "jsx.property.remove", target: facts.element, name }
        : {
            kind: "jsx.property.set",
            target: facts.element,
            name,
            valueExpression: propertyExpression(value),
          },
    ),
    ...(change.content === undefined
      ? []
      : [
          {
            kind: "jsx.content.set" as const,
            target: facts.element,
            content: { kind: "text" as const, text: change.content },
          },
        ]),
  ];
}

/** A failed `supports` check: the element's shape, or what an earlier capability set, is outside the capability. Nothing is written. */
interface ElementEditUnsupported {
  readonly kind: "unsupported";
  readonly detail: string;
}

/** What one included capability does on the chosen element. */
export type ElementEditPlan =
  | ElementEditUnsupported
  /**
   * One follow-up Choice about the element, asked in one classifier request with every other capability's.
   * The request's state holds the element's source as `element`. `answer` plans from the picked key.
   */
  | {
      readonly kind: "ask";
      readonly id: string;
      readonly label: string;
      readonly question: ClassifierChoiceQuestion;
      readonly labels: Readonly<Record<string, string>>;
      answer(key: string): Exclude<ElementEditPlan, { readonly kind: "ask" }>;
      /**
       * Whether the picked key adds nothing beside the element's other included capabilities
       * (`others`, their ids): the caller drops this capability and keeps the others.
       */
      redundant?(key: string, others: ReadonlySet<string>): boolean;
      /** The setting and value the picked key sets, for a setting's question. */
      setting?(key: string): { readonly name: string; readonly value?: string } | undefined;
      /**
       * The question the picked key leads to, asked in its own request about the same element
       * (`elementEditPicks`): after a setting, kept or `dropped` as `redundant`, whether the
       * request sets another one. Undefined when the pick ends the questions.
       */
      next?(key: string, dropped: boolean): ElementEditAsk | undefined;
      /**
       * For a pick the user confirms before it is taken, the options the user is asked between
       * (`elementEditPicks`): on a question after the first, a setting no request word names, or
       * a "none of these" that would end the request.
       */
      confirm?(key: string): readonly string[] | undefined;
    }
  /**
   * `line` is the interpretation shown in the trace, the review and the done summary. `note` is a
   * sentence for the user about something the change leaves as it was, shown with the result.
   * `apply` adds this capability's part to the change the earlier capabilities made
   * (`changedElementProperty`, `content`), or refuses when it cannot build on that. It returns the
   * change as it was when the element already has the asked value.
   */
  | {
      readonly kind: "ready";
      readonly line: string;
      readonly note?: string;
      apply(change: ElementChange): ElementChange | ElementEditUnsupported;
    }
  /**
   * A structural capability's change: `operation` is the element's one operation. `line` and
   * `note` are as for `ready`; `done` is what the done summary says of the element.
   */
  | {
      readonly kind: "structural";
      readonly line: string;
      readonly done: string;
      readonly note?: string;
      readonly operation: SourceTargetNfEditOperationV1;
    }
  /** A move whose source the element's facts allow: the controller asks where it goes, and plans it as `structural`. */
  | { readonly kind: "move" };

/** A follow-up question about the chosen element. */
export type ElementEditAsk = Extract<ElementEditPlan, { readonly kind: "ask" }>;
/** A follow-up question and the option key picked; `tie` when it was a tie whose options all drop. */
export interface ElementEditPick {
  readonly plan: ElementEditAsk;
  readonly key: string;
  readonly tie?: readonly string[];
}

/**
 * One follow-up question's picks with every question its picks lead to (`next`), in the order
 * asked, as far as `decided` gives their decisions (undefined: not answered yet): every pick,
 * `unasked` for the question to ask next, or the first `tie` with the picks before it. A
 * setting's question leads to whether the request sets another setting, so a request that sets
 * two settings saves both. `others` are the ids of the element's other included capabilities: a
 * pick `redundant` beside them is dropped and the questions go on without it, and a tie of keys
 * that all drop is read as dropped, not asked. A pick `confirm` gives options for is the user's
 * question between them (`confirm: true`), unless `confirmed` says the user gave it.
 */
export function elementEditPicks(
  first: ElementEditAsk,
  decided: (plan: ElementEditAsk) => Decision | undefined,
  others: ReadonlySet<string>,
  confirmed: (plan: ElementEditAsk) => boolean = () => false,
):
  | { readonly picks: readonly ElementEditPick[] }
  | { readonly unasked: ElementEditAsk }
  | {
      readonly tie: ElementEditAsk;
      readonly keys: readonly string[];
      readonly picks: readonly ElementEditPick[];
      readonly confirm?: true;
    } {
  const picks: ElementEditPick[] = [];
  for (let plan: ElementEditAsk | undefined = first; plan !== undefined;) {
    const asked: ElementEditAsk = plan;
    const decision = decided(asked);
    if (decision === undefined) return { unasked: asked };
    const dropped = (key: string) => asked.redundant?.(key, others) === true;
    if ("tie" in decision) {
      if (!decision.tie.every(dropped)) return { tie: asked, keys: decision.tie, picks };
      // The questions go on past the first tied setting that leads to one.
      const key =
        decision.tie.find((option) => asked.next?.(option, true) !== undefined) ?? decision.tie[0]!;
      picks.push({ plan: asked, key, tie: decision.tie });
      plan = asked.next?.(key, true);
      continue;
    }
    const key = decision.pick;
    if (!dropped(key)) {
      const options = confirmed(asked) ? undefined : asked.confirm?.(key);
      if (options !== undefined) return { tie: asked, keys: options, picks, confirm: true };
    }
    picks.push({ plan: asked, key });
    plan = asked.next?.(key, dropped(key));
  }
  return { picks };
}

/** A capability's arguments as the edit round's answers give them. */
type ElementEditArguments =
  | {
      readonly kind: "tie";
      readonly question: string;
      readonly label: string;
      readonly keys: readonly string[];
    }
  /** The request states no value for a required argument (KST_CLASSIFIER_REQUEST_UNCOVERED `missing-value`). */
  | { readonly kind: "missing"; readonly detail: string }
  | { readonly kind: "unanswered"; readonly label: string }
  /** `catalog`: the session's catalog values the plan reads the element's component in. */
  | {
      readonly kind: "settled";
      plan(facts: HostElementFactsV1, catalog: HostCatalogValuesV1): ElementEditPlan;
    };

export interface ElementEditCapability {
  /** Names its questions: `edit-cap-<id>`, and by convention `edit-<id>-…` for its own. */
  readonly id: string;
  /** The change in plain words: the membership criterion the classifier reads, and a row of the leftover question's `changes`. */
  readonly criterion: string;
  /** The user's question and its two options when the classifier cannot say whether the request includes the change. */
  readonly label: string;
  readonly include: string;
  readonly omit: string;
  /**
   * A structural capability, as its change is said: `verb` ("the request asks to <verb> the
   * element"), `does` ("a target the request <does>") and `done` ("<done> element"). Its plan is
   * `structural`, and no other capability changes the same element in the same request. Another
   * target of the request inside this one is unsupported.
   */
  readonly structural?: { readonly verb: string; readonly does: string; readonly done: string };
  /**
   * Its arguments' `missing` means only that the request states no value, never that it asks for
   * something this capability cannot write (a colour's "none of these" may be an outline or a
   * gradient). A tie on it then reads as no (`editCapabilityTieIsNo`).
   */
  readonly missingIsUnstated?: true;
  /**
   * Adds the argument questions to the book. They are asked before the target is known, so none
   * depends on it. `about` gives the ids of every question the capability asks, a follow-up
   * included: its own for a target chosen among the candidates, so each target has its own answers.
   */
  ask(
    book: QuestionBook,
    spans: ClassifierSpanPool,
    about: EditQuestionTarget,
  ): {
    readonly ids: readonly string[];
    read(decisions: ClassifierEditDecisions): ElementEditArguments;
    /**
     * Whether the answers name one of `variants` (a catalog component's `variant` values), or
     * nothing this capability can write, rather than its own change (`editCapabilityNamesVariant`):
     * the variant they name (`variant`), or `{}` for any.
     */
    namesVariant?(
      decisions: ClassifierEditDecisions,
      variants: ReadonlySet<string>,
    ): EditNamedVariant | undefined;
  };
}

/** The variant a capability's answers name instead of its own change: `variant`, or any when absent. */
export interface EditNamedVariant {
  readonly variant?: string;
}

/**
 * The variant one target's capability, answered yes or tied, names instead of its own change,
 * beside a setting answered yes (`yes` holds the ids of the target's capabilities answered yes):
 * its answers name one of the target's variants (`variants`, empty unless it renders as a catalog
 * component). "Make the button outline" is answered as a colour of no background, text or border
 * with no colour (any variant); "secondary" as the theme colour of that name (`secondary`). The
 * capability reads as no once the setting question picks that variant (`editVariantPicked`).
 */
export function editCapabilityNamesVariant(
  asked: ReturnType<ElementEditCapability["ask"]>,
  decisions: ClassifierEditDecisions,
  yes: ReadonlySet<string>,
  variants: ReadonlySet<string>,
): EditNamedVariant | undefined {
  return yes.has("prop") && variants.size > 0
    ? asked.namesVariant?.(decisions, variants)
    : undefined;
}

/** Whether the setting question's pick (`picked`, its setting and value) sets the variant `named` names. */
export function editVariantPicked(
  named: EditNamedVariant,
  picked: { readonly name: string; readonly value?: string } | undefined,
): boolean {
  return (
    picked?.name === "variant" && (named.variant === undefined || picked.value === named.variant)
  );
}

/** The `variant` values of a catalog component (an export name), empty for another. */
export function catalogVariants(component: string | undefined): ReadonlySet<string> {
  return new Set(
    component === undefined ? [] : (catalogProps(component)?.get("variant")?.values ?? []),
  );
}

const NONE = "none";
/** A setting question after a setting is picked: the request sets no other setting. */
const NOTHING_ELSE = "nothing";

// Where an element's shown text can be (set label). On an HTML element only these
// attributes are text a person reads or hears; `value` is shown text on a text field or a button
// input. A component may show any string property, except the names that are never shown text and
// its variant properties: the ones the catalog lists for it, else `variant` and `size`.
const INTRINSIC_TEXT_ATTRIBUTES: ReadonlySet<string> = new Set([
  "title",
  "placeholder",
  "alt",
  "aria-label",
  "aria-description",
  "label",
]);
/** `<input type>` values whose `value` attribute is the text shown; no `type` is `text`. */
const INPUT_TYPES_SHOWING_VALUE: ReadonlySet<string> = new Set([
  "text",
  "search",
  "email",
  "url",
  "tel",
  "button",
  "submit",
  "reset",
]);
const NEVER_TEXT_PROPERTIES: ReadonlySet<string> = new Set([
  "class",
  "className",
  "id",
  "href",
  "src",
  "type",
  "name",
  "role",
  "for",
  "as",
  "target",
  "rel",
  "style",
  "key",
  "ref",
  "method",
  "action",
]);
/** Variant properties, by name, of a component the catalog's class facts have no entry for. */
const UNLISTED_VARIANT_PROPERTIES: readonly string[] = ["variant", "size"];

/** Whether a string-literal property of the element can be text it shows. */
function showsText(facts: HostElementFactsV1, name: string, catalog: HostCatalogValuesV1): boolean {
  if (facts.tag.kind === "intrinsic") {
    if (INTRINSIC_TEXT_ATTRIBUTES.has(name)) return true;
    if (name !== "value") return false;
    if (facts.tag.tag === "textarea") return true;
    const type = facts.attributes.find((attribute) => attribute.name === "type");
    return (
      facts.tag.tag === "input" &&
      (type === undefined || (type.value === "string" && INPUT_TYPES_SHOWING_VALUE.has(type.text)))
    );
  }
  if (NEVER_TEXT_PROPERTIES.has(name) || name.startsWith("data-") || /^on[A-Z:]/u.test(name))
    return false;
  const variants =
    facts.tag.kind === "catalog"
      ? catalog.componentClasses[facts.tag.component]?.variants
      : undefined;
  return !(variants === undefined ? UNLISTED_VARIANT_PROPERTIES : Object.keys(variants)).includes(
    name,
  );
}

/**
 * Set label: the element's one literal text, or a string-literal property that can be
 * text it shows (`showsText`). The value is a phrase of the request, a quoted one first and exact.
 * An element whose only such text is its content takes the value there without a question;
 * otherwise the classifier says which text the request changes. A text the NF operation refuses is the host's
 * coded refusal.
 */
const setLabel: ElementEditCapability = {
  id: "label",
  missingIsUnstated: true,
  criterion:
    "Change the text an existing element shows, such as a heading's words or a button's label",
  label: "the text change",
  include: "Change the text",
  omit: "Leave the text as it is",
  ask(book, spans, about) {
    const values = classifierTextOptions(spans);
    const id = about.id("edit-label-text");
    const missing: ElementEditArguments = {
      kind: "missing",
      detail: "the request does not state the new text",
    };
    if (values.length === 0) return { ids: [], read: () => missing };
    const criteria: Record<string, string> = {};
    const labels: Record<string, string> = {};
    values.forEach((value, index) => {
      criteria[`s${index}`] = JSON.stringify(value);
      labels[`s${index}`] = value;
    });
    criteria[NONE] = "None of these: the request does not state the new text";
    labels[NONE] = "not stated";
    book.addAs(
      id,
      "edit",
      "new text",
      {
        type: "choice",
        criteria,
        instructions:
          "If the latest request asks to change the text an existing element shows: which phrase of the request is the new text, exactly as it should appear?",
      },
      labels,
    );
    return {
      ids: [id],
      read(decisions) {
        const decision = decisions.choice(id);
        if (decision === undefined) return { kind: "unanswered", label: "new text" };
        if ("tie" in decision)
          return { kind: "tie", question: id, label: "the new text", keys: decision.tie };
        if (decision.pick === NONE) return missing;
        const text = decodeClassifierTextOption(values, decision.pick);
        return text === undefined
          ? { kind: "unanswered", label: "new text" }
          : { kind: "settled", plan: (facts, catalog) => labelPlan(facts, text, about, catalog) };
      },
    };
  },
};

function labelPlan(
  facts: HostElementFactsV1,
  text: string,
  about: EditQuestionTarget,
  catalog: HostCatalogValuesV1,
): ElementEditPlan {
  type Site = {
    readonly key: string;
    readonly criterion: string;
    readonly label: string;
    readonly property?: string;
  };
  const sites: Site[] = [
    ...(facts.content.kind === "text"
      ? [
          {
            key: "content",
            criterion: `The text written inside the element, now ${JSON.stringify(facts.content.text)}`,
            label: `its text ${JSON.stringify(facts.content.text)}`,
          },
        ]
      : []),
    ...facts.attributes.flatMap((attribute, index): Site[] =>
      attribute.value !== "string" || !showsText(facts, attribute.name, catalog)
        ? []
        : [
            {
              key: `p${index}`,
              criterion: `The property ${attribute.name}, now ${JSON.stringify(attribute.text)}`,
              label: `${attribute.name} ${JSON.stringify(attribute.text)}`,
              property: attribute.name,
            },
          ],
    ),
  ];
  const unsupported = (detail: string): ElementEditUnsupported => ({ kind: "unsupported", detail });
  const at = (site: Site): Exclude<ElementEditPlan, { readonly kind: "ask" }> => {
    const property = site.property;
    if (property === undefined)
      return {
        kind: "ready",
        line: `text: ${JSON.stringify(text)}`,
        apply: (change) =>
          change.content === undefined
            ? withElementContent(change, text)
            : unsupported("another change already sets its text"),
      };
    // A spread may supply the property after it: the value the element shows is not the literal.
    if (facts.spread)
      return unsupported(
        `the element spreads properties, so the text of ${property} it shows cannot be read from its source`,
      );
    return {
      kind: "ready",
      line: `${property}: ${JSON.stringify(text)}`,
      apply: (change) =>
        changedElementProperty(change, property) === undefined
          ? withElementProperty(change, property, { kind: "string", text })
          : unsupported(`another change already sets ${property}`),
    };
  };
  if (sites.length === 0) {
    return unsupported(
      facts.content.kind === "other"
        ? "its content is not one literal text"
        : "it has no literal text",
    );
  }
  if (sites.length === 1 && sites[0]!.property === undefined) return at(sites[0]!);
  return {
    kind: "ask",
    id: about.id("edit-label-site"),
    label: "the text to change",
    question: {
      type: "choice",
      instructions:
        "The latest request changes a text of one element (see element). Which of the element's texts does it change?",
      criteria: {
        ...Object.fromEntries(sites.map((site) => [site.key, site.criterion])),
        [NONE]: "None of these: the text the request changes is not listed",
      },
    },
    labels: {
      ...Object.fromEntries(sites.map((site) => [site.key, site.label])),
      [NONE]: "none of these",
    },
    answer(key) {
      const site = sites.find((row) => row.key === key);
      return site === undefined
        ? unsupported(
            facts.content.kind === "other"
              ? "its content is not one literal text"
              : "the text the request changes is not a literal text of the element",
          )
        : at(site);
    },
  };
}

/**
 * A color or size edit (`class-effects.ts`) as a capability's plan. The check, the line and the
 * note come from the element as it is. The write is planned again on the element as the change so
 * far leaves it, because an earlier capability may have set `class` or a variant prop this one
 * reads. A property that already has its value is not set, so an edit of an element that already
 * has what was asked adds no operation.
 */
export function classEffectPlan(
  facts: HostElementFactsV1,
  plan: (facts: HostElementFactsV1) => ClassEffectPlan,
): Exclude<ElementEditPlan, { readonly kind: "ask" }> {
  const planned = plan(facts);
  if (planned.kind === "unsupported") return planned;
  return {
    kind: "ready",
    line: planned.line,
    ...(planned.note === undefined ? {} : { note: planned.note }),
    apply(change) {
      // An earlier change that already wrote every value planned here (a setting that set the same
      // variant value) leaves nothing to write.
      const writes = Object.entries(planned.properties);
      if (
        writes.length > 0 &&
        writes.every(([name, text]) => {
          const earlier = changedElementProperty(change, name);
          return earlier?.kind === "string" && earlier.text === text;
        })
      ) {
        return change;
      }
      const now = plan(elementWithChangedProperties(facts, change));
      if (now.kind === "unsupported") return now;
      // The line and the note say what is written: a write an earlier change alters is not made under them.
      if (now.line !== planned.line || now.note !== planned.note)
        return {
          kind: "unsupported",
          detail: "another change of the same request alters what it would write",
        };
      // A property an earlier change removes is not written back.
      const removed = Object.keys(now.properties).find(
        (name) => changedElementProperty(change, name)?.kind === "removed",
      );
      if (removed !== undefined)
        return { kind: "unsupported", detail: `another change already removes ${removed}` };
      return Object.entries(now.properties).reduce(
        (next, [name, text]) =>
          elementPropertyText(facts, next, name) === text
            ? next
            : withElementProperty(next, name, { kind: "string", text }),
        change,
      );
    },
  };
}

/** One argument asked as a Choice over a fixed list of options, closed by "none of these". */
function optionArgument<Value>(
  book: QuestionBook,
  about: EditQuestionTarget,
  spec: {
    /** The single path's id; a target chosen among the candidates asks it under its own. */
    readonly id: string;
    /** The trace's name for the question, and the user's when the classifier ties: "Which did you mean for `asked`?" */
    readonly label: string;
    readonly asked: string;
    readonly instructions: string;
    readonly options: readonly ClassEditOption<Value>[];
    /** What "none of these" means here, and the missing value's detail when the classifier picks it. */
    readonly none: string;
    readonly missing: string;
  },
): {
  readonly id: string;
  read(
    decisions: ClassifierEditDecisions,
  ): { readonly value: Value } | Exclude<ElementEditArguments, { readonly kind: "settled" }>;
} {
  const id = about.id(spec.id);
  book.addAs(
    id,
    "edit",
    spec.label,
    {
      type: "choice",
      instructions: spec.instructions,
      criteria: {
        ...Object.fromEntries(spec.options.map((option) => [option.key, option.criterion])),
        [NONE]: `None of these: ${spec.none}`,
      },
    },
    {
      ...Object.fromEntries(spec.options.map((option) => [option.key, option.label])),
      [NONE]: "none of these",
    },
  );
  return {
    id,
    read(decisions) {
      const decision = decisions.choice(id);
      if (decision === undefined) return { kind: "unanswered", label: spec.label };
      if ("tie" in decision)
        return { kind: "tie", question: id, label: spec.asked, keys: decision.tie };
      if (decision.pick === NONE) return { kind: "missing", detail: spec.missing };
      const value = classEditOptionValue(spec.options, decision.pick);
      return value === undefined ? { kind: "unanswered", label: spec.label } : { value };
    },
  };
}

/** Every color a request may name: the three roles' lists as one. A theme color the picked role does not offer is the planner's refusal. */
const COLOR_HUE_OPTIONS = [
  ...new Map(
    COLOR_ROLE_OPTIONS.flatMap((role) => colorHueOptions(role.value)).map((option) => [
      option.key,
      option,
    ]),
  ).values(),
];
const IF_COLOR = "If the latest request asks to change the color of an existing element:";
const IF_SIZE =
  "If the latest request asks to make an existing element or its text bigger or smaller:";

/**
 * Set color: the background, text or border color, as a listed color and how light or
 * dark it is. The classifier answers the three before the target is known; `planColorEdit` decides the write.
 */
const setColor: ElementEditCapability = {
  id: "color",
  criterion: "Change the color of an existing element's background, text or border",
  label: "the color change",
  include: "Change the color",
  omit: "Leave the color as it is",
  ask(book, spans, about) {
    const role = optionArgument(book, about, {
      id: "edit-color-role",
      label: "color role",
      asked: "the part that changes color",
      options: COLOR_ROLE_OPTIONS,
      instructions: `${IF_COLOR} which part of the element gets the new color?`,
      none: "the request colors another part of the element, such as its shadow or its outline",
      missing:
        "the request changes a color of the element other than its background, its text or its border",
    });
    const hue = optionArgument(book, about, {
      id: "edit-color-hue",
      label: "new color",
      asked: "the new color",
      options: COLOR_HUE_OPTIONS,
      instructions: `${IF_COLOR} which color does it ask for? Choose the listed color closest to the one the request names.`,
      none: "the request names no color, or asks for something no listed color is close to, such as transparent or a gradient",
      missing: "the request names no color the classifier can set",
    });
    const shade = optionArgument(book, about, {
      id: "edit-color-shade",
      label: "color shade",
      asked: "the shade of the new color",
      options: COLOR_SHADE_OPTIONS,
      instructions: `${IF_COLOR} how light or dark is the color it asks for?`,
      none: "the request asks for something else about the color, such as more vivid or more transparent",
      missing: "the request asks for something about the color other than how light or dark it is",
    });
    // The request's own word for the color, for the built line when it is not a listed color's name.
    const words = classifierTextOptions(spans);
    const word = about.id("edit-color-word");
    if (words.length > 0) {
      const criteria: Record<string, string> = {};
      const labels: Record<string, string> = {};
      words.forEach((value, index) => {
        criteria[`s${index}`] = JSON.stringify(value);
        labels[`s${index}`] = value;
      });
      criteria[NONE] = "None of these: the request names no color";
      labels[NONE] = "not stated";
      book.addAs(
        word,
        "edit",
        "color word",
        {
          type: "choice",
          criteria,
          instructions: `${IF_COLOR} which phrase of the request names the new color, in the request's own words?`,
        },
        labels,
      );
    }
    return {
      ids: [role.id, hue.id, shade.id, ...(words.length > 0 ? [word] : [])],
      // No background, text or border (none picked or tied), and no colour or a theme colour a
      // variant is named after: a palette colour of another part ("a red outline") stays a colour.
      namesVariant(decisions, variants) {
        const part = decisions.choice(role.id);
        if (part === undefined || !("tie" in part ? part.tie.includes(NONE) : part.pick === NONE))
          return undefined;
        const color = decisions.choice(hue.id);
        if (color === undefined || "tie" in color) return undefined;
        if (color.pick === NONE) return {};
        const value = classEditOptionValue(COLOR_HUE_OPTIONS, color.pick);
        return value?.kind === "theme" && variants.has(value.name)
          ? { variant: value.name }
          : undefined;
      },
      read(decisions) {
        const part = role.read(decisions);
        if ("kind" in part) return part;
        const color = hue.read(decisions);
        if ("kind" in color) return color;
        // Black, white and a theme color have no shade: its answer is not read.
        const depth =
          color.value.kind === "palette" ? shade.read(decisions) : { value: "same" as ColorShade };
        if ("kind" in depth) return depth;
        // The phrase only words the line, so a tie takes the classifier's likeliest phrase; none leaves the line as the listed color alone.
        const named = words.length === 0 ? undefined : decisions.choice(word);
        const key =
          named === undefined
            ? undefined
            : "pick" in named
              ? named.pick
              : named.tie.find((tied) => tied !== NONE);
        const phrase =
          key === undefined || key === NONE ? undefined : decodeClassifierTextOption(words, key);
        const pick: ColorPick = {
          role: part.value,
          hue: color.value,
          shade: depth.value,
          ...(phrase === undefined ? {} : { named: phrase }),
        };
        return {
          kind: "settled",
          plan: (facts, catalog) =>
            classEffectPlan(facts, (element) => planColorEdit(element, pick, catalog)),
        };
      },
    };
  },
};

/**
 * Set size: the text or the element itself, bigger or smaller, by one to three steps.
 * `planSizeEdit` decides the write.
 */
const setSize: ElementEditCapability = {
  id: "size",
  criterion: "Make an existing element, or its text, bigger or smaller",
  label: "the size change",
  include: "Change the size",
  omit: "Leave the size as it is",
  ask(book, _spans, about) {
    const role = optionArgument(book, about, {
      id: "edit-size-role",
      label: "size role",
      asked: "the part that changes size",
      options: SIZE_ROLE_OPTIONS,
      instructions: `${IF_SIZE} what does it resize?`,
      none: "the request resizes something else, such as only the element's width or the space around it",
      missing:
        "the request resizes something other than the element's text or the element as a whole",
    });
    const direction = optionArgument(book, about, {
      id: "edit-size-direction",
      label: "size direction",
      asked: "bigger or smaller",
      options: SIZE_DIRECTION_OPTIONS,
      instructions: `${IF_SIZE} which way?`,
      none: "the request names an exact size instead, or does not say bigger or smaller",
      missing:
        "the request does not ask for bigger or smaller, and the classifier changes a size only by steps",
    });
    const amount = optionArgument(book, about, {
      id: "edit-size-amount",
      label: "size amount",
      asked: "how much bigger or smaller",
      options: SIZE_AMOUNT_OPTIONS,
      instructions: `${IF_SIZE} by how much?`,
      none: "the request names an exact amount, such as 24 pixels or twice as big",
      missing: "the request names an exact amount, and the classifier changes a size only by steps",
    });
    return {
      ids: [role.id, direction.id, amount.id],
      read(decisions) {
        const part = role.read(decisions);
        if ("kind" in part) return part;
        const way = direction.read(decisions);
        if ("kind" in way) return way;
        const steps = amount.read(decisions);
        if ("kind" in steps) return steps;
        const pick = { role: part.value, direction: way.value, steps: steps.value };
        return { kind: "settled", plan: (facts, catalog) => sizePlan(facts, pick, about, catalog) };
      },
    };
  },
};

/**
 * The size edit on one element. The role was answered before the target was known: when the classifier said
 * the element itself and this element has no size option, while its text can be stepped the same
 * way, the classifier is asked once, with the element in view, whether the request means its text. The host
 * picks neither; "none of these" ends with the reason the element's own size is unsupported.
 */
function sizePlan(
  facts: HostElementFactsV1,
  pick: SizePick,
  about: EditQuestionTarget,
  catalog: HostCatalogValuesV1,
): ElementEditPlan {
  const own = planSizeEdit(facts, pick, catalog);
  const text: SizePick = { ...pick, role: "text" };
  if (
    pick.role !== "element" ||
    own.kind !== "unsupported" ||
    own.absent !== true ||
    planSizeEdit(facts, text, catalog).kind !== "ready"
  ) {
    return classEffectPlan(facts, (element) => planSizeEdit(element, pick, catalog));
  }
  return {
    kind: "ask",
    id: about.id("edit-size-part"),
    label: "the part that changes size",
    question: {
      type: "choice",
      instructions:
        "The latest request makes one element bigger or smaller (see element). The element has no size setting of its own; " +
        "the size of its text can be changed. Does the request mean the size of its text?",
      criteria: {
        text: "The text: the request means how big the element's letters are",
        [NONE]:
          "None of these: the request means something else, such as the element's width, its height or the space around it",
      },
    },
    labels: { text: "its text", [NONE]: "none of these" },
    answer: (key) =>
      key === "text"
        ? classEffectPlan(facts, (element) => planSizeEdit(element, text, catalog))
        : { kind: "unsupported", detail: own.detail },
  };
}

/**
 * Remove: `jsx.remove` on the element. It
 * takes no argument. The element must be content of a JSX element or fragment, and not the item a
 * loop renders for each item of its data; an element inside an item asks "all"
 * as every repeated element does. What the operation itself refuses (comment loss, joined text)
 * is the check's refusal.
 */
const remove: ElementEditCapability = {
  id: "remove",
  criterion:
    "Remove an existing element from the code, with everything written inside it (hiding it keeps it in the code; moving it keeps it elsewhere)",
  label: "the removal",
  include: "Remove it",
  omit: "Keep it",
  structural: { verb: "remove", does: "removes", done: "a removed" },
  ask: () => ({ ids: [], read: () => ({ kind: "settled", plan: removePlan }) }),
};

function removePlan(facts: HostElementFactsV1): ElementEditPlan {
  // An item root is its callback's result, so its holder is `other` too: the item's reason is said.
  if (facts.repeating?.itemRoot === true)
    return {
      kind: "unsupported",
      detail:
        "it is what a list renders for each of its items; removing one is a change to the list's data",
    };
  if (facts.holder.kind === "other")
    return {
      kind: "unsupported",
      detail:
        "it is not directly among an element's children: it is what a component returns, " +
        "or it sits inside an expression (a condition, a branch, a callback's result or an attribute's value), so removing it changes that code",
    };
  return {
    kind: "structural",
    line: "remove the element and everything written inside it",
    done: "removed",
    operation: { kind: "jsx.remove", target: facts.element },
  };
}

/**
 * A hide or show edit (`class-effects.ts`) as a capability's plan, composed as `classEffectPlan`
 * composes a class: the write is planned again on the element as the change so far leaves it. A
 * property other than `class` that an earlier change writes is not written again.
 */
export function visibilityEffectPlan(
  facts: HostElementFactsV1,
  plan: (facts: HostElementFactsV1) => VisibilityPlan,
): Exclude<ElementEditPlan, { readonly kind: "ask" }> {
  const planned = plan(facts);
  if (planned.kind === "unsupported") return planned;
  return {
    kind: "ready",
    line: planned.line,
    apply(change) {
      const taken = Object.keys(planned.properties).find(
        (name) => name !== "class" && changedElementProperty(change, name) !== undefined,
      );
      if (taken !== undefined)
        return { kind: "unsupported", detail: `another change already sets ${taken}` };
      const now = plan(elementWithChangedProperties(facts, change));
      if (now.kind === "unsupported") return now;
      if (now.line !== planned.line)
        return {
          kind: "unsupported",
          detail: "another change of the same request alters what it would write",
        };
      const removed = Object.keys(now.properties).find(
        (name) => changedElementProperty(change, name)?.kind === "removed",
      );
      if (removed !== undefined)
        return { kind: "unsupported", detail: `another change already removes ${removed}` };
      return Object.entries(now.properties).reduce(
        (next, [name, value]) => withElementProperty(next, name, value),
        change,
      );
    },
  };
}

type Visibility = "hide" | "show";
const VISIBILITY_OPTIONS: readonly ClassEditOption<Visibility>[] = Object.freeze([
  {
    key: "hide",
    criterion: "Hide: the page no longer shows the element, which stays in the code",
    label: "hide",
    value: "hide",
  },
  {
    key: "show",
    criterion: "Show: the page shows again an element that is hidden now",
    label: "show",
    value: "show",
  },
]);

/**
 * Hide and show: one capability, so a request is
 * read as one of the two and never as both. `planHideEdit` and `planShowEdit` decide the write.
 */
const visibility: ElementEditCapability = {
  id: "visibility",
  criterion:
    "Hide an existing element so the page no longer shows it while it stays in the code, or show again an element that is hidden",
  label: "hiding or showing",
  include: "Hide or show it",
  omit: "Leave it as shown or hidden as it is",
  ask(book, _spans, about) {
    const way = optionArgument(book, about, {
      id: "edit-visibility-way",
      label: "hide or show",
      asked: "hide or show",
      options: VISIBILITY_OPTIONS,
      instructions:
        "If the latest request asks to hide an existing element or to show one that is hidden: which of the two?",
      none: "the request asks for something else, such as hiding it only on small screens or only until a condition holds",
      missing: "the request asks to hide or show the element in a way other than always",
    });
    return {
      ids: [way.id],
      read(decisions) {
        const picked = way.read(decisions);
        if ("kind" in picked) return picked;
        return {
          kind: "settled",
          plan: (facts, catalog) =>
            visibilityEffectPlan(facts, (element) =>
              picked.value === "hide"
                ? planHideEdit(element, catalog)
                : planShowEdit(element, catalog),
            ),
        };
      },
    };
  },
};

/**
 * The boolean attributes of HTML elements a request may set, and the tags each
 * applies to; `autofocus` applies to every element. `hidden` is hide's, and `type="hidden"`
 * is never offered.
 */
const INTRINSIC_BOOLEAN_ATTRIBUTES: Readonly<Record<string, readonly string[] | "any">> = {
  disabled: ["button", "fieldset", "input", "optgroup", "option", "select", "textarea"],
  required: ["input", "select", "textarea"],
  readonly: ["input", "textarea"],
  checked: ["input"],
  multiple: ["input", "select"],
  autofocus: "any",
};
/** Each catalog component's props of a kind the checker knows, by component name. */
let catalogPropKinds:
  | ReadonlyMap<
      string,
      ReadonlyMap<
        string,
        { readonly kind: "boolean" | "number" | "enum"; readonly values?: readonly string[] }
      >
    >
  | undefined;
function catalogProps(component: string) {
  catalogPropKinds ??= new Map(
    solidCatalogCanonicalKnowledge.api.exports.map((row) => [
      row.exportName,
      new Map(
        (row.props ?? []).flatMap((prop) =>
          prop.kind === "other"
            ? []
            : [
                [
                  prop.name,
                  {
                    kind: prop.kind,
                    ...(prop.values === undefined ? {} : { values: prop.values }),
                  },
                ] as const,
              ],
        ),
      ),
    ]),
  );
  return catalogPropKinds.get(component);
}

/** A literal value a setting takes: a number, true or false, or one of an enumerated prop's strings. */
type SettingValue =
  | { readonly kind: "number"; readonly number: number }
  | { readonly kind: "boolean"; readonly boolean: boolean }
  | { readonly kind: "string"; readonly text: string };
const settingText = (value: SettingValue): string =>
  value.kind === "number"
    ? String(value.number)
    : value.kind === "boolean"
      ? String(value.boolean)
      : JSON.stringify(value.text);
const IF_SETTING =
  "If the latest request asks to set a number, an on or off setting, or one of a fixed list of options on an existing element:";

/**
 * Set a setting: a number, boolean or
 * enumerated prop on a use. The number is one of the request's, asked before the target is known;
 * the setting and its value are a Choice about the element, and each setting picked asks once
 * more over the settings not picked (`settingPlan`).
 */
const setSetting: ElementEditCapability = {
  id: "prop",
  criterion:
    "Set a number, an on or off setting, or one of a fixed list of options on an existing element, such as how many rows it shows, " +
    "whether it is disabled or required, or a button's variant",
  label: "the setting change",
  include: "Change the setting",
  omit: "Leave its settings as they are",
  ask(book, spans, about) {
    const { numbers } = spans;
    const id = about.id("edit-prop-number");
    if (numbers.length > 0) {
      book.addAs(
        id,
        "edit",
        "new number",
        {
          type: "choice",
          instructions: `${IF_SETTING} which number of the request is the new value, if the request states one?`,
          criteria: {
            ...Object.fromEntries(numbers.map((number, index) => [`n${index}`, String(number)])),
            [NONE]: "None of these: the request states no number as the new value",
          },
        },
        {
          ...Object.fromEntries(numbers.map((number, index) => [`n${index}`, String(number)])),
          [NONE]: "not stated",
        },
      );
    }
    return {
      ids: numbers.length > 0 ? [id] : [],
      read(decisions) {
        if (numbers.length === 0)
          return { kind: "settled", plan: (facts) => settingPlan(facts, undefined, about, spans) };
        const decision = decisions.choice(id);
        if (decision === undefined) return { kind: "unanswered", label: "new number" };
        if ("tie" in decision)
          return { kind: "tie", question: id, label: "the new number", keys: decision.tie };
        const number =
          decision.pick === NONE ? undefined : decodeClassifierTextOption(numbers, decision.pick);
        if (decision.pick !== NONE && number === undefined)
          return { kind: "unanswered", label: "new number" };
        return { kind: "settled", plan: (facts) => settingPlan(facts, number, about, spans) };
      },
    };
  },
};

/** The words a request may name a listed size by besides the value itself. */
const VALUE_WORDS: Readonly<Record<string, readonly string[]>> = {
  sm: ["small"],
  md: ["medium"],
  lg: ["large"],
};

/**
 * Whether one of the request's words (`words`, lowercased) names a setting or its value: the name
 * or each word of a camelCase name, the value itself or its word (`large` for `lg`), each matched
 * whole or as a prefix of five letters or more ("disable" names `disabled`).
 */
function settingNamed(
  option: { readonly setting: { readonly name: string }; readonly value: SettingValue },
  words: readonly string[],
): boolean {
  const said = (wanted: string): boolean =>
    words.some(
      (word) =>
        word === wanted ||
        (Math.min(word.length, wanted.length) >= 5 &&
          (word.startsWith(wanted) || wanted.startsWith(word))),
    );
  const name = option.setting.name;
  const parts = name.split(/(?=[A-Z])/u).map((part) => part.toLowerCase());
  if (said(name.toLowerCase()) || (parts.length > 1 && parts.every(said))) return true;
  const value = option.value;
  if (value.kind === "boolean") return false;
  const text = value.kind === "number" ? String(value.number) : value.text.toLowerCase();
  return said(text) || (VALUE_WORDS[text] ?? []).some(said);
}

/**
 * The settings of an element: its literal number and boolean props, a catalog component's
 * props the checker types as boolean, number or enumerated, and an HTML element's boolean
 * attributes from the table. A prop written with another kind than its declared one is listed and
 * refused when picked, as is one a spread follows. Project components offer their
 * literal props only. Each setting is listed with its new values: the request's number, true and
 * false, or every enumerated value.
 */
function settingPlan(
  facts: HostElementFactsV1,
  number: number | undefined,
  about: EditQuestionTarget,
  spans: ClassifierSpanPool,
): ElementEditPlan {
  type Setting = {
    readonly name: string;
    readonly kind: "number" | "boolean" | "enum";
    readonly values?: readonly string[];
  };
  const { tag } = facts;
  const declared = new Map<string, Setting>();
  if (tag.kind === "catalog") {
    for (const [name, prop] of catalogProps(tag.component) ?? []) {
      declared.set(name, {
        name,
        kind: prop.kind,
        ...(prop.values === undefined
          ? {}
          : {
              values:
                name === "type" ? prop.values.filter((value) => value !== "hidden") : prop.values,
            }),
      });
    }
  }
  if (tag.kind === "intrinsic") {
    for (const [name, tags] of Object.entries(INTRINSIC_BOOLEAN_ATTRIBUTES))
      if (tags === "any" || tags.includes(tag.tag)) declared.set(name, { name, kind: "boolean" });
  }
  const written = (name: string) => facts.attributes.find((attribute) => attribute.name === name);
  // A controlled prop with an uncontrolled `default<Name>` beside it: the controlled one, written
  // without a handler that updates it, keeps the control from changing. It is offered only where
  // the use already writes it; otherwise its default is.
  for (const name of [...declared.keys()]) {
    const initial = `default${name[0]!.toUpperCase()}${name.slice(1)}`;
    if (declared.has(initial)) declared.delete(written(name) === undefined ? name : initial);
  }
  const settings = [
    ...declared.values(),
    ...facts.attributes.flatMap((attribute): Setting[] =>
      !declared.has(attribute.name) &&
      (attribute.value === "number" || attribute.value === "boolean")
        ? [{ name: attribute.name, kind: attribute.value }]
        : [],
    ),
  ].filter((setting) => setting.name !== "hidden");
  type Option = { readonly key: string; readonly setting: Setting; readonly value: SettingValue };
  const options = settings
    .flatMap((setting): Omit<Option, "key">[] =>
      setting.kind === "number"
        ? number === undefined
          ? []
          : [{ setting, value: { kind: "number", number } }]
        : setting.kind === "boolean"
          ? [true, false].map((boolean) => ({ setting, value: { kind: "boolean", boolean } }))
          : (setting.values ?? []).map((text) => ({ setting, value: { kind: "string", text } })),
    )
    .map((option, index): Option => ({ ...option, key: `o${index}` }));
  const unsupported = (detail: string): ElementEditUnsupported => ({ kind: "unsupported", detail });
  if (options.length === 0) {
    return unsupported(
      settings.length > 0
        ? "the request states no number for its settings"
        : "it has no number, on or off, or listed-option setting the classifier can set",
    );
  }
  const now = (name: string): string => {
    const own = written(name);
    return own === undefined
      ? "not set"
      : own.value === "string"
        ? JSON.stringify(own.text)
        : own.value === "number"
          ? String(own.number)
          : own.value === "boolean"
            ? String(own.boolean)
            : "computed";
  };
  const WRITTEN_AS = { string: "a text", number: "a number", boolean: "true or false" } as const;
  const DECLARED_AS = { enum: "a text", number: "a number", boolean: "true or false" } as const;
  const at = ({
    setting: { name, kind },
    value,
  }: Option): Exclude<ElementEditPlan, { readonly kind: "ask" }> => {
    const own = written(name);
    if (own?.spreadAfter === true)
      return unsupported(`a spread after its ${name} may supply another value`);
    if (own?.value === "expression")
      return unsupported(
        `its ${name} is computed, so the classifier does not replace it with a fixed value`,
      );
    if (own !== undefined && WRITTEN_AS[own.value] !== DECLARED_AS[kind]) {
      return unsupported(
        `its ${name} is written as ${WRITTEN_AS[own.value]}, and the classifier writes ${name} only as ${DECLARED_AS[kind]}, the kind it takes`,
      );
    }
    /** Whether a value written before, by the source or an earlier change, is the one to write. */
    const same = (other: ElementPropertyChange | undefined): boolean =>
      other === undefined || other.kind === "removed"
        ? false
        : other.kind === "flag"
          ? value.kind === "boolean" && value.boolean
          : other.kind === value.kind && settingText(other) === settingText(value);
    // An HTML element's boolean attribute is off when it is absent: false removes it, and an absent one is already off.
    const off = tag.kind === "intrinsic" && value.kind === "boolean" && !value.boolean;
    const has =
      own === undefined
        ? off
        : same(
            own.value === "string"
              ? { kind: "string", text: own.text }
              : own.value === "number"
                ? { kind: "number", number: own.number }
                : { kind: "boolean", boolean: own.boolean },
          );
    const write: ElementPropertyChange = off ? { kind: "removed" } : value;
    return {
      kind: "ready",
      line: `${name}: ${settingText(value)}${has ? " (it already has it)" : ""}`,
      apply(change) {
        const earlier = changedElementProperty(change, name);
        if (earlier !== undefined)
          return same(earlier) || (off && earlier.kind === "removed")
            ? change
            : unsupported(`another change already sets ${name}`);
        return has ? change : withElementProperty(change, name, write);
      },
    };
  };
  // The first question asks which setting the request sets. Each setting picked, kept or dropped,
  // leads to one more question over the settings not picked yet: whether the request also sets
  // one of them, one not listed (as the first question's "none of these"), or nothing else. Its
  // instruction names only the settings kept: a dropped one said as set would prime the answer.
  const question = (
    picked: readonly { readonly option: Option; readonly kept: boolean }[],
  ): ElementEditAsk => {
    const listed = options.filter((option) =>
      picked.every((row) => row.option.setting.name !== option.setting.name),
    );
    const sets = picked
      .filter((row) => row.kept)
      .map(({ option }) => `${option.setting.name} = ${settingText(option.value)}`)
      .join(" and ");
    return {
      kind: "ask",
      id: about.id(
        picked.length === 0 ? "edit-prop-value" : `edit-prop-value-${picked.length + 1}`,
      ),
      label: picked.length === 0 ? "the setting and its value" : "another setting and its value",
      question: {
        type: "choice",
        instructions:
          picked.length === 0
            ? "The latest request sets a value of one element (see element). Which of the element's settings does it set, and to what?"
            : sets === ""
              ? "The latest request may set a value of one element (see element). Does it set one of these settings of the element, and to what?"
              : `The latest request sets ${sets} on one element (see element). Does it also set another of the element's settings, and to what?`,
        criteria: {
          ...Object.fromEntries(
            listed.map((option) => [
              option.key,
              `${option.setting.name} = ${settingText(option.value)} (now ${now(option.setting.name)})`,
            ]),
          ),
          [NONE]:
            picked.length === 0
              ? "None of these: the setting or the value the request asks for is not listed"
              : "None of these: the request also sets a setting or a value that is not listed",
          ...(picked.length === 0
            ? {}
            : { [NOTHING_ELSE]: "Nothing else: the request sets no other setting of the element" }),
        },
      },
      labels: {
        ...Object.fromEntries(
          listed.map((option) => [
            option.key,
            `${option.setting.name} ${settingText(option.value)}`,
          ]),
        ),
        [NONE]: "none of these",
        ...(picked.length === 0 ? {} : { [NOTHING_ELSE]: "nothing else" }),
      },
      answer(key) {
        const option = listed.find((row) => row.key === key);
        return option === undefined
          ? unsupported(
              "the setting or the value the request asks for is not one classifier can set on the element",
            )
          : at(option);
      },
      setting(key) {
        const option = listed.find((row) => row.key === key);
        return option === undefined
          ? undefined
          : {
              name: option.setting.name,
              ...(option.value.kind === "string" ? { value: option.value.text } : {}),
            };
      },
      // Beside a colour, size or visibility change of the element, a setting answered "none of
      // these" only repeats that change, and so does a variant beside a colour or a size beside a
      // size whose value no request word names: it is dropped. Beside any other change, or alone,
      // "none of these" names a setting the question did not list and ends the request as
      // `answer` does, on a later question once the user confirms it; a value the request names ("large", "destructive") is asked for itself.
      // "Nothing else" adds nothing.
      redundant(key, others) {
        if (key === NOTHING_ELSE) return true;
        if (key === NONE)
          return others.has("color") || others.has("size") || others.has("visibility");
        const option = listed.find((row) => row.key === key);
        const name = option?.setting.name;
        if (
          !((name === "variant" && others.has("color")) || (name === "size" && others.has("size")))
        )
          return false;
        const value = option?.value.kind === "string" ? option.value.text.toLowerCase() : undefined;
        const said = new Set(spans.words);
        return (
          value === undefined ||
          !(said.has(value) || (VALUE_WORDS[value] ?? []).some((word) => said.has(word)))
        );
      },
      // On a later question the user confirms a setting that no request word names, by its name
      // or its value (a confident pick of a setting the request does not mention would save a
      // change nobody asked for), and a "none of these" not dropped, which would end a request
      // whose first setting was read: either is asked between it and "nothing else".
      ...(picked.length === 0
        ? {}
        : {
            confirm(key: string) {
              if (key === NONE) return [NONE, NOTHING_ELSE];
              const option = listed.find((row) => row.key === key);
              return option === undefined || settingNamed(option, spans.words)
                ? undefined
                : [key, NOTHING_ELSE];
            },
          }),
      // A setting the element takes, kept or dropped, leads to the question over the settings not
      // picked yet; "none of these", "nothing else" and a setting the element refuses end the
      // questions.
      next(key, dropped) {
        const option = listed.find((row) => row.key === key);
        if (option === undefined || at(option).kind === "unsupported") return undefined;
        return listed.some((row) => row.setting.name !== option.setting.name)
          ? question([...picked, { option, kept: !dropped }])
          : undefined;
      },
    };
  };
  return question([]);
}

/**
 * Move: `jsx.move` of the element,
 * among its parent's children or into another element. It takes no argument before the target is
 * known. The source rules are remove's: content of a JSX element or fragment, and not a loop's
 * item. Where it goes is asked once the element is read (`move`).
 */
const move: ElementEditCapability = {
  id: "move",
  criterion:
    "Move an existing element to another place, before or after the elements beside it or into another element, with everything written inside it " +
    "(removing it deletes it from the code)",
  label: "the move",
  include: "Move it",
  omit: "Leave it where it is",
  structural: { verb: "move", does: "moves", done: "a moved" },
  ask: () => ({ ids: [], read: () => ({ kind: "settled", plan: movePlan }) }),
};

function movePlan(facts: HostElementFactsV1): ElementEditPlan {
  if (facts.repeating?.itemRoot === true)
    return {
      kind: "unsupported",
      detail:
        "it is what a list renders for each of its items; moving one is a change to the list's data",
    };
  if (facts.holder.kind === "other")
    return {
      kind: "unsupported",
      detail:
        "it is not directly among an element's children: it is what a component returns, " +
        "or it sits inside an expression (a condition, a branch, a callback's result or an attribute's value), so moving it changes that code",
    };
  return { kind: "move" };
}

/**
 * One place among a container's children a move can put the element: `first`, `last`, or before
 * (`b<i>`) or after (`a<i>`) the child at index `i` of the container's element children. `where`
 * says it in a line and a summary; `criterion` is the classifier's option.
 */
export interface MovePosition {
  readonly key: string;
  readonly criterion: string;
  readonly where: string;
  readonly placement: SourceTargetJsxPlacementV1;
}

/**
 * The positions among `children` (the container's element children, each with how the user reads
 * it; the moved element is left out): its start, its end, and before and after each child. The
 * container is the user's `container`, or the element the move goes into when undefined.
 */
export function movePositions(
  children: readonly {
    readonly index: number;
    readonly handle: Extract<SourceTargetJsxPlacementV1, { readonly sibling: unknown }>["sibling"];
    readonly named: string;
  }[],
  container?: string,
): readonly MovePosition[] {
  const to = container === undefined ? "" : "to ";
  return [
    {
      key: "first",
      criterion: `At the start: before everything else in ${container ?? "it"}`,
      where: container === undefined ? "at its start" : `to the start of ${container}`,
      placement: { kind: "first" },
    },
    {
      key: "last",
      criterion: `At the end: after everything else in ${container ?? "it"}`,
      where: container === undefined ? "at its end" : `to the end of ${container}`,
      placement: { kind: "last" },
    },
    ...children.flatMap(({ index, handle, named }): MovePosition[] => [
      {
        key: `b${index}`,
        criterion: `Right before ${named}`,
        where: `${to}right before ${named}`,
        placement: { kind: "before", sibling: handle },
      },
      {
        key: `a${index}`,
        criterion: `Right after ${named}`,
        where: `${to}right after ${named}`,
        placement: { kind: "after", sibling: handle },
      },
    ]),
  ];
}

/** What decides the element a use of a catalog component becomes: a spread, or an `as` or `component` attribute, may change it. */
type CatalogUse = Pick<HostElementFactsV1, "attributes" | "spread">;

/**
 * The element a use of `tag` becomes (`root`), or the element its children land in (`children`):
 * the catalog table's tag, unless it is polymorphic and the use (`use`, unread when absent) may
 * change it. Unknown for a project component, an unread catalog one or an unknown tag.
 */
function placedTag(
  tag: HostElementTagV1,
  role: "root" | "children",
  catalog: HostCatalogValuesV1,
  use?: CatalogUse,
): string | undefined {
  if (tag.kind === "intrinsic") return tag.tag;
  if (tag.kind !== "catalog") return undefined;
  const roots = catalog.componentRoots[tag.component];
  const polymorphic = role === "root" ? roots?.rootPolymorphic : roots?.childrenPolymorphic;
  if (
    polymorphic === true &&
    (use === undefined ||
      use.spread ||
      use.attributes.some((row) => row.name === "as" || row.name === "component"))
  )
    return undefined;
  return role === "root" ? roots?.rootTag : roots?.childrenTag;
}

/**
 * Why no element can move into one whose tag is `tag`, or undefined when it can:
 * an intrinsic element that holds elements, or a catalog component that shows its children once in
 * an element that holds them. `use`: the use's attributes, which decide a polymorphic catalog
 * component's element; unread, such a component is not refused here. A project component is not a destination.
 */
export function moveIntoTag(
  tag: HostElementTagV1,
  catalog: HostCatalogValuesV1,
  use?: CatalogUse,
): string | undefined {
  switch (tag.kind) {
    case "intrinsic":
      return intrinsicHoldsContent(tag.tag) ? undefined : `a <${tag.tag}> cannot hold elements`;
    case "catalog": {
      if (!catalog.componentsRenderingChildrenOnce.includes(tag.component))
        return `${tag.component} is a catalog component that does not show what is written inside it exactly once`;
      const children = placedTag(tag, "children", catalog, use);
      return children === undefined || intrinsicHoldsContent(children)
        ? undefined
        : `${tag.component} shows what is written inside it in a <${children}>, which cannot hold elements`;
    }
    case "project":
      return `${tag.tag} is a component of this project, and the classifier does not move an element into a component`;
    case "unknown":
      return `the classifier does not know where ${tag.tag} shows what is written inside it`;
  }
}

/**
 * Why the element `facts` cannot move into the element `into`, or undefined: `into`
 * inside a template instance or in a module the target cannot write, inside the element itself,
 * not a destination (`moveIntoTag`), shown a different number of times, or a
 * nesting the HTML content model refuses. `named` is how the user reads `into`; `around`: the tags
 * of the elements around `into`, innermost first (undefined for one that is not intrinsic), and of
 * the intrinsic elements inside the moved one.
 *
 * The two must share their nearest repeating construct, and either both render
 * once, or both sit in one module-level statement with the same render scope. Render scopes of
 * different definitions (a component used twice, one a loop renders) do not compare, so the move
 * would change how many times the element is shown.
 *
 * Content model: the parent is the tag `into`'s children land in, checked against the tag the
 * moved element becomes; a moved element of unknown tag (a project component, a polymorphic
 * catalog one) is still refused by a parent that holds only certain children.
 */
export function moveIntoUnsupported(
  facts: HostElementFactsV1,
  into: HostElementFactsV1,
  named: string,
  around: {
    readonly ancestors: readonly (string | undefined)[];
    readonly inside: readonly string[];
  },
  catalog: HostCatalogValuesV1,
): string | undefined {
  if (into.instance !== undefined)
    return `${named} is inside template instance ${into.instance}, which the classifier changes only through its slots`;
  if (!into.writable) return `this target cannot write ${into.element.path}, which holds ${named}`;
  const own = facts.element;
  if (
    into.element.path === own.path &&
    own.occurrence.every((step, at) => into.element.occurrence[at] === step)
  )
    return `${named} is inside the element itself`;
  const tag = moveIntoTag(into.tag, catalog, into);
  if (tag !== undefined) return `it cannot go into ${named}: ${tag}`;
  const shown = "so moving it would change how many times it is shown";
  const construct = (scope: HostElementFactsV1): string =>
    scope.repeating === undefined
      ? ""
      : JSON.stringify([scope.repeating.construct.path, scope.repeating.construct.occurrence]);
  if (construct(facts) !== construct(into)) {
    return `${
      facts.repeating === undefined
        ? `${named} is shown once for each item of a list and the element is not`
        : into.repeating === undefined
          ? `the element is shown once for each item of a list and ${named} is not`
          : `the element and ${named} are shown for the items of different lists`
    }, ${shown}`;
  }
  const once = facts.renderScope.scope === "once" && into.renderScope.scope === "once";
  const together =
    into.element.path === own.path &&
    into.element.occurrence[0] === own.occurrence[0] &&
    JSON.stringify(facts.renderScope) === JSON.stringify(into.renderScope);
  if (!once && !together)
    return `the element and ${named} may be shown a different number of times, ${shown}`;
  const child = placedTag(facts.tag, "root", catalog, facts);
  const holder = placedTag(into.tag, "children", catalog, into);
  const refusal = (
    verdict: ReturnType<typeof intrinsicContentModel>,
    more = "",
  ): string | undefined =>
    verdict.kind === "refused"
      ? `HTML does not allow it there: ${verdict.reason}${more}`
      : undefined;
  if (holder !== undefined) {
    const placed =
      child !== undefined
        ? refusal(intrinsicContentModel(holder, child, around.ancestors[0]))
        : refusal(
            intrinsicParentModel(holder),
            ", and the classifier cannot tell which element this one becomes",
          );
    if (placed !== undefined) return placed;
  }
  const outer = around.ancestors.filter((ancestor): ancestor is string => ancestor !== undefined);
  for (const ancestor of outer) {
    const placed =
      child === undefined ? undefined : refusal(intrinsicDescendantModel(ancestor, child));
    if (placed !== undefined) return placed;
  }
  for (const inner of around.inside) {
    for (const ancestor of [...(holder === undefined ? [] : [holder]), ...outer]) {
      const placed = refusal(intrinsicDescendantModel(ancestor, inner));
      if (placed !== undefined) return placed;
    }
  }
  return undefined;
}

/** What a move into another parent says about state; a reorder says nothing. */
export const MOVE_STARTS_FRESH =
  "It is rebuilt in its new place, so state it holds itself, such as an open menu, starts fresh.";

/** What a move to another module did with the declarations it reads, for the review and the summary; undefined for none. */
export function movedDeclarationsNote(
  declarations: readonly NfMovedDeclarationV1[],
): string | undefined {
  const list = (names: readonly string[]): string =>
    names.length === 1 ? names[0]! : `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
  const said = (["moved", "exported"] as const).flatMap((change) => {
    const rows = declarations.filter((row) => row.change === change);
    const at = new Map<string, NfMovedDeclarationV1[]>();
    for (const row of rows)
      at.set(`${row.from}\0${row.to}`, [...(at.get(`${row.from}\0${row.to}`) ?? []), row]);
    return [...at.values()].map((same) => {
      const { from, to } = same[0]!;
      const names = list(same.map((row) => row.name));
      return change === "moved"
        ? `${names} ${same.length === 1 ? "moves" : "move"} with it from ${from} to ${to}, since nothing else reads ${same.length === 1 ? "it" : "them"}.`
        : `${from} now exports ${names}, and ${to} imports ${same.length === 1 ? "it" : "them"}.`;
    });
  });
  return said.length === 0 ? undefined : said.join(" ");
}

/**
 * Every capability, in the order their contributions fold into the element's change. A setting
 * folds before color, size, hide and show, which plan on the variant props it may set.
 */
export const ELEMENT_EDIT_CAPABILITIES: readonly ElementEditCapability[] = Object.freeze([
  setLabel,
  setSetting,
  setColor,
  setSize,
  visibility,
  remove,
  move,
]);
