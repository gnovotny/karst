// The span pool (after jev-chat `classifier/pools.ts`): every contiguous span of the (spell-checked) text up
// to `maxWords` words, trimmed of stop words at both ends, capped at `maxSpans` keeping shorter spans first,
// plus date phrases and numbers. Literal values (labels, set-field values, filter operands) are picked from
// this pool; the classifier never writes text.
//
// No date parser is a dependency, so dates are ISO-like (`2026-10-04`, `2026-10-04T12:00`) and the
// relative words `today`, `tomorrow` and `yesterday`, kept as the phrase typed.
//
// Quoted strings are the exception to the trimming: each is one exact candidate, with
// every character between the quotes. A text slot lists them through `classifierTextOptions`.

import { QUOTED } from "./spelling.js";

export interface ClassifierSpanPoolOptions {
  readonly maxWords?: number;
  readonly maxSpans?: number;
}

const CLASSIFIER_SPAN_MAX_WORDS = 7;
/** jev-chat's cap; the leftover Choice adds two options, well under the 255-option limit. */
const CLASSIFIER_SPAN_MAX_SPANS = 150;

/** Quoted strings kept, and the longest one kept; what these bounds leave out counts in `omitted`. */
export const CLASSIFIER_QUOTED_MAX = 16;
export const CLASSIFIER_QUOTED_MAX_LENGTH = 500;

export interface ClassifierSpanPool {
  /** Quoted strings as typed between their quotes, in message order, distinct. Fenced code is not one. */
  readonly quoted: readonly string[];
  /** Text spans: date phrases first, then shortest spans first, in message order. Distinct ignoring case. */
  readonly spans: readonly string[];
  /** Distinct finite numbers in message order, capped like the spans. */
  readonly numbers: readonly number[];
  /** Date phrases as typed (also in `spans`). */
  readonly dates: readonly string[];
  /** The message's lowercased words (`classifierLowerWords`), uncapped. */
  readonly words: readonly string[];
  /** Spans, numbers and quoted strings the bounds left out, so "a part not listed here" can be told apart in the trace. */
  readonly omitted: number;
}

const STOP = new Set(
  `a an the and or but to of in on at for with by from about as is are was were be been it its this that
  these those i me my we our you your he she they them what how when where which who whom why will would can could should
  please pls hey hi hello ok okay so just also too then than there here do does did doing any some all each every
  set make give show find add list get need want like let lets let's`.split(/\s+/u),
);

const DATE_WORDS = new Set(["today", "tomorrow", "yesterday"]);
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?\b/gu;
/** A number as typed: optional minus, thousands commas or digit underscores, decimals. Not part of a word or an ISO date. */
const NUMBER = /(?<![\p{L}\p{N}._-])-?\d+(?:(?:,\d{3})+|(?:_\d+)+)?(?:\.\d+)?(?![\p{L}\p{N}_-])/gu;

/**
 * The number `typed` (separators removed) names, when a JavaScript number holds it exactly: an
 * integer within `Number.MAX_SAFE_INTEGER`, or a decimal that prints back as typed, less its
 * trailing fraction zeros. Otherwise undefined: an option must not offer a value the request did not give.
 */
function exactNumber(typed: string): number | undefined {
  const value = Number(typed);
  if (!Number.isFinite(value)) return undefined;
  if (!typed.includes(".")) return Number.isSafeInteger(value) ? value : undefined;
  const sign = typed.startsWith("-") ? "-" : "";
  const [whole, fraction] = typed.replace(/^-/u, "").split(".") as [string, string];
  const digits = fraction.replace(/0+$/u, "");
  const printed = `${sign}${whole.replace(/^0+(?=\d)/u, "")}${digits === "" ? "" : `.${digits}`}`;
  return String(value) === printed || (value === 0 && /^-?0$/u.test(printed)) ? value : undefined;
}

