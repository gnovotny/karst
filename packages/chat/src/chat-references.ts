// The typed references a message carries beside its text: what each `@label` spelling in the
// message names. The composer writes a spelling where a chip stood; the service renders what it
// names after the text Pi reads (`<karst-context>` and the page block's `Selected` lines). One
// spelling rule serves the composer, the decoder and the transcript, so it lives here. Plain TS.
//
// Example: the draft `make ￼ use the brand colour from ￼` with an element pick and a file pick
// sends `make @Header use the brand colour from @brand.css` with
// `[{kind: "element", spelling: "@Header", selection: 0}, {kind: "file", spelling: "@brand.css",
// path: "src/styles/brand.css"}]`.
//
// A spelling is `@` and a slug: runs of `[A-Za-z0-9_-]` joined by single dots. It stands as a
// whole token when the character before it is not a word character (letters, digits, `_`, `-`,
// `.`, `@`) and the one after it is not a word character either, except a dot that ends the
// sentence: `use @brand.css.` names `@brand.css`.

/** One reference: an index into the message's page selections or nodes, or an identity Karst owns. */
export type HelmReferenceV1 =
  | {
      readonly kind: "element";
      readonly spelling: string;
      /** Index into the message's `pageContext.selections`. */
      readonly selection: number;
    }
  | {
      readonly kind: "node";
      readonly spelling: string;
      /** Index into the message's `applicationNodes`. */
      readonly node: number;
    }
  | { readonly kind: "file"; readonly spelling: string; readonly path: string }
  | { readonly kind: "catalog"; readonly spelling: string; readonly name: string };

/** A message carries at most this many references. */
export const HELM_REFERENCES_MAX = 32;
/** A spelling is at most this many characters, the `@` included. */
export const HELM_REFERENCE_SPELLING_MAX_CHARS = 64;
/** A file reference's project-relative path is at most this many characters. */
export const HELM_REFERENCE_PATH_MAX_CHARS = 4096;
/** A catalog reference's export name is at most this many characters. */
export const HELM_REFERENCE_NAME_MAX_CHARS = 128;

const SPELLING = /^@[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u;
const WORD = /[\p{L}\p{N}_.@-]/u;
const SLUG_CHAR = /[\p{L}\p{N}_-]/u;
/** An `application_read` or catalog export name: an identifier. */
const EXPORT_NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/u;

/** Whether `value` has a spelling's shape and bound. */
export function isReferenceSpelling(value: string): boolean {
  return value.length <= HELM_REFERENCE_SPELLING_MAX_CHARS && SPELLING.test(value);
}

/** Whether `value` names a catalog export. */
export function isCatalogExportName(value: string): boolean {
  return value.length <= HELM_REFERENCE_NAME_MAX_CHARS && EXPORT_NAME.test(value);
}

/** C0 and C1 controls, DEL and the line and paragraph separators: a path holds none. */
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u;

/**
 * Whether `value` is a project-relative path: not empty, no leading or trailing `/`, no `\`, no
 * control character or line separator (it is written on one `<karst-context>` line), and no
 * empty, `.` or `..` segment.
 */
export function isProjectRelativePath(value: string): boolean {
  if (value.length === 0 || value.length > HELM_REFERENCE_PATH_MAX_CHARS) return false;
  if (value.includes("\\") || CONTROL.test(value)) return false;
  return value.split("/").every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

/** Whether the character before index `at` of `text` lets a token start there. */
function startsToken(text: string, at: number): boolean {
  return at === 0 || !WORD.test(text[at - 1]!);
}

/** Whether a token ending before index `end` of `text` ends there. */
function endsToken(text: string, end: number): boolean {
  const next = text[end];
  if (next === undefined) return true;
  if (next === ".") return text[end + 1] === undefined || !SLUG_CHAR.test(text[end + 1]!);
  return !WORD.test(next);
}

/** Where `spelling` first stands as a whole token in `text`; -1 when it does not. */
export function spellingIndex(text: string, spelling: string, from = 0): number {
  for (let at = text.indexOf(spelling, from); at >= 0; at = text.indexOf(spelling, at + 1))
    if (startsToken(text, at) && endsToken(text, at + spelling.length)) return at;
  return -1;
}

/** How many times `spelling` stands as a whole token in `text`. */
export function spellingCount(text: string, spelling: string): number {
  let found = 0;
  let at = text.indexOf(spelling);
  while (at >= 0) {
    if (startsToken(text, at) && endsToken(text, at + spelling.length)) found += 1;
    at = text.indexOf(spelling, at + 1);
  }
  return found;
}

/** Whether text written right after a token's end keeps it a whole token. */
export function tokenMayEndBefore(following: string): boolean {
  return endsToken(` ${following}`, 1);
}

/** Whether text written right before a token keeps it a whole token. */
export function tokenMayStartAfter(preceding: string): boolean {
  return startsToken(preceding, preceding.length);
}

/**
 * The slug of `label`, folded for diacritics: runs outside `[A-Za-z0-9_-]` become `-`, dots stay
 * between runs, and `fallback` stands for a label with none. Cut so `@`, the slug and a `-<n>`
 * suffix of up to three digits fit the spelling bound.
 */
export function referenceSlug(label: string, fallback: string): string {
  const folded = label.normalize("NFD").replace(/\p{M}/gu, "");
  const slug = folded
    .replace(/[^A-Za-z0-9_.-]+/gu, "-")
    .replace(/-{2,}/gu, "-")
    .replace(/\.{2,}/gu, ".")
    .replace(/-?\.-?/gu, ".")
    .replace(/^[.-]+|[.-]+$/gu, "");
  const cut = slug.slice(0, HELM_REFERENCE_SPELLING_MAX_CHARS - 5).replace(/[.-]+$/u, "");
  return cut === "" ? fallback : cut;
}

/**
 * Spellings for `labels` in order: each `@<slug>`, unique among them and standing nowhere in
 * `text` as a whole token, by a `-2`, `-3`, ... suffix (`@Header`, `@Header-2`).
 */
export function uniqueSpellings(
  labels: readonly { readonly label: string; readonly fallback: string }[],
  text: string,
): readonly string[] {
  const taken = new Set<string>();
  return labels.map(({ label, fallback }) => {
    const base = `@${referenceSlug(label, fallback)}`;
    let spelling = base;
    for (let n = 2; taken.has(spelling) || spellingCount(text, spelling) > 0; n += 1)
      spelling = `${base}-${String(n)}`;
    taken.add(spelling);
    return spelling;
  });
}
