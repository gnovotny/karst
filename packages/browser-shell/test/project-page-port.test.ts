// @vitest-environment jsdom
/**
 * The document's page port: how `navigate` answers by who took its link click, what the settle
 * questions read, and the agent frame's layer, bar, Stop, ring and cursor, and what it publishes
 * for the dock.
 *
 * jsdom loads no other document, so a document navigation leaves the address in place here; what
 * the browser then does is a browser-lane case.
 */
import { addRouterNavigationProbeV1, type UiConfirmedRouteV1 } from "@karst/atlas";
import {
  AGENT_OVERLAY_EVENT,
  type AgentOverlayDetail,
  PAGE_CAPTURE_EXCLUDED_ROOTS,
  readAgentOverlay,
} from "@karst/client-runtime/helm-document";
import {
  capturePageContextV1,
  inPageCaptureExcludedRoot,
} from "@karst/client-runtime/page-capture";
import { createPageObservation } from "@karst/client-runtime/page-observation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { guardDocumentNavigation } from "../src/project-bootstrap";
import type { ProjectBrowserClientPhase } from "../src/project-browser-client";
import type { ProjectBrowserTransport } from "../src/project-browser-transport";
import {
  createProjectPagePort,
  PROJECT_AGENT_CURSOR_ATTRIBUTE,
  PROJECT_AGENT_CURSOR_FLIP_X_ATTRIBUTE,
  PROJECT_AGENT_CURSOR_FLIP_Y_ATTRIBUTE,
  PROJECT_AGENT_CURSOR_LABEL_ATTRIBUTE,
  PROJECT_AGENT_FRAME_ATTRIBUTE,
  PROJECT_AGENT_FRAME_BOX_ATTRIBUTE,
  PROJECT_AGENT_HIGHLIGHT_ATTRIBUTE,
  PROJECT_AGENT_FRAME_FADE_MS,
  PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE,
  PROJECT_AGENT_HIGHLIGHT_MS,
} from "../src/project-page-port";
import {
  createProjectUiNavigation,
  type ProjectUiNavigation,
  type ProjectUiNavigationMount,
} from "../src/project-ui-navigation";

let mount: HTMLElement;
const cleanups: (() => void)[] = [];

beforeEach(() => {
  history.replaceState(null, "", "/tasks?filter=open");
  mount = document.createElement("div");
  mount.setAttribute("data-project-application", "");
  document.body.append(mount);
});
afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0)) cleanup();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

/** No per-level Router in the document: nothing asks an intent. */
const plainNavigation: Pick<ProjectUiNavigation, "attemptOpen" | "observeIntent"> = {
  attemptOpen: false,
  observeIntent(go) {
    go();
    return undefined;
  },
};

function page(
  navigation: Pick<ProjectUiNavigation, "attemptOpen" | "observeIntent"> = plainNavigation,
) {
  const client = {
    activeCursor: undefined as { epoch: string; seq: number } | undefined,
    phase: "active" as ProjectBrowserClientPhase,
    whenCursor: vi.fn(() => () => undefined),
  };
  const port = createProjectPagePort({
    view: window,
    document,
    mount,
    transport: {},
    client,
    navigation,
    refreshQueries: () => undefined,
  });
  return { port, client };
}

/** A Router's document-level link handler: takes a link click nobody prevented. */
function router(decide: (url: URL) => void = () => undefined) {
  const clicks: { href: string; trusted: boolean; excluded: boolean; prevented: boolean }[] = [];
  const onClick = (event: MouseEvent): void => {
    const anchor = event
      .composedPath()
      .find((node): node is HTMLAnchorElement => (node as Node).nodeName === "A");
    if (anchor === undefined) return;
    clicks.push({
      href: anchor.href,
      trusted: event.isTrusted,
      excluded: inPageCaptureExcludedRoot(anchor),
      prevented: event.defaultPrevented,
    });
    if (event.defaultPrevented) return;
    event.preventDefault();
    decide(new URL(anchor.href));
  };
  document.addEventListener("click", onClick);
  cleanups.push(() => document.removeEventListener("click", onClick));
  return clicks;
}

