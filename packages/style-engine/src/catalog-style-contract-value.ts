/**
 * The generated catalog style contract, closed at load. It is the static session value; the
 * service reads it through `catalog-style-contract-session.ts`, never this module's unchecked close.
 */
import { GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT } from "./catalog-style-contract.gen";
import { closeCatalogCandidateStyleContract } from "./catalog-style-contract-schema";

export * from "./catalog-style-contract-schema";

export const CATALOG_CANDIDATE_STYLE_CONTRACT = closeCatalogCandidateStyleContract(
  GENERATED_CATALOG_CANDIDATE_STYLE_CONTRACT,
  { hashes: false },
);
