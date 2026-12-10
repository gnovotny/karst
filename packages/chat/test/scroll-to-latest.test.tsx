// @vitest-environment jsdom
// The log's scroll-to-latest pill and edge fades
// (docs/specs/helm.md#panel-and-composer): when the pill shows, its count of
// new turns, dismiss and where it leaves focus, and the jump (smooth, or at once under reduced
// motion); which edges fade. Helm's and `<Chat>`'s wiring is in their panels; looks are in the Helm
// stories.
import { render } from "@solidjs/web";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import type { BottomFollower } from "../src/follow-bottom";
import { createEdgeFades } from "../src/scroll-fades";
import { newTurnsLabel, ScrollToLatest } from "../src/scroll-to-latest";

afterEach(() => {
  document.body.replaceChildren();
  delete (window as { matchMedia?: unknown }).matchMedia;
});

/** A scroller of 600 px over `height` px of content, scrolled to `top`. */
function scroller(height: number, top = 0): HTMLDivElement {
  const element = document.createElement("div");
  // As the hosts' logs are: focusable from script.
  element.tabIndex = -1;
  Object.defineProperties(element, {
    clientHeight: { configurable: true, get: () => 600 },
    scrollHeight: { configurable: true, get: () => height },
  });
  element.scrollTop = top;
  document.body.append(element);
  return element;
}

function fakeFollower(element: HTMLElement) {
  const [following, setFollowing] = createSignal(true, { ownedWrite: true });
  const pins: number[] = [];
  const follower: BottomFollower = {
    ref: () => {},
    content: () => {},
    follow: () => {},
    pin: () => {
      pins.push(1);
      setFollowing(true);
    },
    release: () => setFollowing(false),
    moved: () => {},
    working: () => {},
    hold: () => () => {},
    following,
    element: () => element,
  };
  return { follower, setFollowing, pins };
}

function mount(element: HTMLElement, below = true) {
  const fake = fakeFollower(element);
  const [turns, setTurns] = createSignal(3, { ownedWrite: true });
  const host = document.createElement("div");
  document.body.append(host);
  render(() => <ScrollToLatest follower={fake.follower} below={() => below} turns={turns} />, host);
  flush();
  return { ...fake, host, setTurns };
}

const pill = (host: HTMLElement) => host.querySelector<HTMLElement>("[data-scroll-to-latest]");
const jump = (host: HTMLElement) =>
  host.querySelector<HTMLButtonElement>("[data-scroll-to-latest-jump]");

