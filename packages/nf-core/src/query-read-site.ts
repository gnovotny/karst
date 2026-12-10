import { Call, ChainCall, ComponentDecl } from "./generated/nodes.gen";
import type { NormNode } from "./node";
import { childAt, childCount } from "./schema/walk";

/** The read a query read row's `occurrencePath` names in its unit's module (`NfQueryReadRowV1`). */
export interface NfQueryReadSiteV1 {
  /** The module-level `ComponentDecl` at `root.<i>`: the read's owner. */
  readonly declaration: NormNode;
  /** The child index path from the declaration to the read. */
  readonly below: readonly number[];
  /** The read: a `Call`, a `ChainCall` segment or (value role) an `Ident` argument of either. */
  readonly node: NormNode;
  /** Value role: the index of the call argument the query is passed as. Undefined: a call. */
  readonly argument: number | undefined;
}

/**
 * The read `occurrencePath` (`root.<i>.<j>...`) names in `module`, or undefined when it names
 * none: a path that leaves the tree, a first step that is not a `ComponentDecl`, or a node that is
 * neither a `Call`, a `ChainCall` segment nor an `Ident` argument of either. The producer drops
 * such a row (its read then runs unclassified); the client refuses it (KST_INTERPRETER_EVALUATION_INVALID).
 */
export function nfQueryReadSiteV1(
  module: NormNode,
  occurrencePath: string,
): NfQueryReadSiteV1 | undefined {
  const steps = occurrencePath.split(".");
  if (steps[0] !== "root" || steps.length < 3) return undefined;
  const indexes = steps.slice(1).map(Number);
  let node = module;
  let parent: NormNode | undefined;
  for (const index of indexes) {
    if (!Number.isInteger(index) || index < 0 || index >= childCount(node)) return undefined;
    parent = node;
    node = childAt(node, index);
  }
  const declaration = childAt(module, indexes[0]!);
  if (!ComponentDecl.is(declaration)) return undefined;
  const last = indexes[indexes.length - 1]!;
  const argument =
    node.kind === "Call" || node.kind === "ChainCall"
      ? undefined
      : node.kind === "Ident" && parent !== undefined && Call.is(parent)
        ? last - Call.argSlot(parent, 0)
        : node.kind === "Ident" && parent !== undefined && ChainCall.is(parent)
          ? last - ChainCall.argSlot(parent, 0)
          : null;
  if (argument === null || (argument !== undefined && argument < 0)) return undefined;
  return Object.freeze({
    declaration,
    below: Object.freeze(indexes.slice(1)),
    node,
    argument,
  });
}
