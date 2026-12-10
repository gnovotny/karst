import { describe, expect, it } from "vitest";
import {
  APPLICATION_NAVIGATE_EVENT,
  type InstanceMountV1,
  type MountedInstanceV1,
  type ObservationBasisV1,
  type ObservationResolutionV1,
  type RenderedInstanceV1,
  type SourceOccurrenceV1,
} from "@karst/atlas";
import type {
  ApplicationGraphV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import {
  projectionHighlightV1,
  projectionPageHighlightV1,
  projectionPickNodeV1,
  projectionRoutePathV1,
  projectionSelectModeV1,
  requestProjectionNavigationV1,
  type ProjectionPageObservationV1,
  type ProjectionServedReleaseV1,
} from "../src/panel/projection-page-links";

const SELECTOR = { acceptedRevisionId: "rev-2", acceptedRecordId: "rec-2" };
const SERVED: ProjectionServedReleaseV1 = {
  selector: SELECTOR as ProjectionServedReleaseV1["selector"],
  versionId: "b3:v2",
  clientImageId: "b3:img",
  promotionCursor: { epoch: "e1", seq: 4 },
};
const PAGE: ObservationBasisV1 = { kind: "project", versionId: "b3:v2", clientImageId: "b3:img" };
/** A server row rendered for the served record. */
const SERVER: ObservationBasisV1 = {
  kind: "project",
  versionId: "b3:v2",
  serverCursor: { epoch: "e1", seq: 4 },
};
/** The served `versionId` with the predecessor's client image (a client edit outside the carrier module). */
const STALE_IMAGE: ObservationBasisV1 = {
  kind: "project",
  versionId: "b3:v2",
  clientImageId: "b3:img-old",
};
/** The served `versionId` rendered by the predecessor record's server code (a server-only edit). */
const STALE_SERVER: ObservationBasisV1 = {
  kind: "project",
  versionId: "b3:v2",
  serverCursor: { epoch: "e1", seq: 3 },
};

const row = (id: string, kind: ApplicationRowV1["kind"], name = id): ApplicationRowV1 =>
  ({ id, kind, name }) as ApplicationRowV1;
const GRAPH = {
  basis: {
    kind: "project",
    snapshot: { revision: 3, accepted: SELECTOR, head: {}, derivationContextId: "ctx" },
  },
  rows: [
    row("decl:cards#Card", "component"),
    row("decl:pages#Home", "screen"),
    row("decl:pages#loadHome", "data-operation"),
    row("decl:/lib/badge#Badge", "component"),
    row("a:dash", "assembly"),
    row("area:sales", "area"),
    row("route:/", "route", "/"),
    row("route:/customers/:id", "route", "/customers/:id"),
    row("route:/docs/*rest", "route", "/docs/*rest"),
    row("route:/customers~layout", "route", "/customers"),
    row("route:/100%25", "route", "/100%"),
  ],
  edges: [
    { kind: "contains", from: "a:dash", to: "decl:cards#Card" },
    { kind: "contains", from: "a:dash", to: "decl:/lib/badge#Badge" },
    { kind: "contains", from: "a:dash", to: "decl:pages#loadHome" },
  ],
  modules: { cards: "src/cards.tsx", pages: "src/pages.tsx", "/lib/badge": "lib/badge.tsx" },
} as unknown as ApplicationGraphV1;

const site = (modulePath: string, localName: string, siteId: string) => ({
  container: {
    kind: "declaration" as const,
    declaration: { scope: "module" as const, modulePath, localName },
  },
  siteId,
});
const use = (siteId: string, basis: ObservationBasisV1 = PAGE): SourceOccurrenceV1 => ({
  kind: "component-use",
  basis,
  site: site("src/pages.tsx", "Home", siteId),
});
const instance = (
  modulePath: string,
  localName: string,
  links: readonly SourceOccurrenceV1[],
  basis: ObservationBasisV1 = PAGE,
  mount: InstanceMountV1 = links.length > 0 ? "use" : "entry",
): MountedInstanceV1 => ({
  instance: {} as RenderedInstanceV1,
  parent: null,
  component: { basis, declaration: { scope: "module", modulePath, localName } },
  uses: { links, end: null },
  mount,
});

/** A page whose use sites render the given roots; `matches` answers by site id. */
function page(
  instances: readonly MountedInstanceV1[],
  roots: Readonly<Record<string, readonly (readonly string[])[]>> = {},
  tracking = true,
): ProjectionPageObservationV1<string> & { readonly asked: string[] } {
  const asked: string[] = [];
  return {
    tracking,
    asked,
    instances: () => instances,
    matches: (occurrence) => {
      asked.push(occurrence.site.siteId);
      return (roots[occurrence.site.siteId] ?? []).map((nodes) => ({
        instance: null,
        roots: nodes,
      }));
    },
  };
}
const highlight = (
  node: string,
  observation: ProjectionPageObservationV1<string>,
  served: ProjectionServedReleaseV1 | null = SERVED,
) => projectionHighlightV1({ graph: GRAPH, node: node as never, observation, served });

describe("route links", () => {
  it("navigates page routes without parameters to their full path", () => {
    const paths = GRAPH.rows.map((entry) => [entry.id, projectionRoutePathV1(entry)]);
    expect(paths.filter(([, path]) => path !== undefined)).toEqual([
      ["route:/", "/"],
      ["route:/100%25", "/100%"],
    ]);
  });

  it("dispatches a cancelable navigate event and reports whether a Router took it", () => {
    const target = new EventTarget();
    expect(requestProjectionNavigationV1(target, "/customers")).toBe(false);
    const seen: unknown[] = [];
    target.addEventListener(APPLICATION_NAVIGATE_EVENT, (event) => {
      seen.push((event as CustomEvent).detail);
      event.preventDefault();
    });
    expect(requestProjectionNavigationV1(target, "/customers")).toBe(true);
    expect(seen).toEqual([{ path: "/customers" }]);
    expect(() => requestProjectionNavigationV1(target, "https://elsewhere.example/")).toThrow(
      TypeError,
    );
  });
});

describe("highlight on the page", () => {
  it("outlines each use of a mounted component once, by its own use link", () => {
    const observation = page(
      [
        instance("src/cards.tsx", "Card", [use("s1"), use("s9")]),
        instance("src/cards.tsx", "Card", [use("s1")]),
        instance("src/cards.tsx", "Card", [use("s2")]),
        instance("src/pages.tsx", "Other", [use("s3")]),
      ],
      { s1: [["a", "b"], ["c"]], s2: [["d"]], s3: [["x"]] },
    );
    expect(highlight("decl:cards#Card", observation)).toEqual({
      kind: "roots",
      renderings: [["a", "b"], ["c"], ["d"]],
    });
    expect(observation.asked).toEqual(["s1", "s2"]);
  });

  it("highlights an assembly's component parts across modules", () => {
    const observation = page(
      [
        instance("src/cards.tsx", "Card", [use("s1")]),
        instance("lib/badge.tsx", "Badge", [use("s2")]),
      ],
      { s1: [["card"]], s2: [["badge"]] },
    );
    expect(highlight("a:dash", observation)).toEqual({
      kind: "roots",
      renderings: [["card"], ["badge"]],
    });
  });

  it("refuses with the reason the button shows", () => {
    const card = instance("src/cards.tsx", "Card", [use("s1")]);
    const mounted = page([card], { s1: [["a"]] });
    expect(highlight("route:/", mounted)).toEqual({ kind: "unavailable", reason: "not-component" });
    expect(highlight("area:sales", mounted)).toEqual({
      kind: "unavailable",
      reason: "not-component",
    });
    expect(highlight("decl:pages#loadHome", mounted)).toEqual({
      kind: "unavailable",
      reason: "not-component",
    });
    expect(highlight("decl:cards#Card", page([card], { s1: [["a"]] }, false))).toEqual({
      kind: "unavailable",
      reason: "tracking-off",
    });
    // The graph is not at the served revision, nothing is served, or the page runs another release.
    expect(
      highlight("decl:cards#Card", mounted, {
        ...SERVED,
        selector: { ...SERVED.selector, acceptedRecordId: "rec-3" } as never,
      }),
    ).toEqual({ kind: "unavailable", reason: "basis-differs" });
    expect(highlight("decl:cards#Card", mounted, null)).toEqual({
      kind: "unavailable",
      reason: "basis-differs",
    });
    const older: ObservationBasisV1 = {
      kind: "project",
      versionId: "b3:v1",
      clientImageId: "b3:img",
    };
    expect(
      highlight(
        "decl:cards#Card",
        page([instance("src/cards.tsx", "Card", [use("s1", older)], older)], { s1: [["a"]] }),
      ),
    ).toEqual({ kind: "unavailable", reason: "basis-differs" });
    // The served release, but the page has not installed it yet: same versionId, older client image or server cursor.
    for (const lagging of [STALE_IMAGE, STALE_SERVER]) {
      expect(
        highlight(
          "decl:cards#Card",
          page([instance("src/cards.tsx", "Card", [use("s1", lagging)], lagging)], { s1: [["a"]] }),
        ),
      ).toEqual({ kind: "unavailable", reason: "basis-differs" });
    }
    expect(
      highlight(
        "decl:cards#Card",
        page([instance("src/cards.tsx", "Card", [use("s1", SERVER)], SERVER)], { s1: [["a"]] }),
      ),
    ).toEqual({ kind: "roots", renderings: [["a"]] });
    expect(highlight("decl:pages#Home", mounted)).toEqual({
      kind: "unavailable",
      reason: "not-mounted",
    });
    // A route or entry component mounts without a JSX use.
    expect(highlight("decl:pages#Home", page([instance("src/pages.tsx", "Home", [])]))).toEqual({
      kind: "unavailable",
      reason: "no-use",
    });
    // A router renders Home as the children of a Card layout written at s1: Home's path starts at
    // that use, which is not Home's own and mounts only the Card.
    const routed = page([card, instance("src/pages.tsx", "Home", [use("s1")], PAGE, "route")], {
      s1: [["layout"]],
    });
    expect(highlight("decl:pages#Home", routed)).toEqual({ kind: "unavailable", reason: "no-use" });
    expect(highlight("decl:cards#Card", routed)).toEqual({
      kind: "roots",
      renderings: [["layout"]],
    });
    // `<Dynamic s2 component={Home}>` mounts Home without a use of its own; s2's output is the
    // package's, not Home's.
    const dynamic = page([instance("src/pages.tsx", "Home", [use("s2")], PAGE, "other")], {
      s2: [["dynamic"]],
    });
    expect(highlight("decl:pages#Home", dynamic)).toEqual({
      kind: "unavailable",
      reason: "no-use",
    });
    expect(highlight("decl:cards#Card", page([card]))).toEqual({
      kind: "unavailable",
      reason: "no-output",
    });
  });

  it("skips a use site that also mounted another component, whose renderings it cannot tell apart", () => {
    // `<C />` at s1 (`const C = wide ? Card : Badge`) rendered a Card and a Badge; s2 only a Card.
    const observation = page(
      [
        instance("src/cards.tsx", "Card", [use("s1")]),
        instance("lib/badge.tsx", "Badge", [use("s1")]),
        instance("src/cards.tsx", "Card", [use("s2")]),
      ],
      { s1: [["card"], ["badge"]], s2: [["only-card"]] },
    );
    expect(highlight("decl:cards#Card", observation)).toEqual({
      kind: "roots",
      renderings: [["only-card"]],
    });
    expect(observation.asked).toEqual(["s2"]);
    expect(highlight("decl:/lib/badge#Badge", observation)).toEqual({
      kind: "unavailable",
      reason: "shared-use",
    });
    // An assembly holding both components keeps the shared site.
    expect(highlight("a:dash", observation)).toEqual({
      kind: "roots",
      renderings: [["card"], ["badge"], ["only-card"]],
    });
  });

  it("does not take a component-scoped declaration of the same name for the component", () => {
    const scoped: MountedInstanceV1 = {
      ...instance("src/cards.tsx", "Card", [use("s1")]),
      component: {
        basis: PAGE,
        declaration: {
          scope: "component",
          modulePath: "src/cards.tsx",
          componentName: "List",
          localName: "Card",
        },
      },
    };
    expect(highlight("decl:cards#Card", page([scoped], { s1: [["a"]] }))).toEqual({
      kind: "unavailable",
      reason: "not-mounted",
    });
  });
});

describe("highlight against the page's observation", () => {
  it("says no application runs while the page has no observation, and otherwise decides as projectionHighlightV1", () => {
    expect(
      projectionPageHighlightV1({
        graph: GRAPH,
        node: "decl:cards#Card" as never,
        observation: undefined,
        served: SERVED,
      }),
    ).toEqual({ kind: "unavailable", reason: "no-application" });
    const observation = page([instance("src/cards.tsx", "Card", [use("s1")])], { s1: [["card"]] });
    expect(
      projectionPageHighlightV1({
        graph: GRAPH,
        node: "decl:cards#Card" as never,
        observation,
        served: SERVED,
      }),
    ).toEqual(highlight("decl:cards#Card", observation));
  });
});

describe("pick from the page", () => {
  const exact = (occurrence: SourceOccurrenceV1): ObservationResolutionV1 => ({
    kind: "exact",
    occurrence,
    instance: null,
    uses: { links: [], end: null },
  });
  const pick = (
    resolution: ObservationResolutionV1,
    served: ProjectionServedReleaseV1 | null = SERVED,
  ) => projectionPickNodeV1({ graph: GRAPH, served, resolution });
  const intrinsic = (
    container: SourceOccurrenceV1["site"]["container"],
    basis: ObservationBasisV1 = PAGE,
  ): SourceOccurrenceV1 => ({ kind: "intrinsic", basis, site: { container, siteId: "s1" } });

  it("selects the declaration that holds the picked occurrence", () => {
    expect(pick(exact(intrinsic(site("src/cards.tsx", "Card", "s1").container)))).toEqual({
      kind: "node",
      node: "decl:cards#Card",
    });
    expect(pick(exact(intrinsic(site("lib/badge.tsx", "Badge", "s1").container)))).toEqual({
      kind: "node",
      node: "decl:/lib/badge#Badge",
    });
    // A component-scoped container names its component.
    expect(
      pick(
        exact(
          intrinsic({
            kind: "declaration",
            declaration: {
              scope: "component",
              modulePath: "src/pages.tsx",
              componentName: "Home",
              localName: "row",
            },
          }),
        ),
      ),
    ).toEqual({ kind: "node", node: "decl:pages#Home" });
  });

  it("says why a pick has no node", () => {
    expect(pick({ kind: "unavailable", reason: "unregistered-node" })).toEqual({
      kind: "none",
      reason: "unavailable",
    });
    expect(
      pick(
        exact(
          intrinsic(site("src/cards.tsx", "Card", "s1").container, {
            kind: "program-mount",
            activationId: "act",
            programRevisionId: "mpr1_b3:r",
            siteRosterId: "b3:s",
          }),
        ),
      ),
    ).toEqual({ kind: "none", reason: "program" });
    expect(
      pick(
        exact(
          intrinsic(site("src/cards.tsx", "Card", "s1").container, {
            kind: "project",
            versionId: "b3:v1",
            clientImageId: "b3:img",
          }),
        ),
      ),
    ).toEqual({ kind: "none", reason: "basis-differs" });
    expect(pick(exact(intrinsic(site("src/cards.tsx", "Card", "s1").container)), null)).toEqual({
      kind: "none",
      reason: "basis-differs",
    });
    for (const lagging of [STALE_IMAGE, STALE_SERVER]) {
      expect(
        pick(exact(intrinsic(site("src/cards.tsx", "Card", "s1").container, lagging))),
      ).toEqual({ kind: "none", reason: "basis-differs" });
    }
    expect(pick(exact(intrinsic(site("src/cards.tsx", "Card", "s1").container, SERVER)))).toEqual({
      kind: "node",
      node: "decl:cards#Card",
    });
    expect(pick(exact(intrinsic({ kind: "module", modulePath: "src/cards.tsx" })))).toEqual({
      kind: "none",
      reason: "module-scope",
    });
    expect(pick(exact(intrinsic(site("src/cards.tsx", "cardMember", "s1").container)))).toEqual({
      kind: "none",
      reason: "no-node",
    });
    expect(pick(exact(intrinsic(site("src/unknown.tsx", "Card", "s1").container)))).toEqual({
      kind: "none",
      reason: "no-node",
    });
  });
});

describe("select mode against the page's observation", () => {
  it("runs only where a picked element can resolve: an application with tracking on", () => {
    expect(projectionSelectModeV1({ tracking: true })).toEqual({ kind: "available" });
    // Tracking off: every resolve answers tracking-off, so Pick takes no page click.
    expect(projectionSelectModeV1({ tracking: false })).toEqual({
      kind: "unavailable",
      reason: "tracking-off",
    });
    expect(projectionSelectModeV1(undefined)).toEqual({
      kind: "unavailable",
      reason: "no-application",
    });
  });
});
