// @vitest-environment jsdom
// The room the application's scroller adds so content under the dock can scroll clear of it: only
// what the lowest visible content inside the dock's span needs, none for a screen-filling root.
import { createRoot, createSignal, flush } from "solid-js";
import { afterEach, describe, expect, test } from "vitest";

import {
  DOCK_ROOM_GAP,
  DOCK_ROOM_THROTTLE_MS,
  dockCoveredSpan,
  dockRoom,
  dockRoomFill,
  followDockRoom,
  measureDockContent,
  type DockCover,
} from "../src/panel/dock-room";
import { DOCK_SHEETS_SKIRT } from "../src/panel/dock-outline";

/** Gives each element a box from its `data-box` ("left top width height"). */
function boxes(root: Element): void {
  for (const element of [root, ...root.querySelectorAll("*")]) {
    const [left = 0, top = 0, width = 0, height = 0] = (element.getAttribute("data-box") ?? "")
      .split(" ")
      .filter(Boolean)
      .map(Number);
    element.getBoundingClientRect = () =>
      ({ left, top, width, height, right: left + width, bottom: top + height }) as DOMRect;
  }
}

function mountOf(html: string): HTMLElement {
  const mount = document.createElement("div");
  mount.setAttribute("data-box", "0 0 1000 800");
  mount.innerHTML = html;
  document.body.replaceChildren(mount);
  boxes(mount);
  return mount;
}

const span = { left: 300, right: 900 };

