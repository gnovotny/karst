// @vitest-environment jsdom
/**
 * The preview follower: which focus opens which page, the Stay here bar, the person's own
 * navigation, and where a call's end leaves the page. jsdom has no Navigation API, so one case
 * installs a stand-in that reports each history write as Chrome's does. jsdom cannot dispatch a
 * trusted event, so the scroll cases call the follower's own listeners with one; a real trusted
 * `input` and wheel are browser-lane cases (`route-preview-browser.test.ts`). Also what the
 * follower publishes of its bars for Helm's dock.
 */
import { AGENT_OVERLAY_EVENT, type AgentOverlayDetail } from "@karst/client-runtime/helm-document";
import {
  blockPartialPreviewInteraction,
  enablePartialPreviewFenceV1,
  partialPreviewShownV1,
} from "@karst/client-runtime/partial-preview-interaction";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createPreviewFollower,
  PROJECT_AGENT_FOLLOW_ATTRIBUTE,
  PROJECT_AGENT_OVERLAY_ATTRIBUTE,
  PROJECT_AGENT_OVERLAY_BODY_ATTRIBUTE,
  type PreviewOverlayMountV1,
} from "../src/preview-follow";
import type { PreviewFocusV1 } from "../src/preview-focus";

const route = (address: string): PreviewFocusV1 => ({
  kind: "route",
  address,
  path: `src/routes${address}.tsx`,
});
const component = (routes: readonly string[]): PreviewFocusV1 => ({
  kind: "component",
  path: "src/card.tsx",
  routes,
});

let layer: HTMLElement;
const cleanups: (() => void)[] = [];
beforeEach(() => {
  history.replaceState(null, "", "/");
  layer = document.createElement("div");
  document.body.append(layer);
});
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

/** The follow part of each agent overlay detail published for the dock. */
function followDetails() {
  const seen: AgentOverlayDetail["follow"][] = [];
  const listen = (event: Event) =>
    seen.push((event as CustomEvent<AgentOverlayDetail>).detail.follow);
  document.addEventListener(AGENT_OVERLAY_EVENT, listen);
  cleanups.push(() => document.removeEventListener(AGENT_OVERLAY_EVENT, listen));
  return seen;
}

/** A follower whose `navigate` pushes the address, as the Router does on the port's link click. */
function follower(mounted?: (path: string) => boolean | undefined) {
  const opened: string[] = [];
  const back = vi.spyOn(history, "go").mockImplementation(() => undefined);
  const follow = createPreviewFollower({
    view: window,
    document,
    navigate: (url) => {
      opened.push(url);
      history.pushState(null, "", url);
    },
    layer: () => layer,
    ...(mounted === undefined ? {} : { mounted }),
  });
  cleanups.push(() => {
    follow.dispose();
    back.mockRestore();
  });
  const bar = () => layer.querySelector<HTMLElement>(`[${PROJECT_AGENT_FOLLOW_ATTRIBUTE}]`);
  return { follow, opened, back, bar };
}

