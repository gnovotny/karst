// `retargetContexts` on hand-built owner trees: which records take a changed value, and which
// reading owners it reports.
import { describe, expect, it } from "vitest";
import { retargetContexts, type ContextLedger } from "../src/context-retarget";

const Pond = Symbol("pond");

interface Node {
  _context: Record<symbol, unknown>;
  _contextReads?: symbol;
  _firstChild: Node | null;
  _nextSibling: Node | null;
}

/** An owner on `record` whose children are `children`, in order. */
function owner(record: Record<symbol, unknown>, children: Node[] = [], reads?: symbol): Node {
  children.forEach((child, at) => (child._nextSibling = children[at + 1] ?? null));
  return {
    _context: record,
    _contextReads: reads,
    _firstChild: children[0] ?? null,
    _nextSibling: null,
  };
}

const ledger = (): ContextLedger => ({ provided: new WeakMap(), roots: new Map() });

describe("retargetContexts", () => {
  it("walks a record an earlier sibling's subtree wrote under each later sibling sharing it", () => {
    // Root, then two siblings on one record of their own (a `setContext` after the first child):
    // the first's walk writes it, and the second's reader must still be reported.
    const own = { [Pond]: "a" };
    const shared = { [Pond]: "a" };
    const first = owner(shared, [owner(shared, [], Pond)]);
    const reader = owner(shared, [], Pond);
    const second = owner(shared, [reader]);
    const root = owner(own, [first, second]);
    const readers = retargetContexts(ledger(), root, { [Pond]: "b" }, new Set());
    expect(shared[Pond]).toBe("b");
    expect(readers).toEqual([first._firstChild, reader]);
  });

  it("leaves a record that provides the context, or holds another value, and its readers", () => {
    const provides = { [Pond]: "a" };
    const other = { [Pond]: "c" };
    const l = ledger();
    l.provided.set(provides, Pond);
    const root = owner({ [Pond]: "a" }, [
      owner(provides, [owner(provides, [], Pond)]),
      owner(other, [owner(other, [], Pond)]),
    ]);
    expect(retargetContexts(l, root, { [Pond]: "b" }, new Set())).toEqual([]);
    expect([provides[Pond], other[Pond]]).toEqual(["a", "c"]);
  });
});
