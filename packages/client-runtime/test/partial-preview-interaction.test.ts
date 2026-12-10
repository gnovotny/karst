// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from "vitest";
import {
  blockPartialPreviewInteraction,
  enablePartialPreviewFenceV1,
  exemptShellElementV1,
  partialPreviewFencedV1,
  partialPreviewShownV1,
} from "../src/partial-preview-interaction";

// Runs first: the setting is per document and this file enables it below.
it("with the project's fence setting off, a lease from any module copy fences nothing and marks the page as showing a partial preview", async () => {
  vi.resetModules();
  const other = await import("../src/partial-preview-interaction");
  document.body.innerHTML = '<aside data-helm-shell></aside><main><div id="program"></div></main>';
  const main = document.querySelector("main")!;
  const add = vi.spyOn(window, "addEventListener");
  const application = blockPartialPreviewInteraction(document, main);
  const program = other.blockPartialPreviewInteraction(
    document,
    document.querySelector("#program")!,
  );
  try {
    expect(document.querySelectorAll("[inert]")).toHaveLength(0);
    expect(partialPreviewFencedV1(document)).toBe(false);
    expect(add).not.toHaveBeenCalled();
    expect(partialPreviewShownV1(document)).toBe(true);
    application();
    // A second release of the same lease counts nothing.
    application();
    expect(partialPreviewShownV1(document)).toBe(true);
    program();
    expect(partialPreviewShownV1(document)).toBe(false);
    expect(partialPreviewShownV1(undefined)).toBe(false);
  } finally {
    add.mockRestore();
    application();
    program();
    document.body.textContent = "";
  }
});

it("a cover lease, the overlay panel's, does not mark the page as showing a partial preview", () => {
  const cover = blockPartialPreviewInteraction(document, undefined, "cover");
  try {
    expect(partialPreviewShownV1(document)).toBe(false);
    const partial = blockPartialPreviewInteraction(document);
    expect(partialPreviewShownV1(document)).toBe(true);
    partial();
    expect(partialPreviewShownV1(document)).toBe(false);
  } finally {
    cover();
  }
  expect(partialPreviewShownV1(document)).toBe(false);
});

