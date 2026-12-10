import { createSignal, onCleanup, type Accessor } from "solid-js";

/** How near the bottom, in px, a reader still counts as there (EmDash Build `BuildDetails.tsx:1172`). */
export const FOLLOW_BOTTOM_PX = 80;

/**
 * How long after the reader's input in the scroller (a wheel, a touch, a key, a press) a scroll
 * counts as theirs. Their scroll's first event follows its input within a frame or two.
 */
export const READER_SCROLL_MS = 500;

/** The reader's input that can scroll: a press also starts a scrollbar drag, held until released. */
const READER_INPUT = ["wheel", "touchstart", "touchmove", "keydown", "pointerdown"] as const;

/**
 * A click inside one of these opens something to read: a row, a disclosure, the in-chat expand.
 * Keyboard activation of a button also arrives as a click (`BuildDetails.tsx:1181-1185`).
 */
const OPENS = "button[aria-expanded], summary";

export interface BottomFollower {
  /** The scroller. Its scroll decides whether the reader is at the bottom; opening a row in it stops following. */
  readonly ref: (element: HTMLElement) => void;
  /** The scroller's content: its growth is followed while the reader is at the bottom. */
  readonly content: (element: HTMLElement) => void;
  /** Content changed: scroll to the bottom in the next frame, if following. */
  readonly follow: () => void;
  /** The person acted (a send): follow again from here (`ChatPanel.tsx:555`). */
  readonly pin: () => void;
  /** The view goes elsewhere for the reader (search shows a hit): stop following. */
  readonly release: () => void;
  /**
   * The scroll position just moved to keep what the reader sees (a windowed transcript's
   * anchor): its scroll event is not the reader's, so following stays as it is.
   */
  readonly moved: () => void;
  /**
   * Whether work runs. When it starts, the reader follows if they were near the bottom before the
   * new work grew the content (`BuildDetails.tsx:1131-1133`).
   */
  readonly working: (live: boolean) => void;
  /**
   * Until the returned release: neither the reader's scrolling nor new work starts following (a
   * card the replay answers holds the view on itself; its scroll up passes near the bottom). Only
   * `pin` does.
   */
  readonly hold: () => () => void;
  /** Whether it follows now: a windowed transcript and the scroll-to-latest pill read it. */
  readonly following: Accessor<boolean>;
  /** The scroller `ref` received, until another replaces it. */
  readonly element: Accessor<HTMLElement | undefined>;
}

/**
 * Keeps a scroller at its bottom while the reader is there. A content change scrolls in the next
 * animation frame: reading `scrollHeight` while content is still being built forces an extra layout,
 * and one frame covers every update before it. A `ResizeObserver` on `content` and on the scroller
 * itself scrolls at once, since layout is already done when it calls back
 * (`BuildDetails.tsx:1139-1148`): content that grows, and a scroller that shrinks as something
 * appears beside it. `following` is where it starts, and where a new scroller starts again: a panel
 * opened on finished work starts at the top.
 *
 * While it follows, only the reader's scroll leaves the bottom (`READER_SCROLL_MS`). A scroll the
 * page made, the browser's scroll anchoring as a step above the view changes height or a clamp as
 * a step folds, can arrive after growth the observer has not followed yet; judged by its distance
 * from the grown bottom, it stopped following while the reader watched.
 */
