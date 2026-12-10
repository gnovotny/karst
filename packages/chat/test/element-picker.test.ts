// @vitest-environment jsdom
import { isPageActInterruption } from "@karst/client-runtime/page-driver";
import { afterEach, expect, test, vi } from "vitest";
import { startElementPicker } from "../src/element-picker";
import { createPageHighlight } from "../src/page-highlight";

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function mount(): { project: HTMLElement; target: HTMLButtonElement } {
  const project = document.createElement("main");
  project.setAttribute("data-project-application", "");
  const target = document.createElement("button");
  target.textContent = "Save";
  project.append(target);
  document.body.append(project);
  return { project, target };
}
function move(target: Element): void {
  target.dispatchEvent(new MouseEvent("pointerover", { bubbles: true, clientX: 50, clientY: 100 }));
}
function overlay(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-helm-element-picker="hover"]')!;
}

test("hover outlines the exact nested element without changing the app, and hides outside it", () => {
  const { project, target } = mount();
  const nested = document.createElement("span");
  nested.textContent = "Label";
  target.append(nested);
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 80, 120, 32));
  vi.spyOn(nested, "getBoundingClientRect").mockReturnValue(new DOMRect(50, 90, 60, 16));
  const before = project.outerHTML;
  stop = startElementPicker(document, { select: vi.fn(), cancel: vi.fn() });
  move(target);
  expect(overlay().style.pointerEvents).toBe("none");
  expect(overlay().style.display).toBe("block");
  expect(overlay().firstElementChild).toHaveProperty("style.left", "40px");
  expect(overlay().firstElementChild).toHaveProperty("style.width", "120px");
  expect(overlay().textContent).toBe("button");
  move(nested);
  expect(overlay().textContent).toBe("span");
  expect(overlay().firstElementChild).toHaveProperty("style.left", "50px");
  expect(project.outerHTML).toBe(before);
  move(document.body);
  expect(overlay().style.display).toBe("none");
  move(target);
  target.dispatchEvent(new MouseEvent("pointerout", { bubbles: true, relatedTarget: null }));
  expect(overlay().style.display).toBe("none");
});

test("scroll and resize update the box, and removing the target clears it", async () => {
  const { project, target } = mount();
  const bounds = vi
    .spyOn(target, "getBoundingClientRect")
    .mockReturnValue(new DOMRect(40, 80, 120, 32));
  stop = startElementPicker(document, { select: vi.fn(), cancel: vi.fn() });
  move(target);
  bounds.mockReturnValue(new DOMRect(40, 50, 120, 32));
  project.dispatchEvent(new Event("scroll"));
  await vi.waitFor(() => expect(overlay().firstElementChild).toHaveProperty("style.top", "50px"));
  bounds.mockReturnValue(new DOMRect(40, 50, 200, 32));
  window.dispatchEvent(new Event("resize"));
  await vi.waitFor(() =>
    expect(overlay().firstElementChild).toHaveProperty("style.width", "200px"),
  );
  target.remove();
  await vi.waitFor(() => expect(overlay().style.display).toBe("none"));
});

test("picking blocks app actions, excludes Helm, and cleanup restores normal interaction", () => {
  const { project, target } = mount();
  const helm = document.createElement("aside");
  helm.setAttribute("data-helm", "");
  project.append(helm);
  const action = vi.fn();
  target.addEventListener("pointerdown", action);
  target.addEventListener("click", action);
  const select = vi.fn(() => stop?.());
  stop = startElementPicker(document, { select, cancel: vi.fn() });
  move(helm);
  helm.click();
  expect(overlay().style.display).toBe("none");
  expect(select).not.toHaveBeenCalled();
  move(target);
  const down = new MouseEvent("pointerdown", { bubbles: true, cancelable: true });
  target.dispatchEvent(down);
  expect(down.defaultPrevented).toBe(true);
  target.click();
  expect(select).toHaveBeenCalledWith(target);
  expect(action).not.toHaveBeenCalled();
  expect(overlay()).toBeNull();
  target.click();
  expect(action).toHaveBeenCalledOnce();
});

