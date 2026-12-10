import { METADATA_CHILD_MASK, nodeOf, type NormNode } from "../src/index";
import { hashCanonicalId } from "@karst/crypto";

/**
 * Deterministic synthetic ids for codec-mechanics tests only. Real ids are
 * exercised end-to-end from @karst/graph; the codec treats ids as opaque
 * keys.
 */
function syntheticId(payload: Uint8Array): string {
  return hashCanonicalId("b3:", payload);
}

export interface ProtoNode {
  kind: string;
  atoms?: readonly string[];
  children?: readonly ProtoNode[];
  exported?: true;
}

/** Build a NormNode tree, assigning deterministic synthetic content ids bottom-up. */
export function tree(proto: ProtoNode): NormNode {
  const children = (proto.children ?? []).map(tree);
  const mask = METADATA_CHILD_MASK[proto.kind as keyof typeof METADATA_CHILD_MASK];
  if (mask && children.length === 31 - Math.clz32(mask)) children.push(tree({ kind: "Missing" }));
  const atoms = proto.atoms ?? [];
  const payloadText = JSON.stringify([
    proto.kind,
    atoms,
    children.map((c) => c.id),
    proto.exported === true ? "export" : null,
  ]);
  const id = syntheticId(new TextEncoder().encode(payloadText));
  return nodeOf({
    kind: proto.kind as NormNode["kind"],
    atoms,
    children,
    id,
    ...(proto.exported === true ? { exported: true as const } : {}),
  });
}

export const n = (
  kind: string,
  atoms: readonly string[] = [],
  children: readonly ProtoNode[] = [],
  exported?: true,
): ProtoNode => ({
  kind,
  atoms,
  children,
  ...(exported === true ? { exported } : {}),
});
