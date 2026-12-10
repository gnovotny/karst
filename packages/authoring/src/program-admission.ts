/**
 * Narrow service surface for program admission:
 * production normalization, NF execution directives and accepted-source
 * import membership, without the root barrel, the publisher or session composition.
 * Server package admission is its own leaf, `@karst/authoring/server-module-packages`.
 */
export { acceptedSourceAuthorImportableMembership } from "./accepted-source-membership.js";
export { executionDirectivesOfModuleV1, type SourceExecutionDirectives } from "./nf-partition.js";
export { normalizeOptionsForDerive, normalizeProjectSourcesForDerive } from "./project-derive.js";
export { normalizedSourceFileForDerivedV1 } from "./project-derive.js";
export {
  catalogRecordResolverOfHistoryV1,
  type CatalogRecordReadsV1,
} from "./catalog-record-resolver.js";

/** Authenticated source row derivation. */
export { deriveAuthenticatedAuthoredSiteRows } from "./authored-site-occurrences.js";
export type {
  ProjectBlueprintFillSpecV1,
  ProjectCatalogInstanceUpdateV1,
  ProjectOperationsRequestV1,
  ProjectOperationsServiceV1,
  ProjectTemplateFillSpecV1,
  ProjectTemplateFillValueV1,
} from "./project-template-fill.js";
export {
  bindCatalogSourceEvidenceV1,
  catalogSourceEvidenceForCandidateV1,
  issueCatalogSourceEvidenceV1,
  type CatalogSourceEvidenceClaimV1,
} from "./catalog-source-evidence.js";
