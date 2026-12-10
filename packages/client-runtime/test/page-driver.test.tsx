// @vitest-environment jsdom
// The DOM driver of `app_act` on a DOM without layout: what each step dispatches and in which
// order, what it refuses, the hover selectors, the settle wait on fake timers and the interruption
// watch. jsdom has no layout, so rectangles, `elementFromPoint` and `scrollIntoView` are shims
// here; and no script can make a trusted event, so the watch is shown on its predicate
// (`isPageInterruption`) and on untrusted events. What only a browser shows (real hit testing,
// computed hover styles, trusted input) is `app-act-browser.test.ts`'s.
import { render } from "@solidjs/web";
import { createSignal, flush } from "solid-js";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";

import {
  createPageDriver,
  hoverTwinSelector,
  inPageApp,
  isPageActInterruption,
  isPageInterruption,
  PAGE_HOVER_ATTRIBUTE,
  pageAtRest,
  revealPageTarget,
  sameOriginPageAddress,
  settlePage,
  twinHoverRules,
  watchPageInterruption,
  type PageDriver,
  type PageSettleResult,
  type PageStep,
} from "../src/page-driver";

// --- layout shim ---------------------------------------------------------------------------
const rects = new Map<Element, { width: number; height: number; left: number; top: number }>();
/** The element `scrollIntoView` was last called on: where the shimmed pointer is. */
let scrolled: Element | null = null;
/** What `elementFromPoint` answers: undefined is "the element scrolled to", null "nothing". */
let atPoint: Element | null | undefined;
const priorRect = Element.prototype.getBoundingClientRect;
const priorScroll = Element.prototype.scrollIntoView;
/** Vitest answers its own global for `document.defaultView`; jsdom takes only its Window as an event's `view`. */
const vitestView = Object.getOwnPropertyDescriptor(document, "defaultView")!;

beforeAll(() => {
  delete (document as { defaultView?: unknown }).defaultView;
  Element.prototype.getBoundingClientRect = function (this: Element): DOMRect {
    const { width, height, left, top } = rects.get(this) ?? {
      width: 100,
      height: 20,
      left: 0,
      top: 0,
    };
    return {
      width,
      height,
      left,
      top,
      x: left,
      y: top,
      right: left + width,
      bottom: top + height,
      toJSON: () => ({}),
    };
  };
  Element.prototype.scrollIntoView = function (this: Element): void {
    scrolled = this;
  };
  Object.defineProperty(document, "elementFromPoint", {
    configurable: true,
    value: () => (atPoint === undefined ? scrolled : atPoint),
  });
});
afterAll(() => {
  Element.prototype.getBoundingClientRect = priorRect;
  Element.prototype.scrollIntoView = priorScroll;
  delete (document as { elementFromPoint?: unknown }).elementFromPoint;
  Object.defineProperty(document, "defaultView", vitestView);
});

const disposers: Array<() => void> = [];
let mount: HTMLElement;
let driver: PageDriver;

beforeEach(() => {
  mount = document.createElement("div");
  mount.setAttribute("data-project-application", "");
  document.body.appendChild(mount);
  driver = createPageDriver(mount);
});
afterEach(() => {
  while (disposers.length > 0) disposers.pop()!();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  for (const style of document.head.querySelectorAll("style")) style.remove();
  rects.clear();
  scrolled = null;
  atPoint = undefined;
});

/** `html` as the mount's content; answers the element with `id`. */
function page(html: string): (id: string) => HTMLElement {
  mount.innerHTML = html;
  return (id) => document.getElementById(id)!;
}

/** Records `types` as they reach `target`, in order. */
function record(target: EventTarget, types: readonly string[]): string[] {
  const seen: string[] = [];
  for (const type of types) target.addEventListener(type, () => seen.push(type));
  return seen;
}

/** A chat mounted beside the app with a focused composer: the user typing. */
function composer(): HTMLTextAreaElement {
  const chat = document.createElement("div");
  chat.setAttribute("data-chat", "");
  const field = document.createElement("textarea");
  chat.appendChild(field);
  document.body.appendChild(chat);
  field.focus();
  return field;
}

const PRESS = ["pointerdown", "mousedown", "focus", "pointerup", "mouseup", "click"];

describe("click", () => {
  test("dispatches the whole press at the element's centre, untrusted, focus between down and up", () => {
    const at = page(`<button id="b">New</button>`);
    rects.set(at("b"), { width: 40, height: 10, left: 100, top: 200 });
    const seen = record(at("b"), PRESS);
    const events: MouseEvent[] = [];
    for (const type of ["pointerdown", "click"])
      at("b").addEventListener(type, (event) => events.push(event as MouseEvent));

    expect(driver.run({ kind: "click", target: at("b") })).toEqual({ ok: true });

    expect(seen).toEqual(PRESS);
    expect(scrolled).toBe(at("b"));
    expect(document.activeElement).toBe(at("b"));
    for (const event of events) {
      expect([event.clientX, event.clientY, event.button]).toEqual([120, 205, 0]);
      expect(event.view).toBe(document.defaultView);
      expect(event.bubbles && event.cancelable && event.composed).toBe(true);
      expect(event.isTrusted).toBe(false);
    }
    expect((events[0] as PointerEvent).pointerType).toBe("mouse");
  });

  test("a prevented pointerdown keeps focus where it was, and the rest of the press still runs", () => {
    const at = page(`<input id="field" /><button id="trigger">Status</button>`);
    at("field").focus();
    at("trigger").addEventListener("pointerdown", (event) => event.preventDefault());
    const seen = record(at("trigger"), PRESS);

    driver.run({ kind: "click", target: at("trigger") });

    expect(seen).toEqual(PRESS.filter((type) => type !== "focus"));
    expect(document.activeElement).toBe(at("field"));
  });

  test("runs a Solid delegated handler", () => {
    const [count, setCount] = createSignal(0);
    disposers.push(
      render(
        () => (
          <button id="add" onClick={() => setCount((value) => value + 1)}>
            {count()}
          </button>
        ),
        mount,
      ),
    );
    const button = document.getElementById("add")!;

    driver.run({ kind: "click", target: button });
    flush();

    expect(count()).toBe(1);
    expect(button.textContent).toBe("1");
  });

  test("a visually hidden checkbox is judged on its parent's box and clicked itself", () => {
    const at = page(
      `<div id="root"><input id="box" type="checkbox" /><div id="visible"></div></div>`,
    );
    rects.set(at("box"), { width: 1, height: 1, left: 0, top: 0 });
    rects.set(at("root"), { width: 16, height: 16, left: 300, top: 40 });
    // The spike's finding: at the control's centre the document answers the visible box.
    atPoint = at("visible");
    let x = -1;
    at("box").addEventListener("click", (event) => (x = event.clientX));

    expect(driver.run({ kind: "click", target: at("box") })).toEqual({ ok: true });
    expect(scrolled).toBe(at("root"));
    expect((at("box") as HTMLInputElement).checked).toBe(true);
    expect(x).toBe(308);

    // Covered is judged on the parent's box too: an overlay over it refuses.
    const overlay = document.body.appendChild(document.createElement("div"));
    atPoint = overlay;
    expect(driver.run({ kind: "click", target: at("box") })).toEqual({
      ok: false,
      reason: "target-covered",
      covering: overlay,
    });
    expect((at("box") as HTMLInputElement).checked).toBe(true);
  });
});

