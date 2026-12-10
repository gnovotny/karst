// The projection graph view: the mapped graph in AntV G6, layered left to right (`dagre`) with
// areas as collapsed combos and assemblies as open ones. G6 is not part of `karst/helm`: it is the shell's frozen graph asset
// (`projection-graph-runtime.ts`), which the shell's loader on the Projection host imports on the
// graph's first open. This module imports only G6's types. Library code cannot import a URL itself:
// the partition refuses a non-literal `import()`.
//
// The board (Q1 A): a dotted canvas on `--background`, a toolbar (zoom in, out, fit, lay out again,
// full screen) with the `+`, `-`, `0` and `f` keys on the focused canvas, a failure as a status
// pill; selection a 2px `primary` ring, faded elements at 0.4, combos at radius 8, labels in the
// panel's font at 12 / 13 px, growing up to twice that as the view zooms out; fit and zoom ease
// over 160 ms, at once under reduced motion. Nodes stay G6 circles: G6 draws the graph, not DOM cards.
//
// Class strings stay static literals: the UI stylesheet generator scans this source text.

import type { JSX } from "@solidjs/web";
import { IconButton } from "@karst/catalog";
import { createEffect, createSignal, For, onSettled, Show, untrack, type Accessor } from "solid-js";
import type { Graph, GraphOptions, IPointerEvent } from "@antv/g6";
import type { ApplicationNodeIdV1 } from "@karst/authoring-surface/application-projection-contract";

import {
  projectionCombosAround,
  projectionDrawing,
  projectionGraphData,
  projectionLabelScale,
  projectionNeighbourhood,
  projectionStretch,
  projectionStretched,
  type ProjectionGraphPositions,
  type ProjectionGraphCombo,
  type ProjectionGraphData,
  type ProjectionGraphEdge,
  type ProjectionGraphNode,
  type ProjectionGraphToken,
} from "./projection-graph-data";
import { HelmIcon, type HelmIconName } from "./helm-icons";
import { HELM_OVERLAY_MARKS } from "./helm-theme";
import { isProjectionDrawn, type ProjectionIndex } from "./projection-model";
import type { ProjectionStore } from "./projection-store";

/** The shell's graph asset module. */
export type ProjectionGraphRuntime = typeof import("./projection-graph-runtime");

/** The loader the shell installs on the Projection host (`@karst/browser-shell` `project-browser-settings.ts`). */
type ProjectionGraphHost = Element & { karstLoadProjectionGraph?: () => Promise<unknown> };

/**
 * The G6 loader of the Projection host `element` (the tab's `[data-projection]` mount), or
 * undefined where the shell serves no graph asset. The loaded module is checked to be the asset.
 */
export function projectionGraphRuntimeLoader(
  element: Element,
): (() => Promise<ProjectionGraphRuntime>) | undefined {
  const load = (element as ProjectionGraphHost).karstLoadProjectionGraph;
  if (typeof load !== "function") return undefined;
  return async () => {
    const runtime = await load();
    if (
      runtime === null ||
      typeof runtime !== "object" ||
      typeof (runtime as { Graph?: unknown }).Graph !== "function"
    ) {
      throw new TypeError("the projection graph module does not export Graph");
    }
    return runtime as ProjectionGraphRuntime;
  };
}

export interface ProjectionGraphViewProps {
  /** The shared selection: a click selects a node or area, a click on the canvas clears it. */
  readonly store: Pick<ProjectionStore, "selected" | "select">;
  /** The indexed graph; a new index (a new basis) redraws when what is drawn differs, keeping what is opened and closed. */
  readonly index: Accessor<ProjectionIndex>;
  /**
   * The closed areas and assemblies, owned by the tab so that they outlive this view; the view
   * adds and removes ids.
   */
  readonly closed: Set<string>;
  /** G6, from `projectionGraphRuntimeLoader`; called on the first render. */
  readonly load: () => Promise<ProjectionGraphRuntime>;
  /**
   * A double click on a node: open its detail in the tab. A double click on a combo opens or
   * closes it. Both clicks must hit the element.
   */
  readonly onOpen: (id: ApplicationNodeIdV1) => void;
  /** "Neighbours" in the toolbar: fade everything but the selection and its direct edges' ends. */
  readonly neighbours: Accessor<boolean>;
  readonly onNeighbours: () => void;
}

