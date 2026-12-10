/**
 * Three-way merge of one template instance member ([Catalog: Instances](../../../docs/specs/catalog.md#instances)).
 *
 * Problem: a hand edit diverges an instance, and an update that regenerates it would drop the edit.
 * `base` is the fill at the recorded fills, `theirs` the member as the source holds it, `ours` the
 * fill at the next fills, all three in the seal's projection. The merge keeps each side's changes
 * against `base` where they do not touch, and refuses where they do.
 *
 * Rules, per node (content ids make an unchanged subtree one compare):
 * 1. `ours` equals `base`: take `theirs`. `theirs` equals `base`: take `ours`. Both equal: take either.
 * 2. Otherwise the kind and atoms must agree on all three sides, else the node conflicts.
 * 3. A kind's fixed children pair by position. Its list children align with `base`: an attribute
 *    list or an object literal by name or key, when every item has a unique one on every side;
 *    any other list by the longest common subsequence of content ids. Between those matches, an
 *    item pairs as a change with the other side's item that is its best (the one it is most
 *    like, `likenessOf`) when that item's best is it too, and, in a gap of equal length, with the
 *    item at its position when neither's best lies elsewhere and the two are alike (elements and
 *    object literals) or of one kind (anything else); a gap whose best pairs cross pairs nothing.
 * 4. Each side's other list edits are hunks over `base` ranges. Two hunks conflict when their ranges
 *    overlap, when both insert at one position different items, or when both add one item (or,
 *    in an attribute list or object literal, one name) at different places; an insertion at the
 *    boundary of the other side's hunk goes on its own side of it.
 * 5. Atoms are leaves: nothing merges below a token.
 *
 * Pure: NF in, NF out. The caller maps projection names back and builds the operation.
 */
import { atomAt, atomCount, childAt, childCount, type NormNode } from "@karst/nf-core";
import * as NODES from "@karst/nf-core/nodes";
import {
  Attr,
  AttrList,
  Element,
  JsxText,
  MethodProp,
  ObjectLit,
  Prop,
} from "@karst/nf-core/nodes";
import { issue, withChildren, type Path, type Plain } from "./nf-operations/tree";

/** Why two sides' changes cannot both stand. */
export type NfMergeConflictReasonV1 =
  /** Both sides changed one node or leaf differently. */
  | "both-changed"
  /** One side removed what the other changed. */
  | "removed-changed"
  /** Both sides inserted different items at one position of a list. */
  | "same-position"
  /** Both sides changed overlapping ranges of a list. */
  | "overlapping"
  /** Both sides reordered a keyed list. */
  | "reordered"
  /** Both sides added one item, or items of one name, at different places of a list. */
  | "added-twice";

/** A conflict at a node, or at a list (its owner) and the items involved, by path on each side. */
export interface NfMergeConflictV1 {
  readonly reason: NfMergeConflictReasonV1;
  readonly base: Path;
  readonly theirs: Path;
  readonly ours: Path;
}

/** One change of `theirs` against `base` that the merged tree keeps. */
export interface NfMergeKeptV1 {
  readonly change: "changed" | "removed" | "added";
  /** The `base` node changed or removed. */
  readonly base?: Path;
  /** The `theirs` node changed or added. */
  readonly theirs?: Path;
}

/**
 * Where merged nodes come from, for carrying comments: a whole `theirs` subtree, a whole `ours`
 * subtree standing where `theirs` equals `base`, or one merged node whose children merged.
 */
export type NfMergeRegionV1 =
  | { readonly from: "theirs"; readonly theirs: Path; readonly merged: Path }
  | {
      readonly from: "ours";
      readonly base: Path;
      readonly theirs: Path;
      readonly ours: Path;
      readonly merged: Path;
    }
  | { readonly from: "node"; readonly theirs: Path; readonly merged: Path };

export type NfTreeMergeV1 =
  | {
      readonly kind: "merged";
      readonly node: NormNode;
      readonly kept: readonly NfMergeKeptV1[];
      readonly regions: readonly NfMergeRegionV1[];
    }
  | { readonly kind: "conflict"; readonly conflicts: readonly NfMergeConflictV1[] };

/** Each kind's count of fixed children: its list children, if any, follow them. */
const FIXED = new Map<string, number>();
for (const accessor of Object.values(NODES) as unknown[]) {
  const row = accessor as { readonly kind?: unknown; readonly slots?: unknown };
  if (typeof row.kind === "string" && typeof row.slots === "object" && row.slots !== null)
    FIXED.set(row.kind, Object.keys(row.slots).length);
}

const sameAtoms = (a: NormNode, b: NormNode): boolean => {
  const count = atomCount(a);
  if (count !== atomCount(b)) return false;
  for (let index = 0; index < count; index += 1)
    if (atomAt(a, index) !== atomAt(b, index)) return false;
  return true;
};

