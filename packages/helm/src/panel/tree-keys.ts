/**
 * The keys Helm's trees share (R30; docs/specs/projection.md#projection-structure-view, Keyboard),
 * pure over the rows a tree shows. Files and the Structure view each read their rows through
 * `TreeKeyRows` and apply the action; each keeps its own other keys on top.
 *
 * - Up and Down move to the previous and next row; Home and End to the first and last. With the
 *   cursor on no shown row, every key moves it to the first row.
 * - Right opens a closed row; on an open row it moves to the next row when that row is its child.
 * - Left closes an open row; otherwise it moves to the row's parent.
 */

const KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Home", "End"] as const);
export type TreeKey = typeof KEYS extends Set<infer K> ? K : never;

export const isTreeKey = (key: string): key is TreeKey => (KEYS as ReadonlySet<string>).has(key);

/** A tree's shown rows, in order, and how to read one. */
export interface TreeKeyRows<R> {
  readonly rows: readonly R[];
  readonly id: (row: R) => string;
  /** The id of the row's tree parent; null at the top. */
  readonly parent: (row: R) => string | null;
  /** "closed" when Right opens the row, "open" when Left closes it, undefined for neither. */
  readonly fold: (row: R) => "open" | "closed" | undefined;
}

/** Move the cursor to `row`, or open or close it. */
export interface TreeKeyAction<R> {
  readonly kind: "cursor" | "open" | "close";
  readonly row: R;
}

/** What `key` does with the cursor on the row `cursor`; null when it does nothing (Up on the first row). */
export function treeKeyAction<R>(
  tree: TreeKeyRows<R>,
  cursor: string | null | undefined,
  key: TreeKey,
): TreeKeyAction<R> | null {
  const { rows, id } = tree;
  const to = (row: R | undefined): TreeKeyAction<R> | null =>
    row === undefined ? null : { kind: "cursor", row };
  if (key === "Home") return to(rows[0]);
  if (key === "End") return to(rows.at(-1));
  const at = cursor == null ? -1 : rows.findIndex((row) => id(row) === cursor);
  const row = rows[at];
  if (row === undefined) return to(rows[0]);
  switch (key) {
    case "ArrowDown":
      return to(rows[at + 1]);
    case "ArrowUp":
      return to(rows[at - 1]);
    case "ArrowRight": {
      if (tree.fold(row) === "closed") return { kind: "open", row };
      const next = rows[at + 1];
      return next !== undefined && tree.parent(next) === id(row) ? to(next) : null;
    }
    case "ArrowLeft": {
      if (tree.fold(row) === "open") return { kind: "close", row };
      const parent = tree.parent(row);
      return parent === null ? null : to(rows.find((candidate) => id(candidate) === parent));
    }
  }
}
