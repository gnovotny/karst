/**
 * The projection graph as G6 data, with no G6 import: areas are combos nested by parent area,
 * assemblies are combos in their area, members are nodes in their combo, unassigned nodes sit at the
 * top, and every other edge is an edge. Types and values are left out, and links through a value are
 * kept. Styling is by kind; the view resolves the token names against the panel's theme.
 *
 * Only types come from the projection contract: its runtime holds the request owners, which the
 * browser does not need.
 */
import type {
  ApplicationEdgeKindV1,
  ApplicationEdgeV1,
  ApplicationNodeIdV1,
  ApplicationNodeKindV1,
} from "@karst/authoring-surface/application-projection-contract";
import { isProjectionDrawn, isProjectionValue, type ProjectionIndex } from "./projection-model";

/** A panel colour token (`--<name>` in the Helm stylesheet). */
export type ProjectionGraphToken =
  | "tag-blue"
  | "tag-green"
  | "tag-amber"
  | "tag-orange"
  | "tag-pink"
  | "tag-purple"
  | "tag-red"
  | "tag-teal"
  | "tag-gray";

/** A node kind's colour, in the graph and in the detail's kind dot. */
export const PROJECTION_NODE_TOKENS: Readonly<
  Record<Exclude<ApplicationNodeKindV1, "area">, ProjectionGraphToken>
> = Object.freeze({
  collection: "tag-green",
  route: "tag-blue",
  screen: "tag-purple",
  shell: "tag-gray",
  "data-operation": "tag-amber",
  assembly: "tag-orange",
  component: "tag-teal",
  code: "tag-gray",
});

const PROJECTION_EDGE_STYLES: Readonly<
  Record<ApplicationEdgeKindV1, { readonly token: ProjectionGraphToken; readonly dashed: boolean }>
> = Object.freeze({
  contains: { token: "tag-gray", dashed: false },
  renders: { token: "tag-blue", dashed: false },
  reads: { token: "tag-green", dashed: false },
  writes: { token: "tag-red", dashed: false },
  invokes: { token: "tag-amber", dashed: false },
  uses: { token: "tag-gray", dashed: true },
  relates: { token: "tag-purple", dashed: false },
  "links-to": { token: "tag-blue", dashed: true },
});

// Type literals, not interfaces: G6's element data has an index signature, which only a type literal satisfies.
export type ProjectionGraphNode = {
  readonly id: string;
  /** The assembly's or area's combo; null for a node with neither, drawn at the top. G6 merges a redraw's data into the last, so an absent key would keep the old combo. */
  readonly combo: string | null;
  readonly data: {
    readonly kind: Exclude<ApplicationNodeKindV1, "area" | "assembly">;
    readonly name: string;
    readonly token: ProjectionGraphToken;
    /** An inference rule placed the node in its area. */
    readonly inferred: boolean;
  };
};

export type ProjectionGraphCombo = {
  readonly id: string;
  /** The combo of the parent area, or of an assembly's area; null at the top. */
  readonly combo: string | null;
  readonly data: { readonly kind: "area" | "assembly"; readonly label: string };
  readonly style: { readonly collapsed: boolean };
};

export type ProjectionGraphEdge = {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly data: {
    /** `link`: a link between collapsed areas standing for `count` member edges. */
    readonly kind: ApplicationEdgeKindV1 | "link";
    readonly token: ProjectionGraphToken;
    readonly dashed: boolean;
    /** A `relates` edge's field name; a link's edge count. */
    readonly label?: string;
    readonly count?: number;
    /** A `links-to` edge, or a link of only those: it points back at a route, so it is kept out of the layout. */
    readonly backward?: true;
  };
};

export interface ProjectionGraphData {
  readonly nodes: readonly ProjectionGraphNode[];
  readonly combos: readonly ProjectionGraphCombo[];
  /** Every member edge; the view draws `projectionVisibleEdges` of them. */
  readonly edges: readonly ProjectionGraphEdge[];
  /** Each node's and nested combo's combo. */
  readonly parentOf: ReadonlyMap<string, string>;
}

