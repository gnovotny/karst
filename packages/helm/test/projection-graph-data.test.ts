import { describe, expect, test } from "vitest";
import type {
  ApplicationEdgeV1,
  ApplicationGraphV1,
  ApplicationNodeIdV1,
  ApplicationRowV1,
} from "@karst/authoring-surface/application-projection-contract";

import {
  projectionCollapsedMembers,
  projectionCombosAround,
  projectionDrawing,
  projectionGraphData,
  projectionHollowCombos,
  projectionLabelScale,
  projectionNeighbourhood,
  projectionStretch,
  projectionStretched,
  projectionVisibleEdges,
} from "../src/panel/projection-graph-data";
import { indexProjectionGraph } from "../src/panel/projection-model";

const area = (slug: string, memberCount = 1): ApplicationRowV1 => ({
  id: `area:${slug}`,
  kind: "area",
  name: slug,
  memberCount,
});
const graphOf = (
  rows: readonly ApplicationRowV1[],
  edges: readonly ApplicationEdgeV1[],
): ApplicationGraphV1 => ({
  basis: { kind: "project" } as unknown as ApplicationGraphV1["basis"],
  rows,
  edges,
  modules: {},
});

// billing contains invoices; the invoice list (inferred) reads the invoices collection and uses
// a type; the orphan route has no area and links to the list.
const graph = graphOf(
  [
    area("billing", 3),
    area("invoices", 2),
    {
      id: "collection:invoices",
      kind: "collection",
      name: "invoices",
      area: "invoices",
      fields: [],
    },
    {
      id: "decl:list#InvoiceList",
      kind: "component",
      name: "InvoiceList",
      area: "invoices",
      areaInferred: { rule: "data-affinity", via: ["collection:invoices"] },
    },
    {
      id: "decl:list#InvoiceProps",
      kind: "code",
      name: "InvoiceProps",
      declaration: "type",
      area: "invoices",
    },
    { id: "decl:pay#Pay", kind: "data-operation", name: "Pay", area: "billing" },
    { id: "route:/orphan", kind: "route", name: "/orphan" },
  ],
  [
    { kind: "contains", from: "area:billing", to: "area:invoices" },
    { kind: "reads", from: "decl:list#InvoiceList", to: "collection:invoices" },
    { kind: "uses", from: "decl:list#InvoiceList", to: "decl:list#InvoiceProps" },
    { kind: "writes", from: "decl:pay#Pay", to: "collection:invoices" },
    { kind: "links-to", from: "route:/orphan", to: "decl:list#InvoiceList" },
    { kind: "uses", from: "route:/orphan", to: "decl:pay#Pay" },
    {
      kind: "relates",
      from: "collection:invoices",
      to: "collection:invoices",
      name: "parent",
      cardinality: "one",
    },
    {
      kind: "relates",
      from: "collection:invoices",
      to: "collection:invoices",
      name: "next",
      cardinality: "one",
    },
    { kind: "renders", from: "app", to: "route:/orphan" },
  ],
);

