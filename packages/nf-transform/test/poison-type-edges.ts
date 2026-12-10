/**
 * Type-edge poisoning for runtime-walker tests: runtime
 * analysis never reads below a type edge, so it computes the same result over a copy whose type
 * subtrees throw on any read.
 */
import { isTypeEdgeChild, type NormNode } from "@karst/nf-core";

export interface PoisonedTree {
  readonly node: NormNode;
  /** Type-edge children replaced. */
  readonly count: number;
}

/**
 * `node` copied with every non-`Missing` type-edge child replaced by a proxy that throws when a
 * walker reads any of its fields. With `edgeKind`, the edge child's own `kind` stays readable (a
 * structural kind check that stops at the edge), and every other field, below it included, throws.
 */
export function poisonTypeEdges(
  node: NormNode,
  options: { readonly edgeKind?: boolean } = {},
): PoisonedTree {
  let count = 0;
  const poison = (edge: NormNode, path: string): NormNode =>
    new Proxy(edge, {
      get: (target, key) => {
        if (options.edgeKind === true && key === "kind") return target.kind;
        throw new Error(`a runtime walker read ${String(key)} of the type subtree at ${path}`);
      },
      has: (_target, key) => {
        throw new Error(`a runtime walker probed ${String(key)} of the type subtree at ${path}`);
      },
      ownKeys: () => {
        throw new Error(`a runtime walker listed the type subtree at ${path}`);
      },
    });
  const copy = (current: NormNode, path: string): NormNode => ({
    ...current,
    children: current.children.map((child, index) => {
      if (!isTypeEdgeChild(current, index) || child.kind === "Missing")
        return copy(child, `${path}.${index}`);
      count += 1;
      return poison(child, `${path}.${index}`);
    }),
  });
  return { node: copy(node, ""), count };
}
