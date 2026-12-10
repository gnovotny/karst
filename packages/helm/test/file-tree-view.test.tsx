// @vitest-environment jsdom
// The Files tree view over the store and a fake port: keys reach the tree model, modifier keys pass
// by, `aria-activedescendant` follows the cursor, a click moves the cursor and acts, the filter
// shows its hits, and the notes sit outside the tree (docs/specs/projection.md#structure-tab, R3).

import { render } from "@solidjs/web";
import { flush } from "solid-js";
import { afterEach, beforeAll, expect, test } from "vitest";

import { FileStore } from "../src/panel/file-store";
import { FileTreeView } from "../src/panel/file-tree-view";
import { FakeSource, settle } from "./files-fixture";

const FILES = { "src/a.ts": "a\n", "src/ui/b.tsx": "b\n", "top.css": "t\n" };

let dispose: (() => void) | undefined;
beforeAll(() => {
  // jsdom has no layout.
  Element.prototype.scrollIntoView = () => {};
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  document.body.replaceChildren();
});

async function mount(files: Record<string, string> = FILES) {
  const source = new FakeSource(files);
  const host = document.createElement("div");
  document.body.append(host);
  const picked: string[] = [];
  let store!: FileStore;
  dispose = render(() => {
    store = new FileStore(source);
    return (
      <FileTreeView
        files={store}
        inset={0}
        onPick={(path) => {
          picked.push(path);
          store.select(path);
        }}
      />
    );
  }, host);
  store.watch(true);
  await settle();
  const tree = (): HTMLElement => host.querySelector<HTMLElement>("[role='tree']")!;
  const rows = (): readonly string[] =>
    [...host.querySelectorAll<HTMLElement>("[role='treeitem']")].map(
      (row) => row.dataset.path ?? "",
    );
  const active = (): string | undefined => {
    const id = tree().getAttribute("aria-activedescendant");
    return id === null ? undefined : document.getElementById(id)?.dataset.path;
  };
  const press = (key: string, init: KeyboardEventInit = {}): KeyboardEvent => {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
    tree().dispatchEvent(event);
    flush();
    return event;
  };
  return { source, host, store, picked, tree, rows, active, press };
}

test("the tree is one Tab stop whose active descendant follows the cursor the keys move", async () => {
  const view = await mount();
  expect(view.tree().tabIndex).toBe(0);
  expect(view.host.querySelectorAll("[tabindex]")).toHaveLength(1);
  expect(view.tree().hasAttribute("aria-activedescendant")).toBe(false);

  // `src` starts open.
  expect(view.rows()).toEqual(["src", "src/ui", "src/a.ts", "top.css"]);
  view.press("ArrowDown");
  expect(view.active()).toBe("src");
  view.press("ArrowRight");
  expect(view.active()).toBe("src/ui");
  view.press("ArrowDown");
  expect(view.active()).toBe("src/a.ts");
  view.press("ArrowLeft");
  expect(view.active()).toBe("src");
  view.press("ArrowLeft");
  expect(view.rows()).toEqual(["src", "top.css"]);
  view.press("ArrowRight");
  expect(view.rows()).toEqual(["src", "src/ui", "src/a.ts", "top.css"]);
  view.press("End");
  view.press("Enter");
  await settle();
  expect(view.picked).toEqual(["top.css"]);
  expect(view.store.view()).toMatchObject({ kind: "ready", path: "top.css" });
});

test("a tree item's id stays the same while rows above it come and go", async () => {
  const view = await mount();
  view.press("End");
  const id = view.tree().getAttribute("aria-activedescendant");
  view.press("Home");
  view.press("Enter");
  view.press("End");
  expect(view.rows()).toEqual(["src", "top.css"]);
  expect(view.tree().getAttribute("aria-activedescendant")).toBe(id);
});

test("keys with Alt, Ctrl or Meta pass by", async () => {
  const view = await mount();
  view.press("ArrowDown");
  for (const init of [{ altKey: true }, { ctrlKey: true }, { metaKey: true }]) {
    const event = view.press("ArrowDown", init);
    expect(event.defaultPrevented).toBe(false);
  }
  expect(view.active()).toBe("src");
  expect(view.press("ArrowDown").defaultPrevented).toBe(true);
  expect(view.active()).toBe("src/ui");
});

test("a click moves the cursor and acts", async () => {
  const view = await mount();
  view.host.querySelector<HTMLElement>("[data-path='src/a.ts']")!.click();
  flush();
  await settle();
  expect(view.active()).toBe("src/a.ts");
  expect(view.picked).toEqual(["src/a.ts"]);
  expect(view.host.querySelector("[data-path='src/a.ts']")!.getAttribute("aria-selected")).toBe(
    "true",
  );

  view.host.querySelector<HTMLElement>("[data-path='src']")!.click();
  flush();
  expect(view.active()).toBe("src");
  expect(view.rows()).toEqual(["src", "top.css"]);
});

test("the filter shows its hits whole, and the tree returns once it clears", async () => {
  const view = await mount();
  view.store.setFilter("B");
  flush();
  expect(view.rows()).toEqual(["src/ui/b.tsx"]);

  view.store.setFilter("");
  flush();
  expect(view.rows()).toEqual(["src", "src/ui", "src/a.ts", "top.css"]);
});

test("the gone and empty notes sit outside the tree, which holds only its items", async () => {
  const view = await mount();
  view.store.select("top.css");
  await settle();
  view.source.set({ "src/a.ts": "a\n", "src/ui/b.tsx": "b\n" });
  await view.store.refresh();
  await settle();

  const gone = [...view.host.querySelectorAll("p")].find((note) =>
    note.textContent?.includes("top.css is no longer in the project."),
  );
  expect(gone).toBeDefined();
  expect(view.tree().contains(gone!)).toBe(false);
  for (const element of view.tree().querySelectorAll("*")) {
    expect(element.closest("[role='treeitem']")).not.toBeNull();
  }

  view.store.setFilter("nothing");
  flush();
  expect(view.host.querySelector("[role='tree']")).toBeNull();
  expect(view.host.textContent).toContain("No file matches.");
});

test("past the cap the note follows the tree", async () => {
  const files = Object.fromEntries(
    Array.from({ length: 5_001 }, (_, at) => [`d/f${String(at).padStart(4, "0")}.ts`, ""]),
  );
  const view = await mount(files);
  const note = [...view.host.querySelectorAll("p")].find(
    (element) => element.textContent === "Some files not shown",
  );
  expect(note).toBeDefined();
  expect(view.tree().contains(note!)).toBe(false);
});
