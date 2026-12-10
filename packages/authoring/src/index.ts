/** @karst/authoring — source preparation, ordered gate, accepted history and revision artifacts. */

export type { LadderCatalog, Tier0StrictResult } from "./stream-contracts";

export { serveImpactDelta } from "./authoring-impact-serve";
export type { ServedImpactDeltaRowV1, ServedImpactDeltaV1 } from "./authoring-impact-serve";
export type { GateDiagnostic } from "./diagnostics";
export {
  ViewStateError,
  preparedProjectCoherenceDiagnostic,
  projectStyleShapedDiagnostic,
} from "./diagnostics";

export { bindProjectChange, canonicalProjectChange } from "./project-authoring-contracts";
export type {
  AuthoredRef,
  AuthoredSiteKind,
  BoundProjectChange,
  ComponentDeclarationAuthoredRef,
  CorrespondenceHintV1,
  FileAuthoredRef,
  ModuleDeclarationAuthoredRef,
  ProjectAuthoredRef,
  ProjectChange,
  ProjectChangeBasis,
  ProjectSnapshot,
  SiteAuthoredRef,
} from "./project-authoring-contracts";

export { derive, entityGuardKey, fnNameOf, guardKey } from "./module";
export type { DerivedModule, LiftedNode, NodeSpan } from "./module";

export {
  NATIVE_SERVER_FUNCTION_VALUE_CODE,
  NativeServerFunctionValueError,
  planNativeServerReferences,
  projectNativeServerReferences,
} from "./native-server-references";
export { projectNativeRouterActions } from "./native-router-actions";
export { assembleNativeSolidDataOperations } from "./native-solid-data-artifact";
export {
  acceptedPreloadingRouterV1,
  acceptedHttpRouteModulesV1,
  acceptedRecordRoutesV1,
  type AcceptedExportedRouterV1,
  type AcceptedHttpRouteModuleV1,
} from "./accepted-record-routes";
export {
  acceptedFileRoutePagesV1,
  acceptedServerFunctionModulesV1,
  acceptedTransactionSitesV1,
  type AcceptedFileRoutePageV1,
  type AcceptedTransactionSiteV1,
} from "./accepted-deploy-facts";
export type { AssembleNativeSolidDataOperationsInput } from "./native-solid-data-artifact";
export type {
  NativeRouterActionEmissionFact,
  NativeRouterActionProjection,
  NativeRouterActionProjectionResult,
  NativeRouterActionRootProjection,
  NativeRouterActionSourceKind,
} from "./native-router-actions";
export type {
  NativeServerReferenceBinding,
  NativeServerReferenceOccurrence,
  NativeServerReferencePlan,
  NativeServerReferenceProjection,
} from "./native-server-references";
export { NATIVE_SOLID_DATA_COMPILE_CODE } from "./native-compile-provenance";
export {
  NATIVE_ROUTER_QUERY_KEY_CODE,
  NATIVE_ROUTER_QUERY_SOURCE_CODE,
  NATIVE_ROUTER_QUERY_CAPABILITY_CODE,
  NATIVE_ROUTER_QUERY_AUTHORITY_CODE,
  NativeRouterQueryCensusError,
  NativeRouterQueryAuthorityError,
  NativeRouterQueryProjectionError,
  NativeSolidDataCompileWitnessError,
  deriveNativeRouterQueryCensus,
} from "./native-router-query-census";
export {
  NATIVE_RENDER_OWNER_SOURCE_CODE,
  NATIVE_ROUTER_TREE_CODE,
  NativeRenderOwnerSourceError,
  NativeRouterTreeError,
  admitNativeRouterTreeProjection,
  deriveNativeRouterConstructionClosure,
  deriveNativeRouterTree,
  deriveNativeRouterTreeFromWitness,
} from "./native-router-tree";
export type {
  DeriveNativeRouterTreeInput,
  DeriveNativeRouterTreeFromWitnessInput,
  NativeQueryRosterEntry,
  NativeRouterPreloadCall,
  NativeRouterPreloadFunction,
  NativeRouterReadClassification,
  NativeRouterReadKind,
  NativeRouterRouteClassification,
  NativeRouterComponentEmissionPlan,
  NativeRouterPreloadCallEmissionPlan,
  NativeRouterQueryReferenceEmissionPlan,
  NativeRouterTreeEmissionPlan,
  NativeRouterTreeEmission,
  NativeRouterTreeErrorReason,
  NativeRenderOwnerSourceErrorReason,
  NativeRouterTreeNode,
  NativeRouterTreeProjection,
} from "./native-router-tree";
export {
  NativeRouterActionCensusError,
  NativeRouterActionTransferError,
  deriveNativeRouterActionCensus,
} from "./native-router-action-census";
export {
  projectNativeRouterQueryReferences,
  type NativeRouterQueryReferenceProjection,
} from "./native-router-query-references";
export { queryVersion } from "./native-router-query-census";
export type { QueryVersionSource } from "./native-router-query-census";
export type {
  DeriveNativeRouterQueryCensusInput,
  NativeManagedQueryBindingId,
  NativeQueryComputationKind,
  NativeQueryServerReferenceAuthority,
  NativeQueryUseSite,
  NativeRoutePreloadQueryOwner,
  NativeRoutePreloadQueryUseSite,
  NativeRouterQueryCensus,
  NativeRouterQueryCensusErrorParams,
  NativeRouterQueryAuthorityReason,
  NativeRouterQueryKeyReason,
  NativeRouterQuerySourceReason,
  NativeSolidDataCompileWitness,
} from "./native-router-query-census";
export type {
  DeriveNativeRouterActionCensusInput,
  NativeRouterActionCensus,
  RouterActionBoundUseSite,
  RouterActionCallUseSite,
  RouterActionEmissionUse,
  RouterActionEmissionProjection,
  RouterActionFormEligibility,
  RouterActionFormMethod,
  RouterActionFormUseSite,
  RouterActionHookUseSite,
  RouterActionInvokerUseSite,
  RouterActionLexicalOwner,
  RouterActionParameterKind,
  RouterActionRoot,
  RouterActionUseKind,
  RouterActionUseSite,
  RouterSubmissionOperationUseSite,
  RouterSubmissionsUseSite,
} from "./native-router-action-census";

