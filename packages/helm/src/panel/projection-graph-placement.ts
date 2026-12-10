/**
 * Where the Projection tab shows its graph and Files' viewer, with no DOM: in the side panel when
 * the viewport has room, otherwise in the tab. The tab feeds it the side panel's state and its own
 * visibility, and runs the command it returns against the side panel, for the holder
 * `projectionSideHolder` names.
 *
 * - The switch is Tree | Graph | Files. Graph opens the side panel when it is available, else
 *   shows in the tab. Files replaces the outline in the tab, as the graph in the tab does; a graph
 *   in the side panel stays.
 * - An opened file shows in the side panel when it is available, else below the Files tree. The
 *   last one opened holds the side panel (R11): opening a file while the graph holds it moves the
 *   graph behind its switch, and opening the graph moves the viewer below the tree. A file opened
 *   from the outline (a Structure row's Open source, R8) switches to Files first.
 * - The side panel closed by the person, or given to another owner, is its holder closed: the
 *   graph, or the file. Closed because the viewport lost room, the graph moves into the tab (behind
 *   its switch while Files shows) and the viewer below the tree. Regaining room moves neither back.
 * - Tree closes what the tab holds in the side panel; the viewer moves below the tree. A node's
 *   page or Pick while Files shows returns the tab to the outline and leaves the side panel (R24).
 * - Hiding the tab closes the panel; showing it again reopens it as it was (open or collapsed), or
 *   in the tab when there is no longer room.
 * - A reload starts as a hidden tab does: the stored holder is suspended until the tab shows.
 */

export type ProjectionGraphMode = "tree" | "side" | "tab";

/** Where the open file shows; `none` while no file is open. */
export type ProjectionViewerMode = "none" | "below" | "side";

export interface ProjectionGraphPlacement {
  readonly mode: ProjectionGraphMode;
  /** Files replaces the outline in the tab. */
  readonly files: boolean;
  readonly viewer: ProjectionViewerMode;
  /** The side panel's last view while the graph or the viewer holds it. */
  readonly side: "open" | "collapsed";
  /** The tab is hidden and closed the panel it showed its holder in; showing the tab reopens it. */
  readonly suspended: boolean;
}

/** The side panel as the tab sees it; `owner` is who shows content, null while closed. */
interface ProjectionSidePanelObservation {
  readonly available: boolean;
  readonly view: "closed" | "open" | "collapsed";
  readonly owner: string | null;
}

export type ProjectionGraphPlacementEvent =
  /** The switch's Graph. */
  | { readonly kind: "graph"; readonly available: boolean }
  /** The switch's Tree. */
  | { readonly kind: "tree" }
  /** The switch's Files. */
  | { readonly kind: "files" }
  /** A node's page or Pick needs the outline's place: Files gives it back, the side panel stays (R24). */
  | { readonly kind: "outline" }
  /** A file opened in Files, or from the outline by Open source, which switches to Files. */
  | { readonly kind: "file"; readonly available: boolean }
  /** The open file closed: none is selected. */
  | { readonly kind: "unfile" }
  | ({ readonly kind: "panel" } & ProjectionSidePanelObservation)
  | { readonly kind: "hide" }
  | { readonly kind: "show"; readonly available: boolean };

export type ProjectionSidePanelCommand = "open" | "open-collapsed" | "close";

export const PROJECTION_GRAPH_OWNER = "projection";
export const PROJECTION_FILES_OWNER = "projection-files";

export const initialProjectionGraphPlacement: ProjectionGraphPlacement = Object.freeze({
  mode: "tree",
  files: false,
  viewer: "none",
  side: "open",
  suspended: false,
});

/** What a reload restores: the placement, and the file the viewer had open. */
export interface RestoredProjectionSide {
  readonly placement: ProjectionGraphPlacement;
  readonly path?: string;
}

/** The side panel's holder as stored; null while the tab holds nothing there, or no file is open. */
export function encodeProjectionSide(
  state: ProjectionGraphPlacement,
  path: string | undefined,
): string | null {
  switch (projectionSideHolder(state)) {
    case null:
      return null;
    case PROJECTION_GRAPH_OWNER:
      return JSON.stringify({ holder: "graph", side: state.side });
    case PROJECTION_FILES_OWNER:
      return path === undefined ? null : JSON.stringify({ holder: "file", side: state.side, path });
  }
}

