// Scope through the application projection: the
// scope nodes the classifier is asked about, and the closure of the nodes it answers yes for, over
// the whole graph the host reads (`ApplicationGraphV1`). Pure functions of the graph: the controller
// maps a closure to its candidates, and a later named-page or placement step reuses the same rules.

import {
  applicationModuleStemV1,
  formatApplicationNodeIdV1,
  parseApplicationNodeIdV1,
  type ApplicationEdgeKindV1,
  type ApplicationGraphV1,
  type ApplicationIncompleteReasonV1,
  type ApplicationNodeIdV1,
  type ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { RoutePageV1 } from "@karst/authoring-surface/route-pages";

/**
 * Reasons that can hide an edge the closure follows: a visited node carrying one widens to the whole
 * project. `route-gap` widens only on the page route the closure starts from: the projection
 * marks a route whose child route rows are unreadable, and the closure never follows an ancestor
 * layout's other children.
 */
const APPLICATION_SCOPE_WIDENING_REASONS_V1: ReadonlySet<ApplicationIncompleteReasonV1> = new Set([
  "dynamic-component",
  "lexical-head",
  "unresolved-binding",
  "dynamic-import",
  "unresolved-import",
  "unresolved-export",
]);

/** A collection's possible readers whose `reads` / `writes` edge is missing. */
const POSSIBLE_READER_REASONS: ReadonlySet<ApplicationIncompleteReasonV1> = new Set([
  "computed-collection",
  "drizzle",
]);
/** Where the reverse walk from a collection's reader stops. */
const VIEW_KINDS: ReadonlySet<ApplicationRowV1["kind"]> = new Set(["component", "screen", "shell"]);
const DECLARATION_KINDS: ReadonlySet<ApplicationRowV1["kind"]> = new Set([
  "screen",
  "shell",
  "data-operation",
  "component",
  "code",
]);
const DOWNWARD: readonly ApplicationEdgeKindV1[] = ["contains", "renders", "uses"];
const UPWARD: readonly ApplicationEdgeKindV1[] = ["invokes", "renders", "uses"];
/** The reverse walk's bound, in edges. */
const APPLICATION_SCOPE_READER_STEPS = 4;

/** A graph indexed for the closure: rows by id, and edges by their ends. */
export interface ApplicationGraphIndexV1 {
  readonly graph: ApplicationGraphV1;
  row(id: ApplicationNodeIdV1): ApplicationRowV1 | undefined;
  /** The ends of `id`'s outgoing edges of `kinds`, in edge order. */
  out(
    id: ApplicationNodeIdV1,
    kinds: readonly ApplicationEdgeKindV1[],
  ): readonly ApplicationNodeIdV1[];
  /** The starts of `id`'s incoming edges of `kinds`, in edge order. */
  into(
    id: ApplicationNodeIdV1,
    kinds: readonly ApplicationEdgeKindV1[],
  ): readonly ApplicationNodeIdV1[];
  /** The declaration node ids a module statement declares under `names`, by the graph's module stems; a name the graph folded into an instance root has none. */
  declared(path: string, names: readonly string[]): readonly ApplicationNodeIdV1[];
}

export function indexApplicationGraphV1(graph: ApplicationGraphV1): ApplicationGraphIndexV1 {
  const rows = new Map(graph.rows.map((row) => [row.id, row]));
  const outgoing = new Map<
    ApplicationNodeIdV1,
    { readonly kind: ApplicationEdgeKindV1; readonly to: ApplicationNodeIdV1 }[]
  >();
  const incoming = new Map<
    ApplicationNodeIdV1,
    { readonly kind: ApplicationEdgeKindV1; readonly from: ApplicationNodeIdV1 }[]
  >();
  for (const edge of graph.edges) {
    const from = outgoing.get(edge.from);
    if (from === undefined) outgoing.set(edge.from, [{ kind: edge.kind, to: edge.to }]);
    else from.push({ kind: edge.kind, to: edge.to });
    const to = incoming.get(edge.to);
    if (to === undefined) incoming.set(edge.to, [{ kind: edge.kind, from: edge.from }]);
    else to.push({ kind: edge.kind, from: edge.from });
  }
  const stems = new Map(Object.entries(graph.modules).map(([stem, path]) => [path, stem]));
  return {
    graph,
    row: (id) => rows.get(id),
    out: (id, kinds) =>
      (outgoing.get(id) ?? []).filter((edge) => kinds.includes(edge.kind)).map((edge) => edge.to),
    into: (id, kinds) =>
      (incoming.get(id) ?? []).filter((edge) => kinds.includes(edge.kind)).map((edge) => edge.from),
    declared: (path, names) => {
      const stem = stems.get(path) ?? applicationModuleStemV1(path);
      if (stem === undefined) return [];
      return names.flatMap((name) => {
        let id: ApplicationNodeIdV1;
        try {
          id = formatApplicationNodeIdV1({ form: "decl", stem, name });
        } catch {
          return [];
        }
        return rows.has(id) ? [id] : [];
      });
    },
  };
}

/** What the closure reached, and every node it visited on the way (the reverse walk's included), which the widening reads. */
export interface ApplicationScopeClosureV1 {
  readonly nodes: ReadonlySet<ApplicationNodeIdV1>;
  readonly visited: ReadonlySet<ApplicationNodeIdV1>;
}

/** Why a closure widens to the whole project: a visited node's reason. */
export interface ApplicationScopeWideningV1 {
  readonly node: ApplicationNodeIdV1;
  readonly reason: ApplicationIncompleteReasonV1;
}

const isLayout = (id: ApplicationNodeIdV1): boolean =>
  parseApplicationNodeIdV1(id)?.form === "layout";

/** The downward closure of `from`: `contains`, `renders` and `uses` to declarations, added to `into`. */
function applicationDownwardClosureV1(
  index: ApplicationGraphIndexV1,
  from: Iterable<ApplicationNodeIdV1>,
  into: Set<ApplicationNodeIdV1>,
): void {
  const queue = [...from];
  for (const id of queue) into.add(id);
  while (queue.length > 0) {
    const id = queue.pop()!;
    for (const next of index.out(id, DOWNWARD)) {
      const kind = index.row(next)?.kind;
      if (kind === undefined || !DECLARATION_KINDS.has(kind) || into.has(next)) continue;
      into.add(next);
      queue.push(next);
    }
  }
}

/**
 * A page route's closure: the route's downward closure, and each ancestor layout route
 * (reverse `contains`) with the downward closure of what it renders; never a layout's other child routes.
 */
export function applicationRouteClosureV1(
  index: ApplicationGraphIndexV1,
  route: ApplicationNodeIdV1,
): ApplicationScopeClosureV1 {
  const nodes = new Set<ApplicationNodeIdV1>();
  applicationDownwardClosureV1(index, [route], nodes);
  const layouts = new Set<ApplicationNodeIdV1>();
  for (
    let at = index.into(route, ["contains"]).filter((id) => id.startsWith("route:"));
    at.length > 0;
  ) {
    const next: ApplicationNodeIdV1[] = [];
    for (const layout of at) {
      if (layouts.has(layout)) continue;
      layouts.add(layout);
      nodes.add(layout);
      applicationDownwardClosureV1(index, index.out(layout, ["renders"]), nodes);
      next.push(...index.into(layout, ["contains"]).filter((id) => id.startsWith("route:")));
    }
    at = next;
  }
  return { nodes, visited: nodes };
}

/**
 * A collection's closure: its readers (a `reads` or `writes` edge into it, or a node marked
 * `computed-collection` or `drizzle`); from each reader that is no component, screen or shell, the
 * reverse `invokes`, `renders` and `uses` walk to the first ones that are, at most
 * `APPLICATION_SCOPE_READER_STEPS` edges; and the downward closure of the readers and what the walk reached.
 */
function applicationCollectionClosureV1(
  index: ApplicationGraphIndexV1,
  collection: ApplicationNodeIdV1,
): ApplicationScopeClosureV1 {
  const readers = new Set([
    ...index.into(collection, ["reads", "writes"]),
    ...index.graph.rows
      .filter(
        (row) => row.incomplete?.some((reason) => POSSIBLE_READER_REASONS.has(reason)) === true,
      )
      .map((row) => row.id),
  ]);
  const visited = new Set<ApplicationNodeIdV1>([collection, ...readers]);
  const reached = new Set<ApplicationNodeIdV1>();
  for (const reader of readers) {
    const kind = index.row(reader)?.kind;
    if (kind === undefined || VIEW_KINDS.has(kind)) continue;
    let frontier = [reader];
    const seen = new Set(frontier);
    for (let step = 0; step < APPLICATION_SCOPE_READER_STEPS && frontier.length > 0; step += 1) {
      const next: ApplicationNodeIdV1[] = [];
      for (const id of frontier) {
        for (const from of index.into(id, UPWARD)) {
          const fromKind = index.row(from)?.kind;
          if (fromKind === undefined || !DECLARATION_KINDS.has(fromKind) || seen.has(from))
            continue;
          seen.add(from);
          visited.add(from);
          if (VIEW_KINDS.has(fromKind)) reached.add(from);
          else next.push(from);
        }
      }
      frontier = next;
    }
  }
  const nodes = new Set<ApplicationNodeIdV1>([collection]);
  applicationDownwardClosureV1(index, [...readers, ...reached], nodes);
  for (const id of nodes) visited.add(id);
  return { nodes, visited };
}

/** The first visited node, in graph order, whose reason can hide a followed edge; `pages` are the page routes the closure starts from. */
export function applicationScopeWideningV1(
  index: ApplicationGraphIndexV1,
  visited: ReadonlySet<ApplicationNodeIdV1>,
  pages: ReadonlySet<ApplicationNodeIdV1>,
): ApplicationScopeWideningV1 | undefined {
  for (const row of index.graph.rows) {
    if (!visited.has(row.id)) continue;
    const reason = row.incomplete?.find(
      (candidate) =>
        APPLICATION_SCOPE_WIDENING_REASONS_V1.has(candidate) ||
        (candidate === "route-gap" && pages.has(row.id)),
    );
    if (reason !== undefined) return { node: row.id, reason };
  }
  return undefined;
}

/** One node the classifier is asked whether the request is about. */
export interface ClassifierScopeNodeV1 {
  /** The graph node: a page route, a screen no page route renders, a shell, or a collection. Its question's id is `scope:<id>`. */
  readonly id: ApplicationNodeIdV1;
  readonly kind: "page" | "screen" | "shell" | "collection";
  /** A page's route path, else the screen's, shell's or collection's name. */
  readonly name: string;
  /** A page's screens, by name. */
  readonly screens?: readonly string[];
  /** A page's menu label. */
  readonly label?: string;
  /** A collection's field names. */
  readonly fields?: readonly string[];
  /** "the page at /tasks, which shows TaskList, listed in the menu as "Tasks"", "the shell Layout in src/layout.tsx", "the collection tasks, which has the fields …". */
  readonly description: string;
}

/**
 * The scope nodes of a graph, in graph order: each page route (a route that renders a
 * screen; never a layout) with its screens as one node; each screen no page route renders, and each
 * shell, by name; each collection by name and field names. `pages` gives the menu labels.
 */
export function classifierScopeNodesV1(
  index: ApplicationGraphIndexV1,
  pages: readonly RoutePageV1[],
): ClassifierScopeNodeV1[] {
  const { graph } = index;
  const pathOf = (id: ApplicationNodeIdV1): string | undefined => {
    const parts = parseApplicationNodeIdV1(id);
    return parts?.form === "decl" ? graph.modules[parts.stem] : undefined;
  };
  const named = (row: ApplicationRowV1): string => {
    const path = pathOf(row.id);
    return path === undefined ? row.name : `${row.name} in ${path}`;
  };
  const labels = new Map<string, string>();
  for (const page of pages)
    if (page.label !== undefined && !labels.has(page.fullPath))
      labels.set(page.fullPath, page.label);
  const nodes: ClassifierScopeNodeV1[] = [];
  const routed = new Set<ApplicationNodeIdV1>();
  for (const row of graph.rows) {
    if (row.kind !== "route" || isLayout(row.id)) continue;
    const screens = index.out(row.id, ["renders"]).flatMap((id) => {
      const screen = index.row(id);
      return screen?.kind === "screen" ? [screen] : [];
    });
    if (screens.length === 0) continue;
    for (const screen of screens) routed.add(screen.id);
    const label = labels.get(row.name);
    nodes.push({
      id: row.id,
      kind: "page",
      name: row.name,
      screens: screens.map((screen) => screen.name),
      ...(label === undefined ? {} : { label }),
      description:
        `the page at ${row.name}, which shows ${screens.map(named).join(" and ")}` +
        (label === undefined ? "" : `, listed in the menu as ${JSON.stringify(label)}`),
    });
  }
  for (const row of graph.rows) {
    if ((row.kind === "screen" && !routed.has(row.id)) || row.kind === "shell")
      nodes.push({
        id: row.id,
        kind: row.kind,
        name: row.name,
        description: `the ${row.kind} ${named(row)}`,
      });
  }
  for (const row of graph.rows) {
    if (row.kind !== "collection") continue;
    // Stored fields only: a join stores nothing.
    const fields = row.fields.flatMap((field) => (field.type === "join" ? [] : [field.name]));
    // The field list is cut as a collection candidate's is; the name before it keeps two collections' descriptions apart.
    nodes.push({
      id: row.id,
      kind: "collection",
      name: row.name,
      fields,
      description: `the collection ${row.name}${
        fields.length === 0
          ? ""
          : `, which has the fields ${cutText(fields.join(", "), CLASSIFIER_SCOPE_FIELDS_MAX_CHARS)}`
      }`,
    });
  }
  return nodes;
}

/** Bound of a collection scope node's field list, in UTF-16 code units: the controller's bound of a collection candidate's (`EDIT_INSTANCE_LISTING_CHARS`). */
const CLASSIFIER_SCOPE_FIELDS_MAX_CHARS = 240;

/** `text` cut to `max` UTF-16 units without splitting a surrogate pair. */
function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  const last = cut.charCodeAt(cut.length - 1);
  return last >= 0xd800 && last <= 0xdbff ? cut.slice(0, -1) : cut;
}

