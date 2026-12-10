import { describe, expect, it } from "vitest";
import type {
  AuthoredDeclarationRef,
  MountedInstanceV1,
  ObservationBasisV1,
  ObservationResolutionV1,
  RenderedInstanceV1,
  SourceOccurrenceV1,
} from "@karst/atlas";
import { authoredSiteRefKey } from "@karst/atlas";
import type {
  ApplicationElementSiteV1,
  ApplicationNodeIdV1,
} from "@karst/authoring-surface/application-projection-contract";
import { indexProjectionGraph } from "../src/panel/projection-model";
import type { ProjectionDetail } from "../src/panel/projection-store";
import {
  buildProjectionStructureV1,
  projectionStructureRootsV1,
  projectionStructureRowKeyV1,
} from "../src/panel/projection-structure";
import {
  projectionRowMatchesV1,
  projectionStructurePageV1,
} from "../src/panel/projection-structure-page";
import {
  advanceProjectionRevealV1,
  beginProjectionRevealV1,
  projectionRevealStopTextV1,
  projectionStructureBasesV1,
  projectionStructureOutlineV1,
  refreshProjectionStructureSelectionV1,
  selectProjectionStructureRowV1,
  PROJECTION_NO_STRUCTURE_SELECTION_V1,
  type ProjectionStructureContextV1,
  type ProjectionStructureSelectionStateV1,
} from "../src/panel/projection-structure-selection";
import {
  CARD_DECL,
  contains,
  declaration,
  el,
  fakePage,
  handle,
  INDEX,
  KIT_ROW_DECL,
  keyOf,
  mounted,
  occurrence,
  PAGE,
  PAGE_DECL,
  readOf,
  ref,
  ROW_DECL,
  SERVED,
  SERVER,
  tag,
  use,
  WRAPPER_DECL,
  type FakePage,
  type FakeRendering,
} from "./projection-structure-fixture";

const PAGE_NODE = "decl:pages#Page" as const;
const rowKey = (owner: typeof PAGE_DECL, siteId: string, ...chain: string[]) =>
  projectionStructureRowKeyV1(
    PAGE_NODE,
    chain.map((siteId) => ({ siteKey: keyOf(PAGE_DECL, siteId) })),
    keyOf(owner, siteId),
  );
const pageKey = (siteId: string) => rowKey(PAGE_DECL, siteId);
const STRUCTURE = buildProjectionStructureV1({
  index: INDEX,
  roots: [PAGE_NODE],
  read: readOf(),
  expanded: new Set(),
});

const context = (
  page: FakePage | undefined,
  over: Partial<ProjectionStructureContextV1<string>> = {},
): ProjectionStructureContextV1<string> => ({
  index: INDEX,
  read: readOf(),
  roots: [PAGE_NODE],
  served: SERVED,
  observation: page,
  contains,
  ...over,
});
const exact = (
  found: SourceOccurrenceV1,
  links: readonly SourceOccurrenceV1[] = [],
  instance: RenderedInstanceV1 | null = null,
): ObservationResolutionV1 => ({
  kind: "exact",
  occurrence: found,
  instance,
  uses: { links, end: null },
});
const useAt = (siteId: string, basis?: ObservationBasisV1) =>
  occurrence("component-use", ref(PAGE_DECL, siteId), basis);
/** Begin revealing `node` on `page` and carry the reveal as far as the reads go. */
const reveal = (
  page: FakePage,
  node: string,
  over: Partial<ProjectionStructureContextV1<string>> = {},
) => {
  const at = context(page, over);
  return advanceProjectionRevealV1(
    beginProjectionRevealV1({
      node,
      resolution: page.resolve(node),
      bases: projectionStructureBasesV1(at),
    }),
    at,
  );
};