export interface ProjectionGraphDataOptions {
  /** The combos the person closed; every area and assembly starts open. */
  readonly closed?: ReadonlySet<string>;
}

/**
 * The graph's edges without its values: a chain of edges through values is one edge of the chain's
 * last kind, unless the graph has that edge. A `uses` link to a screen is left out where its start
 * contains a route rendering the screen: `App` reaches it through the route, not its Router's table.
 * Containing a value is no link to what it uses.
 */
function edgesThroughValues(index: ProjectionIndex): readonly ApplicationEdgeV1[] {
  const isValue = (id: ApplicationNodeIdV1): boolean => {
    const row = index.rows.get(id);
    return row !== undefined && isProjectionValue(row);
  };
  const direct: ApplicationEdgeV1[] = [];
  const intoValues: ApplicationEdgeV1[] = [];
  const fromValues = new Map<ApplicationNodeIdV1, ApplicationEdgeV1[]>();
  const routesOf = new Map<ApplicationNodeIdV1, ApplicationNodeIdV1[]>();
  const keyOf = (kind: string, from: string, to: string): string => `${kind} ${from} ${to}`;
  const drawn = new Set<string>();
  for (const edge of index.graph.edges) {
    if (isValue(edge.from)) {
      const from = fromValues.get(edge.from);
      if (from === undefined) fromValues.set(edge.from, [edge]);
      else from.push(edge);
    } else if (isValue(edge.to)) {
      if (edge.kind !== "contains") intoValues.push(edge);
    } else {
      direct.push(edge);
      drawn.add(keyOf(edge.kind, edge.from, edge.to));
      if (edge.kind !== "contains" || !edge.to.startsWith("route:")) continue;
      const routes = routesOf.get(edge.from);
      if (routes === undefined) routesOf.set(edge.from, [edge.to]);
      else routes.push(edge.to);
    }
  }
  if (intoValues.length === 0) return direct;
  /** Whether `start` contains, at any depth, a route that renders `screen`. */
  const routed = (start: ApplicationNodeIdV1, screen: ApplicationNodeIdV1): boolean => {
    const routes = new Set(routesOf.get(start));
    for (const route of routes) {
      if (drawn.has(keyOf("renders", route, screen))) return true;
      for (const child of routesOf.get(route) ?? []) routes.add(child);
    }
    return false;
  };
  const through: ApplicationEdgeV1[] = [];
  for (const { from, to: first } of intoValues) {
    const values = new Set([first]);
    for (const value of values)
      for (const edge of fromValues.get(value) ?? []) {
        if (isValue(edge.to)) {
          values.add(edge.to);
          continue;
        }
        const key = keyOf(edge.kind, from, edge.to);
        if (edge.to === from || drawn.has(key)) continue;
        if (edge.kind === "uses" && routed(from, edge.to)) continue;
        drawn.add(key);
        through.push({ ...edge, from });
      }
  }
  return [...direct, ...through];
}

const areaCombo = (slug: string): string => `area:${slug}`;

/**
 * G6 data for the indexed graph. A node's area must be an area row and the area tree acyclic
 * (the projection drops a `parent-cycle` edge); anything else is refused, not drawn wrong. A type
 * (`isProjectionType`) is not drawn, nor an edge whose end is not drawn (a type, or `app`). A value
 * (`isProjectionValue`) is not drawn either; `edgesThroughValues` joins what it links. An assembly's
 * combo holds its parts of its own area; a part of another area stays there, joined by `contains`.
 * A `reads` edge beside a `writes` edge of the same ends is left out.
 */