/** The message's words as the spans are made of them: a span is some of these, joined by a space. */
export function classifierMessageWords(message: string): string[] {
  return message
    .replace(/[“”"`]/gu, " ")
    .split(/\s+/u)
    .map((word) => word.replace(/^[^\p{L}\p{N}$#@-]+|[^\p{L}\p{N}%]+$/gu, ""))
    .filter((word) => word !== "");
}

/** A text's words as the span pool cuts them, lowercased; a camelCase name is its words ("TeamMembers": team, members). */
export function classifierLowerWords(text: string): string[] {
  return classifierMessageWords(text.replace(/([\p{Ll}\p{N}])(\p{Lu})/gu, "$1 $2")).map((word) =>
    word.toLowerCase(),
  );
}

/** Whether a lowercased word is a stop word: one that names nothing. */
export function classifierStopWord(word: string): boolean {
  return STOP.has(word);
}

/** A text's lowercased words but the stop words a span never starts or ends with: the words that can say what a text is about. */
export function classifierContentWords(text: string): string[] {
  return classifierLowerWords(text).filter((word) => !STOP.has(word));
}

function quotedStrings(message: string): { readonly quoted: string[]; readonly omitted: number } {
  const quoted: string[] = [];
  let omitted = 0;
  for (const match of message.matchAll(QUOTED)) {
    if (match[0].startsWith("```")) continue;
    // A straight quote escaped with a backslash is part of the text.
    const text =
      match[0].startsWith('"') || match[0].startsWith("'")
        ? match[0].slice(1, -1).replace(/\\(["'\\])/gu, "$1")
        : match[0].slice(1, -1);
    if (text.trim() === "" || quoted.includes(text)) continue;
    if (quoted.length >= CLASSIFIER_QUOTED_MAX || text.length > CLASSIFIER_QUOTED_MAX_LENGTH)
      omitted += 1;
    else quoted.push(text);
  }
  return { quoted, omitted };
}

/**
 * The options of a text slot: the quoted strings, then the spans. A quoted string equal to a span is
 * one option. Readers list through this and decode through `decodeClassifierTextOption`, never the pool.
 */
export function classifierTextOptions(pool: ClassifierSpanPool): readonly string[] {
  return [...pool.quoted, ...pool.spans.filter((span) => !pool.quoted.includes(span))];
}

/** The option a Choice key (a letter and an index, as `s3` or `o3`) names, or `undefined`. */
export function decodeClassifierTextOption<T extends string | number>(
  options: readonly T[],
  key: string,
): T | undefined {
  return options[Number(key.slice(1))];
}

export function buildClassifierSpanPool(
  message: string,
  options: ClassifierSpanPoolOptions = {},
): ClassifierSpanPool {
  const maxWords = options.maxWords ?? CLASSIFIER_SPAN_MAX_WORDS;
  const maxSpans = options.maxSpans ?? CLASSIFIER_SPAN_MAX_SPANS;
  const all: string[] = [];
  const seen = new Set<string>();
  const push = (span: string): void => {
    const key = span.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    all.push(span);
  };
  const dates: string[] = [];
  for (const match of message.matchAll(ISO_DATE)) {
    dates.push(match[0]);
    push(match[0]);
  }
  const tokens = classifierMessageWords(message);
  for (const word of tokens) {
    if (DATE_WORDS.has(word.toLowerCase())) {
      dates.push(word.toLowerCase());
      push(word.toLowerCase());
    }
  }
  // Shortest first, so the cap drops long spans: a single word such as a name always survives.
  for (let size = 1; size <= Math.min(maxWords, tokens.length); size += 1) {
    for (let start = 0; start + size <= tokens.length; start += 1) {
      const span = tokens.slice(start, start + size);
      if (STOP.has(span[0]!.toLowerCase()) || STOP.has(span[span.length - 1]!.toLowerCase()))
        continue;
      push(span.join(" "));
    }
  }
  const numbers: number[] = [];
  let inexact = 0;
  const withoutDates = message.replace(ISO_DATE, " ");
  for (const match of withoutDates.matchAll(NUMBER)) {
    const value = exactNumber(match[0].replace(/[,_]/gu, ""));
    if (value === undefined) inexact += 1;
    else if (!numbers.includes(value)) numbers.push(value);
  }
  // Numbers are a text slot's options too: the same cap keeps their Choice within the option limit.
  const { quoted, omitted: quotedOmitted } = quotedStrings(message);
  return Object.freeze({
    quoted: Object.freeze(quoted),
    spans: Object.freeze(all.slice(0, maxSpans)),
    numbers: Object.freeze(numbers.slice(0, maxSpans)),
    dates: Object.freeze([...new Set(dates)]),
    words: Object.freeze(classifierLowerWords(message)),
    omitted:
      Math.max(0, all.length - maxSpans) +
      Math.max(0, numbers.length - maxSpans) +
      inexact +
      quotedOmitted,
  });
}