const childrenOf = (node: NormNode): NormNode[] =>
  Array.from({ length: childCount(node) }, (_, index) => childAt(node, index));

/** An attribute's name or an object property's key; undefined for spreads and computed keys. */
function keyOf(owner: NormNode, item: NormNode): string | undefined {
  if (AttrList.is(owner)) return Attr.is(item) ? Attr.name(item) : undefined;
  if (ObjectLit.is(owner))
    return Prop.is(item) ? Prop.key(item) : MethodProp.is(item) ? MethodProp.key(item) : undefined;
  return undefined;
}

/** Each item's unique key, or undefined when the list does not align by key. */
function keysOf(owner: NormNode, items: readonly NormNode[]): string[] | undefined {
  if (!AttrList.is(owner) && !ObjectLit.is(owner)) return undefined;
  const keys: string[] = [];
  for (const item of items) {
    const key = keyOf(owner, item);
    if (key === undefined || keys.includes(key)) return undefined;
    keys.push(key);
  }
  return keys;
}

/**
 * Each node's content up to the order of keyed items, as a small number: two nodes get one number
 * when they differ at most in the order of attributes or object properties. Generated code and
 * hand-written code often order an object literal's keys differently, so alignment by content id
 * alone would see every such item as replaced.
 */
function contentEquality(): Same {
  const canonical = new Map<NormNode, number>();
  const interned = new Map<string, number>();
  const canonOf = (node: NormNode): number => {
    let value = canonical.get(node);
    if (value !== undefined) return value;
    const atoms = Array.from({ length: atomCount(node) }, (_, index) => atomAt(node, index));
    const items = childrenOf(node);
    const fixed = FIXED.get(node.kind) ?? items.length;
    const keys = keysOf(node, items.slice(fixed));
    const children: (number | readonly [string, number])[] = items.map((child, index) =>
      keys === undefined || index < fixed ? canonOf(child) : [keys[index - fixed]!, canonOf(child)],
    );
    if (keys !== undefined)
      children.splice(
        fixed,
        children.length - fixed,
        ...(children.slice(fixed) as [string, number][]).sort(([a], [b]) => (a < b ? -1 : 1)),
      );
    const text = JSON.stringify([node.kind, atoms, children]);
    value = interned.get(text);
    if (value === undefined) interned.set(text, (value = interned.size));
    canonical.set(node, value);
    return value;
  };
  return (a, b) => a.id === b.id || canonOf(a) === canonOf(b);
}

/** Whether two nodes hold the same content up to the order of keyed items (`contentEquality`). */
type Same = (a: NormNode, b: NormNode) => boolean;

/** One side's change of `base[start, end)` into its `items` (side indexes); `paired` for a one-for-one change. */
interface Hunk {
  readonly start: number;
  readonly end: number;
  readonly items: readonly number[];
  readonly paired: boolean;
  /** A paired change of key order alone, which the other side's removal or replacement of the item absorbs. */
  readonly order?: true;
}

/** The names that identify an entry: an object's property, an element's attribute. */
const IDENTIFYING = ["key", "name", "id"];

/** The value of `node`'s first identifying property or attribute, if it has one. */
function identityOf(node: NormNode): NormNode | undefined {
  const items = ObjectLit.is(node)
    ? childrenOf(node).flatMap((item) =>
        Prop.is(item) ? [[Prop.key(item), Prop.value(item)] as const] : [],
      )
    : Element.is(node)
      ? Element.attrs(node).flatMap((item) =>
          Attr.is(item) ? [[Attr.name(item), Attr.value(item)] as const] : [],
        )
      : [];
  for (const name of IDENTIFYING) {
    const row = items.find(([key]) => key === name);
    if (row !== undefined) return row[1];
  }
  return undefined;
}

/**
 * Whether a changed item pairs with the base item it stands for. Two entries whose identifying
 * key differs (`key`, `name` or `id`: a column of `status` and one of `owner`) never pair, and two
 * object literals pair only when at least half their properties are equal, so a change of one
 * entry never lands on another. Other items pair by kind.
 */
function similar(a: NormNode, b: NormNode, same: Same): boolean {
  if (a.kind !== b.kind) return false;
  const aId = identityOf(a),
    bId = identityOf(b);
  if (aId !== undefined && bId !== undefined && !same(aId, bId)) return false;
  if (!ObjectLit.is(a)) return true;
  const aItems = childrenOf(a),
    bItems = childrenOf(b);
  const shared = aItems.filter((x) => bItems.some((y) => same(x, y))).length;
  return shared * 2 >= Math.max(aItems.length, bItems.length);
}