describe("partial preview document interaction", () => {
  beforeAll(() => enablePartialPreviewFenceV1(document));
  it("keeps Helm's portaled panel and its body popovers usable while app portals into Helm stay fenced", async () => {
    // The generated root portals the embedded panel into the aside from inside the app mount: Solid
    // tags the portal's top node with `_$host`, the portal marker's parent in the mount.
    document.body.innerHTML =
      '<aside data-helm-shell><div data-helm></div></aside><main><span id="marker"></span></main>';
    const main = document.querySelector("main")!;
    const marker = document.querySelector("#marker")!;
    const portaled = (parent: Element, host: Node, html: string): Element => {
      const element = document.createElement("div");
      element.innerHTML = html;
      Object.defineProperty(element, "_$host", { get: () => host, configurable: true });
      parent.append(element);
      return element;
    };
    // Cloned from a template, the wrapper belongs to the template's document until inserted.
    const wrapper = document.implementation.createHTMLDocument().createElement("div");
    const unexempt = exemptShellElementV1(wrapper, document);
    Object.defineProperty(wrapper, "_$host", { get: () => marker, configurable: true });
    wrapper.innerHTML = '<aside data-helm-panel><div id="composer" contenteditable></div></aside>';
    document.querySelector("[data-helm]")!.append(wrapper);
    const release = blockPartialPreviewInteraction(document, main);
    try {
      // A popover the panel portals to the body, and an app portal into the aside.
      const popover = portaled(
        document.body,
        document.querySelector("#composer")!,
        "<button>Pick</button>",
      );
      const intruder = portaled(
        document.querySelector("[data-helm]")!,
        marker,
        "<button>App</button>",
      );
      await Promise.resolve();
      expect(main.hasAttribute("inert")).toBe(true);
      expect(document.querySelector("#composer")!.closest("[inert]")).toBeNull();
      expect(popover.hasAttribute("inert")).toBe(false);
      expect(intruder.hasAttribute("inert")).toBe(true);
      // Unregistered, the panel is the app's portal again.
      unexempt();
      expect(wrapper.hasAttribute("inert")).toBe(true);
    } finally {
      release();
      document.body.textContent = "";
    }
  });
  it("shares partial owners across independently loaded runtime module copies", async () => {
    vi.resetModules();
    const other = await import("../src/partial-preview-interaction");
    document.body.innerHTML =
      '<aside data-helm-shell><div id="program"></div></aside><main></main>';
    const main = document.querySelector("main")!;
    const programHost = document.querySelector("#program")!;
    const application = blockPartialPreviewInteraction(document);
    const program = other.blockPartialPreviewInteraction(document, programHost);
    try {
      application();
      expect(main.hasAttribute("inert")).toBe(true);
      expect(programHost.hasAttribute("inert")).toBe(true);
      const portal = document.createElement("div");
      document.body.append(portal);
      await Promise.resolve();
      expect(portal.hasAttribute("inert")).toBe(true);
      program();
      expect(main.hasAttribute("inert")).toBe(false);
      expect(programHost.hasAttribute("inert")).toBe(false);
      expect(portal.hasAttribute("inert")).toBe(false);
      // Reverse release order also leaves the surviving module copy's document owner active.
      const first = blockPartialPreviewInteraction(document);
      const second = other.blockPartialPreviewInteraction(document, programHost);
      second();
      expect(main.hasAttribute("inert")).toBe(true);
      expect(programHost.hasAttribute("inert")).toBe(false);
      first();
      expect(main.hasAttribute("inert")).toBe(false);
    } finally {
      application();
      program();
      document.body.textContent = "";
    }
  });
  it("fences application and new portal roots while shell Cancel stays available, with overlapping program owners", async () => {
    document.body.innerHTML =
      '<aside data-helm-shell><button>Cancel</button><div id="program"></div></aside><main><button>App</button></main><div id="already" inert></div>';
    const main = document.querySelector("main")!;
    const programHost = document.querySelector("#program")!;
    const application = blockPartialPreviewInteraction(document);
    const program = blockPartialPreviewInteraction(document, programHost);
    try {
      expect(main.hasAttribute("inert")).toBe(true);
      expect(programHost.hasAttribute("inert")).toBe(true);
      expect(document.querySelector("aside")!.hasAttribute("inert")).toBe(false);
      const portal = document.createElement("div");
      portal.innerHTML = "<button>Portal</button>";
      document.body.append(portal);
      // The shell's registered frame layer keeps its Stop and Stay here; an app element carrying
      // the layer's attribute is fenced.
      const frame = document.createElement("div");
      frame.setAttribute("data-agent-frame", "");
      const unexempt = exemptShellElementV1(frame);
      const lookalike = document.createElement("div");
      lookalike.setAttribute("data-agent-frame", "");
      document.body.append(frame, lookalike);
      await Promise.resolve();
      expect(portal.hasAttribute("inert")).toBe(true);
      expect(frame.hasAttribute("inert")).toBe(false);
      expect(lookalike.hasAttribute("inert")).toBe(true);
      unexempt();
      expect(frame.hasAttribute("inert")).toBe(true);
      application();
      expect(main.hasAttribute("inert")).toBe(true);
      program();
      expect(main.hasAttribute("inert")).toBe(false);
      expect(programHost.hasAttribute("inert")).toBe(false);
      expect(portal.hasAttribute("inert")).toBe(false);
      expect(document.querySelector("#already")!.hasAttribute("inert")).toBe(true);
    } finally {
      application();
      program();
      document.body.textContent = "";
    }
  });
  it("keeps nested shell controls usable when catalog panels adopt the app during a preview", async () => {
    document.body.innerHTML =
      "<aside data-helm-shell><button>Cancel</button></aside><main><button>App</button></main>";
    const controls = document.querySelector("aside")!;
    const main = document.querySelector("main")!;
    const release = blockPartialPreviewInteraction(document, main);
    try {
      const layout = document.createElement("div");
      layout.innerHTML = '<div><div id="controls-pane"></div><div id="app-pane"></div></div>';
      document.body.prepend(layout);
      layout.querySelector("#controls-pane")!.append(controls);
      const appPane = layout.querySelector("#app-pane")!;
      appPane.append(main);
      await Promise.resolve();
      expect(controls.closest("[inert]")).toBeNull();
      expect(appPane.hasAttribute("inert")).toBe(true);
      expect(main.hasAttribute("inert")).toBe(true);
      release();
      expect(main.closest("[inert]")).toBeNull();
    } finally {
      release();
      document.body.textContent = "";
    }
  });
  describe("the person's wheel, which an inert scroller takes no hit test for", () => {
    /** Offsets each stubbed element's `scrollBy` moved it by, clamped to its range. */
    let moved: [string, "x" | "y", number][];
    /**
     * jsdom has no layout: `id`'s box (x 520 to 1280, `top` to `bottom`), its overflow, and its
     * scroll range per axis, `[min, max, offset]` (a reversed scroller's range ends at 0).
     */
    const lay = (
      id: string,
      top: number,
      bottom: number,
      overflow: { x?: string; y?: string } = {},
      range: { x?: [number, number, number]; y?: [number, number, number] } = {},
    ) => {
      const element = document.getElementById(id)!;
      element.getBoundingClientRect = () => ({ left: 520, right: 1280, top, bottom }) as DOMRect;
      element.setAttribute(
        "style",
        `overflow-x: ${overflow.x ?? "visible"}; overflow-y: ${overflow.y ?? "visible"}`,
      );
      const x = range.x ?? [0, 0, 0];
      const y = range.y ?? [0, 0, 0];
      Object.defineProperties(element, {
        clientWidth: { value: 760 },
        clientHeight: { value: bottom - top },
        scrollLeft: { get: () => x[2] },
        scrollTop: { get: () => y[2] },
      });
      element.scrollBy = ((options: ScrollToOptions) => {
        for (const [axis, by, [min, max]] of [
          ["x", options.left ?? 0, x],
          ["y", options.top ?? 0, y],
        ] as const) {
          const offsets = axis === "x" ? x : y;
          const next = Math.min(max, Math.max(min, offsets[2] + by));
          if (next !== offsets[2]) moved.push([id, axis, next - offsets[2]]);
          offsets[2] = next;
        }
      }) as Element["scrollBy"];
    };
    /** The fence's own listener, given a trusted stand-in (jsdom cannot dispatch a trusted event). */
    function fenced() {
      moved = [];
      const add = vi.spyOn(window, "addEventListener");
      const release = blockPartialPreviewInteraction(document);
      const wheel = add.mock.calls.find(([type]) => type === "wheel")![1] as (
        event: unknown,
      ) => void;
      add.mockRestore();
      // Chrome's hit test passes the inert subtree: the wheel lands on the body.
      const turn = (fields: Record<string, unknown>, target: Element = document.body) =>
        wheel({
          isTrusted: true,
          composedPath: () => [target],
          clientX: 900,
          clientY: 600,
          deltaX: 0,
          deltaY: 0,
          deltaMode: 0,
          ctrlKey: false,
          shiftKey: false,
          ...fields,
        });
      return { release, wheel, turn };
    }

    it("scrolls the innermost scroller under it that moves, on the wheel's dominant axis", () => {
      // Helm's application pane, fenced, around the app mount, which scrolls, around a list at
      // its top, a log that grows upward (`column-reverse`: offsets up to 0) and a table that
      // scrolls sideways only.
      document.body.innerHTML =
        '<aside data-helm-shell><p id="helm">Chat</p></aside><div id="pane"><div id="mount">' +
        '<ul id="list"></ul><ol id="log"></ol><table id="table"></table></div></div>';
      lay("pane", 0, 720);
      lay("mount", 0, 720, { y: "auto" }, { y: [0, 3280, 1000] });
      lay("list", 100, 200, { y: "auto" }, { y: [0, 400, 0] });
      lay("log", 300, 400, { y: "auto" }, { y: [-400, 0, 0] });
      lay("table", 500, 600, { x: "auto", y: "auto" }, { x: [0, 500, 0] });
      const { release, turn } = fenced();
      try {
        expect(document.getElementById("pane")!.hasAttribute("inert")).toBe(true);
        // The list at its top: up scrolls the mount, down scrolls it.
        turn({ clientY: 150, deltaY: -50 });
        turn({ clientY: 150, deltaY: 100 });
        // The log at its offset 0 shows its newest line: up scrolls it.
        turn({ clientY: 350, deltaY: -100 });
        // Mostly down over the table: the mount, the table not sideways.
        turn({ clientY: 550, deltaX: 2, deltaY: 300 });
        // Below them, by lines and by a page; shift turns the wheel sideways, over the table.
        turn({ clientY: 650, deltaMode: 1, deltaY: 3 });
        turn({ clientY: 650, deltaMode: 2, deltaY: -1 });
        turn({ clientY: 550, deltaY: 40, shiftKey: true });
        expect(moved).toEqual([
          ["mount", "y", -50],
          ["list", "y", 100],
          ["log", "y", -100],
          ["mount", "y", 300],
          ["mount", "y", 120],
          ["mount", "y", -720],
          ["table", "x", 40],
        ]);
        moved.length = 0;
        // Nothing scrolls for a zoom, a wheel in Helm, an untrusted one, one outside the pane, one
        // past the mount's end.
        turn({ deltaY: 100, ctrlKey: true });
        turn({ deltaY: 100 }, document.getElementById("helm")!);
        turn({ deltaY: 100, isTrusted: false });
        turn({ deltaY: 100, clientX: 200 });
        expect(moved).toEqual([]);
        turn({ deltaY: 5000 });
        moved.length = 0;
        turn({ deltaY: 100 });
        expect(moved).toEqual([]);
      } finally {
        release();
        document.body.textContent = "";
      }
    });

    it("searches only the root fenced last under the point: a dialog over the mount scrolls nothing behind it", async () => {
      document.body.innerHTML = '<div id="mount"></div>';
      lay("mount", 0, 720, { y: "auto" }, { y: [0, 3280, 1000] });
      const { release, wheel, turn } = fenced();
      try {
        // A portal fenced after the mount: a dialog's backdrop over the whole window.
        const backdrop = document.createElement("div");
        backdrop.id = "backdrop";
        document.body.append(backdrop);
        await Promise.resolve();
        expect(backdrop.hasAttribute("inert")).toBe(true);
        lay("backdrop", 0, 720);
        turn({ deltaY: 100 });
        expect(moved).toEqual([]);
        // Released, the fence takes no wheel.
        backdrop.remove();
        const remove = vi.spyOn(window, "removeEventListener");
        release();
        expect(
          remove.mock.calls.some(([type, listener]) => type === "wheel" && listener === wheel),
        ).toBe(true);
        remove.mockRestore();
        turn({ deltaY: 100 });
        expect(moved).toEqual([]);
      } finally {
        release();
        document.body.textContent = "";
      }
    });
  });
});
