// @vitest-environment jsdom
// Helm's activity panel, below the DOM: the rules (`activity-panel-model.ts`) for what "View
// activity" does to the side panel's slot, when an open panel closes on its own and which Escape
// closes it, and their composition (`createActivityPanel`) over a stand-in side panel
// (`docs/specs/helm.md#panel-and-composer`). The transcript's side is
// `packages/chat/test/activity-panel.test.tsx`.
import { render, type JSX } from "@solidjs/web";
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createActivityPanel } from "../src/panel/activity-panel";
import {
  activityPanelAction,
  activityPanelEscape,
  activityPanelStays,
  type ActivityPanelBasis,
} from "../src/panel/activity-panel-model";
import { HELM_SHELL_CHANGED_EVENT } from "../src/panel/helm-shell";

/** The catalog's mark (`preview-hold.tsx` `outsideHandler`). */
const HOST_INPUT_KEPT = Symbol.for("karst.host-input-kept.v1");
import type { HelmSidePanel } from "../src/panel/side-panel";
import {
  closedSidePanel,
  nextSidePanel,
  type SidePanelEvent,
  type SidePanelState,
} from "../src/panel/side-panel-model";

afterEach(() => {
  document.body.replaceChildren();
});

describe("Steps", () => {
  const own = { owner: "activity:1", turn: "m4" };

  test("is a no-op while the panel is open on its turn (`App.tsx:1508-1514`)", () => {
    expect(activityPanelAction({ view: "open", owner: "activity:1" }, own, "m4")).toBe("none");
  });

  test("restores the panel collapsed to its strip on its turn", () => {
    expect(activityPanelAction({ view: "collapsed", owner: "activity:1" }, own, "m4")).toBe(
      "restore",
    );
  });

  test("opens another turn, the panel after Projection took the slot, and a closed panel", () => {
    expect(activityPanelAction({ view: "open", owner: "activity:1" }, own, "m9")).toBe("open");
    expect(activityPanelAction({ view: "collapsed", owner: "activity:1" }, own, "m9")).toBe("open");
    expect(activityPanelAction({ view: "open", owner: "projection-graph" }, own, "m4")).toBe(
      "open",
    );
    // The other chat panel body (standalone beside embedded) owns the slot on the same key.
    expect(activityPanelAction({ view: "open", owner: "activity:2" }, own, "m4")).toBe("open");
    expect(activityPanelAction({ view: "closed", owner: null }, own, "m4")).toBe("open");
    expect(
      activityPanelAction(
        { view: "closed", owner: null },
        { owner: "activity:1", turn: null },
        "m4",
      ),
    ).toBe("open");
  });
});

describe("an open panel", () => {
  const opened = { conversationId: "c1", contextToken: "t1" };

  test("stays while the conversation, its context and the Chat tab stay", () => {
    expect(activityPanelStays(opened, { ...opened, chatVisible: true })).toBe(true);
  });

  test("closes on a conversation switch, a new context, and leaving the Chat tab", () => {
    expect(
      activityPanelStays(opened, { conversationId: "c2", contextToken: "t1", chatVisible: true }),
    ).toBe(false);
    expect(
      activityPanelStays(opened, { conversationId: "c1", contextToken: "t2", chatVisible: true }),
    ).toBe(false);
    expect(
      activityPanelStays(opened, { conversationId: null, contextToken: null, chatVisible: true }),
    ).toBe(false);
    expect(activityPanelStays(opened, { ...opened, chatVisible: false })).toBe(false);
  });
});

