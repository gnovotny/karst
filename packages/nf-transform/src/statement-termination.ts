/** Canonical collection facts. */
import type { EntityStatement, NormNode } from "@karst/nf-core";

import { collectionStatementFromNode } from "./collection-declaration";

/** Decode the one canonical descriptor declaration into stored and logical facts. */
export function entityStatementFromNorm(node: NormNode): EntityStatement | null {
  return collectionStatementFromNode(node);
}
