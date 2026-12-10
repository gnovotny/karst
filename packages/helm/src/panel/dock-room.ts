// The room the application's scroller adds after its content so that what lies under the shown
// dock can scroll clear of it: no more than the page's lowest visible content inside the dock's
// width needs, and none when nothing reaches under the dock. The shell stylesheet draws it as a
// spacer after the application's root (`--host-helm-dock-room`). A full-height root already ends
// above the resting dock (`--host-helm-dock-rest`), so it gets room only while the open card
// covers more.
//
// The scan reads the boxes of the application's elements, so it runs only while the dock stands on
// the bottom edge, and again only after a change that can move content: the application's DOM, the
// size of the mount or of its root, or the dock's covered height or span. Changes in a burst share one
// scan (`DOCK_ROOM_THROTTLE_MS`). A change of the dock's cover scans at once and glides with the
// dock's resize, so a page scrolled to its end follows the dock's edge (`followDockRoom`).
//
// The spacer lies after the application's root, so nothing of the application paints it. Each
// scan that finds room also reads the colour the page shows at its bottom edge (`dockRoomFill`),
// which the shell stylesheet paints the spacer with (`--host-helm-dock-room-fill`).
//
// Example: a root with `bg-slate-950` on a page whose theme background is white, scrolled to its
// end. Without the fill a white strip shows behind the dock; with it the strip is `bg-slate-950`.
import { COLOR_MODE_EVENT } from "@karst/catalog/color-mode";
import { createEffect, createMemo, untrack } from "solid-js";

import { DOCK_APP_MOUNT, type DockPlacement } from "./dock-model";
import { DOCK_SHEETS_SKIRT } from "./dock-outline";
import { reducedMotion } from "./motion";

/** Changes inside this window after the first share one scan. */
export const DOCK_ROOM_THROTTLE_MS = 100;
/**
 * Added to any room the page needs: the scan reads content, not a card's padding or border below
 * it, so this lets those clear the dock too.
 */
export const DOCK_ROOM_GAP = 16;

/** Elements that paint their whole box as content; the scan does not descend into them. */
const CONTENT_TAGS = new Set([
  "IMG",
  "SVG",
  "VIDEO",
  "CANVAS",
  "IFRAME",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "BUTTON",
  "PROGRESS",
  "METER",
]);

/**
 * The viewport's x range the dock covers: the collapsed body, or the open card's, and its skirts;
 * a narrow dock's whole width.
 */
export function dockCoveredSpan(
  place: DockPlacement,
  open: boolean,
): { readonly left: number; readonly right: number } {
  if (place.narrow) return { left: place.left, right: place.left + place.width };
  const body = open ? place.cardWidth : place.tabWidth;
  const left = place.left + (place.width - body) / 2 - DOCK_SHEETS_SKIRT;
  return { left, right: left + body + 2 * DOCK_SHEETS_SKIRT };
}

/**
 * The room to add after the flow's end (`flowEnd`, in the scroller's content coordinates) so that
 * content ending at `lowest` can scroll `covered` px above the scroller's bottom edge, plus
 * `DOCK_ROOM_GAP`; none when that content already clears the dock. Without room the scroller's
 * bottom edge is at the flow's end, or at its own height (`viewport`) under a shorter flow, so a
 * full-height root that ends above the resting dock needs none. The spacer follows the flow's
 * end, so any room is sized from there.
 */
export function dockRoom(input: {
  readonly lowest: number;
  readonly covered: number;
  readonly flowEnd: number;
  readonly viewport: number;
}): number {
  const need = input.lowest + input.covered;
  if (input.covered <= 0 || input.lowest <= 0 || need <= Math.max(input.flowEnd, input.viewport))
    return 0;
  return Math.ceil(need - input.flowEnd) + DOCK_ROOM_GAP;
}

function hasOwnText(element: Element): boolean {
  for (let node = element.firstChild; node !== null; node = node.nextSibling)
    if (node.nodeType === 3 && (node.nodeValue ?? "").trim() !== "") return true;
  return false;
}

/** Whether the element clips its content in y: its content is taller than its box and does not overflow visibly. */
function clipsY(element: Element): boolean {
  if (element.scrollHeight <= element.clientHeight + 1 || element.clientHeight === 0) return false;
  const overflow = element.ownerDocument.defaultView?.getComputedStyle(element).overflowY;
  return overflow !== undefined && overflow !== "visible";
}

/** Whether a computed colour paints: not transparent, its alpha (a fourth channel or after a slash) not 0. */
function paints(color: string): boolean {
  return color !== "" && color !== "transparent" && !/[,/]\s*0(?:\.0+)?\s*\)$/u.test(color);
}

/** Whether a computed style draws the box's edge: a background colour or image, a bottom border, a shadow. */
function paintsBox(style: CSSStyleDeclaration): boolean {
  return (
    paints(style.backgroundColor) ||
    (style.backgroundImage !== "" && style.backgroundImage !== "none") ||
    (style.boxShadow !== "" && style.boxShadow !== "none") ||
    (style.borderBottomStyle !== "" &&
      style.borderBottomStyle !== "none" &&
      style.borderBottomStyle !== "hidden" &&
      Number.parseFloat(style.borderBottomWidth) > 0)
  );
}

