// @vitest-environment jsdom
// `createCardRest`: what a card that rests tells its host, and when. jsdom has no layout: the
// wiring cases measure zeros, and the geometry cases give each element its box.
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import {
  createCardRest,
  type CardRest,
  type ChatCardRestReport,
  type ChatCardRestState,
} from "../src/card-rest";

// The observers the rest starts, which the test fires: jsdom has no ResizeObserver.
const observers: { callback: () => void; live: boolean }[] = [];
// Whether the host's box has a layout (jsdom gives none): false is another tab in front.
let laidOut = true;
beforeEach(() => {
  laidOut = true;
  vi.spyOn(Element.prototype, "getClientRects").mockImplementation(
    () => (laidOut ? [new DOMRect()] : []) as unknown as DOMRectList,
  );
});
afterEach(() => {
  observers.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function stubResizeObserver(): void {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      readonly entry: { callback: () => void; live: boolean };
      constructor(callback: () => void) {
        this.entry = { callback, live: true };
        observers.push(this.entry);
      }
      observe() {}
      disconnect() {
        this.entry.live = false;
      }
    },
  );
}

const frame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));

/** Fires every live observer, then waits for the measuring frame. */
async function resized(): Promise<void> {
  for (const observer of observers) if (observer.live) observer.callback();
  await frame();
  flush();
}

/**
 * A card in its host's box: a notice above it, its field (the first row, the control row with a
 * menu trigger and the action) and a corner after the field.
 */
function card() {
  const box = document.createElement("div");
  const notice = document.createElement("p");
  const wrap = document.createElement("div");
  const field = document.createElement("div");
  const first = document.createElement("p");
  const row = document.createElement("div");
  const menu = document.createElement("button");
  const action = document.createElement("span");
  const corner = document.createElement("div");
  row.append(menu, action);
  field.append(first, row);
  wrap.append(field, corner);
  box.append(notice, wrap);
  document.body.append(box);
  return { box, notice, field, first, row, menu, action, corner };
}

/**
 * A card whose rest the test drives: the host's state and box (mounted unless `boxless`), what the
 * card holds, the reports and the watches that made them.
 */
function resting(initial: ChatCardRestState, boxless = false) {
  const [state, setState] = createSignal(initial, { ownedWrite: true });
  const [holds, setHolds] = createSignal(false, { ownedWrite: true });
  const [width, setWidth] = createSignal(0, { ownedWrite: true });
  const parts = card();
  const [anchor, setAnchor] = createSignal<HTMLElement | undefined>(parts.row, {
    ownedWrite: true,
  });
  const [box, setBox] = createSignal<HTMLElement | undefined>(boxless ? undefined : parts.box, {
    ownedWrite: true,
  });
  const reports: (ChatCardRestReport | null)[] = [];
  const watches: object[] = [];
  let rest!: CardRest;
  const dispose = createRoot((dispose) => {
    rest = createCardRest({
      state,
      box,
      report: (report, watch) => {
        reports.push(report);
        watches.push(watch);
      },
      anchor,
      field: (element) => element.parentElement,
      first: () => parts.first,
      below: () => parts.row,
      action: () => parts.action,
      mayRest: () => !holds(),
      width,
    });
    return dispose;
  });
  flush();
  return {
    rest,
    reports,
    watches,
    setState,
    setHolds,
    setWidth,
    setAnchor,
    setBox,
    parts,
    dispose,
  };
}

const REPORT = { mayRest: true, shift: 0, band: 0, width: 0 };

/** Gives `element` a box from `top` to `bottom`. */
function place(element: HTMLElement, top: number, bottom: number): void {
  element.getBoundingClientRect = () => new DOMRect(0, top, 100, bottom - top);
}

