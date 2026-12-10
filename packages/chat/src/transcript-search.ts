// Search in Helm's transcript (docs/specs/helm.md#panel-and-composer).
// The window leaves most turns unmounted, so the browser's find misses them: matching runs on the
// model, over the text a turn shows when unfolded (its prompt and steers, its text entries and
// final answer, its rows' sentences; not tool inputs or results). Going to a hit reveals its turn,
// unfolds it when the hit is folded, and marks the hits in the row with the CSS Custom Highlight
// API.
//
// Example: the query "save  button" is the pattern /save\s+button/giu; in a row whose text is
// `<p>Save</p><p>button</p>` the two paragraphs read "Save\nbutton" (a line break between
// blocks), so the hit starts in the first paragraph's text node and ends in the second's.

import { createContext, createMemo, createSignal, flush, untrack, type Accessor } from "solid-js";

import { turnCardText, type ActivityRow, type ActivityTurn } from "./activity-model";
import type { HelmUserMessage } from "./state";
import { spokenText } from "./transcript-window";

/** Classes for the scroller: the hits' and the current hit's colours. */
export const SEARCH_HIGHLIGHT_CLASS =
  "[&_::highlight(karst-transcript-search)]:bg-primary/20 [&_::highlight(karst-transcript-search-current)]:bg-warning [&_::highlight(karst-transcript-search-current)]:text-warning-foreground";

// ---------------------------------------------------------------------------------------------
// The model
// ---------------------------------------------------------------------------------------------

/** The characters that would act as syntax in a `u` pattern, escaped to stand for themselves. */
const SYNTAX_CHARACTER = /[$()*+./?[\\\]^{|}]/gu;

/**
 * The query as a case-insensitive pattern: its words literally, in order, any run of whitespace
 * between them. Null for a blank query. The model and the page match with the same pattern, so
 * they agree on what a hit is.
 */
function queryPattern(query: string): RegExp | null {
  const trimmed = query.trim();
  if (trimmed === "") return null;
  // Escaping leaves whitespace alone, so the second pass widens exactly the query's own gaps.
  const source = trimmed.replace(SYNTAX_CHARACTER, "\\$&").replace(/\s+/gu, "\\s+");
  return new RegExp(source, "iug");
}

/** How many hits `pattern` (global, never empty) has in `text`. */
function hitCount(text: string, pattern: RegExp): number {
  let count = 0;
  pattern.lastIndex = 0;
  while (pattern.exec(text) !== null) count += 1;
  return count;
}

function rowSentences(rows: readonly ActivityRow[]): string[] {
  return rows.flatMap((row) => [row.view.label, ...rowSentences(row.nested)]);
}

/** A turn's searchable text, in reading order, and whether each piece folds with its card. */
export function searchableText(
  turn: ActivityTurn,
): readonly { readonly text: string; readonly folded: boolean }[] {
  const card = turnCardText(turn) !== null;
  const out: { text: string; folded: boolean }[] = [];
  const bubble = (message: HelmUserMessage | null, folded: boolean): void => {
    for (const part of message?.parts ?? [])
      if (part.kind === "text") out.push({ text: spokenText(part.text), folded });
  };
  bubble(turn.firstBubble, false);
  turn.entries.forEach((entry, index) => {
    const folded = card && entry.fold;
    if (index === turn.answerIndex && turn.finalAnswer !== null)
      out.push({ text: spokenText(turn.finalAnswer.part.text), folded: false });
    // A steer: the person's bubble that continues the turn.
    if (entry.kind === "bubble") bubble(entry.message, folded);
    else if (entry.kind === "text") out.push({ text: spokenText(entry.part.text), folded });
    else if (entry.kind === "row")
      out.push({ text: rowSentences([entry.row]).join("\n"), folded: card && !entry.row.open });
  });
  if (turn.answerIndex >= turn.entries.length && turn.finalAnswer !== null)
    out.push({ text: spokenText(turn.finalAnswer.part.text), folded: false });
  return out;
}

