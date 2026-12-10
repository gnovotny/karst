/**
 * A readable label from a field or collection key: `dueDate` is "Due date", `first_name` is "First
 * name", `owner` is "Owner"; an all-capitals word keeps its case (`createdAtUTC` is "Created at
 * UTC"), also with a plural `s` or `es` (`pdfURLs` is "Pdf URLs", `OSes` is "OSes"). Letters and
 * digits stay together (`2fa`, `line2`). List column headers, form labels, record details and page
 * headings share it.
 */
export function readableLabel(name: string): string {
  const words = name
    // A capital after a lowercase letter, with any digits between, starts a word: dueDate,
    // line2Total; a capital after a leading digit does not (2FA).
    .replace(/(\p{Ll}\p{N}*)(\p{Lu})/gu, "$1 $2")
    // A capital run, with any digits after it, before a capitalized word ends there (HTTPServer,
    // HTML5Parser), unless what follows is a plural s or es of the run (URLs, OSes).
    .replace(/(\p{Lu}+\p{N}*)(\p{Lu}\p{Ll}+)/gu, (match, run: string, word: string) =>
      /^\p{Lu}e?s$/u.test(word) && !/\p{N}$/u.test(run) ? match : `${run} ${word}`,
    )
    .split(/[\s_$-]+/u)
    .filter(Boolean)
    .map((word) =>
      /^[\p{Lu}\p{N}]*\p{Lu}[\p{Lu}\p{N}]*(?:e?s)?$/u.test(word) &&
      /\p{Lu}.*\p{Lu}|\p{Lu}\p{N}|\p{N}\p{Lu}/u.test(word)
        ? word
        : word.toLowerCase(),
    );
  const text = words.join(" ");
  return text === "" ? name : text[0]!.toUpperCase() + text.slice(1);
}

/**
 * The plural of `readableLabel(name)` by plain English rules: `task` is "Tasks", `inbox` is
 * "Inboxes", `category` is "Categories", `status` stays "Status". A label ending in `s` stays; `es`
 * follows `x`, `z`, `ch` or `sh`; a consonant then lowercase `y` becomes `ies`; else `s`. The last
 * word's common irregular plurals (`person` is "People") and uncountable or already plural nouns
 * (`people`, `equipment`, `staff`) come from a short list. List page headings and their links share
 * it.
 */
export function pluralLabel(name: string): string {
  const label = readableLabel(name);
  const cut = label.lastIndexOf(" ") + 1;
  const last = label.slice(cut);
  const lower = last.toLowerCase();
  if (UNCHANGED_PLURALS.has(lower)) return label;
  const irregular = IRREGULAR_PLURALS[lower];
  if (irregular !== undefined) {
    return (
      label.slice(0, cut) +
      (last[0] === lower[0] ? irregular : irregular[0]!.toUpperCase() + irregular.slice(1))
    );
  }
  if (/s$/iu.test(label)) return label;
  if (/(?:[xz]|[cs]h)$/iu.test(label)) return `${label}es`;
  if (/[b-df-hj-np-tv-z]y$/u.test(label)) return `${label.slice(0, -1)}ies`;
  return `${label}s`;
}

/**
 * The singular of a collection key, `pluralLabel`'s rules read backwards on its last word: `recipes`
 * is `recipe`, `categories` `category`, `boxes` and `classes` `box` and `class`, `people` `person`;
 * a key ending in `ss`, `us` or `is` (`status`), or not in `s`, and the uncountable list (`staff`)
 * stay. It names a relationship to the collection, such as `recipe` for `recipes`.
 */
export function singularKey(name: string): string {
  // The last word: from its last capital, or after its last `_` or `-`.
  const cut = Math.max(0, name.search(/(?:\p{Lu}|(?<=[_-]))[^\p{Lu}_-]*$/u));
  const last = name.slice(cut);
  const lower = last.toLowerCase();
  const irregular = Object.entries(IRREGULAR_PLURALS).find(([, plural]) => plural === lower);
  if (irregular !== undefined) {
    const [singular] = irregular;
    return (
      name.slice(0, cut) +
      (last[0] === lower[0] ? singular : singular[0]!.toUpperCase() + singular.slice(1))
    );
  }
  if (UNCHANGED_PLURALS.has(lower)) return name;
  // A vowel before `uses` (houses, causes) and `kies`/`vies` (cookies, movies) drop only the `s`.
  if (/[aeiou]uses$/iu.test(name) || /[kv]ies$/iu.test(name)) return name.slice(0, -1);
  if (/[b-df-hj-np-tv-z]ies$/iu.test(name)) return `${name.slice(0, -3)}y`;
  if (/(?:[xz]|[cs]h|ss|us)es$/iu.test(name)) return name.slice(0, -2);
  if (/(?:ss|us|is)$/iu.test(name) || !/s$/iu.test(name)) return name;
  return name.length === 1 ? name : name.slice(0, -1);
}

/** Irregular plurals of a label's last word, by its lowercase form. */
const IRREGULAR_PLURALS: Readonly<Record<string, string>> = {
  person: "people",
  child: "children",
  man: "men",
  woman: "women",
  mouse: "mice",
  foot: "feet",
  tooth: "teeth",
  goose: "geese",
};

/** Last words whose plural is themselves: uncountable, or already plural without an `s`. */
const UNCHANGED_PLURALS: ReadonlySet<string> = new Set([
  "people",
  "children",
  "men",
  "women",
  "equipment",
  "information",
  "feedback",
  "staff",
  "data",
  "metadata",
  "media",
  "software",
  "hardware",
  "furniture",
  "luggage",
  "baggage",
  "mail",
  "research",
  "music",
  "sheep",
  "fish",
  "deer",
  "series",
  "species",
  "news",
]);
