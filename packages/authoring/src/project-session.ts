/**
 * Repository-local authoring composition boundary.
 *
 * This subpath avoids the project service root barrel and provides the authoring,
 * accepted-state and filesystem history composition used by the project service.
 * Remaining Session consumers are retired with their
 * owning cutover; no removed history schema is re-exported here.
 */
export type {
  AcceptedCommitOverlapV1,
  AcceptedProjectHistory,
  AcceptedProjectHistoryWorkReport,
  AcceptedProjectProgressEventV1,
  AcceptedProjectSourcePathReadAttemptV2,
  AcceptedStyleStatePublication,
  CanonicalAcceptedStyleObject,
  ProspectiveAcceptedRevisionV1,
} from "./accepted-project-history/history.js";
export {
  createFileAcceptedProjectHistory,
  openFileAcceptedProjectHistory,
  probeSelectedAcceptedHistoryFormat,
} from "./accepted-project-history/file-composition.js";
export type {
  AcceptedHistoryFormatProbe,
  FileAcceptedProjectHistory,
} from "./accepted-project-history/file-composition.js";
export type {
  AcceptedProjectHistoryReadOnly,
  AcceptedProjectHistoryReadOnlySelector,
} from "./accepted-project-history/read-only.js";
export { SOLID_CATALOG_SPECIFIER, SolidCatalogSurface } from "./solid-catalog-surface.js";
export { normalizedSourceFileForDerivedV1 } from "./project-derive.js";
export {
  catalogRecordResolverOfHistoryV1,
  type CatalogRecordReadsV1,
} from "./catalog-record-resolver.js";
export { deriveAuthoredSiteRoster } from "./authored-project-inventory.js";
export { factAuthoredSiteRosterV1 } from "./authored-site-occurrences.js";
export {
  isAuthenticServerOperationClaimOwnerV1,
  type ServerOperationClaimOwnerV1,
} from "./server-operation-artifact.js";

export {
  clientEntryCarrierOfFactsV1,
  createProjectRevisionPreparer,
  filePageInventoryOfFactsV1,
  installedLibraryIdOfFactsV1,
  libraryLinkOfFactsV1,
  applicationClientOfFactsV1,
  nativeRouterTableOfFactsV1,
} from "./project-revision-preparer-join.js";
export {
  createProjectAdmissionGate,
  type GateAssessmentBasisV1,
  type ProjectAdmissionGate,
} from "./project-admission-gate.js";
export type { GateAssessmentAttempt } from "./project-authoring-proof.js";
export type {
  PreparedProjectAdmissionCallableFactV1,
  PreparedProjectAdmissionPolicyFactsV1,
  PreparedProjectAdmissionPolicySnapshotV1,
  ProjectAdmissionPolicyFactProjectionEventV1,
  ProjectAdmissionPolicyFactProjectionWorkV1,
} from "./project-admission-policy-facts.js";
export type {
  PreparedProjectAdmissionImpactGapFactV1,
  ProjectAdmissionImpactGapObservationV1,
} from "./project-admission-impact-gaps.js";
export type {
  ProjectInstalledCheckerBackendFactoryV1,
  ProjectInstalledCheckerBackendSelectionV1,
  ProjectInstalledCheckerBackendSelectorV1,
  ProjectInstalledCheckerRosterSelectionV1,
  ProjectInstalledCheckerSelectionEvidenceV1,
  ProjectInstalledCheckerAuthorityAcquisitionWorkV1,
  ProjectInstalledCheckerProjectionWorkV1,
  ProjectInstalledCheckerSettlementAttemptV1,
  ProjectInstalledCheckerWorkV1,
} from "./project-installed-checker-verdict.js";
export {
  projectInstalledCheckerAuthorityComponentV1,
  projectInstalledCheckerParserCompilerComponentV1,
  projectInstalledCheckerImportResolutionComponentV1,
  replaceProjectInstalledCheckerContextV1,
} from "./project-installed-checker-verdict.js";
export type {
  CompleteColdFactsV1,
  ColdPreparationOwnerAttemptV1,
  ColdPreparationOwnerCompileAttemptV1,
  ColdPreparationOwnerProviderV1,
  ColdPreparationRecoveryAuthorityV1,
  ColdPreparationStyleMaterialAttemptV1,
  PreparationAttempt,
  AcceptedCheckerOpenV1,
  AnalysisSnapshotFlushV1,
  PreparedOwnerCompilerInputsV1,
  PreparedRevisionHandoffV1,
  PrivatePreparationSettlementV1,
  ProjectPreparationWorkReportV1,
  ProjectRevisionPreparer,
  ProjectRevisionPreparerCompositionV1,
  RecoveryAttempt,
} from "./project-revision-preparer-join.js";
export { bindProjectChange, canonicalProjectChange } from "./project-authoring-contracts.js";
export type { BoundProjectChange } from "./project-authoring-contracts.js";
export { decodeSourceChangeV1, encodeSourceChangeV1 } from "./project-source-change.js";
export type { SourceChangeV1 } from "./project-source-change.js";
export {
  canonicalAssetChangeV1,
  decodeProjectChangeOperationV1,
  encodeAssetChangeV1,
} from "./project-asset-change.js";
export type { AssetChangeV1 } from "./project-asset-change.js";