describe("following a focus", () => {
  it("opens a route's address once, shows the bar, and goes back when the call ends unsaved", () => {
    const { follow, opened, back, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    follow.painted("call-1", route("/contacts"));
    expect(opened).toEqual(["/contacts"]);
    expect(bar()?.textContent).toContain("Following the agent to /contacts");
    // A file with no component leaves the page where it is.
    follow.painted("call-1", undefined);
    expect(location.pathname).toBe("/contacts");
    follow.ended(false);
    expect(back.mock.calls).toEqual([[-1]]);
    expect(bar()).toBeNull();
  });

  it("goes back over every hop the follower took to where the follow started", () => {
    const { follow, opened, back } = follower();
    follow.painted("call-1", route("/contacts"));
    follow.painted("call-1", route("/about"));
    expect(opened).toEqual(["/contacts", "/about"]);
    follow.ended(false);
    expect(back.mock.calls).toEqual([[-2]]);
  });

  it("stays where it followed to when the call saves", () => {
    const { follow, back, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    // Its own save's release names it.
    follow.ended(true, { callId: "call-1" });
    expect(back).not.toHaveBeenCalled();
    expect(bar()).toBeNull();
    expect(location.pathname).toBe("/contacts");
    // A later end that is not this call's paints nothing to return from.
    follow.ended(false);
    expect(back).not.toHaveBeenCalled();
  });

  it("a release saving a call this page painted nothing of follows to where its change shows, as a paint would; one it painted stays", () => {
    const { follow, opened, back, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    // The painted call's save stays where its paint followed, whatever its release names.
    follow.ended(true, { callId: "call-1", focus: route("/team") });
    expect(opened).toEqual(["/contacts"]);
    // A save with no paint here (a whole call): the page follows its focus.
    follow.ended(true, { callId: "call-2", focus: route("/team") });
    expect(opened).toEqual(["/contacts", "/team"]);
    expect(location.pathname).toBe("/team");
    expect(bar()).toBeNull();
    // A save whose change shows here, or that names no page, leaves the page where it is.
    follow.ended(true, { callId: "call-3", focus: route("/team") });
    follow.ended(true, { callId: "call-4", focus: component([]) });
    expect(opened).toEqual(["/contacts", "/team"]);
    // A refused end after a release returns nowhere.
    follow.ended(false);
    expect(back).not.toHaveBeenCalled();
  });

  it("a release saving a call whose paints here followed nowhere follows to where its change shows", () => {
    const { follow, opened, back, bar } = follower();
    // A streamed preview of the call painted before its file named a component: no focus.
    follow.painted("call-1", undefined);
    expect(opened).toEqual([]);
    follow.ended(true, { callId: "call-1", focus: route("/team") });
    expect(opened).toEqual(["/team"]);
    expect(location.pathname).toBe("/team");
    expect(bar()).toBeNull();
    // The release ended the call: a refused end after it returns nowhere.
    follow.ended(false);
    expect(back).not.toHaveBeenCalled();
  });

  it("opens nothing while an app request runs on the page: a release's follow and a paint leave the page where the request has it; a paint after the request follows", () => {
    const { follow, opened, bar } = follower();
    follow.appRequestRuns(true);
    // A save's release lands during the request (an observe waits for it): the page stays.
    follow.ended(true, { callId: "call-1", focus: route("/add") });
    follow.painted("call-2", route("/team"));
    follow.painted("call-2", component(["/about"]));
    expect(opened).toEqual([]);
    expect(location.pathname).toBe("/");
    expect(bar()).toBeNull();
    follow.appRequestRuns(false);
    follow.painted("call-2", route("/team"));
    expect(opened).toEqual(["/team"]);
    expect(bar()?.textContent).toContain("Following the agent to /team");
  });

  it("an unsaved end during an app request steps back once the request ends, unless the page moved meanwhile", () => {
    const { follow, back } = follower();
    follow.painted("call-1", route("/contacts"));
    follow.appRequestRuns(true);
    follow.ended(false);
    expect(back).not.toHaveBeenCalled();
    follow.appRequestRuns(false);
    expect(back.mock.calls).toEqual([[-1]]);
    // The request opened another page: the step back would leave it, so it is dropped.
    follow.painted("call-2", route("/team"));
    follow.appRequestRuns(true);
    follow.ended(false);
    history.pushState(null, "", "/asked");
    follow.appRequestRuns(false);
    expect(back.mock.calls).toEqual([[-1]]);
  });

  it("an app request takes down the bar when it starts, and nothing held open shows one meanwhile", () => {
    const seen = followDetails();
    const { follow, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    expect(bar()).not.toBeNull();
    follow.appRequestRuns(true);
    expect(bar()).toBeNull();
    expect(seen.at(-1)).toBeNull();
    follow.revealing(true);
    expect(bar()).toBeNull();
    follow.appRequestRuns(false);
    // The next paint shows the call's bar again.
    follow.painted("call-1", route("/contacts"));
    expect(bar()?.textContent).toContain("Following the agent to /contacts");
  });

  it("keeps a call's state across a release that was not its save", () => {
    const { follow, opened, back, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    follow.ended(true);
    // The call paints again: the bar is back and the call still returns when it is refused.
    follow.painted("call-1", route("/contacts"));
    expect(opened).toEqual(["/contacts"]);
    expect(bar()?.textContent).toContain("/contacts");
    follow.ended(false);
    expect(back.mock.calls).toEqual([[-1]]);
  });

  it("Stay here holds across a release that was not the call's save", () => {
    const { follow, opened, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    bar()!.querySelector("button")!.click();
    follow.ended(true);
    follow.painted("call-1", route("/team"));
    expect(opened).toEqual(["/contacts"]);
  });

  it("another call's release follow leaves a live call's state alone: Stay here holds", () => {
    const { follow, opened, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    bar()!.querySelector("button")!.click();
    follow.ended(true, { callId: "call-2", focus: route("/team") });
    expect(opened).toEqual(["/contacts"]);
    expect(location.pathname).toBe("/contacts");
    follow.painted("call-1", route("/team"));
    expect(opened).toEqual(["/contacts"]);
  });

  it("other calls' releases between a stopped call's paints open nothing; the call stays stopped", () => {
    const { follow, opened } = follower();
    follow.painted("call-1", route("/contacts"));
    layer
      .querySelector<HTMLElement>(`[${PROJECT_AGENT_FOLLOW_ATTRIBUTE}]`)!
      .querySelector("button")!
      .click();
    follow.ended(true, { callId: "call-2", focus: route("/team") });
    follow.ended(true, { callId: "call-3", focus: route("/team") });
    expect(opened).toEqual(["/contacts"]);
    follow.painted("call-1", route("/about"));
    expect(opened).toEqual(["/contacts"]);
    expect(location.pathname).toBe("/contacts");
  });

  it("another call's release does not end a call: refused, it still goes back", () => {
    const { follow, back } = follower();
    follow.painted("call-1", route("/contacts"));
    follow.ended(true, { callId: "call-2" });
    follow.ended(false);
    expect(back.mock.calls).toEqual([[-1]]);
  });

  it("a stopped call stays stopped for the page's life: its later paint and release open nothing", () => {
    const { follow, opened, bar } = follower();
    const stay = () => bar()!.querySelector("button")!.click();
    follow.painted("call-1", route("/contacts"));
    stay();
    // Another call paints: call-1's state goes; its next paint is still stopped.
    follow.painted("call-2", route("/about"));
    expect(opened).toEqual(["/contacts", "/about"]);
    follow.painted("call-1", route("/team"));
    expect(opened).toEqual(["/contacts", "/about"]);
    // call-2 follows on, stops, and its state goes too; neither save's release opens anything.
    follow.painted("call-2", route("/contacts"));
    stay();
    follow.ended(false);
    follow.ended(true, { callId: "call-1", focus: route("/team") });
    follow.ended(true, { callId: "call-2", focus: route("/team") });
    expect(opened).toEqual(["/contacts", "/about", "/contacts"]);
    expect(location.pathname).toBe("/contacts");
  });

  it("a stopped call's own release follow opens nothing, its preview shown or ended unsaved", () => {
    const { follow, opened, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    bar()!.querySelector("button")!.click();
    follow.ended(true, { callId: "call-1", focus: route("/team") });
    expect(opened).toEqual(["/contacts"]);
    follow.painted("call-2", route("/about"));
    bar()!.querySelector("button")!.click();
    // Its preview ends unsaved (reverted), then its save's release names it.
    follow.ended(false);
    follow.ended(true, { callId: "call-2", focus: route("/team") });
    expect(opened).toEqual(["/contacts", "/about"]);
    expect(location.pathname).toBe("/about");
  });

  it("opens a component's first importing page unless this page mounts it or imports it", () => {
    const mounted = new Set<string>();
    const { follow, opened } = follower((path) => mounted.has(path));
    follow.painted("call-1", component([]));
    expect(opened).toEqual([]);
    follow.painted("call-1", component(["/", "/team"]));
    expect(opened).toEqual([]);
    mounted.add("src/card.tsx");
    follow.painted("call-1", component(["/team"]));
    expect(opened).toEqual([]);
    mounted.clear();
    follow.painted("call-1", component(["/team", "/about"]));
    expect(opened).toEqual(["/team"]);
  });

  it("Stay here ends following and returning for the rest of the call; the next call follows", () => {
    const { follow, opened, back, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    bar()!.querySelector("button")!.click();
    expect(bar()).toBeNull();
    follow.painted("call-1", route("/team"));
    expect(opened).toEqual(["/contacts"]);
    follow.ended(false);
    expect(back).not.toHaveBeenCalled();
    follow.painted("call-2", route("/team"));
    expect(opened).toEqual(["/contacts", "/team"]);
  });

  it("publishes its bar for the dock once per change, whose Stay here is the bar's, and none once it goes", () => {
    const seen = followDetails();
    const { follow, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    follow.painted("call-1", route("/contacts"));
    follow.painted("call-1", route("/team"));
    expect(seen.map((part) => part && { text: part.text, title: part.title })).toEqual([
      { text: "Following the agent to /contacts", title: "/contacts" },
      { text: "Following the agent to /team", title: "/team" },
    ]);
    // Show page is the overlay panel's alone.
    expect(seen.some((part) => part?.showPage !== undefined)).toBe(false);
    seen.at(-1)!.stay();
    expect(bar()).toBeNull();
    expect(follow.following()).toBe(false);
    expect(seen.at(-1)).toBeNull();
    // The bar of an element held open, and its end.
    follow.painted("call-2", undefined);
    follow.revealing(true);
    expect(seen.at(-1)).toMatchObject({ text: "Showing what the agent is writing", title: "" });
    follow.revealing(false);
    expect(seen.at(-1)).toBeNull();
    expect(seen).toHaveLength(5);
  });

  it("without the Navigation API, the person's own navigation away stops following", () => {
    const { follow, opened, back } = follower();
    follow.painted("call-1", route("/contacts"));
    history.pushState(null, "", "/elsewhere");
    follow.painted("call-1", route("/team"));
    expect(opened).toEqual(["/contacts"]);
    follow.ended(false);
    expect(back).not.toHaveBeenCalled();
  });
});

describe("the overlay", () => {
  type Request = Parameters<PreviewOverlayMountV1>[0];
  /** A component no page imports, with its chosen export and empty props. */
  const unmounted = (name = "Card", props: Record<string, unknown> | null = { rows: [] }) =>
    ({
      kind: "component",
      path: "src/card.tsx",
      routes: [],
      slot: `src/card.tsx#${name}`,
      name,
      ...(props === null ? {} : { props }),
    }) satisfies PreviewFocusV1;
  /** A follower with an app mount and a library mount that renders the slot's name. */
  function overlaying(mounted: (path: string) => boolean | undefined = () => false) {
    const mount = document.createElement("main");
    document.body.append(mount);
    const requests: Request[] = [];
    const disposed: string[] = [];
    let refuse = false;
    let mounting: (() => void) | undefined;
    const library: PreviewOverlayMountV1 = (request) => {
      if (refuse) return undefined;
      requests.push(request);
      request.into.textContent = `rendered ${request.slot}`;
      mounting?.();
      return () => {
        disposed.push(request.slot);
        request.into.textContent = "";
      };
    };
    const back = vi.spyOn(history, "go").mockImplementation(() => undefined);
    // The follower's `input` listener: jsdom cannot dispatch a trusted event to it.
    const listening = vi.spyOn(document, "addEventListener");
    const stopped = vi.fn();
    const follow = createPreviewFollower({
      view: window,
      document,
      navigate: (url) => history.pushState(null, "", url),
      layer: () => layer,
      cover: () => mount,
      mounted,
      stopped,
    });
    const listeners = new Map(
      listening.mock.calls.map(([type, listener]) => [type, listener as (event: Event) => void]),
    );
    listening.mockRestore();
    /** The person's trusted event `type` at `at`, to the follower's own listener. */
    const person = (type: string, at: Element): void => {
      const path: EventTarget[] = [];
      for (let node: Node | null = at; node !== null; node = node.parentNode) path.push(node);
      listeners.get(type)!({ isTrusted: true, type, composedPath: () => path } as never);
    };
    cleanups.push(() => {
      follow.dispose();
      back.mockRestore();
    });
    return {
      follow,
      library,
      requests,
      disposed,
      back,
      mount,
      stopped,
      refuseMounts: () => {
        refuse = true;
      },
      /** What the component does while it mounts. */
      whileMounting: (run: (() => void) | undefined) => {
        mounting = run;
      },
      person,
      /** The person edits a form control of the page. */
      edit: () => person("input", mount),
      panel: () => layer.querySelector<HTMLElement>(`[${PROJECT_AGENT_OVERLAY_ATTRIBUTE}]`),
      body: () => layer.querySelector<HTMLElement>(`[${PROJECT_AGENT_OVERLAY_BODY_ATTRIBUTE}]`),
      bar: () => layer.querySelector<HTMLElement>(`[${PROJECT_AGENT_FOLLOW_ATTRIBUTE}]`),
      press: (label: string) =>
        [...layer.querySelectorAll("button")].find((row) => row.textContent === label)!.click(),
    };
  }

  it("shows a component no page imports with its empty props, in an inert body under a bar", () => {
    const { follow, library, requests, panel, body } = overlaying();
    const noop = { $karst: "fn" };
    follow.painted("call-1", unmounted("Card", { rows: [], onPick: noop }), library);
    expect(panel()?.getAttribute("role")).toBe("dialog");
    expect(panel()?.querySelector("[role=status]")?.textContent).toBe(
      "Card · src/card.tsx · not on a page yet · sample props",
    );
    expect(body()?.hasAttribute("inert")).toBe(true);
    expect(body()?.textContent).toBe("rendered src/card.tsx#Card");
    expect(follow.overlaid()).toBe(true);
    const { props } = requests[0]!;
    expect(props.rows).toEqual([]);
    expect((props.onPick as () => unknown)()).toBeUndefined();
    expect(requests[0]).toMatchObject({ slot: "src/card.tsx#Card", into: body() });
  });

  it("shows none without props, with importing pages, when the page mounts the module, cannot tell, or when the library mounts nothing", () => {
    const mounted = new Set<string>();
    let tells = true;
    const { follow, library, panel, refuseMounts } = overlaying((path) =>
      tells ? mounted.has(path) : undefined,
    );
    follow.painted("call-1", unmounted("Card", null), library);
    expect(panel()).toBeNull();
    follow.painted("call-1", { ...unmounted(), routes: ["/"] }, library);
    expect(panel()).toBeNull();
    // No library mount: a release built before the overlay.
    follow.painted("call-1", unmounted());
    expect(panel()).toBeNull();
    expect(follow.overlaid()).toBe(false);
    follow.painted("call-1", unmounted(), library);
    expect(panel()).not.toBeNull();
    // A later candidate mounts the module on the page.
    mounted.add("src/card.tsx");
    follow.painted("call-1", unmounted(), library);
    expect(panel()).toBeNull();
    mounted.clear();
    // The page is not observed: it cannot tell what it mounts.
    tells = false;
    follow.painted("call-1", unmounted(), library);
    expect(panel()).toBeNull();
    tells = true;
    // The candidate has no such entry, or no agent preview is open.
    refuseMounts();
    follow.painted("call-1", unmounted(), library);
    expect(panel()).toBeNull();
  });

  // Runs before any case enables the fence: the setting is per document and stays on.
  it("without the fence setting leaves the page usable, takes its own presses, and closes on Escape or a press outside as Show page does", () => {
    const { follow, library, mount, panel, body } = overlaying();
    // The page port's frame layer, which holds the panel.
    layer.setAttribute("data-agent-frame", "");
    const seen: string[] = [];
    const listen = (event: Event) => seen.push(event.type);
    document.addEventListener("click", listen);
    document.addEventListener("pointerdown", listen);
    cleanups.push(() => {
      document.removeEventListener("click", listen);
      document.removeEventListener("pointerdown", listen);
    });
    follow.painted("call-1", unmounted(), library);
    expect(mount.hasAttribute("inert")).toBe(false);
    expect(partialPreviewShownV1(document)).toBe(false);
    // A press on the panel's inert body lands on the panel and ends there.
    for (const type of ["pointerdown", "click"])
      body()!.dispatchEvent(new MouseEvent(type, { bubbles: true }));
    expect(seen).toEqual([]);
    expect(panel()).not.toBeNull();
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel()).toBeNull();
    // Closed for that slot for the rest of the call, as Show page closes it.
    follow.painted("call-1", unmounted(), library);
    expect(panel()).toBeNull();
    follow.painted("call-1", unmounted("Editor"), library);
    expect(panel()).not.toBeNull();
    // A press on the page closes it and reaches the page.
    mount.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    expect(panel()).toBeNull();
    expect(seen).toEqual(["pointerdown"]);
    follow.painted("call-1", unmounted("Editor"), library);
    expect(panel()).toBeNull();
  });

  it("under the fence setting fences the page under the panel while it is open", () => {
    enablePartialPreviewFenceV1(document);
    const { follow, library, mount, press } = overlaying();
    follow.painted("call-1", unmounted(), library);
    // A cover lease marks no partial preview: the page's writes are not refused for it.
    expect(partialPreviewShownV1(document)).toBe(false);
    expect(mount.hasAttribute("inert")).toBe(true);
    press("Show page");
    expect(mount.hasAttribute("inert")).toBe(false);
    follow.painted("call-1", unmounted("Editor"), library);
    expect(mount.hasAttribute("inert")).toBe(true);
    follow.ended(false);
    expect(mount.hasAttribute("inert")).toBe(false);
  });

  it("a release's follow never leaves a page whose control the person edited", () => {
    const { follow, edit, bar, stopped } = overlaying();
    edit();
    follow.ended(true, { callId: "call-1", focus: route("/contacts") });
    expect(location.pathname).toBe("/");
    expect(bar()).toBeNull();
    expect(stopped).toHaveBeenCalledTimes(1);
  });

  it("never covers a page whose control the person edited: following stops instead", () => {
    const { follow, library, requests, panel, edit } = overlaying();
    follow.painted("call-1", unmounted("Card", null), library);
    edit();
    // The edit stopped this call; the next call finds the page edited when it would cover it.
    follow.painted("call-2", unmounted(), library);
    expect(panel()).toBeNull();
    expect(requests).toEqual([]);
    follow.painted("call-2", route("/contacts"), library);
    expect(location.pathname).toBe("/");
    // Another page is covered.
    history.pushState(null, "", "/about");
    follow.painted("call-3", unmounted(), library);
    expect(panel()).not.toBeNull();
  });

  it("mounts again into the same panel after each preview end, and goes with a preview no paint follows", async () => {
    const { follow, library, requests, disposed, panel, body } = overlaying();
    follow.painted("call-1", unmounted(), library);
    const first = panel();
    // The next candidate displaces the preview, then paints in the same task.
    requests[0]!.closed("ended");
    follow.painted("call-1", unmounted("Card", { rows: [], title: "" }), library);
    await Promise.resolve();
    expect(panel()).toBe(first);
    expect(body()?.textContent).toBe("rendered src/card.tsx#Card");
    expect(requests[1]!.props).toEqual({ rows: [], title: "" });
    // A file with no component keeps the focus and its overlay.
    requests[1]!.closed("ended");
    follow.painted("call-1", undefined, library);
    await Promise.resolve();
    expect(panel()).toBe(first);
    expect(requests).toHaveLength(3);
    // A revert with no paint after it.
    requests[2]!.closed("ended");
    await Promise.resolve();
    expect(panel()).toBeNull();
    expect(follow.overlaid()).toBe(false);
    // The library ended each mount itself.
    expect(disposed).toEqual([]);
  });

  it("closes when the focus moves, and when the call ends", () => {
    const { follow, library, disposed, panel } = overlaying();
    follow.painted("call-1", unmounted(), library);
    follow.painted("call-1", unmounted("Editor"), library);
    expect(disposed).toEqual(["src/card.tsx#Card"]);
    expect(panel()?.textContent).toContain("Editor");
    follow.painted("call-1", route("/"), library);
    expect(panel()).toBeNull();
    expect(disposed).toEqual(["src/card.tsx#Card", "src/card.tsx#Editor"]);
    follow.painted("call-1", unmounted(), library);
    follow.ended(true);
    expect(panel()).toBeNull();
    follow.painted("call-2", unmounted(), library);
    follow.ended(false);
    expect(panel()).toBeNull();
  });

  it("Show page closes it for that component for the rest of the call; following goes on", () => {
    const { follow, library, panel, press, stopped } = overlaying();
    follow.painted("call-1", unmounted(), library);
    press("Show page");
    expect(panel()).toBeNull();
    expect(stopped).not.toHaveBeenCalled();
    follow.painted("call-1", unmounted(), library);
    follow.painted("call-1", undefined, library);
    expect(panel()).toBeNull();
    follow.painted("call-1", unmounted("Editor"), library);
    expect(panel()?.textContent).toContain("Editor");
    follow.painted("call-1", route("/contacts"), library);
    expect(location.pathname).toBe("/contacts");
    follow.painted("call-2", unmounted(), library);
    expect(panel()?.textContent).toContain("Card");
  });

  it("Stay here closes it and stops following for the call", () => {
    const { follow, library, panel, press, stopped } = overlaying();
    follow.painted("call-1", unmounted(), library);
    press("Stay here");
    expect(panel()).toBeNull();
    expect(stopped).toHaveBeenCalledTimes(1);
    follow.painted("call-1", unmounted("Editor"), library);
    follow.painted("call-1", route("/contacts"), library);
    expect(panel()).toBeNull();
    expect(location.pathname).toBe("/");
    // The next call shows it again.
    follow.painted("call-2", unmounted(), library);
    expect(panel()).not.toBeNull();
  });

  it("publishes its bar for the dock with Show page and Stay here, each doing what the panel's does, and the bar it gives back", () => {
    const seen = followDetails();
    const { follow, library, panel, bar, stopped } = overlaying();
    follow.painted("call-1", route("/contacts"), library);
    follow.painted("call-1", unmounted(), library);
    const card = "Card · src/card.tsx · not on a page yet · sample props";
    expect(seen.at(-1)).toMatchObject({ text: card, title: card });
    // The page comes back under its navigation's bar, with no detail between the two.
    seen.at(-1)!.showPage!();
    expect(panel()).toBeNull();
    expect(bar()).not.toBeNull();
    expect(seen.at(-1)).toEqual({
      text: "Following the agent to /contacts",
      title: "/contacts",
      stay: expect.any(Function),
    });
    follow.painted("call-1", unmounted("Editor"), library);
    expect(seen.at(-1)?.showPage).toBeTypeOf("function");
    seen.at(-1)!.stay();
    expect(panel()).toBeNull();
    expect(stopped).toHaveBeenCalledOnce();
    expect(seen.map((part) => part?.text ?? null)).toEqual([
      "Following the agent to /contacts",
      card,
      "Following the agent to /contacts",
      "Editor · src/card.tsx · not on a page yet · sample props",
      null,
    ]);
  });

  it("publishes once per transition: a panel replacing another, and a panel closing into a new route's bar", () => {
    const seen = followDetails();
    const { follow, library } = overlaying();
    follow.painted("call-1", unmounted(), library);
    follow.painted("call-1", unmounted("Editor"), library);
    follow.painted("call-1", route("/contacts"), library);
    expect(seen.map((part) => part?.text ?? null)).toEqual([
      "Card · src/card.tsx · not on a page yet · sample props",
      "Editor · src/card.tsx · not on a page yet · sample props",
      "Following the agent to /contacts",
    ]);
  });

  it("a held Stay here or Show page acts only on the call and panel it was published for", () => {
    const seen = followDetails();
    const { follow, library, panel, bar, stopped } = overlaying();
    follow.painted("call-1", unmounted(), library);
    const card = seen.at(-1)!;
    // A replacing panel: the first panel's Show page closes nothing and dismisses nothing.
    follow.painted("call-1", unmounted("Editor"), library);
    card.showPage!();
    expect(panel()?.textContent).toContain("Editor");
    follow.painted("call-1", unmounted(), library);
    expect(panel()?.textContent).toContain("Card");
    const first = seen.at(-1)!;
    // A later call: the first call's Stay here stops nothing of it.
    follow.painted("call-2", route("/contacts"), library);
    const published = seen.length;
    first.stay();
    expect(bar()).not.toBeNull();
    expect(follow.following()).toBe(true);
    expect(stopped).not.toHaveBeenCalled();
    expect(seen).toHaveLength(published);
    // Its own call's, once stopped, does nothing more.
    const own = seen.at(-1)!;
    own.stay();
    own.stay();
    expect(stopped).toHaveBeenCalledOnce();
    expect(seen.at(-1)).toBeNull();
    expect(seen).toHaveLength(published + 1);
  });

  it("leaves the dock outside the page: typing, a press, a wheel and Escape in it stop and close nothing", () => {
    const { follow, library, panel, stopped, person } = overlaying();
    const dock = document.body.appendChild(document.createElement("div"));
    dock.setAttribute("data-helm-dock", "");
    const field = dock
      .appendChild(document.createElement("section"))
      .appendChild(document.createElement("textarea"));
    follow.painted("call-1", unmounted(), library);
    person("input", field);
    field.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    person("wheel", field);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
    expect(panel()).not.toBeNull();
    expect(follow.following()).toBe(true);
    expect(follow.scrolls()).toBe(true);
    expect(stopped).not.toHaveBeenCalled();
  });

  it("the person's own navigation closes it", () => {
    const { follow, library, panel } = overlaying();
    follow.painted("call-1", route("/contacts"), library);
    follow.painted("call-1", unmounted(), library);
    expect(panel()).not.toBeNull();
    history.pushState(null, "", "/elsewhere");
    follow.painted("call-1", unmounted(), library);
    expect(panel()).toBeNull();
  });

  it("one bar at a time: the panel's replaces the followed navigation's and the held element's", () => {
    const { follow, library, panel, bar, press } = overlaying();
    follow.painted("call-1", route("/contacts"), library);
    expect(bar()?.textContent).toContain("Following the agent to /contacts");
    follow.painted("call-1", unmounted(), library);
    expect(panel()).not.toBeNull();
    expect(bar()).toBeNull();
    // An element held open under the panel raises no bar.
    follow.revealing(true);
    expect(bar()).toBeNull();
    expect(layer.querySelectorAll("button")).toHaveLength(2);
    // The page is shown again, under the bar of the navigation that led to it.
    press("Show page");
    expect(bar()?.textContent).toContain("Following the agent to /contacts");
    follow.painted("call-1", component([]), library);
    expect(layer.querySelectorAll("button")).toHaveLength(1);
  });

  it("a mount that fails gives the page back its bar", () => {
    const { follow, library, requests, panel, bar, refuseMounts } = overlaying();
    follow.painted("call-1", route("/contacts"), library);
    follow.painted("call-1", unmounted(), library);
    expect(bar()).toBeNull();
    // The component threw.
    requests[0]!.closed("failed");
    expect(panel()).toBeNull();
    expect(bar()?.textContent).toContain("Following the agent to /contacts");
    // The library mounted nothing.
    follow.painted("call-1", unmounted("Other"), library);
    expect(bar()).toBeNull();
    refuseMounts();
    follow.painted("call-1", unmounted("Third"), library);
    expect(panel()).toBeNull();
    expect(bar()?.textContent).toContain("Following the agent to /contacts");
  });

  it("a component whose budget ran out closes it and leaves nothing; the call mounts it again only with other props", () => {
    const { follow, library, requests, panel, mount } = overlaying();
    follow.painted("call-1", unmounted(), library);
    requests[0]!.closed("aborted");
    expect(panel()).toBeNull();
    expect(mount.hasAttribute("inert")).toBe(false);
    // No navigation led here: no bar comes back.
    expect(layer.childNodes).toHaveLength(0);
    // Later paints of the same props, and of a file with no component, mount nothing.
    follow.painted("call-1", unmounted(), library);
    follow.painted("call-1", undefined, library);
    expect(requests).toHaveLength(1);
    expect(panel()).toBeNull();
    // Its props type changed: it is tried again.
    follow.painted("call-1", unmounted("Card", { rows: [], title: "" }), library);
    expect(requests).toHaveLength(2);
    expect(panel()).not.toBeNull();
    // The next call starts over.
    requests[1]!.closed("aborted");
    follow.ended(false);
    follow.painted("call-2", unmounted("Card", { rows: [], title: "" }), library);
    expect(requests).toHaveLength(3);
  });

  it("a component that threw closes it, leaving nothing, and is mounted again by the next paint with the same props", () => {
    const { follow, library, requests, panel, body } = overlaying();
    // A helper below the component has not streamed yet.
    follow.painted("call-1", unmounted(), library);
    requests[0]!.closed("failed");
    expect(panel()).toBeNull();
    expect(layer.childNodes).toHaveLength(0);
    // The next step's text has it: the same props render.
    follow.painted("call-1", unmounted(), library);
    expect(requests).toHaveLength(2);
    expect(body()?.textContent).toBe("rendered src/card.tsx#Card");
    // A paint of a file with no component tries again too.
    requests[1]!.closed("failed");
    follow.painted("call-1", undefined, library);
    expect(requests).toHaveLength(3);
    expect(panel()).not.toBeNull();
  });

  it("an address that moved while the component mounted stops following for the call", () => {
    const { follow, library, requests, disposed, panel, stopped, whileMounting } = overlaying();
    whileMounting(() => history.pushState(null, "", "/moved"));
    follow.painted("call-1", unmounted(), library);
    expect(panel()).toBeNull();
    expect(disposed).toEqual(["src/card.tsx#Card"]);
    expect(stopped).toHaveBeenCalledTimes(1);
    whileMounting(undefined);
    follow.painted("call-1", unmounted(), library);
    expect(requests).toHaveLength(1);
    expect(follow.following()).toBe(false);
  });
});

describe("with the Navigation API", () => {
  /** Reports every history write as `currententrychange`, each entry under a new key. */
  function installNavigation() {
    let key = 0;
    const navigation = Object.assign(new EventTarget(), {
      currentEntry: { key: "0" } as { key: string } | null,
      traversed: [] as string[],
      traverseTo(key: string) {
        navigation.traversed.push(key);
        return { committed: Promise.resolve(), finished: Promise.resolve() };
      },
    });
    const push = history.pushState.bind(history);
    const pushed = vi.spyOn(history, "pushState").mockImplementation((state, unused, url) => {
      push(state, unused, url);
      navigation.currentEntry = { key: String(++key) };
      navigation.dispatchEvent(new Event("currententrychange"));
    });
    Object.defineProperty(window, "navigation", { value: navigation, configurable: true });
    cleanups.push(() => {
      pushed.mockRestore();
      delete (window as { navigation?: unknown }).navigation;
    });
    return navigation;
  }

  it("traverses to the start entry, only while the follower's latest entry is current", () => {
    const navigation = installNavigation();
    const { follow, back } = follower();
    follow.painted("call-1", route("/contacts"));
    follow.painted("call-1", route("/about"));
    follow.ended(false);
    // Straight to the entry the follow started from.
    expect(navigation.traversed).toEqual(["0"]);
    expect(back).not.toHaveBeenCalled();
    // Another entry at the same address is not the follower's.
    follow.painted("call-2", route("/team"));
    navigation.currentEntry = { key: "other" };
    follow.ended(false);
    expect(navigation.traversed).toEqual(["0"]);
  });

  it("an address change the follower did not start stops following at once", () => {
    installNavigation();
    const { follow, opened, back, bar } = follower();
    follow.painted("call-1", route("/contacts"));
    history.pushState(null, "", "/elsewhere");
    expect(bar()).toBeNull();
    history.pushState(null, "", "/contacts");
    follow.painted("call-1", route("/team"));
    expect(opened).toEqual(["/contacts"]);
    follow.ended(false);
    expect(back).not.toHaveBeenCalled();
  });
});

describe("scrolling the indicator's target", () => {
  /** A follower and its document listeners, which take an event jsdom cannot make trusted. */
  function listening() {
    const add = vi.spyOn(document, "addEventListener");
    const made = follower();
    const listeners = new Map(
      add.mock.calls.map(([type, listener]) => [type, listener as (event: Event) => void]),
    );
    add.mockRestore();
    /** The person's event `type` at `at`. */
    const person = (type: string, at: Element, fields: Record<string, unknown> = {}): void => {
      const path: EventTarget[] = [];
      for (let node: Node | null = at; node !== null; node = node.parentNode) path.push(node);
      listeners.get(type)!({ isTrusted: true, type, composedPath: () => path, ...fields } as never);
    };
    return { ...made, person };
  }
  const field = () => document.body.appendChild(document.createElement("input"));
  /**
   * An element at x 200, y 100 that scrolls vertically, 100 px wide inside its 15 px scrollbar: on
   * the right, or with `rtl` on the left, where it adds to `clientLeft`.
   */
  const scroller = (rtl = false) => {
    const element = document.body.appendChild(document.createElement("div"));
    element.getBoundingClientRect = () => ({ left: 200, top: 100 }) as DOMRect;
    for (const [key, value] of Object.entries({
      clientLeft: rtl ? 15 : 0,
      clientTop: 0,
      clientWidth: 100,
      clientHeight: 100,
      scrollWidth: 100,
      scrollHeight: 300,
    }))
      Object.defineProperty(element, key, { value });
    return element;
  };

  it("scrolls while following, until the person scrolls; for the rest of the call, a release included", () => {
    const { follow, person } = listening();
    expect(follow.scrolls()).toBe(false);
    follow.painted("call-1", undefined);
    expect(follow.scrolls()).toBe(true);
    // Not the person scrolling the page: an untrusted event, a zoom, a key that does not scroll,
    // a scroll key in a field, a press inside the client box, events in Helm or the frame layer.
    document.body.dispatchEvent(new WheelEvent("wheel", { bubbles: true }));
    person("wheel", document.body, { ctrlKey: true });
    person("keydown", document.body, { key: "a" });
    person("keydown", field(), { key: "ArrowDown" });
    person("pointerdown", scroller(), { clientX: 250, clientY: 150 });
    person("pointerdown", scroller(true), { clientX: 250, clientY: 150 });
    const helm = document.body.appendChild(document.createElement("aside"));
    helm.setAttribute("data-helm-shell", "");
    person("wheel", helm.appendChild(document.createElement("p")));
    layer.setAttribute("data-agent-frame", "");
    person("wheel", layer.appendChild(document.createElement("p")));
    person("touchmove", layer.appendChild(document.createElement("p")));
    expect(follow.scrolls()).toBe(true);
    person("wheel", document.body, { ctrlKey: false });
    expect(follow.scrolls()).toBe(false);
    // Only scrolling stops: the page still follows.
    expect(follow.following()).toBe(true);
    follow.ended(true);
    follow.painted("call-1", undefined);
    expect(follow.scrolls()).toBe(false);
    // A new call scrolls again.
    follow.painted("call-2", undefined);
    expect(follow.scrolls()).toBe(true);
  });

  it("a touch drag, a scroll key and a press on a scrollbar each stop it", () => {
    const { follow, person } = listening();
    let call = 0;
    for (const scroll of [
      () => person("touchmove", document.body),
      () => person("keydown", document.body, { key: " " }),
      () => person("keydown", document.body, { key: "PageDown" }),
      () => person("pointerdown", scroller(), { clientX: 305, clientY: 150 }),
      () => person("pointerdown", scroller(true), { clientX: 207, clientY: 150 }),
    ]) {
      follow.painted(`call-${String(++call)}`, undefined);
      scroll();
      expect(follow.scrolls()).toBe(false);
    }
  });

  it("a touch drag under a partial preview's fence, which scrolls nothing, does not stop it", () => {
    const { follow, person } = listening();
    follow.painted("call-1", undefined);
    enablePartialPreviewFenceV1(document);
    const release = blockPartialPreviewInteraction(document);
    try {
      person("touchmove", document.body);
      expect(follow.scrolls()).toBe(true);
    } finally {
      release();
    }
    person("touchmove", document.body);
    expect(follow.scrolls()).toBe(false);
  });

  it("Stay here and an edited control stop it with following", () => {
    const { follow, bar, person } = listening();
    follow.painted("call-1", route("/contacts"));
    bar()!.querySelector("button")!.click();
    expect(follow.scrolls()).toBe(false);
    follow.painted("call-2", undefined);
    person("input", field());
    expect(follow.scrolls()).toBe(false);
  });
});
