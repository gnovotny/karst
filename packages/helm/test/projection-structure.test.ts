import { describe, expect, it, test } from "vitest";
import type {
  ApplicationElementSiteV1,
  ApplicationNodeIdV1,
} from "@karst/authoring-surface/application-projection-contract";
import type { ApplicationReply } from "../src/panel/application-channel";
import type { ProjectionChannel } from "../src/panel/projection-channel";
import {
  buildProjectionStructureV1,
  projectionStructureRootsV1,
  projectionStructureSourceV1,
  projectionStructureRowKeyV1,
  type ProjectionStructureRowV1,
  type ProjectionStructureTreeV1,
} from "../src/panel/projection-structure";
import { createProjectionStore } from "../src/panel/projection-store";
import { basisOf, detailOf, graphReply, PANEL_LISTS, selectorOf } from "./projection-fixture";
import {
  BADGE_DECL,
  CARD_DECL,
  declaration,
  handle,
  INDEX,
  KIT_ROW_DECL,
  keyOf,
  mounted,
  PAGE,
  PAGE_DECL,
  readOf,
  ROW_DECL,
  SERVED,
  STALE_IMAGE,
  TREE_DECL,
} from "./projection-structure-fixture";

const PAGE_NODE = "decl:pages#Page" as const;
const build = (
  expanded: readonly string[] = [],
  roots: readonly ApplicationNodeIdV1[] = [PAGE_NODE],
  read = readOf(),
) => buildProjectionStructureV1({ index: INDEX, roots, read, expanded: new Set(expanded) });
const ready = (tree: ProjectionStructureTreeV1 | undefined) => {
  if (tree?.phase !== "ready") throw new Error(`tree is ${tree?.phase}`);
  return tree;
};
/** A row as text: its label and children, an expansion's rows behind `=`. */
const outline = (row: ProjectionStructureRowV1): unknown => {
  const expansion = row.expansion;
  const inner =
    expansion?.state === "expanded"
      ? { [`=${expansion.definition.declaration.localName}`]: expansion.rows.map(outline) }
      : expansion === undefined || expansion.state === "collapsed"
        ? {}
        : { [`=${expansion.state}`]: expansion.state === "stopped" ? expansion.reason : true };
  const children = row.children.map(outline);
  return children.length === 0 && Object.keys(inner).length === 0
    ? row.label.text
    : { [row.label.text]: [...children, ...(Object.keys(inner).length === 0 ? [] : [inner])] };
};
const pageKey = (siteId: string, chain: readonly string[] = []) =>
  projectionStructureRowKeyV1(
    PAGE_NODE,
    chain.map((siteKey) => ({ siteKey })),
    keyOf(PAGE_DECL, siteId),
  );

describe("a row's source (Open source, R8)", () => {
  const site = (container: ApplicationElementSiteV1["address"]["ref"]["container"], line: number) =>
    ({
      address: { rosterId: `b3:${"e".repeat(64)}`, ref: { container, siteId: "s1" } },
      head: { kind: "intrinsic", tag: "p" },
      direct: false,
      line,
    }) satisfies ApplicationElementSiteV1;
  const at = (...args: Parameters<typeof site>) => ({ key: "row", site: site(...args) });

  test("is its declaration's module or its module, at its start line", () => {
    expect(
      projectionStructureSourceV1(at({ kind: "declaration", declaration: CARD_DECL }, 12)),
    ).toEqual({ path: CARD_DECL.modulePath, line: 12 });
    expect(projectionStructureSourceV1(at({ kind: "module", modulePath: "src/a.tsx" }, 3))).toEqual(
      { path: "src/a.tsx", line: 3 },
    );
  });

  test("a site without authenticated source opens at the top", () => {
    expect(projectionStructureSourceV1(at({ kind: "module", modulePath: "src/a.tsx" }, 0))).toEqual(
      { path: "src/a.tsx", line: 0 },
    );
  });

  test("a selection followed across a save opens at the shown row's line, not the one it was read with", () => {
    const structure = build();
    const [key, row] = [...structure.rows][0]!;
    const followed = { key, site: { ...row.site, line: row.site.line + 7 } };
    expect(projectionStructureSourceV1(followed, structure).line).toBe(row.site.line);
    // A row the shown tree does not have keeps its own line.
    expect(projectionStructureSourceV1({ ...followed, key: "gone" }, structure).line).toBe(
      row.site.line + 7,
    );
  });
});

