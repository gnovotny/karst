import { describe, expect, it } from "vitest";
import { isTreeKey, type TreeKey, treeKeyAction } from "../src/panel/tree-keys";

// a
//   a1      (open, two children)
//     a1x
//     a1y
//   a2      (closed)
// b         (open, no rows yet)
// c         (neither: a leaf)
interface Row {
  readonly id: string;
  readonly parent: string | null;
  readonly fold?: "open" | "closed";
}

const ROWS: readonly Row[] = [
  { id: "a", parent: null, fold: "open" },
  { id: "a1", parent: "a", fold: "open" },
  { id: "a1x", parent: "a1" },
  { id: "a1y", parent: "a1" },
  { id: "a2", parent: "a", fold: "closed" },
  { id: "b", parent: null, fold: "open" },
  { id: "c", parent: null },
];

const press = (key: TreeKey, cursor: string | null | undefined, rows = ROWS) => {
  const action = treeKeyAction(
    { rows, id: (row) => row.id, parent: (row) => row.parent, fold: (row) => row.fold },
    cursor,
    key,
  );
  return action === null ? null : { [action.kind]: action.row.id };
};

describe("shared tree keys", () => {
  it("moves with Up and Down, and stops at either end", () => {
    expect(press("ArrowDown", "a")).toEqual({ cursor: "a1" });
    expect(press("ArrowDown", "a1y")).toEqual({ cursor: "a2" });
    expect(press("ArrowUp", "b")).toEqual({ cursor: "a2" });
    expect(press("ArrowUp", "a")).toBeNull();
    expect(press("ArrowDown", "c")).toBeNull();
  });

  it("goes to the first and last row with Home and End", () => {
    expect(press("Home", "a1x")).toEqual({ cursor: "a" });
    expect(press("End", "a")).toEqual({ cursor: "c" });
    expect(press("End", null, [])).toBeNull();
  });

  it("moves the cursor to the first row when it is on no shown row", () => {
    for (const cursor of [null, undefined, "gone"]) {
      for (const key of ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"] as const) {
        expect(press(key, cursor)).toEqual({ cursor: "a" });
      }
    }
    expect(press("ArrowDown", null, [])).toBeNull();
  });

  it("opens a closed row with Right, else moves into its first child", () => {
    expect(press("ArrowRight", "a2")).toEqual({ open: "a2" });
    expect(press("ArrowRight", "a1")).toEqual({ cursor: "a1x" });
    // An open row whose next row is not its child (no rows yet), and a leaf, stay.
    expect(press("ArrowRight", "b")).toBeNull();
    expect(press("ArrowRight", "a1x")).toBeNull();
    expect(press("ArrowRight", "c")).toBeNull();
  });

  it("closes an open row with Left, else moves to its parent", () => {
    expect(press("ArrowLeft", "a1")).toEqual({ close: "a1" });
    expect(press("ArrowLeft", "a1y")).toEqual({ cursor: "a1" });
    expect(press("ArrowLeft", "a2")).toEqual({ cursor: "a" });
    expect(press("ArrowLeft", "c")).toBeNull();
    // A parent that is not shown is no move.
    expect(press("ArrowLeft", "a1x", ROWS.slice(2))).toBeNull();
  });

  it("takes only the six tree keys", () => {
    expect(
      ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].every(isTreeKey),
    ).toBe(true);
    expect(["Enter", "Escape", " ", "Tab", "a"].some(isTreeKey)).toBe(false);
  });
});
