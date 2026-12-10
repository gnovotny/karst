import { declarationLocalNames, type NormNode } from "@karst/nf-core";

import type { DerivedModule } from "../src/module.js";

/** Test projection of retained callable occurrences from their canonical admission owner. */
export function retainedCompiledCallableNodesOf(module: DerivedModule): ReadonlySet<NormNode> {
  const nodes = new Set<NormNode>();
  for (const closure of module.admittedClosures.values()) {
    if (closure.disposition !== "retained-compiled" || closure.occurrence.role !== "callable") {
      continue;
    }
    const declaration = module.nf.children.find(
      (node) => declarationLocalNames(node)[0] === closure.occurrence.owner.localName,
    );
    let current = declaration;
    for (const index of closure.occurrence.occurrencePath) current = current?.children[index];
    if (current !== undefined) nodes.add(current);
  }
  return nodes;
}