describe("Escape", () => {
  test("closes the panel (`App.tsx:1563-1572`)", () => {
    expect(activityPanelEscape({ key: "Escape", defaultPrevented: false }, false)).toBe(true);
  });

  test("leaves it open when the composer's suggestions took the key, or a Helm overlay is open", () => {
    expect(activityPanelEscape({ key: "Escape", defaultPrevented: true }, false)).toBe(false);
    expect(activityPanelEscape({ key: "Escape", defaultPrevented: false }, true)).toBe(false);
  });

  test("closes it although an app's open dialog prevented the key only to stay open", () => {
    const kept = { key: "Escape", defaultPrevented: true, [HOST_INPUT_KEPT]: true };
    expect(activityPanelEscape(kept, false)).toBe(true);
    expect(activityPanelEscape(kept, true)).toBe(false);
  });

  test("ignores other keys", () => {
    expect(activityPanelEscape({ key: "Enter", defaultPrevented: false }, false)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Composition
// ---------------------------------------------------------------------------------------------

type Content = () => unknown;

/** The side panel's state machine behind `HelmSidePanel`, recording what the activity panel asks. */
function standInSidePanel() {
  let current: SidePanelState<Content> = closedSidePanel(true);
  const [state, setState] = createSignal(current, { ownedWrite: true });
  const calls: string[] = [];
  let restoreFocus: (() => void) | undefined;
  const dispatch = (event: SidePanelEvent<Content>): void => {
    const next = nextSidePanel(current, event);
    if (next === current) return;
    current = next;
    setState(next);
  };
  const side: HelmSidePanel = {
    available: () => state().available,
    open(owner, title, content, focus) {
      calls.push(`open ${owner} ${title}`);
      restoreFocus = focus;
      dispatch({ kind: "open", owner, title, content });
    },
    collapse: () => dispatch({ kind: "collapse" }),
    restore(focus) {
      calls.push(`restore${focus === true ? " with focus" : ""}`);
      dispatch({ kind: "restore" });
    },
    close(owner) {
      calls.push(`close ${owner}`);
      dispatch({ kind: "close", owner });
    },
    state: () => state().view,
    owner: () => state().owner,
  };
  return { side, calls, restoreFocus: () => restoreFocus?.() };
}

/** The shell's chat host, open on `tab`. */
function shell(tab: string): HTMLElement {
  const element = document.createElement("div");
  element.setAttribute("data-helm-shell", "");
  element.dataset.state = "open";
  element.dataset.tab = tab;
  document.body.append(element);
  return element;
}

function activityPanels(side: HelmSidePanel, count = 1) {
  const [basis, setBasis] = createSignal<ActivityPanelBasis>(
    { conversationId: "c1", contextToken: "t1" },
    { ownedWrite: true },
  );
  const fallbackFocus = vi.fn<() => void>();
  let dispose = (): void => undefined;
  const panels = createRoot((rootDispose) => {
    dispose = rootDispose;
    return Array.from({ length: count }, () =>
      createActivityPanel({ document, side: () => side, basis, fallbackFocus }),
    );
  });
  return { panels, setBasis, fallbackFocus, dispose };
}

const content = (): null => null;

describe("an activity panel over the side panel", () => {
  test("opens a turn under its own owner; the same turn again is a no-op, a strip restores with focus", () => {
    shell("chat");
    const { side, calls } = standInSidePanel();
    const { panels } = activityPanels(side);
    const panel = panels[0]!;
    panel.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    flush();
    expect(panel.shown()).toBe("m1");
    expect(side.owner()).toMatch(/^activity:\d+$/u);
    panel.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    side.collapse();
    flush();
    expect(panel.shown()).toBe("m1");
    panel.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    flush();
    expect(side.state()).toBe("open");
    expect(calls).toEqual([`open ${side.owner()} Steps`, "restore with focus"]);
  });

  test("shown and release follow the owner: another body's or Projection's content is not this panel's", () => {
    shell("chat");
    const { side } = standInSidePanel();
    const { panels } = activityPanels(side, 2);
    const [embedded, standalone] = panels as [
      ReturnType<typeof createActivityPanel>,
      ReturnType<typeof createActivityPanel>,
    ];
    embedded.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    flush();
    expect(standalone.shown()).toBeNull();
    standalone.release("m1");
    flush();
    expect(embedded.shown()).toBe("m1");
    standalone.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    flush();
    expect(embedded.shown()).toBeNull();
    expect(standalone.shown()).toBe("m1");
    side.open("projection-graph", "Graph", content);
    flush();
    expect(standalone.shown()).toBeNull();
    standalone.release("m1");
    expect(side.owner()).toBe("projection-graph");
  });

  test("release of its turn closes it", () => {
    shell("chat");
    const { side } = standInSidePanel();
    const { panels } = activityPanels(side);
    panels[0]!.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    flush();
    panels[0]!.release("m2");
    expect(side.state()).toBe("open");
    panels[0]!.release("m1");
    flush();
    expect(side.state()).toBe("closed");
  });

  test.each([
    ["a conversation switch", { conversationId: "c2", contextToken: "t1" }],
    ["a new context", { conversationId: "c1", contextToken: "t2" }],
  ])("closes on %s", (_name, next) => {
    shell("chat");
    const { side } = standInSidePanel();
    const { panels, setBasis } = activityPanels(side);
    panels[0]!.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    flush();
    setBasis(next);
    flush();
    expect(side.state()).toBe("closed");
  });

  test("closes when the Chat tab stops showing", () => {
    const host = shell("chat");
    const { side } = standInSidePanel();
    const { panels } = activityPanels(side);
    panels[0]!.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    flush();
    host.dataset.tab = "history";
    document.dispatchEvent(new CustomEvent(HELM_SHELL_CHANGED_EVENT));
    flush();
    expect(side.state()).toBe("closed");
  });

  test("listens for Escape only while open, and not past an open overlay", () => {
    shell("chat");
    const { side } = standInSidePanel();
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const { panels, dispose } = activityPanels(side);
    const keydowns = (spy: typeof add) =>
      spy.mock.calls.filter(([type]) => type === "keydown").length;
    expect(keydowns(add)).toBe(0);
    panels[0]!.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    flush();
    expect(keydowns(add)).toBe(1);
    const overlay = document.createElement("div");
    overlay.setAttribute("data-helm-overlay", "");
    document.body.append(overlay);
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    flush();
    expect(side.state()).toBe("open");
    overlay.remove();
    // Collapsed to the strip, the listener goes.
    side.collapse();
    flush();
    expect(keydowns(remove)).toBe(1);
    side.restore();
    flush();
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    flush();
    expect(side.state()).toBe("closed");
    expect(keydowns(remove)).toBe(2);
    dispose();
    add.mockRestore();
    remove.mockRestore();
  });

  test("returns the focus to the composer when the trigger is gone", () => {
    shell("chat");
    const { side, restoreFocus } = standInSidePanel();
    const { panels, fallbackFocus } = activityPanels(side);
    const trigger = document.createElement("button");
    document.body.append(trigger);
    panels[0]!.view(
      "m1",
      content,
      () => trigger.focus(),
      () => false,
    );
    flush();
    restoreFocus();
    expect(document.activeElement).toBe(trigger);
    expect(fallbackFocus).not.toHaveBeenCalled();
    trigger.remove();
    restoreFocus();
    expect(fallbackFocus).toHaveBeenCalledOnce();
  });

  test("closes its content when the chat panel body goes", () => {
    shell("chat");
    const { side } = standInSidePanel();
    const { panels, dispose } = activityPanels(side);
    panels[0]!.view(
      "m1",
      content,
      () => undefined,
      () => false,
    );
    flush();
    dispose();
    flush();
    expect(side.state()).toBe("closed");
  });
});

describe("an activity panel's scroll", () => {
  /** The side panel's scroller (`SIDE_PANEL_SCROLLER`), 200 px tall, rendering what is opened. */
  function scrollingSidePanel() {
    let height = 200;
    const scroller = document.createElement("div");
    scroller.setAttribute("data-helm-side-scroll", "");
    Object.defineProperties(scroller, {
      scrollHeight: { configurable: true, get: () => height },
      clientHeight: { configurable: true, value: 200 },
    });
    document.body.append(scroller);
    const { side: base } = standInSidePanel();
    let unmount: (() => void) | undefined;
    const side: HelmSidePanel = {
      ...base,
      open(owner, title, content, focus) {
        base.open(owner, title, content, focus);
        unmount?.();
        unmount = render(() => content() as JSX.Element, scroller);
      },
    };
    const observers: (() => void)[] = [];
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(callback: () => void) {
          observers.push(callback);
        }
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    );
    vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => {
      callback(0);
      return 0;
    });
    return {
      side,
      scroller,
      grow(next: number): void {
        height = next;
        for (const notify of observers) notify();
      },
      unmount: () => unmount?.(),
    };
  }

  /** The transcript's panel content: its root is `[data-activity-panel]`. */
  const turnContent = (): HTMLElement => {
    const root = document.createElement("div");
    root.setAttribute("data-activity-panel", "m1");
    return root;
  };

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  test.each([
    ["follows a running turn's growth", true, 900],
    ["stays at the top of a finished turn", false, 0],
  ])("%s", async (_name, running, top) => {
    shell("chat");
    const view = scrollingSidePanel();
    const { panels, dispose } = activityPanels(view.side);
    const [live] = createSignal(running);
    panels[0]!.view("m1", turnContent, () => undefined, live);
    flush();
    await Promise.resolve();
    flush();
    view.grow(900);
    expect(view.scroller.scrollTop).toBe(top);
    view.unmount();
    dispose();
  });

  test("starts a finished turn at the top, wherever the previous content left the scroller", async () => {
    shell("chat");
    const view = scrollingSidePanel();
    const { panels, dispose } = activityPanels(view.side);
    panels[0]!.view(
      "m1",
      turnContent,
      () => undefined,
      () => false,
    );
    flush();
    await Promise.resolve();
    flush();
    view.grow(900);
    view.scroller.scrollTop = 700;
    panels[0]!.view(
      "m2",
      turnContent,
      () => undefined,
      () => false,
    );
    flush();
    await Promise.resolve();
    flush();
    expect(view.scroller.scrollTop).toBe(0);
    view.unmount();
    dispose();
  });
});