/**
 * A node's parts for `likeness`: its children, an attribute list's items in its place, without
 * `Missing` and whitespace-only JSX text, which every element of a formatted tree shares.
 */
const partsOf = (node: NormNode): NormNode[] =>
  childrenOf(node).flatMap((child) =>
    AttrList.is(child)
      ? childrenOf(child)
      : child.kind === "Missing" || (JsxText.is(child) && JsxText.text(child).trim() === "")
        ? []
        : [child],
  );

/**
 * How recognizably `b` is `a`, wherever it stands: the share of their parts (an element's
 * attributes and children, an object's properties) that are equal, a part only alike counting by
 * its own likeness, each part of `b` standing for at most one of `a`; or -1 when they are not alike
 * at all, that is, not `similar`, of other atoms (an element's tag, a name), with fewer than half
 * their parts equal or alike, or one holding a part that is the other or has its kind and atoms
 * and half its parts, more than the holder has. Each remaining part of `a` takes the first remaining part of `b` it is like.
 * An `<h1>` whose class changed is like its base (1/2); a `<List>` whose columns were relabelled
 * and cut is like its base through its columns, and more like it than like a sibling list; a
 * `<section>` that now wraps an element is not like it, nor a `<div>` that wraps a `<div>` like it.
 */
type Likeness = (a: NormNode, b: NormNode) => number;

function likenessOf(same: Same): Likeness {
  // By content id: likeness reads only content, and repeated subtrees share one entry.
  const memo = new Map<string, Map<string, number>>();
  /**
   * A 128-bit sketch of the leaves under a node (nodes without parts, by kind and atoms). Alike
   * nodes share a leaf: an equal part holds the same leaves, an alike one shares one by induction,
   * and a node without parts is its own leaf. So disjoint sketches are never alike, which skips
   * most comparisons of unrelated subtrees.
   */
  const sketches = new Map<string, Uint32Array>();
  const partsMemo = new Map<string, NormNode[]>();
  const parts = (node: NormNode): NormNode[] => {
    let value = partsMemo.get(node.id);
    if (value === undefined) partsMemo.set(node.id, (value = partsOf(node)));
    return value;
  };
  const sketchOf = (node: NormNode): Uint32Array => {
    let value = sketches.get(node.id);
    if (value !== undefined) return value;
    value = new Uint32Array(4);
    const own = parts(node);
    if (own.length === 0) {
      let hash = 2166136261;
      const text = [
        node.kind,
        ...Array.from({ length: atomCount(node) }, (_, n) => atomAt(node, n)),
      ]
        .map(String)
        .join("\0");
      for (let n = 0; n < text.length; n += 1)
        hash = Math.imul(hash ^ text.charCodeAt(n), 16777619);
      value[(hash >>> 30) & 3] = 1 << ((hash >>> 25) & 31);
    } else
      for (const part of own) {
        const mask = sketchOf(part);
        for (let w = 0; w < 4; w += 1) value[w]! |= mask[w]!;
      }
    sketches.set(node.id, value);
    return value;
  };
  const disjoint = (a: NormNode, b: NormNode): boolean => {
    const x = sketchOf(a),
      y = sketchOf(b);
    return (
      (x[0]! & y[0]!) === 0 &&
      (x[1]! & y[1]!) === 0 &&
      (x[2]! & y[2]!) === 0 &&
      (x[3]! & y[3]!) === 0
    );
  };
  const like = (a: NormNode, b: NormNode): number => {
    let row = memo.get(a.id);
    const known = row?.get(b.id);
    if (known !== undefined) return known;
    if (row === undefined) memo.set(a.id, (row = new Map()));
    const value = compute(a, b);
    row.set(b.id, value);
    return value;
  };
  /** The count of `a`'s parts equal to one of `b`'s, each part of `b` matching at most one. */
  const equalShare = (
    a: NormNode,
    b: NormNode,
    aUsed = new Set<number>(),
    bUsed = new Set<number>(),
  ): number => {
    const bParts = parts(b);
    for (const [n, x] of parts(a).entries()) {
      const m = bParts.findIndex((y, k) => !bUsed.has(k) && same(x, y));
      if (m < 0) continue;
      aUsed.add(n);
      bUsed.add(m);
    }
    return aUsed.size;
  };
  const compute = (a: NormNode, b: NormNode): number => {
    if (a.kind !== b.kind || !sameAtoms(a, b) || disjoint(a, b) || !similar(a, b, same)) return -1;
    const aParts = parts(a),
      bParts = parts(b);
    const most = Math.max(aParts.length, bParts.length);
    if (most === 0) return 1;
    // One side has under half the other's parts: not alike, without comparing any.
    if (Math.min(aParts.length, bParts.length) * 2 < most) return -1;
    // Equal parts first, so an alike part does not take an equal one's match.
    const aUsed = new Set<number>(),
      bUsed = new Set<number>();
    equalShare(a, b, aUsed, bUsed);
    // Then each other part of `a` with the first remaining part of `b` it is like, in order.
    let score = aUsed.size;
    for (const [n, x] of aParts.entries()) {
      if (aUsed.has(n)) continue;
      for (const [k, y] of bParts.entries()) {
        if (bUsed.has(k)) continue;
        const value = like(x, y);
        if (value < 0) continue;
        aUsed.add(n);
        bUsed.add(k);
        score += value;
        break;
      }
    }
    if (aUsed.size * 2 < most) return -1;
    // A wrapper: a part equal to the other node, or of its kind and atoms with half its parts
    // equal and more of them than the wrapper has, so a `<div class="row">` nested in a like one
    // is no wrapper of its own copy.
    const holds = (outer: NormNode, inner: NormNode) =>
      parts(outer).some((part) => {
        if (same(part, inner)) return true;
        if (part.kind !== inner.kind || !sameAtoms(part, inner) || !similar(part, inner, same))
          return false;
        const shared = equalShare(part, inner);
        return (
          shared * 2 >= Math.max(parts(part).length, parts(inner).length) &&
          shared > equalShare(outer, inner)
        );
      });
    return holds(a, b) || holds(b, a) ? -1 : score / most;
  };
  return like;
}