describe("checks before a step", () => {
  test("check answers what run would refuse short of the click point, dispatching and scrolling nothing", () => {
    const at = page(
      `<button id="off" disabled>x</button><p id="text">x</p><input id="read" readonly />
       <a id="out" href="https://elsewhere.test/">out</a><select id="s"><option>A</option></select>
       <input id="box" type="checkbox" /><button id="b">Save</button>`,
    );
    const seen = record(mount, PRESS);
    const cases: ReadonlyArray<readonly [PageStep, unknown]> = [
      [
        { kind: "click", target: at("off") },
        { ok: false, reason: "target-disabled" },
      ],
      [
        { kind: "click", target: at("out") },
        { ok: false, reason: "navigate-refused" },
      ],
      [
        { kind: "fill", target: at("text"), text: "x" },
        expect.objectContaining({ reason: "step-invalid" }),
      ],
      [
        { kind: "fill", target: at("read"), text: "x" },
        expect.objectContaining({ reason: "step-invalid" }),
      ],
      [
        { kind: "select", target: at("s"), option: "B" },
        expect.objectContaining({ reason: "step-invalid" }),
      ],
      [{ kind: "press", key: "Hyper" }, expect.objectContaining({ reason: "step-invalid" })],
      [
        { kind: "check", target: at("b"), checked: true },
        expect.objectContaining({ reason: "step-invalid" }),
      ],
      [{ kind: "click", target: at("b") }, null],
      [{ kind: "check", target: at("box"), checked: true }, null],
      [{ kind: "back" }, null],
    ];
    vi.spyOn(document.defaultView!.history, "back").mockImplementation(() => undefined);
    for (const [step, expected] of cases) {
      expect(driver.check(step), step.kind).toEqual(expected);
      expect(driver.run(step).ok, step.kind).toBe(expected === null);
    }
    // Only the runs that passed the check pressed anything.
    expect(seen.filter((type) => type === "click")).toHaveLength(2);
    scrolled = null;
    atPoint = document.body;
    // Covering is judged at the click point, which only run reaches.
    expect(driver.check({ kind: "click", target: at("b") })).toBeNull();
    expect(scrolled).toBeNull();
  });

  test("target-stale: the element left the document", () => {
    const at = page(`<button id="b">x</button>`);
    const button = at("b");
    button.remove();
    for (const kind of ["click", "hover", "scroll", "submit"] as const)
      expect(driver.run({ kind, target: button })).toEqual({ ok: false, reason: "target-stale" });
    expect(driver.run({ kind: "press", key: "Enter", target: button })).toEqual({
      ok: false,
      reason: "target-stale",
    });
  });

  test("target-hidden: not rendered, without a box, or with its click point outside the viewport", () => {
    const at = page(
      `<div style="display: none"><button id="under">x</button></div>
       <button id="invisible" style="visibility: hidden">x</button>
       <button id="attribute" hidden>x</button>
       <button id="empty">x</button><button id="offscreen">x</button>`,
    );
    rects.set(at("empty"), { width: 0, height: 0, left: 0, top: 0 });
    for (const id of ["under", "invisible", "attribute", "empty"]) {
      const seen = record(at(id), PRESS);
      expect(driver.run({ kind: "click", target: at(id) }), id).toEqual({
        ok: false,
        reason: "target-hidden",
      });
      expect(seen).toEqual([]);
    }
    // A step with no click point needs no box: only the element's rendering is judged.
    expect(driver.run({ kind: "scroll", target: at("empty") })).toEqual({ ok: true });
    expect(driver.run({ kind: "scroll", target: at("under") })).toEqual({
      ok: false,
      reason: "target-hidden",
    });
    atPoint = null;
    expect(driver.run({ kind: "click", target: at("offscreen") })).toEqual({
      ok: false,
      reason: "target-hidden",
    });
  });

  test("target-disabled: disabled, aria-disabled, or inside an inert subtree", () => {
    const at = page(
      `<button id="native" disabled>x</button>
       <fieldset disabled><input id="fieldset" /></fieldset>
       <div id="aria" role="menuitem" aria-disabled="true">x</div>
       <div inert><button id="fenced">x</button></div>`,
    );
    for (const id of ["native", "fieldset", "aria", "fenced"]) {
      const seen = record(at(id), PRESS);
      expect(driver.run({ kind: "click", target: at(id) }), id).toEqual({
        ok: false,
        reason: "target-disabled",
      });
      expect(seen).toEqual([]);
    }
    expect(driver.run({ kind: "fill", target: at("fieldset"), text: "x" })).toEqual({
      ok: false,
      reason: "target-disabled",
    });
    // A user can point at a disabled control.
    expect(driver.run({ kind: "hover", target: at("native") })).toEqual({ ok: true });
  });

  test("target-covered names the element at the click point and dispatches nothing", () => {
    const at = page(`<button id="b"><span id="icon"></span></button>`);
    const overlay = document.body.appendChild(document.createElement("div"));
    const seen = record(at("b"), PRESS);

    atPoint = overlay;
    for (const kind of ["click", "hover"] as const)
      expect(driver.run({ kind, target: at("b") })).toEqual({
        ok: false,
        reason: "target-covered",
        covering: overlay,
      });
    expect(seen).toEqual([]);
    expect(at("b").hasAttribute(PAGE_HOVER_ATTRIBUTE)).toBe(false);

    // The element's own content at the point is the element.
    atPoint = at("icon");
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({ ok: true });
  });

  test("an app's open overlay covers the page under it, also when it is clear and takes no pointer", () => {
    const at = page(`<button id="b">Save</button><input id="done" type="checkbox">`);
    const seen = record(at("b"), PRESS);
    // A catalog Dialog: its overlay holds its content. During a run the overlay is clear and takes
    // no pointer, and a non-modal one hides nothing, so the point answers the target itself.
    const overlay = document.body.appendChild(document.createElement("div"));
    overlay.setAttribute("data-catalog-overlay", "");
    const dialog = overlay.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    dialog.innerHTML = `<button id="inside">Create</button>`;
    const covered = { ok: false, reason: "target-covered", covering: dialog };
    for (const kind of ["click", "hover"] as const)
      expect(driver.run({ kind, target: at("b") })).toEqual(covered);
    expect(driver.run({ kind: "check", target: at("done"), checked: true })).toEqual(covered);
    expect(seen).toEqual([]);
    // The dialog's own controls are reached, and so is what opens after it (a select's list).
    expect(driver.run({ kind: "click", target: at("inside") })).toEqual({ ok: true });
    const list = document.body.appendChild(document.createElement("div"));
    list.innerHTML = `<button id="option">Weekly</button>`;
    expect(driver.run({ kind: "click", target: at("option") })).toEqual({ ok: true });

    // A Sheet or a Drawer: the overlay is its content's sibling.
    overlay.remove();
    list.remove();
    const layer = document.body.appendChild(document.createElement("div"));
    layer.appendChild(document.createElement("div")).setAttribute("data-catalog-overlay", "");
    const sheet = layer.appendChild(document.createElement("div"));
    sheet.setAttribute("role", "dialog");
    sheet.innerHTML = `<button id="filter">Apply</button>`;
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({ ...covered, covering: sheet });
    expect(driver.run({ kind: "click", target: at("filter") })).toEqual({ ok: true });
    // Closing (Kobalte's `data-closed` through its exit animation), it covers nothing.
    layer.firstElementChild!.setAttribute("data-closed", "");
    expect(driver.run({ kind: "check", target: at("done"), checked: true })).toEqual({ ok: true });

    // Helm's own dialog covers nothing of the app: the target is judged at its point, as before.
    layer.remove();
    const helmOverlay = document.body.appendChild(document.createElement("div"));
    helmOverlay.setAttribute("data-catalog-overlay", "");
    const helm = helmOverlay.appendChild(document.createElement("div"));
    helm.setAttribute("data-helm-overlay", "");
    helm.setAttribute("role", "dialog");
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({ ok: true });
    expect(seen).toEqual(PRESS);
  });

  test("the agent frame's Stop and Helm's dock cover no target: the element under them is judged", () => {
    const at = page(`<button id="b">Save</button>`);
    const layer = document.body.appendChild(document.createElement("div"));
    layer.setAttribute("data-agent-frame", "");
    const stop = layer.appendChild(document.createElement("button"));
    const overlay = document.body.appendChild(document.createElement("div"));
    let under: Element[] = [];
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => under,
    });
    disposers.push(() => delete (document as { elementsFromPoint?: unknown }).elementsFromPoint);
    atPoint = stop;
    under = [stop, layer, at("b"), mount];
    const seen = record(at("b"), PRESS);
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({ ok: true });
    expect(seen).toEqual(PRESS);
    // What lies under the Stop still covers.
    under = [stop, layer, overlay, at("b")];
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({
      ok: false,
      reason: "target-covered",
      covering: overlay,
    });
    // Helm's dock, which the person can move out of the way and the agent cannot, likewise.
    const dock = document.body.appendChild(document.createElement("div"));
    dock.setAttribute("data-helm-dock", "");
    const card = dock.appendChild(document.createElement("section"));
    atPoint = card;
    under = [card, dock, at("b"), mount];
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({ ok: true });
    under = [card, dock, stop, layer, overlay, at("b")];
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({
      ok: false,
      reason: "target-covered",
      covering: overlay,
    });
  });

  test("nothing outside the app covers a target: Helm's side panel and what Helm portals are looked through", () => {
    const at = page(`<button id="b">Save</button>`);
    let under: Element[] = [];
    Object.defineProperty(document, "elementsFromPoint", {
      configurable: true,
      value: () => under,
    });
    disposers.push(() => delete (document as { elementsFromPoint?: unknown }).elementsFromPoint);
    // The Steps side panel: inside the Helm aside, drawn over the app's left edge.
    const shell = document.body.appendChild(document.createElement("aside"));
    shell.setAttribute("data-helm-shell", "");
    const step = shell.appendChild(document.createElement("div"));
    atPoint = step;
    under = [step, shell, at("b"), mount];
    const seen = record(at("b"), PRESS);
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({ ok: true });
    expect(seen).toEqual(PRESS);
    // A menu Helm portals to the body from inside the aside carries no mark of its own.
    const menu = document.body.appendChild(document.createElement("div"));
    (menu as Element & { _$host?: Node })._$host = step;
    const item = menu.appendChild(document.createElement("button"));
    atPoint = item;
    under = [item, menu, at("b"), mount];
    expect(driver.run({ kind: "hover", target: at("b") })).toEqual({ ok: true });
    // The page's notice, Karst's card over the app's top right, likewise.
    const notice = document.body.appendChild(document.createElement("output"));
    notice.setAttribute("data-project-diagnostic", "");
    const dismiss = notice.appendChild(document.createElement("button"));
    atPoint = dismiss;
    under = [dismiss, notice, at("b"), mount];
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({ ok: true });
    // The app's own portal content under them still covers.
    const overlay = document.body.appendChild(document.createElement("div"));
    under = [item, menu, step, shell, overlay, at("b"), mount];
    expect(driver.run({ kind: "click", target: at("b") })).toEqual({
      ok: false,
      reason: "target-covered",
      covering: overlay,
    });
  });

  test("a step's highlight reveals the target, a visually hidden checkbox by its parent's box", () => {
    const at = page(`<label id="box"><input id="c" type="checkbox" /> Done</label><p id="p">x</p>`);
    rects.set(at("c"), { width: 1, height: 1, left: 0, top: 0 });
    expect(revealPageTarget(at("p"))).toBe(at("p"));
    expect(scrolled).toBe(at("p"));
    expect(revealPageTarget(at("c"))).toBe(at("box"));
    expect(scrolled).toBe(at("box"));
  });

  test("navigate-refused: a link or a form that leaves the origin", () => {
    const at = page(
      `<a id="out" href="https://elsewhere.test/x"><span id="inside">out</span></a>
       <a id="mail" href="mailto:a@elsewhere.test">mail</a>
       <a id="in" href="#here">in</a>
       <form action="https://elsewhere.test/post"><button id="post">Post</button></form>
       <form action="/save"><button id="other" formaction="//elsewhere.test/x">Other</button>
         <button id="save">Save</button><input id="field" /></form>`,
    );
    const refused = { ok: false, reason: "navigate-refused" };
    for (const id of ["out", "inside", "mail", "post", "other"]) {
      const seen = record(at(id), PRESS);
      expect(driver.run({ kind: "click", target: at(id) }), id).toEqual(refused);
      expect(seen).toEqual([]);
    }
    expect(driver.run({ kind: "submit", target: at("post") })).toEqual(refused);
    expect(driver.run({ kind: "submit", target: at("other") })).toEqual(refused);

    expect(driver.run({ kind: "click", target: at("in") })).toEqual({ ok: true });
    at("save")
      .closest("form")!
      .addEventListener("submit", (event) => event.preventDefault());
    expect(driver.run({ kind: "click", target: at("save") })).toEqual({ ok: true });
    expect(driver.run({ kind: "submit", target: at("field") })).toEqual({ ok: true });
  });

  test("the same-origin judgement resolves an address as the document does", () => {
    const origin = window.location.origin;
    for (const address of ["/tasks?done=1#top", "?q=1", "#x", "tasks", `${origin}/x`])
      expect(sameOriginPageAddress(address, document), address).toBe(true);
    for (const address of [
      "https://elsewhere.test/",
      "//elsewhere.test/x",
      "javascript:alert(1)",
      "mailto:a@b.test",
      "http://[",
    ])
      expect(sameOriginPageAddress(address, document), address).toBe(false);
  });
});

