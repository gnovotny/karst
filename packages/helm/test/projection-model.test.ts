import { describe, expect, test } from "vitest";
import type { ApplicationRowV1 } from "@karst/authoring-surface/application-projection-contract";
import {
  acceptOperations,
  buildProjectionOutline,
  filterProjectionOutline,
  foldProjectionBranch,
  indexProjectionGraph,
  NO_PROJECTION_FOLDS,
  keptSelection,
  projectionAskDroppedText,
  projectionBasisKey,
  projectionBranchOpen,
  projectionChipNodes,
  projectionGroupFold,
  projectionModulePath,
  projectionRelationships,
  projectionRelationshipStartsOpen,
  PROJECTION_RELATIONSHIP_FOLD_AT,
  PROJECTION_TOP_FOLD,
  PROJECTION_UNASSIGNED_FOLD,
  projectionRepairRows,
  type ProjectionAreaBranch,
  type ProjectionOutline,
  type ProjectionRepair,
} from "../src/panel/projection-model";
import { basisOf, DIAGNOSTICS, EDGES, graphOf, ROWS } from "./projection-fixture";

/** The outline as names: each area's groups as `kind: names`, children nested. */
const shape = (outline: ProjectionOutline) => {
  const branch = (at: ProjectionAreaBranch): unknown => ({
    [at.slug]: [
      ...at.groups.map((group) => `${group.kind}: ${group.rows.map((row) => row.name).join(", ")}`),
      ...at.children.map(branch),
    ],
  });
  return {
    areas: outline.areas.map(branch),
    unassigned: outline.unassigned.map(
      (group) => `${group.kind}: ${group.rows.map((row) => row.name).join(", ")}`,
    ),
  };
};