describe("scroll to latest", () => {
  test("shows while the reader does not follow and content is below", () => {
    const view = mount(scroller(5_000));
    expect(pill(view.host)).toBeNull();
    view.setFollowing(false);
    flush();
    expect(pill(view.host)?.getAttribute("aria-live")).toBe("off");
    expect(jump(view.host)?.getAttribute("aria-label")).toBe("Scroll to latest");
    expect(view.host.querySelector("[data-scroll-to-latest-dismiss]")).toBeNull();
  });

  test("hides with nothing below the view", () => {
    const view = mount(scroller(5_000), false);
    view.setFollowing(false);
    flush();
    expect(pill(view.host)).toBeNull();
  });

  test("counts the turns since the reader stopped following; dismiss drops the count, not the pill", () => {
    const view = mount(scroller(5_000));
    view.setFollowing(false);
    flush();
    view.setTurns(5);
    flush();
    expect(pill(view.host)?.hasAttribute("data-new-turns")).toBe(true);
    expect(pill(view.host)?.textContent).toContain("2 new turns");
    expect(jump(view.host)?.getAttribute("aria-label")).toBe("Scroll to 2 new turns");
    const dismiss = view.host.querySelector<HTMLButtonElement>("[data-scroll-to-latest-dismiss]")!;
    dismiss.focus();
    dismiss.click();
    flush();
    expect(pill(view.host)?.hasAttribute("data-new-turns")).toBe(false);
    expect(jump(view.host)?.getAttribute("aria-label")).toBe("Scroll to latest");
    expect(view.pins).toEqual([]);
    // The dismiss went with the count; its focus moved to the jump beside it.
    expect(document.activeElement).toBe(jump(view.host));
  });

  test("under reduced motion the jump follows at once", () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes("reduce") })) as never;
    const view = mount(scroller(5_000));
    view.setFollowing(false);
    flush();
    jump(view.host)!.click();
    flush();
    expect(view.pins).toEqual([1]);
    expect(pill(view.host)).toBeNull();
  });

  test("otherwise it scrolls smoothly to the end, then follows", () => {
    window.matchMedia = (() => ({ matches: false })) as never;
    const element = scroller(5_000);
    const scrollTo = vi.fn();
    element.scrollTo = scrollTo as never;
    const view = mount(element);
    view.setFollowing(false);
    flush();
    jump(view.host)!.click();
    expect(scrollTo).toHaveBeenCalledWith({ top: 5_000, behavior: "smooth" });
    expect(view.pins).toEqual([]);
    element.dispatchEvent(new Event("scrollend"));
    expect(view.pins).toEqual([1]);
  });

  test("dismiss moves no focus it did not have", () => {
    const view = mount(scroller(5_000));
    view.setFollowing(false);
    flush();
    view.setTurns(5);
    flush();
    view.host.querySelector<HTMLButtonElement>("[data-scroll-to-latest-dismiss]")!.click();
    flush();
    expect(document.activeElement).toBe(document.body);
  });

  test("the jump goes with the pill once the log follows; its focus moves to the log", () => {
    window.matchMedia = ((query: string) => ({ matches: query.includes("reduce") })) as never;
    const log = scroller(5_000);
    const view = mount(log);
    view.setFollowing(false);
    flush();
    jump(view.host)!.focus();
    jump(view.host)!.click();
    expect(pill(view.host)).toBeNull();
    expect(document.activeElement).toBe(log);
  });

  test("focus that moved on during the smooth scroll stays where it went", () => {
    window.matchMedia = (() => ({ matches: false })) as never;
    const log = scroller(5_000);
    log.scrollTo = (() => {}) as never;
    const elsewhere = document.body.appendChild(document.createElement("button"));
    const view = mount(log);
    view.setFollowing(false);
    flush();
    jump(view.host)!.focus();
    jump(view.host)!.click();
    elsewhere.focus();
    log.dispatchEvent(new Event("scrollend"));
    expect(pill(view.host)).toBeNull();
    expect(document.activeElement).toBe(elsewhere);
  });

  test("names one turn in the singular", () => {
    expect(newTurnsLabel(1)).toBe("1 new turn");
    expect(newTurnsLabel(4)).toBe("4 new turns");
  });
});

describe("scroll fades", () => {
  test("an edge fades while content is behind it", async () => {
    const element = scroller(5_000);
    const fades = createRoot(() => createEdgeFades());
    fades.ref(element);
    await Promise.resolve();
    flush();
    expect([fades.top(), fades.bottom()]).toEqual([false, true]);
    element.scrollTop = 2_000;
    element.dispatchEvent(new Event("scroll"));
    flush();
    expect([fades.top(), fades.bottom()]).toEqual([true, true]);
    // 4 px short of the end still hides content; 1 px short is within the slack of a rounded
    // position.
    element.scrollTop = 4_396;
    element.dispatchEvent(new Event("scroll"));
    flush();
    expect([fades.top(), fades.bottom()]).toEqual([true, true]);
    element.scrollTop = 4_399;
    element.dispatchEvent(new Event("scroll"));
    flush();
    expect([fades.top(), fades.bottom()]).toEqual([true, false]);
  });

  test("content that fits fades neither edge", async () => {
    const element = scroller(400);
    const fades = createRoot(() => createEdgeFades());
    fades.ref(element);
    await Promise.resolve();
    flush();
    expect([fades.top(), fades.bottom()]).toEqual([false, false]);
  });
});
