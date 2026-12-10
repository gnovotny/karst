/**
 * Pure decisions behind the Projection tab: the graph's index, the outline (area tree, members by
 * group, the unassigned nodes), its filter and folds, and the repair each area diagnostic offers, as
 * the `application_write` operations Helm saves. The graph view reads the same index.
 *
 * Only types come from the projection contract: its runtime holds the request owners, which the
 * browser does not need.
 */
import type {
  ApplicationAreaDiagnosticV1,
  ApplicationAreaNodeV1,
  ApplicationCodeDeclarationV1,
  ApplicationEdgeKindV1,
  ApplicationEdgeV1,
  ApplicationGraphV1,
  ApplicationNodeIdV1,
  ApplicationNodeKindV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";
import type { ApplicationProjectionWriteOperationV1 } from "../projection-protocol";

/** An outline group: a member's node kind, a `code` node's by what it declares. */
export type ProjectionGroupKind =
  | Exclude<ApplicationNodeKindV1, "area" | "code">
  | ApplicationCodeDeclarationV1;

/** The contract's kind order (`APPLICATION_NODE_KINDS_V1`), `code` in its declaration order. */
const GROUP_ORDER = {
  collection: 0,
  route: 1,
  screen: 2,
  shell: 3,
  "data-operation": 4,
  assembly: 5,
  component: 6,
  function: 7,
  value: 8,
  class: 9,
  type: 10,
} as const satisfies Record<ProjectionGroupKind, number>;

export const PROJECTION_GROUP_LABELS: Readonly<Record<ProjectionGroupKind, string>> = Object.freeze(
  {
    collection: "Collections",
    route: "Routes",
    screen: "Screens",
    shell: "Shells",
    "data-operation": "Data operations",
    assembly: "Assemblies",
    component: "Components",
    function: "Functions",
    value: "Values",
    class: "Classes",
    type: "Types",
  },
);

/** The group a member row sits in. */
export const projectionGroupOf = (
  row: Exclude<ApplicationRowV1, ApplicationAreaNodeV1>,
): ProjectionGroupKind => (row.kind === "code" ? row.declaration : row.kind);

/** A type alias or interface: folded in the outline and left out of the graph. */
export const isProjectionType = (row: ApplicationRowV1): boolean =>
  row.kind === "code" && row.declaration === "type";

/** A value: listed in the outline and left out of the graph, which links through it. */
export const isProjectionValue = (row: ApplicationRowV1): boolean =>
  row.kind === "code" && row.declaration === "value";

/** Whether the graph draws the row, as a node or an area: not a type and not a value. */
export const isProjectionDrawn = (row: ApplicationRowV1): boolean =>
  !isProjectionType(row) && !isProjectionValue(row);

/** A node's kind in the detail's heading: a group's kind, or an area. */
export type ProjectionNodeKind = ProjectionGroupKind | "area";

export const projectionKindOf = (row: ApplicationRowV1): ProjectionNodeKind =>
  row.kind === "area" ? "area" : projectionGroupOf(row);

export const PROJECTION_KIND_LABELS: Readonly<Record<ProjectionNodeKind, string>> = Object.freeze({
  area: "Area",
  collection: "Collection",
  route: "Route",
  screen: "Screen",
  shell: "Shell",
  "data-operation": "Data operation",
  assembly: "Assembly",
  component: "Component",
  function: "Function",
  value: "Value",
  class: "Class",
  type: "Type",
});

/** Whether the Structure view applies to a node: it shows what a component renders. */
export const projectionHasStructure = (row: ApplicationRowV1 | undefined): boolean =>
  row?.kind === "component" || row?.kind === "screen" || row?.kind === "shell";

/** Each edge kind read from its source, then from its target. */
const RELATIONSHIP_LABELS: Readonly<
  Record<ApplicationEdgeKindV1, { readonly out: string; readonly in: string }>
> = Object.freeze({
  contains: { out: "Contains", in: "Contained in" },
  renders: { out: "Renders", in: "Rendered by" },
  reads: { out: "Reads", in: "Read by" },
  writes: { out: "Writes", in: "Written by" },
  invokes: { out: "Invokes", in: "Invoked by" },
  uses: { out: "Uses", in: "Used by" },
  relates: { out: "Relates to", in: "Related from" },
  "links-to": { out: "Links to", in: "Linked from" },
});

/** A detail's relationship group: one edge kind in one direction, `end` the other node's side. */
export interface ProjectionRelationship {
  /** `out:<kind>` or `in:<kind>`. */
  readonly key: string;
  readonly label: string;
  readonly end: "to" | "from";
  readonly edges: readonly ApplicationEdgeV1[];
}

/** A relationship group with more rows than this starts folded on the node's page. */
export const PROJECTION_RELATIONSHIP_FOLD_AT = 12;

export const projectionRelationshipStartsOpen = (group: ProjectionRelationship): boolean =>
  group.edges.length <= PROJECTION_RELATIONSHIP_FOLD_AT;

/**
 * Node `id`'s edges grouped by kind and direction: its outgoing groups in the contract's kind
 * order, then its incoming ones. An edge from the node to itself is listed in both.
 */
export function projectionRelationships(
  id: ApplicationNodeIdV1,
  edges: readonly ApplicationEdgeV1[],
): readonly ProjectionRelationship[] {
  const groups = new Map<
    string,
    { label: string; end: "to" | "from"; edges: ApplicationEdgeV1[] }
  >();
  const add = (key: string, label: string, end: "to" | "from", edge: ApplicationEdgeV1) => {
    const group = groups.get(key);
    if (group === undefined) groups.set(key, { label, end, edges: [edge] });
    else group.edges.push(edge);
  };
  for (const edge of edges) {
    if (edge.from === id) add(`out:${edge.kind}`, RELATIONSHIP_LABELS[edge.kind].out, "to", edge);
    if (edge.to === id) add(`in:${edge.kind}`, RELATIONSHIP_LABELS[edge.kind].in, "from", edge);
  }
  const order = Object.keys(RELATIONSHIP_LABELS);
  const rank = (key: string): number => {
    const [direction, kind] = key.split(/:(.*)/s) as [string, string];
    return (direction === "out" ? 0 : order.length) + order.indexOf(kind);
  };
  return [...groups]
    .sort(([left], [right]) => rank(left) - rank(right))
    .map(([key, group]) => ({ key, ...group }));
}

/** The service's code for a write against a basis that is no longer the accepted head. */
export const PROJECTION_STALE_CODE = "KST_SOURCE_TARGET_STALE";

const compareText = (left: string, right: string): number =>
  left < right ? -1 : left > right ? 1 : 0;
const byName = (left: ApplicationRowV1, right: ApplicationRowV1): number =>
  compareText(left.name.toLowerCase(), right.name.toLowerCase()) || compareText(left.id, right.id);

const areaSlugOf = (id: `area:${string}`): string => id.slice("area:".length);
const isAreaRow = (row: ApplicationRowV1): row is ApplicationAreaNodeV1 => row.kind === "area";

/**
 * The accepted revision a basis was read at, as history status names it
 * (`acceptedRevisionId/acceptedRecordId`); null for a basis that is not a project's.
 */
export function projectionBasisKey(basis: SourceTargetBasisV1): string | null {
  return basis.kind === "project"
    ? `${basis.snapshot.accepted.acceptedRevisionId}/${basis.snapshot.accepted.acceptedRecordId}`
    : null;
}

/** The module path a declaration node id names, through the graph's stems. */
export function projectionModulePath(
  graph: ApplicationGraphV1,
  id: ApplicationNodeIdV1,
): string | undefined {
  if (!id.startsWith("decl:")) return undefined;
  const hash = id.lastIndexOf("#");
  return hash < 0 ? undefined : graph.modules[id.slice("decl:".length, hash)];
}

/** The graph by id and the area tree from area rows and their `contains` edges. */
export interface ProjectionIndex {
  readonly graph: ApplicationGraphV1;
  readonly rows: ReadonlyMap<ApplicationNodeIdV1, ApplicationRowV1>;
  readonly areas: ReadonlyMap<string, ApplicationAreaNodeV1>;
  readonly parentOf: ReadonlyMap<string, string>;
  readonly childrenOf: ReadonlyMap<string, readonly string[]>;
}

export function indexProjectionGraph(graph: ApplicationGraphV1): ProjectionIndex {
  const rows = new Map<ApplicationNodeIdV1, ApplicationRowV1>();
  const areas = new Map<string, ApplicationAreaNodeV1>();
  for (const row of graph.rows) {
    rows.set(row.id, row);
    if (isAreaRow(row)) areas.set(areaSlugOf(row.id), row);
  }
  const parentOf = new Map<string, string>();
  const childrenOf = new Map<string, string[]>();
  for (const edge of graph.edges) {
    if (edge.kind !== "contains" || !edge.from.startsWith("area:") || !edge.to.startsWith("area:"))
      continue;
    const parent = areaSlugOf(edge.from as `area:${string}`);
    const child = areaSlugOf(edge.to as `area:${string}`);
    if (!areas.has(parent) || !areas.has(child) || parentOf.has(child)) continue;
    parentOf.set(child, parent);
    const list = childrenOf.get(parent);
    if (list === undefined) childrenOf.set(parent, [child]);
    else list.push(child);
  }
  return { graph, rows, areas, parentOf, childrenOf };
}

/** `slug` and every area below it. */
function areaSubtree(index: ProjectionIndex, slug: string): ReadonlySet<string> {
  const seen = new Set<string>();
  const visit = (at: string): void => {
    if (seen.has(at)) return;
    seen.add(at);
    for (const child of index.childrenOf.get(at) ?? []) visit(child);
  };
  visit(slug);
  return seen;
}

// ---------------------------------------------------------------------------------------------
// Outline
// ---------------------------------------------------------------------------------------------

export interface ProjectionGroup {
  readonly kind: ProjectionGroupKind;
  readonly rows: readonly ApplicationRowV1[];
}

export interface ProjectionAreaBranch {
  readonly slug: string;
  readonly area: ApplicationAreaNodeV1;
  readonly children: readonly ProjectionAreaBranch[];
  /** The area's own members (`area` is its slug), by group. */
  readonly groups: readonly ProjectionGroup[];
}

export interface ProjectionOutline {
  /** The project has areas: the unassigned nodes are a branch beside them, not the top level. */
  readonly hasAreas: boolean;
  readonly areas: readonly ProjectionAreaBranch[];
  /** The nodes without an `area`. */
  readonly unassigned: readonly ProjectionGroup[];
}

/** Member rows by group in `GROUP_ORDER`, each group by name. */
function groupMembers(rows: readonly ApplicationRowV1[]): readonly ProjectionGroup[] {
  const groups = new Map<ProjectionGroupKind, ApplicationRowV1[]>();
  for (const row of rows) {
    if (isAreaRow(row)) continue;
    const kind = projectionGroupOf(row);
    const list = groups.get(kind);
    if (list === undefined) groups.set(kind, [row]);
    else list.push(row);
  }
  return [...groups]
    .sort(([left], [right]) => GROUP_ORDER[left] - GROUP_ORDER[right])
    .map(([kind, list]) => ({ kind, rows: list.sort(byName) }));
}

/**
 * The area tree: roots are areas without a parent, children in name order. An area the walk from
 * the roots does not reach (no `contains` cycle survives the derivation, but none is dropped
 * silently) is listed as a root. Each node sits under its innermost area; a node whose area names
 * no area row is listed with the unassigned ones.
 */
export function buildProjectionOutline(index: ProjectionIndex): ProjectionOutline {
  const members = new Map<string, ApplicationRowV1[]>();
  const unassigned: ApplicationRowV1[] = [];
  for (const row of index.graph.rows) {
    if (isAreaRow(row)) continue;
    if (row.area === undefined || !index.areas.has(row.area)) {
      unassigned.push(row);
      continue;
    }
    const list = members.get(row.area);
    if (list === undefined) members.set(row.area, [row]);
    else list.push(row);
  }
  const placed = new Set<string>();
  const areaOrder = (left: string, right: string) =>
    byName(index.areas.get(left)!, index.areas.get(right)!);
  const branch = (slug: string): ProjectionAreaBranch => {
    placed.add(slug);
    const children = [...(index.childrenOf.get(slug) ?? [])]
      .filter((child) => !placed.has(child))
      .sort(areaOrder);
    return {
      slug,
      area: index.areas.get(slug)!,
      children: children.map(branch),
      groups: groupMembers(members.get(slug) ?? []),
    };
  };
  const slugs = [...index.areas.keys()].sort(areaOrder);
  const areas = slugs.filter((slug) => !index.parentOf.has(slug)).map(branch);
  for (const slug of slugs) if (!placed.has(slug)) areas.push(branch(slug));
  return { hasAreas: index.areas.size > 0, areas, unassigned: groupMembers(unassigned) };
}

/** Whether a row's name or id contains `query`, ignoring case. */
function matchesProjectionQuery(row: ApplicationRowV1, query: string): boolean {
  const needle = query.trim().toLowerCase();
  return (
    needle === "" ||
    row.name.toLowerCase().includes(needle) ||
    row.id.toLowerCase().includes(needle)
  );
}

/**
 * The outline narrowed to `query`: an area that matches keeps its whole branch; otherwise an area
 * keeps its matching members and the child areas that keep anything, and goes when nothing is left.
 */
export function filterProjectionOutline(
  outline: ProjectionOutline,
  query: string,
): ProjectionOutline {
  if (query.trim() === "") return outline;
  const groups = (list: readonly ProjectionGroup[]) =>
    list
      .map((group) => ({
        kind: group.kind,
        rows: group.rows.filter((row) => matchesProjectionQuery(row, query)),
      }))
      .filter((group) => group.rows.length > 0);
  const branch = (at: ProjectionAreaBranch): ProjectionAreaBranch | undefined => {
    if (matchesProjectionQuery(at.area, query)) return at;
    const children = at.children.flatMap((child) => branch(child) ?? []);
    const kept = groups(at.groups);
    return children.length === 0 && kept.length === 0
      ? undefined
      : { ...at, children, groups: kept };
  };
  return {
    hasAreas: outline.hasAreas,
    areas: outline.areas.flatMap((at) => branch(at) ?? []),
    unassigned: groups(outline.unassigned),
  };
}

/** The outline's branch of unassigned nodes, beside the area slugs, in a project with areas. */
export const PROJECTION_UNASSIGNED_FOLD = "~unassigned";
/** Where the groups sit in a project with no areas. */
export const PROJECTION_TOP_FOLD = "~top";

/**
 * The fold key of group `kind` in `branch`: an area slug, `PROJECTION_UNASSIGNED_FOLD` or
 * `PROJECTION_TOP_FOLD`. No slug holds a `:`, so a group key is never a branch key.
 */
export const projectionGroupFold = (branch: string, kind: ProjectionGroupKind): string =>
  `${branch}:${kind}`;

/** Types start folded; every other branch starts open. */
const startsOpen = (key: string): boolean => !key.endsWith(":type");

/**
 * The outline's folds: the branches turned from how they start without a filter, and apart from
 * them the branches folded while `filter` is set. Every branch opens for a new filter, so each match
 * shows; the folds made under it last until the filter changes, and the unfiltered folds return
 * after it.
 */
export interface ProjectionFolds {
  readonly toggled: ReadonlySet<string>;
  readonly filter: string;
  readonly filtered: ReadonlySet<string>;
}

export const NO_PROJECTION_FOLDS: ProjectionFolds = {
  toggled: new Set(),
  filter: "",
  filtered: new Set(),
};

/** Whether the outline branch `key` (an area slug, a branch constant or a group key) shows its members. */
export function projectionBranchOpen(folds: ProjectionFolds, key: string, query: string): boolean {
  const filter = query.trim();
  if (filter === "") return startsOpen(key) !== folds.toggled.has(key);
  return folds.filter !== filter || !folds.filtered.has(key);
}

/** `folds` with `key` opened or folded under `query`. */
export function foldProjectionBranch(
  folds: ProjectionFolds,
  key: string,
  open: boolean,
  query: string,
): ProjectionFolds {
  const including = (set: ReadonlySet<string>, member: boolean): ReadonlySet<string> => {
    const next = new Set(set);
    if (member) next.add(key);
    else next.delete(key);
    return next;
  };
  const filter = query.trim();
  if (filter === "")
    return { ...folds, toggled: including(folds.toggled, open !== startsOpen(key)) };
  return {
    ...folds,
    filter,
    filtered: including(folds.filter === filter ? folds.filtered : new Set(), !open),
  };
}

/** The selection after a reload: kept while the graph still has the node. */
export function keptSelection(
  index: ProjectionIndex,
  selected: ApplicationNodeIdV1 | null,
): ApplicationNodeIdV1 | null {
  return selected !== null && index.rows.has(selected) ? selected : null;
}

// ---------------------------------------------------------------------------------------------
// Repairs
// ---------------------------------------------------------------------------------------------

export type ProjectionOperation = ApplicationProjectionWriteOperationV1;

/** One choice of a repair's area select: what it saves. `candidate` choices come first. */
export interface ProjectionRepairOption {
  readonly value: string;
  readonly label: string;
  readonly candidate: boolean;
  readonly operations: readonly ProjectionOperation[];
}

/**
 * What a repair row offers: one button whose operations are all known; a select whose choice
 * saves; or a hand edit of `paths` (empty when no path is known).
 */
export type ProjectionRepair =
  | {
      readonly kind: "save";
      readonly label: string;
      readonly operations: readonly ProjectionOperation[];
    }
  | {
      readonly kind: "choose";
      readonly label: string;
      readonly options: readonly ProjectionRepairOption[];
    }
  | { readonly kind: "by-hand"; readonly paths: readonly string[] };

export interface ProjectionRepairRow {
  /** Stable across reloads while the problem is the same: reason, nodes and paths. */
  readonly key: string;
  readonly diagnostic: ApplicationAreaDiagnosticV1;
  readonly text: string;
  readonly repair: ProjectionRepair;
}

export const diagnosticKey = (diagnostic: ApplicationAreaDiagnosticV1): string =>
  `${diagnostic.reason}\u0000${diagnostic.nodes.join(",")}\u0000${(diagnostic.paths ?? []).join(",")}`;
export const acceptKey = (node: ApplicationNodeIdV1): string => `accept\u0000${node}`;

const nameOf = (index: ProjectionIndex, id: ApplicationNodeIdV1): string =>
  index.rows.get(id)?.name ?? id;
const areaName = (index: ProjectionIndex, slug: string): string => {
  const area = index.areas.get(slug);
  // A name derived from the slug (`customer-orders` is "Customer orders") says nothing more.
  return area === undefined
    ? slug
    : area.name.toLowerCase() === slug.replaceAll("-", " ")
      ? area.name
      : `${area.name} (${slug})`;
};
const list = (values: readonly string[]): string => values.join(", ");

/** One sentence for an area problem, in the projection's names. */
function describeAreaDiagnostic(
  index: ProjectionIndex,
  diagnostic: ApplicationAreaDiagnosticV1,
): string {
  const nodes = list(diagnostic.nodes.map((id) => nameOf(index, id)));
  const paths = list(diagnostic.paths ?? []);
  switch (diagnostic.reason) {
    case "near-duplicate-slug":
      return `Areas ${nodes} have slugs a typo apart.`;
    case "unknown-parent":
      return `Area ${nodes} names a parent area that does not exist.`;
    case "parent-cycle":
      return `Areas ${nodes} are each other's ancestors.`;
    case "conflicting-module-default":
      return `The module default of ${paths} names several areas.`;
    case "conflicting-tags":
      return `${nodes} has @area tags naming several areas.`;
    case "malformed-record":
      return `The @area-record in ${paths} is malformed.`;
    case "invalid-slug":
      return diagnostic.nodes.length > 0
        ? `An @area tag on ${nodes} names no valid slug.`
        : diagnostic.repair.id === "edit-area-record-by-hand"
          ? `The @area-record in ${paths} has an invalid slug.`
          : `The module default of ${paths} names no valid slug.`;
    case "duplicate-record":
      return `Several @area-records name one area: ${paths}.`;
    case "member-tag":
      return `A member of template instance ${nodes} carries its own @area tag in ${paths}; its root's area decides.`;
  }
}

/**
 * The areas a node's rules saw: its area (inferred, or the valid slug of a site that also holds
 * an invalid line), then its `areaCandidates`.
 */
const nodeCandidates = (row: ApplicationRowV1 | undefined): readonly string[] =>
  row === undefined
    ? []
    : [...(row.area === undefined ? [] : [row.area]), ...(row.areaCandidates ?? [])];

/**
 * Every area as a choice, `candidates` first in their order, then the rest by name; `excluded`
 * areas and areas `build` saves nothing for are left out.
 */
function areaOptions(
  index: ProjectionIndex,
  candidates: readonly string[],
  build: (slug: string) => readonly ProjectionOperation[],
  excluded: ReadonlySet<string> = new Set(),
): ProjectionRepairOption[] {
  const first = [...new Set(candidates)].filter(
    (slug) => index.areas.has(slug) && !excluded.has(slug),
  );
  const rest = [...index.areas.keys()]
    .filter((slug) => !excluded.has(slug) && !first.includes(slug))
    .sort((left, right) => byName(index.areas.get(left)!, index.areas.get(right)!));
  return [
    ...first.map((slug) => [slug, true] as const),
    ...rest.map((slug) => [slug, false] as const),
  ]
    .map(([slug, candidate]) => ({
      value: slug,
      label: areaName(index, slug),
      candidate,
      operations: build(slug),
    }))
    .filter((option) => option.operations.length > 0);
}

/**
 * The repair a diagnostic's typed repair names, as Helm offers it. Anything Helm cannot save is a
 * hand edit.
 */
function projectionRepairOf(
  index: ProjectionIndex,
  diagnostic: ApplicationAreaDiagnosticV1,
): ProjectionRepair {
  const { repair } = diagnostic;
  const byHand: ProjectionRepair = {
    kind: "by-hand",
    paths:
      repair.id === "edit-area-record-by-hand" ? [repair.params.path] : (diagnostic.paths ?? []),
  };
  if (repair.id !== "apply-application-operation") return byHand;
  const params = repair.params;
  if (
    (params.operation === "member.tag" || params.operation === "member.move") &&
    (params.node !== undefined || params.module !== undefined)
  ) {
    const kind = params.operation;
    const { node, module } = params;
    const target = node !== undefined ? { node } : { module: module! };
    const operation: (area: string) => ProjectionOperation =
      kind === "member.tag"
        ? (area) => ({ kind: "member.tag", ...target, area })
        : (area) => ({ kind: "member.move", ...target, area });
    if (params.area !== undefined) {
      return {
        kind: "save",
        label: `${kind === "member.move" ? "Move" : "Tag"} ${node === undefined ? `module ${module!}` : nameOf(index, node)} into ${areaName(index, params.area)}`,
        operations: [operation(params.area)],
      };
    }
    const seen =
      node !== undefined
        ? nodeCandidates(index.rows.get(node))
        : index.graph.rows
            .filter((row) => row.id.startsWith(`decl:${module!}#`))
            .flatMap(nodeCandidates);
    const options = areaOptions(index, seen, (area) => [operation(area)]);
    return options.length === 0
      ? byHand
      : {
          kind: "choose",
          label: kind === "member.move" ? "Move to area" : "Tag into area",
          options,
        };
  }
  if (params.operation === "area.update" && params.area !== undefined) {
    const area = params.area;
    if (params.parent === null)
      return {
        kind: "save",
        label: `Remove the parent of ${areaName(index, area)}`,
        operations: [{ kind: "area.update", area, parent: null }],
      };
    const options = areaOptions(
      index,
      [],
      (parent) => [{ kind: "area.update", area, parent }],
      areaSubtree(index, area),
    );
    return {
      kind: "choose",
      label: "Parent area",
      options: [
        {
          value: "",
          label: "No parent",
          candidate: true,
          operations: [{ kind: "area.update", area, parent: null }],
        },
        ...options,
      ],
    };
  }
  return byHand;
}

export function projectionRepairRows(
  index: ProjectionIndex,
  diagnostics: readonly ApplicationAreaDiagnosticV1[],
): readonly ProjectionRepairRow[] {
  return diagnostics.map((diagnostic) => ({
    key: diagnosticKey(diagnostic),
    diagnostic,
    text: describeAreaDiagnostic(index, diagnostic),
    repair: projectionRepairOf(index, diagnostic),
  }));
}

/**
 * Accepting an inferred member writes the tag the inference names. A route's area is
 * what it renders; routes carry no tags, so they have nothing to accept.
 */
export function acceptOperations(
  row: ApplicationRowV1,
): readonly ProjectionOperation[] | undefined {
  if (
    row.areaInferred === undefined ||
    row.area === undefined ||
    row.kind === "route" ||
    row.kind === "area"
  )
    return undefined;
  return [{ kind: "member.tag", node: row.id, area: row.area }];
}

/** How the outline marks an inferred member: its rule and the nodes that decided it. */
export function inferredText(index: ProjectionIndex, row: ApplicationRowV1): string | undefined {
  const inferred = row.areaInferred;
  if (inferred === undefined) return undefined;
  const via = inferred.via.map((id) => nameOf(index, id));
  return via.length === 0
    ? `inferred: ${inferred.rule}`
    : `inferred: ${inferred.rule} via ${list(via)}`;
}

// ---------------------------------------------------------------------------------------------
// Chat chips
// ---------------------------------------------------------------------------------------------

/** A node as "Ask about this" adds it to the composer (`askAboutNodes`). */
export interface ProjectionChipNode {
  readonly id: ApplicationNodeIdV1;
  readonly kind: ApplicationNodeKindV1;
  readonly name: string;
}

/** The chips for `ids` (a node, or a diagnostic's `nodes`): those the graph holds, in order, once each. */
export function projectionChipNodes(
  index: ProjectionIndex,
  ids: readonly ApplicationNodeIdV1[],
): readonly ProjectionChipNode[] {
  return [...new Set(ids)].flatMap((id) => {
    const row = index.rows.get(id);
    return row === undefined ? [] : [{ id: row.id, kind: row.kind, name: row.name }];
  });
}

/** Why "Ask about this" added fewer chips than asked; null when it added all. `max` is `NODE_PICKS_MAX`. */
export function projectionAskDroppedText(dropped: number, max: number): string | null {
  if (dropped === 0) return null;
  return `${dropped === 1 ? "1 node was" : `${String(dropped)} nodes were`} not added to the chat: a message carries at most ${String(max)} nodes.`;
}
