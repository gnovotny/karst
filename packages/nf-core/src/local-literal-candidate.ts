/**
 * Local literal candidates: the unit a save of one literal will produce, built in the editing page
 * before the save (`docs/specs/execution.md#previews`).
 *
 * Problem: a typed `h1` text reaches the page only after a host round trip and a release. For a
 * literal slot (a literal JSX attribute value, or an element's sole text child) the save is one
 * node replacement the page can perform itself.
 *
 * Example: the running unit of `app/main.tsx` holds `<h1>Hello</h1>`; the host named its text slot
 * by the path from the module root to the `JsxText`. Typing "Quarterly results" builds that
 * `JsxText`, rehashes its ancestors to a new module id, and renames the holding declaration's owned
 * row and the site rows on the path. The save of the same text writes the same module NF (P1), and
 * derivation reads the literal only as content (P2), so the saved unit equals the candidate but for
 * site spans, which only the saved bytes give.
 *
 * Browser-safe: no Node imports.
 */
import { hashCanonicalId, idToDigest } from "@karst/crypto";

import { DEFAULT_EXPORT_HASH_ATOM, EXPORT_HASH_ATOM } from "./content-address";
import { authoredElementAttributesV1 } from "./element-attributes";
import { Attr, BoolLit, Element, JsxText, NumLit, StrLit, Unary } from "./generated/nodes.gen";
import type { DecodedNfUnitV1 } from "./nf-unit";
import type { NormNode } from "./node";
import { idPayload } from "./payload";
import { childAt, mapChildren, nodeAtPath } from "./schema/walk";

/**
 * A literal the host offers for local preview: a literal attribute value or an element's sole
 * text child in one issued unit. `kind` says only that a slot exists; the leaf follows the value.
 */
export interface LocalLiteralSlotV1 {
  readonly target:
    | { readonly kind: "attribute"; readonly name: string }
    | { readonly kind: "text" };
  readonly kind: "string" | "number" | "boolean" | "text";
  /** The issued unit's `moduleId` (its module NF root id). */
  readonly moduleId: string;
  /** The issued unit's id; the runtime checks it against the running unit. */
  readonly unitId: string;
  /** Child-slot path from the module NF root to the literal node. */
  readonly path: readonly number[];
}

/** The value the save writes: Helm's `StructureLiteralV1`, plus the text `jsx.content.set` sends. */
export type LocalLiteralValueV1 =
  | { readonly kind: "string"; readonly text: string }
  | { readonly kind: "number"; readonly number: number }
  | { readonly kind: "boolean"; readonly boolean: boolean }
  | { readonly kind: "text"; readonly text: string };

export type LocalLiteralCandidateResultV1 =
  | { readonly ok: true; readonly unit: DecodedNfUnitV1 }
  | { readonly ok: false; readonly reason: string };

/** A UTF-16 code unit that is half of no pair: the executor refuses such text. */
const LONE_SURROGATE = /\p{Cs}/u;

/**
 * `root` with the node at `path` replaced by `leaf`. Each ancestor keeps its kind, atoms and export
 * flags and takes a new id hashed over `idPayload` of its kind, its atoms with the export atoms
 * (`EXPORT_HASH_ATOM`, `DEFAULT_EXPORT_HASH_ATOM`) appended, and its child digests, as
 * `assignContentIds` hashes it; `makeNode` hashes no export flags and gives other ids. Nodes off
 * the path are shared, not copied. The new ancestors are frozen but not issued
 * (`isIssuedContentAddressedNode` is false for them).
 */
export function replaceLiteralV1(
  root: NormNode,
  path: readonly number[],
  leaf: NormNode,
): NormNode {
  if (path.length === 0) return leaf;
  const [at, ...rest] = path as [number, ...number[]];
  const children = mapChildren(root, (child, index) =>
    index === at ? replaceLiteralV1(child, rest, leaf) : child,
  );
  const atoms = [
    ...root.atoms,
    ...(root.exported === true ? [EXPORT_HASH_ATOM] : []),
    ...(root.defaultExport === true ? [DEFAULT_EXPORT_HASH_ATOM] : []),
  ];
  const id = hashCanonicalId(
    "b3:",
    idPayload(
      root.kind,
      atoms,
      children.map((child) => idToDigest(child.id)),
    ),
  );
  return Object.freeze({ ...root, children: Object.freeze(children), id }) as NormNode;
}

/**
 * The leaf the save of `value` writes, or the reason there is none. A number is spelled
 * `String(n)`; a negative one, `-0` included, is `Unary("-", NumLit)` of its magnitude, as
 * normalization writes it. Text is the cooked text, one atom; whitespace-only text is kept (the
 * splice escapes it, so the saved bytes hold it). Refused, as the executor refuses them or no save
 * writes them: a non-finite number, empty text and text holding a lone surrogate.
 */
function literalLeaf(value: LocalLiteralValueV1): NormNode | string {
  switch (value.kind) {
    case "string":
      return StrLit.build([value.text], []);
    case "text":
      if (value.text.length === 0) return "text is empty";
      return LONE_SURROGATE.test(value.text)
        ? "text holds a lone surrogate"
        : JsxText.build([value.text], []);
    case "boolean":
      return BoolLit.build([String(value.boolean)], []);
    case "number": {
      const n = value.number;
      if (!Number.isFinite(n)) return "number is not finite";
      if (n < 0 || Object.is(n, -0)) return Unary.build(["-"], [NumLit.build([String(-n)], [])]);
      return NumLit.build([String(n)], []);
    }
  }
}

