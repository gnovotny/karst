/**
 * A small application for the Structure view's tree, join and selection tests, and a fake page
 * observation over string nodes (`main/card1/button`: a node contains the nodes below its path).
 *
 *   Page:    <main> s1 › <h1> s2, <li> s3, <li> s4, <For> s5 › <Card> s6, <Card> s7 (sidebar),
 *            <Wrapper> s8 › <b> s9, <Panel> s10 (package) › <i> s11, <Row> s12 (component-scoped),
 *            <KitRow> s13 (a member of the Kit instance), <props.icon> s14 (lexical)
 *   Page.Row: <tr> s1
 *   Card:    <div> s1 › <button> s2, <Show> s3 › <Badge> s4
 *   Badge:   <span> s1;  Wrapper: <section> s1;  Tree: <ul> s1 › <Tree> s2
 *   Kit:     <div> s1;  KitRow (member, src/kit/row.tsx): <td> s1
 */
import type {
  AuthoredDeclarationRef,
  AuthoredElementHead,
  AuthoredSiteContainer,
  AuthoredSiteRef,
  InstanceMountV1,
  MountedInstanceV1,
  ObservationBasisV1,
  ObservationResolutionV1,
  RenderedInstanceV1,
  SourceOccurrenceV1,
} from "@karst/atlas";
import { authoredSiteRefKey, observationBasisKeyV1 } from "@karst/atlas";
import type {
  ApplicationEdgeV1,
  ApplicationElementSiteV1,
  ApplicationGraphV1,
  ApplicationNodeDetailV1,
  ApplicationNodeIdV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import { indexProjectionGraph } from "../src/panel/projection-model";
import type { ProjectionServedReleaseV1 } from "../src/panel/projection-page-links";
import type { ProjectionStructureObservationV1 } from "../src/panel/projection-structure-page";
import type { ProjectionDetail } from "../src/panel/projection-store";
import { basisOf, selectorOf } from "./projection-fixture";

export const SERVED: ProjectionServedReleaseV1 = {
  selector: selectorOf(1) as ProjectionServedReleaseV1["selector"],
  versionId: "b3:v2",
  clientImageId: "b3:img",
  promotionCursor: { epoch: "e1", seq: 4 },
};
export const PAGE: ObservationBasisV1 = {
  kind: "project",
  versionId: "b3:v2",
  clientImageId: "b3:img",
};
/** A server row rendered for the served record. */
export const SERVER: ObservationBasisV1 = {
  kind: "project",
  versionId: "b3:v2",
  serverCursor: { epoch: "e1", seq: 4 },
};
/** The served `versionId` with the predecessor's client image, and its server code. */
export const STALE_IMAGE: ObservationBasisV1 = {
  kind: "project",
  versionId: "b3:v2",
  clientImageId: "b3:img-old",
};
export const STALE_SERVER: ObservationBasisV1 = {
  kind: "project",
  versionId: "b3:v2",
  serverCursor: { epoch: "e1", seq: 3 },
};

export const declaration = (modulePath: string, localName: string): AuthoredDeclarationRef => ({
  scope: "module",
  modulePath,
  localName,
});
const inDeclaration = (declaration: AuthoredDeclarationRef): AuthoredSiteContainer => ({
  kind: "declaration",
  declaration,
});

export const PAGE_DECL = declaration("src/pages.tsx", "Page");
export const ROW_DECL: AuthoredDeclarationRef = {
  scope: "component",
  modulePath: "src/pages.tsx",
  componentName: "Page",
  localName: "Row",
};
export const CARD_DECL = declaration("src/cards.tsx", "Card");
export const BADGE_DECL = declaration("src/cards.tsx", "Badge");
export const TREE_DECL = declaration("src/cards.tsx", "Tree");
export const WRAPPER_DECL = declaration("src/wrap.tsx", "Wrapper");
const KIT_DECL = declaration("src/kit.tsx", "Kit");
export const KIT_ROW_DECL = declaration("src/kit/row.tsx", "KitRow");

export const ref = (owner: AuthoredDeclarationRef, siteId: string): AuthoredSiteRef => ({
  container: inDeclaration(owner),
  siteId,
});
export const keyOf = (owner: AuthoredDeclarationRef, siteId: string): string =>
  authoredSiteRefKey(ref(owner, siteId));

const ROSTER = `b3:${"e".repeat(64)}` as const;
/**
 * An element site in `owner`; `direct` (a content child of `parent`) defaults to having a parent,
 * and its line is the site id's number (`s12` starts on line 12).
 */
export const el = (
  owner: AuthoredDeclarationRef,
  siteId: string,
  head: AuthoredElementHead,
  parent?: string,
  direct = parent !== undefined,
): ApplicationElementSiteV1 => ({
  address: { rosterId: ROSTER, ref: ref(owner, siteId) },
  head,
  ...(parent === undefined ? {} : { parent: { rosterId: ROSTER, ref: ref(owner, parent) } }),
  direct,
  line: Number(siteId.replace(/\D/gu, "")),
});
export const tag = (name: string): AuthoredElementHead => ({ kind: "intrinsic", tag: name });
export const use = (binding: AuthoredDeclarationRef): AuthoredElementHead => ({
  kind: "component",
  binding,
});

const ROWS: readonly ApplicationRowV1[] = [
  { id: "decl:pages#Page", kind: "screen", name: "Page" },
  { id: "decl:cards#Card", kind: "component", name: "Card" },
  { id: "decl:cards#Badge", kind: "component", name: "Badge" },
  { id: "decl:cards#Tree", kind: "component", name: "Tree" },
  { id: "decl:wrap#Wrapper", kind: "component", name: "Wrapper" },
  {
    id: "decl:kit#Kit",
    kind: "component",
    name: "Kit",
    generatedBy: { instance: "kit-1", item: "kit" },
  },
  { id: "decl:pages#styles", kind: "code", name: "styles", declaration: "value" },
];

export const GRAPH: ApplicationGraphV1 = {
  basis: basisOf(1),
  rows: ROWS,
  edges: [],
  modules: {
    pages: "src/pages.tsx",
    cards: "src/cards.tsx",
    wrap: "src/wrap.tsx",
    kit: "src/kit.tsx",
    "kit/row": "src/kit/row.tsx",
  },
};
export const INDEX = indexProjectionGraph(GRAPH);

const detail = (
  node: ApplicationNodeIdV1,
  elements: readonly ApplicationElementSiteV1[],
  edges: readonly ApplicationEdgeV1[] = [],
  more: Partial<ApplicationNodeDetailV1> = {},
): ApplicationNodeDetailV1 => ({
  outcome: "read",
  node: ROWS.find((row) => row.id === node)!,
  edges,
  elements,
  sites: [],
  ...more,
});

const DETAILS: ReadonlyMap<ApplicationNodeIdV1, ApplicationNodeDetailV1> = new Map([
  [
    "decl:pages#Page",
    detail(
      "decl:pages#Page",
      [
        el(PAGE_DECL, "s1", tag("main")),
        el(PAGE_DECL, "s2", tag("h1"), "s1"),
        el(PAGE_DECL, "s3", tag("li"), "s1"),
        el(PAGE_DECL, "s4", tag("li"), "s1"),
        el(PAGE_DECL, "s5", { kind: "control-flow", binding: "For" }, "s1"),
        el(PAGE_DECL, "s6", use(CARD_DECL), "s5"),
        el(PAGE_DECL, "s7", use(CARD_DECL), "s1"),
        el(PAGE_DECL, "s8", use(WRAPPER_DECL), "s1"),
        el(PAGE_DECL, "s9", tag("b"), "s8"),
        // A package import binds the import in the using module.
        el(PAGE_DECL, "s10", use(declaration("src/pages.tsx", "Panel")), "s1"),
        el(PAGE_DECL, "s11", tag("i"), "s10"),
        el(PAGE_DECL, "s12", use(ROW_DECL), "s1"),
        el(PAGE_DECL, "s13", use(KIT_ROW_DECL), "s1"),
        el(PAGE_DECL, "s14", { kind: "lexical", name: "props", members: ["icon"] }, "s1"),
        el(ROW_DECL, "s1", tag("tr")),
      ],
      [
        { kind: "renders", from: "decl:pages#Page", to: "decl:cards#Card" },
        { kind: "renders", from: "decl:pages#Page", to: "decl:kit#Kit" },
      ],
    ),
  ],
  [
    "decl:cards#Card",
    detail("decl:cards#Card", [
      el(CARD_DECL, "s1", tag("div")),
      el(CARD_DECL, "s2", tag("button"), "s1"),
      el(CARD_DECL, "s3", { kind: "control-flow", binding: "Show" }, "s1"),
      el(CARD_DECL, "s4", use(BADGE_DECL), "s3"),
    ]),
  ],
  ["decl:cards#Badge", detail("decl:cards#Badge", [el(BADGE_DECL, "s1", tag("span"))])],
  [
    "decl:cards#Tree",
    detail("decl:cards#Tree", [
      el(TREE_DECL, "s1", tag("ul")),
      el(TREE_DECL, "s2", use(TREE_DECL), "s1"),
    ]),
  ],
  ["decl:wrap#Wrapper", detail("decl:wrap#Wrapper", [el(WRAPPER_DECL, "s1", tag("section"))])],
  [
    "decl:kit#Kit",
    detail(
      "decl:kit#Kit",
      [el(KIT_DECL, "s1", tag("div")), el(KIT_ROW_DECL, "s1", tag("td"))],
      [],
      {
        generatedBy: {
          instance: "kit-1",
          item: "kit",
          version: "1",
          fills: {},
          status: { integrity: "clean" } as never,
          members: [
            { key: "root", use: 0, path: "src/kit.tsx", name: "Kit" },
            { key: "row", use: 0, path: "src/kit/row.tsx", name: "KitRow" },
          ],
        },
      },
    ),
  ],
]);

/** A store's `detail` over `DETAILS`, answering only the nodes in `read` (all when omitted). */
export function readOf(
  read?: ReadonlySet<ApplicationNodeIdV1>,
): (node: ApplicationNodeIdV1) => ProjectionDetail | undefined {
  return (node) => {
    const value = DETAILS.get(node);
    return value === undefined || (read !== undefined && !read.has(node))
      ? undefined
      : { phase: "ready", detail: value, more: "idle" };
  };
}

// ---------------------------------------------------------------------------------------------
// A fake page observation
// ---------------------------------------------------------------------------------------------

export const handle = (): RenderedInstanceV1 => ({}) as RenderedInstanceV1;

export const occurrence = (
  kind: SourceOccurrenceV1["kind"],
  site: AuthoredSiteRef,
  basis: ObservationBasisV1 = PAGE,
): SourceOccurrenceV1 => ({ kind, basis, site });

/** `mount` defaults to `use` for a path that starts at (or ends at) a use, else `entry`: pass `route` for a routed component. */
export const mounted = (
  instance: RenderedInstanceV1,
  parent: RenderedInstanceV1 | null,
  component: AuthoredDeclarationRef,
  links: readonly SourceOccurrenceV1[],
  basis: ObservationBasisV1 = PAGE,
  end: MountedInstanceV1["uses"]["end"] = null,
  mount: InstanceMountV1 = links.length > 0 || end !== null ? "use" : "entry",
): MountedInstanceV1 => ({
  instance,
  parent,
  component: { basis, declaration: component },
  uses: { links, end },
  mount,
});

/** One rendering the fake answers: an occurrence's site at a basis, rendered in `instance` with `roots`. */
export interface FakeRendering {
  readonly kind: SourceOccurrenceV1["kind"];
  readonly site: AuthoredSiteRef;
  readonly basis?: ObservationBasisV1;
  readonly instance: RenderedInstanceV1 | null;
  readonly roots: readonly string[];
}

/** A page whose state the test edits between batches. */
export interface FakePage extends ProjectionStructureObservationV1<string> {
  bases: () => readonly ObservationBasisV1[];
  tracking: boolean;
  basesList: ObservationBasisV1[];
  instancesList: MountedInstanceV1[];
  renderings: FakeRendering[];
  resolutions: Map<string, ObservationResolutionV1>;
  programs: Map<string, string | undefined>;
}

export function fakePage(
  init: Partial<Pick<FakePage, "basesList" | "instancesList" | "renderings">> = {},
): FakePage {
  const page: FakePage = {
    tracking: true,
    basesList: init.basesList ?? [PAGE],
    instancesList: init.instancesList ?? [],
    renderings: init.renderings ?? [],
    resolutions: new Map(),
    programs: new Map(),
    bases: () => page.basesList,
    instances: () => page.instancesList,
    matches: (wanted) =>
      page.renderings
        .filter(
          (rendering) =>
            rendering.kind === wanted.kind &&
            observationBasisKeyV1(rendering.basis ?? PAGE) ===
              observationBasisKeyV1(wanted.basis) &&
            authoredSiteRefKey(rendering.site) === authoredSiteRefKey(wanted.site),
        )
        .map((rendering) => ({ instance: rendering.instance, roots: rendering.roots })),
    resolve: (node) =>
      page.resolutions.get(node) ?? { kind: "unavailable", reason: "unregistered-node" },
    programMount: (basis) =>
      basis.kind === "program-mount" && page.programs.has(basis.activationId)
        ? page.programs.get(basis.activationId) === undefined
          ? {}
          : { programId: page.programs.get(basis.activationId)! }
        : undefined,
  };
  return page;
}

/** `inner` lies strictly below `outer` in the fake's node paths. */
export const contains = (outer: string, inner: string): boolean => inner.startsWith(`${outer}/`);
