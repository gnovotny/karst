export {
  CLIENT_MISSING_CLIENT_ENTRY_KIND,
  ClientCompileError,
  ClientMissingClientEntryError,
} from "./compile/contracts";
export type {
  AdmittedServerReferences,
  ClientOwnerCompilationFactsV1,
  ClientCompiledLinkChunkV1,
  ClientCompiledOwnerEmissionV1,
  ClientCompiledOwnerV1,
  ClientLinkCompositionAuthorityV1,
  ClientOwnerResolvedTargetInputV1,
  ClientResolvedProjectExportV1,
  ClientResolvedProjectSpecifierV1,
  EmitRevisionInput,
  EmitRevisionOutput,
  EmittedModule,
  ClientSourceOriginsV1,
  ClientSourceMapWarningV1,
  ClientDebugArtifactV1,
  NativeRouterActionEmissionProjectionInput,
  NativeRouterActionEmissionUseInput,
  NativeRouterActionProjectionInput,
  NativeRouterActionRootProjectionInput,
  NativeRouterActionEmissionFactInput,
  NativeRouterQueryCensusInput,
  NativeRouterTreeProjectionInput,
} from "./compile/contracts";
export {
  HELM_ROOT_SPECIFIER,
  clientOwnerCompilationFactsV1,
  clientResolvedProjectExportV1,
  computedImportStatementSpecifiersV1,
  clientClaimPartitionInputAtPathV1,
  clientClaimPartitionInputForCurrentFileV1,
  clientClaimPartitionInputForFileV1,
  clientCompiledProjectV1,
  clientInputForRevision,
  clientModuleRosterSpecifiersV1,
  claimPartitionNativeInputsTextV1,
  claimPartitionNativeInputsV1,
  type ClaimPartitionNativeCurrentV1,
  type ClaimPartitionNativeInputsV1,
  type ClientModulePlansV1,
} from "./compile/client-input";
export { resolveClientEntry } from "./compile/client-entry";
export {
  InterpretedClientContributionsV1,
  interpretedClientTransportDifferenceV1,
  interpretedClientTransportOfLaneInputV1,
  interpretedClientTransportV1,
  type InterpretedClientTransportV1,
} from "./compile/interpreted-client-transport";
export { fileRoutePageComponentSlotV1, fileRoutesView } from "./compile/file-routes";
export { lazyRouteRowsView } from "./compile/lazy-route-rows";
export { interpretedQueryReadRowsOfModuleV1 } from "./compile/interpreted-query-read-rows";
export {
  emittedModuleMatchesHashV1,
  isVerifiedEmittedModuleV1,
  retainVerifiedEmittedModuleV1,
  verifiedEmittedModuleBytesV1,
} from "./compile/verified-module";
export {
  planApplicationClient,
  prepareApplicationClient,
  ApplicationClientAdmissionError,
  clientExecutionProfileOf,
  clientHostBindingOf,
  clientModuleCandidatesOf,
  clientModuleTransportOf,
  clientOwnershipOf,
  clientSiteRowsByModuleOf,
  clientSiteRowsForModuleOf,
  clientTransportIndexOf,
  inlineServerOwnersOf,
  installedLibraryOf,
  interpreterModuleView,
  type ClientModuleTransport,
  type ClientOwnership,
  type ApplicationClientPlan,
  type ApplicationClientInput,
  type ClientTransportIndex,
  type ClientTransportLink,
  type InstalledLibraryIdOf,
} from "./compile/application-interpreter";
export {
  restoredClientCompileJobsAcceptanceV1,
  clientAttachmentSupportV1,
  clientEnvironmentNamesV1,
  clientRevisionEmissionOriginV1,
  libraryLinkTableV1,
  isInterpretedClientStubDeclarationV1,
  type ClientUiBrowserEmissionV1,
} from "./compile/emit-revision-core";
export {
  attachNativeUiServerUnitsV1,
  composeNativeUiEmissionV1,
  startNativeUiServerLinkV1,
  hasNativeUiServerUnitV1,
  nativeUiServerCompileUnitV1,
  nativeUiServerLinkScanUnitV1,
  nativeUiIslandLinkScanUnitV1,
  nativeUiServerEmissionV1,
  UI_RENDER_READ_BINDER,
  type NativeUiServerEmissionV1,
} from "./compile/ui-server-revision";
export {
  clientCompiledOwnerCompileUnitV1,
  clientLinkScanCompileUnitV1,
  acceptClientLinkedModuleV1,
  emitClientClaimAuthorityArtifactV1,
  emitClaimPartition,
  emitRevision,
  emitRevisionUnlinked,
  isAuthenticClientCompiledOwnerV1,
  materializeClientLinkCompositionV1,
  materializeClientIslandLinkMetadataV1,
  retainedClientLinkMaterializationV1,
  type EcosystemBundleBuilder,
  type EcosystemCandidateIdentityV1,
} from "./compile/emit-revision";
export {
  canonicalEcosystemCandidateIdentity,
  ecosystemCandidateIdentityOf,
} from "./compile/ecosystem-candidate";
export {
  releaseRestoredClientClosureFactsV1,
  restoreClientCompileJobsV1,
  ClientAnalysisRestoreRejectedError,
  createClientRestoreGuardV1,
  type ClientCompileJobRestoreV1,
  type ClientRestoreGuardV1,
} from "./compile/compile-job-restore";
export {
  CLIENT_TRANSFORM_BOUNDARY_SLOT,
  decodeClientTransformReply,
  encodeClientTransformRequest,
  holdClientTransformIdleScansV1,
  installClientTransformPort,
  type ClientTransformInput,
  type ClientTransformOp,
  type ClientTransformOutput,
  type ClientTransformPort,
} from "./compile/client-transform-port";
export {
  clientTransformWorkerLaunch,
  type ClientTransformWorkerIdleScansHold,
  type ClientTransformWorkerMessage,
  type ClientTransformWorkerRequest,
} from "./compile/client-transform-worker-launch";
export { createIdleChunkScanReceiverV1 } from "./compile/import-merge";

export { rebindClientSourceOriginsV1 } from "./compile/source-map";
