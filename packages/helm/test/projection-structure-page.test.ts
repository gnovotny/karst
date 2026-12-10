import { describe, expect, it } from "vitest";
import type { MountedInstanceV1, ObservationBasisV1, RenderedInstanceV1 } from "@karst/atlas";
import type { ProjectionServedReleaseV1 } from "../src/panel/projection-page-links";
import {
  buildProjectionStructureV1,
  projectionStructureRowKeyV1,
} from "../src/panel/projection-structure";
import {
  joinProjectionStructureV1,
  projectionRowBasisDiffersV1,
  projectionRowCountTextV1,
  projectionStructurePageV1,
  type ProjectionRowJoinV1,
} from "../src/panel/projection-structure-page";
import {
  projectionStructureOutlineV1,
  selectProjectionStructureRowV1,
} from "../src/panel/projection-structure-selection";
import { selectorOf } from "./projection-fixture";
import {
  BADGE_DECL,
  CARD_DECL,
  contains,
  fakePage,
  GRAPH,
  handle,
  INDEX,
  keyOf,
  mounted,
  occurrence,
  PAGE,
  PAGE_DECL,
  readOf,
  ref,
  SERVED,
  SERVER,
  STALE_IMAGE,
  STALE_SERVER,
  type FakePage,
  type FakeRendering,
} from "./projection-structure-fixture";

const PAGE_NODE = "decl:pages#Page" as const;
const key = (site: [typeof PAGE_DECL, string], ...chain: string[]) =>
  projectionStructureRowKeyV1(
    PAGE_NODE,
    chain.map((siteId) => ({ siteKey: keyOf(PAGE_DECL, siteId) })),
    keyOf(...site),
  );
const cardKey = (siteId: string, ...chain: string[]) => key([CARD_DECL, siteId], ...chain);
const pageKey = (siteId: string) => key([PAGE_DECL, siteId]);
const badgeUse = (siteId: string) =>
  projectionStructureRowKeyV1(
    PAGE_NODE,
    [{ siteKey: keyOf(PAGE_DECL, "s7") }, { siteKey: keyOf(CARD_DECL, "s4") }],
    keyOf(BADGE_DECL, siteId),
  );

/** Page, its sidebar Card (s7) and the For's Cards (s6) expanded. */
const STRUCTURE = buildProjectionStructureV1({
  index: INDEX,
  roots: [PAGE_NODE],
  read: readOf(),
  expanded: new Set([pageKey("s6"), pageKey("s7"), cardKey("s4", "s7")]),
});

const join = (page: FakePage | undefined, served: ProjectionServedReleaseV1 | null = SERVED) =>
  joinProjectionStructureV1(
    projectionStructurePageV1({ graph: GRAPH, served, observation: page, contains }),
    STRUCTURE,
  );
const countOf = (joins: ReadonlyMap<string, ProjectionRowJoinV1<string>>, rowKey: string) => {
  const value = joins.get(rowKey);
  if (value?.kind !== "occurrence") throw new Error(`row joins ${value?.kind}`);
  return projectionRowCountTextV1(value.count);
};
const intrinsic = (
  owner: typeof PAGE_DECL,
  siteId: string,
  instance: RenderedInstanceV1 | null,
  root: string,
  basis?: ObservationBasisV1,
): FakeRendering => ({
  kind: "intrinsic",
  site: ref(owner, siteId),
  instance,
  roots: [root],
  ...(basis === undefined ? {} : { basis }),
});
const componentUse = (
  owner: typeof PAGE_DECL,
  siteId: string,
  instance: RenderedInstanceV1 | null,
  root: string,
  basis?: ObservationBasisV1,
): FakeRendering => ({
  kind: "component-use",
  site: ref(owner, siteId),
  instance,
  roots: [root],
  ...(basis === undefined ? {} : { basis }),
});

