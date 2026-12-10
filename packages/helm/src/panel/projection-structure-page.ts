/**
 * The Structure view's join with the page: for each tree row, the renderings the page observation
 * reports for its site, counted per use, and the outline of control-flow and fragment rows. Pure:
 * the observation, the served release and DOM containment are inputs, so the decisions run on
 * fakes. Recompute it on every observation batch (D9); the counts are observations, never a proof
 * of how often source renders.
 *
 * Problem: `Card` renders a `<Button>`; `CustomersPage` uses `Card` once inside a 20-item `For` and
 * once in its sidebar. `matches` on the `Button` site returns all 21 renderings, whichever use
 * placed them. Under the `For`'s `Card` expansion the row must say 20 (D8): a match counts for a
 * row only when the instance it renders in descends, through the instance ancestry
 * (`instances()`: `parent`, and `uses.links[0]` when `mount` is `use`), from the chain's uses in
 * order. Wrapper instances between them are passed over.
 *
 * - **Bases.** The tree reads the accepted head; the page runs the served release. A row joins only
 *   when the graph is at the served revision; each fact then joins only when its basis is current
 *   against the served release (`currentProjectObservationBasisV1`), judged per project basis in
 *   `bases()` since one page holds a client basis and server cursor bases side by side. The
 *   instances' bases join them: a hydrated island's use stays at the server render that placed it
 *   after a region delivery replaced that render's rows, and must read `basis-differs`, not
 *   "none observed".
 * - **Unplaced.** A match with no instance, or under a use the runtime has no instance for (a
 *   component-scoped component), cannot be placed on the chain and is counted apart, never as the
 *   use's own.
 * - **Regions.** Control-flow and fragment rows are never occurrences: their outline is the union
 *   of their descendant rows' roots with nested roots removed, and they have no count.
 */
import {
  authoredSiteRefKey,
  currentProjectObservationBasisV1,
  observationBasisKeyV1,
  type MountedInstanceV1,
  type ObservationBasisV1,
  type ObservationProjectReleaseV1,
  type ProjectObservationBasisV1,
  type RenderedInstanceV1,
  type RenderedMatchV1,
  type RuntimeObservationV1,
  type SourceOccurrenceKindV1,
} from "@karst/atlas";
import type { ApplicationGraphV1 } from "@karst/authoring-surface/application-projection-contract";
import { projectionAgreedReleaseV1, type ProjectionServedReleaseV1 } from "./projection-page-links";
import {
  projectionDeclarationKeyV1,
  type ProjectionStructureRowV1,
  type ProjectionStructureV1,
} from "./projection-structure";

/** What the Structure view reads of the page observation (`installedPageObservation()`). */
export type ProjectionStructureObservationV1<N> = Pick<
  RuntimeObservationV1<N>,
  "tracking" | "bases" | "instances" | "matches" | "resolve"
> & {
  /** What the page knows of the program mount running `basis` (`PageObservationRuntime.programMount`). */
  programMount?(basis: ObservationBasisV1): { readonly programId?: string } | undefined;
};

/** Why no row joins the page: no application runs, tracking is off, or the graph is not at the served release. */
export type ProjectionStructureSourceOnlyV1 = "no-application" | "tracking-off" | "basis-differs";

/** One observation batch's page, as every row's join reads it. */
export type ProjectionStructurePageV1<N> =
  | { readonly kind: "source-only"; readonly reason: ProjectionStructureSourceOnlyV1 }
  | {
      readonly kind: "page";
      readonly observation: ProjectionStructureObservationV1<N>;
      readonly release: ObservationProjectReleaseV1;
      /**
       * The page's project bases (`bases()` and every basis its instances name) that are the
       * served release, and those that are not.
       */
      readonly current: readonly ProjectObservationBasisV1[];
      readonly stale: readonly ProjectObservationBasisV1[];
      readonly instances: ReadonlyMap<RenderedInstanceV1, MountedInstanceV1>;
      /** Each instance's own use (`uses.links[0]` when `mount` is `use`) as `authoredSiteRefKey`. */
      readonly ownUseSite: ReadonlyMap<RenderedInstanceV1, string>;
      readonly contains: (outer: N, inner: N) => boolean;
    };

/**
 * The page for this batch. `contains(outer, inner)` is whether `inner` is a strict descendant of
 * `outer` (`outer !== inner && outer.contains(inner)` on the DOM).
 */