test("the app sees no release of a press the picker took, wherever it lands, and sees others", () => {
  const { project, target } = mount();
  const other = document.createElement("button");
  project.append(other);
  const app = vi.fn();
  project.addEventListener("pointerup", app);
  const pointer = (type: string, at: Element, pointerId: number): void => {
    at.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId }));
  };
  // Pressed before the picker started: its release is the app's.
  pointer("pointerdown", target, 1);
  const select = vi.fn();
  stop = startElementPicker(document, { select, cancel: vi.fn() });
  pointer("pointerup", target, 1);
  expect(app).toHaveBeenCalledOnce();
  pointer("pointerdown", target, 1);
  pointer("pointerup", target, 1);
  target.click();
  expect(select).toHaveBeenCalledWith(target);
  pointer("pointerdown", target, 2);
  pointer("pointerup", other, 2);
  expect(app).toHaveBeenCalledOnce();
});

test("a press the picker took stays its own until released when the picker stops first", () => {
  const { project, target } = mount();
  const app = vi.fn();
  for (const type of ["pointerup", "click"])
    project.addEventListener(type, (event) => {
      app(event.type);
    });
  const pointer = (type: string, pointerId = 1): void => {
    target.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, pointerId }));
  };
  const click = (): void => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  };
  const select = vi.fn();
  const running = startElementPicker(document, { select, cancel: vi.fn() });
  pointer("pointerdown");
  running();
  // Ctrl let go first: the release and its click are still the picker's, and pick nothing.
  pointer("pointerup");
  click();
  expect(app).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
  pointer("pointerdown");
  pointer("pointerup");
  click();
  expect(app.mock.calls).toEqual([["pointerup"], ["click"]]);
  app.mockClear();
  // A release that brings no click leaves a keyboard or scripted click, and the next press, alone.
  const again = startElementPicker(document, { select, cancel: vi.fn() });
  pointer("pointerdown");
  again();
  pointer("pointerup");
  target.click();
  expect(app.mock.calls).toEqual([["click"]]);
  pointer("pointerdown", 2);
  pointer("pointerup", 2);
  click();
  expect(app.mock.calls).toEqual([["click"], ["pointerup"], ["click"]]);
  // A cancelled press ends it.
  const last = startElementPicker(document, { select, cancel: vi.fn() });
  pointer("pointerdown");
  last();
  pointer("pointercancel");
  app.mockClear();
  pointer("pointerup");
  click();
  expect(app.mock.calls).toEqual([["pointerup"], ["click"]]);
});

test("what a stopped picker holds takes no click of a later press", () => {
  const { project, target } = mount();
  const app = vi.fn();
  project.addEventListener("click", app);
  const click = (): void => {
    target.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 }));
  };
  const take = (): void => {
    const running = startElementPicker(document, { select: vi.fn(), cancel: vi.fn() });
    target.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, pointerId: 1 }));
    running();
  };
  // A right press brings no click.
  take();
  target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1, button: 2 }));
  click();
  expect(app).toHaveBeenCalledTimes(1);
  // The release never came (a native menu took it), and the next press's `pointerdown` stops before
  // the document, as the picked element's popover stops it: its `mousedown` arrives.
  take();
  target.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  target.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, pointerId: 1 }));
  click();
  expect(app).toHaveBeenCalledTimes(2);
});

test("Escape cancels without picking and disposal removes pending hover work", () => {
  const { project, target } = mount();
  const select = vi.fn();
  const cancel = vi.fn(() => stop?.());
  stop = startElementPicker(document, { select, cancel });
  move(target);
  project.dispatchEvent(new Event("scroll"));
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(escape);
  expect(cancel).toHaveBeenCalledOnce();
  expect(escape.defaultPrevented).toBe(true);
  expect(select).not.toHaveBeenCalled();
  expect(overlay()).toBeNull();
  move(target);
  expect(overlay()).toBeNull();
});