/** The page instance and `cards` For items plus one sidebar Card, each Card rendering its div and button. */
function cardsPage(cards: number) {
  const page = handle();
  const items = Array.from({ length: cards }, () => handle());
  const sidebar = handle();
  const instancesList: MountedInstanceV1[] = [
    mounted(page, null, PAGE_DECL, []),
    ...items.map((item) =>
      mounted(item, page, CARD_DECL, [occurrence("component-use", ref(PAGE_DECL, "s6"))]),
    ),
    mounted(sidebar, page, CARD_DECL, [occurrence("component-use", ref(PAGE_DECL, "s7"))]),
  ];
  const renderings: FakeRendering[] = [
    ...items.flatMap((item, at) => [
      componentUse(PAGE_DECL, "s6", page, `main/for/c${String(at + 1)}`),
      intrinsic(CARD_DECL, "s1", item, `main/for/c${String(at + 1)}`),
      intrinsic(CARD_DECL, "s2", item, `main/for/c${String(at + 1)}/button`),
    ]),
    componentUse(PAGE_DECL, "s7", page, "main/side"),
    intrinsic(CARD_DECL, "s1", sidebar, "main/side"),
    intrinsic(CARD_DECL, "s2", sidebar, "main/side/button"),
  ];
  return { fake: fakePage({ instancesList, renderings }), page, items, sidebar };
}

describe("per-use counts", () => {
  it("counts one definition expanded under two uses apart, by instance ancestry", () => {
    const { fake } = cardsPage(3);
    const joins = join(fake);
    expect(countOf(joins, cardKey("s2", "s6"))).toBe("3 rendered");
    expect(countOf(joins, cardKey("s2", "s7"))).toBe("1 rendered");
    expect(countOf(joins, pageKey("s6"))).toBe("3 rendered");
  });

  it("counts a match with no instance as unplaced, never as the use's own", () => {
    const { fake } = cardsPage(3);
    fake.renderings.push(intrinsic(CARD_DECL, "s2", null, "elsewhere/button"));
    const joins = join(fake);
    expect(countOf(joins, cardKey("s2", "s6"))).toBe("3 rendered, 1 unplaced");
    expect(countOf(joins, cardKey("s2", "s7"))).toBe("1 rendered, 1 unplaced");
    const value = joins.get(cardKey("s2", "s7"));
    expect(
      value?.kind === "occurrence"
        ? [value.renderings.map((match) => match.roots), value.unplaced.map((match) => match.roots)]
        : value,
    ).toEqual([[["main/side/button"]], [["elsewhere/button"]]]);
  });

  it("counts output of a Card nested in another Card under the inner use only", () => {
    // `<Card s6><Card s7 /></Card>`: the inner Card is a passed child of the outer one; Card renders `<Badge s4>`.
    const page = handle();
    const outer = handle();
    const inner = handle();
    const badge = handle();
    const fake = fakePage({
      instancesList: [
        mounted(page, null, PAGE_DECL, []),
        mounted(outer, page, CARD_DECL, [occurrence("component-use", ref(PAGE_DECL, "s6"))]),
        mounted(inner, outer, CARD_DECL, [
          occurrence("component-use", ref(PAGE_DECL, "s7")),
          occurrence("component-use", ref(PAGE_DECL, "s6")),
        ]),
        mounted(badge, inner, BADGE_DECL, [
          occurrence("component-use", ref(CARD_DECL, "s4")),
          occurrence("component-use", ref(PAGE_DECL, "s7")),
          occurrence("component-use", ref(PAGE_DECL, "s6")),
        ]),
      ],
      renderings: [intrinsic(BADGE_DECL, "s1", badge, "outer/inner/badge/span")],
    });
    const structure = buildProjectionStructureV1({
      index: INDEX,
      roots: [PAGE_NODE],
      read: readOf(),
      expanded: new Set([pageKey("s6"), pageKey("s7"), cardKey("s4", "s6"), cardKey("s4", "s7")]),
    });
    const joins = joinProjectionStructureV1(
      projectionStructurePageV1({ graph: GRAPH, served: SERVED, observation: fake, contains }),
      structure,
    );
    const span = (use: string) =>
      projectionStructureRowKeyV1(
        PAGE_NODE,
        [{ siteKey: keyOf(PAGE_DECL, use) }, { siteKey: keyOf(CARD_DECL, "s4") }],
        keyOf(BADGE_DECL, "s1"),
      );
    expect(countOf(joins, span("s7"))).toBe("1 rendered");
    expect(countOf(joins, span("s6"))).toBe("none observed");
  });

  it("passes over a wrapper instance between the chain's uses", () => {
    // The sidebar Card is passed as a child into a Wrapper: its parent is the Wrapper's instance.
    const page = handle();
    const wrapper = handle();
    const card = handle();
    const fake = fakePage({
      instancesList: [
        mounted(page, null, PAGE_DECL, []),
        mounted(
          wrapper,
          page,
          { scope: "module", modulePath: "src/wrap.tsx", localName: "Wrapper" },
          [occurrence("component-use", ref(PAGE_DECL, "s8"))],
        ),
        mounted(card, wrapper, CARD_DECL, [
          occurrence("component-use", ref(PAGE_DECL, "s7")),
          occurrence("component-use", ref(PAGE_DECL, "s8")),
        ]),
      ],
      renderings: [intrinsic(CARD_DECL, "s2", card, "main/wrap/side/button")],
    });
    expect(countOf(join(fake), cardKey("s2", "s7"))).toBe("1 rendered");
    expect(countOf(join(fake), cardKey("s2", "s6"))).toBe("none observed");
  });
});

