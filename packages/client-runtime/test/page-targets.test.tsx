// @vitest-environment jsdom
// The target walk of an observation (`page-targets.ts`): which elements are targets, what is left
// out, the visually hidden choice rule and what each row says. jsdom has no layout, so the cases
// that depend on a box stub `getBoundingClientRect` with the boxes measured in Chrome; the markup
// of the catalog cases is the catalog's own.
import type { ObservationResolutionV1, PageTargetCaptureV1 } from "@karst/atlas";
import { render, type JSX } from "@solidjs/web";
import { createSignal, flush, Show } from "solid-js";
import { afterEach, describe, expect, test, vi } from "vitest";

import { Checkbox } from "../../catalog/src/solid/ui/checkbox";
import { Dialog, DialogContent, DialogTitle } from "../../catalog/src/solid/ui/dialog";
import {
  Select,
  SelectContent,
  SelectHiddenSelect,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../catalog/src/solid/ui/select";
import {
  collectPageTargetsV1,
  findPageTargetsV1,
  pageTargetBox,
  pageTargetName,
} from "../src/page-targets";

const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const dispose of cleanup.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

/** `view` rendered in an application mount inside its host element; returns the mount. */
function application(view: () => JSX.Element): HTMLElement {
  const host = document.createElement("div");
  host.setAttribute("data-app-host", "");
  const root = document.createElement("div");
  root.setAttribute("data-project-application", "");
  host.append(root);
  document.body.append(host);
  cleanup.push(render(view, root));
  flush();
  return root;
}

const UNAVAILABLE: ObservationResolutionV1 = { kind: "unavailable", reason: "unregistered-node" };
const walk = (root: Element) => collectPageTargetsV1({ root, resolve: () => UNAVAILABLE });
/** Each target's name read again for its element alone is the walk's name (a step compares them). */
function namedAlike(root: Element): void {
  const { targets, handles } = walk(root);
  for (const { t, name } of targets) expect(pageTargetName(handles.get(t)!), name).toBe(name ?? "");
}
/** The rows without the join, which the join cases cover. */
const rows = (root: Element): Omit<PageTargetCaptureV1, "resolution">[] =>
  walk(root).targets.map(({ resolution, ...row }) => {
    expect(resolution).toBe(UNAVAILABLE);
    return row;
  });

/** A box at (`left`, `top`), `width` by `height`; the default is a visible box in the viewport. */
function box(left = 0, top = 0, width = 100, height = 20): DOMRect {
  return {
    x: left,
    y: top,
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
    toJSON: () => ({}),
  };
}
/** Lays the document out: every element gets `boxOf`'s box, or the default visible one. */
function layout(boxOf: (element: Element) => DOMRect | undefined = () => undefined): void {
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    return boxOf(this) ?? box();
  });
}
/** The spike's checkbox: the native input is a clipped 1x1 box, everything else is visible. */
const CLIPPED = (element: Element) =>
  element.matches("input[type=checkbox], input[type=radio]") ? box(0, 0, 1, 1) : undefined;

