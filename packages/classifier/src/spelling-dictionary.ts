// Builds the English spell-check dictionary from the files in `spelling-data.ts`. Only the
// spell-check module's loader imports this module, dynamically, on the first check.
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import {
  createCollection,
  createInlineSpellingDictionary,
  createSpellingDictionary,
  createSpellingDictionaryFromTrieFile,
  type SpellingDictionary,
  type SpellingDictionaryCollection,
} from "cspell-dictionary";
import { parse as parseYaml } from "yaml";

import { SPELLING_DATA_FILES } from "./spelling-data.js";

declare const __KARST_PACKAGED_SPELLING__: boolean | undefined;

/** The release carries the data in `dist/spelling/`; a workspace checkout reads the packages. */
const PACKAGED_SPELLING =
  typeof __KARST_PACKAGED_SPELLING__ !== "undefined" && __KARST_PACKAGED_SPELLING__ === true;

/** Reads one file of `SPELLING_DATA_FILES` by its `name`, as text. */
export type SpellingDataReader = (name: string) => Promise<string>;

/** Every dictionary the collection holds: English, common misspellings, companies and software terms. */
export const ENGLISH_DICTIONARY_NAMES = Object.freeze([
  "en_us",
  "en-common-misspellings",
  "en-us-common-misspellings",
  "companies",
  "softwareTerms",
  "software-tools",
  "web-services",
  "computing-acronyms",
  "coding-compound-terms",
  "software-term-suggestions",
]);

function packagedReader(): SpellingDataReader {
  return async (name) => {
    const specifier = `#karst-spelling/${name}`;
    // Edge's packaged ESM loader has no import.meta.resolve; the package import map is the same.
    const url =
      typeof import.meta.resolve === "function"
        ? import.meta.resolve(specifier)
        : createRequire(import.meta.url).resolve(specifier);
    return readFile(url.startsWith("file:") ? fileURLToPath(url) : url, "utf8");
  };
}

function workspaceReader(): SpellingDataReader {
  const require = createRequire(import.meta.url);
  return async (name) => {
    const file = SPELLING_DATA_FILES.find((row) => row.name === name);
    if (file === undefined) throw new TypeError(`unknown spelling data file ${name}`);
    // Each dictionary package exports its `cspell-ext.json` at the package root.
    const path = join(dirname(require.resolve(`${file.package}/cspell-ext.json`)), file.path);
    const bytes = await readFile(path);
    if (file.gzip !== true) return bytes.toString("utf8");
    const { gunzipSync } = await import("node:zlib");
    return gunzipSync(bytes).toString("utf8");
  };
}

export function defaultSpellingDataReader(): SpellingDataReader {
  return PACKAGED_SPELLING ? packagedReader() : workspaceReader();
}

const lines = (text: string): string[] => text.split(/\r?\n/u);

type InlineDefinition = Parameters<typeof createInlineSpellingDictionary>[0];

function definitionNamed(value: unknown, name: string, file: string): InlineDefinition {
  const definitions = (value as { dictionaryDefinitions?: unknown } | null)?.dictionaryDefinitions;
  const definition = Array.isArray(definitions)
    ? definitions.find((row) => (row as { name?: unknown } | null)?.name === name)
    : undefined;
  if (definition === undefined) throw new TypeError(`${file} has no dictionary ${name}`);
  return definition as InlineDefinition;
}

/**
 * The dictionaries cspell-lib would load for plain English text, less its other languages and
 * file-type, licence, cloud and currency lists. Options match each package's own definition.
 */
export async function loadEnglishDictionary(
  read: SpellingDataReader = defaultSpellingDataReader(),
): Promise<SpellingDictionaryCollection> {
  const text = (name: string) => read(name);
  const [ext, trie, en, enUs, companies, terms, tools, web, acronyms, compound, corrections] =
    await Promise.all(
      [
        "en_US.cspell-ext.json",
        "en_US.trie",
        "dict-en.json",
        "dict-en-us.json",
        "companies.txt",
        "softwareTerms.txt",
        "software-tools.txt",
        "webServices.txt",
        "computing-acronyms.txt",
        "coding-compound-terms.txt",
        "cspell-corrections.yaml",
      ].map(text),
    );
  const english = definitionNamed(
    JSON.parse(ext!),
    "en_us",
    "en_US.cspell-ext.json",
  ) as unknown as Parameters<typeof createSpellingDictionaryFromTrieFile>[3];
  const wordList = (words: string, name: string, source: string): SpellingDictionary =>
    createSpellingDictionary(lines(words), name, source, {});
  const dictionaries = [
    createSpellingDictionaryFromTrieFile(trie!, "en_us", "en_US.trie", english),
    createInlineSpellingDictionary(
      definitionNamed(JSON.parse(en!), "en-common-misspellings", "dict-en.json"),
      "dict-en.json",
    ),
    createInlineSpellingDictionary(
      definitionNamed(JSON.parse(enUs!), "en-us-common-misspellings", "dict-en-us.json"),
      "dict-en-us.json",
    ),
    wordList(companies!, "companies", "companies.txt"),
    wordList(terms!, "softwareTerms", "softwareTerms.txt"),
    wordList(tools!, "software-tools", "software-tools.txt"),
    wordList(web!, "web-services", "webServices.txt"),
    wordList(acronyms!, "computing-acronyms", "computing-acronyms.txt"),
    wordList(compound!, "coding-compound-terms", "coding-compound-terms.txt"),
    createInlineSpellingDictionary(
      definitionNamed(
        parseYaml(corrections!),
        "software-term-suggestions",
        "cspell-corrections.yaml",
      ),
      "cspell-corrections.yaml",
    ),
  ];
  return createCollection(dictionaries, "english");
}