const TOKENS = [
  "tag-blue",
  "tag-green",
  "tag-amber",
  "tag-orange",
  "tag-pink",
  "tag-purple",
  "tag-red",
  "tag-teal",
  "tag-gray",
] as const satisfies readonly ProjectionGraphToken[];
const SURFACES = [
  "background",
  "foreground",
  "muted",
  "muted-foreground",
  "border",
  "primary",
  // An assembly's orange: the orange tag's tokens are too pale or too dark for a thin line.
  "warning-foreground",
] as const;
type Palette = Readonly<
  Record<
    ProjectionGraphToken | `${ProjectionGraphToken}-foreground` | (typeof SURFACES)[number],
    string
  > & { readonly font: string }
>;

/**
 * The panel's colour tokens as sRGB: a probe resolves `var()` chains, a 1×1 canvas converts the
 * computed colour (often `oklch()`, which G6's colour parsing does not read) to `rgba()`.
 */
function readPalette(host: HTMLElement): Palette {
  const probe = host.ownerDocument.createElement("span");
  probe.hidden = true;
  host.append(probe);
  const context = host.ownerDocument
    .createElement("canvas")
    .getContext("2d", { willReadFrequently: true });
  const resolve = (token: string): string => {
    probe.style.color = `var(--${token})`;
    const computed = getComputedStyle(probe).color;
    if (context === null) return computed;
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = "#000";
    context.fillStyle = computed;
    context.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = context.getImageData(0, 0, 1, 1).data;
    return `rgba(${r}, ${g}, ${b}, ${(a! / 255).toFixed(3)})`;
  };
  const names = [...TOKENS, ...TOKENS.map((token) => `${token}-foreground`), ...SURFACES];
  const palette = {
    ...Object.fromEntries(names.map((token) => [token, resolve(token)])),
    // The canvas draws its labels in the panel's own font (DM Sans in Helm).
    font: getComputedStyle(host).fontFamily,
  } as Palette;
  probe.remove();
  return palette;
}

// Sizes in graph units. The layout centres each element in a footprint that includes its label
// and the gaps around it: a node's label sits to its right, cut at NODE_LABEL_WIDTH, and a hollow
// combo's (`projectionHollowCombos`: collapsed, or open with nothing drawn in it) above it. An open
// combo with members is sized by them.
const NODE_SIZE = 18;
const NODE_LABEL_GAP = 4;
/** About 18 characters at 12 px; a longer name ends in an ellipsis. */
const NODE_LABEL_WIDTH = 112;
const COMBO_PADDING = 12;
const COLLAPSED_SIZE = 36;
const COMBO_LABEL_WIDTH = 96;
const COMBO_LABEL_HEIGHT = 28;
/** The gap between a label and the next layer, and between the elements of one layer. */
const LAYER_GAP = 24;
const ROW_GAP = 8;
/** The layout's own gaps, which keep open combos' borders and labels apart. */
const LAYER_SEPARATION = 8;
const ROW_SEPARATION = 20;
/**
 * A node's footprint width: centred in it, the node has half on each side, and the right half must
 * hold its label and LAYER_GAP up to the left half of the next layer's footprint.
 */
