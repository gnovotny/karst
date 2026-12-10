// A new generic collection and its page.
//
// The `Collection` preset takes a name and a `fields` object, which no slot question can build, so
// its construction carries no slots. When the classifier chooses it, the controller asks:
//
// - the classifier (one question set, split by the request limits): which request phrase names what the
//   collection stores, per phrase whether it is a field and its kind, per pool field whether it is typical
//   for the request, the page, and the list page's presentation and order. Phrases are normalized by
//   `collectionKeyV1` ("due date" → `dueDate`).
// - The user, the fields form: the collection's name and its field rows (name, kind, and a list of
//   values for a list field), prefilled with what the classifier read; a request that names no fields
//   opens with `title` and the typical pool fields. When the preset has a title slot, each
//   row also has a "record title" switch: at most one scalar field titles the collection's records
//  .
// - the classifier again once the fields are final (the layout): the list page's title and detail fields; a
//   collection title the user chose is the list page's title field, so the classifier is asked only the
//   detail then. It runs before the pages form even when the page becomes a record page or none,
//   because it prefills the form.
// - The user, the pages form: the page, the list page's presentation, order, title and detail.
//
// Then one review lists the collection and its page; approving it saves the collection and its
// pages as one create set. When the classifier's guesses are right that is three
// answers. Each form's answer is checked by `answerCollectionStepV1` from the saved plan alone:
// the host returns its issues to the form, and only a valid answer resumes the classifier. This module holds
// the plan, its forms and their check; the controller sends, records and saves.
//
// A blueprint that creates its collection asks the same
// fields form, led by its description; it builds its own pages, so its pages form asks its field
// parameters (`titleField`) over the fields instead, and is skipped with the layout when it has
// none, and alone when the layout settled them all. Its fields form has no title switch: CRUD's `titleField` is its collection's title.
// Its other parameters were decided with its round-1 slots. The plan fills its `collection` and
// `fields` parameters, and the save is one blueprint create in one create set.
import {
  HELM_IDENTIFIER_MAX_CHARS,
  HELM_CLASSIFIER_MAX_OPTIONS,
  CLASSIFIER_FORM_MAX_NODES,
  type JsonValue,
} from "@karst/chat/protocol";
import type {
  SourceTargetBlueprintFillRequestV1,
  SourceTargetTemplateFillRequestV1,
  SourceTargetTemplateSetEntryV1,
  TemplateLiteralJsonV1,
} from "@karst/authoring-surface/source-target-contract";
import type { NfCollectionFieldV1 } from "@karst/nf-transform/nf-operations";

import {
  COLLECTION_MODULE_DIRECTORY_V1,
  collectionRoutePathV1,
  generatedModulePathV1,
} from "@karst/authoring-surface/generated-paths";
import type { ClassifierCatalogPort, ClassifierConstruction } from "./construction-pool.js";
import { formNode, type ClassifierInputFormV1 } from "./forms.js";
import type { Decision, QuestionBook } from "./rounds.js";
import { classifierMessageWords, type ClassifierSpanPool } from "./spans.js";

/** A collection key or field name: camelCase, as `Collection` admits it. */
const KEY = /^[a-z][A-Za-z0-9]*$/u;

/**
 * A phrase as a camelCase identifier: split on non-alphanumerics, each word lowercased, every word
 * after the first capitalized ("my notes" → `myNotes`, "URL list" → `urlList`). A text that already
 * is a key is kept ("myNotes"). Undefined when the result is not `^[a-z][A-Za-z0-9]*$` (empty, or
 * starting with a digit).
 */
export function collectionKeyV1(text: string): string | undefined {
  const trimmed = text.trim();
  if (KEY.test(trimmed)) return trimmed;
  const words = text
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")
    .map((word) => word.toLowerCase());
  const key = words
    .map((word, index) => (index === 0 ? word : word[0]!.toUpperCase() + word.slice(1)))
    .join("");
  return KEY.test(key) ? key : undefined;
}

/** A field name: a collection key that is not the reserved `id`. */
export function collectionFieldKeyV1(text: string): string | undefined {
  const key = collectionKeyV1(text);
  return key === "id" ? undefined : key;
}

/** The request's numbers and dates as typed: a default's options beside the phrases. */
export function collectionDefaultValuesV1(pool: ClassifierSpanPool): readonly string[] {
  return [
    ...pool.dates,
    ...pool.spans.filter((span) => /^[+-]?(?:\d[\d,]*(?:\.\d+)?|\.\d+)$/u.test(span)),
  ];
}

/** Phrases the classifier reads as name and field candidates: up to three words, at most this many keys. */
const COLLECTION_PHRASES_MAX = 32;
const PHRASE_WORDS = 3;

/**
 * Distinct normalized request phrases of up to three words (the shortest first, as the span pool
 * keeps them), ordered by where they first occur in `message` so that fields keep the request's order.
 */
export function collectionPhrasesV1(
  spans: readonly string[],
  message: string,
  max = COLLECTION_PHRASES_MAX,
): readonly { readonly key: string; readonly phrase: string }[] {
  const out: { key: string; phrase: string }[] = [];
  const seen = new Set<string>();
  for (const phrase of spans) {
    if (out.length >= max) break;
    if (phrase.split(/\s+/u).length > PHRASE_WORDS) continue;
    const key = collectionFieldKeyV1(phrase);
    if (key === undefined || seen.has(key)) continue;
    seen.add(key);
    out.push({ key, phrase });
  }
  const text = message.toLowerCase();
  const at = (phrase: string): number => {
    const index = text.indexOf(phrase.toLowerCase());
    return index < 0 ? text.length : index;
  };
  return out
    .map((row, index) => ({ row, index }))
    .sort((left, right) => at(left.row.phrase) - at(right.row.phrase) || left.index - right.index)
    .map(({ row }) => row);
}

// ---------------------------------------------------------------------------------------------
// The plan

/** `text`, `number`, `boolean`, `date`, `enum`, or `link:<collection>` (a relationship). */
export type CollectionFieldKindV1 = string;
type CollectionPageChoiceV1 = "collection" | "record" | "both" | "none";

interface CollectionFieldPlanV1 {
  readonly name: string;
  readonly kind?: CollectionFieldKindV1;
  readonly values?: readonly string[];
}

/** A blueprint that creates the collection; JSON, persisted with its plan. */
export interface CollectionBlueprintV1 {
  readonly name: string;
  readonly description: string;
  /** Its parameters the plan's name and fields fill. */
  readonly collection: string;
  readonly fields: string;
  /** Its field parameters over the new collection, asked once the fields are final, each offering only fields of its `kinds`. */
  readonly fieldParams: readonly {
    readonly name: string;
    readonly doc: string | null;
    readonly kinds?: readonly string[];
  }[];
  /** Its other parameters as round 1 decided them; one left to its default is absent. */
  readonly params: Readonly<Record<string, JsonValue>>;
}

/** What the questions have settled so far; persisted in the pending question's state. */
export interface CollectionPlanV1 {
  /** Set when a blueprint creates the collection: no page questions, and its field parameters instead of the title and detail fields. */
  readonly blueprint?: CollectionBlueprintV1;
  /** The blueprint's field parameters settled so far: parameter to field name. */
  readonly fieldParams?: Readonly<Record<string, string>>;
  /** Until the fields form is answered, the classifier's guess (the form's prefill); then the user's name. */
  readonly name?: string;
  /** The request phrase the classifier read as the collection's name, normalized; none leaves the form's name empty. */
  readonly suggestions: readonly string[];
  /** A name the save refused as taken; the fields form is asked again once, and the check refuses it. */
  readonly taken?: string;
  /** Until the fields form is answered, the rows classifier read (a kind it left open is absent). */
  readonly fields: readonly CollectionFieldPlanV1[];
  /** The preset has a title slot: the fields form asks which field, if any, is the collection's title. */
  readonly titled?: boolean;
  /** The field the user made the collection's title; absent for no title. */
  readonly title?: string;
  /** The user answered the fields form. */
  readonly fieldsDone: boolean;
  readonly page?: CollectionPageChoiceV1;
  readonly presentation?: "table" | "cards";
  readonly sortDescending?: boolean;
  /** The classifier was asked the title and detail fields (or the blueprint's field parameters) over the final fields. */
  readonly layoutAsked: boolean;
  /** The user answered the pages form. */
  readonly pagesDone: boolean;
  readonly titleField?: string;
  readonly detailField?: string;
}

const PAGES: readonly CollectionPageChoiceV1[] = ["collection", "record", "both", "none"];
const listPage = (plan: CollectionPlanV1): boolean =>
  plan.page === "collection" || plan.page === "both";
/** A blueprint without field parameters has no layout and no pages form. */
const pagesAsked = (plan: CollectionPlanV1): boolean =>
  plan.blueprint === undefined || plan.blueprint.fieldParams.length > 0;
/** A blueprint whose field parameters the layout settled skips its pages form; the review shows them. */
const fieldParamsSettled = (plan: CollectionPlanV1): boolean =>
  plan.blueprint !== undefined &&
  plan.blueprint.fieldParams.every((param) => {
    const picked = plan.fieldParams?.[param.name];
    return picked !== undefined && fieldChoices(plan, param.kinds).includes(picked);
  });