describe("projection graph data", () => {
  const data = projectionGraphData(indexProjectionGraph(graph));

  test("areas are open combos nested by parent area, closed when the person closed them; unassigned nodes have no combo", () => {
    expect(data.combos).toEqual([
      {
        id: "area:billing",
        combo: null,
        data: { kind: "area", label: "billing · 3" },
        style: { collapsed: false },
      },
      {
        id: "area:invoices",
        combo: "area:billing",
        data: { kind: "area", label: "invoices · 2" },
        style: { collapsed: false },
      },
    ]);
    const closed = projectionGraphData(indexProjectionGraph(graph), {
      closed: new Set(["area:invoices"]),
    });
    expect(closed.combos.map((combo) => [combo.id, combo.style.collapsed])).toEqual([
      ["area:billing", false],
      ["area:invoices", true],
    ]);
  });

  test("collapsed areas and expanded areas with nothing in them are hollow for the layout", () => {
    const withEmpty = graphOf(
      [...graph.rows, area("ledger", 0)],
      [...graph.edges, { kind: "contains", from: "area:billing", to: "area:ledger" }],
    );
    const opened = projectionGraphData(indexProjectionGraph(withEmpty), {
      closed: new Set(["area:invoices"]),
    });
    expect([...projectionHollowCombos(opened)]).toEqual(["area:invoices", "area:ledger"]);
  });

  test("members are nodes in their area's combo, styled by kind, inferred members marked; types are not drawn", () => {
    expect(data.nodes).toEqual([
      {
        id: "collection:invoices",
        combo: "area:invoices",
        data: { kind: "collection", name: "invoices", token: "tag-green", inferred: false },
      },
      {
        id: "decl:list#InvoiceList",
        combo: "area:invoices",
        data: { kind: "component", name: "InvoiceList", token: "tag-teal", inferred: true },
      },
      {
        id: "decl:pay#Pay",
        combo: "area:billing",
        data: { kind: "data-operation", name: "Pay", token: "tag-amber", inferred: false },
      },
      {
        id: "route:/orphan",
        combo: null,
        data: { kind: "route", name: "/orphan", token: "tag-blue", inferred: false },
      },
    ]);
    expect(data.parentOf.get("area:invoices")).toBe("area:billing");
    expect(data.parentOf.has("area:billing")).toBe(false);
    expect(data.parentOf.has("route:/orphan")).toBe(false);
  });

  test("edges are styled by kind; area nesting and edges to non-rows or types are not edges; repeated ids stay distinct", () => {
    expect(
      data.edges.map((edge) => [
        edge.id,
        edge.data.kind,
        edge.data.token,
        edge.data.dashed,
        edge.data.label,
      ]),
    ).toEqual([
      ["reads decl:list#InvoiceList collection:invoices", "reads", "tag-green", false, undefined],
      ["writes decl:pay#Pay collection:invoices", "writes", "tag-red", false, undefined],
      ["links-to route:/orphan decl:list#InvoiceList", "links-to", "tag-blue", true, undefined],
      ["uses route:/orphan decl:pay#Pay", "uses", "tag-gray", true, undefined],
      [
        "relates collection:invoices collection:invoices parent",
        "relates",
        "tag-purple",
        false,
        "parent",
      ],
      [
        "relates collection:invoices collection:invoices next",
        "relates",
        "tag-purple",
        false,
        "next",
      ],
    ]);
    const twice = projectionGraphData(
      indexProjectionGraph(graphOf(graph.rows, [graph.edges[1]!, graph.edges[1]!])),
    );
    expect(twice.edges.map((edge) => edge.id)).toEqual([
      "reads decl:list#InvoiceList collection:invoices",
      "reads decl:list#InvoiceList collection:invoices #1",
    ]);
  });

  test("a node in an unknown area is refused rather than drawn elsewhere", () => {
    const stray = graphOf([{ id: "route:/x", kind: "route", name: "/x", area: "gone" }], []);
    expect(() => projectionGraphData(indexProjectionGraph(stray))).toThrow(/unknown area gone/);
  });
});

describe("values", () => {
  const value = (name: string): ApplicationRowV1 => ({
    id: `decl:m#${name}`,
    kind: "code",
    name,
    declaration: "value",
  });
  const component = (name: string): ApplicationRowV1 => ({
    id: `decl:m#${name}`,
    kind: "component",
    name,
  });
  const linksOf = (rows: readonly ApplicationRowV1[], edges: readonly ApplicationEdgeV1[]) => {
    const data = projectionGraphData(indexProjectionGraph(graphOf(rows, edges)));
    return { nodes: data.nodes.map((node) => node.id), edges: data.edges.map((edge) => edge.id) };
  };
  const uses = (from: string, to: string): ApplicationEdgeV1 => ({
    kind: "uses",
    from: `decl:m#${from}`,
    to: `decl:m#${to}`,
  });

  test("are not drawn; a chain through them is one edge, a cycle of them ends", () => {
    expect(
      linksOf(
        [component("Screen"), component("ListTab"), value("TABS"), value("LIST"), value("alone")],
        [
          uses("Screen", "TABS"),
          uses("TABS", "LIST"),
          uses("LIST", "TABS"),
          uses("LIST", "ListTab"),
        ],
      ),
    ).toEqual({
      nodes: ["decl:m#Screen", "decl:m#ListTab"],
      edges: ["uses decl:m#Screen decl:m#ListTab"],
    });
  });

  test("a route table's link to a screen is left out where the start contains the route", () => {
    expect(
      linksOf(
        [
          component("App"),
          component("Home"),
          value("Router"),
          { id: "route:/", kind: "route", name: "/" },
        ],
        [
          { kind: "contains", from: "decl:m#App", to: "route:/" },
          { kind: "renders", from: "decl:m#App", to: "decl:m#Router" },
          { kind: "renders", from: "route:/", to: "decl:m#Home" },
          uses("Router", "Home"),
        ],
      ).edges,
    ).toEqual(["contains decl:m#App route:/", "renders route:/ decl:m#Home"]);
  });

  test("a link through them stays beside another path to the same end, and is drawn once", () => {
    const rows: ApplicationRowV1[] = [
      component("Screen"),
      component("Row"),
      component("Format"),
      value("api"),
      value("COLUMNS"),
      { id: "collection:tasks", kind: "collection", name: "tasks", fields: [] },
    ];
    expect(
      linksOf(rows, [
        { kind: "reads", from: "decl:m#Screen", to: "collection:tasks" },
        uses("Screen", "api"),
        { kind: "writes", from: "decl:m#api", to: "collection:tasks" },
        { kind: "renders", from: "decl:m#Screen", to: "decl:m#Row" },
        uses("Row", "Format"),
        uses("Screen", "COLUMNS"),
        uses("COLUMNS", "Format"),
      ]).edges,
    ).toEqual([
      "renders decl:m#Screen decl:m#Row",
      "uses decl:m#Row decl:m#Format",
      "writes decl:m#Screen collection:tasks",
      "uses decl:m#Screen decl:m#Format",
    ]);
    expect(
      linksOf(rows, [uses("Screen", "Row"), uses("Screen", "api"), uses("api", "Row")]).edges,
    ).toEqual(["uses decl:m#Screen decl:m#Row"]);
  });
});