/** Whether `node` is the literal a value of `kind` replaces. */
function replaces(node: NormNode, kind: LocalLiteralValueV1["kind"]): boolean {
  switch (kind) {
    case "string":
      return StrLit.is(node);
    case "text":
      return JsxText.is(node);
    case "boolean":
      return BoolLit.is(node);
    case "number":
      return (
        NumLit.is(node) ||
        (Unary.is(node) && Unary.op(node) === "-" && NumLit.is(Unary.operand(node)))
      );
  }
}

/**
 * The candidate unit for writing `value` into `slot` of the running unit `running`: its module NF
 * with the literal replaced (`replaceLiteralV1`), `moduleId` the new root id, the owned rows that
 * name a node on the path renamed to its new id, and the `contentId` and any `attributes` of each
 * site row on the path recomputed. Every other field and row is `running`'s, by object.
 *
 * Site spans, the unit id and the NF record are not this function's: spans come from the
 * saved bytes, and the runtime's install gives the candidate local unit and record ids. The
 * returned unit therefore keeps the running unit's spans; its `unitId` lives in the record, which
 * this function does not see, so the caller checks `slot.unitId` against the running unit.
 *
 * Refused with a reason: `running` is not the unit the slot names (`moduleId`), the path does not
 * reach the slot's position (an `Attr` value named `target.name`, or the sole content child of an
 * `Element`), the node there is not a literal `value` replaces, a query or action row names a node
 * on the path, or `value` has no local leaf (`literalLeaf`).
 */
export function localLiteralCandidateV1(
  running: DecodedNfUnitV1,
  slot: LocalLiteralSlotV1,
  value: LocalLiteralValueV1,
): LocalLiteralCandidateResultV1 {
  const { unit, node: root } = running;
  if (unit.moduleId !== slot.moduleId)
    return { ok: false, reason: "running unit is not the slot's module" };
  const { path } = slot;
  const parent = path.length === 0 ? undefined : nodeAtPath(root, path.slice(0, -1));
  const at = path.at(-1);
  const literal = parent === undefined || at === undefined ? undefined : childAt(parent, at);
  if (parent === undefined || literal === undefined)
    return { ok: false, reason: "slot path leaves the module" };
  const placed =
    slot.target.kind === "attribute"
      ? Attr.is(parent) && Attr.name(parent) === slot.target.name && at === Attr.slots.value
      : Element.is(parent) &&
        Element.contentChildCount(parent) === 1 &&
        at === Element.contentChildSlot(parent, 0);
  if (!placed)
    return {
      ok: false,
      reason:
        slot.target.kind === "attribute"
          ? `slot path does not reach the value of attribute ${slot.target.name}`
          : "slot path does not reach a sole text child",
    };
  if ((slot.target.kind === "text") !== (value.kind === "text") || !replaces(literal, value.kind))
    return { ok: false, reason: `a ${value.kind} value does not replace ${literal.kind}` };
  const leaf = literalLeaf(value);
  if (typeof leaf === "string") return { ok: false, reason: leaf };
  const next = replaceLiteralV1(root, path, leaf);
  // Old and new ids of the path's nodes, root first: owned and site rows on the path follow.
  const before: string[] = [];
  const after: string[] = [];
  for (let node = root, now = next, depth = 0; ; depth += 1) {
    before.push(node.id);
    after.push(now.id);
    if (depth === path.length) break;
    node = childAt(node, path[depth]!);
    now = childAt(now, path[depth]!);
  }
  const renamed = new Map(before.map((id, depth) => [id, after[depth]!]));
  // Query and action rows name router server declarations and calls, which hold no JSX literal
  // (P2); a row on the path is a shape no proof covers, so it gets no candidate.
  if (
    [...unit.queries, ...unit.actions].some(
      (row) => renamed.has(row.declarationNodeId) || renamed.has(row.callNodeId),
    )
  )
    return { ok: false, reason: "slot sits inside a query or action" };
  const onPath = (occurrence: readonly { readonly index: number }[]): boolean =>
    occurrence.length <= path.length &&
    occurrence.every((step, depth) => step.index === path[depth]);
  return {
    ok: true,
    unit: {
      node: next,
      unit: Object.freeze({
        ...unit,
        moduleId: next.id,
        owned: Object.freeze(
          unit.owned.map((row) => {
            const nodeId = renamed.get(row.nodeId);
            return nodeId === undefined ? row : Object.freeze({ ...row, nodeId });
          }),
        ),
        sites: Object.freeze(
          unit.sites.map((row) =>
            onPath(row.occurrencePath)
              ? Object.freeze({
                  ...row,
                  contentId: after[row.occurrencePath.length]! as `b3:${string}`,
                  // An element row's attributes name its literal values' ids.
                  ...("attributes" in row
                    ? {
                        attributes: authoredElementAttributesV1(
                          nodeAtPath(
                            next,
                            row.occurrencePath.map((step) => step.index),
                          )!,
                        ),
                      }
                    : {}),
                })
              : row,
          ),
        ),
      }),
    },
  };
}
