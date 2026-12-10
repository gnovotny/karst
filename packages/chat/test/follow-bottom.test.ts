// @vitest-environment jsdom
// The bottom follower behind Helm's log, its activity panel, and the logs and history panels, with a
// stand-in scroller and `ResizeObserver` (EmDash Build `BuildDetails.tsx:1123-1148,1172,1181-1185`,
// `ChatPanel.tsx:555`; their tests `build-details-ui.test.tsx:1805,2442,2508` are the case list).
import { createRoot, flush } from "solid-js";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createBottomFollower, READER_SCROLL_MS, type BottomFollower } from "../src/follow-bottom";

let frames: FrameRequestCallback[];
/** Each live observer: its callback and the elements it watches. */
let observers: { readonly callback: () => void; readonly targets: Set<Element> }[];

/** `target` was laid out at a new size: the observers watching it call back. */
function resized(target: Element): void {
  for (const observer of [...observers]) if (observer.targets.has(target)) observer.callback();
}

beforeEach(() => {
  frames = [];
  observers = [];
  vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly #entry: { readonly callback: () => void; readonly targets: Set<Element> };
      constructor(callback: () => void) {
        this.#entry = { callback, targets: new Set() };
        observers.push(this.#entry);
      }
      observe(target: Element): void {
        this.#entry.targets.add(target);
      }
      unobserve(target: Element): void {
        this.#entry.targets.delete(target);
      }
      disconnect(): void {
        observers.splice(observers.indexOf(this.#entry), 1);
      }
    },
  );
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

/** A scroller whose content height the test sets, 200 px tall, with content and a row trigger. */
function scroller() {
  let height = 200;
  let client = 200;
  const element = document.createElement("div");
  Object.defineProperties(element, {
    scrollHeight: { configurable: true, get: () => height },
    clientHeight: { configurable: true, get: () => client },
  });
  const content = document.createElement("div");
  const trigger = document.createElement("button");
  trigger.setAttribute("aria-expanded", "false");
  const label = document.createElement("span");
  label.textContent = "Read app.tsx";
  trigger.append(label);
  const copy = document.createElement("button");
  const text = document.createElement("p");
  content.append(trigger, copy, text);
  element.append(content);
  document.body.append(element);
  return {
    element,
    content,
    trigger,
    label,
    copy,
    text,
    /** The content grows to `next` and, unless `laidOut` is false, is laid out. */
    grow(next: number, laidOut = true): void {
      height = next;
      if (laidOut) resized(content);
    },
    /** The scroller's own height changes to `next` (a bar appears beside it) and is laid out. */
    resize(next: number): void {
      client = next;
      resized(element);
    },
    /** The reader scrolls to `top`: a wheel, then its scroll. */
    scroll(top: number): void {
      element.dispatchEvent(new Event("wheel"));
      element.scrollTop = top;
      element.dispatchEvent(new Event("scroll"));
    },
    /** The page moves the scroll position to `top` with no input (scroll anchoring, a clamp). */
    moveWithoutInput(top: number): void {
      element.scrollTop = top;
      element.dispatchEvent(new Event("scroll"));
    },
  };
}

function runFrames(): void {
  for (const frame of frames.splice(0)) frame(0);
}

/** A follower in a root, as a host creates it; `dispose` ends it. */
function follower(
  view: ReturnType<typeof scroller>,
  options?: { following?: boolean },
): { bottom: BottomFollower; dispose: () => void } {
  return createRoot((dispose) => {
    const bottom = createBottomFollower(options);
    bottom.ref(view.element);
    bottom.content(view.content);
    return { bottom, dispose };
  });
}

describe("bottom follower", () => {
  test("scrolls once per frame after updates, and only while the reader is at the bottom", () => {
    const view = scroller();
    const { bottom, dispose } = createRoot((dispose) => {
      const bottom = createBottomFollower();
      bottom.ref(view.element);
      return { bottom, dispose };
    });
    view.grow(500, false);
    bottom.follow();
    bottom.follow();
    // Nothing reads layout while the tree is still being built.
    expect(view.element.scrollTop).toBe(0);
    expect(frames).toHaveLength(1);
    runFrames();
    expect(view.element.scrollTop).toBe(500);
    view.scroll(100);
    bottom.follow();
    expect(frames).toHaveLength(0);
    dispose();
  });

  test("counts a reader within 80 px of the bottom as there (`BuildDetails.tsx:1172`)", () => {
    const view = scroller();
    const { dispose } = follower(view);
    view.grow(1000);
    view.scroll(721);
    view.grow(1100);
    expect(view.element.scrollTop).toBe(1100);
    view.scroll(820);
    view.grow(1200);
    expect(view.element.scrollTop).toBe(820);
    dispose();
  });

  test("stops listening and observing when its owner ends", () => {
    const view = scroller();
    const remove = vi.spyOn(view.element, "removeEventListener");
    const { dispose } = follower(view);
    expect(observers).toHaveLength(1);
    dispose();
    expect(observers).toHaveLength(0);
    expect(remove.mock.calls.map(([type]) => type).sort()).toEqual([
      "click",
      "keydown",
      "pointerdown",
      "scroll",
      "touchmove",
      "touchstart",
      "wheel",
    ]);
  });

  test("keeps a following reader at the bottom when the scroller shrinks", () => {
    const view = scroller();
    const { dispose } = follower(view);
    view.grow(1000);
    expect(view.element.scrollTop).toBe(1000);
    view.element.scrollTop = 800;
    // A bar appears above the composer: the scroller loses 108 px, the content stays.
    view.resize(92);
    expect(view.element.scrollTop).toBe(1000);
    dispose();
  });

  test("keeps following when content grows again before its own scroll event arrives", () => {
    const view = scroller();
    const { dispose } = follower(view);
    view.grow(1000);
    expect(view.element.scrollTop).toBe(1000);
    // An error card and the Retry bar land between the follower's scroll and its event.
    view.grow(1400, false);
    view.element.dispatchEvent(new Event("scroll"));
    view.grow(1400);
    expect(view.element.scrollTop).toBe(1400);
    dispose();
  });

  test("keeps following through a scroll the reader did not make, after growth not yet followed", () => {
    // A step folds or one above the view changes height: the browser moves the scroll position,
    // and the event arrives after the next step grew the content, before the observer follows it.
    const view = scroller();
    const { bottom, dispose } = follower(view);
    view.grow(1000);
    view.grow(1300, false);
    view.moveWithoutInput(802);
    flush();
    expect(bottom.following()).toBe(true);
    view.grow(1300);
    expect(view.element.scrollTop).toBe(1300);
    // The reader's own scroll up, as before, leaves the bottom.
    view.scroll(400);
    view.grow(1600);
    expect(view.element.scrollTop).toBe(400);
    dispose();
  });

  test("a scrollbar drag is the reader's for as long as the press holds", () => {
    vi.useFakeTimers({ toFake: ["performance"] });
    const view = scroller();
    const { dispose } = follower(view);
    view.grow(1000);
    view.element.dispatchEvent(new Event("pointerdown"));
    vi.advanceTimersByTime(READER_SCROLL_MS * 4);
    view.moveWithoutInput(300);
    view.grow(1400);
    expect(view.element.scrollTop).toBe(300);
    document.dispatchEvent(new Event("pointerup"));
    dispose();
  });

  test("starts again on a new scroller, as the log does when Helm shows again", () => {
    const first = scroller();
    const { bottom, dispose } = follower(first);
    first.grow(1000);
    first.scroll(100);
    const second = scroller();
    bottom.ref(second.element);
    bottom.content(second.content);
    second.grow(900);
    expect(second.element.scrollTop).toBe(900);
    dispose();
  });
});

// The log starts following; the content effect and a send drive it.
describe("in the log", () => {
  test("follows growth while the reader is at the bottom", () => {
    const view = scroller();
    const { dispose } = follower(view);
    view.grow(900);
    expect(view.element.scrollTop).toBe(900);
    dispose();
  });

  test("does not yank a reader to the bottom when new activity streams", () => {
    const view = scroller();
    const { bottom, dispose } = follower(view);
    bottom.working(true);
    view.grow(1000);
    view.scroll(100);
    view.grow(1400);
    bottom.follow();
    runFrames();
    expect(view.element.scrollTop).toBe(100);
    dispose();
  });

  test("a hold keeps following off through scrolls near the bottom and new work, until released", () => {
    // A replay-answered card scrolls into view: the scroll passes near the bottom on its way up.
    const view = scroller();
    const { bottom, dispose } = follower(view);
    view.grow(1000);
    runFrames();
    const unhold = bottom.hold();
    bottom.release();
    view.scroll(760);
    flush();
    expect(bottom.following()).toBe(false);
    bottom.working(true);
    view.grow(1200);
    bottom.follow();
    runFrames();
    expect(view.element.scrollTop).toBe(760);
    unhold();
    view.scroll(990);
    flush();
    expect(bottom.following()).toBe(true);
    dispose();
  });

  test("sending re-pins a reader who scrolled up (`ChatPanel.tsx:555`)", () => {
    const view = scroller();
    const { bottom, dispose } = follower(view);
    view.grow(1000);
    view.scroll(100);
    bottom.pin();
    runFrames();
    expect(view.element.scrollTop).toBe(1000);
    view.grow(1300);
    expect(view.element.scrollTop).toBe(1300);
    dispose();
  });

  test("a send's re-pin survives the work it starts", () => {
    const view = scroller();
    const { bottom, dispose } = follower(view);
    view.grow(1000);
    view.scroll(100);
    bottom.pin();
    // The run starts before the pin's frame: the reader was far up, but the send pinned them.
    bottom.working(true);
    runFrames();
    expect(view.element.scrollTop).toBe(1000);
    dispose();
  });

  test("does not scroll when a reader opens a row", () => {
    const view = scroller();
    const { bottom, dispose } = follower(view);
    bottom.working(true);
    view.grow(900);
    view.scroll(700);
    // Selecting text keeps following, and so does a button that opens nothing (a copy).
    view.text.click();
    view.copy.click();
    view.grow(1100);
    expect(view.element.scrollTop).toBe(1100);
    // A click inside a row's trigger opens it: following stops.
    view.label.click();
    view.grow(1600);
    expect(view.element.scrollTop).toBe(1100);
    bottom.follow();
    runFrames();
    expect(view.element.scrollTop).toBe(1100);
    // Back at the bottom, it follows again.
    view.scroll(1400);
    view.grow(1800);
    expect(view.element.scrollTop).toBe(1800);
    dispose();
  });

  test("follows new work when the reader is near the bottom as it starts (`BuildDetails.tsx:1131-1133`)", () => {
    const view = scroller();
    const { bottom, dispose } = follower(view);
    view.grow(900);
    view.trigger.click();
    // The work's first rows render before they are laid out: measured before they grew.
    bottom.working(true);
    runFrames();
    view.grow(1500);
    expect(view.element.scrollTop).toBe(1500);
    dispose();
  });

  test("leaves a reader who scrolled up where they are when work starts", () => {
    const view = scroller();
    const { bottom, dispose } = follower(view);
    view.grow(1000);
    view.scroll(300);
    bottom.working(true);
    runFrames();
    view.grow(1500);
    expect(view.element.scrollTop).toBe(300);
    dispose();
  });
});

// The panel starts following a running turn and stays at the top of a finished one; work starting
// re-checks it, as the turn's `live` does.
describe("in the activity panel", () => {
  test("follows a running turn's growth, and starts at the top of a finished one", () => {
    const running = scroller();
    const live = follower(running, { following: true });
    live.bottom.working(true);
    running.grow(900);
    expect(running.element.scrollTop).toBe(900);
    live.dispose();
    const finished = scroller();
    const done = follower(finished, { following: false });
    finished.grow(900);
    expect(finished.element.scrollTop).toBe(0);
    done.dispose();
  });

  test("does not yank a reader to the bottom when new activity streams", () => {
    const view = scroller();
    const { bottom, dispose } = follower(view, { following: true });
    bottom.working(true);
    view.grow(1000);
    view.scroll(100);
    view.grow(1400);
    expect(view.element.scrollTop).toBe(100);
    dispose();
  });

  test("does not scroll when a reader opens a step", () => {
    // Finished: a reader at the bottom opens a step.
    const finished = scroller();
    const done = follower(finished, { following: false });
    finished.grow(900);
    finished.scroll(700);
    finished.trigger.click();
    finished.grow(1400);
    expect(finished.element.scrollTop).toBe(700);
    done.dispose();
    // While following live work, selecting text keeps following...
    const running = scroller();
    const live = follower(running, { following: true });
    live.bottom.working(true);
    running.grow(900);
    running.scroll(700);
    running.text.click();
    running.grow(1100);
    expect(running.element.scrollTop).toBe(1100);
    // ...but opening a step stops it.
    running.label.click();
    running.grow(1600);
    expect(running.element.scrollTop).toBe(1100);
    live.dispose();
  });

  test("follows new work that starts after opening an idle, short timeline", () => {
    const view = scroller();
    const { bottom, dispose } = follower(view, { following: false });
    // Opened idle: the short timeline is laid out, nothing to scroll.
    view.grow(200);
    bottom.working(false);
    // The turn continues: its new rows render, then lay out.
    bottom.working(true);
    runFrames();
    view.grow(900);
    expect(view.element.scrollTop).toBe(900);
    dispose();
  });
});