/** One turn's hits: how many, and whether one is in what its card folds. */
export interface TurnHits {
  readonly key: string;
  readonly count: number;
  readonly folded: boolean;
}

/** A turn's hits for a query, kept by turn object: a stable turn is not counted again. */
export type CountedTurns = WeakMap<
  ActivityTurn,
  { readonly query: string; readonly hits: TurnHits | null }
>;

/** Every turn with a hit for `query`, in order; `counted` keeps each turn's count. */
export function searchTurns(
  turns: readonly ActivityTurn[],
  query: string,
  counted?: CountedTurns,
): readonly TurnHits[] {
  const pattern = queryPattern(query);
  if (pattern === null) return [];
  return turns.flatMap((turn) => {
    const known = counted?.get(turn);
    if (known?.query === query) return known.hits === null ? [] : [known.hits];
    let hits = 0;
    let folded = false;
    for (const piece of searchableText(turn)) {
      const found = hitCount(piece.text, pattern);
      hits += found;
      if (found > 0 && piece.folded) folded = true;
    }
    const result = hits > 0 ? { key: turn.key, count: hits, folded } : null;
    counted?.set(turn, { query, hits: result });
    return result === null ? [] : [result];
  });
}

// ---------------------------------------------------------------------------------------------
// The DOM
// ---------------------------------------------------------------------------------------------

/** Whether a reader sees none of `element`: hidden, folded away, inert or for screen readers. */
function unseen(element: Element): boolean {
  return (
    element.hasAttribute("hidden") ||
    element.hasAttribute("inert") ||
    element.getAttribute("aria-hidden") === "true" ||
    element.classList.contains("sr-only")
  );
}

/**
 * The elements that sit inside a line: what Markdown and the transcript put within a paragraph.
 * Any other element (a paragraph, a list item, a cell, a `div`, a button) starts and ends a line,
 * so a tag the transcript adds later separates words by default rather than joining them.
 */
const INLINE_TAGS = new Set([
  "A",
  "ABBR",
  "B",
  "BDI",
  "BDO",
  "CITE",
  "CODE",
  "DATA",
  "DEL",
  "DFN",
  "EM",
  "I",
  "IMG",
  "INS",
  "KBD",
  "LABEL",
  "MARK",
  "Q",
  "S",
  "SAMP",
  "SMALL",
  "SPAN",
  "STRONG",
  "SUB",
  "SUP",
  "TIME",
  "U",
  "VAR",
  "WBR",
]);

/** One text node's place in `PageText.text`: `from` to `to`, end exclusive. */
interface TextPiece {
  readonly node: Text;
  readonly from: number;
  readonly to: number;
}

/** What a reader sees inside an element, as one string with a line break between lines. */
interface PageText {
  readonly text: string;
  /** In order; the line breaks between them belong to none. */
  readonly pieces: readonly TextPiece[];
}

function readPage(root: Element): PageText {
  const pieces: TextPiece[] = [];
  let text = "";
  // A line ended (a block's edge or a `<br>`) since the last text: the next text starts a line.
  let lineEnded = false;
  const visit = (parent: Node): void => {
    for (let node = parent.firstChild; node !== null; node = node.nextSibling) {
      if (node.nodeType === Node.TEXT_NODE) {
        const data = (node as Text).data;
        if (data === "") continue;
        if (lineEnded && text !== "") text += "\n";
        lineEnded = false;
        pieces.push({ node: node as Text, from: text.length, to: text.length + data.length });
        text += data;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const element = node as Element;
        if (unseen(element)) continue;
        if (element.tagName === "BR") {
          lineEnded = true;
          continue;
        }
        const block = !INLINE_TAGS.has(element.tagName);
        if (block) lineEnded = true;
        visit(element);
        if (block) lineEnded = true;
      }
    }
  };
  visit(root);
  return { text, pieces };
}

