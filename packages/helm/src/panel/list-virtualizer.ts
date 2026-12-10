// The Logs tab's row window: a vertical list that mounts only the rows near its scroller's view.
// Row heights live in a ledger keyed by row key. A row starts at its first guess and takes its
// measured height once it renders; the layout is the running sum of those heights, and the window
// is the span of rows that overlaps the view, widened by an overscan on each side.
import { type Accessor, createEffect, createMemo, createSignal, onSettled } from "solid-js";

/** One row: a key unique in the list, and a first guess of its height. */
export interface ListRow {
  readonly key: string;
  readonly size: number;
}

/** A mounted row: its key, its index in the list, and its top in scroll content coordinates. */
export interface WindowRow {
  readonly key: string;
  readonly index: number;
  readonly start: number;
}

export interface RowWindow {
  readonly items: Accessor<readonly WindowRow[]>;
  /** The list's full height. */
  readonly totalSize: Accessor<number>;
  /** A rendered row's ref; the element carries its row index as `data-index`. */
  readonly measureElement: (element: HTMLElement) => void;
}

/**
 * The view height assumed while the scroller reports none (before its first layout, and always in
 * jsdom). A zero-height view would mount no row, and a scroller sized by its rows would then never
 * get a height. About the Logs list in a full-height panel on a laptop screen.
 */
const UNSIZED_VIEW = 640;

/**
 * Where each row starts, from 0: entry `i` is the summed height of the rows before row `i`, and
 * the last entry (one past the last row) is the list's full height.
 */
export function rowOffsets(
  rows: readonly ListRow[],
  heightOf: (row: ListRow) => number,
): Float64Array {
  const offsets = new Float64Array(rows.length + 1);
  rows.forEach((row, index) => {
    offsets[index + 1] = offsets[index]! + heightOf(row);
  });
  return offsets;
}

/** The first row index whose bottom lies below `y`: binary search over {@link rowOffsets}. */
function rowBelow(offsets: Float64Array, y: number): number {
  let low = 0;
  let high = offsets.length - 1;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (offsets[middle + 1]! > y) high = middle;
    else low = middle + 1;
  }
  return low;
}

/**
 * The rows, as a half-open index range, that overlap `[top, bottom)` in list coordinates, with
 * `overscan` more rows on each side, clamped to the list.
 */
export function spanInView(
  offsets: Float64Array,
  top: number,
  bottom: number,
  overscan: number,
): { readonly from: number; readonly to: number } {
  const count = offsets.length - 1;
  if (count === 0) return { from: 0, to: 0 };
  const first = rowBelow(offsets, top);
  let past = first;
  while (past < count && offsets[past]! < bottom) past += 1;
  return { from: Math.max(0, first - overscan), to: Math.min(count, past + overscan) };
}

/**
 * The height of the rows that left the front of the list: those before the new first row in the
 * old list. 0 when the new first row was not in the old list (a list read afresh) or none left.
 */
export function heightLeftFront(
  before: readonly ListRow[],
  after: readonly ListRow[],
  heightOf: (row: ListRow) => number,
): number {
  const head = after[0]?.key;
  let height = 0;
  for (const row of before) {
    if (row.key === head) return height;
    height += heightOf(row);
  }
  return 0;
}

