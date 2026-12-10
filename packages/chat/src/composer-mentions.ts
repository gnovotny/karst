// The `@` picker's rows without a DOM: candidates ranked against the query and grouped into
// sections (Element on page, Files, Components, Routes), and the matched parts of a row's text.
import { catalogPick, filePick, isNodePick, nodePick, type ChatPick } from "./chat-pick";

/** One row: the element picker, a pick it inserts as a chip, or a Pi command (`/`). */
export type MentionOption =
  | {
      readonly key: string;
      readonly kind: "element";
      readonly name: string;
      readonly description: string;
    }
  | {
      readonly key: string;
      readonly kind: "pick";
      readonly pick: ChatPick;
      readonly name: string;
      readonly description?: string;
    }
  | {
      readonly key: string;
      readonly kind: "command";
      readonly name: string;
      readonly description?: string;
    };

/** A group of rows; a list of one section shows no title. */
export interface MentionSection {
  readonly id: "element" | "files" | "components" | "routes" | "commands";
  readonly title: string;
  readonly options: readonly MentionOption[];
}

/** What the picker can offer now; a source left out (undefined) lists nothing. */
export interface MentionSources {
  /** The page's element picker can run for this chat. */
  readonly element?: boolean;
  /** Project-relative source paths. */
  readonly files?: readonly string[];
  /** `karst/catalog` export names with their descriptions. */
  readonly components?: readonly { readonly name: string; readonly description?: string }[];
  /** Route nodes (`route:<fullPath>`) with their names. */
  readonly routes?: readonly { readonly id: string; readonly name: string }[];
  /** The draft's picks: a file, component or route among them is not offered again. */
  readonly attached?: readonly ChatPick[];
}

/** Rows a section lists at most: a query's best few are what a person reads, and past six the
 * query narrows the list faster than scrolling does. */
export const SECTION_ROW_LIMIT = 6;

/** How well a row answers a query, best first. */
export const MatchRank = {
  exact: 0,
  prefix: 1,
  wordPrefix: 2,
  contains: 3,
  description: 4,
  /** Each whitespace-separated term of the query is in the name or the description. */
  terms: 5,
} as const;

/** Combining marks, which NFD splits off a letter (`é` is `e` and U+0301). */
const COMBINING_MARK = /\p{M}/gu;
/** Characters a word starts after: whitespace, `-`, `_`, `.`, `/`. */
const SEPARATOR = /[\s\-_./]/u;
const LOWER_OR_DIGIT = /[\p{Ll}\p{N}]/u;
const UPPER = /\p{Lu}/u;

/**
 * Text folded for matching: each character lower-cased without its diacritics, so `e` finds `é`.
 * For each folded UTF-16 unit, `source` holds the source range it came from (a combining mark
 * joins the character before it), and `wordStarts` the folded offsets where a word begins: the
 * start, after a separator, and an upper-case letter after a lower-case letter or digit
 * (`DataTable` is the words `Data` and `Table`).
 */
interface Folded {
  readonly text: string;
  readonly source: readonly (readonly [number, number])[];
  readonly wordStarts: ReadonlySet<number>;
}

function fold(text: string): Folded {
  let folded = "";
  const source: [number, number][] = [];
  const wordStarts = new Set<number>();
  let at = 0;
  let previous = "";
  for (const character of text) {
    const end = at + character.length;
    const piece = character.normalize("NFD").replace(COMBINING_MARK, "").toLocaleLowerCase();
    if (piece === "")
      for (let unit = source.length - 1; unit >= 0 && source[unit]![1] === at; unit -= 1)
        source[unit] = [source[unit]![0], end];
    else {
      if (
        previous === "" ||
        SEPARATOR.test(previous) ||
        (UPPER.test(character) && LOWER_OR_DIGIT.test(previous))
      )
        wordStarts.add(folded.length);
      for (let unit = 0; unit < piece.length; unit += 1) source.push([at, end]);
      folded += piece;
      previous = character;
    }
    at = end;
  }
  return { text: folded, source, wordStarts };
}

/** The rank of a folded name for a folded, non-empty query, or null when the name lacks it. */
function nameRank(name: Folded, query: string): number | null {
  let hit = name.text.indexOf(query);
  if (hit < 0) return null;
  if (hit === 0) return name.text.length === query.length ? MatchRank.exact : MatchRank.prefix;
  for (; hit >= 0; hit = name.text.indexOf(query, hit + 1))
    if (name.wordStarts.has(hit)) return MatchRank.wordPrefix;
  return MatchRank.contains;
}

/**
 * How well a row answers the query ({@link MatchRank}, lower first); null when it does not. A hit
 * in the name outranks one in the description: exact, prefix, word prefix, contains, then the
 * description, then every term of the query in either. An empty query matches every row at 0.
 */
export function matchRank(
  row: { readonly name: string; readonly description?: string | undefined },
  query: string,
): number | null {
  const wanted = fold(query.trim()).text;
  if (wanted === "") return MatchRank.exact;
  const name = fold(row.name);
  const byName = nameRank(name, wanted);
  if (byName !== null) return byName;
  const description = fold(row.description ?? "").text;
  if (description.includes(wanted)) return MatchRank.description;
  const terms = wanted.split(/\s+/u);
  return terms.length > 1 &&
    terms.every((term) => name.text.includes(term) || description.includes(term))
    ? MatchRank.terms
    : null;
}