/** The page instance, `cards` For items and the sidebar Card, each rendering its div (s1) and button (s2). */
function cardsPage(cards: number) {
  const page = handle();
  const items = Array.from({ length: cards }, () => handle());
  const sidebar = handle();
  const instancesList: MountedInstanceV1[] = [
    mounted(page, null, PAGE_DECL, []),
    ...items.map((item) => mounted(item, page, CARD_DECL, [useAt("s6")])),
    mounted(sidebar, page, CARD_DECL, [useAt("s7")]),
  ];
  const card = (instance: RenderedInstanceV1, at: string): FakeRendering[] => [
    { kind: "intrinsic", site: ref(CARD_DECL, "s1"), instance, roots: [at] },
    { kind: "intrinsic", site: ref(CARD_DECL, "s2"), instance, roots: [`${at}/button`] },
  ];
  const renderings = [
    ...items.flatMap((item, at) => card(item, `main/for/c${String(at + 1)}`)),
    ...card(sidebar, "main/side"),
  ];
  const fake = fakePage({ instancesList, renderings });
  items.forEach((item, at) => {
    fake.resolutions.set(
      `main/for/c${String(at + 1)}`,
      exact(occurrence("intrinsic", ref(CARD_DECL, "s1")), [useAt("s6")], item),
    );
    fake.resolutions.set(
      `main/for/c${String(at + 1)}/button`,
      exact(occurrence("intrinsic", ref(CARD_DECL, "s2")), [useAt("s6")], item),
    );
  });
  fake.resolutions.set(
    "main/side/button",
    exact(occurrence("intrinsic", ref(CARD_DECL, "s2")), [useAt("s7")], sidebar),
  );
  return { fake, page, items, sidebar };
}