describe("dock room", () => {
  test("a screen-filling root whose content ends above the dock needs no room", () => {
    // The root fills the 800 px scroller; its table ends at 500, its sidebar's button at the bottom
    // edge, left of the dock.
    const mount = mountOf(`
      <div data-box="0 0 1000 800">
        <nav data-box="0 0 200 800"><button data-box="8 770 30 30">x</button></nav>
        <main data-box="200 0 800 800"><table data-box="300 100 600 400"><tbody data-box="300 100 600 400">
          <tr data-box="300 460 600 40"><td data-box="300 460 600 40">last row</td></tr>
        </tbody></table></main>
      </div>`);
    const measured = measureDockContent(mount, span);
    expect(measured).toEqual({ lowest: 500, flowEnd: 800 });
    expect(dockRoom({ ...measured, covered: 160, viewport: 800 })).toBe(0);
    // Ending exactly at the dock's top edge needs no room, so no gap either.
    expect(dockRoom({ lowest: 640, covered: 160, flowEnd: 800, viewport: 800 })).toBe(0);
  });

  test("content under the dock gets the room to scroll its end above it, plus the gap", () => {
    const mount = mountOf(`
      <div data-box="0 0 1000 800"><main data-box="200 0 800 800">
        <p data-box="300 720 600 20">Text <a data-box="300 720 40 20">link</a> under the dock</p>
      </main></div>`);
    const measured = measureDockContent(mount, span);
    expect(measured.lowest).toBe(740);
    expect(dockRoom({ ...measured, covered: 160, viewport: 800 })).toBe(100 + DOCK_ROOM_GAP);
  });

  test("a long page's last content, past the viewport, gets the dock's whole height", () => {
    const mount = mountOf(`
      <div data-box="0 0 1000 1500"><div data-box="300 1460 600 40">end</div></div>`);
    expect(dockRoom({ ...measureDockContent(mount, span), covered: 160, viewport: 800 })).toBe(
      160 + DOCK_ROOM_GAP,
    );
  });

  test("a full-height root shrunk by the dock's rest height needs no room until the card opens", () => {
    // `h-dvh` in the catalog theme: the root ends 120 px above the 800 px scroller's bottom edge,
    // the collapsed dock's rest height, with its composer footer just above the dock.
    const mount = mountOf(`
      <div data-box="0 0 1000 680"><main data-box="0 0 1000 680">
        <footer data-box="0 620 1000 60"><button data-box="300 630 600 40">Send</button></footer>
      </main></div>`);
    const measured = measureDockContent(mount, span);
    expect(measured).toEqual({ lowest: 670, flowEnd: 680 });
    expect(dockRoom({ ...measured, covered: 120, viewport: 800 })).toBe(0);
    // The open card covers 480 px: the spacer follows the flow's end, so the room is sized from
    // there, though the scroller is taller than the flow.
    expect(dockRoom({ ...measured, covered: 480, viewport: 800 })).toBe(
      670 + 480 - 680 + DOCK_ROOM_GAP,
    );
    // A short page with nothing under the dock needs no room either.
    expect(dockRoom({ lowest: 300, covered: 120, flowEnd: 300, viewport: 800 })).toBe(0);
    // A short page whose end reaches under the resting dock gets room from its flow's end: 10 px
    // past the scroller's edge less the dock would leave its last line covered by 10 px.
    expect(dockRoom({ lowest: 690, covered: 120, flowEnd: 700, viewport: 800 })).toBe(
      690 + 120 - 700 + DOCK_ROOM_GAP,
    );
  });

  test("boxes are read in the scroller's content coordinates", () => {
    const mount = mountOf(`
      <div data-box="0 -700 1000 1500"><div data-box="300 760 600 40">end</div></div>`);
    // Scrolled 700 px down: jsdom does not scroll, so the offset is set as a scrolled one reads.
    Object.defineProperty(mount, "scrollTop", { value: 700 });
    expect(measureDockContent(mount, span)).toEqual({ lowest: 1500, flowEnd: 1500 });
  });

  test("an inner scroller counts by its own box, not its clipped rows", () => {
    const mount = mountOf(`
      <div data-box="0 0 1000 800"><section style="overflow-y: auto" data-box="300 0 600 800">
        <div data-box="300 2900 600 100">row 100</div>
      </section></div>`);
    const section = mount.querySelector("section")!;
    Object.defineProperty(section, "scrollHeight", { value: 3000 });
    Object.defineProperty(section, "clientHeight", { value: 800 });
    expect(measureDockContent(mount, span).lowest).toBe(800);
  });

  test("a painted card counts by its box: its padding below the text clears the dock", () => {
    // The card's text ends at 690, its background and padding at 720.
    const card = (style: string): HTMLElement =>
      mountOf(`
      <div data-box="0 0 1000 900"><section data-box="0 0 1000 900">
        <article style="${style}" data-box="300 560 400 160"><div data-box="320 580 360 110">
          <p data-box="320 580 360 30">Koi</p><p data-box="320 660 360 30">Graceful swimmers</p>
        </div></article>
      </section></div>`);
    expect(measureDockContent(card("background-color: rgb(1, 2, 3)"), span).lowest).toBe(720);
    expect(measureDockContent(card("border-bottom: 1px solid rgb(1, 2, 3)"), span).lowest).toBe(
      720,
    );
    expect(measureDockContent(card("box-shadow: 0 1px 2px rgb(1, 2, 3)"), span).lowest).toBe(720);
    // A box that paints nothing is a wrapper: only its text counts.
    expect(measureDockContent(card(""), span).lowest).toBe(690);
    expect(measureDockContent(card("background-color: rgba(0, 0, 0, 0)"), span).lowest).toBe(690);
  });

  test("a painted band across the page or a painted box that ends the flow does not count", () => {
    // A full-width band, and a centred painted column that ends the flow (a screen-filling root):
    // neither is a card whose edge the dock would cut, so a short page still needs no room.
    const band = mountOf(`
      <div data-box="0 0 1000 800"><section style="background-color: rgb(1, 2, 3)" data-box="0 300 1000 500">
        <p data-box="300 320 600 40">band</p>
      </section></div>`);
    expect(measureDockContent(band, span)).toEqual({ lowest: 360, flowEnd: 800 });
    const column = mountOf(`
      <div data-box="0 0 1000 800"><main style="background-color: rgb(1, 2, 3)" data-box="100 0 800 800">
        <p data-box="300 100 600 40">short</p>
      </main></div>`);
    expect(measureDockContent(column, span)).toEqual({ lowest: 140, flowEnd: 800 });
  });

  test("hidden and zero-size elements do not count", () => {
    const mount = mountOf(`
      <div data-box="0 0 1000 800"><span data-box="300 790 0 0"></span>
        <div data-box="300 100 600 20">shown</div></div>`);
    expect(measureDockContent(mount, span).lowest).toBe(120);
  });

  test("the span is the collapsed body or the open card, with skirts, or a narrow dock's whole width", () => {
    const wide = { left: 200, width: 1000, narrow: false, tabWidth: 640, cardWidth: 960 };
    expect(dockCoveredSpan(wide, false)).toEqual({
      left: 200 + 180 - DOCK_SHEETS_SKIRT,
      right: 200 + 180 + 640 + DOCK_SHEETS_SKIRT,
    });
    expect(dockCoveredSpan(wide, true)).toEqual({
      left: 200 + 20 - DOCK_SHEETS_SKIRT,
      right: 200 + 20 + 960 + DOCK_SHEETS_SKIRT,
    });
    expect(dockCoveredSpan({ ...wide, narrow: true }, true)).toEqual({ left: 200, right: 1200 });
  });
});