export function createBottomFollower(
  options: { readonly following?: boolean } = {},
): BottomFollower {
  let scroller: HTMLElement | undefined;
  let watched: HTMLElement | undefined;
  // The plain variable decides; the signals mirror it for readers, since a signal write shows only
  // after the next flush.
  let following = options.following ?? true;
  const [followingNow, setFollowingNow] = createSignal(following, { ownedWrite: true });
  const [scrollerNow, setScroller] = createSignal<HTMLElement | undefined>(undefined, {
    ownedWrite: true,
  });
  const setFollowing = (value: boolean): void => {
    following = value;
    setFollowingNow(value);
  };
  let live = false;
  let holds = 0;
  // The content's height when last laid out, before any growth this update has not laid out yet.
  let measured = 0;
  let frame: number | undefined;
  let observer: ResizeObserver | null | undefined;
  // Where `toBottom` last left the scroller. Its scroll event arrives a frame later, by when the
  // content may have grown further: that event is ours, not the reader leaving the bottom.
  let own: number | undefined;
  // Until the next frame's scroll events have run: the scroll position moved to keep the view
  // (`moved`), where it lands once the content settles.
  let kept: number | undefined;
  // When the reader last gave input in the scroller, and whether a press (a scrollbar drag) holds.
  let input = Number.NEGATIVE_INFINITY;
  let pressed = false;

  const near = (element: HTMLElement, height: number): boolean =>
    height - element.scrollTop - element.clientHeight < FOLLOW_BOTTOM_PX;
  const toBottom = (element: HTMLElement): void => {
    const height = element.scrollHeight;
    element.scrollTop = height;
    own = element.scrollTop;
    measured = height;
  };
  const now = (): number => scroller?.ownerDocument.defaultView?.performance.now() ?? Date.now();
  const released = (): void => {
    pressed = false;
  };
  const onInput = (event: Event): void => {
    input = now();
    if (event.type !== "pointerdown" || pressed) return;
    pressed = true;
    const doc = scroller?.ownerDocument;
    doc?.addEventListener("pointerup", released, { once: true, capture: true });
    doc?.addEventListener("pointercancel", released, { once: true, capture: true });
  };
  const onScroll = (): void => {
    if (scroller === undefined || scroller.scrollTop === own || kept !== undefined) return;
    own = undefined;
    // Not the reader's: still at the bottom once the growth is followed.
    if (following && holds === 0 && !pressed && now() - input > READER_SCROLL_MS) {
      follow();
      return;
    }
    measured = scroller.scrollHeight;
    setFollowing(holds === 0 && near(scroller, measured));
  };
  const onClick = (event: Event): void => {
    const target = event.target as Partial<Pick<Element, "closest">> | null;
    if (target?.closest?.(OPENS) != null) setFollowing(false);
  };
  const resized = (): void => {
    if (scroller === undefined) return;
    if (following) toBottom(scroller);
    else measured = scroller.scrollHeight;
  };
  // One observer for the scroller and its content; none without `ResizeObserver`.
  const observe = (element: HTMLElement): void => {
    if (observer === undefined)
      observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resized);
    observer?.observe(element);
  };
  const follow = (): void => {
    const view = scroller?.ownerDocument.defaultView;
    if (!following || frame !== undefined || view == null) return;
    frame = view.requestAnimationFrame(() => {
      frame = undefined;
      if (following && scroller !== undefined) toBottom(scroller);
    });
  };
  const detach = (): void => {
    if (scroller === undefined) return;
    scroller.removeEventListener("scroll", onScroll);
    scroller.removeEventListener("click", onClick, true);
    for (const type of READER_INPUT) scroller.removeEventListener(type, onInput, true);
    observer?.unobserve(scroller);
  };
  onCleanup(() => {
    if (frame !== undefined) scroller?.ownerDocument.defaultView?.cancelAnimationFrame(frame);
    if (kept !== undefined) scroller?.ownerDocument.defaultView?.cancelAnimationFrame(kept);
    detach();
    observer?.disconnect();
  });
  return {
    ref: (element) => {
      if (element === scroller) return;
      detach();
      scroller = element;
      setScroller(element);
      // A new scroller (the log comes back when Helm shows again) starts as the first did.
      setFollowing(options.following ?? true);
      measured = 0;
      own = undefined;
      element.addEventListener("scroll", onScroll, { passive: true });
      element.addEventListener("click", onClick, true);
      for (const type of READER_INPUT)
        element.addEventListener(type, onInput, { capture: true, passive: true });
      observe(element);
    },
    content: (element) => {
      if (element === watched) return;
      if (watched !== undefined) observer?.unobserve(watched);
      watched = element;
      observe(element);
    },
    follow,
    pin: () => {
      setFollowing(true);
      follow();
    },
    release: () => {
      setFollowing(false);
    },
    moved: () => {
      const view = scroller?.ownerDocument.defaultView;
      if (kept === undefined && view != null)
        kept = view.requestAnimationFrame(() => (kept = undefined));
    },
    working: (now) => {
      // A reader already following (a send just pinned them) stays; one who stopped follows again
      // when near the bottom as measured before the new work grew it.
      if (now && !live && scroller !== undefined) {
        if (!following) setFollowing(holds === 0 && near(scroller, measured));
        follow();
      }
      live = now;
    },
    hold: () => {
      holds += 1;
      let held = true;
      return () => {
        if (held) holds -= 1;
        held = false;
      };
    },
    following: followingNow,
    element: scrollerNow,
  };
}