test("the label is the caller's source label, and admitted portal content outside the app can be picked", () => {
  const { target } = mount();
  const portal = document.createElement("div");
  portal.className = "portal";
  document.body.append(portal);
  const foreign = document.createElement("div");
  document.body.append(foreign);
  const select = vi.fn();
  stop = startElementPicker(document, {
    select,
    cancel: vi.fn(),
    selectable: (element) =>
      document.querySelector("[data-project-application]")!.contains(element) || element === portal,
    label: (element) =>
      element === target ? "<button> in Toolbar · Toolbar use in App" : `<${element.localName}>`,
  });
  move(target);
  expect(overlay().textContent).toBe("<button> in Toolbar · Toolbar use in App");
  move(foreign);
  expect(overlay().style.display).toBe("none");
  foreign.click();
  expect(select).not.toHaveBeenCalled();
  move(portal);
  expect(overlay().textContent).toBe("<div>");
  portal.click();
  expect(select).toHaveBeenCalledWith(portal);
});

test("Helm, chat roots and other runtime roots are never picked, even when the caller admits them", () => {
  const { project } = mount();
  const roots = [
    "data-helm-shell",
    "data-helm-pane",
    "data-helm",
    "data-helm-dock",
    "data-helm-overlay",
    "data-helm-toasts",
    "data-helm-element-picker",
    "data-chat",
  ].map((name) => {
    const root = document.createElement("div");
    root.setAttribute(name, "");
    const inner = document.createElement("span");
    root.append(inner);
    project.append(root);
    return inner;
  });
  const select = vi.fn();
  stop = startElementPicker(document, { select, cancel: vi.fn(), selectable: () => true });
  for (const inner of roots) {
    move(inner);
    expect(overlay().style.display).toBe("none");
    inner.click();
  }
  expect(select).not.toHaveBeenCalled();
});

test("a picker whose select does not stop it keeps picking until stopped", () => {
  const { project, target } = mount();
  const other = document.createElement("a");
  project.append(other);
  const select = vi.fn();
  stop = startElementPicker(document, { select, cancel: vi.fn() });
  target.click();
  other.click();
  expect(select.mock.calls).toEqual([[target], [other]]);
  move(target);
  expect(overlay().style.display).toBe("block");
  stop();
  stop = undefined;
  target.click();
  expect(select).toHaveBeenCalledTimes(2);
});

test("the secondary tone draws apart from the selected tone, without a label when given none", () => {
  const { project, target } = mount();
  const sibling = document.createElement("button");
  project.append(sibling);
  const highlight = createPageHighlight(document, "structure");
  highlight.show([
    { nodes: [target], label: "Button", tone: "selected" },
    { nodes: [sibling], label: "", tone: "secondary" },
  ]);
  const parts = [
    ...document.querySelector<HTMLElement>('[data-helm-element-picker="structure"]')!.children,
  ] as HTMLElement[];
  expect(parts.map((part) => part.textContent)).toEqual(["", "Button", ""]);
  expect(parts[0]!.style.border).not.toBe(parts[2]!.style.border);
  highlight.dispose();
  expect(document.querySelector('[data-helm-element-picker="structure"]')).toBeNull();
});