describe("assemblies", () => {
  const assembly = (id: ApplicationNodeIdV1, area?: string): ApplicationRowV1 => ({
    id,
    kind: "assembly",
    name: "CRUD",
    ...(area === undefined ? {} : { area }),
    blueprint: { name: "CRUD", version: "1" },
    integrity: "clean",
  });
  const screen = (name: string, area?: string): ApplicationRowV1 => ({
    id: `decl:m#${name}`,
    kind: "screen",
    name,
    ...(area === undefined ? {} : { area }),
  });
  const collection = (name: string, area?: string): ApplicationRowV1 => ({
    id: `collection:${name}`,
    kind: "collection",
    name,
    ...(area === undefined ? {} : { area }),
    fields: [],
  });
  const contains = (from: ApplicationNodeIdV1, to: ApplicationNodeIdV1): ApplicationEdgeV1 => ({
    kind: "contains",
    from,
    to,
  });
  // The sales CRUD's record screen sits in billing.
  const indexed = indexProjectionGraph(
    graphOf(
      [
        area("sales"),
        area("billing"),
        assembly("a:deals", "sales"),
        collection("deals", "sales"),
        screen("DealList", "sales"),
        screen("DealPage", "billing"),
      ],
      [
        contains("a:deals", "collection:deals"),
        contains("a:deals", "decl:m#DealList"),
        contains("a:deals", "decl:m#DealPage"),
        { kind: "reads", from: "decl:m#DealList", to: "collection:deals" },
        { kind: "writes", from: "decl:m#DealList", to: "collection:deals" },
        { kind: "reads", from: "decl:m#DealPage", to: "collection:deals" },
      ],
    ),
  );
  const open = projectionGraphData(indexed);

  test("are open combos in their area holding their parts; a part in another area stays there, joined by a line", () => {
    expect(open.combos.at(-1)).toEqual({
      id: "a:deals",
      combo: "area:sales",
      data: { kind: "assembly", label: "CRUD · deals" },
      style: { collapsed: false },
    });
    expect(open.nodes.map((node) => [node.id, node.combo])).toEqual([
      ["collection:deals", "a:deals"],
      ["decl:m#DealList", "a:deals"],
      ["decl:m#DealPage", "area:billing"],
    ]);
    // A screen that reads and writes a collection has the write line only.
    expect(open.edges.map((edge) => edge.id)).toEqual([
      "contains a:deals decl:m#DealPage",
      "writes decl:m#DealList collection:deals",
      "reads decl:m#DealPage collection:deals",
    ]);
  });

  test("close when the person closes them; links then end at the box", () => {
    const closed = projectionGraphData(indexed, { closed: new Set(["a:deals"]) });
    expect(closed.combos.at(-1)?.style.collapsed).toBe(true);
    expect(projectionVisibleEdges(closed, new Set(["a:deals"])).map((edge) => edge.id)).toEqual([
      "contains a:deals decl:m#DealPage",
      "link decl:m#DealPage a:deals",
    ]);
  });

  test("are labelled by the blueprint alone with no collection or several", () => {
    const labelOf = (...names: string[]) =>
      projectionGraphData(
        indexProjectionGraph(
          graphOf(
            [assembly("a:x"), screen("Home"), ...names.map((name) => collection(name))],
            [
              contains("a:x", "decl:m#Home"),
              ...names.map((name) => contains("a:x", `collection:${name}`)),
            ],
          ),
        ),
      ).combos[0]?.data.label;
    expect([labelOf(), labelOf("deals"), labelOf("deals", "tasks")]).toEqual([
      "CRUD",
      "CRUD · deals",
      "CRUD",
    ]);
  });

  test("have no links through a value they contain", () => {
    const value: ApplicationRowV1 = {
      id: "decl:m#api",
      kind: "code",
      name: "api",
      declaration: "value",
    };
    const data = projectionGraphData(
      indexProjectionGraph(
        graphOf(
          [assembly("a:x"), value, collection("deals")],
          [
            contains("a:x", "decl:m#api"),
            contains("a:x", "collection:deals"),
            { kind: "writes", from: "decl:m#api", to: "collection:deals" },
          ],
        ),
      ),
    );
    expect(data.edges).toEqual([]);
  });

  test("selected, keep their parts and the parts' direct neighbours", () => {
    const around = projectionNeighbourhood(open, open.edges, "a:deals");
    expect([...around.elements].sort()).toEqual([
      "a:deals",
      "area:billing",
      "area:sales",
      "collection:deals",
      "decl:m#DealList",
      "decl:m#DealPage",
    ]);
    expect(around.edges.size).toBe(3);
  });
});