describe("bases", () => {
  const h1 = (basis: ObservationBasisV1, bases: ObservationBasisV1[] = [basis]) =>
    fakePage({
      basesList: bases,
      renderings: [intrinsic(PAGE_DECL, "s2", null, "main/h1", basis)],
    });

  it("joins a fact at the served client image or cursor", () => {
    expect(countOf(join(h1(PAGE)), pageKey("s2"))).toBe("1 rendered");
    expect(countOf(join(h1(SERVER)), pageKey("s2"))).toBe("1 rendered");
  });

  it("judges a fact at an older image or cursor with the same versionId basis-differs", () => {
    expect(countOf(join(h1(STALE_IMAGE)), pageKey("s2"))).toBe("rendered at another revision");
    expect(countOf(join(h1(STALE_SERVER)), pageKey("s2"))).toBe("rendered at another revision");
  });

  it("says so in the count when current and stale bases both render the site", () => {
    const page = h1(PAGE, [PAGE, STALE_SERVER]);
    page.renderings.push(intrinsic(PAGE_DECL, "s2", null, "main/h1-old", STALE_SERVER));
    expect(countOf(join(page), pageKey("s2"))).toBe("1 rendered, more at another revision");
  });

  it("judges a hydrated island's use basis-differs when only its instances name the server render that placed it", () => {
    // SSR island: the sidebar Card (s7) hydrated from the server render at STALE_SERVER. A region
    // delivery at SERVER then replaced every other row of that render, so `bases()` no longer
    // names STALE_SERVER; the island's client code still runs the older image.
    const oldPage = handle();
    const newPage = handle();
    const card = handle();
    const fake = fakePage({
      basesList: [STALE_IMAGE, SERVER],
      instancesList: [
        mounted(oldPage, null, PAGE_DECL, [], STALE_SERVER),
        mounted(
          card,
          oldPage,
          CARD_DECL,
          [occurrence("component-use", ref(PAGE_DECL, "s7"), STALE_SERVER)],
          STALE_IMAGE,
        ),
        mounted(newPage, null, PAGE_DECL, [], SERVER),
      ],
      renderings: [
        componentUse(PAGE_DECL, "s7", oldPage, "main/side", STALE_SERVER),
        intrinsic(CARD_DECL, "s2", card, "main/side/button", STALE_IMAGE),
        intrinsic(PAGE_DECL, "s2", null, "main/h1", SERVER),
      ],
    });
    const joins = join(fake);
    expect(countOf(joins, pageKey("s7"))).toBe("rendered at another revision");
    expect(projectionRowBasisDiffersV1(joins.get(pageKey("s7")))).toBe(true);
    expect(countOf(joins, cardKey("s2", "s7"))).toBe("rendered at another revision");
    // The re-delivered server row is current and offered.
    expect(countOf(joins, pageKey("s2"))).toBe("1 rendered");
    expect(projectionRowBasisDiffersV1(joins.get(pageKey("s2")))).toBe(false);
  });

  it("shows source only, with the reason, when the graph is not at the served release or nothing runs", () => {
    const page = h1(PAGE);
    expect(join(page, { ...SERVED, selector: selectorOf(2) as never }).get(pageKey("s2"))).toEqual({
      kind: "source-only",
      reason: "basis-differs",
    });
    expect(join(page, null).get(cardKey("s2", "s7"))).toEqual({
      kind: "source-only",
      reason: "basis-differs",
    });
    page.tracking = false;
    expect(join(page).get(pageKey("s2"))).toEqual({ kind: "source-only", reason: "tracking-off" });
    expect(join(undefined).get(pageKey("s2"))).toEqual({
      kind: "source-only",
      reason: "no-application",
    });
  });
});

