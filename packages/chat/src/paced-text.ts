// Streaming pacing (docs/specs/helm.md#panel-and-composer). While a part streams, the text handed
// to Markdown lags the received text and moves forward in whole words on a 42 ms clock, so
// Markdown renders at most 24 times a second whatever rhythm the deltas have. Each step aims at a
// character position from the time elapsed since the previous step and the speed the backlog
// calls for, then snaps forward to the next word stop at or past that aim. Once the part is final,
// a deadline line from the shown length at that moment to the end guarantees the rest shows
// within the lag. Received text shows at once when it does not extend the shown text, under
// reduced motion and while the document is hidden. Pacing works on the string only: Markdown takes
// text, so nothing fades in.

import { createEffect, createSignal, onCleanup, untrack, type Accessor } from "solid-js";

/** The step clock: 42 ms keeps Markdown under 24 renders a second (1000 / 42 = 23.8). */
export const PACE_STEP_MS = 42;
/**
 * The time constant of the lag: a backlog drains at its size per this many milliseconds, and a
 * final part's remainder shows within it plus one step (390 + 42 = 432 ms).
 */
export const PACE_LAG_MS = 390;
/** The slowest the shown text moves while behind, so a backlog's tail keeps going: ~25 words/s. */
export const PACE_MIN_CHARS_PER_SECOND = 125;

const WHITESPACE = /\s/u;

/** The first index at or after `at` whose character is (`space`) or is not whitespace. */
function skipWhile(text: string, at: number, space: boolean): number {
  let index = at;
  while (index < text.length && WHITESPACE.test(text[index]!) === space) index += 1;
  return index;
}

/** One-character tokens that open a Markdown block: list bullets and the quote mark. */
const MARK_OPENERS = new Set(["-", "*", "+", ">"]);

/**
 * Whether a token on its own opens a Markdown block: a bullet or quote mark, an ATX heading of one
 * to six hashes, or an ordered item number (up to nine digits, then "." or ")").
 */
function isBlockOpener(token: string): boolean {
  if (MARK_OPENERS.has(token)) return true;
  if (token.length <= 6 && token.split("").every((char) => char === "#")) return true;
  const end = token.slice(-1);
  const digits = token.slice(0, -1);
  return (
    (end === "." || end === ")") && digits.length >= 1 && digits.length <= 9 && !/\D/u.test(digits)
  );
}

/** Whether the token at `start..end` opens a block: an opener with only openers before it on its line. */
function opensBlock(text: string, start: number, end: number): boolean {
  if (!isBlockOpener(text.slice(start, end))) return false;
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  return text
    .slice(lineStart, start)
    .split(WHITESPACE)
    .every((lead) => lead === "" || isBlockOpener(lead));
}

/**
 * The first word stop after `from`: the end of the whitespace that follows a word. A block opener
 * is no stop of its own, so Markdown never gets an empty heading, item or quote. Undefined when no
 * finished word follows (the text ends in a word that may still grow).
 */
export function stopAfter(text: string, from: number): number | undefined {
  let at = from;
  for (;;) {
    const start = skipWhile(text, at, true);
    const end = skipWhile(text, start, false);
    const stop = skipWhile(text, end, true);
    if (end === start || stop === end) return undefined;
    if (!opensBlock(text, start, end)) return stop;
    at = stop;
  }
}

export interface PaceStep {
  /** How much of `received` shows now. */
  readonly shown: number;
  /** The text received so far. */
  readonly received: string;
  /** Whether more text can still arrive. */
  readonly streaming: boolean;
  /** Time since the previous step, or since pacing resumed. */
  readonly elapsedMs: number;
  /** A position the step must reach regardless of speed (a final part's deadline line). */
  readonly atLeast?: number | undefined;
}