describe("fill", () => {
  test("an input and a textarea reach a Solid signal; focus, input, then change", () => {
    const [title, setTitle] = createSignal("");
    const [notes, setNotes] = createSignal("old");
    disposers.push(
      render(
        () => (
          <form>
            <input
              id="title"
              value={title()}
              onInput={(event) => setTitle(event.currentTarget.value)}
            />
            <textarea
              id="notes"
              value={notes()}
              onInput={(event) => setNotes(event.currentTarget.value)}
            />
            <output id="shown">{`${title()}|${notes()}`}</output>
          </form>
        ),
        mount,
      ),
    );
    const input = document.getElementById("title") as HTMLInputElement;
    const area = document.getElementById("notes") as HTMLTextAreaElement;
    const seen = record(input, ["focus", "beforeinput", "input", "change"]);

    expect(driver.run({ kind: "fill", target: input, text: "Review plan" })).toEqual({ ok: true });
    expect(driver.run({ kind: "fill", target: area, text: "two\nlines" })).toEqual({ ok: true });
    flush();

    expect(seen).toEqual(["focus", "beforeinput", "input", "change"]);
    expect([title(), notes()]).toEqual(["Review plan", "two\nlines"]);
    expect([input.value, area.value]).toEqual(["Review plan", "two\nlines"]);
    expect(document.getElementById("shown")!.textContent).toBe("Review plan|two\nlines");
    expect(document.activeElement).toBe(area);
  });

  test("editable content: its content selected, `beforeinput`, then its text is replaced and `input` is dispatched", () => {
    const at = page(`<div id="note" contenteditable="true">old <b>text</b></div>`);
    const events: InputEvent[] = [];
    let selected = "";
    at("note").addEventListener("beforeinput", (event) => {
      selected = String(document.getSelection());
      events.push(event as InputEvent);
    });
    at("note").addEventListener("input", (event) => events.push(event as InputEvent));

    expect(driver.run({ kind: "fill", target: at("note"), text: "new" })).toEqual({ ok: true });

    expect(selected).toBe("old text");
    expect(at("note").textContent).toBe("new");
    expect(at("note").children).toHaveLength(0);
    expect(
      events.map((event) => [event.type, event.inputType, event.data, event.cancelable]),
    ).toEqual([
      ["beforeinput", "insertText", "new", true],
      ["input", "insertText", "new", false],
    ]);
  });

  test("an app that cancels `beforeinput` makes the edit: the driver writes nothing and dispatches no `input`", () => {
    // A date field's segment: it parses the typed digits itself and shows what it took.
    const at = page(
      `<div id="month" role="spinbutton" contenteditable="true">mm</div><input id="code" value="a" />`,
    );
    const seen = record(at("month"), ["input"]);
    at("month").addEventListener("beforeinput", (event) => {
      event.preventDefault();
      const digits = (event as InputEvent).data ?? "";
      if (/^\d+$/u.test(digits)) at("month").textContent = digits.padStart(2, "0");
    });
    at("code").addEventListener("beforeinput", (event) => event.preventDefault());
    const field = record(at("code"), ["input", "change"]);

    expect(driver.run({ kind: "fill", target: at("month"), text: "7" })).toEqual({ ok: true });
    expect(at("month").textContent).toBe("07");
    expect(driver.run({ kind: "fill", target: at("month"), text: "July" })).toEqual({ ok: true });
    expect(at("month").textContent).toBe("07");
    expect(driver.run({ kind: "fill", target: at("code"), text: "b" })).toEqual({ ok: true });
    expect((at("code") as HTMLInputElement).value).toBe("a");
    expect([seen, field]).toEqual([[], []]);
  });

  test("a field's text is selected before `beforeinput`: an input mask that cancels it replaces the text", () => {
    const at = page(`<input id="phone" value="(555) 1" /><textarea id="notes">old</textarea>`);
    const selections: [string, number | null, number | null][] = [];
    for (const id of ["phone", "notes"])
      at(id).addEventListener("beforeinput", (event) => {
        const field = event.currentTarget as HTMLInputElement | HTMLTextAreaElement;
        selections.push([id, field.selectionStart, field.selectionEnd]);
      });

    driver.run({ kind: "fill", target: at("phone"), text: "5551234567" });
    driver.run({ kind: "fill", target: at("notes"), text: "new" });

    expect(selections).toEqual([
      ["phone", 0, 7],
      ["notes", 0, 3],
    ]);
  });

  test("empty text is a delete: `deleteContentBackward` without data, and the field is cleared", () => {
    const at = page(`<input id="title" value="Plan" />`);
    const events: InputEvent[] = [];
    for (const type of ["beforeinput", "input"])
      at("title").addEventListener(type, (event) => events.push(event as InputEvent));

    expect(driver.run({ kind: "fill", target: at("title"), text: "" })).toEqual({ ok: true });

    expect((at("title") as HTMLInputElement).value).toBe("");
    expect(events.map((event) => [event.type, event.inputType, event.data])).toEqual([
      ["beforeinput", "deleteContentBackward", null],
      ["input", "deleteContentBackward", null],
    ]);
  });

  test("a fill of the focused target focuses it anew: a segment that starts an entry on focus takes each fill whole", () => {
    // A date segment: digits typed since it took focus make its value.
    const at = page(`<div id="month" role="spinbutton" contenteditable="true">mm</div>`);
    let entered = "";
    at("month").addEventListener("focus", () => (entered = ""));
    at("month").addEventListener("beforeinput", (event) => {
      event.preventDefault();
      entered += (event as InputEvent).data ?? "";
      at("month").textContent = entered;
    });

    driver.run({ kind: "fill", target: at("month"), text: "1" });
    expect(document.activeElement).toBe(at("month"));
    driver.run({ kind: "fill", target: at("month"), text: "2" });

    expect(at("month").textContent).toBe("2");
  });

  test("step-invalid: no text field, a read-only one, or a value the field does not hold", () => {
    const at = page(
      `<button id="button">x</button><input id="box" type="checkbox" /><input id="file" type="file" />
       <input id="locked" readonly value="kept" /><input id="count" type="number" value="3" />
       <input id="line" value="one" />`,
    );
    const invalid = (detail: string) => ({ ok: false, reason: "step-invalid", detail });
    for (const id of ["button", "box", "file"])
      expect(driver.run({ kind: "fill", target: at(id), text: "x" }), id).toEqual(
        invalid("fill needs a text field or editable content"),
      );
    expect(driver.run({ kind: "fill", target: at("locked"), text: "x" })).toEqual(
      invalid("the field is read-only"),
    );
    // The field keeps its value and no event says otherwise.
    for (const [id, text, kept] of [
      ["count", "many", "3"],
      ["line", "a\nb", "one"],
    ] as const) {
      const seen = record(at(id), ["focus", "beforeinput", "input", "change"]);
      expect(driver.run({ kind: "fill", target: at(id), text }), id).toEqual(
        invalid("the field does not hold this value"),
      );
      expect((at(id) as HTMLInputElement).value).toBe(kept);
      expect(seen).toEqual([]);
    }
    expect(driver.run({ kind: "fill", target: at("count"), text: "42" })).toEqual({ ok: true });
  });

  test("a number outside a spin button's range is not one it holds: a date segment given it whole would roll the date over (BUGS #6537)", () => {
    const at = page(
      `<div id="month" role="spinbutton" contenteditable="true" aria-valuemin="1" aria-valuemax="12">mm</div>` +
        `<div id="free" role="spinbutton" contenteditable="true">0</div>` +
        `<div id="low" role="spinbutton" contenteditable="true" aria-valuemin="1">1</div>` +
        `<div id="high" role="spinbutton" contenteditable="true" aria-valuemax="59">0</div>` +
        // A 12-hour hour segment in PM: Kobalte states its bounds in 24-hour time.
        `<div id="hour" role="spinbutton" data-type="hour" contenteditable="true" aria-valuemin="12" aria-valuemax="23">3</div>`,
    );
    // A segment that parses the whole key past its maximum, as Kobalte's does.
    at("month").addEventListener("beforeinput", (event) => {
      event.preventDefault();
      at("month").textContent = (event as InputEvent).data ?? "";
    });
    for (const id of ["free", "low", "high", "hour"])
      at(id).addEventListener("beforeinput", (event) => event.preventDefault());
    const seen = record(at("month"), ["focus", "beforeinput"]);
    const refused = (detail: string) => ({ ok: false, reason: "step-invalid", detail });
    for (const text of ["13", "0", "00"])
      expect(driver.run({ kind: "fill", target: at("month"), text }), text).toEqual(
        refused(`${text} is outside this field's range, 1 to 12`),
      );
    expect([at("month").textContent, seen]).toEqual(["mm", []]);
    for (const text of ["12", "01", "July"])
      expect(driver.run({ kind: "fill", target: at("month"), text }), text).toEqual({ ok: true });
    expect(driver.run({ kind: "fill", target: at("low"), text: "0" })).toEqual(
      refused("0 is below this field's minimum, 1"),
    );
    expect(driver.run({ kind: "fill", target: at("high"), text: "60" })).toEqual(
      refused("60 is above this field's maximum, 59"),
    );
    // Without a range any number fits, and an hour segment is not checked.
    expect(driver.run({ kind: "fill", target: at("free"), text: "99" })).toEqual({ ok: true });
    expect(driver.run({ kind: "fill", target: at("hour"), text: "3" })).toEqual({ ok: true });
  });
});

describe("select", () => {
  const options = `<select id="s"><option value="todo">To do</option>
    <option value="done"> Done  now </option><option value="gone" disabled>Gone</option></select>`;

  test("chooses by value or by visible label; input, then change", () => {
    const at = page(options);
    const select = at("s") as HTMLSelectElement;
    const seen = record(select, ["input", "change"]);

    expect(driver.run({ kind: "select", target: select, option: "done" })).toEqual({ ok: true });
    expect(select.value).toBe("done");
    expect(seen).toEqual(["input", "change"]);

    expect(driver.run({ kind: "select", target: select, option: "To do" })).toEqual({ ok: true });
    expect(select.value).toBe("todo");
    expect(driver.run({ kind: "select", target: select, option: "Done now" })).toEqual({
      ok: true,
    });
    expect(select.value).toBe("done");
    expect(seen).toHaveLength(6);

    // The option is already chosen: nothing changed, so nothing is dispatched.
    expect(driver.run({ kind: "select", target: select, option: "done" })).toEqual({ ok: true });
    expect(seen).toHaveLength(6);
  });

  test("step-invalid: no such option, a disabled one, or no native select", () => {
    const at = page(`${options}<button id="trigger" role="combobox">Status</button>`);
    const none = {
      ok: false,
      reason: "step-invalid",
      detail: "the select has no such enabled option",
    };
    expect(driver.run({ kind: "select", target: at("s"), option: "later" })).toEqual(none);
    expect(driver.run({ kind: "select", target: at("s"), option: "gone" })).toEqual(none);
    expect((at("s") as HTMLSelectElement).value).toBe("todo");
    expect(driver.run({ kind: "select", target: at("trigger"), option: "done" })).toEqual({
      ok: false,
      reason: "step-invalid",
      detail: "select needs a native select element",
    });
  });
});

describe("check", () => {
  test("clicks only when the state differs", () => {
    const at = page(
      `<input id="box" type="checkbox" /><input id="a" type="radio" name="r" checked />
       <input id="b" type="radio" name="r" /><button id="switch" role="switch" aria-checked="false">x</button>`,
    );
    const box = at("box") as HTMLInputElement;
    const seen = record(box, ["click"]);

    expect(driver.run({ kind: "check", target: box, checked: false })).toEqual({ ok: true });
    expect(seen).toEqual([]);
    expect(driver.run({ kind: "check", target: box, checked: true })).toEqual({ ok: true });
    expect([box.checked, seen]).toEqual([true, ["click"]]);
    expect(driver.run({ kind: "check", target: box, checked: true })).toEqual({ ok: true });
    expect(seen).toEqual(["click"]);
    expect(driver.run({ kind: "check", target: box, checked: false })).toEqual({ ok: true });
    expect(box.checked).toBe(false);

    expect(driver.run({ kind: "check", target: at("b"), checked: true })).toEqual({ ok: true });
    expect([(at("a") as HTMLInputElement).checked, (at("b") as HTMLInputElement).checked]).toEqual([
      false,
      true,
    ]);

    // An ARIA control states its own `aria-checked`; the driver clicks it.
    const toggled = record(at("switch"), ["click"]);
    expect(driver.run({ kind: "check", target: at("switch"), checked: false })).toEqual({
      ok: true,
    });
    expect(driver.run({ kind: "check", target: at("switch"), checked: true })).toEqual({
      ok: true,
    });
    expect(toggled).toEqual(["click"]);
  });

  test("step-invalid: nothing to check, or unchecking a radio", () => {
    const at = page(`<button id="plain">x</button><input id="r" type="radio" checked />`);
    expect(driver.run({ kind: "check", target: at("plain"), checked: true })).toEqual({
      ok: false,
      reason: "step-invalid",
      detail: "check needs a checkbox, a radio or a switch",
    });
    expect(driver.run({ kind: "check", target: at("r"), checked: false })).toEqual({
      ok: false,
      reason: "step-invalid",
      detail: "a radio is unchecked by choosing another",
    });
    expect((at("r") as HTMLInputElement).checked).toBe(true);
  });
});

