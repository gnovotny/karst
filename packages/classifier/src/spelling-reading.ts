// What the spell-check dictionary says of a word, and the messages of the spell-check Worker that
// reads words against it. Shared by the check (`spelling.ts`) and the Worker (`spelling-worker.ts`);
// the Worker imports this module, not `spelling.ts`, so a release bundle never moves the checker's
// Worker launch into a shared chunk whose `import.meta.url` is another directory.

/** The dictionary surface the check reads (cspell-dictionary's `SpellingDictionary` satisfies it). */
export interface SpellingLexicon {
  has(word: string, options?: { readonly ignoreCase?: boolean }): boolean;
  suggest(
    word: string,
    options: { readonly numSuggestions: number },
  ): readonly { readonly word: string; readonly cost: number }[];
  getPreferredSuggestions?: (word: string) => readonly { readonly word: string }[];
}

/** What the dictionary says of one word; the check decides everything else. */
export type WordReading =
  | { readonly kind: "known" }
  /** A listed common misspelling, with its fixes best first. */
  | { readonly kind: "listed"; readonly fixes: readonly string[] }
  | {
      readonly kind: "unknown";
      /** The single suggestion within one edit, lowercase, when exactly one word is that close. */
      readonly only: string | undefined;
      /** Suggestions best first, in the case the dictionary spells them, one per word. */
      readonly options: readonly string[];
    };

/** The words of one check, to read in the spell-check Worker. */
export interface SpellingWorkerRequest {
  readonly id: number;
  readonly words: readonly string[];
}

export type SpellingWorkerReply =
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly message: string }
  | { readonly kind: "read"; readonly id: number; readonly readings: readonly WordReading[] };

const MAX_SUGGESTIONS = 4;
/** cspell charges about 100 per edit, plus a point or two for a case or accent change. */
const ONE_EDIT = 150;

/**
 * A listed misspelling's first fixes; else known; else `only`, the single suggestion within one
 * edit, all lowercase, when exactly one distinct word (ignoring case, counting multi-word splits)
 * is that close, and `options`, suggestions best first in the case the dictionary spells them, one
 * per word.
 */
export function readWord(lexicon: SpellingLexicon, word: string): WordReading {
  const fixes = (lexicon.getPreferredSuggestions?.(word) ?? []).map(
    (suggestion) => suggestion.word,
  );
  if (fixes.length > 0) return { kind: "listed", fixes: fixes.slice(0, MAX_SUGGESTIONS) };
  if (lexicon.has(word)) return { kind: "known" };
  const all = lexicon.suggest(word, { numSuggestions: MAX_SUGGESTIONS * 2 });
  const close = new Set(
    all
      .filter((suggestion) => suggestion.cost < ONE_EDIT)
      .map((suggestion) => suggestion.word.toLowerCase()),
  );
  const [single] = close;
  const only =
    close.size === 1 && all.some((suggestion) => suggestion.word === single) ? single : undefined;
  const seen = new Set<string>();
  const options = all
    .filter((suggestion) => {
      const key = suggestion.word.toLowerCase();
      if (seen.has(key) || !lexicon.has(suggestion.word, { ignoreCase: false })) return false;
      seen.add(key);
      return true;
    })
    .slice(0, MAX_SUGGESTIONS)
    .map((suggestion) => suggestion.word);
  return { kind: "unknown", only, options };
}
