// A composer that floats over its log's bottom edge (Studio's chat and the dock card's): the log
// fills its box, its end padding is the composer row's height, so the latest turn and the
// scroll-to-latest pill sit above the composer, and the row's right padding is the log's
// scrollbar gutter, so the composer spans the messages' width.
import { createEffect, createSignal } from "solid-js";

/** Calls `changed` on each size change of `element`; a document without `ResizeObserver` gets none. */
export function observeSize(
  element: HTMLElement,
  changed: (element: HTMLElement) => void,
): () => void {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  const sizes = new ResizeObserver(() => changed(element));
  sizes.observe(element);
  return () => sizes.disconnect();
}

/**
 * Calls `changed` once in the next animation frame after one or more size changes of `element`,
 * so the layout it writes lands outside the observer's delivery: a write inside the callback
 * resized the log the composer floats over and raised "ResizeObserver loop completed with
 * undelivered notifications", which the page's error log recorded. The returned stop disconnects
 * and cancels a pending frame.
 */
export function observeSizeOnFrame(
  element: HTMLElement,
  changed: (element: HTMLElement) => void,
): () => void {
  const view = element.ownerDocument.defaultView;
  if (view === null) return () => undefined;
  let frame = 0;
  const stop = observeSize(element, () => {
    if (frame !== 0) return;
    frame = view.requestAnimationFrame(() => {
      frame = 0;
      changed(element);
    });
  });
  return () => {
    stop();
    if (frame !== 0) view.cancelAnimationFrame(frame);
    frame = 0;
  };
}

/**
 * The composer row's classes while it floats: its margins pass clicks through to the log, and it
 * stacks over the log's raised parts (a step's rail marker, `z-index: 1`).
 */
export const FLOATING_COMPOSER_ROW_CLASS =
  "pointer-events-none absolute inset-x-0 bottom-0 z-2 *:pointer-events-auto";

export interface FloatingComposer {
  /** The log's ref. */
  readonly log: (element: HTMLElement) => void;
  /** The composer row's ref. */
  readonly row: (element: HTMLElement) => void;
  /** The composer row's height in px: the log's end padding and the pill's offset. */
  readonly height: () => number;
  /** The log's scrollbar gutter in px: the row's right padding. */
  readonly gutter: () => number;
  /**
   * Whether `height` is the row's: false until its first measurement, which lands a frame after
   * the row first shows. A log hides its content until then, so nothing centred in it jumps.
   */
  readonly measured: () => boolean;
}

/** Whether `element` has a layout box: not under `display: none`. */
const rendered = (element: HTMLElement): boolean => element.getClientRects().length > 0;

export function createFloatingComposer(): FloatingComposer {
  const [log, setLog] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
  const [row, setRow] = createSignal<HTMLElement | undefined>(undefined, { ownedWrite: true });
  const [height, setHeight] = createSignal(0, { ownedWrite: true });
  const [gutter, setGutter] = createSignal(0, { ownedWrite: true });
  // Without ResizeObserver no measurement comes: the log shows at once.
  const [measured, setMeasured] = createSignal(typeof ResizeObserver === "undefined", {
    ownedWrite: true,
  });
  // A hidden box (Studio closed) measures 0: the last sizes stay, so the next show paints the
  // log's padding right in its first frame instead of a frame later.
  createEffect(row, (element) =>
    element === undefined
      ? undefined
      : observeSizeOnFrame(element, (box) => {
          if (!rendered(box)) return;
          setHeight(box.offsetHeight);
          setMeasured(true);
        }),
  );
  createEffect(log, (element) =>
    element === undefined
      ? undefined
      : observeSizeOnFrame(element, (box) => {
          if (rendered(box)) setGutter(box.offsetWidth - box.clientWidth);
        }),
  );
  return { log: setLog, row: setRow, height, gutter, measured };
}
