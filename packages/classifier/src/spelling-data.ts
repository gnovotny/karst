/**
 * The English spell-check data: exactly these files of the four
 * `@cspell/dict-*` packages, and none of cspell's other bundled dictionaries. A workspace checkout
 * reads them from the installed packages; the release assembler copies them, gunzipped, to
 * `dist/spelling/<name>`, which the release reaches through its `#karst-spelling/*` import.
 *
 * Plain data with erasable types only: `assemble-release.mjs` imports this file directly.
 */
export interface SpellingDataFile {
  /** File name under the release's `dist/spelling/`. */
  readonly name: string;
  readonly package: string;
  /** Path inside the package. */
  readonly path: string;
  /** The package file is gzip; the release copy is not. */
  readonly gzip?: true;
}

export const SPELLING_DATA_FILES: readonly SpellingDataFile[] = [
  { name: "en_US.cspell-ext.json", package: "@cspell/dict-en_us", path: "cspell-ext.json" },
  { name: "en_US.trie", package: "@cspell/dict-en_us", path: "en_US.trie.gz", gzip: true },
  {
    name: "dict-en.json",
    package: "@cspell/dict-en-common-misspellings",
    path: "dict/dict-en.json",
  },
  {
    name: "dict-en-us.json",
    package: "@cspell/dict-en-common-misspellings",
    path: "dict/dict-en-us.json",
  },
  { name: "companies.txt", package: "@cspell/dict-companies", path: "dict/companies.txt" },
  {
    name: "softwareTerms.txt",
    package: "@cspell/dict-software-terms",
    path: "dict/softwareTerms.txt.gz",
    gzip: true,
  },
  {
    name: "software-tools.txt",
    package: "@cspell/dict-software-terms",
    path: "dict/software-tools.txt",
  },
  { name: "webServices.txt", package: "@cspell/dict-software-terms", path: "dict/webServices.txt" },
  {
    name: "computing-acronyms.txt",
    package: "@cspell/dict-software-terms",
    path: "dict/computing-acronyms.txt",
  },
  {
    name: "coding-compound-terms.txt",
    package: "@cspell/dict-software-terms",
    path: "dict/coding-compound-terms.txt",
  },
  {
    name: "cspell-corrections.yaml",
    package: "@cspell/dict-software-terms",
    path: "dict/cspell-corrections.yaml",
  },
];

/** The packages whose files are listed above; their licence files join the release notices. */
export const SPELLING_DATA_PACKAGES: readonly string[] = [
  ...new Set(SPELLING_DATA_FILES.map((file) => file.package)),
];

/** Attribution the release notices carry beside a package's licence (CC BY-SA 4.0 §3(a)). */
export const SPELLING_DATA_ATTRIBUTIONS: Readonly<Record<string, string>> = {
  "@cspell/dict-en-common-misspellings":
    'Source: Wikipedia, "Lists of common misspellings" ' +
    "(https://en.wikipedia.org/wiki/Wikipedia:Lists_of_common_misspellings and " +
    "https://en.wikipedia.org/wiki/Wikipedia:Lists_of_common_misspellings/For_machines), " +
    "compiled by the CSpell project (https://github.com/streetsidesoftware/cspell-dicts), " +
    "licensed CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Copied unmodified.",
};