// Final host composition. These capabilities are never exported by the project-authoring wire edge.
export {
  createProjectAuthoringSessionFifo,
  type ProjectAuthoringSessionFifo,
} from "./project-authoring-session.js";
export {
  abandonProjectAuthoringAttemptV1,
  bindProjectAuthoringAttemptLifecycleV1,
  createProjectAuthoring,
  disposeProjectAuthoringAttemptsV1,
  keepProjectAuthoringAttemptV1,
  takeKeptProjectAuthoringAttemptV1,
} from "./project-authoring.js";
export { buildAuthoredIndex } from "./authored-index.js";
export type { AuthoredIndex } from "./authored-index.js";
export {
  analyzeAuthoredImpact,
  authoredImpactDelta,
  phase1AuthoredImpactMatrix,
} from "./authoring-impact.js";
export { analyzeModule, isAnalysisBudgetRefusal, type ModuleEffects } from "@karst/nf-effects";
export { positionProjectEffectsRejectionV1 } from "./project-effects-diagnostics.js";
export { analysisImportAuthoritiesOf } from "./analysis-import-authorities.js";
export { foreignImportsOf, OPEN_TIER_GRANTS } from "./foreign-imports.js";
export { liftedHandlerNodesOf } from "./module.js";
export type { GateDiagnostic } from "./diagnostics.js";
export type { ImpactReportV1, ImpactRequestV1 } from "./project-authoring-contracts.js";
export { ownAuthoredRef } from "./project-authoring-wire-contracts.js";
export type {
  ProjectAuthoring,
  ProjectAuthoringCoordinator,
  FinalProjectAuthoringRequestV1,
  FinalProjectDeliveryBuilderV1,
  ProjectDeliveryPublicationWorkV2,
  ProjectAuthoringHistoryWorkV2,
  ProjectPreparationHistoryWorkScopeV2,
  ProjectAuthoringAttemptWorkV2,
  ProjectAuthoringRecoveryWorkV2,
  ProjectAuthoringAttemptReleaseV1,
} from "./project-authoring.js";
export {
  createAcceptedHistoryPreparationAdaptersV1,
  ZERO_ACCEPTED_HISTORY_WORK,
} from "./accepted-project-history/history.js";
export type { NativeAcceptedProjectHistory } from "./accepted-project-history/history.js";
export { createProjectColdStyleProvider } from "./project-cold-style-provider.js";
export { projectColdStylePreparedCorpusV1 } from "./project-cold-style-provider.js";
export type { ProjectColdStyleProvider } from "./project-cold-style-provider.js";
export { createProjectOwnerProviderV1 } from "./project-owner-provider.js";
export { createProjectAnalysisCacheOwnerV1 } from "./project-analysis-cache.js";
export { createT3fColdStyleCorpusProvider } from "./project-cold-style-corpus.js";
export {
  certifyClientRevisionPublicationOwnerV2,
  clientRevisionClaimManifestV1,
  clientRevisionClaimManifestV2,
  decodeClientRevisionClaimManifestV2,
  isAuthenticClientEmittedModuleV1,
  materializeClientRevisionClaimOwnerV1,
  materializeClientRevisionPublicationOwnerV1,
} from "./client-revision-core.js";
export { projectAssetContentIdV1 } from "./project-preparation-foundation.js";
export {
  canonicalCompleteProjectAssetsV1,
  canonicalProjectContentAcknowledgement,
  encodeFinalProjectHeadRefV2,
  isSelectedSavedProjectAssetPathV2,
  isSelectedSavedProjectSourcePathV2,
  savedProjectAssetV1,
  savedWorkspaceContentIdV2,
} from "./project-preparation-foundation.js";
export { BOUNDED_SERVER_NF_PROFILE } from "./publish.js";
export type {
  CompleteCanonicalProjectAssetsV1,
  ObservationGapReasonV2,
  ProjectContentAcknowledgementStore,
  ProjectContentAcknowledgementV2,
  SavedWorkspaceRevisionV2,
  WorkspaceRevisionRefV2,
} from "./project-preparation-foundation.js";
export { admittedCallableOccurrencesOf } from "./admitted-callable-occurrences.js";
export type {
  CertifiedClientRevisionPublicationOwnerV2,
  ClientRevisionClaimManifestV2,
  ClientRevisionPublicationOwnerV1,
} from "./client-revision-core.js";
export { deriveRuntimeSignalPlanV1 } from "./runtime-signal-plan-derivation.js";
export type { RuntimeSignalPlanDerivationInputV1 } from "./runtime-signal-plan-derivation.js";
export type { FinalAuthoringPolicyAuthorityV1 } from "./authoring-policy.js";
export {
  ADMISSION_REASONS_DIAGNOSTIC_CODE_V1,
  admissionReasonSubjectsV1,
  admissionReasonsDiagnosticV1,
  createProjectAdmissionPolicyV1,
} from "./project-admission-policy.js";
export type {
  AdmissionReasonSubjectLabelV1,
  AdmissionReasonSubjectV1,
  ProjectAdmissionPolicyConfigurationV1,
} from "./project-admission-policy.js";
export type {
  AcceptedProjectRevisionV3,
  AdmissionPolicyBasisV1,
  AdmissionAssessmentV2,
  ProjectSnapshotV3,
  ProjectDeliveryIntentV4,
  PreparedRevisionV3,
  ProspectiveAcceptedOccurrenceProjectionV2,
  DerivationAuthorityKindV1,
  ResolvedDerivationContextV1,
} from "./project-revision-values.js";
export {
  acceptedProjectRevisionV3,
  projectDeliveryIntentV4,
  sameAdmissionConfigurationV1,
} from "./project-revision-codecs.js";
export {
  decodeAcceptedProjectRevisionV3,
  decodeAdmissionAssessmentV2,
  decodeProjectSnapshotV3,
  derivationAuthorityComponentV1,
  derivationAuthorityV1,
  resolvedDerivationContextV1,
  encodeAcceptedProjectRevisionV3,
  encodeAdmissionAssessmentV2,
  encodeProjectSnapshotV3,
  validateAcceptedProjectRevisionV3,
  validateProjectSnapshotV3,
} from "./project-revision-codecs.js";