/** The rows that match, best first; rows of one rank keep their input order (one bucket per rank). */
export function rankRows<
  T extends { readonly name: string; readonly description?: string | undefined },
>(rows: readonly T[], query: string): T[] {
  const buckets: T[][] = Object.values(MatchRank).map(() => []);
  for (const row of rows) {
    const rank = matchRank(row, query);
    if (rank !== null) buckets[rank]!.push(row);
  }
  return buckets.flat();
}

const basename = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The element picker's row, shown whenever the picker can run: the element is not typed. */
export const ELEMENT_ROW: MentionOption = Object.freeze({
  key: "element",
  kind: "element",
  name: "Select element on page",
  description: "Pick it on the page",
});

/**
 * The `@` picker's sections for `query`, each ranked and at most {@link SECTION_ROW_LIMIT}
 * rows: Element on page first for a bare `@` and last under a query.
 */
export function mentionSections(sources: MentionSources, query: string): readonly MentionSection[] {
  const attached = sources.attached ?? [];
  const paths = new Set(attached.flatMap((pick) => (pick.kind === "file" ? [pick.path] : [])));
  const names = new Set(attached.flatMap((pick) => (pick.kind === "catalog" ? [pick.name] : [])));
  const nodes = new Set(attached.filter(isNodePick).map((pick) => pick.id));
  const files = rankRows(
    (sources.files ?? [])
      .filter((path) => !paths.has(path))
      .map((path) => ({ path, name: basename(path), description: path })),
    query,
  ).map(({ path, name, description }): MentionOption => ({
    key: `file:${path}`,
    kind: "pick",
    pick: filePick(path),
    name,
    description,
  }));
  const components = rankRows(
    (sources.components ?? []).filter(({ name }) => !names.has(name)),
    query,
  ).map(({ name, description }): MentionOption => ({
    key: `catalog:${name}`,
    kind: "pick",
    pick: catalogPick(name),
    name,
    ...(description === undefined || description === "" ? {} : { description }),
  }));
  const routes = rankRows(
    (sources.routes ?? [])
      .filter(({ id }) => !nodes.has(id))
      .map((route) => ({
        ...route,
        path: route.id.startsWith("route:") ? route.id.slice("route:".length) : route.id,
      })),
    query,
  ).map((route): MentionOption => ({
    key: route.id,
    kind: "pick",
    pick: nodePick({ id: route.id, kind: "route", name: route.name }),
    name: route.path,
    ...(route.name === "" ? {} : { description: route.name }),
  }));
  const sections: MentionSection[] = [];
  for (const [id, title, options] of [
    ["files", "Files", files],
    ["components", "Components", components],
    ["routes", "Routes", routes],
  ] as const)
    if (options.length > 0)
      sections.push({ id, title, options: options.slice(0, SECTION_ROW_LIMIT) });
  // The element row leads a bare `@`; under a query the best match leads, as the first row is active.
  if (sources.element === true)
    sections[query.trim() === "" ? "unshift" : "push"]({
      id: "element",
      title: "Element on page",
      options: [ELEMENT_ROW],
    });
  return sections;
}

/** The `/` list: Pi's commands ranked against the query, in one untitled section. */
export function commandSections(
  commands: readonly { readonly name: string; readonly description?: string | undefined }[],
  query: string,
): readonly MentionSection[] {
  const options = rankRows(commands, query).map(({ name, description }): MentionOption => ({
    key: `command:${name}`,
    kind: "command",
    name,
    ...(description === undefined || description === "" ? {} : { description }),
  }));
  return options.length === 0 ? [] : [{ id: "commands", title: "Commands", options }];
}

/** The rows of `sections` in order, as the arrows move through them. */
export function mentionOptions(sections: readonly MentionSection[]): readonly MentionOption[] {
  return sections.flatMap((section) => section.options);
}

/** A run of a row's text, and whether it matches the query. */
export interface MatchSegment {
  readonly text: string;
  readonly match: boolean;
}

/**
 * `text` cut into runs that match the query and runs that do not, for marking: every
 * non-overlapping hit, left to right, found in the folded text as the rank finds it (`e` marks
 * `é`) and mapped back to the source characters.
 */
export function queryMatches(text: string, query: string): readonly MatchSegment[] {
  const needle = fold(query.trim()).text;
  if (needle === "") return [{ text, match: false }];
  const folded = fold(text);
  const segments: MatchSegment[] = [];
  let done = 0;
  for (
    let hit = folded.text.indexOf(needle);
    hit >= 0;
    hit = folded.text.indexOf(needle, hit + needle.length)
  ) {
    const start = Math.max(done, folded.source[hit]![0]);
    const end = folded.source[hit + needle.length - 1]![1];
    if (start > done) segments.push({ text: text.slice(done, start), match: false });
    if (end > start) segments.push({ text: text.slice(start, end), match: true });
    done = Math.max(done, end);
  }
  if (done < text.length) segments.push({ text: text.slice(done), match: false });
  return segments;
}
