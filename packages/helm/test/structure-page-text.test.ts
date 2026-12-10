// @vitest-environment jsdom
// Typing over one element's text on the page (`structure-page-text.ts`): what fits, the ends, what
// the application hears, and the element left as Solid made it. Real typing is the browser test's.
import { afterEach, expect, test, vi } from "vitest";

import {
  startStructurePageTextV1,
  structurePageTextFitsV1,
  type StructurePageTextEndV1,
} from "../src/panel/structure-page-text";

const task = () => new Promise((resolve) => setTimeout(resolve, 5));
afterEach(() => document.body.replaceChildren());

function editing(html = "<h1>Your recipes</h1><p>Other</p>") {
  const main = document.body.appendChild(document.createElement("main"));
  main.innerHTML = html;
  const element = main.firstElementChild as HTMLElement;
  const node = element.firstChild;
  const ends: StructurePageTextEndV1[] = [];
  const edit = startStructurePageTextV1({
    element,
    text: element.textContent ?? "",
    end: (end) => ends.push(end),
  });
  /** As the browser types: the DOM, then `input`. */
  const type = (text: string): void => {
    element.replaceChildren(text);
    element.dispatchEvent(new InputEvent("input", { bubbles: true }));
  };
  const key = (key: string, init: KeyboardEventInit = {}): void => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init }),
    );
  };
  return { main, element, node, ends, edit, type, key };
}

test("only an element whose DOM is exactly the text fits", () => {
  const main = document.body.appendChild(document.createElement("main"));
  main.innerHTML =
    "<h1>One</h1><h2><b>One</b></h2><p></p><button></button><button>One</button><input><textarea>One</textarea>";
  const [h1, h2, p, empty, button, field, area] = [...main.children];
  expect([h1, h2, button, area].map((element) => structurePageTextFitsV1(element!, "One"))).toEqual(
    [true, false, true, false],
  );
  expect([p, empty, field, h1].map((element) => structurePageTextFitsV1(element!, ""))).toEqual([
    true,
    false,
    false,
    false,
  ]);
  expect(structurePageTextFitsV1(h1!, "Two")).toBe(false);
  h1!.remove();
  expect(structurePageTextFitsV1(h1!, "One")).toBe(false);
});

test("Enter commits with the element's own text node back; restore shows the saved text", () => {
  const before = document.body.appendChild(document.createElement("button"));
  before.focus();
  const { element, node, ends, type, key } = editing('<h1 style="color: red">Your recipes</h1>');
  expect(element.getAttribute("contenteditable")).toBe("plaintext-only");
  expect(document.activeElement).toBe(element);
  type("My recipes");
  key("Enter");
  expect(ends).toMatchObject([{ kind: "commit", text: "My recipes" }]);
  expect(element.firstChild).toBe(node);
  expect(element.outerHTML).toBe('<h1 style="color: red">My recipes</h1>');
  expect(document.activeElement).toBe(before);
  (ends[0] as Extract<StructurePageTextEndV1, { kind: "commit" }>).restore();
  expect(element.firstChild).toBe(node);
  expect(element.textContent).toBe("Your recipes");
});

test("Esc restores, unchanged and empty text commit nothing, and the input method's keys end nothing", () => {
  for (const [typed, name, kind] of [
    ["My recipes", "Escape", "cancelled"],
    ["Your recipes", "Enter", "unchanged"],
    ["  ", "Enter", "empty"],
  ] as const) {
    const { element, node, ends, type, key } = editing();
    type(typed);
    key("Enter", { isComposing: true });
    key("Escape", { isComposing: true });
    expect(ends).toEqual([]);
    key(name);
    expect(ends).toEqual([{ kind }]);
    expect(element.firstChild).toBe(node);
    expect(element.outerHTML).toBe("<h1>Your recipes</h1>");
  }
  const { element, ends, type, key } = editing("<p></p>");
  type("New");
  key("Enter");
  expect(element.textContent).toBe("New");
  (ends[0] as Extract<StructurePageTextEndV1, { kind: "commit" }>).restore();
  expect(element.childNodes).toHaveLength(0);
});

test("the application hears nothing of the typing, nor the press on it that ends it; a press on Helm is Helm's", () => {
  const heard = vi.fn();
  const types = ["keydown", "input", "click", "pointerdown", "pointerup", "focusin", "focusout"];
  for (const type of types) document.addEventListener(type, heard);
  try {
    const { main, element, ends, type, key } = editing();
    key("a");
    type("My recipes");
    const press = (at: Element): void => {
      for (const name of ["pointerdown", "pointerup"])
        at.dispatchEvent(new PointerEvent(name, { bubbles: true, cancelable: true }));
      at.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
    };
    press(element);
    expect(ends).toEqual([]);
    press(main.querySelector("p")!);
    expect(ends).toMatchObject([{ kind: "commit", text: "My recipes" }]);
    expect(heard).not.toHaveBeenCalled();
    press(main.querySelector("p")!);
    expect(heard).toHaveBeenCalledTimes(3);
    heard.mockClear();
    const helm = document.body.appendChild(document.createElement("aside"));
    helm.setAttribute("data-helm", "");
    const second = editing();
    second.type("Two");
    press(helm);
    expect(second.ends).toMatchObject([{ kind: "commit", text: "Two" }]);
    expect(heard).toHaveBeenCalledTimes(3);
  } finally {
    for (const type of types) document.removeEventListener(type, heard);
  }
});

