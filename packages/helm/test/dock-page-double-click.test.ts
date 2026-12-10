// @vitest-environment jsdom
// A double click on an empty spot of the application's page minimizes the dock
// (`dockPageDoubleClickMinimizes`, `DOCK_PAGE_CONTROL`, `dock-model.ts`).
import { afterEach, expect, test } from "vitest";

import {
  DOCK_APP_MOUNT,
  DOCK_PAGE_CONTROL,
  dockPageDoubleClickMinimizes,
  selectionUnderPointer,
} from "../src/panel/dock-model";

afterEach(() => document.body.replaceChildren());

const ON_PAGE = {
  state: "collapsed",
  floating: false,
  onApplication: true,
  onControl: false,
  selectedHere: false,
} as const;

test("an empty spot of the page minimizes an expanded or collapsed dock", () => {
  expect(dockPageDoubleClickMinimizes(ON_PAGE)).toBe(true);
  expect(dockPageDoubleClickMinimizes({ ...ON_PAGE, state: "expanded" })).toBe(true);
});

test("nothing happens on Helm or an overlay, on a control, on text it selected, or to a minimized or floating dock", () => {
  expect(dockPageDoubleClickMinimizes({ ...ON_PAGE, onApplication: false })).toBe(false);
  expect(dockPageDoubleClickMinimizes({ ...ON_PAGE, onControl: true })).toBe(false);
  expect(dockPageDoubleClickMinimizes({ ...ON_PAGE, selectedHere: true })).toBe(false);
  expect(dockPageDoubleClickMinimizes({ ...ON_PAGE, state: "minimized" })).toBe(false);
  expect(dockPageDoubleClickMinimizes({ ...ON_PAGE, floating: true })).toBe(false);
});

test("the page's controls and fields count as controls; plain content does not", () => {
  document.body.innerHTML = `
    <div data-project-application>
      <main id="empty"><p id="text">Plants</p>
        <button><span id="in-button">Add</span></button>
        <a href="/x" id="link">Open</a>
        <div role="button" id="role-button">Pick</div>
        <div contenteditable id="editable">Note</div>
        <div contenteditable="false" id="not-editable">Fixed</div>
        <label><input id="field"></label>
      </main>
    </div>
    <aside data-helm-dock id="dock"></aside>`;
  const control = (id: string) => document.getElementById(id)!.closest(DOCK_PAGE_CONTROL) !== null;
  expect(["in-button", "link", "role-button", "editable", "field"].map(control)).toEqual([
    true,
    true,
    true,
    true,
    true,
  ]);
  expect(["empty", "text", "not-editable"].map(control)).toEqual([false, false, false]);
  const onApplication = (id: string) =>
    document.getElementById(id)!.closest(DOCK_APP_MOUNT) !== null;
  expect([onApplication("text"), onApplication("dock")]).toEqual([true, false]);
});

test("selected text counts only under the pointer: a blank spot's stray word does not", () => {
  const box = { left: 70, right: 90, top: 370, bottom: 400 };
  const selected = (isCollapsed: boolean) =>
    ({
      isCollapsed,
      rangeCount: 1,
      getRangeAt: () => ({ getClientRects: () => [box] }),
    }) as unknown as Selection;
  expect(selectionUnderPointer(selected(false), 80, 385)).toBe(true);
  expect(selectionUnderPointer(selected(false), 30, 400)).toBe(false);
  expect(selectionUnderPointer(selected(true), 80, 385)).toBe(false);
  expect(selectionUnderPointer(null, 80, 385)).toBe(false);
});