/** The ranges of `query`'s hits in what `root` shows, in order. */
export function findRanges(root: HTMLElement, query: string): Range[] {
  const pattern = queryPattern(query);
  if (pattern === null) return [];
  const { text, pieces } = readPage(root);
  const ranges: Range[] = [];
  // Hits come in text order and pieces in page order, so one cursor walks both. A hit's first and
  // last characters are query characters, never a line break, so each lies inside some piece.
  let cursor = 0;
  const pieceHolding = (offset: number): TextPiece => {
    while (pieces[cursor]!.to <= offset) cursor += 1;
    return pieces[cursor]!;
  };
  for (const hit of text.matchAll(pattern)) {
    const range = root.ownerDocument.createRange();
    const opening = pieceHolding(hit.index);
    range.setStart(opening.node, hit.index - opening.from);
    const end = hit.index + hit[0].length;
    const closing = pieceHolding(end - 1);
    range.setEnd(closing.node, end - closing.from);
    ranges.push(range);
  }
  return ranges;
}

/** The highlight registry's names: every mounted hit, and the current one painted over it. */
const HIT_LAYER = "karst-transcript-search";
const CURRENT_LAYER = "karst-transcript-search-current";

/**
 * Paints `ranges` as hits and `current` over them. Each registry entry is rewritten from its own
 * list and its stacking rank, and an empty list removes the entry; the current hit ranks above
 * the others so its colour wins where they overlap. No ranges at all means no current hit either.
 */
function paintHits(ranges: readonly Range[], current: Range | undefined): void {
  const registry = globalThis.CSS?.highlights;
  if (registry === undefined || typeof Highlight === "undefined") return;
  const layers: readonly (readonly [name: string, members: readonly Range[]])[] = [
    [HIT_LAYER, ranges],
    [CURRENT_LAYER, ranges.length > 0 && current !== undefined ? [current] : []],
  ];
  layers.forEach(([name, members], rank) => {
    if (members.length === 0) {
      registry.delete(name);
      return;
    }
    const highlight = new Highlight(...members);
    highlight.priority = rank;
    registry.set(name, highlight);
  });
}

// ---------------------------------------------------------------------------------------------
// The search
// ---------------------------------------------------------------------------------------------

/** What a transcript lends its search: its turns, and how to show one. */
export interface SearchableTranscript {
  readonly turns: Accessor<readonly ActivityTurn[]>;
  /**
   * Mounts the turn's row, then runs `step` on it once it rendered. With `hold` the row stays
   * mounted until `release`; without, it follows the window after `step`.
   */
  readonly reveal: (key: string, step: (row: HTMLElement) => void, hold?: boolean) => void;
  /** The search no longer holds a revealed row mounted. */
  readonly release: () => void;
  /** The element that scrolls the transcript, when one does. */
  readonly scroller: () => HTMLElement | undefined;
  /** Opens or closes what the turn's card folds, for search only. */
  readonly unfold: (key: string, open: boolean) => void;
}

/** The search a host (Helm) owns; the transcript inside it attaches. */
export interface TranscriptSearch {
  readonly attach: (transcript: SearchableTranscript) => () => void;
  readonly open: Accessor<boolean>;
  /** Opens the bar and puts the focus in its field, the query selected. */
  readonly show: () => void;
  /**
   * Closes the bar: the marks go, an unfolded turn folds again, the focus returns to where it was,
   * to its turn mounted again when that control left the page, or to the fallback.
   */
  readonly close: () => void;
  /** The bar's field. */
  readonly input: (element: HTMLInputElement) => void;
  readonly query: Accessor<string>;
  readonly setQuery: (query: string) => void;
  /** Hits in the whole transcript. */
  readonly total: Accessor<number>;
  /** The current hit's index, or -1. */
  readonly current: Accessor<number>;
  readonly next: () => void;
  readonly previous: () => void;
}

export const TranscriptSearchContext = createContext<TranscriptSearch | null>(null);

/**
 * Mark passes after a reveal (at most one a frame, each after the page changed) during which the
 * view still follows the hit while the page renders: up to a second at 60 Hz, which bounds a page
 * that never stops changing.
 */
const SETTLE_FRAMES = 60;

