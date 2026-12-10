/**
 * Keyboard in the Structure view's tree. Pure over the built tree (`buildProjectionStructureV1`),
 * the selected row's key and the view's expanded set; the view applies the action.
 *
 * - The shared tree keys (`tree-keys.ts`): Up, Down, Home and End move the selection; Right expands
 *   a collapsed component use, Left collapses an expanded one (also one still loading or failed);
 *   otherwise they enter a row's first child or select its tree parent, as the parent action does.
 * - Alt+Arrow is a move (D22): Up and Down before the previous and after the next sibling, Right
 *   into the previous sibling, Left out of the parent. The tree always consumes it, offered or not:
 *   Alt+Left and Alt+Right are the browser's Back and Forward.
 *
 * A row shows its children first, then its expansion's rows behind the definition boundary, the
 * order the join visits them in.
 */
import type { ProjectionStructureRowV1, ProjectionStructureV1 } from "./projection-structure";
import { isTreeKey, type TreeKey, type TreeKeyRows, treeKeyAction } from "./tree-keys";

/** The rows the tree shows, in order: each row, its children, then its expansion's rows when expanded. */
export function projectionStructureVisibleRowsV1(
  structure: Pick<ProjectionStructureV1, "trees">,
): readonly ProjectionStructureRowV1[] {
  const out: ProjectionStructureRowV1[] = [];
  const visit = (row: ProjectionStructureRowV1): void => {
    out.push(row);
    for (const child of row.children) visit(child);
    if (row.expansion?.state === "expanded") for (const inner of row.expansion.rows) visit(inner);
  };
  for (const tree of structure.trees) {
    if (tree.phase === "ready")
      for (const group of tree.groups) for (const row of group.rows) visit(row);
  }
  return out;
}

export type ProjectionStructureKeyV1 = TreeKey;
export const isProjectionStructureKeyV1 = isTreeKey;

/** The move an Alt+Arrow asks for (`structure-move-plan.ts` intents). */
export type ProjectionStructureMoveKeyV1 = "up" | "down" | "into" | "out";

const MOVE_KEYS: Readonly<Record<string, ProjectionStructureMoveKeyV1>> = Object.freeze({
  ArrowUp: "up",
  ArrowDown: "down",
  ArrowRight: "into",
  ArrowLeft: "out",
});

/**
 * Alt+Arrow with no other modifier as its move; null for any other key. The view consumes every
 * non-null result (`preventDefault`) whether or not the move is offered: Alt+Left and Alt+Right
 * would otherwise be the browser's Back and Forward.
 */
export function projectionStructureMoveKeyV1(
  event: Readonly<{
    key: string;
    altKey: boolean;
    ctrlKey: boolean;
    metaKey: boolean;
    shiftKey: boolean;
  }>,
): ProjectionStructureMoveKeyV1 | null {
  if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return null;
  return Object.hasOwn(MOVE_KEYS, event.key) ? MOVE_KEYS[event.key]! : null;
}

export type ProjectionStructureKeyActionV1 =
  | { readonly kind: "select"; readonly row: ProjectionStructureRowV1 }
  | { readonly kind: "expand" | "collapse"; readonly key: string };

/** What `key` does in the tree; null when it does nothing there (the first row is selected and Up is pressed). */
export function projectionStructureKeyActionV1(
  input: Readonly<{
    visible: readonly ProjectionStructureRowV1[];
    selected: string | null;
    expanded: ReadonlySet<string>;
    key: ProjectionStructureKeyV1;
  }>,
): ProjectionStructureKeyActionV1 | null {
  const tree: TreeKeyRows<ProjectionStructureRowV1> = {
    rows: input.visible,
    id: (row) => row.key,
    parent: (row) => row.parent,
    fold: ({ key, expansion }) =>
      expansion?.state === "collapsed"
        ? "closed"
        : input.expanded.has(key) && expansion !== undefined && expansion.state !== "stopped"
          ? "open"
          : undefined,
  };
  const action = treeKeyAction(tree, input.selected, input.key);
  if (action === null) return null;
  if (action.kind === "cursor") return { kind: "select", row: action.row };
  return { kind: action.kind === "open" ? "expand" : "collapse", key: action.row.key };
}