describe("press", () => {
  const KEYS = ["keydown", "keypress", "keyup"];
  const keys = (target: EventTarget): Array<readonly [string, string, string]> => {
    const seen: Array<readonly [string, string, string]> = [];
    for (const type of KEYS)
      target.addEventListener(type, (event) => {
        const key = event as KeyboardEvent;
        seen.push([key.type, key.key, key.code]);
      });
    return seen;
  };

  test("keydown, keypress for a key that makes a character, keyup, on the focused target", () => {
    const at = page(`<input id="field" />`);
    const seen = keys(at("field"));

    expect(driver.run({ kind: "press", key: "a", target: at("field") })).toEqual({ ok: true });
    expect(document.activeElement).toBe(at("field"));
    expect(seen).toEqual([
      ["keydown", "a", "KeyA"],
      ["keypress", "a", "KeyA"],
      ["keyup", "a", "KeyA"],
    ]);

    seen.length = 0;
    driver.run({ kind: "press", key: "Escape", target: at("field") });
    driver.run({ kind: "press", key: "Enter", target: at("field") });
    driver.run({ kind: "press", key: "Space", target: at("field") });
    expect(seen).toEqual([
      ["keydown", "Escape", "Escape"],
      ["keyup", "Escape", "Escape"],
      ["keydown", "Enter", "Enter"],
      ["keypress", "Enter", "Enter"],
      ["keyup", "Enter", "Enter"],
      ["keydown", " ", "Space"],
      ["keypress", " ", "Space"],
      ["keyup", " ", "Space"],
    ]);
    // A key types nothing: the events are untrusted.
    expect((at("field") as HTMLInputElement).value).toBe("");
  });

  test("a prevented keydown has no keypress", () => {
    const at = page(`<input id="field" />`);
    at("field").addEventListener("keydown", (event) => event.preventDefault());
    const seen = keys(at("field"));
    driver.run({ kind: "press", key: "x", target: at("field") });
    expect(seen.map(([type]) => type)).toEqual(["keydown", "keyup"]);
  });

  test("without a target the key goes to the app's focused element, or to the body", () => {
    const at = page(`<button id="b">x</button>`);
    const onBody = keys(document.body);
    driver.run({ kind: "press", key: "Escape" });
    expect(onBody.map(([type]) => type)).toEqual(["keydown", "keyup"]);

    at("b").focus();
    const onButton = keys(at("b"));
    driver.run({ kind: "press", key: "Enter" });
    expect(onButton.map(([type]) => type)).toEqual(KEYS);
  });

  test("step-invalid: a key name the driver does not know", () => {
    const at = page(`<input id="field" />`);
    const seen = keys(at("field"));
    for (const key of ["Esc", "Return", "Control+a", ""])
      expect(driver.run({ kind: "press", key, target: at("field") }), key).toEqual({
        ok: false,
        reason: "step-invalid",
        detail: "press does not know this key",
      });
    expect(seen).toEqual([]);
  });
});

describe("submit, scroll, back and forward", () => {
  test("submit requests the target's form, through the target when it is a submit button", () => {
    const at = page(
      `<form id="f"><input id="field" required value="x" /><button id="go" name="via" value="go">Go</button></form>
       <input id="loose" />`,
    );
    const submitters: Array<string | undefined> = [];
    at("f").addEventListener("submit", (event) => {
      event.preventDefault();
      submitters.push((event as SubmitEvent).submitter?.id);
    });

    expect(driver.run({ kind: "submit", target: at("field") })).toEqual({ ok: true });
    expect(driver.run({ kind: "submit", target: at("f") })).toEqual({ ok: true });
    expect(driver.run({ kind: "submit", target: at("go") })).toEqual({ ok: true });
    expect(submitters).toEqual([undefined, undefined, "go"]);

    expect(driver.run({ kind: "submit", target: at("loose") })).toEqual({
      ok: false,
      reason: "step-invalid",
      detail: "the target is in no form",
    });
  });

  test("scroll brings the target into view; back and forward go through history", () => {
    const at = page(`<p id="far">x</p>`);
    expect(driver.run({ kind: "scroll", target: at("far") })).toEqual({ ok: true });
    expect(scrolled).toBe(at("far"));

    const { history } = document.defaultView!;
    const back = vi.spyOn(history, "back").mockImplementation(() => undefined);
    const forward = vi.spyOn(history, "forward").mockImplementation(() => undefined);
    expect(driver.run({ kind: "back" })).toEqual({ ok: true });
    expect(driver.run({ kind: "forward" })).toEqual({ ok: true });
    expect([back.mock.calls.length, forward.mock.calls.length]).toEqual([1, 1]);
  });
});

describe("focus", () => {
  test("the user's focus outside the app is put back, and a later key still reaches the app", () => {
    const at = page(`<button id="b">x</button><input id="field" />`);
    const typing = composer();
    const inComposer = record(typing, ["keydown", "input"]);

    driver.run({ kind: "click", target: at("b") });
    expect(document.activeElement).toBe(typing);
    driver.run({ kind: "fill", target: at("field"), text: "x" });
    expect(document.activeElement).toBe(typing);

    // The app's focus was the field: a targetless key goes there, never to the composer.
    const inField = record(at("field"), ["keydown"]);
    driver.run({ kind: "press", key: "Enter" });
    expect(inField).toEqual(["keydown"]);
    expect(inComposer).toEqual([]);
    expect(document.activeElement).toBe(typing);
  });

  test("focus the app moves after the step is put back once its effects settled; a later key reaches it", () => {
    const at = page(`<button id="open">Open</button><input id="title" />`);
    const typing = composer();
    // A dialog that focuses its field a task after the click, as a framework's effect does.
    at("open").addEventListener("click", () => setTimeout(() => at("title").focus(), 0));
    vi.useFakeTimers();
    driver.run({ kind: "click", target: at("open") });
    expect(document.activeElement).toBe(typing);
    vi.advanceTimersByTime(1);
    expect(document.activeElement).toBe(at("title"));
    driver.restoreFocus();
    expect(document.activeElement).toBe(typing);
    const inTitle = record(at("title"), ["keydown"]);
    driver.run({ kind: "press", key: "Escape" });
    expect(inTitle).toEqual(["keydown"]);
    expect(document.activeElement).toBe(typing);
    // With no user focus outside the app before the step, the app keeps its focus.
    typing.blur();
    driver.run({ kind: "click", target: at("open") });
    vi.advanceTimersByTime(1);
    driver.restoreFocus();
    expect(document.activeElement).toBe(at("title"));
  });

  test.each([
    ["a listbox", `<ul id="popup" role="listbox" tabindex="0"><li role="option">high</li></ul>`],
    ["a menu", `<div role="menu"><button id="popup" role="menuitem">Edit</button></div>`],
    ["an expanded combobox", `<input id="popup" role="combobox" aria-expanded="true" />`],
  ])("an open popup the step focused keeps focus: %s closes when focus leaves it", (_, popup) => {
    const at = page(`<button id="open">Priority</button>`);
    const typing = composer();
    // A select's list in a portal, focused a task after the press that opened it.
    const layer = document.body.appendChild(document.createElement("div"));
    at("open").addEventListener("click", () =>
      setTimeout(() => {
        layer.innerHTML = popup;
        document.getElementById("popup")!.focus();
      }, 0),
    );
    vi.useFakeTimers();
    driver.run({ kind: "click", target: at("open") });
    expect(document.activeElement).toBe(typing);
    vi.advanceTimersByTime(1);
    driver.restoreFocus();
    expect(document.activeElement).toBe(document.getElementById("popup"));
  });

  test("focus inside the app, a portal of it included, stays where the step puts it", () => {
    const at = page(`<input id="first" /><input id="second" />`);
    const dialog = document.body.appendChild(document.createElement("div"));
    dialog.innerHTML = `<input id="title" /><button id="create">Create</button>`;
    const create = document.getElementById("create")!;

    at("first").focus();
    driver.run({ kind: "fill", target: at("second"), text: "x" });
    expect(document.activeElement).toBe(at("second"));

    document.getElementById("title")!.focus();
    driver.run({ kind: "click", target: create });
    expect(document.activeElement).toBe(create);
  });

  test("the app is the mount and body-level portal content, minus the excluded roots", () => {
    const at = page(`<p id="inside">x</p><div data-chat><p id="chat">x</p></div>`);
    const portal = document.body.appendChild(document.createElement("div"));
    portal.innerHTML = `<p id="dialog">x</p>`;
    const helm = document.body.appendChild(document.createElement("div"));
    helm.setAttribute("data-helm-overlay", "");
    helm.innerHTML = `<p id="helm">x</p>`;
    // What a chat portals to the body belongs to the chat: Solid marks where it was rendered.
    const tooltip = document.body.appendChild(document.createElement("div")) as HTMLElement & {
      _$host?: Node;
    };
    tooltip._$host = at("chat");

    expect(inPageApp(mount, at("inside"))).toBe(true);
    expect(inPageApp(mount, mount)).toBe(true);
    expect(inPageApp(mount, document.getElementById("dialog")!)).toBe(true);
    expect(inPageApp(mount, at("chat"))).toBe(false);
    expect(inPageApp(mount, document.getElementById("helm")!)).toBe(false);
    expect(inPageApp(mount, tooltip)).toBe(false);
    expect(inPageApp(mount, document.body)).toBe(false);
    expect(inPageApp(mount, document.documentElement)).toBe(false);
  });
});