describe("what is a target", () => {
  test("native controls, and not their inert look-alikes", () => {
    layout();
    const root = application(() => (
      <form>
        <button type="button">Save</button>
        <a href="/tasks?status=done#top">Done tasks</a>
        <a>No link</a>
        <input name="title" />
        <input type="hidden" name="token" value="t" />
        <textarea name="notes" />
        <select name="status">
          <option value="todo">To do</option>
        </select>
        <details>
          <summary>More</summary>
          <button type="button">Inside closed details</button>
        </details>
        <label for="agree">I agree</label>
        <input id="agree" type="checkbox" />
        <label>Not a label of anything</label>
        <p>Text</p>
      </form>
    ));
    expect(rows(root).map((row) => [row.role, row.name])).toEqual([
      ["button", "Save"],
      ["link", "Done tasks"],
      ["textbox", undefined],
      ["textbox", undefined],
      ["combobox", undefined],
      ["button", "More"],
      ["checkbox", "I agree"],
    ]);
  });

  test("a label is a target only when its control is not: beside its control it names it", () => {
    layout();
    const root = application(() => (
      <>
        <label for="shown">Email me</label>
        <input id="shown" type="checkbox" />
        <label>
          Wrapped <input type="radio" name="plan" />
        </label>
        {/* A control the page hides and styles its label in place of. */}
        <input id="styled" type="checkbox" style={{ display: "none" }} />
        <label for="styled">Dark mode</label>
      </>
    ));
    expect(rows(root).map((row) => [row.role, row.name])).toEqual([
      ["checkbox", "Email me"],
      ["radio", "Wrapped"],
      ["label", "Dark mode"],
    ]);
  });

  test("an ARIA widget role is a target; a container or presentational role is not", () => {
    layout();
    const root = application(() => (
      <div role="menu">
        <div role="menuitem">Edit</div>
        <div role="menuitemcheckbox" aria-checked="true">
          Pinned
        </div>
        <div role="presentation">Divider</div>
        <ul role="listbox">
          <li role="option" aria-selected="true">
            High
          </li>
        </ul>
        <button role="tab" aria-selected="false">
          Board
        </button>
      </div>
    ));
    expect(rows(root)).toEqual([
      { t: 1, role: "menuitem", name: "Edit", inViewport: true },
      { t: 2, role: "menuitemcheckbox", name: "Pinned", checked: true, inViewport: true },
      { t: 3, role: "option", name: "High", selected: true, inViewport: true },
      { t: 4, role: "tab", name: "Board", inViewport: true },
    ]);
  });

  test("editable content is a field with its text as the value", () => {
    layout();
    const root = application(() => (
      <>
        <div contenteditable aria-label="Comment">
          Looks <b>good</b>
        </div>
        <div contenteditable="false">Read only</div>
      </>
    ));
    expect(rows(root)).toEqual([
      { t: 1, role: "textbox", name: "Comment", value: "Looks good", inViewport: true },
    ]);
  });

  test("a Solid delegated onClick makes an element a target; another handler does not", () => {
    layout();
    const root = application(() => (
      <>
        <div onClick={() => {}}>Open task</div>
        <span onPointerDown={() => {}}>Pointer down only</span>
        <div onKeyDown={() => {}}>Keys only</div>
        <form onInput={() => {}}>
          <span>Catches bubbled input</span>
        </form>
        <div ref={(element) => element.addEventListener("click", () => {})}>
          Native listener, which nothing can read off the element
        </div>
      </>
    ));
    expect(rows(root).map((row) => [row.role, row.name])).toEqual([["clickable", "Open task"]]);
  });

  test("what holds controls is no target by its onClick: a dialog body that stops the click, a menu, a listbox", () => {
    layout();
    const root = application(() => (
      <div onClick={() => {}} aria-label="Close the dialog">
        <div role="dialog" onClick={(event) => event.stopPropagation()}>
          <h2>Rename the task</h2>
          <button>Save</button>
          <ul role="listbox" onClick={() => {}}>
            <li role="option" onClick={() => {}}>
              High
            </li>
          </ul>
          <div role="menu" onClick={() => {}}>
            <div role="menuitem">Archive</div>
          </div>
        </div>
      </div>
    ));
    expect(rows(root).map((row) => [row.role, row.name])).toEqual([
      // A hand-written backdrop closes on a click: a user acts on it.
      ["clickable", "Close the dialog"],
      ["button", "Save"],
      ["option", "High"],
      ["menuitem", "Archive"],
    ]);
  });

  test("100 row checkboxes are 100 targets, numbered in document order", () => {
    layout();
    const root = application(() => (
      <table>
        <tbody>
          {Array.from({ length: 100 }, (_, index) => (
            <tr>
              <td>
                <input type="checkbox" aria-label={`Select row ${index + 1}`} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    ));
    const { targets, handles } = walk(root);
    expect(targets).toHaveLength(100);
    expect(targets.map((row) => row.t)).toEqual(
      Array.from({ length: 100 }, (_, index) => index + 1),
    );
    expect(targets[41]).toMatchObject({ t: 42, role: "checkbox", name: "Select row 42" });
    const inputs = [...root.querySelectorAll("input")];
    expect(handles.size).toBe(100);
    expect(inputs.every((input, index) => handles.get(index + 1) === input)).toBe(true);
  });
});

describe("what is left out", () => {
  test("a chat mounted in the app, Helm's overlays and hidden subtrees", () => {
    layout();
    const root = application(() => (
      <>
        <button>App button</button>
        <div data-chat="">
          <textarea placeholder="Message the agent" />
          <button>Send</button>
        </div>
        <div hidden>
          <button>Hidden by attribute</button>
        </div>
        <div style={{ display: "none" }}>
          <button>Not displayed</button>
        </div>
        <div style={{ visibility: "hidden" }}>
          <button>Not visible</button>
        </div>
      </>
    ));
    const overlay = document.createElement("div");
    overlay.setAttribute("data-helm-overlay", "");
    overlay.innerHTML = "<button>Helm menu item</button>";
    document.body.append(overlay);
    expect(rows(root).map((row) => row.name)).toEqual(["App button"]);
  });

  test("a catalog select is its trigger: the native select and helper input under aria-hidden are skipped", () => {
    layout();
    const root = application(() => (
      <Select
        name="status"
        options={["Todo", "Done"]}
        defaultValue="Todo"
        itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue}</SelectItem>}
      >
        <SelectHiddenSelect />
        <SelectTrigger aria-label="Status">
          <SelectValue<string>>{(state) => state.selectedOption()}</SelectValue>
        </SelectTrigger>
        <SelectContent />
      </Select>
    ));
    // The markup the rule is about: both native controls are rendered, under one aria-hidden parent.
    const native = root.querySelector("select")!;
    expect(native.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(root.querySelector('[aria-hidden="true"] input')).not.toBeNull();
    const { targets, handles } = walk(root);
    expect(targets).toHaveLength(1);
    // Kobalte names the trigger by itself and its value: the trigger's own part is its aria-label.
    expect(targets[0]).toMatchObject({
      t: 1,
      role: "button",
      name: "Status Todo",
      expanded: false,
    });
    expect(handles.get(1)).toBe(root.querySelector("button"));
  });

  test("the page behind a modal catalog dialog has no targets; the dialog's are the topmost layer", async () => {
    layout();
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const root = application(() => (
      <>
        <button>Behind the dialog</button>
        <Dialog open>
          <DialogContent>
            <DialogTitle>New task</DialogTitle>
            <input aria-label="Title" />
          </DialogContent>
        </Dialog>
      </>
    ));
    await vi.waitFor(() => expect(root.closest('[aria-hidden="true"]')).not.toBeNull());
    // The overlay carries Kobalte's `pointerdown` handler and the content has `role="dialog"`:
    // neither is a row, which would be named with the whole dialog's text.
    const dialog = document.querySelector("[role=dialog]")!;
    const pressed = [...document.body.querySelectorAll("*")].filter((element) =>
      Boolean((element as unknown as { _$$pointerdown?: unknown })._$$pointerdown),
    );
    expect(pressed.some((element) => element.contains(dialog))).toBe(true);
    expect(rows(root)).toEqual([
      { t: 1, role: "textbox", name: "Title", inViewport: true, top: true },
      { t: 2, role: "button", name: "Dismiss", inViewport: true, top: true },
    ]);
  });
});

describe("a visually hidden checkbox or radio", () => {
  test("a catalog checkbox is one target, its input, judged on its parent's box", () => {
    const root = application(() => <Checkbox aria-label="Select row 1" defaultChecked />);
    const input = root.querySelector("input")!;
    const parent = input.parentElement!;
    // The component's own press handlers, which would each be a target without the rule.
    const pressed = [...root.querySelectorAll("*")].filter(
      (element) =>
        "_$$click" in element && (element as unknown as { _$$click: unknown })._$$click != null,
    );
    expect(pressed.length).toBeGreaterThan(0);
    expect(pressed).not.toContain(input);

    layout(CLIPPED);
    expect(pageTargetBox(input)).toBe(parent);
    expect(rows(root)).toEqual([
      { t: 1, role: "checkbox", name: "Select row 1", checked: true, inViewport: true },
    ]);
    expect(walk(root).handles.get(1)).toBe(input);

    // The input's own 1x1 box is on screen; its parent's box, the one a user sees, is scrolled away.
    vi.restoreAllMocks();
    layout((element) => CLIPPED(element) ?? (element === parent ? box(0, 5000) : undefined));
    expect(rows(root)).toEqual([{ t: 1, role: "checkbox", name: "Select row 1", checked: true }]);
  });

  test("a visible checkbox keeps its own box, and a clickable parent stays a target", () => {
    layout((element) => (element.localName === "input" ? box(0, 0, 16, 16) : undefined));
    const root = application(() => (
      <div onClick={() => {}}>
        <input type="checkbox" aria-label="Done" /> Write the report
      </div>
    ));
    expect(pageTargetBox(root.querySelector("input")!)).toBe(root.querySelector("input"));
    expect(rows(root).map((row) => [row.role, row.name])).toEqual([
      ["clickable", "Write the report"],
      ["checkbox", "Done"],
    ]);
  });
});

describe("a row's name", () => {
  test("comes from aria-labelledby, aria-label, a label, text, a placeholder, then title", () => {
    layout();
    const root = application(() => (
      <>
        <span id="field">Assignee</span>
        <span id="chosen">Ada</span>
        <button aria-labelledby="field chosen" aria-label="ignored">
          ignored
        </button>
        <button id="self" aria-labelledby="field self inner">
          Grace <span id="inner">Hopper</span>
        </button>
        {/* A catalog select in a form field: its label, itself under the same word, its value. */}
        <span id="status-label">Status</span>
        <button id="status" aria-label="Status" aria-labelledby="status-label status status-value">
          <span id="status-value">Select...</span>
        </button>
        <button aria-label="Delete task">
          <svg />
        </button>
        <label>
          Title <input placeholder="ignored" />
        </label>
        <label for="due">Due</label>
        <input id="due" type="date" />
        <button>
          {"  Save  "}
          <span>changes</span>
        </button>
        <input placeholder="Search tasks" />
        <input type="submit" value="Create" />
        <button title="More actions" />
        <button />
      </>
    ));
    expect(rows(root).map((row) => [row.role, row.name])).toEqual([
      ["button", "Assignee Ada"],
      ["button", "Assignee Grace Hopper"],
      ["button", "Status Select..."],
      ["button", "Delete task"],
      ["textbox", "Title"],
      ["textbox", "Due"],
      ["button", "Save changes"],
      ["textbox", "Search tasks"],
      ["button", "Create"],
      ["button", "More actions"],
      ["button", undefined],
    ]);
    namedAlike(root);
  });

  test("leaves out what the capture leaves out, and a field's options", () => {
    layout();
    const root = application(() => (
      <>
        <div onClick={() => {}}>
          Open task <span hidden>internal id</span>
          <div data-chat="">The agent's words</div>
        </div>
        <label>
          Status
          <select>
            <option>To do</option>
            <option>Done</option>
          </select>
        </label>
      </>
    ));
    expect(rows(root).map((row) => [row.role, row.name])).toEqual([
      ["clickable", "Open task"],
      ["combobox", "Status"],
    ]);
    namedAlike(root);
  });

  test("is cut at 200 characters, and the cut is counted", () => {
    layout();
    const root = application(() => <button>{"word ".repeat(100)}</button>);
    const { targets, textCuts } = walk(root);
    expect(targets[0]!.name).toHaveLength(200);
    expect(textCuts).toBe(1);
    namedAlike(root);
  });
});

describe("a row's state and value", () => {
  test("disabled, checked, expanded, link address and input type, written only when they hold", () => {
    layout();
    const root = application(() => (
      <>
        <fieldset disabled>
          <button>Off</button>
        </fieldset>
        <div role="button" aria-disabled="true">
          Soft off
        </div>
        <input type="checkbox" aria-label="Plain" />
        <input type="checkbox" aria-label="Checked" checked />
        <input
          type="checkbox"
          aria-label="Mixed"
          ref={(element) => {
            element.indeterminate = true;
          }}
        />
        <input type="radio" aria-label="Radio" checked />
        <button aria-expanded="false">Menu</button>
        <button aria-expanded="true">Open menu</button>
        <details open>
          <summary>Details</summary>
        </details>
        <a href="/tasks/7?tab=notes#latest">Task 7</a>
        <input type="email" aria-label="Email" />
      </>
    ));
    expect(rows(root)).toEqual([
      { t: 1, role: "button", name: "Off", disabled: true, inViewport: true },
      { t: 2, role: "button", name: "Soft off", disabled: true, inViewport: true },
      { t: 3, role: "checkbox", name: "Plain", inViewport: true },
      { t: 4, role: "checkbox", name: "Checked", checked: true, inViewport: true },
      { t: 5, role: "checkbox", name: "Mixed", checked: "mixed", inViewport: true },
      { t: 6, role: "radio", name: "Radio", checked: true, inViewport: true },
      { t: 7, role: "button", name: "Menu", expanded: false, inViewport: true },
      { t: 8, role: "button", name: "Open menu", expanded: true, inViewport: true },
      { t: 9, role: "button", name: "Details", expanded: true, inViewport: true },
      { t: 10, role: "link", name: "Task 7", href: "/tasks/7?tab=notes#latest", inViewport: true },
      { t: 11, role: "textbox", name: "Email", type: "email", inViewport: true },
    ]);
  });

  test("a field carries its current value; an empty one carries none", () => {
    layout();
    const root = application(() => (
      <>
        <input aria-label="Title" value="Write the report" />
        <input aria-label="Empty" />
        <textarea
          aria-label="Notes"
          ref={(element) => {
            element.value = "line one\nline two";
          }}
        />
        <select aria-label="Status">
          <option value="todo">To do</option>
          <option value="done" selected>
            Done
          </option>
        </select>
        <select aria-label="Tags" multiple>
          <option selected>Home</option>
          <option>Work</option>
          <option selected>Urgent</option>
        </select>
        <input type="checkbox" aria-label="Flag" value="yes" />
      </>
    ));
    expect(rows(root).map(({ name, role, value }) => ({ name, role, value }))).toEqual([
      { name: "Title", role: "textbox", value: "Write the report" },
      { name: "Empty", role: "textbox", value: undefined },
      { name: "Notes", role: "textbox", value: "line one\nline two" },
      { name: "Status", role: "combobox", value: "Done" },
      { name: "Tags", role: "listbox", value: "Home, Urgent" },
      { name: "Flag", role: "checkbox", value: undefined },
    ]);
  });

  test("a long value is cut at 200 characters, and the cut is counted", () => {
    layout();
    const root = application(() => <textarea aria-label="Notes" value={"x".repeat(450)} />);
    const { targets, textCuts } = walk(root);
    expect(targets[0]!.value).toBe("x".repeat(200));
    expect(textCuts).toBe(1);
  });

  test("a secret-like field reports only that it is filled", () => {
    layout();
    const root = application(() => (
      <>
        <input type="password" aria-label="Password" value="hunter2" />
        <input type="password" aria-label="Empty password" />
        <input aria-label="Card number" autocomplete="cc-number" value="4111111111111111" />
        <input aria-label="Code" autocomplete="section-pay One-Time-Code" value="123456" />
        <input aria-label="Shown password" autocomplete="current-password" value="hunter2" />
        <input aria-label="Name on card" autocomplete="cc-name" value="Ada Lovelace" />
      </>
    ));
    const found = rows(root);
    expect(found.map(({ name, type, value, filled }) => ({ name, type, value, filled }))).toEqual([
      { name: "Password", type: "password", value: undefined, filled: true },
      { name: "Empty password", type: "password", value: undefined, filled: undefined },
      { name: "Card number", type: undefined, value: undefined, filled: true },
      { name: "Code", type: undefined, value: undefined, filled: true },
      { name: "Shown password", type: undefined, value: undefined, filled: true },
      { name: "Name on card", type: undefined, value: "Ada Lovelace", filled: undefined },
    ]);
    expect(JSON.stringify(found)).not.toMatch(/hunter2|4111|123456/u);
  });
});

describe("a row's place", () => {
  test("in viewport is judged on the target's box", () => {
    layout((element) =>
      element.id === "below"
        ? box(0, window.innerHeight + 10)
        : element.id === "collapsed"
          ? box(0, 0, 0, 0)
          : undefined,
    );
    const root = application(() => (
      <>
        <button id="shown">Shown</button>
        <button id="below">Below the fold</button>
        <button id="collapsed">No box</button>
      </>
    ));
    expect(rows(root)).toEqual([
      { t: 1, role: "button", name: "Shown", inViewport: true },
      { t: 2, role: "button", name: "Below the fold" },
      { t: 3, role: "button", name: "No box" },
    ]);
  });

  test("the topmost layer is the last body-level portal content that holds targets", () => {
    layout();
    const root = application(() => <button>Page</button>);
    expect(rows(root)).toEqual([{ t: 1, role: "button", name: "Page", inViewport: true }]);
    const portal = (html: string) => {
      const layer = document.createElement("div");
      layer.innerHTML = html;
      document.body.append(layer);
    };
    portal('<div role="dialog"><button>In the dialog</button></div>');
    portal('<div role="menu"><div role="menuitem">In its menu</div></div>');
    portal('<div role="status">Saved</div>');
    expect(rows(root).map(({ name, top }) => ({ name, top }))).toEqual([
      { name: "Page", top: undefined },
      { name: "In the dialog", top: undefined },
      { name: "In its menu", top: true },
    ]);
  });
});

describe("a target found by name", () => {
  const find = (root: Element, name: string, role?: string) =>
    findPageTargetsV1(root, role === undefined ? { name } : { name, role }).map(
      ({ element, ...facts }) => ({ id: element.id, ...facts }),
    );

  test("answers every target of that exact name in page order, with its role and layer", () => {
    layout();
    const root = application(() => (
      <>
        <button id="save-1">Save</button>
        <a id="save-link" href="/save">
          Save
        </a>
        <button id="cancel">Cancel</button>
        <label for="title">Title</label>
        <input id="title" />
      </>
    ));
    expect(find(root, "Cancel")).toEqual([
      { id: "cancel", role: "button", name: "Cancel", top: false },
    ]);
    // A field named by its label, as the observation names it.
    expect(find(root, "Title")).toEqual([
      { id: "title", role: "textbox", name: "Title", top: false },
    ]);
    expect(find(root, "Save").map(({ id, role }) => [id, role])).toEqual([
      ["save-1", "button"],
      ["save-link", "link"],
    ]);
    expect(find(root, "Delete")).toEqual([]);
    // Role narrows two of the same name to one.
    expect(find(root, "Save", "link").map(({ id }) => id)).toEqual(["save-link"]);
    expect(find(root, "Save", "checkbox")).toEqual([]);
  });

  test("matches exactly: no case folding, trimming or substring", () => {
    layout();
    const root = application(() => <button id="add">Add plant</button>);
    for (const name of ["add plant", "Add Plant", " Add plant", "Add plant ", "Add", "plant"])
      expect(find(root, name), name).toEqual([]);
    expect(find(root, "Add plant").map(({ id }) => id)).toEqual(["add"]);
  });

  test("an empty name finds nothing, though unnamed targets exist", () => {
    layout();
    const root = application(() => (
      <>
        <button />
        <input />
      </>
    ));
    expect(walk(root).targets).toHaveLength(2);
    expect(find(root, "")).toEqual([]);
  });

  test("finds every named row of an observation as the observation lists it", () => {
    layout(CLIPPED);
    const root = application(() => (
      <>
        <button>Save</button>
        <label for="title">Title</label>
        <input id="title" value="Fern" />
        <Select
          name="status"
          options={["Todo", "Done"]}
          defaultValue="Todo"
          itemComponent={(item) => <SelectItem item={item.item}>{item.item.rawValue}</SelectItem>}
        >
          <SelectHiddenSelect />
          <SelectTrigger aria-label="Status">
            <SelectValue<string>>{(state) => state.selectedOption()}</SelectValue>
          </SelectTrigger>
          <SelectContent />
        </Select>
        <input type="password" aria-label="Password" value="hunter2" />
        <input id="styled" type="checkbox" style={{ display: "none" }} />
        <label for="styled">Dark mode</label>
        <Checkbox aria-label="Water daily" />
        <div onClick={() => {}}>Open plant</div>
        <button>{"word ".repeat(100)}</button>
      </>
    ));
    const layer = document.body.appendChild(document.createElement("div"));
    layer.innerHTML = `<div role="menu"><div role="menuitem">Rename</div></div>`;
    const { targets, handles } = walk(root);
    const named = targets.filter((row) => row.name !== undefined);
    expect(named.map((row) => row.role)).toEqual([
      "button",
      "textbox",
      "button",
      "textbox",
      "label",
      "checkbox",
      "clickable",
      "button",
      "menuitem",
    ]);
    for (const row of named) {
      const match = findPageTargetsV1(root, { name: row.name! }).find(
        ({ element }) => element === handles.get(row.t),
      );
      expect(match, row.name).toEqual({
        element: handles.get(row.t),
        role: row.role,
        name: row.name,
        top: row.top === true,
      });
    }
    expect(named.at(-1)!.top).toBe(true);
  });

  test("matches the name an observation renders, cut alike", () => {
    layout();
    const root = application(() => <button id="long">{"word ".repeat(100)}</button>);
    const [row] = walk(root).targets;
    expect(row!.name).toHaveLength(200);
    expect(find(root, row!.name!).map(({ id }) => id)).toEqual(["long"]);
    expect(find(root, "word ".repeat(100).trim())).toEqual([]);
  });

  test("finds a target no observation listed: a field a step's click rendered", () => {
    layout();
    const [open, setOpen] = createSignal(false);
    const root = application(() => (
      <>
        <button id="add" onClick={() => setOpen(true)}>
          Add plant
        </button>
        <Show when={open()}>
          <input id="plant-name" aria-label="Plant name" />
        </Show>
      </>
    ));
    const before = walk(root);
    expect(before.targets.map((row) => row.name)).toEqual(["Add plant"]);
    expect(find(root, "Plant name")).toEqual([]);

    (document.getElementById("add") as HTMLButtonElement).click();
    flush();

    const found = findPageTargetsV1(root, { name: "Plant name" });
    expect(found.map(({ element }) => element)).toEqual([document.getElementById("plant-name")]);
    expect([...before.handles.values()]).not.toContain(found[0]!.element);
  });

  test("under the walk's rules: hidden, excluded and behind a modal match nothing", async () => {
    layout();
    vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const root = application(() => (
      <>
        <button>Behind the dialog</button>
        <div hidden>
          <button>Hidden</button>
        </div>
        <div data-chat="">
          <button>Send</button>
        </div>
        <Dialog open>
          <DialogContent>
            <DialogTitle>New plant</DialogTitle>
            <input aria-label="Plant name" />
          </DialogContent>
        </Dialog>
      </>
    ));
    await vi.waitFor(() => expect(root.closest('[aria-hidden="true"]')).not.toBeNull());
    for (const name of ["Behind the dialog", "Hidden", "Send"])
      expect(find(root, name), name).toEqual([]);
    expect(find(root, "Plant name")).toEqual([
      { id: "", role: "textbox", name: "Plant name", top: true },
    ]);
  });

  test("a catalog checkbox is found as its input, not as the component's press handlers", () => {
    layout(CLIPPED);
    const root = application(() => <Checkbox aria-label="Water daily" />);
    expect(findPageTargetsV1(root, { name: "Water daily" }).map(({ element }) => element)).toEqual([
      root.querySelector("input"),
    ]);
  });
});

describe("the join and the handle map", () => {
  test("each target carries its element's resolution, read once, and its handle maps back to the element", () => {
    layout();
    const root = application(() => (
      <>
        <p>Not a target</p>
        <button>One</button>
        <input aria-label="Two" />
      </>
    ));
    const resolved = new Map<Element, ObservationResolutionV1>();
    const resolve = vi.fn((element: Element): ObservationResolutionV1 => {
      const resolution: ObservationResolutionV1 = { kind: "unavailable", reason: "provisional" };
      resolved.set(element, resolution);
      return resolution;
    });
    const { targets, handles } = collectPageTargetsV1({ root, resolve });
    const [button, input] = [root.querySelector("button")!, root.querySelector("input")!];
    expect(resolve.mock.calls.map(([element]) => element)).toEqual([button, input]);
    expect(targets.map((row) => row.resolution)).toEqual([
      resolved.get(button),
      resolved.get(input),
    ]);
    expect(targets[0]!.resolution).toBe(resolved.get(button));
    expect([...handles]).toEqual([
      [1, button],
      [2, input],
    ]);
  });
});
