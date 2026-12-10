// @vitest-environment jsdom
// The Logs list's layout and window, and its two size rules: a hidden row keeps its size, and rows
// leaving the front move the reader's scroll offset up by their height. jsdom has no layout: the wiring cases
// set the scroller's heights and fire its resize observer by hand.
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  createRowWindow,
  heightLeftFront,
  rowOffsets,
  spanInView,
  type ListRow,
} from "../src/panel/list-virtualizer";

const rows = (...keys: string[]): ListRow[] => keys.map((key) => ({ key, size: 10 }));
const guessed = (row: ListRow) => row.size;

describe("rowOffsets", () => {
  test("each row starts where the rows before it end; the last entry is the full height", () => {
    const heights: Record<string, number> = { a: 10, b: 30, c: 5 };
    expect([...rowOffsets(rows("a", "b", "c"), (row) => heights[row.key]!)]).toEqual([
      0, 10, 40, 45,
    ]);
    expect([...rowOffsets([], guessed)]).toEqual([0]);
  });
});

describe("spanInView", () => {
  const offsets = rowOffsets(rows(..."abcdefghij".split("")), guessed);

  test("the rows overlapping the view, widened by the overscan and clamped to the list", () => {
    expect(spanInView(offsets, 25, 45, 0)).toEqual({ from: 2, to: 5 });
    expect(spanInView(offsets, 25, 45, 1)).toEqual({ from: 1, to: 6 });
    expect(spanInView(offsets, 0, 1000, 3)).toEqual({ from: 0, to: 10 });
  });

  test("a row whose bottom sits on the view's top is out of view", () => {
    expect(spanInView(offsets, 20, 30, 0)).toEqual({ from: 2, to: 3 });
  });

  test("an empty list and a view past the end mount nothing", () => {
    expect(spanInView(rowOffsets([], guessed), 0, 100, 2)).toEqual({ from: 0, to: 0 });
    expect(spanInView(offsets, 500, 600, 0)).toEqual({ from: 10, to: 10 });
  });
});

describe("heightLeftFront", () => {
  test("rows trimmed from the front while new rows arrive at the end", () => {
    expect(heightLeftFront(rows("a", "b", "c", "d"), rows("c", "d", "e"), guessed)).toBe(20);
  });

  test("an append alone, an empty list and a list read afresh remove nothing", () => {
    expect(heightLeftFront(rows("a", "b"), rows("a", "b", "c"), guessed)).toBe(0);
    expect(heightLeftFront(rows("a", "b"), [], guessed)).toBe(0);
    expect(heightLeftFront([], rows("a"), guessed)).toBe(0);
    expect(heightLeftFront(rows("a", "b"), rows("x", "y"), guessed)).toBe(0);
  });
});