describe("projection outline", () => {
  const index = indexProjectionGraph(graphOf(1));

  test("areas nest by contains edges, members sit under their innermost area by group, and the rest is unassigned", () => {
    const outline = buildProjectionOutline(index);
    expect(outline.hasAreas).toBe(true);
    expect(shape(outline)).toEqual({
      areas: [
        {
          billing: [
            "route: /",
            "component: Invoice",
            "function: total",
            "type: InvoiceProps",
            { ledger: ["component: Entry"] },
          ],
        },
        { customer: ["component: Card", "value: cardStyle"] },
        { customers: ["collection: customers", "assembly: Customer list", "component: List"] },
      ],
      unassigned: ["component: App, Badge"],
    });
  });

  test("without areas, every node is unassigned and code splits by what it declares", () => {
    const rows: ApplicationRowV1[] = [
      { id: "decl:a#Props", kind: "code", name: "Props", declaration: "type" },
      { id: "decl:a#format", kind: "code", name: "format", declaration: "function" },
      { id: "decl:a#Store", kind: "code", name: "Store", declaration: "class" },
      { id: "decl:a#LIMIT", kind: "code", name: "LIMIT", declaration: "value" },
      { id: "decl:a#App", kind: "component", name: "App" },
      { id: "route:/", kind: "route", name: "/" },
    ];
    const outline = buildProjectionOutline(indexProjectionGraph(graphOf(1, rows, [])));
    expect(outline.hasAreas).toBe(false);
    expect(shape(outline)).toEqual({
      areas: [],
      unassigned: [
        "route: /",
        "component: App",
        "function: format",
        "value: LIMIT",
        "class: Store",
        "type: Props",
      ],
    });
    expect(filterProjectionOutline(outline, "app").hasAreas).toBe(false);
  });

  test("an area no root reaches is listed as a root, not dropped", () => {
    const rows: ApplicationRowV1[] = [
      { id: "area:a", kind: "area", name: "A", memberCount: 0 },
      { id: "area:b", kind: "area", name: "B", memberCount: 0 },
    ];
    const cyclic = indexProjectionGraph(
      graphOf(1, rows, [
        { kind: "contains", from: "area:a", to: "area:b" },
        { kind: "contains", from: "area:b", to: "area:a" },
      ]),
    );
    expect(shape(buildProjectionOutline(cyclic)).areas).toEqual([{ a: [{ b: [] }] }]);
  });

  test("the filter matches names and ids; a matching area keeps its branch", () => {
    const outline = buildProjectionOutline(index);
    expect(shape(filterProjectionOutline(outline, "#INV"))).toEqual({
      areas: [{ billing: ["component: Invoice", "type: InvoiceProps"] }],
      unassigned: [],
    });
    expect(shape(filterProjectionOutline(outline, "lib/badge"))).toEqual({
      areas: [],
      unassigned: ["component: Badge"],
    });
    expect(shape(filterProjectionOutline(outline, "entry"))).toEqual({
      areas: [{ billing: [{ ledger: ["component: Entry"] }] }],
      unassigned: [],
    });
    expect(shape(filterProjectionOutline(outline, "ledger")).areas).toEqual([
      { billing: [{ ledger: ["component: Entry"] }] },
    ]);
    expect(shape(filterProjectionOutline(outline, "billing")).areas).toEqual([
      shape(outline).areas[0],
    ]);
    expect(filterProjectionOutline(outline, "  ")).toBe(outline);
  });

  test("Types start folded and every other branch open; a fold turns each from where it started", () => {
    const types = projectionGroupFold("billing", "type");
    const functions = projectionGroupFold(PROJECTION_TOP_FOLD, "function");
    expect(types).not.toBe(projectionGroupFold(PROJECTION_UNASSIGNED_FOLD, "type"));
    expect(projectionBranchOpen(NO_PROJECTION_FOLDS, types, "")).toBe(false);
    expect(projectionBranchOpen(NO_PROJECTION_FOLDS, functions, "")).toBe(true);
    expect(projectionBranchOpen(NO_PROJECTION_FOLDS, PROJECTION_UNASSIGNED_FOLD, "")).toBe(true);
    const opened = foldProjectionBranch(NO_PROJECTION_FOLDS, types, true, "");
    expect(projectionBranchOpen(opened, types, "")).toBe(true);
    expect(projectionBranchOpen(foldProjectionBranch(opened, types, false, ""), types, "")).toBe(
      false,
    );
    // A filter shows folded Types too, so a match in them is visible.
    expect(projectionBranchOpen(NO_PROJECTION_FOLDS, types, "props")).toBe(true);
  });

  test("a branch is open unless folded, and every branch opens while a filter is set", () => {
    const folded = foldProjectionBranch(NO_PROJECTION_FOLDS, "billing", false, "");
    expect(projectionBranchOpen(folded, "billing", "")).toBe(false);
    expect(projectionBranchOpen(folded, "customers", "")).toBe(true);
    // A filter opens the folded area that holds a match, and keeps the fold for after it.
    expect(projectionBranchOpen(folded, "billing", "entry")).toBe(true);
    expect(projectionBranchOpen(folded, "billing", "  ")).toBe(false);
    expect(
      projectionBranchOpen(foldProjectionBranch(folded, "billing", true, ""), "billing", ""),
    ).toBe(true);
  });

  test("a fold made while filtering shows at once, lasts for that filter and leaves the others", () => {
    const folded = foldProjectionBranch(NO_PROJECTION_FOLDS, "billing", false, "");
    const filtering = foldProjectionBranch(folded, "customers", false, "list");
    expect(projectionBranchOpen(filtering, "customers", "list")).toBe(false);
    expect(projectionBranchOpen(filtering, "billing", "list")).toBe(true);
    // A new filter opens every branch again, and so does the next fold under it.
    expect(projectionBranchOpen(filtering, "customers", "lis")).toBe(true);
    expect(
      projectionBranchOpen(
        foldProjectionBranch(filtering, "billing", false, "lis"),
        "customers",
        "lis",
      ),
    ).toBe(true);
    // Clearing the filter brings back the unfiltered folds, untouched by the filtered one.
    expect(projectionBranchOpen(filtering, "customers", "")).toBe(true);
    expect(projectionBranchOpen(filtering, "billing", "")).toBe(false);
  });

  test("a reload keeps the selection while the graph holds the node", () => {
    expect(keptSelection(index, "decl:ledger#Entry")).toBe("decl:ledger#Entry");
    expect(
      keptSelection(
        indexProjectionGraph(
          graphOf(
            2,
            ROWS.filter((row) => row.id !== "decl:ledger#Entry"),
            EDGES,
          ),
        ),
        "decl:ledger#Entry",
      ),
    ).toBeNull();
    expect(keptSelection(index, null)).toBeNull();
  });

  test("a basis is named as history status names its accepted revision; a declaration resolves to its module", () => {
    expect(projectionBasisKey(basisOf(3))).toBe(
      `apr2_b3:${"3".padStart(32, "a")}/aprr3_b3:${"3".padStart(32, "b")}`,
    );
    expect(projectionModulePath(index.graph, "decl:billing/invoice#Invoice")).toBe(
      "src/billing/invoice.tsx",
    );
    expect(projectionModulePath(index.graph, "collection:customers")).toBeUndefined();
  });
});