export function projectionGraphData(
  index: ProjectionIndex,
  options: ProjectionGraphDataOptions = {},
): ProjectionGraphData {
  const closed = options.closed ?? new Set<string>();
  const combos: ProjectionGraphCombo[] = [];
  for (const [slug, area] of index.areas) {
    for (
      let at = index.parentOf.get(slug), depth = 0;
      at !== undefined;
      at = index.parentOf.get(at), depth++
    ) {
      if (depth >= index.areas.size)
        throw new TypeError(`projection area ${slug} has a cyclic parent chain`);
    }
    const parent = index.parentOf.get(slug);
    combos.push({
      id: area.id,
      combo: parent === undefined ? null : areaCombo(parent),
      data: { kind: "area", label: `${area.name} · ${area.memberCount}` },
      style: { collapsed: closed.has(area.id) },
    });
  }
  /** The assembly whose combo holds each part, and the collections each assembly has. */
  const boxOf = new Map<string, string>();
  const collectionsOf = new Map<string, string[]>();
  for (const edge of index.graph.edges) {
    const assembly = edge.kind === "contains" ? index.rows.get(edge.from) : undefined;
    const part = index.rows.get(edge.to);
    if (assembly?.kind !== "assembly" || part === undefined) continue;
    if (part.area === assembly.area) boxOf.set(part.id, assembly.id);
    if (part.kind !== "collection") continue;
    collectionsOf.set(assembly.id, [...(collectionsOf.get(assembly.id) ?? []), part.name]);
  }
  const nodes: ProjectionGraphNode[] = [];
  for (const row of index.graph.rows) {
    if (row.kind === "area" || !isProjectionDrawn(row)) continue;
    if (row.area !== undefined && !index.areas.has(row.area))
      throw new TypeError(`projection node ${row.id} names unknown area ${row.area}`);
    const area = row.area === undefined ? null : areaCombo(row.area);
    if (row.kind === "assembly") {
      const collections = collectionsOf.get(row.id) ?? [];
      combos.push({
        id: row.id,
        combo: area,
        data: {
          kind: "assembly",
          label: collections.length === 1 ? `${row.name} · ${collections[0]}` : row.name,
        },
        style: { collapsed: closed.has(row.id) },
      });
      continue;
    }
    nodes.push({
      id: row.id,
      combo: boxOf.get(row.id) ?? area,
      data: {
        kind: row.kind,
        name: row.name,
        token: PROJECTION_NODE_TOKENS[row.kind],
        inferred: row.areaInferred !== undefined,
      },
    });
  }
  const drawn = new Set([...nodes.map((node) => node.id), ...combos.map((combo) => combo.id)]);
  const edges: ProjectionGraphEdge[] = [];
  const ids = new Map<string, number>();
  const linked = edgesThroughValues(index);
  const writes = new Set(
    linked.filter((edge) => edge.kind === "writes").map((edge) => `${edge.from} ${edge.to}`),
  );
  for (const edge of linked) {
    if (edge.kind === "reads" && writes.has(`${edge.from} ${edge.to}`)) continue;
    if (edge.kind === "contains" && boxOf.get(edge.to) === edge.from) continue;
    if (
      edge.kind === "contains" &&
      index.rows.get(edge.from)?.kind === "area" &&
      index.rows.get(edge.to)?.kind === "area"
    )
      continue;
    if (!drawn.has(edge.from) || !drawn.has(edge.to)) continue;
    const base = `${edge.kind} ${edge.from} ${edge.to}${edge.kind === "relates" ? ` ${edge.name}` : ""}`;
    const seen = ids.get(base) ?? 0;
    ids.set(base, seen + 1);
    const style = PROJECTION_EDGE_STYLES[edge.kind];
    edges.push({
      id: seen === 0 ? base : `${base} #${seen}`,
      source: edge.from,
      target: edge.to,
      data: {
        kind: edge.kind,
        token: style.token,
        dashed: style.dashed,
        ...(edge.kind === "relates" ? { label: edge.name } : {}),
        ...(edge.kind === "links-to" ? { backward: true as const } : {}),
      },
    });
  }
  const parentOf = new Map<string, string>();
  for (const element of [...nodes, ...combos])
    if (element.combo !== null) parentOf.set(element.id, element.combo);
  return { nodes, combos, edges, parentOf };
}

/**
 * The combos a layout sees with no children: the collapsed ones and the expanded ones with no
 * member or area. The layout sizes a combo from its children, so these need a size of their own.
 */
export function projectionHollowCombos(data: ProjectionGraphData): ReadonlySet<string> {
  const filled = new Set<string>();
  for (const element of [...data.nodes, ...data.combos])
    if (element.combo !== null) filled.add(element.combo);
  return new Set(
    data.combos
      .filter((combo) => combo.style.collapsed || !filled.has(combo.id))
      .map((combo) => combo.id),
  );
}

