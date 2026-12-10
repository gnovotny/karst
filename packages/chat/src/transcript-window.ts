// The transcript's window (docs/specs/helm.md#panel-and-composer): which rows
// of a long chat are mounted. Rows stay in normal flow; the list's padding and a row's top margin
// stand in for the rows that are not mounted, so DOM order stays reading order for selection, find
// and focus. Pinned rows (the live turn, turns that hold input, the focused turn, a selection's
// turns) mount wherever the view is. `createBottomFollower` stays the one owner of following: while
// it follows, nothing here moves the scroll position.

import {
  defaultRangeExtractor,
  elementScroll,
  measureElement as rowSizeFromEntry,
  observeElementOffset,
  type Range as VirtualRange,
  Virtualizer,
  type VirtualizerOptions,
} from "@tanstack/virtual-core";
import {
  createContext,
  createEffect,
  createMemo,
  createSignal,
  flush,
  onCleanup,
  untrack,
  type Accessor,
} from "solid-js";

import { turnCardText, type ActivityTurn } from "./activity-model";
import type { BottomFollower } from "./follow-bottom";
import type { HelmMessage, HelmPart } from "./state";

// ---------------------------------------------------------------------------------------------
// Rows: pins, estimates, the spoken answer
// ---------------------------------------------------------------------------------------------

/**
 * A turn mounted wherever the view is (2.2, Pinned rows): it runs, or a row of it holds input that
 * would be lost with the row (an open question or classifier question, a preview's answer form, a
 * misfit or rename confirmation). An open row that holds none (a refusal, a hold card) follows the
 * window; what outlives a row is kept by turn key, and its own disclosures reopen folded.
 */
export function pinnedTurn(turn: ActivityTurn): boolean {
  return turn.live || turn.icon === "question" || turn.rows.some((row) => row.input);
}

/** Average glyph widths of chat text, px: Markdown at `text-sm`, bubbles at `text-base`. */
const SMALL_CHAR = 7;
const BASE_CHAR = 8;
const SMALL_LINE = 22;
const BASE_LINE = 26;
const CODE_LINE = 20;

function wrapped(text: string, perLine: number, lineHeight: number): number {
  let height = 0;
  for (const line of text.split("\n"))
    height += lineHeight * Math.max(1, Math.ceil(line.length / perLine));
  return height;
}