export {
  admitsVehicleSpecifier,
  buildProjectExpansionContext,
  deriveProject,
  deriveStyledProject,
  normalizeOptionsForDerive,
  projectOccupiedNames,
} from "./project-derive";

export {
  catalogRecordResolverOfHistoryV1,
  type CatalogRecordReadsV1,
} from "./catalog-record-resolver.js";

// Solid catalog membership surface over the accepted
// knowledge module. Session binding and compile-authority transport were
// unselected draft machinery and are gone.
export { SOLID_CATALOG_SPECIFIER, SolidCatalogSurface } from "./solid-catalog-surface";
export type {
  AuthoredTier0Result,
  CatalogRoster,
  ComponentResolution,
  DeriveProjectOptions,
  DerivedProject,
  DerivedStyledProject,
  ProjectEntityBinding,
  ProjectExpansionContext,
} from "./project-derive";

export { authoredProjectInventory, deriveAuthoredSiteRoster } from "./authored-project-inventory";
export { AuthoredSiteRosterDerivationError } from "./authored-site-occurrences";
export type {
  AuthoredDeclarationInventoryRow,
  AuthoredProjectInventory,
} from "./authored-project-inventory";
export {
  ComponentResultProjectionError,
  componentResultVerdictInput,
} from "./component-result-verdict";
export type {
  ComponentResultProjectionFailure,
  ComponentResultProjectionProject,
} from "./component-result-verdict";
export { authoredRefKey, buildAuthoredIndex } from "./authored-index";
export type { AuthoredIndex, AuthoredIndexEntry, AuthoredObjectFamily } from "./authored-index";
export type {
  GuidanceContextId,
  GuidanceContextRef,
  NativeReconciliationRequest,
  PreparationRequest,
  RecoveryBasis,
} from "./project-authoring-input";
export type {
  AllowAdmissionAssessmentV2,
  ConfirmationRequiredAdmissionAssessmentV2,
  GateAssessmentAttempt,
  GateAssessmentRepair,
  GateAssessmentRepairParam,
  RefreshGateAssessmentRepair,
  RefusedAdmissionAssessmentV2,
} from "./project-authoring-proof";
export { gateAssessmentAttempt } from "./project-authoring-proof";
export * from "./project-source-change.js";
export * from "./project-asset-change.js";
export { DERIVATION_AUTHORITY_KINDS_V1 } from "./project-revision-values.js";
export type {
  AcceptedAdmissionProofIdV3,
  AcceptedAdmissionProofV3,
  AcceptedOccurrenceEndpointV2,
  AcceptedProjectRecordIdV3,
  AcceptedProjectRevisionIdV2,
  AcceptedProjectRevisionSelectorV2,
  AcceptedProjectRevisionV3,
  AdmissionAssessmentId,
  AdmissionAssessmentV2,
  AdmissionPolicyBasisV1,
  CanonicalAssessmentDiagnosticV1,
  CanonicalProjectAssetDeltaV1,
  DerivationAuthorityKindV1,
  DerivationAuthorityV1,
  DerivationContextId,
  DerivedProjectManifestRefV2,
  EcosystemCandidateIdentityV1,
  LoadedNativeAcceptedBasisV2,
  NativeAcceptedBasisLoadAttemptV2,
  NativeAcceptedBasisSelectorV2,
  NormalizedProjectRevisionRefV2,
  PreparedRevisionId,
  PreparedRevisionV3,
  PreparedStyleBindingV1,
  ProjectAssetManifestV1,
  ProjectAssetRefV1,
  ProjectAssetTreeBranchV1,
  ProjectAssetTreeChildV1,
  ProjectAssetTreeLeafV1,
  ProjectContentSynchronizationIntentV2,
  ProjectDeliveryIntentIdV4,
  ProjectDeliveryIntentRootV4,
  ProjectDeliveryIntentV4,
  ProjectDeliveryInterpretedV1,
  ProjectOpeningRequestV1,
  ProjectSnapshotV3,
  ProspectiveAcceptedOccurrenceProjectionV2,
  ProspectiveAcceptedOccurrenceRequestId,
  ProspectiveAcceptedOccurrenceRequestV2,
  ResolvedDerivationContextV1,
} from "./project-revision-values.js";
export {
  acceptedAdmissionProofV3,
  acceptedProjectRevisionIdV2,
  acceptedProjectRevisionV3,
  admissionAssessmentV2,
  buildProjectAssetTreeV1,
  decodeAcceptedAdmissionProofV3,
  decodeAcceptedProjectRevisionV3,
  decodeAdmissionAssessmentV2,
  decodeAdmissionPolicyBasisV1,
  decodeCanonicalProjectAssetDeltaV1,
  decodeDerivationAuthorityV1,
  decodeEcosystemCandidateIdentityV1,
  decodePreparedRevisionV3,
  decodeProjectAssetManifestV1,
  decodeProjectAssetTreeBranchV1,
  decodeProjectAssetTreeLeafV1,
  decodeProjectDeliveryIntentBundleV4,
  decodeProjectDeliveryIntentV4,
  decodeProjectOpeningRequestV1,
  decodeProjectSnapshotV3,
  decodeProspectiveAcceptedOccurrenceRequestV2,
  decodeResolvedDerivationContextV1,
  derivationAuthorityV1,
  encodeAcceptedAdmissionProofV3,
  encodeAcceptedProjectRevisionV3,
  encodeAdmissionAssessmentV2,
  encodeAdmissionPolicyBasisV1,
  encodeCanonicalProjectAssetDeltaV1,
  encodeDerivationAuthorityV1,
  encodeEcosystemCandidateIdentityV1,
  encodePreparedRevisionV3,
  encodeProjectAssetManifestV1,
  encodeProjectAssetTreeBranchV1,
  encodeProjectAssetTreeLeafV1,
  encodeProjectDeliveryIntentBundleV4,
  encodeProjectDeliveryIntentV4,
  encodeProjectOpeningRequestV1,
  encodeProjectSnapshotV3,
  encodeProspectiveAcceptedOccurrenceRequestV2,
  encodeResolvedDerivationContextV1,
  preparedRevisionV3,
  projectAssetManifestV1,
  projectAssetRootIdV1,
  projectAssetTreeBranchV1,
  projectAssetTreeChildV1,
  projectAssetTreeLeafV1,
  projectDeliveryIntentChunksV4,
  projectDeliveryIntentV4,
  prospectiveAcceptedOccurrenceRequestV2,
  resolvedDerivationContextV1,
  validateAcceptedAdmissionProofV3,
  validateAcceptedProjectRevisionV3,
  validateAdmissionAssessmentV2,
  validateProjectAssetManifestV1,
  validateProjectAssetTreeBranchV1,
  validateProjectDeliveryIntentV4,
  validateProjectSnapshotV3,
} from "./project-revision-codecs.js";
export type {
  PreparationAttempt,
  PreparationOutcome,
  ProjectFactSnapshotRefV1,
  ProjectRevisionPreparer,
  RecoveredFactBasis,
  RecoveryAttempt,
  RecoveryOutcome,
} from "./project-revision-preparer-join.js";
export {
  canonicalCompleteProjectAssetsV1,
  canonicalProjectContentAcknowledgement,
  decodeCompleteCanonicalProjectAssetsV1,
  decodeProjectContentAcknowledgement,
  encodeCompleteCanonicalProjectAssetsV1,
  encodeFinalProjectHeadRefV2,
  encodeProjectContentAcknowledgement,
  encodeWorkspaceRevisionRefV2,
  projectAssetContentIdV1,
  savedProjectAssetV1,
  savedWorkspaceContentIdV2,
  type AcknowledgedProjectAssetRef,
  type AcknowledgedProjectAssetRefV1,
  type AcknowledgedProjectSourceRefV2,
  type CaptureTransientFailureV2,
  type CompleteCanonicalProjectAssetsV1,
  type FinalProjectHeadRefV2,
  type ObservationGapReasonV2,
  type ProjectAssetContentIdV1,
  type ProjectAssetMime,
  type ProjectAssetMimeV2,
  type ProjectContentAcknowledgement,
  type ProjectContentAcknowledgementAdvanceResult,
  type ProjectContentAcknowledgementAdvanceResultV2,
  type ProjectContentAcknowledgementStore,
  type ProjectContentAcknowledgementV2,
  type SavedProjectAsset,
  type SavedProjectAssetV1,
  type SavedProjectSourceV2,
  type SavedWorkspaceCaptureV2,
  type SavedWorkspaceRevisionV2,
  type SavedWorkspaceTracker,
  type SavedWorkspaceTrackerV2,
  type WatchCursorV2,
  type WorkspaceRevisionRefV2,
} from "./project-preparation-foundation.js";

export {
  assetEntryFromClientModule,
  assetsFromEmit,
  publicationVersionIdOf,
  SERVER_MODULE_EMITTER_ABI,
} from "./publish";
export type {
  BareImportRefusalV1,
  BareImportRule,
  BuildArtifactOptions,
  PublicationVersionCoordinate,
} from "./publish";
export {
  acceptedArtifactCorrespondenceError,
  buildAcceptedProjectArtifact,
} from "./accepted-artifact";
export type {
  AcceptedArtifactCorrespondenceError,
  AcceptedArtifactCorrespondenceReason,
  BuildAcceptedProjectArtifactInput,
} from "./accepted-artifact";

export { assembleRevisionManifest, injectedTenantId } from "./client-revision";
export { compileRevisionImage } from "./client-revision-with-ecosystem";
export type {
  AssembleRevisionInput,
  CompileRevisionInput,
  CompileRevisionPorts,
  PublishedClientImage,
} from "./client-revision";

export { committedEntities, entityStatementFromNode } from "./entity-statement";
