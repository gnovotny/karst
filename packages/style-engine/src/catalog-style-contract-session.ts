/**
 * The catalog style contract as a session value: the generated one, and the
 * close of a regenerated one received from outside, always with its content hashes checked.
 */
import {
  closeCatalogCandidateStyleContract,
  type CatalogCandidateStyleContract,
} from "./catalog-style-contract-schema";

export { catalogStyleContractId } from "./catalog-style-contract-schema";

export { CATALOG_CANDIDATE_STYLE_CONTRACT } from "./catalog-style-contract-value";
export type { CatalogCandidateStyleContract } from "./catalog-style-contract-schema";

/** Closes a contract received from outside; throws `CatalogCandidateStyleContractError` (KST_STYLE_COMPILER_PIN_MISMATCH). */
export function closeSessionCatalogStyleContract(input: unknown): CatalogCandidateStyleContract {
  return closeCatalogCandidateStyleContract(input);
}