describe("structure tree from source", () => {
  it("nests rows by parent and keeps two equal intrinsic elements as two rows", () => {
    const structure = build();
    const [own] = ready(structure.trees[0]).groups;
    expect(own?.own).toBe(true);
    expect(own?.label).toBe("Page");
    expect(own?.rows.map(outline)).toEqual([
      {
        main: [
          "h1",
          "li",
          "li",
          { For: ["Card"] },
          "Card",
          { Wrapper: ["b"] },
          { Panel: ["i", { "=stopped": "package" }] },
          "Row",
          "KitRow",
          { "props.icon": [{ "=stopped": "dynamic" }] },
        ],
      },
    ]);
    const [first, second] = [pageKey("s3"), pageKey("s4")].map((key) => structure.rows.get(key));
    expect(first?.label).toEqual(second?.label);
    expect(first?.key).not.toBe(second?.key);
    expect(first?.parent).toBe(pageKey("s1"));
    expect(structure.rows.get(pageKey("s14"))?.label).toEqual({
      text: "props.icon",
      dynamic: true,
    });
    expect(structure.needs).toEqual([]);
  });

  it("forms its own group for a component-scoped declaration and for a template member", () => {
    const groups = ready(build([], ["decl:pages#Page", "decl:kit#Kit"]).trees[1]).groups;
    expect(groups.map((group) => [group.label, group.own, group.rows.map(outline)])).toEqual([
      ["Kit", true, ["div"]],
      ["KitRow", false, ["td"]],
    ]);
    const page = ready(build().trees[0]).groups;
    expect(page.map((group) => group.label)).toEqual(["Page", "Row"]);
    expect(page[1]?.container).toEqual({ kind: "declaration", declaration: ROW_DECL });
  });

  it("expands a component use behind its definition, apart for each use", () => {
    const structure = build([pageKey("s6"), pageKey("s7")]);
    const forCard = structure.rows.get(pageKey("s6"));
    const sidebar = structure.rows.get(pageKey("s7"));
    expect(outline(forCard!)).toEqual({
      Card: [{ "=Card": [{ div: ["button", { Show: ["Badge"] }] }] }],
    });
    const button = (use: string) =>
      structure.rows.get(
        projectionStructureRowKeyV1(
          PAGE_NODE,
          [{ siteKey: keyOf(PAGE_DECL, use) }],
          keyOf(CARD_DECL, "s2"),
        ),
      );
    expect(button("s6")?.chain.map((link) => [link.node, link.declaration])).toEqual([
      ["decl:cards#Card", CARD_DECL],
    ]);
    expect(button("s6")?.key).not.toBe(button("s7")?.key);
    expect(sidebar?.expansion?.state).toBe("expanded");
    // The top rows of an expansion have the use as their tree parent.
    expect(
      structure.rows.get(
        projectionStructureRowKeyV1(
          PAGE_NODE,
          [{ siteKey: keyOf(PAGE_DECL, "s6") }],
          keyOf(CARD_DECL, "s1"),
        ),
      )?.parent,
    ).toBe(pageKey("s6"));
  });

  it("expands a member's use from its instance root's read, and a component-scoped use from the read that lists it", () => {
    const unread = build(
      [pageKey("s13"), pageKey("s12")],
      [PAGE_NODE],
      readOf(new Set([PAGE_NODE])),
    );
    expect(unread.rows.get(pageKey("s13"))?.expansion).toEqual({ state: "loading" });
    expect(unread.needs).toEqual(["decl:kit#Kit"]);
    const structure = build([pageKey("s13"), pageKey("s12")]);
    const member = structure.rows.get(pageKey("s13"))?.expansion;
    expect(
      member?.state === "expanded" ? [member.definition, member.rows.map(outline)] : member,
    ).toEqual([{ node: "decl:kit#Kit", declaration: KIT_ROW_DECL }, ["td"]]);
    const scoped = structure.rows.get(pageKey("s12"))?.expansion;
    expect(
      scoped?.state === "expanded" ? [scoped.definition.node, scoped.rows.map(outline)] : scoped,
    ).toEqual([PAGE_NODE, ["tr"]]);
  });

  it("settles a possible member before offering it: a package use is never expandable, a member without elements is", () => {
    // Page renders the Kit instance root, so Panel could be one of its members until Kit is read.
    const unread = build([], [PAGE_NODE], readOf(new Set([PAGE_NODE])));
    expect(unread.rows.get(pageKey("s10"))?.expansion).toEqual({ state: "loading" });
    expect(build().rows.get(pageKey("s10"))?.expansion).toEqual({
      state: "stopped",
      reason: "package",
    });
    // A member of the holder's own instance with no elements: no group lists it, its root's members do.
    const kit = "decl:kit#Kit" as const;
    const kitRead = readOf()(kit)!;
    const emptyMember: ApplicationElementSiteV1 = {
      address: {
        rosterId: `b3:${"e".repeat(64)}`,
        ref: {
          container: { kind: "declaration", declaration: declaration("src/kit.tsx", "Kit") },
          siteId: "s2",
        },
      },
      head: { kind: "component", binding: declaration("src/kit/row.tsx", "KitRow") },
      direct: false,
      line: 2,
    };
    const withUse = (node: ApplicationNodeIdV1) =>
      node === kit && kitRead.phase === "ready"
        ? {
            ...kitRead,
            detail: {
              ...kitRead.detail,
              elements: kitRead.detail
                .elements!.filter(
                  (site) => site.head.kind !== "intrinsic" || site.head.tag !== "td",
                )
                .concat(emptyMember),
            },
          }
        : readOf()(node);
    const key = projectionStructureRowKeyV1(
      kit,
      [],
      keyOf(declaration("src/kit.tsx", "Kit"), "s2"),
    );
    const expanded = build([key], [kit], withUse).rows.get(key)?.expansion;
    expect(
      expanded?.state === "expanded" ? [expanded.definition, expanded.rows] : expanded,
    ).toEqual([{ node: kit, declaration: KIT_ROW_DECL }, []]);
  });

  it("stops a recursive component and does not expand a package component", () => {
    const tree = "decl:cards#Tree" as const;
    const structure = build(
      [projectionStructureRowKeyV1(tree, [], keyOf(TREE_DECL, "s2"))],
      [tree],
    );
    expect(ready(structure.trees[0]).groups[0]?.rows.map(outline)).toEqual([
      { ul: [{ Tree: [{ "=stopped": "recursive" }] }] },
    ]);
    // Asked to expand, a package use still reads nothing and stays stopped.
    const panel = build([pageKey("s10")]);
    expect(panel.rows.get(pageKey("s10"))?.expansion).toEqual({
      state: "stopped",
      reason: "package",
    });
    expect(panel.needs).toEqual([]);
    // A project declaration that is no component (`const styles = …`).
    const elements = readOf()(PAGE_NODE)!;
    const styled: ApplicationElementSiteV1 = {
      address: {
        rosterId: `b3:${"e".repeat(64)}`,
        ref: { container: { kind: "declaration", declaration: PAGE_DECL }, siteId: "s20" },
      },
      head: { kind: "component", binding: declaration("src/pages.tsx", "styles") },
      direct: false,
      line: 20,
    };
    const withStyled = (node: ApplicationNodeIdV1) =>
      node === PAGE_NODE && elements.phase === "ready"
        ? {
            ...elements,
            detail: { ...elements.detail, elements: [...elements.detail.elements!, styled] },
          }
        : readOf()(node);
    expect(build([], [PAGE_NODE], withStyled).rows.get(pageKey("s20"))?.expansion).toEqual({
      state: "stopped",
      reason: "not-component",
    });
  });
});

