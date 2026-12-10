// Top and bottom fades on a scroller (docs/specs/helm.md#panel-and-composer):
// an edge with more content behind it fades out over 18 px.
//
// Two signals say whether content lies beyond each edge. They are measured again on every scroll
// and whenever the scroller or a watched child changes size; the mask (`SCROLL_FADES_CLASS`) reads
// them from two data attributes. Example: 1,000 px of content in a 600 px scroller scrolled to 150
// has 150 px above and 250 px below the view, so both edges fade.

import { createSignal, onCleanup, type Accessor } from "solid-js";

/**
 * Content hidden beyond an edge by no more than this, px, counts as none. A scroll position can
 * land a fraction of a pixel short of the end, and under browser zoom the rounded `scrollHeight`
 * and `clientHeight` add up to a pixel more; 3 px covers both while no visible line is hidden.
 */
const EDGE_SLACK_PX = 3;

/**
 * The mask for a scroller with `EdgeFades`' data attributes: 18 px at each edge that has content
 * behind it, none at an edge already reached.
 */
export const SCROLL_FADES_CLASS =
  "data-[fade-top]:mask-t-from-[calc(100%-18px)] data-[fade-bottom]:mask-b-from-[calc(100%-18px)]";

export interface EdgeFades {
  /** The scroller: its scroll and its size decide the fades. */
  readonly ref: (element: HTMLElement) => void;
  /** Content that can grow while the scroller keeps its size. */
  readonly watch: (element: HTMLElement) => void;
  /** Content above the view. */
  readonly top: Accessor<boolean>;
  /** Content below the view. */
  readonly bottom: Accessor<boolean>;
}

/** Fade flags for a scroller; spread `data-fade-top={…}` and `data-fade-bottom={…}` from them. */
export function createEdgeFades(): EdgeFades {
  const [top, setTop] = createSignal(false, { ownedWrite: true });
  const [bottom, setBottom] = createSignal(false, { ownedWrite: true });
  let target: HTMLElement | undefined;
  // Created on the first element to watch; absent where the engine has none (a server, an old
  // browser), and then the flags follow scrolling only.
  let resize: ResizeObserver | null | undefined;

  const measure = (): void => {
    if (target === undefined) return;
    const hiddenBelow = target.scrollHeight - target.clientHeight - target.scrollTop;
    setTop(target.scrollTop > EDGE_SLACK_PX);
    setBottom(hiddenBelow > EDGE_SLACK_PX);
  };
  const observe = (element: HTMLElement): void => {
    resize ??= typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    resize?.observe(element);
  };
  const unhook = (): void => {
    target?.removeEventListener("scroll", measure);
    resize?.disconnect();
  };

  onCleanup(() => {
    unhook();
    target = undefined;
    resize = undefined;
  });
  return {
    ref(element) {
      if (target === element) return;
      unhook();
      target = element;
      element.addEventListener("scroll", measure, { passive: true });
      observe(element);
      // The ref runs before layout: the first reading waits for the element to be in place.
      queueMicrotask(measure);
    },
    watch: observe,
    top,
    bottom,
  };
}