function pointer(type: string, target: EventTarget, init: PointerEventInit = {}): PointerEvent {
  const event = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    pointerId: 1,
    isPrimary: true,
    button: 0,
    ...init,
  });
  target.dispatchEvent(event);
  return event;
}
/** A drag picker whose caller admits only `target` and captures on a Helm element. */
function dragPicker(target: Element) {
  const capture = document.createElement("div");
  capture.setAttribute("data-helm", "");
  document.body.append(capture);
  // jsdom has no pointer capture: the stubs record the calls, and a test dispatches the capture
  // events the browser would fire on the capturing element.
  const setPointerCapture = vi.fn();
  const releasePointerCapture = vi.fn();
  Object.assign(capture, { setPointerCapture, releasePointerCapture });
  const drag = {
    start: vi.fn((element: Element) => (element === target ? capture : null)),
    move: vi.fn(),
    drop: vi.fn(),
    cancel: vi.fn(),
  };
  const select = vi.fn();
  const cancel = vi.fn();
  stop = startElementPicker(document, { select, cancel, drag });
  return { capture, setPointerCapture, releasePointerCapture, drag, select, cancel };
}
/** Press `target` at (10, 10) and move past the threshold. */
function startDrag(target: Element): PointerEvent {
  pointer("pointerdown", target, { clientX: 10, clientY: 10 });
  return pointer("pointermove", target, { clientX: 16, clientY: 10 });
}

test("a drag captures on the caller's element, reports moves and the drop, and the app sees none of it", () => {
  const { project, target } = mount();
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 80, 120, 32));
  const { capture, setPointerCapture, drag, select } = dragPicker(target);
  // The application's listeners on the document see events wherever the browser targets them.
  const app = vi.fn();
  const types = ["pointermove", "pointerup", "click"];
  for (const type of types) document.addEventListener(type, app);
  const helm = vi.fn();
  for (const type of ["gotpointercapture", "lostpointercapture"])
    capture.addEventListener(type, (event) => helm(event.type));
  move(target);
  expect(overlay().style.display).toBe("block");
  expect(pointer("pointerdown", target, { clientX: 10, clientY: 10 }).defaultPrevented).toBe(true);
  pointer("pointermove", target, { clientX: 12, clientY: 11 });
  expect(drag.start).not.toHaveBeenCalled();
  app.mockClear();
  const crossing = pointer("pointermove", target, { clientX: 16, clientY: 10 });
  expect(drag.start).toHaveBeenCalledWith(target, crossing);
  expect(setPointerCapture).toHaveBeenCalledWith(1);
  expect(drag.move).toHaveBeenCalledWith(crossing);
  expect(overlay().style.display).toBe("none");
  // The browser fires the capture event on the capturing element before the next pointer event,
  // then targets the pointer's events there.
  capture.dispatchEvent(new PointerEvent("gotpointercapture", { bubbles: true, pointerId: 1 }));
  const next = pointer("pointermove", capture, { clientX: 30, clientY: 40 });
  expect(drag.move).toHaveBeenLastCalledWith(next);
  const release = pointer("pointerup", capture, { clientX: 30, clientY: 40 });
  expect(release.defaultPrevented).toBe(true);
  expect(drag.drop).toHaveBeenCalledWith(release);
  capture.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1 }));
  // The trailing click lands on the common ancestor of the press and the release.
  project.click();
  expect(helm.mock.calls).toEqual([["gotpointercapture"], ["lostpointercapture"]]);
  expect(app).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
  expect(drag.cancel).not.toHaveBeenCalled();
  target.click();
  expect(select).toHaveBeenCalledWith(target);
  for (const type of types) document.removeEventListener(type, app);
});

test("a press below the threshold picks, and a press on an element the caller does not admit stays a pick", () => {
  const { project, target } = mount();
  const other = document.createElement("button");
  project.append(other);
  const { setPointerCapture, drag, select } = dragPicker(target);
  const app = vi.fn();
  project.addEventListener("pointermove", app);
  pointer("pointerdown", target, { clientX: 10, clientY: 10 });
  pointer("pointermove", target, { clientX: 13, clientY: 12 });
  pointer("pointerup", target, { clientX: 13, clientY: 12 });
  target.click();
  expect(select).toHaveBeenLastCalledWith(target);
  pointer("pointerdown", other, { clientX: 10, clientY: 10 });
  pointer("pointermove", other, { clientX: 30, clientY: 10 });
  pointer("pointerup", other, { clientX: 30, clientY: 10 });
  other.click();
  expect(drag.start).toHaveBeenCalledOnce();
  expect(drag.start).toHaveBeenCalledWith(other, expect.anything());
  expect(setPointerCapture).not.toHaveBeenCalled();
  expect(drag.move).not.toHaveBeenCalled();
  expect(app).toHaveBeenCalledTimes(2);
  expect(select).toHaveBeenLastCalledWith(other);
});

