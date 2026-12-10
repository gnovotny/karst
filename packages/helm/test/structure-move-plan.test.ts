import { describe, expect, it } from "vitest";
import { formatAuthoredSiteHandle, type AuthoredDeclarationRef } from "@karst/atlas";
import {
  ownApplicationWriteRequestV1,
  type ApplicationElementSiteV1,
  type ApplicationGraphV1,
  type ApplicationNodeDetailV1,
  type ApplicationNodeIdV1,
  type ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { ApplicationElementFactsV1 } from "../src/projection-protocol";
import { indexProjectionGraph } from "../src/panel/projection-model";
import {
  buildProjectionStructureV1,
  projectionStructureRowKeyV1,
  type ProjectionStructureRowV1,
} from "../src/panel/projection-structure";
import {
  enterStructureMoveDefinitionModeV1,
  structureMoveDefinitionLabelV1,
  type StructureMoveDefinitionModeV1,
} from "../src/panel/structure-edit-plan";
import {
  planStructureMoveV1,
  STRUCTURE_MOVE_NOTICE_TEXT,
  structureMoveRefusalTextV1,
  type StructureMoveInputV1,
  type StructureMoveIntentV1,
  type StructureMovePlanV1,
} from "../src/panel/structure-move-plan";
import { basisOf } from "./projection-fixture";
import { declaration, el, keyOf, tag, use } from "./projection-structure-fixture";

/**
 *   App:  <main> s1 › <header> s2, <div> s3 › <p> s4 › <span> s5;
 *         {c && <aside> s6} (not direct), <footer> s7, <ul> s8 › <For> s9 › {(x) => <li> s10 › <b> s11},
 *         <Card> s12 › <i> s13, <table> s14 › <tr> s15, <input> s16, <Show> s17 › <section> s18,
 *         <li> s21, <> s19 › <em> s20, <Card> s23 › <div> s24, <table> s25 › <> s26 › <tr> s27,
 *         <article> s29 › <Card> s30, <div> s22; the section s18 holds <Hero> s28, a template
 *         instance's reference; the Card s12 is expanded
 *   Card:  <div> s1 › <button> s2, <Inner> s3
 *   Inner: <section> s1 › <em> s2
 *   Tree:  <ul> s1 › <li> s2, <Tree> s3, <li> s4 › <Tree> s5
 */
const APP = declaration("src/app.tsx", "App");
const CARD = declaration("src/card.tsx", "Card");
const INNER = declaration("src/inner.tsx", "Inner");
const TREE = declaration("src/tree.tsx", "Tree");
const ROWS: readonly ApplicationRowV1[] = [
  { id: "decl:app#App", kind: "screen", name: "App" },
  { id: "decl:card#Card", kind: "component", name: "Card" },
  { id: "decl:inner#Inner", kind: "component", name: "Inner" },
  { id: "decl:tree#Tree", kind: "component", name: "Tree" },
];
const GRAPH: ApplicationGraphV1 = {
  basis: basisOf(1),
  rows: ROWS,
  edges: [],
  modules: {
    app: "src/app.tsx",
    card: "src/card.tsx",
    inner: "src/inner.tsx",
    tree: "src/tree.tsx",
  },
};
const detail = (
  node: ApplicationNodeIdV1,
  elements: readonly ApplicationElementSiteV1[],
): ApplicationNodeDetailV1 => ({
  outcome: "read",
  node: ROWS.find((row) => row.id === node)!,
  edges: [],
  elements,
  sites: [],
});
/** The fixture's site under a roster id that element handles accept. */
const ROSTER = `b3:${"a".repeat(32)}` as const;
const site = (...args: Parameters<typeof el>): ApplicationElementSiteV1 => {
  const made = el(...args);
  return {
    ...made,
    address: { ...made.address, rosterId: ROSTER },
    ...(made.parent === undefined ? {} : { parent: { ...made.parent, rosterId: ROSTER } }),
  };
};
const DETAILS = new Map<ApplicationNodeIdV1, ApplicationNodeDetailV1>([
  [
    "decl:app#App",
    detail("decl:app#App", [
      site(APP, "s1", tag("main")),
      site(APP, "s2", tag("header"), "s1"),
      site(APP, "s3", tag("div"), "s1"),
      site(APP, "s4", tag("p"), "s3"),
      site(APP, "s5", tag("span"), "s4"),
      site(APP, "s6", tag("aside"), "s1", false),
      site(APP, "s7", tag("footer"), "s1"),
      site(APP, "s8", tag("ul"), "s1"),
      site(APP, "s9", { kind: "control-flow", binding: "For" }, "s8"),
      site(APP, "s10", tag("li"), "s9", false),
      site(APP, "s11", tag("b"), "s10"),
      site(APP, "s12", use(CARD), "s1"),
      site(APP, "s13", tag("i"), "s12"),
      site(APP, "s14", tag("table"), "s1"),
      site(APP, "s15", tag("tr"), "s14"),
      site(APP, "s16", tag("input"), "s1"),
      site(APP, "s17", { kind: "control-flow", binding: "Show" }, "s1"),
      site(APP, "s18", tag("section"), "s17"),
      site(APP, "s28", use(declaration("src/hero.tsx", "Hero")), "s18"),
      site(APP, "s21", tag("li"), "s1"),
      site(APP, "s19", { kind: "fragment" }, "s1"),
      site(APP, "s20", tag("em"), "s19"),
      site(APP, "s23", use(CARD), "s1"),
      site(APP, "s24", tag("div"), "s23"),
      site(APP, "s25", tag("table"), "s1"),
      site(APP, "s26", { kind: "fragment" }, "s25"),
      site(APP, "s27", tag("tr"), "s26"),
      site(APP, "s29", tag("article"), "s1"),
      site(APP, "s30", use(CARD), "s29"),
      site(APP, "s22", tag("div"), "s1"),
    ]),
  ],
  [
    "decl:card#Card",
    detail("decl:card#Card", [
      site(CARD, "s1", tag("div")),
      site(CARD, "s2", tag("button"), "s1"),
      site(CARD, "s3", use(INNER), "s1"),
    ]),
  ],
  [
    "decl:inner#Inner",
    detail("decl:inner#Inner", [
      site(INNER, "s1", tag("section")),
      site(INNER, "s2", tag("em"), "s1"),
    ]),
  ],
  [
    "decl:tree#Tree",
    detail("decl:tree#Tree", [
      site(TREE, "s1", tag("ul")),
      site(TREE, "s2", tag("li"), "s1"),
      site(TREE, "s3", use(TREE), "s1"),
      site(TREE, "s4", tag("li"), "s1"),
      site(TREE, "s5", use(TREE), "s4"),
    ]),
  ],
]);
const STRUCTURE = buildProjectionStructureV1({
  index: indexProjectionGraph(GRAPH),
  roots: ["decl:app#App", "decl:card#Card", "decl:inner#Inner", "decl:tree#Tree"],
  read: (node) => {
    const value = DETAILS.get(node);
    return value === undefined ? undefined : { phase: "ready", detail: value, more: "idle" };
  },
  expanded: new Set([projectionStructureRowKeyV1("decl:app#App", [], keyOf(APP, "s12"))]),
});
const rowOf = (owner: AuthoredDeclarationRef, siteId: string): ProjectionStructureRowV1 => {
  const siteKey = keyOf(owner, siteId);
  const found = [...STRUCTURE.rows.values()].find(
    (row) => row.chain.length === 0 && row.siteKey === siteKey,
  );
  if (found === undefined) throw new Error(`no row ${siteKey}`);
  return found;
};
const MAIN = rowOf(APP, "s1");
const HEADER = rowOf(APP, "s2");
const DIV = rowOf(APP, "s3");
const P = rowOf(APP, "s4");
const SPAN = rowOf(APP, "s5");
const ASIDE = rowOf(APP, "s6");
const FOOTER = rowOf(APP, "s7");
const LI = rowOf(APP, "s10");
const B = rowOf(APP, "s11");
const CARD_USE = rowOf(APP, "s12");
const TABLE = rowOf(APP, "s14");
const TR = rowOf(APP, "s15");
const INPUT = rowOf(APP, "s16");
const SECTION = rowOf(APP, "s18");
const STRAY_LI = rowOf(APP, "s21");
const FRAGMENT = rowOf(APP, "s19");
const EM = rowOf(APP, "s20");
const BLOCK_CARD = rowOf(APP, "s23");
const FRAGMENT_TR = rowOf(APP, "s27");
const HERO = rowOf(APP, "s28");
const LAST_DIV = rowOf(APP, "s22");
const CARD_DIV = rowOf(CARD, "s1");
const CARD_BUTTON = rowOf(CARD, "s2");
const CARD_INNER = rowOf(CARD, "s3");
const ARTICLE = rowOf(APP, "s29");
const INNER_SECTION = rowOf(INNER, "s1");
const INNER_EM = rowOf(INNER, "s2");
const TREE_UL = rowOf(TREE, "s1");
const TREE_LI = rowOf(TREE, "s2");
const TREE_USE = rowOf(TREE, "s3");
const TREE_NESTED_USE = rowOf(TREE, "s5");
/** The Card's root as the expansion of the Card use s12 shows it. */
const EXPANDED_CARD_DIV = STRUCTURE.rows.get(
  projectionStructureRowKeyV1("decl:app#App", [{ siteKey: keyOf(APP, "s12") }], keyOf(CARD, "s1")),
)!;

const handle = (row: ProjectionStructureRowV1) => formatAuthoredSiteHandle(row.site.address);

/** A row's facts: its tag from the head (a component use is a project component), holder from `direct`, rendering once. */
const factsOf = (
  row: ProjectionStructureRowV1,
  over: Partial<ApplicationElementFactsV1> = {},
): ApplicationElementFactsV1 => {
  const head = row.site.head;
  return {
    address: row.site.address,
    tag:
      head.kind === "intrinsic"
        ? { kind: "intrinsic", tag: head.tag }
        : head.kind === "component"
          ? {
              kind: "project",
              tag: head.binding.localName,
              component: { path: head.binding.modulePath, name: head.binding.localName },
            }
          : { kind: "unknown", tag: row.label.text },
    attributes: [],
    spread: false,
    content: { kind: "none" },
    holder:
      row.site.parent !== undefined && row.site.direct
        ? { kind: "element", parent: row.site.parent }
        : { kind: "other" },
    writable: true,
    executor: "esm",
    renderScope: { scope: "once" },
    slots: [],
    ...over,
  };
};

interface Options {
  readonly over?: ReadonlyMap<ProjectionStructureRowV1, Partial<ApplicationElementFactsV1>>;
  readonly unread?: readonly ProjectionStructureRowV1[];
  readonly failed?: readonly ProjectionStructureRowV1[];
  readonly mode?: StructureMoveDefinitionModeV1;
  readonly basisDiffers?: boolean;
  readonly catalogRoots?: StructureMoveInputV1["catalogRoots"];
  /** Every row whose facts the planner asked for. */
  readonly asked?: ProjectionStructureRowV1[];
}

function plan(
  source: ProjectionStructureRowV1,
  intent: StructureMoveIntentV1,
  options: Options = {},
): StructureMovePlanV1 {
  return planStructureMoveV1({
    source,
    intent,
    rows: STRUCTURE.rows,
    facts: (row) => {
      options.asked?.push(row);
      if (options.unread?.includes(row) === true) return { state: "unread" };
      if (options.failed?.includes(row) === true)
        return { state: "failed", message: "KST_SOURCE_OPERATION_INAPPLICABLE jsx-form" };
      return { state: "read", facts: factsOf(row, options.over?.get(row)) };
    },
    ...(options.mode === undefined ? {} : { mode: options.mode }),
    ...(options.basisDiffers === undefined ? {} : { basisDiffers: options.basisDiffers }),
    catalogRoots: options.catalogRoots ?? {},
  });
}

const to = (
  destination: ProjectionStructureRowV1,
  position: "first" | "last" | "before" | "after",
): StructureMoveIntentV1 => ({ kind: "to", destination, position });

const moved = (result: StructureMovePlanV1) => {
  if (result.kind !== "move") throw new Error(`expected a move, got ${JSON.stringify(result)}`);
  return result;
};
const reasonOf = (result: StructureMovePlanV1) =>
  result.kind === "not-offered" ? result.reason : result.kind;

describe("intents", () => {
  it("lowers each intent to its jsx.move entry, skipping siblings that are not direct", () => {
    // `up`, `down` and `into` step over the `aside` under `{c && …}`.
    expect(moved(plan(FOOTER, { kind: "up" }))).toEqual({
      kind: "move",
      operation: {
        kind: "jsx.move",
        target: handle(FOOTER),
        parent: handle(MAIN),
        placement: { kind: "before", sibling: handle(DIV) },
      },
      notice: "keeps-state",
      place: { row: FOOTER.key, placement: "beside" },
    });
    expect(moved(plan(DIV, { kind: "down" })).operation).toEqual({
      kind: "jsx.move",
      target: handle(DIV),
      parent: handle(MAIN),
      placement: { kind: "after", sibling: handle(FOOTER) },
    });
    expect(moved(plan(FOOTER, { kind: "into" }))).toEqual({
      kind: "move",
      operation: {
        kind: "jsx.move",
        target: handle(FOOTER),
        parent: handle(DIV),
        placement: { kind: "last" },
      },
      notice: "starts-fresh",
      place: { row: DIV.key, placement: "inside" },
    });
    expect(moved(plan(SPAN, { kind: "out" }))).toEqual({
      kind: "move",
      operation: {
        kind: "jsx.move",
        target: handle(SPAN),
        parent: handle(DIV),
        placement: { kind: "after", sibling: handle(P) },
      },
      notice: "starts-fresh",
      place: { row: P.key, placement: "beside" },
    });
    expect(moved(plan(FOOTER, to(SECTION, "first"))).operation).toEqual({
      kind: "jsx.move",
      target: handle(FOOTER),
      parent: handle(SECTION),
      placement: { kind: "first" },
    });
    expect(moved(plan(FOOTER, to(HEADER, "after"))).operation).toEqual({
      kind: "jsx.move",
      target: handle(FOOTER),
      parent: handle(MAIN),
      placement: { kind: "after", sibling: handle(HEADER) },
    });
  });

  it("emits entries application_write owns as they are", () => {
    const operations = [
      moved(plan(FOOTER, { kind: "up" })).operation,
      moved(plan(FOOTER, to(SECTION, "last"))).operation,
    ];
    expect(ownApplicationWriteRequestV1({ operations }).operations).toEqual(operations);
  });

  it("does not offer a source or a sibling that is not direct", () => {
    expect(reasonOf(plan(ASIDE, { kind: "up" }))).toBe("not-direct");
    expect(reasonOf(plan(ASIDE, to(SECTION, "first")))).toBe("not-direct");
    expect(plan(FOOTER, to(ASIDE, "before"))).toEqual({
      kind: "not-offered",
      reason: "sibling-not-direct",
      row: ASIDE.key,
    });
    expect(reasonOf(plan(FOOTER, to(LI, "after")))).toBe("sibling-not-direct");
  });

  it("does not offer up at the first direct sibling, down at the last, out of a returned root or a fragment source", () => {
    expect(reasonOf(plan(HEADER, { kind: "up" }))).toBe("first");
    expect(reasonOf(plan(HEADER, { kind: "into" }))).toBe("first");
    expect(reasonOf(plan(LAST_DIV, { kind: "down" }))).toBe("last");
    expect(reasonOf(plan(MAIN, { kind: "out" }))).toBe("root");
    // A child of the returned root has no parent's parent to land in.
    expect(reasonOf(plan(HEADER, { kind: "out" }))).toBe("parent-not-direct");
    expect(reasonOf(plan(CARD_DIV, { kind: "up" }))).toBe("root");
    expect(reasonOf(plan(FRAGMENT, { kind: "up" }))).toBe("fragment");
    // Out of an element that is not direct (the `For`'s `li`, a callback result).
    expect(reasonOf(plan(B, { kind: "out" }))).toBe("parent-not-direct");
    expect(reasonOf(plan(FOOTER, { kind: "down" }))).toBe("move");
    expect(reasonOf(plan(FOOTER, { kind: "up" }, { basisDiffers: true }))).toBe("basis-differs");
  });
});

describe("rows by key", () => {
  it("plans from a row equal by key to the current one, and refuses a row the tree no longer has", () => {
    const earlier = { ...FOOTER };
    expect(moved(plan(earlier, { kind: "down" })).operation).toEqual(
      moved(plan(FOOTER, { kind: "down" })).operation,
    );
    expect(moved(plan(earlier, { kind: "up" })).operation).toMatchObject({
      placement: { kind: "before", sibling: handle(DIV) },
    });
    expect(moved(plan(FOOTER, to({ ...SECTION }, "first"))).operation).toMatchObject({
      parent: handle(SECTION),
    });
    expect(plan({ ...FOOTER, key: "gone" }, { kind: "up" })).toEqual({
      kind: "not-offered",
      reason: "stale-row",
      row: "gone",
    });
    expect(reasonOf(plan(FOOTER, to({ ...SECTION, key: "gone" }, "first")))).toBe("stale-row");
    // A row of an earlier revision whose key the tree now has for another element (a renumber):
    // the key alone would land in that element.
    const renumbered = (row: ProjectionStructureRowV1): ProjectionStructureRowV1 => ({
      ...row,
      site: { ...row.site, address: { ...row.site.address, rosterId: `b3:${"b".repeat(32)}` } },
    });
    expect(plan(FOOTER, to(renumbered(SECTION), "first"))).toEqual({
      kind: "not-offered",
      reason: "stale-row",
      row: SECTION.key,
    });
    expect(reasonOf(plan(renumbered(FOOTER), { kind: "up" }))).toBe("stale-row");
  });
});

describe("fragments", () => {
  it("moves beside a fragment within one parent by either intent, and not out of a fragment", () => {
    // `up` from the `Card` after the fragment, and "before the fragment" from the footer.
    expect(moved(plan(BLOCK_CARD, { kind: "up" })).operation).toMatchObject({
      parent: handle(MAIN),
      placement: { kind: "before", sibling: handle(FRAGMENT) },
    });
    expect(moved(plan(FOOTER, to(FRAGMENT, "before"))).operation).toMatchObject({
      parent: handle(MAIN),
      placement: { kind: "before", sibling: handle(FRAGMENT) },
    });
    // From another parent the fragment's own scope is unreadable.
    expect(reasonOf(plan(SPAN, to(FRAGMENT, "before")))).toBe("fragment");
    const out = plan(EM, { kind: "out" });
    expect(out).toEqual({ kind: "not-offered", reason: "fragment-parent", row: FRAGMENT.key });
    expect(
      structureMoveRefusalTextV1(out as Extract<StructureMovePlanV1, { kind: "not-offered" }>),
    ).toMatch(/parent is a fragment/u);
  });

  it("checks beside a fragment's child against the element around the fragment", () => {
    // <table><><tr/></></table>: the children land in the table.
    expect(
      structureMoveRefusalTextV1(
        plan(LAST_DIV, to(FRAGMENT_TR, "after")) as Extract<
          StructureMovePlanV1,
          { kind: "not-offered" }
        >,
      ),
    ).toMatch(/<table> holds only/u);
    expect(moved(plan(TR, to(FRAGMENT_TR, "after"))).operation).toMatchObject({
      parent: handle(rowOf(APP, "s26")),
      placement: { kind: "after", sibling: handle(FRAGMENT_TR) },
    });
  });
});

describe("destinations", () => {
  it("takes the For's li and a returned root as first/last destinations", () => {
    expect(moved(plan(FOOTER, to(LI, "first"))).operation).toMatchObject({
      parent: handle(LI),
      placement: { kind: "first" },
    });
    expect(moved(plan(SPAN, to(MAIN, "first"))).operation).toMatchObject({
      parent: handle(MAIN),
      placement: { kind: "first" },
    });
    expect(moved(plan(FOOTER, to(CARD_DIV, "last"))).operation).toMatchObject({
      parent: handle(CARD_DIV),
      placement: { kind: "last" },
    });
  });

  it("does not place beside a sibling, or after a parent, whose holder is other", () => {
    expect(
      plan(FOOTER, to(HEADER, "after"), {
        over: new Map([[HEADER, { holder: { kind: "other" } }]]),
      }),
    ).toEqual({ kind: "not-offered", reason: "holder-other", row: HEADER.key });
    expect(
      plan(SPAN, { kind: "out" }, { over: new Map([[P, { holder: { kind: "other" } }]]) }),
    ).toEqual({ kind: "not-offered", reason: "holder-other", row: P.key });
  });

  it("does not offer into a control-flow or component row, a fragment, or the source itself", () => {
    // `into` from the stray `li` meets the `Show`; from the `table`, the `Card` use.
    expect(plan(STRAY_LI, { kind: "into" })).toEqual({
      kind: "not-offered",
      reason: "control-flow",
      row: rowOf(APP, "s17").key,
    });
    expect(plan(TABLE, { kind: "into" })).toEqual({
      kind: "not-offered",
      reason: "component",
      row: CARD_USE.key,
    });
    expect(reasonOf(plan(FOOTER, to(FRAGMENT, "first")))).toBe("fragment");
    expect(reasonOf(plan(DIV, to(SPAN, "last")))).toBe("self");
    expect(reasonOf(plan(DIV, to(DIV, "first")))).toBe("self");
    expect(reasonOf(plan(DIV, to(P, "before")))).toBe("self");
    expect(reasonOf(plan(DIV, to(DIV, "after")))).toBe("self");
  });

  it("does not offer a source or destination inside a template instance or carrying mount", () => {
    expect(
      plan(FOOTER, to(SECTION, "first"), { over: new Map([[SECTION, { instance: "kit-1" }]]) }),
    ).toEqual({ kind: "not-offered", reason: "instance", row: SECTION.key, instances: ["kit-1"] });
    expect(
      plan(FOOTER, to(SECTION, "first"), { over: new Map([[SECTION, { mount: "kit-2" }]]) }),
    ).toEqual({ kind: "not-offered", reason: "instance", row: SECTION.key, instances: ["kit-2"] });
    expect(
      plan(FOOTER, { kind: "up" }, { over: new Map([[FOOTER, { mount: "kit-2" }]]) }),
    ).toMatchObject({ reason: "instance", row: FOOTER.key });
    // Beside an instance's reference is outside it; beside an element inside one is not.
    expect(
      moved(plan(FOOTER, to(HERO, "after"), { over: new Map([[HERO, { mount: "hero-1" }]]) }))
        .operation,
    ).toMatchObject({
      parent: handle(SECTION),
      placement: { kind: "after", sibling: handle(HERO) },
    });
    expect(
      plan(FOOTER, to(HERO, "after"), {
        over: new Map([
          [HERO, { mount: "hero-1" }],
          [SECTION, { mount: "hero-0" }],
        ]),
      }),
    ).toEqual({ kind: "not-offered", reason: "instance", row: SECTION.key, instances: ["hero-0"] });
    expect(
      plan(FOOTER, to(HERO, "after"), { over: new Map([[HERO, { instance: "kit-3" }]]) }),
    ).toMatchObject({ reason: "instance", row: HERO.key, instances: ["kit-3"] });
    expect(
      plan(FOOTER, to(CARD_DIV, "first"), { over: new Map([[CARD_DIV, { writable: false }]]) }),
    ).toEqual({ kind: "not-offered", reason: "unwritable", row: CARD_DIV.key });
  });

  it("is checking while needed facts are unread, and not offered when a read refused", () => {
    const asked: ProjectionStructureRowV1[] = [];
    expect(plan(TABLE, { kind: "into" }, { unread: [TABLE, CARD_USE], asked })).toEqual({
      kind: "checking",
      rows: [TABLE.key, CARD_USE.key],
    });
    // A move within one parent reads only the source's facts.
    asked.length = 0;
    plan(FOOTER, { kind: "up" }, { asked });
    expect(asked).toEqual([FOOTER]);
    // A structural refusal reads nothing.
    asked.length = 0;
    plan(STRAY_LI, { kind: "into" }, { asked });
    expect(asked).toEqual([]);
    expect(plan(FOOTER, to(SECTION, "first"), { failed: [SECTION] })).toEqual({
      kind: "not-offered",
      reason: "facts-failed",
      row: SECTION.key,
      message: "KST_SOURCE_OPERATION_INAPPLICABLE jsx-form",
    });
  });
});

describe("recursion", () => {
  const recursive = (row: ProjectionStructureRowV1) => ({
    kind: "not-offered",
    reason: "recursive",
    row: row.key,
  });

  it("does not offer a place in the moved component's own definition, at any position", () => {
    for (const position of ["first", "last"] as const)
      expect(plan(BLOCK_CARD, to(CARD_DIV, position))).toEqual(recursive(CARD_DIV));
    for (const position of ["before", "after"] as const)
      expect(plan(BLOCK_CARD, to(CARD_BUTTON, position))).toEqual(recursive(CARD_DIV));
    // The same definition under another use's expansion; under its own expansion it is `self`.
    expect(plan(BLOCK_CARD, to(EXPANDED_CARD_DIV, "first"))).toEqual(recursive(EXPANDED_CARD_DIV));
    expect(reasonOf(plan(CARD_USE, to(EXPANDED_CARD_DIV, "first")))).toBe("self");
    // The tree decides it: no facts are read.
    const asked: ProjectionStructureRowV1[] = [];
    plan(BLOCK_CARD, to(CARD_DIV, "first"), { asked });
    expect(asked).toEqual([]);
  });

  it("does not offer a place in the definition of a component written inside the moved element", () => {
    expect(plan(ARTICLE, to(CARD_DIV, "first"))).toEqual(recursive(CARD_DIV));
    expect(plan(ARTICLE, to(CARD_BUTTON, "after"))).toEqual(recursive(CARD_DIV));
  });

  it("follows what the tree's rows show a definition renders, in that direction only", () => {
    // Card renders Inner, so Inner's elements would render Card.
    expect(plan(BLOCK_CARD, to(INNER_SECTION, "last"))).toEqual(recursive(INNER_SECTION));
    expect(plan(BLOCK_CARD, to(INNER_EM, "after"))).toEqual(recursive(INNER_SECTION));
    expect(plan(ARTICLE, to(INNER_SECTION, "first"))).toEqual(recursive(INNER_SECTION));
    // Inner renders no Card: its use may go anywhere in Card.
    expect(moved(plan(CARD_INNER, to(CARD_BUTTON, "last"))).operation).toMatchObject({
      parent: handle(CARD_BUTTON),
    });
  });

  it("does not offer another parent inside a recursive definition, and keeps a move within one parent", () => {
    expect(plan(TREE_USE, { kind: "into" })).toEqual(recursive(TREE_LI));
    expect(plan(TREE_NESTED_USE, { kind: "out" })).toEqual(recursive(TREE_UL));
    expect(plan(TREE_USE, to(TREE_LI, "first"))).toEqual(recursive(TREE_LI));
    // The element keeps its parent, so the definition renders what it rendered before.
    expect(moved(plan(TREE_USE, { kind: "up" })).notice).toBe("keeps-state");
    expect(moved(plan(TREE_USE, { kind: "down" })).notice).toBe("keeps-state");
    expect(moved(plan(TREE_USE, to(TREE_UL, "last"))).notice).toBe("keeps-state");
  });
});

describe("HTML nesting", () => {
  it("does not offer a div into a p, an li into an li, anything into an input, a component into a tr", () => {
    const nesting = (result: StructureMovePlanV1) => {
      expect(result.kind === "not-offered" && result.reason).toBe("content-model");
      return structureMoveRefusalTextV1(
        result as Extract<StructureMovePlanV1, { kind: "not-offered" }>,
      );
    };
    expect(nesting(plan(LAST_DIV, to(P, "first")))).toMatch(/ends a <p>/u);
    expect(nesting(plan(STRAY_LI, to(LI, "first")))).toMatch(/ends an <li>/u);
    expect(nesting(plan(FOOTER, to(INPUT, "first")))).toMatch(/<input> holds no content/u);
    expect(nesting(plan(CARD_USE, to(INPUT, "last")))).toMatch(/<input> holds no content/u);
    expect(nesting(plan(CARD_USE, to(TR, "last")))).toMatch(/<tr> holds only <td>, <th>/u);
    // Beside a `p`'s child the `p` is still the parent; an element inside the moved one counts too.
    expect(nesting(plan(LAST_DIV, to(SPAN, "after")))).toMatch(/ends a <p>/u);
    expect(nesting(plan(BLOCK_CARD, to(SPAN, "after")))).toBe(
      "HTML does not allow it there: the HTML parser ends a <p> where a block starts, so <div> would land after it.",
    );
  });

  it("reads a catalog component's elements from the catalog roots", () => {
    const catalog = (component: string): Partial<ApplicationElementFactsV1> => ({
      tag: { kind: "catalog", tag: component, component },
    });
    const catalogRoots = {
      Rows: { component: "Rows", childrenTag: "tbody" },
      Panel: { component: "Panel", rootTag: "div", rootPolymorphic: true },
    };
    // Into a catalog component whose children land in a `tbody`.
    expect(
      reasonOf(
        plan(FOOTER, to(CARD_USE, "first"), {
          over: new Map([[CARD_USE, catalog("Rows")]]),
          catalogRoots,
        }),
      ),
    ).toBe("content-model");
    // A catalog source that becomes a `div`, unless its use sets `as`.
    expect(
      reasonOf(
        plan(CARD_USE, to(P, "first"), {
          over: new Map([[CARD_USE, catalog("Panel")]]),
          catalogRoots,
        }),
      ),
    ).toBe("content-model");
    expect(
      reasonOf(
        plan(CARD_USE, to(P, "first"), {
          over: new Map([
            [
              CARD_USE,
              {
                ...catalog("Panel"),
                attributes: [{ name: "as", spreadAfter: false, value: "string", text: "span" }],
              },
            ],
          ]),
          catalogRoots,
        }),
      ),
    ).toBe("move");
  });
});

describe("scope and notice", () => {
  it("asks for a mode naming both definitions for a repeated end, then carries scope all", () => {
    const loop = new Map([[LI, { renderScope: { scope: "repeated", reason: "loop" } } as const]]);
    const first = plan(FOOTER, to(LI, "first"), { over: loop });
    if (first.kind !== "needs-mode") throw new Error(JSON.stringify(first));
    expect(first.ends.placement).toBe("inside");
    // App is the route component: its reference read proves no JSX use.
    const label = structureMoveDefinitionLabelV1(first.ends, {
      destination: { uses: [], complete: true },
    });
    expect(label.text).toBe("Edit definitions: App, once -> App, every item");
    const mode = enterStructureMoveDefinitionModeV1(first.ends, label);
    expect(mode).toEqual({
      source: { path: "src/app.tsx", name: "App" },
      destination: { path: "src/app.tsx", name: "App" },
      sourceScope: "once",
      destinationScope: "every-item",
      label: label.text,
      taken: "App, once -> App, every item",
    });
    expect(moved(plan(FOOTER, to(LI, "first"), { over: loop, mode })).operation).toEqual({
      kind: "jsx.move",
      target: handle(FOOTER),
      parent: handle(LI),
      placement: { kind: "first" },
      scope: "all",
    });

    // A repeated source: another pair, so the mode taken above does not cover it.
    const uses = new Map([
      [CARD_BUTTON, { renderScope: { scope: "repeated", reason: "uses" } } as const],
    ]);
    const card = plan(CARD_BUTTON, to(DIV, "last"), { over: uses, mode });
    if (card.kind !== "needs-mode") throw new Error(JSON.stringify(card));
    const twoUses = {
      uses: [
        { path: "src/app.tsx", line: 4, text: "<Card />" },
        { path: "src/app.tsx", line: 9, text: "<Card />" },
      ],
      complete: true,
    };
    const cardLabel = structureMoveDefinitionLabelV1(card.ends, { source: twoUses });
    expect(cardLabel.text).toBe("Edit definitions: Card, 2 uses -> App, once");
    const cardMode = enterStructureMoveDefinitionModeV1(card.ends, cardLabel);
    expect(
      moved(plan(CARD_BUTTON, to(DIV, "last"), { over: uses, mode: cardMode })).operation,
    ).toMatchObject({
      scope: "all",
    });
    // The reverse direction is another pair.
    expect(
      plan(FOOTER, to(CARD_DIV, "last"), {
        over: new Map([[CARD_DIV, { renderScope: { scope: "repeated", reason: "uses" } }]]),
        mode: cardMode,
      }).kind,
    ).toBe("needs-mode");
  });

  it("covers the ends' scopes as the label names them: the same definitions at another scope ask again", () => {
    const catalogCard = new Map([
      [CARD_USE, { tag: { kind: "catalog", tag: "Card", component: "Card" } } as const],
    ]);
    const inside = plan(FOOTER, to(CARD_USE, "first"), { over: catalogCard });
    if (inside.kind !== "needs-mode") throw new Error(JSON.stringify(inside));
    const label = structureMoveDefinitionLabelV1(inside.ends);
    expect(label.text).toBe("Edit definitions: App, once -> App, inside <Card>");
    const mode = enterStructureMoveDefinitionModeV1(inside.ends, label);
    expect(
      moved(plan(FOOTER, to(CARD_USE, "first"), { over: catalogCard, mode })).operation,
    ).toMatchObject({ scope: "all" });
    // App -> App again, but from an element of every item: not the pair the person confirmed.
    const loop = new Map<ProjectionStructureRowV1, Partial<ApplicationElementFactsV1>>([
      ...catalogCard,
      [FOOTER, { renderScope: { scope: "repeated", reason: "loop" } }],
    ]);
    const repeated = plan(FOOTER, to(CARD_USE, "first"), { over: loop, mode });
    if (repeated.kind !== "needs-mode") throw new Error(JSON.stringify(repeated));
    expect(
      structureMoveDefinitionLabelV1(repeated.ends, { source: { uses: [], complete: true } }).text,
    ).toBe("Edit definitions: App, every item -> App, inside <Card>");
    // A move the mode does not cover and that needs none carries no scope.
    expect(
      moved(plan(FOOTER, to(CARD_USE, "before"), { over: catalogCard, mode })).operation,
    ).not.toHaveProperty("scope");
  });

  it("names one definition once when both ends share it and its scope, and keeps the arrow otherwise", () => {
    const repeated = { renderScope: { scope: "repeated", reason: "uses" } } as const;
    const within = plan(CARD_BUTTON, to(CARD_DIV, "last"), {
      over: new Map([
        [CARD_BUTTON, repeated],
        [CARD_DIV, repeated],
      ]),
    });
    if (within.kind !== "needs-mode") throw new Error(JSON.stringify(within));
    const twoUses = {
      uses: [
        { path: "src/app.tsx", line: 4, text: "<Card />" },
        { path: "src/app.tsx", line: 9, text: "<Card />" },
      ],
      complete: true,
    };
    const label = structureMoveDefinitionLabelV1(within.ends, {
      source: twoUses,
      destination: twoUses,
    });
    expect(label.text).toBe("Edit definition: Card, 2 uses");
    expect(enterStructureMoveDefinitionModeV1(within.ends, label).label).toBe(label.text);
  });

  it("takes the destination scope inside the destination, or from the sibling beside it", () => {
    const catalogCard = new Map([
      [CARD_USE, { tag: { kind: "catalog", tag: "Card", component: "Card" } } as const],
    ]);
    // Inside a component, which decides how often it renders what it is handed: unproven.
    const inside = plan(FOOTER, to(CARD_USE, "first"), { over: catalogCard });
    if (inside.kind !== "needs-mode") throw new Error(JSON.stringify(inside));
    expect(structureMoveDefinitionLabelV1(inside.ends).text).toBe(
      "Edit definitions: App, once -> App, inside <Card>",
    );
    // Beside it, where it renders once.
    expect(
      moved(plan(FOOTER, to(CARD_USE, "before"), { over: catalogCard })).operation,
    ).not.toHaveProperty("scope");
    // Beside a repeated sibling, its scope decides.
    const beside = plan(FOOTER, to(CARD_BUTTON, "before"), {
      over: new Map([[CARD_BUTTON, { renderScope: { scope: "repeated", reason: "uses" } }]]),
    });
    if (beside.kind !== "needs-mode") throw new Error(JSON.stringify(beside));
    expect(beside.ends.placement).toBe("beside");
    expect(beside.ends.destination.address).toEqual(CARD_BUTTON.site.address);
  });

  it("says the element usually keeps its state within one parent and starts fresh across", () => {
    const within = moved(plan(FOOTER, to(HEADER, "before")));
    const across = moved(plan(FOOTER, to(SECTION, "last")));
    expect(within.notice).toBe("keeps-state");
    expect(STRUCTURE_MOVE_NOTICE_TEXT[within.notice]).toMatch(/usually keeps its state/u);
    expect(across.notice).toBe("starts-fresh");
    expect(STRUCTURE_MOVE_NOTICE_TEXT[across.notice]).toMatch(/starts fresh/u);
    // First or last of its own parent stays within it.
    expect(moved(plan(FOOTER, to(MAIN, "last"))).notice).toBe("keeps-state");
  });
});