describe("the virtualizer's wiring", () => {
  const ROW = 20;
  const list = (...keys: string[]): ListRow[] => keys.map((key) => ({ key, size: ROW }));
  const settle = async () => {
    flush();
    for (let turn = 0; turn < 3; turn += 1) await Promise.resolve();
    flush();
  };
  let resizes: ((entries: unknown[]) => void)[] = [];

  afterEach(() => {
    resizes = [];
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  /** A scroller with set heights, and a list over it. */
  function mount(initial: readonly ListRow[]) {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: (entries: unknown[]) => void) {
          resizes.push(callback);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const scroller = document.body.appendChild(document.createElement("div"));
    const box = { clientHeight: 100, scrollTop: 0 };
    Object.defineProperty(scroller, "clientHeight", { get: () => box.clientHeight });
    let contentHeight = (): number => 1000;
    Object.defineProperty(scroller, "scrollHeight", { get: () => contentHeight() });
    Object.defineProperty(scroller, "scrollTop", {
      get: () => box.scrollTop,
      set: (value: number) => {
        box.scrollTop = value;
      },
    });
    const [rows, setRows] = createSignal(initial);
    let dispose = () => {};
    const virtualizer = createRoot((done) => {
      dispose = done;
      return createRowWindow({
        rows,
        getScrollElement: () => scroller,
        scrollMargin: 0,
        overscan: 2,
        endSlack: 24,
      });
    });
    const resize = (height: number) => {
      box.clientHeight = height;
      for (const callback of resizes)
        callback([{ borderBoxSize: [{ inlineSize: 300, blockSize: height }] }]);
    };
    /** Makes the scroller's content exactly the list, as the Logs list's box is. */
    const fitContent = () => {
      contentHeight = () => virtualizer.totalSize();
    };
    return { box, scroller, virtualizer, setRows, resize, fitContent, dispose: () => dispose() };
  }

  test("mounts the rows near the view, with the overscan, and follows the scroll", async () => {
    const keys = Array.from({ length: 50 }, (_, index) => String(index));
    const { box, scroller, virtualizer, dispose } = mount(list(...keys));
    const indices = () => virtualizer.items().map((item) => item.index);
    const range = (from: number, to: number) =>
      Array.from({ length: to - from }, (_, offset) => from + offset);
    try {
      await settle();
      expect(indices()).toEqual(range(0, 7));
      box.scrollTop = 400;
      scroller.dispatchEvent(new Event("scroll"));
      await settle();
      expect(indices()).toEqual(range(18, 27));
      expect(virtualizer.items()[0]!.start).toBe(18 * ROW);
      expect(virtualizer.totalSize()).toBe(50 * ROW);
    } finally {
      dispose();
    }
  });

  test("a row that measures 0, as in a hidden tab, keeps its first guess", async () => {
    const { scroller, virtualizer, dispose } = mount(list("a", "b", "c"));
    try {
      await settle();
      expect(virtualizer.totalSize()).toBe(3 * ROW);
      // jsdom lays nothing out, so a row measures 0, as one does in a hidden tab.
      const row = scroller.appendChild(document.createElement("div"));
      row.dataset.index = "0";
      virtualizer.measureElement(row);
      await settle();
      expect(virtualizer.totalSize()).toBe(3 * ROW);
    } finally {
      dispose();
    }
  });

  test("rows leaving the front move a reader away from the end up by their height", async () => {
    const { box, setRows, dispose } = mount(list("a", "b", "c", "d", "e", "f"));
    try {
      await settle();
      box.scrollTop = 50;
      setRows(list("c", "d", "e", "f", "g", "h"));
      await settle();
      expect(box.scrollTop).toBe(50 - 2 * ROW);
    } finally {
      dispose();
    }
  });

  test("a reader at the end stays there when rows leave the front as more arrive", async () => {
    const { box, scroller, setRows, fitContent, dispose } = mount(
      list("a", "b", "c", "d", "e", "f"),
    );
    try {
      fitContent();
      await settle();
      // At the end: 6 rows of 20 px in a 100 px view.
      box.scrollTop = 6 * ROW - 100;
      scroller.dispatchEvent(new Event("scroll"));
      await settle();
      // Two rows leave the front and eight arrive: the list's height already counts them when the
      // rows change, before the follower has scrolled.
      setRows(list("c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n"));
      await settle();
      expect(box.scrollTop).toBe(6 * ROW - 100);
    } finally {
      dispose();
    }
  });

  test("rows that leave while the scroller is hidden shift it once it has a height again", async () => {
    const { box, setRows, resize, dispose } = mount(list("a", "b", "c", "d", "e", "f"));
    try {
      await settle();
      box.scrollTop = 50;
      // The reader's place is read while the scroller still has a height.
      setRows(list("a", "b", "c", "d", "e", "f", "g"));
      await settle();
      resize(0);
      setRows(list("c", "d", "e", "f", "g", "h"));
      await settle();
      expect(box.scrollTop).toBe(50);
      resize(100);
      expect(box.scrollTop).toBe(50 - 2 * ROW);
    } finally {
      dispose();
    }
  });
});