/** The next unsettled part of `plan`, in asking order; `layout` asks the classifier, `review` ends the questions. */
export type CollectionStepV1 =
  /** The fields form; `note` says why it is asked again (a name the save refused). */
  | { readonly kind: "fields"; readonly note?: string }
  | { readonly kind: "layout" }
  /** The pages form, or a blueprint's field parameters. */
  | { readonly kind: "pages" }
  | { readonly kind: "review" };
/** A step the user answers with a form. */
export type CollectionFormStepV1 = "fields" | "pages";

export function nextCollectionStepV1(plan: CollectionPlanV1): CollectionStepV1 {
  if (!plan.fieldsDone)
    return {
      kind: "fields",
      ...(plan.taken === undefined
        ? {}
        : { note: `${plan.taken} already exists; choose another name.` }),
    };
  if (pagesAsked(plan)) {
    if (!plan.layoutAsked) return { kind: "layout" };
    if (!plan.pagesDone && !fieldParamsSettled(plan)) return { kind: "pages" };
  }
  return { kind: "review" };
}

/** The kinds a field may take: the five scalar kinds, then a link to each collection (never for a name ending in `Id`). */
export function collectionKindOptionsV1(
  field: string,
  targets: readonly string[],
  max: number,
): readonly {
  readonly key: string;
  readonly label: string;
  readonly criterion: string;
  readonly kind: CollectionFieldKindV1;
}[] {
  const scalar = [
    { key: "text", label: "text", criterion: "Free text", kind: "text" },
    { key: "number", label: "number", criterion: "A number", kind: "number" },
    { key: "boolean", label: "yes/no", criterion: "Yes or no (a flag)", kind: "boolean" },
    { key: "date", label: "date", criterion: "A date", kind: "date" },
    {
      key: "enum",
      label: "list of values",
      criterion: "One of a fixed list of values (such as a status)",
      kind: "enum",
    },
  ];
  const links = field.endsWith("Id")
    ? []
    : targets.map((target, index) => ({
        key: `l${index}`,
        label: `link to ${target}`,
        criterion: `A link to one record of the existing collection ${target}`,
        kind: `link:${target}`,
      }));
  return [...scalar, ...links].slice(0, Math.max(scalar.length, max));
}

/** A field parameter's `kinds` in the words the forms use ("text, list of values or yes/no"). */
function kindsText(kinds: readonly string[]): string {
  const words = kinds.map((kind) =>
    kind === "relationship" ? "link" : collectionKindLabelV1(kind),
  );
  return words.length <= 1 ? words.join("") : `${words.slice(0, -1).join(", ")} or ${words.at(-1)}`;
}

/** Whether a planned field fits a blueprint field parameter's `kinds`: a link is a relationship. */
function fitsKinds(field: CollectionFieldPlanV1, kinds: readonly string[] | undefined): boolean {
  const kind = field.kind ?? "text";
  return kinds === undefined || kinds.includes(kind.startsWith("link:") ? "relationship" : kind);
}

export function collectionKindLabelV1(kind: CollectionFieldKindV1): string {
  return kind === "boolean"
    ? "yes/no"
    : kind === "enum"
      ? "list of values"
      : kind.startsWith("link:")
        ? `link to ${kind.slice(5)}`
        : kind;
}

// ---------------------------------------------------------------------------------------------
// the classifier's questions

/**
 * Fields many collections have, with their kinds.
 * When the request names no fields, the fields form opens with `title`, then those the classifier
 * judges typical for the request, or `description` when it judges none typical. They only prefill
 * the form.
 */
const COLLECTION_FIELD_POOL: readonly CollectionFieldPlanV1[] = Object.freeze([
  { name: "description", kind: "text" },
  { name: "notes", kind: "text" },
  { name: "status", kind: "enum", values: ["to do", "in progress", "done"] },
  { name: "category", kind: "text" },
  { name: "priority", kind: "enum", values: ["low", "medium", "high"] },
  { name: "date", kind: "date" },
  { name: "dueDate", kind: "date" },
  { name: "done", kind: "boolean" },
  { name: "quantity", kind: "number" },
  { name: "price", kind: "number" },
  { name: "rating", kind: "number" },
  { name: "url", kind: "text" },
  { name: "email", kind: "text" },
  { name: "phone", kind: "text" },
  { name: "tags", kind: "text" },
]);
const UNNAMED_FIELDS_TITLE: CollectionFieldPlanV1 = { name: "title", kind: "text" };
const UNNAMED_FIELDS_FALLBACK: CollectionFieldPlanV1 = { name: "description", kind: "text" };

/** The page questions are asked only of a `Collection` preset; a blueprint builds its own pages. */
export interface AskedCollectionV1 {
  readonly name: string;
  readonly phrases: readonly {
    readonly key: string;
    readonly phrase: string;
    readonly member: string;
    readonly kind: string;
  }[];
  /** Per pool field the request does not name as a phrase, whether it is typical for the request. */
  readonly pool: readonly { readonly field: CollectionFieldPlanV1; readonly member: string }[];
  readonly page?: string;
  readonly presentation?: string;
  readonly sort?: string;
}

/** What a question about the new collection is conditional on: the blueprint's description, or a new collection. */
function leadOf(description: string | undefined): string {
  if (description === undefined) return "If the request asks for a new collection";
  const text = description.trim().replace(/\.$/u, "");
  return `If the request asks for ${text[0]!.toLowerCase()}${text.slice(1)}`;
}

/** The blueprint plan of `construction` (a blueprint `newCollection` construction) with the parameters round 1 decided. */
export function collectionBlueprintV1(
  construction: ClassifierConstruction & { readonly newCollection: NewCollectionV1 },
  params: Readonly<Record<string, JsonValue>>,
): CollectionBlueprintV1 | undefined {
  if (construction.blueprint === undefined) return undefined;
  return {
    name: construction.blueprint.name,
    description: construction.description ?? construction.blueprint.name,
    collection: construction.newCollection.nameSlot,
    fields: construction.newCollection.fieldsSlot,
    fieldParams: construction.newCollection.fieldParams ?? [],
    params,
  };
}

const NONE = "none";
const MISSING = "missing";

/**
 * One phrase's two questions about the collection `lead` speaks of: whether the request asks for a
 * field of that name, and which kind of value it holds. The creation flow and the add-fields
 * prefill ask them alike.
 */
function askCollectionFieldV1(
  book: QuestionBook,
  group: string,
  lead: string,
  { key, phrase }: { readonly key: string; readonly phrase: string },
  targets: readonly string[],
): { readonly member: string; readonly kind: string } {
  const member = book.add(group, `field ${key}`, {
    type: "noul",
    instructions:
      `${lead}: does it ask for a field called "${phrase}" (${key}) in that collection? ` +
      "Answer yes only when the entire candidate phrase is the field's name, not surrounding instructions or a fragment of a longer name. " +
      "For 'an optional text field called notes', the name is 'notes'; 'called notes', 'field notes' and 'optional text' are not names. " +
      "A name can contain several words: 'customer notes' is one field named customerNotes, not separate customer and notes fields. " +
      "Attached route context is not a request for fields.",
  });
  const options = collectionKindOptionsV1(key, targets, book.maxChoiceOptions - 1);
  const criteria: Record<string, string> = Object.fromEntries(
    options.map((option) => [option.key, option.criterion]),
  );
  criteria[MISSING] = "The request does not say";
  const kind = book.add(
    group,
    `field ${key} kind`,
    {
      type: "choice",
      criteria,
      instructions: `${lead} with a field "${phrase}" (${key}): which kind of value does that field hold?`,
    },
    {
      ...Object.fromEntries(options.map((option) => [option.key, option.label])),
      [MISSING]: "not stated",
    },
  );
  return { member, kind };
}

/**
 * The first question set (asked once the classifier chose the `Collection` construction): which phrase names
 * what the collection stores, per phrase whether it is a field and its kind, per pool field whether it is
 * typical, the page, and the list page's presentation and order. Every kind, pool and page question is
 * asked speculatively, as slots are.
 */
export function askCollectionV1(
  book: QuestionBook,
  construction: ClassifierConstruction,
  phrases: readonly { readonly key: string; readonly phrase: string }[],
  targets: readonly string[],
): AskedCollectionV1 {
  const group = construction.id;
  const blueprint = construction.blueprint !== undefined;
  const lead = leadOf(blueprint ? (construction.description ?? construction.name) : undefined);
  const names: Record<string, string> = {
    [NONE]: "The request does not name what the collection stores",
  };
  const nameLabels: Record<string, string> = { [NONE]: "not stated" };
  phrases.forEach(({ key, phrase }, index) => {
    names[`n${index}`] = JSON.stringify(phrase);
    nameLabels[`n${index}`] = key;
  });
  const name = book.add(
    group,
    "collection name",
    {
      type: "choice",
      criteria: names,
      instructions:
        `${lead}: which phrase of the request names the kind of record the collection stores (not one of its fields)? ` +
        "In 'a simple workout tracker' the collection stores workouts, so the phrase is 'workout'.",
    },
    nameLabels,
  );
  const asked = phrases.map((row) => ({
    ...row,
    ...askCollectionFieldV1(book, group, lead, row, targets),
  }));
  const pool = COLLECTION_FIELD_POOL.filter(
    (field) => !phrases.some((row) => row.key === field.name),
  ).map((field) => ({
    field,
    member: book.add(group, `typical field ${field.name}`, {
      type: "noul",
      instructions:
        `${lead} and names none of its fields: would most applications like the requested one give its records a field ` +
        `"${field.name}" (${collectionKindLabelV1(field.kind!)})?`,
    }),
  }));
  if (blueprint) return { name, phrases: asked, pool };
  const page = book.add(
    group,
    "collection page",
    {
      type: "choice",
      criteria: {
        collection: "A page listing the collection's records",
        record: "A page showing one record",
        both: "Both a page listing the records and a page showing one record",
        none: "No page: only the collection",
      },
      instructions: `${lead}: which page for it does the request ask for?`,
    },
    { collection: "list page", record: "record page", both: "both pages", none: "no page" },
  );
  const presentation = book.add(
    group,
    "list presentation",
    {
      type: "choice",
      criteria: { table: '"table"', cards: '"cards"' },
      instructions: `${lead} with a page listing its records: Show the records as a table or as cards.`,
    },
    { table: "table", cards: "cards" },
  );
  const sort = book.add(
    group,
    "list order",
    {
      type: "choice",
      criteria: { true: "true", false: "false" },
      instructions: `${lead} with a page listing its records: True sorts from the largest value down.`,
    },
    { true: "descending", false: "ascending" },
  );
  return { name, phrases: asked, pool, page, presentation, sort };
}

