// Spell-check pre-pass for the classifier routes' input, after
// jev-chat's `turn/preprocess/spelling.ts`. A listed common misspelling with one fix, or a lowercase
// word with a single suggestion one edit away, is fixed here; other unknown words are put to the
// caller's `decide` (one classifier Choice each). Project identifiers and quoted text are never changed.
// The dictionary loads on the first check, never on import, in a Worker thread of the checker's own
// (`spelling-worker.ts`): building it takes about half a second, which the calling thread does not wait out.
import { Worker } from "node:worker_threads";

import {
  readWord,
  type SpellingLexicon,
  type SpellingWorkerReply,
  type SpellingWorkerRequest,
  type WordReading,
} from "./spelling-reading.js";

export type { SpellingLexicon } from "./spelling-reading.js";

type SpellingChangeReason = "common misspelling" | "only close match" | "chosen";

interface SpellingChange {
  /** As typed (its first occurrence). */
  readonly word: string;
  /** As applied there (a leading capital kept). */
  readonly replacement: string;
  readonly reason: SpellingChangeReason;
}

/** An ambiguous word: pick one of `suggestions`, or keep it as typed. */
export interface SpellingQuestion {
  readonly word: string;
  readonly suggestions: readonly string[];
}

/**
 * Answers every question in order: one of its `suggestions`, or `null` to keep the word. An answer
 * of another length or outside the suggestions counts as a failure.
 */
type SpellingDecide = (
  questions: readonly SpellingQuestion[],
) => Promise<readonly (string | null)[]>;

export interface SpellCheckInput {
  readonly message: string;
  /** Project identifiers (collections, fields, components, declarations); split into words too. */
  readonly knownWords?: Iterable<string>;
  /** Absent: ambiguous words are kept as typed and listed in `questions`. */
  readonly decide?: SpellingDecide;
}

export interface SpellCheckResult {
  /** The message with every change applied. */
  readonly text: string;
  /** In message order. */
  readonly changes: readonly SpellingChange[];
  /** The ambiguous words, in message order, as asked (or left unasked without `decide`). */
  readonly questions: readonly SpellingQuestion[];
  /** `decide` threw or answered invalidly; every asked word was kept as typed. */
  readonly decideFailed: boolean;
}

export interface SpellChecker {
  check(input: SpellCheckInput): Promise<SpellCheckResult>;
  /** Ends the dictionary's Worker, failing its open checks; the next check starts a new one. */
  close(): Promise<void>;
}

/** Reads words in order, once the dictionary is `ready`. */
type WordReader = (words: readonly string[]) => Promise<readonly WordReading[]>;

interface WordSource {
  /** Rejects when the dictionary fails to load. */
  readonly ready: Promise<WordReader>;
  close(): Promise<void>;
}

/** At most this many words are asked about; later ambiguous words are kept as typed. */
export const MAX_SPELLING_QUESTIONS = 6;
const MIN_LENGTH = 3;

/** The release starts its bundled `classifier-spelling-worker.js`; source-tree execution, the entry through tsx. */
function spellingWorkerLaunch(): { readonly url: URL; readonly execArgv?: string[] } {
  const fromTypeScript = import.meta.url.endsWith(".ts");
  return {
    url: new URL(
      fromTypeScript ? "./spelling-worker.ts" : "./classifier-spelling-worker.js",
      import.meta.url,
    ),
    ...(fromTypeScript ? { execArgv: ["--import", import.meta.resolve("tsx")] } : {}),
  };
}

/**
 * The English dictionary in a Worker thread of its own. `ready` resolves once the Worker has built
 * it, and rejects when the build fails or the Worker ends first; `ended` runs when the Worker ends,
 * for any reason, and its open reads fail. The Worker holds the process open only while it loads
 * or a read is open.
 */
function startSpellingWorker(ended: () => void): WordSource {
  const launch = spellingWorkerLaunch();
  const worker = new Worker(launch.url, {
    name: "karst-classifier-spelling",
    ...(launch.execArgv === undefined ? {} : { execArgv: launch.execArgv }),
  });
  const open = new Map<
    number,
    { resolve(readings: readonly WordReading[]): void; reject(error: Error): void }
  >();
  let nextId = 0;
  let failure: Error | undefined;
  let exited: Error | undefined;
  const read: WordReader = (words) =>
    new Promise((resolve, reject) => {
      if (exited !== undefined) {
        reject(exited);
        return;
      }
      const id = nextId++;
      if (open.size === 0) worker.ref();
      open.set(id, { resolve, reject });
      worker.postMessage({ id, words } satisfies SpellingWorkerRequest);
    });
  const ready = new Promise<WordReader>((resolve, reject) => {
    worker.on("message", (reply: SpellingWorkerReply) => {
      if (reply.kind === "ready") {
        worker.unref();
        resolve(read);
      } else if (reply.kind === "failed") {
        failure = new Error(reply.message);
        void worker.terminate();
      } else {
        const call = open.get(reply.id);
        open.delete(reply.id);
        if (open.size === 0) worker.unref();
        call?.resolve(reply.readings);
      }
    });
    worker.on("error", (error) => {
      failure ??= error;
    });
    worker.on("exit", (code) => {
      const error = failure ?? new Error(`the spell-check Worker exited with code ${String(code)}`);
      exited = error;
      reject(error);
      for (const call of open.values()) call.reject(error);
      open.clear();
      ended();
    });
  });
  return {
    ready,
    async close() {
      await worker.terminate();
    },
  };
}