export function projectionStructurePageV1<N>(
  input: Readonly<{
    graph: ApplicationGraphV1;
    served: ProjectionServedReleaseV1 | null;
    observation: ProjectionStructureObservationV1<N> | undefined;
    contains: (outer: N, inner: N) => boolean;
  }>,
): ProjectionStructurePageV1<N> {
  const { observation } = input;
  if (observation === undefined) return { kind: "source-only", reason: "no-application" };
  if (!observation.tracking) return { kind: "source-only", reason: "tracking-off" };
  const release = projectionAgreedReleaseV1(input.graph, input.served);
  if (release === undefined) return { kind: "source-only", reason: "basis-differs" };
  const instances = observation.instances();
  // `bases()` names the bases with live output. A hydrated island continues its server instance's
  // use path, so after a region delivery replaced every row of that server render, the island's
  // use still matches at the old cursor, which only the instances name.
  const project = new Map<string, ProjectObservationBasisV1>();
  const add = (basis: ObservationBasisV1): void => {
    if (basis.kind === "project") project.set(observationBasisKeyV1(basis), basis);
  };
  for (const basis of observation.bases()) add(basis);
  for (const instance of instances) {
    add(instance.component.basis);
    for (const link of instance.uses.links) add(link.basis);
  }
  return {
    kind: "page",
    observation,
    release,
    contains: input.contains,
    current: [...project.values()].filter((basis) =>
      currentProjectObservationBasisV1(basis, release),
    ),
    stale: [...project.values()].filter(
      (basis) => !currentProjectObservationBasisV1(basis, release),
    ),
    instances: new Map(instances.map((instance) => [instance.instance, instance])),
    ownUseSite: new Map(
      instances.flatMap((instance) =>
        instance.mount !== "use" || instance.uses.links[0] === undefined
          ? []
          : [[instance.instance, authoredSiteRefKey(instance.uses.links[0].site)] as const],
      ),
    ),
  };
}

/**
 * What a row's renderings say:
 * - `rendered`: `rendered` placed on the row's chain, `unplaced` that cannot be placed, and whether
 *   the page also renders the site at another revision;
 * - `none-observed`: no current rendering. Not "not rendered": server output without evidence
 *   (cacheable regions, past the evidence bounds) resolves `unregistered-node`;
 * - `basis-differs`: renderings only at another revision than the served one.
 */
export type ProjectionRowCountV1 =
  | {
      readonly kind: "rendered";
      readonly rendered: number;
      readonly unplaced: number;
      readonly otherRevision: boolean;
    }
  | { readonly kind: "none-observed" }
  | { readonly kind: "basis-differs" };

export type ProjectionRowJoinV1<N> =
  | { readonly kind: "source-only"; readonly reason: ProjectionStructureSourceOnlyV1 }
  /** An element or component use: its current renderings on the chain, and those that cannot be placed. */
  | {
      readonly kind: "occurrence";
      readonly count: ProjectionRowCountV1;
      readonly renderings: readonly RenderedMatchV1<N>[];
      readonly unplaced: readonly RenderedMatchV1<N>[];
    }
  /** A control-flow or fragment row: its descendants' roots, nested ones removed. */
  | { readonly kind: "region"; readonly roots: readonly N[] };

/** What a row is joined by. */
export type ProjectionJoinRowV1 = Pick<ProjectionStructureRowV1, "site" | "chain">;

const occurrenceKind = (row: ProjectionJoinRowV1): SourceOccurrenceKindV1 | undefined =>
  row.site.head.kind === "intrinsic"
    ? "intrinsic"
    : row.site.head.kind === "component" || row.site.head.kind === "lexical"
      ? "component-use"
      : undefined;

/**
 * Where a match's instance stands against the chain: `placed` under exactly these uses, `other`
 * under another use, `unplaced` when that cannot be told.
 */
function placement<N>(
  page: Extract<ProjectionStructurePageV1<N>, { kind: "page" }>,
  instance: RenderedInstanceV1 | null,
  chain: ProjectionJoinRowV1["chain"],
): "placed" | "unplaced" | "other" {
  if (chain.length === 0) return "placed";
  if (instance === null) return "unplaced";
  let at = page.instances.get(instance);
  if (at === undefined) return "unplaced";
  let unknown = false;
  // Innermost use first. The nearest instance of each use's definition at or above the last one
  // found rendered the output (a nested `<Card><Card /></Card>` must not count the inner Card's
  // output under the outer use); its own use must be the chain's. Other components between are
  // wrappers the output was passed through.
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const use = chain[index]!;
    // Only module-level declarations mount instances; a component-scoped one's use is not on the ancestry.
    if (use.declaration.scope !== "module") {
      unknown = true;
      continue;
    }
    const wanted = projectionDeclarationKeyV1(use.declaration);
    while (at !== undefined && projectionDeclarationKeyV1(at.component.declaration) !== wanted) {
      at = at.parent === null ? undefined : page.instances.get(at.parent);
    }
    if (at === undefined || page.ownUseSite.get(at.instance) !== use.siteKey) return "other";
    const own = at.uses.links[0]!;
    if (own.basis.kind !== "project" || !currentProjectObservationBasisV1(own.basis, page.release))
      return "unplaced";
    at = at.parent === null ? undefined : page.instances.get(at.parent);
  }
  return unknown ? "unplaced" : "placed";
}