/**
 * The shown length after one step. The aim moves at the backlog's size per `PACE_LAG_MS`, never
 * slower than `PACE_MIN_CHARS_PER_SECOND`, for `elapsedMs`; the result is the first word stop at
 * or past it. A long word therefore shows whole in one step, and the next step starts from its
 * end. While the part streams, a last word with nothing after it waits; once final it shows.
 */
export function paceStep(step: PaceStep): number {
  const { shown, received, streaming } = step;
  const behind = received.length - shown;
  if (behind <= 0) return received.length;
  const charsPerMs = Math.max(PACE_MIN_CHARS_PER_SECOND / 1000, behind / PACE_LAG_MS);
  const aim = Math.max(shown + step.elapsedMs * charsPerMs, step.atLeast ?? 0);
  let length = shown;
  while (length < aim) {
    const stop = stopAfter(received, length);
    if (stop === undefined) return streaming ? length : received.length;
    length = stop;
  }
  return length;
}

/**
 * Where a final part must have shown by `now`: a straight line from the length shown when it turned
 * final (at `since`) to its end, reached `PACE_LAG_MS` later.
 */
export function finalDeadline(
  since: { readonly at: number; readonly from: number },
  total: number,
  now: number,
): number {
  const progress = Math.min(1, (now - since.at) / PACE_LAG_MS);
  return since.from + (total - since.from) * progress;
}

/** Pacing is skipped under reduced motion and on a hidden page, whose timers the browser slows. */
function pacingOff(): boolean {
  if (typeof document === "undefined" || document.visibilityState === "hidden") return true;
  return globalThis.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;
}

/**
 * The text a part shows while it streams, and whether that text is final. Only the shown text goes
 * to Markdown: copy, search and stream repair read the part itself. A part shows what it already
 * holds when it mounts and paces only later text. The shown text is final only when it is the
 * whole of a final part, so Markdown keeps repairing a prefix provisionally.
 */
export function createPacedText(source: {
  readonly text: Accessor<string>;
  readonly final: Accessor<boolean>;
}): { readonly text: Accessor<string>; readonly final: Accessor<boolean> } {
  let received = untrack(source.text);
  let streaming = !untrack(source.final);
  // The signal reports a write only after the next flush, so the steps read this copy instead.
  let current = received;
  const [published, publish] = createSignal(current, { ownedWrite: true });
  const show = (text: string): void => {
    current = text;
    publish(text);
  };
  /** When the part turned final, and how much showed then. */
  let finalSince: { readonly at: number; readonly from: number } | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastStepAt = 0;

  const schedule = (): void => {
    if (timer !== undefined) return;
    lastStepAt = Date.now();
    timer = setTimeout(step, PACE_STEP_MS);
  };
  const halt = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  function step(): void {
    timer = undefined;
    if (pacingOff()) {
      show(received);
      return;
    }
    const now = Date.now();
    const length = paceStep({
      shown: current.length,
      received,
      streaming,
      elapsedMs: now - lastStepAt,
      atLeast: finalSince && finalDeadline(finalSince, received.length, now),
    });
    if (length > current.length) show(received.slice(0, length));
    // A streaming part whose only rest is an unfinished word waits for its next delta.
    const more = current.length < received.length;
    if (more && (!streaming || stopAfter(received, current.length) !== undefined)) schedule();
  }

  createEffect(
    () => [source.text(), source.final()] as const,
    ([text, final]) => {
      received = text;
      if (!final) finalSince = undefined;
      else if (streaming) finalSince = { at: Date.now(), from: current.length };
      streaming = !final;
      const continues = text.startsWith(current);
      if (continues && !pacingOff()) {
        if (current.length < text.length) schedule();
        return;
      }
      halt();
      show(text);
    },
  );
  onCleanup(halt);

  // Until the effect first runs, and whenever the received text stops extending the shown text,
  // the received text shows.
  const text = (): string => {
    const latest = source.text();
    const paced = published();
    return latest.startsWith(paced) ? paced : latest;
  };
  return { text, final: () => source.final() && text() === source.text() };
}