/** A lexicon loaded by `load`, read in this thread. */
function inThread(load: () => Promise<SpellingLexicon>): WordSource {
  return {
    ready: load().then(
      (lexicon): WordReader =>
        async (words) =>
          words.map((word) => readWord(lexicon, word)),
    ),
    close: async () => undefined,
  };
}

/**
 * One dictionary per checker, loaded on the first check that has a word to read; a failed load is
 * retried by the next check. By default the dictionary is the English one in the checker's Worker;
 * `load` supplies a lexicon read in this thread instead.
 */
export function createSpellChecker(load?: () => Promise<SpellingLexicon>): SpellChecker {
  let current: WordSource | undefined;
  const source = (): WordSource => {
    if (current !== undefined) return current;
    const forget = (): void => {
      if (current === started) current = undefined;
    };
    const started = load === undefined ? startSpellingWorker(forget) : inThread(load);
    current = started;
    started.ready.catch(forget);
    return started;
  };
  return {
    check: (input) => checkWith(input, async (words) => (await source().ready)(words)),
    async close() {
      const ending = current;
      current = undefined;
      await ending?.close();
    },
  };
}

const shared = createSpellChecker();

/** The process-wide checker: the dictionary loads once, on the first call. */
export function checkSpelling(input: SpellCheckInput): Promise<SpellCheckResult> {
  return shared.check(input);
}

interface Occurrence {
  readonly start: number;
  readonly end: number;
  readonly text: string;
  readonly sentenceStart: boolean;
}

// A fenced code block first, so its backticks do not pair as inline code.
/** Quoted text in a message; the span pool reads the same pattern for its exact quoted candidates. */
export const QUOTED =
  /```[\s\S]*?```|"(?:[^"\\\n]|\\.)*"|“[^”\n]*”|‘[^’\n]*’|`[^`\n]*`|(?<![\p{L}\p{N}])'(?:[^'\\\n]|\\.)*'(?![\p{L}\p{N}])/gu;
