export { createTransportQuery } from "@karst/server-operation";
export {
  currentClient,
  installClientExecution,
  type ClientModuleInitializer,
  type ClientExecutionContext,
} from "./install";
export { resolveSite } from "./sites";
export { assertSingleReactiveInstance } from "./single-instance";
export { clientFaults } from "./faults";
export {
  defineInterpretedSlots,
  endLocalCandidateV1,
  clientUsageSnapshot,
  runningUnitV1,
  previewLocalCandidateV1,
  revertClientPreview,
  type LocalCandidateInputV1,
  type LocalCandidateResultV1,
  type PreviewAbortReason,
} from "../application-client";
export { installInterpreterInstance } from "../shared-client-adapter";
export { interpretedRecordOf } from "./interpreted-delivery";
export {
  bootClientRevision,
  evaluateReportParams,
  installedClientImage,
  previewInterpretedSuccessor,
  followClientServerSide,
  refreshClientEnvironment,
  type ClientBootPorts,
} from "./boot";
export {
  mountPreviewOverlay,
  type PreviewOverlayEndV1,
  type PreviewOverlayRequestV1,
} from "./preview-overlay";
export { installedClientImagePort, resolveClientImageExport } from "./program-client-image";
export {
  prepareUiIslandRevision,
  applyGuardedUiFrameResponse,
  type UiIslandRevisionInputV1,
  type UiIslandRevisionHandleV1,
} from "./ui-island-revision";
export { createFrameHost as createUiFrameHost } from "@solidjs/web/frames";
export {
  beginPatch,
  slotOfNode,
  type BeginPatchOptions,
  type PatchReport,
  type PatchTransaction,
  type PatchWriteSet,
} from "./patch-transaction";
export {
  LoaderFailure,
  createPatchLoader,
  moduleBrokerDiagnostic,
  type LoaderDiagnostic,
  type PatchLoader,
  type PreparedPatchHandle,
} from "./patch-loader";
export { installClientPatch } from "./client-installation";
export {
  buildReloadCapsule,
  type ReloadCapsuleBuild,
  type ReloadCapsuleInput,
} from "./reload-carry";
export { installClientExecutionErrorHandler } from "./unhandled-error";
export {
  KST_UNCAUGHT_REACTIVE_ERROR,
  KST_SITE_IDENTITY_CORRESPONDENCE_INVALID,
  KST_DUPLICATE_ERROR_HANDLER_INSTALL,
  KST_ACTIVATION_TRANSACTION_FAILED,
} from "./patch-codes";
export {
  matchSiteLink,
  planSiteMigration,
  rewriteChain,
  rewriteSiteOccupancyKey,
  type SiteMigrationPlan,
} from "./site-migration";
export {
  createSolidSingleFlightAdapter,
  configureGeneratedSolidSingleFlightClient,
  type ConfigureGeneratedSolidSingleFlightClientInput,
  type GeneratedSolidSingleFlightClientSetup,
  type SolidSingleFlightActionManifest,
  type SolidSingleFlightActiveViewCapture,
  type SolidSingleFlightActiveViewEntry,
  type SolidSingleFlightActiveViewSource,
} from "./single-flight";
export {
  installRouterRevalidate,
  revalidateRouterQueries,
  createManagedQueryRead,
  openManagedQueryRead,
  managedQueryReadBinderFor,
  nativeRouterQueryBinderFor,
  captureManagedQueryView,
  assertManagedQueryCapability,
  readManagedQuery,
} from "./managed-query-read";
export type {
  CreateManagedQueryReadOptions,
  CreateManagedQueryReadResult,
  ManagedQueryExactTarget,
  ManagedQueryRead,
  ManagedQueryAdmission,
  ManagedQueryFacetPort,
  ManagedQueryCapabilityOptions,
  ManagedQueryDelivery,
  CapturedManagedQueryViewEntry,
  CaptureManagedQueryViewResult,
  OpenInstalledManagedQueryReadOptions,
} from "./managed-query-read";
export { ClientOnlyAfterHydration, type ClientOnlyAfterHydrationProps } from "./client-only";
export { documentHydrationPending } from "./document-hydration";
export {
  liveAttachmentInstances,
  markAttachmentPlacementRange,
  onAttachmentElementRetained,
  onAttachmentInstancesSettled,
  type AttachmentInstanceV1,
  type RetainedAttachmentElementV1,
} from "./attachment-port";
export { Program, installProgramsOperations, type ProgramProps } from "./program";
export {
  currentProgramHost,
  installProgramHost,
  type ProgramHost,
  type ProgramHostDiagnostic,
  type ProgramMountHandle,
  type ProgramMountRequest,
  type ProgramMountStatus,
  type ProgramRepairRequest,
  type ProgramRepairResult,
} from "./program-host";

export { configureClientLibraries, prepareProgramLibraries } from "./client-libraries";