test("a card reports nothing while no rest applies, and null when the rest ends or it unmounts", async () => {
  stubResizeObserver();
  const { reports, setState, dispose } = resting("off");
  await resized();
  expect(reports).toEqual([]);

  setState("open");
  flush();
  await resized();
  expect(reports).toEqual([REPORT]);
  // Resting keeps the same watch: no null between "open" and "resting".
  setState("resting");
  flush();
  await resized();
  expect(reports).toEqual([REPORT]);

  setState("off");
  flush();
  expect(reports.at(-1)).toBeNull();
  await resized();
  expect(reports).toHaveLength(2);

  setState("open");
  flush();
  await resized();
  expect(reports.at(-1)).toEqual(REPORT);
  dispose();
  expect(reports.at(-1)).toBeNull();
});

test("mayRest follows what the card holds", async () => {
  stubResizeObserver();
  const { reports, setHolds } = resting("open");
  await resized();
  expect(reports).toEqual([REPORT]);
  setHolds(true);
  flush();
  expect(reports.at(-1)).toEqual({ ...REPORT, mayRest: false });
  setHolds(false);
  flush();
  expect(reports.at(-1)).toEqual(REPORT);
});

test("a menu already open when the rest starts holds the card; its close lets it rest", async () => {
  stubResizeObserver();
  const { reports, setState, parts } = resting("off");
  parts.menu.setAttribute("aria-expanded", "true");
  setState("open");
  flush();
  await resized();
  expect(reports.at(-1)).toEqual({ ...REPORT, mayRest: false });
  parts.menu.setAttribute("aria-expanded", "false");
  // The mutation observer reports in a microtask.
  await Promise.resolve();
  flush();
  expect(reports.at(-1)).toEqual(REPORT);
});

test("a menu's trigger that unmounts while open lets the card rest", async () => {
  stubResizeObserver();
  const { reports, parts } = resting("open");
  parts.menu.setAttribute("aria-expanded", "true");
  await Promise.resolve();
  await resized();
  expect(reports.at(-1)).toEqual({ ...REPORT, mayRest: false });
  // A running turn ended: the menu's trigger leaves the row with its menu open.
  parts.menu.remove();
  await Promise.resolve();
  flush();
  expect(reports.at(-1)).toEqual(REPORT);
});

test("a box without a layout keeps the last report", async () => {
  stubResizeObserver();
  const { reports, parts } = resting("open");
  place(parts.box, 0, 100);
  await resized();
  expect(reports.at(-1)).toEqual({ ...REPORT, shift: 100 });
  const count = reports.length;
  // Another tab in front: the box measures zeros, which would raise the card fully.
  laidOut = false;
  place(parts.box, 0, 0);
  await resized();
  expect(reports).toHaveLength(count);
});

test("the cut leaves under the first row the field's top padding, clear of the control row", async () => {
  stubResizeObserver();
  const { rest, reports, parts } = resting("resting");
  // The field from 100 with 8 px top padding, its first row 40 px from 109 (a 48 px input pulled
  // 8 px up), the control row from 149 with 8 px top padding, the box's bottom at 200; a notice
  // from 80 and a corner over the field's top edge from 78.
  parts.field.style.paddingTop = "8px";
  place(parts.field, 100, 195);
  parts.first.style.minHeight = "48px";
  parts.first.style.marginTop = "-8px";
  place(parts.first, 101, 149);
  parts.row.style.paddingTop = "8px";
  place(parts.row, 149, 189);
  place(parts.box, 80, 200);
  place(parts.notice, 80, 92);
  place(parts.corner, 78, 101);
  Object.defineProperty(parts.action, "offsetParent", { value: parts.row });
  Object.defineProperty(parts.action, "offsetTop", { value: 8 });
  Object.defineProperty(parts.action, "offsetHeight", { value: 32 });
  await resized();
  // The cut at 149 + 8: the row's middle (129) is the middle of what shows of the field (100 to
  // 157) but for its border.
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 200 - 157, band: 157 - 80, width: 0 });
  // The action's middle (149 + 8 + 16) rises to the row's.
  expect(rest.actionStyle()).toEqual({ "--chat-composer-send-shift": "-44px" });

  // A control row right under the first row: the cut stays above its content.
  parts.row.style.paddingTop = "0px";
  await resized();
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 200 - 149, band: 149 - 80, width: 0 });

  // A box ending 3 px under the first row: the cut goes no lower than its bottom.
  parts.row.style.paddingTop = "8px";
  place(parts.box, 80, 152);
  await resized();
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 0, band: 152 - 80, width: 0 });
});