/** The classifier's decisions, read by question id; undefined for a question with no answer. */
export interface CollectionDecisionsV1 {
  choice(id: string): Decision | undefined;
  noul(id: string): "yes" | "no" | "tie" | undefined;
  /** A Noul's probability of yes. */
  yes(id: string): number | undefined;
  /** How the tie rule reads a probability of yes that is not one answer's: one field's names together. */
  decide(yes: number): "yes" | "no" | "tie";
}

/** Where the words of `phrase` occur among `words`, ignoring case: each occurrence's first and past-last word. */
function occurrences(
  words: readonly string[],
  phrase: string,
): readonly (readonly [number, number])[] {
  const wanted = phrase.toLowerCase().split(" ");
  const out: [number, number][] = [];
  for (let start = 0; start + wanted.length <= words.length; start += 1) {
    if (wanted.every((word, index) => words[start + index] === word))
      out.push([start, start + wanted.length]);
  }
  return out;
}

/**
 * The phrases classifier answered yes as field names, one per field. A phrase that occurs in `message`
 * only inside another yes phrase names the same field ("phone" in "phone number", "priority" in
 * "priority number"): of such phrases, the one classifier answered yes with the higher probability names
 * it, the longer on a tie. Inside several, it is the longest at each place ("phone" in "phone
 * number" in "work phone number"). A phrase inside different names at different places ("phone"
 * in "a home phone and a work phone") is a part of each and names none; one that also occurs on its
 * own ("a phone and a work phone") names a field of its own.
 *
 * A phrase classifier is unsure of joins such a group too. Each question
 * asks whether its whole phrase is the field's name, so one field's names exclude each other and
 * their probabilities add: unsure "newsletter" (.43) and "newsletter checkbox" (.45) are one
 * newsletter field .88 of the time. A group is a field when the tie rule reads its sum as yes; one
 * unsure phrase alone is not, and two unsure phrases one inside the other always are (each is at
 * least .425). An unsure phrase around a yes phrase is another name of that field ("phone number"
 * around "phone") or several fields' words ("phone and email"), so it is no candidate.
 */
function distinctFieldPhrasesV1<T extends { readonly phrase: string; readonly member: string }>(
  phrases: readonly T[],
  decisions: CollectionDecisionsV1,
  message: string,
): readonly T[] {
  const words = classifierMessageWords(message).map((word) => word.toLowerCase());
  const sure = phrases.filter((row) => decisions.noul(row.member) === "yes");
  const sureAt = sure.flatMap((row) =>
    occurrences(words, row.phrase).map((place) => ({ row, place })),
  );
  const around = (row: T): boolean =>
    occurrences(words, row.phrase).some(([start, end]) =>
      sureAt.some(
        ({ row: other, place: [from, to] }) => other !== row && start <= from && to <= end,
      ),
    );
  const candidates = [
    ...sure,
    ...phrases.filter((row) => decisions.noul(row.member) === "tie" && !around(row)),
  ];
  const at = new Map(candidates.map((row) => [row, occurrences(words, row.phrase)]));
  /** The longest other phrase around each place `row` occurs, or undefined at a place it stands alone. */
  const holders = (row: T): readonly (T | undefined)[] =>
    at.get(row)!.map(([start, end]) => {
      let holder: T | undefined;
      let size = 0;
      for (const other of candidates) {
        if (other === row) continue;
        const around = at.get(other)!.find(([from, to]) => from <= start && end <= to);
        if (around !== undefined && around[1] - around[0] > size) {
          holder = other;
          size = around[1] - around[0];
        }
      }
      return holder;
    });
  const surer = (left: T, right: T): boolean => {
    const a = decisions.yes(left.member) ?? 0;
    const b = decisions.yes(right.member) ?? 0;
    return a > b || (a === b && left.phrase.length > right.phrase.length);
  };
  // Phrases joined by containment name one field; each keeps the phrase classifier is surest of.
  const group = new Map(candidates.map((row) => [row, row]));
  const root = (row: T): T => {
    let at = row;
    while (group.get(at) !== at) at = group.get(at)!;
    return at;
  };
  const parts = new Set<T>();
  for (const row of candidates) {
    const around = holders(row);
    if (around.length === 0 || around.includes(undefined)) continue;
    const distinct = new Set(around);
    if (distinct.size > 1) {
      parts.add(row);
      continue;
    }
    group.set(root(row), root(around[0]!));
  }
  const best = new Map<T, T>();
  const sum = new Map<T, number>();
  for (const row of candidates) {
    if (parts.has(row)) continue;
    const key = root(row);
    const kept = best.get(key);
    if (kept === undefined || surer(row, kept)) best.set(key, row);
    sum.set(key, (sum.get(key) ?? 0) + (decisions.yes(row.member) ?? 0));
  }
  const kept = new Set(
    [...best]
      .filter(([key]) => decisions.decide(Math.min(1, sum.get(key)!)) === "yes")
      .map(([, row]) => row),
  );
  return phrases.filter((row) => kept.has(row));
}

/**
 * Fields less those that only name a link's target: "a tag field
 * that links to tags" asks for `tag`, and "tags" names the collection it links to. A field named as
 * collection T, linking to T, is that name when another field links to T too.
 */
function withoutLinkTargets<
  T extends { readonly name: string; readonly kind?: CollectionFieldKindV1 },
>(rows: readonly T[]): T[] {
  return rows.filter(
    (row) =>
      !(
        row.kind === `link:${row.name}` &&
        rows.some((other) => other !== row && other.kind === row.kind)
      ),
  );
}

/**
 * The plan the classifier's first answers settle, or the first unanswered question. A tie or "not stated"
 * leaves its part to the user; a field classifier is unsure of is left out (the user can type it).
 */
export function interpretCollectionV1(
  asked: AskedCollectionV1,
  decisions: CollectionDecisionsV1,
  targets: readonly string[],
  maxOptions: number,
  message: string,
): { readonly plan: CollectionPlanV1 } | { readonly unanswered: string } {
  const pick = (id: string): string | undefined | null => {
    const decision = decisions.choice(id);
    if (decision === undefined) return null;
    return "pick" in decision ? decision.pick : undefined;
  };
  const name = pick(asked.name);
  if (name === null) return { unanswered: asked.name };
  const fields: CollectionFieldPlanV1[] = [];
  const missing =
    asked.phrases.find((phrase) => decisions.noul(phrase.member) === undefined) ??
    asked.pool.find((row) => decisions.noul(row.member) === undefined);
  if (missing !== undefined) return { unanswered: missing.member };
  for (const phrase of distinctFieldPhrasesV1(asked.phrases, decisions, message)) {
    const kind = pick(phrase.kind);
    if (kind === null) return { unanswered: phrase.kind };
    const option = collectionKindOptionsV1(phrase.key, targets, maxOptions - 1).find(
      (row) => row.key === kind,
    );
    fields.push({ name: phrase.key, ...(option === undefined ? {} : { kind: option.kind }) });
  }
  const optional = (id: string | undefined): string | undefined | null =>
    id === undefined ? undefined : pick(id);
  const page = optional(asked.page);
  if (page === null) return { unanswered: asked.page! };
  const presentation = optional(asked.presentation);
  if (presentation === null) return { unanswered: asked.presentation! };
  const sort = optional(asked.sort);
  if (sort === null) return { unanswered: asked.sort! };
  const named =
    name === undefined || name === NONE ? undefined : asked.phrases[Number(name.slice(1))]?.key;
  const read = withoutLinkTargets(fields);
  // A request that names no fields opens the form with a title and the typical pool fields; a tied
  // one is left out.
  const typical = asked.pool
    .filter((row) => decisions.noul(row.member) === "yes")
    .map((row) => row.field);
  const kept =
    read.length > 0
      ? read
      : [UNNAMED_FIELDS_TITLE, ...(typical.length > 0 ? typical : [UNNAMED_FIELDS_FALLBACK])];
  return {
    plan: {
      suggestions: named === undefined ? [] : [named],
      fields: kept,
      fieldsDone: false,
      layoutAsked: false,
      pagesDone: false,
      ...(page !== undefined && (PAGES as readonly string[]).includes(page)
        ? { page: page as CollectionPageChoiceV1 }
        : {}),
      ...(presentation === "table" || presentation === "cards" ? { presentation } : {}),
      ...(sort === "true" || sort === "false" ? { sortDescending: sort === "true" } : {}),
    },
  };
}