describe("visible edges", () => {
  const data = projectionGraphData(indexProjectionGraph(graph));
  const all = new Set(data.combos.map((combo) => combo.id));

  test("with every area collapsed, edges between areas are links counting them; edges inside one area are hidden", () => {
    // Every invoices edge sits inside billing, the outermost collapsed combo.
    expect(
      projectionVisibleEdges(data, all).map((edge) => [
        edge.source,
        edge.target,
        edge.data.kind,
        edge.data.label,
      ]),
    ).toEqual([["route:/orphan", "area:billing", "link", "2"]]);
  });

  test("expanded areas show their member edges, and links into a collapsed area inside them", () => {
    const visible = projectionVisibleEdges(data, new Set(["area:invoices"]));
    expect(
      visible.map((edge) => [edge.source, edge.target, edge.data.kind, edge.data.label]),
    ).toEqual([
      ["route:/orphan", "decl:pay#Pay", "uses", undefined],
      ["decl:pay#Pay", "area:invoices", "link", "1"],
      ["route:/orphan", "area:invoices", "link", "1"],
    ]);
    expect(projectionVisibleEdges(data, new Set())).toEqual(data.edges);
  });
});

describe("backward edges", () => {
  const rows = [...graph.rows];
  const linked = (kinds: readonly ("links-to" | "uses")[]) =>
    projectionVisibleEdges(
      projectionGraphData(
        indexProjectionGraph(
          graphOf(
            rows,
            kinds.map((kind) => ({ kind, from: "decl:pay#Pay", to: "route:/orphan" })),
          ),
        ),
      ),
      new Set(["area:billing"]),
    ).map((edge) => [edge.data.kind, edge.data.backward]);

  test("are links-to edges, and links standing for only those", () => {
    expect(linked(["links-to"])).toEqual([["link", true]]);
    expect(linked(["links-to", "uses"])).toEqual([["link", undefined]]);
  });
});