export function createRowWindow(options: {
  readonly rows: Accessor<readonly ListRow[]>;
  readonly getScrollElement: () => HTMLElement | undefined;
  /** The distance from the top of the scroll content to the top of the list. */
  readonly scrollMargin: number;
  readonly overscan: number;
  /**
   * How near the end, in px, the reader counts as at the end: rows leaving the front then shift
   * nothing, since whatever keeps the end in view (Logs' bottom follower) moves the reader.
   */
  readonly endSlack: number;
}): RowWindow {
  // Measured heights by row key. A 0 is never written: a row in a hidden tab measures 0, and
  // keeping it would let every row fit the view, so the list would mount all of them.
  const measured = new Map<string, number>();
  const [ledgerTick, setLedgerTick] = createSignal(0);
  const [scrollTop, setScrollTop] = createSignal(0);
  const [viewHeight, setViewHeight] = createSignal(UNSIZED_VIEW);
  const heightOf = (row: ListRow): number => measured.get(row.key) ?? row.size;

  const offsets = createMemo(() => {
    ledgerTick();
    return rowOffsets(options.rows(), heightOf);
  });
  const items = createMemo((): readonly WindowRow[] => {
    const rows = options.rows();
    const table = offsets();
    const top = scrollTop() - options.scrollMargin;
    const { from, to } = spanInView(table, top, top + viewHeight(), options.overscan);
    const mounted: WindowRow[] = [];
    for (let index = from; index < to; index += 1)
      mounted.push({ key: rows[index]!.key, index, start: options.scrollMargin + table[index]! });
    return mounted;
  });

  // Height still to take off the scroll offset, owed by rows that left the front while the
  // scroller was hidden: a hidden element neither reports nor takes a scroll offset.
  let owed = 0;
  // Whether the reader sat at the end when the scroller last scrolled or resized with a height.
  // The bottom follower keeps such a reader at the end; moving the offset would pull them off it.
  // It is read from those events, never when rows change: by then the list's height already holds
  // the new rows, so a follower not yet caught up would look like a reader away from the end.
  let atEnd = true;
  const readEnd = (scroller: HTMLElement): void => {
    if (scroller.clientHeight === 0) return;
    const below = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;
    atEnd = below < options.endSlack;
  };
  const moveUp = (by: number): void => {
    const scroller = options.getScrollElement();
    if (scroller === undefined || by === 0) return;
    if (scroller.clientHeight === 0) {
      owed += by;
      return;
    }
    scroller.scrollTop = Math.max(0, scroller.scrollTop - by);
    setScrollTop(scroller.scrollTop);
  };

  createEffect(options.rows, (next, previous = []) => {
    // The log drops its oldest rows from the front; a reader away from the end keeps their place.
    if (!atEnd) moveUp(heightLeftFront(previous, next, heightOf));
    const live = new Set(next.map((row) => row.key));
    for (const key of measured.keys()) if (!live.has(key)) measured.delete(key);
  });

  /** Writes a rendered row's height; a row above the view moves the reader with it. */
  const record = (element: Element): void => {
    if (!element.isConnected || !(element instanceof HTMLElement)) return;
    const index = Number(element.dataset.index);
    const row = options.rows()[index];
    const height = element.getBoundingClientRect().height;
    if (row === undefined || height <= 0) return;
    const before = heightOf(row);
    if (before === height) return;
    measured.set(row.key, height);
    setLedgerTick((tick) => tick + 1);
    const bottom = options.scrollMargin + (offsets()[index] ?? 0) + before;
    if (!atEnd && bottom <= scrollTop()) moveUp(before - height);
  };

  const rowSizes =
    typeof ResizeObserver === "function"
      ? new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (!(entry.target instanceof Element)) continue;
            if (entry.target.isConnected) record(entry.target);
            else rowSizes?.unobserve(entry.target);
          }
        })
      : undefined;

  onSettled(() => {
    const scroller = options.getScrollElement();
    if (scroller === undefined) return;
    const readScroll = (): void => {
      readEnd(scroller);
      setScrollTop(scroller.scrollTop);
    };
    const readView = (): void => {
      const height = scroller.clientHeight;
      if (height > 0 && owed > 0) {
        const by = owed;
        owed = 0;
        moveUp(by);
      }
      readEnd(scroller);
      setViewHeight(Math.max(height, 0) || UNSIZED_VIEW);
    };
    const viewSize =
      typeof ResizeObserver === "function" ? new ResizeObserver(readView) : undefined;
    viewSize?.observe(scroller);
    scroller.addEventListener("scroll", readScroll, { passive: true });
    readScroll();
    readView();
    return () => {
      viewSize?.disconnect();
      rowSizes?.disconnect();
      scroller.removeEventListener("scroll", readScroll);
    };
  });

  // Refs arrive before the row's `data-index` and contents are in the DOM, so rows wait in a batch
  // that one microtask measures and starts observing.
  const unmeasured = new Set<HTMLElement>();
  const measureBatch = (): void => {
    const batch = [...unmeasured];
    unmeasured.clear();
    for (const element of batch.filter((candidate) => candidate.isConnected)) {
      record(element);
      rowSizes?.observe(element);
    }
  };
  const totalSize = (): number => offsets().at(-1) ?? 0;
  const measureElement = (element: HTMLElement): void => {
    if (unmeasured.size === 0) queueMicrotask(measureBatch);
    unmeasured.add(element);
  };
  return { items, totalSize, measureElement };
}