describe("navigate", () => {
  it("answers router when a plain Router takes its link, and leaves no link behind", () => {
    const clicks = router();
    const { port } = page();
    expect(port.navigate("/settings?tab=profile#name")).toBe("router");
    expect(clicks).toEqual([
      {
        href: "http://localhost:3000/settings?tab=profile#name",
        // Router's handler takes a dispatched click as it takes a person's.
        trusted: false,
        // The link sits in the frame's layer: its insertion is no app mutation.
        excluded: true,
        prevented: false,
      },
    ]);
    expect(document.querySelector("a")).toBeNull();
  });

  it("answers document when the shell's document guard takes the link, and router when the guard lets Router stream it", () => {
    const clicks = router();
    const release = guardDocumentNavigation(window, {
      lifetime: "document",
      streamed: (target) => target.pathname === "/streamed",
    });
    cleanups.push(release);
    const { port } = page();
    expect(port.navigate("/elsewhere")).toBe("document");
    expect(port.navigate("/streamed")).toBe("router");
    // The guard's capture listener ran first; Router saw the first click already taken.
    expect(clicks.map((click) => click.prevented)).toEqual([true, false]);
  });

  it("answers by a per-level Router's intent: a streamed route stays, and the attempt is open until it lands", () => {
    const documentNavigate = vi.fn();
    const coordinator = createProjectUiNavigation({
      karstbox: true,
      browserClientId: "client",
      transport: {
        // The admission never answers: the attempt stays open.
        navigateUi: vi.fn(() => new Promise<never>(() => undefined)),
        receiptUi: vi.fn(),
        openUiFrames: vi.fn(),
      } as unknown as ProjectBrowserTransport,
      mounted: () =>
        ({
          navigation: {
            match: () => [
              { routeId: "all", params: {}, render: "client", search: false, streamable: true },
            ],
          },
        }) as unknown as ProjectUiNavigationMount,
      cursor: () => undefined,
      documentNavigate,
      documentReload: vi.fn(),
      halt: vi.fn(),
      recover: vi.fn(),
    });
    cleanups.push(() => coordinator.dispose());
    coordinator.enable({ url: { pathname: "/tasks", search: "" } } as UiConfirmedRouteV1);
    // The per-level Router asks the coordinator before it writes anything.
    router((url) => {
      coordinator.port.intent({
        url: { pathname: url.pathname, search: url.search },
        replace: false,
        scroll: true,
        traversal: false,
      });
    });
    const { port, client } = page(coordinator);
    expect(port.routeAttemptOpen()).toBe(false);
    // A karstbox host path is no route: the coordinator takes the document path.
    expect(port.navigate("/host/entry.js")).toBe("document");
    expect(documentNavigate).toHaveBeenCalledOnce();
    expect(port.routeAttemptOpen()).toBe(false);
    expect(port.navigate("/settings")).toBe("router");
    expect(port.routeAttemptOpen()).toBe(true);
    coordinator.dispose();
    expect(port.routeAttemptOpen()).toBe(false);
    // A release being committed is an open attempt too.
    client.phase = "installing";
    expect(port.routeAttemptOpen()).toBe(true);
  });

  it("counts a client Router's navigation it has not settled as an open route attempt (BUGS #6612)", () => {
    const { port } = page();
    let intent: string | undefined;
    const remove = addRouterNavigationProbeV1(window, { intent: () => intent });
    cleanups.push(remove);
    expect(port.routeAttemptOpen()).toBe(false);
    intent = "navigate";
    expect(port.routeAttemptOpen()).toBe(true);
    intent = undefined;
    expect(port.routeAttemptOpen()).toBe(false);
    intent = "native";
    remove();
    expect(port.routeAttemptOpen()).toBe(false);
  });

  it("answers by what the browser does when nobody takes the link: a hash change of this address stays, another address replaces", () => {
    const { port } = page();
    expect(port.navigate("/tasks?filter=open#done")).toBe("router");
    expect(port.navigate("/tasks?filter=closed#done")).toBe("document");
    expect(port.navigate("/settings")).toBe("document");
    expect(() => port.navigate("https://other.example/tasks")).toThrow(TypeError);
  });
});

describe("the settle questions", () => {
  it("reads the fence off the mount and the cursor off the client", () => {
    const { port, client } = page();
    expect(port.fenced()).toBe(false);
    mount.setAttribute("inert", "");
    expect(port.fenced()).toBe(true);
    expect(port.held()).toBe(false);
    client.phase = "held";
    expect(port.held()).toBe(true);
    expect(port.installedCursor()).toBeUndefined();
    client.activeCursor = { epoch: "host1", seq: 4 };
    expect(port.installedCursor()).toEqual({ epoch: "host1", seq: 4 });
    const wake = vi.fn();
    port.whenCursor({ epoch: "host1", seq: 5 }, wake);
    expect(client.whenCursor).toHaveBeenCalledWith({ epoch: "host1", seq: 5 }, wake);
  });

  it("wakes an idle wait a task later on a transport that counts no calls, unless cancelled", () => {
    vi.useFakeTimers();
    const { port } = page();
    const wake = vi.fn();
    const cancelled = vi.fn();
    port.whenIdle(wake);
    port.whenIdle(cancelled)();
    expect(wake).not.toHaveBeenCalled();
    vi.advanceTimersByTime(0);
    expect(wake).toHaveBeenCalledOnce();
    expect(cancelled).not.toHaveBeenCalled();
  });
});