/** The placement a stored holder restores; the initial one for anything else. */
export function restoreProjectionSide(stored: string | null): RestoredProjectionSide {
  const none = { placement: initialProjectionGraphPlacement };
  if (stored === null) return none;
  let value: { holder?: unknown; side?: unknown; path?: unknown } | null;
  try {
    value = JSON.parse(stored) as typeof value;
  } catch {
    return none;
  }
  const side = value?.side;
  if (side !== "open" && side !== "collapsed") return none;
  const placement: ProjectionGraphPlacement = {
    ...initialProjectionGraphPlacement,
    side,
    suspended: true,
  };
  if (value?.holder === "graph") return { placement: { ...placement, mode: "side" } };
  if (value?.holder === "file" && typeof value.path === "string" && value.path !== "")
    return { placement: { ...placement, files: true, viewer: "side" }, path: value.path };
  return none;
}

/** The side panel's owner the tab shows there, or would reopen there while suspended. */
export function projectionSideHolder(
  state: ProjectionGraphPlacement,
): typeof PROJECTION_GRAPH_OWNER | typeof PROJECTION_FILES_OWNER | null {
  if (state.mode === "side") return PROJECTION_GRAPH_OWNER;
  return state.viewer === "side" ? PROJECTION_FILES_OWNER : null;
}

/** Out of the side panel: the graph behind its switch, or in the tab while the outline shows; the viewer below the tree. */
const unheld = (state: ProjectionGraphPlacement, lostRoom: boolean): ProjectionGraphPlacement => ({
  ...state,
  mode: state.mode !== "side" ? state.mode : lostRoom && !state.files ? "tab" : "tree",
  viewer: state.viewer !== "side" ? state.viewer : lostRoom ? "below" : "none",
});

export function nextProjectionGraphPlacement(
  state: ProjectionGraphPlacement,
  event: ProjectionGraphPlacementEvent,
): {
  readonly state: ProjectionGraphPlacement;
  readonly command?: ProjectionSidePanelCommand;
} {
  const holder = projectionSideHolder(state);
  const below: ProjectionViewerMode = state.viewer === "side" ? "below" : state.viewer;
  switch (event.kind) {
    case "graph":
      return event.available
        ? {
            state: {
              mode: "side",
              files: false,
              viewer: below,
              side: "open",
              suspended: false,
            },
            command: "open",
          }
        : {
            state: {
              ...state,
              mode: "tab",
              files: false,
              viewer: below,
              suspended: false,
            },
          };
    case "tree": {
      const next = {
        ...state,
        mode: "tree",
        files: false,
        viewer: below,
        suspended: false,
      } as const;
      return holder !== null && !state.suspended
        ? { state: next, command: "close" }
        : { state: next };
    }
    case "files":
      return {
        state: {
          ...state,
          files: true,
          mode: state.mode === "tab" ? "tree" : state.mode,
        },
      };
    case "outline":
      return state.files ? { state: { ...state, files: false } } : { state };
    case "file":
      return event.available
        ? {
            state: {
              // Files shows; the graph moves behind its switch.
              mode: "tree",
              files: true,
              viewer: "side",
              side: "open",
              suspended: false,
            },
            command: "open",
          }
        : {
            state: {
              ...nextProjectionGraphPlacement(state, { kind: "files" }).state,
              viewer: "below",
            },
          };
    case "unfile": {
      if (state.viewer === "none") return { state };
      const next = {
        ...state,
        viewer: "none",
        suspended: holder === PROJECTION_FILES_OWNER ? false : state.suspended,
      } as const;
      return holder === PROJECTION_FILES_OWNER && !state.suspended
        ? { state: next, command: "close" }
        : { state: next };
    }
    case "panel": {
      // While suspended the tab closed the panel itself; nothing it observes is the person's.
      if (holder === null || state.suspended) return { state };
      if (event.owner === holder && event.view !== "closed") {
        return event.view === state.side ? { state } : { state: { ...state, side: event.view } };
      }
      // Another owner replaced the holder, or the person closed it: closed. Lost room: moved.
      return { state: unheld(state, !event.available && event.owner === null) };
    }
    case "hide":
      return holder !== null && !state.suspended
        ? { state: { ...state, suspended: true }, command: "close" }
        : { state };
    case "show":
      if (!state.suspended) return { state };
      if (!event.available) return { state: { ...unheld(state, true), suspended: false } };
      return {
        state: { ...state, suspended: false },
        command: state.side === "collapsed" ? "open-collapsed" : "open",
      };
  }
}
