import { catalogVariants } from "./element-edits.js";
import { classifierLowerWords, classifierStopWord } from "./spans.js";

/** An element as the look-alike rule reads it. */
export interface WordRivalElement {
  readonly key: string;
  /** The tag as written (`CardDescription`); a fragment has none. */
  readonly tag?: string;
  /** The keys of the elements that hold it. */
  readonly within: readonly string[];
}

/** The element the single path settled on, with the names a request may call it by. */
export interface WordRivalPick extends WordRivalElement {
  /** Its shown text. */
  readonly text?: string;
  /** The catalog component it renders as (`Button`). */
  readonly catalog?: string;
  /** The component it is written in. */
  readonly component?: string;
  /** The tags of its holders. */
  readonly holderTags: readonly string[];
}

/**
 * Words that name a part or a property of the element they stand beside (its text, its label,
 * its colour), never another element: "the Submit button text" is the button's text.
 */
const PART_WORDS: ReadonlySet<string> = new Set([
  "text",
  "label",
  "background",
  "bg",
  "border",
  "outline",
  "colour",
  "color",
  "size",
  "font",
  "icon",
  "placeholder",
  "shadow",
  "width",
  "height",
  "variant",
  "style",
  "case",
]);

/** Quoted text, double or single, straight or curly: a new value, not a name. An apostrophe inside a word opens nothing. */
const QUOTED = /"[^"]*"|“[^”]*”|(?<![\p{L}\p{N}])'[^']*'(?![\p{L}\p{N}])|‘[^’]*’/gu;

/**
 * The elements of `others` a request word names by their tag that the pick does not account for
 * (`wordRivals`). The word stands next to a whole word of the pick's own names (its shown text,
 * its tag, the catalog component it renders as), so it is part of what names the pick, not
 * another thing the request names (a second target, a move's destination). It is no stop word,
 * no part word (`PART_WORDS`), and no word of those names, of the variants of the catalog
 * component it renders as ("the button link style"), its written-in component or a holder's tag
 * ("the card's button"). Quoted text is a new value, not a name. A rival's tag
 * names it by its last word (`CardDescription`: description), and the pick, its holders and
 * what it holds are never rivals. Of the rivals, the ones sharing the most holders with the
 * pick: "the Report an issue description text" settled on the Description field's text area
 * names that card's `CardDescription`, not every card's.
 */
export function classifierWordRivals(
  message: string,
  pick: WordRivalPick,
  others: readonly WordRivalElement[],
): string[] {
  const names = new Set([
    ...classifierLowerWords(pick.text ?? ""),
    ...classifierLowerWords(pick.tag ?? ""),
    ...classifierLowerWords(pick.catalog ?? ""),
  ]);
  const explained = new Set([
    ...names,
    ...[...catalogVariants(pick.catalog)].flatMap((value) => classifierLowerWords(value)),
    ...classifierLowerWords(pick.component ?? ""),
    ...pick.holderTags.flatMap((tag) => classifierLowerWords(tag)),
  ]);
  const said = classifierLowerWords(message.replace(QUOTED, " "));
  const unexplained = new Set(
    said.filter(
      (word, at) =>
        !explained.has(word) &&
        !PART_WORDS.has(word) &&
        !classifierStopWord(word) &&
        (names.has(said[at - 1] ?? "") || names.has(said[at + 1] ?? "")),
    ),
  );
  if (unexplained.size === 0) return [];
  const rivals = others.flatMap((other) =>
    other.key === pick.key ||
    pick.within.includes(other.key) ||
    other.within.includes(pick.key) ||
    !unexplained.has(classifierLowerWords(other.tag ?? "").at(-1) ?? "")
      ? []
      : [{ key: other.key, shared: other.within.filter((at) => pick.within.includes(at)).length }],
  );
  const nearest = Math.max(0, ...rivals.map((row) => row.shared));
  return rivals.filter((row) => row.shared === nearest).map((row) => row.key);
}