describe("the agent frame", () => {
  const layer = () => document.querySelector<HTMLElement>(`[${PROJECT_AGENT_FRAME_ATTRIBUTE}]`);
  const box = () => document.querySelector<HTMLElement>(`[${PROJECT_AGENT_FRAME_BOX_ATTRIBUTE}]`);

  const intent = "Check that a new display name survives reload";
  const status = () => box()!.querySelector<HTMLElement>("[role=status]")!;

  it("shows the intent and a Stop in a body-level layer the capture excludes, outside the mount", () => {
    const { port } = page();
    const stop = vi.fn();
    port.frame.show(stop, intent);
    expect(layer()!.parentElement).toBe(document.body);
    expect(layer()!.matches(PAGE_CAPTURE_EXCLUDED_ROOTS)).toBe(true);
    expect(mount.contains(layer())).toBe(false);
    expect(mount.attributes).toHaveLength(1);
    expect(box()!.textContent).toBe(`${intent}Stop`);
    // The stylesheet cuts a long intent; the whole of it is the title.
    expect(status().textContent).toBe(intent);
    expect(status().title).toBe(intent);
    const button = box()!.querySelector("button")!;
    expect(button.type).toBe("button");
    expect(inPageCaptureExcludedRoot(button)).toBe(true);
    // The app's document listeners do not see the Stop's click.
    const appSaw = vi.fn();
    document.addEventListener("click", appSaw);
    cleanups.push(() => document.removeEventListener("click", appSaw));
    button.click();
    expect(stop).toHaveBeenCalledOnce();
    expect(appSaw).not.toHaveBeenCalled();
  });

  it("puts nothing it draws into a page capture: the frame, the step's cursor and mark, the stream indicator's", () => {
    vi.useFakeTimers();
    const observation = createPageObservation({ tracking: true });
    cleanups.push(() => observation.dispose());
    const capture = () =>
      JSON.stringify(
        capturePageContextV1({
          observation,
          root: mount,
          selections: [],
          automatic: true,
          targets: true,
        }).snapshot,
      );
    const save = document.createElement("button");
    save.textContent = "Save";
    mount.append(save);
    const before = capture();
    const { port } = page();
    port.indicator.point(save, "Writing `Dashboard`");
    expect(capture()).toBe(before);
    port.frame.show(() => undefined, intent);
    port.frame.point(save, 'Clicking "Save"');
    expect(capture()).toBe(before);
    // The same drawing outside the excluded layer is body-level page content.
    layer()!.removeAttribute(PROJECT_AGENT_FRAME_ATTRIBUTE);
    expect(capture()).not.toBe(before);
  });

  it("keeps one frame when shown again, with the newer Stop and intent, and hides it after its fade", () => {
    vi.useFakeTimers();
    const { port } = page();
    const first = vi.fn();
    const second = vi.fn();
    port.frame.show(first, intent);
    port.frame.show(second, "Open the <b>tasks</b> list");
    expect(document.querySelectorAll(`[${PROJECT_AGENT_FRAME_BOX_ATTRIBUTE}]`)).toHaveLength(1);
    // Model-written text is text, never markup.
    expect(status().textContent).toBe("Open the <b>tasks</b> list");
    expect(status().children).toHaveLength(0);
    expect(status().title).toBe("Open the <b>tasks</b> list");
    box()!.querySelector("button")!.click();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    port.frame.hide();
    expect(box()!.hasAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE)).toBe(true);
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
    expect(box()).toBeNull();
    port.frame.hide();
    port.frame.show(first, intent);
    expect(box()).not.toBeNull();
  });

  it("publishes the frame's intent and Stop for the dock once per change, and no frame from its fade's start", () => {
    vi.useFakeTimers();
    const seen: AgentOverlayDetail["frame"][] = [];
    const listen = (event: Event) =>
      seen.push((event as CustomEvent<AgentOverlayDetail>).detail.frame);
    document.addEventListener(AGENT_OVERLAY_EVENT, listen);
    cleanups.push(() => document.removeEventListener(AGENT_OVERLAY_EVENT, listen));
    const { port } = page();
    const first = vi.fn();
    const second = vi.fn();
    port.frame.show(first, intent);
    // A newer Stop under the same intent changes nothing the dock shows.
    port.frame.show(second, intent);
    port.frame.show(second, "Open the tasks list");
    expect(seen.map((frame) => frame?.intent)).toEqual([intent, "Open the tasks list"]);
    // The detail's Stop is the frame's own: it stops the newest run.
    readAgentOverlay(document).frame!.stop();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledOnce();
    port.frame.hide();
    expect(seen.at(-1)).toBeNull();
    expect(readAgentOverlay(document).frame).toBeNull();
    expect(box()!.hasAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE)).toBe(true);
    // Shown again before it is gone: the dock shows it again.
    port.frame.show(first, "Open the tasks list");
    port.frame.hide();
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
    expect(seen.map((frame) => frame?.intent ?? null)).toEqual([
      intent,
      "Open the tasks list",
      null,
      "Open the tasks list",
      null,
    ]);
  });

  it("a held Stop acts only on the frame it was published for: not while it fades, nor on a later frame", () => {
    vi.useFakeTimers();
    const { port } = page();
    const first = vi.fn();
    const second = vi.fn();
    port.frame.show(first, intent);
    const held = readAgentOverlay(document).frame!;
    port.frame.hide();
    held.stop();
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
    port.frame.show(second, intent);
    held.stop();
    expect(first).not.toHaveBeenCalled();
    expect(second).not.toHaveBeenCalled();
    readAgentOverlay(document).frame!.stop();
    expect(second).toHaveBeenCalledOnce();
  });

  it("keeps a fading frame that is shown again before it is gone", () => {
    vi.useFakeTimers();
    const { port } = page();
    port.frame.show(() => undefined, intent);
    const shown = box();
    port.frame.hide();
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS - 1);
    port.frame.show(() => undefined, "Open the tasks list");
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
    expect(box()).toBe(shown);
    expect(shown!.hasAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE)).toBe(false);
    expect(document.querySelectorAll(`[${PROJECT_AGENT_FRAME_BOX_ATTRIBUTE}]`)).toHaveLength(1);
    expect(status().textContent).toBe("Open the tasks list");
  });

  it("puts the frame over the mount's box and follows the window's size", () => {
    vi.useFakeTimers();
    const { port } = page();
    let rect = { left: 520, top: 0, width: 760, height: 900 };
    mount.getBoundingClientRect = () => rect as DOMRect;
    port.frame.show(() => undefined, intent);
    expect(box()!.style.cssText).toBe("left: 520px; top: 0px; width: 760px; height: 900px;");
    rect = { left: 0, top: 0, width: 1280, height: 700 };
    window.dispatchEvent(new Event("resize"));
    expect(box()!.style.cssText).toBe("left: 0px; top: 0px; width: 1280px; height: 700px;");
    port.frame.hide();
    window.dispatchEvent(new Event("resize"));
    // The fade ends inside the case, not after the file's window closes.
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
  });

  const cursor = () => layer()?.querySelector<HTMLElement>(`[${PROJECT_AGENT_CURSOR_ATTRIBUTE}]`);
  const tooltip = () =>
    cursor()?.querySelector<HTMLElement>(`[${PROJECT_AGENT_CURSOR_LABEL_ATTRIBUTE}]`);

  /** A button in the mount at `rect`, a single line box. */
  function target(rect: { left: number; top: number; width: number; height: number }) {
    const element = document.createElement("button");
    mount.append(element);
    element.getBoundingClientRect = () => rect as DOMRect;
    element.getClientRects = () => [rect] as unknown as DOMRectList;
    return element;
  }

  it("marks a step's target for a moment and moves the cursor to where a click on it lands", () => {
    vi.useFakeTimers();
    const { port } = page();
    port.frame.show(() => undefined, intent);
    // An observation shows no cursor.
    expect(cursor()).toBeNull();
    const link = document.createElement("a");
    mount.append(link);
    link.getBoundingClientRect = () => ({ left: 40, top: 60, width: 200, height: 40 }) as DOMRect;
    // The first line box of the wrapped link, as the page driver's `pointOf` reads it.
    link.getClientRects = () =>
      [
        { left: 140, top: 60, width: 100, height: 20 },
        { left: 40, top: 80, width: 60, height: 20 },
      ] as unknown as DOMRectList;
    port.frame.point(link, 'Clicking "Settings"');
    const mark = layer()!.querySelector<HTMLElement>(`[${PROJECT_AGENT_HIGHLIGHT_ATTRIBUTE}]`)!;
    expect(mark.style.cssText).toBe("left: 40px; top: 60px; width: 200px; height: 40px;");
    expect(cursor()!.style.transform).toBe("translate(190px, 70px)");
    expect(tooltip()!.textContent).toBe('Clicking "Settings"');
    expect(tooltip()!.hidden).toBe(false);
    vi.advanceTimersByTime(PROJECT_AGENT_HIGHLIGHT_MS - 1);
    expect(mark.isConnected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(mark.isConnected).toBe(false);
    // Cursor and tooltip are in the excluded layer, outside the mount, hidden from screen readers.
    expect(inPageCaptureExcludedRoot(cursor()!)).toBe(true);
    expect(inPageCaptureExcludedRoot(tooltip()!)).toBe(true);
    expect(mount.contains(cursor()!)).toBe(false);
    expect(cursor()!.getAttribute("aria-hidden")).toBe("true");
    expect(tooltip()!.closest("[aria-hidden=true]")).toBe(cursor());
    // A later point moves the same cursor.
    const shown = cursor();
    port.frame.point(target({ left: 300, top: 400, width: 80, height: 24 }), 'Typing in "Name"');
    expect(cursor()).toBe(shown);
    expect(layer()!.querySelectorAll(`[${PROJECT_AGENT_CURSOR_ATTRIBUTE}]`)).toHaveLength(1);
    expect(cursor()!.style.transform).toBe("translate(340px, 412px)");
    expect(tooltip()!.textContent).toBe('Typing in "Name"');
  });

  it("leaves the cursor in place on a targetless step, and shows none before a targeted one", () => {
    const { port } = page();
    port.frame.show(() => undefined, intent);
    port.frame.point(undefined, "Opening /tasks");
    expect(cursor()).toBeNull();
    expect(layer()!.querySelector(`[${PROJECT_AGENT_HIGHLIGHT_ATTRIBUTE}]`)).toBeNull();
    port.frame.point(target({ left: 40, top: 60, width: 80, height: 24 }), 'Clicking "Save"');
    port.frame.point(undefined, "Going back");
    expect(cursor()!.style.transform).toBe("translate(80px, 72px)");
    expect(tooltip()!.textContent).toBe("Going back");
  });

  it("hides the tooltip when the run rests, keeps the cursor, and shows it on the next point", () => {
    const { port } = page();
    port.frame.show(() => undefined, intent);
    port.frame.point(target({ left: 40, top: 60, width: 80, height: 24 }), 'Clicking "Save"');
    port.frame.rest();
    expect(cursor()!.isConnected).toBe(true);
    expect(tooltip()!.hidden).toBe(true);
    // The next run takes the lingering frame over; its cursor starts where it was.
    port.frame.show(() => undefined, "Open the tasks list");
    expect(cursor()!.style.transform).toBe("translate(80px, 72px)");
    port.frame.point(undefined, "Opening /tasks");
    expect(tooltip()!.hidden).toBe(false);
    expect(tooltip()!.textContent).toBe("Opening /tasks");
  });

  it("fades the cursor with the frame, keeps it when the frame is revived, and removes it with the frame", () => {
    vi.useFakeTimers();
    const { port } = page();
    port.frame.show(() => undefined, intent);
    port.frame.point(target({ left: 40, top: 60, width: 80, height: 24 }), 'Clicking "Save"');
    const shown = cursor()!;
    port.frame.hide();
    expect(shown.hasAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE)).toBe(true);
    port.frame.show(() => undefined, intent);
    expect(shown.hasAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE)).toBe(false);
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
    expect(cursor()).toBe(shown);
    port.frame.hide();
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS - 1);
    expect(shown.isConnected).toBe(true);
    vi.advanceTimersByTime(1);
    expect(shown.isConnected).toBe(false);
    // A new frame starts without a cursor.
    port.frame.show(() => undefined, intent);
    expect(cursor()).toBeNull();
  });

  it("flips the tooltip left of and above the tip where it would leave the viewport", () => {
    const { port } = page();
    const size = vi
      .spyOn(HTMLElement.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: HTMLElement) {
        return (
          this.hasAttribute(PROJECT_AGENT_CURSOR_LABEL_ATTRIBUTE)
            ? { left: 0, top: 0, width: 120, height: 22 }
            : { left: 0, top: 0, width: 0, height: 0 }
        ) as DOMRect;
      });
    cleanups.push(() => size.mockRestore());
    const { innerWidth, innerHeight } = window;
    const flips = () => [
      tooltip()!.hasAttribute(PROJECT_AGENT_CURSOR_FLIP_X_ATTRIBUTE),
      tooltip()!.hasAttribute(PROJECT_AGENT_CURSOR_FLIP_Y_ATTRIBUTE),
    ];
    port.frame.show(() => undefined, intent);
    port.frame.point(target({ left: 100, top: 100, width: 20, height: 20 }), 'Clicking "Save"');
    expect(flips()).toEqual([false, false]);
    port.frame.point(
      target({ left: innerWidth - 60, top: innerHeight - 30, width: 20, height: 20 }),
      'Clicking "Next"',
    );
    expect(flips()).toEqual([true, true]);
    port.frame.point(
      target({ left: innerWidth - 60, top: 100, width: 20, height: 20 }),
      'Clicking "Close"',
    );
    expect(flips()).toEqual([true, false]);
  });

  const marks = () => [
    ...layer()!.querySelectorAll<HTMLElement>(`[${PROJECT_AGENT_HIGHLIGHT_ATTRIBUTE}]`),
  ];
  const writing = "Writing `Dashboard` · `src/crm-dashboard.tsx`";

  it("the stream indicator marks the written element until the next point or rest, and its mark and cursor follow a scroll", () => {
    vi.useFakeTimers();
    const { port } = page();
    let rect = { left: 40, top: 60, width: 200, height: 40 };
    const first = target(rect);
    first.getBoundingClientRect = () => rect as DOMRect;
    first.getClientRects = () => [rect] as unknown as DOMRectList;
    port.indicator.point(first, writing);
    vi.advanceTimersByTime(PROJECT_AGENT_HIGHLIGHT_MS * 10);
    expect(marks().map((mark) => mark.style.cssText)).toEqual([
      "left: 40px; top: 60px; width: 200px; height: 40px;",
    ]);
    expect(cursor()!.style.transform).toBe("translate(140px, 80px)");
    expect(tooltip()!.textContent).toBe(writing);
    rect = { left: 40, top: 10, width: 200, height: 40 };
    window.dispatchEvent(new Event("scroll"));
    expect(marks()[0]!.style.cssText).toBe("left: 40px; top: 10px; width: 200px; height: 40px;");
    expect(cursor()!.style.transform).toBe("translate(140px, 30px)");
    // The next point moves the one mark and the one cursor.
    const shown = cursor();
    port.indicator.point(target({ left: 300, top: 400, width: 80, height: 24 }), "Writing `Row`");
    expect(marks().map((mark) => mark.style.cssText)).toEqual([
      "left: 300px; top: 400px; width: 80px; height: 24px;",
    ]);
    expect(cursor()).toBe(shown);
    expect(tooltip()!.textContent).toBe("Writing `Row`");
    // Rest: the mark goes at once, the cursor after its fade.
    port.indicator.rest();
    expect(marks()).toEqual([]);
    expect(shown!.hasAttribute(PROJECT_AGENT_FRAME_LEAVING_ATTRIBUTE)).toBe(true);
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
    expect(cursor()).toBeNull();
    // A point after rest draws again; a scroll after the cursor is gone moves nothing.
    port.indicator.point(first, writing);
    expect(marks()).toHaveLength(1);
    port.indicator.rest();
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
    rect = { left: 0, top: 0, width: 1, height: 1 };
    window.dispatchEvent(new Event("scroll"));
    expect(layer()!.children).toHaveLength(0);
  });

  it("the stream indicator draws the cursor and tooltip without the frame's box or Stop", () => {
    const { port } = page();
    port.indicator.point(target({ left: 40, top: 60, width: 80, height: 24 }), writing);
    expect(layer()!.parentElement).toBe(document.body);
    expect(box()).toBeNull();
    expect(layer()!.querySelector("button, [role=status]")).toBeNull();
    expect(layer()!.textContent).toBe(writing);
    expect(tooltip()!.hidden).toBe(false);
    expect(cursor()!.getAttribute("aria-hidden")).toBe("true");
    expect(mount.contains(cursor()!)).toBe(false);
  });

  it("an app request's frame owns the layer: the indicator's drawing goes at its show, and an indicator point while it is shown changes nothing", () => {
    vi.useFakeTimers();
    const { port } = page();
    port.indicator.point(target({ left: 300, top: 400, width: 80, height: 24 }), writing);
    port.frame.show(() => undefined, intent);
    // Only the request's frame: no cursor or mark of the stream.
    expect(cursor()).toBeNull();
    expect(marks()).toEqual([]);
    port.frame.point(target({ left: 40, top: 60, width: 80, height: 24 }), 'Clicking "Save"');
    const drawn = layer()!.innerHTML;
    port.indicator.point(target({ left: 500, top: 500, width: 80, height: 24 }), writing);
    port.indicator.rest();
    expect(layer()!.innerHTML).toBe(drawn);
    expect(cursor()!.style.transform).toBe("translate(80px, 72px)");
    expect(tooltip()!.textContent).toBe('Clicking "Save"');
    // The step's mark still lasts its moment.
    vi.advanceTimersByTime(PROJECT_AGENT_HIGHLIGHT_MS);
    expect(marks()).toEqual([]);
    // Also while the frame fades out; once it is gone, the indicator draws again.
    port.frame.hide();
    port.indicator.point(target({ left: 500, top: 500, width: 80, height: 24 }), writing);
    expect(tooltip()!.textContent).toBe('Clicking "Save"');
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
    port.indicator.point(target({ left: 500, top: 500, width: 80, height: 24 }), writing);
    expect(box()).toBeNull();
    expect(tooltip()!.textContent).toBe(writing);
    expect(marks()).toHaveLength(1);
  });

  it("with `scroll`, the stream indicator first scrolls its target into view in one step: a site's nearest edge or a tall one's end, a file's first element only when none of it shows", () => {
    const { port } = page();
    // jsdom has no layout and no `scrollIntoView`: the stub moves the stubbed box.
    let rect = { left: 40, top: 900, width: 200, height: 40, bottom: 940 };
    const below = target(rect);
    below.getBoundingClientRect = () => rect as DOMRect;
    below.getClientRects = () => [rect] as unknown as DOMRectList;
    const scrolled: unknown[] = [];
    below.scrollIntoView = (options) => {
      scrolled.push(options);
      const top = window.innerHeight - rect.height;
      rect = { ...rect, top, bottom: top + rect.height };
    };
    port.indicator.point(below, writing, "site");
    expect(scrolled).toEqual([{ block: "nearest", inline: "nearest", behavior: "instant" }]);
    // Measured after the scroll: mark and cursor are on the target where it now is.
    const top = window.innerHeight - 40;
    expect(marks()[0]!.style.cssText).toBe(
      `left: 40px; top: ${String(top)}px; width: 200px; height: 40px;`,
    );
    expect(cursor()!.style.transform).toBe(`translate(140px, ${String(top + 20)}px)`);
    // Without `scroll` nothing scrolls.
    port.indicator.point(below, writing);
    expect(scrolled).toHaveLength(1);
    // Taller than the viewport: a site's end, unless its end is in view.
    const height = window.innerHeight * 2;
    const tallBox = (top: number) => ({ left: 0, top, width: 200, height, bottom: top + height });
    const tallScrolled: unknown[] = [];
    const tall = (top: number) => {
      const element = target(tallBox(top));
      element.scrollIntoView = (options) => tallScrolled.push(options);
      return element;
    };
    port.indicator.point(tall(100), writing, "site");
    expect(tallScrolled).toEqual([{ block: "end", inline: "nearest", behavior: "instant" }]);
    port.indicator.point(tall(300 - height), writing, "site");
    expect(tallScrolled).toHaveLength(1);
    // A file's first element, the component's whole mount, scrolls only when none of it shows:
    // not from the top of a page taller than the window, and to its nearest edge from below it.
    port.indicator.point(tall(0), writing, "element");
    port.indicator.point(tall(-height + 1), writing, "element");
    expect(tallScrolled).toHaveLength(1);
    port.indicator.point(tall(window.innerHeight), writing, "element");
    expect(tallScrolled.at(-1)).toEqual({
      block: "nearest",
      inline: "nearest",
      behavior: "instant",
    });
    // An app request's frame owns the layer: no scroll either.
    port.frame.show(() => undefined, intent);
    port.indicator.point(below, writing, "site");
    expect(scrolled).toHaveLength(1);
  });

  it("puts back the clipping ancestors its scrolls moved when it rests, unless something scrolled them since", () => {
    const { port } = page();
    /** A container in the mount clipping its overflow, its offsets stubbed (jsdom keeps none). */
    const clip = (overflow: string) => {
      const element = document.createElement("div");
      element.setAttribute("style", `overflow-x: ${overflow}; overflow-y: ${overflow}`);
      const offset = { left: 0, top: 0 };
      Object.defineProperties(element, {
        scrollLeft: {
          get: () => offset.left,
          set: (value: number) => {
            offset.left = value;
          },
        },
        scrollTop: {
          get: () => offset.top,
          set: (value: number) => {
            offset.top = value;
          },
        },
      });
      mount.append(element);
      return element;
    };
    // A carousel's viewport around its track, and a scroller the person can scroll back.
    const viewport = clip("hidden");
    const track = clip("clip");
    const scroller = clip("auto");
    viewport.append(track);
    track.append(scroller);
    const slide = target({ left: 1400, top: 100, width: 300, height: 200 });
    scroller.append(slide);
    slide.scrollIntoView = () => {
      viewport.scrollLeft = 300;
      track.scrollTop = 20;
      scroller.scrollLeft = 300;
    };
    port.indicator.point(slide, writing, "site");
    expect([viewport.scrollLeft, track.scrollTop, scroller.scrollLeft]).toEqual([300, 20, 300]);
    port.indicator.rest();
    expect([viewport.scrollLeft, track.scrollTop, scroller.scrollLeft]).toEqual([0, 0, 300]);
    // The app moved the clip itself after the scroll: it stays where the app put it.
    port.indicator.point(slide, writing, "site");
    viewport.scrollLeft = 600;
    port.indicator.rest();
    expect([viewport.scrollLeft, track.scrollTop]).toEqual([600, 0]);
  });

  it("tells `framed` before an app request's frame shows and after it hides, and keeps the frame's other members", () => {
    vi.useFakeTimers();
    const told: (boolean | string)[] = [];
    const port = createProjectPagePort({
      view: window,
      document,
      mount,
      transport: {},
      client: {
        activeCursor: undefined,
        phase: "active" as ProjectBrowserClientPhase,
        whenCursor: () => () => undefined,
      },
      navigation: plainNavigation,
      refreshQueries: () => undefined,
      // What a request would observe at each call: whether its frame is up.
      framed: (shown) => told.push(shown, box() === null ? "no frame" : "frame"),
    });
    port.frame.show(() => undefined, intent);
    expect(told).toEqual([true, "no frame"]);
    expect(box()).not.toBeNull();
    port.frame.point(undefined, intent);
    port.frame.rest();
    port.frame.hide();
    expect(told.slice(2)).toEqual([false, "frame"]);
    vi.advanceTimersByTime(PROJECT_AGENT_FRAME_FADE_MS);
  });

  it("tells the transport and `acting` that an app request runs, and that it ended", () => {
    const told: string[] = [];
    const port = createProjectPagePort({
      view: window,
      document,
      mount,
      transport: { acting: (on) => told.push(`transport ${String(on)}`) },
      client: {
        activeCursor: undefined,
        phase: "active" as ProjectBrowserClientPhase,
        whenCursor: () => () => undefined,
      },
      navigation: plainNavigation,
      refreshQueries: () => undefined,
      acting: (on) => told.push(`acting ${String(on)}`),
    });
    port.acting(true);
    port.acting(false);
    expect(told).toEqual(["transport true", "acting true", "transport false", "acting false"]);
  });
});