describe("hover selectors", () => {
  test("only the pseudo-class is replaced", () => {
    const H = "[data-karst-hover]";
    for (const [selector, twin] of [
      [".a:hover", `.a${H}`],
      [".hover\\:bg-accent:hover", `.hover\\:bg-accent${H}`],
      [".row:hover .cell", `.row${H} .cell`],
      ["a:hover > b", `a${H} > b`],
      ["&:hover", `&${H}`],
      [".a:hover, .b:focus", `.a${H}, .b:focus`],
      [".a:hover .b:hover::before", `.a${H} .b${H}::before`],
      ["a:not(:hover)", `a:not(${H})`],
      [":is(.group:HOVER) *", `:is(.group${H}) *`],
      ['a[title=":hover"]:hover', `a[title=":hover"]${H}`],
    ] as const)
      expect(hoverTwinSelector(selector), selector).toBe(twin);
    for (const selector of [
      ".enabled\\:hover\\:bg-accent",
      ".hover\\:bg-accent",
      'a[title=":hover"]',
      "a[title=':hover \\' :hover']",
      ".a:hovered",
      ".a::hover",
      ".a:focus",
    ])
      expect(hoverTwinSelector(selector), selector).toBeNull();
  });

  const sheetOf = (css: string): CSSStyleSheet => {
    const style = document.createElement("style");
    style.textContent = css;
    document.head.appendChild(style);
    return style.sheet!;
  };
  /** Every style rule's selector, nested ones included, in order. */
  const selectors = (rules: CSSRuleList): string[] =>
    Array.from(rules).flatMap((rule) => {
      const { selectorText, cssRules } = rule as Partial<CSSStyleRule>;
      return [
        ...(selectorText === undefined ? [] : [selectorText]),
        ...(cssRules === undefined ? [] : selectors(cssRules)),
      ];
    });

  test("the pass extends every rule that uses :hover, nested ones included, and moves no rule", () => {
    const sheet = sheetOf(`
      .plain { color: red }
      .a:hover { color: red }
      .hover\\:bg-accent:hover { color: red }
      .enabled\\:hover\\:bg-accent { &:enabled { &:hover { @media (hover: hover) { color: red } } } }
      @media (min-width: 1px) { .m:hover > b { color: red } }
      @layer utilities { .x { color: red } .row:hover .cell { color: red } .y { color: red } }
      @supports (display: grid) { .s:hover { color: red } }
    `);
    const layer = sheet.cssRules[5] as CSSLayerBlockRule;
    const positions = Array.from(layer.cssRules);

    // `rules` also counts the grouping rules and, where the engine makes one, a nested
    // declarations rule: its exact value is the engine's.
    expect(twinHoverRules(document)).toMatchObject({ twinned: 6, unreadable: 0, failed: 0 });

    expect(selectors(sheet.cssRules)).toEqual([
      ".plain",
      ".a:hover, .a[data-karst-hover]",
      ".hover\\:bg-accent:hover, .hover\\:bg-accent[data-karst-hover]",
      ".enabled\\:hover\\:bg-accent",
      "&:enabled",
      "&:hover, &[data-karst-hover]",
      ".m:hover > b, .m[data-karst-hover] > b",
      ".x",
      ".row:hover .cell, .row[data-karst-hover] .cell",
      ".y",
      ".s:hover, .s[data-karst-hover]",
    ]);
    // The style registry addresses a layer's children by position: each rule is where it was.
    expect(sheet.cssRules).toHaveLength(7);
    expect(Array.from(layer.cssRules)).toEqual(positions);
    // The declarations are the rule's own: the added selector applies exactly them.
    expect((sheet.cssRules[1] as CSSStyleRule).style.color).toBe("red");
  });

  test("a second pass changes nothing; a sheet added later is extended by the next pass", () => {
    const first = sheetOf(`.a:hover { color: red } .b { &:hover { color: red } }`);
    expect(twinHoverRules(document).twinned).toBe(2);
    const once = selectors(first.cssRules);

    expect(twinHoverRules(document)).toEqual({ rules: 3, twinned: 0, unreadable: 0, failed: 0 });
    expect(selectors(first.cssRules)).toEqual(once);

    const second = sheetOf(`.late:hover { color: red }`);
    // A rule inserted into a sheet the pass already read, as the style registry inserts them.
    first.insertRule(`.inserted:hover { color: red }`, 1);
    expect(twinHoverRules(document)).toEqual({ rules: 5, twinned: 2, unreadable: 0, failed: 0 });
    expect(selectors(second.cssRules)).toEqual([".late:hover, .late[data-karst-hover]"]);
    expect(selectors(first.cssRules)).toEqual([
      once[0],
      ".inserted:hover, .inserted[data-karst-hover]",
      once[1],
      once[2],
    ]);
    expect(twinHoverRules(document).twinned).toBe(0);
  });

  test("adopted sheets are read; an unreadable sheet and a refused selector are counted", () => {
    // jsdom has no `adoptedStyleSheets` and parses selectors more loosely than a browser, so the
    // sheets here are stand-ins: a browser ignores a selector list it cannot parse, as
    // `::-webkit-scrollbar-thumb[data-karst-hover]` is (no attribute selector after a pseudo-element).
    const refused = {
      get selectorText(): string {
        return ".bar::-webkit-scrollbar-thumb:hover";
      },
      set selectorText(_ignored: string) {},
    };
    const adopted = { cssRules: [{ selectorText: ".adopted:hover" }, refused] };
    const crossOrigin = {
      get cssRules(): never {
        throw new DOMException("cannot read rules", "SecurityError");
      },
    };
    Object.defineProperty(document, "adoptedStyleSheets", {
      configurable: true,
      value: [adopted, crossOrigin],
    });
    try {
      expect(twinHoverRules(document)).toEqual({ rules: 2, twinned: 1, unreadable: 1, failed: 1 });
      expect(adopted.cssRules[0]!.selectorText).toBe(".adopted:hover, .adopted[data-karst-hover]");
    } finally {
      delete (document as { adoptedStyleSheets?: unknown }).adoptedStyleSheets;
    }
  });
});

describe("hover", () => {
  const CROSSINGS = [
    "pointerover",
    "pointerenter",
    "mouseover",
    "mouseenter",
    "pointermove",
    "pointerout",
    "pointerleave",
    "mouseout",
    "mouseleave",
  ];
  /** Each crossing as `type@id`, where it was dispatched (not where it bubbled to). */
  const crossings = (elements: readonly Element[]): string[] => {
    const seen: string[] = [];
    for (const element of elements)
      for (const type of CROSSINGS)
        element.addEventListener(type, (event) => {
          if (event.target === element) seen.push(`${type}@${element.id}`);
        });
    return seen;
  };

  test("marks the element and its ancestors, extends the rules, and enters from the outside in", () => {
    const style = document.head.appendChild(document.createElement("style"));
    style.textContent = `.row:hover .cell { color: red }`;
    const at = page(
      `<table id="table"><tbody><tr id="row" class="row"><td id="cell" class="cell">x</td></tr></tbody></table><p id="other">y</p>`,
    );
    const seen = crossings([at("row"), at("cell")]);

    expect(driver.run({ kind: "hover", target: at("cell") })).toEqual({ ok: true });

    const marked = Array.from(document.querySelectorAll(`[${PAGE_HOVER_ATTRIBUTE}]`));
    expect(marked).toEqual([
      document.documentElement,
      document.body,
      mount,
      at("table"),
      at("row").parentElement,
      at("row"),
      at("cell"),
    ]);
    expect(at("other").hasAttribute(PAGE_HOVER_ATTRIBUTE)).toBe(false);
    expect((style.sheet!.cssRules[0] as CSSStyleRule).selectorText).toBe(
      ".row:hover .cell, .row[data-karst-hover] .cell",
    );
    expect(at("cell").matches(".row[data-karst-hover] .cell")).toBe(true);
    expect(seen).toEqual([
      "pointerover@cell",
      "pointerenter@row",
      "pointerenter@cell",
      "mouseover@cell",
      "mouseenter@row",
      "mouseenter@cell",
      "pointermove@cell",
    ]);
  });

  test("lasts until the next step: the attribute goes and the pointer leaves from the inside out", () => {
    const at = page(`<div id="row"><button id="cell">x</button></div><input id="field" />`);
    driver.run({ kind: "hover", target: at("cell") });
    const seen = crossings([at("row"), at("cell")]);

    driver.run({ kind: "fill", target: at("field"), text: "x" });

    expect(document.querySelectorAll(`[${PAGE_HOVER_ATTRIBUTE}]`)).toHaveLength(0);
    expect(seen).toEqual([
      "pointerout@cell",
      "pointerleave@cell",
      "pointerleave@row",
      "mouseout@cell",
      "mouseleave@cell",
      "mouseleave@row",
    ]);
  });

  test("clearHover ends it when the request ends, also for an element that left the document", () => {
    const at = page(`<div id="row"><button id="cell">x</button></div>`);
    driver.run({ kind: "hover", target: at("cell") });
    const cell = at("cell");
    const seen = crossings([at("row"), cell]);
    cell.remove();

    driver.clearHover();
    driver.clearHover();

    expect(document.querySelectorAll(`[${PAGE_HOVER_ATTRIBUTE}]`)).toHaveLength(0);
    expect(cell.hasAttribute(PAGE_HOVER_ATTRIBUTE)).toBe(false);
    // The pointer is over what is left: the row.
    expect(seen).toEqual(["pointerout@row", "pointerleave@row", "mouseout@row", "mouseleave@row"]);
  });
});