describe("canvas to tree", () => {
  it("selects the clicked use of a definition used twice, and expands that use", () => {
    const { fake } = cardsPage(2);
    const side = reveal(fake, "main/side/button");
    expect(side.state.selection?.row.key).toBe(rowKey(CARD_DECL, "s2", "s7"));
    expect(side.state.selection?.rendered).toEqual(["main/side/button"]);
    expect(side.expand).toEqual([pageKey("s7")]);
    const item = reveal(fake, "main/for/c2/button");
    expect(item.state.selection?.row.key).toBe(rowKey(CARD_DECL, "s2", "s6"));
    expect(item.state.selection?.row.chain.map((use) => use.node)).toEqual(["decl:cards#Card"]);
    expect(item.state.selection?.rendered).toEqual(["main/for/c2/button"]);
  });

  it("reveals a passed child under its author, through a project wrapper and through a package wrapper", () => {
    const fake = fakePage();
    fake.resolutions.set(
      "main/wrap/b",
      exact(occurrence("intrinsic", ref(PAGE_DECL, "s9")), [useAt("s8")]),
    );
    fake.resolutions.set(
      "main/panel/i",
      exact(occurrence("intrinsic", ref(PAGE_DECL, "s11")), [useAt("s10")]),
    );
    for (const [node, site] of [
      ["main/wrap/b", "s9"],
      ["main/panel/i", "s11"],
    ] as const) {
      const step = reveal(fake, node);
      expect(step.state.selection?.row.key).toBe(pageKey(site));
      expect(step.expand).toEqual([]);
    }
  });

  it("reveals a component child passed through a project wrapper under its own use", () => {
    // `<Wrapper s8><Card s7 /></Wrapper>`: the Card's button path is [s7, s8], innermost first.
    const { fake, sidebar } = cardsPage(1);
    fake.resolutions.set(
      "main/wrap/side/button",
      exact(occurrence("intrinsic", ref(CARD_DECL, "s2")), [useAt("s7"), useAt("s8")], sidebar),
    );
    fake.renderings.push({
      kind: "intrinsic",
      site: ref(CARD_DECL, "s2"),
      instance: sidebar,
      roots: ["main/wrap/side/button"],
    });
    const step = reveal(fake, "main/wrap/side/button");
    expect(step.state.selection?.row.key).toBe(rowKey(CARD_DECL, "s2", "s7"));
    expect(step.expand).toEqual([pageKey("s7")]);
  });

  it("stops when two uses of one component on the path could have placed the element", () => {
    // `<Card s6><Card s7 /></Card>`: a click inside the inner Card's Badge has the path [s4, s7, s6].
    const fake = fakePage();
    fake.resolutions.set(
      "inner-badge",
      exact(
        occurrence(
          "intrinsic",
          ref({ scope: "module", modulePath: "src/cards.tsx", localName: "Badge" }, "s1"),
        ),
        [occurrence("component-use", ref(CARD_DECL, "s4")), useAt("s7"), useAt("s6")],
      ),
    );
    fake.resolutions.set(
      "inner-div",
      exact(occurrence("intrinsic", ref(CARD_DECL, "s1")), [useAt("s7"), useAt("s6")]),
    );
    expect(reveal(fake, "inner-badge").state).toEqual({
      ...PROJECTION_NO_STRUCTURE_SELECTION_V1,
      stopped: { reason: "ambiguous" },
    });
    expect(reveal(fake, "inner-div").state.stopped).toEqual({ reason: "ambiguous" });
    // The outer Card's own output has one Card use on its path.
    fake.resolutions.set(
      "outer-div",
      exact(occurrence("intrinsic", ref(CARD_DECL, "s1")), [useAt("s6")]),
    );
    expect(reveal(fake, "outer-div").state.selection?.row.key).toBe(rowKey(CARD_DECL, "s1", "s6"));
  });

  it("selects a child passed into a component `<Dynamic>` or `as=` mounts under its author", () => {
    // `<Panel s10>` stands for `<Dynamic component={Wrapper}>` or Kobalte's `<Button as={Wrapper}>`:
    // a package use mounting the project component Wrapper without a use of its own (`other`). The
    // `<i s11>` Page passes it renders inside Wrapper, with the path [s10].
    const [page, wrapper] = [handle(), handle()];
    const fake = fakePage({
      instancesList: [
        mounted(page, null, PAGE_DECL, [], PAGE, null, "entry"),
        mounted(wrapper, page, WRAPPER_DECL, [useAt("s10")], PAGE, null, "other"),
      ],
    });
    const child = occurrence("intrinsic", ref(PAGE_DECL, "s11"));
    // The instance the child renders in, or its author's.
    fake.resolutions.set("in-wrapper", exact(child, [useAt("s10")], wrapper));
    fake.resolutions.set("by-author", exact(child, [useAt("s10")], page));
    for (const node of ["in-wrapper", "by-author"]) {
      const step = reveal(fake, node);
      expect(step.state.selection?.row.key).toBe(pageKey("s11"));
      expect(step.expand).toEqual([]);
    }
    // Wrapper's own output: no written use of Wrapper leads to it.
    fake.resolutions.set(
      "wrapper-section",
      exact(occurrence("intrinsic", ref(WRAPPER_DECL, "s1")), [useAt("s10")], wrapper),
    );
    expect(reveal(fake, "wrapper-section").state.stopped).toEqual({ reason: "outside-tree" });
  });

  it("stops on an end inside a compiled root's tree that no instance path shows", () => {
    // Page is a compiled route level (`[]` ending `use-unavailable`). `Row`, declared inside Page,
    // has no instance, so a cut at its use `<Row s12>` shows only on the clicked `<tr>`'s path.
    const page = handle();
    const fake = fakePage({
      instancesList: [mounted(page, null, PAGE_DECL, [], PAGE, "use-unavailable", "route")],
    });
    const tr = occurrence("intrinsic", ref(ROW_DECL, "s1"));
    const resolved = (links: readonly SourceOccurrenceV1[]): ObservationResolutionV1 => ({
      kind: "exact",
      occurrence: tr,
      instance: page,
      uses: { links, end: "use-unavailable" },
    });
    fake.resolutions.set("full", resolved([useAt("s12")]));
    fake.resolutions.set("cut", resolved([]));
    expect(reveal(fake, "full").state.selection?.row.key).toBe(
      projectionStructureRowKeyV1(
        PAGE_NODE,
        [{ siteKey: keyOf(PAGE_DECL, "s12") }],
        keyOf(ROW_DECL, "s1"),
      ),
    );
    expect(reveal(fake, "cut").state.stopped).toEqual({
      reason: "path-incomplete",
      end: "use-unavailable",
    });
  });

  it("stops on an instance inside a compiled root whose own use is not proven", () => {
    // Kit, a template instance's root, is a compiled route level; its member KitRow's own use is
    // not proven, so KitRow's path is the root's `[]` with no use of its own. Neither KitRow's `<td>`
    // nor Kit's `<div>` passed into it selects a row.
    const [kit, row] = [handle(), handle()];
    const fake = fakePage({
      instancesList: [
        mounted(kit, null, declaration("src/kit.tsx", "Kit"), [], PAGE, "use-unavailable", "route"),
        mounted(row, kit, KIT_ROW_DECL, [], PAGE, "use-unavailable", "use"),
      ],
    });
    const early = { links: [], end: "use-unavailable" } as const;
    for (const [node, found] of [
      ["td", occurrence("intrinsic", ref(KIT_ROW_DECL, "s1"))],
      ["div", occurrence("intrinsic", ref(declaration("src/kit.tsx", "Kit"), "s1"))],
    ] as const) {
      fake.resolutions.set(node, { kind: "exact", occurrence: found, instance: row, uses: early });
      expect(reveal(fake, node, { roots: ["decl:kit#Kit"] }).state.stopped).toEqual({
        reason: "path-incomplete",
        end: "use-unavailable",
      });
    }
  });

  it("selects a package component's use for its output", () => {
    const fake = fakePage();
    fake.resolutions.set("main/panel", exact(occurrence("component-use", ref(PAGE_DECL, "s10"))));
    expect(reveal(fake, "main/panel").state.selection?.row.key).toBe(pageKey("s10"));
  });

  it("stops on a program or unavailable resolution with its reason, naming the program when the page knows it", () => {
    const fake = fakePage();
    const program = (activationId: string): ObservationBasisV1 => ({
      kind: "program-mount",
      activationId,
      programRevisionId: "mpr1_b3:r",
      siteRosterId: "b3:s",
    });
    fake.programs.set("known", "orders");
    fake.programs.set("unknown", undefined);
    fake.resolutions.set(
      "known",
      exact(occurrence("intrinsic", ref(PAGE_DECL, "s2"), program("known"))),
    );
    fake.resolutions.set(
      "unknown",
      exact(occurrence("intrinsic", ref(PAGE_DECL, "s2"), program("unknown"))),
    );
    fake.resolutions.set(
      "through",
      exact(occurrence("intrinsic", ref(PAGE_DECL, "s2")), [useAt("s7", program("known"))]),
    );
    const stopped = (node: string) => reveal(fake, node).state;
    expect(stopped("known")).toEqual({
      ...PROJECTION_NO_STRUCTURE_SELECTION_V1,
      stopped: { reason: "program", programId: "orders" },
    });
    expect(stopped("unknown").stopped).toEqual({ reason: "program" });
    expect(projectionRevealStopTextV1(stopped("unknown").stopped!)).toContain("a program");
    expect(projectionRevealStopTextV1(stopped("known").stopped!)).toContain("program orders");
    expect(stopped("through").stopped).toEqual({ reason: "program-use", programId: "orders" });
    expect(stopped("nothing").stopped).toEqual({
      reason: "unavailable",
      cause: "unregistered-node",
    });
  });

  it("stops rather than select a nearby row", () => {
    const fake = fakePage();
    fake.resolutions.set(
      "stale",
      exact(
        occurrence("intrinsic", ref(PAGE_DECL, "s2"), {
          kind: "project",
          versionId: "b3:v1",
          clientImageId: "b3:img",
        }),
      ),
    );
    fake.resolutions.set("early", {
      kind: "exact",
      occurrence: occurrence("intrinsic", ref(PAGE_DECL, "s2")),
      instance: null,
      uses: { links: [], end: "use-unavailable" },
    });
    fake.resolutions.set("missing", exact(occurrence("intrinsic", ref(PAGE_DECL, "s40"))));
    fake.resolutions.set("outside", exact(occurrence("intrinsic", ref(CARD_DECL, "s2"))));
    fake.resolutions.set("server", exact(occurrence("intrinsic", ref(PAGE_DECL, "s2"), SERVER)));
    expect(reveal(fake, "stale").state.stopped).toEqual({ reason: "basis-differs" });
    expect(reveal(fake, "early").state.stopped).toEqual({
      reason: "path-incomplete",
      end: "use-unavailable",
    });
    expect(reveal(fake, "missing").state.stopped).toEqual({ reason: "not-found" });
    expect(reveal(fake, "outside").state.stopped).toEqual({ reason: "outside-tree" });
    expect(reveal(fake, "server").state.selection?.row.key).toBe(pageKey("s2"));
    // A use of a definition already on the path: which Tree expansion holds the `<ul>` is not proven.
    const tree = "decl:cards#Tree" as const;
    const treeDecl = { scope: "module", modulePath: "src/cards.tsx", localName: "Tree" } as const;
    fake.resolutions.set(
      "inner-ul",
      exact(occurrence("intrinsic", ref(treeDecl, "s1")), [
        occurrence("component-use", ref(treeDecl, "s2")),
      ]),
    );
    expect(reveal(fake, "inner-ul", { roots: [tree] }).state.stopped).toEqual({
      reason: "recursive",
    });
  });
});