describe("structure roots", () => {
  const page = (instances: ReturnType<typeof mounted>[]) => ({
    tracking: true,
    instances: () => instances,
  });
  const roots = (observation: ReturnType<typeof page> | undefined, served = SERVED) =>
    projectionStructureRootsV1({ index: INDEX, observation, served, selected: "decl:cards#Card" });

  it("takes the page's mounted route and entry components when the bases agree", () => {
    const root = handle();
    expect(
      roots(
        page([
          mounted(root, null, PAGE_DECL, []),
          mounted(handle(), root, CARD_DECL, [
            {
              kind: "component-use",
              basis: PAGE,
              site: { container: { kind: "declaration", declaration: PAGE_DECL }, siteId: "s7" },
            },
          ]),
        ]),
      ),
    ).toEqual({ source: "page", nodes: ["decl:pages#Page"] });
  });

  it("takes route components beside the entry, once each; a component `<Dynamic>` mounts is none", () => {
    // A router renders Card as `<Wrapper s8>`'s children: its path starts at the wrapper's use.
    // `<Dynamic s9 component={Badge}>` mounts Badge without a use of its own either.
    const entry = handle();
    const at = (siteId: string) => [
      {
        kind: "component-use" as const,
        basis: PAGE,
        site: { container: { kind: "declaration" as const, declaration: PAGE_DECL }, siteId },
      },
    ];
    const routed = () => mounted(handle(), entry, CARD_DECL, at("s8"), PAGE, null, "route");
    const dynamic = mounted(handle(), entry, BADGE_DECL, at("s9"), PAGE, null, "other");
    expect(roots(page([mounted(entry, null, PAGE_DECL, []), routed(), dynamic, routed()]))).toEqual(
      { source: "page", nodes: ["decl:pages#Page", "decl:cards#Card"] },
    );
  });

  it("says why a mounted root is left out beside the roots it keeps", () => {
    // A layout still at the predecessor's client image, and an entry component that is no node.
    const layout = mounted(handle(), null, CARD_DECL, [], STALE_IMAGE);
    const entry = mounted(handle(), null, declaration("src/pages.tsx", "styles"), []);
    expect(roots(page([layout, entry, mounted(handle(), null, PAGE_DECL, [])]))).toEqual({
      source: "page",
      nodes: ["decl:pages#Page"],
      omitted: ["basis-differs", "no-root"],
    });
  });

  it("falls back to the outline selection when the basis check fails or a path ends early", () => {
    const root = mounted(handle(), null, PAGE_DECL, []);
    expect(roots(page([root]), { ...SERVED, selector: selectorOf(2) as never })).toEqual({
      source: "outline",
      nodes: ["decl:cards#Card"],
      reason: "basis-differs",
    });
    expect(roots(page([mounted(handle(), null, PAGE_DECL, [], STALE_IMAGE)]))).toEqual({
      source: "outline",
      nodes: ["decl:cards#Card"],
      reason: "basis-differs",
    });
    expect(roots(page([mounted(handle(), null, PAGE_DECL, [], PAGE, "use-unavailable")]))).toEqual({
      source: "outline",
      nodes: ["decl:cards#Card"],
      reason: "no-root",
    });
    expect(roots(undefined)).toEqual({
      source: "outline",
      nodes: ["decl:cards#Card"],
      reason: "no-application",
    });
    expect(roots({ ...page([root]), tracking: false })).toEqual({
      source: "outline",
      nodes: ["decl:cards#Card"],
      reason: "tracking-off",
    });
  });
});