/**
 * The bottom of the lowest painted content under `mount` that overlaps the span in x, and the end
 * of the mount's flow, both in the mount's content coordinates. Content is an element with text of
 * its own or no element children, a replaced element or control, a box that clips overflowing
 * content (an inner scroller, whose end only the outer scroll can reveal), whose inside is not read,
 * or a card: a box that paints its edge (`paintsBox`), narrower than the mount and ending above the
 * flow's end, so its padding below its text counts. A band across the page or a painted root is no
 * card: the dock does not cut its edge off from its content, and a short page needs no room for it.
 * A box's style is read only when its bottom is below the lowest content found so far.
 */
export function measureDockContent(
  mount: Element,
  span: { readonly left: number; readonly right: number },
): { readonly lowest: number; readonly flowEnd: number } {
  const origin = mount.getBoundingClientRect().top - mount.scrollTop;
  let lowest = 0;
  let flowEnd = 0;
  for (let child = mount.firstElementChild; child !== null; child = child.nextElementSibling) {
    const box = child.getBoundingClientRect();
    if (box.height > 0) flowEnd = Math.max(flowEnd, box.bottom - origin);
  }
  const count = (element: Element): void => {
    const box = element.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) return;
    if (box.right <= span.left || box.left >= span.right) return;
    lowest = Math.max(lowest, box.bottom - origin);
  };
  const view = mount.ownerDocument.defaultView;
  const pageWidth = mount.getBoundingClientRect().width - 1;
  const countCard = (element: Element): void => {
    const box = element.getBoundingClientRect();
    const bottom = box.bottom - origin;
    if (bottom <= lowest || bottom >= flowEnd - 1 || box.width >= pageWidth || box.height === 0)
      return;
    if (box.width === 0 || box.right <= span.left || box.left >= span.right) return;
    if (view !== null && paintsBox(view.getComputedStyle(element))) lowest = bottom;
  };
  // Depth-first over elements, without recursion.
  let element: Element | null = mount.firstElementChild;
  while (element !== null) {
    let descend = true;
    if (element.firstElementChild === null || CONTENT_TAGS.has(element.tagName.toUpperCase())) {
      count(element);
      descend = false;
    } else if (clipsY(element)) {
      count(element);
      descend = false;
    } else if (hasOwnText(element)) count(element);
    else countCard(element);
    if (descend && element.firstElementChild !== null) {
      element = element.firstElementChild;
      continue;
    }
    while (element !== null && element !== mount && element.nextElementSibling === null)
      element = element.parentElement;
    element = element === null || element === mount ? null : element.nextElementSibling;
  }
  return { lowest, flowEnd };
}

/** Boxes below the mount read for the fill: a root, its wrappers, and a last band inside them. */
const DOCK_FILL_DEPTH = 6;

/**
 * Whether a computed colour hides what is behind it. A computed colour names its alpha only below 1,
 * as a fourth comma-separated channel or after a slash.
 */
function opaque(color: string): boolean {
  return (
    color !== "" && color !== "transparent" && color.split(",").length < 4 && !color.includes("/")
  );
}

/**
 * The colour the page shows along its bottom edge, for the room after it: the background colour
 * of the innermost box that ends the mount's flow (`flowEnd`, from `measureDockContent`) at its
 * parent's full width, read from the root down through at most `DOCK_FILL_DEPTH` boxes. Null when
 * none of them paints an opaque colour: the room then shows the page's own background, as a
 * transparent root does. Background images are not read.
 */
export function dockRoomFill(mount: Element, flowEnd: number): string | null {
  const view = mount.ownerDocument.defaultView;
  if (view === null) return null;
  let fill: string | null = null;
  let parent = mount;
  let width = mount.clientWidth;
  let edge = mount.getBoundingClientRect().top - mount.scrollTop + flowEnd;
  for (let depth = 0; depth < DOCK_FILL_DEPTH; depth++) {
    let next: Element | null = null;
    for (
      let child = parent.lastElementChild;
      child !== null;
      child = child.previousElementSibling
    ) {
      const box = child.getBoundingClientRect();
      if (box.height === 0 || box.width < width - 1 || box.bottom < edge - 1) continue;
      const style = view.getComputedStyle(child);
      // A fixed layer reaches the edge only at one scroll position.
      if (style.position === "fixed") continue;
      if (opaque(style.backgroundColor)) fill = style.backgroundColor;
      next = child;
      width = box.width;
      edge = box.bottom;
      break;
    }
    if (next === null) break;
    parent = next;
  }
  return fill;
}

/** What the dock covers: its span in x and its height (`dockCoveredHeight`). */
export interface DockCover {
  readonly span: { readonly left: number; readonly right: number };
  readonly height: number;
}