describe("projection repairs", () => {
  const index = indexProjectionGraph(graphOf(1));
  const rows = projectionRepairRows(index, DIAGNOSTICS);
  const repairOf = (reason: string, at = 0): ProjectionRepair =>
    rows.filter((row) => row.diagnostic.reason === reason)[at]!.repair;
  const choices = (repair: ProjectionRepair) => {
    if (repair.kind !== "choose") throw new Error(`expected a choice, got ${repair.kind}`);
    return repair.options.map((option) => ({
      value: option.value,
      candidate: option.candidate,
      operations: option.operations,
    }));
  };

  test("rows keep diagnostic order and a key that names the problem", () => {
    expect(rows.map((row) => row.diagnostic.reason)).toEqual(
      DIAGNOSTICS.map((diagnostic) => diagnostic.reason),
    );
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
    expect(
      projectionRepairRows(indexProjectionGraph(graphOf(2)), DIAGNOSTICS).map((row) => row.key),
    ).toEqual(rows.map((row) => row.key));
  });

  test("record problems are hand edits of their path", () => {
    expect(repairOf("malformed-record")).toEqual({ kind: "by-hand", paths: ["src/areas/bad.ts"] });
  });

  test("a member tag with its area is one button; without, an area select with the node's candidates first", () => {
    expect(repairOf("member-tag")).toMatchObject({
      kind: "save",
      operations: [{ kind: "member.tag", node: "decl:app#App", area: "billing" }],
    });
    expect(choices(repairOf("member-tag", 1))).toEqual(
      ["customers", "billing", "customer", "ledger"].map((area, at) => ({
        value: area,
        candidate: at < 2,
        operations: [{ kind: "member.tag", node: "decl:lib/badge#Badge", area }],
      })),
    );
  });

  test("a module default's invalid slug tags the module; conflicting tags move the node; a conflicting default moves the module", () => {
    expect(choices(repairOf("invalid-slug"))[0]).toEqual({
      value: "customers",
      candidate: true,
      operations: [{ kind: "member.tag", module: "lib/badge", area: "customers" }],
    });
    expect(choices(repairOf("conflicting-tags"))[1]).toEqual({
      value: "billing",
      candidate: true,
      operations: [{ kind: "member.move", node: "decl:lib/badge#Badge", area: "billing" }],
    });
    const [conflicting] = projectionRepairRows(index, [
      {
        code: "KST_AREA_INCONSISTENT",
        reason: "conflicting-module-default",
        nodes: ["decl:lib/badge#Badge"],
        paths: ["src/lib/badge.tsx"],
        repair: {
          id: "apply-application-operation",
          params: { operation: "member.move", module: "lib/badge" },
        },
      },
    ]);
    expect(choices(conflicting!.repair)[0]).toEqual({
      value: "customers",
      candidate: true,
      operations: [{ kind: "member.move", module: "lib/badge", area: "customers" }],
    });
  });

  test("a node's own area leads its choices: an invalid line beside a valid slug offers that slug first", () => {
    const [invalid] = projectionRepairRows(index, [
      {
        code: "KST_AREA_INCONSISTENT",
        reason: "invalid-slug",
        nodes: ["decl:ledger#Entry"],
        repair: {
          id: "apply-application-operation",
          params: { operation: "member.tag", node: "decl:ledger#Entry" },
        },
      },
    ]);
    expect(choices(invalid!.repair).map((option) => [option.value, option.candidate])).toEqual([
      ["ledger", true],
      ["billing", false],
      ["customer", false],
      ["customers", false],
    ]);
  });

  test("an unknown parent offers No parent, then every area outside its own subtree", () => {
    expect(choices(repairOf("unknown-parent"))).toEqual([
      {
        value: "",
        candidate: true,
        operations: [{ kind: "area.update", area: "billing", parent: null }],
      },
      {
        value: "customer",
        candidate: false,
        operations: [{ kind: "area.update", area: "billing", parent: "customer" }],
      },
      {
        value: "customers",
        candidate: false,
        operations: [{ kind: "area.update", area: "billing", parent: "customers" }],
      },
    ]);
  });

  test("a parent cycle is one button that drops the named parent", () => {
    expect(repairOf("parent-cycle")).toMatchObject({
      kind: "save",
      operations: [{ kind: "area.update", area: "customers", parent: null }],
    });
  });

  test("a near duplicate is a hand edit: no operation merges two areas", () => {
    expect(repairOf("near-duplicate-slug")).toEqual({ kind: "by-hand", paths: [] });
  });

  test("an unexpected repair shape is a hand edit, never a guessed operation", () => {
    const [odd] = projectionRepairRows(index, [
      {
        code: "KST_AREA_INCONSISTENT",
        reason: "member-tag",
        nodes: [],
        paths: ["src/x.tsx"],
        repair: { id: "apply-application-operation", params: { operation: "member.tag" } },
      },
    ]);
    expect(odd!.repair).toEqual({ kind: "by-hand", paths: ["src/x.tsx"] });
  });

  test("accepting an inferred member tags it into its inferred area; routes carry no tags", () => {
    const row = (id: string) => ROWS.find((candidate) => candidate.id === id)!;
    expect(acceptOperations(row("decl:billing/invoice#total"))).toEqual([
      { kind: "member.tag", node: "decl:billing/invoice#total", area: "billing" },
    ]);
    expect(acceptOperations(row("route:/"))).toBeUndefined();
    expect(acceptOperations(row("decl:billing/invoice#Invoice"))).toBeUndefined();
  });
});

