/**
 * Local-shape builder: one call per node, bottom-up, with
 * children already built. It checks only the node's own fields (atoms, child count and child
 * kinds) in the widest value context and assigns its content id; it never revisits a child. Rules
 * that depend on the parent, scope or value context run once over the assembled tree in
 * `validateNode`. The generated per-kind `build` functions (`FuncDecl.build`) call this; sites
 * whose kind is not a literal call it directly.
 */
import { idToDigest } from "@karst/crypto";
import { hashCanonicalId } from "@karst/crypto";
import type { NormKind, NormNodeFields, NormNodeOf } from "../generated/kinds.gen";
import {
  localShapeRefusal,
  METADATA_CHILD_MASK,
  MissingLocalShape,
  type LocalShapeCheck,
} from "../generated/shape.gen";
import { IrError, type NormNode } from "../node";
import { idPayload } from "../payload";

/** Build one node of kind `kind`; throws KST_MALFORMED_WIRE_INPUT when its local shape is refused. */
export function makeNode<K extends NormKind>(
  kind: K,
  atoms: readonly string[],
  children: readonly NormNode[],
): NormNodeOf<K> {
  return makeCheckedNode(kind, atoms, children, localShapeRefusal);
}

/**
 * `makeNode` with the kind's own local check (`ArrowLocalShape`), which the generated `build`s
 * pass so that reading a kind's accessors does not bundle every kind's check.
 */
export function makeCheckedNode<K extends NormKind>(
  kind: K,
  atoms: readonly string[],
  children: readonly NormNode[],
  check: LocalShapeCheck<K>,
): NormNodeOf<K> {
  // Omitted optional declaration metadata is materialized at the construction boundary.
  const metadata = METADATA_CHILD_MASK[kind];
  if (metadata !== 0 && children.length === 31 - Math.clz32(metadata)) {
    // Keep per-kind builds independent of the complete kind-dispatch table.
    children = [...children, makeCheckedNode("Missing", [], [], MissingLocalShape)];
  }
  // Component context is the widest local admission; whether this position is one is contextual.
  const refusal = check(nodeOf({ kind, atoms, children, id: "" }), "component");
  if (refusal !== null) {
    throw new IrError(
      kind === "Instance" || kind === "InstanceMember"
        ? "KST_TEMPLATE_INSTANCE_MARKER_INVALID"
        : kind === "Assembly"
          ? "KST_ASSEMBLY_RECORD_INVALID"
          : "KST_MALFORMED_WIRE_INPUT",
      refusal,
    );
  }
  const digests = new Array<Uint8Array>(children.length);
  for (let i = 0; i < children.length; i += 1) digests[i] = idToDigest(children[i]!.id);
  const node: NormNodeFields<K> = {
    kind,
    atoms: Object.freeze([...atoms]),
    children: Object.freeze([...children]),
    id: hashCanonicalId("b3:", idPayload(kind, atoms, digests)),
  };
  // `NormNodeOf<K>` distributes over `K`; for one kind it is exactly `NormNodeFields<K>`.
  return Object.freeze(node) as unknown as NormNodeOf<K>;
}

/**
 * Type a node whose `kind` is not a literal as the `NormNode` member for that kind, without
 * checking or hashing it; returns `fields` itself. For sites that re-create or copy nodes whose
 * shape and id are owned elsewhere: codec decode (the decoded tree is validated as a whole),
 * content-id assignment over proto nodes (lowering validates the result) and structural copies of
 * admitted nodes. A site that builds a new node from parts uses `makeNode`.
 */
export function nodeOf<K extends NormKind>(fields: NormNodeFields<K>): NormNodeOf<K> {
  // A node whose `kind` is `K` is exactly `NormNodeOf<K>`; TypeScript cannot relate the
  // non-distributed `NormNodeFields<K>` to the distributed union for a generic or union `K`.
  return fields as unknown as NormNodeOf<K>;
}