test("Esc, pointercancel, lost capture and stopping the picker cancel a drag", () => {
  const { project, target } = mount();
  const { capture, releasePointerCapture, drag, select, cancel } = dragPicker(target);
  const app = vi.fn();
  for (const type of ["pointermove", "pointerup", "click"]) project.addEventListener(type, app);

  startDrag(target);
  const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.dispatchEvent(escape);
  expect(escape.defaultPrevented).toBe(true);
  expect(drag.cancel).toHaveBeenLastCalledWith("escape");
  expect(releasePointerCapture).toHaveBeenCalledWith(1);
  expect(cancel).not.toHaveBeenCalled();
  // The press stays the drag's until it is released.
  pointer("pointermove", target, { clientX: 40, clientY: 10 });
  pointer("pointerup", target, { clientX: 40, clientY: 10 });
  target.click();
  expect(drag.move).toHaveBeenCalledOnce();

  startDrag(target);
  expect(pointer("pointercancel", capture).defaultPrevented).toBe(true);
  expect(drag.cancel).toHaveBeenLastCalledWith("pointercancel");

  startDrag(target);
  capture.dispatchEvent(new PointerEvent("lostpointercapture", { bubbles: true, pointerId: 1 }));
  expect(drag.cancel).toHaveBeenLastCalledWith("lost-capture");
  pointer("pointerup", target);
  target.click();

  startDrag(target);
  stop!();
  stop = undefined;
  expect(drag.cancel).toHaveBeenLastCalledWith("stopped");
  expect(drag.cancel).toHaveBeenCalledTimes(4);
  expect(drag.drop).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
  expect(app).not.toHaveBeenCalled();
});

test("dragstart on a link or image and selectstart are blocked, and the drag continues", () => {
  const { project } = mount();
  const link = document.createElement("a");
  link.href = "/elsewhere";
  link.textContent = "Elsewhere";
  const image = document.createElement("img");
  link.append(image);
  project.append(link);
  const { drag } = dragPicker(link);
  const native = vi.fn();
  for (const type of ["dragstart", "selectstart"]) project.addEventListener(type, native);
  const blocked = (type: string, target: EventTarget): boolean => {
    const event = new Event(type, { bubbles: true, cancelable: true });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  pointer("pointerdown", link, { clientX: 10, clientY: 10 });
  expect(blocked("selectstart", link.firstChild!)).toBe(true);
  expect(blocked("dragstart", image)).toBe(true);
  pointer("pointermove", link, { clientX: 16, clientY: 10 });
  expect(blocked("dragstart", link)).toBe(true);
  pointer("pointerup", link, { clientX: 20, clientY: 10 });
  expect(native).not.toHaveBeenCalled();
  expect(drag.cancel).not.toHaveBeenCalled();
  expect(drag.drop).toHaveBeenCalledOnce();
});

test("the target tone draws apart from hover, and an insertion line runs along an edge of the rendering", () => {
  const { project, target } = mount();
  const last = document.createElement("button");
  project.append(last);
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 80, 120, 32));
  vi.spyOn(last, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 120, 100, 20));
  const highlight = createPageHighlight(document, "drop");
  highlight.show([
    { nodes: [target], label: "", tone: "hover" },
    { nodes: [target], label: "", tone: "target" },
    { nodes: [target, last], label: "", tone: "target", line: "after" },
  ]);
  const parts = [
    ...document.querySelector<HTMLElement>('[data-helm-element-picker="drop"]')!.children,
  ] as HTMLElement[];
  expect(parts).toHaveLength(3);
  expect(parts[1]!.style.border).not.toBe(parts[0]!.style.border);
  expect(parts[2]!.style).toMatchObject({ left: "40px", top: "138.5px", width: "100px" });
  highlight.dispose();
});