/**
 * The field questions over the final fields, with "not stated" for the user to answer, keyed by
 * what they settle: the list page's `titleField` and `detailField`, or a blueprint's field parameters.
 */
export function askCollectionLayoutV1(
  book: QuestionBook,
  group: string,
  plan: CollectionPlanV1,
): Readonly<Record<string, string>> {
  const criteria: Record<string, string> = {};
  const labels: Record<string, string> = {};
  plan.fields.forEach((field, index) => {
    criteria[`f${index}`] =
      `the field ${field.name} (${collectionKindLabelV1(field.kind ?? "text")})`;
    labels[`f${index}`] = field.name;
  });
  criteria[MISSING] = "The request does not say which";
  labels[MISSING] = "not stated";
  const names = plan.fields.map((field) => field.name).join(", ");
  const ask = (label: string, instructions: string, kinds?: readonly string[]) => {
    // A field parameter is offered only fields of its kinds; option keys keep each field's index.
    const offered = (rows: Record<string, string>) =>
      Object.fromEntries(
        Object.entries(rows).filter(
          ([key]) => key === MISSING || fitsKinds(plan.fields[Number(key.slice(1))]!, kinds),
        ),
      );
    return book.add(
      group,
      label,
      { type: "choice", criteria: offered(criteria), instructions },
      offered(labels),
    );
  };
  if (plan.blueprint !== undefined) {
    const lead = `${leadOf(plan.blueprint.description)}, and its collection has the fields ${names}`;
    return Object.fromEntries(
      plan.blueprint.fieldParams.map((param) => [
        param.name,
        ask(
          `parameter ${param.name}`,
          `${lead}: ${param.doc ?? `Which field is ${param.name}?`}`,
          param.kinds,
        ),
      ]),
    );
  }
  const lead = `If the request asks for a new collection with the fields ${names} and a page listing its records`;
  return {
    // The collection's title, when the user chose one, is the list page's title field too.
    ...(plan.title === undefined
      ? {
          titleField: ask(
            "list titleField",
            `${lead}: The field shown as each record's title (first column or card title).`,
          ),
        }
      : {}),
    detailField: ask(
      "list detailField",
      `${lead}: The field shown as each record's detail (second column or card description).`,
    ),
  };
}