describe("the room's fill", () => {
  const SLATE = "rgb(15, 23, 42)";
  const STONE = "rgb(250, 250, 249)";

  test("the root's background colour; none when the root paints none", () => {
    const painted = mountOf(`
      <div style="background-color: ${SLATE}" data-box="0 0 1000 800">
        <main data-box="200 0 600 700"><p data-box="200 660 600 40">end</p></main>
      </div>`);
    // The centred column neither spans the root nor ends it: the root's colour shows at the edge.
    expect(dockRoomFill(painted, 800)).toBe(SLATE);
    const plain = mountOf(`<div data-box="0 0 1000 800"><p data-box="0 760 1000 40">end</p></div>`);
    expect(dockRoomFill(plain, 800)).toBeNull();
  });

  test("a full-width band that ends the page gives its colour, through a transparent wrapper", () => {
    const mount = mountOf(`
      <div style="background-color: ${STONE}" data-box="0 0 1000 1500">
        <div data-box="0 0 1000 1500">
          <main data-box="0 0 1000 1300">text</main>
          <footer style="background-color: ${SLATE}" data-box="0 1300 1000 200">
            <p data-box="100 1400 800 20">Made with Karst</p>
          </footer>
        </div>
      </div>`);
    expect(dockRoomFill(mount, 1500)).toBe(SLATE);
  });

  test("a see-through colour and a fixed layer are passed over", () => {
    const mount = mountOf(`
      <div style="background-color: ${STONE}" data-box="0 0 1000 800">
        <section style="background-color: rgba(0, 0, 0, 0.5)" data-box="0 400 1000 400">band</section>
        <div style="position: fixed; background-color: ${SLATE}" data-box="0 0 1000 800"></div>
      </div>`);
    expect(dockRoomFill(mount, 800)).toBe(STONE);
  });

  test("a box that ends above the flow's end is not the page's edge", () => {
    const mount = mountOf(`
      <header style="background-color: ${SLATE}" data-box="0 0 1000 60">top</header>
      <div style="background-color: ${STONE}" data-box="0 60 1000 740">body</div>
      <div data-box="0 0 0 0"></div>`);
    expect(dockRoomFill(mount, 800)).toBe(STONE);
  });
});

/** Frames and observers the test runs by hand. */
function fakeView(): { frames: () => void; observers: () => number; restore: () => void } {
  const view = window as unknown as Record<string, unknown>;
  const saved = {
    raf: view.requestAnimationFrame,
    caf: view.cancelAnimationFrame,
    ro: view.ResizeObserver,
  };
  let queued: FrameRequestCallback[] = [];
  let observers = 0;
  view.requestAnimationFrame = (callback: FrameRequestCallback) => queued.push(callback);
  view.cancelAnimationFrame = () => {};
  view.ResizeObserver = class {
    constructor() {
      observers++;
    }
    observe(): void {}
    disconnect(): void {}
  };
  return {
    frames: () => {
      const now = queued;
      queued = [];
      for (const callback of now) callback(0);
    },
    observers: () => observers,
    restore: () => {
      view.requestAnimationFrame = saved.raf;
      view.cancelAnimationFrame = saved.caf;
      view.ResizeObserver = saved.ro;
    },
  };
}