/** A ResizeObserver stand-in (jsdom has none): `fire` reports a resize of every observed element. */
function fakeResizeObserver() {
  const observed = new Set<Element>();
  let callback: (() => void) | undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      public constructor(next: () => void) {
        callback = next;
      }
      public observe(element: Element): void {
        observed.add(element);
      }
      public disconnect(): void {
        observed.clear();
      }
    },
  );
  return { observed, fire: () => callback?.() };
}

/** The shell's aside holding the side panel's host and the panel, measured at the given rects. */
function helmRegions(asideRect: DOMRect, sideRect: DOMRect) {
  const aside = document.createElement("aside");
  aside.setAttribute("data-helm-shell", "");
  const chat = document.createElement("div");
  const host = document.createElement("div");
  host.setAttribute("data-helm-side", "");
  const side = document.createElement("div");
  side.setAttribute("data-helm-side-panel", "");
  host.append(side);
  aside.append(chat, host);
  document.body.prepend(aside);
  const asideBounds = vi.spyOn(aside, "getBoundingClientRect").mockReturnValue(asideRect);
  const sideBounds = vi.spyOn(side, "getBoundingClientRect").mockReturnValue(sideRect);
  return { aside, chat, host, side, asideBounds, sideBounds };
}

const clipOf = (...holes: string[]) => `path(evenodd, "M0 0H1024V768H0Z ${holes.join(" ")}")`;
const frame = () => new Promise((resolve) => window.requestAnimationFrame(resolve));

test("R28: the overlay is clipped away from Helm's aside and its side panel, and follows them resized, opened and closed", async () => {
  const resizes = fakeResizeObserver();
  const { target } = mount();
  vi.spyOn(target, "getBoundingClientRect").mockReturnValue(new DOMRect(200, 80, 400, 32));
  const { aside, chat, host, side, asideBounds, sideBounds } = helmRegions(
    new DOMRect(0, 0, 300, 768),
    new DOMRect(300, 0, 400, 768),
  );
  const highlight = createPageHighlight(document, "structure");
  const layer = () =>
    document.querySelector<HTMLElement>('[data-helm-element-picker="structure"]')!;
  highlight.show([{ nodes: [target], label: "Button", tone: "selected" }]);
  expect(layer().style.clipPath).toBe(clipOf("M0 0H300V768H0Z", "M300 0H700V768H300Z"));
  expect(resizes.observed).toEqual(new Set([target, aside, side]));

  // Resized: the region's ResizeObserver entry re-measures.
  sideBounds.mockReturnValue(new DOMRect(300, 0, 500, 768));
  resizes.fire();
  await vi.waitFor(() =>
    expect(layer().style.clipPath).toBe(clipOf("M0 0H300V768H0Z", "M300 0H800V768H300Z")),
  );
  // Closed: its host hides it.
  sideBounds.mockReturnValue(new DOMRect(0, 0, 0, 0));
  host.hidden = true;
  await vi.waitFor(() => expect(layer().style.clipPath).toBe(clipOf("M0 0H300V768H0Z")));

  // An inline style elsewhere in Helm measures nothing again.
  await frame();
  const measured = asideBounds.mock.calls.length;
  chat.style.color = "red";
  await frame();
  await frame();
  expect(asideBounds.mock.calls.length).toBe(measured);

  // With no Helm on the page the overlay is not clipped.
  aside.remove();
  highlight.show([{ nodes: [target], label: "Button", tone: "selected" }]);
  expect(layer().style.clipPath).toBe("");
  highlight.dispose();
  vi.unstubAllGlobals();
});