/** The longest common subsequence of content (`sameContent`) as matched index pairs, in order. */
function matches(
  a: readonly NormNode[],
  b: readonly NormNode[],
  sameContent: Same,
): (readonly [number, number])[] {
  let head = 0;
  while (head < a.length && head < b.length && a[head]!.id === b[head]!.id) head += 1;
  let tail = 0;
  while (
    tail < a.length - head &&
    tail < b.length - head &&
    a[a.length - 1 - tail]!.id === b[b.length - 1 - tail]!.id
  )
    tail += 1;
  const n = a.length - head - tail,
    m = b.length - head - tail;
  const table = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i -= 1)
    for (let j = m - 1; j >= 0; j -= 1)
      table[i]![j] = sameContent(a[head + i]!, b[head + j]!)
        ? table[i + 1]![j + 1]! + 1
        : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
  const pairs: (readonly [number, number])[] = [];
  for (let i = 0; i < head; i += 1) pairs.push([i, i]);
  for (let i = 0, j = 0; i < n && j < m;) {
    if (sameContent(a[head + i]!, b[head + j]!)) {
      pairs.push([head + i, head + j]);
      i += 1;
      j += 1;
    } else if (table[i + 1]![j]! >= table[i]![j + 1]!) i += 1;
    else j += 1;
  }
  for (let k = tail; k > 0; k -= 1) pairs.push([a.length - k, b.length - k]);
  return pairs;
}

/**
 * The one index under `count` whose `score` is highest, if no other ties it; scores below 0 are
 * no candidates.
 */
function bestOf(count: number, score: (n: number) => number): number | undefined {
  let best: number | undefined,
    top = -1,
    tied = false;
  for (let n = 0; n < count; n += 1) {
    const value = score(n);
    if (value < 0 || value < top) continue;
    if (value === top) tied = true;
    else {
      best = n;
      top = value;
      tied = false;
    }
  }
  return tied ? undefined : best;
}

/**
 * `side`'s edits of `base` as hunks, and the side index of each base item it kept unchanged. An
 * item matched only up to key order is a paired change, so the node merge keeps its order.
 *
 * Items the content alignment leaves unmatched fall into gaps between matches. Each such item's
 * best is the one item of the other side's whole list it is most like (`likenessOf`), if no other
 * ties it. A base item and a side item of one gap that are each other's best are an anchor; an
 * item whose best lies elsewhere moved there, or is a copy of it. Anchors out of order (a swap)
 * pair nothing in the gap. Otherwise a gap of equal length with every anchor at its position pairs
 * each item with the one at its position when neither's best lies elsewhere and they are alike
 * (an element or object literal, which a hand edit may replace by another of its tag) or of one
 * kind (anything else, such as a `return` whose edits lie in its fixed children), and any other
 * gap pairs only its anchors. So a `<header>` whose `<h1>` changed pairs with its base while the
 * hand edit wraps the header's next sibling in a new element, and a form replaced by an unrelated
 * one, or two cards swapped, pair with nothing.
 */
