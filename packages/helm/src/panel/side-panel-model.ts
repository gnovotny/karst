// The side panel's state machine and geometry. `side-panel.tsx`
// renders it; this module has no DOM.

/** The narrowest a resize makes the panel; a drag further under it snaps to the strip. */
export const SIDE_PANEL_MIN_WIDTH = 360;
/**
 * The room the viewport needs for the panel to be available: beside Helm, or from the left edge for
 * standalone content. The panel may always be this wide.
 */
export const SIDE_PANEL_ROOM = 560;
const SIDE_PANEL_DEFAULT_WIDTH = 720;
/** The application keeps this much width beside the panel when the viewport has room for both. */
const SIDE_PANEL_APPLICATION_MIN_WIDTH = 320;
export const SIDE_PANEL_WIDTH_STEP = 16;
/** The panel's scroller, which holds the shown content: an owner finds it to follow its content. */
export const SIDE_PANEL_SCROLLER = "[data-helm-side-scroll]";

export type SidePanelView = "closed" | "open" | "collapsed";

export interface SidePanelState<C> {
  readonly view: SidePanelView;
  /** The owner whose content is shown; null while closed. */
  readonly owner: string | null;
  readonly title: string;
  readonly content: C | null;
  /**
   * The content shows without Studio, from the viewport's left edge (the dock's activity): opening
   * it closes Studio, and opening Studio closes it. It does not collapse to the strip.
   */
  readonly standalone: boolean;
  /** The content fills the panel and scrolls inside itself (the graph, the file viewer): no scrollbar gutter is reserved. */
  readonly fill: boolean;
  /** The content opens at the panel's widest and keeps its own width (the graph). */
  readonly wide: boolean;
  /** Room beside Helm's edge. */
  readonly available: boolean;
  /** Room from the viewport's left edge, for standalone content. */
  readonly availableAlone: boolean;
}

export type SidePanelEvent<C> =
  | {
      readonly kind: "open";
      readonly owner: string;
      readonly title: string;
      readonly content: C;
      readonly standalone?: boolean;
      readonly fill?: boolean;
      readonly wide?: boolean;
    }
  | { readonly kind: "collapse" }
  | { readonly kind: "restore" }
  | { readonly kind: "close"; readonly owner: string }
  | { readonly kind: "available"; readonly available: boolean; readonly availableAlone: boolean };

export function closedSidePanel<C>(
  available: boolean,
  availableAlone = available,
): SidePanelState<C> {
  return {
    view: "closed",
    owner: null,
    title: "",
    content: null,
    standalone: false,
    fill: false,
    wide: false,
    available,
    availableAlone,
  };
}

/** Whether the room the state's content needs is there. */
const fits = <C>(state: SidePanelState<C>, standalone: boolean): boolean =>
  standalone ? state.availableAlone : state.available;

/**
 * One owner at a time: opening for another owner replaces the content, and `close` is a no-op for
 * an owner whose content isn't shown. A panel without the room its content needs is closed, and
 * content does not open without its room.
 */
export function nextSidePanel<C>(
  state: SidePanelState<C>,
  event: SidePanelEvent<C>,
): SidePanelState<C> {
  switch (event.kind) {
    case "open": {
      const standalone = event.standalone === true;
      if (!fits(state, standalone)) return state;
      return {
        ...state,
        view: "open",
        owner: event.owner,
        title: event.title,
        content: event.content,
        standalone,
        fill: event.fill === true,
        wide: event.wide === true,
      };
    }
    case "collapse":
      return state.view === "open" && !state.standalone ? { ...state, view: "collapsed" } : state;
    case "restore":
      return state.view === "collapsed" ? { ...state, view: "open" } : state;
    case "close":
      return state.view !== "closed" && state.owner === event.owner
        ? closedSidePanel(state.available, state.availableAlone)
        : state;
    case "available": {
      if (event.available === state.available && event.availableAlone === state.availableAlone)
        return state;
      const next = { ...state, available: event.available, availableAlone: event.availableAlone };
      return state.view === "closed" || fits(next, state.standalone)
        ? next
        : closedSidePanel(event.available, event.availableAlone);
    }
  }
}

/**
 * Whether a change takes the shown content away: the panel closes, or another content replaces it.
 * Collapsing to the strip keeps it.
 */
export function sidePanelContentLeaves<C>(
  before: SidePanelState<C>,
  after: SidePanelState<C>,
): boolean {
  return before.view !== "closed" && (after.view === "closed" || after.content !== before.content);
}

/** Whether the viewport has room beside Helm's edge for the panel. */
export function sidePanelAvailable(viewport: number, helmWidth: number): boolean {
  return viewport >= helmWidth + SIDE_PANEL_ROOM;
}

/**
 * The shown width for a requested one: at least the minimum, and at most the application's width
 * right of Helm less the room it keeps. That most is never under `SIDE_PANEL_ROOM`. `Infinity` is the
 * widest; `NaN` (nothing stored) is the default.
 */
export function sidePanelWidth(requested: number, viewport: number, helmWidth: number): number {
  const max = Math.max(SIDE_PANEL_ROOM, viewport - helmWidth - SIDE_PANEL_APPLICATION_MIN_WIDTH);
  const value = Number.isNaN(requested) ? SIDE_PANEL_DEFAULT_WIDTH : requested;
  return Math.round(Math.max(SIDE_PANEL_MIN_WIDTH, Math.min(max, value)));
}

/** The width standalone content opens at: Studio's default (`HELM_PANEL_WIDTH.default`). */
export const SIDE_PANEL_STANDALONE_DEFAULT_WIDTH = 520;
/** What standalone content leaves right of it: the dock's least part (`dockLayout`). */
const SIDE_PANEL_STANDALONE_ROOM = 360;

/**
 * Standalone content's shown width for a requested one, from the viewport's left edge: at least the
 * minimum, at most the viewport less the dock's least part (never under the minimum), and never
 * over the viewport. `Infinity` is the widest; `NaN` (nothing stored) is the default.
 */
export function standaloneSidePanelWidth(requested: number, viewport: number): number {
  const max = Math.max(SIDE_PANEL_MIN_WIDTH, viewport - SIDE_PANEL_STANDALONE_ROOM);
  const value = Number.isNaN(requested) ? SIDE_PANEL_STANDALONE_DEFAULT_WIDTH : requested;
  return Math.round(Math.min(viewport, Math.max(SIDE_PANEL_MIN_WIDTH, Math.min(max, value))));
}