/** The nodes and combos inside the `collapsed` combos: not drawn, so kept out of the layout. */
export function projectionCollapsedMembers(
  data: ProjectionGraphData,
  collapsed: ReadonlySet<string>,
): ReadonlySet<string> {
  const inside = new Set<string>();
  for (const id of data.parentOf.keys())
    for (let at = data.parentOf.get(id); at !== undefined; at = data.parentOf.get(at))
      if (collapsed.has(at)) inside.add(id);
  return inside;
}

/** The outermost collapsed combo `id` sits in, or `id` when no combo around it is collapsed. */
function visibleEnd(
  id: string,
  parentOf: ReadonlyMap<string, string>,
  collapsed: ReadonlySet<string>,
): string {
  let shown = id;
  for (let at = parentOf.get(id); at !== undefined; at = parentOf.get(at))
    if (collapsed.has(at)) shown = at;
  return shown;
}

/**
 * The edges to draw while `collapsed` combos are closed: an edge between two shown elements as
 * it is, and the edges from inside one collapsed combo to another shown element as one link
 * labelled with their count. Edges inside one collapsed combo are hidden.
 */
export function projectionVisibleEdges(
  data: ProjectionGraphData,
  collapsed: ReadonlySet<string>,
): readonly ProjectionGraphEdge[] {
  const shown: ProjectionGraphEdge[] = [];
  const links = new Map<
    string,
    { source: string; target: string; count: number; backward: boolean }
  >();
  for (const edge of data.edges) {
    const source = visibleEnd(edge.source, data.parentOf, collapsed);
    const target = visibleEnd(edge.target, data.parentOf, collapsed);
    if (source === edge.source && target === edge.target) {
      shown.push(edge);
      continue;
    }
    if (source === target) continue;
    const id = `link ${source} ${target}`;
    const link = links.get(id);
    const backward = edge.data.backward === true;
    if (link === undefined) links.set(id, { source, target, count: 1, backward });
    else {
      link.count++;
      link.backward &&= backward;
    }
  }
  for (const [id, { source, target, count, backward }] of links) {
    shown.push({
      id,
      source,
      target,
      data: {
        kind: "link",
        token: "tag-gray",
        dashed: false,
        label: String(count),
        count,
        ...(backward ? { backward: true as const } : {}),
      },
    });
  }
  return shown;
}

/** What one draw hands G6, and how the layout takes it. */
export interface ProjectionDrawing {
  readonly nodes: readonly ProjectionGraphNode[];
  readonly combos: readonly ProjectionGraphCombo[];
  readonly edges: readonly ProjectionGraphEdge[];
  /** The edges added after the layout, drawn without one. */
  readonly late: ReadonlySet<ProjectionGraphEdge>;
  /** `projectionHollowCombos`. */
  readonly hollow: ReadonlySet<string>;
  /** Equal for two drawings of the same nodes, combos and edges, from which `late` and `hollow` follow. */
  readonly key: string;
}

/**
 * The drawn part of `data`. G6 gets nothing inside a collapsed combo: given those members, its
 * layout would make the combo a cluster, and it would draw the combo at their positions in an
 * earlier draw.
 */
export function projectionDrawing(data: ProjectionGraphData): ProjectionDrawing {
  const hollow = projectionHollowCombos(data);
  const collapsed = new Set(
    data.combos.filter((combo) => combo.style.collapsed).map((combo) => combo.id),
  );
  const hidden = projectionCollapsedMembers(data, collapsed);
  const nodes = data.nodes.filter((node) => !hidden.has(node.id));
  const combos = data.combos.filter((combo) => !hidden.has(combo.id));
  const edges = projectionVisibleEdges(data, collapsed);
  // A `backward` edge points back at a route; laid out, it would pull the route past its screen.
  // The layout refuses an edge ending at a cluster, an open combo with something in it.
  const clusters = new Set(combos.map((combo) => combo.id).filter((id) => !hollow.has(id)));
  const late = new Set(
    edges.filter(
      (edge) =>
        edge.data.backward === true || clusters.has(edge.source) || clusters.has(edge.target),
    ),
  );
  return { nodes, combos, edges, late, hollow, key: JSON.stringify([nodes, combos, edges]) };
}