/**
 * The `ui-demo` starter's shape: `App` writes `<Router s8>{(props) => <ExamplesLayout s9>
 * {props.children}</ExamplesLayout>}</Router>`; the router mounts `Mail` from its route table as
 * the layout's children. `Mail` writes `<Resizable s4>` › `<ResizablePanel s34>` › `<MailDisplay s35>`
 * and a `<Dynamic s36 component={Inbox}>` icon; `MailDisplay` shows a `<span s3>` in a `<Show s2>`.
 * The interpreter gives `Mail` the path [s9, s8]; a compiled route level renders inside the layout
 * instance's body and has `[]` ending `use-unavailable`. The `empty` starter's page `Home` renders
 * directly under `<Router s8>`.
 */
describe("canvas to tree under an application's own router", () => {
  const APP_DECL = declaration("src/app.tsx", "App");
  const LAYOUT_DECL = declaration("src/app.tsx", "ExamplesLayout");
  const MAIL_DECL = declaration("src/mail/index.tsx", "Mail");
  const DISPLAY_DECL = declaration("src/mail/mail-display.tsx", "MailDisplay");
  const ICON_DECL = declaration("src/icons.tsx", "Inbox");
  const MAIL_ROW: AuthoredDeclarationRef = {
    scope: "component",
    modulePath: "src/mail/index.tsx",
    componentName: "Mail",
    localName: "Row",
  };
  const HOME_DECL = declaration("src/routes/index.tsx", "Home");
  const [APP, LAYOUT, MAIL, DISPLAY, ICON, HOME] = [
    "decl:app#App",
    "decl:app#ExamplesLayout",
    "decl:mail/index#Mail",
    "decl:mail/mail-display#MailDisplay",
    "decl:icons#Inbox",
    "decl:routes/index#Home",
  ] as const;
  const rows = [
    { id: APP, kind: "shell", name: "App" },
    { id: LAYOUT, kind: "component", name: "ExamplesLayout" },
    { id: MAIL, kind: "component", name: "Mail" },
    { id: DISPLAY, kind: "component", name: "MailDisplay" },
    { id: ICON, kind: "component", name: "Inbox" },
    { id: HOME, kind: "screen", name: "Home" },
  ] as const;
  const index = indexProjectionGraph({
    basis: INDEX.graph.basis,
    rows,
    edges: [],
    modules: {
      app: "src/app.tsx",
      "mail/index": "src/mail/index.tsx",
      "mail/mail-display": "src/mail/mail-display.tsx",
      icons: "src/icons.tsx",
      "routes/index": "src/routes/index.tsx",
    },
  });
  const elements = new Map<ApplicationNodeIdV1, readonly ApplicationElementSiteV1[]>([
    [
      APP,
      [
        // The package `Router`, `Resizable` and `Dynamic` bind their names in the using module.
        el(APP_DECL, "s8", use(declaration("src/app.tsx", "Router"))),
        el(APP_DECL, "s9", use(LAYOUT_DECL), "s8"),
        el(APP_DECL, "s10", tag("nav"), "s9"),
      ],
    ],
    [LAYOUT, [el(LAYOUT_DECL, "s1", tag("div"))]],
    [
      MAIL,
      [
        el(MAIL_DECL, "s4", use(declaration("src/mail/index.tsx", "Resizable"))),
        el(MAIL_DECL, "s34", use(declaration("src/mail/index.tsx", "ResizablePanel")), "s4"),
        el(MAIL_DECL, "s35", use(DISPLAY_DECL), "s34"),
        el(MAIL_DECL, "s36", use(declaration("src/mail/index.tsx", "Dynamic")), "s4"),
        el(MAIL_DECL, "s37", use(MAIL_ROW), "s4"),
        el(MAIL_ROW, "s1", use(DISPLAY_DECL)),
      ],
    ],
    [
      DISPLAY,
      [
        el(DISPLAY_DECL, "s1", tag("div")),
        el(DISPLAY_DECL, "s2", { kind: "control-flow", binding: "Show" }, "s1"),
        el(DISPLAY_DECL, "s3", tag("span"), "s2"),
      ],
    ],
    [ICON, [el(ICON_DECL, "s1", tag("svg"))]],
    [HOME, [el(HOME_DECL, "s1", tag("main")), el(HOME_DECL, "s2", tag("h1"), "s1")]],
  ]);
  const read = (node: ApplicationNodeIdV1): ProjectionDetail | undefined => {
    const row = rows.find((candidate) => candidate.id === node);
    return row === undefined
      ? undefined
      : {
          phase: "ready",
          detail: {
            outcome: "read",
            node: row,
            edges: [],
            elements: elements.get(node) ?? [],
            sites: [],
          },
          more: "idle",
        };
  };
  const at = (owner: typeof APP_DECL, siteId: string) =>
    occurrence("component-use", ref(owner, siteId));
  const [router, layoutUse] = [at(APP_DECL, "s8"), at(APP_DECL, "s9")];
  const inMail = [at(MAIL_DECL, "s35"), at(MAIL_DECL, "s34"), at(MAIL_DECL, "s4")];
  const span = occurrence("intrinsic", ref(DISPLAY_DECL, "s3"));
  const [app, layout, mail, display, icon, home] = [
    handle(),
    handle(),
    handle(),
    handle(),
    handle(),
    handle(),
  ];
  const resolved = (
    found: SourceOccurrenceV1,
    links: readonly SourceOccurrenceV1[],
    end: "use-unavailable" | null,
    instance: RenderedInstanceV1,
  ): ObservationResolutionV1 => ({
    kind: "exact",
    occurrence: found,
    instance,
    uses: { links, end },
  });

  /**
   * `ui-demo` (Mail under the layout, interpreted or compiled) or `empty` (Home under Router), its
   * roots and resolutions.
   */
  function routedPage(starter: "ui-demo" | "compiled" | "empty") {
    // A compiled Mail's path is `[]` ending `use-unavailable`; every path inside it ends there too.
    const [outside, end] =
      starter === "compiled" ? [[], "use-unavailable" as const] : [[layoutUse, router], null];
    const fake = fakePage({
      instancesList:
        starter === "empty"
          ? [
              mounted(app, null, APP_DECL, [], PAGE, null, "entry"),
              mounted(home, app, HOME_DECL, [router], PAGE, null, "route"),
            ]
          : [
              mounted(app, null, APP_DECL, [], PAGE, null, "entry"),
              mounted(layout, app, LAYOUT_DECL, [layoutUse, router]),
              mounted(mail, layout, MAIL_DECL, outside, PAGE, end, "route"),
              mounted(display, mail, DISPLAY_DECL, [...inMail, ...outside], PAGE, end),
              mounted(
                icon,
                mail,
                ICON_DECL,
                [at(MAIL_DECL, "s36"), at(MAIL_DECL, "s4"), ...outside],
                PAGE,
                end,
                "other",
              ),
            ],
    });
    fake.resolutions.set("william-smith", resolved(span, [...inMail, ...outside], end, display));
    fake.resolutions.set(
      "layout-div",
      exact(occurrence("intrinsic", ref(LAYOUT_DECL, "s1")), [layoutUse, router], layout),
    );
    fake.resolutions.set(
      "home-h1",
      exact(occurrence("intrinsic", ref(HOME_DECL, "s2")), [router], home),
    );
    const roots = projectionStructureRootsV1({
      index,
      observation: fake,
      served: SERVED,
      selected: null,
    });
    return { fake, roots: roots.nodes, outside, end };
  }
  const revealIn = (
    starter: "ui-demo" | "compiled" | "empty",
    node: string,
    roots?: ApplicationNodeIdV1[],
  ) => {
    const page = routedPage(starter);
    return reveal(page.fake, node, { index, read, roots: roots ?? [...page.roots] });
  };
  const underMail = (row: string) =>
    projectionStructureRowKeyV1(
      MAIL,
      [{ siteKey: authoredSiteRefKey(ref(MAIL_DECL, "s35")) }],
      authoredSiteRefKey(ref(DISPLAY_DECL, row)),
    );

  it("takes the routed page as a root beside App, and no component `<Dynamic>` mounts", () => {
    expect(routedPage("ui-demo").roots).toEqual([APP, MAIL]);
    expect(routedPage("compiled").roots).toEqual([APP, MAIL]);
    expect(routedPage("empty").roots).toEqual([APP, HOME]);
  });

  it("selects a pick inside MailDisplay's `<Show>` under Mail's tree", () => {
    for (const starter of ["ui-demo", "compiled"] as const) {
      const step = revealIn(starter, "william-smith");
      expect(step.state.stopped).toBeNull();
      expect(step.state.selection?.row.key).toBe(underMail("s3"));
      expect(step.state.selection?.row.chain.map((use) => use.node)).toEqual([DISPLAY]);
      expect(step.expand).toEqual([
        projectionStructureRowKeyV1(MAIL, [], authoredSiteRefKey(ref(MAIL_DECL, "s35"))),
      ]);
    }
    // App's own output still resolves under App: the layout through its use.
    expect(revealIn("ui-demo", "layout-div").state.selection?.row.key).toBe(
      projectionStructureRowKeyV1(
        APP,
        [{ siteKey: authoredSiteRefKey(ref(APP_DECL, "s9")) }],
        authoredSiteRefKey(ref(LAYOUT_DECL, "s1")),
      ),
    );
    // Mail not shown: App's tree does not hold the click either.
    expect(revealIn("ui-demo", "william-smith", [APP]).state.stopped).toEqual({
      reason: "outside-tree",
    });
  });

  it("selects a pick in a page the router renders directly under its own root", () => {
    const step = revealIn("empty", "home-h1");
    expect(step.state.selection?.row.key).toBe(
      projectionStructureRowKeyV1(HOME, [], authoredSiteRefKey(ref(HOME_DECL, "s2"))),
    );
    expect(step.expand).toEqual([]);
  });

  it("moves outward to the next root whose tree holds the element", () => {
    // `<nav s10>` is written in App; here it renders in Mail's instance, whose tree cannot hold it.
    for (const starter of ["ui-demo", "compiled"] as const) {
      const page = routedPage(starter);
      const nav = occurrence("intrinsic", ref(APP_DECL, "s10"));
      page.fake.resolutions.set("nav", resolved(nav, page.outside, page.end, mail));
      const step = reveal(page.fake, "nav", { index, read, roots: [...page.roots] });
      // Compiled, the end on Mail's own path lies inside App's tree.
      expect(step.state.stopped).toEqual(
        starter === "compiled" ? { reason: "path-incomplete", end: "use-unavailable" } : null,
      );
      if (starter === "ui-demo")
        expect(step.state.selection?.row.key).toBe(
          projectionStructureRowKeyV1(APP, [], authoredSiteRefKey(ref(APP_DECL, "s10"))),
        );
    }
  });

  it("stops on an early end inside the root's tree, not on the root's own", () => {
    const incomplete = { reason: "path-incomplete", end: "use-unavailable" } as const;
    for (const starter of ["ui-demo", "compiled"] as const) {
      const page = routedPage(starter);
      // The path ends before MailDisplay's own: a use between them is not proven.
      page.fake.resolutions.set("cut", resolved(span, [inMail[0]!], "use-unavailable", display));
      expect(
        reveal(page.fake, "cut", { index, read, roots: [...page.roots] }).state.stopped,
      ).toEqual(incomplete);
      // MailDisplay's own use is not proven (a module-scope helper's `<MailDisplay/>`).
      const unproven = handle();
      page.fake.instancesList.push(
        mounted(unproven, mail, DISPLAY_DECL, [], PAGE, "use-unavailable", "use"),
      );
      page.fake.resolutions.set("unproven", resolved(span, [], "use-unavailable", unproven));
      expect(
        reveal(page.fake, "unproven", { index, read, roots: [...page.roots] }).state.stopped,
      ).toEqual(incomplete);
    }
  });

  it("stops on a cut at the use of a component declared inside a compiled root", () => {
    // `Mail.Row`, declared inside Mail, has no instance: `<Row s37>` › `<MailDisplay s1>`. A cut at
    // s37 leaves MailDisplay's path `[Row s1]`, which no instance path can tell from a whole one.
    const page = routedPage("compiled");
    const inRow = [at(MAIL_ROW, "s1"), at(MAIL_DECL, "s37"), at(MAIL_DECL, "s4")];
    const [whole, cut] = [handle(), handle()];
    page.fake.instancesList.push(
      mounted(whole, mail, DISPLAY_DECL, inRow, PAGE, "use-unavailable"),
      mounted(cut, mail, DISPLAY_DECL, [inRow[0]!], PAGE, "use-unavailable"),
    );
    page.fake.resolutions.set("whole", resolved(span, inRow, "use-unavailable", whole));
    page.fake.resolutions.set("cut", resolved(span, [inRow[0]!], "use-unavailable", cut));
    const step = reveal(page.fake, "whole", { index, read, roots: [...page.roots] });
    expect(step.state.selection?.row.key).toBe(
      projectionStructureRowKeyV1(
        MAIL,
        [
          { siteKey: authoredSiteRefKey(ref(MAIL_DECL, "s37")) },
          { siteKey: authoredSiteRefKey(ref(MAIL_ROW, "s1")) },
        ],
        authoredSiteRefKey(ref(DISPLAY_DECL, "s3")),
      ),
    );
    expect(reveal(page.fake, "cut", { index, read, roots: [...page.roots] }).state.stopped).toEqual(
      { reason: "path-incomplete", end: "use-unavailable" },
    );
  });
});