test("a watch reports at once, before any frame; each watch names its reports", () => {
  stubResizeObserver();
  const { reports, watches, setAnchor, parts } = resting("open");
  expect(reports).toEqual([REPORT]);
  const again = document.createElement("div");
  parts.row.after(again);
  setAnchor(again);
  flush();
  // The old watch's null, then the new watch's first report, also equal to the last one.
  expect(reports).toEqual([REPORT, null, REPORT]);
  expect(watches[1]).toBe(watches[0]);
  expect(watches[2]).not.toBe(watches[0]);
});

test("a card mounted before its host's box watches once the box mounts", () => {
  stubResizeObserver();
  const { reports, setBox, parts } = resting("open", true);
  expect(reports).toEqual([]);
  setBox(parts.box);
  flush();
  expect(reports).toEqual([REPORT]);
});

test("a first row without a min-height ends at its bottom; a margin above the next row is clear", async () => {
  stubResizeObserver();
  const { rest, reports, parts } = resting("resting");
  // Connect's card: from 100 with 12 px top padding, its 24 px title from 113, the line 12 px
  // under it by its own margin, the buttons' box centred on the card; the box's bottom at 190.
  parts.field.style.paddingTop = "12px";
  place(parts.field, 100, 190);
  place(parts.first, 113, 137);
  parts.row.style.marginTop = "12px";
  place(parts.row, 149, 169);
  place(parts.box, 100, 190);
  place(parts.notice, 0, 0);
  parts.notice.style.position = "absolute";
  Object.defineProperty(parts.action, "offsetParent", { value: parts.field });
  Object.defineProperty(parts.action, "offsetTop", { value: 27 });
  Object.defineProperty(parts.action, "offsetHeight", { value: 36 });
  await resized();
  // The cut 12 px under the title, at the line's top: the title (113 to 137) shows centred in
  // what shows (100 to 149), and the buttons' middle (145) rises to its (125).
  expect(reports.at(-1)).toEqual({ mayRest: true, shift: 190 - 149, band: 149 - 100, width: 0 });
  expect(rest.actionStyle()).toEqual({ "--chat-composer-send-shift": "-20px" });
});

test("the action moves only from a frame after a watch's first report", async () => {
  stubResizeObserver();
  const { rest, setState } = resting("off");
  expect(rest.actionClass()).toBe("");
  expect(rest.actionStyle()).toBeUndefined();

  // A card that mounts at rest takes its first report's place without a move: it moves two
  // frames on, once that report has painted.
  setState("resting");
  flush();
  expect(rest.actionStyle()).toEqual({ "--chat-composer-send-shift": "0px" });
  expect(rest.actionClass()).toBe("translate-y-[var(--chat-composer-send-shift,0px)]");
  await frame();
  flush();
  expect(rest.actionClass()).toBe("translate-y-[var(--chat-composer-send-shift,0px)]");
  await frame();
  flush();
  expect(rest.actionClass()).toContain("transition-[translate]");
  setState("open");
  flush();
  expect(rest.actionClass()).toContain("transition-[translate]");
  expect(rest.actionClass()).not.toContain("translate-y-");

  // Off ends the watch: the next one starts still again.
  setState("off");
  flush();
  expect(rest.actionClass()).toBe("");
  setState("resting");
  flush();
  await resized();
  expect(rest.actionClass()).not.toContain("transition-");
});

test("the width the card asks to rest at reaches the host, and a change reports again", () => {
  stubResizeObserver();
  const { reports, setWidth } = resting("resting");
  expect(reports).toEqual([REPORT]);
  // Ideas appear: the card asks to rest wide enough for them on one line.
  setWidth(619);
  flush();
  expect(reports.at(-1)).toEqual({ ...REPORT, width: 619 });
  setWidth(0);
  flush();
  expect(reports.at(-1)).toEqual(REPORT);
});
