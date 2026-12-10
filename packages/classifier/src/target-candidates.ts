// Target candidates as the options of one classifier Choice. Candidates are
// ordered by word match with the user's words and packed within the classifier's limits beside what the
// caller's question already holds; excerpts shrink before a candidate is left out. Element
// candidates also group by the component they are written in, for the question that follows
// "none of these". Page evidence, when a request has it, ranks candidates by what the page showed. Nothing here asks the classifier: the resolve_target port and the classifier controller each ask
// in their own request. Declarations whose value the classifier may change are a family of their own, read
// through the catalog's value facts.
import type { SourceComponentRefV1 } from "@karst/authoring-surface/source-facts";
import { authoredSiteRefKey, type AuthoredSiteAddress } from "@karst/atlas";

import type { SourceCandidateV1 } from "@karst/authoring-surface/source-candidates";
import type { HostDeclarationFactsV1 } from "./host-types.js";
import {
  classifierQuestionRoom,
  type ClassifierChoiceQuestion,
  type ClassifierConfiguration,
} from "./client.js";
import type { ClassifierCatalogRefusal } from "./construction-pool.js";
import { buildClassifierSpanPool } from "./spans.js";

/** An excerpt or a contents listing is never cut below this many UTF-16 code units; options are left out instead. */
export const CANDIDATE_OPTION_MIN_CHARS_V1 = 60;
/** Bound of a component option's contents listing, in UTF-16 code units. */
const CANDIDATE_GROUP_LISTING_CHARS_V1 = 480;

export const TARGET_SITE_INSTRUCTIONS_V1 =
  "The description names one place in an application's source code. Choose the listed source site it refers to, or none.";
/** An enclosing element's excerpt also holds the text of the elements inside it. */
export const TARGET_ELEMENT_INSTRUCTIONS_V1 =
  "The description names one JSX element in an application's source code. Choose the listed element it refers to, or none. " +
  "An element's source includes the elements written inside it: when several listed elements contain what the description names, " +
  "choose the innermost element that the description names.";
export const TARGET_SITE_NONE_V1 =
  "None of the listed source sites is the one the description refers to.";
export const TARGET_COMPONENT_INSTRUCTIONS_V1 =
  "The description names one JSX element in an application's source code. Each option lists JSX elements written in one component, " +
  "with the text they render. Choose the option whose elements include the one the description refers to, or none.";
export const TARGET_COMPONENT_NONE_V1 =
  "No listed option holds the element the description refers to.";

/** What a packed Choice has to fit beside. */
export interface CandidateChoiceBudgetV1 {
  /** The classifier's limits: options per Choice, and estimated tokens for the state plus one question and for a whole request. */
  readonly limits: Pick<
    ClassifierConfiguration,
    "maxChoiceOptions" | "maxStateAndQuestionTokens" | "maxRequestTokens"
  >;
  /** The state the question is sent with. */
  readonly state: unknown;
  /** The question's id in its request, which the whole-request bound counts. */
  readonly id: string;
  /** The question without the packed options: its instructions and the caller's other options. */
  readonly question: ClassifierChoiceQuestion;
}

interface PackedOptionV1<T> {
  readonly key: string;
  readonly item: T;
  /** The criterion classifier reads for `key`. */
  readonly criterion: string;
}

export interface PackedOptionsV1<T> {
  /** The options that fit, most likely first. */
  readonly options: readonly PackedOptionV1<T>[];
  /** What did not fit, in the same order. */
  readonly rest: readonly T[];
}

/** JSX elements written in one component, or every element written outside any component. */
export interface CandidateGroupV1 {
  /** Absent for the group of elements outside any component. */
  readonly component?: SourceComponentRefV1;
  readonly candidates: readonly SourceCandidateV1[];
}

const UTF8 = new TextEncoder();
const bytes = (text: string): number => UTF8.encode(text).length;

/**
 * `text` cut to `chars` UTF-16 code units, never inside a surrogate pair, with "…" for the cut. A
 * cut that would not make the text smaller in UTF-8 leaves it whole, so a smaller bound never
 * costs more.
 */
function clip(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const last = text.charCodeAt(chars - 1);
  const cut = `${text.slice(0, last >= 0xd800 && last <= 0xdbff ? chars - 1 : chars)}…`;
  return bytes(cut) < bytes(text) ? cut : text;
}

