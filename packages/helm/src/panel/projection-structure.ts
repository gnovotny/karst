/**
 * The Structure view's tree: the JSX elements inside the Projection tab's declarations, from each
 * node's drill-down read (`ApplicationNodeDetailV1.elements`). Pure: reads go through the tab's
 * store (`ProjectionStore.readFully`) and the tree is rebuilt from what has been read, so the
 * decisions run on fakes. Drawing and keyboard handling belong to the view.
 *
 * Problem: `CustomersPage` renders `<main><For each={customers()}>{c => <Card />}</For></main>`
 * and its sidebar one more `<Card />`. The tree shows `CustomersPage › main › For › Card`, and
 * expanding that `Card` shows Card's own elements behind a definition boundary; the sidebar's
 * `Card` expands apart. So a row is named by its tree root, the uses expanded on the way to it
 * (its expansion chain) and its element's site, never by its label or position: two equal `<li>`
 * are two rows, and one definition under two uses is two sets of rows.
 *
 * - **Reads.** A node shows rows only once its last page is read: pages hold edges first, so a
 *   page can hold no elements. Until then it is `loading`, or `failed` with the read's message; a
 *   row is never reported absent while its node is unread.
 * - **Groups.** One read lists the elements of the node's declaration, of its component-scoped
 *   declarations and of its template instance's members. Rows group by `address.ref.container`,
 *   the node's own declaration first, and nest by `parent` inside a group.
 * - **Expansion.** A component use expands on demand into its definition's group: a project
 *   component by its own node's read; a component-scoped declaration or a member of the node's own
 *   instance by the read that lists it; a member of another instance by that instance root's read,
 *   found among the roots the node renders by their `generatedBy.members`. A declaration no node
 *   holds and no such root lists is a package import and does not expand; neither does a lexical
 *   head (`<props.icon />`). A definition already on the chain is `recursive`.
 * - **Roots** (`docs/specs/projection.md#projection-structure-view`): the page's mounted route and
 *   entry components when the graph is at the served revision and their bases are the served
 *   release; otherwise the outline's selection.
 *
 * Only types come from the projection contract (as `projection-model.ts`).
 */
