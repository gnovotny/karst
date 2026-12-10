import { describe, expect, it, vi } from "vitest";

import { SPELLING_DATA_FILES, SPELLING_DATA_PACKAGES } from "../src/spelling-data.js";
import {
  checkSpelling,
  createSpellChecker,
  identifierWords,
  MAX_SPELLING_QUESTIONS,
  type SpellingLexicon,
  type SpellingQuestion,
} from "../src/spelling.js";

const cspell = vi.hoisted(() => ({ imports: 0 }));
vi.mock("cspell-dictionary", async (importOriginal) => {
  cspell.imports += 1;
  return importOriginal();
});
/** Evaluated after every static import above, before any check. */
const cspellImportsAtModuleLoad = cspell.imports;

describe("spell-check loading", () => {
  it("builds the default dictionary off the calling thread, on the first check", async () => {
    expect(cspellImportsAtModuleLoad).toBe(0);
    expect(await checkSpelling({ message: "a colection of tasks" })).toMatchObject({
      text: "a collection of tasks",
    });
    // The checker's Worker imports cspell; this thread never does.
    expect(cspell.imports).toBe(0);
  });

  it("loads an injected lexicon in this thread on the first check, once", async () => {
    const load = vi.fn(async (): Promise<SpellingLexicon> => ({
      has: () => true,
      suggest: () => [],
    }));
    const checker = createSpellChecker(load);
    expect(load).not.toHaveBeenCalled();
    await checker.check({ message: "hello there" });
    await checker.check({ message: "hello again" });
    expect(load).toHaveBeenCalledTimes(1);
  });

  it("starts a new Worker on the check after the last one ended", async () => {
    const checker = createSpellChecker();
    try {
      for (let round = 0; round < 2; round += 1) {
        await expect(checker.check({ message: "add a priorty column" })).resolves.toMatchObject({
          text: "add a priority column",
        });
        await checker.close();
      }
    } finally {
      await checker.close();
    }
  });

  it("retries a failed load on the next check", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce(new Error("unreadable"))
      .mockResolvedValueOnce({ has: () => true, suggest: () => [] });
    const checker = createSpellChecker(load);
    await expect(checker.check({ message: "hello" })).rejects.toThrow("unreadable");
    await expect(checker.check({ message: "hello" })).resolves.toMatchObject({ text: "hello" });
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("loads only the listed English dictionary files", async () => {
    // Imported here: a static import would load cspell before the laziness check.
    const { ENGLISH_DICTIONARY_NAMES, defaultSpellingDataReader, loadEnglishDictionary } =
      await import("../src/spelling-dictionary.js");
    const read = defaultSpellingDataReader();
    const names: string[] = [];
    const dictionary = await loadEnglishDictionary((name) => {
      names.push(name);
      return read(name);
    });
    expect(dictionary.dictionaries.map((entry) => entry.name).sort()).toEqual(
      [...ENGLISH_DICTIONARY_NAMES].sort(),
    );
    expect(names.sort()).toEqual(SPELLING_DATA_FILES.map((file) => file.name).sort());
    expect(SPELLING_DATA_PACKAGES).toEqual([
      "@cspell/dict-en_us",
      "@cspell/dict-en-common-misspellings",
      "@cspell/dict-companies",
      "@cspell/dict-software-terms",
    ]);
  });

  it("answers as the same dictionary loaded in this thread does", async () => {
    const { loadEnglishDictionary } = await import("../src/spelling-dictionary.js");
    const inThread = createSpellChecker(() => loadEnglishDictionary());
    const decide = async (questions: readonly SpellingQuestion[]) =>
      questions.map((question) => question.suggestions[0] ?? null);
    for (const message of [
      "Recieve tomorow's parcel and set the thermostt",
      "add a lightbox for upvotes, a dropdwn, a chekbox and a thermostat",
      "what's the wether like, and teh quik brwn fox",
      "Thermostt is off; add a priorty column to kanbanBords",
    ]) {
      const input = { message, knownWords: ["kanbanBords"], decide };
      expect(await checkSpelling(input)).toEqual(await inThread.check(input));
    }
  });
});

describe("checkSpelling", () => {
  it("fixes a listed common misspelling and a lowercase word with one close match", async () => {
    expect(
      await checkSpelling({ message: "Recieve tomorow's parcel and set the thermostt" }),
    ).toEqual({
      text: "Receive tomorrow's parcel and set the thermostat",
      changes: [
        { word: "Recieve", replacement: "Receive", reason: "common misspelling" },
        { word: "tomorow", replacement: "tomorrow", reason: "common misspelling" },
        { word: "thermostt", replacement: "thermostat", reason: "only close match" },
      ],
      questions: [],
      decideFailed: false,
    });
  });

  it("fixes only when exactly one word, ignoring case, is within one edit", async () => {
    const { text, changes, questions } = await checkSpelling({
      message: "add a lightbox for upvotes, a dropdwn, a chekbox and a thermostt",
    });
    expect(text).toBe("add a lightbox for upvotes, a dropdown, a checkbox and a thermostat");
    expect(changes).toEqual([
      { word: "dropdwn", replacement: "dropdown", reason: "only close match" },
      { word: "chekbox", replacement: "checkbox", reason: "only close match" },
      { word: "thermostt", replacement: "thermostat", reason: "only close match" },
    ]);
    // "rightbox"/"light box" and "upvoted"/"up votes" are both one edit away.
    expect(questions.map((question) => question.word)).toEqual(["lightbox", "upvotes"]);
  });

  it("asks decide about an ambiguous word and applies its pick", async () => {
    const asked: SpellingQuestion[][] = [];
    const result = await checkSpelling({
      message: "what's the wether like, and recieve it",
      decide: async (questions) => {
        asked.push([...questions]);
        return ["weather"];
      },
    });
    expect(asked).toEqual([[{ word: "wether", suggestions: ["weather", "whether"] }]]);
    expect(result).toEqual({
      text: "what's the weather like, and receive it",
      changes: [
        { word: "wether", replacement: "weather", reason: "chosen" },
        { word: "recieve", replacement: "receive", reason: "common misspelling" },
      ],
      questions: [{ word: "wether", suggestions: ["weather", "whether"] }],
      decideFailed: false,
    });
  });

  it("keeps a word whose decide answer is keep", async () => {
    const result = await checkSpelling({
      message: "the wether grazed",
      decide: async () => [null],
    });
    expect(result).toMatchObject({ text: "the wether grazed", changes: [], decideFailed: false });
  });

  it("keeps ambiguous words as typed when decide fails or answers outside the options", async () => {
    for (const decide of [
      async () => {
        throw new Error("Classifier unavailable");
      },
      async () => ["wheather"],
      async () => [],
    ]) {
      const result = await checkSpelling({ message: "the wether, tomorow", decide });
      expect(result).toEqual({
        text: "the wether, tomorrow",
        changes: [{ word: "tomorow", replacement: "tomorrow", reason: "common misspelling" }],
        questions: [{ word: "wether", suggestions: ["weather", "whether"] }],
        decideFailed: true,
      });
    }
  });

  it("leaves project identifiers, their words and quoted text unchanged", async () => {
    const decide = vi.fn(async (questions: readonly SpellingQuestion[]) =>
      questions.map(() => null),
    );
    const message =
      "add a priorty column to kanbanBords, show the kanban bords, " +
      "label it \"Archvd tsks\" or 'Shwo' and keep `recieve`\n" +
      "```ts\nconst itmes = `recieve`; // teh\n```\nthen add a colection";
    const result = await checkSpelling({
      message,
      knownWords: ["priorty_level", "kanbanBords"],
      decide,
    });
    expect(result).toEqual({
      text: message.replace("a colection", "a collection"),
      changes: [{ word: "colection", replacement: "collection", reason: "common misspelling" }],
      questions: [],
      decideFailed: false,
    });
    expect(decide).not.toHaveBeenCalled();
    // Unknown to this project, the same words are checked.
    expect((await checkSpelling({ message: "add a priorty column" })).changes).toEqual([
      { word: "priorty", replacement: "priority", reason: "common misspelling" },
    ]);
  });

  it("skips names mid-sentence, acronyms, code, links and non-Latin words, and asks about a capitalised first word", async () => {
    expect(
      await checkSpelling({
        message:
          "ask Tolinski about the HTTPX api_keyz at https://exmple.com or bob@exmple.com, привет",
      }),
    ).toEqual({
      text: "ask Tolinski about the HTTPX api_keyz at https://exmple.com or bob@exmple.com, привет",
      changes: [],
      questions: [],
      decideFailed: false,
    });
    const { changes, questions } = await checkSpelling({ message: "Thermostt is off" });
    expect(changes).toEqual([]);
    expect(questions.map((question) => question.word)).toEqual(["Thermostt"]);
  });

  it("asks about at most six words", async () => {
    const lexicon: SpellingLexicon = {
      has: (word) => !/^zz.x$/u.test(word),
      suggest: (word) => [
        { word: `${word}a`, cost: 100 },
        { word: `${word}b`, cost: 100 },
      ],
    };
    const decide = vi.fn(async (questions: readonly SpellingQuestion[]) =>
      questions.map(() => null),
    );
    const message = Array.from({ length: 8 }, (_, index) => `zz${"abcdefgh"[index]}x`).join(" ");
    const result = await createSpellChecker(async () => lexicon).check({ message, decide });
    expect(result.questions).toHaveLength(MAX_SPELLING_QUESTIONS);
    expect(decide.mock.calls[0]![0].map((question) => question.word)).toEqual([
      "zzax",
      "zzbx",
      "zzcx",
      "zzdx",
      "zzex",
      "zzfx",
    ]);
  });
});

describe("identifierWords", () => {
  it("splits camelCase, snake_case and kebab-case identifiers", () => {
    expect(identifierWords("archivedAt")).toEqual(["archivedat", "archived", "at"]);
    expect(identifierWords("owner_id")).toEqual(["owner_id", "owner", "id"]);
    expect(identifierWords("HTMLPreview2")).toEqual(["htmlpreview2", "html", "preview", "2"]);
  });
});
