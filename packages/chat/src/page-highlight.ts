// Boxes Helm draws over project elements: the picker's hover box, the
// composer's selected elements, the rendered matches of a classifier target question's options, and
// the Structure view's selected rendering beside the other renderings of its row (`secondary`), and
// a drag's drop indicator: an insertion line before or after a rendering, or the `target` box. One
// fixed, pointer-transparent overlay per use, marked `data-helm-element-picker` so page capture
// and the picker never read it. The overlay sits above everything the app draws (its dialogs and
// menus too) but is clipped away from Helm's own regions, the shell's aside and the side panel
// beside it, and masked away from the dock's sheets, so a box never covers them (R28). Boxes and
// regions are measured when shown and again on scroll, resize, a highlighted element's or a Helm
// region's resize, a change inside the project mount, the side panel's host shown or hidden, or the
// dock's sheets redrawn or moved; nothing polls.

export type PageHighlightTone = "hover" | "selected" | "secondary" | "candidate" | "target";

export interface PageHighlightBox {
  /** Every root node of one rendering; non-element and disconnected nodes draw nothing. */
  readonly nodes: readonly Node[];
  readonly label: string;
  readonly tone: PageHighlightTone;
  /**
   * Draw an insertion line instead of outlines: across the top edge of the first element root
   * (`before`) or the bottom edge of the last (`after`).
   */
  readonly line?: "before" | "after";
}

export interface PageHighlight {
  /** Replace the boxes and draw them now. */
  show(boxes: readonly PageHighlightBox[]): void;
  dispose(): void;
}

const COLOURS: {
  readonly [T in PageHighlightTone]: {
    readonly border: string;
    readonly fill: string;
    /** The label's background and the insertion line. */
    readonly accent: string;
  };
} = {
  hover: { border: "2px solid #2563eb", fill: "rgba(37,99,235,0.08)", accent: "#2563eb" },
  selected: { border: "2px dashed #2563eb", fill: "transparent", accent: "#2563eb" },
  secondary: {
    border: "1px dashed rgba(37,99,235,0.55)",
    fill: "transparent",
    accent: "#2563eb",
  },
  candidate: { border: "2px solid #9333ea", fill: "rgba(147,51,234,0.08)", accent: "#9333ea" },
  target: { border: "2px solid #16a34a", fill: "rgba(22,163,74,0.12)", accent: "#16a34a" },
};
/** The `selected` box's number badge; the composer's chip wears the same one. */
export const SELECTED_BADGE = { background: COLOURS.selected.accent, color: "white" } as const;
/** The insertion line's thickness, centred on the edge. */
const LINE = 3;

/** Helm's rectangular regions: the shell's aside and the side panel, fixed beside it but inside its DOM. */
const HELM_REGIONS = "[data-helm-shell], [data-helm-side-panel]";
/**
 * The dock's sheets (`helm-dock.tsx`): each an SVG over the dock's box whose path is that sheet's
 * outline, its body and hill. Their union is what the dock draws; its box also spans the page
 * beside the hills and around the skirts, which a highlight must not lose, so the dock is masked by
 * the outlines, not clipped by a rectangle.
 */
const DOCK_SHEETS = "[data-helm-dock-sheet]";
/** Every place Helm draws over the page. */
export const HELM_AREAS = `${HELM_REGIONS}, ${DOCK_SHEETS}`;
/** The dock's host: its sheets' paths and its view's place change there as it resizes and glides. */
const DOCK_HOST = "[data-helm-dock]";
/** The side panel's host, whose `hidden` opens and closes the panel. */
const HELM_SIDE_HOST = "[data-helm-side]";