/** Lower-case words between single spaces; a camelCase or PascalCase name is its words. */
function words(text: string): string {
  return ` ${text
    .replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "")
    .join(" ")} `;
}

/**
 * What the page showed of a candidate: the texts it rendered, whether a
 * rendering was in the viewport, whether its component was mounted, and whether the user selected
 * it. Rendered texts are observed content from the page-evidence rendering (`renderPageEvidenceV1`).
 */
export interface CandidateShownV1 {
  /** Distinct rendered texts, in snapshot order. */
  readonly texts: readonly string[];
  readonly inViewport: boolean;
  /** Written in a component mounted on the page, rendered or not (a closed dialog). */
  readonly mounted: boolean;
  readonly selected: boolean;
  /** The `@` spellings the message names the user's picks of it by. */
  readonly spellings?: readonly string[];
}
/** A rendered text as an option quotes it. */
export const CANDIDATE_SHOWN_TEXT_CHARS_V1 = 80;

/** Viewport, then rendered, then mounted: the page's order among candidates with the same word match. */
const presence = (shown: CandidateShownV1 | undefined): number =>
  shown === undefined
    ? 0
    : shown.inViewport
      ? 3
      : shown.texts.length > 0
        ? 2
        : shown.mounted
          ? 1
          : 0;

/**
 * Candidates with the most matched description spans first; ties keep their order, or with page
 * evidence (`shown`) take the page's order first. A span matches when its words occur together in
 * the candidate's label, tag, component name, full excerpt or a text the page rendered for it, so
 * a phrase counts once for itself and once for each shorter span inside it.
 */
function ordered(
  description: string,
  candidates: readonly SourceCandidateV1[],
  shown?: (candidate: SourceCandidateV1) => CandidateShownV1 | undefined,
): readonly SourceCandidateV1[] {
  const phrases = [...new Set(buildClassifierSpanPool(description).spans.map(words))].filter(
    (phrase) => phrase.trim() !== "",
  );
  const scored = candidates.map((candidate) => {
    const page = shown?.(candidate);
    const text = words(
      [
        candidate.label,
        candidate.kind === "jsx-site" ? (candidate.tag ?? "") : "",
        candidate.component?.name ?? "",
        candidate.excerpt,
        ...(page?.texts ?? []),
      ].join(" "),
    );
    return {
      candidate,
      score: phrases.filter((phrase) => text.includes(phrase)).length,
      presence: presence(page),
    };
  });
  // Array sort is stable.
  return scored
    .sort((left, right) => right.score - left.score || right.presence - left.presence)
    .map((row) => row.candidate);
}

/** What an option adds for a candidate the page showed or the user selected; "" for none. */
export function candidateShownTextV1(shown: CandidateShownV1 | undefined): string {
  if (shown === undefined) return "";
  const [first, ...more] = shown.texts;
  const named = (shown.spellings ?? []).join(" and ");
  return [
    shown.selected
      ? `, selected by the user on the page${named === "" ? "" : ` and named ${named} in the request`}`
      : "",
    first === undefined
      ? ""
      : `, shown on the page as ${JSON.stringify(clip(first, CANDIDATE_SHOWN_TEXT_CHARS_V1))}` +
        (more.length === 0
          ? ""
          : ` and ${more.length} other ${more.length === 1 ? "text" : "texts"}`),
  ].join("");
}

const identity = (candidate: SourceCandidateV1): string =>
  JSON.stringify([
    candidate.kind,
    candidate.label,
    candidate.module.path,
    candidate.component?.name ?? null,
    candidate.excerpt,
  ]);
const ordinal = (position: number): string => {
  const tens = position % 100;
  return `${position}${tens >= 11 && tens <= 13 ? "th" : (["th", "st", "nd", "rd"][position % 10] ?? "th")}`;
};

/**
 * What tells apart candidates that would read the same as options of one question: "" for a
 * candidate nothing else reads like. Look-alikes first take the element that encloses each, when
 * those differ; the ones still alike take their position among themselves, in the order given
 * (the facts' order, which is source order). `reads` is what an option says of a candidate before
 * this fact; by default the kind, label, module, component and whole excerpt a criterion holds.
 */