import {
  authoredSiteRefKey,
  currentProjectObservationBasisV1,
  type AuthoredDeclarationRef,
  type AuthoredElementHead,
  type AuthoredSiteContainer,
  type AuthoredSiteRef,
  type RuntimeObservationV1,
} from "@karst/atlas";
import type {
  ApplicationElementSiteV1,
  ApplicationNodeDetailV1,
  ApplicationNodeIdV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import { projectionModulePath, type ProjectionIndex } from "./projection-model";
import { projectionAgreedReleaseV1, type ProjectionServedReleaseV1 } from "./projection-page-links";
import type { ProjectionDetail } from "./projection-store";

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

/** A node's read as the tree uses it: whole, or not yet. A failed later page fails the node. */
type ProjectionNodeReadV1 =
  | { readonly phase: "unread" }
  | { readonly phase: "loading" }
  | { readonly phase: "failed"; readonly message: string }
  | { readonly phase: "ready"; readonly detail: ApplicationNodeDetailV1 };

const UNREAD: ProjectionNodeReadV1 = Object.freeze({ phase: "unread" });
const LOADING: ProjectionNodeReadV1 = Object.freeze({ phase: "loading" });

/** {@link ProjectionNodeReadV1} of a store entry (`ProjectionStore.detail`). */
function projectionNodeReadV1(entry: ProjectionDetail | undefined): ProjectionNodeReadV1 {
  if (entry === undefined) return UNREAD;
  if (entry.phase === "loading") return LOADING;
  if (entry.phase === "failed") return entry;
  if (typeof entry.more === "object") return { phase: "failed", message: entry.more.failed };
  return entry.detail.continuation === undefined
    ? { phase: "ready", detail: entry.detail }
    : LOADING;
}

/** One string per declaration: `path#name`, or `path#Component.name` for a component-scoped one. */
export const projectionDeclarationKeyV1 = (declaration: AuthoredDeclarationRef): string =>
  declaration.scope === "module"
    ? `${declaration.modulePath}#${declaration.localName}`
    : `${declaration.modulePath}#${declaration.componentName}.${declaration.localName}`;

/** A container's key: a declaration's, or the module path for module scope (paths hold no `#`). */
export const projectionContainerKeyV1 = (container: AuthoredSiteContainer): string =>
  container.kind === "module"
    ? container.modulePath
    : projectionDeclarationKeyV1(container.declaration);

/** The elements of one read by container key, each in source order, and by site key. */
interface ReadSites {
  readonly detail: ApplicationNodeDetailV1;
  readonly groups: ReadonlyMap<
    string,
    {
      readonly container: AuthoredSiteContainer;
      readonly sites: readonly ApplicationElementSiteV1[];
    }
  >;
  readonly bySite: ReadonlyMap<string, ApplicationElementSiteV1>;
  readonly keyOf: ReadonlyMap<ApplicationElementSiteV1, string>;
}

/**
 * The reads one tree build or reveal step sees: each node's read, its elements by container, and
 * the nodes still to read to completion. Shared by the structure and selection modules.
 */
export interface ProjectionStructureReadsV1 {
  readonly index: ProjectionIndex;
  node(node: ApplicationNodeIdV1): ProjectionNodeReadV1;
  /** The node's elements, once it is read. */
  sites(node: ApplicationNodeIdV1): ReadSites | undefined;
  /** The node that holds `declaration` by id (`decl:<stem>#<name>`); it may name no row (a member). */
  nodeOf(declaration: AuthoredDeclarationRef): ApplicationNodeIdV1 | undefined;
  /** The declaration a `decl:` node id names. */
  ownOf(node: ApplicationNodeIdV1): AuthoredDeclarationRef | undefined;
  /** Nodes asked for that are not read to completion and have not failed. */
  readonly needs: ReadonlySet<ApplicationNodeIdV1>;
}

export function projectionStructureReadsV1(
  index: ProjectionIndex,
  read: (node: ApplicationNodeIdV1) => ProjectionDetail | undefined,
): ProjectionStructureReadsV1 {
  const stems = new Map(Object.entries(index.graph.modules).map(([stem, path]) => [path, stem]));
  const needs = new Set<ApplicationNodeIdV1>();
  const reads = new Map<ApplicationNodeIdV1, ProjectionNodeReadV1>();
  const sites = new Map<ApplicationNodeIdV1, ReadSites>();
  const node = (id: ApplicationNodeIdV1): ProjectionNodeReadV1 => {
    let value = reads.get(id);
    if (value === undefined) {
      value = projectionNodeReadV1(read(id));
      reads.set(id, value);
      if (value.phase === "unread" || value.phase === "loading") needs.add(id);
    }
    return value;
  };
  return {
    index,
    needs,
    node,
    sites(id) {
      const known = sites.get(id);
      if (known !== undefined) return known;
      const value = node(id);
      if (value.phase !== "ready") return undefined;
      const groups = new Map<
        string,
        { container: AuthoredSiteContainer; sites: ApplicationElementSiteV1[] }
      >();
      const bySite = new Map<string, ApplicationElementSiteV1>();
      const keyOf = new Map<ApplicationElementSiteV1, string>();
      for (const site of value.detail.elements ?? []) {
        const container = site.address.ref.container;
        const key = projectionContainerKeyV1(container);
        const group = groups.get(key);
        if (group === undefined) groups.set(key, { container, sites: [site] });
        else group.sites.push(site);
        const siteKey = authoredSiteRefKey(site.address.ref);
        bySite.set(siteKey, site);
        keyOf.set(site, siteKey);
      }
      const made: ReadSites = { detail: value.detail, groups, bySite, keyOf };
      sites.set(id, made);
      return made;
    },
    nodeOf(declaration) {
      const stem = stems.get(declaration.modulePath);
      return stem === undefined
        ? undefined
        : `decl:${stem}#${declaration.scope === "module" ? declaration.localName : declaration.componentName}`;
    },
    ownOf(id) {
      const modulePath = projectionModulePath(index.graph, id);
      return modulePath === undefined
        ? undefined
        : { scope: "module", modulePath, localName: id.slice(id.lastIndexOf("#") + 1) };
    },
  };
}

// ---------------------------------------------------------------------------------------------
// Uses and definitions
// ---------------------------------------------------------------------------------------------

/** Node kinds whose declaration is a component. */
const COMPONENT_KINDS: ReadonlySet<ApplicationRowV1["kind"]> = new Set([
  "screen",
  "shell",
  "component",
]);

/**
 * Why a component use does not expand:
 * - `recursive`: its definition is already on the row's expansion chain;
 * - `package`: a package component (no project node holds it);
 * - `not-component`: it names a project declaration that is no component (`const Card = lazy(…)`);
 * - `dynamic`: a lexical head (`<props.icon />`), whose component is known only at runtime.
 */
export type ProjectionStructureStopV1 = "recursive" | "package" | "not-component" | "dynamic";

/** A definition a use expands into: its declaration and the node whose read lists its elements. */
export interface ProjectionStructureDefinitionV1 {
  readonly node: ApplicationNodeIdV1;
  readonly declaration: AuthoredDeclarationRef;
}

/** What a component or lexical head expands into, decided from the reads already in hand. */
export type ProjectionUseTargetV1 =
  | ({ readonly kind: "definition" } & ProjectionStructureDefinitionV1)
  /** A declaration no row holds: a member of the instance one of `roots` is the root of, or else a package import. */
  | {
      readonly kind: "member";
      readonly declaration: AuthoredDeclarationRef;
      readonly roots: readonly ApplicationNodeIdV1[];
    }
  | { readonly kind: "stopped"; readonly reason: Exclude<ProjectionStructureStopV1, "recursive"> };

/** What `head`, written in `holder`'s read, expands into; undefined for heads that are no use. */
export function projectionUseTargetV1(
  reads: ProjectionStructureReadsV1,
  holder: ApplicationNodeIdV1,
  head: AuthoredElementHead,
): ProjectionUseTargetV1 | undefined {
  if (head.kind === "lexical") return { kind: "stopped", reason: "dynamic" };
  if (head.kind !== "component") return undefined;
  const declaration = head.binding;
  const held = reads.sites(holder);
  // A component-scoped declaration, or a member of the holder's own instance: the holder lists it.
  if (held?.groups.has(projectionDeclarationKeyV1(declaration)) === true)
    return { kind: "definition", node: holder, declaration };
  const node = reads.nodeOf(declaration);
  const row = node === undefined ? undefined : reads.index.rows.get(node);
  if (node !== undefined && row !== undefined) {
    if (declaration.scope === "component" || COMPONENT_KINDS.has(row.kind))
      return { kind: "definition", node, declaration };
    return { kind: "stopped", reason: "not-component" };
  }
  // Members are folded into their root: the holder is that root (a member with no elements is listed
  // by no group), or `renders` it. Only instance roots carry `generatedBy`.
  const isRoot = (id: ApplicationNodeIdV1): boolean =>
    reads.index.rows.get(id)?.generatedBy !== undefined;
  const roots =
    held === undefined
      ? []
      : [
          ...new Set([
            ...(isRoot(holder) ? [holder] : []),
            ...held.detail.edges.flatMap((edge) =>
              edge.kind === "renders" && edge.from === holder && isRoot(edge.to) ? [edge.to] : [],
            ),
          ]),
        ];
  return roots.length === 0
    ? { kind: "stopped", reason: "package" }
    : { kind: "member", declaration, roots };
}

/** The member's definition from its instance roots' reads; `loading` while one is unread. */
export function projectionMemberDefinitionV1(
  reads: ProjectionStructureReadsV1,
  target: Extract<ProjectionUseTargetV1, { kind: "member" }>,
):
  | ({ readonly kind: "definition" } & ProjectionStructureDefinitionV1)
  | { readonly kind: "stopped"; readonly reason: "package" }
  | { readonly kind: "loading" }
  | { readonly kind: "failed"; readonly node: ApplicationNodeIdV1; readonly message: string } {
  const { declaration } = target;
  const name = declaration.scope === "module" ? declaration.localName : declaration.componentName;
  let waiting = false;
  let failed:
    | { readonly kind: "failed"; readonly node: ApplicationNodeIdV1; readonly message: string }
    | undefined;
  for (const root of target.roots) {
    const read = reads.node(root);
    if (read.phase === "ready") {
      if (
        read.detail.generatedBy?.members.some(
          (member) => member.path === declaration.modulePath && member.name === name,
        ) === true
      ) {
        return { kind: "definition", node: root, declaration };
      }
    } else if (read.phase === "failed")
      failed ??= { kind: "failed", node: root, message: read.message };
    else waiting = true;
  }
  return waiting ? { kind: "loading" } : (failed ?? { kind: "stopped", reason: "package" });
}

// ---------------------------------------------------------------------------------------------
// Tree
// ---------------------------------------------------------------------------------------------

/** A use entered on the way to a row: the use's element site and the definition it expanded. */
export interface ProjectionStructureUseV1 extends ProjectionStructureDefinitionV1 {
  readonly site: AuthoredSiteRef;
  /** `authoredSiteRefKey(site)`. */
  readonly siteKey: string;
}

/** A row's text from its head; `dynamic` for a lexical head, whose component is known only at runtime. */
export interface ProjectionStructureLabelV1 {
  readonly text: string;
  readonly dynamic: boolean;
}

export function projectionStructureLabelV1(head: AuthoredElementHead): ProjectionStructureLabelV1 {
  switch (head.kind) {
    case "intrinsic":
      return { text: head.tag, dynamic: false };
    case "component":
      return { text: [head.binding.localName, ...(head.members ?? [])].join("."), dynamic: false };
    case "lexical":
      return { text: [head.name, ...(head.members ?? [])].join("."), dynamic: true };
    case "control-flow":
      return { text: head.binding, dynamic: false };
    case "fragment":
      return { text: "Fragment", dynamic: false };
  }
}

/**
 * Where a row's element is written, for Open source (R8): its module and its 1-based start line,
 * 0 when the projection had no authenticated source for it. The line is the shown tree's row's when
 * `shown` has the row: a selection followed across a save keeps the site it was read with, whose
 * line the save may have moved.
 */
export function projectionStructureSourceV1(
  row: { readonly key: string; readonly site: ApplicationElementSiteV1 },
  shown?: ProjectionStructureV1,
): { readonly path: string; readonly line: number } {
  const site = shown?.rows.get(row.key)?.site ?? row.site;
  const container = site.address.ref.container;
  return {
    path: container.kind === "module" ? container.modulePath : container.declaration.modulePath,
    line: site.line,
  };
}

/** A component or lexical head's expansion. `collapsed` expands on request (the view's `expanded` set). */
export type ProjectionStructureExpansionV1 =
  | { readonly state: "collapsed" }
  | { readonly state: "stopped"; readonly reason: ProjectionStructureStopV1 }
  | { readonly state: "loading" }
  | { readonly state: "failed"; readonly node: ApplicationNodeIdV1; readonly message: string }
  | {
      readonly state: "expanded";
      readonly definition: ProjectionStructureDefinitionV1;
      readonly rows: readonly ProjectionStructureRowV1[];
    };

export interface ProjectionStructureRowV1 {
  /** The row's identity: its root, its chain's use sites and its site (`projectionStructureRowKeyV1`). */
  readonly key: string;
  readonly root: ApplicationNodeIdV1;
  /** The uses expanded on the way here, outermost first; empty in a root's groups. */
  readonly chain: readonly ProjectionStructureUseV1[];
  readonly site: ApplicationElementSiteV1;
  readonly siteKey: string;
  readonly label: ProjectionStructureLabelV1;
  /** The tree parent: the element it is written in, else the use whose expansion shows it; null at a group's top. */
  readonly parent: string | null;
  /** The elements written inside it. */
  readonly children: readonly ProjectionStructureRowV1[];
  /** Present for component and lexical heads. */
  readonly expansion?: ProjectionStructureExpansionV1;
}

/** One container's rows in a root's read. `own` is the node's declaration, shown first. */
interface ProjectionStructureGroupV1 {
  readonly container: AuthoredSiteContainer;
  readonly own: boolean;
  readonly label: string;
  readonly rows: readonly ProjectionStructureRowV1[];
}

export type ProjectionStructureTreeV1 =
  | { readonly node: ApplicationNodeIdV1; readonly phase: "loading" }
  | { readonly node: ApplicationNodeIdV1; readonly phase: "failed"; readonly message: string }
  | {
      readonly node: ApplicationNodeIdV1;
      readonly phase: "ready";
      readonly groups: readonly ProjectionStructureGroupV1[];
    };

export interface ProjectionStructureV1 {
  readonly trees: readonly ProjectionStructureTreeV1[];
  /** Every row built, by key. */
  readonly rows: ReadonlyMap<string, ProjectionStructureRowV1>;
  /** Nodes to read to completion (`ProjectionStore.readFully`) before the tree can show them. */
  readonly needs: readonly ApplicationNodeIdV1[];
}

/** A row's key. The chain's sites are part of it, so the same site under two uses is two rows. */
export const projectionStructureRowKeyV1 = (
  root: ApplicationNodeIdV1,
  chain: readonly Pick<ProjectionStructureUseV1, "siteKey">[],
  siteKey: string,
): string => JSON.stringify([root, ...chain.map((use) => use.siteKey), siteKey]);

const containerLabel = (container: AuthoredSiteContainer): string =>
  container.kind === "module" ? "module scope" : container.declaration.localName;

/**
 * The tree under `roots`. `expanded` holds the keys of the use rows to expand; a key that names no
 * row now is ignored. Rebuild it after every store change; `needs` says what to read.
 */
export function buildProjectionStructureV1(
  input: Readonly<{
    index: ProjectionIndex;
    roots: readonly ApplicationNodeIdV1[];
    read: (node: ApplicationNodeIdV1) => ProjectionDetail | undefined;
    expanded: ReadonlySet<string>;
  }>,
): ProjectionStructureV1 {
  const reads = projectionStructureReadsV1(input.index, input.read);
  const rows = new Map<string, ProjectionStructureRowV1>();

  const expansionOf = (
    root: ApplicationNodeIdV1,
    chain: readonly ProjectionStructureUseV1[],
    holder: ApplicationNodeIdV1,
    site: ApplicationElementSiteV1,
    siteKey: string,
    key: string,
    onChain: ReadonlySet<string>,
  ): ProjectionStructureExpansionV1 | undefined => {
    const target = projectionUseTargetV1(reads, holder, site.head);
    if (target === undefined) return undefined;
    if (target.kind === "stopped") return { state: "stopped", reason: target.reason };
    const declarationKey = projectionDeclarationKeyV1(target.declaration);
    if (onChain.has(declarationKey)) return { state: "stopped", reason: "recursive" };
    // A possible member is settled before it is offered: a package component never looks expandable.
    const definition =
      target.kind === "definition" ? target : projectionMemberDefinitionV1(reads, target);
    if (definition.kind === "stopped") return { state: "stopped", reason: "package" };
    if (definition.kind === "loading") return { state: "loading" };
    if (definition.kind === "failed")
      return { state: "failed", node: definition.node, message: definition.message };
    if (!input.expanded.has(key)) return { state: "collapsed" };
    const read = reads.node(definition.node);
    if (read.phase === "failed")
      return { state: "failed", node: definition.node, message: read.message };
    const held = reads.sites(definition.node);
    if (held === undefined) return { state: "loading" };
    const use: ProjectionStructureUseV1 = {
      site: site.address.ref,
      siteKey,
      node: definition.node,
      declaration: definition.declaration,
    };
    return {
      state: "expanded",
      definition: { node: definition.node, declaration: definition.declaration },
      rows: rowsOf(
        root,
        [...chain, use],
        definition.node,
        held.groups.get(declarationKey)?.sites ?? [],
        key,
        new Set([...onChain, declarationKey]),
      ),
    };
  };

  /** One group's rows, nested by `parent`; a parent outside the group leaves the row at the top. */
  const rowsOf = (
    root: ApplicationNodeIdV1,
    chain: readonly ProjectionStructureUseV1[],
    holder: ApplicationNodeIdV1,
    sites: readonly ApplicationElementSiteV1[],
    top: string | null,
    onChain: ReadonlySet<string>,
  ): readonly ProjectionStructureRowV1[] => {
    const held = reads.sites(holder)!;
    const inGroup = new Set(sites.map((site) => held.keyOf.get(site)!));
    const childrenOf = new Map<string | null, ApplicationElementSiteV1[]>();
    for (const site of sites) {
      const parentKey = site.parent === undefined ? null : authoredSiteRefKey(site.parent.ref);
      const at = parentKey !== null && inGroup.has(parentKey) ? parentKey : null;
      const list = childrenOf.get(at);
      if (list === undefined) childrenOf.set(at, [site]);
      else list.push(site);
    }
    const build = (
      site: ApplicationElementSiteV1,
      parent: string | null,
    ): ProjectionStructureRowV1 => {
      const siteKey = held.keyOf.get(site)!;
      const key = projectionStructureRowKeyV1(root, chain, siteKey);
      const children = (childrenOf.get(siteKey) ?? []).map((child) => build(child, key));
      const expansion = expansionOf(root, chain, holder, site, siteKey, key, onChain);
      const row: ProjectionStructureRowV1 = {
        key,
        root,
        chain,
        site,
        siteKey,
        label: projectionStructureLabelV1(site.head),
        parent,
        children,
        ...(expansion === undefined ? {} : { expansion }),
      };
      rows.set(key, row);
      return row;
    };
    return (childrenOf.get(null) ?? []).map((site) => build(site, top));
  };

  const trees = input.roots.map((node): ProjectionStructureTreeV1 => {
    const read = reads.node(node);
    if (read.phase === "failed") return { node, phase: "failed", message: read.message };
    const held = reads.sites(node);
    if (held === undefined) return { node, phase: "loading" };
    const own = reads.ownOf(node);
    const ownKey = own === undefined ? undefined : projectionDeclarationKeyV1(own);
    const keys = [...held.groups.keys()];
    const ordered = ownKey === undefined ? keys : [ownKey, ...keys.filter((key) => key !== ownKey)];
    const groups = ordered.map((key): ProjectionStructureGroupV1 => {
      const group = held.groups.get(key);
      const container: AuthoredSiteContainer = group?.container ?? {
        kind: "declaration",
        declaration: own!,
      };
      const onChain = new Set([key, ...(ownKey === undefined ? [] : [ownKey])]);
      return {
        container,
        own: key === ownKey,
        label:
          key === ownKey
            ? (reads.index.rows.get(node)?.name ?? containerLabel(container))
            : containerLabel(container),
        rows: rowsOf(node, [], node, group?.sites ?? [], null, onChain),
      };
    });
    return { node, phase: "ready", groups };
  });
  return { trees, rows, needs: [...reads.needs] };
}

// ---------------------------------------------------------------------------------------------
// Roots
// ---------------------------------------------------------------------------------------------

/**
 * Why the tree's root is the outline's selection rather than the page's mounted roots:
 * - `no-application`: no application runs on the page;
 * - `tracking-off`: the page runs with `execution.runtimeTracking: false`;
 * - `basis-differs`: the graph is not at the served revision, or the page's roots run another release;
 * - `no-root`: no mounted route or entry component maps to a node (a member root), or none is
 *   mounted.
 */
export type ProjectionStructureRootReasonV1 =
  | "no-application"
  | "tracking-off"
  | "basis-differs"
  | "no-root";

/** Why a mounted root was left out of the page's roots: it runs another release, or maps to no node. */
export type ProjectionStructureRootOmittedV1 = Extract<
  ProjectionStructureRootReasonV1,
  "basis-differs" | "no-root"
>;

export type ProjectionStructureRootsV1 =
  /** `omitted`, when present, says why some mounted roots are not among `nodes`. */
  | {
      readonly source: "page";
      readonly nodes: readonly ApplicationNodeIdV1[];
      readonly omitted?: readonly ProjectionStructureRootOmittedV1[];
    }
  /** The outline's selected `decl:` node, or none. */
  | {
      readonly source: "outline";
      readonly nodes: readonly ApplicationNodeIdV1[];
      readonly reason: ProjectionStructureRootReasonV1;
    };

/**
 * The tree's roots (`docs/specs/projection.md#projection-structure-view`): the page's mounted route
 * and entry instances whose basis is the served release, mapped to their `decl:` nodes as a pick
 * maps a container, parents first and once each. A routed page's tree sits beside its entry's. A
 * component `<Dynamic>`, `as=` or `lazy()` mounts (`other`) is none: children passed into it reveal
 * under the root that wrote them, and its own output stops `outside-tree`. Otherwise the outline's
 * selection.
 */
export function projectionStructureRootsV1<N>(
  input: Readonly<{
    index: ProjectionIndex;
    observation: Pick<RuntimeObservationV1<N>, "tracking" | "instances"> | undefined;
    served: ProjectionServedReleaseV1 | null;
    selected: ApplicationNodeIdV1 | null;
  }>,
): ProjectionStructureRootsV1 {
  const { index, observation, selected } = input;
  const outline = (reason: ProjectionStructureRootReasonV1): ProjectionStructureRootsV1 => ({
    source: "outline",
    nodes:
      selected !== null && selected.startsWith("decl:") && index.rows.has(selected)
        ? [selected]
        : [],
    reason,
  });
  if (observation === undefined) return outline("no-application");
  if (!observation.tracking) return outline("tracking-off");
  const release = projectionAgreedReleaseV1(index.graph, input.served);
  if (release === undefined) return outline("basis-differs");
  const reads = projectionStructureReadsV1(index, () => undefined);
  const nodes = new Set<ApplicationNodeIdV1>();
  const omitted = new Set<ProjectionStructureRootOmittedV1>();
  for (const instance of observation.instances()) {
    if (instance.mount !== "route" && instance.mount !== "entry") continue;
    const { basis, declaration } = instance.component;
    if (basis.kind !== "project" || !currentProjectObservationBasisV1(basis, release)) {
      omitted.add("basis-differs");
      continue;
    }
    const node = reads.nodeOf(declaration);
    const row = node === undefined ? undefined : index.rows.get(node);
    if (row !== undefined && COMPONENT_KINDS.has(row.kind)) nodes.add(row.id);
    else omitted.add("no-root");
  }
  if (nodes.size === 0) return outline(omitted.has("basis-differs") ? "basis-differs" : "no-root");
  return omitted.size === 0
    ? { source: "page", nodes: [...nodes] }
    : { source: "page", nodes: [...nodes], omitted: [...omitted] };
}

export const PROJECTION_STRUCTURE_ROOT_REASON_TEXT: Readonly<
  Record<ProjectionStructureRootReasonV1, string>
> = Object.freeze({
  "no-application":
    "No application runs on this page, so the structure shows the node selected in the outline.",
  "tracking-off":
    "The application runs without runtime tracking (execution.runtimeTracking is off), so the structure shows the node selected in the outline.",
  "basis-differs":
    "The page runs another revision than the one shown here, so the structure shows the node selected in the outline.",
  "no-root":
    "No component mounted on the page is a node of the projection, so the structure shows the node selected in the outline.",
});

/** What the view says beside the page's roots when some mounted roots are left out. */
export const PROJECTION_STRUCTURE_ROOT_OMITTED_TEXT: Readonly<
  Record<ProjectionStructureRootOmittedV1, string>
> = Object.freeze({
  "basis-differs":
    "Some components mounted on the page run another revision than the one shown here and are not shown.",
  "no-root": "Some components mounted on the page are no node of the projection and are not shown.",
});

export const PROJECTION_STRUCTURE_STOP_TEXT: Readonly<Record<ProjectionStructureStopV1, string>> =
  Object.freeze({
    recursive: "Recursive: this component is already expanded above.",
    package: "A package component: its elements are not project source.",
    "not-component": "Its value is not a component declaration the projection reads.",
    dynamic: "Dynamic: the component is known only when the page runs.",
  });