describe("settle", () => {
  /** The shell's idle wait (`project-browser-transport.ts`, `whenIdle`) over a call counter. */
  function port() {
    let loading = 0;
    const waiters = new Set<() => void>();
    return {
      waiters,
      begin: () => void (loading += 1),
      end(): void {
        loading -= 1;
        if (loading === 0) for (const waiter of [...waiters]) waiter();
      },
      whenIdle(wake: () => void): () => void {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const idle = (): void => {
          waiters.delete(idle);
          timer = setTimeout(() => {
            timer = undefined;
            if (loading === 0) wake();
            else waiters.add(idle);
          }, 0);
        };
        if (loading === 0) idle();
        else waiters.add(idle);
        return () => {
          clearTimeout(timer);
          waiters.delete(idle);
        };
      },
    };
  }

  // The fake clock gives a zero-delay timer set during a tick 1 ms, so each wake of the port and
  // each look costs one: the cases read a result a few milliseconds after its time.
  beforeEach(() => void vi.useFakeTimers());

  /**
   * Starts a settle wait at fake time 0; `at(ms)` advances to that time and answers the result so
   * far. `step`: run first with its reaction watch requested (the app at rest), the watch handed
   * to the wait; the port's calls are `calls`.
   */
  function settling(
    state: { route?: boolean; fenced?: boolean; arrived?: boolean } = {},
    step?: { readonly run: PageStep; readonly calls?: ReturnType<typeof port> },
  ) {
    const calls = step?.calls ?? port();
    if (step !== undefined) expect(driver.run(step.run, { atRest: true })).toEqual({ ok: true });
    const reaction = step === undefined ? undefined : driver.takeReaction();
    let result: PageSettleResult | undefined;
    let now = 0;
    void settlePage({
      mount,
      whenIdle: calls.whenIdle,
      routeAttemptOpen: () => state.route === true,
      fenced: () => state.fenced === true,
      ...(state.arrived === undefined ? {} : { arrived: () => state.arrived === true }),
      ...(reaction === undefined ? {} : { reaction }),
    }).then((value) => (result = value));
    return {
      calls,
      state,
      async at(ms: number): Promise<PageSettleResult | undefined> {
        await vi.advanceTimersByTimeAsync(ms - now);
        now = ms;
        return result;
      },
    };
  }
  /**
   * Counts what the code under test leaves connected from here on: mutation observers, and the
   * window's `input`, `change` and `toggle` listeners.
   */
  function tracking(): () => number {
    const observers = new Set<MutationObserver>();
    const Native = globalThis.MutationObserver;
    class Tracked extends Native {
      override observe(target: Node, options?: MutationObserverInit): void {
        observers.add(this);
        super.observe(target, options);
      }
      override disconnect(): void {
        observers.delete(this);
        super.disconnect();
      }
    }
    vi.stubGlobal("MutationObserver", Tracked);
    disposers.push(() => vi.unstubAllGlobals());
    const view = document.defaultView!;
    const added = vi.spyOn(view, "addEventListener");
    const removed = vi.spyOn(view, "removeEventListener");
    const values = (spy: typeof added): number =>
      spy.mock.calls.filter(([type]) => ["input", "change", "toggle"].includes(type)).length;
    return () => observers.size + values(added) - values(removed);
  }
  /** Changes `element` every 40 ms from now on: a clock, an animation driven by script. */
  const ticking = (element: Element): void => {
    let tick = 0;
    setInterval(() => (element.textContent = String((tick += 1))), 40);
  };

  test("an app at rest settles after the quiet time, not before", async () => {
    const wait = settling();
    expect(await wait.at(99)).toBeUndefined();
    expect(await wait.at(105)).toEqual({ settled: true });
    expect(wait.calls.waiters.size).toBe(0);
  });

  test("calls: a server call in flight is waited for; one that never ends is named", async () => {
    const wait = settling();
    wait.calls.begin();
    expect(await wait.at(700)).toBeUndefined();
    wait.calls.end();
    expect(await wait.at(705)).toEqual({ settled: true });

    const stuck = settling();
    stuck.calls.begin();
    expect(await stuck.at(4999)).toBeUndefined();
    expect(await stuck.at(5005)).toEqual({ settled: false, pending: ["calls"] });
    expect(stuck.calls.waiters.size).toBe(0);
  });

  test("route and fenced: each is waited for, and named when it stays", async () => {
    const wait = settling({ route: true });
    expect(await wait.at(1000)).toBeUndefined();
    wait.state.route = false;
    // The quiet time runs from the last look that saw the route open.
    expect(await wait.at(1060)).toBeUndefined();
    expect(await wait.at(1160)).toEqual({ settled: true });

    expect(await settling({ route: true }).at(5005)).toEqual({
      settled: false,
      pending: ["route"],
    });
    expect(await settling({ fenced: true }).at(5005)).toEqual({
      settled: false,
      pending: ["fenced"],
    });
    const both = settling({ route: true, fenced: true });
    both.calls.begin();
    expect(await both.at(5005)).toEqual({ settled: false, pending: ["calls", "route", "fenced"] });
  });

  // BUGS #6612: a Router takes the click, holds the old view while its navigation is pending, and
  // commits the new view a little after the navigation settles. The quiet time starts over when the
  // route attempt closes, so the wait sees that commit and the next step finds the new page.
  test("a route attempt that closes restarts the quiet time: a view committed after it is waited for, and a fill on it runs", async () => {
    const at = page(`<button id="send">Send a message</button>`);
    const state = { route: false };
    at("send").addEventListener("click", () => {
      state.route = true;
      setTimeout(() => (state.route = false), 300);
      setTimeout(() => page(`<input id="message" aria-label="Message Carla" />`), 330);
    });
    const wait = settling(state, { run: { kind: "click", target: at("send") } });
    expect(await wait.at(320)).toBeUndefined();
    expect(await wait.at(420)).toBeUndefined();
    expect(await wait.at(440)).toEqual({ settled: true, reacted: true });
    const input = document.getElementById("message") as HTMLInputElement;
    expect(driver.run({ kind: "fill", target: input, text: "Hello" })).toEqual({ ok: true });
    expect(input.value).toBe("Hello");
  });

  test("a navigation not arrived is a route pending, within the same bound", async () => {
    const wait = settling({ arrived: false });
    expect(await wait.at(1000)).toBeUndefined();
    wait.state.arrived = true;
    expect(await wait.at(1160)).toEqual({ settled: true });
    expect(await settling({ arrived: false }).at(5005)).toEqual({
      settled: false,
      pending: ["route"],
    });
  });

  test("mutations: each one restarts the quiet time, in the mount or in a portal of the app", async () => {
    const at = page(`<p id="p">x</p>`);
    const dialog = document.body.appendChild(document.createElement("div"));
    const wait = settling();
    await wait.at(60);
    at("p").textContent = "y";
    expect(await wait.at(159)).toBeUndefined();
    expect(await wait.at(170)).toEqual({ settled: true });

    const inPortal = settling();
    await inPortal.at(60);
    dialog.setAttribute("data-closed", "");
    await inPortal.at(150);
    // The dialog leaves the body: a record on the body, whose removed node is the app's.
    dialog.remove();
    expect(await inPortal.at(249)).toBeUndefined();
    expect(await inPortal.at(260)).toEqual({ settled: true });
  });

  test("mutations in an excluded root do not count: a chat in the app streams the agent's words", async () => {
    const at = page(`<div data-chat><p id="words">x</p></div>`);
    ticking(at("words"));
    const helm = document.createElement("div");
    helm.setAttribute("data-helm-overlay", "");
    const wait = settling();
    await wait.at(60);
    document.body.appendChild(helm);
    expect(await wait.at(99)).toBeUndefined();
    expect(await wait.at(105)).toEqual({ settled: true });
  });

  test("the cap: an app that never stops changing settles 500 ms after the rest holds", async () => {
    const at = page(`<p id="clock">0</p>`);
    ticking(at("clock"));
    const wait = settling();
    expect(await wait.at(499)).toBeUndefined();
    expect(await wait.at(510)).toEqual({ settled: true });

    // The cap counts from when calls, route and fence hold, not from the step.
    const late = settling();
    late.calls.begin();
    await late.at(1000);
    late.calls.end();
    expect(await late.at(1499)).toBeUndefined();
    expect(await late.at(1510)).toEqual({ settled: true });
  });

  test("a call that begins after the app looked at rest restarts both waits", async () => {
    const at = page(`<p id="list">loading</p>`);
    const wait = settling();
    await wait.at(50);
    wait.calls.begin();
    await wait.at(1000);
    // The answer renders, then the call ends: the app gets its quiet time again.
    at("list").textContent = "three rows";
    wait.calls.end();
    expect(await wait.at(1095)).toBeUndefined();
    expect(await wait.at(1110)).toEqual({ settled: true });
  });

  test("mutations are named when the bound ends inside the capped wait", async () => {
    const at = page(`<p id="clock">0</p>`);
    ticking(at("clock"));
    const wait = settling({ route: true });
    await wait.at(4900);
    wait.state.route = false;
    expect(await wait.at(5005)).toEqual({ settled: false, pending: ["mutations"] });
  });

  describe("whether the app reacted to the step", () => {
    test("a click whose handler changes the app as it runs reacted; one with no handler did not; the wait answers as before", async () => {
      const at = page(
        `<button id="b">Add</button><button id="still">Nothing</button><p id="out"></p>`,
      );
      at("b").addEventListener("click", () => (at("out").textContent = "added"));
      // Changed during the dispatch, before the settle wait's own watch begins.
      const changed = settling({}, { run: { kind: "click", target: at("b") } });
      expect(await changed.at(99)).toBeUndefined();
      expect(await changed.at(105)).toEqual({ settled: true, reacted: true });

      const still = settling({}, { run: { kind: "click", target: at("still") } });
      expect(await still.at(99)).toBeUndefined();
      expect(await still.at(105)).toEqual({ settled: true, reacted: false });
    });

    test("a Solid handler whose update lands on the flush after the dispatch reacted", async () => {
      const [count, setCount] = createSignal(0);
      disposers.push(
        render(
          () => (
            <button id="add" onClick={() => setCount((value) => value + 1)}>
              {count()}
            </button>
          ),
          mount,
        ),
      );
      const wait = settling(
        {},
        { run: { kind: "click", target: document.getElementById("add")! } },
      );
      expect(await wait.at(105)).toEqual({ settled: true, reacted: true });
      expect(document.getElementById("add")!.textContent).toBe("1");
    });

    test("a change only in an excluded root is no reaction: Helm's dock, a chat, the agent frame", async () => {
      const at = page(`<button id="b">Ask</button><div data-chat><p id="words"></p></div>`);
      const dock = document.body.appendChild(document.createElement("div"));
      dock.setAttribute("data-helm-dock", "");
      const frame = document.body.appendChild(document.createElement("div"));
      frame.setAttribute("data-agent-frame", "");
      at("b").addEventListener("click", () => {
        dock.textContent = "busy";
        dock.appendChild(document.createElement("section"));
        at("words").textContent = "thinking";
        frame.setAttribute("data-step", "2");
        frame.appendChild(document.createElement("span"));
      });
      const excluded = settling({}, { run: { kind: "click", target: at("b") } });
      expect(await excluded.at(105)).toEqual({ settled: true, reacted: false });
    });

    test("a body-level portal entering is a reaction", async () => {
      const at = page(`<button id="b">Add plant</button>`);
      at("b").addEventListener("click", () =>
        document.body.appendChild(document.createElement("div")),
      );
      const wait = settling({}, { run: { kind: "click", target: at("b") } });
      expect(await wait.at(105)).toEqual({ settled: true, reacted: true });
    });

    test("a toggle event from app content is a reaction: a popover a popovertarget button opened writes no record", async () => {
      const at = page(`<button id="b">Menu</button><div id="menu">Items</div>`);
      // jsdom has no popover: the browser fires a toggle, which does not bubble, and writes nothing.
      at("b").addEventListener("click", () =>
        setTimeout(() => at("menu").dispatchEvent(new Event("toggle")), 10),
      );
      const wait = settling({}, { run: { kind: "click", target: at("b") } });
      expect(await wait.at(105)).toEqual({ settled: true, reacted: true });
    });

    test("a live announcer's words are no reaction, and do not restart the quiet time", async () => {
      const at = page(`<button id="b">Nothing</button>`);
      // Kobalte's announcer, a body-level region it keeps, written and cleared later.
      const announcer = document.body.appendChild(document.createElement("div"));
      announcer.setAttribute("data-live-announcer", "true");
      const region = announcer.appendChild(document.createElement("div"));
      at("b").addEventListener("click", () =>
        setTimeout(() => region.appendChild(document.createElement("div")), 60),
      );
      const wait = settling({}, { run: { kind: "click", target: at("b") } });
      expect(await wait.at(105)).toEqual({ settled: true, reacted: false });
      // Its entering the body counts no more than its words.
      const entering = settling({}, { run: { kind: "click", target: at("b") } });
      await entering.at(50);
      const another = document.createElement("div");
      another.setAttribute("data-live-announcer", "true");
      document.body.appendChild(another);
      expect(await entering.at(105)).toEqual({ settled: true, reacted: false });
      // Only a body child is the announcer: one the app renders inside the mount is its content.
      const inner = mount.appendChild(document.createElement("p"));
      inner.setAttribute("data-live-announcer", "true");
      at("b").addEventListener("click", () => (inner.textContent = "3 results"));
      const own = settling({}, { run: { kind: "click", target: at("b") } });
      expect(await own.at(105)).toEqual({ settled: true, reacted: true });
      // Nor is one the app portals into the body: Solid's Portal tags its nodes with `_$host`.
      const quiet = page(`<button id="q">Nothing</button>`);
      const portalled = document.createElement("div");
      portalled.setAttribute("data-live-announcer", "true");
      Object.defineProperty(portalled, "_$host", { get: () => mount, configurable: true });
      const opening = settling({}, { run: { kind: "click", target: quiet("q") } });
      await opening.at(50);
      document.body.appendChild(portalled);
      expect(await opening.at(155)).toEqual({ settled: true, reacted: true });
      const words = settling({}, { run: { kind: "click", target: quiet("q") } });
      await words.at(50);
      portalled.textContent = "Saved";
      expect(await words.at(155)).toEqual({ settled: true, reacted: true });
    });

    test("a value the click changed is a reaction: a native checkbox, its label, a radio", async () => {
      const at = page(
        `<input id="box" type="checkbox" /><label id="named" for="other">Water</label>
         <input id="other" type="checkbox" /><input id="radio" type="radio" name="r" />`,
      );
      for (const id of ["box", "named", "radio"]) {
        const wait = settling({}, { run: { kind: "click", target: at(id) } });
        expect(await wait.at(105), id).toEqual({ settled: true, reacted: true });
      }
      expect(
        [at("box"), at("other"), at("radio")].map((box) => (box as HTMLInputElement).checked),
      ).toEqual([true, true, true]);
    });

    test("an input or change event, or a value change, outside the app is no reaction", async () => {
      const at = page(`<button id="b">Send</button>`);
      const chat = document.body.appendChild(document.createElement("div"));
      chat.setAttribute("data-chat", "");
      const composer = chat.appendChild(document.createElement("textarea"));
      at("b").addEventListener("click", () => {
        composer.value = "draft";
        composer.dispatchEvent(new Event("input", { bubbles: true }));
        composer.dispatchEvent(new Event("change", { bubbles: true }));
      });
      const wait = settling({}, { run: { kind: "click", target: at("b") } });
      expect(await wait.at(105)).toEqual({ settled: true, reacted: false });
    });

    test("an attribute the click wrote on <html> or <body> is a reaction: a dark-mode toggle", async () => {
      const at = page(`<button id="theme">Dark</button><button id="lock">Lock</button>`);
      at("theme").addEventListener("click", () =>
        document.documentElement.classList.toggle("dark"),
      );
      at("lock").addEventListener("click", () =>
        document.body.setAttribute("data-scroll-locked", ""),
      );
      try {
        for (const id of ["theme", "lock"]) {
          const wait = settling({}, { run: { kind: "click", target: at(id) } });
          expect(await wait.at(105), id).toEqual({ settled: true, reacted: true });
        }
      } finally {
        document.documentElement.classList.remove("dark");
        document.body.removeAttribute("data-scroll-locked");
      }
    });

    test("a step that ends a hover opens no watch: what the app does as the pointer leaves is not the step's", async () => {
      const [tip, setTip] = createSignal(false);
      disposers.push(
        render(
          () => (
            <>
              <button id="row" onMouseEnter={() => setTip(true)} onMouseLeave={() => setTip(false)}>
                Row
              </button>
              <p id="tip">{tip() ? "tooltip" : ""}</p>
              <button id="dead">Nothing</button>
            </>
          ),
          mount,
        ),
      );
      const at = (id: string) => document.getElementById(id)!;
      expect(driver.run({ kind: "hover", target: at("row") }, { atRest: true })).toEqual({
        ok: true,
      });
      flush();
      expect(at("tip").textContent).toBe("tooltip");
      const wait = settling({}, { run: { kind: "click", target: at("dead") } });
      const result = await wait.at(105);
      expect(at("tip").textContent).toBe("");
      expect(result).toEqual({ settled: true });
      expect(result).not.toHaveProperty("reacted");
    });

    test("pageAtRest: no call in flight and no route attempt open, answered within one task", async () => {
      const calls = port();
      const ask = async (route = false): Promise<boolean> => {
        const answer = pageAtRest({ whenIdle: calls.whenIdle, routeAttemptOpen: () => route });
        await vi.advanceTimersByTimeAsync(2);
        return answer;
      };
      expect(await ask()).toBe(true);
      expect(await ask(true)).toBe(false);
      calls.begin();
      expect(await ask()).toBe(false);
      expect(calls.waiters.size).toBe(0);
      calls.end();
      expect(await ask()).toBe(true);
    });

    test("pageAtRest: a route attempt that opens before the wake is not at rest; a wake during registration answers", async () => {
      const calls = port();
      let route = false;
      const late = pageAtRest({ whenIdle: calls.whenIdle, routeAttemptOpen: () => route });
      route = true;
      await vi.advanceTimersByTimeAsync(2);
      expect(await late).toBe(false);

      // A double that wakes at once, during the call that registers it.
      let cancelled = 0;
      const eager = pageAtRest({
        whenIdle: (wake) => {
          wake();
          return () => void (cancelled += 1);
        },
        routeAttemptOpen: () => false,
      });
      await vi.advanceTimersByTimeAsync(2);
      expect(await eager).toBe(true);
      expect(cancelled).toBe(1);
    });

    test("a handler that changes only a field's property reacted: select all, clear, a reset button", async () => {
      const [all, setAll] = createSignal(false);
      const [text, setText] = createSignal("Fern");
      disposers.push(
        render(
          () => (
            <>
              <button id="all" onClick={() => setAll(true)}>
                Select all
              </button>
              <input type="checkbox" checked={all()} />
              <input type="checkbox" checked={all()} />
              <input type="checkbox" checked={all()} />
              <button id="clear" onClick={() => setText("")}>
                Clear
              </button>
              <input id="name" value={text()} />
              <form>
                <input id="kept" value="Default" />
                <button id="reset" type="reset">
                  Reset
                </button>
              </form>
            </>
          ),
          mount,
        ),
      );
      flush();
      const at = (id: string) => document.getElementById(id)!;
      const kept = at("kept") as HTMLInputElement;
      kept.value = "Edited";
      for (const id of ["all", "clear", "reset"]) {
        const wait = settling({}, { run: { kind: "click", target: at(id) } });
        expect(await wait.at(105), id).toEqual({ settled: true, reacted: true });
      }
      expect(
        Array.from(
          mount.querySelectorAll<HTMLInputElement>("[type=checkbox]"),
          (box) => box.checked,
        ),
      ).toEqual([true, true, true]);
      expect([(at("name") as HTMLInputElement).value, kept.value]).toEqual(["", "Default"]);
    });

    test("a click whose whole effect may be focus opens no watch: a field, editable content, a field's label", () => {
      const at = page(
        `<input id="text" /><input id="date" type="date" /><textarea id="area"></textarea>
         <select id="s"><option>A</option></select>
         <div contenteditable="true"><p id="inside">Notes</p></div>
         <label id="named" for="text">Name <b id="bold">*</b></label>
         <input id="box" type="checkbox" /><input id="go" type="submit" />`,
      );
      for (const id of ["text", "date", "area", "s", "inside", "named", "bold"]) {
        expect(driver.run({ kind: "click", target: at(id) }, { atRest: true }), id).toEqual({
          ok: true,
        });
        expect(driver.takeReaction(), id).toBeUndefined();
      }
      for (const id of ["box", "go"]) {
        driver.run({ kind: "click", target: at(id) }, { atRest: true });
        const watch = driver.takeReaction();
        expect(watch, id).toBeDefined();
        watch!.close();
      }
    });

    test("with an earlier call in flight the step is not at rest: no watch, the answer is absent", async () => {
      const at = page(`<button id="b">Nothing</button>`);
      const calls = port();
      calls.begin();
      const atRest = pageAtRest({ whenIdle: calls.whenIdle, routeAttemptOpen: () => false });
      await vi.advanceTimersByTimeAsync(2);
      expect(driver.run({ kind: "click", target: at("b") }, { atRest: await atRest })).toEqual({
        ok: true,
      });
      expect(driver.takeReaction()).toBeUndefined();
    });

    test("press and submit each get a watch", () => {
      const at = page(
        `<form id="f"><input id="field" /><button id="b" type="button">Add</button></form>`,
      );
      at("f").addEventListener("submit", (event) => event.preventDefault());
      const steps: PageStep[] = [
        { kind: "press", key: "Enter", target: at("field") },
        { kind: "submit", target: at("field") },
        { kind: "click", target: at("b") },
      ];
      for (const step of steps) {
        expect(driver.run(step, { atRest: true }), step.kind).toEqual({ ok: true });
        const watch = driver.takeReaction();
        expect(watch, step.kind).toBeDefined();
        watch!.close();
      }
    });

    test("a fill: the browser's edit is a reaction; a cancelled `beforeinput` the app left unanswered is none", async () => {
      const at = page(
        `<input id="field" /><div id="month" role="spinbutton" contenteditable="true">mm</div>`,
      );
      at("month").addEventListener("beforeinput", (event) => {
        event.preventDefault();
        const digits = (event as InputEvent).data ?? "";
        if (/^\d+$/u.test(digits)) at("month").textContent = digits;
      });
      const steps = [
        { run: { kind: "fill", target: at("field"), text: "x" }, reacted: true },
        { run: { kind: "fill", target: at("month"), text: "12" }, reacted: true },
        { run: { kind: "fill", target: at("month"), text: "December" }, reacted: false },
      ] as const;
      for (const { run, reacted } of steps) {
        const wait = settling({}, { run });
        expect(await wait.at(105), run.text).toEqual({ settled: true, reacted });
      }
    });

    test("absent where it means nothing: a hover, a select, a check, a scroll, a history move, a refused step, no request", async () => {
      const connected = tracking();
      const at = page(
        `<button id="b">x</button><input id="field" /><select id="s"><option>A</option><option>B</option></select>
         <input id="box" type="checkbox" /><button id="off" disabled>x</button>`,
      );
      // A history move's settle waits for its traversal and counts that wait as a reaction.
      const { history } = document.defaultView!;
      vi.spyOn(history, "back").mockImplementation(() => undefined);
      vi.spyOn(history, "forward").mockImplementation(() => undefined);
      const steps: PageStep[] = [
        { kind: "back" },
        { kind: "forward" },
        { kind: "hover", target: at("b") },
        { kind: "select", target: at("s"), option: "B" },
        { kind: "check", target: at("box"), checked: true },
        { kind: "scroll", target: at("b") },
      ];
      for (const step of steps) {
        expect(driver.run(step, { atRest: true }), step.kind).toEqual({ ok: true });
        expect(driver.takeReaction(), step.kind).toBeUndefined();
      }
      expect(driver.run({ kind: "click", target: at("off") }, { atRest: true }).ok).toBe(false);
      expect(driver.takeReaction()).toBeUndefined();
      // Refused at the click point, after the watch opened: closed again.
      const overlay = document.body.appendChild(document.createElement("div"));
      atPoint = overlay;
      expect(driver.run({ kind: "click", target: at("b") }, { atRest: true })).toMatchObject({
        reason: "target-covered",
      });
      expect(driver.takeReaction()).toBeUndefined();
      expect(connected()).toBe(0);
      atPoint = undefined;
      // Not requested: the driver opens nothing.
      expect(driver.run({ kind: "click", target: at("b") })).toEqual({ ok: true });
      expect(driver.takeReaction()).toBeUndefined();
      expect(connected()).toBe(0);
      // Taken once: a settle with no step after it (a navigate) gets none.
      driver.run({ kind: "click", target: at("b") }, { atRest: true });
      expect(driver.takeReaction()?.close()).toBe(false);
      expect(driver.takeReaction()).toBeUndefined();

      const wait = settling({}, { run: { kind: "select", target: at("s"), option: "A" } });
      const result = await wait.at(105);
      expect(result).toEqual({ settled: true });
      expect(result).not.toHaveProperty("reacted");
      expect(connected()).toBe(0);
    });

    test("no watch stays connected: untaken, two runs in a row, after dispose, after its settle", async () => {
      const connected = tracking();
      const at = page(`<button id="b">x</button>`);
      driver.run({ kind: "click", target: at("b") }, { atRest: true });
      expect(connected()).toBeGreaterThan(0);
      const one = connected();
      driver.run({ kind: "click", target: at("b") }, { atRest: true });
      expect(connected()).toBe(one);
      driver.dispose();
      expect(connected()).toBe(0);
      expect(driver.takeReaction()).toBeUndefined();

      const wait = settling({}, { run: { kind: "click", target: at("b") } });
      expect(await wait.at(105)).toEqual({ settled: true, reacted: false });
      expect(connected()).toBe(0);
    });

    test("a wait that runs out answers what it answers without a watch, with reacted beside it", async () => {
      const at = page(`<button id="b">Go</button><p id="clock">0</p>`);
      expect(await settling({ route: true }).at(5005)).toEqual({
        settled: false,
        pending: ["route"],
      });
      const route = settling({ route: true }, { run: { kind: "click", target: at("b") } });
      expect(await route.at(4999)).toBeUndefined();
      expect(await route.at(5005)).toEqual({ settled: false, pending: ["route"], reacted: true });

      const calls = port();
      at("b").addEventListener("click", () => calls.begin(), { once: true });
      const stuck = settling({}, { run: { kind: "click", target: at("b") }, calls });
      expect(await stuck.at(4999)).toBeUndefined();
      expect(await stuck.at(5005)).toEqual({ settled: false, pending: ["calls"], reacted: true });

      ticking(at("clock"));
      const late = settling({ route: true }, { run: { kind: "click", target: at("b") } });
      await late.at(4900);
      late.state.route = false;
      expect(await late.at(5005)).toEqual({
        settled: false,
        pending: ["mutations"],
        reacted: true,
      });
    });
  });
});