export function candidateDistinctionsV1(input: {
  /** The candidates offered together, in source order. */
  readonly candidates: readonly SourceCandidateV1[];
  /** Every JSX candidate of the facts, to name an enclosing element that is not itself offered; `candidates` when omitted. */
  readonly all?: readonly SourceCandidateV1[];
  readonly reads?: (candidate: SourceCandidateV1) => string;
}): ReadonlyMap<SourceCandidateV1, string> {
  const reads = input.reads ?? identity;
  const labels = new Map(
    (input.all ?? input.candidates).flatMap((candidate) =>
      "rosterId" in candidate.address
        ? [[authoredSiteRefKey(candidate.address.ref), candidate.label] as const]
        : [],
    ),
  );
  const enclosing = (candidate: SourceCandidateV1): string => {
    const label =
      candidate.kind === "jsx-site" && candidate.parent !== null
        ? labels.get(authoredSiteRefKey(candidate.parent.ref))
        : undefined;
    return label === undefined ? "" : `inside ${label}`;
  };
  const groups = new Map<string, SourceCandidateV1[]>();
  for (const candidate of input.candidates)
    groups.set(reads(candidate), [...(groups.get(reads(candidate)) ?? []), candidate]);
  const marks = new Map<SourceCandidateV1, string>(
    input.candidates.map((candidate) => [candidate, ""]),
  );
  for (const alike of groups.values()) {
    if (alike.length === 1) continue;
    const told = new Set(alike.map(enclosing)).size > 1;
    const still = new Map<string, SourceCandidateV1[]>();
    for (const candidate of alike) {
      const mark = told ? enclosing(candidate) : "";
      still.set(mark, [...(still.get(mark) ?? []), candidate]);
    }
    for (const [mark, same] of still)
      same.forEach((candidate, index) =>
        marks.set(
          candidate,
          [
            mark,
            same.length === 1
              ? ""
              : `the ${ordinal(index + 1)} of ${same.length} alike in source order`,
          ]
            .filter((part) => part !== "")
            .join(", "),
        ),
      );
  }
  return marks;
}

/**
 * The longest prefix of `items` that fits the budget as options, each criterion's body cut to one
 * shared bound between `maxChars` and CANDIDATE_OPTION_MIN_CHARS_V1. The bound shrinks before an
 * item is left out, and the options kept get the largest bound they fit. The size check is the
 * client's (`classifierQuestionRoom`): the question alone in a request beside the state.
 */
function pack<T>(
  items: readonly T[],
  maxChars: number,
  budget: CandidateChoiceBudgetV1,
  key: (item: T, index: number) => string,
  criterion: (item: T, chars: number) => string,
): PackedOptionsV1<T> {
  const room =
    classifierQuestionRoom(budget.limits, budget.state, budget.id) -
    bytes(JSON.stringify(budget.question));
  const slots = Math.max(
    0,
    Math.min(
      items.length,
      budget.limits.maxChoiceOptions - Object.keys(budget.question.criteria).length,
    ),
  );
  // One option adds `,"key":"criterion"` to the question.
  const cost = (index: number, chars: number): number =>
    2 +
    bytes(JSON.stringify(key(items[index]!, index))) +
    bytes(JSON.stringify(criterion(items[index]!, chars)));
  // A cost never falls as the bound grows, so the options that fit at the floor are all that fit at any bound.
  let count = 0;
  for (let used = 0; count < slots; count += 1) {
    used += cost(count, CANDIDATE_OPTION_MIN_CHARS_V1);
    if (used > room) break;
  }
  const fits = (chars: number): boolean => {
    let used = 0;
    for (let index = 0; index < count; index += 1)
      if ((used += cost(index, chars)) > room) return false;
    return true;
  };
  let chars = maxChars;
  if (!fits(maxChars)) {
    chars = CANDIDATE_OPTION_MIN_CHARS_V1;
    for (let over = maxChars; over - chars > 1;) {
      const middle = Math.floor((chars + over) / 2);
      if (fits(middle)) chars = middle;
      else over = middle;
    }
  }
  return Object.freeze({
    options: Object.freeze(
      items
        .slice(0, count)
        .map((item, index) =>
          Object.freeze({ key: key(item, index), item, criterion: criterion(item, chars) }),
        ),
    ),
    rest: Object.freeze(items.slice(count)),
  });
}

