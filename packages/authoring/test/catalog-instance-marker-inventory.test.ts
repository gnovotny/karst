import { describe, expect, it, vi } from "vitest";
import type { CatalogAssemblyRecordRowV1, CatalogInstanceMarkerRowV1 } from "@karst/nf-transform";
import {
  emptyCatalogInstanceMarkerInventoryV1,
  updateCatalogInstanceMarkerInventoryV1,
} from "../src/catalog-instance-marker-inventory.js";

const root = (path: string, id = "i:one"): CatalogInstanceMarkerRowV1 => ({
  path,
  id,
  member: null,
});
const member = (path: string, id = "i:one"): CatalogInstanceMarkerRowV1 => ({
  path,
  id,
  member: "c:child:0",
});
const part = (
  path: string,
  id: string,
  key: string,
  assembly = "a:one",
): CatalogInstanceMarkerRowV1 => ({ path, id, member: null, assembly, part: key });
const record = (
  path: string,
  parts: Record<string, string>,
  id = "a:one",
): CatalogAssemblyRecordRowV1 => ({ path, id, parts });

describe("catalog instance ownership across source modules", () => {
  it("does no inventory work for marker-free modules when no markers are retained", () => {
    const accepted = emptyCatalogInstanceMarkerInventoryV1();
    const observe = vi.fn();
    const unchanged = updateCatalogInstanceMarkerInventoryV1(
      accepted,
      [
        { path: "root.tsx", rows: [] },
        { path: "child.tsx", rows: [] },
      ],
      observe,
    );
    expect(unchanged).toBe(accepted);
    expect(observe).not.toHaveBeenCalled();
    expect(() =>
      updateCatalogInstanceMarkerInventoryV1(accepted, [
        { path: "root.tsx", rows: [] },
        { path: "root.tsx", rows: [] },
      ]),
    ).toThrow("duplicate marker module update");
    const created = updateCatalogInstanceMarkerInventoryV1(accepted, [
      { path: "child.tsx", rows: [] },
      { path: "root.tsx", rows: [root("root.tsx")] },
    ]);
    expect(created.modules.ownerCount).toBe(1);
    expect(created.instances.rowCount).toBe(1);
    expect(created.diagnostics).toEqual([]);
  });

  it("refuses copying a root or member into another module and clears the refusal after repair", () => {
    const accepted = updateCatalogInstanceMarkerInventoryV1(
      emptyCatalogInstanceMarkerInventoryV1(),
      [
        { path: "root.tsx", rows: [root("root.tsx")] },
        { path: "child.tsx", rows: [member("child.tsx")] },
      ],
    );
    expect(accepted.diagnostics).toEqual([]);
    const copied = updateCatalogInstanceMarkerInventoryV1(accepted, [
      { path: "copy.tsx", rows: [root("copy.tsx")] },
    ]);
    expect(copied.diagnostics).toMatchObject([{ code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID" }]);
    const repaired = updateCatalogInstanceMarkerInventoryV1(copied, [
      { path: "copy.tsx", rows: [] },
    ]);
    expect(repaired.diagnostics).toEqual([]);
    const copiedMember = updateCatalogInstanceMarkerInventoryV1(accepted, [
      { path: "copy.tsx", rows: [member("copy.tsx")] },
    ]);
    expect(copiedMember.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_INSTANCE_MEMBER_INVALID",
        repair: { params: { reason: "duplicate-member" } },
      },
    ]);
    const copiedRootAddress = updateCatalogInstanceMarkerInventoryV1(accepted, [
      { path: "copy.tsx", rows: [{ ...member("copy.tsx"), member: "root:0" }] },
    ]);
    expect(copiedRootAddress.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_INSTANCE_MEMBER_INVALID",
        repair: { params: { reason: "duplicate-member" } },
      },
    ]);
    // Prospective validation never changes the accepted owner's facts.
    expect(accepted.diagnostics).toEqual([]);
  });

  it("checks the complete prospective instance after simultaneous move or detach", () => {
    const accepted = updateCatalogInstanceMarkerInventoryV1(
      emptyCatalogInstanceMarkerInventoryV1(),
      [
        { path: "root.tsx", rows: [root("root.tsx")] },
        { path: "child.tsx", rows: [member("child.tsx")] },
      ],
    );
    const moved = updateCatalogInstanceMarkerInventoryV1(accepted, [
      { path: "root.tsx", rows: [] },
      { path: "moved.tsx", rows: [root("moved.tsx")] },
    ]);
    expect(moved.diagnostics).toEqual([]);
    const stray = updateCatalogInstanceMarkerInventoryV1(moved, [{ path: "moved.tsx", rows: [] }]);
    expect(stray.diagnostics).toMatchObject([
      {
        code: "KST_TEMPLATE_INSTANCE_MEMBER_INVALID",
        repair: { params: { reason: "stray-member" } },
      },
    ]);
    const detached = updateCatalogInstanceMarkerInventoryV1(moved, [
      { path: "moved.tsx", rows: [] },
      { path: "child.tsx", rows: [] },
    ]);
    expect(detached.diagnostics).toEqual([]);
    expect(detached.instances.rowCount).toBe(0);
    const cold = updateCatalogInstanceMarkerInventoryV1(emptyCatalogInstanceMarkerInventoryV1(), [
      { path: "child.tsx", rows: [member("child.tsx")] },
    ]);
    expect(stray.diagnostics).toEqual(cold.diagnostics);
  });

  it("updates only addressed rows and retains unchanged marker facts for code-only edits", () => {
    const accepted = updateCatalogInstanceMarkerInventoryV1(
      emptyCatalogInstanceMarkerInventoryV1(),
      Array.from({ length: 1000 }, (_, n) => ({
        path: `root${n}.tsx`,
        rows: [root(`root${n}.tsx`, `i:${n}`)],
      })),
    );
    let rowsRead = 0;
    const observe = (operation: string) => {
      if (operation === "inventoryRowsRead") rowsRead += 1;
    };
    const unchanged = updateCatalogInstanceMarkerInventoryV1(
      accepted,
      [{ path: "root5.tsx", rows: [root("root5.tsx", "i:5")] }],
      observe,
    );
    expect(unchanged).toBe(accepted);
    expect(rowsRead).toBe(0);
    const copied = updateCatalogInstanceMarkerInventoryV1(
      accepted,
      [{ path: "copy.tsx", rows: [root("copy.tsx", "i:5")] }],
      observe,
    );
    expect(copied.diagnostics).toMatchObject([{ code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID" }]);
    expect(rowsRead).toBe(3);
  });

  it("takes the assembly record as the one authority for membership, whatever the row order", () => {
    const recordModule = (
      path: string,
      parts: Record<string, string> = { main: "i:main", list: "i:list" },
    ) => ({ path, rows: [], records: [record(path, parts)] });
    const files = [
      recordModule("Tasks.assembly.ts"),
      { path: "main.tsx", rows: [part("main.tsx", "i:main", "main")] },
      { path: "list.tsx", rows: [part("list.tsx", "i:list", "list")] },
    ];
    const accepted = updateCatalogInstanceMarkerInventoryV1(
      emptyCatalogInstanceMarkerInventoryV1(),
      files,
    );
    expect(accepted.diagnostics).toEqual([]);
    const refusal = (id: string, key: string) => ({
      code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT",
      repair: { id: "detach-catalog-instance", params: { id, assembly: "a:one", part: key } },
    });
    // A copy of the part keyed `main` sorting before the original: the record names `i:main`, as for any part.
    const moved = [
      { path: "a-copy.tsx", rows: [part("a-copy.tsx", "i:copy", "main")] },
      { path: "main.tsx", rows: [] },
      { path: "moved.tsx", rows: [part("moved.tsx", "i:main", "main")] },
    ];
    const warm = updateCatalogInstanceMarkerInventoryV1(accepted, moved);
    expect(warm.diagnostics).toMatchObject([refusal("i:copy", "main")]);
    const cold = updateCatalogInstanceMarkerInventoryV1(emptyCatalogInstanceMarkerInventoryV1(), [
      files[0]!,
      files[2]!,
      moved[0]!,
      moved[2]!,
    ]);
    expect(cold.diagnostics).toEqual(warm.diagnostics);
    const listed = updateCatalogInstanceMarkerInventoryV1(accepted, [
      { path: "a-list.tsx", rows: [part("a-list.tsx", "i:a", "list")] },
    ]);
    expect(listed.diagnostics).toMatchObject([refusal("i:a", "list")]);
    // A part the record does not list as present is refused; another part's change re-checks the assembly.
    const edited = updateCatalogInstanceMarkerInventoryV1(listed, [
      { path: "x.tsx", rows: [part("x.tsx", "i:x", "x")] },
    ]);
    expect(edited.diagnostics).toMatchObject([refusal("i:a", "list"), refusal("i:x", "x")]);
    // Moving the copy to another assembly, or removing it, clears the refusal.
    expect(
      updateCatalogInstanceMarkerInventoryV1(listed, [
        { path: "a-list.tsx", rows: [part("a-list.tsx", "i:a", "list", "a:other")] },
      ]).diagnostics,
    ).toEqual([]);
    expect(
      updateCatalogInstanceMarkerInventoryV1(listed, [{ path: "a-list.tsx", rows: [] }])
        .diagnostics,
    ).toEqual([]);
    // The record changing its owner changes who is refused, though no instance row changed.
    const reowned = updateCatalogInstanceMarkerInventoryV1(listed, [
      recordModule("Tasks.assembly.ts", { main: "i:main", list: "i:a" }),
    ]);
    expect(reowned.diagnostics).toMatchObject([refusal("i:list", "list")]);
    // A present part no instance carries is not a save refusal.
    expect(
      updateCatalogInstanceMarkerInventoryV1(accepted, [{ path: "list.tsx", rows: [] }])
        .diagnostics,
    ).toEqual([]);
    // Backlinks to an assembly with no record are not refused, unless several instances claim one part.
    expect(
      updateCatalogInstanceMarkerInventoryV1(accepted, [{ path: "Tasks.assembly.ts", rows: [] }])
        .diagnostics,
    ).toEqual([]);
    const orphan = updateCatalogInstanceMarkerInventoryV1(listed, [
      { path: "Tasks.assembly.ts", rows: [] },
    ]);
    expect(orphan.diagnostics).toMatchObject([
      {
        code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT",
        repair: {
          id: "detach-catalog-instance",
          params: { id: "i:list", assembly: "a:one", part: "list", ids: ["i:a", "i:list"] },
        },
      },
    ]);
    // The same instance id twice is KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID only.
    expect(
      updateCatalogInstanceMarkerInventoryV1(accepted, [
        { path: "a-copy.tsx", rows: [part("a-copy.tsx", "i:main", "main")] },
      ]).diagnostics,
    ).toMatchObject([{ code: "KST_DUPLICATE_TEMPLATE_INSTANCE_ROOT_ID" }]);
  });

  it("refuses two records with one assembly id and judges no backlink of it until one remains", () => {
    const accepted = updateCatalogInstanceMarkerInventoryV1(
      emptyCatalogInstanceMarkerInventoryV1(),
      [
        {
          path: "Tasks.assembly.ts",
          rows: [],
          records: [record("Tasks.assembly.ts", { list: "i:list" })],
        },
        { path: "list.tsx", rows: [part("list.tsx", "i:list", "list")] },
      ],
    );
    expect(accepted.diagnostics).toEqual([]);
    // The copied module's record lists the same instance; an unlisted claimant is not judged meanwhile.
    const copied = updateCatalogInstanceMarkerInventoryV1(accepted, [
      {
        path: "Copy.assembly.ts",
        rows: [],
        records: [record("Copy.assembly.ts", { list: "i:list" })],
      },
      { path: "other.tsx", rows: [part("other.tsx", "i:other", "list")] },
    ]);
    expect(copied.diagnostics).toEqual([
      {
        code: "KST_DUPLICATE_ASSEMBLY_ID",
        fault: "user",
        message: expect.stringContaining("a:one"),
        repair: {
          id: "fix-assembly-record",
          params: {
            reason: "duplicate-id",
            id: "a:one",
            paths: ["Copy.assembly.ts", "Tasks.assembly.ts"],
          },
        },
      },
    ]);
    const cold = updateCatalogInstanceMarkerInventoryV1(emptyCatalogInstanceMarkerInventoryV1(), [
      {
        path: "Tasks.assembly.ts",
        rows: [],
        records: [record("Tasks.assembly.ts", { list: "i:list" })],
      },
      { path: "list.tsx", rows: [part("list.tsx", "i:list", "list")] },
      {
        path: "Copy.assembly.ts",
        rows: [],
        records: [record("Copy.assembly.ts", { list: "i:list" })],
      },
      { path: "other.tsx", rows: [part("other.tsx", "i:other", "list")] },
    ]);
    expect(cold.diagnostics).toEqual(copied.diagnostics);
    // The copy takes a new id: its record is its own assembly's, and the claimant is judged again.
    const renamed = updateCatalogInstanceMarkerInventoryV1(copied, [
      { path: "Copy.assembly.ts", rows: [], records: [record("Copy.assembly.ts", {}, "a:two")] },
    ]);
    expect(renamed.diagnostics).toMatchObject([
      {
        code: "KST_ASSEMBLY_MEMBERSHIP_CONFLICT",
        repair: { params: { id: "i:other", assembly: "a:one", part: "list" } },
      },
    ]);
    const removed = updateCatalogInstanceMarkerInventoryV1(copied, [
      { path: "Copy.assembly.ts", rows: [] },
      { path: "other.tsx", rows: [] },
    ]);
    expect(removed.diagnostics).toEqual([]);
    expect(removed.records.ownerCount).toBe(1);
  });
});