/** The scope of the nodes answered yes, or why it widens to the whole project. */
export type ClassifierScopeClosureV1 =
  | { readonly kind: "closure"; readonly nodes: ReadonlySet<ApplicationNodeIdV1> }
  | {
      readonly kind: "widen";
      readonly reason: "no-yes" | ApplicationIncompleteReasonV1;
      readonly node?: ApplicationNodeIdV1;
    };

/** The closure of the scope nodes answered yes, each node's by its kind; no yes, or a visited node that may hide an edge, widens. */
export function classifierScopeClosureV1(
  index: ApplicationGraphIndexV1,
  yes: readonly ClassifierScopeNodeV1[],
): ClassifierScopeClosureV1 {
  if (yes.length === 0) return { kind: "widen", reason: "no-yes" };
  const nodes = new Set<ApplicationNodeIdV1>();
  const visited = new Set<ApplicationNodeIdV1>();
  for (const node of yes) {
    const closure =
      node.kind === "page"
        ? applicationRouteClosureV1(index, node.id)
        : node.kind === "collection"
          ? applicationCollectionClosureV1(index, node.id)
          : (() => {
              const reached = new Set<ApplicationNodeIdV1>();
              applicationDownwardClosureV1(index, [node.id], reached);
              return { nodes: reached, visited: reached };
            })();
    for (const id of closure.nodes) nodes.add(id);
    for (const id of closure.visited) visited.add(id);
  }
  const widening = applicationScopeWideningV1(
    index,
    visited,
    new Set(yes.flatMap((node) => (node.kind === "page" ? [node.id] : []))),
  );
  return widening === undefined
    ? { kind: "closure", nodes }
    : { kind: "widen", reason: widening.reason, node: widening.node };
}