test("what ends the typing takes its own events and no later ones", () => {
  const heard: string[] = [];
  const types = ["keyup", "click", "contextmenu", "auxclick"];
  const hear = (event: Event): void => void heard.push(event.type);
  for (const type of types) document.addEventListener(type, hear);
  const mouse = (at: Element, type: string, init: MouseEventInit = {}): void => {
    const press = type.startsWith("pointer") ? PointerEvent : MouseEvent;
    at.dispatchEvent(new press(type, { bubbles: true, cancelable: true, detail: 1, ...init }));
  };
  const keyup = (at: Element, key: string): void => {
    at.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true }));
  };
  try {
    // The ending key's release is the edit's; the next one is the application's.
    const first = editing();
    first.key("Escape");
    keyup(document.body, "Escape");
    expect(heard).toEqual([]);
    keyup(document.body, "Escape");
    expect(heard.splice(0)).toEqual(["keyup"]);
    // A press inside is over once released: the application's own click works while typing.
    const second = editing();
    const other = second.main.querySelector<HTMLElement>("p")!;
    for (const type of ["pointerdown", "pointerup", "click"]) mouse(second.element, type);
    other.click();
    expect(heard.splice(0)).toEqual(["click"]);
    // A right press on the page ends it, menu and all; a keyboard click afterwards works.
    mouse(other, "pointerdown", { button: 2 });
    mouse(other, "contextmenu", { button: 2 });
    mouse(other, "pointerup", { button: 2 });
    mouse(other, "auxclick", { button: 2 });
    expect(heard).toEqual([]);
    expect(second.ends).toEqual([{ kind: "unchanged" }]);
    other.click();
    mouse(other, "click");
    expect(heard.splice(0)).toEqual(["click", "click"]);
    // A press that brings no click (a scrollbar's) takes no keyboard click.
    const third = editing();
    mouse(document.documentElement, "pointerdown");
    third.main.querySelector<HTMLElement>("p")!.click();
    expect(heard).toEqual(["click"]);
  } finally {
    for (const type of types) document.removeEventListener(type, hear);
  }
});

test("a held ending key repeats to nobody, and a tap that ends the typing is heard by nobody", () => {
  const heard: string[] = [];
  const types = ["keydown", "keyup", "touchstart", "touchend"];
  const hear = (event: Event): void => void heard.push(event.type);
  for (const type of types) document.addEventListener(type, hear);
  try {
    const held = editing();
    held.key("Enter");
    const down = (key: string, repeat: boolean): KeyboardEvent => {
      const event = new KeyboardEvent("keydown", { key, repeat, bubbles: true, cancelable: true });
      document.body.dispatchEvent(event);
      return event;
    };
    expect([down("Enter", true), down("Enter", true)].map((e) => e.defaultPrevented)).toEqual([
      true,
      true,
    ]);
    document.body.dispatchEvent(new KeyboardEvent("keyup", { key: "Enter", bubbles: true }));
    expect(heard).toEqual([]);
    expect(down("Enter", false).defaultPrevented).toBe(false);
    expect(heard.splice(0)).toEqual(["keydown"]);
    const tapped = editing();
    const other = tapped.main.querySelector("p")!;
    for (const type of ["pointerdown", "touchstart", "pointerup", "touchend"])
      other.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
    expect(heard).toEqual([]);
    for (const type of ["pointerdown", "touchstart", "touchend"])
      other.dispatchEvent(new Event(type, { bubbles: true, cancelable: true }));
    expect(heard).toEqual(["touchstart", "touchend"]);
  } finally {
    for (const type of types) document.removeEventListener(type, hear);
  }
});

test("a paste is its lines joined, without the line breaks around them", () => {
  const { element } = editing();
  const inserted = vi.fn(() => true);
  document.execCommand = inserted as never;
  for (const text of ["One line\n", "\r\nA\n  B"]) {
    const paste = new Event("paste", { bubbles: true, cancelable: true });
    Object.assign(paste, { clipboardData: { getData: () => text } });
    element.dispatchEvent(paste);
  }
  expect(inserted.mock.calls).toEqual([
    ["insertText", false, "One line"],
    ["insertText", false, "A B"],
  ]);
});

test("the page adding to the element keeps its addition and drops the typed text", async () => {
  for (const replaced of [false, true]) {
    const { element, node, ends, type } = editing();
    if (replaced) type("My recipes");
    else {
      node!.nodeValue = "My recipes";
      element.dispatchEvent(new InputEvent("input", { bubbles: true }));
    }
    element.append(document.createElement("b"));
    element.lastElementChild!.textContent = "+app";
    await task();
    expect(ends).toEqual([{ kind: "lost", why: "changed", typed: true }]);
    expect(element.innerHTML).toBe("Your recipes<b>+app</b>");
    expect(element.firstChild).toBe(node);
  }
});

test("an element the page takes away or changes ends it; the page's other changes do not", async () => {
  const removed = editing();
  removed.type("My recipes");
  removed.main.querySelector("p")!.textContent = "Changed";
  await task();
  expect(removed.ends).toEqual([]);
  removed.element.remove();
  await task();
  expect(removed.ends).toEqual([{ kind: "lost", why: "removed", typed: true }]);
  const changed = editing();
  changed.type("My recipes");
  changed.element.replaceChildren("From the page");
  await task();
  expect(changed.ends).toEqual([{ kind: "lost", why: "changed", typed: true }]);
  expect(changed.element.outerHTML).toBe("<h1>From the page</h1>");
});