function hunksOf(
  base: readonly NormNode[],
  side: readonly NormNode[],
  same: Same,
  like: Likeness,
): { readonly hunks: readonly Hunk[]; readonly kept: ReadonlyMap<number, number> } {
  const hunks: Hunk[] = [];
  const kept = new Map<number, number>();
  const pairs = matches(base, side, same);
  const matchedBase = new Set(pairs.map(([i]) => i)),
    matchedSide = new Set(pairs.map(([, j]) => j));
  const baseBest = new Map<number, number | undefined>(),
    sideBest = new Map<number, number | undefined>();
  for (let i = 0; i < base.length; i += 1)
    if (!matchedBase.has(i))
      baseBest.set(
        i,
        // A matched side item is the base item it equals, so no other base item went there.
        bestOf(side.length, (j) => (matchedSide.has(j) ? -1 : like(base[i]!, side[j]!))),
      );
  for (let j = 0; j < side.length; j += 1)
    if (!matchedSide.has(j))
      sideBest.set(
        j,
        bestOf(base.length, (i) => like(base[i]!, side[j]!)),
      );
  let b = 0,
    s = 0;
  const unpaired = (b0: number, b1: number, s0: number, s1: number) => {
    if (b1 > b0 || s1 > s0)
      hunks.push({
        start: b0,
        end: b1,
        items: Array.from({ length: s1 - s0 }, (_, k) => s0 + k),
        paired: false,
      });
  };
  /** The gap `base[b, bEnd)` against `side[s, sEnd)`. */
  const gap = (bEnd: number, sEnd: number) => {
    const length = bEnd - b;
    let anchors: (readonly [number, number])[] = [];
    for (let i = b; i < bEnd; i += 1) {
      const j = baseBest.get(i);
      if (j !== undefined && j >= s && j < sEnd && sideBest.get(j) === i) anchors.push([i, j]);
    }
    const free = (best: number | undefined, partner: number) =>
      best === undefined || best === partner;
    if (anchors.some(([, j], n) => n > 0 && j < anchors[n - 1]![1])) anchors = [];
    else if (length === sEnd - s && anchors.every(([i, j]) => i - b === j - s))
      anchors = Array.from({ length }, (_, k) => [b + k, s + k] as const).filter(
        ([i, j]) =>
          (Element.is(base[i]!) || ObjectLit.is(base[i]!)
            ? like(base[i]!, side[j]!) >= 0
            : similar(base[i]!, side[j]!, same)) &&
          free(baseBest.get(i), j) &&
          free(sideBest.get(j), i),
      );
    let b0 = b,
      s0 = s;
    for (const [i, j] of anchors) {
      unpaired(b0, i, s0, j);
      hunks.push({ start: i, end: i + 1, items: [j], paired: true });
      b0 = i + 1;
      s0 = j + 1;
    }
    unpaired(b0, bEnd, s0, sEnd);
  };
  for (const [i, j] of pairs) {
    gap(i, j);
    if (base[i]!.id === side[j]!.id) kept.set(i, j);
    else hunks.push({ start: i, end: i + 1, items: [j], paired: true, order: true });
    b = i + 1;
    s = j + 1;
  }
  gap(base.length, side.length);
  return { hunks, kept };
}

const at = (path: Path, index: number): Path => [...path, index];

/**
 * Keyed items of the list at `owner` (a `base` path) that `ours` puts back where `theirs`
 * removed them: each takes `ours`' item, changed or not, so the removal is undone, not kept.
 */
export interface NfMergeRestoreV1 {
  readonly owner: Path;
  readonly keys: ReadonlySet<string>;
}

