import { describe, expect, it } from "vitest";
import {
  buildProjectionStructureV1,
  projectionStructureRowKeyV1,
} from "../src/panel/projection-structure";
import {
  isProjectionStructureKeyV1,
  projectionStructureKeyActionV1,
  projectionStructureMoveKeyV1,
  projectionStructureVisibleRowsV1,
  type ProjectionStructureKeyV1,
} from "../src/panel/projection-structure-keys";
import {
  CARD_DECL,
  INDEX,
  keyOf,
  PAGE_DECL,
  readOf,
  ROW_DECL,
} from "./projection-structure-fixture";

const PAGE_NODE = "decl:pages#Page" as const;
const pageKey = (siteId: string) =>
  projectionStructureRowKeyV1(PAGE_NODE, [], keyOf(PAGE_DECL, siteId));
const cardKey = (siteId: string) =>
  projectionStructureRowKeyV1(
    PAGE_NODE,
    [{ siteKey: keyOf(PAGE_DECL, "s6") }],
    keyOf(CARD_DECL, siteId),
  );

const tree = (expanded: readonly string[], read = readOf()) => {
  const set = new Set(expanded);
  const structure = buildProjectionStructureV1({
    index: INDEX,
    roots: [PAGE_NODE],
    read,
    expanded: set,
  });
  const visible = projectionStructureVisibleRowsV1(structure);
  const press = (key: ProjectionStructureKeyV1, selected: string | null) => {
    const action = projectionStructureKeyActionV1({ visible, selected, expanded: set, key });
    return action === null
      ? null
      : action.kind === "select"
        ? { select: action.row.key }
        : { [action.kind]: action.key };
  };
  return { visible, press };
};

describe("structure tree keyboard", () => {
  it("shows each row, its children, then its expanded use's rows, in source order", () => {
    const { visible } = tree([pageKey("s6")]);
    expect(visible.map((row) => row.label.text)).toEqual([
      "main",
      "h1",
      "li",
      "li",
      "For",
      "Card",
      "div",
      "button",
      "Show",
      "Badge",
      "Card",
      "Wrapper",
      "b",
      "Panel",
      "i",
      "Row",
      "KitRow",
      "props.icon",
      "tr",
    ]);
    expect(visible.at(-1)?.key).toBe(
      projectionStructureRowKeyV1(PAGE_NODE, [], keyOf(ROW_DECL, "s1")),
    );
    expect(tree([]).visible.map((row) => row.label.text)).not.toContain("div");
  });

  it("moves between shown rows with up, down, home and end", () => {
    const { press, visible } = tree([]);
    expect(press("ArrowDown", null)).toEqual({ select: pageKey("s1") });
    expect(press("ArrowDown", pageKey("s1"))).toEqual({ select: pageKey("s2") });
    expect(press("ArrowUp", pageKey("s3"))).toEqual({ select: pageKey("s2") });
    expect(press("ArrowUp", pageKey("s1"))).toBeNull();
    expect(press("ArrowDown", visible.at(-1)!.key)).toBeNull();
    expect(press("End", pageKey("s1"))).toEqual({ select: visible.at(-1)!.key });
    expect(press("Home", pageKey("s9"))).toEqual({ select: pageKey("s1") });
    // A selection the tree does not show (inside a collapsed use) starts again at the first row.
    expect(press("ArrowDown", cardKey("s2"))).toEqual({ select: pageKey("s1") });
  });

  it("expands with right, then enters the use's first row", () => {
    expect(tree([]).press("ArrowRight", pageKey("s6"))).toEqual({ expand: pageKey("s6") });
    const { press } = tree([pageKey("s6")]);
    expect(press("ArrowRight", pageKey("s6"))).toEqual({ select: cardKey("s1") });
    expect(press("ArrowRight", pageKey("s1"))).toEqual({ select: pageKey("s2") });
    expect(press("ArrowRight", pageKey("s2"))).toBeNull();
    // A stopped use does not expand.
    expect(press("ArrowRight", pageKey("s14"))).toBeNull();
  });

  it("collapses an open use with left, else selects the tree parent", () => {
    const { press } = tree([pageKey("s6")]);
    expect(press("ArrowLeft", pageKey("s6"))).toEqual({ collapse: pageKey("s6") });
    expect(press("ArrowLeft", cardKey("s1"))).toEqual({ select: pageKey("s6") });
    expect(press("ArrowLeft", cardKey("s2"))).toEqual({ select: cardKey("s1") });
    expect(press("ArrowLeft", pageKey("s14"))).toEqual({ select: pageKey("s1") });
    expect(press("ArrowLeft", pageKey("s1"))).toBeNull();
    // A use whose definition is still being read collapses too.
    expect(
      tree([pageKey("s6")], readOf(new Set([PAGE_NODE]))).press("ArrowLeft", pageKey("s6")),
    ).toEqual({ collapse: pageKey("s6") });
  });

  it("takes only the tree's keys", () => {
    expect(
      ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"].every(
        isProjectionStructureKeyV1,
      ),
    ).toBe(true);
    expect(isProjectionStructureKeyV1("Enter")).toBe(false);
  });
});

describe("structure move keys", () => {
  const press = (
    key: string,
    modifiers: Partial<Record<"alt" | "ctrl" | "meta" | "shift", boolean>> = {},
  ) =>
    projectionStructureMoveKeyV1({
      key,
      altKey: modifiers.alt ?? false,
      ctrlKey: modifiers.ctrl ?? false,
      metaKey: modifiers.meta ?? false,
      shiftKey: modifiers.shift ?? false,
    });

  it("maps Alt+Arrow to the move intents, which the tree consumes whether a move is offered or not", () => {
    expect(press("ArrowUp", { alt: true })).toBe("up");
    expect(press("ArrowDown", { alt: true })).toBe("down");
    expect(press("ArrowRight", { alt: true })).toBe("into");
    expect(press("ArrowLeft", { alt: true })).toBe("out");
  });

  it("leaves plain arrows to the tree, and Alt with another modifier or key is no move", () => {
    expect(press("ArrowLeft")).toBeNull();
    expect(press("ArrowUp", { alt: true, shift: true })).toBeNull();
    expect(press("ArrowUp", { alt: true, ctrl: true })).toBeNull();
    expect(press("ArrowUp", { alt: true, meta: true })).toBeNull();
    expect(press("Home", { alt: true })).toBeNull();
  });
});