/** The application as round 1 sees it: what the scope questions name, and how much else there is. */
export interface ClassifierApplicationOverviewV1 {
  collections: { name: string; fields: string[] }[];
  pages: { path: string; screen: string; menu?: string }[];
  screens: string[];
  shells: string[];
  counts: { components: number; dataOperations: number; assemblies: number };
  /** Entries left out to fit the byte budget; absent when none was. */
  omitted?: number;
}

const byteLength = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), "utf8");

/**
 * The round-1 overview of a graph, within `budget` bytes of JSON. The entries are the scope nodes
 * (`nodes`, which `classifierScopeNodesV1` found): collections, then pages, screens no page renders
 * and shells, each kept in graph order. The longest prefix of that order that fits is kept, and
 * `omitted` counts the rest. The counts are always kept; undefined when not even they fit.
 */
export function classifierApplicationOverviewV1(
  index: ApplicationGraphIndexV1,
  nodes: readonly ClassifierScopeNodeV1[],
  budget: number,
): ClassifierApplicationOverviewV1 | undefined {
  const counts = { components: 0, dataOperations: 0, assemblies: 0 };
  for (const row of index.graph.rows) {
    if (row.kind === "component") counts.components += 1;
    else if (row.kind === "data-operation") counts.dataOperations += 1;
    else if (row.kind === "assembly") counts.assemblies += 1;
  }
  const overview: ClassifierApplicationOverviewV1 = {
    collections: [],
    pages: [],
    screens: [],
    shells: [],
    counts,
  };
  const order = (["collection", "page", "screen", "shell"] as const).flatMap((kind) =>
    nodes.filter((node) => node.kind === kind),
  );
  // Each entry adds its own JSON and a comma; the omitted count is reserved in the base.
  let used = byteLength({ ...overview, omitted: order.length });
  if (used > budget) return undefined;
  let kept = 0;
  for (const node of order) {
    const entry =
      node.kind === "collection"
        ? { name: node.name, fields: [...(node.fields ?? [])] }
        : node.kind === "page"
          ? {
              path: node.name,
              screen: (node.screens ?? []).join(" and "),
              ...(node.label === undefined ? {} : { menu: node.label }),
            }
          : node.name;
    used += byteLength(entry) + 1;
    if (used > budget) break;
    if (node.kind === "collection")
      overview.collections.push(entry as { name: string; fields: string[] });
    else if (node.kind === "page")
      overview.pages.push(entry as { path: string; screen: string; menu?: string });
    else if (node.kind === "screen") overview.screens.push(entry as string);
    else overview.shells.push(entry as string);
    kept += 1;
  }
  if (kept < order.length) overview.omitted = order.length - kept;
  return overview;
}