/**
 * `candidates` as options of the budget's question: ordered by word match between the
 * description's spans and each candidate, then as many as fit the classifier's limits beside the question's
 * own options and the state. Excerpts shrink together before a candidate goes to `rest`. The
 * order only ranks: `rest` holds every candidate that is not an option. Candidates that would read
 * the same carry what tells them apart (`candidateDistinctionsV1`).
 */
export function orderAndPackCandidates(input: {
  /** The user's words for the target. */
  readonly description: string;
  readonly candidates: readonly SourceCandidateV1[];
  readonly budget: CandidateChoiceBudgetV1;
  /** Option key of the candidate at a packed position; `c1`, `c2`, … when omitted. Keys count in the budget. */
  readonly key?: (candidate: SourceCandidateV1, index: number) => string;
  /** What tells look-alikes apart, when the caller also shows it elsewhere; computed over `candidates` when omitted. */
  readonly distinctions?: ReadonlyMap<SourceCandidateV1, string>;
  /** Page evidence: it ranks candidates and its rendered text and selection are said in their options. */
  readonly shown?: (candidate: SourceCandidateV1) => CandidateShownV1 | undefined;
}): PackedOptionsV1<SourceCandidateV1> {
  const distinctions =
    input.distinctions ?? candidateDistinctionsV1({ candidates: input.candidates });
  const longest = input.candidates.reduce(
    (most, candidate) => Math.max(most, candidate.excerpt.length),
    CANDIDATE_OPTION_MIN_CHARS_V1,
  );
  return pack(
    ordered(input.description, input.candidates, input.shown),
    longest,
    input.budget,
    input.key ?? ((_candidate, index) => `c${index + 1}`),
    (candidate, chars) => {
      const kind = candidate.kind === "jsx-site" ? "JSX element" : candidate.kind;
      const owner =
        candidate.component === undefined ? "" : ` inside component ${candidate.component.name}`;
      const mark = distinctions.get(candidate) ?? "";
      const page = candidateShownTextV1(input.shown?.(candidate));
      return `${kind} ${candidate.label} in ${candidate.module.path}${owner}${mark === "" ? "" : `, ${mark}`}${page}:\n${clip(candidate.excerpt, chars)}`;
    },
  );
}

/**
 * Element candidates grouped by the component they are written in, plus one group for elements
 * outside any component, as options of the budget's question. Each option lists its distinct
 * elements as a tag and the text it renders, the best word matches first, bounded by
 * CANDIDATE_GROUP_LISTING_CHARS_V1; listings shrink together before a group goes to `rest`.
 */
export function packCandidateGroups(input: {
  readonly description: string;
  /** JSX element candidates. */
  readonly candidates: readonly SourceCandidateV1[];
  /** The text an element renders, when its source holds any (the semantic JSX preview's text). */
  readonly text: (candidate: SourceCandidateV1) => string | undefined;
  readonly budget: CandidateChoiceBudgetV1;
  /** Option key of the group at a packed position; `g1`, `g2`, … when omitted. */
  readonly key?: (group: CandidateGroupV1, index: number) => string;
}): PackedOptionsV1<CandidateGroupV1> {
  // Groups in the order of their best match; each group's elements stay in match order.
  const members = new Map<
    string,
    { component?: SourceComponentRefV1; candidates: SourceCandidateV1[] }
  >();
  for (const candidate of ordered(input.description, input.candidates)) {
    const id =
      candidate.component === undefined
        ? ""
        : JSON.stringify([candidate.component.path, candidate.component.name]);
    const group =
      members.get(id) ??
      (candidate.component === undefined
        ? { candidates: [] }
        : { component: candidate.component, candidates: [] });
    members.set(id, group);
    group.candidates.push(candidate);
  }
  // `{…}` stands for an expression child; a text of only those names nothing the user wrote.
  const literal = (candidate: SourceCandidateV1): string | undefined => {
    const text = input.text(candidate);
    return text === undefined || text.replace(/\{…\}/gu, "").trim() === "" ? undefined : text;
  };
  // An element's text includes its children's. The listing gives a text to the innermost element that has it.
  const outer = new Set<string>();
  for (const candidate of input.candidates) {
    if (
      candidate.kind === "jsx-site" &&
      candidate.parent !== null &&
      literal(candidate) !== undefined
    )
      outer.add(authoredSiteRefKey(candidate.parent.ref));
  }
  const entry = (candidate: SourceCandidateV1): string => {
    const text =
      "rosterId" in candidate.address && !outer.has(authoredSiteRefKey(candidate.address.ref))
        ? literal(candidate)
        : undefined;
    return text === undefined ? candidate.label : `${candidate.label} ${JSON.stringify(text)}`;
  };
  const listing = new Map<CandidateGroupV1, string>();
  const groups = [...members.values()].map((group) => {
    const frozen: CandidateGroupV1 = Object.freeze({
      ...group,
      candidates: Object.freeze(group.candidates),
    });
    listing.set(frozen, [...new Set(group.candidates.map(entry))].join(", "));
    return frozen;
  });
  return pack(
    groups,
    CANDIDATE_GROUP_LISTING_CHARS_V1,
    input.budget,
    input.key ?? ((_group, index) => `g${index + 1}`),
    (group, chars) =>
      `${
        group.component === undefined
          ? "JSX elements written outside any component"
          : `JSX elements written in component ${group.component.name} in ${group.component.path}`
      }:\n${clip(listing.get(group)!, chars)}`,
  );
}