test("R28: overlapping Helm regions cut out exactly what they cover, even-odd included", () => {
  const { target } = mount();
  // The side panel overlaps the aside and stops short of the bottom: an L-shaped cut, and the app
  // below the panel (x 300-650, y 600-768) stays drawn.
  helmRegions(new DOMRect(0, 0, 300, 768), new DOMRect(250, 0, 400, 600));
  const highlight = createPageHighlight(document, "hover");
  highlight.show([{ nodes: [target], label: "", tone: "hover" }]);
  expect(
    document.querySelector<HTMLElement>('[data-helm-element-picker="hover"]')!.style.clipPath,
  ).toBe(clipOf("M0 0H300V768H0Z", "M300 0H650V600H300Z"));
  highlight.dispose();
});

test("R28: a region inside another's span is cut into the pieces the first misses", () => {
  const { target } = mount();
  // A panel crossing the aside's right edge midway down: only its part right of the aside is cut.
  helmRegions(new DOMRect(0, 100, 300, 400), new DOMRect(200, 0, 300, 600));
  const highlight = createPageHighlight(document, "hover");
  highlight.show([{ nodes: [target], label: "", tone: "hover" }]);
  expect(
    document.querySelector<HTMLElement>('[data-helm-element-picker="hover"]')!.style.clipPath,
  ).toBe(
    clipOf(
      "M0 100H300V500H0Z",
      "M200 0H500V100H200Z",
      "M200 500H500V600H200Z",
      "M300 100H500V500H300Z",
    ),
  );
  highlight.dispose();
});

test("R28: the dock is masked by its sheets' outlines, not clipped by its view's box", () => {
  const { target } = mount();
  const host = document.body.appendChild(document.createElement("div"));
  host.setAttribute("data-helm-dock", "");
  const view = host.appendChild(document.createElement("section"));
  view.setAttribute("data-helm-dock-view", "");
  // The view spans the page beside the hills and around the skirts: a highlight there must show.
  vi.spyOn(view, "getBoundingClientRect").mockReturnValue(new DOMRect(128, 568, 768, 200));
  const sheet = (tab: string, d: string): void => {
    const svg = view.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "svg"));
    svg.setAttribute("data-helm-dock-sheet", tab);
    svg
      .appendChild(document.createElementNS("http://www.w3.org/2000/svg", "path"))
      .setAttribute("d", d);
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue(new DOMRect(128, 568, 768, 200));
  };
  sheet("chat", "M0,202 L0,48 L768,48 L768,202 L0,202");
  sheet("settings", "M56,48 L100,6 L166,48");
  const highlight = createPageHighlight(document, "hover");
  highlight.show([{ nodes: [target], label: "", tone: "hover" }]);
  const layer = document.querySelector<HTMLElement>('[data-helm-element-picker="hover"]')!;
  // No rectangle is cut for the dock; its mask holds both outlines, moved to the sheets' place.
  expect(layer.style.clipPath).toBe("");
  const mask = decodeURIComponent(layer.style.getPropertyValue("mask-image"));
  expect(mask).toContain(
    '<path transform="translate(128 568)" d="M0,202 L0,48 L768,48 L768,202 L0,202"/>',
  );
  expect(mask).toContain('<path transform="translate(128 568)" d="M56,48 L100,6 L166,48"/>');
  highlight.dispose();
  host.remove();
});

test("a running picker's presses do not interrupt an act; its keys do, and after its stop presses do", () => {
  const { project, target } = mount();
  const press = { isTrusted: true, type: "pointerdown", target };
  expect(isPageActInterruption(project, press)).toBe(true);
  const running = startElementPicker(document, { select: vi.fn(), cancel: vi.fn() });
  expect(isPageActInterruption(project, press)).toBe(false);
  // The picker blocks only Escape: Enter still reaches the app's button.
  expect(isPageActInterruption(project, { ...press, type: "keydown", key: "Enter" })).toBe(true);
  running();
  expect(isPageActInterruption(project, press)).toBe(true);
});