export function createTranscriptSearch(
  options: {
    /** Takes the focus when closing has nothing of its own to return it to (Helm's composer). */
    readonly fallbackFocus?: () => void;
  } = {},
): TranscriptSearch {
  const [transcript, setTranscript] = createSignal<SearchableTranscript | null>(null, {
    ownedWrite: true,
  });
  const [open, setOpenSignal] = createSignal(false, { ownedWrite: true });
  const [query, setQuerySignal] = createSignal("", { ownedWrite: true });
  const [currentHit, setCurrent] = createSignal(-1, { ownedWrite: true });
  // A streamed delta re-creates one turn (stable turns): only that one is counted again.
  const counted: CountedTurns = new WeakMap();
  const hits = createMemo((): readonly TurnHits[] => {
    const attached = transcript();
    return attached === null || !open() ? [] : searchTurns(attached.turns(), query(), counted);
  });
  const total = createMemo(() => hits().reduce((sum, turn) => sum + turn.count, 0));
  // A streaming turn can lose hits under the current one: it counts as the last.
  const current = (): number => Math.min(currentHit(), total() - 1);
  let unfolded: string | null = null;
  let generation = 0;
  let field: HTMLInputElement | undefined;
  let returnFocus: HTMLElement | null = null;
  /** The turn holding `returnFocus`: its row may unmount while the search is open. */
  let returnTurn: string | null = null;
  const restoreFocus = (): void => {
    const target = returnFocus;
    const turn = returnTurn;
    returnFocus = null;
    returnTurn = null;
    if (target?.isConnected === true) {
      target.focus();
      return;
    }
    const attached = untrack(transcript);
    if (
      turn === null ||
      attached === null ||
      !untrack(attached.turns).some((t) => t.key === turn)
    ) {
      options.fallbackFocus?.();
      return;
    }
    // The control left the page with its row: the turn mounts again and its "Steps" takes
    // the focus, or the fallback when it has none.
    attached.reveal(turn, (row) => {
      const view = row.querySelector<HTMLElement>("[data-activity-view]");
      if (view === null) options.fallbackFocus?.();
      else view.focus();
    });
  };
  /** `show` asked for the field's focus, which it has not had yet. */
  let wantsFocus = false;
  const focusField = (): void => {
    if (field?.isConnected !== true) return;
    wantsFocus = false;
    field.focus();
    field.select();
  };
  /** Watches the page for the current hit; stopped once it rendered, or the search moved on. */
  let watch: MutationObserver | undefined;
  const stop = (): void => {
    watch?.disconnect();
    watch = undefined;
  };
  const fold = (): void => {
    if (unfolded !== null) untrack(transcript)?.unfold(unfolded, false);
    unfolded = null;
  };
  const go = (at: number): void => {
    // A query set in the same task (a script, not typing) counts once its write is flushed.
    flush();
    const attached = untrack(transcript);
    const list = untrack(hits);
    const all = untrack(total);
    if (attached === null || all === 0) {
      fold();
      setCurrent(-1);
      paintHits([], undefined);
      return;
    }
    const index = ((at % all) + all) % all;
    setCurrent(index);
    let rest = index;
    const turn = list.find((candidate) => {
      if (rest < candidate.count) return true;
      rest -= candidate.count;
      return false;
    });
    if (turn === undefined) return;
    if (unfolded !== turn.key) fold();
    if (turn.folded) {
      attached.unfold(turn.key, true);
      unfolded = turn.key;
    }
    stop();
    const run = (generation += 1);
    const words = untrack(query);
    const key = turn.key;
    attached.reveal(
      key,
      (revealed) => {
        if (run !== generation) return;
        const scroller = attached.scroller();
        const root = scroller ?? revealed.ownerDocument.body;
        // The page goes on rendering after the reveal: Markdown turns its pending source into
        // blocks, the window mounts the rows around the hit and may move or remount its row. A
        // range in a moved or replaced node collapses, so each change marks the hits again (once a
        // frame) and the view follows the hit until the rows in the page have rendered
        // (`SETTLE_FRAMES`); then the watch stops and the view stays where the reader puts it.
        let frames = 0;
        let scheduled = false;
        const mark = (): void => {
          scheduled = false;
          if (run !== generation) return;
          const row =
            [...root.querySelectorAll<HTMLElement>("[data-activity-turn]")].find(
              (element) => element.dataset.activityTurn === key,
            ) ?? (revealed.isConnected ? revealed : undefined);
          if (row === undefined) return;
          const inRow = findRanges(row, words);
          // The model and the page can count a hit differently (Markdown marks, a folded block):
          // the nearest hit the page has is the current one.
          const range = inRow[Math.min(rest, inRow.length - 1)];
          // Every mounted hit is marked, as the browser's find would; the current one stands out.
          paintHits(findRanges(root, words), range);
          // A pass queued before the watch stopped changes nothing more.
          if (frames > 0 && watch === undefined) return;
          // Rendered (or out of frames): this pass puts the hit in the view a last time, and the
          // page is no longer watched. Not on the first pass: the window then mounts the rows
          // around the hit, which also render.
          if (
            frames > 0 &&
            (frames >= SETTLE_FRAMES ||
              root.querySelector('[data-markdown-state="pending"]') === null)
          )
            stop();
          frames += 1;
          // The hit's own box; its element's where a range has none (jsdom).
          const hit = range?.startContainer.parentElement ?? row;
          if (scroller === undefined) {
            // No scroller of the transcript's own: the page scrolls to the hit.
            hit.scrollIntoView?.({ block: "center" });
            return;
          }
          const target =
            typeof range?.getBoundingClientRect === "function"
              ? range.getBoundingClientRect()
              : hit.getBoundingClientRect();
          const view = scroller.getBoundingClientRect();
          scroller.scrollTop += target.top - view.top - (view.height - target.height) / 2;
        };
        watch = new MutationObserver(() => {
          if (scheduled) return;
          scheduled = true;
          requestAnimationFrame(mark);
        });
        watch.observe(root, { childList: true, characterData: true, subtree: true });
        mark();
      },
      true,
    );
  };
  return {
    attach: (next) => {
      setTranscript(() => next);
      return () => {
        if (untrack(transcript) !== next) return;
        // The transcript went (Helm's panel closed): its page is no longer watched or marked, and
        // the turn it unfolded went with it.
        generation += 1;
        stop();
        unfolded = null;
        paintHits([], undefined);
        setTranscript(null);
      };
    },
    open,
    show: () => {
      if (!untrack(open)) {
        const active = globalThis.document?.activeElement;
        returnFocus =
          active instanceof HTMLElement && active !== active.ownerDocument.body ? active : null;
        returnTurn =
          returnFocus?.closest<HTMLElement>("[data-activity-turn]")?.dataset.activityTurn ?? null;
      }
      setOpenSignal(true);
      wantsFocus = true;
      focusField();
    },
    close: () => {
      setOpenSignal(false);
      generation += 1;
      stop();
      fold();
      setCurrent(-1);
      paintHits([], undefined);
      // The hit's turn follows the window again.
      untrack(transcript)?.release();
      restoreFocus();
    },
    input: (element) => {
      field = element;
      // A bar mounted again (Helm's panel reopened) leaves the focus where it is.
      queueMicrotask(() => {
        if (wantsFocus) focusField();
      });
    },
    query,
    setQuery: (next) => {
      setQuerySignal(next);
      generation += 1;
      stop();
      // A new query starts at its first hit; nothing is marked or unfolded until the reader goes
      // to one.
      fold();
      setCurrent(-1);
      paintHits([], undefined);
    },
    total,
    current,
    next: () => go(untrack(current) + 1),
    previous: () => go(untrack(current) < 0 ? -1 : untrack(current) - 1),
  };
}

/** Ctrl+F or Cmd+F with the focus inside `panel`: the transcript's search, not the browser's. */
export function isSearchShortcut(event: KeyboardEvent, panel: Element): boolean {
  if (event.key.toLowerCase() !== "f" || event.altKey || event.shiftKey) return false;
  if (!(event.ctrlKey || event.metaKey)) return false;
  const focused = panel.ownerDocument.activeElement;
  return focused !== null && panel.contains(focused);
}