const LEADING = /^[([{<"'“‘«*_]+/u;
const TRAILING = /[)\]}>"'”’»*_.,!?;:…]+$/u;
const WORDS = /^\p{L}+(?:['’]\p{L}+)*(?:-\p{L}+(?:['’]\p{L}+)*)*$/u;
const IDENTIFIER_BOUNDARY =
  /[^\p{L}\p{N}]+|(?<=\p{Ll})(?=\p{Lu})|(?<=\p{Lu})(?=\p{Lu}\p{Ll})|(?<=\p{L})(?=\p{N})|(?<=\p{N})(?=\p{L})/u;

/** Each identifier whole, and its camelCase, snake_case and kebab-case words, lowercased. */
export function identifierWords(identifier: string): string[] {
  const whole = identifier.toLowerCase();
  return [
    whole,
    ...identifier
      .split(IDENTIFIER_BOUNDARY)
      .filter((part) => part !== "")
      .map((part) => part.toLowerCase()),
  ];
}

/** Whether only whitespace or opening quotes and brackets separate `offset` from a sentence end. */
function startsSentence(message: string, offset: number): boolean {
  let index = offset - 1;
  for (; index >= 0 && /[\s"'“‘([]/u.test(message[index]!); index -= 1) {
    if (message[index] === "\n") return true;
  }
  return index < 0 || /[.!?]/u.test(message[index]!);
}

/** Word occurrences outside quotes, as typed, without a possessive `'s`. */
function occurrences(message: string, quoted: readonly [number, number][]): Occurrence[] {
  const found: Occurrence[] = [];
  for (const chunk of message.matchAll(/\S+/gu)) {
    const lead = LEADING.exec(chunk[0])?.[0].length ?? 0;
    const core = chunk[0].slice(lead).replace(TRAILING, "");
    // Code, numbers, links, emails and paths are not words.
    if (!WORDS.test(core)) continue;
    let offset = chunk.index + lead;
    const sentenceStart = startsSentence(message, offset);
    for (const [index, part] of core.split("-").entries()) {
      const word = part.replace(/['’]s$/u, "");
      const start = offset;
      offset += part.length + 1;
      if (quoted.some(([from, to]) => start >= from && start < to)) continue;
      found.push({
        start,
        end: start + word.length,
        text: word,
        sentenceStart: sentenceStart && index === 0,
      });
    }
  }
  return found;
}

function validAnswer(
  questions: readonly SpellingQuestion[],
  answer: unknown,
): answer is readonly (string | null)[] {
  return (
    Array.isArray(answer) &&
    answer.length === questions.length &&
    answer.every(
      (pick, index) => pick === null || questions[index]!.suggestions.includes(pick as string),
    )
  );
}

function withCase(original: string, replacement: string): string {
  return /^\p{Lu}/u.test(original) && /^\p{Ll}/u.test(replacement)
    ? replacement[0]!.toUpperCase() + replacement.slice(1)
    : replacement;
}

async function checkWith(input: SpellCheckInput, read: WordReader): Promise<SpellCheckResult> {
  const { message } = input;
  const quoted: [number, number][] = [...message.matchAll(QUOTED)].map((match) => [
    match.index,
    match.index + match[0].length,
  ]);
  const known = new Set<string>();
  for (const identifier of input.knownWords ?? [])
    for (const word of identifierWords(identifier)) known.add(word);
  for (const [from, to] of quoted) {
    for (const word of message.slice(from, to).match(/\p{L}+/gu) ?? [])
      known.add(word.toLowerCase());
  }

  // Acronyms, mixed-case identifiers, capitalised names mid-sentence and non-Latin words are not checked.
  const words = occurrences(message, quoted).filter(
    ({ text: word, sentenceStart }) =>
      word.length >= MIN_LENGTH &&
      /\p{Script=Latin}/u.test(word) &&
      !known.has(word.toLowerCase()) &&
      !/\p{Lu}/u.test(word.slice(1)) &&
      (sentenceStart || !/^\p{Lu}/u.test(word)),
  );
  // Each distinct word once, as first typed.
  const firstTyped = new Map<string, string>();
  for (const { text } of words)
    if (!firstTyped.has(text.toLowerCase())) firstTyped.set(text.toLowerCase(), text);
  const distinct = [...firstTyped.values()];
  const readings = distinct.length === 0 ? [] : await read(distinct);
  const decided = new Map<string, { replacement: string; reason: SpellingChangeReason }>();
  const questions: SpellingQuestion[] = [];
  for (const [index, word] of distinct.entries()) {
    const lower = word.toLowerCase();
    const reading = readings[index]!;
    let ambiguous: readonly string[] = [];
    if (reading.kind === "listed") {
      if (reading.fixes.length === 1)
        decided.set(lower, { replacement: reading.fixes[0]!, reason: "common misspelling" });
      else ambiguous = reading.fixes;
    } else if (reading.kind === "unknown") {
      if (reading.only !== undefined && word === lower)
        decided.set(lower, { replacement: reading.only, reason: "only close match" });
      else ambiguous = reading.options;
    }
    if (ambiguous.length > 0 && questions.length < MAX_SPELLING_QUESTIONS)
      questions.push({ word, suggestions: ambiguous });
  }

  let decideFailed = false;
  if (questions.length > 0 && input.decide !== undefined) {
    let answer: unknown;
    try {
      answer = await input.decide(
        questions.map((question) => ({
          word: question.word,
          suggestions: [...question.suggestions],
        })),
      );
    } catch {
      answer = undefined;
    }
    if (validAnswer(questions, answer)) {
      for (const [index, pick] of answer.entries()) {
        if (pick !== null)
          decided.set(questions[index]!.word.toLowerCase(), {
            replacement: pick,
            reason: "chosen",
          });
      }
    } else {
      decideFailed = true;
    }
  }

  let text = "";
  let cursor = 0;
  const changes: SpellingChange[] = [];
  const listed = new Set<string>();
  for (const occurrence of words) {
    const lower = occurrence.text.toLowerCase();
    const change = decided.get(lower);
    if (change === undefined) continue;
    const applied = withCase(occurrence.text, change.replacement);
    if (!listed.has(lower)) {
      listed.add(lower);
      changes.push({ word: occurrence.text, replacement: applied, reason: change.reason });
    }
    text += message.slice(cursor, occurrence.start) + applied;
    cursor = occurrence.end;
  }
  text += message.slice(cursor);
  return { text, changes, questions, decideFailed };
}