const NODE_FOOTPRINT = NODE_SIZE + NODE_LABEL_GAP + NODE_LABEL_WIDTH + LAYER_GAP;
/** Around the fitted graph; the bottom also clears the toolbar. */
const FIT_PADDING = [24, 24, 56, 24];
/** The viewport eases over 160 ms, at once under reduced motion. */
const VIEWPORT_EASE = { duration: 160, easing: "ease-out" } as const;
const ZOOM_STEP = 1.25;
/** Below zoom 1 labels keep their size on screen, up to this multiple of their size in graph units. */
const LABEL_MAX_SCALE = 2;
/** The most the layout is stretched along its short axis to take the canvas's shape. */
const STRETCH_MAX = 3;
/** The room around the outermost centres, which a stretch does not grow: a node with its label, a hollow combo with its. */
const STRETCH_EDGE = [NODE_FOOTPRINT, COLLAPSED_SIZE + 2 * COMBO_LABEL_HEIGHT] as const;

/** The toolbar's zoom controls, with the key each answers to on the canvas. */
const ZOOM_CONTROLS: readonly {
  readonly action: "in" | "out" | "fit";
  readonly label: string;
  readonly key: string;
  readonly icon: HelmIconName;
}[] = [
  { action: "in", label: "Zoom in", key: "+", icon: "plus" },
  { action: "out", label: "Zoom out", key: "-", icon: "minus" },
  { action: "fit", label: "Fit to view", key: "0", icon: "fit" },
];

const reducedMotion = (host: HTMLElement): boolean =>
  host.ownerDocument.defaultView?.matchMedia("(prefers-reduced-motion: reduce)").matches ?? false;

/**
 * Layers left to right, so `renders` and `uses` chains read as columns; open combos are clusters
 * (`compound`). `dagre` throws when its order constraints between open combos form a cycle;
 * `antv-dagre` draws those graphs, though its open combos may overlap.
 */
function layoutOptions(
  hollow: () => ReadonlySet<string>,
  type: "dagre" | "antv-dagre" = "dagre",
): NonNullable<GraphOptions["layout"]> {
  return {
    type,
    rankdir: "LR",
    ...(type === "dagre"
      ? { compound: true }
      : { ranker: "network-simplex", sortByCombo: true, edgeLabelSpace: false }),
    nodeSize: (element: { id: string }) =>
      hollow().has(element.id)
        ? [
            Math.max(NODE_FOOTPRINT, COMBO_LABEL_WIDTH + LAYER_GAP),
            COLLAPSED_SIZE + 2 * COMBO_LABEL_HEIGHT + ROW_GAP,
          ]
        : [NODE_FOOTPRINT, NODE_SIZE + ROW_GAP],
    ranksep: LAYER_SEPARATION,
    nodesep: ROW_SEPARATION,
  };
}

/** Fits the drawn graph inside the canvas, never enlarging it past its own size. */
async function fit(instance: Graph, ease: boolean): Promise<void> {
  await instance.fitView(undefined, ease ? VIEWPORT_EASE : false);
  if (instance.getZoom() > 1) await instance.zoomTo(1, false, instance.getCanvasCenter());
}

const comboFillOpacity = (datum: { data?: unknown }): number =>
  (datum.data as ProjectionGraphCombo["data"]).kind === "assembly" ? 0.08 : 0.4;

/** Label size and node label width, as multiples of their base values. */
interface LabelScale {
  readonly size: number;
  readonly width: number;
}