describe("selection in a list", () => {
  it("selects one of 20 renderings by its roots, outlines it apart, and drops it when that item goes", () => {
    const { fake, items } = cardsPage(20);
    const at = context(fake);
    const step = reveal(fake, "main/for/c3");
    const selection = step.state.selection!;
    expect(selection.row.key).toBe(rowKey(CARD_DECL, "s1", "s6"));
    expect(selection.rendered).toEqual(["main/for/c3"]);
    const page = projectionStructurePageV1({
      graph: INDEX.graph,
      served: SERVED,
      observation: fake,
      contains,
    });
    const matches = page.kind === "page" ? projectionRowMatchesV1(page, selection.row) : undefined;
    const boxes = projectionStructureOutlineV1(selection, {
      kind: "occurrence",
      count: { kind: "none-observed" },
      renderings: matches!.placed,
      unplaced: [],
    });
    expect(boxes).toHaveLength(20);
    expect(boxes.filter((box) => box.tone === "selected")).toEqual([
      { roots: ["main/for/c3"], tone: "selected" },
    ]);
    // Another batch with the item still there keeps the rendered part.
    expect(refreshProjectionStructureSelectionV1(step.state, at)).toBe(step.state);
    // The third item is removed inside the surviving page instance.
    fake.instancesList = fake.instancesList.filter((instance) => instance.instance !== items[2]);
    fake.renderings = fake.renderings.filter((rendering) => rendering.instance !== items[2]);
    const after = refreshProjectionStructureSelectionV1(step.state, at);
    expect(after.selection?.row).toBe(selection.row);
    expect(after.selection?.rendered).toBeNull();
  });
});