describe("reportEvents", () => {
  it("reports this window's errors, console lines and route changes only while on, and leaves the window and its console as they were", async () => {
    vi.useFakeTimers();
    const posts: { entries: readonly unknown[]; dropped: number; keepalive: boolean }[] = [];
    const transport: Pick<ProjectBrowserTransport, "postPageEvents"> = {
      postPageEvents: async (entries, dropped, keepalive) => {
        posts.push({ entries: [...entries], dropped, keepalive: keepalive === true });
      },
    };
    const printed = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    cleanups.push(() => printed.mockRestore());
    const shown = { error: console.error, warn: console.warn };
    const listened = vi.spyOn(window, "addEventListener");
    cleanups.push(() => listened.mockRestore());
    const port = createProjectPagePort({
      view: window,
      document,
      mount,
      transport,
      client: {
        activeCursor: undefined,
        phase: "active" as ProjectBrowserClientPhase,
        whenCursor: () => () => undefined,
      },
      navigation: plainNavigation,
      refreshQueries: () => undefined,
    });
    // Off: a page with no subscribed chat holds no wrapper, and no listener but the capture ones
    // that follow which event is being dispatched.
    expect(listened.mock.calls.every(([, , capture]) => capture === true)).toBe(true);
    expect({ error: console.error, warn: console.warn }).toEqual(shown);
    console.warn("before");
    await vi.advanceTimersByTimeAsync(1);
    expect(posts).toEqual([]);

    port.reportEvents(true);
    console.warn("slow list", { rows: 3 });
    expect(printed.mock.calls).toEqual([["before"], ["slow list", { rows: 3 }]]);
    window.dispatchEvent(
      new ErrorEvent("error", {
        error: new TypeError("x is undefined"),
        message: "Uncaught TypeError: x is undefined",
      }),
    );
    history.pushState(null, "", "/orders?page=2#totals");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(1);
    expect(posts).toEqual([
      {
        entries: [
          { kind: "document", address: "/tasks?filter=open" },
          { kind: "console", level: "warn", text: 'slow list {"rows":3}' },
          { kind: "error", text: "TypeError: x is undefined" },
          { kind: "route", address: "/orders?page=2#totals" },
        ],
        dropped: 0,
        keepalive: false,
      },
    ]);
    // The document is being replaced: what is queued goes at once, in a post that outlives it.
    console.warn("last words");
    window.dispatchEvent(new Event("pagehide"));
    expect(posts[1]).toEqual({
      entries: [{ kind: "console", level: "warn", text: "last words" }],
      dropped: 0,
      keepalive: true,
    });
    // `eventsReported` sends what is queued with no timer, and resolves when the host answered.
    console.warn("before the answer");
    await port.eventsReported();
    expect(posts[2]).toEqual({
      entries: [{ kind: "console", level: "warn", text: "before the answer" }],
      dropped: 0,
      keepalive: false,
    });

    port.reportEvents(false);
    expect({ error: console.error, warn: console.warn }).toEqual(shown);
    console.warn("after");
    window.dispatchEvent(new PopStateEvent("popstate"));
    await vi.advanceTimersByTimeAsync(1);
    expect(posts).toHaveLength(3);
  });
});