function styleOptions(
  palette: Palette,
  labels: LabelScale,
): Pick<GraphOptions, "node" | "combo" | "edge"> {
  // G6's theme gives a selected element's label a fixed size of its own: keep the scaled one.
  const selected = (labelFontSize: number | ((datum: { data?: unknown }) => number)) => ({
    stroke: palette.primary,
    lineWidth: 2,
    labelFontSize,
  });
  const inactive = { opacity: 0.4 };
  const comboLabelSize = (datum: { data?: unknown }): number =>
    ((datum.data as ProjectionGraphCombo["data"]).kind === "assembly" ? 12 : 13) * labels.size;
  return {
    node: {
      type: "circle",
      // Elements appear and move at once; only the viewport eases.
      animation: false,
      style: (datum) => {
        const data = datum.data as ProjectionGraphNode["data"];
        return {
          size: NODE_SIZE,
          // Above the lines, so a line passes under the label's background.
          zIndex: 1000,
          fill: palette[data.token],
          stroke: palette[`${data.token}-foreground`],
          lineWidth: 1,
          // An inferred member's area is a guess the person can accept or change.
          ...(data.inferred ? { lineDash: [3, 2] } : {}),
          labelText: data.name,
          labelFill: palette.foreground,
          labelFontFamily: palette.font,
          labelFontSize: 12 * labels.size,
          // Beside the node.
          labelPlacement: "right",
          labelOffsetX: NODE_LABEL_GAP,
          labelWordWrapWidth: NODE_LABEL_WIDTH * labels.width,
          labelBackground: true,
          labelBackgroundFill: palette.background,
          labelBackgroundOpacity: 0.85,
        };
      },
      state: { selected: selected(12 * labels.size), inactive },
    },
    combo: {
      type: "rect",
      animation: false,
      style: (datum) => {
        const data = datum.data as ProjectionGraphCombo["data"];
        const assembly = data.kind === "assembly";
        return {
          fill: assembly ? palette["warning-foreground"] : palette.muted,
          fillOpacity: comboFillOpacity(datum),
          stroke: assembly ? palette["warning-foreground"] : palette.border,
          lineWidth: 1,
          radius: 8,
          padding: COMBO_PADDING,
          // G6 adds the padding to a combo it is given no members of.
          collapsedSize: COLLAPSED_SIZE - 2 * COMBO_PADDING,
          labelText: assembly ? `◆ ${data.label}` : data.label,
          labelFill: assembly ? palette["warning-foreground"] : palette.foreground,
          labelFontFamily: palette.font,
          labelFontSize: comboLabelSize(datum),
          labelPlacement: "top",
          // An area's label carries its member count; G6's marker would count child elements instead.
          collapsedFill: assembly ? palette["tag-orange"] : palette.muted,
          collapsedStroke: assembly ? palette["warning-foreground"] : palette["muted-foreground"],
          collapsedMarker: false,
        };
      },
      // G6's own `inactive` raises a combo's fill opacity.
      state: {
        selected: selected(comboLabelSize),
        inactive: { ...inactive, fillOpacity: comboFillOpacity },
      },
    },
    edge: {
      type: "line",
      animation: false,
      style: (datum) => {
        const data = datum.data as ProjectionGraphEdge["data"];
        return {
          // A tag's foreground: its fill is a pale background that a thin line would not show.
          stroke: palette[`${data.token}-foreground`],
          lineWidth: data.count === undefined ? 1 : Math.min(1 + Math.log2(data.count), 5),
          ...(data.dashed ? { lineDash: [4, 3] } : {}),
          endArrow: data.kind !== "link" && data.kind !== "contains",
          ...(data.label === undefined
            ? {}
            : {
                labelText: data.label,
                labelFill: palette["muted-foreground"],
                labelFontFamily: palette.font,
                labelFontSize: 12 * labels.size,
              }),
        };
      },
      state: { selected: selected(12 * labels.size), inactive },
    },
  };
}

/**
 * The document's theme changes: the `.dark` class or Kobalte's theme attribute, Helm's own mode and
 * palette on its aside, and the system scheme.
 */
function onThemeChange(document: Document, changed: () => void): () => void {
  const observer = new MutationObserver(changed);
  for (const element of [document.documentElement, document.body]) {
    observer.observe(element, {
      attributes: true,
      attributeFilter: ["class", "data-kb-theme", "style"],
    });
  }
  const shell = document.querySelector("[data-helm-shell]");
  if (shell !== null)
    observer.observe(shell, {
      attributes: true,
      attributeFilter: ["data-helm-theme", "data-helm-palette", "data-helm-palette-colors"],
    });
  const scheme = document.defaultView?.matchMedia("(prefers-color-scheme: dark)");
  scheme?.addEventListener("change", changed);
  return () => {
    observer.disconnect();
    scheme?.removeEventListener("change", changed);
  };
}

