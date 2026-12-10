/** The serve-time host. karstd is edit-time; this package never imports @karst/authoring. */
export { QUERY_WIRE_MAX_ARGUMENT_BYTES } from "./query-wire.js";
export {
  APPLICATION_ROUTE_CLASSES,
  APPLICATION_ROUTE_POPULATION,
  classifyApplicationRequest,
  isServerFunctionPathname,
} from "./application-route-classification.js";
export type {
  ApplicationRouteClass,
  ApplicationRouteRegistration,
  ApplicationRouteRegistrationId,
  ApplicationRouteRequest,
} from "./application-route-classification.js";

export type {
  ArgsSchemaDescriptor,
  ArtifactAdmissionFailure,
  ArtifactAdmissionPhase,
  ArtifactPins,
  AssetEntry,
  EntityAdmissionFailure,
  HttpEntryBindingV1,
  HttpEntryMethodV1,
  HttpEntryTableV1,
  HttpEntryV1,
  OperationProjectionDescriptor,
  PreviewAdmissionFailure,
  RouteEntry,
  RouteHandler,
  SchemaAdmissionFailure,
  ServerOperationAdmissionFailure,
  ServerOperationArtifactRow,
  VersionArtifact,
} from "./artifact.js";
export {
  ArtifactAdmissionError,
  admitFileRoutePagesV1,
  admitPreviewArtifact,
  isUsableArgsSchema,
} from "./artifact.js";
export {
  ACCEPTED_SERVER_ARTIFACT_CODEC_REVISION,
  ACCEPTED_SERVER_ARTIFACT_INTERNAL_PATH,
  AcceptedServerArtifactAdmissionError,
  AcceptedServerArtifactPieceMissingError,
  acceptedServerArtifactPieceOf,
  acceptedServerArtifactPieceSource,
  acceptedServerArtifactPiecesOf,
  canonicalAcceptedServerArtifactPieceJson,
  decodeAcceptedServerArtifact,
  entityContentIdsFromArtifact,
  encodeAcceptedServerArtifact,
  type AcceptedServerArtifactPiece,
  type AcceptedServerArtifactPieces,
  type AcceptedServerArtifactPieceSource,
} from "./accepted-artifact-codec.js";
// Interpreted server records: the routes a record serves, the reader for a record held in
// durable storage, and the instance factory that evaluates one.
export {
  interpretedServerRoutesOf,
  storedServerRecordOf,
  type IssuedServerRecord,
} from "./interpreted-install.js";
export {
  createServerInterpreterInstance,
  type ServerInstancePolicy,
} from "./shared-server-instance.js";
export {
  AUTHORED_ARGUMENT_PROJECTION_VERSION,
  projectionAdmissionFailure,
  moduleInvocationArguments,
  type ProjectionAdmissionFailure,
} from "./residue-arguments.js";
export {
  ArtifactStoreError,
  FsArtifactStore,
  IMAGE_POINTER_KEY,
  IMAGE_RECORD_KEY,
  serializeServedArtifactLayout,
  type ServedArtifactLayoutEntry,
} from "./artifact-store.js";
export {
  ArtifactImageError,
  SERVED_ARTIFACT_LAYOUT_ABI,
  releaseImageIdOfArtifact,
  releaseImageManifestOf,
  serverModuleOutputPathOf,
} from "./artifact-image.js";
export {
  admitSelectedArtifactForServing,
  isAdmittedSelectedArtifact,
  type AdmittedSelectedArtifact,
  type SelectedArtifactView,
  type SelectedArtifactAuthority,
} from "./selected-artifact-admission.js";
export {
  MODULE_EXECUTOR_ABI,
  MODULE_EXECUTOR_ENVIRONMENT_ABI,
  MODULE_RUNTIME_PATH,
  ModuleExecutor,
  ModuleUnavailableError,
  type ModuleCapabilityCall,
  type ModuleExecutorOptions,
  type ModuleBundlerProvider,
  type ModuleHttpRequest,
  type ModuleHttpResponse,
  type ModuleRequestEvent,
  type ModuleUnavailableReason,
  type ProgramInvokeOptions,
  type ProgramServerActivation,
  MODULE_RUNTIME_GROUPS,
  produceModuleRuntimeGroups,
  releaseModuleRuntimeRoot,
  type ModuleRuntimeGroup,
} from "./module-executor.js";
export {
  ProgramServerRuntimeError,
  type ProgramServerRuntimeDiagnostic,
} from "./program-server-diagnostics.js";
export { NODE_ESM_INTRINSICS } from "@karst/nf-core";
export {
  MODULE_DATABASE_QUERY_PATH,
  authorizeModuleDatabaseQuery,
  createModuleInsertPreparation,
  decodeModuleDatabaseQuery,
  moduleDatabaseCapabilityCall,
  type ModuleDatabaseQuery,
  type ModuleDatabaseQueryCall,
  type ModuleDatabaseReach,
  type ModuleInsertPreparation,
} from "./module-database.js";
export {
  PinImageNotLiveError,
  PinSetFullError,
  ServingState,
  type PinImageRefusalReason,
  type PinnedVersion,
  type VersionMaterialization,
} from "./serving-state.js";
export {
  canPin,
  keepForever,
  noFloor,
  type PinRefusal,
  type RetentionSource,
  type ShapeFloorSource,
} from "./pin-floor.js";
export {
  admitPinPolicy,
  canonicalPolicyJson,
  parsePinPolicy,
  policyRefOf,
  policyRefOfJson,
  resolvePinTarget,
  type PinPolicy,
  type PinPolicyFailure,
  type PinTarget,
} from "./pin-policy.js";
export { storeResolver, type VersionResolver } from "./resolver.js";
export * from "./pipeline.js";
export * from "./narrow.js";
export * from "./record.js";
export * from "./metering.js";
export {
  ServerHost,
  STORAGE_METADATA_TAPE_ENTITY,
  storageMetadataFromRecordedLookup,
  storageMetadataFromRow,
  type HostConfig,
  type StorageMetadata,
} from "./host.js";
export {
  ANONYMOUS_REFUSAL_ENVELOPE,
  ANONYMOUS_ATTACHMENT_EXTRACTION_SITES,
  createAnonymousSessionIncarnationProducer,
  isAssetMountPath,
  isStorageMountPath,
  mintAnonymousContext,
  rejectAnonymousAttachmentClaims,
  scanAnonymousSurface,
  validateAnonymousPerimeterConfig,
  type AnonymousAttachmentCarrier,
  type AnonymousAttachmentExtractionSite,
  type AnonymousAttachmentRefusal,
  type AnonymousAttachmentRejection,
  type AnonymousAttachmentRequest,
  type AnonymousContextProfileAuthority,
  type AnonymousContextServingAuthority,
  type AnonymousCoordinate,
  type AnonymousHeaderBag,
  type AnonymousHeaderValue,
  type AnonymousPerimeterConfigField,
  type AnonymousPerimeterConfigInput,
  type AnonymousPerimeterConfigRefusal,
  type AnonymousPerimeterConfigResult,
  type AnonymousPerimeterCorsInput,
  type AnonymousPerimeterDiagnosticSink,
  type AnonymousPerimeterInternalDiagnostic,
  type AnonymousPerimeterProfile,
  type AnonymousPerimeterRecord,
  type AnonymousPerimeterRecordSink,
  type AnonymousPerimeterPhase,
  type AnonymousRefusalCause,
  type AnonymousRefusalReason,
  type AnonymousRequestContext,
  type AnonymousRequestClassification,
  type AnonymousRequestDescriptor,
  type AnonymousSecretRefusal,
  type AnonymousSessionIncarnationProducer,
  type AnonymousServingDescriptor,
  type AnonymousSurfaceField,
  type AnonymousSurfaceInput,
  type AnonymousSurfaceScan,
  type PlatformMount,
  type PlatformMountClassification,
} from "./local-anonymous-perimeter.js";

// A10 replay host surface — public barrel only (no deep `src/` imports).
export {
  runMutationServe,
  type LinkedInvoke,
  type ServeRunnerDeps,
  type ServeOutcome,
} from "./serve-runner.js";
export { classifyOutcome, isAbortOutcome } from "./record-grammar.js";
export { entityMapFromArtifact, INTERP_FAULT, makeNowPin, type NowPin } from "./serve-helpers.js";

export { buildServerCtx, createTapedFetchRow, type ServerCtxDeps } from "./server-ctx.js";
export { WriteSet, type WriteOpSpec } from "./write-set.js";