/**
 * A declaration whose value the classifier may change, beside the element candidates: a declaration
 * candidate whose value facts the catalog reads, outside every template instance, in a module the
 * target may write. `key` is `d<n>` by its place among them in the facts' order, so a resumed turn
 * names the same declaration at one basis.
 */
export interface DeclarationCandidateV1 {
  readonly key: string;
  readonly candidate: Extract<SourceCandidateV1, { readonly kind: "declaration" }>;
  readonly facts: HostDeclarationFactsV1;
  /** What the user's form shows: `PAGE_SIZE = 20 in src/app.tsx`, `count, setCount starts at 0 in Counter (src/counter.tsx)`. */
  readonly label: string;
  /** The declaration without its value, for sentences that say the value apart: `PAGE_SIZE in src/app.tsx`. */
  readonly name: string;
  /** The value as written, clipped to `DECLARATION_LITERAL_CHARS`: `20`, `"Orders"`. */
  readonly literal: string;
  /** What a classifier question says of it, with its source. */
  readonly description: string;
}

/** The longest literal a label shows; a longer one keeps this prefix and ends with "…". */
export const DECLARATION_LITERAL_CHARS = 40;

/** A value declaration a template instance owns: never a candidate of its own, it is listed in what the instance contains. */
export interface HeldDeclarationV1 {
  readonly instance: string;
  readonly label: string;
}

/**
 * The declaration family of `candidates`, each read once through `facts` (the catalog port's
 * `declarationFacts`) at its roster address, and the value declarations template instances own
 * (`held`). A refused read ends the family with that refusal.
 */
export async function declarationCandidatesV1(
  candidates: readonly SourceCandidateV1[],
  facts: (
    address: AuthoredSiteAddress,
  ) => Promise<HostDeclarationFactsV1 | undefined | ClassifierCatalogRefusal>,
): Promise<
  | {
      readonly family: readonly DeclarationCandidateV1[];
      readonly held: readonly HeldDeclarationV1[];
    }
  | ClassifierCatalogRefusal
> {
  const family: DeclarationCandidateV1[] = [];
  const held: HeldDeclarationV1[] = [];
  for (const candidate of candidates) {
    if (candidate.kind !== "declaration" || !("rosterId" in candidate.address)) continue;
    const read = await facts(candidate.address);
    if (read !== undefined && "refused" in read) return read;
    if (read === undefined) continue;
    const { value } = read;
    const written = value.kind === "string" ? JSON.stringify(value.value) : String(value.value);
    const literal =
      written.length <= DECLARATION_LITERAL_CHARS
        ? written
        : `${written.slice(0, DECLARATION_LITERAL_CHARS - 1)}…`;
    const where =
      candidate.component === undefined
        ? candidate.module.path
        : `${candidate.component.name} (${candidate.module.path})`;
    const label = `${candidate.label} ${read.form === "signal" ? "starts at" : "="} ${literal} in ${where}`;
    if (read.instance !== undefined) {
      held.push({ instance: read.instance, label });
      continue;
    }
    if (!read.writable) continue;
    family.push({
      key: `d${family.length}`,
      candidate,
      facts: read,
      label,
      name: `${candidate.label} in ${where}`,
      literal,
      description: `the ${read.form === "signal" ? "signal" : "constant"} ${label}, written as:\n${candidate.excerpt}`,
    });
  }
  return { family, held };
}