describe("drawing", () => {
  const drawingOf = (
    rows: readonly ApplicationRowV1[],
    edges: readonly ApplicationEdgeV1[],
    closed: ReadonlySet<string> = new Set(["area:invoices"]),
  ) =>
    projectionDrawing(projectionGraphData(indexProjectionGraph(graphOf(rows, edges)), { closed }));
  const before = drawingOf(graph.rows, graph.edges);
  const helper: ApplicationRowV1 = {
    id: "decl:list#format",
    kind: "code",
    name: "format",
    declaration: "function",
  };

  // The view keeps its picture when the key is the last one's: the fresh drawing must be the same.
  test.each([
    ["the same graph read again", structuredClone(graph.rows), structuredClone(graph.edges)],
    [
      "a node added inside a closed area",
      [...graph.rows, { ...helper, area: "invoices" }],
      graph.edges,
    ],
    ["a value added", [...graph.rows, { ...helper, declaration: "value" as const }], graph.edges],
  ])("has the last one's key only with its nodes, combos and edges: %s", (_, rows, edges) => {
    const fresh = drawingOf(rows, edges);
    expect(fresh.key).toBe(before.key);
    expect(fresh.nodes).toEqual(before.nodes);
    expect(fresh.combos).toEqual(before.combos);
    expect(fresh.edges).toEqual(before.edges);
    expect([...fresh.late].map((edge) => edge.id)).toEqual([...before.late].map((edge) => edge.id));
    for (const combo of fresh.combos)
      expect(fresh.hollow.has(combo.id)).toBe(before.hollow.has(combo.id));
  });

  test("has another key when a node, a label, an edge or an open combo differs", () => {
    const keys = [
      before,
      drawingOf([...graph.rows, helper], graph.edges),
      drawingOf(
        graph.rows.map((row) => (row.id === "decl:pay#Pay" ? { ...row, name: "Charge" } : row)),
        graph.edges,
      ),
      drawingOf(graph.rows, graph.edges.slice(0, 5)),
      drawingOf(graph.rows, graph.edges, new Set()),
    ].map((drawing) => drawing.key);
    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("collapsed members", () => {
  const data = projectionGraphData(indexProjectionGraph(graph));

  test("everything inside a collapsed combo, at any depth, and nothing outside one", () => {
    expect([...projectionCollapsedMembers(data, new Set(["area:billing"]))].sort()).toEqual([
      "area:invoices",
      "collection:invoices",
      "decl:list#InvoiceList",
      "decl:pay#Pay",
    ]);
    expect([...projectionCollapsedMembers(data, new Set(["area:invoices"]))].sort()).toEqual([
      "collection:invoices",
      "decl:list#InvoiceList",
    ]);
    expect(projectionCollapsedMembers(data, new Set()).size).toBe(0);
  });
});

describe("neighbourhood", () => {
  const data = projectionGraphData(indexProjectionGraph(graph));

  test("keeps the selected node, its direct edges' ends, those edges and their combos", () => {
    const around = projectionNeighbourhood(data, data.edges, "decl:pay#Pay");
    expect([...around.elements].sort()).toEqual(
      [
        "area:billing",
        "area:invoices",
        "collection:invoices",
        "decl:pay#Pay",
        "route:/orphan",
      ].sort(),
    );
    expect([...around.edges].sort()).toEqual([
      "uses route:/orphan decl:pay#Pay",
      "writes decl:pay#Pay collection:invoices",
    ]);
    expect(projectionCombosAround(data, "collection:invoices")).toEqual([
      "area:invoices",
      "area:billing",
    ]);
  });
});

describe("label scale", () => {
  test("keeps labels' screen size below zoom 1, in steps of 0.1, up to the cap", () => {
    expect([1, 2, 0.8, 0.5, 0.25, 0].map((zoom) => projectionLabelScale(zoom, 2))).toEqual([
      1, 1, 1.3, 2, 2, 1,
    ]);
    // Zooms within one step restyle nothing.
    expect(projectionLabelScale(0.78, 2)).toBe(projectionLabelScale(0.77, 2));
  });
});

describe("stretch", () => {
  // Three layers 100 apart, rows 0 to 400 apart: taller than a 2:1 canvas.
  const tall = new Map([
    ["a", [0, 200]],
    ["b", [100, 0]],
    ["c", [100, 400]],
    ["d", [200, 200]],
  ] as const);

  test("widens a layout taller than the canvas until it has the canvas's shape, within the cap", () => {
    const [x, y] = projectionStretch(tall, [1000, 500], [0, 0], 10);
    expect([x, y]).toEqual([4, 1]);
    expect(projectionStretched(tall, [x, y])).toEqual({
      a: [-300, 200],
      b: [100, 0],
      c: [100, 400],
      d: [500, 200],
    });
    expect(projectionStretch(tall, [1000, 500], [0, 0], 3)).toEqual([3, 1]);
  });

  test("counts the elements' own room, and heightens a layout wider than the canvas", () => {
    // (200x + 100) / (400 + 100) = 2
    expect(projectionStretch(tall, [1000, 500], [100, 100], 10)).toEqual([4.5, 1]);
    // (200 + 0) / (400y + 0) = 0.25
    expect(projectionStretch(tall, [250, 1000], [0, 0], 10)).toEqual([1, 2]);
  });

  test("leaves a layout of the canvas's shape, one element, or one line as it is", () => {
    expect(projectionStretch(tall, [200, 400], [0, 0], 10)).toEqual([1, 1]);
    expect(projectionStretch(new Map([["a", [0, 0]]]), [1000, 500], [0, 0], 10)).toEqual([1, 1]);
    const column = new Map([
      ["a", [0, 0]],
      ["b", [0, 100]],
    ] as const);
    expect(projectionStretch(column, [1000, 500], [0, 0], 10)).toEqual([1, 1]);
  });
});