describe("structure reads through the store", () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
  const NODE = "decl:billing/invoice#Invoice" as const;
  const INVOICE = {
    scope: "module",
    modulePath: "src/billing/invoice.tsx",
    localName: "Invoice",
  } as const;
  const element = (siteId: string, name: string): ApplicationElementSiteV1 => ({
    address: {
      rosterId: `b3:${"e".repeat(64)}`,
      ref: { container: { kind: "declaration", declaration: INVOICE }, siteId },
    },
    head: { kind: "intrinsic", tag: name },
    direct: false,
    line: 1,
  });

  /** A store whose detail reads wait until the test answers them. */
  function harness() {
    let seq = 1;
    let graphFails = false;
    const pending: {
      request: { node: string; cursor?: string };
      answer: (reply: ApplicationReply<never>) => void;
    }[] = [];
    let listener: ((status: { latest: ReturnType<typeof selectorOf> | null }) => void) | undefined;
    const channel: ProjectionChannel = {
      graph: async () =>
        graphFails
          ? { kind: "unknown", message: "graph offline" }
          : { kind: "served", value: graphReply(seq) },
      read: (request) =>
        new Promise((answer) => {
          pending.push({ request: request as never, answer: answer as never });
        }),
      write: async () => {
        throw new Error("no writes");
      },
      element: async () => ({ kind: "unavailable" }),
      catalog: async () => ({ kind: "unavailable" }),
      rebase: async () => ({ kind: "unavailable" }),
      check: async () => ({ kind: "unavailable" }),
    };
    const store = createProjectionStore({
      channel,
      status: {
        subscribe: (next) => {
          listener = next;
          return () => {};
        },
      },
    });
    const answer = (
      at: number,
      elements: readonly ApplicationElementSiteV1[],
      cursor?: string,
      locals?: readonly string[],
    ) => {
      const next = pending.shift()!;
      const page = {
        ...detailOf(NODE, [], cursor),
        elements,
        ...(locals === undefined
          ? {}
          : {
              locals: locals.map((name) => ({
                address: element("s9", "x").address,
                names: [name],
              })),
            }),
      };
      next.answer({
        kind: "served",
        value: { revision: 1, outcome: "read", basis: basisOf(at), result: page },
      } as never);
    };
    return {
      store,
      pending,
      answer,
      accept: (next: number) => {
        seq = next;
        listener?.({ latest: selectorOf(next) });
      },
      moveHead: (next: number) => {
        seq = next;
      },
      failGraph: (fails: boolean) => {
        graphFails = fails;
      },
    };
  }
  const tree = (h: ReturnType<typeof harness>) =>
    buildProjectionStructureV1({
      index: h.store.view()!.index,
      roots: [NODE],
      read: h.store.detail,
      expanded: new Set(),
    });

  test("an edge-only first page shows the node loading, and its elements once the last page is read", async () => {
    const h = harness();
    await settle();
    expect(tree(h).needs).toEqual([NODE]);
    expect(h.store.readFully(NODE)).toBe(true);
    expect(h.store.readFully("decl:nowhere#X")).toBe(false);
    h.answer(1, [], "ap1_next");
    await settle();
    expect(h.pending.map((entry) => entry.request)).toEqual([
      { node: NODE, ...PANEL_LISTS, cursor: "ap1_next" },
    ]);
    expect(tree(h).trees).toEqual([{ node: NODE, phase: "loading" }]);
    h.answer(1, [element("s1", "table")]);
    await settle();
    expect(ready(tree(h).trees[0]).groups[0]?.rows.map((row) => row.label.text)).toEqual(["table"]);
    expect(tree(h).needs).toEqual([]);
  });

  test("a basis change between pages discards the late page, and the node is read again at the new basis", async () => {
    const h = harness();
    await settle();
    h.store.readFully(NODE);
    h.answer(1, [element("s1", "old")], "ap1_next");
    await settle();
    h.accept(2);
    await settle();
    // The page of basis 1 answers after the graph moved to basis 2.
    h.answer(1, [element("s2", "late")]);
    await settle();
    expect(h.store.detail(NODE)).toBeUndefined();
    expect(tree(h).needs).toEqual([NODE]);
    h.store.readFully(NODE);
    h.answer(2, [element("s1", "new")]);
    await settle();
    expect(ready(tree(h).trees[0]).groups[0]?.rows.map((row) => row.label.text)).toEqual(["new"]);
  });

  test("a node read at another basis while the graph cannot be read again fails, and Retry reads it", async () => {
    const h = harness();
    await settle();
    h.store.readFully(NODE);
    h.failGraph(true);
    h.answer(2, [element("s1", "newer")]);
    await settle();
    expect(tree(h).trees).toEqual([{ node: NODE, phase: "failed", message: "graph offline" }]);
    h.failGraph(false);
    h.moveHead(1);
    h.store.retryDetail(NODE);
    h.answer(1, [element("s1", "table")]);
    await settle();
    expect(ready(tree(h).trees[0]).groups[0]?.rows.map((row) => row.label.text)).toEqual(["table"]);
  });

  test("later pages' locals join the node's like its elements", async () => {
    const h = harness();
    await settle();
    h.store.readFully(NODE);
    h.answer(1, [], "ap1_next", ["first"]);
    await settle();
    h.answer(1, [], undefined, ["second"]);
    await settle();
    const entry = h.store.detail(NODE);
    expect(
      entry?.phase === "ready" ? entry.detail.locals?.map((local) => local.names[0]) : entry,
    ).toEqual(["first", "second"]);
  });

  test("a failed page fails the node until it is retried", async () => {
    const h = harness();
    await settle();
    h.store.readFully(NODE);
    h.answer(1, [], "ap1_next");
    await settle();
    h.pending.shift()!.answer({ kind: "unknown", message: "offline" });
    await settle();
    expect(tree(h).trees).toEqual([{ node: NODE, phase: "failed", message: "offline" }]);
    h.store.readFully(NODE);
    expect(h.pending).toEqual([]);
    h.store.retryDetail(NODE);
    h.answer(1, [element("s1", "table")]);
    await settle();
    expect(ready(tree(h).trees[0]).groups[0]?.rows.map((row) => row.label.text)).toEqual(["table"]);
  });
});