describe("interruption", () => {
  test("the user's input is a trusted event aimed at app content", () => {
    const at = page(
      `<button id="b">x</button><div data-chat><textarea id="composer"></textarea></div>`,
    );
    const dialog = document.body.appendChild(document.createElement("div"));
    const helm = document.body.appendChild(document.createElement("div"));
    helm.setAttribute("data-helm", "");
    const trusted = (target: EventTarget | null) => ({ isTrusted: true, target });

    expect(isPageInterruption(mount, trusted(at("b")))).toBe(true);
    expect(isPageInterruption(mount, trusted(dialog))).toBe(true);
    expect(isPageInterruption(mount, { isTrusted: false, target: at("b") })).toBe(false);
    expect(isPageInterruption(mount, trusted(at("composer")))).toBe(false);
    expect(isPageInterruption(mount, trusted(helm))).toBe(false);
    expect(isPageInterruption(mount, trusted(document.body))).toBe(false);
    expect(isPageInterruption(mount, trusted(document))).toBe(false);
    expect(isPageInterruption(mount, trusted(null))).toBe(false);
  });

  test("input in Helm's dock is not the app's, though its portal was rendered from the app's tree", () => {
    // Helm's dock is portaled into `body > [data-helm-dock]` from a Helm root that is itself
    // portaled from the page's tree: following the portal's host alone skips the dock's container.
    const at = page(`<button id="b">x</button><span id="source"></span>`);
    const container = document.body.appendChild(document.createElement("div"));
    container.setAttribute("data-helm-dock", "");
    const dock = container.appendChild(document.createElement("section"));
    Object.assign(dock, { _$host: at("source") });
    const composer = dock.appendChild(document.createElement("textarea"));
    const trusted = (target: EventTarget | null) => ({ isTrusted: true, target });

    expect(isPageInterruption(mount, trusted(composer))).toBe(false);
    expect(isPageInterruption(mount, trusted(at("b")))).toBe(true);
  });

  test("only acting input interrupts: a press on a target, an edit, Enter or Space on a target", () => {
    const at = page(
      `<div id="card"><p id="text">Notes</p><button id="save"><span id="icon">*</span></button>` +
        `<input id="title"><input id="done" type="checkbox"><div id="row"></div></div>`,
    );
    Object.assign(at("row"), { _$$click: () => {} });
    const press = (target: Element) =>
      isPageActInterruption(mount, { isTrusted: true, type: "pointerdown", target });
    const key = (
      target: Element,
      key: string,
      mods: { ctrlKey?: boolean; metaKey?: boolean } = {},
    ) => isPageActInterruption(mount, { isTrusted: true, type: "keydown", target, key, ...mods });

    // A press acts on a target or inside one, not on empty space or text.
    expect(press(at("save"))).toBe(true);
    expect(press(at("icon"))).toBe(true);
    expect(press(at("title"))).toBe(true);
    expect(press(at("row"))).toBe(true);
    expect(press(at("card"))).toBe(false);
    expect(press(at("text"))).toBe(false);

    // Any edit the browser makes acts, whatever key, IME or paste made it.
    expect(
      isPageActInterruption(mount, { isTrusted: true, type: "beforeinput", target: at("title") }),
    ).toBe(true);

    // Enter and Space on a target activate it or submit its form; other keys do not act.
    expect(key(at("save"), "Enter")).toBe(true);
    expect(key(at("done"), " ")).toBe(true);
    expect(key(at("title"), "Enter")).toBe(true);
    for (const still of ["a", "Tab", "Shift", "Control", "Escape", "ArrowLeft", "Home", "F5"])
      expect(key(at("save"), still), still).toBe(false);
    // Ctrl or Meta with Enter is the usual submit shortcut.
    expect(key(at("title"), "Enter", { ctrlKey: true })).toBe(true);
    expect(key(at("save"), "Enter", { metaKey: true })).toBe(true);
    expect(key(at("card"), "Enter")).toBe(false);

    // Untrusted input, and other event types, never do.
    expect(
      isPageActInterruption(mount, { isTrusted: false, type: "pointerdown", target: at("save") }),
    ).toBe(false);
    expect(
      isPageActInterruption(mount, { isTrusted: false, type: "beforeinput", target: at("title") }),
    ).toBe(false);
    expect(
      isPageActInterruption(mount, { isTrusted: true, type: "click", target: at("save") }),
    ).toBe(false);
  });

  test("a press that reaches no element under an app's open overlay is the person's press in the app", () => {
    page(`<button id="b">x</button>`);
    const press = { isTrusted: true, type: "pointerdown", target: document.documentElement };
    // No overlay: a press on the root is outside the app.
    expect(isPageActInterruption(mount, press)).toBe(false);
    // An app's overlay takes no pointer during a run, and its modal blocks the page's pointer: a
    // press on the page behind it lands on the root.
    const overlay = document.body.appendChild(document.createElement("div"));
    overlay.setAttribute("data-catalog-overlay", "");
    const dialog = overlay.appendChild(document.createElement("div"));
    dialog.setAttribute("role", "dialog");
    expect(isPageActInterruption(mount, press)).toBe(true);
    expect(isPageActInterruption(mount, { ...press, type: "keydown", key: "Enter" })).toBe(false);
    // Under Helm's own dialog it is not.
    dialog.setAttribute("data-helm-overlay", "");
    expect(isPageActInterruption(mount, press)).toBe(false);
  });

  test("a running element picker takes presses, which neither interrupt nor touch; keys and edits still act", () => {
    const at = page(`<button id="b">x</button><input id="field">`);
    const picker = document.body.appendChild(document.createElement("div"));
    picker.setAttribute("data-helm-element-picker", "hover");
    const press = { isTrusted: true, type: "pointerdown", target: at("b") };
    const edit = { isTrusted: true, type: "beforeinput", target: at("field") };
    expect(isPageActInterruption(mount, press)).toBe(false);
    // Hold-to-pick: Ctrl starts the picker and V pastes into the field while it runs.
    expect(isPageActInterruption(mount, edit)).toBe(true);
    expect(isPageActInterruption(mount, { ...press, type: "keydown", key: "Enter" })).toBe(true);

    const added = vi.spyOn(document.defaultView!, "addEventListener");
    const watch = watchPageInterruption(mount);
    const listener = added.mock.calls[0]![1] as (event: unknown) => void;
    listener(press);
    expect([watch.takeTouched(), watch.interrupted()]).toEqual([false, false]);
    listener(edit);
    expect([watch.takeTouched(), watch.interrupted()]).toEqual([true, true]);
    watch.dispose();

    // Another overlay (picks, Structure's renderings) is not a running picker.
    picker.setAttribute("data-helm-element-picker", "selection");
    expect(isPageActInterruption(mount, press)).toBe(true);
  });

  test("the watch hears pointerdown, keydown and beforeinput in the capture phase, and the driver's own events do not trip it", () => {
    const at = page(`<button id="b">x</button><input id="field">`);
    const view = document.defaultView!;
    const added = vi.spyOn(view, "addEventListener");
    const removed = vi.spyOn(view, "removeEventListener");
    const watch = watchPageInterruption(mount);
    const heard = [
      ["pointerdown", true],
      ["keydown", true],
      ["beforeinput", true],
    ];
    expect(added.mock.calls.map(([type, , capture]) => [type, capture])).toEqual(heard);

    // Every event a script dispatches is untrusted: a whole driven press, key and fill change nothing.
    driver.run({ kind: "click", target: at("b") });
    driver.run({ kind: "press", key: "Enter", target: at("b") });
    driver.run({ kind: "fill", target: at("field"), text: "typed" });
    expect([watch.takeTouched(), watch.interrupted()]).toEqual([false, false]);

    // The listener reads the event through the predicate. Input that does not act touches focus
    // until the next take; a trusted press on a target interrupts.
    const listener = added.mock.calls[0]![1] as (event: unknown) => void;
    listener({ isTrusted: true, type: "pointerdown", target: document.body });
    expect([watch.takeTouched(), watch.interrupted()]).toEqual([false, false]);
    listener({ isTrusted: true, type: "keydown", key: "Tab", target: at("b") });
    expect([watch.takeTouched(), watch.interrupted()]).toEqual([true, false]);
    expect(watch.takeTouched()).toBe(false);
    listener({ isTrusted: true, type: "pointerdown", target: at("b") });
    expect([watch.takeTouched(), watch.interrupted()]).toEqual([true, true]);

    watch.dispose();
    expect(removed.mock.calls.map(([type, , capture]) => [type, capture])).toEqual(heard);
  });
});