/** Merges `theirs` and `ours` against `base`; see the module comment for the rules, and `restore` (`NfMergeRestoreV1`). */
export function mergeNfTreesV1(
  base: NormNode,
  theirs: NormNode,
  ours: NormNode,
  restore: readonly NfMergeRestoreV1[] = [],
): NfTreeMergeV1 {
  const restoredAt = (owner: Path, key: string) =>
    restore.some(
      (row) =>
        row.keys.has(key) &&
        row.owner.length === owner.length &&
        row.owner.every((step, index) => owner[index] === step),
    );
  /** Whether a restored list lies at or below `path`, where `ours` equal to `base` still merges. */
  const restoresUnder = (path: Path) =>
    restore.some(
      (row) =>
        row.owner.length >= path.length && path.every((step, index) => row.owner[index] === step),
    );
  const conflicts: NfMergeConflictV1[] = [];
  const sameContent = contentEquality();
  const like = likenessOf(sameContent);
  const kept: NfMergeKeptV1[] = [];
  const regions: NfMergeRegionV1[] = [];
  const conflict = (reason: NfMergeConflictReasonV1, b: Path, t: Path, o: Path) =>
    void conflicts.push({ reason, base: b, theirs: t, ours: o });

  /** `theirs`' changes against `base`, as small as alignment finds them. */
  const describe = (b: NormNode, t: NormNode, bp: Path, tp: Path): void => {
    if (b.id === t.id) return;
    const fixed = FIXED.get(b.kind);
    if (
      b.kind !== t.kind ||
      !sameAtoms(b, t) ||
      fixed === undefined ||
      childCount(b) < fixed ||
      childCount(t) < fixed
    ) {
      kept.push({ change: "changed", base: bp, theirs: tp });
      return;
    }
    for (let index = 0; index < fixed; index += 1)
      describe(childAt(b, index), childAt(t, index), at(bp, index), at(tp, index));
    const bItems = childrenOf(b).slice(fixed),
      tItems = childrenOf(t).slice(fixed);
    const bKeys = keysOf(b, bItems),
      tKeys = keysOf(t, tItems);
    if (bKeys !== undefined && tKeys !== undefined) {
      for (const [i, key] of bKeys.entries()) {
        const j = tKeys.indexOf(key);
        if (j < 0) kept.push({ change: "removed", base: at(bp, fixed + i) });
        else describe(bItems[i]!, tItems[j]!, at(bp, fixed + i), at(tp, fixed + j));
      }
      for (const [j, key] of tKeys.entries())
        if (!bKeys.includes(key)) kept.push({ change: "added", theirs: at(tp, fixed + j) });
      return;
    }
    for (const hunk of hunksOf(bItems, tItems, sameContent, like).hunks) {
      if (hunk.paired) {
        describe(
          bItems[hunk.start]!,
          tItems[hunk.items[0]!]!,
          at(bp, fixed + hunk.start),
          at(tp, fixed + hunk.items[0]!),
        );
        continue;
      }
      for (let i = hunk.start; i < hunk.end; i += 1)
        kept.push({ change: "removed", base: at(bp, fixed + i) });
      for (const j of hunk.items) kept.push({ change: "added", theirs: at(tp, fixed + j) });
    }
  };

  const takeTheirs = (b: NormNode, t: NormNode, bp: Path, tp: Path, mp: Path): Plain => {
    regions.push({ from: "theirs", theirs: tp, merged: mp });
    describe(b, t, bp, tp);
    return t;
  };

  const node = (
    b: NormNode,
    t: NormNode,
    o: NormNode,
    bp: Path,
    tp: Path,
    op: Path,
    mp: Path,
  ): Plain | undefined => {
    if (o.id === b.id && !restoresUnder(bp)) return takeTheirs(b, t, bp, tp, mp);
    if (t.id === b.id) {
      regions.push({ from: "ours", base: bp, theirs: tp, ours: op, merged: mp });
      return o;
    }
    if (o.id === t.id) {
      regions.push({ from: "theirs", theirs: tp, merged: mp });
      return t;
    }
    const fixed = FIXED.get(b.kind);
    if (
      b.kind !== t.kind ||
      b.kind !== o.kind ||
      !sameAtoms(b, t) ||
      !sameAtoms(b, o) ||
      fixed === undefined ||
      Math.min(childCount(b), childCount(t), childCount(o)) < fixed
    ) {
      conflict("both-changed", bp, tp, op);
      return undefined;
    }
    regions.push({ from: "node", theirs: tp, merged: mp });
    const children: Plain[] = [];
    let failed = false;
    for (let index = 0; index < fixed; index += 1) {
      const child = node(
        childAt(b, index),
        childAt(t, index),
        childAt(o, index),
        at(bp, index),
        at(tp, index),
        at(op, index),
        at(mp, index),
      );
      if (child === undefined) failed = true;
      else children.push(child);
    }
    const list = merged(b, t, o, fixed, bp, tp, op, mp);
    if (list === undefined || failed) return undefined;
    return withChildren(b, [...children, ...list], b);
  };

  /** The merged list children of `b`, `t` and `o` after their `fixed` children. */
  const merged = (
    b: NormNode,
    t: NormNode,
    o: NormNode,
    fixed: number,
    bp: Path,
    tp: Path,
    op: Path,
    mp: Path,
  ): Plain[] | undefined => {
    const bItems = childrenOf(b).slice(fixed),
      tItems = childrenOf(t).slice(fixed),
      oItems = childrenOf(o).slice(fixed);
    const bKeys = keysOf(b, bItems),
      tKeys = keysOf(t, tItems),
      oKeys = keysOf(o, oItems);
    return bKeys !== undefined && tKeys !== undefined && oKeys !== undefined ? keyed() : ordered();

    function keyed(): Plain[] | undefined {
      const reordered = (side: readonly string[]) => {
        const common = side.filter((key) => bKeys!.includes(key));
        const order = bKeys!.filter((key) => side.includes(key));
        return common.some((key, index) => key !== order[index]);
      };
      const tMoved = reordered(tKeys!),
        oMoved = reordered(oKeys!);
      // Both sides reordered: they conflict unless they put their shared keys in one order.
      if (tMoved && oMoved) {
        const shared = tKeys!.filter((key) => oKeys!.includes(key));
        if (shared.some((key, index) => key !== oKeys!.filter((k) => tKeys!.includes(k))[index])) {
          conflict("reordered", bp, tp, op);
          return undefined;
        }
      }
      type Fate =
        | { readonly take: "theirs"; readonly j: number }
        | { readonly take: "ours"; readonly k: number }
        | { readonly take: "merge"; readonly i: number; readonly j: number; readonly k: number };
      const fates = new Map<string, Fate>();
      let failed = false;
      for (const key of new Set([...bKeys!, ...tKeys!, ...oKeys!])) {
        const i = bKeys!.indexOf(key),
          j = tKeys!.indexOf(key),
          k = oKeys!.indexOf(key);
        if (i >= 0) {
          if (j < 0 && k < 0) continue;
          // Put back by `ours` (`restore`): `theirs`' removal is undone.
          if (j < 0 && restoredAt(bp, key)) {
            fates.set(key, { take: "ours", k });
            continue;
          }
          if (j < 0 || k < 0) {
            // Removed on one side: it stays removed unless the other side changed it.
            // A removal beside a change of key order alone loses nothing.
            const changed = !sameContent(j < 0 ? oItems[k]! : tItems[j]!, bItems[i]!);
            if (changed) {
              conflict(
                "removed-changed",
                at(bp, fixed + i),
                j < 0 ? tp : at(tp, fixed + j),
                k < 0 ? op : at(op, fixed + k),
              );
              failed = true;
            } else if (j < 0) kept.push({ change: "removed", base: at(bp, fixed + i) });
            continue;
          }
          fates.set(key, { take: "merge", i, j, k });
        } else if (j >= 0 && k >= 0 && tItems[j]!.id !== oItems[k]!.id) {
          conflict("same-position", bp, at(tp, fixed + j), at(op, fixed + k));
          failed = true;
        } else if (j >= 0) {
          if (k < 0) kept.push({ change: "added", theirs: at(tp, fixed + j) });
          fates.set(key, { take: "theirs", j });
        } else fates.set(key, { take: "ours", k });
      }
      if (failed) return undefined;
      // The side that reordered gives the order; the other side's new keys follow their predecessors.
      const [primary, other] = oMoved && !tMoved ? [oKeys!, tKeys!] : [tKeys!, oKeys!];
      const order = primary.filter((key) => fates.has(key));
      for (const [index, key] of other.entries()) {
        if (!fates.has(key) || order.includes(key)) continue;
        let after = -1;
        for (let n = index - 1; n >= 0 && after < 0; n -= 1) after = order.indexOf(other[n]!);
        order.splice(after + 1, 0, key);
      }
      const out: Plain[] = [];
      for (const [n, key] of order.entries()) {
        const fate = fates.get(key)!;
        const path = at(mp, fixed + n);
        if (fate.take === "ours") out.push(oItems[fate.k]!);
        else if (fate.take === "theirs") {
          regions.push({ from: "theirs", theirs: at(tp, fixed + fate.j), merged: path });
          out.push(tItems[fate.j]!);
        } else {
          const value = node(
            bItems[fate.i]!,
            tItems[fate.j]!,
            oItems[fate.k]!,
            at(bp, fixed + fate.i),
            at(tp, fixed + fate.j),
            at(op, fixed + fate.k),
            path,
          );
          if (value === undefined) failed = true;
          else out.push(value);
        }
      }
      return failed ? undefined : out;
    }

    function ordered(): Plain[] | undefined {
      const theirsDiff = hunksOf(bItems, tItems, sameContent, like),
        oursDiff = hunksOf(bItems, oItems, sameContent, like);
      const tHunks = theirsDiff.hunks,
        oHunks = oursDiff.hunks;
      const absorbed = new Set<Hunk>();
      const both = new Map<number, readonly [Hunk, Hunk]>();
      let failed = false;
      const itemPath = (path: Path, hunk: Hunk) =>
        hunk.items.length === 0 ? path : at(path, fixed + hunk.items[0]!);
      for (const th of tHunks)
        for (const oh of oHunks) {
          const sameItems =
            th.items.length === oh.items.length &&
            th.items.every((j, n) => tItems[j]!.id === oItems[oh.items[n]!]!.id);
          if (th.paired && oh.paired && th.start === oh.start) {
            both.set(th.start, [th, oh]);
            continue;
          }
          const empty = (h: Hunk) => h.start === h.end;
          const touch =
            empty(th) && empty(oh)
              ? th.start === oh.start
              : empty(th)
                ? oh.start < th.start && th.start < oh.end
                : empty(oh)
                  ? th.start < oh.start && oh.start < th.end
                  : Math.max(th.start, oh.start) < Math.min(th.end, oh.end);
          if (!touch) continue;
          if (th.start === oh.start && th.end === oh.end && sameItems) {
            absorbed.add(oh);
            continue;
          }
          // The other side removed or replaced the item: its key order alone is no edit to keep.
          if (th.order === true || oh.order === true) {
            absorbed.add(th.order === true ? th : oh);
            continue;
          }
          conflict(
            empty(th) && empty(oh)
              ? "same-position"
              : th.items.length === 0 || oh.items.length === 0
                ? "removed-changed"
                : "overlapping",
            at(bp, fixed + Math.min(th.start, oh.start)),
            itemPath(tp, th),
            itemPath(op, oh),
          );
          failed = true;
        }
      if (failed) return undefined;
      // One item, or one name, added on both sides at different places would stand twice.
      const paired = new Set([...both.values()].flat());
      const added = (hunks: readonly Hunk[]) =>
        hunks.flatMap((hunk) =>
          absorbed.has(hunk) || paired.has(hunk) || hunk.order === true
            ? []
            : hunk.items.map((j) => [hunk, j] as const),
        );
      const oursAdded = added(oHunks);
      for (const [th, j] of added(tHunks))
        for (const [, k] of oursAdded) {
          const name = keyOf(b, tItems[j]!);
          if (
            !sameContent(tItems[j]!, oItems[k]!) &&
            (name === undefined || name !== keyOf(b, oItems[k]!))
          )
            continue;
          conflict("added-twice", at(bp, fixed + th.start), at(tp, fixed + j), at(op, fixed + k));
          failed = true;
        }
      if (failed) return undefined;
      const out: Plain[] = [];
      const here = () => at(mp, fixed + out.length);
      const insertsAt = (hunks: readonly Hunk[], p: number) =>
        hunks.find((h) => h.start === p && h.end === p && !absorbed.has(h));
      const startsAt = (hunks: readonly Hunk[], p: number) =>
        hunks.find((h) => h.start === p && h.end > p && !absorbed.has(h));
      const emitTheirs = (hunk: Hunk) => {
        for (let i = hunk.start; i < hunk.end; i += 1)
          kept.push({ change: "removed", base: at(bp, fixed + i) });
        for (const j of hunk.items) {
          kept.push({ change: "added", theirs: at(tp, fixed + j) });
          regions.push({ from: "theirs", theirs: at(tp, fixed + j), merged: here() });
          out.push(tItems[j]!);
        }
      };
      const emitOurs = (hunk: Hunk) => {
        for (const j of hunk.items) out.push(oItems[j]!);
      };
      for (let p = 0; ;) {
        const tInsert = insertsAt(tHunks, p),
          oInsert = insertsAt(oHunks, p);
        if (tInsert !== undefined) emitTheirs(tInsert);
        if (oInsert !== undefined) emitOurs(oInsert);
        if (p >= bItems.length) break;
        const pair = both.get(p);
        if (pair !== undefined) {
          const [th, oh] = pair;
          const j = th.items[0]!,
            k = oh.items[0]!;
          const value = node(
            bItems[p]!,
            tItems[j]!,
            oItems[k]!,
            at(bp, fixed + p),
            at(tp, fixed + j),
            at(op, fixed + k),
            here(),
          );
          if (value === undefined) failed = true;
          else out.push(value);
          p += 1;
          continue;
        }
        const th = startsAt(tHunks, p),
          oh = startsAt(oHunks, p);
        if (th !== undefined) {
          if (th.paired) {
            const j = th.items[0]!;
            out.push(
              takeTheirs(bItems[p]!, tItems[j]!, at(bp, fixed + p), at(tp, fixed + j), here()),
            );
          } else emitTheirs(th);
          p = th.end;
          continue;
        }
        if (oh !== undefined) {
          const j = theirsDiff.kept.get(p);
          if (oh.paired && j !== undefined)
            regions.push({
              from: "ours",
              base: at(bp, fixed + p),
              theirs: at(tp, fixed + j),
              ours: at(op, fixed + oh.items[0]!),
              merged: here(),
            });
          emitOurs(oh);
          p = oh.end;
          continue;
        }
        const j = theirsDiff.kept.get(p)!;
        regions.push({ from: "theirs", theirs: at(tp, fixed + j), merged: here() });
        out.push(tItems[j]!);
        p += 1;
      }
      return failed ? undefined : out;
    }
  };

  const value = node(base, theirs, ours, [], [], [], []);
  return value === undefined || conflicts.length > 0
    ? { kind: "conflict", conflicts }
    : { kind: "merged", node: issue(value), kept, regions };
}
