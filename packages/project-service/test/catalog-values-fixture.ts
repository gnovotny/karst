import { catalogStyleContractId } from "@karst/style-engine/catalog-style-contract";

import {
  STATIC_SESSION_CATALOG_VALUES_V1,
  type SessionCatalogValuesV1,
} from "../src/session-catalog-values.js";

/**
 * The static catalog values with `candidate` added to the style contract and the contract id
 * recomputed: a regenerated catalog whose style authority differs.
 */
export function catalogValuesWithCandidate(candidate: string): SessionCatalogValuesV1 {
  const { id: _id, ...projection } = STATIC_SESSION_CATALOG_VALUES_V1.styleContract;
  const bytewise = (left: string, right: string) =>
    Buffer.compare(Buffer.from(left), Buffer.from(right));
  const next = { ...projection, candidates: [...projection.candidates, candidate].sort(bytewise) };
  return {
    ...STATIC_SESSION_CATALOG_VALUES_V1,
    styleContract: { ...next, id: catalogStyleContractId(next) },
  };
}
