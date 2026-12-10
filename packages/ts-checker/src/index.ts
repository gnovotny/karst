/** @karst/ts-checker — installed TypeScript verdict authority, witnesses, and diagnostics. */

export const PACKAGE_NAME = "@karst/ts-checker";

export {
  attributeCatalogDiagnostics,
  INSTALLED_CATALOG_SPECIFIER,
  INSTALLED_SOLID_SPECIFIER,
} from "./verdict";
export type {
  ComponentResultTarget,
  OptimisticMappingRepairParamsV1,
  Verdict,
  VerdictDiagnostic,
  VerdictInput,
  VerdictOptimisticMappingDiagnostic,
  VerdictTypeDiagnostic,
} from "./verdict";
export type {
  OptimisticCheckReasonV1,
  OptimisticCheckTargetV1,
  OptimisticDeclaredContractV1,
  OptimisticDiagnosticContextV1,
  OptimisticLiteralV1,
  OptimisticMappingReasonV1,
  OptimisticPredictionV1,
  OptimisticSourceSpanV1,
  OptimisticTermV1,
  OptimisticTransportTypeV1,
  OptimisticValueReferenceV1,
  OptimisticViewShapeV1,
} from "./optimistic-check-targets";
export { liveLspServers, type LiveLspServerV1 } from "./lsp-transport";
export {
  createInstalledCheckerVerdictBackendV1,
  INSTALLED_STRADA_COMPILER_VERSION,
  INSTALLED_TSRS_COMPILER_VERSION,
  INSTALLED_TSRS_VERSION,
  STRADA_LSP_SERVER_REVISION,
  stradaLspServerSourcePath,
  INSTALLED_CHECKER_PROJECT_DIALECT_PATH,
  INSTALLED_CHECKER_WITNESS_RENDERER_REVISION,
  installedCheckerProjectDialectV1,
  installedCheckerAuthorityIdV1,
  installedCheckerParserCompilerAuthorityIdV1,
  installedCheckerAuthorityDescriptorV1,
  installedCheckerVerdictProofAuthorityV1,
} from "./installed-checker-lsp-verdict";
export type {
  InstalledCheckerAuthorityV1,
  InstalledCheckerAuthorityDescriptorV1,
  InstalledTypeCheckerV1,
  InstalledCheckerBackendCreationAttemptV1,
  InstalledCheckerCheckAttemptV1,
  InstalledCheckerInvalidationV1,
  InstalledCheckerProjectDialectV1,
  InstalledCheckerProofAuthorityV1,
  InstalledCheckerSettlementAttemptV1,
  InstalledCheckerSourceChangeV1,
  InstalledCheckerSourceDocumentV1,
  InstalledCheckerSourceManifestIdV1,
  InstalledCheckerSourceObservationV1,
  InstalledCheckerStartupWorkV1,
  InstalledCheckerTargetObservationV1,
  InstalledCheckerVerdictBackendV1,
  InstalledCheckerVerdictProofV1,
  InstalledCheckerWorkV1,
} from "./installed-checker-lsp-verdict";
