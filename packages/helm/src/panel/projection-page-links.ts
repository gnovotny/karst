/**
 * Page links of the Projection tab: the path a route node navigates to, where a node renders on the
 * current page, and the node a picked element belongs to. Pure: the page observation and the served
 * release are inputs, so the decisions run on fakes. Drawing and picking belong to the tab.
 *
 * Bases. The graph is read at an accepted revision; the page names the release it runs. History
 * status pairs the two for the served promotion record (`served`). A highlight or a pick by
 * declaration name is exact only when the graph's revision is the served one and the page's basis
 * is the served release (`currentProjectObservationBasisV1`: `versionId` plus the client image, or
 * a server row's promotion cursor); otherwise a renamed or moved declaration could outline or
 * select the wrong thing, so both refuse with `basis-differs`. `versionId` alone is not enough: a
 * client or server-only edit can keep it while the page still runs the predecessor's code.
 *
 * Only types come from the projection contract (as `projection-model.ts`): its runtime holds the
 * request owners, which the browser does not need.
 */
import {
  APPLICATION_NAVIGATE_EVENT,
  authoredSiteRefKey,
  currentProjectObservationBasisV1,
  observationBasisKeyV1,
  type MountedInstanceV1,
  type ObservationProjectReleaseV1,
  type ObservationResolutionV1,
  type RuntimeObservationV1,
  type SourceOccurrenceV1,
} from "@karst/atlas";
import type {
  ApplicationGraphV1,
  ApplicationNodeIdV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { BrowserHistoryStatusV1 } from "@karst/authoring-surface/project-history-browser";
import type { SourceTargetBasisV1 } from "@karst/authoring-surface/source-target-contract";

/** What the tab reads of the page observation (`installedPageObservation()`). */
export type ProjectionPageObservationV1<N> = Pick<
  RuntimeObservationV1<N>,
  "tracking" | "instances" | "matches"
>;

/** The release the service serves, as history status gives it (`BrowserHistoryStatusV1.served`). */
export type ProjectionServedReleaseV1 = Pick<
  NonNullable<BrowserHistoryStatusV1["served"]>,
  "selector" | "versionId" | "clientImageId" | "promotionCursor"
>;

/** Node kinds whose declaration is a component that can mount. */
const COMPONENT_KINDS: ReadonlySet<ApplicationRowV1["kind"]> = new Set([
  "screen",
  "shell",
  "component",
]);

/**
 * The path a route node navigates to: its full path, for a page route without parameters. Layouts
 * (`route:<path>~layout…`) and routes with a `:param`, optional or catch-all segment have none: the
 * projection holds no values for them.
 */
export function projectionRoutePathV1(row: ApplicationRowV1): string | undefined {
  if (row.kind !== "route") return undefined;
  const escaped = row.id.slice("route:".length);
  // An escaped full path holds no `~`, so one starts the layout suffix.
  if (escaped.includes("~")) return undefined;
  const path = escaped.replace(/%25|%7E/gu, (token) => (token === "%25" ? "%" : "~"));
  return path.split("/").some((segment) => segment.startsWith(":") || segment.startsWith("*"))
    ? undefined
    : path;
}

/**
 * Ask the application's Router to navigate to `path` (a {@link projectionRoutePathV1}) by
 * dispatching `APPLICATION_NAVIGATE_EVENT` on `target`, the page's document. Returns whether a
 * Router took it. `false` means none did: the page runs no project Router (a UI-island Router does
 * not listen) or the path was refused. The tab shows that, never success.
 */
export function requestProjectionNavigationV1(target: EventTarget, path: string): boolean {
  if (!path.startsWith("/"))
    throw new TypeError(`a navigation path starts with "/", not ${JSON.stringify(path)}`);
  const event = new CustomEvent(APPLICATION_NAVIGATE_EVENT, { detail: { path }, cancelable: true });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

/**
 * The served release when the graph was read at the served revision; undefined when nothing is
 * served or the graph is at another revision. A page fact joins the graph only when its basis is
 * current against it (`currentProjectObservationBasisV1`).
 */
export function projectionAgreedReleaseV1(
  graph: ApplicationGraphV1,
  served: ProjectionServedReleaseV1 | null,
): ObservationProjectReleaseV1 | undefined {
  return projectionReleaseOfBasisV1(graph.basis, served);
}

/**
 * The served release when it serves the accepted revision `basis` names (a graph's, an element
 * reply's or a saved write's); undefined when nothing is served or another revision is.
 */
export function projectionReleaseOfBasisV1(
  basis: SourceTargetBasisV1,
  served: ProjectionServedReleaseV1 | null,
): ObservationProjectReleaseV1 | undefined {
  if (served === null || basis.kind !== "project") return undefined;
  const accepted = basis.snapshot.accepted;
  return accepted.acceptedRevisionId === served.selector.acceptedRevisionId &&
    accepted.acceptedRecordId === served.selector.acceptedRecordId
    ? {
        versionId: served.versionId,
        clientImageId: served.clientImageId,
        serverCursor: served.promotionCursor,
      }
    : undefined;
}

/**
 * Why a node has no highlight:
 * - `not-component`: not a component declaration, nor an assembly with one among its parts;
 * - `tracking-off`: the page runs with `execution.runtimeTracking: false`;
 * - `basis-differs`: the graph is not at the served revision, or the page runs another release;
 * - `not-mounted`: no instance of it is on the page;
 * - `no-use`: its instances are mounted without a JSX use of their own to outline (`mount`
 *   `route`, `entry`, or `other`: by `<Dynamic>`, `as=` or `lazy()`);
 * - `shared-use`: every use that mounts it also mounts another component (`<props.icon />`,
 *   `const C = cond ? A : B`), and a use's renderings cannot be told apart;
 * - `no-output`: its uses render no nodes.
 */
type ProjectionHighlightUnavailableV1 =
  | "not-component"
  | "tracking-off"
  | "basis-differs"
  | "not-mounted"
  | "no-use"
  | "shared-use"
  | "no-output";

/** A highlight: each rendering's root nodes, or why there is none. */
export type ProjectionHighlightV1<N> =
  | { readonly kind: "roots"; readonly renderings: readonly (readonly N[])[] }
  | { readonly kind: "unavailable"; readonly reason: ProjectionHighlightUnavailableV1 };

const unavailable = (reason: ProjectionHighlightUnavailableV1): ProjectionHighlightV1<never> => ({
  kind: "unavailable",
  reason,
});

/** Where `node` renders on the page. An assembly highlights its parts' components. */
export function projectionHighlightV1<N>(
  input: Readonly<{
    graph: ApplicationGraphV1;
    node: ApplicationNodeIdV1;
    observation: ProjectionPageObservationV1<N>;
    served: ProjectionServedReleaseV1 | null;
  }>,
): ProjectionHighlightV1<N> {
  const { graph, node, observation } = input;
  const rows = new Map(graph.rows.map((row) => [row.id, row]));
  const row = rows.get(node);
  if (row === undefined) throw new TypeError(`projection node ${node} is not in the graph`);
  const parts =
    row.kind === "assembly"
      ? graph.edges.flatMap((edge) =>
          edge.kind === "contains" && edge.from === node ? [rows.get(edge.to)] : [],
        )
      : [row];
  // Step 1: `decl:<stem>#<name>` names its module through `graph.modules`. Stems hold no `#`.
  const declarations = new Set(
    parts.flatMap((part) => {
      if (part === undefined || !COMPONENT_KINDS.has(part.kind)) return [];
      const rest = part.id.slice("decl:".length);
      const hash = rest.indexOf("#");
      const modulePath = graph.modules[rest.slice(0, hash)];
      if (modulePath === undefined)
        throw new TypeError(`projection node ${part.id} names no module of the graph`);
      return [`${modulePath}#${rest.slice(hash + 1)}`];
    }),
  );
  if (declarations.size === 0) return unavailable("not-component");
  if (!observation.tracking) return unavailable("tracking-off");
  const release = projectionAgreedReleaseV1(graph, input.served);
  if (release === undefined) return unavailable("basis-differs");
  // Step 2: the instances running one of the declarations. A component-scoped declaration keys apart.
  const declarationKey = ({ component: { declaration } }: MountedInstanceV1): string =>
    declaration.scope === "module"
      ? `${declaration.modulePath}#${declaration.localName}`
      : `${declaration.modulePath}#${declaration.componentName}.${declaration.localName}`;
  const useKey = (use: SourceOccurrenceV1): string =>
    `${use.kind}\0${observationBasisKeyV1(use.basis)}\0${authoredSiteRefKey(use.site)}`;
  const instances = observation.instances();
  // What each use site mounts: `matches` returns every rendering of a site, whichever component it ran.
  // Only a `use` instance's first link is its own: any other mount's path starts at the use whose
  // output mounted it (a layout, `<Router>`, `<Dynamic>`).
  const mountedThrough = new Map<string, Set<string>>();
  for (const instance of instances) {
    const use = instance.mount === "use" ? instance.uses.links[0] : undefined;
    if (use === undefined) continue;
    const key = useKey(use);
    mountedThrough.set(key, (mountedThrough.get(key) ?? new Set()).add(declarationKey(instance)));
  }
  const mounted = instances.filter((instance) => declarations.has(declarationKey(instance)));
  if (mounted.length === 0) return unavailable("not-mounted");
  const current = mounted.filter(
    ({ component: { basis } }) =>
      basis.kind === "project" && currentProjectObservationBasisV1(basis, release),
  );
  if (current.length === 0) return unavailable("basis-differs");
  // Step 3: each instance's own use, once per use site, and only a site that mounts nothing else.
  const uses = new Map<string, SourceOccurrenceV1>();
  for (const instance of current) {
    const use = instance.mount === "use" ? instance.uses.links[0] : undefined;
    if (use !== undefined) uses.set(useKey(use), use);
  }
  if (uses.size === 0) return unavailable("no-use");
  for (const key of uses.keys()) {
    if ([...mountedThrough.get(key)!].some((declaration) => !declarations.has(declaration)))
      uses.delete(key);
  }
  if (uses.size === 0) return unavailable("shared-use");
  const renderings = [...uses.values()]
    .flatMap((use) => observation.matches(use).map((match) => match.roots))
    .filter((roots) => roots.length > 0);
  return renderings.length === 0 ? unavailable("no-output") : { kind: "roots", renderings };
}

/**
 * Why a picked element selects no node:
 * - `unavailable`: the observation cannot resolve it (tracking off, unregistered, provisional, …);
 * - `program`: it belongs to a program, which the projection does not hold;
 * - `basis-differs`: as for a highlight;
 * - `module-scope`: JSX outside every component;
 * - `no-node`: its declaration is no graph node (a template instance member is folded into its root).
 */
type ProjectionPickUnavailableV1 =
  | "unavailable"
  | "program"
  | "basis-differs"
  | "module-scope"
  | "no-node";

export type ProjectionPickV1 =
  | { readonly kind: "node"; readonly node: ApplicationNodeIdV1 }
  | { readonly kind: "none"; readonly reason: ProjectionPickUnavailableV1 };

/**
 * The node a picked element belongs to: the declaration holding its occurrence,
 * `decl:<stem>#<name>`, where `name` is the module-level declaration (a component-scoped container
 * names its component). Package output resolves to its authored use, so a package component's
 * element selects the declaration that uses it.
 */
export function projectionPickNodeV1(
  input: Readonly<{
    graph: ApplicationGraphV1;
    served: ProjectionServedReleaseV1 | null;
    resolution: ObservationResolutionV1;
  }>,
): ProjectionPickV1 {
  const { graph, resolution } = input;
  if (resolution.kind === "unavailable") return { kind: "none", reason: "unavailable" };
  const { basis, site } = resolution.occurrence;
  if (basis.kind !== "project") return { kind: "none", reason: "program" };
  if (!currentProjectObservationBasisV1(basis, projectionAgreedReleaseV1(graph, input.served)))
    return { kind: "none", reason: "basis-differs" };
  if (site.container.kind === "module") return { kind: "none", reason: "module-scope" };
  const declaration = site.container.declaration;
  const stem = Object.entries(graph.modules).find(
    ([, path]) => path === declaration.modulePath,
  )?.[0];
  const node =
    `decl:${stem}#${declaration.scope === "module" ? declaration.localName : declaration.componentName}` as const;
  return stem !== undefined && graph.rows.some((row) => row.id === node)
    ? { kind: "node", node }
    : { kind: "none", reason: "no-node" };
}

/**
 * Why select mode (the Pick button) cannot run: no application runs on the page, or it runs without
 * runtime tracking, where no picked element resolves to source. While either holds, Pick is
 * disabled with the reason and a running select mode stops, so no page click is intercepted.
 */
export type ProjectionSelectModeUnavailableV1 = "no-application" | "tracking-off";

/** Whether select mode can run against the page's observation (undefined while no application runs). */
export function projectionSelectModeV1(
  observation: Pick<ProjectionPageObservationV1<unknown>, "tracking"> | undefined,
):
  | { readonly kind: "available" }
  | { readonly kind: "unavailable"; readonly reason: ProjectionSelectModeUnavailableV1 } {
  if (observation === undefined) return { kind: "unavailable", reason: "no-application" };
  if (!observation.tracking) return { kind: "unavailable", reason: "tracking-off" };
  return { kind: "available" };
}

/** The Pick button's tooltip and notice when select mode cannot run. */
export const PROJECTION_SELECT_MODE_REASON_TEXT: Readonly<
  Record<ProjectionSelectModeUnavailableV1, string>
> = Object.freeze({
  "no-application": "No application runs on this page.",
  "tracking-off":
    "The application runs without runtime tracking (execution.runtimeTracking is off), so a page element resolves to no source element.",
});

/** Why the tab offers no highlight: {@link ProjectionHighlightUnavailableV1}, or no application runs on the page. */
export type ProjectionPageHighlightReasonV1 = ProjectionHighlightUnavailableV1 | "no-application";

/** {@link projectionHighlightV1} against the page's observation, which is undefined while no application runs. */
export function projectionPageHighlightV1<N>(
  input: Readonly<{
    graph: ApplicationGraphV1;
    node: ApplicationNodeIdV1;
    observation: ProjectionPageObservationV1<N> | undefined;
    served: ProjectionServedReleaseV1 | null;
  }>,
): ProjectionHighlightV1<N> | { readonly kind: "unavailable"; readonly reason: "no-application" } {
  const { observation } = input;
  return observation === undefined
    ? { kind: "unavailable", reason: "no-application" }
    : projectionHighlightV1({ ...input, observation });
}

const BASIS_DIFFERS = "The page runs another revision than the one shown here";

/** The highlight button's tooltip when it is disabled. */
export const PROJECTION_HIGHLIGHT_REASON_TEXT: Readonly<
  Record<ProjectionPageHighlightReasonV1, string>
> = Object.freeze({
  "no-application": "No application runs on this page.",
  "not-component": "Only components, screens, shells and assemblies render on the page.",
  "tracking-off":
    "The application runs without runtime tracking (execution.runtimeTracking is off), so where components render is not known.",
  "basis-differs": `${BASIS_DIFFERS}, so where it renders is not known.`,
  "not-mounted": "It is not on the current page.",
  "no-use":
    "It is mounted without a use of its own (as a route, the entry, or by Dynamic, as= or lazy), so no element outlines it.",
  "shared-use":
    "Every place that renders it can also render another component, so its output cannot be told apart.",
  "no-output": "It renders nothing on the page now.",
});

/** What the tab says when {@link requestProjectionNavigationV1} returned false. */
export const projectionNavigationFailedText = (path: string): string =>
  `No Router took ${path}: the page runs no project Router, or its Router refused the path.`;