/** Markdown source as the catalog renders it: paragraphs, headings, lists, code blocks, tables. */
export function estimateMarkdownHeight(text: string, width: number): number {
  const perLine = Math.max(16, Math.floor(width / SMALL_CHAR));
  let height = 0;
  let code = false;
  for (const line of text.split("\n")) {
    if (line.trimStart().startsWith("```")) {
      // The code block's padding and border, once at its start.
      height += code ? 0 : 18;
      code = !code;
    } else if (code) height += CODE_LINE;
    else if (line.trim() === "") height += 10;
    else if (line.startsWith("|")) height += /^\|[\s:|-]+\|?$/u.test(line) ? 0 : 37;
    else if (/^#{1,6}\s/u.test(line)) height += 34;
    else height += SMALL_LINE * Math.max(1, Math.ceil(line.length / perLine));
  }
  return height;
}

function partsText(parts: readonly HelmPart[]): string {
  return parts.map((part) => (part.kind === "text" ? part.text : "")).join("\n");
}

/** A user bubble: at most 85% of the width, `px-3.5 py-2`, `text-base leading-relaxed`. */
function bubbleHeight(text: string, width: number): number {
  return 18 + wrapped(text, Math.max(12, Math.floor((width * 0.85 - 28) / BASE_CHAR)), BASE_LINE);
}

/**
 * The view's width assumed before the scroller reports one: between an application chat's 320 px
 * minimum and Helm's 720 px default panel, so an early estimate errs by less either way.
 */
const FALLBACK_VIEW_WIDTH = 520;
/** The narrowest text column an estimate wraps to, px, however narrow the view. */
const NARROWEST_COLUMN = 240;
/** What a row's padding and gutters take from the view's width, px. */
const ROW_INSET = 34;

/** The text column a row wraps its text to in a view `width` wide (0: not measured yet). */
function columnWidth(width: number): number {
  return Math.max(NARROWEST_COLUMN, (width > 0 ? width : FALLBACK_VIEW_WIDTH) - ROW_INSET);
}

/** A turn's height before it is measured: its bubble, card, unfolded entries and final answer. */
export function estimateTurnHeight(turn: ActivityTurn, width: number): number {
  const content = columnWidth(width);
  let height = 0;
  if (turn.firstBubble !== null)
    height += bubbleHeight(partsText(turn.firstBubble.parts), content) + 12;
  // The turn card: its title row and its footer's activity button.
  if (turnCardText(turn) !== null) height += 103;
  for (const entry of turn.entries) {
    if (entry.fold) continue;
    height += entry.kind === "bubble" ? bubbleHeight(partsText(entry.message.parts), content) : 40;
  }
  if (turn.finalAnswer !== null)
    height += estimateMarkdownHeight(turn.finalAnswer.part.text, content);
  return Math.max(24, height);
}

/** A compact transcript row: one message, its tool calls one line each. */
export function estimateMessageHeight(message: HelmMessage, width: number): number {
  const content = columnWidth(width);
  switch (message.role) {
    case "user":
      return bubbleHeight(partsText(message.parts), content);
    case "assistant":
      return Math.max(
        24,
        message.parts.reduce(
          (height, part) =>
            height +
            (part.kind === "text"
              ? estimateMarkdownHeight(part.text, content)
              : part.kind === "tool"
                ? 24
                : 32),
          0,
        ),
      );
    default:
      return 40;
  }
}

/**
 * A final answer as the status region reads it (Q5): the Markdown source without its marks, so a
 * screen reader says the words, not the punctuation.
 */
export function spokenText(markdown: string): string {
  return markdown
    .split("\n")
    .filter((line) => !/^\s*(?:```|\|[\s:|-]+\|?\s*$)/u.test(line))
    .map((line) =>
      line
        .replace(/^\s{0,3}(?:#{1,6}|[-+*>]|\d+[.)])\s+/u, "")
        .replace(/\[([^\]]*)\]\([^)]*\)/gu, "$1")
        .replace(/\*\*|__|~~|`/gu, "")
        .replace(/\s*\|\s*/gu, " ")
        .trim(),
    )
    .filter((line) => line !== "")
    .join("\n");
}

// ---------------------------------------------------------------------------------------------
// The window
// ---------------------------------------------------------------------------------------------

/**
 * The scroller a transcript renders into: Helm's log and `<Chat>`'s log provide their follower.
 * Without one (a composed `<ChatRoot><ChatTranscript/>` in the author's own scroller) every row
 * stays mounted (Q2).
 */
export const TranscriptScrollContext = createContext<BottomFollower | null>(null);

/** How long a reveal waits for its row to enter the page, ms. */
const REVEAL_WAIT_MS = 2_000;

/**
 * Rows kept mounted past each edge of the view. A turn row is often a screen tall, so 4 already
 * holds several screens ready for a fast wheel or a keyboard page; more only adds DOM to lay out.
 */
const OVERSCAN_ROWS = 4;

/** The attribute every windowed row carries: its key. */
export const ROW_ATTRIBUTE = "data-transcript-row";

export interface WindowRow {
  readonly key: string;
  readonly index: number;
  /** Where the row starts and ends in the scroll content, measured or estimated. */
  readonly start: number;
  readonly end: number;
}

export interface TranscriptWindow {
  /** Mounted rows in reading order: the view and its overscan, and every pinned row. */
  readonly rows: Accessor<readonly WindowRow[]>;
  /** The row's index among all rows, or -1. */
  readonly index: (key: string) => number;
  /** A row's element, with `data-transcript-row` set (its ref): its size is measured and kept by key. */
  readonly measure: (element: HTMLElement) => void;
  /** The row's element is discarded (its owner's cleanup), inserted or not: no longer measured. */
  readonly forget: (element: HTMLElement) => void;
  /**
   * The list element: the space above it in the scroller, and the focus and selection inside it.
   * The window writes its padding and its rows' top margins, standing in for the rows not mounted.
   */
  readonly list: (element: HTMLElement) => void;
  /**
   * Mounts the row `key`, then runs `step` on its element. With `hold` the row stays mounted until
   * another is revealed or `release` runs; without, it follows the window once `step` ran (a focus
   * the step puts inside it keeps it). False when no row has the key.
   */
  readonly reveal: (key: string, step: (row: HTMLElement) => void, hold?: boolean) => boolean;
  /** Ends a held reveal: the row follows the window. */
  readonly release: () => void;
}

/** The pinned indexes added to the view's range, in order (`rangeExtractor`). */
export function windowIndexes(range: VirtualRange, pinned: readonly number[]): number[] {
  const indexes = new Set(defaultRangeExtractor(range));
  for (const index of pinned) if (index >= 0 && index < range.count) indexes.add(index);
  return [...indexes].sort((a, b) => a - b);
}

function sameRows(a: readonly WindowRow[], b: readonly WindowRow[]): boolean {
  return (
    a.length === b.length &&
    a.every(
      (row, index) =>
        row.key === b[index]!.key &&
        row.index === b[index]!.index &&
        row.start === b[index]!.start &&
        row.end === b[index]!.end,
    )
  );
}

const sameList = <T>(a: readonly T[], b: readonly T[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** The key of the row holding `node`, when it is inside `list`. */
function rowKeyOf(list: HTMLElement, node: Node | null): string | null {
  const element = node instanceof Element ? node : (node?.parentElement ?? null);
  const row = element?.closest(`[${ROW_ATTRIBUTE}]`);
  return row != null && list.contains(row) ? row.getAttribute(ROW_ATTRIBUTE) : null;
}

/**
 * Every row from a selection's start to its end, so copy never misses a turn (section 4): an end
 * outside the list, or between rows, widens to the first or last row.
 */
export function selectedIndexes(
  list: HTMLElement,
  range: Pick<Range, "startContainer" | "endContainer" | "intersectsNode">,
  index: (key: string) => number,
  count: number,
): readonly number[] {
  if (count === 0 || !range.intersectsNode(list)) return [];
  const start = rowKeyOf(list, range.startContainer);
  const end = rowKeyOf(list, range.endContainer);
  const first = start === null ? 0 : Math.max(0, index(start));
  const last = end === null ? count - 1 : index(end);
  if (last < first) return [];
  return Array.from({ length: last - first + 1 }, (_, offset) => first + offset);
}

/**
 * The spaces the window writes take effect at once. A reduced-motion rule such as
 * `* { transition-duration: 0.01ms !important }` would otherwise turn each into a transition that
 * lands a frame late, and a follower then scrolls against the old height every other frame.
 */
const NO_TRANSITION = "none";

/** Writes a length in pixels; zero clears it. Skips an unchanged value: no style invalidation. */
function setPixels(
  element: HTMLElement,
  property: "marginTop" | "paddingTop" | "paddingBottom",
  value: number,
): void {
  const next = value === 0 ? "" : `${String(value)}px`;
  if (element.style[property] !== next) element.style[property] = next;
}

/** `inner`'s top within `outer`'s scroll content, from a fresh layout. */
function topInContent(inner: Element, outer: Element): number {
  return outer.scrollTop + (inner.getBoundingClientRect().top - outer.getBoundingClientRect().top);
}

/**
 * virtual-core's `observeElementRect` without its first read, which lays the page out while the
 * transcript mounts: the ResizeObserver's first call, after layout and before paint, brings the
 * size. Without a ResizeObserver (jsdom) the scroller reports no height, so every row mounts.
 */
function watchScrollerSize(
  instance: Virtualizer<HTMLElement, HTMLElement>,
  report: (rect: { width: number; height: number }) => void,
): (() => void) | undefined {
  const element = instance.scrollElement;
  const view = instance.targetWindow;
  if (element === null) return undefined;
  if (view?.ResizeObserver === undefined) {
    report({ width: 0, height: 0 });
    return undefined;
  }
  const observer = new view.ResizeObserver(([entry]) => {
    const box = entry?.borderBoxSize[0];
    const rect = box === undefined ? element.getBoundingClientRect() : undefined;
    report({
      width: Math.round(box?.inlineSize ?? rect!.width),
      height: Math.round(box?.blockSize ?? rect!.height),
    });
  });
  observer.observe(element, { box: "border-box" });
  return () => observer.disconnect();
}

export function createTranscriptWindow(options: {
  readonly follower: BottomFollower;
  /** Every row's key, in order. */
  readonly keys: Accessor<readonly string[]>;
  /** A row's height before it was measured, at the scroller's width. */
  readonly estimate: (index: number, width: number) => number;
  /** Indexes the content pins: mounted wherever the view is. */
  readonly pinned: Accessor<readonly number[]>;
  /** The list's gap between rows, px. */
  readonly gap: number;
}): TranscriptWindow {
  const follower = options.follower;
  let list: HTMLElement | undefined;
  // The scroller's width; a change drops every measured height.
  let width = 0;
  // The list's top in the scroll content.
  let margin = 0;
  const following = (): boolean => untrack(follower.following);
  const scroller = (): HTMLElement | undefined => untrack(follower.element);

  const indexes = createMemo(() => new Map(options.keys().map((key, index) => [key, index])));
  const index = (key: string): number => indexes().get(key) ?? -1;
  // The pins the window adds: the focused row, the selection's rows, a held revealed row.
  const [focused, setFocused] = createSignal<string | null>(null, { ownedWrite: true });
  const [selected, setSelected] = createSignal<readonly number[]>([], {
    ownedWrite: true,
    equals: sameList,
  });
  const [revealed, setRevealed] = createSignal<string | null>(null, { ownedWrite: true });
  // The latest reveal, so an older one waiting for its row stops; and the window's end.
  let revealing = 0;
  let disposed = false;
  onCleanup(() => (disposed = true));
  const pins = createMemo(
    (): readonly number[] => {
      const out = new Set(options.pinned());
      for (const key of [focused(), revealed()])
        if (key !== null && index(key) >= 0) out.add(index(key));
      for (const at of selected()) out.add(at);
      return [...out].sort((a, b) => a - b);
    },
    { equals: sameList },
  );
  let keys = untrack(options.keys);
  let pinned = untrack(pins);

  /**
   * Reads the list's top in the scroll content, from a ResizeObserver callback (layout is fresh):
   * the scroller's, and the list's own, since what sits above the list (Helm's empty-chat line)
   * leaves as the list's first rows arrive. True when it moved.
   */
  const measureMargin = (): boolean => {
    const element = scroller();
    if (element === undefined || list === undefined) return false;
    const next = Math.max(0, topInContent(list, element));
    if (next === margin) return false;
    margin = next;
    reconfigure({ scrollMargin: margin });
    return true;
  };
  /** Where the rows end in the scroll content: the list's top plus every row and gap. */
  const contentEnd = (): number => margin + virtualizer.getTotalSize();
  /**
   * The scroll position that shows the end in a view `viewHeight` tall. No layout reads while the
   * transcript mounts: until the scroller's ResizeObserver reports, after layout, the view's height
   * is a guess.
   */
  const endOffset = (viewHeight = virtualizer.scrollRect?.height ?? window.innerHeight): number =>
    Math.max(0, contentEnd() - viewHeight);
  /** Changes some of the virtualizer's options and keeps the rest. */
  const reconfigure = (patch: Partial<VirtualizerOptions<HTMLElement, HTMLElement>>): void => {
    virtualizer.setOptions({ ...virtualizer.options, ...patch });
  };
  /**
   * A new key function each call. virtual-core keeps a row's estimate until its measurement options
   * change, so a new function makes it estimate every row not yet measured again; measured sizes
   * stay.
   */
  const freshKeyOf = () => (at: number) => keys[at] ?? at;

  const virtualizer: Virtualizer<HTMLElement, HTMLElement> = new Virtualizer({
    count: keys.length,
    getScrollElement: () => scroller() ?? null,
    estimateSize: (at) => options.estimate(at, width),
    getItemKey: freshKeyOf(),
    observeElementRect: (instance, report) =>
      watchScrollerSize(instance, (rect) => {
        if (rect.width !== width) {
          const measured = width !== 0;
          width = rect.width;
          // A new width wraps every row anew; the mounted ones report their new size.
          if (measured) instance.measure();
          // The first replaces the fallback width the estimates so far assumed: every row not yet
          // measured is estimated again, at this width.
          else reconfigure({ getItemKey: freshKeyOf() });
        }
        measureMargin();
        // A follower is at the end of the new view. The end computed for the old one stays
        // otherwise when the scroll position cannot move: a log as tall as its content, laid out
        // empty, then given a chat, sends no scroll event and would keep only the chat's last rows.
        if (following()) instance.scrollOffset = endOffset(rect.height);
        report(rect);
      }),
    observeElementOffset,
    // The follower owns the scroll position while it holds the bottom: the virtualizer's own
    // scrolls wait until it lets go.
    scrollToFn: (offset, scroll, instance) => {
      if (!following()) elementScroll(offset, scroll, instance);
    },
    rangeExtractor: (range) => windowIndexes(range, pinned),
    overscan: OVERSCAN_ROWS,
    gap: options.gap,
    anchorTo: "end",
    followOnAppend: false,
    // The follower decides what the end is.
    scrollEndThreshold: -1,
    initialOffset: (): number => (following() ? endOffset() : (scroller()?.scrollTop ?? 0)),
    initialRect: { width: 0, height: window.innerHeight },
  });

  const read = (): readonly WindowRow[] => {
    const items = virtualizer.getVirtualItems();
    const measurements = virtualizer.measurementsCache;
    // A scroller with no height (not laid out, or hidden) has no view: every row mounts, as
    // without a window. The virtualizer extracts no range then, so pins are added here too.
    // `measurementsCache` can be a lazy view: read it by index only.
    const chosen =
      virtualizer.scrollRect?.height === 0
        ? Array.from({ length: keys.length }, (_, at) => measurements[at]!)
        : [
            ...new Map(
              [...items, ...pinned.flatMap((at) => measurements[at] ?? [])].map((item) => [
                item.index,
                item,
              ]),
            ),
          ]
            .sort(([a], [b]) => a - b)
            .map(([, item]) => item);
    return chosen.map((item) => ({
      key: String(item.key),
      index: item.index,
      start: item.start,
      end: item.end,
    }));
  };
  const [rows, setRows] = createSignal<readonly WindowRow[]>(read(), {
    ownedWrite: true,
    equals: sameRows,
  });
  /**
   * Writes the list's padding and each row's top margin from the rows the list holds now, not
   * from `rows()`: Solid holds a list update while a new row reads something pending, and spaces
   * written from `rows()` would then commit without their rows, so the scroll height would not be
   * the virtualizer's and a follower's scroll would move the window back and forth each frame.
   */
  const layout = (): void => {
    const element = list;
    if (element === undefined) return;
    let first: number | undefined;
    let end: number | undefined;
    for (const child of element.children) {
      const key = child.getAttribute(ROW_ATTRIBUTE);
      const at = key === null ? -1 : untrack(() => index(key));
      const item = at < 0 ? undefined : virtualizer.measurementsCache[at];
      if (item === undefined || !(child instanceof HTMLElement)) continue;
      const space = end === undefined ? 0 : Math.max(0, item.start - end - options.gap);
      setPixels(child, "marginTop", space);
      first ??= item.start;
      end = item.end;
    }
    setPixels(element, "paddingTop", first === undefined ? 0 : Math.max(0, first - margin));
    setPixels(element, "paddingBottom", end === undefined ? 0 : Math.max(0, contentEnd() - end));
  };
  const refresh = (): void => {
    setRows(read());
    layout();
  };
  // Measurements and scroll events within a task share one refresh, run as a microtask at its end.
  let batch: Promise<void> | undefined;
  const schedule = (): void => {
    batch ??= Promise.resolve().then(() => {
      batch = undefined;
      if (!disposed) refresh();
    });
  };
  reconfigure({ onChange: schedule });
  // Rows changing size never move the scroll position from here: virtual-core would write it
  // from the offset of its last scroll event, undoing a scroll made since (search going to a
  // hit). The anchor below keeps what the reader sees in place instead.
  virtualizer.shouldAdjustScrollPositionOnItemSizeChange = () => false;

  // New rows, removed rows or new pins: the virtualizer recomputes, anchored to the row in view.
  createEffect(
    () => [options.keys(), pins()] as const,
    ([nextKeys, nextPins]) => {
      const counted = nextKeys.length !== keys.length;
      keys = nextKeys;
      pinned = nextPins;
      // A new extractor function makes virtual-core extract the range again, for the new pins.
      reconfigure({ count: keys.length, rangeExtractor: (range) => windowIndexes(range, pinned) });
      // A follower is at the end however the content changed, and so is the window.
      if (counted && following()) virtualizer.scrollOffset = endOffset();
      virtualizer._willUpdate();
      refresh();
    },
  );
  // The scroller comes and goes with Helm's panel. The anchor is read in the capture phase,
  // before virtual-core's listener moves the window: rows that then mount above at their real
  // height are made up for when they report it.
  let scrolled: HTMLElement | undefined;
  const watchScroll = (element: HTMLElement | undefined): void => {
    scrolled?.removeEventListener("scroll", onScroll, { capture: true });
    scrolled = element;
    element?.addEventListener("scroll", onScroll, { capture: true, passive: true });
  };
  onCleanup(() => watchScroll(undefined));
  createEffect(follower.element, (element) => {
    watchScroll(element);
    if (element === undefined) return;
    // The window anchors rows itself; the browser's anchoring would move them twice.
    element.style.overflowAnchor = "none";
    virtualizer._willUpdate();
    listen();
    schedule();
  });
  onCleanup(virtualizer._didMount());

  const onFocusIn = (event: FocusEvent): void => {
    if (list !== undefined) setFocused(rowKeyOf(list, event.target as Node));
  };
  const onFocusOut = (event: FocusEvent): void => {
    if (list === undefined) return;
    const next = event.relatedTarget as Node | null;
    if (next === null || !list.contains(next)) setFocused(null);
  };
  const onSelectionChange = (): void => {
    const selection = list?.ownerDocument.getSelection();
    if (
      list === undefined ||
      selection == null ||
      selection.isCollapsed ||
      selection.rangeCount === 0
    )
      setSelected([]);
    else setSelected(selectedIndexes(list, selection.getRangeAt(0), index, keys.length));
  };
  // The document the selection listener is on. A ref runs before its element is inserted, while
  // the element still belongs to the template's inert document: listen once it is in the page.
  let listening: Document | undefined;
  const listen = (): void => {
    const page = list?.isConnected === true ? list.ownerDocument : undefined;
    if (page === listening) return;
    listening?.removeEventListener("selectionchange", onSelectionChange);
    listening = page;
    page?.addEventListener("selectionchange", onSelectionChange);
  };
  const detach = (): void => {
    list?.removeEventListener("focusin", onFocusIn);
    list?.removeEventListener("focusout", onFocusOut);
    listening?.removeEventListener("selectionchange", onSelectionChange);
    listening = undefined;
  };
  onCleanup(detach);

  // What the reader sees stays put, as the browser's scroll anchoring keeps it (the log turns
  // that off): the first row in view is anchored on its first element in view, read on each
  // scroll, and when rows change size the scroll position moves by how far that element moved.
  // Growth above it (a row wholly above, content inserted at the cut row's start, an image
  // loading above the fold) keeps the view; growth below it (a turn expanding, an answer
  // streaming) moves nothing. A scroll since the read (search centring a hit in the frame rows
  // resize) makes it stale: the anchor is read again, not held. An element the row replaced falls
  // back to the row's own top.
  let anchor: {
    readonly row: Element;
    readonly rowAt: number;
    readonly element: Element;
    readonly at: number;
    readonly scrollTop: number;
  } | null = null;
  const place = (node: Element, view: HTMLElement, top: number): number =>
    node.getBoundingClientRect().top - top + view.scrollTop;
  const readAnchor = (): typeof anchor => {
    const view = scroller();
    if (view === undefined || list === undefined || following()) return null;
    const top = view.getBoundingClientRect().top;
    for (const row of list.children) {
      if (!row.hasAttribute(ROW_ATTRIBUTE)) continue;
      const box = row.getBoundingClientRect();
      if (box.bottom <= top) continue;
      let node: Element = row;
      if (box.top < top)
        for (let child = row.firstElementChild; child !== null;) {
          const inner = child.getBoundingClientRect();
          if (inner.bottom > top && inner.height > 0) {
            node = child;
            child = child.firstElementChild;
          } else child = child.nextElementSibling;
        }
      const rowAt = box.top - top + view.scrollTop;
      return {
        row,
        rowAt,
        element: node,
        at: node === row ? rowAt : place(node, view, top),
        scrollTop: view.scrollTop,
      };
    }
    return null;
  };
  const holdAnchor = (): void => {
    const view = scroller();
    if (
      anchor !== null &&
      view !== undefined &&
      !following() &&
      view.scrollTop === anchor.scrollTop
    ) {
      const { row, rowAt, element, at } = anchor;
      const [node, was] =
        element.isConnected && row.contains(element) ? [element, at] : [row, rowAt];
      if (node.isConnected) {
        const drift = place(node, view, view.getBoundingClientRect().top) - was;
        if (Math.abs(drift) >= 1) {
          view.scrollTop += drift;
          follower.moved();
        }
      }
    }
    anchor = readAnchor();
  };
  // The event of the anchor's own move (the position it was read at) keeps it: rows that moved
  // since are held when they are next laid out.
  const onScroll = (): void => {
    if (anchor === null || scroller()?.scrollTop !== anchor.scrollTop) anchor = readAnchor();
  };
  // Following stops (the reader opened something, search went to a hit): what is in view now is
  // held from here.
  createEffect(follower.following, (now) => {
    if (!now) anchor = readAnchor();
  });
  // Row sizes come from each row's ResizeObserver entry, after layout, so measuring never lays the
  // page out mid-render; the list's entry re-reads its top. A row is observed from its ref on, in
  // the page or not yet: one whose insertion waits (a first render held for Markdown) reports its
  // size once it is laid out. A row stops being observed when its owner discards it (`forget`),
  // whether it was ever inserted or not.
  const RowObserver = window.ResizeObserver as typeof ResizeObserver | undefined;
  const sizes =
    RowObserver === undefined
      ? undefined
      : new RowObserver((entries) => {
          for (const entry of entries) {
            if (entry.target === list) {
              if (measureMargin()) schedule();
              continue;
            }
            const row = entry.target as HTMLElement;
            const key = row.isConnected ? row.getAttribute(ROW_ATTRIBUTE) : null;
            const at = key === null ? -1 : index(key);
            if (at >= 0) virtualizer.resizeItem(at, rowSizeFromEntry(row, entry, virtualizer));
          }
          holdAnchor();
        });
  onCleanup(() => sizes?.disconnect());
  // The list's rows as the page has them: the spaces follow each insertion and removal.
  const rowsChanged = new MutationObserver(layout);
  onCleanup(() => rowsChanged.disconnect());
  return {
    rows,
    index,
    measure: (element) => {
      element.style.transitionProperty = NO_TRANSITION;
      sizes?.observe(element, { box: "border-box" });
    },
    forget: (element) => sizes?.unobserve(element),
    list: (element) => {
      if (element === list) return;
      detach();
      if (list !== undefined) sizes?.unobserve(list);
      list = element;
      sizes?.observe(element, { box: "border-box" });
      rowsChanged.disconnect();
      rowsChanged.observe(element, { childList: true });
      element.style.transitionProperty = NO_TRANSITION;
      element.addEventListener("focusin", onFocusIn);
      element.addEventListener("focusout", onFocusOut);
      queueMicrotask(listen);
    },
    reveal: (key, step, hold = false) => {
      const root = list;
      if (root === undefined || index(key) < 0) return false;
      setRevealed(key);
      const run = (): boolean => {
        const row = [...root.querySelectorAll<HTMLElement>(`[${ROW_ATTRIBUTE}]`)].find(
          (element) => element.getAttribute(ROW_ATTRIBUTE) === key,
        );
        if (row === undefined) return false;
        // The row just mounted: place it now, not when the list's observer runs, so the caller
        // scrolls to where it stays.
        layout();
        step(row);
        if (!hold) setRevealed(null);
        return true;
      };
      // From an event the row mounts now. Inside a flush already running (an effect), `flush()`
      // does nothing and the row mounts when that flush ends; a commit held for pending async
      // inserts it later still. So it is tried again each frame for `REVEAL_WAIT_MS`: a reveal
      // that gives up drops its pin, and a newer reveal, a release or the window's end stops it.
      const attempt = (revealing += 1);
      const view = root.ownerDocument.defaultView ?? window;
      const deadline = view.performance.now() + REVEAL_WAIT_MS;
      const retry = (): void => {
        if (disposed || attempt !== revealing) return;
        flush();
        if (run()) return;
        if (view.performance.now() < deadline) view.requestAnimationFrame(retry);
        else setRevealed(null);
      };
      flush();
      if (!run()) queueMicrotask(retry);
      return true;
    },
    release: () => {
      revealing += 1;
      setRevealed(null);
    },
  };
}