describe("basis changes", () => {
  it("keeps the row when the served release or the page's server bases move", () => {
    const { fake } = cardsPage(1);
    const at = context(fake);
    const state = selectProjectionStructureRowV1<string>(
      STRUCTURE.rows.get(pageKey("s2"))!,
      projectionStructureBasesV1(at),
    );
    expect(refreshProjectionStructureSelectionV1(state, at)).toBe(state);
    // Hydration retires the last server rows: their cursor basis leaves `bases()`.
    fake.basesList = [PAGE, SERVER];
    expect(refreshProjectionStructureSelectionV1(state, at)).toBe(state);
    fake.basesList = [PAGE];
    expect(refreshProjectionStructureSelectionV1(state, at)).toBe(state);
    // A promotion after a save: what the site names is the graph's, so the row stays, at the new page basis.
    const promoted = refreshProjectionStructureSelectionV1(
      state,
      context(fake, { served: { ...SERVED, clientImageId: "b3:img2" } }),
    );
    expect(promoted.selection?.row).toBe(state.selection!.row);
    expect(promoted.selection?.serial).toBe(state.selection!.serial);
    expect(promoted.selection?.bases.page).not.toBe(state.selection!.bases.page);
  });

  it("cancels a reveal in flight", () => {
    const { fake } = cardsPage(1);
    // Card's read has not arrived: the reveal waits for it.
    const waiting = context(fake, { read: readOf(new Set<ApplicationNodeIdV1>([PAGE_NODE])) });
    const pending = advanceProjectionRevealV1(
      beginProjectionRevealV1({
        node: "main/side/button",
        resolution: fake.resolve("main/side/button"),
        bases: projectionStructureBasesV1(waiting),
      }),
      waiting,
    );
    expect(pending.needs).toEqual(["decl:cards#Card"]);
    expect(pending.state.reveal).not.toBeNull();
    const served = { ...SERVED, clientImageId: "b3:img2" } as const;
    const moved: ProjectionStructureSelectionStateV1<string> = advanceProjectionRevealV1(
      pending.state,
      context(fake, { served }),
    ).state;
    expect(moved).toEqual({
      ...PROJECTION_NO_STRUCTURE_SELECTION_V1,
      stopped: { reason: "basis-changed" },
    });
    expect(refreshProjectionStructureSelectionV1(pending.state, context(fake, { served }))).toEqual(
      moved,
    );
    // A newer selection cancels it too.
    expect(
      selectProjectionStructureRowV1(
        STRUCTURE.rows.get(pageKey("s2"))!,
        projectionStructureBasesV1(waiting),
      ).reveal,
    ).toBeNull();
  });
});