interface Area {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

/** `area` less `cut`: up to four disjoint pieces (above, below, left, right of the cut). */
function subtract(area: Area, cut: Area): Area[] {
  if (cut.left >= area.right || area.left >= cut.right) return [area];
  if (cut.top >= area.bottom || area.top >= cut.bottom) return [area];
  const top = Math.max(area.top, cut.top);
  const bottom = Math.min(area.bottom, cut.bottom);
  const pieces: Area[] = [
    { left: area.left, top: area.top, right: area.right, bottom: cut.top },
    { left: area.left, top: cut.bottom, right: area.right, bottom: area.bottom },
    { left: area.left, top, right: cut.left, bottom },
    { left: cut.right, top, right: area.right, bottom },
  ];
  return pieces.filter((piece) => piece.right > piece.left && piece.bottom > piece.top);
}

/**
 * The overlay's mask: the viewport less every shown dock sheet's outline, as an SVG image; "" when
 * no sheet shows. The paths are the sheets' own `d`, moved to where each sheet's SVG is.
 */
function dockMask(document: Document): string {
  const paths: string[] = [];
  for (const sheet of document.querySelectorAll(DOCK_SHEETS)) {
    const { left, top, width, height } = sheet.getBoundingClientRect();
    const d = sheet.querySelector("path")?.getAttribute("d") ?? "";
    if (width <= 0 || height <= 0 || d === "") continue;
    paths.push(`<path transform="translate(${left} ${top})" d="${d}"/>`);
  }
  if (paths.length === 0) return "";
  const window = document.defaultView!;
  const size = `width="${window.innerWidth}" height="${window.innerHeight}"`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" ${size}><mask id="m"><rect ${size} fill="white"/>` +
    `<g fill="black">${paths.join("")}</g></mask><rect ${size} fill="white" mask="url(#m)"/></svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
}

/** The overlay's clip: the viewport less every shown Helm region; "" when none shows. */
function helmClip(document: Document): string {
  // Even-odd fill draws where two holes overlap, so each region adds only what earlier ones miss.
  const holes: Area[] = [];
  for (const region of document.querySelectorAll(HELM_REGIONS)) {
    const { left, top, right, bottom } = region.getBoundingClientRect();
    if (right <= left || bottom <= top) continue;
    let pieces: Area[] = [{ left, top, right, bottom }];
    for (const hole of holes) pieces = pieces.flatMap((piece) => subtract(piece, hole));
    holes.push(...pieces);
  }
  if (holes.length === 0) return "";
  const window = document.defaultView!;
  const box = (area: Area): string =>
    `M${area.left} ${area.top}H${area.right}V${area.bottom}H${area.left}Z`;
  const viewport = { left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
  return `path(evenodd, "${[viewport, ...holes].map(box).join(" ")}")`;
}

/** Follows where elements are on the page; see the module comment for what it hears. */
export interface PageLayoutWatch {
  /** Follow these elements in place of the earlier ones; none stops listening. */
  watch(nodes: readonly Node[]): void;
  dispose(): void;
}

/** Call `changed`, at most once a frame, when a watched element or a Helm region may have moved. */
export function watchPageLayout(document: Document, changed: () => void): PageLayoutWatch {
  const window = document.defaultView!;
  let frame: number | undefined;
  let listening = false;
  const run = (): void => {
    frame = undefined;
    changed();
  };
  const schedule = (): void => {
    if (frame === undefined) frame = window.requestAnimationFrame(run);
  };
  const resize =
    typeof window.ResizeObserver === "function" ? new window.ResizeObserver(schedule) : undefined;
  // Observe only the app and the side host: drawing the overlay must not schedule another measurement.
  const mutation = new window.MutationObserver(schedule);
  const listen = (on: boolean): void => {
    if (on === listening) return;
    listening = on;
    if (on) {
      document.addEventListener("scroll", schedule, true);
      window.addEventListener("resize", schedule);
      const project = document.querySelector("[data-project-application]");
      if (project !== null) mutation.observe(project, { childList: true, subtree: true });
      const side = document.querySelector(HELM_SIDE_HOST);
      if (side !== null) mutation.observe(side, { attributes: true, attributeFilter: ["hidden"] });
      // The dock redraws its sheets' paths and moves its view (`style`) as it resizes and glides.
      const dock = document.querySelector(DOCK_HOST);
      if (dock !== null)
        mutation.observe(dock, {
          attributes: true,
          subtree: true,
          attributeFilter: ["d", "style"],
        });
    } else {
      document.removeEventListener("scroll", schedule, true);
      window.removeEventListener("resize", schedule);
      mutation.disconnect();
    }
  };
  return {
    watch(nodes) {
      resize?.disconnect();
      for (const node of nodes) if (node.nodeType === 1) resize?.observe(node as Element);
      // Helm's regions too, so a clip follows them resized, opened or closed.
      if (nodes.length > 0)
        for (const region of document.querySelectorAll(HELM_REGIONS)) resize?.observe(region);
      listen(nodes.length > 0);
    },
    dispose() {
      listen(false);
      resize?.disconnect();
      if (frame !== undefined) window.cancelAnimationFrame(frame);
      frame = undefined;
    },
  };
}

/** Create an overlay named `role` (`data-helm-element-picker="<role>"`); it is empty until `show`. */
export function createPageHighlight(document: Document, role: string): PageHighlight {
  const window = document.defaultView!;
  const overlay = document.createElement("div");
  overlay.setAttribute("data-helm-element-picker", role);
  overlay.setAttribute("aria-hidden", "true");
  overlay.style.cssText =
    "position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;display:none;mask-repeat:no-repeat";
  document.body.append(overlay);
  let boxes: readonly PageHighlightBox[] = [];

  const paint = (): void => {
    // Measured with the boxes, before the overlay's own change dirties layout.
    const clip = boxes.length === 0 ? "" : helmClip(document);
    const mask = boxes.length === 0 ? "" : dockMask(document);
    const parts: HTMLElement[] = [];
    for (const box of boxes) {
      const colour = COLOURS[box.tone];
      const roots = box.nodes.filter(
        (node): node is Element => node.nodeType === 1 && node.isConnected,
      );
      const drawn =
        box.line === "before" ? roots.slice(0, 1) : box.line === "after" ? roots.slice(-1) : roots;
      let labelled = false;
      for (const root of drawn) {
        const rect = root.getBoundingClientRect();
        const top =
          box.line === undefined
            ? rect.top
            : (box.line === "before" ? rect.top : rect.bottom) - LINE / 2;
        const part = document.createElement("div");
        part.style.cssText =
          box.line === undefined
            ? `position:absolute;box-sizing:border-box;border:${colour.border};border-radius:2px;background:${colour.fill}`
            : `position:absolute;border-radius:${LINE}px;background:${colour.accent}`;
        Object.assign(part.style, {
          left: `${rect.left}px`,
          top: `${top}px`,
          width: `${rect.width}px`,
          height: `${box.line === undefined ? rect.height : LINE}px`,
        });
        parts.push(part);
        if (labelled || box.label === "") continue;
        labelled = true;
        const label = document.createElement("div");
        label.style.cssText =
          "position:absolute;box-sizing:border-box;max-width:100%;height:22px;padding:2px 6px;border-radius:3px;" +
          `background:${colour.accent};color:white;font:12px/18px ui-monospace,monospace;white-space:nowrap;overflow:hidden;text-overflow:ellipsis`;
        label.textContent = box.label;
        Object.assign(label.style, {
          left: `${Math.max(0, Math.min(rect.left, window.innerWidth - 100))}px`,
          top: `${Math.max(0, top >= 24 ? top - 24 : top)}px`,
        });
        parts.push(label);
      }
    }
    overlay.replaceChildren(...parts);
    overlay.style.clipPath = parts.length === 0 ? "" : clip;
    overlay.style.setProperty("mask-image", parts.length === 0 ? "" : mask);
    overlay.style.display = parts.length === 0 ? "none" : "block";
  };
  const layout = watchPageLayout(document, paint);

  return {
    show(next) {
      boxes = next;
      layout.watch(boxes.flatMap((box) => box.nodes));
      paint();
    },
    dispose() {
      layout.dispose();
      overlay.remove();
    },
  };
}