describe("following the dock's cover", () => {
  let restore = (): void => {};
  afterEach(() => restore());

  test("a change of the dock's state rescans at once and glides, without dropping the room in between", () => {
    const view = fakeView();
    restore = view.restore;
    // The application's mount, whose lowest text ends at the flow's end: the room is the cover's height.
    const mount = mountOf(`
      <div data-box="0 0 1000 800"><p data-box="300 760 600 40">last line</p></div>`);
    mount.setAttribute("data-project-application", "");
    const collapsed: DockCover = { span, height: 120 };
    const [cover, setCover] = createSignal<DockCover | null>(collapsed);
    const writes: [number, boolean][] = [];
    const dispose = createRoot((dispose) => {
      followDockRoom(document, cover, (room, glide) => writes.push([room, glide]));
      return dispose;
    });
    flush();
    view.frames();
    // The first scan, after layout: no glide.
    expect(writes).toEqual([[120 + DOCK_ROOM_GAP, false]]);

    // Expanded: the open card covers 480 px. The room follows in the same task and glides; the
    // watch stays (one observer), so the room is never unset on the way.
    setCover({ span, height: 480 });
    flush();
    expect(writes.at(-1)).toEqual([480 + DOCK_ROOM_GAP, true]);
    setCover(collapsed);
    flush();
    expect(writes.at(-1)).toEqual([120 + DOCK_ROOM_GAP, true]);
    expect(writes.some(([room]) => room === 0)).toBe(false);
    expect(view.observers()).toBe(1);

    // Floating (no cover): the room goes, at once.
    setCover(null);
    flush();
    expect(writes.at(-1)).toEqual([0, false]);
    dispose();
  });

  test("the room comes with the page's colour, read again when the page's colours change", async () => {
    const view = fakeView();
    restore = view.restore;
    const mount = mountOf(`
      <div style="background-color: rgb(255, 255, 255)" data-box="0 0 1000 800">
        <p data-box="300 760 600 40">last line</p>
      </div>`);
    mount.setAttribute("data-project-application", "");
    const root = mount.firstElementChild as HTMLElement;
    const [cover, setCover] = createSignal<DockCover | null>({ span, height: 120 });
    const writes: [number, string | null][] = [];
    const dispose = createRoot((dispose) => {
      followDockRoom(document, cover, (room, _glide, fill) => writes.push([room, fill]));
      return dispose;
    });
    flush();
    view.frames();
    const room = 120 + DOCK_ROOM_GAP;
    expect(writes).toEqual([[room, "rgb(255, 255, 255)"]]);

    // The end of a background colour's transition reads the fill at once; another property's does not.
    root.style.backgroundColor = "rgb(15, 23, 42)";
    const ended = (propertyName: string): Event =>
      Object.assign(new Event("transitionend", { bubbles: true }), { propertyName });
    root.dispatchEvent(ended("color"));
    expect(writes).toHaveLength(1);
    root.dispatchEvent(ended("background-color"));
    expect(writes.at(-1)).toEqual([room, "rgb(15, 23, 42)"]);

    // A new colour mode or installed stylesheet scans again, with the mount's other changes.
    root.style.backgroundColor = "rgb(2, 6, 23)";
    document.dispatchEvent(new Event("karst:color-mode"));
    await new Promise((resolve) => setTimeout(resolve, DOCK_ROOM_THROTTLE_MS + 50));
    expect(writes.at(-1)).toEqual([room, "rgb(2, 6, 23)"]);

    setCover(null);
    flush();
    expect(writes.at(-1)).toEqual([0, null]);
    dispose();
  });
});