/** An occurrence row's current renderings on its chain; undefined for a control-flow or fragment row. */
export function projectionRowMatchesV1<N>(
  page: Extract<ProjectionStructurePageV1<N>, { kind: "page" }>,
  row: ProjectionJoinRowV1,
):
  | {
      readonly placed: readonly RenderedMatchV1<N>[];
      readonly unplaced: readonly RenderedMatchV1<N>[];
      readonly otherRevision: boolean;
    }
  | undefined {
  const kind = occurrenceKind(row);
  if (kind === undefined) return undefined;
  const site = row.site.address.ref;
  const placed: RenderedMatchV1<N>[] = [];
  const unplaced: RenderedMatchV1<N>[] = [];
  for (const basis of page.current) {
    for (const match of page.observation.matches({ kind, basis, site })) {
      const where = placement(page, match.instance, row.chain);
      if (where === "placed") placed.push(match);
      else if (where === "unplaced") unplaced.push(match);
    }
  }
  // At another revision the site id may name another element: only that some exist is said.
  const otherRevision = page.stale.some(
    (basis) => page.observation.matches({ kind, basis, site }).length > 0,
  );
  return { placed, unplaced, otherRevision };
}

/** Whether a row's output is from another revision (D11): the move planner's `basisDiffers` input. */
export function projectionRowBasisDiffersV1<N>(join: ProjectionRowJoinV1<N> | undefined): boolean {
  return join?.kind === "occurrence"
    ? join.count.kind === "basis-differs"
    : join?.kind === "source-only" && join.reason === "basis-differs";
}

/** Every row's join for this batch, by row key. */
export function joinProjectionStructureV1<N>(
  page: ProjectionStructurePageV1<N>,
  structure: ProjectionStructureV1,
): ReadonlyMap<string, ProjectionRowJoinV1<N>> {
  const out = new Map<string, ProjectionRowJoinV1<N>>();
  if (page.kind === "source-only") {
    const join = { kind: "source-only", reason: page.reason } as const;
    for (const key of structure.rows.keys()) out.set(key, join);
    return out;
  }
  /** Joins `row` and everything below it; returns the roots its subtree renders on the chain. */
  const visit = (row: ProjectionStructureRowV1): readonly N[] => {
    const below = [
      ...row.children,
      ...(row.expansion?.state === "expanded" ? row.expansion.rows : []),
    ].flatMap(visit);
    const matches = projectionRowMatchesV1(page, row);
    if (matches === undefined) {
      const roots = outermost(below, page.contains);
      out.set(row.key, { kind: "region", roots });
      return roots;
    }
    const { placed, unplaced, otherRevision } = matches;
    const count: ProjectionRowCountV1 =
      placed.length + unplaced.length > 0
        ? { kind: "rendered", rendered: placed.length, unplaced: unplaced.length, otherRevision }
        : otherRevision
          ? { kind: "basis-differs" }
          : { kind: "none-observed" };
    out.set(row.key, { kind: "occurrence", count, renderings: placed, unplaced });
    return [...placed.flatMap((match) => match.roots), ...below];
  };
  for (const tree of structure.trees) {
    if (tree.phase === "ready")
      for (const group of tree.groups) for (const row of group.rows) visit(row);
  }
  return out;
}

/** `roots` once each, without any root that lies inside another of them. */
function outermost<N>(
  roots: readonly N[],
  contains: (outer: N, inner: N) => boolean,
): readonly N[] {
  const unique = [...new Set(roots)];
  return unique.filter((root) => !unique.some((other) => other !== root && contains(other, root)));
}

/** A row's count as the tree shows it. */
export function projectionRowCountTextV1(count: ProjectionRowCountV1): string {
  switch (count.kind) {
    case "none-observed":
      return "none observed";
    case "basis-differs":
      return "rendered at another revision";
    case "rendered":
      return `${String(count.rendered)} rendered${count.unplaced > 0 ? `, ${String(count.unplaced)} unplaced` : ""}${count.otherRevision ? ", more at another revision" : ""}`;
  }
}

export const PROJECTION_STRUCTURE_SOURCE_ONLY_TEXT: Readonly<
  Record<ProjectionStructureSourceOnlyV1, string>
> = Object.freeze({
  "no-application": "No application runs on this page: source only.",
  "tracking-off":
    "The application runs without runtime tracking (execution.runtimeTracking is off): source only.",
  "basis-differs": "The page runs another revision than the one shown here: source only.",
});