describe("loops and regions", () => {
  it("shows a For with 20 items as one row with 20 renderings, and an empty list as none observed", () => {
    const { fake } = cardsPage(20);
    const joins = join(fake);
    expect(countOf(joins, pageKey("s6"))).toBe("20 rendered");
    expect(countOf(joins, cardKey("s1", "s6"))).toBe("20 rendered");
    const loop = joins.get(pageKey("s5"));
    expect(loop?.kind === "region" ? loop.roots.length : loop).toBe(20);
    const empty = join(cardsPage(0).fake);
    expect(countOf(empty, pageKey("s6"))).toBe("none observed");
    expect(countOf(empty, cardKey("s1", "s6"))).toBe("none observed");
    expect(empty.get(pageKey("s5"))).toEqual({ kind: "region", roots: [] });
  });

  it("refreshes a Show's outline through its descendants, without outlining a nested root twice", () => {
    const { fake, sidebar } = cardsPage(1);
    const before = join(fake);
    const outlineOf = (joins: typeof before, rowKey: string) =>
      projectionStructureOutlineV1(
        selectProjectionStructureRowV1<string>(STRUCTURE.rows.get(rowKey)!, {
          graph: null,
          page: "",
        }).selection,
        joins.get(rowKey),
      );
    expect(before.get(cardKey("s3", "s7"))).toEqual({ kind: "region", roots: [] });
    expect(countOf(before, cardKey("s4", "s7"))).toBe("none observed");
    expect(outlineOf(before, cardKey("s4", "s7"))).toEqual([]);
    expect(outlineOf(before, cardKey("s3", "s7"))).toEqual([]);
    // The branch appears: the Badge use renders, and inside it the Badge's span.
    const badge = handle();
    fake.instancesList.push(
      mounted(badge, sidebar, BADGE_DECL, [
        occurrence("component-use", ref(CARD_DECL, "s4")),
        occurrence("component-use", ref(PAGE_DECL, "s7")),
      ]),
    );
    fake.renderings.push(
      componentUse(CARD_DECL, "s4", sidebar, "main/side/badge"),
      intrinsic(BADGE_DECL, "s1", badge, "main/side/badge/span"),
    );
    const after = join(fake);
    expect(countOf(after, cardKey("s4", "s7"))).toBe("1 rendered");
    expect(countOf(after, badgeUse("s1"))).toBe("1 rendered");
    expect(after.get(cardKey("s3", "s7"))).toEqual({ kind: "region", roots: ["main/side/badge"] });
    // The For's Card did not render a Badge.
    expect(after.get(cardKey("s3", "s6"))).toEqual({ kind: "region", roots: [] });
    expect(outlineOf(after, cardKey("s4", "s7"))).toEqual([
      { roots: ["main/side/badge"], tone: "selected" },
    ]);
    expect(outlineOf(after, cardKey("s3", "s7"))).toEqual([
      { roots: ["main/side/badge"], tone: "selected" },
    ]);
  });
});
