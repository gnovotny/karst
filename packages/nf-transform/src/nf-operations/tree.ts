/**
 * Structural tree edits and path tracking. Inputs are never mutated: an edit
 * rebuilds the nodes on the path to the change and shares every other subtree.
 */
import {
  childAt,
  forEachChild,
  mapChildren,
  type JsonValue,
  type NodeLike,
  type NormNode,
} from "@karst/nf-core";
import { Block, ExprStmt, Module, StrLit } from "@karst/nf-core/nodes";

import { assignIdsSync } from "../hash";
import type { ProtoNode } from "../proto";
import type { NfFragmentNodeV1 } from "./types";

/** A node whose id, if any, is not trusted; `issue` assigns canonical ids. */
export type Plain = NfFragmentNodeV1;
export type Path = readonly number[];

/**
 * The statements of a statement list: a module root or a block. Both lists start at child 0, so a
 * statement's list index is its child index (and its last path step).
 */
export function statementsOf<N extends NodeLike>(node: N): readonly N["children"][number][] {
  if (Module.is(node)) return Module.statements(node);
  if (Block.is(node)) return Block.statements(node);
  throw new TypeError(`a ${node.kind} is not a statement list`);
}

/** A string-literal expression statement: a directive when it leads its statement list. */
export function isDirectiveStatement(node: Plain): boolean {
  if (!ExprStmt.is(node)) return false;
  const expression: Plain | undefined = ExprStmt.expression(node);
  return expression !== undefined && StrLit.is(expression);
}

const sameChild = (child: Plain): Plain => child;

/** Export flags of a top-level declaration. */
export interface ExportFlags {
  readonly exported?: true;
  readonly defaultExport?: true;
}

/**
 * Structural rebuilder, the one whole-node reader of this package's edits: the node's kind and
 * atoms verbatim, new children, and the given export flags (by default the node's own).
 */
export function withChildren(
  node: Plain,
  children: readonly Plain[],
  flags: ExportFlags = node,
): Plain {
  return {
    kind: node.kind,
    atoms: node.atoms,
    children,
    ...(flags.exported === true ? { exported: true as const } : {}),
    ...(flags.defaultExport === true ? { defaultExport: true as const } : {}),
  };
}

/** The node with the given export flags in place of its own. */
export const withExportFlags = (node: Plain, flags: ExportFlags): Plain =>
  withChildren(node, mapChildren(node, sameChild), flags);

/** Replace `deleteCount` children of the node at `parent` from `index` with `inserted`. */
export function spliceAt(
  root: Plain,
  parent: Path,
  index: number,
  deleteCount: number,
  inserted: readonly Plain[],
): Plain {
  // Structural walker: copies every child of any kind along the path.
  const children = mapChildren(root, sameChild);
  if (parent.length === 0) {
    children.splice(index, deleteCount, ...inserted);
    return withChildren(root, children);
  }
  const [head, ...rest] = parent;
  children[head!] = spliceAt(childAt(root, head!), rest, index, deleteCount, inserted);
  return withChildren(root, children);
}

/**
 * The node with a fresh identity and the same atoms and children, so per-node side tables keyed by
 * identity (attached import locals) do not apply to it.
 */
export const detachedNode = (node: Plain): Plain =>
  withChildren(node, mapChildren(node, sameChild));

export function replaceAt(root: Plain, path: Path, replacement: Plain): Plain {
  return spliceAt(root, path.slice(0, -1), path.at(-1)!, 1, [replacement]);
}

/**
 * Literal NF as the normalizer builds it: `-1` is `Unary["-"](NumLit["1"])`. A value with no
 * literal form returns the reason instead.
 */
export function literalNode(value: JsonValue): Plain | string {
  const node = (
    kind: Plain["kind"],
    atoms: readonly string[] = [],
    children: readonly Plain[] = [],
  ): Plain => ({ kind, atoms, children });
  if (value === null) return node("NullLit");
  switch (typeof value) {
    case "string":
      return node("StrLit", [value]);
    case "boolean":
      return node("BoolLit", [String(value)]);
    case "number":
      if (!Number.isFinite(value)) return `the number ${String(value)} has no literal form`;
      return value < 0 || Object.is(value, -0)
        ? node("Unary", ["-"], [node("NumLit", [String(-value)])])
        : node("NumLit", [String(value)]);
    case "object": {
      if (Array.isArray(value)) {
        const items: Plain[] = [];
        for (const item of value) {
          const lowered = literalNode(item);
          if (typeof lowered === "string") return lowered;
          items.push(lowered);
        }
        return node("ArrayLit", [], items);
      }
      const props: Plain[] = [];
      for (const [key, item] of Object.entries(value)) {
        if (key === "__proto__") return "a JSON literal may not set __proto__";
        const lowered = literalNode(item);
        if (typeof lowered === "string") return lowered;
        props.push(node("Prop", [key], [lowered]));
      }
      return node("ObjectLit", [], props);
    }
    default:
      return `a ${typeof value} has no literal form`;
  }
}

/** Canonical ids for a structural tree (the one NF merkle walk). */
export function issue(root: Plain): NormNode {
  return assignIdsSync(root as ProtoNode);
}

export function formatPath(path: Path): string {
  return `root${path.map((index) => `.${index}`).join("")}`;
}

