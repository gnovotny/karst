// @vitest-environment jsdom
// Streaming pacing (docs/specs/helm.md#panel-and-composer): word stops, the pacing step, the final
// deadline and the driver that feeds Markdown the shown text. Timers are faked; the
// browser bench (`tools/transcript-bench`, `pace()`) measures real renders per second.
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import {
  createPacedText,
  finalDeadline,
  PACE_LAG_MS,
  PACE_MIN_CHARS_PER_SECOND,
  PACE_STEP_MS,
  paceStep,
  stopAfter,
} from "../src/paced-text";

const oneStep = { streaming: true, elapsedMs: PACE_STEP_MS };

describe("stopAfter", () => {
  test("stops after a word's trailing whitespace, and not inside an unfinished last word", () => {
    expect(stopAfter("one two  three", 0)).toBe(4);
    expect(stopAfter("one two  three", 4)).toBe(9);
    expect(stopAfter("one two  three", 9)).toBeUndefined();
    expect(stopAfter("  lead\nnext", 0)).toBe(7);
    expect(stopAfter("", 0)).toBeUndefined();
  });

  test("keeps a block opener at a line's start with the word after it", () => {
    expect(stopAfter("## Title here", 0)).toBe(9);
    expect(stopAfter("intro\n- item next", 6)).toBe(13);
    expect(stopAfter("intro\n  12. item next", 6)).toBe(17);
    expect(stopAfter("> - quoted item", 0)).toBe(11);
    // Mid-line, the same tokens are ordinary words.
    expect(stopAfter("a - b", 2)).toBe(4);
    // Seven hashes or a ten-digit number open nothing.
    expect(stopAfter("####### x", 0)).toBe(8);
    expect(stopAfter("1234567890. x", 0)).toBe(12);
  });
});

describe("paceStep", () => {
  test("a step ends on a word stop and moves at least the minimum rate", () => {
    const received = "one two three four five six seven eight nine ten ";
    const length = paceStep({ shown: 0, received, ...oneStep });
    expect(received.slice(0, length)).toMatch(/ $/);
    expect(length).toBeGreaterThanOrEqual((PACE_MIN_CHARS_PER_SECOND * PACE_STEP_MS) / 1000);
  });

  test("while streaming, a last word with no space after it waits; once final it shows", () => {
    const received = "one two thr";
    expect(paceStep({ shown: 8, received, ...oneStep })).toBe(8);
    expect(paceStep({ shown: 8, received, ...oneStep, streaming: false })).toBe(received.length);
  });

  test("the step grows with the backlog, so a long backlog drains about once per lag", () => {
    const received = "word ".repeat(400);
    const near = paceStep({ shown: received.length - 50, received, ...oneStep });
    const far = paceStep({ shown: 0, received, ...oneStep });
    expect(far).toBeGreaterThan(near - (received.length - 50));
    expect(far).toBeGreaterThanOrEqual((received.length * PACE_STEP_MS) / PACE_LAG_MS);
  });

  test("the step follows the time that passed, not a fixed amount", () => {
    const received = "word ".repeat(400);
    const short = paceStep({ shown: 0, received, ...oneStep });
    const long = paceStep({ shown: 0, received, ...oneStep, elapsedMs: 3 * PACE_STEP_MS });
    expect(long).toBeGreaterThanOrEqual(3 * short - 10);
    expect(paceStep({ shown: 0, received, ...oneStep, elapsedMs: 0 })).toBe(0);
  });

  test("a long word shows whole, and the next step continues from its end", () => {
    const received = `${"x".repeat(200)} tail more `;
    const first = paceStep({ shown: 0, received, ...oneStep });
    expect(first).toBe(201);
    expect(paceStep({ shown: first, received, ...oneStep })).toBe(211);
  });

  test("a deadline position is reached whatever the speed", () => {
    const received = "word ".repeat(400);
    expect(paceStep({ shown: 0, received, ...oneStep, atLeast: 1_000 })).toBe(1_000);
  });

  test("nothing behind shows the received text", () => {
    expect(paceStep({ shown: 5, received: "hello", ...oneStep })).toBe(5);
  });
});