export interface DockRoomWatch {
  /**
   * The dock's cover changed: scan now, and report whether the room glides. Before the first scan,
   * which waits for layout, nothing.
   */
  readonly rescan: (glide: boolean) => void;
  readonly stop: () => void;
}

/** Receives each room and the colour to paint it with (`dockRoomFill`; null without room). */
export type DockRoomWrite = (room: number, glide: boolean, fill: string | null) => void;

/**
 * Scans the mount (`[data-project-application]`) after layout and after each later change to its
 * DOM or size, at most once per `DOCK_ROOM_THROTTLE_MS`, against the cover `read` returns then,
 * and reports the room and its fill when either changes; `glide` only for a rescan that asked for
 * it. The page's colours change without a change to the mount: a new colour mode or installed
 * stylesheet (`COLOR_MODE_EVENT`) scans again, and the end of a background colour's transition
 * under the mount reads the fill again, since a scan during the transition read a colour on its way.
 */
export function watchDockRoom(
  mount: Element,
  read: () => DockCover,
  onRoom: DockRoomWrite,
): DockRoomWatch {
  const page = mount.ownerDocument;
  const view = page.defaultView;
  if (view === null) return { rescan: () => {}, stop: () => {} };
  let room = -1;
  let fill: string | null = null;
  let flowEnd = 0;
  let timer: number | undefined;
  let frame = 0;
  const report = (nextRoom: number, nextFill: string | null, glide: boolean): void => {
    if (nextRoom === room && nextFill === fill) return;
    room = nextRoom;
    fill = nextFill;
    onRoom(nextRoom, glide, nextFill);
  };
  const scan = (glide: boolean): void => {
    if (timer !== undefined) view.clearTimeout(timer);
    if (frame !== 0) view.cancelAnimationFrame(frame);
    timer = undefined;
    frame = 0;
    const cover = read();
    const measured = measureDockContent(mount, cover.span);
    flowEnd = measured.flowEnd;
    const next = dockRoom({ ...measured, covered: cover.height, viewport: mount.clientHeight });
    report(next, next > 0 ? dockRoomFill(mount, flowEnd) : null, glide);
  };
  const changed = (): void => {
    if (timer === undefined && frame === 0)
      timer = view.setTimeout(() => scan(false), DOCK_ROOM_THROTTLE_MS);
  };
  const recolored = (event: Event): void => {
    if (room > 0 && (event as TransitionEvent).propertyName === "background-color")
      report(room, dockRoomFill(mount, flowEnd), false);
  };
  page.addEventListener(COLOR_MODE_EVENT, changed);
  mount.addEventListener("transitionend", recolored);
  const rescan = (glide: boolean): void => {
    if (room !== -1) scan(glide);
  };
  // The mount's size (the viewport, Helm's width) and its children's (content that grows). Its
  // first callback reports the sizes as observed, which the first scan reads anyway.
  let observed = false;
  const sizes = new view.ResizeObserver(() => {
    if (observed) changed();
    observed = true;
  });
  sizes.observe(mount);
  for (let child = mount.firstElementChild; child !== null; child = child.nextElementSibling)
    sizes.observe(child);
  const mutations = new view.MutationObserver((records) => {
    for (const record of records)
      if (record.target === mount)
        for (const node of record.addedNodes)
          if (node.nodeType === 1) sizes.observe(node as Element);
    changed();
  });
  mutations.observe(mount, { childList: true, subtree: true, characterData: true });
  frame = view.requestAnimationFrame(() => scan(false));
  return {
    rescan,
    stop: () => {
      page.removeEventListener(COLOR_MODE_EVENT, changed);
      mount.removeEventListener("transitionend", recolored);
      mutations.disconnect();
      sizes.disconnect();
      if (timer !== undefined) view.clearTimeout(timer);
      if (frame !== 0) view.cancelAnimationFrame(frame);
    },
  };
}

/**
 * Keeps one `watchDockRoom` on the application's mount while the dock covers the bottom edge
 * (`cover` not null), and rescans it on each change of the cover, gliding unless the person asked
 * for reduced motion. The watch starts and stops only with the cover itself: a restart on a change
 * of the dock's state would unset the room for a frame, and a page scrolled to its end would jump.
 * `write` gets each room and its fill; 0 and no fill, at once, when the cover ends.
 */
export function followDockRoom(
  document: Document,
  cover: () => DockCover | null,
  write: DockRoomWrite,
): void {
  let watch: DockRoomWatch | undefined;
  // An effect runs on each run of its compute, equal value or not: the memo holds the boolean.
  const covering = createMemo(() => cover() !== null);
  createEffect(covering, (on) => {
    const mount = document.querySelector(DOCK_APP_MOUNT);
    if (!on || mount === null) return undefined;
    const current = watchDockRoom(mount, () => untrack(cover)!, write);
    watch = current;
    return () => {
      watch = undefined;
      current.stop();
      write(0, false, null);
    };
  });
  createEffect(cover, (next) => {
    if (next !== null) watch?.rescan(!reducedMotion());
  });
}