describe("projection chat chips", () => {
  const index = indexProjectionGraph(graphOf(1));

  test("a node or a diagnostic's nodes become chips with kind and name, in order, once each, without ids the graph lacks", () => {
    expect(
      projectionChipNodes(index, [
        "area:customers",
        "decl:lib/badge#Badge",
        "decl:gone#Gone",
        "area:customers",
      ]),
    ).toEqual([
      { id: "area:customers", kind: "area", name: "Customers" },
      { id: "decl:lib/badge#Badge", kind: "component", name: "Badge" },
    ]);
    expect(projectionChipNodes(index, [])).toEqual([]);
  });

  test("dropped chips are said only when some were dropped", () => {
    expect(projectionAskDroppedText(0, 16)).toBeNull();
    expect(projectionAskDroppedText(1, 16)).toBe(
      "1 node was not added to the chat: a message carries at most 16 nodes.",
    );
    expect(projectionAskDroppedText(3, 16)).toBe(
      "3 nodes were not added to the chat: a message carries at most 16 nodes.",
    );
  });
});

describe("detail relationships", () => {
  test("group a node's edges by kind, outgoing in contract order before incoming", () => {
    const id = "decl:app#Screen" as const;
    const groups = projectionRelationships(id, [
      { kind: "uses", from: id, to: "decl:app#helper" },
      { kind: "renders", from: id, to: "decl:app#Card" },
      { kind: "renders", from: "route:/", to: id },
      { kind: "renders", from: id, to: "decl:app#List" },
      { kind: "uses", from: "decl:app#Router", to: id },
      { kind: "relates", from: id, to: "collection:items", name: "items", cardinality: "many" },
    ]);
    expect(
      groups.map((group) => [
        group.label,
        group.end,
        group.edges.map((edge) => (group.end === "to" ? edge.to : edge.from)),
      ]),
    ).toEqual([
      ["Renders", "to", ["decl:app#Card", "decl:app#List"]],
      ["Uses", "to", ["decl:app#helper"]],
      ["Relates to", "to", ["collection:items"]],
      ["Rendered by", "from", ["route:/"]],
      ["Used by", "from", ["decl:app#Router"]],
    ]);
  });

  test("an edge from a node to itself is listed both ways", () => {
    const id = "decl:app#Tree" as const;
    const groups = projectionRelationships(id, [{ kind: "renders", from: id, to: id }]);
    expect(groups.map((group) => group.key)).toEqual(["out:renders", "in:renders"]);
  });

  test("a group longer than the fold limit starts folded", () => {
    const id = "decl:app#App" as const;
    const renders = (count: number) =>
      Array.from({ length: count }, (_, at) => ({
        kind: "renders" as const,
        from: id,
        to: `decl:app#C${String(at)}` as const,
      }));
    const [atLimit] = projectionRelationships(id, renders(PROJECTION_RELATIONSHIP_FOLD_AT));
    const [over] = projectionRelationships(id, renders(PROJECTION_RELATIONSHIP_FOLD_AT + 1));
    expect(projectionRelationshipStartsOpen(atLimit!)).toBe(true);
    expect(projectionRelationshipStartsOpen(over!)).toBe(false);
  });
});