describe("finalDeadline", () => {
  test("runs straight from the length shown at final to the end within the lag", () => {
    const since = { at: 1_000, from: 100 };
    expect(finalDeadline(since, 500, 1_000)).toBe(100);
    expect(finalDeadline(since, 500, 1_000 + PACE_LAG_MS / 2)).toBe(300);
    expect(finalDeadline(since, 500, 1_000 + PACE_LAG_MS)).toBe(500);
    expect(finalDeadline(since, 500, 5_000)).toBe(500);
  });
});

describe("createPacedText", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    delete (globalThis as { matchMedia?: unknown }).matchMedia;
  });

  function paced(initial: string, initiallyFinal = false) {
    const [text, setText] = createSignal(initial, { ownedWrite: true });
    const [final, setFinal] = createSignal(initiallyFinal, { ownedWrite: true });
    let shown!: ReturnType<typeof createPacedText>;
    const dispose = createRoot((dispose) => {
      shown = createPacedText({ text, final });
      return dispose;
    });
    flush();
    const set = (next: string, isFinal = false): void => {
      setText(next);
      setFinal(isFinal);
      flush();
    };
    const advance = (ms: number): void => {
      vi.advanceTimersByTime(ms);
      flush();
    };
    return { shown, set, advance, dispose };
  }

  test("a part shows what it holds when it mounts, final or not", () => {
    const view = paced("Already here. ", true);
    expect(view.shown.text()).toBe("Already here. ");
    expect(view.shown.final()).toBe(true);
    view.dispose();
  });

  test("text that arrives shows in steps, and is not final until all of it shows", () => {
    const view = paced("");
    const whole = "word ".repeat(200).trimEnd();
    view.set(whole, true);
    // Before the first step: nothing new yet, and a prefix is never final.
    expect(view.shown.text()).toBe("");
    expect(view.shown.final()).toBe(false);
    view.advance(PACE_STEP_MS);
    const first = view.shown.text().length;
    expect(first).toBeGreaterThan(0);
    expect(first).toBeLessThan(whole.length);
    expect(whole.startsWith(view.shown.text())).toBe(true);
    expect(view.shown.final()).toBe(false);
    view.dispose();
  });

  test("the shown text changes at most 24 times a second however fast deltas arrive", () => {
    const view = paced("");
    const whole = "word ".repeat(2_000);
    let changes = 0;
    let last = view.shown.text();
    // A delta every 5 ms for a second, each read as Markdown would read it.
    for (let ms = 5; ms <= 1_000; ms += 5) {
      view.set(whole.slice(0, ms * 5));
      view.advance(5);
      if (view.shown.text() !== last) changes += 1;
      last = view.shown.text();
    }
    expect(changes).toBeGreaterThan(0);
    expect(changes).toBeLessThanOrEqual(24);
    view.dispose();
  });

  test("a final part shows whole within lagMs and one tick of turning final", () => {
    const view = paced("");
    const whole = "word ".repeat(400).trimEnd();
    view.set(whole.slice(0, 1000));
    view.advance(PACE_STEP_MS);
    view.set(whole, true);
    view.advance(PACE_LAG_MS + PACE_STEP_MS);
    expect(view.shown.text()).toBe(whole);
    expect(view.shown.final()).toBe(true);
    view.dispose();
  });

  test("text that does not continue the shown text, and reduced motion, show at once", () => {
    const view = paced("");
    view.set("First draft of the answer ");
    view.advance(PACE_STEP_MS);
    expect(view.shown.text()).not.toBe("");
    view.set("Rewritten ");
    expect(view.shown.text()).toBe("Rewritten ");
    (globalThis as { matchMedia?: unknown }).matchMedia = (query: string) => ({
      matches: query.includes("reduce"),
    });
    view.set("Rewritten and longer text ", true);
    expect(view.shown.text()).toBe("Rewritten and longer text ");
    expect(view.shown.final()).toBe(true);
    view.dispose();
  });

  test("a hidden document shows the received text at once", () => {
    const view = paced("");
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    view.set("Shown while hidden ");
    expect(view.shown.text()).toBe("Shown while hidden ");
    visibility.mockRestore();
    view.dispose();
  });

  test("disposal stops the timer", () => {
    const view = paced("");
    view.set("word ".repeat(100));
    view.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