export function ProjectionGraphView(props: ProjectionGraphViewProps): JSX.Element {
  let board!: HTMLDivElement;
  let host!: HTMLDivElement;
  const [graph, setGraph] = createSignal<Graph | undefined>(undefined, { ownedWrite: true });
  const [failure, setFailure] = createSignal<string | undefined>(undefined, { ownedWrite: true });
  const [fullscreen, setFullscreen] = createSignal(false, { ownedWrite: true });
  // Bumped after each draw, so states are applied to the elements just drawn.
  const [drawn, setDrawn] = createSignal(0, { ownedWrite: true });
  const closed = props.closed;
  let data: ProjectionGraphData | undefined;
  let hollow: ReadonlySet<string> = new Set();
  let elements: readonly string[] = [];
  /** The key of the drawing on the canvas; undefined before the first and after a failed one. */
  let drawnKey: string | undefined;
  let edges: readonly ProjectionGraphEdge[] = [];
  /** Where the last layout put the nodes and hollow combos, before the stretch. */
  let laidOut: ProjectionGraphPositions = new Map();
  let stretch: readonly [number, number] = [1, 1];
  let palette: Palette | undefined;
  let labels: LabelScale = { size: 1, width: 1 };
  let disposed = false;
  let queue = Promise.resolve();

  /** Whether the graph draws the selection: a selected type or value has no neighbours to keep. */
  const selectionDrawn = (): boolean => {
    const selected = props.store.selected();
    const row = selected === null ? undefined : props.index().rows.get(selected);
    return row !== undefined && isProjectionDrawn(row);
  };

  /** G6 calls run one at a time, and none after the view is disposed. */
  const enqueue = (task: () => unknown): void => {
    queue = queue
      .then(async () => {
        if (!disposed) await task();
      })
      .catch((error: unknown) => {
        if (!disposed) setFailure(error instanceof Error ? error.message : String(error));
      });
  };
  const closedAround = (shown: ProjectionGraphData, id: string): readonly string[] =>
    projectionCombosAround(shown, id).filter((combo) => closed.has(combo));
  const switchCombo = (id: string): void => {
    if (!closed.delete(id)) closed.add(id);
  };
  /** Opens every combo around the selection, so a selection made anywhere is drawn. */
  const mapped = (): ProjectionGraphData => {
    const index = untrack(props.index);
    const selected = untrack(props.store.selected);
    const next = projectionGraphData(index, { closed });
    const around = selected === null ? [] : closedAround(next, selected);
    if (around.length === 0) return next;
    for (const combo of around) closed.delete(combo);
    return projectionGraphData(index, { closed });
  };
  /** Restyles the graph when the zoom or the stretch changes the labels' scale; true when it did. */
  const scaleLabels = async (instance: Graph): Promise<boolean> => {
    const size = projectionLabelScale(instance.getZoom(), LABEL_MAX_SCALE);
    // A node's label may widen as far as the stretch widened the gap to the next layer.
    const next = { size, width: Math.max(1, Math.min(size, stretch[0])) };
    if (palette === undefined || (next.size === labels.size && next.width === labels.width))
      return false;
    labels = next;
    instance.setOptions(styleOptions(palette, labels));
    await instance.draw();
    return true;
  };
  /** Fits the graph; labels resized to the fitted zoom change its bounds, so it fits once more. */
  const fitted = async (instance: Graph, ease: boolean): Promise<void> => {
    await fit(instance, ease);
    if (!disposed && (await scaleLabels(instance)) && !disposed) await fit(instance, false);
  };
  /**
   * Stretches the last layout to the canvas's shape and fits it: a layout taller than the canvas
   * gets wider gaps between its layers, a wider one taller gaps between its rows. Dragged
   * positions are replaced.
   */
  const stretchAndFit = async (instance: Graph, ease: boolean): Promise<void> => {
    stretch = projectionStretch(laidOut, instance.getSize(), STRETCH_EDGE, STRETCH_MAX);
    if (laidOut.size > 0)
      await instance.translateElementTo(projectionStretched(laidOut, stretch), false);
    if (disposed) return;
    await fitted(instance, ease);
  };
  const draw = (instance: Graph): void =>
    enqueue(async () => {
      data = mapped();
      const drawing = projectionDrawing(data);
      edges = drawing.edges;
      // The same drawing again (an edit that changed nothing drawn) keeps the positions, dragged ones
      // included, and the viewport; only the states are applied again.
      if (drawing.key === drawnKey) {
        setDrawn((count) => count + 1);
        return;
      }
      drawnKey = undefined;
      hollow = drawing.hollow;
      elements = [...drawing.nodes, ...drawing.combos].map((element) => element.id);
      const { late } = drawing;
      instance.setData({
        nodes: [...drawing.nodes],
        combos: [...drawing.combos],
        edges: edges.filter((edge) => !late.has(edge)),
      });
      try {
        await instance.render();
      } catch {
        if (disposed) return;
        instance.setLayout(layoutOptions(() => hollow, "antv-dagre"));
        try {
          await instance.render();
        } finally {
          if (!disposed) instance.setLayout(layoutOptions(() => hollow));
        }
      }
      if (disposed) return;
      if (late.size > 0) {
        instance.addEdgeData([...late]);
        await instance.draw();
        if (disposed) return;
      }
      // An open combo with members follows them; the stretch moves the rest.
      laidOut = new Map(
        [...drawing.nodes.map((node) => node.id), ...hollow]
          .filter((id) => elements.includes(id))
          .map((id) => {
            const [x, y] = instance.getElementPosition(id);
            return [id, [x, y] as const];
          }),
      );
      await stretchAndFit(instance, false);
      if (disposed) return;
      drawnKey = drawing.key;
      setFailure(undefined);
      setDrawn((count) => count + 1);
    });
  const toggle = (instance: Graph, id: string): void => {
    switchCombo(id);
    draw(instance);
  };

  onSettled(() => {
    let stopTheme: (() => void) | undefined;
    let resizes: ResizeObserver | undefined;
    const document = host.ownerDocument;
    const onFullscreen = (): void => {
      setFullscreen(document.fullscreenElement === board);
    };
    document.addEventListener("fullscreenchange", onFullscreen);
    props
      .load()
      .then(({ Graph: G6Graph }) => {
        if (disposed) return;
        palette = readPalette(host);
        // A host with no size yet (a hidden pane) gets G6's default size until the observer sees one.
        // Animation is on for the viewport only (G6 gates it on this option); elements and
        // behaviours turn their own off.
        const created = new G6Graph({
          container: host,
          animation: !reducedMotion(host),
          padding: FIT_PADDING,
          layout: layoutOptions(() => hollow),
          behaviors: [
            "drag-canvas",
            { type: "zoom-canvas", animation: false },
            {
              type: "drag-element",
              animation: false,
              // A click selects, so an element under the pointer is a link, not G6's open hand.
              cursor: { default: "default", grab: "pointer", grabbing: "grabbing" },
            },
          ],
          ...styleOptions(palette, labels),
        });
        // What the last click hit, and whether the click before it hit the same element. A double
        // click is the browser's, at the system's speed: G counts a second click only within
        // 200 ms of the first, which a person's double click often misses.
        let clicked:
          | { readonly id: string; readonly kind: string; readonly again: boolean }
          | undefined;
        created.on("click", (event: IPointerEvent) => {
          const kind = event.targetType;
          if (kind === "canvas") {
            clicked = undefined;
            props.store.select(null);
            return;
          }
          const id = (event.target as { id: string }).id;
          clicked = { id, kind, again: clicked?.id === id };
          // The No area combo names no node: selecting it keeps the selection.
          if (kind !== "edge") props.store.select(id as ApplicationNodeIdV1);
        });
        openClicked = () => {
          if (clicked?.again !== true) return;
          if (clicked.kind === "node") props.onOpen(clicked.id as ApplicationNodeIdV1);
          else if (clicked.kind === "combo") toggle(created, clicked.id);
        };
        created.on("aftertransform", () => {
          enqueue(() => scaleLabels(created));
        });
        stopTheme = onThemeChange(document, () => {
          const next = readPalette(host);
          if (JSON.stringify(next) === JSON.stringify(palette)) return;
          palette = next;
          enqueue(() => {
            created.setOptions(styleOptions(next, labels));
            return created.draw();
          });
        });
        // G6's own `autoResize` follows only the window; the side panel, the tab and full screen resize the host.
        let size: readonly [number, number] | undefined;
        resizes = new ResizeObserver((entries) => {
          const box = entries.at(-1)?.contentRect;
          if (box === undefined || box.width === 0 || box.height === 0) return;
          const queued = size !== undefined;
          size = [box.width, box.height];
          if (queued) return;
          enqueue(() => {
            const [width, height] = size!;
            size = undefined;
            created.resize(width, height);
            return stretchAndFit(created, false);
          });
        });
        resizes.observe(host);
        setGraph(created);
      })
      .catch((error: unknown) => {
        if (!disposed) setFailure(error instanceof Error ? error.message : String(error));
      });
    return () => {
      disposed = true;
      stopTheme?.();
      resizes?.disconnect();
      document.removeEventListener("fullscreenchange", onFullscreen);
      if (document.fullscreenElement === board) void document.exitFullscreen();
      untrack(graph)?.destroy();
    };
  });
  /** Acts on a double click: set once G6 is loaded. */
  let openClicked: (() => void) | undefined;

  createEffect(
    () => [graph(), props.index()] as const,
    ([instance]) => {
      if (instance !== undefined) draw(instance);
    },
  );

  // A selection made elsewhere (the outline) opens the combos around it; `mapped` does the opening.
  createEffect(
    () => [graph(), props.store.selected()] as const,
    ([instance, selected]) => {
      if (instance === undefined || selected === null || data === undefined) return;
      if (closedAround(data, selected).length > 0) draw(instance);
    },
  );

  createEffect(
    () =>
      [graph(), props.store.selected(), props.neighbours() && selectionDrawn(), drawn()] as const,
    ([instance, selected, neighbours]) => {
      if (instance === undefined || data === undefined) return;
      const shown = data;
      const around =
        neighbours && selected !== null
          ? projectionNeighbourhood(shown, edges, selected)
          : undefined;
      const states: Record<string, string[]> = {};
      const mark = (id: string, kept: boolean): void => {
        states[id] = [...(id === selected ? ["selected"] : []), ...(kept ? [] : ["inactive"])];
      };
      for (const id of elements) mark(id, around === undefined || around.elements.has(id));
      for (const edge of edges) mark(edge.id, around === undefined || around.edges.has(edge.id));
      // A draw queued after this one replaces the elements; its own bump marks them again.
      enqueue(() => (data === shown ? instance.setElementState(states, false) : undefined));
    },
  );

  /** A zoom toolbar or key: in, out, or fit; eased unless motion is reduced. */
  const view = (action: "in" | "out" | "fit"): void => {
    const instance = graph();
    if (instance === undefined) return;
    const ease = !reducedMotion(host);
    enqueue(() =>
      action === "fit"
        ? fitted(instance, ease)
        : instance.zoomBy(
            action === "in" ? ZOOM_STEP : 1 / ZOOM_STEP,
            ease ? VIEWPORT_EASE : false,
            instance.getCanvasCenter(),
          ),
    );
  };
  /** Lays the graph out again, dragged nodes included, and fits it. */
  const relayout = (): void => {
    const instance = graph();
    if (instance === undefined) return;
    enqueue(() => {
      drawnKey = undefined;
    });
    draw(instance);
  };
  const toggleFullscreen = (): void => {
    const document = board.ownerDocument;
    if (document.fullscreenElement === board) void document.exitFullscreen();
    else void board.requestFullscreen().catch(() => undefined);
  };
  return (
    // Clipped: a canvas still at its old size during a resize gives the side panel no scrollbar.
    <div
      ref={board}
      class="relative h-full w-full min-h-0 overflow-hidden bg-background bg-[radial-gradient(circle,var(--color-border)_1px,transparent_1px)] bg-size-[16px_16px]"
    >
      {/* A failed draw leaves the previous graph on the canvas; the pill replaces it. */}
      <div
        ref={host}
        class="h-full w-full outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
        hidden={failure() !== undefined}
        tabindex={0}
        role="group"
        aria-label="Application graph. Plus and minus zoom, 0 fits, F toggles full screen."
        data-projection-graph
        onDblClick={() => openClicked?.()}
        onKeyDown={(event: KeyboardEvent) => {
          if (event.altKey || event.ctrlKey || event.metaKey) return;
          if (event.key === "f") {
            event.preventDefault();
            toggleFullscreen();
            return;
          }
          const action =
            event.key === "+" || event.key === "="
              ? "in"
              : event.key === "-"
                ? "out"
                : event.key === "0"
                  ? "fit"
                  : null;
          if (action === null) return;
          event.preventDefault();
          view(action);
        }}
      />
      <Show when={graph() !== undefined && failure() === undefined}>
        <div
          class="absolute bottom-3 right-3 flex items-center gap-0.5 rounded-lg border border-border bg-background p-0.5 shadow-none dark:shadow-md"
          role="group"
          aria-label="Graph view"
          data-projection-graph-zoom=""
        >
          <For each={ZOOM_CONTROLS}>
            {(control) => (
              <IconButton
                variant="ghost"
                size="icon-sm"
                label={control.label}
                tooltip={`${control.label} (${control.key})`}
                tooltipMarks={HELM_OVERLAY_MARKS}
                onClick={() => view(control.action)}
              >
                <HelmIcon name={control.icon} />
              </IconButton>
            )}
          </For>
          <IconButton
            variant="ghost"
            size="icon-sm"
            label="Lay out again"
            tooltip="Lay out again"
            tooltipMarks={HELM_OVERLAY_MARKS}
            onClick={relayout}
          >
            <HelmIcon name="refresh" />
          </IconButton>
          <IconButton
            variant="ghost"
            size="icon-sm"
            label={fullscreen() ? "Exit full screen" : "Full screen"}
            tooltip={`${fullscreen() ? "Exit full screen" : "Full screen"} (f)`}
            tooltipMarks={HELM_OVERLAY_MARKS}
            onClick={toggleFullscreen}
          >
            <HelmIcon name={fullscreen() ? "dock-collapse" : "dock-expand"} />
          </IconButton>
          <span class="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
          <IconButton
            variant="ghost"
            size="icon-sm"
            class="aria-pressed:bg-[color-mix(in_oklab,var(--color-secondary),var(--color-foreground)_4%)] aria-pressed:text-foreground"
            label="Neighbours"
            tooltip={
              !selectionDrawn()
                ? "Neighbours: select a node in the graph first"
                : "Fade everything but the selected node and its direct neighbours"
            }
            tooltipMarks={HELM_OVERLAY_MARKS}
            aria-pressed={props.neighbours() ? "true" : "false"}
            disabled={!selectionDrawn()}
            onClick={() => props.onNeighbours()}
          >
            <HelmIcon name="neighbours" />
          </IconButton>
        </div>
      </Show>
      <Show when={failure()}>
        {(message) => (
          <p
            role="alert"
            class="absolute left-1/2 top-3 max-w-[calc(100%-1.5rem)] -translate-x-1/2 break-words rounded-full border border-border bg-background px-3 py-1 text-xs text-destructive"
            data-projection-graph-failure=""
          >
            The graph could not be drawn: {message()}
          </p>
        )}
      </Show>
    </div>
  );
}