export function parsePath(text: string): number[] | null {
  if (text === "root") return [];
  if (!text.startsWith("root.")) return null;
  const parts = text.slice(5).split(".").map(Number);
  return parts.every((part) => Number.isSafeInteger(part) && part >= 0) ? parts : null;
}

// A plain loop: tracker updates call this once per tracked node per edit.
export const isPrefix = (prefix: Path, path: Path): boolean => {
  if (prefix.length > path.length) return false;
  for (let at = 0; at < prefix.length; at += 1) if (path[at] !== prefix[at]) return false;
  return true;
};

export const samePath = (left: Path, right: Path): boolean =>
  left.length === right.length && isPrefix(left, right);

/** Every path whose node has content id `id` (structural walker: every child, type edges included). */
export function pathsOfId(root: NormNode, id: string): number[][] {
  const found: number[][] = [];
  const walk = (node: NormNode, path: number[]): void => {
    if (node.id === id) found.push([...path]);
    forEachChild(node, (child, index) => walk(child, [...path, index]));
  };
  walk(root, []);
  return found;
}

/**
 * A position followed through the batch's edits. `path` becomes null when an
 * edit removes or replaces the node it names. A `row` tracker (a comment owner
 * or anchor) survives the replacement of exactly its node; the operation has
 * already decided that the comment stays outside the replaced code.
 */
export interface Tracker {
  path: number[] | null;
  readonly role: "ref" | "row";
}

export type Transform =
  | {
      readonly kind: "insert";
      readonly parent: Path;
      readonly index: number;
      readonly count: number;
    }
  | { readonly kind: "replace"; readonly at: Path }
  | { readonly kind: "remove"; readonly parent: Path; readonly index: number }
  /** Every child of `parent` moved, in order, to the same index below `to`. */
  | { readonly kind: "nest"; readonly parent: Path; readonly to: Path }
  /** The node at `from` removed, then inserted at `to`, a path after the removal. */
  | { readonly kind: "move"; readonly from: Path; readonly to: Path };

export function applyTransform(tracker: Tracker, transform: Transform): void {
  const path = tracker.path;
  if (path === null) return;
  if (transform.kind === "insert") {
    const depth = transform.parent.length;
    if (
      path.length > depth &&
      isPrefix(transform.parent, path) &&
      path[depth]! >= transform.index
    ) {
      path[depth] = path[depth]! + transform.count;
    }
    return;
  }
  if (transform.kind === "nest") {
    if (path.length > transform.parent.length && isPrefix(transform.parent, path)) {
      tracker.path = [...transform.to, ...path.slice(transform.parent.length)];
    }
    return;
  }
  if (transform.kind === "move") {
    if (isPrefix(transform.from, path)) {
      tracker.path = [...transform.to, ...path.slice(transform.from.length)];
      return;
    }
    applyTransform(tracker, {
      kind: "remove",
      parent: transform.from.slice(0, -1),
      index: transform.from.at(-1)!,
    });
    applyTransform(tracker, {
      kind: "insert",
      parent: transform.to.slice(0, -1),
      index: transform.to.at(-1)!,
      count: 1,
    });
    return;
  }
  if (transform.kind === "remove") {
    const depth = transform.parent.length;
    if (path.length <= depth || !isPrefix(transform.parent, path)) return;
    if (path[depth] === transform.index) tracker.path = null;
    else if (path[depth]! > transform.index) path[depth] = path[depth]! - 1;
    return;
  }
  if (!isPrefix(transform.at, path)) return;
  if (path.length > transform.at.length || tracker.role === "ref") tracker.path = null;
}

/**
 * The inverse of `applyTransform` for a `ref` tracker: where the node at `path`, read after
 * `transform`, was before it, or null for a node the transform made (an inserted node, a
 * replacement, a nesting wrapper) and every node below one.
 */
export function unapplyTransform(path: readonly number[], transform: Transform): number[] | null {
  const before = [...path];
  switch (transform.kind) {
    case "insert": {
      const depth = transform.parent.length;
      if (before.length <= depth || !isPrefix(transform.parent, before)) return before;
      const index = before[depth]!;
      if (index >= transform.index + transform.count) before[depth] = index - transform.count;
      else if (index >= transform.index) return null;
      return before;
    }
    case "remove": {
      const depth = transform.parent.length;
      if (
        before.length > depth &&
        isPrefix(transform.parent, before) &&
        before[depth]! >= transform.index
      )
        before[depth] = before[depth]! + 1;
      return before;
    }
    case "replace":
      return isPrefix(transform.at, before) ? null : before;
    case "nest":
      if (isPrefix(transform.to, before) && before.length > transform.to.length)
        return [...transform.parent, ...before.slice(transform.to.length)];
      // Every other path below the parent is on the new wrapper chain.
      return before.length > transform.parent.length && isPrefix(transform.parent, before)
        ? null
        : before;
    case "move": {
      if (isPrefix(transform.to, before))
        return [...transform.from, ...before.slice(transform.to.length)];
      const inserted = unapplyTransform(before, {
        kind: "insert",
        parent: transform.to.slice(0, -1),
        index: transform.to.at(-1)!,
        count: 1,
      });
      return inserted === null
        ? null
        : unapplyTransform(inserted, {
            kind: "remove",
            parent: transform.from.slice(0, -1),
            index: transform.from.at(-1)!,
          });
    }
  }
}