/** What "Neighbours" keeps: the selected element, what is in it, their edges and those edges' ends. */
export interface ProjectionNeighbourhood {
  readonly elements: ReadonlySet<string>;
  readonly edges: ReadonlySet<string>;
}

/** The neighbourhood of `selected` over `edges` (the drawn ones), and the combos holding its elements. */
export function projectionNeighbourhood(
  data: ProjectionGraphData,
  edges: readonly ProjectionGraphEdge[],
  selected: string,
): ProjectionNeighbourhood {
  const inside = new Set([selected, ...projectionCollapsedMembers(data, new Set([selected]))]);
  const elements = new Set(inside);
  const kept = new Set<string>();
  for (const edge of edges) {
    if (!inside.has(edge.source) && !inside.has(edge.target)) continue;
    kept.add(edge.id);
    elements.add(edge.source).add(edge.target);
  }
  for (const id of [...elements])
    for (let at = data.parentOf.get(id); at !== undefined; at = data.parentOf.get(at))
      elements.add(at);
  return { elements, edges: kept };
}

/** The combos to expand so `id` is drawn: every combo around it. */
export function projectionCombosAround(data: ProjectionGraphData, id: string): readonly string[] {
  const around: string[] = [];
  for (let at = data.parentOf.get(id); at !== undefined; at = data.parentOf.get(at))
    around.push(at);
  return around;
}

/**
 * How much larger labels draw at `zoom`: enough to keep their screen size, within `max`, rounded
 * up to a step of 0.1 so that zooming restyles the graph only at each step.
 */
export function projectionLabelScale(zoom: number, max: number): number {
  if (!(zoom > 0) || zoom >= 1) return 1;
  return Math.min(Math.ceil(10 / zoom - 1e-9) / 10, max);
}

/** Centres of laid-out elements, keyed by id. */
export type ProjectionGraphPositions = ReadonlyMap<string, readonly [number, number]>;

function middleOf(positions: ProjectionGraphPositions): {
  readonly middle: readonly [number, number];
  readonly span: readonly [number, number];
} {
  let [left, top, right, bottom] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of positions.values()) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  return { middle: [(left + right) / 2, (top + bottom) / 2], span: [right - left, bottom - top] };
}

/**
 * The factors that stretch a layout's gaps so that it takes the shape of a `width` by `height`
 * canvas: the axis that is short for the canvas grows, within `max`; the other stays 1. `edge` is
 * the room around the outermost centres (an element's own size), which stretching does not grow.
 */
export function projectionStretch(
  positions: ProjectionGraphPositions,
  canvas: readonly [width: number, height: number],
  edge: readonly [number, number],
  max: number,
): readonly [number, number] {
  const [width, height] = canvas;
  if (positions.size < 2 || !(width > 0) || !(height > 0)) return [1, 1];
  const [spanX, spanY] = middleOf(positions).span;
  const [edgeX, edgeY] = edge;
  const shape = width / height;
  const extent = (spanX + edgeX) / (spanY + edgeY);
  const clamp = (factor: number): number => Math.min(Math.max(factor, 1), max);
  if (extent < shape && spanX > 0) return [clamp((shape * (spanY + edgeY) - edgeX) / spanX), 1];
  if (extent > shape && spanY > 0) return [1, clamp(((spanX + edgeX) / shape - edgeY) / spanY)];
  return [1, 1];
}

/** The positions moved apart from their middle by `factors`. */
export function projectionStretched(
  positions: ProjectionGraphPositions,
  [factorX, factorY]: readonly [number, number],
): Record<string, [number, number]> {
  const [middleX, middleY] = middleOf(positions).middle;
  const moved: Record<string, [number, number]> = {};
  for (const [id, [x, y]] of positions)
    moved[id] = [middleX + (x - middleX) * factorX, middleY + (y - middleY) * factorY];
  return moved;
}