export function interpretCollectionLayoutV1(
  asked: Readonly<Record<string, string>>,
  decisions: CollectionDecisionsV1,
  plan: CollectionPlanV1,
): { readonly plan: CollectionPlanV1 } | { readonly unanswered: string } {
  const picked: Record<string, string> = {};
  for (const [key, id] of Object.entries(asked)) {
    const decision = decisions.choice(id);
    if (decision === undefined) return { unanswered: id };
    const field =
      "pick" in decision ? plan.fields[Number(decision.pick.slice(1))]?.name : undefined;
    if (field !== undefined) picked[key] = field;
  }
  if (plan.blueprint !== undefined) {
    // A field parameter only one field fits takes it.
    for (const param of plan.blueprint.fieldParams) {
      const choices = fieldChoices(plan, param.kinds);
      if (picked[param.name] === undefined && choices.length === 1)
        picked[param.name] = choices[0]!;
    }
    return {
      plan: { ...plan, layoutAsked: true, fieldParams: { ...plan.fieldParams, ...picked } },
    };
  }
  const { titleField = plan.title, detailField } = picked;
  return {
    plan: {
      ...plan,
      layoutAsked: true,
      ...(titleField === undefined ? {} : { titleField }),
      ...(detailField === undefined ? {} : { detailField }),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The user's forms

/** A choice of a form holds at most 64 options. */
const FORM_MAX_OPTIONS = HELM_CLASSIFIER_MAX_OPTIONS;

/** A form answer's issue: an `InputForm` path and what it expects ("Expected …"). */
export interface CollectionIssueV1 {
  readonly path: readonly (string | number)[];
  readonly expected: string;
}

/** The fields form asks the collection's title of a titled preset; a blueprint's title is its field parameter. */
const titleAsked = (plan: CollectionPlanV1): boolean =>
  plan.titled === true && plan.blueprint === undefined;
/** The kinds the fields form offers every row: the five scalar kinds, then a link to each existing collection. */
const formKinds = (existing: readonly string[]) =>
  collectionKindOptionsV1("", existing, FORM_MAX_OPTIONS);
/** The plan's field names a pages form offers; a blueprint field parameter offers only fields of its `kinds`. */
const fieldChoices = (plan: CollectionPlanV1, kinds?: readonly string[]): readonly string[] =>
  plan.fields
    .filter((field) => fitsKinds(field, kinds))
    .slice(0, FORM_MAX_OPTIONS)
    .map((field) => field.name);

/**
 * The fields form: the collection's name and one row per field (name, kind, and the values of a
 * list field), prefilled with the plan. `existing` are the collections a field may link to.
 */
export function collectionFieldsFormV1(
  plan: CollectionPlanV1,
  existing: readonly string[],
): ClassifierInputFormV1 {
  const kinds = formKinds(existing);
  const offered = new Set(kinds.map((option) => option.kind));
  const titled = titleAsked(plan);
  return {
    kind: "input",
    step: "fields",
    definition: {
      wrapped: false,
      nodes: [
        formNode("object", -1, "", true),
        formNode("text", 0, "name", true),
        formNode("array", 0, "fields", true),
        formNode("object", 2, "", true),
        formNode("text", 3, "name", true),
        formNode(
          "choice",
          3,
          "kind",
          true,
          kinds.map((option) => option.kind),
        ),
        // Values apply only to a list field: optional here, required by the check.
        formNode("array", 3, "values", false),
        formNode("text", 6, "", true),
        // At most one scalar field is the title, checked on submit; none leaves the collection untitled.
        ...(titled ? [formNode("boolean", 3, "title", false)] : []),
      ],
    },
    labels: [
      { path: "name", label: "Collection name" },
      { path: "fields", label: "Fields" },
      { path: "fields.*", label: "Field" },
      { path: "fields.*.name", label: "Field name" },
      { path: "fields.*.kind", label: "Kind" },
      { path: "fields.*.values", label: "Values (for a list of values)" },
      { path: "fields.*.values.*", label: "Value" },
      ...(titled
        ? [{ path: "fields.*.title", label: "Record title (at most one field; not a link)" }]
        : []),
    ],
    optionLabels: kinds.map((option) => ({
      path: "fields.*.kind",
      option: option.kind,
      label: option.label,
    })),
    values: {
      name: plan.name ?? plan.suggestions.find((key) => key !== plan.taken) ?? "",
      fields: plan.fields.map((field) => ({
        name: field.name,
        ...(field.kind !== undefined && offered.has(field.kind) ? { kind: field.kind } : {}),
        ...(field.kind === "enum" ? { values: [...(field.values ?? [])] } : {}),
        ...(titled && field.name === plan.title ? { title: true } : {}),
      })),
    },
  };
}

/**
 * The pages form: the page, and for a list page its presentation, order, title and detail fields
 * (optional here, required by the check when the page lists records); prefilled with the plan.
 * A blueprint's form asks its field parameters instead.
 */
export function collectionPagesFormV1(plan: CollectionPlanV1): ClassifierInputFormV1 {
  const names = fieldChoices(plan);
  const field = (name: string | undefined): { readonly [key: string]: JsonValue } =>
    name !== undefined && names.includes(name) ? { value: name } : {};
  if (plan.blueprint !== undefined) {
    const params = plan.blueprint.fieldParams;
    return {
      kind: "input",
      step: "pages",
      definition: {
        wrapped: false,
        nodes: [
          formNode("object", -1, "", true),
          ...params.map((param) =>
            formNode("choice", 0, param.name, true, fieldChoices(plan, param.kinds)),
          ),
        ],
      },
      labels: params.map((param) => ({
        path: param.name,
        label: param.doc === null ? param.name : `${param.name}: ${param.doc}`.slice(0, 1024),
      })),
      optionLabels: [],
      values: Object.fromEntries(
        params.flatMap((param) => {
          const picked = plan.fieldParams?.[param.name];
          return picked !== undefined && fieldChoices(plan, param.kinds).includes(picked)
            ? [[param.name, picked]]
            : [];
        }),
      ),
    };
  }
  const values: { [key: string]: JsonValue } = {};
  if (plan.page !== undefined) values.page = plan.page;
  if (plan.presentation !== undefined) values.presentation = plan.presentation;
  if (plan.sortDescending !== undefined)
    values.sort = plan.sortDescending ? "descending" : "ascending";
  if (field(plan.titleField).value !== undefined) values.title = plan.titleField!;
  if (field(plan.detailField).value !== undefined) values.detail = plan.detailField!;
  return {
    kind: "input",
    step: "pages",
    definition: {
      wrapped: false,
      nodes: [
        formNode("object", -1, "", true),
        formNode("choice", 0, "page", true, PAGES),
        formNode("choice", 0, "presentation", false, ["table", "cards"]),
        formNode("choice", 0, "sort", false, ["ascending", "descending"]),
        formNode("choice", 0, "title", false, names),
        formNode("choice", 0, "detail", false, names),
      ],
    },
    labels: [
      { path: "page", label: "Page" },
      { path: "presentation", label: "List page shows the records as" },
      { path: "sort", label: "List page order" },
      { path: "title", label: "Title field (list page)" },
      { path: "detail", label: "Detail field (list page)" },
    ],
    optionLabels: [
      { path: "page", option: "collection", label: "A list page" },
      { path: "page", option: "record", label: "A record page" },
      { path: "page", option: "both", label: "Both" },
      { path: "page", option: "none", label: "No page" },
      { path: "presentation", option: "table", label: "Table" },
      { path: "presentation", option: "cards", label: "Cards" },
      { path: "sort", option: "ascending", label: "Ascending" },
      { path: "sort", option: "descending", label: "Descending" },
    ],
    values,
  };
}

/**
 * The check of a form's answer: `plan` with the answer, or the issues the form shows. It
 * reads only the saved plan and `existing`, the collections that existed when the form was asked;
 * a later change is caught by the resume's staleness check (KST_CLASSIFIER_QUESTION_STALE). Names are normalized
 * (`collectionKeyV1`: "due date" is `dueDate`). A blueprint plan may borrow an existing collection,
 * so only a name its save refused is taken for it.
 */
export function answerCollectionStepV1(
  plan: CollectionPlanV1,
  step: CollectionFormStepV1,
  existing: readonly string[],
  value: JsonValue,
): { readonly plan: CollectionPlanV1 } | { readonly issues: readonly CollectionIssueV1[] } {
  const checked = checkCollectionStep(plan, step, existing, value);
  return "issues" in checked ? { issues: boundIssues(checked.issues) } : checked;
}

/** The wire decoder holds at most this many issues, each `expected` at most this long; some embed user text. */
function boundIssues(issues: readonly CollectionIssueV1[]): readonly CollectionIssueV1[] {
  return issues.slice(0, CLASSIFIER_FORM_MAX_NODES).map((issue) =>
    issue.expected.length <= HELM_IDENTIFIER_MAX_CHARS
      ? issue
      : {
          path: issue.path,
          expected: `${issue.expected.slice(0, HELM_IDENTIFIER_MAX_CHARS - 1)}…`,
        },
  );
}

const NONE_TAKEN: ReadonlySet<string> = new Set();

/** What `checkFieldRows` tells its per-row callback about a row it has read. */
interface FieldRowV1 {
  readonly index: number;
  readonly at: (...rest: (string | number)[]) => (string | number)[];
  /** Undefined when the row's name or kind is unusable. */
  readonly name: string | undefined;
  readonly kind: string | undefined;
  /** The trimmed values of a list field. */
  readonly values: readonly string[] | undefined;
}

/**
 * The rows both fields forms share: at least one row; each row's name (normalized, not `id`, not
 * repeated, not named like a link row's generated `<name>Id`, not in `taken`), its kind (one of
 * `kinds`; a link never for a name ending in `Id`, nor over a taken `<name>Id`) and a list field's
 * values. `value` is the answer's `fields`; `each` may add a row's own checks after these. Returns
 * the rows whose name and kind are usable, with their positions.
 */
function checkFieldRows(
  value: unknown,
  kinds: ReadonlySet<string>,
  taken: ReadonlySet<string>,
  issue: (path: readonly (string | number)[], expected: string) => void,
  each?: (row: Record<string, unknown>, at: FieldRowV1) => void,
): { readonly field: CollectionFieldPlanV1; readonly index: number }[] {
  const rows = Array.isArray(value) ? value : [];
  if (rows.length === 0) issue(["fields"], "at least one field");
  const nameOf = (row: unknown): string | undefined =>
    isRecord(row) && isText(row.name) ? collectionFieldKeyV1(row.name) : undefined;
  // A link field `x` is stored as `xId`, so no other field may take that name (the save refuses it, KST_COLLECTION_DECLARATIONS_INVALID).
  const generated = new Set(
    rows.flatMap((row) => {
      const linked = nameOf(row);
      return linked !== undefined &&
        isRecord(row) &&
        isText(row.kind) &&
        kinds.has(row.kind) &&
        row.kind.startsWith("link:")
        ? [`${linked}Id`]
        : [];
    }),
  );
  const seen = new Set<string>();
  const fields: { field: CollectionFieldPlanV1; index: number }[] = [];
  rows.forEach((row, index) => {
    const at = (...rest: (string | number)[]) => ["fields", index, ...rest];
    if (!isRecord(row)) return issue(at(), "a field with a name and a kind");
    const fieldName = nameOf(row);
    if (fieldName === undefined)
      issue(
        at("name"),
        "a field name of letters and digits that starts with a letter, other than id",
      );
    else if (seen.has(fieldName) || taken.has(fieldName))
      issue(at("name"), `a name no other field has: ${fieldName} is already a field`);
    else if (generated.has(fieldName))
      issue(
        at("name"),
        `a name other than ${fieldName}: the link field ${fieldName.slice(0, -2)} stores its record there`,
      );
    if (fieldName !== undefined) seen.add(fieldName);
    const kind = isText(row.kind) && kinds.has(row.kind) ? row.kind : undefined;
    if (kind === undefined) issue(at("kind"), "one of the offered kinds");
    else if (kind.startsWith("link:") && fieldName?.endsWith("Id"))
      issue(at("kind"), "a kind other than a link: a field name ending in Id cannot link");
    else if (kind.startsWith("link:") && fieldName !== undefined && taken.has(`${fieldName}Id`)) {
      issue(
        at("name"),
        `a name other than ${fieldName}: the link would store its record in ${fieldName}Id, which is already a field`,
      );
    }
    let values: string[] | undefined;
    if (kind === "enum") {
      values = (Array.isArray(row.values) ? row.values : []).map((item) =>
        isText(item) ? item.trim() : "",
      );
      if (values.length === 0) issue(at("values"), "at least one value for a list of values");
      values.forEach((item, position) => {
        if (item === "") issue(at("values", position), "a value");
        else if (values!.indexOf(item) !== position)
          issue(at("values", position), `a value that is not repeated: ${item} is listed twice`);
      });
    }
    each?.(row, { index, at, name: fieldName, kind, values });
    if (fieldName !== undefined && kind !== undefined)
      fields.push({
        field: { name: fieldName, kind, ...(values === undefined ? {} : { values }) },
        index,
      });
  });
  return fields;
}

function checkCollectionStep(
  plan: CollectionPlanV1,
  step: CollectionFormStepV1,
  existing: readonly string[],
  value: JsonValue,
): { readonly plan: CollectionPlanV1 } | { readonly issues: readonly CollectionIssueV1[] } {
  const issues: CollectionIssueV1[] = [];
  const issue = (path: readonly (string | number)[], expected: string): void => {
    issues.push({ path, expected });
  };
  if (!isRecord(value))
    return {
      issues: [
        {
          path: [],
          expected: step === "fields" ? "a collection name and its fields" : "the page choices",
        },
      ],
    };
  if (step === "pages") {
    const field = (key: string, names = fieldChoices(plan)): string | undefined => {
      const name = value[key];
      return isText(name) && names.includes(name) ? name : undefined;
    };
    if (plan.blueprint !== undefined) {
      const picked: Record<string, string> = {};
      for (const param of plan.blueprint.fieldParams) {
        const name = field(param.name, fieldChoices(plan, param.kinds));
        if (name === undefined)
          issue(
            [param.name],
            param.kinds === undefined
              ? "one of the collection's fields"
              : `one of the collection's fields of kind ${kindsText(param.kinds)}`,
          );
        else picked[param.name] = name;
      }
      return issues.length > 0
        ? { issues }
        : { plan: { ...plan, fieldParams: picked, pagesDone: true } };
    }
    const page = (PAGES as readonly unknown[]).includes(value.page)
      ? (value.page as CollectionPageChoiceV1)
      : undefined;
    if (page === undefined) issue(["page"], "a page choice");
    const {
      presentation: _presentation,
      sortDescending: _sort,
      titleField: _title,
      detailField: _detail,
      ...rest
    } = plan;
    if (page !== "collection" && page !== "both")
      return issues.length > 0 ? { issues } : { plan: { ...rest, page: page!, pagesDone: true } };
    const presentation =
      value.presentation === "table" || value.presentation === "cards"
        ? value.presentation
        : undefined;
    const sort = value.sort === "ascending" || value.sort === "descending" ? value.sort : undefined;
    const titleField = field("title");
    const detailField = field("detail");
    if (presentation === undefined) issue(["presentation"], "table or cards for the list page");
    if (sort === undefined) issue(["sort"], "an order for the list page");
    if (titleField === undefined)
      issue(["title"], "the field shown as each record's title on the list page");
    if (detailField === undefined)
      issue(["detail"], "the field shown as each record's detail on the list page");
    return issues.length > 0
      ? { issues }
      : {
          plan: {
            ...rest,
            page,
            presentation: presentation!,
            sortDescending: sort === "descending",
            titleField: titleField!,
            detailField: detailField!,
            pagesDone: true,
          },
        };
  }

  const name = isText(value.name) ? collectionKeyV1(value.name) : undefined;
  if (name === undefined)
    issue(["name"], "a name of letters and digits that starts with a letter, such as myNotes");
  else if (name === plan.taken || (plan.blueprint === undefined && existing.includes(name)))
    issue(["name"], `a new name: ${name} already exists`);
  let title: string | undefined;
  const fields = checkFieldRows(
    value.fields,
    new Set(formKinds(existing).map((option) => option.kind)),
    NONE_TAKEN,
    issue,
    (row, { at, name: fieldName, kind }) => {
      if (titleAsked(plan) && row.title === true) {
        if (kind?.startsWith("link:") === true)
          issue(
            at("title"),
            "a title field that is not a link: text, number, date, list of values or yes/no",
          );
        else if (title !== undefined)
          issue(at("title"), `one title field: ${title} is already the title`);
        else title = fieldName;
      }
    },
  ).map((entry) => entry.field);
  // A blueprint field parameter needs a field of its kinds, or its pages form offers none.
  if (issues.length === 0)
    for (const param of plan.blueprint?.fieldParams ?? []) {
      if (param.kinds !== undefined && !fields.some((field) => fitsKinds(field, param.kinds))) {
        issue(["fields"], `at least one field ${param.name} can use: ${kindsText(param.kinds)}`);
      }
    }
  if (issues.length > 0) return { issues };
  // A form asked again (a taken name) keeps the page choices while the field names are unchanged;
  // otherwise the choices that name fields are dropped with the layout and pages answers.
  const same =
    plan.fields.length === fields.length &&
    plan.fields.every((field, index) => field.name === fields[index]!.name);
  const { titleField: _title, detailField: _detail, fieldParams: _params, ...rest } = plan;
  const { title: _old, ...kept } = same ? plan : { ...rest, layoutAsked: false, pagesDone: false };
  // A list page titled by the old collection title follows a new one.
  const follows =
    same && title !== undefined && plan.titleField !== undefined && plan.titleField === plan.title;
  return {
    plan: {
      ...kept,
      name: name!,
      fields,
      fieldsDone: true,
      ...(title === undefined ? {} : { title }),
      ...(follows ? { titleField: title } : {}),
    },
  };
}

// ---------------------------------------------------------------------------------------------
// The add-fields form

/** A row the add-fields form opens with: the classifier's reading. `default` is the text the default input holds. */
export interface CollectionRowPrefillV1 extends CollectionFieldPlanV1 {
  readonly required?: boolean;
  readonly default?: string;
}

/** A checked new field of an existing collection: a required field carries its default; an optional one may. */
export interface CollectionNewFieldV1 {
  readonly name: string;
  readonly kind: CollectionFieldKindV1;
  readonly values?: readonly string[];
  readonly required?: true;
  readonly default?: string | number | boolean;
}

/** The add-fields prefill's questions, asked of the classifier in one set. */
export interface AskedCollectionAddV1 {
  readonly phrases: readonly {
    readonly key: string;
    readonly phrase: string;
    readonly member: string;
    readonly kind: string;
    readonly required: string;
    readonly default: string;
  }[];
  /** The phrases a default question offers, by option index. */
  readonly defaults: readonly string[];
  readonly places: readonly { readonly key: string; readonly id: string }[];
}

/** What the classifier read of a request that adds fields to a collection. It only fills the user's forms in. */
export interface CollectionAddPrefillV1 {
  /** The rows the add-fields form opens with, in the request's order. */
  readonly rows: readonly CollectionRowPrefillV1[];
  /** The keys of the offered places the request names; every other place keeps its own default. */
  readonly named: readonly string[];
}

/**
 * The prefill of a request that adds fields to the existing collection `collection`: per phrase
 * whether it is a field to add and its kind, as the creation flow asks; whether the request says
 * the field is required, and which request phrase is its default; and per place that can be
 * offered, whether the request says to show the new fields there. Every question is asked
 * speculatively. `phrases` are the request's (`collectionPhrasesV1`); a phrase whose key is in
 * `taken` (the collection's name, its fields and their stored keys) is no field to add, and is
 * still a default's option.
 */
export function askCollectionAddV1(
  book: QuestionBook,
  group: string,
  collection: string,
  phrases: readonly { readonly key: string; readonly phrase: string }[],
  taken: readonly string[],
  targets: readonly string[],
  places: readonly { readonly key: string; readonly description: string }[],
  values: readonly string[] = [],
): AskedCollectionAddV1 {
  const lead = `If the request asks to add fields to the existing collection ${collection}`;
  // A number or a date is no field name, so the phrases leave it out; it can still be a default
  // ("3 by default"). The field's own phrase is left out of its question, and "missing" closes it.
  const defaults = [...new Set([...phrases.map((row) => row.phrase), ...values])].slice(
    0,
    book.maxChoiceOptions - 1,
  );
  const asked = phrases
    .filter((row) => !taken.includes(row.key))
    .map((row) => {
      const field = askCollectionFieldV1(book, group, lead, row, targets);
      const required = book.add(group, `field ${row.key} required`, {
        type: "noul",
        instructions: `${lead} with a field "${row.phrase}" (${row.key}): does the request say that field is required, so that every record must have a value for it?`,
      });
      const criteria: Record<string, string> = {};
      const labels: Record<string, string> = {};
      // A field's own name is not its default.
      defaults.forEach((phrase, index) => {
        if (phrase !== row.phrase) {
          criteria[`d${index}`] = JSON.stringify(phrase);
          labels[`d${index}`] = phrase;
        }
      });
      criteria[MISSING] =
        "The request gives that field no default value, or gives one that is not listed";
      labels[MISSING] = "not stated";
      const fallback = book.add(
        group,
        `field ${row.key} default`,
        {
          type: "choice",
          criteria,
          instructions: `${lead} with a field "${row.phrase}" (${row.key}): which phrase of the request is that field's default value?`,
        },
        labels,
      );
      return { ...row, ...field, required, default: fallback };
    });
  return {
    phrases: asked,
    defaults,
    places: places.map((place) => ({
      key: place.key,
      id: book.add(group, `place ${place.key}`, {
        type: "noul",
        instructions: `${lead}: does it say that the new fields should be shown in this place: ${place.description}?`,
      }),
    })),
  };
}

/**
 * The prefill the classifier's answers settle, or the first unanswered question. A field classifier is unsure of is
 * left out, a tied or unstated kind is left to the user, a tie on required leaves it off, a tied or
 * unstated default leaves it empty, and a tie on a place leaves it unnamed.
 */
export function interpretCollectionAddV1(
  asked: AskedCollectionAddV1,
  decisions: CollectionDecisionsV1,
  targets: readonly string[],
  maxOptions: number,
  message: string,
): { readonly prefill: CollectionAddPrefillV1 } | { readonly unanswered: string } {
  const rows: CollectionRowPrefillV1[] = [];
  const missing = asked.phrases.find((phrase) => decisions.noul(phrase.member) === undefined);
  if (missing !== undefined) return { unanswered: missing.member };
  for (const phrase of distinctFieldPhrasesV1(asked.phrases, decisions, message)) {
    const kind = decisions.choice(phrase.kind);
    if (kind === undefined) return { unanswered: phrase.kind };
    const required = decisions.noul(phrase.required);
    if (required === undefined) return { unanswered: phrase.required };
    const fallback = decisions.choice(phrase.default);
    if (fallback === undefined) return { unanswered: phrase.default };
    const option =
      "pick" in kind
        ? collectionKindOptionsV1(phrase.key, targets, maxOptions - 1).find(
            (row) => row.key === kind.pick,
          )
        : undefined;
    const typed =
      "pick" in fallback && fallback.pick !== MISSING
        ? asked.defaults[Number(fallback.pick.slice(1))]
        : undefined;
    rows.push({
      name: phrase.key,
      ...(option === undefined ? {} : { kind: option.kind }),
      ...(required === "yes" ? { required: true } : {}),
      ...(typed === undefined ? {} : { default: typed }),
    });
  }
  const named: string[] = [];
  for (const place of asked.places) {
    const answer = decisions.noul(place.id);
    if (answer === undefined) return { unanswered: place.id };
    if (answer === "yes") named.push(place.key);
  }
  return { prefill: { rows: withoutLinkTargets(rows), named } };
}

/**
 * The form that adds fields to an existing collection: one array of rows (name, kind, the values
 * of a list field, a required switch and a default text input), prefilled with `rows`. It has no
 * `step` yet: the step that shows it names one. `existing` are the collections a field may link to.
 */
export function collectionRowsFormV1(
  rows: readonly CollectionRowPrefillV1[],
  existing: readonly string[],
): Omit<ClassifierInputFormV1, "step"> {
  const kinds = formKinds(existing);
  const offered = new Set(kinds.map((option) => option.kind));
  return {
    kind: "input",
    definition: {
      wrapped: false,
      nodes: [
        formNode("object", -1, "", true),
        formNode("array", 0, "fields", true),
        formNode("object", 1, "", true),
        formNode("text", 2, "name", true),
        formNode(
          "choice",
          2,
          "kind",
          true,
          kinds.map((option) => option.kind),
        ),
        // Values apply only to a list field: optional here, required by the check.
        formNode("array", 2, "values", false),
        formNode("text", 5, "", true),
        // A required field needs a default; a link takes none, and a required date left without one gets 1970-01-01.
        formNode("boolean", 2, "required", false),
        formNode("text", 2, "default", false),
      ],
    },
    labels: [
      { path: "fields", label: "Fields to add" },
      { path: "fields.*", label: "Field" },
      { path: "fields.*.name", label: "Field name" },
      { path: "fields.*.kind", label: "Kind" },
      { path: "fields.*.values", label: "Values (for a list of values)" },
      { path: "fields.*.values.*", label: "Value" },
      { path: "fields.*.required", label: "Required (needs a default; not for a link)" },
      {
        path: "fields.*.default",
        label:
          "Default (a date as YYYY-MM-DD, 1970-01-01 when a required date has none; not for a link)",
      },
    ],
    optionLabels: kinds.map((option) => ({
      path: "fields.*.kind",
      option: option.kind,
      label: option.label,
    })),
    values: {
      fields: rows.map((row) => ({
        name: row.name,
        ...(row.kind !== undefined && offered.has(row.kind) ? { kind: row.kind } : {}),
        ...(row.kind === "enum" ? { values: [...(row.values ?? [])] } : {}),
        ...(row.required === true ? { required: true } : {}),
        ...(row.default === undefined ? {} : { default: row.default }),
      })),
    },
  };
}

/** A default typed for a field of `kind` under the roster's rule, or what it expects; undefined when nothing is typed. */
function rowDefault(
  kind: string,
  values: readonly string[],
  typed: string,
): { readonly value: string | number | boolean } | { readonly expected: string } | undefined {
  // A text default is kept as typed; the other kinds read the trimmed text.
  const text = kind === "text" ? typed : typed.trim();
  if (text === "") return undefined;
  if (kind === "text") return { value: text };
  if (kind === "number") {
    const number = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/u.test(text)
      ? Number(text)
      : Number.NaN;
    return Number.isFinite(number)
      ? { value: number === 0 ? 0 : number }
      : { expected: "a number, such as 3 or 2.5" };
  }
  if (kind === "date") {
    // A date without a time is stored as its UTC midnight, as the catalog's forms and CSV import read one.
    const time = /^\d{4}-\d{2}-\d{2}$/u.test(text)
      ? new Date(`${text}T00:00:00.000Z`).getTime()
      : Number.NaN;
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === text
      ? { value: time }
      : { expected: "a date as YYYY-MM-DD, such as 2026-01-31" };
  }
  if (kind === "boolean") {
    const word = text.toLowerCase();
    return word === "true" || word === "yes"
      ? { value: true }
      : word === "false" || word === "no"
        ? { value: false }
        : { expected: "true or false (or yes or no)" };
  }
  return values.includes(text)
    ? { value: text }
    : {
        expected: `one of the listed values: ${values.filter((value) => value !== "").join(", ")}`,
      };
}

/**
 * The check of the add-fields form's answer: the new fields in row order, or the issues the form
 * shows. `existing` are the collections a link may target and `taken` the names the collection
 * already has, a link's stored `<name>Id` included. A row's default is converted by its kind
 * (`collectionFieldRefusalV1`'s rule: text as typed, a finite number, a boolean, a listed value, a
 * date as its UTC midnight); a link takes none and cannot be required; a required row needs a valid
 * default, and a required date left without one gets the first day of 1970.
 */
export function answerCollectionRowsV1(
  existing: readonly string[],
  taken: readonly string[],
  value: JsonValue,
):
  | { readonly fields: readonly CollectionNewFieldV1[] }
  | { readonly issues: readonly CollectionIssueV1[] } {
  const issues: CollectionIssueV1[] = [];
  const issue = (path: readonly (string | number)[], expected: string): void => {
    issues.push({ path, expected });
  };
  if (!isRecord(value)) return { issues: [{ path: [], expected: "the fields to add" }] };
  const extras = new Map<
    number,
    { readonly required?: true; readonly default?: string | number | boolean }
  >();
  const checked = checkFieldRows(
    value.fields,
    new Set(formKinds(existing).map((option) => option.kind)),
    new Set(taken),
    issue,
    (row, { index, at, kind, values }) => {
      const flag = row.required === undefined || typeof row.required === "boolean";
      const text = row.default === undefined || isText(row.default);
      if (!flag) issue(at("required"), "on or off");
      if (!text) issue(at("default"), "text");
      if (kind === undefined || !flag || !text) return;
      const required = row.required === true;
      const typed = (row.default ?? "") as string;
      if (kind.startsWith("link:")) {
        if (required)
          issue(at("required"), "off: a link takes no default, so it cannot be required");
        if (typed.trim() !== "") issue(at("default"), "empty: a link takes no default");
        return;
      }
      const given =
        rowDefault(kind, values ?? [], typed) ??
        (kind === "date" && required ? { value: 0 } : undefined);
      if (given !== undefined && "expected" in given) issue(at("default"), given.expected);
      else if (given === undefined && required)
        issue(
          at("default"),
          "a default: a required field needs a value for the records that already exist",
        );
      else
        extras.set(index, {
          ...(required ? { required: true as const } : {}),
          ...(given === undefined ? {} : { default: given.value }),
        });
    },
  );
  if (issues.length > 0) return { issues: boundIssues(issues) };
  return {
    fields: checked.map(({ field, index }) => ({
      name: field.name,
      kind: field.kind!,
      ...(field.values === undefined ? {} : { values: field.values }),
      ...extras.get(index),
    })),
  };
}

// ---------------------------------------------------------------------------------------------
// Fills and the review

/** The `fields` fill: one `collection()` descriptor per field; nothing is required. */
function collectionFieldsValueV1(plan: CollectionPlanV1): {
  readonly [name: string]: JsonValue;
} {
  return Object.fromEntries(
    plan.fields.map((field) => {
      const kind = field.kind ?? "text";
      const descriptor: JsonValue = kind.startsWith("link:")
        ? { type: "relationship", collection: kind.slice(5) }
        : kind === "enum"
          ? { type: "enum", values: [...(field.values ?? [])] }
          : { type: kind };
      return [field.name, descriptor];
    }),
  );
}

/**
 * The entries `collection.field.add` takes (`NfCollectionFieldV1`), which a `fields` parameter also
 * holds (`collectionBlueprintFillV1`): per new field its name beside the `collection()` descriptor's
 * members, in the roster's order (`type`, `collection` or `values`, `required`, `default`).
 */
export function collectionFieldAddListV1(
  fields: readonly CollectionNewFieldV1[],
): readonly NfCollectionFieldV1[] {
  return fields.map((field) => ({
    name: field.name,
    type: field.kind.startsWith("link:") ? "relationship" : field.kind,
    ...(field.kind.startsWith("link:") ? { collection: field.kind.slice(5) } : {}),
    ...(field.kind === "enum" ? { values: [...(field.values ?? [])] } : {}),
    ...(field.required === true ? { required: true } : {}),
    ...(field.default === undefined ? {} : { default: field.default }),
  }));
}

/** Field paths and field parameters name stored keys: a link field `owner` is stored as `ownerId`. */
function storedKey(plan: CollectionPlanV1, name: string): string {
  return plan.fields.find((field) => field.name === name)?.kind?.startsWith("link:") === true
    ? `${name}Id`
    : name;
}

/** A settled blueprint plan's one create: its parameters with the name, the fields and the field parameters filled. */
export function collectionBlueprintFillV1(
  plan: CollectionPlanV1 & { readonly name: string; readonly blueprint: CollectionBlueprintV1 },
): SourceTargetBlueprintFillRequestV1 {
  const { blueprint } = plan;
  return {
    blueprint: blueprint.name,
    params: {
      ...blueprint.params,
      [blueprint.collection]: plan.name,
      // A blueprint's fields parameter is an ordered list of named fields.
      [blueprint.fields]: Object.entries(collectionFieldsValueV1(plan)).map(
        ([name, declaration]) => ({
          name,
          ...(declaration as { readonly [member: string]: JsonValue }),
        }),
      ),
      ...Object.fromEntries(
        blueprint.fieldParams.map((param) => [
          param.name,
          storedKey(plan, plan.fieldParams![param.name]!),
        ]),
      ),
    } as Readonly<Record<string, TemplateLiteralJsonV1>>,
  };
}

/**
 * `entries` as one set places them under file pages: each template fill's route placement takes
 * the route file `pageFiles` gives it (the catalog's, `ClassifierCatalogPort.pageFiles`). Without
 * `pageFiles`, and for a fill it gives no file, the placement keeps its path.
 */
export async function withPageFilesV1(
  entries: readonly SourceTargetTemplateSetEntryV1[],
  pageFiles: ClassifierCatalogPort["pageFiles"],
): Promise<SourceTargetTemplateSetEntryV1[]> {
  if (pageFiles === undefined) return [...entries];
  const fills = entries.filter(
    (entry): entry is SourceTargetTemplateFillRequestV1 => "template" in entry,
  );
  const files = await pageFiles(fills);
  return entries.map((entry) => {
    const file = "template" in entry ? files[fills.indexOf(entry)] : undefined;
    return file === undefined || !("template" in entry) || entry.placement.kind !== "route"
      ? entry
      : { ...entry, placement: { ...entry.placement, path: file } };
  });
}

/**
 * The collection fill and its page fills (possibly none) of a settled plan; they save as one
 * create set. `pageFiles`: the catalog's, under which a page is its route file (`withPageFilesV1`).
 */
export async function collectionFillsV1(
  plan: CollectionPlanV1 & { readonly name: string },
  construction: ClassifierConstruction & { readonly newCollection: NewCollectionV1 },
  existing: readonly string[],
  pageFiles?: ClassifierCatalogPort["pageFiles"],
): Promise<{
  readonly collection: SourceTargetTemplateFillRequestV1;
  readonly pages: readonly SourceTargetTemplateFillRequestV1[];
}> {
  const taken = new Set(existing);
  const literal = (value: JsonValue) => ({ kind: "literal" as const, value: value as never });
  // The plan has a title only when the preset has a title slot (`titled`).
  const { titleSlot } = construction.newCollection;
  const collection: SourceTargetTemplateFillRequestV1 = {
    template: construction.template,
    fills: {
      [construction.newCollection.nameSlot]: literal(plan.name),
      [construction.newCollection.fieldsSlot]: literal(collectionFieldsValueV1(plan)),
      ...(plan.title === undefined ? {} : { [titleSlot!]: literal(plan.title) }),
    },
    placement: {
      kind: "new-module",
      path: generatedModulePathV1(COLLECTION_MODULE_DIRECTORY_V1, plan.name, "ts", taken),
    },
  };
  const pages: SourceTargetTemplateFillRequestV1[] = [];
  const stored = (name: string): string => storedKey(plan, name);
  if (listPage(plan)) {
    pages.push({
      template: { library: "CollectionPage" },
      placement: {
        kind: "route",
        path: generatedModulePathV1("src", `${plan.name} CollectionPage`, "tsx", taken),
      },
      fills: {
        collection: literal(plan.name),
        list: {
          kind: "child-template",
          template: { library: "RecordList" },
          fills: {
            titleField: { kind: "field-path", path: [stored(plan.titleField!)] },
            detailField: { kind: "field-path", path: [stored(plan.detailField!)] },
            presentation: literal(plan.presentation!),
            sortDescending: literal(plan.sortDescending!),
            pathname: { kind: "scope-binding", name: "pathname" },
          },
        },
      },
    });
  }
  if (plan.page === "record" || plan.page === "both") {
    pages.push({
      template: { library: "RecordPage" },
      placement: {
        kind: "route",
        path: generatedModulePathV1("src", `${plan.name} RecordPage`, "tsx", taken),
      },
      fills: {
        collection: literal(plan.name),
        detail: {
          kind: "child-template",
          template: { library: "RecordDetail" },
          fills: { id: { kind: "scope-binding", name: "id" } },
        },
      },
    });
  }
  const [placed, ...routed] = (await withPageFilesV1(
    [collection, ...pages],
    pageFiles,
  )) as SourceTargetTemplateFillRequestV1[];
  return { collection: placed!, pages: routed };
}

/**
 * The review question: the collection (name, fields, kinds) and the page (kind, path, title and
 * detail fields). A blueprint uses an existing collection of that name (`existing`) when it has the
 * fields, so its review says so instead of promising a new collection.
 */
export function collectionReviewV1(
  plan: CollectionPlanV1 & { readonly name: string },
  existing: readonly string[] = [],
): string {
  const fields = plan.fields
    .map(
      (field) =>
        `${field.name} (${collectionKindLabelV1(field.kind ?? "text")}${
          field.values === undefined ? "" : `: ${field.values.join(", ")}`
        })`,
    )
    .join(", ");
  if (plan.blueprint !== undefined) {
    const { blueprint } = plan;
    const params = [
      ...blueprint.fieldParams.map((param) => `${param.name} ${plan.fieldParams?.[param.name]}`),
      ...Object.entries(blueprint.params).map(
        ([name, value]) =>
          `${name} ${typeof value === "boolean" ? (value ? "yes" : "no") : JSON.stringify(value)}`,
      ),
    ];
    const collection = existing.includes(plan.name)
      ? `over the existing collection ${plan.name}, which must have ${fields}`
      : `with the new collection ${plan.name} with ${fields}`;
    return `Build ${blueprint.name} (${blueprint.description.trim().replace(/\.$/u, "")}) ${collection}${
      params.length === 0 ? "" : `, and ${params.join(", ")}`
    }? They are saved together.`;
  }
  const path = collectionRoutePathV1(plan.name);
  const pages = [
    ...(listPage(plan)
      ? [
          `a list page at ${path} (title ${plan.titleField}, detail ${plan.detailField}, ${plan.presentation}, ${plan.sortDescending ? "descending" : "ascending"})`,
        ]
      : []),
    ...(plan.page === "record" || plan.page === "both" ? [`a record page at ${path}/:id`] : []),
  ];
  const titled = plan.title === undefined ? "" : `, titled by ${plan.title}`;
  return `Create the collection ${plan.name} with ${fields}${titled}${pages.length === 0 ? ", without a page?" : `, and ${pages.join(" and ")}? They are saved together.`}`;
}

/** Interpretation lines for the trace and a handoff. */
export function collectionInterpretationsV1(plan: CollectionPlanV1): string[] {
  return [
    ...(plan.blueprint === undefined
      ? []
      : [
          `blueprint ${plan.blueprint.name}`,
          ...Object.entries(plan.blueprint.params).map(
            ([name, value]) => `  ${name}: ${JSON.stringify(value)}`,
          ),
          ...Object.entries(plan.fieldParams ?? {}).map(([name, value]) => `  ${name}: ${value}`),
        ]),
    `new collection${plan.name === undefined ? "" : ` ${plan.name}`}`,
    ...plan.fields.map(
      (field) =>
        `  field ${field.name}: ${field.kind === undefined ? "kind not settled" : collectionKindLabelV1(field.kind)}${
          field.values === undefined ? "" : ` (${field.values.join(", ")})`
        }`,
    ),
    ...(plan.title === undefined ? [] : [`  title: ${plan.title}`]),
    ...(plan.page === undefined ? [] : [`  page: ${plan.page}`]),
    ...(plan.titleField === undefined ? [] : [`  titleField: ${plan.titleField}`]),
    ...(plan.detailField === undefined ? [] : [`  detailField: ${plan.detailField}`]),
  ];
}

/**
 * A `Collection` construction's name and fields slots, or a blueprint's `collection` and `fields`
 * parameters with its field parameters over them; and the collections its relationships may target.
 */
export interface NewCollectionV1 {
  readonly nameSlot: string;
  readonly fieldsSlot: string;
  /** A preset's optional title slot. */
  readonly titleSlot?: string;
  readonly targets: readonly string[];
  readonly fieldParams?: readonly {
    readonly name: string;
    readonly doc: string | null;
    readonly kinds?: readonly string[];
  }[];
}

// ---------------------------------------------------------------------------------------------
// Persisted state

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string";
const texts = (value: unknown): value is string[] => Array.isArray(value) && value.every(isText);

/** A plan this module wrote, or undefined when `value` is not one. */
export function ownCollectionPlanV1(value: unknown): CollectionPlanV1 | undefined {
  if (
    !isRecord(value) ||
    !texts(value.suggestions) ||
    !Array.isArray(value.fields) ||
    typeof value.fieldsDone !== "boolean" ||
    typeof value.layoutAsked !== "boolean" ||
    typeof value.pagesDone !== "boolean"
  )
    return undefined;
  const fields: CollectionFieldPlanV1[] = [];
  for (const field of value.fields) {
    if (
      !isRecord(field) ||
      !isText(field.name) ||
      (field.kind !== undefined && !isText(field.kind)) ||
      (field.values !== undefined && !texts(field.values))
    )
      return undefined;
    fields.push({
      name: field.name,
      ...(field.kind === undefined ? {} : { kind: field.kind }),
      ...(field.values === undefined ? {} : { values: field.values }),
    });
  }
  const optionalText = (key: string): boolean => value[key] === undefined || isText(value[key]);
  if (
    !optionalText("name") ||
    !optionalText("taken") ||
    !optionalText("titleField") ||
    !optionalText("detailField") ||
    !optionalText("title")
  )
    return undefined;
  if (value.titled !== undefined && typeof value.titled !== "boolean") return undefined;
  if (
    value.fieldParams !== undefined &&
    (!isRecord(value.fieldParams) || !Object.values(value.fieldParams).every(isText))
  )
    return undefined;
  const blueprint = value.blueprint;
  if (
    blueprint !== undefined &&
    (!isRecord(blueprint) ||
      !isText(blueprint.name) ||
      !isText(blueprint.description) ||
      !isText(blueprint.collection) ||
      !isText(blueprint.fields) ||
      !isRecord(blueprint.params) ||
      !Array.isArray(blueprint.fieldParams) ||
      !blueprint.fieldParams.every(
        (param) =>
          isRecord(param) &&
          isText(param.name) &&
          (param.doc === null || isText(param.doc)) &&
          (param.kinds === undefined || texts(param.kinds)),
      ))
  )
    return undefined;
  if (value.page !== undefined && !(PAGES as readonly unknown[]).includes(value.page))
    return undefined;
  if (
    value.presentation !== undefined &&
    value.presentation !== "table" &&
    value.presentation !== "cards"
  )
    return undefined;
  if (value.sortDescending !== undefined && typeof value.sortDescending !== "boolean")
    return undefined;
  return { ...(value as unknown as CollectionPlanV1), fields };
}
